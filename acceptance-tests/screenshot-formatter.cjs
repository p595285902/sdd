'use strict';

const { pathToFileURL } = require('node:url');
const { Formatter } = require('@cucumber/cucumber');
const { TimeConversion } = require('@cucumber/messages');
const { renderReport } = require('./screenshot-report.cjs');

// A separate formatter/output keeps normal runs from replacing this viewer.
// Cucumber finishes the report even when a scenario fails.
module.exports = class ScreenshotFormatter extends Formatter {
  constructor(options) {
    super(options);
    this.reportWritten = false;
    this.runStartedAt = null;
    this.runFinishedAt = null;
    options.eventBroadcaster.on('envelope', envelope => {
      if (envelope.testRunStarted) {
        this.runStartedAt = TimeConversion.timestampToMillisecondsSinceEpoch(envelope.testRunStarted.timestamp);
      }
      if (envelope.testRunFinished) {
        this.runFinishedAt = TimeConversion.timestampToMillisecondsSinceEpoch(envelope.testRunFinished.timestamp);
        this.log(renderReport(this.eventDataCollector.getTestCaseAttempts(), {
          startedAt: this.runStartedAt, finishedAt: this.runFinishedAt,
        }));
        this.reportWritten = true;
      }
    });
  }

  async finished() {
    await super.finished(); // Flush the HTML before advertising its URL.
    if (this.reportWritten && typeof this.stream.path === 'string') {
      // Keep notices out of the report and any machine-readable stdout format.
      process.stderr.write(`\nScreenshot report: ${pathToFileURL(this.stream.path).href}\n`);
    }
  }
};
