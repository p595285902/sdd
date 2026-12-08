"""Add owned chats and ordered chat messages.

Revision ID: a7c3e1b9d204
Revises: fe56fa70289e
"""

from alembic import op
import sqlalchemy as sa
import sqlmodel.sql.sqltypes

revision = "a7c3e1b9d204"
down_revision = "fe56fa70289e"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "chat",
        sa.Column("title", sqlmodel.sql.sqltypes.AutoString(length=255), nullable=False),
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("owner_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("latest_user_message_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["owner_id"], ["user.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_chat_owner_latest_user_message_id",
        "chat",
        ["owner_id", sa.text("latest_user_message_at DESC"), sa.text("id DESC")],
    )
    op.create_table(
        "chatmessage",
        sa.Column("sequence", sa.Integer(), nullable=False),
        sa.Column("role", sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column("content", sa.Text(), nullable=False),
        sa.Column("state", sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("chat_id", sa.Uuid(), nullable=False),
        sa.ForeignKeyConstraint(["chat_id"], ["chat.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("chat_id", "sequence", name="uq_chatmessage_chat_sequence"),
        sa.CheckConstraint("sequence > 0", name="ck_chatmessage_sequence_positive"),
        sa.CheckConstraint("role IN ('user', 'response')", name="ck_chatmessage_role"),
        sa.CheckConstraint(
            "state IN ('streaming', 'complete', 'interrupted')",
            name="ck_chatmessage_state",
        ),
    )


def downgrade() -> None:
    op.drop_table("chatmessage")
    op.drop_index("ix_chat_owner_latest_user_message_id", table_name="chat")
    op.drop_table("chat")
