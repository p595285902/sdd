'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { test } = require('node:test');
const { load } = require('cheerio');
const { chromium, expect } = require('@playwright/test');
const { toReportData, renderReport } = require('../screenshot-report.cjs');

function attempt({ image = 'cG5n', number = 0, name = 'Example scenario' } = {}) {
  return {
    attempt: number,
    willBeRetried: false,
    pickle: {
      name,
      uri: '.extracted/changes/example/specs/example/spec.feature',
      steps: [
        { id: 'step-1', text: 'a page is open', astNodeIds: ['ast-1'] },
        { id: 'step-2', text: 'the page changes', astNodeIds: ['ast-2'] },
        { id: 'step-3', text: 'a skipped assertion', astNodeIds: ['ast-3'] },
      ],
    },
    gherkinDocument: { feature: { children: [{ scenario: { location: { line: 10 }, steps: [
      { id: 'ast-1', keyword: 'Given ', location: { line: 12 } },
      { id: 'ast-2', keyword: 'When ', location: { line: 14 } },
      { id: 'ast-3', keyword: 'Then ', location: { line: 16 } },
    ] } }] } },
    testCase: { testSteps: [
      { id: 'before' },
      { id: 'test-1', pickleStepId: 'step-1' },
      { id: 'test-2', pickleStepId: 'step-2' },
      { id: 'test-3', pickleStepId: 'step-3' },
    ] },
    stepResults: {
      before: { status: 'PASSED' },
      'test-1': { status: 'PASSED' },
      'test-2': { status: 'FAILED', message: 'Expected the page to change' },
      'test-3': { status: 'SKIPPED' },
    },
    stepAttachments: {
      'test-1': [{ mediaType: 'image/png', contentEncoding: 'BASE64', body: image, fileName: '001.png' }],
      'test-2': [{ mediaType: 'image/png', contentEncoding: 'BASE64', body: image, fileName: '002.png' }],
    },
    worstTestStepResult: { status: 'FAILED' },
  };
}

function actionAttachments({ number = 1, label = 'Open the page', status = 'PASSED',
  fileName = 'action.png', error = '', captureError = '', image = 'YWN0aW9u', encoding = 'IDENTITY' } = {}) {
  const body = JSON.stringify({ number, label, status, fileName, error, captureError });
  return [
    ...(fileName && image ? [{ mediaType: 'image/png', contentEncoding: 'BASE64', body: image, fileName }] : []),
    { mediaType: 'application/vnd.acceptance.action+json', contentEncoding: encoding,
      body: encoding === 'BASE64' ? Buffer.from(body).toString('base64') : body },
  ];
}

test('action metadata preserves attachment order and matches named images without stealing the step fallback', () => {
  const input = attempt();
  const first = actionAttachments({ number: 8, label: 'Type a message', fileName: 'type.png', image: 'dHlwZQ==' });
  const second = actionAttachments({ number: 2, label: 'Send the message', fileName: 'send.png', image: 'c2VuZA==', encoding: 'BASE64' });
  // Image and metadata positions need not be adjacent; metadata order is execution order.
  input.stepAttachments['test-1'] = [second[0], first[0], first[1], second[1], ...input.stepAttachments['test-1']];
  const [scenario] = toReportData([input]);
  const step = scenario.steps[0];
  assert.equal(step.id, 'run-0-step-0');
  assert.deepEqual(step.actions, [
    { id: 'run-0-step-0-action-1', number: 8, label: 'Type a message', status: 'PASSED', error: '', captureError: '',
      image: { fileName: 'type.png', body: 'dHlwZQ==' } },
    { id: 'run-0-step-0-action-2', number: 2, label: 'Send the message', status: 'PASSED', error: '', captureError: '',
      image: { fileName: 'send.png', body: 'c2VuZA==' } },
  ]);
  assert.equal(step.image.fileName, '001.png');
  assert.deepEqual(scenario.steps[1].actions, []);
});

test('failed actions, failed captures, and missing action images keep their own errors and parent status', () => {
  const input = attempt();
  input.stepAttachments['test-2'] = [
    ...actionAttachments({ status: 'FAILED', error: 'Click failed', fileName: 'failed.png' }),
    ...actionAttachments({ number: 2, fileName: null, captureError: 'Page is closed' }),
    ...actionAttachments({ number: 3, status: 'FAILED', fileName: null, error: 'Navigation failed', captureError: 'Browser is closed' }),
    ...actionAttachments({ number: 4, fileName: 'missing.png', image: null }),
  ];
  const step = toReportData([input])[0].steps[1];
  assert.equal(step.image, null, 'Action-only images must not become the statement screenshot');
  assert.equal(step.status, 'FAILED');
  assert.equal(step.error, 'Expected the page to change');
  assert.deepEqual(step.actions.map(action => [action.status, action.error, action.captureError, Boolean(action.image)]), [
    ['FAILED', 'Click failed', '', true], ['PASSED', '', 'Page is closed', false],
    ['FAILED', 'Navigation failed', 'Browser is closed', false], ['PASSED', '', '', false],
  ]);
});

