## Context

This is a POC, not a production model integration. The proposal and `specs/develop-chat/spec.md` define the complete page; [CONTEXT.md](CONTEXT.md) defines Chat, Conversation, Chat history, Current chat, New chat view, User message, Response, and Context panel.

Observed integration points:

- The frontend uses React 19, TanStack Router/Query, Tailwind, Radix dialogs, and a JWT stored in localStorage. `frontend/src/routes/_layout.tsx` protects routes and supplies app navigation, a header, a constrained outlet, and a footer. `frontend/src/components/Sidebar/AppSidebar.tsx` contains ordinary-user navigation.
- Current source has no Develop route, chat models/API, or Markdown renderer. Stale generated Develop assets are not an implementation and must not be reused as source.
- `backend/app/api/deps.py` supplies `CurrentUser` and `SessionDep`. `backend/app/models.py` contains User/Item SQLModel tables backed by PostgreSQL; Alembic handles migrations. Its existing `Message` is an API status schema, so persisted conversation rows must use the distinct name `ChatMessage`.
- Item CRUD/dialog code supplies reusable interaction patterns, but its superuser ownership bypass is inappropriate for private chats.
- Generated client plumbing includes fetch-based SSE support, but its default retry behavior is unsafe for non-idempotent sends. There is no existing application stream.
- `acceptance-tests/` already supplies JavaScript/Cucumber, Playwright, application lifecycle hooks, extraction/composition, and an HTML report. Its step-definitions directory is empty, and its only page object is login. Test token injection currently reruns on navigation and must not invalidate the browser-reset test.

## Goals / Non-Goals

**Goals:**

- Deliver the desktop three-panel page, chat operations, 10-row history pagination, progressive Markdown response, and ownership behavior in the spec.
- Preserve chats and conversations across browser data clearing and login to the same persisted user account.
- Use real authenticated backend streaming with a deterministic two-second mock; prove it renders incrementally rather than revealing a completed response with a browser animation.
- Cover validation, network failures, interrupted responses, and cross-user access without introducing a real model dependency.

**Non-Goals:**

- Mobile adaptation, model providers, prompts/settings, context content, search, attachments, or production scaling.
- Restoring current-chat selection after a browser reset, automatically resuming interrupted responses, or paginating messages within one conversation.
- Reworking unrelated app pages, hand-editing generated assets/clients, or storing chats in localStorage.

## Decisions

### 1. Keep the authenticated shell and add three panels within its outlet

Add `frontend/src/routes/_layout/develop.tsx` with public URL `/develop` and an ordinary-user Develop navigation entry. The app navigation stays outside the three requested panels; chat history is not a replacement for global navigation. Give only the Develop outlet full available width and bounded height if the existing `_layout.tsx` constraints require a route-specific adjustment; preserve other routes' layout.

Use an approximately 240px chat-history panel, flexible conversation panel, and approximately 240px empty context panel. History and conversation scroll independently; the conversation composer remains at the bottom. The context panel has no placeholder text or controls. Validate desktop geometry at 1440×900 without imposing a mobile-access rejection rule.

Alternative: replace the app sidebar with chat history. Rejected because it adds navigation/auth-shell changes beyond the requested page.

### 2. Persist Chat and ChatMessage rows under the existing User

Add SQLModel/API schemas in `backend/app/models.py` and an Alembic migration after `fe56fa70289e_add_created_at_to_user_and_item.py`:

- `Chat`: UUID, server-assigned `owner_id`, title, creation time, and latest-user-message time. Deleting the user cascades to chats.
- `ChatMessage`: UUID, chat UUID, stable per-chat order, role (`user` or `assistant`), content, and response state (`streaming`, `complete`, or `interrupted` for responses). Deleting a chat cascades to its conversation. Use an order constraint/index so retrieval is deterministic.
- Index chat history by owner, descending latest-user-message time, and UUID tie-breaker.

A new chat view has no row. On its first successful send, create the Chat, save the trimmed user message, derive the title once from the first 20 Unicode code points, and create an initially empty streaming response in a short transaction. Later sends never replace a renamed title. Rename trims the title, rejects blank text, and does not update latest-user-message time. Use text columns without an arbitrary POC rename-length restriction.

