'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const WebSocket = require('ws');

const REPO_ROOT = path.resolve(__dirname, '..');

/**
 * Starts an isolated Gunda server backed by a fresh temporary database file on an ephemeral port.
 */
async function createIsolatedServer({ timerScale = 0.01 } = {}) {
    const tmpDbPath = path.join(
        os.tmpdir(),
        `gunda-test-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.json`
    );
    const prevDbPath = process.env.GUNDA_DB_PATH;
    process.env.GUNDA_DB_PATH = tmpDbPath;

    // Require fresh DB/server modules bound to the temp path
    delete require.cache[require.resolve('../db')];
    delete require.cache[require.resolve('../server')];
    const serverMod = require('../server');
    const instance = await serverMod.startServer({ port: 0, recoverRooms: false, timerScale });
    const baseUrl = `http://127.0.0.1:${instance.port}`;
    const wsBaseUrl = `ws://127.0.0.1:${instance.port}`;

    return {
        ...instance,
        serverMod,
        baseUrl,
        wsBaseUrl,
        tmpDbPath,
        async cleanup() {
            try {
                await instance.close();
            } finally {
                if (prevDbPath === undefined) delete process.env.GUNDA_DB_PATH;
                else process.env.GUNDA_DB_PATH = prevDbPath;
                for (const p of [tmpDbPath, `${tmpDbPath}.tmp`]) {
                    try {
                        if (fs.existsSync(p)) fs.unlinkSync(p);
                    } catch (_) {}
                }
            }
        }
    };
}

/**
 * Performs an HTTP JSON request with optional session token header.
 */
