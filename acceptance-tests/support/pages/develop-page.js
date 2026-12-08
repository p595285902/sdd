'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { expect } = require('@playwright/test');
const { seedChats } = require('../app-lifecycle');

class DevelopPage {
  constructor(world) {
    this.world = world;
    this.historyRequests = [];
    this.sendRequests = [];
    this.deleteRequests = [];
  }

  get page() {
    return this.world.page;
  }

  async useDesktopBrowser() {
    await this.page.setViewportSize({ width: 1440, height: 900 });
  }

  async open() {
    if (this.observedPage !== this.page) {
      this.observedPage = this.page;
      this.page.on('request', request => {
        if (request.method() === 'GET' && new URL(request.url()).pathname === '/api/v1/chats') this.historyRequests.push(request.url());
        if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/v1/chats/messages/stream') this.sendRequests.push(request.url());
        if (request.method() === 'DELETE' && new URL(request.url()).pathname.startsWith('/api/v1/chats/')) this.deleteRequests.push(request.url());
      });
    }
    await this.page.goto('/develop');
    await this.page.getByRole('region', { name: 'Develop workspace' }).waitFor({ state: 'attached' });
  }

  async scrollHistory() {
    const requestCount = this.historyRequests.length;
    const panel = this.page.getByTestId('history-scroll');
    await panel.evaluate(element => {
      element.scrollTop = element.scrollHeight;
      element.dispatchEvent(new Event('scroll'));
    });
    await expect.poll(() => this.historyRequests.length).toBe(requestCount + 1);
  }

  async select(title) {
    const chats = await this.allChats();
    this.currentChat = chats.find(chat => chat.title === title);
    assert.ok(this.currentChat, 'Owned chat must exist: ' + title);
    const row = this.page.getByTestId('history-list').locator(`[data-chat-id="${this.currentChat.id}"]`);
    for (let index = 0; index < Math.ceil(chats.length / 10) && await row.count() === 0; index++) {
      await this.scrollHistory();
    }
    await row.getByRole('button', { name: title, exact: true }).click();
    await expect(this.page.getByTestId('current-chat-title')).toHaveText(title);
    const result = await this.world.request('GET', '/chats/' + this.currentChat.id);
    assert.equal(result.status, 200, result.text);
    this.expectedMessages = result.json.messages;
  }

