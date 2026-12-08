First-time setup is skipped: `acceptance-tests/` already exists and `stack: javascript` is recorded. Keep its `extract-gherkin.cjs`, `cucumber.cjs`, `openspec-effective-paths.cjs`, `.gherkin-lintrc`, lifecycle hooks, and HTML reporting rather than scaffolding another runner.

Implement the pending Cucumber expressions below in `acceptance-tests/step-definitions/develop-chat.js`, delegating UI/API details to `acceptance-tests/support/pages/develop-page.js` and existing login/support helpers. Quoted values and counts are parameters, so a single definition covers repeated occurrences. Each row identifies one pending definition and the implementation it drives; the spec and design provide the full contract.

Implementation requires a separate apply request; do not modify specs while writing code. Run the full acceptance suite after code changes, fix active-delta failures, and do not declare implementation complete or commit red code. The template's red → green → commit cadence means first expose the intended failure, implement it, and commit only once the full suite is green and the user has authorized committing.

## 2. Step definitions — one task per pending step; each = fails for the right reason → implement → passes → commit

### Desktop, authentication, and persisted fixtures

- [x] 2.1 `the user is using a desktop browser` — configure the Develop page object/browser fixture at 1440×900.
- [x] 2.2 `the user is signed in` — reuse persisted test-user creation and real authentication helpers; keep account identity in the World.
- [x] 2.3 `the user has {int} chats with distinct latest-user-message times` — add Chat/ChatMessage models, indexes/cascades, Alembic migration, owned chat router, and deterministic persisted fixtures; register the router in `backend/app/api/main.py` and add `backend/tests/api/routes/test_chats.py` coverage.
- [x] 2.4 `the newest existing chat is titled {string}` — identify/name the newest fixture through the page-object/support layer.
- [x] 2.5 `the oldest existing chat is titled {string}` — identify/name the oldest fixture without disturbing latest-user-message ordering.
- [x] 2.6 `the user has a chat titled {string} with a saved conversation` — reuse one of the user's seeded chats and retain its expected conversation for assertions.
- [x] 2.7 `another user has a chat titled {string} with a saved conversation` — seed a distinct persisted user/private chat for real cross-user API checks.

### Route, layout, and chat history

- [x] 2.8 `the user opens the Develop page` — add `frontend/src/routes/_layout/develop.tsx`, the AppSidebar Develop entry, and route-specific outlet sizing if needed; regenerate the route tree normally.
- [x] 2.9 `chat history is on the left and the conversation is in the middle` — implement the three-panel grid and verify geometry through the page object.
- [x] 2.10 `the empty context panel is on the right` — reserve an empty right panel without placeholder text or controls.
- [x] 2.11 `the user sees the new chat view` — initialize no current chat and an empty conversation/composer state.
- [x] 2.12 `chat history shows the latest {int} chats in latest-user-message order` — wire authenticated, user-scoped history queries to the 10-row cursor API.
- [x] 2.13 `the user scrolls to the end of chat history` — add an independently scrolling history panel and guarded end-of-list fetching.
- [x] 2.14 `chat history shows the latest {int} chats in latest-user-message order without duplicates` — append pages, deduplicate IDs, and verify ordering.
- [x] 2.15 `chat history shows all {int} chats without duplicates and no further page is requested` — stop fetching without a next cursor and verify request counts.
- [x] 2.16 `the user selects the chat titled {string}` — select by stable chat UUID and fetch the owned conversation.
- [x] 2.17 `the user sees that chat's saved conversation` — render saved ordered ChatMessage rows, with no previous-chat fallback while a new query loads.

### Send, stream, and first-message creation

- [x] 2.18 `the user submits {string} using the send icon` — implement the composer/send control and authenticated POST stream; resolve the SSE helper's retry-disable option or use the explicit fetch adapter, and regenerate OpenAPI/SDK with `scripts/generate-client.sh` without hand-editing generated code.
- [x] 2.19 `the submitted user message is aligned on the right` — render submitted user text safely and verify right alignment.
- [x] 2.20 `one response grows on the left with {string}, {string}, and {string} in that order over two seconds` — implement real backend SSE deltas at approximately 0/1/2 seconds, one accumulating response, short database writes, no automatic send retry, and intermediate-render/timing observations.
- [x] 2.21 `the response renders {string} as a level-one heading, {string} as a paragraph, and {string} as a level-two heading` — add `react-markdown` without raw HTML and explicit response typography; verify rendered element semantics.
- [x] 2.22 `the chat titled {string} is first in chat history` — update latest-user-message time only on send and refresh invalidated history/cursors after promotion.
- [x] 2.23 `the user clicks {string}` — expose the New Chat control through intent-level page-object methods.
- [x] 2.24 `the user sees the new chat view without creating a saved chat` — clear selection/conversation without inserting a Chat; cancel any departing stream.
- [x] 2.25 `the user types {string} into the conversation composer` — maintain a local unsent draft without creating server rows.
- [x] 2.26 `no new chat has been added to chat history` — assert the persisted history is unchanged before first submission.
- [x] 2.27 `the user submits the composer using Enter` — implement Enter submission with Shift+Enter/IME exclusions.
- [x] 2.28 `exactly one new chat titled {string} appears first in chat history` — atomically create the Chat on first send, derive its title from the trimmed first 20 Unicode code points, and use the stream start event to reconcile the new chat without duplicates.
- [x] 2.29 `the response finishes` — observe the terminal completion state and committed response without fixed sleeps.

