import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(new URL('../../../frontend/package.json', import.meta.url));
const { JSDOM } = require('jsdom');
const source = fs.readFileSync(new URL('./fwd-shim.js', import.meta.url), 'utf8');
const workerSource = fs.readFileSync(new URL('./fwd-worker-shim.js', import.meta.url), 'utf8');
const prefix = '/_fwd/agent/9001';
function setup(html = '', protocol = 'https:') {
  const dom = new JSDOM(html, { url: `${protocol}//hub.test${prefix}/dir/page`, runScripts: 'outside-only' });
  const { window } = dom;
  const calls = [];
  // jsdom omits the browser's reflected formAction property.
  for (const type of [window.HTMLButtonElement, window.HTMLInputElement]) {
    if (!Object.getOwnPropertyDescriptor(type.prototype, 'formAction')) Object.defineProperty(type.prototype, 'formAction', {
      configurable: true,
      get() { return new URL(this.getAttribute('formaction') || '', window.document.baseURI).href; },
      set(value) { this.setAttribute('formaction', value); },
    });
  }
  window.Request = Request;
  window.fetch = (...args) => { calls.push(args); return Promise.resolve(); };
  window.eval(source);
  return { dom, window, document: window.document, calls };
}

const shell = fs.readFileSync(new URL('./fwd-spa.js', import.meta.url), 'utf8');
test('SPA mode gives the direct child root-relative history while preserving public URLs and request scope', async () => {
  const mount = 'https://hub.test' + prefix;
  for (const path of ['/', '/sessions/42?tab=chat#last']) {
    const dom = new JSDOM('<iframe></iframe><a hidden></a>', { url: mount + '/__filebox_spa' + path, runScripts: 'outside-only' });
    const { window } = dom;
    try {
      window.eval(shell);
      const frame = window.document.querySelector('iframe');
      const app = frame.contentWindow;
      assert.equal(frame.src, mount + '/' + window.location.search + window.location.hash);
      assert.equal(window.__fileboxSpa(window, prefix), undefined);
      assert.equal(window.__fileboxSpa(app, '/_fwd/other/9001'), undefined);
      Object.defineProperty(app.Navigator.prototype, 'serviceWorker', { configurable: true, value: {} });
      app.Request = Request;
      app.fetch = async url => url;
      app.eval(source);
      assert.equal('serviceWorker' in app.navigator, false);
      const anchor = app.document.createElement('a');
      anchor.href = '#/route';
      assert.equal(anchor.getAttribute('href'), '#/route');
      assert.equal(app.location.href, 'https://hub.test' + path);
      assert.equal(window.location.href, mount + '/__filebox_spa' + path);
      assert.equal(await app.fetch('/api/data'), mount + '/api/data');
      assert.equal(await app.fetch('https://other.test/app'), 'https://other.test/app');
      app.history.pushState({ id: 1 }, '', '/items/7?view=full#tab');
      assert.equal(app.location.pathname, '/items/7');
      assert.equal(app.history.state.id, 1);
      assert.equal(window.location.href, mount + '/__filebox_spa/items/7?view=full#tab');
      app.history.replaceState({}, '', prefix + '/next');
      assert.equal(app.location.pathname, '/next');
      assert.equal(window.location.href, mount + '/__filebox_spa/next');
      const popped = new Promise(resolve => app.addEventListener('popstate', resolve, { once: true }));
      app.history.back();
      await popped;
      assert.equal(window.location.href, mount + '/__filebox_spa' + path);
      assert.throws(() => app.history.pushState({}, '', 'https://other.test/'), { name: 'SecurityError' });
    } finally { dom.window.close(); }
  }
});