test('action images and identities stay associated with their test step and retry', () => {
  const input = attempt();
  const retry = attempt({ number: 1 });
  input.stepAttachments.before = actionAttachments({ image: 'aG9vaw==' });
  input.stepAttachments['test-1'] = actionAttachments({ image: 'Zmlyc3Q=' });
  input.stepAttachments['test-2'] = actionAttachments({ image: 'c2Vjb25k' });
  retry.stepAttachments['test-1'] = actionAttachments({ image: 'cmV0cnk=' });
  retry.stepAttachments['test-2'] = actionAttachments({ image: null });
  const runs = toReportData([input, retry]);
  assert.deepEqual(runs.flatMap(run => run.steps.flatMap(step => step.actions.map(action => action.image?.body || null))),
    ['Zmlyc3Q=', 'c2Vjb25k', 'cmV0cnk=', null]);
  const ids = runs.flatMap(run => run.steps.flatMap(step => step.actions.map(action => action.id)));
  assert.equal(new Set(ids).size, 4);
  assert.ok(runs.every(run => run.steps[0].image === null));
});

test('malformed or unsupported action metadata does not break report generation', () => {
  const input = attempt();
  const metadata = (body, contentEncoding = 'IDENTITY') => ({
    mediaType: 'application/vnd.acceptance.action+json', contentEncoding, body,
  });
  input.stepAttachments['test-1'].push(metadata('{'), metadata('null'), metadata('{}'),
    metadata('[]'), metadata('invalid base64', 'BASE64'), metadata('{}', 'UNKNOWN'));
  const step = toReportData([input])[0].steps[0];
  assert.deepEqual(step.actions, []);
  assert.equal(step.image.fileName, '001.png');
});

test('report data maps images to Gherkin steps, not hooks', () => {
  const [scenario] = toReportData([attempt()]);
  assert.equal(scenario.steps.length, 3);
  assert.equal(scenario.uri, 'openspec/changes/example/specs/example/spec.md');
  assert.deepEqual(scenario.steps.map(s => s.keyword), ['Given', 'When', 'Then']);
  assert.deepEqual(scenario.steps.map(s => s.status), ['PASSED', 'FAILED', 'SKIPPED']);
  assert.equal(scenario.steps[0].image.body, 'cG5n');
  assert.equal(scenario.steps[0].line, 12);
  assert.equal(scenario.steps[1].error, 'Expected the page to change');
  assert.equal(scenario.steps[2].image, null);
});

function comment(line, text) {
  return { location: { line, column: 1 }, text };
}

test('explicit task-group comments assign steps and aggregate actual results', () => {
  const input = attempt();
  input.gherkinDocument.comments = [
    comment(9, '# task group Outside this scenario'),
    comment(11, '# task group 1: Setup'),
    comment(13, '# This explanatory comment must not start a new group'),
    comment(15, '# task group: Checks'),
  ];
  const [scenario] = toReportData([input]);
  assert.deepEqual(scenario.taskGroups.map(g => [g.name, g.status, g.stepCount]), [
    ['1: Setup', 'FAILED', 2], ['Checks', 'SKIPPED', 1],
  ]);
  assert.equal(scenario.steps[0].taskGroupId, scenario.taskGroups[0].id);
  assert.equal(scenario.steps[1].taskGroupId, scenario.taskGroups[0].id);
  assert.equal(scenario.steps[2].taskGroupId, scenario.taskGroups[1].id);
  assert.equal(scenario.steps.length, 3);
});

test('existing bare group headings work, with unique identities for duplicate titles and retries', () => {
  const input = attempt();
  input.gherkinDocument.comments = [comment(11, '# Existing group'), comment(15, '# Existing group')];
  const runs = toReportData([input, { ...input, attempt: 1 }]);
  assert.equal(runs[0].taskGroups.length, 2);
  assert.deepEqual(runs[0].taskGroups.map(g => g.name), ['Existing group', 'Existing group']);
  assert.equal(new Set(runs.flatMap(r => r.taskGroups.map(g => g.id))).size, 4);
});