### Rename, browser reset, and delete

- [x] 2.30 `the user renames the current chat to {string}` — reuse edit-dialog patterns and implement ownership-checked title PATCH.
- [x] 2.31 `chat history shows {string} in the same position` — preserve message-derived history order on rename.
- [x] 2.32 `the current chat is still titled {string}` — verify later sends/cancelled edits do not overwrite a renamed title.
- [x] 2.33 `the user clears browser cache, cookies, and site storage and refreshes the page` — replace the browser context with a genuinely cleared context without token-injection init scripts while retaining the same application/database stack.
- [x] 2.34 `the user is asked to sign in` — verify protected-route behavior and handle stream/API auth failures consistently.
- [x] 2.35 `the user signs in to the same account and opens the Develop page` — authenticate through the login page in the cleared context, then open Develop.
- [x] 2.36 `chat history still contains {string}` — prove server-side title/history persistence after browser reset.
- [x] 2.37 `the conversation contains the two submitted user messages and their two completed responses in order` — verify exact persisted content/order, not a cached browser snapshot.
- [x] 2.38 `saved user messages are aligned on the right and saved Markdown responses are aligned on the left` — reuse the streamed response renderer for saved conversation rows and verify alignment/Markdown.
- [x] 2.39 `the user requests deletion of the current chat` — reuse destructive-dialog interaction patterns.
- [x] 2.40 `a confirmation dialog identifies the chat to be deleted` — show the target chat title and explicit confirm/cancel actions.
- [x] 2.41 `the user confirms deletion` — call the ownership-checked DELETE, cascade messages, and update history only after success.
- [x] 2.42 `{string} is removed from chat history` — verify the deleted chat is absent from rendered and persisted history.
- [x] 2.43 `the user refreshes the Develop page` — refetch server state through the page object.
- [x] 2.44 `chat history does not contain {string}` — verify persisted deletion and non-disclosure of foreign chats.

### History loading and pagination failures

- [x] 2.45 `the user opens the Develop page while chat history is delayed` — add page-object controlled network delay, without mocking authentication.
- [x] 2.46 `chat history shows a loading state rather than an empty-history result` — distinguish loading from an actual empty list.
- [x] 2.47 `the chat-history request fails` — inject a controlled failure through page-object network support.
- [x] 2.48 `chat history shows an error with a retry action` — implement the initial history error state.
- [x] 2.49 `the user retries loading chat history successfully` — clear the injected failure and exercise manual history retry.
- [x] 2.50 `the user scrolls to the end of chat history while the next page fails` — inject failure for the next cursor request only.
- [x] 2.51 `the existing {int} chats remain visible with a retry action` — retain prior pages on a next-page error.
- [x] 2.52 `the user retries loading the next history page successfully` — retry the same page once without duplicate rows.

### Composer and title validation

- [x] 2.53 `the user attempts to submit whitespace-only text using Enter and the send icon` — exercise both controls with blank content and mirror validation in the API.
- [x] 2.54 `no chat, user message, or response is created` — assert whitespace submissions perform no durable writes.
- [x] 2.55 `the user inserts a newline in the composer using Shift+Enter` — support multiline drafts without sending.
- [x] 2.56 `the composer contains the newline without submitting a user message` — verify draft content and no send request.
- [x] 2.57 `the user presses Enter while input-method composition is active` — exercise composition-aware key handling.
- [x] 2.58 `no user message is submitted` — assert composition Enter does not send.
- [x] 2.59 `the user finishes input-method composition` — finish the controlled composition before subsequent composer actions.
- [x] 2.60 `the current chat is titled {string}` — verify a first message shorter than 20 code points uses its full content; add focused Unicode/outer-whitespace title tests.
- [x] 2.61 `the user attempts to rename the current chat to whitespace-only text` — reject blank title changes in both dialog and API.
- [x] 2.62 `a title validation error is shown and the title remains {string}` — preserve the last saved title on validation failure.
- [x] 2.63 `the user enters a different title and cancels renaming` — discard an unsaved title draft.
- [x] 2.64 `the user cancels deletion` — close confirmation without making a DELETE request.
- [x] 2.65 `the current chat and its conversation are unchanged` — assert cancellation preserves selection and persisted conversation.
- [x] 2.66 `the user requests deletion of the chat titled {string}` — support a history-row delete action without selecting that chat; deleting a non-current chat must preserve the current conversation.