test('SPA delegated clicks and preloads see original URLs while native navigation stays forwarded', () => {
  const mount = 'https://hub.test' + prefix;
  const dom = new JSDOM('<iframe></iframe><a hidden></a>', { url: mount + '/__filebox_spa/dir/page', runScripts: 'outside-only' });
  try {
    dom.window.eval(shell);
    const app = dom.window.document.querySelector('iframe').contentWindow;
    const doc = app.document;
    const nativeHref = link => app.Element.prototype.getAttribute.call(link, 'href');
    app.eval(source);
    const container = doc.createElement('div');
    doc.appendChild(container);
    container.innerHTML = '<a href="/items/42?q=1#details"><span>Go</span></a>';
    const link = container.firstChild;
    const read = () => [link.getAttribute('href'), link.href, link.pathname, link.search, link.hash, String(link)];
    const expected = ['/items/42?q=1#details', 'https://hub.test/items/42?q=1#details', '/items/42', '?q=1', '#details', 'https://hub.test/items/42?q=1#details'];
    let delegated;
    app.addEventListener('click', event => {
      event.preventDefault();
      delegated = read();
    });
    for (const assign of [() => {}, () => { link.href = expected[0]; }, () => link.setAttribute('href', expected[0])]) {
      assign();
      assert.deepEqual(read(), expected);
      delegated = null;
      link.firstChild.dispatchEvent(new app.MouseEvent('click', { bubbles: true, cancelable: true }));
      assert.deepEqual(delegated, expected);
      assert.equal(nativeHref(link), mount + expected[0]);
    }
    link.href = 'relative';
    assert.equal(link.href, 'https://hub.test/dir/relative');
    assert.equal(nativeHref(link), mount + '/dir/relative');
    const base = doc.createElement('base');
    base.href = '/';
    container.prepend(base);
    assert.equal(doc.baseURI, 'https://hub.test/');
    link.target = '_blank';
    link.href = 'report';
    assert.equal(link.href, 'https://hub.test/report');
    assert.equal(nativeHref(link), mount + '/report');
    link.download = 'report.csv';
    link.href = '/report.csv';
    assert.equal(nativeHref(link), mount + '/report.csv');
    link.removeAttribute('href');
    assert.equal(link.getAttribute('href'), null);
    assert.equal(link.href, '');
    for (const url of ['#/route', 'https://other.test/x', prefix + '/already', '/_fwd/other/9002/x']) {
      link.href = '/old';
      link.href = url;
      assert.equal(link.getAttribute('href'), url);
      assert.equal(nativeHref(link), url.startsWith('/') ? 'https://hub.test' + url : url);
    }
  } finally { dom.window.close(); }
});

test('SPA shell offers the original URL when embedding fails', () => {
  const dom = new JSDOM('<iframe></iframe><a hidden></a>', { url: 'https://hub.test' + prefix + '/__filebox_spa/?q=1', runScripts: 'outside-only' });
  try {
    const { window } = dom;
    window.eval(shell);
    const frame = window.document.querySelector('iframe');
    frame.dispatchEvent(new window.Event('load'));
    assert.equal(frame.hidden, true);
    const link = window.document.querySelector('a');
    assert.equal(link.hidden, false);
    assert.equal(link.href, 'https://hub.test' + prefix + '/?q=1');
  } finally { dom.window.close(); }
});

test('standard forwards still reject registration while ordinary Hub pages are untouched', async () => {
  for (const path of [prefix + '/', '/']) {
    const dom = new JSDOM('', { url: 'https://hub.test' + path, runScripts: 'outside-only' });
    const { window } = dom;
    try {
      const container = { register: async () => 'registered' };
      Object.defineProperty(window.Navigator.prototype, 'serviceWorker', { configurable: true, get: () => container });
      window.eval(source);
      assert.equal('serviceWorker' in window.navigator, true);
      if (path === '/') {
        assert.equal(await window.navigator.serviceWorker.register('/sw.js'), 'registered');
      } else {
        await assert.rejects(window.navigator.serviceWorker.register('/sw.js'), /unavailable/);
      }
    } finally { dom.window.close(); }
  }
});

test('non-configurable service workers still reject registration', async () => {
  const dom = new JSDOM('', { url: `https://hub.test${prefix}/`, runScripts: 'outside-only' });
  const { window } = dom;
  try {
    Object.defineProperty(window.navigator, 'serviceWorker', { value: { register: async () => 'registered' } });
    window.eval(source);
    await assert.rejects(window.navigator.serviceWorker.register('/sw.js'), /unavailable/);
  } finally { dom.window.close(); }
});