test('task-group comments cannot leak between backgrounds and scenarios', () => {
  const input = attempt();
  input.gherkinDocument.feature.children.unshift({ background: {
    location: { line: 2 },
    steps: [{ id: 'ast-background', keyword: 'Given ', location: { line: 4 } }],
  } });
  input.gherkinDocument.comments = [comment(3, '# task group Background setup')];
  input.pickle.steps.unshift({ id: 'step-background', text: 'background setup', astNodeIds: ['ast-background'] });
  input.testCase.testSteps.unshift({ id: 'test-background', pickleStepId: 'step-background' });
  input.stepResults['test-background'] = { status: 'PASSED' };
  const [scenario] = toReportData([input]);
  assert.equal(scenario.taskGroups.length, 1);
  assert.equal(scenario.taskGroups[0].name, 'Background setup');
  assert.equal(scenario.taskGroups[0].stepCount, 1);
  assert.equal(scenario.steps[0].taskGroupId, scenario.taskGroups[0].id);
  assert.ok(scenario.steps.slice(1).every(s => s.taskGroupId === null));
});

test('duplicate names and retries retain separate step identities', () => {
  const runs = toReportData([attempt(), attempt({ number: 1 })]);
  assert.equal(runs.length, 2);
  assert.equal(runs[1].attempt, 2);
  const ids = runs.flatMap(r => r.steps.map(s => s.id));
  assert.equal(new Set(ids).size, 6);
});

test('hook failures and unsupported attachments cannot masquerade as screenshots', () => {
  const input = attempt();
  input.stepResults.before = { status: 'FAILED', message: 'Browser setup failed' };
  input.stepAttachments['test-1'] = [{ mediaType: 'text/html', contentEncoding: 'BASE64', body: 'bad' }];
  const [scenario] = toReportData([input]);
  assert.deepEqual(scenario.errors, ['Browser setup failed']);
  assert.equal(scenario.status, 'FAILED');
  assert.equal(scenario.steps[0].image, null);
});

test('embedded step and action text cannot break out of the report data script', () => {
  const input = attempt({ name: '</script><script>window.injected = true</script>' });
  input.stepAttachments['test-1'].push(...actionAttachments({ label: input.pickle.name,
    error: '<img src=x onerror="window.injected = true">', captureError: '</script><script>bad()</script>',
    fileName: '</script>.png' }));
  const html = renderReport([input]);
  assert.ok(html.startsWith('<!doctype html>'));
  assert.ok(!html.includes(input.pickle.name));
  assert.ok(html.includes('\\u003c/script>'));
  assert.ok(html.includes('<title>Step Screenshots</title>'));
  assert.ok(!html.includes('<!--REPORT_DATA-->'));
});

test('Cucumber writes the custom report on failure without hiding the failing exit code', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'screenshot-formatter-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const feature = path.join(root, 'example.feature');
  const steps = path.join(root, 'steps.cjs');
  const config = path.join(root, 'cucumber.json');
  const report = path.join(root, 'screenshot report #1.html');
  fs.writeFileSync(feature, 'Feature: Screenshot report\n  Scenario: A failure\n    # task group Setup\n    Given a captured step\n    # task group Assertions\n    When an assertion fails\n    Then a skipped step\n');
  fs.writeFileSync(steps, `
    const { Given, When, Then } = require(${JSON.stringify(require.resolve('@cucumber/cucumber'))});
    Given('a captured step', function () {
      this.attach(Buffer.from('Action PNG fixture'), { mediaType: 'image/png', fileName: 'action-1.png' });
      this.attach(JSON.stringify({ number: 1, label: 'Open the page', status: 'PASSED',
        fileName: 'action-1.png', error: '', captureError: '' }), 'application/vnd.acceptance.action+json');
      this.attach(Buffer.from('PNG fixture'), 'image/png');
    });
    When('an assertion fails', function () { throw new Error('Expected fixture failure'); });
    Then('a skipped step', function () {});
  `);
  fs.writeFileSync(config, JSON.stringify({ default: {
    paths: [feature], require: [steps],
    format: ['summary', [path.resolve(__dirname, '../screenshot-formatter.cjs'), report]],
  } }));
  const result = spawnSync(process.execPath, [
    path.resolve(__dirname, '../node_modules/@cucumber/cucumber/bin/cucumber.js'), '--config', 'cucumber.json',
  ], { cwd: root, encoding: 'utf8', timeout: 20_000 });
  assert.equal(result.status, 1, result.stderr || result.stdout);
  assert.match(result.stdout + result.stderr, /1 failed/);
  const notice = 'Screenshot report: ' + pathToFileURL(report).href;
  assert.ok(result.stderr.trimEnd().endsWith(notice), 'Print the encoded report URL after the run');
  assert.doesNotMatch(result.stderr, /Finished \(UTC\):|Elapsed:/);
  const html = fs.readFileSync(report, 'utf8');
  const timing = JSON.parse(load(html)('#run-data').text());
  assert.match(timing.finishedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.ok(timing.elapsedSeconds >= 0);
  assert.ok(!html.includes(notice), 'The terminal notice must not be appended to the HTML report');
  const data = JSON.parse(load(html)('#report-data').text());
  assert.equal(data[0].steps.length, 3);
  assert.equal(data[0].steps[0].image.body, Buffer.from('PNG fixture').toString('base64'));
  assert.equal(data[0].steps[0].actions.length, 1);
  assert.equal(data[0].steps[0].actions[0].image.body, Buffer.from('Action PNG fixture').toString('base64'));
  assert.equal(data[0].steps[0].actions[0].label, 'Open the page');
  assert.equal(data[0].steps[1].status, 'FAILED');
  assert.equal(data[0].steps[2].status, 'SKIPPED');
  assert.deepEqual(data[0].taskGroups.map(g => [g.name, g.status, g.stepCount]), [
    ['Setup', 'PASSED', 1], ['Assertions', 'FAILED', 2],
  ]);
});

