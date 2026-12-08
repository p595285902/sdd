## Context

The [proposal](proposal.md), [glossary](CONTEXT.md), and `specs/develop-chat/spec.md` define one complete desktop page with two grouped journeys.

Observed integration points:
- `frontend/src/routes/_layout.tsx` protects routes and supplies application navigation, a 64px header, padded/max-width content, and a footer. `frontend/src/components/Sidebar/AppSidebar.tsx` currently lists Dashboard and Items, plus Admin for superusers.
- `frontend/src/hooks/useAuth.ts` stores the bearer token in localStorage; logout does not clear private query caches. `frontend/src/main.tsx` handles Axios authentication failures, not arbitrary fetch-stream failures.
- `backend/app/models.py` has User/Item, not chat persistence. `backend/app/api/deps.py` supplies `CurrentUser`/`SessionDep`; routers are registered in `backend/app/api/main.py`. Item APIs have a superuser ownership bypass that is unsuitable for private chats.
- The generated client already contains fetch-based SSE infrastructure, but its default retry behavior can replay requests. The frontend manifest declares no Markdown renderer.
- `acceptance-tests/` already provides Cucumber/Playwright, effective-spec extraction, isolated Compose startup, and HTML reporting. Its step directory has only `.gitkeep`; its page objects contain only login.

## Goals / Non-Goals

**Goals:** implement the specified layout, private history/conversations, two-second deterministic streaming, durable state, and all grouped edge cases.

**Non-Goals:** mobile adaptation/access detection, model-provider integration, context-panel functionality, search, attachments, and changing existing User/Item behavior.

## Decisions

### Desktop workspace and client state

Add `frontend/src/routes/_layout/develop.tsx` and a Develop navigation entry. Adjust the parent layout only for Develop so its workspace fills the available desktop area without the existing width cap/footer causing overflow. Keep the global application sidebar outside the three requested panels. Give history and conversation independent scrolling; leave the context panel visibly empty.

Use existing controlled dialog/mutation patterns from `Items/EditItem.tsx` and `Items/DeleteItem.tsx`. New Chat clears selection and drafts without a server insert. Create a chat only on first valid submission; derive its title from trimmed Unicode code points. Rename preserves message-derived history order. Confirmed current-chat deletion clears selection; non-current deletion preserves the current conversation. Failed mutations retain saved state.

This is simpler and more faithful than eagerly saving blank chats or reusing the Items table's client-side pagination.

### Durable data and private APIs

Extend `backend/app/models.py` with Chat and ChatMessage plus request/public schemas:
- Chat: UUID, owner UUID, title, creation time, latest user-message time; indexed owner/order fields.
- ChatMessage: UUID, chat UUID, monotonic per-chat order, user/response role, content, and response state (`streaming`, `complete`, `interrupted`).

Add an Alembic migration after the current `fe56fa70289e` head. Cascade messages on chat deletion and chats on user deletion; cover both self/admin user-deletion paths and existing test cleanup.

Register `backend/app/api/routes/chats.py` under `/api/v1`:

| Endpoint | Contract |
| --- | --- |
| `GET /chats?cursor=...` | Owned chats, fixed page size 10, optional next cursor. |
| `GET /chats/{chat_id}` | Owned chat and ordered conversation. |
| `PATCH /chats/{chat_id}` | Validate and save a nonblank title without reordering. |
| `DELETE /chats/{chat_id}` | Delete an owned chat and its messages. |
| `POST /chats/stream` | Validated text and optional owned chat UUID; persist the user message, then stream its response. |

Every lookup filters by current owner, including for administrators. Foreign and missing identifiers have indistinguishable non-disclosing responses. Authenticate and validate ownership before starting a stream.

Use an opaque keyset cursor over `(latest_user_message_at, id)`, not offset pagination. Sending updates recency; renaming does not. After a send/delete, reset stale cursor pages and refetch; deduplicate IDs. Fixtures include equal timestamps and 23 rows to verify ties and the 10/20/23 boundaries.