test('static/dynamic manifests, case and rel tokens, explicit crossorigin and mutation observer', async () => {
  const { dom, document } = setup('<link rel="MANIFEST alternate" href="/manifest"><link rel=manifest crossorigin=anonymous>');
  try {
    assert.equal(document.querySelector('link').getAttribute('crossorigin'), 'use-credentials');
    assert.equal(document.querySelectorAll('link')[1].getAttribute('crossorigin'), 'anonymous');
    const container = document.createElement('div');
    container.innerHTML = '<link href="/dynamic" rel=manifest><link rel=manifest crossorigin="">';
    document.body.append(container);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(container.firstChild.getAttribute('crossorigin'), 'use-credentials');
    assert.equal(container.lastChild.getAttribute('crossorigin'), '');
    const link = document.createElement('link');
    document.head.append(link);
    link.rel = 'alternate manifest';
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(link.crossOrigin, 'use-credentials');
    link.removeAttribute('crossorigin');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(link.crossOrigin, 'use-credentials');
  } finally { dom.window.close(); }
});

test('base URI is honored for relative paths, root bases, loopback bases and external bases', async () => {
  const { dom, document, window, calls } = setup(`<base href="${prefix}/app/">`);
  try {
    await window.fetch('api');
    assert.equal(calls.at(-1)[0], `https://hub.test${prefix}/app/api`);
    document.querySelector('base').href = '/next/';
    assert.equal(document.baseURI, `https://hub.test${prefix}/next/`);
    await window.fetch('api');
    assert.equal(calls.at(-1)[0], `https://hub.test${prefix}/next/api`);
    document.querySelector('base').setAttribute('href', 'http://localhost:9001/local/');
    assert.equal(document.baseURI, `https://hub.test${prefix}/local/`);
    document.querySelector('base').href = 'https://external.test/base/';
    await window.fetch('api');
    assert.equal(calls.at(-1)[0], 'api');
  } finally { dom.window.close(); }
});

test('dynamic manifest hrefs wait for scoped authorization and stale completions cannot overwrite newer hrefs', async () => {
  const { dom, document, window } = setup();
  const pending = [];
  window.fetch = (url, init) => new Promise(resolve => pending.push({ url: new URL(url), init, resolve }));
  const tick = () => new Promise(resolve => setImmediate(resolve));
  try {
    const link = document.createElement('link');
    link.rel = 'manifest';
    link.href = '/first.webmanifest';
    document.head.append(link);
    await tick();
    assert.equal(link.hasAttribute('href'), false);
    assert.equal(pending[0].url.pathname, `${prefix}/__filebox_manifest_token`);
    assert.equal(pending[0].url.searchParams.get('url'), `https://hub.test${prefix}/first.webmanifest`);
    assert.equal(pending[0].init.credentials, 'same-origin');
    link.setAttribute('href', '/new.json?v=2');
    pending[0].resolve({ ok: true, json: async () => ({ href: `https://hub.test${prefix}/first.webmanifest?__filebox_manifest=old` }) });
    await tick();
    assert.equal(link.hasAttribute('href'), false);
    pending[1].resolve({ ok: true, json: async () => ({ href: `https://hub.test${prefix}/new.json?v=2&__filebox_manifest=signed` }) });
    await tick();
    assert.equal(link.href, `https://hub.test${prefix}/new.json?v=2&__filebox_manifest=signed`);
    assert.equal(pending.length, 2);
    link.href = 'https://external.test/manifest';
    assert.equal(link.href, 'https://external.test/manifest');
    assert.equal(pending.length, 2);
    const container = document.createElement('div');
    container.innerHTML = '<link rel=manifest href="relative.json">';
    document.body.append(container);
    await tick();
    assert.equal(pending[2].url.searchParams.get('url'), `https://hub.test${prefix}/dir/relative.json`);
    let errors = 0;
    container.firstChild.addEventListener('error', () => errors++);
    pending[2].resolve({ ok: false });
    await tick();
    assert.equal(container.firstChild.hasAttribute('href'), false);
    assert.equal(errors, 1);
    const reversed = document.createElement('link');
    reversed.href = '/reversed.json';
    reversed.rel = 'manifest';
    assert.equal(reversed.hasAttribute('href'), false);
    assert.equal(pending[3].url.searchParams.get('url'), `https://hub.test${prefix}/reversed.json`);
    reversed.removeAttribute('href');
    pending[3].resolve({ ok: true, json: async () => ({ href: `https://hub.test${prefix}/reversed.json?__filebox_manifest=cancelled` }) });
    await tick();
    assert.equal(reversed.hasAttribute('href'), false);
  } finally { dom.window.close(); }
});

