## Why

Users need a desktop workspace for private, persistent chats with streamed Markdown responses. The application currently has authentication and item management but no Develop page or saved-chat capability.

## What Changes

- Add an authenticated **Develop** page with three workspace panels: chat history on the left, conversation/composer in the middle, and an empty context panel on the right. Existing application navigation remains outside these panels; mobile adaptation is out of scope.
- Show the latest 10 owned chats and fetch 10 more at the end of history. Order by latest user-message time, with stable tie-breaking; renaming does not change that order.
- Make **New Chat** open the new chat view without saving anything. The first valid submitted user message creates the chat and sets its title to the first 20 Unicode code points of its trimmed text, or the full text if shorter.
- Support rename and confirmed deletion. Cancelling preserves the chat; deleting the current chat returns to the new chat view.
- Send using Enter or the send icon; Shift+Enter inserts a newline and input-method composition does not submit. Align user messages right and streamed Markdown responses left.
- Stream the deterministic response `# header`, `2nd message`, and `## small header` over two seconds, with Markdown paragraph separation. No model integration is included.
- Persist chats, conversation order, completed responses, and interrupted-response state on the server. Clearing browser cache/cookies/site storage does not lose them after signing in to the same account.
- Enforce ownership for history, conversation reads, rename, delete, and user-message submission, including for administrators. Cover loading, empty, validation, failure/retry, cancellation, and account-switch states.

## Capabilities

### New Capabilities

- `develop-chat`: The complete desktop Develop page, including private chat history, conversation/composer, deterministic streaming, persistence, and the empty context panel.

### Modified Capabilities

None; `openspec/specs/` contains no existing capability specs.

## Impact

- Frontend: authenticated route/layout and sidebar navigation, private history/conversation queries, composer, dialogs, fetch-based streaming, and an explicitly declared safe Markdown renderer.
- Backend/database: owned Chat and ChatMessage persistence, Alembic migration/cascades/indexes, authenticated chat APIs, and deterministic streaming. Existing User/Item behavior remains unchanged.
- API client: regenerate through the existing OpenAPI/client workflow; do not hand-edit generated files.
- Acceptance tests: extend the existing JavaScript Cucumber/Playwright project with Develop step definitions and a page object; retain effective-spec extraction, isolated application lifecycle, and HTML reporting.
- Planning assumptions: “entered” means submitted, not merely typed; desktop means the supported layout rather than an explicit mobile-access ban; the history order and Unicode/whitespace rules above resolve unspecified details.