test('finish time uses the viewer timezone, including day changes and daylight saving', async (t) => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const cases = [
    { timezoneId: 'Asia/Tokyo', instant: '2023-11-14T22:14:22.590Z', display: /11\/15\/2023, 07:14:22\sAM GMT\+9/ },
    { timezoneId: 'America/Los_Angeles', instant: '2023-07-01T12:00:00.000Z', display: /07\/01\/2023, 05:00:00\sAM PDT/ },
  ];
  for (const entry of cases) {
    const page = await browser.newPage({ locale: 'en-US', timezoneId: entry.timezoneId });
    const finishedAt = Date.parse(entry.instant);
    await page.setContent(renderReport([], { startedAt: finishedAt - 1234, finishedAt }));
    await expect(page.locator('#finished-at')).toHaveText(entry.display);
    await expect(page.locator('#finished-at')).toHaveAttribute('datetime', entry.instant);
    await expect(page.locator('#run-timing')).toContainText('Finished (local):');
    await expect(page.locator('#elapsed')).toHaveText('1.23s');
    await page.close();
  }
});

test('two-panel report switches images, clears missing images, and works offline', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'screenshot-report-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 }, locale: 'en-US', timezoneId: 'America/Los_Angeles',
  });
  await page.setContent('<body style="background:teal">Screenshot fixture</body>');
  const image = (await page.screenshot()).toString('base64');
  await page.setContent('<body style="background:navy">Next screenshot fixture</body>');
  const nextImage = (await page.screenshot()).toString('base64');
  const input = attempt({ image });
  input.stepAttachments['test-2'][0].body = nextImage;
  const other = attempt({ image, number: 1, name: 'Another scenario' });
  const report = path.join(root, 'report.html');
  fs.writeFileSync(report, renderReport([input, other], {
    startedAt: 1700000000250, finishedAt: 1700000062590,
  }));
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.context().setOffline(true);
  await page.goto(pathToFileURL(report).href);
  await expect(page.locator('#finished-at')).toHaveText(/11\/14\/2023, 02:14:22\sPM PST/);
  await expect(page.locator('#finished-at')).toHaveAttribute('datetime', '2023-11-14T22:14:22.590Z');
  await expect(page.locator('#elapsed')).toHaveText('62.34s');
  await expect(page.locator('#run-timing')).toBeVisible();

  const buttons = page.locator('button.step');
  const preview = page.getByRole('img', { name: /a page is open/ });
  await expect(buttons).toHaveCount(6);
  await expect(preview).toBeVisible();
  assert.ok(await preview.evaluate(img => img.complete && img.naturalWidth > 0));
  const list = await page.getByRole('region', { name: 'Gherkin steps' }).boundingBox();
  const pane = await page.getByRole('region', { name: 'Screenshot' }).boundingBox();
  assert.ok(list.x + list.width <= pane.x + 1, 'Steps and screenshot must sit side by side');
  const status = await buttons.first().locator('.status').boundingBox();
  const text = await buttons.first().locator('.step-text').boundingBox();
  assert.ok(status.x >= list.x && status.x + status.width <= text.x,
    'Status must appear to the left of the step text in the steps panel');
  assert.ok(Math.abs(status.y - text.y) < 10, 'Status must share the first line with its step');

  await buttons.nth(1).click();
  await expect(page.getByRole('img', { name: /the page changes/ })).toBeVisible();
  await expect(buttons.nth(1)).toHaveAttribute('aria-pressed', 'true');
  await expect(buttons.first()).toHaveAttribute('aria-pressed', 'false');
  await buttons.nth(2).click();
  await expect(page.getByRole('img')).toHaveCount(0);
  await expect(page.getByText('No screenshot for this skipped step.', { exact: true })).toBeVisible();
  await buttons.nth(3).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('img', { name: /Another scenario/ })).toBeVisible();

  // Arrow navigation follows selection across scenarios, even from the preview.
  await page.getByRole('region', { name: 'Screenshot' }).click();
  await page.keyboard.press('ArrowUp');
  await expect(buttons.nth(2)).toHaveAttribute('aria-pressed', 'true');
  await expect(buttons.nth(2)).toBeFocused();
  await expect(page.getByRole('img')).toHaveCount(0);
  await page.keyboard.press('ArrowUp');
  await expect(buttons.nth(1)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('img')).toHaveAttribute('src', 'data:image/png;base64,' + nextImage);
  await page.keyboard.press('ArrowUp');
  await expect(buttons.first()).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('img')).toHaveAttribute('src', 'data:image/png;base64,' + image);
  await page.keyboard.press('ArrowUp');
  await expect(buttons.first()).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('ArrowDown');
  await expect(buttons.nth(1)).toBeFocused();
  await expect(page.getByRole('img')).toHaveAttribute('src', 'data:image/png;base64,' + nextImage);
  await page.keyboard.press('ArrowDown');
  await expect(buttons.nth(2)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('img')).toHaveCount(0);
  await page.keyboard.press('ArrowDown');
  await expect(buttons.nth(3)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('img', { name: /Another scenario/ })).toBeVisible();
  await buttons.last().click();
  await page.keyboard.press('ArrowDown');
  await expect(buttons.last()).toHaveAttribute('aria-pressed', 'true');
  assert.equal(await page.locator('button[aria-pressed="true"]').count(), 1);
  await buttons.nth(3).click();

  const groups = page.locator('details.scenario');
  const headings = groups.locator('summary');
  await expect(groups).toHaveCount(2);
  await headings.first().click();
  await expect(buttons.first()).not.toBeVisible();
  await expect(page.getByRole('img', { name: /Another scenario/ })).toBeVisible();
  await page.getByRole('region', { name: 'Screenshot' }).click();
  await page.keyboard.press('ArrowUp');
  await expect(buttons.nth(3)).toBeFocused();
  await expect(buttons.first()).not.toBeVisible();
  assert.equal(await groups.first().evaluate(group => group.open), false);
  await headings.last().click();
  await expect(buttons.nth(3)).not.toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(buttons.nth(3)).not.toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(buttons.nth(3)).toBeVisible();
  await expect(page.getByRole('img', { name: /Another scenario/ })).toBeVisible();
  await headings.first().focus();
  await page.keyboard.press('Enter');
  await expect(buttons.first()).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await expect(buttons.nth(3)).toBeVisible();
  await expect(page.getByRole('img')).toBeVisible();
  await page.emulateMedia({ colorScheme: 'dark' });
  assert.deepEqual(errors, []);
});

