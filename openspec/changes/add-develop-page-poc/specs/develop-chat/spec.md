# develop-chat

Desktop-only Develop page POC. Use the canonical terms in [CONTEXT.md](../../CONTEXT.md): a chat owns a conversation, while chat history lists chats. The right context panel remains empty.

Confirmed behavior: a response is streamed progressively, and chat history is ordered by the latest user message. The fixed response is one Markdown response whose accumulated text is `# header\n\n2nd message\n\n## small header`, streamed over two seconds.

POC defaults: keep the existing authenticated app shell; Enter submits, Shift+Enter inserts a newline, and Enter during input-method composition does not submit. Reject whitespace-only user messages and chat titles. Trim outer whitespace on submission, derive the initial title from the first 20 Unicode code points of that first user message, and use the entire message if shorter. Renames do not affect ordering; ties in latest-user-message time have a stable order. A first submission creates a chat; opening a new chat view does not. Selection need not survive a browser reset: persisted chats remain selectable. Only one user message can be submitted at a time in this page. Leaving a streaming conversation cancels that stream; any saved user message and response progress remain associated with their original chat, with an interrupted response identified as incomplete. Mobile adaptation, real model calls, and automatic stream resumption are outside scope.

## ADDED Requirements

### Requirement: Desktop Develop chat workspace

SHALL

#### Scenario: Manage persistent chats and receive a streamed response

````gherkin
Given the user is using a desktop browser
Given the user is signed in
Given the user has 21 chats with distinct latest-user-message times
Given the newest existing chat is titled "Newest chat"
Given the oldest existing chat is titled "Oldest chat"
When the user opens the Develop page
Then chat history is on the left and the conversation is in the middle
Then the empty context panel is on the right
Then the user sees the new chat view
Then chat history shows the latest 10 chats in latest-user-message order
When the user scrolls to the end of chat history
Then chat history shows the latest 20 chats in latest-user-message order without duplicates
When the user scrolls to the end of chat history
Then chat history shows all 21 chats without duplicates and no further page is requested
When the user selects the chat titled "Oldest chat"
Then the user sees that chat's saved conversation
When the user submits "Continue this chat" using the send icon
Then the submitted user message is aligned on the right
Then one response grows on the left with "# header", "2nd message", and "## small header" in that order over two seconds
Then the response renders "header" as a level-one heading, "2nd message" as a paragraph, and "small header" as a level-two heading
Then the chat titled "Oldest chat" is first in chat history
When the user clicks "New Chat"
Then the user sees the new chat view without creating a saved chat
When the user types "12345678901234567890 extra" into the conversation composer
Then no new chat has been added to chat history
When the user submits the composer using Enter
Then exactly one new chat titled "12345678901234567890" appears first in chat history
When the response finishes
When the user renames the current chat to "Renamed chat"
Then chat history shows "Renamed chat" in the same position
When the user submits "A second user message" using the send icon
When the response finishes
Then the current chat is still titled "Renamed chat"
When the user clears browser cache, cookies, and site storage and refreshes the page
Then the user is asked to sign in
When the user signs in to the same account and opens the Develop page
Then chat history still contains "Renamed chat"
When the user selects the chat titled "Renamed chat"
Then the conversation contains the two submitted user messages and their two completed responses in order
Then saved user messages are aligned on the right and saved Markdown responses are aligned on the left
When the user requests deletion of the current chat
Then a confirmation dialog identifies the chat to be deleted
When the user confirms deletion
Then "Renamed chat" is removed from chat history
Then the user sees the new chat view without creating a saved chat
When the user refreshes the Develop page
Then chat history does not contain "Renamed chat"
````

#### Scenario: Handle validation, failures, and private chat access

````gherkin
Given the user is using a desktop browser
Given the user is signed in
Given the user has 21 chats with distinct latest-user-message times
Given the user has a chat titled "Keep chat" with a saved conversation
Given another user has a chat titled "Private chat" with a saved conversation
# Initial history loading and failure
When the user opens the Develop page while chat history is delayed
Then chat history shows a loading state rather than an empty-history result
When the chat-history request fails
Then chat history shows an error with a retry action
When the user retries loading chat history successfully
Then chat history shows the latest 10 chats in latest-user-message order
# Pagination failure preserves already loaded chats
When the user scrolls to the end of chat history while the next page fails
Then the existing 10 chats remain visible with a retry action
When the user retries loading the next history page successfully
Then chat history shows the latest 20 chats in latest-user-message order without duplicates
# Blank user messages cannot create chats
When the user clicks "New Chat"
When the user attempts to submit whitespace-only text using Enter and the send icon
Then no chat, user message, or response is created
# Composer newline and input-method handling
When the user inserts a newline in the composer using Shift+Enter
Then the composer contains the newline without submitting a user message
When the user presses Enter while input-method composition is active
Then no user message is submitted
When the user finishes input-method composition
# Short first-message title
When the user submits "Hi" using the send icon
When the response finishes
Then the current chat is titled "Hi"
# Blank rename and cancelled rename
When the user attempts to rename the current chat to whitespace-only text
Then a title validation error is shown and the title remains "Hi"
When the user enters a different title and cancels renaming
Then the current chat is still titled "Hi"
# Cancelled deletion
When the user requests deletion of the current chat
Then a confirmation dialog identifies the chat to be deleted
When the user cancels deletion
Then the current chat and its conversation are unchanged
# Deleting a different chat does not clear the current conversation
When the user requests deletion of the chat titled "Keep chat"
When the user confirms deletion
Then "Keep chat" is removed from chat history
Then the current chat is still titled "Hi"
# Rename failure retains the saved title
When the user renames the current chat while saving the title fails
Then the existing title remains visible with an error
# Delete failure retains the chat and conversation
When the user confirms deletion of the current chat while deletion fails
Then the current chat and its conversation remain visible with an error
# First-message save failure preserves the draft
When the user clicks "New Chat"
When the user submits "Retain this draft" while saving the user message fails
Then an error is shown and the draft is retained without creating a chat or response
When the user manually retries submitting the retained draft successfully
When the response finishes
Then exactly one new chat titled "Retain this draft" appears first in chat history
# Conversation loading failure cannot show a different chat's messages
When the user selects another owned chat while loading its conversation fails
Then a conversation error with a retry action is shown without another chat's messages
When the user retries loading that conversation successfully
Then the user sees that chat's saved conversation
# Stream interruption and duplicate submission prevention
When the user submits "Interrupted response" using the send icon
Then further user-message submission is disabled while the response is streaming
When the response stream fails after its first chunk
Then the saved user message remains visible with an interrupted response and an error
When the user refreshes the Develop page and reopens that chat
Then the saved user message and interrupted response remain without claiming completion
# Changing chats while streaming cannot mix conversations
When the user submits "Switch during streaming" using the send icon
When the user selects a different owned chat before the response finishes
Then the selected conversation is unaffected by late chunks from the previous chat
# Ownership applies to history, conversation access, and mutations
Then chat history does not contain "Private chat"
When the user attempts to view, rename, delete, or submit a user message to the other user's chat by its identifier
Then every operation is rejected without revealing or changing the other user's chat or conversation
# Switching accounts cannot reuse another user's cached chats
When the user signs out and signs in as the other user in the same browser
When the user opens the Develop page
Then chat history contains only the other user's chats and no previous user's conversation is displayed
# Signed-out access
When the user signs out and opens the Develop page
Then the user is asked to sign in
When the signed-out user attempts to list chats, view a conversation, rename a chat, delete a chat, or submit a user message
Then every operation requires authentication without returning chat data
````
