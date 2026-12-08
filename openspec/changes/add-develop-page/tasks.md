First-time setup skipped: `acceptance-tests/` exists and `stack: javascript` is recorded. Keep its extractor, Cucumber configuration, lifecycle hooks, and HTML report.

Implement expressions in `acceptance-tests/step-definitions/develop-chat.js`, delegating UI/API details to `acceptance-tests/support/pages/develop-page.js` and support helpers. Expressions are listed once; reuse them in later groups. This is planning only; implementation requires a separate apply request.

## 2. Step definitions — one task per pending step, grouped by Gherkin case comments

- After each group, run its scenario; check **Verify group** only when all its tasks are implemented and steps pass.
- After each scenario passes, run the full acceptance suite.
- Fix regressions; only unfinished groups/scenarios may remain pending.

Groups through **Delete current chat** use the happy-path command; remaining groups use the non-happy-path command:

```sh
npm --prefix acceptance-tests test -- --name '^Develop desktop happy path$'
npm --prefix acceptance-tests test -- --name '^Develop desktop non-happy path$'
```

### Desktop layout and history

- [x] 2.1 `the user is using a desktop browser` — configure the desktop page-object/browser fixture at 1440×900.
- [x] 2.2 `the user is signed in` — create a distinct account and use real login without navigation token injection.
- [x] 2.3 `the user has {int} chats in stable latest-user-message order` — add Chat/ChatMessage models, indexed/cascading Alembic migration, owner-filtered cursor list API, and deterministic isolated fixtures including timestamp ties; register `backend/app/api/routes/chats.py` in `backend/app/api/main.py` and extend backend test cleanup.
- [x] 2.4 `the newest existing chat is titled {string}` — identify/name the newest fixture without changing recency.
- [x] 2.5 `the user has a chat titled {string} with a saved conversation` — seed/reuse its ordered messages and implement the owned conversation read API.
- [x] 2.6 `the user opens the Develop page` — add `frontend/src/routes/_layout/develop.tsx`, sidebar navigation, private history queries, and normal route-tree regeneration.
- [x] 2.7 `chat history is on the left and the conversation is in the middle` — implement desktop grid/sizing and verify panel geometry within the application layout.
- [x] 2.8 `the empty context panel is on the right` — reserve the empty right panel without controls or placeholder content.
- [x] 2.9 `the user sees the new chat view` — initialize empty selection/conversation/composer state.
- [x] 2.10 `chat history shows the latest {int} chats in stable order without duplicates` — verify owned 10-row pages, timestamp/UUID ordering, and deduplication.
- [x] 2.11 `the user scrolls to the end of chat history` — implement independent history scrolling and guarded next-cursor fetching.
- [x] 2.12 `chat history shows all {int} chats without duplicates and no further page is requested` — stop at the final page and verify request counts.
- [x] 2.13 `the user selects the chat titled {string}` — select by stable UUID and fetch its owned conversation.
- [x] 2.14 `the user sees that chat's saved conversation` — render and assert ordered persisted rows, not a previous chat's cached content.
- [x] 2.15 Verify group

### Send and streamed Markdown

- [x] 2.16 `the user submits {string} using the send icon` — implement composer submission and authenticated `POST /chats/stream`, disable automatic POST retries, and regenerate OpenAPI/client through `scripts/generate-client.sh` without hand-editing generated files.
- [x] 2.17 `the submitted user message is aligned on the right` — render submitted text safely and verify alignment.
- [x] 2.18 `one response grows on the left with {string}, {string}, and {string} in that order over two seconds` — implement JSON SSE start/delta/completion events, 0/1/2-second chunks, accumulating left-aligned content, partial/final persistence with short transactions, and intermediate-render/timing observations.
- [x] 2.19 `the response renders {string} as a level-one heading, {string} as a paragraph, and {string} as a level-two heading` — declare/lock `react-markdown`, disable raw HTML, style Markdown, and assert element semantics.
- [x] 2.20 `the chat titled {string} is first in chat history` — update recency only on send and reset/refetch stale cursor pages.
- [x] 2.21 Verify group

### New chat and title

- [x] 2.22 `the user clicks {string}` — expose New Chat through the page object and clear selection/draft/departing stream.
- [x] 2.23 `the user sees the new chat view without creating a saved chat` — assert the control creates no server row.
- [x] 2.24 `the user types {string} into the composer` — maintain a local unsent draft.
- [x] 2.25 `no new chat has been added to chat history` — verify rendered and persisted history before submission.
- [x] 2.26 `the user submits the composer using Enter` — implement Enter submission with Shift+Enter/composition exclusions.
- [x] 2.27 `exactly one new chat titled {string} appears first in chat history` — atomically save the first user message/chat, derive the title from trimmed Unicode code points, and reconcile the stream's chat UUID once.
- [x] 2.28 `the response finishes` — observe a terminal event/completed persisted response without fixed sleeps.
- [x] 2.29 Verify group

