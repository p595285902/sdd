import asyncio
import base64
import binascii
import json
import uuid
from collections.abc import AsyncIterator
from datetime import UTC
from typing import Annotated, Any, Literal

from anyio import CancelScope
from anyio.to_thread import run_sync
from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import AwareDatetime, BaseModel, ConfigDict
from sqlalchemy.engine import Connection, Engine
from sqlalchemy.exc import SQLAlchemyError
from sqlmodel import Session, col, func, or_, select
from starlette.responses import StreamingResponse
from starlette.types import Receive, Scope, Send

from app.api.deps import CurrentUser, SessionDep
from app.models import (
    Chat,
    ChatConversationPublic,
    ChatMessage,
    ChatMessagePublic,
    ChatPublic,
    ChatRename,
    ChatsPublic,
    ChatStreamRequest,
    ChatStreamStart,
    Message,
    get_datetime_utc,
)

router = APIRouter(prefix="/chats", tags=["chats"])
HISTORY_PAGE_SIZE = 10


class _HistoryCursor(BaseModel):
    model_config = ConfigDict(extra="forbid")

    latest_user_message_at: AwareDatetime
    id: uuid.UUID


def _encode_cursor(chat: Chat) -> str:
    # PostgreSQL preserves timezone information; tolerate naive UTC values from
    # SQLite-backed unit tests without depending on the machine's local timezone.
    timestamp = chat.latest_user_message_at
    if timestamp.tzinfo is None:
        timestamp = timestamp.replace(tzinfo=UTC)
    payload = _HistoryCursor(latest_user_message_at=timestamp, id=chat.id)
    return (
        base64.urlsafe_b64encode(payload.model_dump_json().encode())
        .decode()
        .rstrip("=")
    )


def _decode_cursor(cursor: str) -> _HistoryCursor:
    try:
        payload = base64.b64decode(
            cursor + "=" * (-len(cursor) % 4), altchars=b"-_", validate=True
        )
        return _HistoryCursor.model_validate_json(payload)
    except ValueError, binascii.Error:
        raise HTTPException(status_code=422, detail="Invalid chat cursor") from None


@router.get("", response_model=ChatsPublic)
def read_chats(
    session: SessionDep,
    current_user: CurrentUser,
    cursor: Annotated[str | None, Query(max_length=1024)] = None,
) -> ChatsPublic:
    """Retrieve the next ten owned chats in stable latest-user-message order."""
    statement = select(Chat).where(Chat.owner_id == current_user.id)
    if cursor is not None:
        boundary = _decode_cursor(cursor)
        statement = statement.where(
            or_(
                col(Chat.latest_user_message_at) < boundary.latest_user_message_at,
                (col(Chat.latest_user_message_at) == boundary.latest_user_message_at)
                & (col(Chat.id) < boundary.id),
            )
        )
    statement = statement.order_by(
        col(Chat.latest_user_message_at).desc(), col(Chat.id).desc()
    ).limit(HISTORY_PAGE_SIZE + 1)
    rows = session.exec(statement).all()
    page = rows[:HISTORY_PAGE_SIZE]
    return ChatsPublic(
        data=[ChatPublic.model_validate(chat) for chat in page],
        next_cursor=_encode_cursor(page[-1]) if len(rows) > HISTORY_PAGE_SIZE else None,
    )


def _sse_event(event: str, data: dict[str, Any]) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


def _persist_response(
    bind: Engine | Connection,
    chat_id: uuid.UUID,
    response_id: uuid.UUID,
    content: str | None,
    state: Literal["streaming", "complete", "interrupted"],
) -> bool:
    """One short transaction; never keep a connection across timed waits."""
    with Session(bind) as session:
        response = session.exec(
            select(ChatMessage).where(
                ChatMessage.id == response_id,
                ChatMessage.chat_id == chat_id,
                ChatMessage.state == "streaming",
            )
        ).first()
        if response is None:
            return False
        if content is not None:
            response.content = content
        response.state = state
        session.add(response)
        session.commit()
        return True


async def _response_events(
    request: Request, bind: Engine | Connection, start: ChatStreamStart
) -> AsyncIterator[str]:
    if await request.is_disconnected():
        return
    started_at = asyncio.get_running_loop().time()
    yield _sse_event("start", start.model_dump(mode="json"))
    content = ""
    identifiers = {
        "chat_id": str(start.chat.id),
        "response_id": str(start.response.id),
    }
    for offset, chunk in enumerate(
        ("# header", "\n\n2nd message", "\n\n## small header")
    ):
        await asyncio.sleep(
            max(0, started_at + offset - asyncio.get_running_loop().time())
        )
        if await request.is_disconnected():
            return
        content += chunk
        saved = await run_sync(
            _persist_response,
            bind,
            start.chat.id,
            start.response.id,
            content,
            "streaming",
        )
        if not saved:
            return
        yield _sse_event("delta", {**identifiers, "delta": chunk})
    if await request.is_disconnected():
        return
    saved = await run_sync(
        _persist_response, bind, start.chat.id, start.response.id, None, "complete"
    )
    if saved:
        yield _sse_event("complete", identifiers)