Alternative: browser-only persistence or reuse Item storage. Rejected because browser clearing must not lose chats and Item semantics/permissions are different.

### 3. Enforce ownership on every chat operation

Add `backend/app/api/routes/chats.py`, registered in `backend/app/api/main.py`, beneath the existing `/api/v1` prefix:

| Operation | Contract |
| --- | --- |
| `GET /chats` | Current user's chats only; default/max page size 10; opaque cursor and `next_cursor` when another page exists. |
| `GET /chats/{chat_id}` | Owned Chat and its ordered Conversation, including response state. |
| `PATCH /chats/{chat_id}` | Rename an owned Chat using a nonblank title. |
| `DELETE /chats/{chat_id}` | Delete an owned Chat and cascade its Conversation. |
| `POST /chats/messages/stream` | Nonblank content and optional owned `chat_id`; absence creates a Chat on first send; returns SSE. |

Resolve chat identifiers using both UUID and current-user owner UUID before returning content, mutating rows, or beginning a stream. Return the same not-found result for missing and foreign chats. No superuser bypass, caller-supplied owner UUID, or unauthenticated stream. Validate direct API calls as well as UI controls.

Alternative: frontend filtering or copying Item's superuser exception. Rejected because either permits private-chat access outside the UI.

### 4. Order history by latest user message and paginate with a cursor

Use descending `(latest_user_message_at, id)` cursor pagination. Sending a user message promotes that chat; response chunks and rename do not reorder it. Fetch the latest 10 initially, append up to 10 on end-of-history intersection, deduplicate IDs, and stop when `next_cursor` is absent. Guard against concurrent next-page requests.

After a send/create/delete, invalidate and refresh loaded history so the client does not keep a cursor from an outdated ordering. Preserve the current chat by UUID, not list position. Initial loading, initial error, and next-page error have distinct states; a next-page failure preserves loaded rows and exposes retry.

Alternative: offset pagination. Rejected because promoting/creating chats while scrolling can repeat or skip records. Arbitrarily concurrent changes from other browser sessions are outside the POC's snapshot guarantees; refresh reestablishes ordering.

### 5. Stream one deterministic response and persist progress

Use FastAPI `StreamingResponse` with SSE events rather than a client-side timer. After saving the user message, emit a `start` event containing the Chat and message identifiers, then three text deltas:

1. At stream start: `# header`.
2. Approximately one second later: `\n\n2nd message`.
3. Approximately two seconds after start: `\n\n## small header`.

These form one response, not three response bubbles. Persist each accumulated delta with short-lived database operations before emitting it, then mark the response complete before a terminal `done` event. Do not hold an open transaction across delays. The normal stream duration targets 2000ms; timing checks allow scheduling/network jitter while requiring intermediate rendering before completion.

Consume the authenticated POST stream via existing SSE plumbing with automatic retry explicitly disabled, or a small bearer-aware fetch adapter if the generated helper cannot guarantee that behavior. Regenerate OpenAPI/SDK with `scripts/generate-client.sh` when API schemas change; do not modify generated client internals. Handle fetch 401/403 explicitly, since the global Axios error handler does not handle them.

Only one send is enabled in the page at a time. An `AbortController` and stream/chat identity guard stop updates after selecting another chat, clicking New Chat, deleting the current chat, signing out, or unmounting. On stream failure/cancellation, preserve committed content and mark the response interrupted in cleanup using a fresh short database operation; never report partial content as complete. The UI clears its pending state and offers a visible error, without automatic resend/resume. Tests must wait for server-side interruption state before rereading it.

Alternative: persist a complete response and reveal it with a browser timer. Rejected because it does not demonstrate a streamed backend return. Automatic send retry is also rejected because an ambiguous network failure could duplicate user messages; idempotent automatic retry is outside scope.

### 6. Render Markdown safely and isolate account-sensitive client state

Use `react-markdown` without raw-HTML support, plus explicit heading/paragraph styling in the Develop response component. Render user messages as text on the right and responses as Markdown on the left. Keep one response node per saved response while its text accumulates.