test('task groups collapse independently, arrows skip hidden steps, and left/right control summaries', async (t) => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.setContent('<body style="background:teal">Grouped screenshot fixture</body>');
  const image = (await page.screenshot()).toString('base64');
  const input = attempt({ image });
  input.gherkinDocument.comments = [
    comment(11, '# task group Setup'), comment(13, '# task group Actions and checks'),
  ];
  await page.setContent(renderReport([input, { ...input, attempt: 1 }]));
  const scenarios = page.locator('details.scenario');
  const groups = scenarios.first().locator('details.task-group');
  const buttons = page.locator('button.step');
  await expect(page.locator('details.task-group')).toHaveCount(4);
  await expect(groups.first().locator('summary')).toContainText('Setup');
  await expect(groups.last().locator(':scope > summary')).toContainText('Actions and checks');
  await expect(groups.first().locator('button.step')).toHaveCount(1);
  await expect(groups.last().locator('button.step')).toHaveCount(2);
  await groups.last().locator(':scope > summary').click();
  await expect(buttons.nth(1)).not.toBeVisible();
  await expect(buttons.first()).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(buttons.nth(3)).toBeFocused();
  assert.equal(await groups.last().evaluate(g => g.open), false);
  await page.keyboard.press('ArrowUp');
  await expect(buttons.first()).toBeFocused();
  await groups.first().locator('summary').click();
  await page.keyboard.press('ArrowDown');
  await expect(buttons.nth(3)).toBeFocused();
  assert.equal(await groups.first().evaluate(g => g.open), false);

  await scenarios.first().locator(':scope > summary').click();
  await buttons.nth(3).click();
  await page.keyboard.press('ArrowUp');
  await expect(buttons.nth(3)).toBeFocused();
  assert.equal(await scenarios.first().evaluate(g => g.open), false);
  await scenarios.first().locator(':scope > summary').focus();
  await page.keyboard.press('ArrowRight');
  assert.ok(await scenarios.first().evaluate(g => g.open));
  await groups.last().locator(':scope > summary').focus();
  await page.keyboard.press('ArrowRight');
  await expect(buttons.nth(1)).toBeVisible();
  await page.keyboard.press('ArrowLeft');
  await expect(buttons.nth(1)).not.toBeVisible();
  assert.equal(await groups.first().evaluate(g => g.open), false);
  await expect(page.getByRole('img')).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
});