### Deterministic stream and safe Markdown

Use FastAPI/Starlette streaming with `text/event-stream` and JSON payloads. Events identify the chat and user-message/response UUIDs, carry text deltas, and signal completion. Emit `# header`, `\n\n2nd message`, `\n\n## small header` at about 0/1/2 seconds. Persist the user message before streaming, update partial response text with short transactions, and mark completion before the terminal event. Do not hold a database transaction across timed waits. On failure/disconnect, preserve partial content and mark interruption.

Use a synchronous in-flight submit guard and disable both send controls while streaming. Never automatically replay the POST: reuse generated SSE infrastructure only with explicit retry suppression and terminal/error handling; otherwise use a small abortable fetch adapter. Regenerate the API client using `scripts/generate-client.sh`; do not hand-edit generated files.

Declare `react-markdown` in the frontend manifest/lockfile rather than relying on leftover installed packages. Render accumulated Markdown immediately, without raw HTML, with explicit heading/paragraph styling. Reuse that renderer for saved responses. This avoids a model dependency and unsafe HTML rendering.

### Loading, authentication, and cancellation

History distinguishes loading, empty, initial error, and next-page error. Manual retries retain existing rows and retry only the failed page. Conversation loading clears the departing conversation; a failed load shows its own retry state, never another chat's messages. Save failure retains the unsent draft and performs no durable insert.

Abort departing streams on New Chat, selection changes, logout, and account switch. Guard callbacks by stream/chat identity so late chunks cannot affect the new selection. Scope query keys by user UUID and clear/cancel private cached state on authentication changes. Handle stream 401/403 explicitly instead of relying on Axios-only hooks. Server state—not browser storage—is authoritative after browser reset.

### Acceptance implementation and test gates

Keep the existing runner, extractor, composition, hooks, and report. Implement steps in `acceptance-tests/step-definitions/develop-chat.js`, delegating selectors, routes, streaming observations, fixture control, and API calls to `acceptance-tests/support/pages/develop-page.js` and support helpers.

Use UUID-distinct accounts per scenario because the database is shared within a suite invocation. Seed deterministic owned chats and an administrator's private chat in the isolated acceptance stack; do not use the development-only PrivateService. Verify access through real authenticated APIs.

Use real login in a browser context without persistent token-injection scripts. Existing World injection restores authentication on every navigation, invalidating reset/logout tests. Replace the browser context for cache/cookie/site-storage reset, keep the same server/database running, and sign in through the existing login page. Update the World HTTP identity when switching users. Streaming observations must inspect incremental browser rendering/network events, not `World.request()`'s whole-body `.text()` result.

The task list supplies exact scenario commands and group verification checkboxes. Follow its group/scenario cadence; final completion requires the full effective suite green with no pending/undefined steps and an HTML report. Do not sync/archive during planning or on a red suite.

## Risks / Trade-offs

- [Cursor invalidation after a new user message] → Reset/refetch pages and deduplicate stable UUIDs; test timestamp ties.
- [POST reconnect creates duplicate chats/messages] → Disable automatic replay and guard both submit paths before starting the request.
- [Partial streams appear completed or leak into another chat] → Persist response state, require the terminal event, abort departures, and enforce identity guards.
- [Browser reset/account switch tests remain falsely authenticated] → Avoid navigation token injectors; replace the context and use real login.
- [Grouped journeys stop at unfinished later steps] → Require the completed group's steps to pass, leave only unimplemented groups pending, and require full green at final completion.

## Migration Plan

1. Apply the new migration in the isolated test stack; verify ownership indexes, cascades, and conversation ordering.
2. Implement APIs and regenerate the client, then integrate the desktop route/Markdown dependency and acceptance steps using the task gates.
3. Verify migrations and existing frontend/backend regressions before deployment. Downgrading drops chat data; take a backup before any destructive rollback.

## Open Questions

None blocking. The proposal records desktop scope, submission timing, title normalization, and history ordering assumptions for review.
