'use strict';

const { Given, When, Then } = require('@cucumber/cucumber');

Given('the user is using a desktop browser', async function () { await this.pages.develop.desktop(); });
Given('the user is signed in', async function () { await this.pages.develop.signIn(); });
Given('the user has {int} chats in stable latest-user-message order', function (count) { this.pages.develop.seedChats(count); });
Given('the newest existing chat is titled {string}', function (title) { this.pages.develop.titleNewest(title); });
Given('the user has a chat titled {string} with a saved conversation', function (title) { this.pages.develop.savedConversation(title); });
When('the user opens the Develop page', async function () { await this.pages.develop.open(); });
Then('chat history is on the left and the conversation is in the middle', async function () { await this.pages.develop.assertLayout(); });
Then('the empty context panel is on the right', async function () { await this.pages.develop.assertEmptyContext(); });
Then('the user sees the new chat view', async function () { await this.pages.develop.assertNewChat(); });
Then('chat history shows the latest {int} chats in stable order without duplicates', async function (count) { await this.pages.develop.assertHistory(count); });
When('the user scrolls to the end of chat history', async function () { await this.pages.develop.scrollHistory(); });
Then('chat history shows all {int} chats without duplicates and no further page is requested', async function (count) { await this.pages.develop.assertFinalHistory(count); });
When('the user selects the chat titled {string}', async function (title) { await this.pages.develop.selectChat(title); });
Then("the user sees that chat's saved conversation", async function () { await this.pages.develop.assertSavedConversation(); });

When('the user submits {string} using the send icon', async function (text) { await this.pages.develop.submitText(text); });
Then('the submitted user message is aligned on the right', async function () { await this.pages.develop.assertUserAlignment(); });
Then('one response grows on the left with {string}, {string}, and {string} in that order over two seconds', async function (first, second, third) { await this.pages.develop.assertGrowingResponse(first, second, third); });
Then('the response renders {string} as a level-one heading, {string} as a paragraph, and {string} as a level-two heading', async function (heading, paragraph, subheading) { await this.pages.develop.assertMarkdown(heading, paragraph, subheading); });
Then('the chat titled {string} is first in chat history', async function (title) { await this.pages.develop.assertFirst(title); });

When('the user clicks {string}', async function (name) { await this.pages.develop.clickControl(name); });
Then('the user sees the new chat view without creating a saved chat', async function () { await this.pages.develop.assertNewWithoutSaving(); });
When('the user types {string} into the composer', async function (text) { await this.pages.develop.typeDraft(text); });
Then('no new chat has been added to chat history', async function () { await this.pages.develop.assertNoAddedChat(); });
When('the user submits the composer using Enter', async function () { await this.pages.develop.submitEnter(); });
Then('exactly one new chat titled {string} appears first in chat history', async function (title) { await this.pages.develop.assertOneNewChat(title); });
When('the response finishes', async function () { await this.pages.develop.responseFinished(); });

When('the user renames the current chat to {string}', async function (title) { await this.pages.develop.renameCurrent(title); });
Then('chat history shows {string} in the same position', async function (title) { await this.pages.develop.assertSamePosition(title); });
Then('the current chat is titled {string}', async function (title) { await this.pages.develop.assertCurrentTitle(title); });

When('the user clears browser cache, cookies, and site storage and refreshes the page', async function () { await this.pages.develop.resetBrowser(); });
Then('the user is asked to sign in', async function () { await this.pages.develop.assertSignInRequired(); });
When('the user signs in to the same account and opens the Develop page', async function () { await this.pages.develop.signInSameAccount(); });
Then('chat history still contains {string}', async function (title) { await this.pages.develop.assertHistoryContains(title); });
Then('the conversation contains the two submitted user messages and their two completed responses in order', async function () { await this.pages.develop.assertPersistedConversation(); });
Then('saved user messages are aligned on the right and saved Markdown responses are aligned on the left', async function () { await this.pages.develop.assertSavedAlignment(); });

When('the user requests deletion of the current chat', async function () { await this.pages.develop.requestCurrentDeletion(); });
Then('a confirmation dialog identifies the chat to be deleted', async function () { await this.pages.develop.assertDeletionDialog(); });
When('the user confirms deletion', async function () { await this.pages.develop.confirmDeletion(); });
Then('{string} is removed from chat history', async function (title) { await this.pages.develop.assertAbsent(title); });
When('the user refreshes the Develop page', async function () { await this.pages.develop.refresh(); });
Then('chat history does not contain {string}', async function (title) { await this.pages.develop.assertAbsent(title); });

Given('another user has a chat titled {string} with a saved conversation', async function (title) { await this.pages.develop.createOtherUser(title); });
Given('the other user is an administrator', function () { this.pages.develop.makeOtherAdmin(); });
When('the user opens the Develop page while chat history is delayed', async function () { await this.pages.develop.openWithDelayedHistory(); });
Then('chat history shows a loading state rather than an empty result', async function () { await this.pages.develop.assertHistoryLoading(); });
When('the chat-history request fails', async function () { await this.pages.develop.failDelayedHistory(); });
Then('chat history shows an error with a retry action', async function () { await this.pages.develop.assertHistoryError(); });
When('the user retries loading chat history successfully', async function () { await this.pages.develop.retryHistory(); });
When('the user scrolls to the end of chat history while the next page fails', async function () { await this.pages.develop.failNextHistory(); });
Then('the existing {int} chats remain visible with a retry action', async function (count) { await this.pages.develop.assertRetainedHistory(count); });
When('the user retries loading the next history page successfully', async function () { await this.pages.develop.retryHistory(); });