test('action sections collapse independently and select their own screenshots and errors with keyboard navigation', async (t) => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setContent('<body style="background:teal">First action</body>');
  const firstImage = (await page.screenshot()).toString('base64');
  await page.setContent('<body style="background:navy">Second action</body>');
  const secondImage = (await page.screenshot()).toString('base64');
  const input = attempt({ image: secondImage });
  input.gherkinDocument.comments = [comment(11, '# task group Setup'), comment(13, '# task group Checks')];
  const unsafeLabel = '</script><img src=x onerror="window.injected=true">';
  const unsafeError = '<script>window.injected=true</script> Click failed';
  input.stepAttachments['test-1'] = [
    ...actionAttachments({ label: 'Open the page', fileName: 'open.png', image: firstImage }),
    ...actionAttachments({ number: 2, label: unsafeLabel, status: 'FAILED', error: unsafeError,
      fileName: 'click.png', image: secondImage, encoding: 'BASE64' }),
    ...actionAttachments({ number: 3, label: 'Navigate again', status: 'FAILED', error: 'Navigation failed',
      fileName: null, captureError: 'Page <closed>' }),
  ];
  input.stepAttachments['test-2'].push(
    ...actionAttachments({ number: 4, label: 'Inspect the page', fileName: 'inspect.png', image: firstImage }),
    ...actionAttachments({ number: 5, label: 'Check the page', fileName: 'check.png', image: firstImage }));
  await page.setContent(renderReport([input, { ...input, attempt: 1 }]));
  const scenarios = page.locator('details.scenario');
  const groups = scenarios.first().locator('details.task-group');
  const sections = page.locator('details.actions');
  const steps = page.locator('button.step');
  const actions = page.locator('button.action');
  await expect(steps).toHaveCount(6);
  await expect(actions).toHaveCount(10);
  await expect(sections).toHaveCount(4);
  await expect(page.locator('#summary')).toHaveText('2 scenario runs · 4 task groups · 6 steps · 10 actions · 10 screenshots');
  await expect(steps.first()).toContainText('Given a page is open');
  await expect(steps.first().locator('.status')).toHaveText('PASSED');
  await expect(groups.first().locator(':scope > summary .status')).toHaveText('PASSED');
  await expect(scenarios.first().locator(':scope > summary .status')).toHaveText('FAILED');
  await expect(actions.first()).toHaveAttribute('id', 'run-0-step-0-action-1');
  await expect(actions.nth(5)).toHaveAttribute('id', 'run-1-step-0-action-1');
  assert.deepEqual(await sections.evaluateAll(groups => groups.map(group => group.open)), [false, false, false, false]);
  await expect(steps.nth(1)).toHaveAttribute('aria-pressed', 'true');
  await expect(actions.first()).not.toBeVisible();
  await sections.first().locator('summary').focus();
  await page.keyboard.press('ArrowRight');
  await actions.first().click();
  await expect(actions.first()).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#screenshot')).toHaveAttribute('src', 'data:image/png;base64,' + firstImage);
  await expect(page.locator('#screenshot')).toHaveAttribute('alt', /Action 1: Open the page/);
  await expect(actions.nth(1).locator('.step-text')).toHaveText(unsafeLabel);
  await expect(actions.nth(1).locator('img, script')).toHaveCount(0);

  await actions.nth(1).click();
  await expect(page.locator('#screenshot')).toHaveAttribute('src', 'data:image/png;base64,' + secondImage);
  await expect(page.locator('#preview-error')).toHaveText(unsafeError);
  await expect(page.locator('#preview-error')).toBeVisible();
  await expect(page.locator('#preview-error script')).toHaveCount(0);
  await expect(page.locator('#capture-error')).not.toBeVisible();
  await expect(actions.first()).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('ArrowDown');
  await expect(actions.nth(2)).toBeFocused();
  await expect(page.getByRole('img')).toHaveCount(0);
  await expect(page.locator('#screenshot')).not.toHaveAttribute('src', /.+/);
  await expect(page.locator('#empty')).toHaveText('No screenshot for this failed action.');
  await expect(page.locator('#preview-error')).toHaveText('Navigation failed');
  await expect(page.locator('#capture-error')).toHaveText('Screenshot capture failed: Page <closed>');
  await expect(page.locator('#capture-error')).toBeVisible();
  await steps.first().click();
  await expect(page.locator('#empty')).toHaveText('No screenshot for this passed step.');
  await expect(page.locator('#preview-error')).not.toBeVisible();
  await expect(page.locator('#capture-error')).toHaveText('Screenshot capture failed: Page <closed>');

  // Collapsing actions leaves its statement, neighboring actions, and ancestors alone.
  await sections.first().locator(':scope > summary').click();
  await expect(actions.first()).not.toBeVisible();
  await expect(steps.first()).toBeVisible();
  await expect(actions.nth(3)).not.toBeVisible();
  await sections.nth(1).locator('summary').click();
  await expect(actions.nth(3)).toBeVisible();
  assert.ok(await scenarios.first().evaluate(group => group.open));
  assert.ok(await groups.first().evaluate(group => group.open));
  await sections.first().locator('summary').focus();
  await page.keyboard.press('Enter');
  await expect(actions.first()).toBeVisible();
  await page.keyboard.press('Space');
  await expect(actions.first()).not.toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(steps.nth(1)).toBeFocused();
  assert.equal(await sections.first().evaluate(group => group.open), false);
  await expect(page.locator('#screenshot')).toHaveAttribute('src', 'data:image/png;base64,' + firstImage);
  await expect(page.locator('#preview-error')).toHaveText('Expected the page to change');
  await expect(page.locator('#capture-error')).not.toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(actions.nth(3)).toBeFocused();
  await expect(page.locator('#screenshot')).toHaveAttribute('src', 'data:image/png;base64,' + firstImage);
  await expect(page.locator('#preview-error')).not.toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(actions.nth(4)).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(steps.nth(2)).toBeFocused();
  await expect(page.locator('#empty')).toHaveText('No screenshot for this skipped step.');

  await steps.first().click();
  await page.keyboard.press('ArrowRight');
  await groups.last().locator(':scope > summary').click();
  await actions.nth(2).click();
  await page.keyboard.press('ArrowDown');
  await expect(steps.nth(3)).toBeFocused();
  assert.equal(await groups.last().evaluate(group => group.open), false);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowDown');
  await expect(actions.nth(5)).toBeFocused();
  await expect(page.locator('#screenshot')).toHaveAttribute('src', 'data:image/png;base64,' + firstImage);

  // Navigating back skips every hidden descendant without reopening ancestors.
  await sections.first().locator(':scope > summary').click();
  await scenarios.first().locator(':scope > summary').click();
  await actions.nth(5).click();
  for (let index = 0; index < 6; index++) await page.keyboard.press('ArrowUp');
  await expect(steps.nth(3)).toBeFocused();
  assert.equal(await scenarios.first().evaluate(group => group.open), false);
  assert.equal(await groups.last().evaluate(group => group.open), false);
  assert.equal(await sections.first().evaluate(group => group.open), false);
  await actions.nth(5).click();
  assert.equal(await page.locator('button[aria-pressed="true"]').count(), 1);
  assert.equal(await page.evaluate(() => window.injected), undefined);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await expect(actions.nth(5)).toBeVisible();
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('#screenshot')).toBeVisible();
  assert.deepEqual(errors, []);
});

