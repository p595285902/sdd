'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { expect } = require('@playwright/test');
const { fixture } = require('../chat-fixtures');

class DevelopPage {
  constructor(world) {
    this.world = world;
    this.expectedChats = [];
    this.historyRequests = [];
    this.streamRequests = [];
  }

  get page() { return this.world.page; }
  history() { return this.page.getByRole('region', { name: 'Chat history', exact: true }); }
  conversation() { return this.page.getByRole('region', { name: 'Conversation', exact: true }); }
  rows() { return this.history().getByTestId('history-chat'); }

  async desktop() {
    await this.page.setViewportSize({ width: 1440, height: 900 });
  }

  async signIn() {
    this.account = await this.world.registerUser();
    await this.world.pages.login.submit(this.account.email, this.account.password);
    await this.page.waitForURL('/');
    this.world.token = await this.page.evaluate(() => localStorage.getItem('access_token'));
    assert.ok(this.world.token);
    this.page.on('request', (request) => {
      const url = new URL(request.url());
      if (request.method() === 'GET' && url.pathname === '/api/v1/chats') {
        this.historyRequests.push(url.searchParams.get('cursor'));
      }
      if (request.method() === 'POST' && url.pathname === '/api/v1/chats/stream') this.streamRequests.push(request);
    });
  }

  seedChats(count) {
    this.expectedChats = fixture('seed', this.account.user.id, { count });
    assert.equal(this.expectedChats.length, count);
    assert.ok(new Set(this.expectedChats.map((chat) => chat.latest_user_message_at)).size < count);
  }

  titleNewest(title) {
    const firstId = this.expectedChats[0].id;
    this.expectedChats = fixture('rename', this.account.user.id, { chat_id: firstId, title });
    assert.equal(this.expectedChats[0].id, firstId);
  }

  savedConversation(title) {
    const chat = this.expectedChats.find((row) => row.title === title);
    assert.ok(chat, `Missing fixture: ${title}`);
    fixture('conversation', this.account.user.id, { chat_id: chat.id });
  }

  async open() { await this.page.goto('/develop'); }

