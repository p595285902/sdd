'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const hookPath = path.resolve(__dirname, '../screenshot-hooks.cjs');

// Register the real hooks with a tiny Cucumber stand-in. Filesystem work uses
// an isolated directory; browser capture itself is covered by the real suite.
function loadHooks(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acceptance-screenshots-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const hooks = {};
  const cucumber = Object.fromEntries(['BeforeAll', 'Before', 'BeforeStep', 'AfterStep'].map((name) => [
    name, (hook) => { hooks[name] = hook; },
  ]));
  vm.runInNewContext(fs.readFileSync(hookPath, 'utf8'), {
    __dirname: root,
    require: (name) => name === '@cucumber/cucumber' ? cucumber
      : require(name.startsWith('.') ? path.resolve(path.dirname(hookPath), name) : name),
  }, { filename: hookPath });
  return { hooks, root, directory: path.join(root, 'reports', 'screenshots') };
}

function scenario(id = 'run-1', name = 'Shared scenario / title') {
  return { pickle: { name }, testCaseStartedId: id };
}

function step(text, status = 'PASSED') {
  return { pickleStep: { text }, result: { status } };
}

function world() {
  return {
    attachments: [],
    page: {
      async screenshot(options) {
        fs.writeFileSync(options.path, Buffer.from('PNG fixture'));
        return Buffer.from('PNG fixture');
      },
    },
    attach(data, options) { this.attachments.push({ data, options }); },
  };
}

test('cleanup removes old screenshots but preserves other reports', async (t) => {
  const { hooks, root, directory } = loadHooks(t);
  fs.mkdirSync(path.join(directory, 'old-scenario'), { recursive: true });
  fs.writeFileSync(path.join(directory, 'old-scenario', 'old.png'), 'old screenshot');
  const report = path.join(root, 'reports', 'keep.html');
  fs.writeFileSync(report, 'keep this report');

  await hooks.BeforeAll();

  assert.deepEqual(fs.readdirSync(directory), []);
  assert.equal(fs.readFileSync(report, 'utf8'), 'keep this report');
});

test('captures each executed step in order and attaches its PNG', async (t) => {
  const { hooks, directory } = loadHooks(t);
  await hooks.BeforeAll();
  const current = world();
  const captures = [];
  const screenshot = current.page.screenshot;
  current.page.screenshot = async (options) => {
    captures.push(options);
    return screenshot(options);
  };
  await hooks.Before.call(current, scenario());

  await hooks.AfterStep.call(current, step('the user opens /develop'));
  await hooks.AfterStep.call(current, step('the page is visible'));

  const folders = fs.readdirSync(directory);
  assert.equal(folders.length, 1);
  const files = fs.readdirSync(path.join(directory, folders[0])).sort();
  assert.deepEqual(files, [
    '001-passed-the-user-opens-develop.png',
    '002-passed-the-page-is-visible.png',
  ]);
  assert.equal(captures.length, 2);
  assert.ok(captures.every((options) => options.fullPage === true && options.timeout > 0));
  assert.equal(current.attachments.length, 2);
  for (const [index, attachment] of current.attachments.entries()) {
    assert.equal(attachment.options.mediaType, 'image/png');
    assert.equal(attachment.options.fileName, files[index]);
    assert.deepEqual(attachment.data, Buffer.from('PNG fixture'));
  }
});

test('captures failed steps too', async (t) => {
  const { hooks, directory } = loadHooks(t);
  await hooks.BeforeAll();
  const current = world();
  await hooks.Before.call(current, scenario());
  await hooks.AfterStep.call(current, step('the assertion fails', 'FAILED'));

  const [folder] = fs.readdirSync(directory);
  assert.deepEqual(fs.readdirSync(path.join(directory, folder)), [
    '001-failed-the-assertion-fails.png',
  ]);
  assert.equal(current.attachments.length, 1);
});

test('duplicate scenario names, outline rows and retries cannot overwrite each other', async (t) => {
  const { hooks, directory } = loadHooks(t);
  await hooks.BeforeAll();
  for (const id of ['example-1', 'example-2', 'retry-1']) {
    const current = world();
    await hooks.Before.call(current, scenario(id));
    await hooks.AfterStep.call(current, step('the same step'));
  }

  const folders = fs.readdirSync(directory);
  assert.equal(folders.length, 3);
  for (const folder of folders) {
    assert.ok(!folder.includes('/'));
    assert.deepEqual(fs.readdirSync(path.join(directory, folder)), [
      '001-passed-the-same-step.png',
    ]);
  }
});

test('filenames are safe and bounded, including Unicode-only step text', async (t) => {
  const { hooks, directory } = loadHooks(t);
  await hooks.BeforeAll();
  const current = world();
  await hooks.Before.call(current, scenario('run-1', '../'.repeat(200)));
  await hooks.AfterStep.call(current, step('../'.repeat(200)));
  await hooks.AfterStep.call(current, step('🙂'));
  await hooks.AfterStep.call(current, step('a'.repeat(1000)));

  const [folder] = fs.readdirSync(directory);
  assert.ok(folder.length < 200);
  const files = fs.readdirSync(path.join(directory, folder));
  assert.equal(files.length, 3);
  assert.ok(files.every((file) => file.length < 200 && !file.includes('..')));
});

test('capture errors fail the hook rather than silently losing a screenshot', async (t) => {
  const { hooks } = loadHooks(t);
  await hooks.BeforeAll();
  const current = world();
  await hooks.Before.call(current, scenario());
  current.page.screenshot = async () => { throw new Error('capture failed'); };

  await assert.rejects(hooks.AfterStep.call(current, step('a step')), /capture failed/);
  assert.equal(current.attachments.length, 1);
  assert.match(current.attachments[0].data, /Screenshot capture failed: capture failed/);
});

test('action steps get child images, while subsequent action-free steps retain their screenshot', async t => {
  const { hooks, directory } = loadHooks(t);
  await hooks.BeforeAll();
  const current = world();
  current.page.goto = async () => {};
  await hooks.Before.call(current, scenario());
  await hooks.BeforeStep.call(current);
  await current.page.goto('/first');
  await current.page.goto('/second');
  await hooks.AfterStep.call(current, step('a combined step'));
  await hooks.BeforeStep.call(current);
  await hooks.AfterStep.call(current, step('an assertion'));

  const [folder] = fs.readdirSync(directory);
  const files = fs.readdirSync(path.join(directory, folder));
  assert.equal(files.length, 3);
  assert.equal(files.filter(file => file.includes('action-')).length, 2);
  assert.ok(files.includes('002-passed-an-assertion.png'));
});

test('a fallback capture error does not mask an already failed step', async t => {
  const { hooks } = loadHooks(t);
  await hooks.BeforeAll();
  const current = world();
  await hooks.Before.call(current, scenario());
  current.page.screenshot = async () => { throw new Error('capture failed'); };
  await hooks.AfterStep.call(current, step('a failed assertion', 'FAILED'));
  assert.match(current.attachments[0].data, /capture failed/);
});