test('all specified elements rewrite URL attributes and inherited native property setters without changing external/invalid URLs', () => {
  const { dom, document } = setup();
  try {
    for (const [tag, keys] of [['script', ['src']], ['link', ['href']], ['img', ['src']], ['iframe', ['src']], ['a', ['href']], ['form', ['action']], ['source', ['src']], ['video', ['src', 'poster']], ['audio', ['src']], ['button', ['formAction']], ['input', ['formAction']]]) {
      const element = document.createElement(tag);
      for (const key of keys) {
        const attribute = key.toLowerCase();
        element.setAttribute(attribute, '/asset');
        assert.equal(element.getAttribute(attribute), `https://hub.test${prefix}/asset`, `${tag} ${attribute}`);
        element[key] = '/property';
        assert.equal(element.getAttribute(attribute), `https://hub.test${prefix}/property`, `${tag} ${key}`);
        for (const value of ['https://external.test/x', 'data:text/plain,hello', 'javascript:void(0)', 'http://[bad']) {
          assert.doesNotThrow(() => element.setAttribute(attribute, value));
          assert.equal(element.getAttribute(attribute), value);
        }
        assert.doesNotThrow(() => { element[key] = ''; });
        assert.doesNotThrow(() => { element[key] = null; });
      }
    }
    const div = document.createElement('div');
    div.setAttribute('src', '/unchanged');
    assert.equal(div.getAttribute('src'), '/unchanged');
  } finally { dom.window.close(); }
});

test('capture click handles nested anchors, _blank/noreferrer and native markup; form submit and external submitter formaction', () => {
  const { dom, document, window } = setup('<meta name=referrer content=no-referrer><a target=_blank rel=noreferrer href="/next"><span>Go</span></a><form id=f action=/submit><button formaction=/alternate>Send</button></form><button id=outside form=f formaction=/outside>External</button>');
  try {
    const anchor = document.querySelector('a');
    document.addEventListener('click', event => event.preventDefault());
    anchor.firstChild.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
    assert.equal(anchor.href, `https://hub.test${prefix}/next`);
    assert.equal(anchor.target, '_blank');
    assert.equal(anchor.rel, 'noreferrer');
    const form = document.querySelector('form');
    document.addEventListener('submit', event => event.preventDefault());
    form.dispatchEvent(new window.SubmitEvent('submit', { bubbles: true, cancelable: true, submitter: document.getElementById('outside') }));
    assert.equal(form.action, `https://hub.test${prefix}/submit`);
    assert.equal(document.querySelector('form button').getAttribute('formaction'), `https://hub.test${prefix}/alternate`);
    assert.equal(document.getElementById('outside').getAttribute('formaction'), `https://hub.test${prefix}/outside`);
    form.removeAttribute('action');
    form.dispatchEvent(new window.SubmitEvent('submit', { bubbles: true, cancelable: true }));
    assert.equal(form.action, window.location.href);
  } finally { dom.window.close(); }
});

test('loopback http/https/ws/wss URLs map only the forwarded port, preserving query/fragment and cross-forward paths', async () => {
  const { dom, window, calls } = setup();
  try {
    for (const scheme of ['http', 'https', 'ws', 'wss']) for (const host of ['localhost', '127.0.0.1', '[::1]']) {
      await window.fetch(`${scheme}://${host}:9001/api?q=1#x`);
      assert.equal(calls.at(-1)[0], `${scheme.startsWith('ws') ? 'wss' : 'https'}://hub.test${prefix}/api?q=1#x`);
    }
    for (const input of ['http://localhost:9002/x', 'http://localhost.evil:9001/x', 'http://[invalid', 'data:text/plain,x']) {
      await window.fetch(input);
      assert.equal(calls.at(-1)[0], input);
    }
    await window.fetch(prefix + '/x');
    assert.equal(calls.at(-1)[0], 'https://hub.test' + prefix + '/x');
    await window.fetch('/_fwd/other/9002/x');
    assert.equal(calls.at(-1)[0], 'https://hub.test/_fwd/other/9002/x');
  } finally { dom.window.close(); }
});