### Mutation, conversation, and streaming failures

- [x] 2.67 `the user renames the current chat while saving the title fails` — inject a failed rename and avoid prematurely replacing persisted title state.
- [x] 2.68 `the existing title remains visible with an error` — implement failed-rename feedback and retained title.
- [x] 2.69 `the user confirms deletion of the current chat while deletion fails` — inject a failed delete without losing selection.
- [x] 2.70 `the current chat and its conversation remain visible with an error` — show deletion failure and retain the chat.
- [x] 2.71 `the user submits {string} while saving the user message fails` — fail before durable writes and do not begin a response.
- [x] 2.72 `an error is shown and the draft is retained without creating a chat or response` — restore/retain the draft after the failed pre-save request.
- [x] 2.73 `the user manually retries submitting the retained draft successfully` — exercise an explicit retry after the controlled pre-save failure without automatic resend.
- [x] 2.74 `the user selects another owned chat while loading its conversation fails` — inject an owned-conversation fetch failure and clear the previous chat's displayed messages.
- [x] 2.75 `a conversation error with a retry action is shown without another chat's messages` — render the per-chat error state without stale content.
- [x] 2.76 `the user retries loading that conversation successfully` — recover the requested conversation through its owned API endpoint.
- [x] 2.77 `further user-message submission is disabled while the response is streaming` — disable both submit paths during an in-flight response.
- [x] 2.78 `the response stream fails after its first chunk` — disconnect the real stream after observing its first delta and wait for server-side interruption cleanup.
- [x] 2.79 `the saved user message remains visible with an interrupted response and an error` — retain saved/partial content, mark interruption, and re-enable submission without claiming completion.
- [x] 2.80 `the user refreshes the Develop page and reopens that chat` — select the original chat by saved UUID after reload.
- [x] 2.81 `the saved user message and interrupted response remain without claiming completion` — verify persisted partial content and interrupted response state.
- [x] 2.82 `the user selects a different owned chat before the response finishes` — cancel the departing stream and select the other chat.
- [x] 2.83 `the selected conversation is unaffected by late chunks from the previous chat` — enforce chat/stream identity guards and test late-event rejection.

### Ownership and account changes

- [x] 2.84 `the user attempts to view, rename, delete, or submit a user message to the other user's chat by its identifier` — issue real authenticated requests for each operation via page-object/API support, including the stream endpoint.
- [x] 2.85 `every operation is rejected without revealing or changing the other user's chat or conversation` — assert foreign/missing identifiers have consistent rejection and the owner's data is intact; add backend superuser-isolation tests.
- [x] 2.86 `the user signs out and signs in as the other user in the same browser` — cancel streams and clear account-sensitive cached/selected state, updating `frontend/src/hooks/useAuth.ts` as needed.
- [x] 2.87 `chat history contains only the other user's chats and no previous user's conversation is displayed` — use user-UUID-scoped/gated queries and verify account switching without browser clearing.
- [x] 2.88 `the user signs out and opens the Develop page` — exercise logout and protected navigation in the existing shell.
- [x] 2.89 `the signed-out user attempts to list chats, view a conversation, rename a chat, delete a chat, or submit a user message` — exercise every API operation without credentials.
- [x] 2.90 `every operation requires authentication without returning chat data` — assert authentication rejection for history, conversation, mutations, and stream start.

## 3. Completion

- [x] 3.1 Run `npm --prefix acceptance-tests test`: both journeys pass, every step is defined, no scenarios are pending/skipped, and the HTML report is generated. Run the full suite after each code change; do not finish on red.
- [ ] 3.2 Run the existing frontend/backend regressions against the isolated test database, including `backend/tests/api/routes/test_chats.py`; verify migration/cascade behavior and no unrelated route regression.
  - Blocked: all 71 backend cases pass; frontend regressions have 60 passes and two email timeouts at `frontend/tests/reset-password.spec.ts:32` and `:83`. Direct password-recovery API delivery works, and both failed-test accounts exist. The cause remains unconfirmed; no unrelated signup/password-recovery code has been changed.
- [x] 3.3 Run spec lint and an acceptance dry run to confirm fresh extraction, both scenarios loaded once, no archive paths, and no superseded scenario loaded. Verify source-of-truth-only discovery remains available through `npm --prefix acceptance-tests run test:specs`.
- [x] 3.4 Review the desktop Develop page against the spec: three panels, empty context, both send controls, actual incremental Markdown, history pagination, rename/delete transitions, browser-reset persistence, interrupted streams, and private chat isolation. Mark tasks complete only after verification; do not sync/archive on a red effective suite.
