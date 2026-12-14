'use strict';

const path = require('node:path');

const ACTION_MEDIA_TYPE = 'application/vnd.acceptance.action+json';
const INTERACTIONS = new Set([
  'click', 'dblclick', 'fill', 'press', 'type', 'insertText', 'check', 'uncheck',
  'setChecked', 'selectOption', 'setInputFiles', 'hover', 'focus', 'tap',
  'dragTo', 'dragAndDrop', 'goto', 'reload', 'goBack', 'goForward', 'dispatchEvent',
  'wheel', 'move', 'down', 'up',
]);
const LOCATORS = new Set([
  'locator', 'frameLocator', 'getByRole', 'getByText', 'getByLabel', 'getByPlaceholder',
  'getByTestId', 'getByTitle', 'getByAltText', 'filter', 'first', 'last', 'nth', 'and', 'or',
]);

function slug(text) {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80) || 'action';
}

function locatorLabel(method, args, parent) {
  if (method === 'getByRole') return args[1]?.name?.toString() || args[0];
  if (method.startsWith('getBy') || method === 'locator' || method === 'frameLocator') return String(args[0]);
  if (method === 'filter' && args[0]?.hasText) return `${parent} (${args[0].hasText})`;
  if (method === 'nth') return `${parent} [${args[0] + 1}]`;
  return parent;
}

function actionLabel(method, target, args) {
  const verbs = { goto: 'Navigate to', reload: 'Refresh', goBack: 'Go back', goForward: 'Go forward',
    dblclick: 'Double-click', selectOption: 'Select option in', setInputFiles: 'Upload files to',
    dispatchEvent: 'Dispatch', insertText: 'Enter text in', setChecked: 'Set checked state of' };
  const verb = verbs[method] || method[0].toUpperCase() + method.slice(1);
  if (method === 'goto') return `${verb} ${JSON.stringify(args[0])}`;
  let label = `${verb} ${JSON.stringify(target)}`;
  if (['fill', 'press', 'type', 'insertText', 'dispatchEvent', 'selectOption'].includes(method)) {
    const value = /password/i.test(target) ? '[redacted]' : String(args[0]).slice(0, 120);
    label += ` ${JSON.stringify(value)}`;
  }
  return label;
}

class ActionRecorder {
  constructor(world) {
    this.world = world;
    this.stepNumber = 0;
    this.active = false;
    this.depth = 0;
  }

  beginStep(number = this.stepNumber + 1) {
    this.stepNumber = number;
    this.actionNumber = 0;
    this.active = true;
  }

  endStep() { this.active = false; }

  async perform(label, action, ready) {
    if (!this.active || this.depth) {
      const value = await action();
      if (ready) await ready();
      return value;
    }
    const number = ++this.actionNumber;
    let value, actionError, captureError;
    this.depth++;
    try {
      value = await action();
      if (ready) await ready();
    } catch (error) {
      actionError = error;
    } finally {
      this.depth--;
    }
    const status = actionError ? 'FAILED' : 'PASSED';
    let fileName = `${String(this.stepNumber).padStart(3, '0')}-action-${String(number).padStart(3, '0')}-${status.toLowerCase()}-${slug(label)}.png`;
    try {
      // Let event handlers and the resulting UI paint before taking evidence;
      // never wait for network idle, which would hide streaming states.
      const page = this.world.page;
      if (page.evaluate) {
        try {
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        } catch (error) {
          if (!/Execution context was destroyed|navigation/i.test(error.message)) throw error;
          await page.waitForLoadState('domcontentloaded');
        }
      }
      const image = await page.screenshot({
        path: path.join(this.world.screenshotDirectory, fileName), fullPage: true, timeout: 10_000,
      });
      fileName = path.posix.join('screenshots', path.basename(this.world.screenshotDirectory), fileName);
      await this.world.attach(image, { mediaType: 'image/png', fileName });
    } catch (error) {
      captureError = error;
      fileName = null;
    }
    await this.world.attach(JSON.stringify({
      number, label, status, fileName,
      error: actionError?.message || '', captureError: captureError?.message || '',
    }), { mediaType: ACTION_MEDIA_TYPE });
    if (actionError) throw actionError;
    if (captureError) throw captureError;
    return value;
  }
}

// Opt-in, instance-local instrumentation catches interactions nested in page
// objects without changing normal runs or exposing selectors in step definitions.
function instrumentPages(world, recorder) {
  const cache = new WeakMap();
  function wrap(target, label = 'Page') {
    if (!target) return target;
    if (cache.has(target)) return cache.get(target);
    const proxy = new Proxy(target, {
      get(object, property) {
        const value = Reflect.get(object, property, object);
        if (['keyboard', 'mouse', 'touchscreen'].includes(property)) return wrap(value, property);
        if (typeof value !== 'function') return value;
        if (LOCATORS.has(property)) {
          return (...args) => wrap(value.apply(object, args), locatorLabel(property, args, label));
        }
        if (INTERACTIONS.has(property)) {
          return (...args) => recorder.perform(actionLabel(property, label, args), () => value.apply(object, args));
        }
        return value.bind(object);
      },
    });
    cache.set(target, proxy);
    cache.set(proxy, proxy);
    return proxy;
  }
  let page = wrap(world.page);
  Object.defineProperty(world, 'page', {
    configurable: true, enumerable: true,
    get: () => page,
    set: value => { page = wrap(value); },
  });
}

module.exports = { ACTION_MEDIA_TYPE, ActionRecorder, instrumentPages, slug };
