'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const cheerio = require('cheerio');
const { chromium } = require('@playwright/test');

const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const json = value => JSON.stringify(value, null, 2) + '\n';
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const templatePath = path.join(__dirname, 'report-comparison.html');

function readReport(file) {
  const html = fs.readFileSync(safeFile(file), 'utf8');
  const $ = cheerio.load(html);
  assert($('#report-data').length === 1 && $('#run-data').length === 1,
    'Expected a generated screenshot-report.html with report-data and run-data.');
  let scenarios, run;
  try {
    scenarios = JSON.parse($('#report-data').text());
    run = JSON.parse($('#run-data').text());
  } catch { throw new Error('The screenshot report contains malformed JSON.'); }
  assert(run && Number.isFinite(Date.parse(run.finishedAt)), 'The test run has not finished.');
  assert(run.success !== false, 'The test run failed. Changes are not ready for comparison.');
  assert(Array.isArray(scenarios) && scenarios.length, 'No test scenarios were reported.');
  const images = [];
  let hasEmbeddedImages = false;
  function passed(item, label) {
    assert(item && item.status === 'PASSED', `${label} is ${item?.status || 'missing a status'}. All tests must be green.`);
    assert(!item.error && !item.captureError, `${label} has an action or screenshot capture error.`);
  }
  function image(value, label) {
    assert(value, `${label} is missing a screenshot. Rerun the screenshot suite.`);
    let bytes, sourcePath = null;
    if (typeof value.body === 'string') {
      // Legacy reports remain readable; newly generated HTML never embeds PNGs.
      assert(/^[A-Za-z0-9+/]+={0,2}$/.test(value.body), `${label} has invalid embedded PNG data.`);
      bytes = Buffer.from(value.body, 'base64'); hasEmbeddedImages = true;
    } else {
      assert(typeof value.file === 'string' && /^screenshots\/(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+\.png$/.test(value.file)
        && !value.file.split('/').some(part => part === '..' || part === '.'), `${label} has an invalid screenshot path.`);
      let directory = path.dirname(path.resolve(file));
      for (const part of value.file.split('/').slice(0, -1)) { directory = path.join(directory, part); checkedDirectory(directory); }
      sourcePath = safeFile(path.join(path.dirname(path.resolve(file)), value.file));
      bytes = fs.readFileSync(sourcePath);
    }
    assert(bytes.length >= 33 && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')),
      `${label} has an invalid PNG screenshot.`);
    const asset = { bytes, hash: digest(bytes), sourcePath };
    Object.defineProperty(value, 'asset', { value: asset, enumerable: false });
    images.push({ asset, label });
  }
  for (const scenario of scenarios) {
    assert(typeof scenario.name === 'string' && typeof scenario.uri === 'string', 'Invalid scenario metadata.');
    passed(scenario, scenario.name);
    assert(!scenario.retried && Array.isArray(scenario.errors) && !scenario.errors.length,
      `${scenario.name} has retry or hook errors. Rerun until every attempt is green.`);
    assert(Array.isArray(scenario.steps) && scenario.steps.length, `${scenario.name} has no steps.`);
    assert(Array.isArray(scenario.taskGroups), `${scenario.name} has invalid task groups.`);
    for (const group of scenario.taskGroups) passed(group, `${scenario.name}: ${group.name}`);
    for (const step of scenario.steps) {
      assert(typeof step.keyword === 'string' && typeof step.text === 'string' && Array.isArray(step.actions), 'Invalid step metadata.');
      passed(step, `${scenario.name}: ${step.text}`);
      if (step.image) image(step.image, step.text);
      if (!step.actions.length) assert(step.image, `${step.text} is missing its screenshot. Rerun the screenshot suite.`);
      for (const action of step.actions) {
        assert(typeof action.label === 'string', 'Invalid user action label.');
        passed(action, action.label); image(action.image, action.label);
      }
    }
  }
  // External PNG bytes are part of the review identity, not just the HTML paths.
  const externalHashes = images.filter(image => image.asset.sourcePath).map(image => image.asset.hash);
  return { html, digest: digest(html + (externalHashes.length ? '\0' + json(externalHashes) : '')),
    scenarios, run, images, hasEmbeddedImages };
}

async function imageFingerprints(reports) {
  const images = new Map(reports.flatMap(report => report.images).map(image => [image.asset.hash, image]));
  const fingerprints = new Map();
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    // Intercept this local secure origin: decoding never sends a network request.
    await page.route('http://localhost/**', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>PNG decoder</title>' }));
    await page.goto('http://localhost/');
    for (const { asset, label } of images.values()) {
      try {
        const fingerprint = await page.evaluate(async body => {
          const image = new Image(); image.src = 'data:image/png;base64,' + body;
          await Promise.race([image.decode(), new Promise((_, reject) => setTimeout(() => reject(new Error('Image decode timed out')), 10000))]);
          const width = image.naturalWidth, height = image.naturalHeight;
          if (!width || !height || width * height > 64 * 1024 * 1024) throw new Error('Invalid or oversized image dimensions');
          const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
          const context = canvas.getContext('2d', { willReadFrequently: true });
          context.drawImage(image, 0, 0);
          const hash = await crypto.subtle.digest('SHA-256', context.getImageData(0, 0, width, height).data);
          return { width, height, hash: Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('') };
        }, asset.bytes.toString('base64'));
        fingerprints.set(asset.hash, fingerprint);
      } catch { throw new Error(`Cannot decode screenshot for ${label}. Rerun the screenshot suite.`); }
    }
  } finally { await browser.close(); }
  return fingerprints;
}

function normalize(report) {
  const scenarios = new Map();
  for (const scenario of report.scenarios) {
    const capability = scenario.uri.replace(/\\/g, '/').split('/specs/').at(-1).replace(/\/spec\.md$/, '');
    const key = json([capability, scenario.name]);
    assert(!scenarios.has(key), `Ambiguous scenario name in ${capability}: ${scenario.name}. Use distinct scenario names in the report.`);
    const groups = new Map(scenario.taskGroups.map(group => [group.id, group.name]));
    scenarios.set(key, { name: scenario.name, capability, groups: scenario.taskGroups.map(group => ({ name: group.name })),
      steps: scenario.steps.map(step => ({ keyword: step.keyword, text: step.text, group: groups.get(step.taskGroupId) || '',
        argument: step.argument || null, image: step.image, actions: step.actions })) });
  }
  return scenarios;
}

// Match equal entries first, then edits between the same neighboring matches.
// Occurrences disambiguate repeated labels; source lines and Cucumber IDs are unused.
function pairSequence(before, after, keyOf) {
  const queues = new Map();
  after.forEach((item, index) => {
    const key = keyOf(item); if (!queues.has(key)) queues.set(key, []); queues.get(key).push(index);
  });
  const pairs = [], used = new Set(), oldMatched = new Map(), newMatched = new Map();
  before.forEach((item, index) => {
    const queue = queues.get(keyOf(item));
    if (queue?.length) {
      const next = queue.shift(); used.add(next);
      const pair = { before: item, after: after[next], beforeIndex: index, afterIndex: next, moved: false };
      oldMatched.set(index, pairs.length); newMatched.set(next, pairs.length); pairs.push(pair);
    }
  });
  function gaps(items, matched) {
    const result = new Map(); let left = null;
    const right = Array(items.length); let next = null;
    for (let i = items.length - 1; i >= 0; i--) { right[i] = next; if (matched.has(i)) next = matched.get(i); }
    items.forEach((item, index) => {
      if (matched.has(index)) { left = matched.get(index); return; }
      const key = json([left, right[index]]); if (!result.has(key)) result.set(key, []);
      result.get(key).push({ item, index });
    });
    return result;
  }
  const oldGaps = gaps(before, oldMatched), newGaps = gaps(after, newMatched);
  for (const key of new Set([...oldGaps.keys(), ...newGaps.keys()])) {
    const old = oldGaps.get(key) || [], current = newGaps.get(key) || [];
    for (let i = 0; i < Math.max(old.length, current.length); i++) {
      pairs.push({ before: old[i]?.item || null, after: current[i]?.item || null,
        beforeIndex: old[i]?.index ?? null, afterIndex: current[i]?.index ?? null, moved: false });
    }
  }
  const matched = pairs.filter(pair => pair.before && pair.after).sort((a, b) => a.beforeIndex - b.beforeIndex);
  let max = -1;
  for (const pair of matched) { pair.moved = pair.afterIndex < max; max = Math.max(max, pair.afterIndex); }
  let min = Infinity;
  for (let i = matched.length - 1; i >= 0; i--) { matched[i].moved ||= matched[i].afterIndex > min; min = Math.min(min, matched[i].afterIndex); }
  return pairs.sort((a, b) => (a.afterIndex ?? a.beforeIndex) - (b.afterIndex ?? b.beforeIndex));
}

function stepContent(step) {
  return step ? { keyword: step.keyword, text: step.text, group: step.group, argument: step.argument } : null;
}
const changeOf = pair => !pair.before ? 'added' : !pair.after ? 'deleted' : 'modified';
const position = (item, index, content) => item ? { number: index + 1, ...content(item) } : null;

async function buildComparison(candidate, baseline) {
  const fingerprints = await imageFingerprints(baseline ? [baseline, candidate] : [candidate]);
  const before = baseline ? normalize(baseline) : new Map(), after = normalize(candidate);
  const images = new Map(), scenarios = [];
  function imageReference(image, side) {
    if (!image) return null;
    const fileHash = image.asset.hash, file = `screenshots/${side}/${fileHash}.png`;
    images.set(file, image.asset);
    return { file, sha256: fileHash, width: fingerprints.get(fileHash).width, height: fingerprints.get(fileHash).height };
  }
  function capture(old, current, beforeLabel, afterLabel, context) {
    if (!old && !current) return null;
    const a = old && fingerprints.get(old.asset.hash), b = current && fingerprints.get(current.asset.hash);
    if (a && b && a.width === b.width && a.height === b.height && a.hash === b.hash) return null;
    return { change: !old ? 'added' : !current ? 'deleted' : 'modified', label: afterLabel || beforeLabel,
      beforeLabel: old ? beforeLabel : null, afterLabel: current ? afterLabel : null,
      ...context, before: imageReference(old, 'before'), after: imageReference(current, 'after') };
  }
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const old = before.get(key), current = after.get(key);
    const steps = [], screenshots = [];
    const groups = pairSequence(old?.groups || [], current?.groups || [], group => group.name)
      .filter(pair => !pair.before || !pair.after || pair.moved || pair.before.name !== pair.after.name)
      .map(pair => ({ change: changeOf(pair), moved: pair.moved,
        before: position(pair.before, pair.beforeIndex, group => group), after: position(pair.after, pair.afterIndex, group => group) }));
    for (const pair of pairSequence(old?.steps || [], current?.steps || [], step => json([step.keyword, step.text]))) {
      const actionPairs = pairSequence(pair.before?.actions || [], pair.after?.actions || [], action => action.label);
      const actions = actionPairs.filter(action => !action.before || !action.after || action.moved || action.before.label !== action.after.label)
        .map(action => ({ change: changeOf(action), moved: action.moved,
          before: position(action.before, action.beforeIndex, item => ({ label: item.label })),
          after: position(action.after, action.afterIndex, item => ({ label: item.label })) }));
      const oldContent = stepContent(pair.before), newContent = stepContent(pair.after);
      const oldLabel = pair.before ? `${pair.before.keyword} ${pair.before.text}` : null;
      const newLabel = pair.after ? `${pair.after.keyword} ${pair.after.text}` : null;
      if (!pair.before || !pair.after || pair.moved || json(oldContent) !== json(newContent) || actions.length) {
        steps.push({ change: changeOf(pair), moved: pair.moved,
          before: position(pair.before, pair.beforeIndex, stepContent), after: position(pair.after, pair.afterIndex, stepContent), actions });
      }
      // Minimal labels connect changed screenshots to the navigation tree;
      // unchanged step/action records and image evidence are still omitted.
      const labelContent = step => ({ keyword: step.keyword, text: step.text, group: step.group });
      const step = { before: position(pair.before, pair.beforeIndex, labelContent),
        after: position(pair.after, pair.afterIndex, labelContent) };
      const image = capture(pair.before?.image, pair.after?.image, oldLabel, newLabel, { step, action: null });
      if (image) screenshots.push(image);
      for (const action of actionPairs) {
        const image = capture(action.before?.image, action.after?.image,
          action.before ? `${oldLabel} → ${action.before.label}` : null,
          action.after ? `${newLabel} → ${action.after.label}` : null,
          { step, action: { before: position(action.before, action.beforeIndex, item => ({ label: item.label })),
            after: position(action.after, action.afterIndex, item => ({ label: item.label })) } });
        if (image) screenshots.push(image);
      }
    }
    if (!old || !current || steps.length || groups.length || screenshots.length) {
      scenarios.push({ name: current?.name || old.name, capability: current?.capability || old.capability,
        change: !old ? 'added' : !current ? 'deleted' : 'modified', groups, steps, screenshots });
    }
  }
  const comparison = { version: 2, id: digest(json([baseline?.digest || null, candidate.digest])),
    createdAt: new Date().toISOString(), baselineDigest: baseline?.digest || null, candidateDigest: candidate.digest,
    baselineFinishedAt: baseline?.run.finishedAt || null, candidateFinishedAt: candidate.run.finishedAt,
    approvedAt: null, scenarios };
  comparison.reviewDigest = reviewDigest(comparison);
  return { comparison, images };
}

