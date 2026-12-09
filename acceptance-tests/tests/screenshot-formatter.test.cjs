'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const test = require('node:test');
const { load } = require('cheerio');
const ScreenshotFormatter = require('../screenshot-formatter.cjs');

test('HTML uses run timestamps while the URL-only footer waits for the report flush', async (t) => {
  const events = new EventEmitter();
  const report = path.resolve(__dirname, '../reports/screenshot-report.html');
  const output = [];
  let flushed = false;
  let html;
  let release;
  const cleanup = new Promise(resolve => { release = () => { flushed = true; resolve(); }; });
  const originalWrite = process.stderr.write;
  process.stderr.write = (text) => {
    assert.ok(flushed, 'The footer must wait for report cleanup');
    output.push(text);
    return true;
  };
  t.after(() => { process.stderr.write = originalWrite; });
  const formatter = new ScreenshotFormatter({
    eventBroadcaster: events,
    eventDataCollector: { getTestCaseAttempts: () => [] },
    parsedArgvOptions: {},
    stream: { path: report },
    log: content => { html = content; },
    cleanup: () => cleanup,
  });
  events.emit('envelope', { testRunStarted: { timestamp: { seconds: 1700000000, nanos: 250000000 } } });
  events.emit('envelope', { testRunFinished: { timestamp: { seconds: 1700000062, nanos: 590000000 } } });
  const finishing = formatter.finished();
  await Promise.resolve();
  assert.deepEqual(output, []);
  release();
  await finishing;
  assert.equal(output.join(''), '\nScreenshot report: ' + pathToFileURL(report).href + '\n');
  const run = JSON.parse(load(html)('#run-data').text());
  assert.equal(run.finishedAt, '2023-11-14T22:14:22.590Z');
  assert.equal(run.elapsedSeconds.toFixed(2), '62.34');
});

test('zero-duration runs at the Unix epoch retain their timing in HTML', async (t) => {
  const events = new EventEmitter();
  const output = [];
  let html;
  const originalWrite = process.stderr.write;
  process.stderr.write = text => { output.push(text); return true; };
  t.after(() => { process.stderr.write = originalWrite; });
  const formatter = new ScreenshotFormatter({
    eventBroadcaster: events,
    eventDataCollector: { getTestCaseAttempts: () => [] },
    parsedArgvOptions: {},
    stream: { path: path.resolve(__dirname, '../reports/screenshot-report.html') },
    log: content => { html = content; },
    cleanup: async () => {},
  });
  const timestamp = { seconds: 0, nanos: 0 };
  events.emit('envelope', { testRunStarted: { timestamp } });
  events.emit('envelope', { testRunFinished: { timestamp } });
  await formatter.finished();
  assert.doesNotMatch(output.join(''), /Finished|Elapsed/);
  const run = JSON.parse(load(html)('#run-data').text());
  assert.equal(run.finishedAt, '1970-01-01T00:00:00.000Z');
  assert.equal(run.elapsedSeconds, 0);
});