Use current-user-UUID-scoped TanStack keys for history and conversations, gate queries until the authenticated user is known, and clear sensitive cached data/selection/streams on sign-out or account change. Update `frontend/src/hooks/useAuth.ts` logout cleanup if needed; do not rely on its current token-only logout. Avoid a previously cached `currentUser` causing queries to use the wrong user key. Login in a fresh browser still retrieves server-side rows; no chat source of truth lives in browser storage.

Alternative: raw HTML/innerHTML or unscoped global chat query keys. Rejected for unsafe rendering and stale account data exposure.

### 7. Extend the existing acceptance project, not its stack

Skip first-time runner setup. Add `acceptance-tests/support/pages/develop-page.js` and `acceptance-tests/step-definitions/develop-chat.js`; keep selectors, routes, API endpoint knowledge, and failure-injection details in page objects/support rather than step definitions. Reuse login and lifecycle hooks.

Seed two persisted test users and 21 chats with deterministic timestamps through authenticated APIs/support fixtures. Use Playwright to observe actual intermediate Markdown rendering, geometry/alignment, confirmation dialogs, pagination, and loading/error states. Use real authenticated API requests for ownership and persistence; never mock authorization. Simulate isolated failed/delayed requests through page-object network controls. Add backend route tests at `backend/tests/api/routes/test_chats.py` for ownership (including superusers), ordering, validation, cascade deletion, and response state.

For browser-reset coverage, create a fresh context with cleared cookies/cache/site storage and no token-injection init script, verify the login requirement, sign in through the real login page, then select the saved chat. Keep the same acceptance application/database stack running; its teardown intentionally deletes test data only after the run.

Run `npm --prefix acceptance-tests test` as the completion gate with zero pending/undefined steps and an HTML report. Spec-stage dry-run undefined steps are the planned implementation work, not a reason to edit source during proposal.

## Risks / Trade-offs

- [Default SSE retries duplicate a non-idempotent send] → Disable automatic retries; a failed pre-save request may be manually retried, while ambiguous failures require refreshing before another send.
- [Interrupted stream retains inconsistent response state] → Persist each chunk, use cleanup to mark interruption, and test rereading after disconnect. Recovery from a worker crash during a stream is outside POC scope.
- [Late network results reveal the wrong conversation or account] → User-scoped keys, cache cleanup, query cancellation, and stream/chat identity guards.
- [History reordering invalidates a cursor] → Refresh loaded history after mutations and deduplicate appended rows.
- [Browser reset test silently reinjects authentication] → Use a fresh browser context without the existing token init script and perform real login.
- [Desktop panels crowd the existing shell] → Use route-specific width/height adjustment and verify the three panels at the chosen desktop test viewport.
- [Grouped journeys make later failures harder to reach] → Keep named edge-case comments and implement shared page-object methods with focused supplemental tests; do not split the page spec just for length.
- [Markdown or submitted text is untrusted] → Disable raw HTML and render user text without HTML interpretation.

## Migration Plan

1. During a separately requested implementation task, add the Chat/ChatMessage migration, authenticated router, client schema, and frontend page; keep specs unchanged. Commit or stash spec-zone work before switching zones unless an explicitly allowed POC exception is deliberately used. Never make a mixed-zone commit.
2. Apply Alembic in the isolated acceptance stack, regenerate the client and frontend route tree through their normal tools, and run the full acceptance suite.
3. For a local POC deployment, apply the additive migration before serving the new frontend. Existing User/Item rows and existing routes remain compatible; no data backfill is needed.
4. Roll back the application first. The added tables can remain dormant; explicitly approved downgrade drops only Chat/ChatMessage data. Never delete existing users/items or database volumes as part of application rollback.

## Open Questions

No blocking product questions remain. The streamed response and latest-user-message ordering reflect the user's clarification; other POC defaults are stated explicitly in the spec. Confirm the generated SSE client's retry-disable option during implementation before using it; use the fetch adapter alternative if it cannot be disabled reliably.
