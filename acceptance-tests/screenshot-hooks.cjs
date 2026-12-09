'use strict';

// Loaded only by test:screenshots, never by the normal support/**/*.js glob.
const fs = require('node:fs');
const path = require('node:path');
const { BeforeAll, Before, AfterStep } = require('@cucumber/cucumber');

const SCREENSHOTS_DIR = path.join(__dirname, 'reports', 'screenshots');

function slug(text) {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80) || 'step';
}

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
});

AfterStep(async function ({ pickleStep, result }) {
  const number = String(++this.screenshotStep).padStart(3, '0');
  const fileName = `${number}-${result.status.toLowerCase()}-${slug(pickleStep.text)}.png`;
  const image = await this.page.screenshot({
    path: path.join(this.screenshotDirectory, fileName),
    fullPage: true,
    timeout: 10_000,
  });
  await this.attach(image, { mediaType: 'image/png', fileName });
});
