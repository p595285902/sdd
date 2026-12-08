'use strict';

const { runBackend } = require('./app-lifecycle');

// Trusted fixture program, executed only in the isolated acceptance container.
const SCRIPT = `
import json, sys, uuid
from datetime import datetime, timezone, timedelta
from sqlmodel import Session, select
from app.core.db import engine
from app.models import Chat, ChatMessage, User
args = json.load(sys.stdin)
with Session(engine) as session:
    owner_id = uuid.UUID(args['owner_id'])
    if args['action'] == 'seed':
        base = datetime(2025, 1, 1, tzinfo=timezone.utc)
        rows = []
        for i in range(args['count']):
            stamp = base - timedelta(minutes=i // 3)
            chat = Chat(owner_id=owner_id, title=f'Fixture chat {i + 1}', latest_user_message_at=stamp)
            session.add(chat)
            rows.append(chat)
        session.commit()
    elif args['action'] == 'rename':
        chat = session.exec(select(Chat).where(Chat.id == uuid.UUID(args['chat_id']), Chat.owner_id == owner_id)).one()
        chat.title = args['title']
        session.add(chat)
        session.commit()
    elif args['action'] == 'admin':
        owner = session.get(User, owner_id)
        owner.is_superuser = True
        session.add(owner)
        session.commit()
    elif args['action'] == 'conversation':
        chat = session.exec(select(Chat).where(Chat.id == uuid.UUID(args['chat_id']), Chat.owner_id == owner_id)).one()
        for sequence, (role, text) in enumerate([('user', 'Saved question'), ('response', 'Saved answer')], start=1):
            session.add(ChatMessage(chat_id=chat.id, sequence=sequence, role=role, content=text, state='complete'))
        session.commit()
    rows = session.exec(select(Chat).where(Chat.owner_id == owner_id).order_by(Chat.latest_user_message_at.desc(), Chat.id.desc())).all()
    print(json.dumps([Chat.model_validate(row).model_dump(mode='json', exclude={'messages', 'owner'}) for row in rows]))
`;

function fixture(action, ownerId, values = {}) {
  return runBackend(SCRIPT, { action, owner_id: ownerId, ...values });
}

module.exports = { fixture };
