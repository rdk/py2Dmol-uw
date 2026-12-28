// Shared vm.createContext loader and mocks for Node-based py2Dmol-uw tests.
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { makeFakeDocument } = require('./fake_dom.js');

const ROOT = path.resolve(__dirname, '../..');

class MockBroadcastChannel {
    static _channels = new Map();
    static reset() { MockBroadcastChannel._channels.clear(); }
    constructor(name) {
        this.name = name;
        this.onmessage = null;
        this._closed = false;
        let peers = MockBroadcastChannel._channels.get(name);
        if (!peers) MockBroadcastChannel._channels.set(name, peers = new Set());
        peers.add(this);
    }
    postMessage(data) {
        if (this._closed) return;
        const peers = MockBroadcastChannel._channels.get(this.name);
        if (!peers) return;
        for (const peer of peers) {
            if (peer === this || peer._closed || typeof peer.onmessage !== 'function') continue;
            peer.onmessage({ data });
        }
    }
    close() {
        this._closed = true;
        const peers = MockBroadcastChannel._channels.get(this.name);
        if (peers) peers.delete(this);
    }
}

function createBrowserSandbox(overrides = {}) {
    const doc = overrides.document || makeFakeDocument();
    const sb = {
        console,
        Math, Number, Array, Object, Set, Map, JSON,
        Float32Array, Float64Array, Int32Array, Uint16Array, Uint8Array, Uint32Array, ArrayBuffer,
        Error, TypeError, RangeError,
        TextDecoder,
        Event: function Event(type) { this.type = type; },
        setTimeout, clearTimeout,
        performance: { now: () => 0 },
        navigator: {},
        document: doc,
        window: null,
        ...overrides,
    };
    if (!sb.window) {
        sb.window = sb;
    } else if (!sb.window.window) {
        sb.window.window = sb.window;
    }
    if (!sb.window.document) sb.window.document = doc;
    if (!sb.self) sb.self = sb.window;
    if (!sb.globalThis) sb.globalThis = sb;
    return vm.createContext(sb);
}

function loadSources(sb, relPaths) {
    for (const rel of relPaths) {
        const abs = path.isAbsolute(rel) ? rel : path.join(ROOT, rel);
        vm.runInContext(fs.readFileSync(abs, 'utf8'), sb, { filename: rel });
    }
    return sb;
}

function loadBundle(sb, target) {
    const rel = path.join('py2Dmol', 'resources', 'bundles', `py2Dmol.${target}.min.js`);
    const abs = path.join(ROOT, rel);
    vm.runInContext(fs.readFileSync(abs, 'utf8'), sb, { filename: target });
    return sb;
}

module.exports = { ROOT, MockBroadcastChannel, createBrowserSandbox, loadSources, loadBundle };
