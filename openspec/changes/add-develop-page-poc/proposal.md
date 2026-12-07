## Why

Validate a desktop Develop workspace before committing to a production chat feature. The POC must demonstrate a usable chat interface with deterministic streaming, durable conversations, and per-user isolation without connecting a real model.

## What Changes

- Add an authenticated `develop` page at `/develop` with left chat history, middle conversation, and an empty right context panel. Desktop is the only supported usage; mobile behavior is outside scope.
- Show the latest 10 chats ordered by their most recent user message, and load 10 more when the user scrolls to the end. Renaming does not reorder chat history. Support selecting, renaming, and deleting chats with confirmation; deleting the current chat returns to the new chat view.
- Make **New Chat** open a new chat view without creating a stored chat. The first submitted user message creates the chat and derives its title from its first 20 characters, or the entire message if shorter.
- Submit user messages with Enter or the send icon; align user messages right and responses left, rendering responses as Markdown.
- Stream the fixed response `# header`, `2nd message`, and `## small header` in order over two seconds, with paragraph breaks between chunks.
- Persist chat titles and conversations server-side so clearing browser cache/cookies does not remove them; signing in again restores access.
- Enforce ownership for chat history and every conversation, rename, delete, and send operation, not just by hiding other users' chats in the interface.
- Keep this explicitly a **POC**, with no production model integration, mobile adaptation, or context-panel functionality. Retain the acceptance delta required by the current behavior-driven schema.

## Capabilities

### New Capabilities

- `develop-chat`: The complete desktop Develop page, including chat history, conversations, deterministic streaming, persistence, ownership, validation, and relevant empty/loading/error states. Canonical terms are defined in [CONTEXT.md](CONTEXT.md).

### Modified Capabilities

None. `openspec/specs/` currently contains no source-of-truth capabilities.

## Impact

- Frontend: add `frontend/src/routes/_layout/develop.tsx` and a Develop entry in `frontend/src/components/Sidebar/AppSidebar.tsx`; reuse the authenticated React/TanStack shell and existing dialog patterns. Add three-panel UI, chat history interactions, streamed conversation rendering, and user-scoped query caching.
- Backend/database: extend `backend/app/models.py` with Chat/ChatMessage storage and an Alembic migration; add authenticated chat routes registered in `backend/app/api/main.py`, using existing SQLModel sessions and PostgreSQL. Current source has no chat API or storage.
- Dependencies: add safe Markdown rendering because the frontend has no renderer; reuse existing fetch-based SSE plumbing where suitable, without automatic resend retries. No model SDK, API key, or external model service.
- Acceptance tests: extend the existing JavaScript acceptance project with Develop page objects and step definitions, including real server-backed persistence and cross-user checks. No implementation or test code is changed during this proposal task.
