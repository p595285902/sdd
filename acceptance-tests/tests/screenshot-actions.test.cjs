'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { ActionRecorder, instrumentPages, ACTION_MEDIA_TYPE } = require('../screenshot-actions.cjs');

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'screenshot-actions-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const events = [];
  const page = {
    getByRole(role, { name }) {
      return {
        async click() { events.push(`click:${name}`); },
        async fill(value) { events.push(`fill:${name}:${value}`); },
        getByRole: page.getByRole.bind(page),
        filter() { return this; },
        first() { return this; },
        async innerText() { return name; },
      };
    },
    async goto(url) { events.push(`goto:${url}`); },
    async screenshot(options) {
      events.push('screenshot');
      const image = Buffer.from(events.join('|'));
      fs.writeFileSync(options.path, image);
      return image;
    },
  };
  const world = {
    page, screenshotDirectory: directory, attachments: [],
    attach(data, options) { this.attachments.push({ data, options }); },
  };
  const recorder = new ActionRecorder(world);
  instrumentPages(world, recorder);
  recorder.beginStep();
  return { world, recorder, page, events, directory };
}

function actions(world) {
  return world.attachments.filter(item => item.options.mediaType === ACTION_MEDIA_TYPE)
    .map(item => JSON.parse(item.data));
}

test('combined helper actions get distinct images before the next interaction', async t => {
  const { world, events, directory } = fixture(t);
  const dialog = world.page.getByRole('dialog', { name: 'Rename chat' });
  await world.page.getByRole('button', { name: 'Rename chat' }).click();
  await dialog.getByRole('textbox', { name: 'Title' }).fill('Renamed chat');
  await dialog.getByRole('button', { name: 'Save title' }).click();

  assert.deepEqual(events, ['click:Rename chat', 'screenshot', 'fill:Title:Renamed chat', 'screenshot', 'click:Save title', 'screenshot']);
  const records = actions(world);
  assert.deepEqual(records.map(item => item.number), [1, 2, 3]);
  assert.match(records[0].label, /Click.*Rename chat/);
  assert.match(records[1].label, /Fill.*Title/);
  assert.match(records[2].label, /Click.*Save title/);
  assert.equal(new Set(records.map(item => item.fileName)).size, 3);
  assert.equal(fs.readdirSync(directory).length, 3);
  const images = world.attachments.filter(item => item.options.mediaType === 'image/png');
  assert.equal(new Set(images.map(item => item.data.toString())).size, 3);
});

test('captures only while a Gherkin step is active, not reads or assertions', async t => {
  const { world, recorder } = fixture(t);
  await world.page.getByRole('heading', { name: 'Title' }).innerText();
  recorder.endStep();
  await world.page.goto('/outside-step');
  assert.equal(world.attachments.length, 0);
});

test('page replacements remain instrumented and step action counters reset', async t => {
  const { world, recorder, page } = fixture(t);
  await world.page.goto('/one');
  recorder.endStep();
  world.page = { ...page };
  recorder.beginStep();
  await world.page.goto('/two');
  const records = actions(world);
  assert.deepEqual(records.map(item => item.number), [1, 1]);
  assert.notEqual(records[0].fileName, records[1].fileName);
});

test('failed actions preserve earlier images and the original error', async t => {
  const { world, recorder } = fixture(t);
  await world.page.goto('/one');
  const error = new Error('click failed');
  await assert.rejects(recorder.perform('Click Save', async () => { throw error; }), actual => actual === error);
  assert.deepEqual(actions(world).map(item => item.status), ['PASSED', 'FAILED']);
  assert.equal(actions(world)[1].error, 'click failed');
  assert.equal(world.attachments.filter(item => item.options.mediaType === 'image/png').length, 2);
});

test('capture failures are reported without masking an action failure', async t => {
  const { world, recorder, page } = fixture(t);
  page.screenshot = async () => { throw new Error('camera failed'); };
  const original = new Error('action failed');
  await assert.rejects(recorder.perform('Click Save', async () => { throw original; }), actual => actual === original);
  assert.equal(actions(world)[0].captureError, 'camera failed');
  assert.equal(actions(world)[0].fileName, null);
  await assert.rejects(recorder.perform('Click Retry', async () => {}), /camera failed/);
});

test('explicit custom actions wait for readiness and avoid nested duplicate captures', async t => {
  const { world, recorder, events } = fixture(t);
  await recorder.perform('Save title', () => world.page.getByRole('button', { name: 'Save title' }).click(), async () => {
    events.push('dialog closed');
  });
  assert.deepEqual(events, ['click:Save title', 'dialog closed', 'screenshot']);
  assert.equal(actions(world).length, 1);
});

test('fluent locator methods stay bound and password labels omit values', async t => {
  const { world } = fixture(t);
  await world.page.getByRole('textbox', { name: 'Password' }).filter({}).first().fill('private-secret');
  assert.equal(actions(world).length, 1);
  assert.doesNotMatch(actions(world)[0].label, /private-secret/);
});

test('real Playwright locators, assertions, keyboard and replacement pages retain action capture', async t => {
  const { chromium, expect } = require('@playwright/test');
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const { world, recorder } = fixture(t);
  world.page = await browser.newPage();
  await world.page.setContent(`<button onclick="document.querySelector('dialog').showModal()">Rename chat</button>
    <h1>Original title</h1><dialog aria-label="Rename chat"><label>Title<input></label>
    <button onclick="document.querySelector('h1').textContent=document.querySelector('input').value;document.querySelector('dialog').close()">Save title</button></dialog>`);
  await world.page.getByRole('button', { name: 'Rename chat' }).click();
  const dialog = world.page.getByRole('dialog', { name: 'Rename chat' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('textbox', { name: 'Title' }).fill('Renamed chat');
  await recorder.perform('Click "Save title"', () => dialog.getByRole('button', { name: 'Save title' }).click(), () => expect(dialog).toBeHidden());
  await expect(world.page.getByRole('heading')).toHaveText('Renamed chat');
  assert.equal(actions(world).length, 3);
  const images = world.attachments.filter(item => item.options.mediaType === 'image/png');
  assert.equal(new Set(images.map(item => item.data.toString('base64'))).size, 3);
  world.page = await browser.newPage();
  await world.page.setContent('<input aria-label="Message">');
  await world.page.getByRole('textbox', { name: 'Message' }).focus();
  await world.page.keyboard.type('Hello');
  await expect(world.page.getByRole('textbox', { name: 'Message' })).toHaveValue('Hello');
  assert.equal(actions(world).length, 5);
});
