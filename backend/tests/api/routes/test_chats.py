import asyncio
import base64
import importlib.util
import json
import uuid
from collections.abc import Generator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import jwt
import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from fastapi import Request
from fastapi.testclient import TestClient
from sqlalchemy import event, inspect
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, SQLModel, create_engine, delete, select
from starlette.requests import ClientDisconnect

from app.api.deps import TokenDep, get_current_user, get_db
from app.api.routes import chats
from app.core.config import settings
from app.core.security import ALGORITHM, create_access_token
from app.main import app
from app.models import Chat, ChatMessage, ChatMessagePublic, ChatStreamRequest, User


@pytest.fixture
def db() -> Generator[Session]:
    """Keep these tests independent of the shared development/acceptance database."""
    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
    )

    @event.listens_for(engine, "connect")
    def enable_foreign_keys(connection: object, _record: object) -> None:
        connection.execute("PRAGMA foreign_keys=ON")  # type: ignore[attr-defined]

    SQLModel.metadata.create_all(engine)
    with Session(engine) as session:
        yield session
    engine.dispose()


@pytest.fixture
def client(db: Session) -> Generator[TestClient]:
    def override_db() -> Generator[Session]:
        yield db

    def override_current_user(token: TokenDep) -> User:
        # The existing auth dependency passes a JWT string subject to session.get;
        # PostgreSQL accepts it, but SQLite's UUID binder requires a UUID object.
        payload = jwt.decode(token, settings.SECRET_KEY, algorithms=[ALGORITHM])
        user = db.get(User, uuid.UUID(payload["sub"]))
        assert user is not None
        return user

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = override_current_user
    try:
        with TestClient(app) as test_client:
            yield test_client
    finally:
        app.dependency_overrides.pop(get_db, None)
        app.dependency_overrides.pop(get_current_user, None)


