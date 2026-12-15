(() => {
  try {
    if (window.__fileboxForwardShim) return;
    const match = location.pathname.match(/^\/_fwd\/[^/]+\/\d+/);
    if (!match) return;
    window.__fileboxForwardShim = true;
    const prefix = match[0];
    const port = Number(prefix.split('/').pop());
    // The optional SPA shell owns the public URL. Give only its direct child
    // the original app path, without replacing Location or hooking a router.
    let spa;
    try {
      if (window.parent !== window) spa = window.parent?.__fileboxSpa?.(window, prefix);
      if (spa) {
        const url = new URL(location.href);
        url.pathname = spa.path;
        history.replaceState(history.state, '', url);
        window.addEventListener('popstate', spa.sync);
        window.addEventListener('hashchange', spa.sync);
        spa.sync();
      }
    } catch (_) { spa = undefined; }
    const fix = value => {
      try {
        const url = new URL(value, document.baseURI);
        if (!['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)) return value;
        const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && Number(url.port || (['https:', 'wss:'].includes(url.protocol) ? 443 : 80)) === port;
        const local = loopback || url.origin === location.origin ||
          (['ws:', 'wss:'].includes(url.protocol) && url.host === location.host);
        if (local) {
          if (url.pathname !== prefix && !url.pathname.startsWith('/_fwd/')) url.pathname = prefix + url.pathname;
          if (loopback) { url.host = location.host; url.port = location.port; url.protocol = ['ws:', 'wss:'].includes(url.protocol) ? (location.protocol === 'https:' ? 'wss:' : 'ws:') : location.protocol; }
          return url.href;
        }
      } catch (_) {}
      return value;
    };
    const patch = (object, key, wrap) => {
      try { if (typeof object[key] === 'function') object[key] = wrap(object[key]); } catch (_) {}
    };
    patch(window, 'Request', original => new Proxy(original, {
      construct(target, args, newTarget) {
        try { if (!(args[0] instanceof original)) args[0] = fix(args[0]); } catch (_) {}
        return Reflect.construct(target, args, newTarget);
      }
    }));
    patch(window, 'fetch', original => function (input, ...rest) {
      try {
        // Rebuilding a Request from its body turns fixed uploads into streams,
        // which Chromium cannot send over HTTP/1. Pre-existing Requests use the Referer fallback.
        if (!(input instanceof Request)) input = fix(input);
      } catch (_) {}
      return Reflect.apply(original, this, [input, ...rest]);
    });
    patch(XMLHttpRequest.prototype, 'open', original => function (method, url, ...rest) {
      return Reflect.apply(original, this, [method, fix(url), ...rest]);
    });
    for (const key of ['WebSocket', 'EventSource', 'Worker', 'SharedWorker']) {
      patch(window, key, original => new Proxy(original, {
        construct(target, args, newTarget) {
          try { args[0] = fix(args[0]); } catch (_) {}
          return Reflect.construct(target, args, newTarget);
        }
      }));
    }
    for (const key of ['pushState', 'replaceState']) {
      patch(history, key, original => function (state, title, url) {
        let target = url == null ? url : fix(url);
        if (spa && url != null) {
          const local = new URL(target, document.baseURI);
          if (local.origin === location.origin && (local.pathname === prefix || local.pathname.startsWith(prefix + '/'))) {
            local.pathname = local.pathname.slice(prefix.length) || '/';
            target = local;
          }
        }
        const result = Reflect.apply(original, this, [state, title, target]);
        if (spa) spa.sync();
        return result;
      });
    }
    patch(window, 'open', original => function (url, ...rest) {
      return Reflect.apply(original, this, [url == null ? url : fix(url), ...rest]);
    });
    patch(navigator, 'sendBeacon', original => function (url, ...rest) {
      return Reflect.apply(original, this, [fix(url), ...rest]);
    });
    // Workbox checks 'serviceWorker' in navigator. Hide it only inside the
    // SPA frame. Standard forwards retain their existing registration guard.
    try {
      if (spa) {
        Reflect.deleteProperty(navigator, 'serviceWorker');
        if (window.Navigator) Reflect.deleteProperty(window.Navigator.prototype, 'serviceWorker');
      }
      if (navigator.serviceWorker) patch(navigator.serviceWorker, 'register', () => function () {
        return Promise.reject(new Error('Service workers are unavailable through filebox forwarding'));
      });
    } catch (_) {}
    const attributes = new Set(['src', 'href', 'action', 'formaction', 'poster']);
    const types = ['HTMLScriptElement', 'HTMLLinkElement', 'HTMLImageElement', 'HTMLIFrameElement', 'HTMLAnchorElement', 'HTMLFormElement', 'HTMLSourceElement', 'HTMLVideoElement', 'HTMLAudioElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLBaseElement'];
    const prototypes = types.map(key => window[key]?.prototype).filter(Boolean);
    const supported = element => prototypes.some(prototype => prototype.isPrototypeOf(element));
    const nativeAttribute = window.Element?.prototype.setAttribute;
    const nativeRemoveAttribute = window.Element?.prototype.removeAttribute;
    const manifestJobs = new WeakMap();
    const isManifest = element => element.localName === 'link' && element.rel.split(/\s+/).some(value => value.toLowerCase() === 'manifest');
    const manifestRel = value => String(value).split(/\s+/).some(token => token.toLowerCase() === 'manifest');
    const manifest = (element, value) => {
      try {
        if (!isManifest(element)) { manifestJobs.delete(element); return false; }
        if (!element.hasAttribute('crossorigin')) Reflect.apply(nativeAttribute, element, ['crossorigin', 'use-credentials']);
        const explicit = value !== undefined;
        value = explicit ? value : element.getAttribute('href');
        if (!value) { if (explicit) manifestJobs.delete(element); return false; }
        const url = new URL(fix(value), document.baseURI);
        if (url.origin !== location.origin || !url.pathname.startsWith(prefix + '/')) { manifestJobs.delete(element); return false; }
        if (!explicit && url.searchParams.has('__filebox_manifest')) return true;
        if (manifestJobs.get(element)?.url === url.href) return true;
        const job = { url: url.href };
        manifestJobs.set(element, job);
        Reflect.apply(nativeRemoveAttribute, element, ['href']);
        const endpoint = new URL(prefix + '/__filebox_manifest_token', location.origin);
        endpoint.searchParams.set('url', url.href);
        Promise.resolve(window.fetch(endpoint.href, { credentials: 'same-origin', cache: 'no-store' })).then(async response => {
          if (!response?.ok) throw new Error('Manifest authorization failed');
          const result = await response.json();
          const signed = new URL(result.href);
          if (signed.origin !== location.origin || !signed.pathname.startsWith(prefix + '/') || !signed.searchParams.has('__filebox_manifest')) throw new Error('Invalid manifest authorization');
          if (manifestJobs.get(element) === job && isManifest(element)) Reflect.apply(nativeAttribute, element, ['href', signed.href]);
        }).catch(() => {
          if (manifestJobs.get(element) === job) { manifestJobs.delete(element); element.dispatchEvent(new Event('error')); }
        });
        return true;
      } catch (_) {}
      return false;
    };
    // Delegated routers read the link itself, sometimes before a click
    // (preloading). Keep its authored URL visible to the app while the
    // browser uses the forwarded attribute for native navigation.
    const spaLinks = spa && new WeakMap();
    const elementUrl = (element, key, value) => {
      if (!spa || key !== 'href') return fix(value);
      if (element.localName === 'base') return value;
      if (element.localName !== 'a') return fix(value);
      spaLinks.delete(element);
      const raw = String(value);
      if (raw.startsWith('#')) return raw;
      const target = fix(raw);
      if (target !== raw) spaLinks.set(element, { raw, target });
      return target;
    };
    if (spa && window.HTMLAnchorElement) {
      const anchor = HTMLAnchorElement.prototype;
      const get = anchor.getAttribute;
      const authored = element => {
        const link = spaLinks.get(element);
        if (link && Reflect.apply(get, element, ['href']) === link.target) return link.raw;
      };
      patch(anchor, 'getAttribute', original => function (name) {
        if (String(name).toLowerCase() === 'href') {
          const raw = authored(this);
          if (raw !== undefined) return raw;
        }
        return Reflect.apply(original, this, [name]);
      });
      for (const key of ['href', 'pathname']) {
        const descriptor = Object.getOwnPropertyDescriptor(anchor, key);
        if (!descriptor?.get || !descriptor.configurable) continue;
        Object.defineProperty(anchor, key, { ...descriptor, get() {
          const raw = authored(this);
          if (raw !== undefined) return new URL(raw, document.baseURI)[key];
          return Reflect.apply(descriptor.get, this, []);
        } });
      }
      patch(anchor, 'toString', original => function () {
        return authored(this) === undefined ? Reflect.apply(original, this, []) : this.href;
      });
    }
    if (window.Element) patch(Element.prototype, 'setAttribute', original => function (name, value) {
      const lower = String(name).toLowerCase();
      if (lower === 'href' && manifest(this, value)) return;
      const href = lower === 'rel' && this.localName === 'link' && manifestRel(value) ? this.getAttribute('href') : null;
      if (href) Reflect.apply(nativeRemoveAttribute, this, ['href']);
      try { if (attributes.has(lower) && supported(this)) value = elementUrl(this, lower, value); } catch (_) {}
      const result = Reflect.apply(original, this, [name, value]);
      if (this.localName === 'link') manifest(this, href || undefined);
      return result;
    });
    try {
      const prototype = window.HTMLLinkElement.prototype;
      const descriptor = Object.getOwnPropertyDescriptor(prototype, 'rel');
      Object.defineProperty(prototype, 'rel', { ...descriptor, set(value) {
        const href = manifestRel(value) ? this.getAttribute('href') : null;
        if (href) Reflect.apply(nativeRemoveAttribute, this, ['href']);
        Reflect.apply(descriptor.set, this, [value]);
        manifest(this, href || undefined);
      } });
    } catch (_) {}
    if (window.Element) patch(Element.prototype, 'removeAttribute', original => function (name) {
      if (String(name).toLowerCase() === 'href') {
        manifestJobs.delete(this);
        spaLinks?.delete(this);
      }
      return Reflect.apply(original, this, [name]);
    });
    for (const prototype of prototypes) {
      for (const key of ['src', 'href', 'action', 'formAction', 'poster']) {
        try {
          let owner = prototype;
          let descriptor;
          while (owner && !(descriptor = Object.getOwnPropertyDescriptor(owner, key))) owner = Object.getPrototypeOf(owner);
          if (!descriptor?.set) continue;
          Object.defineProperty(prototype, key, { ...descriptor, set(value) {
            if (key === 'href' && manifest(this, value)) return;
            try { value = elementUrl(this, key, value); } catch (_) {}
            return Reflect.apply(descriptor.set, this, [value]);
          } });
        } catch (_) {}
      }
    }
    let homeLink = null;
    const fixAttribute = (element, name) => {
      try {
        if (!element?.hasAttribute(name)) return;
        const value = element.getAttribute(name);
        // Let the patched setter see the original href, just as for dynamic links.
        element.setAttribute(name, spa && element.localName === 'a' ? value : fix(value));
      } catch (_) {}
    };
    document.addEventListener?.('click', event => {
      try {
        const anchor = event.composedPath().find(node => node?.localName === 'a') || event.target?.closest?.('a');
        if (anchor && anchor !== homeLink) fixAttribute(anchor, 'href');
      } catch (_) {}
    }, true);
    const fixForm = (form, submitter) => {
      try {
        if (!form.hasAttribute('action')) form.action = fix(location.href);
        else fixAttribute(form, 'action');
        for (const button of form.querySelectorAll('[formaction]')) fixAttribute(button, 'formaction');
        fixAttribute(submitter, 'formaction');
      } catch (_) {}
    };
    document.addEventListener?.('submit', event => fixForm(event.target, event.submitter), true);
    if (window.HTMLFormElement) {
      for (const key of ['submit', 'requestSubmit']) patch(HTMLFormElement.prototype, key, original => function (...args) {
        fixForm(this, args[0]);
        return Reflect.apply(original, this, args);
      });
    }
    const scan = node => {
      try {
        if (!node || (node.nodeType !== 1 && node.nodeType !== 11 && node.nodeType !== 9)) return;
        if (node.localName === 'link') { manifest(node); return; }
        if (!node.firstElementChild) return;
        const links = node.getElementsByTagName ? node.getElementsByTagName('link') : node.querySelectorAll?.('link[rel]');
        if (links) for (let i = 0; i < links.length; i++) manifest(links[i]);
      } catch (_) {}
    };
    for (const prototype of [window.Node?.prototype, window.Element?.prototype, window.Document?.prototype, window.DocumentFragment?.prototype].filter(Boolean)) {
      for (const key of ['appendChild', 'insertBefore', 'replaceChild', 'append', 'prepend', 'replaceChildren', 'insertAdjacentElement']) {
        if (Object.prototype.hasOwnProperty.call(prototype, key)) patch(prototype, key, original => function (...args) {
          for (const node of args) if (node && typeof node === 'object') scan(node);
          return Reflect.apply(original, this, args);
        });
      }
    }
    scan(document);
    if (window.MutationObserver) new MutationObserver(records => {
      for (const record of records) {
        if (record.type === 'attributes') {
          if (record.target?.localName === 'link') manifest(record.target);
        } else {
          for (const node of record.addedNodes || []) scan(node);
        }
      }
    }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['rel', 'crossorigin', 'href'] });
    try {
      let prototype = document;
      let descriptor;
      while (prototype && !(descriptor = Object.getOwnPropertyDescriptor(prototype, 'cookie'))) prototype = Object.getPrototypeOf(prototype);
      if (descriptor?.get && descriptor?.set) {
        const secure = location.protocol === 'https:';
        Object.defineProperty(document, 'cookie', { configurable: true, get() {
          return Reflect.apply(descriptor.get, spa ? window.parent.document : this, []).split(';').map(part => {
            const separator = part.indexOf('=');
            if (separator < 0) return part;
            let name = part.slice(0, separator).trim();
            if (name.startsWith('__Secure-fbh-')) name = '__Host-' + name.slice(13);
            else if (name.startsWith('fbs-fbh-')) name = '__Host-' + name.slice(8);
            else if (name.startsWith('fbs-')) name = '__Secure-' + name.slice(4);
            return name + part.slice(separator);
          }).join('; ');
        }, set(value) {
          try {
            const parts = String(value).split(';');
            const separator = parts[0].indexOf('=');
            if (separator >= 0) {
              let name = parts[0].slice(0, separator).trim();
              if (name.startsWith('__Host-')) name = '__Secure-fbh-' + name.slice(7);
              if (!secure && name.startsWith('__Secure-')) name = 'fbs-' + name.slice(9);
              parts[0] = name + parts[0].slice(separator);
            }
            let path = false;
            const result = [parts[0]];
            for (let part of parts.slice(1)) {
              const separator = part.indexOf('=');
              const key = (separator < 0 ? part : part.slice(0, separator)).trim().toLowerCase();
              const value = separator < 0 ? '' : part.slice(separator + 1).trim();
              if (key === 'domain' || (!secure && key === 'secure')) continue;
              if (key === 'path') {
                if (path) continue;
                path = true;
                part = 'Path=' + (value === prefix || value.startsWith(prefix + '/') ? value : prefix + '/' + value.replace(/^\/+/, ''));
              } else if (!secure && key === 'samesite' && value.toLowerCase() === 'none') part = 'SameSite=Lax';
              result.push(part);
            }
            if (!path) result.push('Path=' + prefix + '/');
            value = result.join('; ');
          } catch (_) {}
          return Reflect.apply(descriptor.set, this, [value]);
        } });
      }
    } catch (_) {}
    const mountBackButton = () => {
      try {
        if (window !== window.top && !spa) return;
        if (!document.createElement || !document.documentElement) return;
        if (document.documentElement.querySelector?.('filebox-fwd-back')) return;
        const STORE_KEY = '__filebox_fwd_back_pos';
        const PAD_Y = 16;
        const DRAG_SQ = 36;
        const IDLE_MS = 2400;
        let state = { side: 'right', ratio: 0.68 };
        try {
          const saved = JSON.parse(window.localStorage?.getItem(STORE_KEY) || 'null');
          if (saved && (saved.side === 'left' || saved.side === 'right') && Number.isFinite(saved.ratio)) {
            state = { side: saved.side, ratio: Math.max(0, Math.min(1, saved.ratio)) };
          }
        } catch (_) {}
        const host = document.createElement('filebox-fwd-back');
        if (nativeAttribute) Reflect.apply(nativeAttribute, host, ['data-filebox-back', '']);
        Object.assign(host.style, {
          all: 'initial', position: 'fixed', top: '0', left: '0', zIndex: '2147483647',
          pointerEvents: 'none', margin: '0', padding: '0', willChange: 'transform',
        });
        const root = host.attachShadow ? host.attachShadow({ mode: 'closed' }) : host;
        const homeUrl = location.origin && location.origin !== 'null' ? location.origin + '/' : '/';
        const navLink = document.createElement('a');
        if (nativeAttribute) {
          Reflect.apply(nativeAttribute, navLink, ['href', homeUrl]);
          Reflect.apply(nativeAttribute, navLink, ['rel', 'noreferrer']);
          Reflect.apply(nativeAttribute, navLink, ['referrerpolicy', 'no-referrer']);
        }
        if (spa) navLink.target = '_top';
        navLink.style.display = 'none';
        homeLink = navLink;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.setAttribute('aria-label', 'Back to filebox');
        btn.title = 'Back to filebox (drag to dock)';
        Object.assign(btn.style, {
          all: 'unset', boxSizing: 'border-box', display: 'inline-flex', alignItems: 'center',
          gap: '4px', height: '26px', pointerEvents: 'auto', cursor: 'pointer',
          fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
          fontSize: '11.5px', fontWeight: '500', lineHeight: '1', letterSpacing: '-0.01em',
          whiteSpace: 'nowrap', userSelect: 'none', webkitUserSelect: 'none',
          touchAction: 'none', webkitTapHighlightColor: 'transparent',
          borderStyle: 'solid', borderWidth: '1px', backdropFilter: 'blur(8px)',
          webkitBackdropFilter: 'blur(8px)', opacity: '0.94',
          transition: 'opacity 240ms ease, background 150ms ease, border-radius 180ms ease, box-shadow 180ms ease',
        });
        const svgNS = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(svgNS, 'svg');
        svg.setAttribute('width', '12');
        svg.setAttribute('height', '12');
        svg.setAttribute('viewBox', '0 0 16 16');
        svg.setAttribute('fill', 'none');
        svg.setAttribute('stroke', 'currentColor');
        svg.setAttribute('stroke-width', '1.8');
        svg.setAttribute('stroke-linecap', 'round');
        svg.setAttribute('stroke-linejoin', 'round');
        svg.setAttribute('aria-hidden', 'true');
        svg.style.flexShrink = '0';
        const path = document.createElementNS(svgNS, 'path');
        path.setAttribute('d', 'M10.25 3.5L5.75 8l4.5 4.5');
        svg.appendChild(path);
        const label = document.createElement('span');
        label.textContent = 'Back';
        btn.appendChild(svg);
        btn.appendChild(label);
        root.appendChild(btn);
        root.appendChild(navLink);
        const insetProbe = document.createElement('div');
        Object.assign(insetProbe.style, {
          position: 'fixed', top: '0', left: '0', width: '0', height: '0',
          visibility: 'hidden', pointerEvents: 'none',
          paddingTop: 'env(safe-area-inset-top, 0px)',
          paddingBottom: 'env(safe-area-inset-bottom, 0px)',
        });
        root.appendChild(insetProbe);
        const darkQuery = window.matchMedia?.('(prefers-color-scheme: dark)');
        const applyTheme = (floating = false) => {
          const dark = !!darkQuery?.matches;
          btn.style.background = dark ? 'rgba(15,23,42,0.84)' : 'rgba(255,255,255,0.88)';
          btn.style.color = dark ? '#f8fafc' : '#0f172a';
          btn.style.borderColor = dark ? 'rgba(248,250,252,0.18)' : 'rgba(15,23,42,0.14)';
          btn.style.boxShadow = floating
            ? (dark ? '0 6px 18px rgba(0,0,0,0.45)' : '0 6px 16px rgba(15,23,42,0.18)')
            : (dark ? '0 2px 10px rgba(0,0,0,0.34)' : '0 2px 8px rgba(15,23,42,0.11)');
        };
        const applyDockStyle = (floating = false) => {
          applyTheme(floating);
          if (floating) {
            btn.style.borderRadius = '9999px';
            btn.style.borderLeftWidth = '1px';
            btn.style.borderRightWidth = '1px';
            btn.style.padding = '0 10px';
            btn.style.cursor = 'grabbing';
          } else if (state.side === 'left') {
            btn.style.borderRadius = '0 13px 13px 0';
            btn.style.borderLeftWidth = '0';
            btn.style.borderRightWidth = '1px';
            btn.style.padding = '0 9px 0 calc(8px + env(safe-area-inset-left, 0px))';
            btn.style.cursor = 'pointer';
          } else {
            btn.style.borderRadius = '13px 0 0 13px';
            btn.style.borderLeftWidth = '1px';
            btn.style.borderRightWidth = '0';
            btn.style.padding = '0 calc(8px + env(safe-area-inset-right, 0px)) 0 9px';
            btn.style.cursor = 'pointer';
          }
        };
        const metrics = () => {
          const vv = window.visualViewport;
          const cw = document.documentElement.clientWidth || 0;
          const ch = document.documentElement.clientHeight || 0;
          const vw = vv?.width ? (cw > 0 ? Math.min(cw, vv.width) : vv.width) : (cw > 0 ? cw : (window.innerWidth || 320));
          const vh = vv?.height || (ch > 0 ? ch : (window.innerHeight || 480));
          const ox = vv?.offsetLeft || 0;
          const oy = vv?.offsetTop || 0;
          const rect = btn.getBoundingClientRect?.();
          const w = rect?.width > 0 ? rect.width : 60;
          const h = rect?.height > 0 ? rect.height : 26;
          let padTop = PAD_Y;
          let padBottom = PAD_Y;
          try {
            const cs = window.getComputedStyle?.(insetProbe);
            const safeTop = parseFloat(cs?.paddingTop || '0') || 0;
            const safeBottom = parseFloat(cs?.paddingBottom || '0') || 0;
            if (safeTop > 0) padTop = Math.max(PAD_Y, Math.ceil(safeTop) + 8);
            if (safeBottom > 0) padBottom = Math.max(PAD_Y, Math.ceil(safeBottom) + 8);
          } catch (_) {}
          return { vw, vh, ox, oy, w, h, padTop, padBottom };
        };
        let curX = 0;
        let curY = 0;
        const moveTo = (x, y, animate) => {
          curX = Math.round(x);
          curY = Math.round(y);
          host.style.transition = animate ? 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)' : 'none';
          host.style.transform = `translate3d(${curX}px, ${curY}px, 0)`;
        };
        const place = animate => {
          const { vw, vh, ox, oy, w, h, padTop, padBottom } = metrics();
          const usableH = Math.max(0, vh - h - padTop - padBottom);
          const x = state.side === 'left' ? ox : ox + Math.max(0, vw - w);
          const y = oy + padTop + state.ratio * usableH;
          moveTo(x, y, animate);
        };
        let idleTimer = null;
        let hovered = false;
        let focused = false;
        let dragging = false;
        const wake = () => {
          if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
          btn.style.opacity = dragging ? '0.98' : '0.96';
        };
        const scheduleIdle = () => {
          if (idleTimer) clearTimeout(idleTimer);
          if (hovered || focused || dragging) return;
          idleTimer = setTimeout(() => {
            idleTimer = null;
            if (!hovered && !focused && !dragging) btn.style.opacity = '0.42';
          }, IDLE_MS);
        };
        let pointerId = null;
        let startX = 0;
        let startY = 0;
        let origX = 0;
        let origY = 0;
        let moved = false;
        let suppressClick = false;
        const onPointerMove = event => {
          if (!dragging || event.pointerId !== pointerId) return;
          const dx = event.clientX - startX;
          const dy = event.clientY - startY;
          if (!moved && dx * dx + dy * dy > DRAG_SQ) {
            moved = true;
            applyDockStyle(true);
            wake();
            try { btn.setPointerCapture?.(event.pointerId); } catch (_) {}
          }
          if (!moved) return;
          event.preventDefault();
          event.stopPropagation();
          const { vw, vh, ox, oy, w, h, padTop, padBottom } = metrics();
          const nextX = Math.max(ox, Math.min(ox + Math.max(0, vw - w), origX + dx));
          const nextY = Math.max(oy + padTop, Math.min(oy + Math.max(padTop, vh - h - padBottom), origY + dy));
          moveTo(nextX, nextY, false);
        };
        const releaseDragListeners = () => {
          window.removeEventListener('pointermove', onPointerMove, true);
          window.removeEventListener('pointerup', finishDrag, true);
          window.removeEventListener('pointercancel', finishDrag, true);
          try { if (pointerId !== null && btn.hasPointerCapture?.(pointerId)) btn.releasePointerCapture(pointerId); } catch (_) {}
          pointerId = null;
        };
        const cancelDrag = () => {
          if (!dragging) return;
          dragging = false;
          const wasMoved = moved;
          moved = false;
          releaseDragListeners();
          if (wasMoved) {
            applyDockStyle(false);
            place(true);
          }
          scheduleIdle();
        };
        const finishDrag = event => {
          if (!dragging || event.pointerId !== pointerId) return;
          dragging = false;
          releaseDragListeners();
          if (moved) {
            event.stopPropagation();
            suppressClick = true;
            setTimeout(() => { suppressClick = false; }, 0);
            const { vw, vh, ox, oy, w, h, padTop, padBottom } = metrics();
            const usableH = Math.max(0, vh - h - padTop - padBottom);
            state = {
              side: curX + w / 2 < ox + vw / 2 ? 'left' : 'right',
              ratio: usableH > 0 ? Math.max(0, Math.min(1, (curY - oy - padTop) / usableH)) : state.ratio,
            };
            try { window.localStorage?.setItem(STORE_KEY, JSON.stringify(state)); } catch (_) {}
            applyDockStyle(false);
            place(true);
          }
          scheduleIdle();
        };
        btn.addEventListener('pointerdown', event => {
          if (event.button && event.button !== 0) return;
          event.stopPropagation();
          dragging = true;
          moved = false;
          pointerId = event.pointerId;
          startX = event.clientX;
          startY = event.clientY;
          origX = curX;
          origY = curY;
          wake();
          window.addEventListener('pointermove', onPointerMove, { capture: true, passive: false });
          window.addEventListener('pointerup', finishDrag, true);
          window.addEventListener('pointercancel', finishDrag, true);
        });
        btn.addEventListener('pointerenter', () => { hovered = true; wake(); });
        btn.addEventListener('pointerleave', () => { hovered = false; scheduleIdle(); });
        btn.addEventListener('focus', () => { focused = true; wake(); });
        btn.addEventListener('blur', () => { focused = false; scheduleIdle(); });
        btn.addEventListener('click', event => {
          event.stopPropagation();
          if (suppressClick) { suppressClick = false; event.preventDefault(); return; }
          if (nativeAttribute) Reflect.apply(nativeAttribute, navLink, ['href', homeUrl]);
          navLink.click();
        });
        darkQuery?.addEventListener?.('change', () => applyDockStyle(dragging && moved));
        const reposition = () => { if (!dragging) place(false); };
        window.addEventListener?.('resize', reposition);
        window.addEventListener?.('orientationchange', () => {
          window.requestAnimationFrame ? window.requestAnimationFrame(reposition) : reposition();
        });
        window.addEventListener?.('blur', cancelDrag);
        document.addEventListener?.('visibilitychange', () => {
          if (document.visibilityState === 'hidden') cancelDrag();
        });
        window.visualViewport?.addEventListener?.('resize', reposition);
        window.visualViewport?.addEventListener?.('scroll', reposition);
        window.addEventListener?.('beforeprint', () => { host.style.display = 'none'; });
        window.addEventListener?.('afterprint', () => { host.style.display = ''; });
        applyDockStyle(false);
        document.documentElement.appendChild(host);
        if (window.MutationObserver) {
          let healing = false;
          new MutationObserver(() => {
            if (healing || host.isConnected || !document.documentElement) return;
            healing = true;
            try {
              document.documentElement.appendChild(host);
              if (!dragging) place(false);
            } catch (_) {}
            healing = false;
          }).observe(document.documentElement, { childList: true });
        }
        place(false);
        window.requestAnimationFrame?.(() => { if (!dragging) place(false); });
        scheduleIdle();
      } catch (_) {}
    };
    if (document.readyState === 'loading') document.addEventListener?.('DOMContentLoaded', mountBackButton, { once: true });
    else mountBackButton();
  } catch (_) {}
})();
