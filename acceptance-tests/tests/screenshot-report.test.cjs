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

test('embedded step text cannot break out of the report data script', () => {
  const input = attempt({ name: '</script><script>window.injected = true</script>' });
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
    Given('a captured step', function () { this.attach(Buffer.from('PNG fixture'), 'image/png'); });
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
  await expect(buttons.nth(2)).toBeVisible();
  await expect(buttons.nth(2)).toBeFocused();
  assert.ok(await groups.first().evaluate(group => group.open), 'Arrow navigation must expand the target scenario');
  await headings.last().click();
  await expect(buttons.nth(3)).not.toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(buttons.nth(3)).toBeVisible();
  await expect(page.getByRole('img', { name: /Another scenario/ })).toBeVisible();
  await headings.first().click();
  await expect(buttons.first()).not.toBeVisible();
  await page.keyboard.press('Enter');
  await expect(buttons.first()).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await expect(buttons.nth(3)).toBeVisible();
  await expect(page.getByRole('img')).toBeVisible();
  await page.emulateMedia({ colorScheme: 'dark' });
  assert.deepEqual(errors, []);
});

test('task groups collapse independently and arrow selection reopens both ancestors', async (t) => {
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
  await expect(groups.last().locator('summary')).toContainText('Actions and checks');
  await expect(groups.first().locator('button.step')).toHaveCount(1);
  await expect(groups.last().locator('button.step')).toHaveCount(2);
  await groups.last().locator('summary').click();
  await expect(buttons.nth(1)).not.toBeVisible();
  await expect(buttons.first()).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(buttons.nth(1)).toBeFocused();
  await expect(page.getByRole('img', { name: /the page changes/ })).toBeVisible();
  assert.ok(await groups.last().evaluate(g => g.open));
  await groups.first().locator('summary').click();
  await page.keyboard.press('ArrowUp');
  await expect(buttons.first()).toBeVisible();
  assert.ok(await groups.first().evaluate(g => g.open));

  await groups.last().locator('summary').click();
  await scenarios.first().locator(':scope > summary').click();
  await buttons.nth(3).click();
  await page.keyboard.press('ArrowUp');
  await expect(buttons.nth(2)).toBeFocused();
  assert.ok(await scenarios.first().evaluate(g => g.open));
  assert.ok(await groups.last().evaluate(g => g.open));
  await expect(page.getByRole('img')).toHaveCount(0);
  await expect(page.getByText('No screenshot for this skipped step.', { exact: true })).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(buttons.nth(3)).toBeFocused();
  await expect(page.getByRole('img')).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
});

test('empty reports show an honest no-scenarios state', async (t) => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(renderReport([]));
  await expect(page.getByText('No scenarios were executed.', { exact: true })).toBeVisible();
  await expect(page.getByRole('img')).toHaveCount(0);
});