When('the user attempts to submit whitespace-only text using Enter and the send icon', async function () { await this.pages.develop.blankSubmission(); });
Then('no chat, user message, or response is created', async function () { await this.pages.develop.assertNoSubmission(); });
When('the user inserts a newline in the composer using Shift+Enter', async function () { await this.pages.develop.insertNewline(); });
Then('the composer contains the newline without submitting a user message', async function () { await this.pages.develop.assertNewline(); });
When('the user presses Enter while input-method composition is active', async function () { await this.pages.develop.composingEnter(); });
Then('no user message is submitted', async function () { await this.pages.develop.assertNoSubmission(); });
When('the user finishes input-method composition', async function () { await this.pages.develop.finishComposition(); });

When('the user attempts to rename the current chat to whitespace-only text', async function () { await this.pages.develop.blankRename(); });
Then('a title validation error is shown and the title remains {string}', async function (title) { await this.pages.develop.assertBlankTitle(title); });
When('the user enters a different title and cancels renaming', async function () { await this.pages.develop.cancelRename(); });
When('the user cancels deletion', async function () { await this.pages.develop.cancelDeletion(); });
Then('the current chat and its conversation are unchanged', async function () { await this.pages.develop.assertUnchanged(); });

When('the user renames the current chat while saving the title fails', async function () { await this.pages.develop.failedRename(); });
Then('the existing title remains visible with an error', async function () { await this.pages.develop.assertRenameFailed(); });
When('the user requests deletion of the chat titled {string}', async function (title) { await this.pages.develop.requestNamedDeletion(title); });
When('the user confirms deletion while the request fails', async function () { await this.pages.develop.failedDeletion(); });
Then('the chat remains in chat history with an error and the current conversation is unchanged', async function () { await this.pages.develop.assertDeletionFailed(); });
When('the user retries deletion successfully', async function () { await this.pages.develop.confirmDeletion(); });

When('the user submits {string} while saving the user message fails', async function (text) { await this.pages.develop.failedSubmission(text); });
Then('an error is shown and the draft is retained without creating a chat or response', async function () { await this.pages.develop.assertRetainedDraft(); });
When('the user manually retries submitting the retained draft successfully', async function () { await this.pages.develop.retryDraft(); });

When('the user selects another owned chat while loading its conversation fails', async function () { await this.pages.develop.failedConversation(); });
Then("a conversation error with a retry action is shown without another chat's messages", async function () { await this.pages.develop.assertConversationFailed(); });
When('the user retries loading that conversation successfully', async function () { await this.pages.develop.retryConversation(); });

Then('further user-message submission is disabled while the response is streaming', async function () { await this.pages.develop.assertStreamingDisabled(); });
When('the user attempts to submit again using Enter and the send icon during streaming', async function () { await this.pages.develop.attemptDuplicate(); });
Then('only one user message and one response are created for that submission', async function () { await this.pages.develop.assertOneSubmission(); });
When('the response stream fails after its first chunk', async function () { await this.pages.develop.interruptStream(); });
Then('the saved user message remains visible with an interrupted response and an error', async function () { await this.pages.develop.assertInterrupted(); });
When('the user refreshes the Develop page and reopens that chat', async function () { await this.pages.develop.reloadInterrupted(); });
Then('the saved user message and interrupted response remain without claiming completion', async function () { await this.pages.develop.assertInterrupted(false); });

When('the user selects a different owned chat before the response finishes', async function () { await this.pages.develop.switchDuringStream(); });
Then('the selected conversation is unaffected by late chunks from the previous chat', async function () { await this.pages.develop.assertLateChunksIsolated(); });

When("the user attempts to view, rename, delete, or submit a user message to the other user's chat by its identifier", async function () { await this.pages.develop.attemptPrivateOperations(); });
Then("every operation is rejected without revealing or changing the other user's chat or conversation", async function () { await this.pages.develop.assertPrivateRejected(); });

When('the user signs out and signs in as the other user in the same browser', async function () { await this.pages.develop.switchAccount(); });
Then("chat history contains only the other user's chats and no previous user's conversation is displayed", async function () { await this.pages.develop.assertOtherAccountOnly(); });
When("the user attempts to view, rename, delete, or submit a user message to the previous user's chat by its identifier", async function () { await this.pages.develop.attemptPrivateOperations(true); });
Then("every operation is rejected without revealing or changing the previous user's chat or conversation", async function () { await this.pages.develop.assertPrivateRejected(); });

Then('chat history shows an empty state and no further page is requested', async function () { await this.pages.develop.assertEmptyHistory(); });

When('the user signs out and opens the Develop page', async function () { await this.pages.develop.logoutAndOpen(); });
When('the signed-out user attempts to list chats, view a conversation, rename a chat, delete a chat, or submit a user message', async function () { await this.pages.develop.signedOutOperations(); });
Then('every operation requires authentication without returning chat data', async function () { await this.pages.develop.assertAuthenticationRequired(); });
