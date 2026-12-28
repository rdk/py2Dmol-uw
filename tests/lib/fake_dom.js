// Shared fake DOM helpers for Node-based py2Dmol-uw tests.
'use strict';

function makeEl(tag = 'div', id = '') {
    const listeners = new Map();
    const attrs = new Map();
    const classes = new Set();
    const el = {
        tagName: String(tag).toUpperCase(),
        id,
        children: [],
        parentNode: null,
        style: {},
        dataset: {},
        textContent: '',
        innerHTML: '',
        value: '',
        checked: false,
        disabled: false,
        hidden: false,
        width: 0,
        height: 0,
        clientLeft: 0,
        clientTop: 0,
        clientWidth: 0,
        clientHeight: 0,
        classList: {
            add: (...xs) => xs.forEach((x) => classes.add(x)),
            remove: (...xs) => xs.forEach((x) => classes.delete(x)),
            contains: (x) => classes.has(x),
            toggle: (x, force) => {
                const on = force === undefined ? !classes.has(x) : !!force;
                if (on) classes.add(x); else classes.delete(x);
                return on;
            },
        },
        setAttribute(k, v) { attrs.set(k, String(v)); if (k === 'id') el.id = String(v); },
        getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
        hasAttribute(k) { return attrs.has(k); },
        removeAttribute(k) { attrs.delete(k); },
        appendChild(child) { if (child) { child.parentNode = el; el.children.push(child); } return child; },
        removeChild(child) {
            const idx = el.children.indexOf(child);
            if (idx >= 0) { el.children.splice(idx, 1); child.parentNode = null; }
            return child;
        },
        remove() { if (el.parentNode && el.parentNode.removeChild) el.parentNode.removeChild(el); },
        addEventListener(type, fn) {
            if (!listeners.has(type)) listeners.set(type, []);
            listeners.get(type).push(fn);
        },
        removeEventListener(type, fn) {
            const list = listeners.get(type);
            if (!list) return;
            const idx = list.indexOf(fn);
            if (idx >= 0) list.splice(idx, 1);
        },
        dispatchEvent(ev) {
            const list = listeners.get(ev && ev.type) || [];
            for (const fn of list.slice()) fn.call(el, ev);
            return true;
        },
        getBoundingClientRect: () => ({ left: 0, top: 0, right: el.width, bottom: el.height, width: el.width, height: el.height }),
        getContext: () => null,
        querySelector: () => null,
        querySelectorAll: () => [],
    };
    return el;
}

function makeMockCanvas(width = 600, height = 600, ctx = null) {
    const cv = makeEl('canvas');
    cv.width = width;
    cv.height = height;
    cv.clientWidth = width;
    cv.clientHeight = height;
    cv.getContext = () => ctx;
    return cv;
}

function makeFakeDocument(overrides = {}) {
    const doc = {
        createElement: (tag) => makeEl(tag),
        createDocumentFragment: () => makeEl('#fragment'),
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent() {},
        querySelector: () => null,
        querySelectorAll: () => [],
        getElementById: () => null,
        body: makeEl('body'),
        head: makeEl('head'),
        currentScript: { src: '' },
        ...overrides,
    };
    return doc;
}

module.exports = { makeEl, makeMockCanvas, makeFakeDocument };