function reviewDigest(comparison) {
  const { approvedAt, approvedDigest, reviewDigest, ...evidence } = comparison;
  const stable = JSON.parse(JSON.stringify(evidence));
  // Approval relocates after-images without changing the reviewed evidence.
  for (const scenario of stable.scenarios) for (const image of scenario.screenshots) {
    if (image.after?.file.startsWith('../approved/')) image.after.file = `screenshots/after/${path.basename(image.after.file)}`;
  }
  return digest(json(stable));
}

function ensureDirectory(directory) {
  fs.mkdirSync(directory, { recursive: true });
  assert(fs.lstatSync(directory).isDirectory() && !fs.lstatSync(directory).isSymbolicLink(), `Unsafe history directory: ${directory}`);
}
function safeFile(file) {
  try { const stat = fs.lstatSync(file); assert(stat.isFile() && !stat.isSymbolicLink(), `Unsafe history file: ${file}`); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  return file;
}
function atomicWrite(file, content) {
  safeFile(file);
  const temporary = path.join(path.dirname(file), `.review-${crypto.randomUUID()}.tmp`);
  let fd;
  try {
    fd = fs.openSync(temporary, 'wx', 0o644); fs.writeFileSync(fd, content); fs.fsyncSync(fd); fs.closeSync(fd); fd = undefined;
    fs.renameSync(temporary, file);
  } finally { if (fd !== undefined) fs.closeSync(fd); if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
}
async function withLock(history, work) {
  ensureDirectory(history);
  const lock = path.join(history, '.review.lock'); let fd;
  try { fd = fs.openSync(lock, 'wx', 0o600); }
  catch (error) { if (error.code === 'EEXIST') throw new Error(`Another review operation is running. If it crashed, check the PID in ${lock} before removing it.`); throw error; }
  try { fs.writeFileSync(fd, json({ pid: process.pid })); return await work(); }
  finally { fs.closeSync(fd); fs.unlinkSync(lock); }
}
function checkedDirectory(directory) {
  if (fs.existsSync(directory)) assert(fs.lstatSync(directory).isDirectory() && !fs.lstatSync(directory).isSymbolicLink(), `Unsafe directory: ${directory}`);
  return directory;
}
function replaceDirectory(history, name, staged) {
  const target = checkedDirectory(path.join(history, name));
  const backup = path.join(history, `.review-${crypto.randomUUID()}-backup`);
  const existed = fs.existsSync(target);
  if (existed) fs.renameSync(target, backup);
  try { fs.renameSync(staged, target); }
  catch (error) { if (existed) fs.renameSync(backup, target); throw error; }
  if (existed) {
    try { fs.rmSync(backup, { recursive: true }); }
    catch { console.warn(`Replacement succeeded; remove the old temporary backup when convenient: ${backup}`); }
  }
}
function loadApproved(history) {
  const directory = checkedDirectory(path.join(history, 'approved'));
  if (!fs.existsSync(directory)) return null;
  const file = path.join(directory, 'screenshot-report.html');
  const report = readReport(file);
  const approval = report.run.approval;
  if (approval) assert(/^[a-f0-9]{64}$/.test(approval.sourceDigest) && Number.isFinite(Date.parse(approval.approvedAt)), 'Invalid approval metadata.');
  return { digest: report.digest, sourceDigest: approval?.sourceDigest || report.digest, report,
    approvedAt: approval?.approvedAt || fs.statSync(file).mtime.toISOString() };
}
function comparisonDirectory(history) { return checkedDirectory(path.join(history, 'comparison')); }
function readComparison(history) {
  const comparison = JSON.parse(fs.readFileSync(safeFile(path.join(comparisonDirectory(history), 'comparison.json')), 'utf8'));
  assert(comparison.version === 2 && Array.isArray(comparison.scenarios), 'Unsupported comparison data. Regenerate the comparison.');
  assert(comparison.id === digest(json([comparison.baselineDigest, comparison.candidateDigest]))
    && comparison.reviewDigest === reviewDigest(comparison), 'Comparison metadata changed. Regenerate the comparison.');
  return comparison;
}
function renderComparison(comparison) {
  return fs.readFileSync(templatePath, 'utf8').replace('<!--COMPARISON_DATA-->', () => JSON.stringify(comparison).replace(/</g, '\\u003c'));
}
function saveComparison(directory, comparison) {
  atomicWrite(path.join(directory, 'comparison.json'), json(comparison));
  atomicWrite(path.join(directory, 'index.html'), renderComparison(comparison));
}
function imagePath(history, relative) {
  if (/^\.\.\/approved\/screenshots\/[a-f0-9]{64}\.png$/.test(relative)) {
    const directory = checkedDirectory(path.join(history, 'approved'));
    checkedDirectory(path.join(directory, 'screenshots'));
    return safeFile(path.join(directory, 'screenshots', path.basename(relative)));
  }
  assert(/^screenshots\/(before|after)\/[a-f0-9]{64}\.png$/.test(relative), 'Invalid comparison screenshot path.');
  const directory = comparisonDirectory(history);
  checkedDirectory(path.join(directory, 'screenshots')); checkedDirectory(path.join(directory, 'screenshots', relative.split('/')[1]));
  return safeFile(path.join(directory, relative));
}
function approvedForComparison(approved, comparison) {
  if (!approved) return false;
  if (approved.digest === comparison.candidateDigest) return true; // Exact legacy report.
  if (approved.sourceDigest !== comparison.candidateDigest) return false;
  if (comparison.approvedDigest) return comparison.approvedDigest === approved.digest;
  return comparison.scenarios.length === 0 && comparison.baselineDigest === approved.digest;
}
function useApprovedImages(comparison) {
  for (const scenario of comparison.scenarios) for (const image of scenario.screenshots) {
    if (image.after) image.after.file = `../approved/screenshots/${path.basename(image.after.file)}`;
  }
}
function verifyImages(history, comparison) {
  const files = new Set(comparison.scenarios.flatMap(scenario => scenario.screenshots.flatMap(image => [image.before?.file, image.after?.file].filter(Boolean))));
  for (const file of files) assert(digest(fs.readFileSync(imagePath(history, file))) === path.basename(file, '.png'), 'A comparison screenshot changed. Regenerate the comparison.');
}

async function generate(history, currentFile) {
  const candidate = readReport(currentFile);
  return withLock(history, async () => {
    const approved = loadApproved(history);
    const { comparison, images } = await buildComparison(candidate, approved?.report || null);
    const staged = fs.mkdtempSync(path.join(history, '.review-'));
    try {
      for (const [file, asset] of images) { ensureDirectory(path.dirname(path.join(staged, file))); atomicWrite(path.join(staged, file), asset.bytes); }
      if (approvedForComparison(approved, comparison)) {
        comparison.approvedAt = approved.approvedAt; comparison.approvedDigest = approved.digest;
        useApprovedImages(comparison);
      }
      saveComparison(staged, comparison);
      assert(readReport(currentFile).digest === candidate.digest, 'The current report changed while comparing. Run the command again.');
      assert((loadApproved(history)?.digest || null) === comparison.baselineDigest, 'The approved report changed while comparing. Run the command again.');
      replaceDirectory(history, 'comparison', staged);
      return comparison;
    } finally { if (fs.existsSync(staged)) fs.rmSync(staged, { recursive: true }); }
  });
}

function writeApproved(history, directory, report, comparison, previous, approvedAt) {
  const oldAssets = new Map((previous?.report.images || []).map(image => [image.asset.hash, image.asset]));
  const afterFiles = new Map(comparison.scenarios.flatMap(scenario => scenario.screenshots)
    .filter(image => image.after).map(image => [image.after.sha256 || path.basename(image.after.file, '.png'), image.after.file]));
  const assets = new Map(report.images.map(image => [image.asset.hash, image.asset]));
  ensureDirectory(path.join(directory, 'screenshots'));
  for (const [hash, asset] of assets) {
    const target = path.join(directory, 'screenshots', `${hash}.png`);
    const after = afterFiles.get(hash);
    const source = after ? imagePath(history, after) : oldAssets.get(hash)?.sourcePath;
    if (source) {
      assert(digest(fs.readFileSync(safeFile(source))) === hash, 'Screenshot changed while approving. Generate a new comparison.');
      try { fs.linkSync(source, target); }
      catch (error) { if (!['EXDEV', 'EPERM', 'ENOTSUP', 'EOPNOTSUPP'].includes(error.code)) throw error; atomicWrite(target, asset.bytes); }
    } else atomicWrite(target, asset.bytes);
  }
  const scenarios = JSON.parse(JSON.stringify(report.scenarios));
  const reference = image => image ? { file: `screenshots/${image.asset.hash}.png`, fileName: image.fileName || path.basename(image.file || 'screenshot.png') } : null;
  report.scenarios.forEach((scenario, index) => scenario.steps.forEach((step, stepIndex) => {
    scenarios[index].steps[stepIndex].image = reference(step.image);
    step.actions.forEach((action, actionIndex) => { scenarios[index].steps[stepIndex].actions[actionIndex].image = reference(action.image); });
  }));
  const run = { ...report.run, approval: { sourceDigest: report.digest, approvedAt } };
  const template = fs.readFileSync(path.join(__dirname, 'screenshot-report.html'), 'utf8');
  const html = template.replace('<!--REPORT_DATA-->', () => JSON.stringify(scenarios).replace(/</g, '\\u003c'))
    .replace('<!--RUN_DATA-->', () => JSON.stringify(run).replace(/</g, '\\u003c'));
  atomicWrite(path.join(directory, 'screenshot-report.html'), html);
  const staged = readReport(path.join(directory, 'screenshot-report.html'));
  assert(staged.images.every((image, index) => image.asset.hash === report.images[index].asset.hash), 'Staged approved screenshots changed.');
}

async function approve(history, currentFile, request) {
  return withLock(history, async () => {
    const comparison = readComparison(history);
    assert(request.comparisonId === comparison.id && request.candidateDigest === comparison.candidateDigest
      && request.reviewDigest === comparison.reviewDigest, 'This comparison is stale. Regenerate it.');
    verifyImages(history, comparison);
    const current = readReport(currentFile);
    assert(current.digest === comparison.candidateDigest, 'The current report or its PNG files changed after review. Generate a new comparison.');
    const approved = loadApproved(history), alreadyApproved = approvedForComparison(approved, comparison);
    assert(alreadyApproved || (approved?.digest || null) === comparison.baselineDigest, 'The approved report changed after review. Generate a new comparison.');
    if (!alreadyApproved || approved.report.hasEmbeddedImages) {
      const staged = fs.mkdtempSync(path.join(history, '.review-'));
      try {
        writeApproved(history, staged, current, comparison, approved, alreadyApproved ? approved.approvedAt : new Date().toISOString());
        assert(readReport(currentFile).digest === current.digest, 'The current report changed while approving. Generate a new comparison.');
        assert((loadApproved(history)?.digest || null) === (approved?.digest || null), 'The approved report changed while approving. Generate a new comparison.');
        replaceDirectory(history, 'approved', staged);
      } finally { if (fs.existsSync(staged)) fs.rmSync(staged, { recursive: true }); }
    }
    const accepted = loadApproved(history);
    comparison.approvedAt = accepted.approvedAt; comparison.approvedDigest = accepted.digest;
    useApprovedImages(comparison);
    let warning = null;
    try {
      saveComparison(comparisonDirectory(history), comparison);
      const after = checkedDirectory(path.join(comparisonDirectory(history), 'screenshots', 'after'));
      if (fs.existsSync(after)) fs.rmSync(after, { recursive: true });
    } catch { warning = 'Report approved. The saved page or after-image cleanup needs another approval retry; before-images are preserved.'; }
    return { approvedAt: comparison.approvedAt, alreadyApproved, warning, comparison };
  });
}

module.exports = { generate, approve, readComparison, loadApproved, renderComparison, imagePath, approvedForComparison };
