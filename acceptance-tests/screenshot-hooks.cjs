'use strict';

// Loaded only by test:screenshots, never by the normal support/**/*.js glob.
const fs = require('node:fs');
const path = require('node:path');
const { BeforeAll, Before, BeforeStep, AfterStep } = require('@cucumber/cucumber');
const { ActionRecorder, instrumentPages, slug } = require('./screenshot-actions.cjs');

const SCREENSHOTS_DIR = path.join(__dirname, 'reports', 'screenshots');

BeforeAll(function () {
  // Clear only this command's output; leave unrelated reports untouched.
  fs.rmSync(SCREENSHOTS_DIR, { recursive: true, force: true });
  fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
});

Before(function ({ pickle, testCaseStartedId }) {
  // Each outline row and retry has its own testCaseStartedId.
  this.screenshotDirectory = path.join(SCREENSHOTS_DIR, `${slug(pickle.name)}-${testCaseStartedId}`);
  this.screenshotStep = 0;
  fs.mkdirSync(this.screenshotDirectory, { recursive: true });
  this.screenshotRecorder = new ActionRecorder(this);
  instrumentPages(this, this.screenshotRecorder);
});

BeforeStep(function () {
  this.screenshotRecorder.beginStep(++this.screenshotStep);
});

AfterStep(async function ({ pickleStep, result }) {
  const recorder = this.screenshotRecorder;
  recorder.endStep();
  // Action images already represent the individual interactions. Only steps
  // without actions need a step-level fallback (e.g. assertion-only steps).
  if (recorder.actionNumber > 0) return;
  const number = String(recorder.stepNumber || ++this.screenshotStep).padStart(3, '0');
  const fileName = `${number}-${result.status.toLowerCase()}-${slug(pickleStep.text)}.png`;
  try {
    const image = await this.page.screenshot({
      path: path.join(this.screenshotDirectory, fileName), fullPage: true, timeout: 10_000,
    });
    const reportFile = path.posix.join('screenshots', path.basename(this.screenshotDirectory), fileName);
    await this.attach(image, { mediaType: 'image/png', fileName: reportFile });
  } catch (error) {
    await this.attach(`Screenshot capture failed: ${error.message}`, { mediaType: 'text/plain' });
    if (result.status === 'PASSED') throw error;
  }
});
