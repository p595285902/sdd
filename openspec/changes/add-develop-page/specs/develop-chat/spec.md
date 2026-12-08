# develop-chat

Terminology: [Develop Chat glossary](../../CONTEXT.md). Desktop is the supported layout; mobile adaptation is out of scope. The three panels are inside the existing application navigation.

Chat history is ordered by latest user-message time, newest first, with a stable identifier tie-breaker. Rename does not reorder a chat. Only submission creates a chat; its initial title is the first 20 Unicode code points of the trimmed first user message, or all of it if shorter. Later submissions never overwrite a renamed title.

The deterministic response emits `# header`, `\n\n2nd message`, and `\n\n## small header` at approximately 0, 1, and 2 seconds after response streaming starts. The accumulated Markdown is rendered as it arrives and saved in the conversation. An interrupted response retains its saved partial text and is never presented as completed. Ownership checks apply to all users, including administrators.

## ADDED Requirements

### Requirement: Private desktop Develop page

SHALL

#### Scenario: Develop desktop happy path

````gherkin
# Desktop layout and history
Given the user is using a desktop browser
Given the user is signed in
Given the user has 23 chats in stable latest-user-message order
Given the newest existing chat is titled "Recent chat"
Given the user has a chat titled "Recent chat" with a saved conversation
When the user opens the Develop page
Then chat history is on the left and the conversation is in the middle
Then the empty context panel is on the right
Then the user sees the new chat view
Then chat history shows the latest 10 chats in stable order without duplicates
When the user scrolls to the end of chat history
Then chat history shows the latest 20 chats in stable order without duplicates
When the user scrolls to the end of chat history
Then chat history shows all 23 chats without duplicates and no further page is requested
When the user selects the chat titled "Recent chat"
Then the user sees that chat's saved conversation
# Send and streamed Markdown
When the user submits "Reply in Markdown" using the send icon
Then the submitted user message is aligned on the right
Then one response grows on the left with "# header", "2nd message", and "## small header" in that order over two seconds
Then the response renders "header" as a level-one heading, "2nd message" as a paragraph, and "small header" as a level-two heading
Then the chat titled "Recent chat" is first in chat history
# New chat and title
When the user clicks "New Chat"
Then the user sees the new chat view without creating a saved chat
When the user types "Build streaming chat today" into the composer
Then no new chat has been added to chat history
When the user submits the composer using Enter
Then exactly one new chat titled "Build streaming chat" appears first in chat history
When the response finishes
# Rename
When the user renames the current chat to "Renamed chat"
Then chat history shows "Renamed chat" in the same position
When the user submits "Second message" using the send icon
When the response finishes
Then the current chat is titled "Renamed chat"
# Browser-reset persistence
When the user clears browser cache, cookies, and site storage and refreshes the page
Then the user is asked to sign in
When the user signs in to the same account and opens the Develop page
Then chat history still contains "Renamed chat"
When the user selects the chat titled "Renamed chat"
Then the conversation contains the two submitted user messages and their two completed responses in order
Then saved user messages are aligned on the right and saved Markdown responses are aligned on the left
# Delete current chat
When the user requests deletion of the current chat
Then a confirmation dialog identifies the chat to be deleted
When the user confirms deletion
Then "Renamed chat" is removed from chat history
Then the user sees the new chat view
When the user refreshes the Develop page
Then chat history does not contain "Renamed chat"
````

#### Scenario: Develop desktop non-happy path