def _user(db: Session, *, superuser: bool = False) -> User:
    user = User(
        email=f"{uuid.uuid4()}@example.com",
        hashed_password="unused-test-hash",
        is_superuser=superuser,
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return user


def _headers(user: User) -> dict[str, str]:
    token = create_access_token(user.id, timedelta(minutes=5))
    return {"Authorization": f"Bearer {token}"}


def _chat(db: Session, user: User, *, identifier: int = 1, age: int = 0) -> Chat:
    chat = Chat(
        id=uuid.UUID(int=identifier),
        owner_id=user.id,
        title=f"Chat {identifier}",
        latest_user_message_at=datetime(2026, 1, 1, tzinfo=UTC) - timedelta(days=age),
    )
    db.add(chat)
    db.commit()
    db.refresh(chat)
    return chat


@pytest.mark.parametrize("superuser", [False, True])
@pytest.mark.parametrize("method", ["GET", "PATCH", "DELETE", "POST"])
def test_all_private_operations_hide_foreign_chats(
    client: TestClient, db: Session, superuser: bool, method: str
) -> None:
    owner = _user(db)
    caller = _user(db, superuser=superuser)
    chat = _chat(db, owner)
    db.add(
        ChatMessage(chat_id=chat.id, sequence=1, role="user", content="Private text")
    )
    db.commit()
    target_id = chat.id
    original_title = chat.title
    responses = []
    for identifier in (target_id, uuid.uuid4()):
        body = (
            {"text": "Unauthorized", "chat_id": str(identifier)}
            if method == "POST"
            else {"title": "Unauthorized"}
        )
        path = "/chats/stream" if method == "POST" else f"/chats/{identifier}"
        response = client.request(
            method,
            f"{settings.API_V1_STR}{path}",
            headers=_headers(caller),
            json=body if method in {"PATCH", "POST"} else None,
        )
        assert response.status_code == 404
        responses.append(response.json())
    assert responses == [{"detail": "Chat not found"}] * 2
    db.expire_all()
    assert db.get(Chat, target_id).title == original_title
    assert [
        message.content
        for message in db.exec(
            select(ChatMessage).where(ChatMessage.chat_id == target_id)
        ).all()
    ] == ["Private text"]


def test_rename_validates_blank_and_preserves_recency(
    client: TestClient, db: Session
) -> None:
    owner = _user(db)
    chat = _chat(db, owner)
    stamp = chat.latest_user_message_at
    path = f"{settings.API_V1_STR}/chats/{chat.id}"
    response = client.patch(
        path, headers=_headers(owner), json={"title": "  Renamed 🙂  "}
    )
    assert response.status_code == 200
    assert response.json()["title"] == "Renamed 🙂"
    db.refresh(chat)
    assert chat.latest_user_message_at == stamp
    assert (
        client.patch(path, headers=_headers(owner), json={"title": " \t "}).status_code
        == 422
    )
    assert (
        client.get(path, headers=_headers(owner)).json()["chat"]["title"]
        == "Renamed 🙂"
    )


def test_owned_chat_deletion_cascades_messages(client: TestClient, db: Session) -> None:
    owner = _user(db)
    chat = _chat(db, owner)
    target_id = chat.id
    db.add(ChatMessage(chat_id=target_id, sequence=1, role="user", content="Delete me"))
    db.commit()
    path = f"{settings.API_V1_STR}/chats/{target_id}"
    assert client.delete(path, headers=_headers(owner)).status_code == 200
    assert client.get(path, headers=_headers(owner)).status_code == 404
    assert (
        db.exec(select(ChatMessage).where(ChatMessage.chat_id == target_id)).all() == []
    )
    assert client.get(
        f"{settings.API_V1_STR}/chats", headers=_headers(owner)
    ).json() == {"data": [], "next_cursor": None}


@pytest.mark.parametrize("superuser", [False, True])
def test_history_keyset_pages_include_ties_and_only_owned_chats(
    client: TestClient, db: Session, superuser: bool
) -> None:
    user = _user(db, superuser=superuser)
    foreign = _user(db, superuser=not superuser)
    # Several equal-timestamp groups cross both the 10- and 20-row boundaries.
    owned = [_chat(db, user, identifier=i, age=i // 7) for i in range(1, 24)]
    _chat(db, foreign, identifier=100)
    expected = sorted(
        owned, key=lambda chat: (chat.latest_user_message_at, chat.id), reverse=True
    )
    seen: list[str] = []
    cursor: str | None = None
    for page_size in (10, 10, 3):
        response = client.get(
            f"{settings.API_V1_STR}/chats",
            headers=_headers(user),
            params={"cursor": cursor} if cursor else {},
        )
        assert response.status_code == 200
        page = response.json()
        assert set(page) == {"data", "next_cursor"}
        assert len(page["data"]) == page_size
        assert all(row["owner_id"] == str(user.id) for row in page["data"])
        assert set(page["data"][0]) == {
            "id",
            "title",
            "owner_id",
            "created_at",
            "latest_user_message_at",
        }
        seen.extend(row["id"] for row in page["data"])
        cursor = page["next_cursor"]
        assert (cursor is not None) == (page_size == 10)
    assert seen == [str(chat.id) for chat in expected]
    assert len(set(seen)) == 23


@pytest.mark.parametrize("count", [0, 10])
def test_history_has_no_next_page_when_exhausted(
    client: TestClient, db: Session, count: int
) -> None:
    user = _user(db)
    for i in range(1, count + 1):
        _chat(db, user, identifier=i)
    response = client.get(f"{settings.API_V1_STR}/chats", headers=_headers(user))
    assert response.status_code == 200
    assert len(response.json()["data"]) == count
    assert response.json()["next_cursor"] is None


def test_history_cursor_survives_deletion_of_boundary_chat(
    client: TestClient, db: Session
) -> None:
    user = _user(db)
    chats = [_chat(db, user, identifier=i) for i in range(1, 12)]
    first = client.get(f"{settings.API_V1_STR}/chats", headers=_headers(user)).json()
    db.delete(chats[1])  # UUID 2 is the first page's final row.
    db.commit()
    second = client.get(
        f"{settings.API_V1_STR}/chats",
        headers=_headers(user),
        params={"cursor": first["next_cursor"]},
    )
    assert second.status_code == 200
    assert [row["id"] for row in second.json()["data"]] == [str(chats[0].id)]
    assert second.json()["next_cursor"] is None


@pytest.mark.parametrize(
    "payload",
    [
        "!not-base64!",
        "",
        base64.urlsafe_b64encode(b"not json").decode(),
        base64.urlsafe_b64encode(b"{}").decode(),
        base64.urlsafe_b64encode(
            json.dumps(
                {"id": str(uuid.UUID(int=1)), "latest_user_message_at": "2026-01-01"}
            ).encode()
        ).decode(),
        base64.urlsafe_b64encode(
            json.dumps(
                {"id": "invalid", "latest_user_message_at": "2026-01-01T00:00:00Z"}
            ).encode()
        ).decode(),
        "a" * 1025,
    ],
)
def test_invalid_cursor_is_rejected(
    client: TestClient, db: Session, payload: str
) -> None:
    response = client.get(
        f"{settings.API_V1_STR}/chats",
        headers=_headers(_user(db)),
        params={"cursor": payload},
    )
    assert response.status_code == 422


def test_conversation_is_saved_and_ordered_by_sequence(
    client: TestClient, db: Session
) -> None:
    user = _user(db)
    chat = _chat(db, user)
    for sequence, role, content, state in (
        (4, "response", "# partial", "interrupted"),
        (2, "response", "# saved Markdown", "complete"),
        (3, "user", "Second question", "complete"),
        (1, "user", "First question", "complete"),
    ):
        db.add(
            ChatMessage(
                chat_id=chat.id,
                sequence=sequence,
                role=role,
                content=content,
                state=state,
            )
        )
    db.commit()
    db.expire_all()
    response = client.get(
        f"{settings.API_V1_STR}/chats/{chat.id}", headers=_headers(user)
    )
    assert response.status_code == 200
    conversation = response.json()
    assert set(conversation) == {"chat", "messages"}
    assert conversation["chat"]["id"] == str(chat.id)
    assert [row["sequence"] for row in conversation["messages"]] == [1, 2, 3, 4]
    assert [row["role"] for row in conversation["messages"]] == [
        "user",
        "response",
        "user",
        "response",
    ]
    assert conversation["messages"][1]["content"] == "# saved Markdown"
    assert conversation["messages"][3]["state"] == "interrupted"
    assert set(conversation["messages"][0]) == {
        "id",
        "chat_id",
        "sequence",
        "role",
        "content",
        "state",
    }


@pytest.mark.parametrize("superuser", [False, True])
def test_foreign_and_missing_conversations_are_indistinguishable(
    client: TestClient, db: Session, superuser: bool
) -> None:
    user = _user(db, superuser=superuser)
    foreign_chat = _chat(db, _user(db, superuser=not superuser))
    foreign = client.get(
        f"{settings.API_V1_STR}/chats/{foreign_chat.id}", headers=_headers(user)
    )
    missing = client.get(
        f"{settings.API_V1_STR}/chats/{uuid.uuid4()}", headers=_headers(user)
    )
    assert foreign.status_code == missing.status_code == 404
    assert foreign.json() == missing.json() == {"detail": "Chat not found"}


@pytest.mark.parametrize("path", ["/chats", f"/chats/{uuid.UUID(int=1)}"])
def test_chat_reads_require_authentication(client: TestClient, path: str) -> None:
    assert client.get(f"{settings.API_V1_STR}{path}").status_code == 401


@pytest.mark.parametrize("mode", ["self", "admin", "database", "chat"])
def test_chat_and_user_deletion_cascade_messages(
    client: TestClient, db: Session, mode: str
) -> None:
    owner = _user(db)
    chat = _chat(db, owner)
    message = ChatMessage(chat_id=chat.id, sequence=1, role="user", content="Saved")
    db.add(message)
    db.commit()
    chat_id, message_id, owner_id = chat.id, message.id, owner.id
    if mode == "self":
        response = client.delete(
            f"{settings.API_V1_STR}/users/me", headers=_headers(owner)
        )
        assert response.status_code == 200
    elif mode == "admin":
        admin = _user(db, superuser=True)
        response = client.delete(
            f"{settings.API_V1_STR}/users/{owner_id}", headers=_headers(admin)
        )
        assert response.status_code == 200
    elif mode == "database":
        db.exec(delete(User).where(User.id == owner_id))
        db.commit()
    else:
        db.exec(delete(Chat).where(Chat.id == chat_id))
        db.commit()
    db.expire_all()
    assert db.exec(select(Chat).where(Chat.id == chat_id)).first() is None
    assert (
        db.exec(select(ChatMessage).where(ChatMessage.id == message_id)).first() is None
    )


@pytest.mark.parametrize(
    "values",
    [
        {"sequence": 0, "role": "user", "state": "complete"},
        {"sequence": 1, "role": "other", "state": "complete"},
        {"sequence": 1, "role": "response", "state": "other"},
    ],
)
def test_message_database_constraints(db: Session, values: dict[str, object]) -> None:
    chat = _chat(db, _user(db))
    db.add(ChatMessage(chat_id=chat.id, content="", **values))
    with pytest.raises(IntegrityError):
        db.commit()
    db.rollback()


def test_message_sequence_is_unique_per_chat(db: Session) -> None:
    chat = _chat(db, _user(db))
    db.add_all(
        [
            ChatMessage(chat_id=chat.id, sequence=1, role="user", content="One"),
            ChatMessage(chat_id=chat.id, sequence=1, role="response", content="Two"),
        ]
    )
    with pytest.raises(IntegrityError):
        db.commit()
    db.rollback()


def test_migration_upgrade_and_downgrade() -> None:
    path = (
        Path(__file__).resolve().parents[3]
        / "app/alembic/versions/a7c3e1b9d204_add_chat_persistence.py"
    )
    spec = importlib.util.spec_from_file_location("chat_migration", path)
    assert spec is not None and spec.loader is not None
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    assert migration.down_revision == "fe56fa70289e"
    engine = create_engine("sqlite://")
    with engine.begin() as connection:
        User.__table__.create(connection)  # type: ignore[attr-defined]
        with Operations.context(MigrationContext.configure(connection)):
            migration.upgrade()
            inspector = inspect(connection)
            assert {"chat", "chatmessage"}.issubset(inspector.get_table_names())
            assert (
                inspector.get_foreign_keys("chat")[0]["options"]["ondelete"]
                == "CASCADE"
            )
            assert (
                inspector.get_foreign_keys("chatmessage")[0]["options"]["ondelete"]
                == "CASCADE"
            )
            index = inspector.get_indexes("chat")[0]
            assert index["column_names"] == ["owner_id", "latest_user_message_at", "id"]
            assert inspector.get_unique_constraints("chatmessage")[0][
                "column_names"
            ] == ["chat_id", "sequence"]
            migration.downgrade()
            assert inspect(connection).get_table_names() == ["user"]
    engine.dispose()


def _events(text: str) -> list[tuple[str, dict]]:
    events = []
    for block in text.strip().split("\n\n"):
        lines = block.splitlines()
        events.append(
            (
                lines[0].removeprefix("event: "),
                json.loads(lines[1].removeprefix("data: ")),
            )
        )
    return events


@pytest.mark.parametrize(
    "text,title",
    [
        ("Short", "Short"),
        ("  🙂abcdefghijklmnopqrstuv  ", "🙂abcdefghijklmnopqrs"),
        ("Build streaming chat today", "Build streaming chat"),
    ],
)
def test_stream_creates_one_chat_and_persists_complete_response(
    client: TestClient, db: Session, text: str, title: str
) -> None:
    user = _user(db)
    headers = _headers(user)
    response = client.post(
        f"{settings.API_V1_STR}/chats/stream", headers=headers, json={"text": text}
    )
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")
    assert response.headers["cache-control"] == "no-cache"
    events = _events(response.text)
    assert [name for name, _data in events] == [
        "start",
        "delta",
        "delta",
        "delta",
        "complete",
    ]
    start = events[0][1]
    assert set(start) == {"chat", "user_message", "response"}
    assert start["chat"]["title"] == title
    assert start["user_message"]["content"] == text.strip()
    assert start["user_message"]["role"] == "user"
    assert start["user_message"]["sequence"] == 1
    assert start["response"]["sequence"] == 2
    assert start["response"]["state"] == "streaming"
    assert start["response"]["content"] == ""
    identifiers = {
        "chat_id": start["chat"]["id"],
        "response_id": start["response"]["id"],
    }
    assert events[-1][1] == identifiers
    chunks = [data["delta"] for name, data in events if name == "delta"]
    assert chunks == ["# header", "\n\n2nd message", "\n\n## small header"]
    assert all(
        set(data) == {"chat_id", "response_id", "delta"}
        for name, data in events
        if name == "delta"
    )
    saved = client.get(
        f"{settings.API_V1_STR}/chats/{identifiers['chat_id']}", headers=headers
    ).json()
    assert len(saved["messages"]) == 2
    assert saved["messages"][1]["content"] == "".join(chunks)
    assert saved["messages"][1]["state"] == "complete"
    assert len(db.exec(select(Chat)).all()) == 1


@pytest.mark.parametrize(
    "body",
    [{"text": ""}, {"text": " \n\t "}, {}, {"text": "Valid", "chat_id": "invalid"}],
)
def test_stream_invalid_input_creates_nothing(
    client: TestClient, db: Session, body: dict
) -> None:
    response = client.post(
        f"{settings.API_V1_STR}/chats/stream", headers=_headers(_user(db)), json=body
    )
    assert response.status_code == 422
    assert db.exec(select(Chat)).all() == []
    assert db.exec(select(ChatMessage)).all() == []


def test_stream_requires_authentication(client: TestClient) -> None:
    response = client.post(
        f"{settings.API_V1_STR}/chats/stream", json={"text": "Valid"}
    )
    assert response.status_code == 401


@pytest.mark.parametrize("superuser", [False, True])
def test_stream_rejects_foreign_and_missing_chat_before_sse(
    client: TestClient, db: Session, superuser: bool
) -> None:
    user = _user(db, superuser=superuser)
    headers = _headers(user)
    foreign_chat = _chat(db, _user(db))
    foreign_id = foreign_chat.id
    before_recency = foreign_chat.latest_user_message_at
    responses = [
        client.post(
            f"{settings.API_V1_STR}/chats/stream",
            headers=headers,
            json={"text": "Must not be saved", "chat_id": str(identifier)},
        )
        for identifier in (foreign_id, uuid.uuid4())
    ]
    assert all(response.status_code == 404 for response in responses)
    assert responses[0].json() == responses[1].json() == {"detail": "Chat not found"}
    assert db.exec(select(ChatMessage)).all() == []
    assert db.get(Chat, foreign_id).latest_user_message_at == before_recency


def test_stream_existing_chat_preserves_title_and_updates_recency_and_sequences(
    client: TestClient, db: Session
) -> None:
    user = _user(db)
    headers = _headers(user)
    chat = _chat(db, user)
    chat_id = chat.id
    chat.title = "Renamed title"
    previous_recency = chat.latest_user_message_at
    db.add(ChatMessage(chat_id=chat_id, sequence=1, role="user", content="Earlier"))
    db.add(chat)
    db.commit()
    first = client.post(
        f"{settings.API_V1_STR}/chats/stream",
        headers=headers,
        json={"chat_id": str(chat_id), "text": "New text"},
    )
    second = client.post(
        f"{settings.API_V1_STR}/chats/stream",
        headers=headers,
        json={"chat_id": str(chat_id), "text": "Later text"},
    )
    assert first.status_code == second.status_code == 200
    assert _events(first.text)[0][1]["user_message"]["sequence"] == 2
    assert _events(second.text)[0][1]["response"]["sequence"] == 5
    saved = client.get(f"{settings.API_V1_STR}/chats/{chat_id}", headers=headers).json()
    assert saved["chat"]["title"] == "Renamed title"
    assert (
        datetime.fromisoformat(saved["chat"]["latest_user_message_at"])
        > previous_recency
    )
    assert [message["sequence"] for message in saved["messages"]] == [1, 2, 3, 4, 5]
    history = client.get(f"{settings.API_V1_STR}/chats", headers=headers).json()
    assert history["data"][0]["id"] == str(chat_id)


def test_stream_rejects_another_in_flight_submission(
    client: TestClient, db: Session
) -> None:
    user = _user(db)
    headers = _headers(user)
    chat = _chat(db, user)
    chat_id = chat.id
    db.add(
        ChatMessage(
            chat_id=chat_id,
            sequence=1,
            role="response",
            content="# partial",
            state="streaming",
        )
    )
    db.commit()
    response = client.post(
        f"{settings.API_V1_STR}/chats/stream",
        headers=headers,
        json={"chat_id": str(chat_id), "text": "No duplicate"},
    )
    assert response.status_code == 409
    assert len(db.exec(select(ChatMessage)).all()) == 1


def test_stream_initial_save_failure_is_atomic(
    client: TestClient, db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    user = _user(db)
    headers = _headers(user)

    def fail_commit() -> None:
        raise SQLAlchemyError("controlled save failure")

    monkeypatch.setattr(db, "commit", fail_commit)
    response = client.post(
        f"{settings.API_V1_STR}/chats/stream",
        headers=headers,
        json={"text": "Retain draft"},
    )
    assert response.status_code == 503
    assert response.json() == {"detail": "Unable to save chat message"}
    assert db.exec(select(Chat)).all() == []
    assert db.exec(select(ChatMessage)).all() == []


def _request() -> Request:
    async def receive() -> dict:
        return {"type": "http.request", "body": b"", "more_body": False}

    return Request(
        {
            "type": "http",
            "asgi": {"spec_version": "2.4"},
            "method": "POST",
            "headers": [],
        },
        receive,
    )


def test_stream_chunk_timing_and_persistence_before_events_without_open_transactions(
    db: Session,
) -> None:
    user = _user(db)
    request = _request()
    response = chats.stream_chat(request, db, user, ChatStreamRequest(text="Timed"))
    bind = db.get_bind()
    checked_out = 0

    @event.listens_for(bind, "checkout")
    def checkout(_connection: object, _record: object, _proxy: object) -> None:
        nonlocal checked_out
        checked_out += 1

    @event.listens_for(bind, "checkin")
    def checkin(_connection: object, _record: object) -> None:
        nonlocal checked_out
        checked_out -= 1

    async def observe() -> None:
        deltas = []
        started_at = asyncio.get_running_loop().time()
        async for encoded in response.body_iterator:
            assert checked_out == 0
            name, data = _events(encoded)[0]
            if name == "delta":
                deltas.append(
                    (asyncio.get_running_loop().time() - started_at, data["delta"])
                )
            if name in ("delta", "complete"):
                with Session(bind) as session:
                    saved = session.get(ChatMessage, uuid.UUID(data["response_id"]))
                    assert saved is not None
                    assert saved.content == "".join(chunk for _elapsed, chunk in deltas)
                    assert saved.state == (
                        "complete" if name == "complete" else "streaming"
                    )
        assert deltas[0][0] < 0.5
        assert 0.8 <= deltas[1][0] <= 1.5
        assert 1.8 <= deltas[2][0] <= 2.5

    asyncio.run(observe())
    assert checked_out == 0


@pytest.mark.parametrize("fail_at", ["start", "delta"])
def test_stream_send_failure_preserves_interrupted_partial_text(
    db: Session, fail_at: str
) -> None:
    request = _request()
    response = chats.stream_chat(
        request, db, _user(db), ChatStreamRequest(text="Disconnect")
    )
    response_id = response.start.response.id

    async def send(message: dict) -> None:
        if fail_at == "start" and message["type"] == "http.response.start":
            raise OSError("closed transport")
        if fail_at == "delta" and b"event: delta" in message.get("body", b""):
            raise OSError("closed transport")

    async def run() -> None:
        with pytest.raises(ClientDisconnect):
            await response(request.scope, request.receive, send)

    asyncio.run(run())
    saved = ChatMessagePublic.model_validate(db.get(ChatMessage, response_id))
    assert saved.state == "interrupted"
    assert saved.content == ("" if fail_at == "start" else "# header")


def test_stream_cancelled_disconnect_finalization_is_shielded(db: Session) -> None:
    async def run() -> uuid.UUID:
        disconnected = asyncio.Event()

        async def receive() -> dict:
            await disconnected.wait()
            return {"type": "http.disconnect"}

        async def send(message: dict) -> None:
            if b"event: delta" in message.get("body", b""):
                disconnected.set()

        request = Request(
            {
                "type": "http",
                "asgi": {"spec_version": "2.3"},
                "method": "POST",
                "headers": [],
            },
            receive,
        )
        response = chats.stream_chat(
            request, db, _user(db), ChatStreamRequest(text="Cancelled")
        )
        await response(request.scope, receive, send)
        return response.start.response.id

    response_id = asyncio.run(run())
    saved = ChatMessagePublic.model_validate(db.get(ChatMessage, response_id))
    assert saved.content == "# header"
    assert saved.state == "interrupted"


def test_stream_chunk_save_failure_preserves_saved_partial_and_never_completes(
    db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    request = _request()
    response = chats.stream_chat(
        request, db, _user(db), ChatStreamRequest(text="Failure")
    )
    persist = chats._persist_response

    def fail_second_chunk(*args: Any) -> bool:
        if args[3] == "# header\n\n2nd message":
            raise SQLAlchemyError("controlled chunk save failure")
        return persist(*args)

    monkeypatch.setattr(chats, "_persist_response", fail_second_chunk)
    sent_events: list[str] = []

    async def send(message: dict) -> None:
        if message.get("body"):
            sent_events.extend(
                name for name, _data in _events(message["body"].decode())
            )

    async def run() -> None:
        with pytest.raises(SQLAlchemyError):
            await response(request.scope, request.receive, send)

    asyncio.run(run())
    saved = ChatMessagePublic.model_validate(
        db.get(ChatMessage, response.start.response.id)
    )
    assert sent_events == ["start", "delta"]
    assert saved.content == "# header"
    assert saved.state == "interrupted"