async function httpJson(baseUrl, urlPath, { method = 'GET', token = null, body = null } = {}) {
    const headers = {};
    if (token) headers['X-Session-Token'] = token;
    if (body !== null) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${baseUrl}${urlPath}`, {
        method,
        headers,
        body: body !== null ? JSON.stringify(body) : undefined
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch (_) {}
    return { status: res.status, ok: res.ok, json, text };
}

/**
 * WebSocket player/TV client with state tracking and predicate waiters.
 */
function connectWsClient(wsBaseUrl, roomCode, token, label) {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(`${wsBaseUrl}/ws?room=${encodeURIComponent(roomCode)}&token=${encodeURIComponent(token)}`);
        const client = {
            label,
            token,
            ws,
            view: null,
            closed: false,
            toasts: [],
            errors: [],
            send(msg) {
                if (ws.readyState === WebSocket.OPEN) {
                    ws.send(JSON.stringify(msg));
                }
            },
            waitFor(predicate, description, timeoutMs = 15000) {
                if (client.view && predicate(client.view)) {
                    return Promise.resolve(client.view);
                }
                return new Promise((res, rej) => {
                    const timer = setTimeout(() => {
                        cleanupWaiter();
                        rej(new Error(`[${label}] Timeout after ${timeoutMs}ms waiting for: ${description}. Last phase=${client.view?.phase}, round=${client.view?.round}`));
                    }, timeoutMs);
                    function onUpdate(v) {
                        if (predicate(v)) {
                            cleanupWaiter();
                            res(v);
                        }
                    }
                    function cleanupWaiter() {
                        clearTimeout(timer);
                        client._waiters.delete(onUpdate);
                    }
                    client._waiters.add(onUpdate);
                });
            },
            close() {
                client.closed = true;
                try { ws.close(); } catch (_) {}
            },
            _waiters: new Set()
        };

        ws.on('open', () => resolve(client));
        ws.on('error', (err) => {
            client.errors.push(err.message);
            reject(err);
        });
        ws.on('close', () => {
            client.closed = true;
        });
        ws.on('message', (raw) => {
            let msg;
            try { msg = JSON.parse(String(raw)); } catch (_) { return; }
            if (msg.type === 'state' && (msg.data || msg.view)) {
                client.view = msg.data || msg.view;
                for (const fn of Array.from(client._waiters)) fn(client.view);
            } else if (msg.type === 'toast') {
                client.toasts.push(msg);
            } else if (msg.type === 'error') {
                client.errors.push(msg.error || 'ws_error');
            }
        });
    });
}

/**
 * Extracts all id="..." attributes from index.html for realistic DOM harness creation.
 */
function extractHtmlIds(html) {
    const ids = new Set();
    const re = /\bid="([^"]+)"/g;
    let m;
    while ((m = re.exec(html)) !== null) {
        ids.add(m[1]);
    }
    return Array.from(ids);
}

/**
 * Extracts the main inline client script from index.html.
 */
function extractIndexScript(html) {
    const lastOpen = html.lastIndexOf('<script>');
    const lastClose = html.lastIndexOf('</script>');
    if (lastOpen === -1 || lastClose === -1 || lastClose <= lastOpen) {
        throw new Error('Could not locate main <script> block in index.html');
    }
    return html.slice(lastOpen + '<script>'.length, lastClose);
}

/**
 * Creates a lightweight interactive DOM sandbox running index.html's actual JavaScript.
 */
function createIndexDomHarness({ urlSearch = '?simEmbed=1&simMute=1' } = {}) {
    const html = fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8');
    const scriptSrc = extractIndexScript(html);
    const knownIds = extractHtmlIds(html);

    class FakeClassList {
        constructor(el) {
            this.el = el;
            this.set = new Set();
        }
        syncFromAttr(str) {
            this.set = new Set(String(str || '').trim().split(/\s+/).filter(Boolean));
        }
        add(...tokens) {
            tokens.forEach(t => { if (t) this.set.add(t); });
            this.el.className = Array.from(this.set).join(' ');
        }
        remove(...tokens) {
            tokens.forEach(t => this.set.delete(t));
            this.el.className = Array.from(this.set).join(' ');
        }
        toggle(token, force) {
            if (force === true) { this.add(token); return true; }
            if (force === false) { this.remove(token); return false; }
            if (this.set.has(token)) { this.remove(token); return false; }
            this.add(token);
            return true;
        }
        contains(token) {
            return this.set.has(token);
        }
    }

    class FakeElement {
        constructor(tagName = 'div', id = '') {
            this.tagName = tagName.toUpperCase();
            this.id = id;
            this._className = '';
            this.classList = new FakeClassList(this);
            this.style = {
                setProperty: () => {},
                removeProperty: () => {}
            };
            this.dataset = {};
            this.attributes = {};
            this.listeners = {};
            this._innerHTML = '';
            this._textContent = '';
            this.value = '';
            this.min = '';
            this.max = '';
            this.text = '';
            this.checked = false;
            this.disabled = false;
            this.children = [];
            this.parentElement = null;
            this.scrollTop = 0;
            this.scrollHeight = 100;
            this.offsetWidth = 800;
            this.clientWidth = 800;
        }
        get options() { return this.children; }
        get className() { return this._className; }
        set className(val) {
            this._className = String(val || '');
            this.classList.syncFromAttr(this._className);
        }
        get innerHTML() { return this._innerHTML; }
        set innerHTML(val) {
            this._innerHTML = String(val ?? '');
            this.children = [];
            // Populate child stubs from data attributes & ids inside generated HTML if queried
        }
        get textContent() {
            if (this._textContent) return this._textContent;
            return this._innerHTML.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        }
        set textContent(val) {
            this._textContent = String(val ?? '');
            this._innerHTML = '';
        }
        setAttribute(k, v) {
            this.attributes[k] = String(v);
            if (k === 'id') this.id = String(v);
            if (k === 'class') this.className = String(v);
        }
        getAttribute(k) {
            if (k === 'id') return this.id || null;
            if (k === 'class') return this._className;
            return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null;
        }
        hasAttribute(k) {
            return Object.prototype.hasOwnProperty.call(this.attributes, k);
        }
        removeAttribute(k) {
            delete this.attributes[k];
        }
        addEventListener(ev, fn) {
            if (!this.listeners[ev]) this.listeners[ev] = [];
            this.listeners[ev].push(fn);
        }
        removeEventListener(ev, fn) {
            if (!this.listeners[ev]) return;
            this.listeners[ev] = this.listeners[ev].filter(f => f !== fn);
        }
        dispatchEvent(ev) {
            const eventObj = Object.assign({
                type: ev.type || 'click',
                target: this,
                currentTarget: this,
                preventDefault() {},
                stopPropagation() {}
            }, ev);
            (this.listeners[eventObj.type] || []).forEach(fn => fn(eventObj));
        }
        click() {
            this.dispatchEvent({ type: 'click', target: this });
        }
        focus() {}
        blur() {}
        scrollIntoView() {}
        appendChild(child) {
            if (child) {
                child.parentElement = this;
                this.children.push(child);
            }
            return child;
        }
        remove() {}
        getBoundingClientRect() {
            return { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 };
        }
        closest() { return null; }
        querySelector(sel) {
            return this.querySelectorAll(sel)[0] || null;
        }
        querySelectorAll(sel) {
            const out = [];
            const idMatch = sel.match(/^#([a-zA-Z0-9_-]+)$/);
            if (idMatch && elById.has(idMatch[1])) return [elById.get(idMatch[1])];
            // Parse pseudo-elements for rendered innerHTML attribute selectors (e.g. [data-vote-target])
            const attrMatch = sel.match(/^\[([a-zA-Z0-9_-]+)(?:=["']?([^"'\]]+)["']?)?\]$/);
            if (attrMatch && this._innerHTML) {
                const attr = attrMatch[1];
                const expected = attrMatch[2];
                const rx = new RegExp(`<[a-zA-Z0-9]+[^>]*\\b${attr}(?:="([^"]*)")?[^>]*>`, 'g');
                let mm;
                while ((mm = rx.exec(this._innerHTML)) !== null) {
                    if (expected !== undefined && mm[1] !== expected) continue;
                    const stub = new FakeElement('div');
                    stub.attributes[attr] = mm[1] || '';
                    stub.className = (mm[0].match(/\bclass="([^"]*)"/) || [])[1] || '';
                    out.push(stub);
                }
            }
            return out;
        }
    }

    const elById = new Map();
    for (const id of knownIds) {
        const tag = id.startsWith('input-') || id.endsWith('-select')
            ? (id.includes('select') ? 'select' : 'input')
            : (id.startsWith('btn-') ? 'button' : 'div');
        const el = new FakeElement(tag, id);
        // Extract initial default attributes/classes from index.html snippet for that id
        const tagRx = new RegExp(`<([a-zA-Z0-9-]+)([^>]*\\bid="${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*)>([^<]*)<\\/\\1>|<([a-zA-Z0-9-]+)([^>]*\\bid="${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*)>`);
        const m = tagRx.exec(html);
        if (m) {
            el.tagName = (m[1] || m[4]).toUpperCase();
            const attrs = m[2] || m[5] || '';
            if (m[3] && m[3].trim()) el._textContent = m[3].replace(/\s+/g, ' ').trim();
            const cls = (attrs.match(/\bclass="([^"]*)"/) || [])[1];
            if (cls) el.className = cls;
            const minM = attrs.match(/\bmin="([^"]*)"/);
            if (minM) el.min = minM[1];
            const maxM = attrs.match(/\bmax="([^"]*)"/);
            if (maxM) el.max = maxM[1];
            const valM = attrs.match(/\bvalue="([^"]*)"/);
            if (valM) el.value = valM[1];
            if (/\bchecked\b/.test(attrs)) el.checked = true;
            if (/\bdisabled\b/.test(attrs)) el.disabled = true;
        }
        if (el.id === 'input-human-role' || el.id === 'lobby-human-role-select') el.value = 'random';
        if (el.id === 'input-weapon-reveal-round' || el.id === 'lobby-weapon-reveal-select') el.value = '3';
        if (el.id === 'input-disguise-interval') el.value = '2';
        if (el.id === 'input-night-timeout') el.value = '60';
        if (el.id === 'input-discussion-timeout') el.value = '240';
        elById.set(id, el);
    }

    const bodyEl = new FakeElement('body');
    const mainEl = new FakeElement('main');
    const stepButtons = [];
    // Populate data-step-target buttons for setup controls
    const stepRx = /<button[^>]*data-step-target="([^"]+)"[^>]*data-step="([^"]+)"[^>]*>/g;
    let sm;
    while ((sm = stepRx.exec(html)) !== null) {
        const b = new FakeElement('button');
        b.setAttribute('data-step-target', sm[1]);
        b.setAttribute('data-step', sm[2]);
        stepButtons.push(b);
    }

    const windowListeners = {};
    const timers = new Set();
    const intervals = new Set();
    const lsStore = new Map();
    const ssStore = new Map();

    const documentStub = {
        body: bodyEl,
        hidden: false,
        getElementById(id) {
            return elById.get(id) || null;
        },
        querySelector(sel) {
            if (sel === 'main') return mainEl;
            if (sel.startsWith('#')) return elById.get(sel.slice(1)) || null;
            return null;
        },
        querySelectorAll(sel) {
            if (sel === '[data-step-target]') return stepButtons;
            if (sel === '.game-screen, .app-screen') {
                return Array.from(elById.values()).filter(e => e.classList.contains('game-screen') || e.classList.contains('app-screen'));
            }
            if (sel === '.host-only-ctrl') {
                return Array.from(elById.values()).filter(e => e.classList.contains('host-only-ctrl'));
            }
            if (sel === '[data-lobby-cfg]' || sel === '.setup-step-pane') {
                const matchCls = sel.startsWith('.') ? sel.slice(1) : null;
                if (matchCls) return Array.from(elById.values()).filter(e => e.classList.contains(matchCls));
            }
            if (sel === '[data-how-to-play]' || sel === '[data-htp-play-role]') return [];
            return [];
        },
        createElement(tag) {
            return new FakeElement(tag);
        },
        addEventListener() {}
    };

    const windowStub = {
        innerWidth: 1280,
        innerHeight: 800,
        location: {
            hostname: 'localhost',
            origin: 'http://localhost:3000',
            protocol: 'http:',
            host: 'localhost:3000',
            search: urlSearch,
            href: `http://localhost:3000/${urlSearch}`
        },
        history: { replaceState() {} },
        addEventListener(ev, fn) {
            if (!windowListeners[ev]) windowListeners[ev] = [];
            windowListeners[ev].push(fn);
        },
        removeEventListener() {},
        speechSynthesis: null,
        AudioContext: null,
        webkitAudioContext: null,
        confirm: () => true,
        alert: () => {},
        prompt: () => '',
        navigator: { clipboard: { writeText: async () => {} } }
    };
    windowStub.window = windowStub;

    const sandbox = {
        window: windowStub,
        self: windowStub,
        globalThis: null,
        document: documentStub,
        location: windowStub.location,
        history: windowStub.history,
        navigator: windowStub.navigator,
        URLSearchParams,
        localStorage: {
            getItem: k => lsStore.has(k) ? lsStore.get(k) : null,
            setItem: (k, v) => lsStore.set(k, String(v)),
            removeItem: k => lsStore.delete(k)
        },
        sessionStorage: {
            getItem: k => ssStore.has(k) ? ssStore.get(k) : null,
            setItem: (k, v) => ssStore.set(k, String(v)),
            removeItem: k => ssStore.delete(k)
        },
        fetch: async (url) => {
            if (String(url).includes('/api/me')) {
                return { ok: true, status: 200, json: async () => ({ id: 'tv_host', displayName: 'Host', ipAddress: '127.0.0.1', sessionToken: 'tok_host', gamesPlayed: 0, wins: 0 }) };
            }
            if (String(url).includes('/api/tts/status')) {
                return { ok: true, status: 200, json: async () => ({ neuralEnabled: false, provider: 'browser' }) };
            }
            return { ok: true, status: 200, json: async () => ({ ok: true, backendVersion: '1.12.0' }) };
        },
        WebSocket: function FakeWS() {},
        setTimeout: (fn, ms) => {
            const id = setTimeout(() => { timers.delete(id); try { fn(); } catch (_) {} }, ms);
            timers.add(id);
            return id;
        },
        clearTimeout: (id) => { timers.delete(id); clearTimeout(id); },
        setInterval: (fn, ms) => {
            const id = setInterval(() => { try { fn(); } catch (_) {} }, ms);
            intervals.add(id);
            return id;
        },
        clearInterval: (id) => { intervals.delete(id); clearInterval(id); },
        requestAnimationFrame: () => 0,
        cancelAnimationFrame: () => {},
        performance: { now: () => Date.now() },
        crypto,
        URL,
        Blob,
        console,
        Math,
        Date,
        JSON,
        Number,
        String,
        Boolean,
        Array,
        Object,
        Set,
        Map,
        RegExp,
        Error,
        Promise,
        Uint8Array,
        Int8Array,
        Int32Array,
        TextEncoder,
        TextDecoder,
        encodeURIComponent,
        decodeURIComponent,
        parseInt,
        parseFloat,
        isNaN
    };
    sandbox.globalThis = sandbox;

    vm.createContext(sandbox);
    vm.runInContext(scriptSrc, sandbox, { filename: 'index.html' });

    return {
        sandbox,
        document: documentStub,
        window: windowStub,
        $(id) { return elById.get(id) || null; },
        stepButtons,
        applyStateView(view) {
            (windowListeners.message || []).forEach(fn => {
                fn({
                    origin: windowStub.location.origin,
                    data: { type: 'sim_preview_state', view }
                });
            });
        },
        destroy() {
            timers.forEach(id => clearTimeout(id));
            intervals.forEach(id => clearInterval(id));
            timers.clear();
            intervals.clear();
        }
    };
}

module.exports = {
    REPO_ROOT,
    createIsolatedServer,
    httpJson,
    connectWsClient,
    createIndexDomHarness
};
