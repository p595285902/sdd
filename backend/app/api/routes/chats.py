import asyncio
import base64
import binascii
import json
import uuid
from collections.abc import AsyncIterator
from datetime import datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import StreamingResponse
from sqlmodel import Session, col, func, select

from app.api.deps import CurrentUser, SessionDep
from app.core.db import engine
from app.models import (
    Chat,
    ChatDetail,
    ChatMessage,
    ChatMessagePublic,
    ChatPublic,
    ChatRename,
    ChatSend,
    ChatsPublic,
    Message,
    get_datetime_utc,
)

router = APIRouter(prefix="/chats", tags=["chats"])
CHUNKS = ("# header", "\n\n2nd message", "\n\n## small header")


def owned_chat(
    session: Session, owner_id: uuid.UUID, chat_id: uuid.UUID, *, lock: bool = False
) -> Chat:
    statement = select(Chat).where(Chat.id == chat_id, Chat.owner_id == owner_id)
    if lock:
        statement = statement.with_for_update()
    chat = session.exec(statement).first()
    if chat is None:
        raise HTTPException(status_code=404, detail="Chat not found")
    return chat


def encode_cursor(chat: Chat) -> str:
    return base64.urlsafe_b64encode(
        json.dumps([chat.latest_user_message_at.isoformat(), str(chat.id)]).encode()
    ).decode()


@router.get("", response_model=ChatsPublic)
def read_chats(
    session: SessionDep,
    current_user: CurrentUser,
    cursor: str | None = None,
    limit: Annotated[int, Query(ge=1, le=10)] = 10,
) -> ChatsPublic:
    statement = select(Chat).where(Chat.owner_id == current_user.id)
    if cursor:
        try:
            timestamp, identifier = json.loads(
                base64.urlsafe_b64decode(cursor.encode())
            )
            if not isinstance(timestamp, str) or not isinstance(identifier, str):
                raise ValueError("Cursor values must be strings")
            timestamp = datetime.fromisoformat(timestamp)
            identifier = uuid.UUID(identifier)
            if timestamp.tzinfo is None:
                raise ValueError("Cursor requires timezone")
        except ValueError, TypeError, binascii.Error, UnicodeError:
            raise HTTPException(status_code=422, detail="Invalid history cursor")
        statement = statement.where(
            (Chat.latest_user_message_at < timestamp)
            | ((Chat.latest_user_message_at == timestamp) & (Chat.id < identifier))
        )
    rows = session.exec(
        statement.order_by(
            col(Chat.latest_user_message_at).desc(), col(Chat.id).desc()
        ).limit(limit + 1)
    ).all()
    page = rows[:limit]
    return ChatsPublic(
        data=[ChatPublic.model_validate(chat) for chat in page],
        next_cursor=encode_cursor(page[-1]) if len(rows) > limit else None,
    )


@router.get("/{chat_id}", response_model=ChatDetail)
def read_chat(
    session: SessionDep, current_user: CurrentUser, chat_id: uuid.UUID
) -> ChatDetail:
    chat = owned_chat(session, current_user.id, chat_id)
    messages = session.exec(
        select(ChatMessage)
        .where(ChatMessage.chat_id == chat_id)
        .order_by(col(ChatMessage.position))
    ).all()
    return ChatDetail(
        **ChatPublic.model_validate(chat).model_dump(),
        messages=[ChatMessagePublic.model_validate(message) for message in messages],
    )


@router.patch("/{chat_id}", response_model=ChatPublic)
def rename_chat(
    session: SessionDep, current_user: CurrentUser, chat_id: uuid.UUID, body: ChatRename
) -> Chat:
    chat = owned_chat(session, current_user.id, chat_id, lock=True)
    chat.title = body.title
    session.add(chat)
    session.commit()
    session.refresh(chat)
    return chat


@router.delete("/{chat_id}", response_model=Message)
def delete_chat(
    session: SessionDep, current_user: CurrentUser, chat_id: uuid.UUID
) -> Message:
    chat = owned_chat(session, current_user.id, chat_id, lock=True)
    session.delete(chat)
    session.commit()
    return Message(message="Chat deleted")


def event(name: str, data: dict[str, Any]) -> str:
    return f"event: {name}\ndata: {json.dumps(data)}\n\n"


def save_response(
    message_id: uuid.UUID,
    content: str,
    state: Literal["streaming", "complete", "interrupted"],
) -> ChatMessagePublic | None:
    # Each chunk/cleanup owns a short transaction; none spans a stream delay.
    with Session(engine) as session:
        message = session.get(ChatMessage, message_id)
        if message is None:
            return None  # The chat may have been deleted while streaming.
        message.content = content
        message.state = state
        session.add(message)
        session.commit()
        session.refresh(message)
        return ChatMessagePublic.model_validate(message)


@router.post("/messages/stream", response_class=StreamingResponse)
async def send_message(
    session: SessionDep, current_user: CurrentUser, body: ChatSend
) -> StreamingResponse:
    if body.chat_id:
        chat = owned_chat(session, current_user.id, body.chat_id, lock=True)
        pending = session.exec(
            select(ChatMessage).where(
                ChatMessage.chat_id == chat.id, ChatMessage.state == "streaming"
            )
        ).first()
        if pending:
            raise HTTPException(
                status_code=409, detail="A response is already streaming"
            )
    else:
        chat = Chat(owner_id=current_user.id, title=body.content[:20])
        session.add(chat)
        session.flush()
    chat.latest_user_message_at = get_datetime_utc()
    last_position = session.exec(
        select(func.max(ChatMessage.position)).where(ChatMessage.chat_id == chat.id)
    ).one()
    position = (last_position + 1) if last_position is not None else 0
    user_message = ChatMessage(
        chat_id=chat.id, position=position, role="user", content=body.content
    )
    response = ChatMessage(
        chat_id=chat.id,
        position=position + 1,
        role="assistant",
        content="",
        state="streaming",
    )
    session.add(chat)
    session.add(user_message)
    session.add(response)
    session.commit()
    session.refresh(chat)
    session.refresh(user_message)
    session.refresh(response)
    start = {
        "chat": ChatPublic.model_validate(chat).model_dump(mode="json"),
        "user_message": ChatMessagePublic.model_validate(user_message).model_dump(
            mode="json"
        ),
        "response": ChatMessagePublic.model_validate(response).model_dump(mode="json"),
    }
    response_id = response.id
    # Release the read transaction reopened by refresh, before any delay.
    session.rollback()

    async def stream() -> AsyncIterator[str]:
        content = ""
        complete = False
        try:
            yield event("start", start)
            for index, chunk in enumerate(CHUNKS):
                if index:
                    await asyncio.sleep(1)
                content += chunk
                if save_response(response_id, content, "streaming") is None:
                    return
                yield event("delta", {"response_id": str(response_id), "text": chunk})
            saved = save_response(response_id, content, "complete")
            if saved is None:
                return
            complete = True
            yield event("done", {"response": saved.model_dump(mode="json")})
        finally:
            if not complete:
                # Synchronous cleanup is not cancelled by the disconnected request.
                save_response(response_id, content, "interrupted")

    return StreamingResponse(
        stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
