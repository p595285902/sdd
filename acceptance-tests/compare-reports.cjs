#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const review = require('./report-review.cjs');

function options(argv) {
  const base = process.env.INIT_CWD || process.cwd();
  const result = { report: path.join(__dirname, 'reports', 'screenshot-report.html'),
    history: path.join(__dirname, 'report-history'), port: 0, serve: true };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help') { result.help = true; continue; }
    if (arg === '--no-server') { result.serve = false; continue; }
    if (!['--report', '--history', '--port'].includes(arg) || !argv[i + 1] || argv[i + 1].startsWith('--')) {
      throw new Error(`Unknown option or missing value: ${arg}`);
    }
    const value = argv[++i];
    if (arg === '--port') {
      if (!/^\d+$/.test(value) || Number(value) > 65535) throw new Error('Port must be an integer from 0 to 65535.');
      result.port = Number(value);
    } else result[arg.slice(2)] = path.resolve(base, value);
  }
  return result;
}

function send(response, status, body, type = 'application/json; charset=utf-8', extra = {}) {
  response.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', ...extra });
  response.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
}
async function body(request) {
  let text = '';
  for await (const chunk of request) {
    text += chunk; if (Buffer.byteLength(text) > 4096) throw new Error('Approval request is too large.');
  }
  return JSON.parse(text);
}

async function serve(config, comparison) {
  const token = crypto.randomBytes(32).toString('hex');
  const imageFiles = new Set(comparison.scenarios.flatMap(scenario => scenario.screenshots.flatMap(image => [image.before?.file, image.after?.file].filter(Boolean))));
  function updateComparison(next) {
    Object.assign(comparison, next); imageFiles.clear();
    for (const scenario of comparison.scenarios) for (const image of scenario.screenshots) {
      if (image.before) imageFiles.add(image.before.file); if (image.after) imageFiles.add(image.after.file);
    }
  }
  let origin;
  const server = http.createServer(async (request, response) => {
    try {
      if (request.headers.host !== new URL(origin).host) return send(response, 403, { error: 'Invalid local host.' });
      const url = new URL(request.url, origin);
      if (url.pathname === '/approve') {
        if (request.method !== 'POST') return send(response, 405, { error: 'Approval requires POST.' }, undefined, { Allow: 'POST' });
        if (request.headers.origin !== origin || request.headers['content-type'] !== 'application/json'
          || request.headers['x-review-token'] !== token) return send(response, 403, { error: 'Invalid approval origin or session token.' });
        const result = await review.approve(config.history, config.report, await body(request));
        updateComparison(result.comparison);
        return send(response, 200, result);
      }
      if (request.method !== 'GET') return send(response, 405, { error: 'Read-only resource.' }, undefined, { Allow: 'GET' });
      if (url.pathname === '/session') {
        const live = review.readComparison(config.history), approved = review.loadApproved(config.history);
        if (live.reviewDigest === comparison.reviewDigest) updateComparison(live);
        const alreadyApproved = review.approvedForComparison(approved, comparison);
        return send(response, 200, { token, comparisonId: live.id, reviewDigest: live.reviewDigest, candidateDigest: live.candidateDigest,
          approvedAt: alreadyApproved ? approved.approvedAt : null,
          stale: live.reviewDigest !== comparison.reviewDigest || (!alreadyApproved && (approved?.digest || null) !== comparison.baselineDigest) });
      }
      if (url.pathname === '/' || url.pathname === '/comparison' || url.pathname === '/comparison/') {
        return send(response, 302, '', 'text/plain', { Location: '/comparison/index.html' });
      }
      if (url.pathname === '/comparison/index.html') {
        const live = review.readComparison(config.history);
        if (live.reviewDigest === comparison.reviewDigest) updateComparison(live);
        const approved = review.loadApproved(config.history);
        const data = { ...comparison, approvedAt: review.approvedForComparison(approved, comparison) ? approved.approvedAt : null };
        return send(response, 200, review.renderComparison(data), 'text/html; charset=utf-8', {
          'Content-Security-Policy': "default-src 'none'; img-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
        });
      }
      const relative = url.pathname.startsWith('/comparison/') ? url.pathname.slice('/comparison/'.length)
        : url.pathname.startsWith('/approved/screenshots/') ? '../' + url.pathname.slice(1) : null;
      if (relative && imageFiles.has(relative)) {
        return send(response, 200, fs.readFileSync(review.imagePath(config.history, relative)), 'image/png');
      }
      return send(response, 404, { error: 'Resource not found.' });
    } catch (error) { send(response, 409, { error: error.message }); }
  });
  server.requestTimeout = 15_000;
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(config.port, '127.0.0.1', resolve); });
  origin = `http://127.0.0.1:${server.address().port}`;
  console.log(`\nReview and approve: ${origin}/comparison/index.html\nPress Ctrl+C to stop. No Git operations happen automatically.`);
  const stop = () => { server.close(); server.closeAllConnections(); };
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
}

async function main() {
  const config = options(process.argv.slice(2));
  if (config.help) {
    console.log('Usage: npm --prefix acceptance-tests run report:compare -- [--report PATH] [--history PATH] [--port PORT] [--no-server]\nCompare the saved green screenshot report; approval is only available on the local page.');
    return;
  }
  console.log('Comparing the saved report and screenshot pixels…');
  const comparison = await review.generate(config.history, config.report);
  console.log(`Comparison saved: ${path.join(config.history, 'comparison', 'index.html')}`);
  if (!comparison.scenarios.length) console.log('No differences. No scenario, step, or screenshot evidence was retained.');
  else for (const change of ['added', 'deleted', 'modified']) console.log(`  ${change}: ${comparison.scenarios.filter(s => s.change === change).length} scenario(s)`);
  if (!comparison.baselineDigest) console.log('No approved report yet. Review and approve this first report explicitly.');
  if (config.serve) await serve(config, comparison);
  else console.log('Saved for offline review only. Rerun without --no-server to approve.');
}

main().catch(error => { console.error(`Report comparison refused: ${error.message}`); process.exitCode = 1; });
