'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { formatterHelpers } = require('@cucumber/cucumber');
const { getWorstTestStepResult } = require('@cucumber/messages');

function taskGroupsByStep(document) {
  const comments = (document.comments || []).map(comment => {
    const text = comment.text.replace(/^\s*#\s*/, '').trim();
    const explicit = text.match(/^task group(?:\s*:\s*|\s+)(.+)$/i);
    return { line: comment.location.line, name: explicit ? explicit[1].trim() : text, explicit: Boolean(explicit) };
  }).filter(comment => comment.name && !comment.name.startsWith('@')
    && !/^task group\s*:?\s*$/i.test(comment.name)).sort((a, b) => a.line - b.line);
  const containers = document.feature.children.flatMap(child => child.rule
    ? child.rule.children.map(child => child.background || child.scenario)
    : [child.background || child.scenario]);
  const byStep = new Map();
  for (const container of containers) {
    if (!container.steps.length) continue;
    const scoped = comments.filter(comment => comment.line > container.location.line
      && comment.line < container.steps.at(-1).location.line);
    // Explicit markers win. Existing specs use plain comment headings instead.
    const explicit = scoped.filter(comment => comment.explicit);
    const markers = explicit.length ? explicit : scoped;
    let cursor = 0;
    let current;
    for (const step of container.steps) {
      while (cursor < markers.length && markers[cursor].line < step.location.line) {
        current = markers[cursor++];
      }
      if (current) byStep.set(step.id, current);
    }
  }
  return byStep;
}

const ACTION_MEDIA_TYPE = 'application/vnd.acceptance.action+json';

function stepScreenshots(attachments, stepId) {
  const metadata = attachments.filter(attachment => attachment.mediaType === ACTION_MEDIA_TYPE)
    .flatMap(attachment => {
      try {
        const body = attachment.contentEncoding === 'BASE64'
          ? Buffer.from(attachment.body, 'base64').toString('utf8')
          : attachment.contentEncoding === 'IDENTITY' ? attachment.body : null;
        const action = JSON.parse(body);
        return action && Number.isFinite(action.number) && typeof action.label === 'string'
          && typeof action.status === 'string' ? [action] : [];
      } catch {
        return [];
      }
    });
  const actionFiles = new Set(metadata.map(action => action.fileName).filter(Boolean));
  const images = attachments.filter(attachment =>
    attachment.mediaType === 'image/png' && attachment.contentEncoding === 'BASE64');
  const imageData = image => image ? {
    file: image.fileName?.startsWith('screenshots/') ? image.fileName : `screenshots/${image.fileName || 'screenshot.png'}`,
    fileName: path.posix.basename(image.fileName || 'screenshot.png'),
  } : null;
  return {
    image: imageData(images.find(image => !actionFiles.has(image.fileName))),
    actions: metadata.map((action, index) => ({
      id: `${stepId}-action-${index + 1}`,
      number: action.number,
      label: action.label,
      status: action.status,
      error: typeof action.error === 'string' ? action.error : '',
      captureError: typeof action.captureError === 'string' ? action.captureError : '',
      image: imageData(action.fileName ? images.find(image => image.fileName === action.fileName) : null),
    })),
  };
}

function toReportData(attempts) {
  return attempts.map((run, runIndex) => {
    const astSteps = formatterHelpers.GherkinDocumentParser.getGherkinStepMap(run.gherkinDocument);
    const testSteps = new Map(run.testCase.testSteps.map(step => [step.pickleStepId, step]));
    const markers = taskGroupsByStep(run.gherkinDocument);
    const taskGroups = new Map();
    const steps = run.pickle.steps.map((step, index) => {
      const testStep = testSteps.get(step.id);
      const result = run.stepResults[testStep.id];
      const astStep = astSteps[step.astNodeIds[0]];
      const marker = markers.get(astStep.id);
      const taskGroupId = marker ? `run-${runIndex}-task-group-${marker.line}` : null;
      if (marker) {
        if (!taskGroups.has(taskGroupId)) {
          taskGroups.set(taskGroupId, { id: taskGroupId, name: marker.name, line: marker.line, results: [] });
        }
        taskGroups.get(taskGroupId).results.push(result);
      }
      const id = `run-${runIndex}-step-${index}`;
      const screenshots = stepScreenshots(run.stepAttachments[testStep.id] || [], id);
      return {
        id,
        number: index + 1,
        keyword: astStep.keyword.trim(),
        text: step.text,
        line: astStep.location.line,
        status: result.status,
        error: result.message || '',
        taskGroupId,
        ...screenshots,
      };
    });
    return {
      name: run.pickle.name,
      uri: run.pickle.uri.replace(/^\.extracted\//, 'openspec/').replace(/\.feature$/, '.md'),
      attempt: run.attempt + 1,
      retried: run.willBeRetried,
      status: run.worstTestStepResult.status,
      errors: run.testCase.testSteps.filter(step => !step.pickleStepId)
        .map(step => run.stepResults[step.id]?.message).filter(Boolean),
      taskGroups: [...taskGroups.values()].map(({ results, ...group }) => ({
        ...group, status: getWorstTestStepResult(results).status, stepCount: results.length,
      })),
      steps,
    };
  });
}

function renderReport(attempts, { startedAt = null, finishedAt = null } = {}) {
  // Escaping '<' also prevents </script> in spec text from ending this data block.
  const data = JSON.stringify(toReportData(attempts)).replace(/</g, '\\u003c');
  const timing = JSON.stringify({
    finishedAt: finishedAt === null ? null : new Date(finishedAt).toISOString(),
    elapsedSeconds: startedAt === null || finishedAt === null ? null : (finishedAt - startedAt) / 1000,
  });
  const template = fs.readFileSync(path.join(__dirname, 'screenshot-report.html'), 'utf8');
  return template.replace('<!--REPORT_DATA-->', () => data).replace('<!--RUN_DATA-->', () => timing);
}

module.exports = { toReportData, renderReport };
