(() => {
  // Keep the address bar on the authenticated forward. Only the child
  // document adopts the app's root path, before any application code runs.
  const mount = location.pathname.match(/^\/_fwd\/[^/]+\/\d+(?=\/__filebox_spa\/)/)?.[0];
  if (!mount) return;
  const frame = document.querySelector('iframe');
  const fallback = document.querySelector('a');
  const root = mount + '/__filebox_spa';
  const initial = location.pathname.slice(root.length);
  const target = mount + '/' + location.search + location.hash;
  fallback.href = target;
  let connected = false;
  let activeDocument;
  window.__fileboxSpa = (child, prefix) => {
    if (child !== frame.contentWindow || prefix !== mount || child.location.origin !== location.origin) return;
    const path = !connected && child.location.pathname === mount + '/'
      ? initial : child.location.pathname.slice(mount.length);
    const sync = () => {
      if (child !== frame.contentWindow || child.location.origin !== location.origin) return;
      connected = true;
      activeDocument = child.document;
      const next = root + child.location.pathname + child.location.search + child.location.hash;
      if (next !== location.pathname + location.search + location.hash) history.replaceState(null, '', next);
    };
    return { path, sync };
  };
  frame.addEventListener('load', () => {
    const doc = frame.contentDocument;
    frame.hidden = !doc || doc !== activeDocument;
    fallback.hidden = !frame.hidden;
    if (frame.hidden) return;
    try {
      const update = () => { document.title = doc.title || 'Filebox'; };
      update();
      if (doc.head) new MutationObserver(update).observe(doc.head, { subtree: true, childList: true, characterData: true });
    } catch (_) {}
  });
  frame.src = target;
})();