test('document.cookie scopes paths, drops domains, aliases host cookies and preserves deletion/expiry', () => {
  for (const protocol of ['https:', 'http:']) {
    const { dom, window, document } = setup('', protocol);
    try {
      document.cookie = '__Host-id=a=b; Path=/; Domain=localhost; Secure; SameSite=None';
      document.cookie = '__Secure-id=secure; Path=/; Secure; SameSite=None';
      document.cookie = 'normal=x; Path=/';
      assert.ok(document.cookie.includes('__Host-id=a=b'));
      assert.ok(document.cookie.includes('__Secure-id=secure'));
      const cookies = dom.cookieJar.getCookiesSync(window.location.href);
      assert.ok(cookies.every(cookie => cookie.path === prefix + '/'));
      assert.ok(cookies.every(cookie => cookie.hostOnly));
      assert.ok(cookies.some(cookie => cookie.key === (protocol === 'https:' ? '__Secure-fbh-id' : 'fbs-fbh-id')));
      assert.ok(cookies.some(cookie => cookie.key === (protocol === 'https:' ? '__Secure-id' : 'fbs-id')));
      if (protocol === 'http:') { assert.ok(cookies.every(cookie => !cookie.secure)); assert.equal(cookies.find(c => c.key === 'fbs-id').sameSite, 'lax'); }
      assert.equal(dom.cookieJar.getCookieStringSync(`${protocol}//hub.test/_fwd/agent/9002/`), '');
      document.cookie = '__Host-id=; Path=/; Secure; Max-Age=0';
      assert.ok(!document.cookie.includes('__Host-id='));
      document.cookie = `already=1; Path=${prefix}/; Path=/other; Domain=hub.test`;
      assert.ok(document.cookie.includes('already=1'));
      document.cookie = 'default=1';
      assert.ok(document.cookie.includes('default=1'));
      document.cookie = 'expired=1; Expires=Thu, 01 Jan 1970 00:00:00 GMT';
      assert.ok(!document.cookie.includes('expired='));
      assert.doesNotThrow(() => { document.cookie = ''; });
    } finally { dom.window.close(); }
  }
});

test('shim is idempotent and does not alter non-forward pages', () => {
  const { dom, window } = setup();
  try {
    const original = window.Element.prototype.setAttribute;
    const cookie = Object.getOwnPropertyDescriptor(window.document, 'cookie');
    window.eval(source);
    assert.equal(window.Element.prototype.setAttribute, original);
    assert.equal(Object.getOwnPropertyDescriptor(window.document, 'cookie').set, cookie.set);
  } finally { dom.window.close(); }
  const outside = new JSDOM('', { url: 'https://hub.test/', runScripts: 'outside-only' });
  const original = outside.window.Element.prototype.setAttribute;
  outside.window.eval(source);
  assert.equal(outside.window.Element.prototype.setAttribute, original);
  outside.window.close();
});

test('worker shim supports classic and module contexts: fetch, native Requests, XHR, WebSocket/EventSource and importScripts', async () => {
  for (const module of [false, true]) {
    const calls = [];
    const context = { URL, Request, location: new URL(`https://hub.test${prefix}/worker.js`), fetch: (...args) => { calls.push(['fetch', ...args]); return Promise.resolve(); }, XMLHttpRequest: class { open(...args) { calls.push(['xhr', ...args]); } }, WebSocket: class { constructor(...args) { calls.push(['ws', ...args]); } }, EventSource: class { constructor(...args) { calls.push(['events', ...args]); } } };
    if (!module) context.importScripts = (...args) => calls.push(['imports', ...args]);
    context.self = context;
    vm.runInNewContext(workerSource, context);
    await context.fetch('/api');
    assert.deepEqual(calls.at(-1), ['fetch', `https://hub.test${prefix}/api`]);
    const request = new context.Request('/api', { method: 'POST', body: 'upload' });
    await context.fetch(request);
    assert.equal(calls.at(-1)[1], request);
    assert.equal(await request.text(), 'upload');
    new context.XMLHttpRequest().open('GET', '/xhr');
    assert.deepEqual(calls.at(-1), ['xhr', 'GET', `https://hub.test${prefix}/xhr`]);
    new context.WebSocket('ws://127.0.0.1:9001/ws');
    assert.deepEqual(calls.at(-1), ['ws', `wss://hub.test${prefix}/ws`]);
    new context.EventSource('/events');
    assert.deepEqual(calls.at(-1), ['events', `https://hub.test${prefix}/events`]);
    if (!module) { context.importScripts('/a.js', 'https://external.test/b.js'); assert.deepEqual(calls.at(-1), ['imports', `https://hub.test${prefix}/a.js`, 'https://external.test/b.js']); }
    await context.fetch('http://localhost:9002/other');
    assert.equal(calls.at(-1)[1], 'http://localhost:9002/other');
    await context.fetch('http://[invalid');
    assert.equal(calls.at(-1)[1], 'http://[invalid');
    const original = context.fetch;
    vm.runInNewContext(workerSource, context);
    assert.equal(context.fetch, original);
  }
});

