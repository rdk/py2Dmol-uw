// Check dev.html loose-script loading order so top-level exports never fire
// before the script that declares them.
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const ROOT = path.dirname(__dirname);
const devHtml = fs.readFileSync(path.join(ROOT, 'dev.html'), 'utf8');

const scriptSrcs = [];
const tagRe = /<script\b[^>]*\bsrc="([^"]+)"[^>]*><\/script>/g;
let m;
while ((m = tagRe.exec(devHtml)) !== null) {
    scriptSrcs.push(m[1]);
}

assert(scriptSrcs.length > 0, 'dev.html must list <script src="..."> tags');
for (const rel of scriptSrcs) {
    if (/^https?:\/\//.test(rel)) continue;
    const abs = path.join(ROOT, rel);
    assert(fs.existsSync(abs), `dev.html script missing on disk: ${rel}`);
}

const appSrcs = scriptSrcs.filter((rel) => rel.startsWith('src/app/'));
assert(appSrcs.length >= 2, 'dev.html must list src/app/*.js scripts');

// Execute src/app/*.js in exact dev.html order inside a minimal DOM sandbox.
// Any top-level ReferenceError (like assigning window.buildViewerState before
// src/app/session.js loads) fails immediately.
const noop = () => {};
const fakeEl = () => ({
    style: {},
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    addEventListener: noop,
    removeEventListener: noop,
    appendChild: noop,
    removeChild: noop,
    setAttribute: noop,
    getAttribute: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    getContext: () => ({}),
    getBoundingClientRect: () => ({ width: 0, height: 0, top: 0, left: 0 }),
});

const sandbox = {
    console: { log: noop, warn: noop, error: noop, info: noop },
    document: {
        addEventListener: noop,
        removeEventListener: noop,
        dispatchEvent: noop,
        getElementById: () => null,
        querySelector: () => null,
        querySelectorAll: () => [],
        createElement: fakeEl,
        body: fakeEl(),
        head: fakeEl(),
    },
    Event: function Event(name) { this.type = name; },
    CustomEvent: function CustomEvent(name, init) { this.type = name; this.detail = init && init.detail; },
    setTimeout: () => 0,
    clearTimeout: noop,
    setInterval: () => 0,
    clearInterval: noop,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: noop,
    performance: { now: () => 0 },
    location: { search: '', href: 'http://localhost/', protocol: 'http:' },
    navigator: { userAgent: 'node' },
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    URL: { createObjectURL: () => '', revokeObjectURL: noop },
    Blob: function Blob() {},
    FileReader: function FileReader() {},
    matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }),
    py2dmolSelectionHost: noop,
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
sandbox.self = sandbox;

vm.createContext(sandbox);
for (const rel of appSrcs) {
    const code = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    try {
        vm.runInContext(code, sandbox, { filename: rel });
    } catch (err) {
        assert.fail(`Loose load of ${rel} threw ${err.name}: ${err.message}`);
    }
}

assert.strictEqual(typeof sandbox.buildViewerState, 'function',
    'window.buildViewerState must be a function after src/app/*.js load');
assert.strictEqual(typeof sandbox.loadViewerState, 'function',
    'window.loadViewerState must be a function after src/app/*.js load');
assert.strictEqual(typeof sandbox.saveViewerState, 'function',
    'window.saveViewerState must be a function after src/app/*.js load');

// Verify src/app/main.js no longer references buildViewerState/loadViewerState
// at top level before session.js loads.
const mainIdx = appSrcs.indexOf('src/app/main.js');
const sessIdx = appSrcs.indexOf('src/app/session.js');
assert(mainIdx >= 0 && sessIdx > mainIdx, 'session.js should load after main.js in dev.html');

console.log(`dev_loose_load: ok (${scriptSrcs.length} scripts, ${appSrcs.length} app scripts loaded cleanly in order)`);
