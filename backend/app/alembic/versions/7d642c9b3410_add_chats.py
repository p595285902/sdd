"""Add private chats and ordered conversation messages.

Revision ID: 7d642c9b3410
Revises: fe56fa70289e
"""

import sqlalchemy as sa
from alembic import op

revision = "7d642c9b3410"
down_revision = "fe56fa70289e"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "chat",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("owner_id", sa.Uuid(), nullable=False),
        sa.Column("title", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("latest_user_message_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["owner_id"], ["user.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_chat_history", "chat", ["owner_id", sa.text("latest_user_message_at DESC"), sa.text("id DESC")])
    op.create_table(
        "chatmessage",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("chat_id", sa.Uuid(), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("role", sa.String(), nullable=False),
        sa.Column("content", sa.Text(), nullable=False),
        sa.Column("state", sa.String(), nullable=False),
        sa.ForeignKeyConstraint(["chat_id"], ["chat.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("chat_id", "position", name="uq_chatmessage_position"),
        sa.CheckConstraint("role IN ('user', 'assistant')", name="ck_chatmessage_role"),
        sa.CheckConstraint("state IN ('streaming', 'complete', 'interrupted')", name="ck_chatmessage_state"),
    )


def downgrade():
    op.drop_table("chatmessage")
    op.drop_index("ix_chat_history", table_name="chat")
    op.drop_table("chat")