  async assertLayout() {
    const history = await this.history().boundingBox();
    const middle = await this.conversation().boundingBox();
    assert.ok(history && middle);
    assert.ok(history.x + history.width <= middle.x + 1);
    assert.ok(history.height > 600 && middle.height > 600);
    const geometry = await this.page.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth }));
    assert.ok(geometry.scroll <= geometry.width, 'Workspace must not overflow horizontally');
  }

  async assertEmptyContext() {
    const context = this.page.getByRole('complementary', { name: 'Context', exact: true });
    const right = await context.boundingBox();
    const middle = await this.conversation().boundingBox();
    assert.ok(right && middle && middle.x + middle.width <= right.x + 1);
    assert.equal(await context.innerText(), '');
    assert.equal(await context.locator('*').count(), 0);
  }

  async assertNewChat() {
    await expect(this.conversation().getByRole('heading', { name: 'New chat', exact: true })).toBeVisible();
    await expect(this.conversation().getByTestId('chat-message')).toHaveCount(0);
    await expect(this.page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue('');
    assert.equal(await this.rows().evaluateAll((rows) => rows.filter((row) => row.getAttribute('aria-pressed') === 'true').length), 0);
  }

  async assertHistory(count) {
    await expect(this.rows()).toHaveCount(count);
    const ids = await this.rows().evaluateAll((rows) => rows.map((row) => row.dataset.chatId));
    assert.equal(new Set(ids).size, ids.length);
    assert.deepEqual(ids, this.expectedChats.slice(0, count).map((chat) => chat.id));
    await expect(this.rows()).toHaveText(this.expectedChats.slice(0, count).map((chat) => chat.title));
  }

  async scrollHistory() {
    const before = await this.rows().count();
    await this.world.userAction('Scroll to end of chat history', () => this.history().getByTestId('history-scroll').evaluate((element) => {
      element.scrollTop = element.scrollHeight;
      element.dispatchEvent(new Event('scroll', { bubbles: true }));
    }));
    await expect.poll(() => this.rows().count()).toBeGreaterThan(before);
  }

  async assertFinalHistory(count) {
    await this.assertHistory(count);
    assert.equal(this.historyRequests.length, Math.ceil(count / 10));
    await this.world.userAction('Scroll to end of chat history', () => this.history().getByTestId('history-scroll').evaluate(async (element) => {
      element.scrollTop = element.scrollHeight;
      element.dispatchEvent(new Event('scroll', { bubbles: true }));
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }));
    assert.equal(this.historyRequests.length, Math.ceil(count / 10));
  }

  async selectChat(title) {
    const chat = (await this.allChats()).find((row) => row.title === title);
    assert.ok(chat);
    this.selectedId = chat.id;
    await this.rows().filter({ hasText: title }).click();
    await expect(this.conversation().getByRole('heading', { name: title, exact: true })).toBeVisible();
  }

  async allChats() {
    const chats = [];
    let cursor;
    do {
      const response = await this.world.request('GET', cursor ? `/chats?cursor=${encodeURIComponent(cursor)}` : '/chats');
      assert.equal(response.status, 200);
      chats.push(...response.json.data);
      cursor = response.json.next_cursor;
    } while (cursor);
    return chats;
  }

  async clickControl(name) {
    assert.equal(name, 'New Chat');
    this.historyBeforeNew = await this.allChats();
    await this.page.getByRole('button', { name, exact: true }).click();
    this.selectedId = null;
  }

  async assertNewWithoutSaving() {
    await this.assertNewChat();
    assert.deepEqual(await this.allChats(), this.historyBeforeNew);
  }

  async typeDraft(text) { await this.page.getByRole('textbox', { name: 'Message', exact: true }).fill(text); }

  async assertNoAddedChat() {
    assert.deepEqual(await this.allChats(), this.historyBeforeNew);
    const rendered = await this.rows().evaluateAll((rows) => rows.map((row) => row.dataset.chatId));
    assert.deepEqual(rendered, this.historyBeforeNew.slice(0, rendered.length).map((chat) => chat.id));
  }

  async prepareSubmission(text) {
    this.lastSubmittedText = text;
    this.beforeSend = this.selectedId ? (await this.world.request('GET', `/chats/${this.selectedId}`)).json.messages : [];
    this.chatsBeforeSend = await this.allChats();
    this.requestsBeforeSend = this.streamRequests.length;
    await this.page.evaluate(() => {
      if (!window.acceptanceNativeFetch) {
        window.acceptanceNativeFetch = window.fetch.bind(window);
        window.fetch = (input, options) => {
          let request = new Request(input, options);
          if (new URL(request.url).pathname === '/api/v1/chats/stream') {
            const controller = new AbortController();
            request.signal.addEventListener('abort', () => controller.abort(), { once: true });
            if (request.signal.aborted) controller.abort();
            request = new Request(request, { signal: controller.signal });
            window.acceptanceStreamAbort = controller;
          }
          const isStream = new URL(request.url).pathname === '/api/v1/chats/stream';
          return window.acceptanceNativeFetch(request).then((response) => {
            if (!isStream || !response.body) return response;
            const decoder = new TextDecoder();
            const monitor = new TransformStream({ transform(chunk, controller) {
              window.acceptanceNetworkFrames.push({ time: performance.now(), text: decoder.decode(chunk, { stream: true }) });
              controller.enqueue(chunk);
            } });
            return new Response(response.body.pipeThrough(monitor), { status: response.status, headers: response.headers });
          });
        };
      }
      window.acceptanceNetworkFrames = [];
      window.chatObservations = [];
      window.chatObserver?.disconnect();
      window.chatObserver = new MutationObserver(() => {
        const rows = document.querySelectorAll('[data-testid="chat-message"][data-role="response"]');
        const last = rows[rows.length - 1];
        if (last) window.chatObservations.push({ time: performance.now(), id: last.dataset.messageId, text: last.innerText, state: last.dataset.state });
      });
      window.chatObserver.observe(document.querySelector('[data-testid="conversation-messages"]'), { childList: true, subtree: true, characterData: true, attributes: true });
    });
  }

  async submitText(text) {
    await this.prepareSubmission(text);
    await this.typeDraft(text);
    await this.page.getByRole('button', { name: 'Send message', exact: true }).click();
  }

  async submitEnter() {
    const composer = this.page.getByRole('textbox', { name: 'Message', exact: true });
    await this.prepareSubmission(await composer.inputValue());
    await composer.press('Enter');
  }

  async assertOneNewChat(title) {
    await this.assertFirst(title);
    this.selectedId = await this.rows().first().getAttribute('data-chat-id');
    const chats = await this.allChats();
    assert.equal(chats.length, this.chatsBeforeSend.length + 1);
    const previous = new Set(this.chatsBeforeSend.map((chat) => chat.id));
    assert.deepEqual(chats.filter((chat) => !previous.has(chat.id)).map((chat) => chat.id), [this.selectedId]);
    assert.equal(this.streamRequests.length, this.requestsBeforeSend + 1);
    await expect(this.conversation().getByRole('heading', { name: title, exact: true })).toBeVisible();
  }

  async responseFinished() {
    const messages = this.conversation().getByTestId('chat-message');
    await expect(messages).toHaveCount(this.beforeSend.length + 2);
    const response = messages.last();
    await expect(response).toHaveAttribute('data-role', 'response');
    await expect(response).toHaveAttribute('data-state', 'complete');
    if (!this.selectedId) {
      const selected = this.history().locator('[data-testid="history-chat"][aria-pressed="true"]');
      await expect(selected).toHaveCount(1);
      this.selectedId = await selected.getAttribute('data-chat-id');
    }
    const saved = await this.world.request('GET', `/chats/${this.selectedId}`);
    assert.equal(saved.status, 200);
    assert.equal(saved.json.messages.at(-1).state, 'complete');
    assert.equal(saved.json.messages.at(-1).content, '# header\n\n2nd message\n\n## small header');
    await expect(this.page.getByRole('textbox', { name: 'Message', exact: true })).toBeEnabled();
  }

  async assertUserAlignment() {
    const message = this.conversation().getByTestId('chat-message').filter({ hasText: this.lastSubmittedText }).last();
    await expect(message).toHaveAttribute('data-role', 'user');
    await expect(message).toHaveText(this.lastSubmittedText.trim());
    await expect(message).toHaveCSS('justify-content', 'flex-end');
  }

  async assertGrowingResponse(first, second, third) {
    const expected = [first.replace(/^#+\s*/, ''), second, third.replace(/^#+\s*/, '')];
    const response = this.conversation().getByTestId('chat-message').last();
    await expect(response).toHaveAttribute('data-role', 'response');
    await expect(response).toHaveCSS('justify-content', 'flex-start');
    await expect(response).toHaveAttribute('data-state', 'complete');
    const observations = await this.page.evaluate(() => window.chatObservations);
    const currentId = await response.getAttribute('data-message-id');
    const current = observations.filter((row) => row.id === currentId);
    const stages = expected.map((text) => current.find((row) => row.text.includes(text)));
    assert.ok(stages.every(Boolean), `Missing incremental render: ${JSON.stringify(current)}`);
    assert.ok(!stages[0].text.includes(expected[1]) && !stages[1].text.includes(expected[2]), 'Response must render intermediate chunks');
    assert.ok(stages[0].time < stages[1].time && stages[1].time < stages[2].time);
    const duration = stages[2].time - stages[0].time;
    assert.ok(duration >= 1700 && duration < 3500, `Expected two-second stream, got ${duration}ms`);
    const saved = (await this.world.request('GET', `/chats/${this.selectedId}`)).json.messages;
    assert.equal(saved.length, this.beforeSend.length + 2);
    assert.equal(saved.at(-1).content, `${first}\n\n${second}\n\n${third}`);
    assert.equal(saved.at(-1).state, 'complete');
  }

  async assertMarkdown(heading, paragraph, subheading) {
    const response = this.conversation().getByTestId('chat-message').last();
    await expect(response.getByRole('heading', { name: heading, level: 1, exact: true })).toBeVisible();
    await expect(response.locator('p')).toHaveText(paragraph);
    await expect(response.getByRole('heading', { name: subheading, level: 2, exact: true })).toBeVisible();
  }

  async assertFirst(title) {
    await expect(this.rows().first()).toHaveText(title);
    const saved = await this.world.request('GET', '/chats');
    assert.equal(saved.status, 200);
    assert.equal(saved.json.data[0].title, title);
  }

  async renameCurrent(title) {
    this.orderBeforeRename = await this.rows().evaluateAll((rows) => rows.map((row) => row.dataset.chatId));
    this.savedBeforeRename = await this.allChats();
    await this.page.getByRole('button', { name: 'Rename chat', exact: true }).click();
    const dialog = this.page.getByRole('dialog', { name: 'Rename chat', exact: true });
    await dialog.getByRole('textbox', { name: 'Title', exact: true }).fill(title);
    await this.world.userAction('Click "Save title"',
      () => dialog.getByRole('button', { name: 'Save title', exact: true }).click(),
      () => expect(dialog).toBeHidden());
  }

  async assertSamePosition(title) {
    await this.assertCurrentTitle(title);
    assert.deepEqual(await this.rows().evaluateAll((rows) => rows.map((row) => row.dataset.chatId)), this.orderBeforeRename);
    const saved = await this.allChats();
    assert.deepEqual(saved.map((chat) => [chat.id, chat.latest_user_message_at]), this.savedBeforeRename.map((chat) => [chat.id, chat.latest_user_message_at]));
    await expect(this.rows().filter({ hasText: title })).toHaveCount(1);
  }

  async assertCurrentTitle(title) {
    await expect(this.conversation().getByRole('heading', { name: title, exact: true })).toBeVisible();
    const saved = await this.world.request('GET', `/chats/${this.selectedId}`);
    assert.equal(saved.status, 200);
    assert.equal(saved.json.chat.title, title);
  }

  async resetBrowser() {
    this.conversationBeforeReset = (await this.world.request('GET', `/chats/${this.selectedId}`)).json;
    const browser = this.world.context.browser();
    await this.world.context.close();
    this.world.context = await browser.newContext({ baseURL: this.world.baseUrl, viewport: { width: 1440, height: 900 } });
    this.world.page = await this.world.context.newPage();
    this.world.token = null;
    this.selectedId = null;
    await this.open();
  }

  async assertSignInRequired() {
    await expect(this.world.pages.login.heading()).toBeVisible();
    await expect(this.page).toHaveURL(/\/login$/);
  }

  async signInSameAccount() {
    await this.world.pages.login.submit(this.account.email, this.account.password);
    await this.page.waitForURL('/');
    this.world.token = await this.page.evaluate(() => localStorage.getItem('access_token'));
    await this.open();
  }

  async assertHistoryContains(title) {
    await expect(this.rows().filter({ hasText: title })).toHaveCount(1);
    assert.ok((await this.allChats()).some((chat) => chat.title === title));
  }

  async assertPersistedConversation() {
    const saved = await this.world.request('GET', `/chats/${this.selectedId}`);
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.json, this.conversationBeforeReset);
    const response = '# header\n\n2nd message\n\n## small header';
    assert.deepEqual(saved.json.messages.map((message) => [message.sequence, message.role, message.content, message.state]), [
      [1, 'user', 'Build streaming chat today', 'complete'], [2, 'response', response, 'complete'],
      [3, 'user', 'Second message', 'complete'], [4, 'response', response, 'complete'],
    ]);
    const rendered = this.conversation().getByTestId('chat-message');
    await expect(rendered).toHaveCount(4);
    assert.deepEqual(await rendered.evaluateAll((rows) => rows.map((row) => row.dataset.messageId)), saved.json.messages.map((message) => message.id));
  }

  async assertSavedAlignment() {
    const rows = this.conversation().getByTestId('chat-message');
    for (let index = 0; index < 4; index++) {
      await expect(rows.nth(index)).toHaveCSS('justify-content', index % 2 === 0 ? 'flex-end' : 'flex-start');
    }
    await expect(this.conversation().getByRole('heading', { name: 'header', level: 1, exact: true })).toHaveCount(2);
    await expect(this.conversation().getByRole('heading', { name: 'small header', level: 2, exact: true })).toHaveCount(2);
    await expect(this.conversation().locator('p').filter({ hasText: '2nd message' })).toHaveCount(2);
  }

  async requestCurrentDeletion() {
    const saved = await this.world.request('GET', `/chats/${this.selectedId}`);
    assert.equal(saved.status, 200);
    this.deleteTarget = saved.json.chat;
    this.beforeDeletion = saved.json;
    this.unchangedConversation = saved.json;
    await this.conversation().getByRole('button', { name: 'Delete chat', exact: true }).click();
  }

  async assertDeletionDialog() {
    const dialog = this.page.getByRole('dialog', { name: 'Delete chat', exact: true });
    await expect(dialog).toContainText(this.deleteTarget.title);
    await expect(dialog.getByRole('button', { name: 'Confirm deletion', exact: true })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible();
  }

  async confirmDeletion() {
    const dialog = this.page.getByRole('dialog', { name: 'Delete chat', exact: true });
    await dialog.getByRole('button', { name: 'Confirm deletion', exact: true }).click();
    await expect(dialog).toBeHidden();
    if (this.selectedId === this.deleteTarget.id) this.selectedId = null;
  }

  async assertAbsent(title) {
    await expect(this.history().getByText('Loading chat history…', { exact: true })).toBeHidden();
    await expect(this.rows().filter({ hasText: title })).toHaveCount(0);
    assert.ok(!(await this.allChats()).some((chat) => chat.title === title));
    if (this.deleteTarget?.title === title) {
      const read = await this.world.request('GET', `/chats/${this.deleteTarget.id}`);
      assert.equal(read.status, 404);
    }
  }

  async refresh() { await this.page.reload(); this.selectedId = null; }

  async createOtherUser(title) {
    const primaryToken = this.world.token;
    this.otherAccount = await this.world.registerUser();
    this.world.token = primaryToken;
    const rows = fixture('seed', this.otherAccount.user.id, { count: 1 });
    this.otherChat = fixture('rename', this.otherAccount.user.id, { chat_id: rows[0].id, title })[0];
    fixture('conversation', this.otherAccount.user.id, { chat_id: this.otherChat.id });
  }

  makeOtherAdmin() { fixture('admin', this.otherAccount.user.id); }

  async openWithDelayedHistory() {
    await this.page.route('**/api/v1/chats', async (route) => {
      this.delayedHistory = route;
      await new Promise((resolve) => { this.releaseHistory = resolve; });
      await route.fulfill({ status: 503, json: { detail: 'Controlled initial history failure' } });
    }, { times: 1 });
    await this.open();
  }

  async assertHistoryLoading() {
    await expect(this.history().getByRole('status')).toHaveText('Loading chat history…');
    await expect(this.history().getByText('No chats yet', { exact: true })).toHaveCount(0);
  }

  async failDelayedHistory() {
    await expect.poll(() => !!this.releaseHistory).toBe(true);
    this.releaseHistory();
  }

  async assertHistoryError() {
    await expect(this.history().getByRole('alert')).toContainText('Could not load chat history');
    await expect(this.history().getByRole('button', { name: 'Retry history', exact: true })).toBeVisible();
  }

  async retryHistory() { await this.history().getByRole('button', { name: 'Retry history', exact: true }).click(); }

  async failNextHistory() {
    await this.page.route('**/api/v1/chats?*', (route) => route.fulfill({ status: 503, json: { detail: 'Controlled cursor failure' } }), { times: 1 });
    await this.world.userAction('Scroll to end of chat history', () => this.history().getByTestId('history-scroll').evaluate((element) => {
      element.scrollTop = element.scrollHeight;
      element.dispatchEvent(new Event('scroll', { bubbles: true }));
    }));
  }

  async assertRetainedHistory(count) { await this.assertHistoryError(); await this.assertHistory(count); }

  async blankSubmission() {
    this.noSendRequests = this.streamRequests.length;
    await this.typeDraft(' \n\t ');
    await this.page.getByRole('textbox', { name: 'Message', exact: true }).press('Enter');
    const send = this.page.getByRole('button', { name: 'Send message', exact: true });
    await expect(send).toBeDisabled();
    await this.world.userAction('Attempt to click disabled "Send message"', () => send.evaluate((button) => button.click()));
    const rejected = await this.world.request('POST', '/chats/stream', { body: { text: ' \n\t ' } });
    assert.equal(rejected.status, 422);
  }

  async assertNoSubmission() {
    assert.equal(this.streamRequests.length, this.noSendRequests);
    await expect(this.conversation().getByTestId('chat-message')).toHaveCount(0);
    assert.deepEqual(await this.allChats(), this.historyBeforeNew);
  }

  async insertNewline() {
    this.noSendRequests = this.streamRequests.length;
    await this.typeDraft('First line');
    await this.page.getByRole('textbox', { name: 'Message', exact: true }).press('Shift+Enter');
  }

  async assertNewline() {
    await expect(this.page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue('First line\n');
    await this.assertNoSubmission();
  }

  async composingEnter() {
    this.noSendRequests = this.streamRequests.length;
    const composer = this.page.getByRole('textbox', { name: 'Message', exact: true });
    await composer.dispatchEvent('compositionstart');
    await composer.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 229, isComposing: true, bubbles: true });
  }

  async finishComposition() { await this.page.getByRole('textbox', { name: 'Message', exact: true }).dispatchEvent('compositionend'); }

  async blankRename() {
    await this.page.getByRole('button', { name: 'Rename chat', exact: true }).click();
    const dialog = this.page.getByRole('dialog', { name: 'Rename chat', exact: true });
    await dialog.getByRole('textbox', { name: 'Title', exact: true }).fill(' \t ');
    await dialog.getByRole('button', { name: 'Save title', exact: true }).click();
    const rejected = await this.world.request('PATCH', `/chats/${this.selectedId}`, { body: { title: ' \t ' } });
    assert.equal(rejected.status, 422);
  }

  async assertBlankTitle(title) {
    await expect(this.page.getByRole('dialog').getByRole('alert')).toHaveText('Title must not be blank.');
    const saved = await this.world.request('GET', `/chats/${this.selectedId}`);
    assert.equal(saved.json.chat.title, title);
    await expect(this.page.getByRole('heading', { name: title, exact: true, includeHidden: true })).toBeVisible();
  }

  async cancelRename() {
    const dialog = this.page.getByRole('dialog', { name: 'Rename chat', exact: true });
    await dialog.getByRole('textbox', { name: 'Title', exact: true }).fill('Unsaved replacement');
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toBeHidden();
  }

  async cancelDeletion() {
    const dialog = this.page.getByRole('dialog', { name: 'Delete chat', exact: true });
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toBeHidden();
  }

  async assertUnchanged() {
    const saved = await this.world.request('GET', `/chats/${this.selectedId}`);
    assert.deepEqual(saved.json, this.unchangedConversation);
    await this.assertCurrentTitle(saved.json.chat.title);
    const rendered = this.conversation().getByTestId('chat-message');
    await expect(rendered).toHaveCount(saved.json.messages.length);
    assert.deepEqual(await rendered.evaluateAll((rows) => rows.map((row) => row.dataset.messageId)), saved.json.messages.map((message) => message.id));
  }

  async failMutation(method, id) {
    await this.page.route(`**/api/v1/chats/${id}`, (route) => route.request().method() === method ? route.fulfill({ status: 503, json: { detail: 'Controlled mutation failure' } }) : route.continue(), { times: 1 });
  }

  async failedRename() {
    this.failedRenameSaved = (await this.world.request('GET', `/chats/${this.selectedId}`)).json;
    await this.failMutation('PATCH', this.selectedId);
    await this.page.getByRole('button', { name: 'Rename chat', exact: true }).click();
    const dialog = this.page.getByRole('dialog', { name: 'Rename chat', exact: true });
    await dialog.getByRole('textbox', { name: 'Title', exact: true }).fill('Must not be saved');
    await dialog.getByRole('button', { name: 'Save title', exact: true }).click();
  }

  async assertRenameFailed() {
    await expect(this.conversation().getByRole('alert')).toHaveText('Could not save the title. Please retry.');
    await this.assertCurrentTitle(this.failedRenameSaved.chat.title);
    assert.deepEqual((await this.world.request('GET', `/chats/${this.selectedId}`)).json, this.failedRenameSaved);
  }

  async requestNamedDeletion(title) {
    this.unchangedConversation = (await this.world.request('GET', `/chats/${this.selectedId}`)).json;
    this.deleteTarget = (await this.allChats()).find((chat) => chat.title === title);
    assert.ok(this.deleteTarget);
    await this.history().getByRole('button', { name: `Delete ${title}`, exact: true }).click();
  }

  async failedDeletion() {
    await this.failMutation('DELETE', this.deleteTarget.id);
    await this.page.getByRole('dialog', { name: 'Delete chat', exact: true }).getByRole('button', { name: 'Confirm deletion', exact: true }).click();
  }

  async assertDeletionFailed() {
    await expect(this.page.getByRole('dialog').getByRole('alert')).toHaveText('Could not delete the chat. Please retry.');
    await expect(this.page.getByTestId('history-chat').filter({ hasText: this.deleteTarget.title })).toHaveCount(1);
    assert.ok((await this.allChats()).some((chat) => chat.id === this.deleteTarget.id));
    assert.deepEqual((await this.world.request('GET', `/chats/${this.selectedId}`)).json, this.unchangedConversation);
    const rendered = this.page.getByTestId('chat-message');
    assert.deepEqual(await rendered.evaluateAll((rows) => rows.map((row) => row.dataset.messageId)), this.unchangedConversation.messages.map((message) => message.id));
  }

  async failedSubmission(text) {
    await this.page.route('**/api/v1/chats/stream', (route) => route.fulfill({ status: 503, json: { detail: 'Controlled save failure' } }), { times: 1 });
    await this.submitText(text);
  }

  async assertRetainedDraft() {
    await expect(this.conversation().getByRole('alert')).toHaveText('Could not send the message. Please retry.');
    await expect(this.page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue(this.lastSubmittedText);
    await expect(this.conversation().getByTestId('chat-message')).toHaveCount(0);
    assert.deepEqual(await this.allChats(), this.chatsBeforeSend);
    assert.equal(this.streamRequests.length, this.requestsBeforeSend + 1);
  }

  async retryDraft() {
    const text = await this.page.getByRole('textbox', { name: 'Message', exact: true }).inputValue();
    await this.submitText(text);
  }

  async failedConversation() {
    const target = (await this.allChats()).find((chat) => chat.id !== this.selectedId);
    this.failedConversationExpected = (await this.world.request('GET', `/chats/${target.id}`)).json;
    this.departingMessages = (await this.world.request('GET', `/chats/${this.selectedId}`)).json.messages;
    await this.failMutation('GET', target.id);
    this.selectedId = target.id;
    await this.history().locator(`[data-chat-id="${target.id}"]`).click();
  }

  async assertConversationFailed() {
    await expect(this.conversation().getByRole('alert')).toContainText('Could not load this conversation.');
    await expect(this.conversation().getByRole('button', { name: 'Retry conversation', exact: true })).toBeVisible();
    await expect(this.conversation().getByTestId('chat-message')).toHaveCount(0);
  }

  async retryConversation() { await this.conversation().getByRole('button', { name: 'Retry conversation', exact: true }).click(); }

  async assertStreamingDisabled() {
    await expect(this.conversation().getByTestId('chat-message')).toHaveCount(this.beforeSend.length + 2);
    await expect(this.conversation().getByTestId('chat-message').last()).toHaveAttribute('data-state', 'streaming');
    await expect(this.page.getByRole('textbox', { name: 'Message', exact: true })).toBeDisabled();
    await expect(this.page.getByRole('button', { name: 'Send message', exact: true })).toBeDisabled();
  }

  async attemptDuplicate() {
    await this.page.getByRole('textbox', { name: 'Message', exact: true }).dispatchEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true });
    await this.world.userAction('Attempt to click disabled "Send message"',
      () => this.page.getByRole('button', { name: 'Send message', exact: true }).evaluate((button) => button.click()));
  }

  async assertOneSubmission() {
    assert.equal(this.streamRequests.length, this.requestsBeforeSend + 1);
    const messages = (await this.world.request('GET', `/chats/${this.selectedId}`)).json.messages;
    assert.equal(messages.length, this.beforeSend.length + 2);
    assert.equal(messages.at(-2).role, 'user');
    assert.equal(messages.at(-2).content, this.lastSubmittedText);
    assert.equal(messages.at(-1).role, 'response');
    this.interruptedId = messages.at(-1).id;
  }

  async interruptStream() {
    const response = this.conversation().getByTestId('chat-message').last();
    await expect(response.getByRole('heading', { name: 'header', level: 1, exact: true })).toBeVisible();
    await expect(response.locator('p')).toHaveCount(0);
    await this.page.evaluate(() => window.acceptanceStreamAbort.abort());
  }

  async assertInterrupted(withError = true) {
    const response = this.conversation().getByTestId('chat-message').last();
    await expect(response).toHaveAttribute('data-state', 'interrupted');
    if (withError) await expect(this.conversation().getByRole('alert')).toHaveText('Response interrupted. Your saved message is retained.');
    await expect.poll(async () => (await this.world.request('GET', `/chats/${this.selectedId}`)).json.messages.at(-1).state).toBe('interrupted');
    const saved = (await this.world.request('GET', `/chats/${this.selectedId}`)).json.messages;
    assert.equal(saved.at(-1).id, this.interruptedId);
    assert.equal(saved.at(-1).content, '# header');
    assert.equal(saved.at(-2).content, 'Interrupted response');
    await expect(this.conversation().getByTestId('chat-message').nth(saved.length - 2)).toHaveText('Interrupted response');
  }

  async reloadInterrupted() {
    const chat = (await this.world.request('GET', `/chats/${this.selectedId}`)).json.chat;
    await this.page.reload();
    await this.selectChat(chat.title);
  }

  async switchDuringStream() {
    await expect(this.conversation().getByTestId('chat-message')).toHaveCount(this.beforeSend.length + 2);
    await expect(this.conversation().getByTestId('chat-message').last()).toHaveAttribute('data-state', 'streaming');
    this.departingStreamId = this.selectedId;
    const target = (await this.allChats()).find((chat) => chat.id !== this.selectedId);
    this.switchedConversation = (await this.world.request('GET', `/chats/${target.id}`)).json;
    // Simulate a transport that cannot cancel: real late server events still arrive.
    await this.page.evaluate(() => { window.acceptanceRealAbort = AbortController.prototype.abort; AbortController.prototype.abort = () => {}; });
    try { await this.selectChat(target.title); }
    finally { await this.page.evaluate(() => { AbortController.prototype.abort = window.acceptanceRealAbort; window.acceptanceSwitchTime = performance.now(); }); }
  }

  async assertLateChunksIsolated() {
    await expect.poll(async () => (await this.world.request('GET', `/chats/${this.departingStreamId}`)).json.messages.at(-1).state).toBe('complete');
    await this.page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const late = await this.page.evaluate(() => window.acceptanceNetworkFrames.filter((frame) => frame.time > window.acceptanceSwitchTime).map((frame) => frame.text).join(''));
    assert.ok(late.includes('2nd message') && late.includes('small header'), 'Real late chunks must have arrived after selection');
    const rendered = this.conversation().getByTestId('chat-message');
    await expect(rendered).toHaveCount(this.switchedConversation.messages.length);
    assert.deepEqual(await rendered.evaluateAll((rows) => rows.map((row) => row.dataset.messageId)), this.switchedConversation.messages.map((message) => message.id));
    assert.deepEqual((await this.world.request('GET', `/chats/${this.selectedId}`)).json, this.switchedConversation);
    await expect(this.conversation().getByText('Switch during streaming', { exact: true })).toHaveCount(0);
  }

  async attemptPrivateOperations(previous = false) {
    this.privateTarget = previous ? this.previousChat : this.otherChat;
    this.privateOwnerToken = previous ? this.account.token : this.otherAccount.token;
    const owned = await this.world.request('GET', `/chats/${this.privateTarget.id}`, { token: this.privateOwnerToken });
    assert.equal(owned.status, 200);
    this.privateSnapshot = owned.json;
    this.deniedOperations = [];
    for (const [method, path, body] of [
      ['GET', `/chats/${this.privateTarget.id}`],
      ['PATCH', `/chats/${this.privateTarget.id}`, { title: 'Unauthorized title' }],
      ['DELETE', `/chats/${this.privateTarget.id}`],
      ['POST', '/chats/stream', { text: 'Unauthorized submission', chat_id: this.privateTarget.id }],
    ]) {
      const result = await this.world.request(method, path, { body });
      const missingId = randomUUID();
      const missing = await this.world.request(method, method === 'POST' ? path : `/chats/${missingId}`, { body: method === 'POST' ? { ...body, chat_id: missingId } : body });
      assert.equal(result.status, missing.status);
      assert.deepEqual(result.json, missing.json);
      this.deniedOperations.push(result);
    }
  }

  async assertPrivateRejected() {
    assert.equal(this.deniedOperations.length, 4);
    for (const result of this.deniedOperations) { assert.equal(result.status, 404); assert.deepEqual(result.json, { detail: 'Chat not found' }); }
    const unchanged = await this.world.request('GET', `/chats/${this.privateTarget.id}`, { token: this.privateOwnerToken });
    assert.deepEqual(unchanged.json, this.privateSnapshot);
  }

  async logout() {
    await this.page.getByTestId('user-menu').click();
    await this.page.getByRole('menuitem', { name: 'Log Out', exact: true }).click();
    await this.page.waitForURL('/login');
    this.world.token = null;
    this.selectedId = null;
    assert.equal(await this.page.evaluate(() => localStorage.getItem('access_token')), null);
  }

  async switchAccount() {
    this.previousChat = (await this.world.request('GET', `/chats/${this.selectedId}`)).json.chat;
    await this.logout();
    await this.world.pages.login.submit(this.otherAccount.email, this.otherAccount.password);
    await this.page.waitForURL('/');
    this.world.token = await this.page.evaluate(() => localStorage.getItem('access_token'));
    this.otherAccount.token = this.world.token;
  }

  async assertOtherAccountOnly() {
    await expect(this.rows()).toHaveCount(1);
    assert.deepEqual((await this.allChats()).map((chat) => [chat.id, chat.owner_id]), [[this.otherChat.id, this.otherAccount.user.id]]);
    await expect(this.rows()).toHaveText('Private chat');
    await this.assertNewChat();
  }

  async assertEmptyHistory() {
    await expect(this.history().getByText('No chats yet', { exact: true })).toBeVisible();
    await expect(this.rows()).toHaveCount(0);
    assert.deepEqual(await this.allChats(), []);
    const requests = this.historyRequests.length;
    await this.world.userAction('Scroll empty chat history', () => this.history().getByTestId('history-scroll').evaluate(async (element) => {
      element.dispatchEvent(new Event('scroll', { bubbles: true }));
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }));
    assert.equal(this.historyRequests.length, requests);
  }

  async logoutAndOpen() { await this.logout(); await this.open(); }

  async signedOutOperations() {
    const id = this.previousChat.id;
    this.unauthenticated = [];
    for (const [method, path, body] of [
      ['GET', '/chats'], ['GET', `/chats/${id}`], ['PATCH', `/chats/${id}`, { title: 'Signed out' }],
      ['DELETE', `/chats/${id}`], ['POST', '/chats/stream', { text: 'Signed out', chat_id: id }],
    ]) this.unauthenticated.push(await this.world.request(method, path, { token: null, body }));
  }

  async assertAuthenticationRequired() {
    assert.equal(this.unauthenticated.length, 5);
    for (const result of this.unauthenticated) { assert.equal(result.status, 401); assert.deepEqual(result.json, { detail: 'Not authenticated' }); }
    const unchanged = await this.world.request('GET', `/chats/${this.previousChat.id}`, { token: this.account.token });
    assert.deepEqual(unchanged.json, this.privateSnapshot);
  }

  async assertSavedConversation() {
    const response = await this.world.request('GET', `/chats/${this.selectedId}`);
    assert.equal(response.status, 200);
    const messages = response.json.messages;
    if (this.failedConversationExpected?.chat.id === this.selectedId) assert.deepEqual(response.json, this.failedConversationExpected);
    else assert.deepEqual(messages.map((message) => message.content), ['Saved question', 'Saved answer']);
    const rendered = this.conversation().getByTestId('chat-message');
    await expect(rendered).toHaveCount(messages.length);
    for (let index = 0; index < messages.length; index++) {
      if (messages[index].role === 'user' || !messages[index].content.startsWith('#')) await expect(rendered.nth(index)).toHaveText(messages[index].content);
      else await this.assertMarkdown('header', '2nd message', 'small header');
    }
    const ids = await rendered.evaluateAll((rows) => rows.map((row) => row.dataset.messageId));
    assert.deepEqual(ids, messages.map((message) => message.id));
  }
}

module.exports = { DevelopPage };