test('action details start collapsed and arrow keys navigate only visible entries', async t => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const input = attempt();
  input.stepAttachments['test-1'] = [
    ...actionAttachments({ label: 'Open page', fileName: 'open.png' }),
    ...actionAttachments({ number: 2, label: 'Rename chat', fileName: 'rename.png' }),
  ];
  await page.setContent(renderReport([input]));
  const steps = page.locator('.step');
  const actions = page.locator('.action');
  const section = page.locator('details.actions');
  assert.equal(await section.evaluate(group => group.open), false);
  await expect(actions.first()).not.toBeVisible();
  await steps.first().click();
  await page.keyboard.press('ArrowDown');
  await expect(steps.nth(1)).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(steps.first()).toBeFocused();
  assert.equal(await section.evaluate(group => group.open), false);
  await page.keyboard.press('ArrowRight');
  await expect(actions.first()).toBeVisible();
  await expect(steps.first()).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(actions.first()).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(actions.last()).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(actions.first()).not.toBeVisible();
  await expect(steps.first()).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(steps.nth(1)).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowLeft');
  await expect(steps.first()).toBeFocused();
  assert.equal(await section.evaluate(group => group.open), false);
  await section.locator('summary').focus();
  await page.keyboard.press('ArrowRight');
  await expect(actions.first()).toBeVisible();
  await page.keyboard.press('ArrowLeft');
  await expect(actions.first()).not.toBeVisible();
});