test('floating back button mounts isolated on top-level forwards, docks on drag, persists position, and navigates home without Referer', async () => {
  const waitReady = doc => doc.readyState === 'loading'
    ? new Promise(resolve => doc.addEventListener('DOMContentLoaded', resolve, { once: true }))
    : Promise.resolve();
  const dom = new JSDOM(`<base href="${prefix}/app/"><a href="/inside">in</a>`, { url: `https://hub.test${prefix}/dir/page`, runScripts: 'outside-only' });
  const { window } = dom;
  const { document } = window;
  let capturedShadow = null;
  const origAttachShadow = window.Element.prototype.attachShadow;
  window.Element.prototype.attachShadow = function (init) {
    const shadow = origAttachShadow.call(this, init);
    if (this.localName === 'filebox-fwd-back') capturedShadow = { mode: init.mode, shadow };
    return shadow;
  };
  try {
    window.eval(source);
    await waitReady(document);
    const hosts = document.querySelectorAll('filebox-fwd-back');
    assert.equal(hosts.length, 1);
    const host = hosts[0];
    assert.equal(host.shadowRoot, null);
    assert.equal(capturedShadow?.mode, 'closed');
    // Host-page selectors must not see the injected button or link.
    assert.equal(document.querySelectorAll('button').length, 0);
    assert.equal(document.querySelectorAll('a').length, 1);
    const btn = capturedShadow.shadow.querySelector('button');
    const navLink = capturedShadow.shadow.querySelector('a');
    assert.ok(btn);
    assert.ok(navLink);
    assert.equal(navLink.getAttribute('href'), 'https://hub.test/');
    assert.equal(navLink.getAttribute('rel'), 'noreferrer');
    assert.equal(navLink.getAttribute('referrerpolicy'), 'no-referrer');
    // Default dock is right edge.
    assert.equal(btn.style.borderRightWidth, '0px');
    // Drag across to left edge and verify snap + persistence + click suppression.
    let navClicks = 0;
    navLink.addEventListener('click', event => { event.preventDefault(); navClicks++; });
    const firePointer = (target, type, coords) => {
      const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...coords });
      Object.defineProperty(event, 'pointerId', { value: 1 });
      target.dispatchEvent(event);
    };
    firePointer(btn, 'pointerdown', { clientX: 980, clientY: 300 });
    firePointer(window, 'pointermove', { clientX: 40, clientY: 120 });
    firePointer(window, 'pointerup', { clientX: 40, clientY: 120 });
    btn.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
    assert.equal(navClicks, 0);
    assert.equal(btn.style.borderLeftWidth, '0px');
    const saved = JSON.parse(window.localStorage.getItem('__filebox_fwd_back_pos'));
    assert.equal(saved.side, 'left');
    assert.ok(saved.ratio >= 0 && saved.ratio <= 1);
    // Regular click (without drag) navigates to Hub root without rewriting href to /_fwd/.
    btn.click();
    assert.equal(navClicks, 1);
    assert.equal(navLink.getAttribute('href'), 'https://hub.test/');
  } finally { dom.window.close(); }

  // Sub-iframe must NOT mount the back button (even when shim itself runs on a forward URL).
  const framed = new JSDOM('', { url: `https://hub.test${prefix}/frame`, runScripts: 'outside-only' });
  try {
    await waitReady(framed.window.document);
    const frameContext = {
      URL, Request, location: framed.window.location, document: framed.window.document,
      navigator: framed.window.navigator, history: framed.window.history,
      XMLHttpRequest: framed.window.XMLHttpRequest, Element: framed.window.Element,
      HTMLLinkElement: framed.window.HTMLLinkElement, top: {},
    };
    frameContext.window = frameContext;
    vm.runInNewContext(source, frameContext);
    assert.equal(frameContext.__fileboxForwardShim, true);
    assert.equal(framed.window.document.querySelector('filebox-fwd-back'), null);
  } finally { framed.window.close(); }

  // Persisted side/ratio restores on next page load.
  const restored = new JSDOM('', { url: `https://hub.test${prefix}/next`, runScripts: 'outside-only' });
  let restoredShadow = null;
  const origAttach = restored.window.Element.prototype.attachShadow;
  restored.window.Element.prototype.attachShadow = function (init) {
    const shadow = origAttach.call(this, init);
    if (this.localName === 'filebox-fwd-back') restoredShadow = shadow;
    return shadow;
  };
  try {
    restored.window.localStorage.setItem('__filebox_fwd_back_pos', JSON.stringify({ side: 'left', ratio: 0.25 }));
    restored.window.eval(source);
    await waitReady(restored.window.document);
    const btn = restoredShadow.querySelector('button');
    assert.equal(btn.style.borderLeftWidth, '0px');
    assert.equal(btn.style.borderRightWidth, '1px');
  } finally { restored.window.close(); }

  // Vertical safe-area insets push ratio=0 below the top notch/status bar.
  const notched = new JSDOM('', { url: `https://hub.test${prefix}/notched`, runScripts: 'outside-only' });
  const origGetComputedStyle = notched.window.getComputedStyle;
  notched.window.getComputedStyle = el => {
    if (el?.localName === 'div') return { paddingTop: '54px', paddingBottom: '34px' };
    return origGetComputedStyle(el);
  };
  try {
    notched.window.localStorage.setItem('__filebox_fwd_back_pos', JSON.stringify({ side: 'right', ratio: 0 }));
    notched.window.eval(source);
    await waitReady(notched.window.document);
    const host = notched.window.document.querySelector('filebox-fwd-back');
    const match = host.style.transform.match(/translate3d\([^,]+,\s*(\d+)px/);
    assert.ok(match && Number(match[1]) >= 62, `expected y >= 62 with 54px top inset, got ${host.style.transform}`);
  } finally { notched.window.close(); }

  // Drag canceled by window blur resets cleanly; removing host self-heals.
  const resilient = new JSDOM('', { url: `https://hub.test${prefix}/resilient`, runScripts: 'outside-only' });
  let resilientShadow = null;
  const origAttachResilient = resilient.window.Element.prototype.attachShadow;
  resilient.window.Element.prototype.attachShadow = function (init) {
    const shadow = origAttachResilient.call(this, init);
    if (this.localName === 'filebox-fwd-back') resilientShadow = shadow;
    return shadow;
  };
  try {
    resilient.window.eval(source);
    await waitReady(resilient.window.document);
    const btn = resilientShadow.querySelector('button');
    const firePtr = (target, type, coords) => {
      const event = new resilient.window.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...coords });
      Object.defineProperty(event, 'pointerId', { value: 7 });
      target.dispatchEvent(event);
    };
    firePtr(btn, 'pointerdown', { clientX: 980, clientY: 300 });
    firePtr(resilient.window, 'pointermove', { clientX: 500, clientY: 200 });
    assert.equal(btn.style.cursor, 'grabbing');
    resilient.window.dispatchEvent(new resilient.window.Event('blur'));
    assert.equal(btn.style.cursor, 'pointer');
    assert.equal(btn.style.borderRightWidth, '0px');

    const host = resilient.window.document.querySelector('filebox-fwd-back');
    host.remove();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(resilient.window.document.querySelectorAll('filebox-fwd-back').length, 1);
  } finally { resilient.window.close(); }
});