  async savedConversation() {
    const messages = this.page.getByTestId('conversation-message');
    await expect(messages).toHaveCount(this.expectedMessages.length);
    for (const [index, expected] of this.expectedMessages.entries()) {
      const message = messages.nth(index);
      await expect(message).toHaveAttribute('data-role', expected.role);
      await expect(message).toHaveAttribute('data-state', expected.state);
      await expect(message).toHaveAttribute('data-content', expected.content);
      if (expected.role === 'user') await expect(message.getByTestId('message-content')).toHaveText(expected.content);
      else for (const paragraph of expected.content.split('\n\n')) await expect(message.getByTestId('message-content')).toContainText(paragraph.replace(/^#+ /, ''));
    }
  }

  async submit(text) {
    this.lastSubmittedText = text.trim();
    this.beforeSendChats = await this.allChats();
    this.beforeSendRequestCount = this.sendRequests.length;
    await this.page.getByRole('textbox', { name: 'Conversation composer' }).fill(text);
    await this.observeResponse();
    await this.page.getByRole('button', { name: 'Send message' }).click();
    await expect(this.page.getByTestId('conversation-message').filter({ hasText: text.trim() }).last()).toBeVisible();
  }

  async clickControl(label) {
    assert.equal(label, 'New Chat');
    this.expectedHistoryIds = (await this.allChats()).map(chat => chat.id);
    await this.page.getByRole('button', { name: label, exact: true }).click();
    this.currentChat = null;
    this.expectedMessages = [];
    await expect(this.page.getByTestId('current-chat-title')).toHaveText('New chat');
  }

  async typeDraft(text) {
    this.expectedHistoryIds = (await this.allChats()).map(chat => chat.id);
    await this.page.getByRole('textbox', { name: 'Conversation composer' }).fill(text);
    this.draftText = text;
  }

  async unchangedHistory() {
    assert.deepEqual((await this.allChats()).map(chat => chat.id), this.expectedHistoryIds);
  }

  async emptyUnsavedView() {
    await this.newChatView();
    await this.unchangedHistory();
  }

  async firstChat(title) {
    await expect(this.page.getByTestId('history-list').locator('[data-chat-id]').first()).toHaveText(title);
    const chats = await this.allChats();
    assert.equal(chats[0].title, title);
  }

  async markdownResponse(heading, paragraph, subheading) {
    const response = this.page.locator('[data-testid="conversation-message"][data-role="assistant"]').last();
    await expect(response.getByRole('heading', { name: heading, level: 1, exact: true })).toBeVisible();
    await expect(response.locator('p').filter({ hasText: paragraph })).toHaveText(paragraph);
    await expect(response.getByRole('heading', { name: subheading, level: 2, exact: true })).toBeVisible();
  }

  async responseGrows(first, second, third) {
    const responses = this.page.locator('[data-testid="conversation-message"][data-role="assistant"]');
    await expect(responses.last()).toHaveAttribute('data-state', 'complete');
    await expect(responses).toHaveCount(this.beforeResponseCount + 1);
    const observations = await this.page.evaluate(() => window.responseObservations);
    const texts = [first, first + '\n\n' + second, first + '\n\n' + second + '\n\n' + third];
    const stages = texts.map(text => observations.find(observation => observation.text === text));
    assert.ok(stages.every(Boolean), 'Every intermediate chunk must render: ' + JSON.stringify(observations));
    assert.equal(new Set(stages.map(stage => stage.id)).size, 1);
    assert.equal(stages[0].state, 'streaming');
    assert.equal(stages[1].state, 'streaming');
    assert.ok(stages[0].rendered.includes(first.replace(/^#+ /, '')));
    assert.ok(!stages[0].rendered.includes(second));
    assert.ok(stages[1].rendered.includes(second));
    assert.ok(!stages[1].rendered.includes(third.replace(/^#+ /, '')));
    assert.ok(stages[1].time - stages[0].time >= 700);
    assert.ok(stages[2].time - stages[1].time >= 700);
    const duration = stages[2].time - stages[0].time;
    assert.ok(duration >= 1700 && duration <= 3500, 'Expected two-second growth, got ' + duration);
    assert.equal(this.sendRequests.length, this.beforeSendRequestCount + 1);
    await this.alignedMessage('assistant');
  }

  async rename(title) {
    this.beforeRenameChats = await this.allChats();
    await this.page.getByRole('button', { name: 'Rename chat', exact: true }).click();
    await this.page.getByRole('dialog').getByLabel('Chat title', { exact: true }).fill(title);
    await this.page.getByRole('dialog').getByRole('button', { name: 'Save title' }).click();
    await expect(this.page.getByTestId('current-chat-title')).toHaveText(title.trim());
    this.currentChat.title = title.trim();
  }

  async renamedInSamePosition(title) {
    const chats = await this.allChats();
    assert.deepEqual(chats.map(chat => [chat.id, chat.latest_user_message_at]), this.beforeRenameChats.map(chat => [chat.id, chat.latest_user_message_at]));
    const index = chats.findIndex(chat => chat.id === this.currentChat.id);
    assert.equal(chats[index].title, title);
    await expect(this.page.getByTestId('history-list').locator('[data-chat-id]').nth(index)).toHaveText(title);
  }

  async resetBrowser() {
    this.savedChatUuid = this.currentChat.id;
    const browser = this.world.context.browser();
    assert.ok(browser);
    await this.world.context.close();
    this.world.context = await browser.newContext({ baseURL: this.world.baseUrl, viewport: { width: 1440, height: 900 } });
    assert.deepEqual(await this.world.context.storageState(), { cookies: [], origins: [] });
    this.world.page = await this.world.context.newPage();
    this.world.token = null;
    this.currentChat = null;
    await this.page.goto('/develop');
  }

  async signInRequired() {
    await this.page.waitForURL(this.world.baseUrl + '/login');
    await expect(this.world.pages.login.heading()).toBeVisible();
    assert.equal(await this.page.evaluate(() => localStorage.getItem('access_token')), null);
  }

  async signInSameAccount() {
    const { email, password, user } = this.world.account;
    await this.world.pages.login.submit(email, password);
    await this.page.waitForURL(this.world.baseUrl + '/');
    await this.world.login(email, password);
    const result = await this.world.request('GET', '/users/me');
    assert.equal(result.json.id, user.id);
    await this.open();
  }

  async historyContains(title) {
    const chat = (await this.allChats()).find(chat => chat.title === title);
    assert.ok(chat);
    if (this.savedChatUuid) assert.equal(chat.id, this.savedChatUuid);
    await expect(this.page.getByTestId('history-list').locator(`[data-chat-id="${chat.id}"]`)).toHaveText(title);
  }

  async twoPersistedPairs() {
    const result = await this.world.request('GET', '/chats/' + this.currentChat.id);
    assert.equal(result.status, 200, result.text);
    const expected = this.completedConversations.get(this.savedChatUuid);
    assert.equal(expected.length, 4);
    assert.deepEqual(result.json.messages, expected);
    assert.deepEqual(result.json.messages.map(message => message.role), ['user', 'assistant', 'user', 'assistant']);
    assert.deepEqual(result.json.messages.map(message => message.position), [0, 1, 2, 3]);
    for (const response of result.json.messages.filter(message => message.role === 'assistant')) {
      assert.equal(response.state, 'complete');
      assert.equal(response.content, '# header\n\n2nd message\n\n## small header');
    }
    this.expectedMessages = expected;
    await this.savedConversation();
  }

  async savedAlignmentAndMarkdown() {
    for (const role of ['user', 'assistant']) {
      const count = await this.page.locator(`[data-testid="conversation-message"][data-role="${role}"]`).count();
      assert.equal(count, 2);
      for (let index = 0; index < count; index++) await this.alignedMessage(role, index);
    }
    const responses = this.page.locator('[data-testid="conversation-message"][data-role="assistant"]');
    await expect(responses.getByRole('heading', { name: 'header', level: 1, exact: true })).toHaveCount(2);
    await expect(responses.getByRole('heading', { name: 'small header', level: 2, exact: true })).toHaveCount(2);
    await expect(responses.locator('p').filter({ hasText: '2nd message' })).toHaveCount(2);
  }

  async requestDeletion() {
    this.deletionTarget = this.currentChat;
    this.beforeDeleteHistoryIds = (await this.allChats()).map(chat => chat.id);
    this.beforeDeleteRequestCount = this.deleteRequests.length;
    const result = await this.world.request('GET', '/chats/' + this.currentChat.id);
    this.beforeDeleteConversation = result.json;
    await this.page.getByRole('button', { name: 'Delete chat', exact: true }).click();
    await expect(this.page.getByRole('dialog')).toBeVisible();
  }

  async deletionIdentified() {
    const dialog = this.page.getByRole('dialog');
    await expect(dialog).toContainText(this.deletionTarget.title);
    await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Delete chat', exact: true })).toBeVisible();
  }

  async confirmDeletion() {
    await this.page.getByRole('dialog').getByRole('button', { name: 'Delete chat', exact: true }).click();
    await expect(this.page.getByRole('dialog')).toHaveCount(0);
    this.expectedHistoryIds = this.beforeDeleteHistoryIds.filter(id => id !== this.deletionTarget.id);
    this.deletedChats ??= new Map();
    this.deletedChats.set(this.deletionTarget.title, this.deletionTarget.id);
    if (this.currentChat?.id === this.deletionTarget.id) this.currentChat = null;
    else if (this.currentChat) {
      const result = await this.world.request('GET', '/chats/' + this.currentChat.id);
      assert.deepEqual(result.json, this.beforeDeleteConversation);
      this.expectedMessages = result.json.messages;
      await this.savedConversation();
    }
    await this.unchangedHistory();
    await expect(this.page.getByTestId('history-list').locator(`[data-chat-id="${this.deletionTarget.id}"]`)).toHaveCount(0);
  }

  async historyAbsent(title) {
    const chats = await this.allChats();
    assert.ok(!chats.some(chat => chat.title === title));
    await expect(this.page.getByTestId('history-list').locator('[data-chat-id]')).toHaveCount(Math.min(10, chats.length));
    await expect(this.page.getByTestId('history-list').getByRole('button', { name: title, exact: true })).toHaveCount(0);
    const deletedId = this.deletedChats?.get(title);
    if (deletedId) assert.equal((await this.world.request('GET', '/chats/' + deletedId)).status, 404);
  }

  async refresh() {
    await this.page.reload();
    this.currentChat = null;
    await expect(this.page.getByTestId('current-chat-title')).toHaveText('New chat');
  }

  async openWithDelayedHistory() {
    const gate = new Promise(resolve => { this.releaseHistory = resolve; });
    this.historyRouteMatcher = url => url.pathname === '/api/v1/chats';
    await this.page.route(this.historyRouteMatcher, async route => {
      this.delayedHistoryRequest = route;
      await gate;
      await route.fulfill({ status: 503, json: { detail: 'Controlled history failure' } });
    });
    await this.open();
    await expect.poll(() => Boolean(this.delayedHistoryRequest)).toBe(true);
  }

  async historyLoading() {
    const panel = this.page.getByRole('complementary', { name: 'Chat history' });
    await expect(panel.getByRole('status')).toHaveText('Loading chat history…');
    await expect(panel.getByText('No saved chats', { exact: true })).toHaveCount(0);
    await expect(this.page.getByTestId('history-list')).toBeEmpty();
  }

  async failDelayedHistory() {
    const response = this.page.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/chats' && response.status() === 503);
    this.releaseHistory();
    await response;
  }

  async historyError() {
    const panel = this.page.getByRole('complementary', { name: 'Chat history' });
    await expect(panel.getByRole('alert')).toContainText('Could not load chat history.');
    await expect(panel.getByRole('button', { name: 'Retry chat history', exact: true })).toBeVisible();
    assert.equal(this.historyRequests.length, 1);
  }

  async retryHistory() {
    await this.page.unroute(this.historyRouteMatcher);
    this.releaseHistory = null;
    await this.page.getByRole('button', { name: 'Retry chat history', exact: true }).click();
    await this.showHistory(10);
  }

  async failNextHistoryPage() {
    await this.page.route(url => url.pathname === '/api/v1/chats' && url.searchParams.has('cursor'), route => route.fulfill({ status: 503, json: { detail: 'Controlled pagination failure' } }), { times: 1 });
    await this.scrollHistory();
  }

  async retainedHistoryWithRetry(count) {
    await this.showHistory(count);
    await expect(this.page.getByRole('button', { name: 'Retry next history page', exact: true })).toBeVisible();
    assert.equal(this.historyRequests.length, 3);
  }

  async retryNextHistoryPage() {
    const failedUrl = this.historyRequests.at(-1);
    const before = this.historyRequests.length;
    await this.page.getByRole('button', { name: 'Retry next history page', exact: true }).click();
    await this.showHistory(20);
    assert.equal(this.historyRequests.length, before + 1);
    assert.equal(this.historyRequests.at(-1), failedUrl);
  }

  async databaseSnapshot() {
    const chats = await this.allChats();
    return Promise.all(chats.map(async chat => {
      const result = await this.world.request('GET', '/chats/' + chat.id);
      assert.equal(result.status, 200, result.text);
      return result.json;
    }));
  }

  async attemptBlankSubmission() {
    this.beforeNoSend = await this.databaseSnapshot();
    this.beforeNoSendRequestCount = this.sendRequests.length;
    const composer = this.page.getByRole('textbox', { name: 'Conversation composer' });
    await composer.fill(' \n\t ');
    await composer.press('Enter');
    await this.page.getByRole('button', { name: 'Send message' }).click({ force: true });
    const result = await this.world.request('POST', '/chats/messages/stream', { body: { content: ' \n\t ' } });
    assert.equal(result.status, 422);
  }

  async noRecordsCreated() {
    assert.equal(this.sendRequests.length, this.beforeNoSendRequestCount);
    assert.deepEqual(await this.databaseSnapshot(), this.beforeNoSend);
  }

  async insertNewline() {
    const composer = this.page.getByRole('textbox', { name: 'Conversation composer' });
    await composer.fill('First line');
    await composer.press('End');
    await composer.press('Shift+Enter');
  }

  async newlineWithoutSend() {
    await expect(this.page.getByRole('textbox', { name: 'Conversation composer' })).toHaveValue('First line\n');
    await this.noRecordsCreated();
  }

  async enterDuringComposition() {
    const composer = this.page.getByRole('textbox', { name: 'Conversation composer' });
    await composer.fill('Composed message');
    await composer.dispatchEvent('compositionstart', { data: 'Composed message' });
    await composer.press('Enter');
  }

  async finishComposition() {
    await this.page.getByRole('textbox', { name: 'Conversation composer' }).dispatchEvent('compositionend', { data: 'Composed message' });
  }

  async attemptBlankRename() {
    await this.page.getByRole('button', { name: 'Rename chat', exact: true }).click();
    const dialog = this.page.getByRole('dialog');
    await dialog.getByLabel('Chat title', { exact: true }).fill(' \t ');
    await dialog.getByRole('button', { name: 'Save title' }).click();
    const result = await this.world.request('PATCH', '/chats/' + this.currentChat.id, { body: { title: ' \t ' } });
    assert.equal(result.status, 422);
  }

  async titleValidationError(title) {
    await expect(this.page.getByRole('dialog').getByRole('alert')).toHaveText('Title must not be blank');
    await this.currentTitle(title);
  }

  async cancelRename() {
    const dialog = this.page.getByRole('dialog');
    await dialog.getByLabel('Chat title', { exact: true }).fill('Unsaved title');
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toHaveCount(0);
  }

  async cancelDeletion() {
    await this.page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(this.page.getByRole('dialog')).toHaveCount(0);
    assert.equal(this.deleteRequests.length, this.beforeDeleteRequestCount);
  }

  async unchangedCurrentConversation() {
    await this.currentTitle(this.beforeDeleteConversation.title);
    const result = await this.world.request('GET', '/chats/' + this.currentChat.id);
    assert.deepEqual(result.json, this.beforeDeleteConversation);
    assert.deepEqual((await this.allChats()).map(chat => chat.id), this.beforeDeleteHistoryIds);
    this.expectedMessages = this.beforeDeleteConversation.messages;
    await this.savedConversation();
  }

  async requestOtherDeletion(title) {
    const chats = await this.allChats();
    this.deletionTarget = chats.find(chat => chat.title === title);
    assert.ok(this.deletionTarget && this.deletionTarget.id !== this.currentChat.id);
    this.beforeDeleteHistoryIds = chats.map(chat => chat.id);
    this.beforeDeleteRequestCount = this.deleteRequests.length;
    this.beforeDeleteConversation = (await this.world.request('GET', '/chats/' + this.currentChat.id)).json;
    await this.page.getByTestId('history-list').locator(`[data-chat-id="${this.deletionTarget.id}"]`).getByRole('button', { name: 'Delete ' + title, exact: true }).click();
    await expect(this.page.getByRole('dialog')).toBeVisible();
    await this.currentTitle(this.beforeDeleteConversation.title);
  }

  async failOnce(method, pathname) {
    let pending = true;
    await this.page.route(url => url.pathname === pathname, async route => {
      if (pending && route.request().method() === method) {
        pending = false;
        await route.fulfill({ status: 503, json: { detail: 'Controlled request failure' } });
      } else await route.continue();
    });
  }

  async failedRename() {
    this.beforeFailedRename = (await this.world.request('GET', '/chats/' + this.currentChat.id)).json;
    await this.failOnce('PATCH', '/api/v1/chats/' + this.currentChat.id);
    await this.page.getByRole('button', { name: 'Rename chat', exact: true }).click();
    const dialog = this.page.getByRole('dialog');
    await dialog.getByLabel('Chat title', { exact: true }).fill('Rejected title');
    await dialog.getByRole('button', { name: 'Save title' }).click();
    await expect(dialog).toHaveCount(0);
  }

  async retainedTitleWithError() {
    await this.currentTitle(this.beforeFailedRename.title);
    await expect(this.page.getByRole('alert')).toHaveText('Could not save the chat title.');
    assert.deepEqual((await this.world.request('GET', '/chats/' + this.currentChat.id)).json, this.beforeFailedRename);
  }

  async failedDeletion() {
    await this.failOnce('DELETE', '/api/v1/chats/' + this.currentChat.id);
    await this.requestDeletion();
    await this.page.getByRole('dialog').getByRole('button', { name: 'Delete chat', exact: true }).click();
    await expect(this.page.getByRole('dialog')).toHaveCount(0);
  }

  async retainedConversationWithError() {
    await expect(this.page.getByRole('alert')).toHaveText('Could not delete the chat.');
    await this.unchangedCurrentConversation();
    assert.equal(this.deleteRequests.length, this.beforeDeleteRequestCount + 1);
  }

  async failedFirstSend(text) {
    this.failedDraft = text;
    this.beforeFailedSave = await this.databaseSnapshot();
    this.beforeSendChats = await this.allChats();
    this.beforeSendRequestCount = this.sendRequests.length;
    await this.failOnce('POST', '/api/v1/chats/messages/stream');
    await this.page.getByRole('textbox', { name: 'Conversation composer' }).fill(text);
    await this.page.getByRole('button', { name: 'Send message', exact: true }).click();
    await expect(this.page.getByRole('alert')).toContainText('Could not save the user message.');
  }

  async retainedDraftWithoutRecords() {
    await expect(this.page.getByRole('alert')).toContainText('Your draft is retained');
    await expect(this.page.getByRole('textbox', { name: 'Conversation composer' })).toHaveValue(this.failedDraft);
    await expect(this.page.getByTestId('current-chat-title')).toHaveText('New chat');
    await expect(this.page.getByTestId('conversation-messages')).toBeEmpty();
    assert.deepEqual(await this.databaseSnapshot(), this.beforeFailedSave);
    assert.equal(this.sendRequests.length, this.beforeSendRequestCount + 1);
  }

  async retryRetainedDraft() {
    const retained = await this.page.getByRole('textbox', { name: 'Conversation composer' }).inputValue();
    assert.equal(retained, this.failedDraft);
    await this.submit(retained);
  }

  async failedConversationLoad() {
    const chats = await this.allChats();
    const candidate = this.fixtures.find(fixture => fixture.id !== this.currentChat.id && chats.some(chat => chat.id === fixture.id));
    assert.ok(candidate);
    this.previousDisplayedMessages = await this.page.getByTestId('conversation-message').evaluateAll(rows => rows.map(row => row.dataset.content));
    await this.failOnce('GET', '/api/v1/chats/' + candidate.id);
    await this.select(candidate.title);
  }

  async conversationErrorWithoutStaleMessages() {
    const panel = this.page.getByRole('region', { name: 'Conversation', exact: true });
    await expect(panel.getByRole('alert')).toContainText('Could not load conversation.');
    await expect(panel.getByRole('button', { name: 'Retry conversation', exact: true })).toBeVisible();
    await expect(this.page.getByTestId('conversation-message')).toHaveCount(0);
    for (const text of this.previousDisplayedMessages) await expect(panel.getByText(text, { exact: true })).toHaveCount(0);
  }

  async retryConversation() {
    await this.page.getByRole('button', { name: 'Retry conversation', exact: true }).click();
    await this.savedConversation();
  }

  async preventConcurrentSubmission() {
    const before = this.sendRequests.length;
    const saved = (await this.world.request('GET', '/chats/' + this.currentChat.id)).json.messages.filter(message => message.role === 'user').length;
    const composer = this.page.getByRole('textbox', { name: 'Conversation composer' });
    await composer.fill('Do not duplicate');
    const send = this.page.getByRole('button', { name: 'Send message', exact: true });
    await expect(send).toBeDisabled();
    await composer.press('Enter');
    await send.click({ force: true });
    assert.equal(this.sendRequests.length, before);
    const result = await this.world.request('GET', '/chats/' + this.currentChat.id);
    assert.equal(result.json.messages.filter(message => message.role === 'user').length, saved);
  }

  async controlStream() {
    await this.page.evaluate(() => {
      if (window.originalChatFetch) return;
      const original = window.fetch.bind(window);
      window.originalChatFetch = original;
      window.fetch = (input, options) => {
        const url = new URL(input instanceof Request ? input.url : String(input), location.href);
        if (url.pathname !== '/api/v1/chats/messages/stream' || options?.method !== 'POST') return original(input, options);
        const controller = new AbortController();
        window.streamTestController = controller;
        const signals = [controller.signal];
        if (options.signal) signals.push(options.signal);
        const request = original(input, { ...options, signal: AbortSignal.any(signals) });
        // Replay a genuine buffered chunk only in the switch-during-stream test.
        // The underlying authenticated HTTP stream still receives the abort.
        if (JSON.parse(options.body).content !== 'Switch during streaming') return request;
        window.lateChunkDeliveries = 0;
        return request.then(response => {
          if (!response.ok || !response.body) return response;
          const source = response.body.getReader();
          const body = new ReadableStream({
            async start(destination) {
              let buffered;
              try {
                while (true) {
                  const { value, done } = await source.read();
                  if (done) { destination.close(); return; }
                  buffered = value;
                  destination.enqueue(value);
                }
              } catch (error) {
                if (options.signal.aborted && buffered) {
                  destination.enqueue(buffered);
                  window.lateChunkDeliveries++;
                  destination.close();
                } else destination.error(error);
              } finally { source.releaseLock(); }
            },
          });
          return new Response(body, { status: response.status, headers: response.headers });
        });
      };
    });
  }

  async interruptResponse() {
    const response = this.page.locator('[data-testid="conversation-message"][data-role="assistant"]').last();
    await expect(response).toHaveAttribute('data-content', '# header');
    this.interruptedChatId = this.currentChat.id;
    await this.page.evaluate(() => window.streamTestController.abort());
    await expect.poll(async () => (await this.world.request('GET', '/chats/' + this.interruptedChatId)).json.messages.at(-1).state, { timeout: 10000 }).toBe('interrupted');
  }

  async savedInterruptionWithError() {
    const result = await this.world.request('GET', '/chats/' + this.interruptedChatId);
    this.interruptedMessages = result.json.messages;
    assert.equal(this.interruptedMessages.at(-2).content, this.lastSubmittedText);
    assert.equal(this.interruptedMessages.at(-1).state, 'interrupted');
    assert.equal(this.interruptedMessages.at(-1).content, '# header');
    this.expectedMessages = this.interruptedMessages;
    await this.savedConversation();
    await expect(this.page.getByRole('alert')).toHaveText('Response interrupted. Saved progress is incomplete.');
    await expect(this.page.getByRole('button', { name: 'Send message', exact: true })).toBeEnabled();
  }

  async reopenInterruptedChat() {
    await this.refresh();
    const chat = (await this.allChats()).find(chat => chat.id === this.interruptedChatId);
    assert.ok(chat);
    await this.select(chat.title);
    assert.equal(this.currentChat.id, this.interruptedChatId);
  }

  async persistedInterruption() {
    const result = await this.world.request('GET', '/chats/' + this.interruptedChatId);
    assert.deepEqual(result.json.messages, this.interruptedMessages);
    this.expectedMessages = this.interruptedMessages;
    await this.savedConversation();
    const response = this.page.locator('[data-testid="conversation-message"][data-role="assistant"]').last();
    await expect(response).toHaveAttribute('data-state', 'interrupted');
    await expect(response).toContainText('Response interrupted — incomplete');
    await expect(response.getByRole('status')).toHaveCount(0);
  }

  async switchDuringStream() {
    await expect(this.page.locator('[data-testid="conversation-message"][data-role="assistant"]').last()).toHaveAttribute('data-state', 'streaming');
    this.departingChatId = this.currentChat.id;
    const target = (await this.allChats()).find(chat => chat.id !== this.departingChatId);
    assert.ok(target);
    await this.select(target.title);
  }

  async rejectLateChunks() {
    await expect.poll(() => this.page.evaluate(() => window.lateChunkDeliveries)).toBe(1);
    await expect.poll(async () => (await this.world.request('GET', '/chats/' + this.departingChatId)).json.messages.at(-1).state, { timeout: 10000 }).toBe('interrupted');
    await this.currentTitle(this.currentChat.title);
    await this.savedConversation();
    const selected = await this.world.request('GET', '/chats/' + this.currentChat.id);
    assert.deepEqual(selected.json.messages, this.expectedMessages);
    assert.notEqual(this.currentChat.id, this.departingChatId);
  }

  async chatOperations(identifier, token = this.world.token) {
    return Promise.all([
      this.world.request('GET', '/chats/' + identifier, { token }),
      this.world.request('PATCH', '/chats/' + identifier, { token, body: { title: 'Unauthorized title' } }),
      this.world.request('DELETE', '/chats/' + identifier, { token }),
      this.world.request('POST', '/chats/messages/stream', { token, body: { chat_id: identifier, content: 'Unauthorized user message' } }),
    ]);
  }

  async attemptForeignOperations() {
    const owned = await this.world.request('GET', '/chats/' + this.world.privateChat.id, { token: this.world.otherAccount.token });
    assert.equal(owned.status, 200, owned.text);
    this.privateBefore = owned.json;
    this.foreignResults = await this.chatOperations(this.world.privateChat.id);
    this.missingResults = await this.chatOperations(randomUUID());
  }

  async foreignOperationsRejected() {
    for (const result of [...this.foreignResults, ...this.missingResults]) {
      assert.equal(result.status, 404, result.text);
      assert.deepEqual(result.json, { detail: 'Chat not found' });
      assert.ok(!result.text.includes(this.world.privateChat.title));
    }
    const owned = await this.world.request('GET', '/chats/' + this.world.privateChat.id, { token: this.world.otherAccount.token });
    assert.equal(owned.status, 200, owned.text);
    assert.deepEqual(owned.json, this.privateBefore);
    const history = await this.allChats(this.world.otherAccount.token);
    assert.deepEqual(history.map(chat => chat.id), [this.world.privateChat.id]);
  }

  async switchAccount() {
    const context = this.world.context;
    this.previousAccountId = this.world.account.user.id;
    this.previousAccountChatIds = (await this.allChats()).map(chat => chat.id);
    this.previousAccountMessages = await this.page.getByTestId('conversation-message').evaluateAll(rows => rows.map(row => row.dataset.content));
    await this.world.pages.login.signOut();
    this.world.token = null;
    const { email, password } = this.world.otherAccount;
    await this.world.pages.login.submit(email, password);
    await this.page.waitForURL(this.world.baseUrl + '/');
    await this.world.login(email, password);
    this.world.account = this.world.otherAccount;
    this.currentChat = null;
    this.expectedMessages = [];
    assert.equal(this.world.context, context);
    assert.notEqual(this.world.account.user.id, this.previousAccountId);
    const result = await this.world.request('GET', '/users/me');
    assert.equal(result.json.id, this.world.account.user.id);
  }

  async onlyOtherAccountHistory() {
    await this.showHistory(1);
    const chats = await this.allChats();
    assert.deepEqual(chats.map(chat => chat.id), [this.world.privateChat.id]);
    assert.ok(chats.every(chat => !this.previousAccountChatIds.includes(chat.id)));
    await this.newChatView();
    for (const text of this.previousAccountMessages) await expect(this.page.getByRole('region', { name: 'Conversation', exact: true }).getByText(text, { exact: true })).toHaveCount(0);
  }

  async signOutAndOpen() {
    await this.world.pages.login.signOut();
    this.world.token = null;
    this.currentChat = null;
    await this.page.goto('/develop');
  }

  async signedOutOperations() {
    this.signedOutResults = [await this.world.request('GET', '/chats', { token: null }), ...await this.chatOperations(this.world.privateChat.id, null)];
  }

  async authenticationRequired() {
    assert.equal(this.signedOutResults.length, 5);
    for (const result of this.signedOutResults) {
      assert.equal(result.status, 401, result.text);
      assert.deepEqual(Object.keys(result.json), ['detail']);
      assert.ok(!result.text.includes(this.world.privateChat.title));
    }
  }

  async cleanup() {
    this.releaseHistory?.();
    if (!this.page.isClosed()) await this.page.unrouteAll({ behavior: 'wait' });
  }

  async currentTitle(title) {
    await expect(this.page.getByTestId('current-chat-title')).toHaveText(title);
    this.currentChat ??= (await this.allChats())[0];
    const result = await this.world.request('GET', '/chats/' + this.currentChat.id);
    assert.equal(result.status, 200, result.text);
    assert.equal(result.json.title, title);
  }

  async finishResponse() {
    const response = this.page.locator('[data-testid="conversation-message"][data-role="assistant"]').last();
    await expect(response).toHaveAttribute('data-state', 'complete');
    this.currentChat ??= (await this.allChats())[0];
    const result = await this.world.request('GET', '/chats/' + this.currentChat.id);
    assert.equal(result.status, 200, result.text);
    this.expectedMessages = result.json.messages;
    assert.equal(this.expectedMessages.at(-2).content, this.lastSubmittedText);
    assert.equal(this.expectedMessages.at(-1).state, 'complete');
    assert.equal(this.expectedMessages.at(-1).content, '# header\n\n2nd message\n\n## small header');
    await expect(response).toHaveAttribute('data-message-id', this.expectedMessages.at(-1).id);
    this.completedConversations ??= new Map();
    this.completedConversations.set(this.currentChat.id, this.expectedMessages);
  }

  async exactlyOneNewChat(title) {
    const chats = await this.allChats();
    const previous = new Set(this.beforeSendChats.map(chat => chat.id));
    const created = chats.filter(chat => !previous.has(chat.id));
    assert.equal(created.length, 1);
    assert.equal(chats.length, this.beforeSendChats.length + 1);
    assert.equal(created[0].title, title);
    assert.equal(created[0].id, chats[0].id);
    this.currentChat = created[0];
    await this.firstChat(title);
    assert.equal(this.sendRequests.length, this.beforeSendRequestCount + 1);
  }

  async submitEnter() {
    const composer = this.page.getByRole('textbox', { name: 'Conversation composer' });
    this.lastSubmittedText = (await composer.inputValue()).trim();
    this.beforeSendChats = await this.allChats();
    this.beforeSendRequestCount = this.sendRequests.length;
    await this.observeResponse();
    await composer.press('Enter');
    await expect(this.page.getByTestId('conversation-message').filter({ hasText: this.lastSubmittedText }).last()).toBeVisible();
  }

  async alignedMessage(role, index = -1) {
    const messages = this.page.locator(`[data-testid="conversation-message"][data-role="${role}"]`);
    const row = index < 0 ? messages.last() : messages.nth(index);
    const bounds = await row.boundingBox();
    const bubble = await row.locator('article').boundingBox();
    assert.ok(bounds && bubble);
    const leftGap = bubble.x - bounds.x;
    const rightGap = bounds.x + bounds.width - bubble.x - bubble.width;
    assert.ok(role === 'user' ? rightGap < leftGap : leftGap < rightGap);
  }

  async observeResponse() {
    this.beforeResponseCount = await this.page.locator('[data-testid="conversation-message"][data-role="assistant"]').count();
    await this.controlStream();
    await this.page.evaluate(() => {
      window.responseObserver?.disconnect();
      window.responseObservations = [];
      let last;
      const existing = new Set([...document.querySelectorAll('[data-testid="conversation-message"]')].map(row => row.dataset.messageId));
      window.responseObserver = new MutationObserver(() => {
        const rows = document.querySelectorAll('[data-testid="conversation-message"][data-role="assistant"]');
        const row = rows[rows.length - 1];
        if (!row || existing.has(row.dataset.messageId)) return;
        const content = row.dataset.content;
        if (content !== last) {
          last = content;
          window.responseObservations.push({ id: row.dataset.messageId, text: content, rendered: row.querySelector('[data-testid="message-content"]').textContent, state: row.dataset.state, time: performance.now() });
        }
      });
      window.responseObserver.observe(document.querySelector('[data-testid="conversation-messages"]'), { attributes: true, childList: true, subtree: true });
    });
  }

  async exhaustedHistory(count) {
    await this.showHistory(count);
    assert.equal(this.historyRequests.length, Math.ceil(count / 10));
    const before = this.historyRequests.length;
    await this.page.getByTestId('history-scroll').evaluate(async element => {
      for (let index = 0; index < 3; index++) {
        element.scrollTop = element.scrollHeight;
        element.dispatchEvent(new Event('scroll'));
        await new Promise(resolve => requestAnimationFrame(resolve));
      }
    });
    assert.equal(this.historyRequests.length, before);
    assert.equal((await this.allChats()).length, count);
  }

  async showHistory(count) {
    const rows = this.page.getByTestId('history-list').locator('[data-chat-id]');
    await expect(rows).toHaveCount(count);
    const ids = await rows.evaluateAll(elements => elements.map(element => element.dataset.chatId));
    assert.equal(new Set(ids).size, count);
    assert.deepEqual(ids, (await this.allChats()).slice(0, count).map(chat => chat.id));
  }

  async newChatView() {
    await expect(this.page.getByTestId('current-chat-title')).toHaveText('New chat');
    await expect(this.page.getByTestId('conversation-messages')).toBeEmpty();
    await expect(this.page.getByRole('textbox', { name: 'Conversation composer' })).toHaveValue('');
  }

  async emptyContext() {
    await this.panelGeometry();
    const panel = this.page.getByRole('complementary', { name: 'Context panel' });
    assert.equal(await panel.innerText(), '');
    assert.equal(await panel.locator('*').count(), 0);
  }

  async panelGeometry() {
    const history = await this.page.getByRole('complementary', { name: 'Chat history' }).boundingBox();
    const conversation = await this.page.getByRole('region', { name: 'Conversation', exact: true }).boundingBox();
    const context = await this.page.getByRole('complementary', { name: 'Context panel' }).boundingBox();
    assert.ok(history && conversation && context);
    assert.ok(history.width >= 230 && context.width >= 230);
    assert.ok(history.x + history.width <= conversation.x + 1);
    assert.ok(conversation.x + conversation.width <= context.x + 1);
    assert.ok(context.x + context.width <= 1440);
    assert.ok(conversation.width > history.width);
  }

  async seedHistory(count) {
    this.fixtures = seedChats(this.world.account.user.id, count);
    const persisted = await this.allChats();
    assert.equal(persisted.length, count);
    assert.deepEqual(persisted.map(chat => chat.id), this.fixtures.map(chat => chat.id));
    assert.equal(new Set(persisted.map(chat => chat.latest_user_message_at)).size, count);
  }

  async seedOtherUser(title) {
    const token = this.world.token;
    try {
      this.world.otherAccount = await this.world.registerUser();
      this.world.privateChat = seedChats(this.world.otherAccount.user.id, 1)[0];
      const result = await this.world.request('PATCH', '/chats/' + this.world.privateChat.id, { body: { title } });
      assert.equal(result.status, 200, result.text);
      this.world.privateChat.title = title;
    } finally {
      this.world.token = token;
    }
  }

  async nameFixture(index, title) {
    const chat = this.fixtures.at(index);
    const result = await this.world.request('PATCH', '/chats/' + chat.id, { body: { title } });
    assert.equal(result.status, 200, result.text);
    chat.title = title;
    return chat;
  }

  async allChats(token = this.world.token) {
    const chats = [];
    let cursor;
    do {
      const result = await this.world.request('GET', '/chats' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''), { token });
      assert.equal(result.status, 200, result.text);
      chats.push(...result.json.data);
      cursor = result.json.next_cursor;
    } while (cursor);
    return chats;
  }

  async signIn() {
    this.world.account = await this.world.registerUser();
    const { email, password } = this.world.account;
    await this.world.pages.login.submit(email, password);
    await this.page.waitForURL(this.world.baseUrl + '/');
    const result = await this.world.request('GET', '/users/me');
    if (result.status !== 200 || result.json.id !== this.world.account.user.id) {
      throw new Error('Authenticated account does not match the persisted user');
    }
  }
}

module.exports = { DevelopPage };