### Rename

- [x] 2.30 `the user renames the current chat to {string}` — implement the controlled dialog and owner-checked nonblank title PATCH.
- [x] 2.31 `chat history shows {string} in the same position` — preserve message-derived history order on rename.
- [x] 2.32 `the current chat is titled {string}` — verify renamed, short, and Unicode-derived titles across the spec's parameterized cases.
- [x] 2.33 Verify group

### Browser-reset persistence

- [x] 2.34 `the user clears browser cache, cookies, and site storage and refreshes the page` — replace the browser context without token injectors while retaining the same application/database stack.
- [x] 2.35 `the user is asked to sign in` — verify protected routing and consistent authentication-failure handling.
- [x] 2.36 `the user signs in to the same account and opens the Develop page` — use the existing login page in the cleared context.
- [x] 2.37 `chat history still contains {string}` — verify server-backed title/history persistence.
- [x] 2.38 `the conversation contains the two submitted user messages and their two completed responses in order` — compare exact saved contents/order after browser reset.
- [x] 2.39 `saved user messages are aligned on the right and saved Markdown responses are aligned on the left` — reuse streamed/saved rendering and verify alignment/Markdown.
- [x] 2.40 Verify group

### Delete current chat

- [x] 2.41 `the user requests deletion of the current chat` — open the destructive-action dialog through intent-level page-object methods.
- [x] 2.42 `a confirmation dialog identifies the chat to be deleted` — show the target title and explicit confirm/cancel actions.
- [x] 2.43 `the user confirms deletion` — call owner-checked DELETE, cascade messages, and clear current selection only after success.
- [x] 2.44 `{string} is removed from chat history` — assert absence in rendered and persisted history.
- [x] 2.45 `the user refreshes the Develop page` — refetch server state through the page object.
- [x] 2.46 `chat history does not contain {string}` — verify persisted deletion and non-disclosure of foreign chats.
- [x] 2.47 Verify group

### History loading and retry

- [x] 2.48 `another user has a chat titled {string} with a saved conversation` — create an isolated second account/private chat and retain its identifiers for real access checks.
- [x] 2.49 `the other user is an administrator` — configure that fixture with administrator privileges without changing primary-user identity.
- [x] 2.50 `the user opens the Develop page while chat history is delayed` — add controlled request delay in page-object network support.
- [x] 2.51 `chat history shows a loading state rather than an empty result` — distinguish loading from an actual empty list.
- [x] 2.52 `the chat-history request fails` — inject a controlled initial-request failure.
- [x] 2.53 `chat history shows an error with a retry action` — implement retained initial error state/manual retry.
- [x] 2.54 `the user retries loading chat history successfully` — clear the fault and exercise retry.
- [x] 2.55 `the user scrolls to the end of chat history while the next page fails` — fail only the requested cursor page.
- [x] 2.56 `the existing {int} chats remain visible with a retry action` — retain prior pages on pagination error.
- [x] 2.57 `the user retries loading the next history page successfully` — retry the same page once without duplicate rows.
- [x] 2.58 Verify group

### Composer and title validation

- [x] 2.59 `the user attempts to submit whitespace-only text using Enter and the send icon` — exercise both controls and validate blank text in UI/API.
- [x] 2.60 `no chat, user message, or response is created` — assert no durable writes or send request.
- [x] 2.61 `the user inserts a newline in the composer using Shift+Enter` — support multiline drafts without sending.
- [x] 2.62 `the composer contains the newline without submitting a user message` — verify draft content and no submission.
- [x] 2.63 `the user presses Enter while input-method composition is active` — exercise composition-aware key handling.
- [x] 2.64 `no user message is submitted` — verify no send during composition.
- [x] 2.65 `the user finishes input-method composition` — complete the controlled composition before normal submission.
- [x] 2.66 Verify group

### Rename and delete cancellation

- [x] 2.67 `the user attempts to rename the current chat to whitespace-only text` — reject blank title input in dialog/API.
- [x] 2.68 `a title validation error is shown and the title remains {string}` — retain the last saved title.
- [x] 2.69 `the user enters a different title and cancels renaming` — discard the unsaved title draft.
- [x] 2.70 `the user cancels deletion` — close the dialog without issuing DELETE.
- [x] 2.71 `the current chat and its conversation are unchanged` — verify retained selection and persisted contents after cancellation/non-current deletion.
- [x] 2.72 Verify group

### Rename and delete failures

- [x] 2.73 `the user renames the current chat while saving the title fails` — inject a failed PATCH without optimistic saved-title replacement.
- [x] 2.74 `the existing title remains visible with an error` — implement retained-title error feedback.
- [x] 2.75 `the user requests deletion of the chat titled {string}` — support a history-row action without changing current selection.
- [x] 2.76 `the user confirms deletion while the request fails` — inject a failed DELETE.
- [x] 2.77 `the chat remains in chat history with an error and the current conversation is unchanged` — retain rows/selection on deletion failure.
- [x] 2.78 `the user retries deletion successfully` — retry the intended target once and refresh history after success.
- [x] 2.79 Verify group