````gherkin
# History loading and retry
Given the user is using a desktop browser
Given the user is signed in
Given the user has 23 chats in stable latest-user-message order
Given the newest existing chat is titled "Recent chat"
Given the user has a chat titled "Recent chat" with a saved conversation
Given another user has a chat titled "Private chat" with a saved conversation
Given the other user is an administrator
When the user opens the Develop page while chat history is delayed
Then chat history shows a loading state rather than an empty result
When the chat-history request fails
Then chat history shows an error with a retry action
When the user retries loading chat history successfully
Then chat history shows the latest 10 chats in stable order without duplicates
When the user scrolls to the end of chat history while the next page fails
Then the existing 10 chats remain visible with a retry action
When the user retries loading the next history page successfully
Then chat history shows the latest 20 chats in stable order without duplicates
# Composer and title validation
When the user clicks "New Chat"
When the user attempts to submit whitespace-only text using Enter and the send icon
Then no chat, user message, or response is created
When the user inserts a newline in the composer using Shift+Enter
Then the composer contains the newline without submitting a user message
When the user presses Enter while input-method composition is active
Then no user message is submitted
When the user finishes input-method composition
When the user types "Short" into the composer
When the user submits the composer using Enter
When the response finishes
Then the current chat is titled "Short"
When the user clicks "New Chat"
When the user submits "  🙂abcdefghijklmnopqrstuv  " using the send icon
When the response finishes
Then the current chat is titled "🙂abcdefghijklmnopqrs"
# Rename and delete cancellation
When the user attempts to rename the current chat to whitespace-only text
Then a title validation error is shown and the title remains "🙂abcdefghijklmnopqrs"
When the user enters a different title and cancels renaming
Then the current chat is titled "🙂abcdefghijklmnopqrs"
When the user requests deletion of the current chat
Then a confirmation dialog identifies the chat to be deleted
When the user cancels deletion
Then the current chat and its conversation are unchanged
# Rename and delete failures
When the user renames the current chat while saving the title fails
Then the existing title remains visible with an error
When the user requests deletion of the chat titled "Recent chat"
Then a confirmation dialog identifies the chat to be deleted
When the user confirms deletion while the request fails
Then the chat remains in chat history with an error and the current conversation is unchanged
When the user retries deletion successfully
Then "Recent chat" is removed from chat history
Then the current chat and its conversation are unchanged
# User-message save failure
When the user clicks "New Chat"
When the user submits "Retain this draft" while saving the user message fails
Then an error is shown and the draft is retained without creating a chat or response
When the user manually retries submitting the retained draft successfully
When the response finishes
Then exactly one new chat titled "Retain this draft" appears first in chat history
# Conversation loading and retry
When the user selects another owned chat while loading its conversation fails
Then a conversation error with a retry action is shown without another chat's messages
When the user retries loading that conversation successfully
Then the user sees that chat's saved conversation
# Stream interruption and duplicate submission
When the user submits "Interrupted response" using the send icon
Then further user-message submission is disabled while the response is streaming
When the user attempts to submit again using Enter and the send icon during streaming
Then only one user message and one response are created for that submission
When the response stream fails after its first chunk
Then the saved user message remains visible with an interrupted response and an error
When the user refreshes the Develop page and reopens that chat
Then the saved user message and interrupted response remain without claiming completion
# Changing chats during streaming
When the user submits "Switch during streaming" using the send icon
When the user selects a different owned chat before the response finishes
Then the selected conversation is unaffected by late chunks from the previous chat
# Ownership
Then chat history does not contain "Private chat"
When the user attempts to view, rename, delete, or submit a user message to the other user's chat by its identifier
Then every operation is rejected without revealing or changing the other user's chat or conversation
# Account switching
When the user signs out and signs in as the other user in the same browser
When the user opens the Develop page
Then chat history contains only the other user's chats and no previous user's conversation is displayed
When the user attempts to view, rename, delete, or submit a user message to the previous user's chat by its identifier
Then every operation is rejected without revealing or changing the previous user's chat or conversation
# Empty history
When the user selects the chat titled "Private chat"
When the user requests deletion of the current chat
When the user confirms deletion
Then chat history shows an empty state and no further page is requested
Then the user sees the new chat view
# Signed-out access
When the user signs out and opens the Develop page
Then the user is asked to sign in
When the signed-out user attempts to list chats, view a conversation, rename a chat, delete a chat, or submit a user message
Then every operation requires authentication without returning chat data
````