test('single-action reports select statement screenshots without creating disclosures', async t => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const input = attempt();
  input.stepAttachments['test-1'] = actionAttachments();
  input.stepAttachments['test-2'] = actionAttachments();
  await page.setContent(renderReport([input]));
  await expect(page.locator('details.actions, .action')).toHaveCount(0);
  await expect(page.locator('.step').first()).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('.step').nth(1)).toBeFocused();
});

test('combined statements show an inline action count and preview their final action screenshot', async t => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<body style="background:teal">First action</body>');
  const firstImage = (await page.screenshot()).toString('base64');
  await page.setContent('<body style="background:navy">Last action</body>');
  const lastImage = (await page.screenshot()).toString('base64');
  const input = attempt({ image: firstImage });
  input.stepAttachments['test-1'].push(
    ...actionAttachments({ label: 'Open dialog', fileName: 'open.png', image: firstImage }),
    ...actionAttachments({ number: 2, label: 'Save title', fileName: 'save.png', image: lastImage }));
  await page.setContent(renderReport([input]));
  const step = page.locator('.step').first();
  const section = page.locator('details.actions');
  await expect(step.locator('.action-count')).toHaveText('2 actions');
  await expect(step.locator('.step-text')).toHaveText(/Given a page is open.*2 actions$/);
  await expect(section.locator(':scope > summary')).not.toContainText('2 actions');
  const row = await step.boundingBox();
  const toggle = await section.locator('summary').boundingBox();
  assert.ok(toggle.y >= row.y && toggle.y + toggle.height <= row.y + row.height,
    'The action toggle must share the statement row, not occupy an extra line');
  assert.equal(await section.evaluate(group => group.open), false);
  await step.click();
  await expect(page.locator('#screenshot')).toHaveAttribute('src', 'data:image/png;base64,' + lastImage);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('#screenshot')).toHaveAttribute('src', 'data:image/png;base64,' + firstImage);
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('#screenshot')).toHaveAttribute('src', 'data:image/png;base64,' + lastImage);
  assert.equal(await section.evaluate(group => group.open), false);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
});

test('combined statements report a missing final capture rather than showing an earlier action', async t => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const input = attempt();
  input.stepAttachments['test-1'].push(...actionAttachments(),
    ...actionAttachments({ number: 2, fileName: null, captureError: 'Camera failed' }));
  await page.setContent(renderReport([input]));
  await page.locator('.step').first().click();
  await expect(page.locator('#screenshot')).not.toBeVisible();
  await expect(page.locator('#capture-error')).toHaveText('Screenshot capture failed: Camera failed');
});

test('single-action statements omit nested rows, controls and counts while preserving screenshots and totals', async t => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<body>Single action screenshot</body>');
  const image = (await page.screenshot()).toString('base64');
  const input = attempt({ image });
  input.stepAttachments['test-1'] = actionAttachments({ image });
  input.stepAttachments['test-2'] = [
    ...actionAttachments({ image }),
    ...actionAttachments({ number: 2, fileName: 'second.png', image }),
  ];
  await page.setContent(renderReport([input]));
  const steps = page.locator('.step');
  await expect(steps.first().locator('.action-count')).toHaveCount(0);
  await expect(steps.first().locator('.step-text')).toHaveText('Given a page is open');
  await expect(page.locator('.statement').first().locator('details.actions, .action')).toHaveCount(0);
  await expect(steps.first()).not.toHaveAttribute('aria-expanded', /.+/);
  await expect(page.locator('#summary')).toHaveText('1 scenario runs · 3 steps · 3 actions · 3 screenshots');
  await expect(steps.nth(1).locator('.action-count')).toHaveText('2 actions');
  await expect(steps.nth(2).locator('.action-count')).toHaveCount(0);
  await steps.first().click();
  await expect(page.locator('#screenshot')).toHaveAttribute('src', 'data:image/png;base64,' + image);
});

test('empty reports show an honest no-scenarios state', async (t) => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(renderReport([]));
  await expect(page.getByText('No scenarios were executed.', { exact: true })).toBeVisible();
  await expect(page.getByRole('img')).toHaveCount(0);
});