### User-message save failure

- [x] 2.80 `the user submits {string} while saving the user message fails` — inject a failure before durable writes/stream start.
- [x] 2.81 `an error is shown and the draft is retained without creating a chat or response` — retain/restore text and verify no saved rows.
- [x] 2.82 `the user manually retries submitting the retained draft successfully` — exercise explicit retry without automatic replay.
- [x] 2.83 Verify group

### Conversation loading and retry

- [x] 2.84 `the user selects another owned chat while loading its conversation fails` — fail the selected chat's fetch and clear departing messages.
- [x] 2.85 `a conversation error with a retry action is shown without another chat's messages` — implement per-chat loading/error isolation.
- [x] 2.86 `the user retries loading that conversation successfully` — retry the requested UUID and render its saved conversation.
- [x] 2.87 Verify group

### Stream interruption and duplicate submission

- [x] 2.88 `further user-message submission is disabled while the response is streaming` — guard/disable both send paths synchronously.
- [x] 2.89 `the user attempts to submit again using Enter and the send icon during streaming` — exercise duplicate inputs while the first request is active.
- [x] 2.90 `only one user message and one response are created for that submission` — assert request and saved-row counts.
- [x] 2.91 `the response stream fails after its first chunk` — interrupt the real stream after observing a delta.
- [x] 2.92 `the saved user message remains visible with an interrupted response and an error` — retain saved/partial text and mark interruption.
- [x] 2.93 `the user refreshes the Develop page and reopens that chat` — reselect the same saved UUID after reload.
- [x] 2.94 `the saved user message and interrupted response remain without claiming completion` — verify persisted partial content/state.
- [x] 2.95 Verify group

### Changing chats during streaming

- [x] 2.96 `the user selects a different owned chat before the response finishes` — cancel the departing stream and select the other UUID.
- [x] 2.97 `the selected conversation is unaffected by late chunks from the previous chat` — enforce stream/chat identity guards and test late events.
- [x] 2.98 Verify group

### Ownership

- [x] 2.99 `the user attempts to view, rename, delete, or submit a user message to the other user's chat by its identifier` — issue real authenticated requests for every private-chat operation.
- [x] 2.100 `every operation is rejected without revealing or changing the other user's chat or conversation` — verify non-disclosing errors and intact owner data; add `backend/tests/api/routes/test_chats.py` ownership coverage.
- [x] 2.101 Verify group

### Account switching

- [x] 2.102 `the user signs out and signs in as the other user in the same browser` — cancel streams, clear private query state in `frontend/src/hooks/useAuth.ts`, and update browser/World HTTP identity without token injectors.
- [x] 2.103 `chat history contains only the other user's chats and no previous user's conversation is displayed` — scope queries by user UUID and assert cache isolation.
- [x] 2.104 `the user attempts to view, rename, delete, or submit a user message to the previous user's chat by its identifier` — repeat real access checks as the administrator.
- [x] 2.105 `every operation is rejected without revealing or changing the previous user's chat or conversation` — ensure administrator status never bypasses chat ownership.
- [x] 2.106 Verify group

### Empty history

- [x] 2.107 `chat history shows an empty state and no further page is requested` — distinguish the last owned chat's deletion from loading/error and stop pagination.
- [x] 2.108 Verify group

### Signed-out access

- [x] 2.109 `the user signs out and opens the Develop page` — exercise logout and protected navigation in the existing shell.
- [x] 2.110 `the signed-out user attempts to list chats, view a conversation, rename a chat, delete a chat, or submit a user message` — issue all operations without credentials.
- [x] 2.111 `every operation requires authentication without returning chat data` — verify history, conversation, mutation, and stream authentication rejection.
- [x] 2.112 Verify group

## 3. Completion

- [x] 3.1 Run `npm --prefix acceptance-tests test`: every scenario passes, zero pending/undefined steps, HTML report generated at `acceptance-tests/reports/cucumber-report.html`.
- [ ] 3.2 Run existing frontend/backend regressions against isolated test data; add chat API tests for Unicode titles, cursor ties, blank inputs, ownership/administrator denial, conversation order, streaming persistence, and chat/user deletion cascades. Backend: `uv run bash scripts/test.sh` from `backend/`; frontend: `bunx playwright test` from `frontend/`.
- [x] 3.3 Run `npm --prefix acceptance-tests run lint:specs` and `npm --prefix acceptance-tests test -- --dry-run`; verify fresh extraction, both scenarios discovered once, no archived/superseded scenarios, and all steps defined. Preserve `npm --prefix acceptance-tests run test:specs` for source-of-truth regression.