class _ChatStreamingResponse(StreamingResponse):
    def __init__(
        self, request: Request, bind: Engine | Connection, start: ChatStreamStart
    ) -> None:
        super().__init__(
            _response_events(request, bind, start),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )
        self.bind = bind
        self.start = start

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        try:
            await super().__call__(scope, receive, send)
        finally:
            # Wrap the response, not just its generator: cancellation or a send
            # failure can happen before the generator's first iteration. Preserve
            # saved partial content and never overwrite an already complete row.
            with CancelScope(shield=True):
                await run_sync(
                    _persist_response,
                    self.bind,
                    self.start.chat.id,
                    self.start.response.id,
                    None,
                    "interrupted",
                )


@router.post(
    "/stream",
    response_class=StreamingResponse,
    responses={200: {"content": {"text/event-stream": {"schema": {"type": "string"}}}}},
)
def stream_chat(
    request: Request,
    session: SessionDep,
    current_user: CurrentUser,
    body: ChatStreamRequest,
) -> StreamingResponse:
    """Save a submission once, then emit JSON start, delta and complete SSE events."""
    bind = session.get_bind()
    chat: Chat | None
    try:
        if body.chat_id is None:
            chat = Chat(owner_id=current_user.id, title=body.text[:20])
            session.add(chat)
            session.flush()
        else:
            # Serialize sequence allocation for concurrent requests without
            # keeping the row lock during the response stream.
            chat = session.exec(
                select(Chat)
                .where(Chat.id == body.chat_id, Chat.owner_id == current_user.id)
                .with_for_update()
            ).first()
            if chat is None:
                raise HTTPException(status_code=404, detail="Chat not found")
            in_flight = session.exec(
                select(ChatMessage.id).where(
                    ChatMessage.chat_id == chat.id, ChatMessage.state == "streaming"
                )
            ).first()
            if in_flight is not None:
                raise HTTPException(
                    status_code=409, detail="A response is already streaming"
                )
        previous_sequence = (
            session.exec(
                select(func.max(ChatMessage.sequence)).where(
                    ChatMessage.chat_id == chat.id
                )
            ).one()
            or 0
        )
        user_message = ChatMessage(
            chat_id=chat.id,
            sequence=previous_sequence + 1,
            role="user",
            content=body.text,
        )
        response = ChatMessage(
            chat_id=chat.id,
            sequence=previous_sequence + 2,
            role="response",
            content="",
            state="streaming",
        )
        chat.latest_user_message_at = get_datetime_utc()
        session.add_all([chat, user_message, response])
        session.flush()
        start = ChatStreamStart(
            chat=ChatPublic.model_validate(chat),
            user_message=ChatMessagePublic.model_validate(user_message),
            response=ChatMessagePublic.model_validate(response),
        )
        session.commit()
    except SQLAlchemyError:
        session.rollback()
        raise HTTPException(
            status_code=503, detail="Unable to save chat message"
        ) from None
    finally:
        # Authentication and initial save share this dependency session. Release
        # it now rather than letting its request-scoped dependency span the stream.
        session.close()
    return _ChatStreamingResponse(request, bind, start)


@router.delete("/{chat_id}", response_model=Message)
def delete_chat(
    session: SessionDep, current_user: CurrentUser, chat_id: uuid.UUID
) -> Message:
    chat = session.exec(
        select(Chat).where(Chat.id == chat_id, Chat.owner_id == current_user.id)
    ).first()
    if chat is None:
        raise HTTPException(status_code=404, detail="Chat not found")
    session.delete(chat)
    session.commit()
    return Message(message="Chat deleted")


@router.patch("/{chat_id}", response_model=ChatPublic)
def rename_chat(
    session: SessionDep, current_user: CurrentUser, chat_id: uuid.UUID, body: ChatRename
) -> ChatPublic:
    chat = session.exec(
        select(Chat).where(Chat.id == chat_id, Chat.owner_id == current_user.id)
    ).first()
    if chat is None:
        raise HTTPException(status_code=404, detail="Chat not found")
    chat.title = body.title
    session.add(chat)
    session.commit()
    session.refresh(chat)
    return ChatPublic.model_validate(chat)


@router.get("/{chat_id}", response_model=ChatConversationPublic)
def read_chat(
    session: SessionDep, current_user: CurrentUser, chat_id: uuid.UUID
) -> ChatConversationPublic:
    """Retrieve an owned chat and its persisted conversation."""
    chat = session.exec(
        select(Chat).where(Chat.id == chat_id, Chat.owner_id == current_user.id)
    ).first()
    if chat is None:
        # Missing and foreign identifiers must be indistinguishable, even for admins.
        raise HTTPException(status_code=404, detail="Chat not found")
    messages = session.exec(
        select(ChatMessage)
        .where(ChatMessage.chat_id == chat.id)
        .order_by(col(ChatMessage.sequence).asc())
    ).all()
    return ChatConversationPublic(
        chat=ChatPublic.model_validate(chat),
        messages=[ChatMessagePublic.model_validate(message) for message in messages],
    )
