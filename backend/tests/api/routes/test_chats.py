import base64
import json
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import inspect
from sqlmodel import Session, delete, select

from app.core.config import settings
from app.models import Chat, ChatMessage
from tests.utils.user import create_random_user

BASE = f"{settings.API_V1_STR}/chats"


@pytest.fixture
def chats(db: Session, normal_user_token_headers: dict[str, str], client: TestClient):
    owner = client.get(
        f"{settings.API_V1_STR}/users/me", headers=normal_user_token_headers
    ).json()["id"]
    rows = []
    for index in range(21):
        chat = Chat(
            owner_id=uuid.UUID(owner),
            title=f"Chat {index}",
            latest_user_message_at=datetime.now(UTC) - timedelta(days=1, minutes=index),
        )
        db.add(chat)
        db.flush()
        db.add(
            ChatMessage(
                chat_id=chat.id, position=0, role="user", content=f"Message {index}"
            )
        )
        rows.append(chat)
    db.commit()
    yield rows
    db.exec(delete(Chat).where(Chat.owner_id == uuid.UUID(owner)))
    db.commit()


def test_history_cursor_and_rename(
    client: TestClient, chats, normal_user_token_headers
):
    headers = normal_user_token_headers
    found = []
    cursor = None
    while True:
        result = client.get(
            BASE, params={"cursor": cursor} if cursor else {}, headers=headers
        )
        assert result.status_code == 200
        page = result.json()
        assert len(page["data"]) <= 10
        found.extend(row["id"] for row in page["data"])
        cursor = page["next_cursor"]
        if not cursor:
            break
    assert found == [str(chat.id) for chat in chats]
    before = client.get(BASE, headers=headers).json()
    result = client.patch(
        f"{BASE}/{chats[0].id}", headers=headers, json={"title": "  Renamed  "}
    )
    assert result.json()["title"] == "Renamed"
    after = client.get(BASE, headers=headers).json()
    assert [x["id"] for x in before["data"]] == [x["id"] for x in after["data"]]
    assert (
        before["data"][0]["latest_user_message_at"]
        == after["data"][0]["latest_user_message_at"]
    )
    assert (
        client.get(BASE, params={"cursor": "bad"}, headers=headers).status_code == 422
    )
    assert client.get(BASE, params={"limit": 11}, headers=headers).status_code == 422


def test_private_chats_even_for_superuser(
    client: TestClient, db: Session, normal_user_token_headers, superuser_token_headers
):
    other = create_random_user(db)
    chat = Chat(owner_id=other.id, title="Private")
    db.add(chat)
    db.commit()
    db.refresh(chat)
    for headers in (normal_user_token_headers, superuser_token_headers):
        assert str(chat.id) not in [
            x["id"] for x in client.get(BASE, headers=headers).json()["data"]
        ]
        for identifier in (chat.id, uuid.uuid4()):
            url = f"{BASE}/{identifier}"
            responses = [
                client.get(url, headers=headers),
                client.patch(url, headers=headers, json={"title": "Stolen"}),
                client.delete(url, headers=headers),
                client.post(
                    f"{BASE}/messages/stream",
                    headers=headers,
                    json={"chat_id": str(identifier), "content": "Stolen"},
                ),
            ]
            assert all(
                r.status_code == 404 and r.json() == {"detail": "Chat not found"}
                for r in responses
            )
    db.refresh(chat)
    assert chat.title == "Private"
    db.delete(other)
    db.commit()
    assert db.get(Chat, chat.id) is None


@pytest.mark.parametrize(
    "payload",
    [
        ["2026-01-01T00:00:00+00:00", 5],
        ["2026-01-01T00:00:00+00:00", None],
        ["2026-01-01T00:00:00", "00000000-0000-0000-0000-000000000000"],
        ["bad timestamp", "00000000-0000-0000-0000-000000000000"],
    ],
)
def test_invalid_cursor(client: TestClient, normal_user_token_headers, payload):
    cursor = base64.urlsafe_b64encode(json.dumps(payload).encode()).decode()
    result = client.get(
        BASE, headers=normal_user_token_headers, params={"cursor": cursor}
    )
    assert result.status_code == 422
    assert result.json() == {"detail": "Invalid history cursor"}


def test_authentication(client: TestClient):
    identifier = uuid.uuid4()
    responses = [
        client.get(BASE),
        client.get(f"{BASE}/{identifier}"),
        client.patch(f"{BASE}/{identifier}", json={"title": "No access"}),
        client.delete(f"{BASE}/{identifier}"),
        client.post(f"{BASE}/messages/stream", json={"content": "No access"}),
    ]
    assert all(r.status_code == 401 for r in responses)


@pytest.mark.parametrize(
    "content", ["Hi", "  trimmed  ", "😀" * 21, "12345678901234567890 extra"]
)
def test_stream_title_persistence_and_cascade(
    client: TestClient, db: Session, normal_user_token_headers, content
):
    headers = normal_user_token_headers
    result = client.post(
        f"{BASE}/messages/stream", headers=headers, json={"content": content}
    )
    assert result.status_code == 200
    assert result.headers["content-type"].startswith("text/event-stream")
    events = [
        json.loads(line[6:])
        for line in result.text.splitlines()
        if line.startswith("data: ")
    ]
    chat_id = events[0]["chat"]["id"]
    assert events[0]["chat"]["title"] == content.strip()[:20]
    assert [x["text"] for x in events[1:-1]] == [
        "# header",
        "\n\n2nd message",
        "\n\n## small header",
    ]
    assert events[-1]["response"]["state"] == "complete"
    detail = client.get(f"{BASE}/{chat_id}", headers=headers).json()
    assert [(x["role"], x["content"], x["state"]) for x in detail["messages"]] == [
        ("user", content.strip(), "complete"),
        ("assistant", "# header\n\n2nd message\n\n## small header", "complete"),
    ]
    assert (
        client.patch(
            f"{BASE}/{chat_id}", headers=headers, json={"title": " "}
        ).status_code
        == 422
    )
    assert client.delete(f"{BASE}/{chat_id}", headers=headers).status_code == 200
    assert not db.exec(
        select(ChatMessage).where(ChatMessage.chat_id == uuid.UUID(chat_id))
    ).all()


def test_blank_send_no_writes(
    client: TestClient, db: Session, normal_user_token_headers
):
    before = list(db.exec(select(Chat.id)).all())
    result = client.post(
        f"{BASE}/messages/stream",
        headers=normal_user_token_headers,
        json={"content": " \n\t "},
    )
    assert result.status_code == 422
    assert list(db.exec(select(Chat.id)).all()) == before


def test_migration_constraints(db: Session):
    schema = inspect(db.get_bind())
    assert {"chat", "chatmessage"}.issubset(schema.get_table_names())
    assert any(x["name"] == "ix_chat_history" for x in schema.get_indexes("chat"))
    assert any(
        x["name"] == "uq_chatmessage_position"
        for x in schema.get_unique_constraints("chatmessage")
    )
    assert schema.get_foreign_keys("chatmessage")[0]["options"]["ondelete"] == "CASCADE"
    assert schema.get_foreign_keys("chat")[0]["options"]["ondelete"] == "CASCADE"
