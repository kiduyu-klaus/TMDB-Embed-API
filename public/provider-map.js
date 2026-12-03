// Provider Map panel (admin -> Provider Map).
//
// This file is deliberately self-contained: it does not depend on
// public/index.js. A stale/cached index.js (browser or CDN) used to leave the
// panel completely blank, because the old index.js had no Provider Map code
// and the panel was only ever populated from index.js.
//
// Rules of this file:
//   * It loads itself whenever the panel becomes visible (MutationObserver),
//     so it works even if index.js is an older build.
//   * Every failure is rendered inside the panel. It never fails silently.
//   * Rows are built with DOM APIs (not innerHTML) so provider names cannot
//     inject markup.
(function () {
  'use strict';

  var TOKENS = ['Movies', 'Tv', 'movies_tv', 'Anime'];

  // BASE = the path the app is mounted under, e.g. "/kiduyuTv_providers".
  // Derived from this script's own URL, which always sits next to the page
  // that loaded it, so it is correct under any mount path or page name.
  var BASE = (function () {
    try {
      var src = document.currentScript && document.currentScript.src;
      if (src) {
        var url = new URL(src, window.location.href);
        var dir = url.pathname.replace(/[^/]*$/, '').replace(/\/+$/, '');
        return dir;
      }
    } catch (e) { /* fall through to the pathname heuristic */ }
    return window.location.pathname
      .replace(/\/+$/, '')
      .replace(/\/[^/]*\.[^/]*$/, '')
      .replace(/\/[^/]*$/, function (m) { return m && m.indexOf('.') === -1 ? '' : m; });
  })();

  function U(p) { return BASE + p; }

  var defaults = {};
  var loaded = false;
  var loading = false;

  function el(id) { return document.getElementById(id); }

  function setStatus(message, isError) {
    var node = el('providerMapStatus');
    if (!node) return;
    node.textContent = message || '';
    node.style.color = isError ? 'var(--danger)' : '';
  }

  function clearNode(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  }

  function renderError(message, retry) {
    var list = el('providerMapList');
    if (!list) return;
    clearNode(list);
    var box = document.createElement('div');
    box.className = 'pmap-error';
    var text = document.createElement('span');
    text.textContent = message;
    box.appendChild(text);
    if (retry) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-outline-primary pmap-retry';
      btn.textContent = 'Retry';
      btn.addEventListener('click', function () { load(); });
      box.appendChild(btn);
    }
    list.appendChild(box);
  }

  function renderSummary(map) {
    var summary = el('providerMapSummary');
    if (!summary) return;
    var names = Object.keys(map || {}).sort();
    var counts = {};
    names.forEach(function (name) {
      var key = (map[name] || []).join(' + ') || '(none)';
      counts[key] = (counts[key] || 0) + 1;
    });
    var parts = Object.keys(counts).map(function (k) { return k + ': ' + counts[k]; });
    summary.textContent = names.length + ' providers · ' + parts.join(' · ');
  }

  function buildRow(name, categories) {
    var selected = {};
    (categories || []).forEach(function (c) { selected[c] = true; });

    var row = document.createElement('div');
    row.className = 'pmap-row';
    row.setAttribute('data-provider', name);

    var label = document.createElement('span');
    label.className = 'pmap-name';
    label.textContent = name;
    row.appendChild(label);

    var tokens = document.createElement('div');
    tokens.className = 'pmap-tokens';
    TOKENS.forEach(function (token) {
      var wrap = document.createElement('label');
      wrap.className = 'pmap-check';
      var box = document.createElement('input');
      box.type = 'checkbox';
      box.setAttribute('data-token', token);
      box.checked = !!selected[token];
      var text = document.createElement('span');
      text.textContent = token;
      wrap.appendChild(box);
      wrap.appendChild(text);
      tokens.appendChild(wrap);
    });
    row.appendChild(tokens);
    return row;
  }

  function render(map, fallbackDefaults) {
    var list = el('providerMapList');
    if (!list) return;
    if (fallbackDefaults) defaults = fallbackDefaults;
    clearNode(list);
    var names = Object.keys(map || {}).sort();
    names.forEach(function (name) {
      list.appendChild(buildRow(name, map[name]));
    });
    renderSummary(map);
  }

  function collect() {
    var map = {};
    var list = el('providerMapList');
    if (!list) return map;
    Array.prototype.forEach.call(list.querySelectorAll('.pmap-row[data-provider]'), function (row) {
      var tokens = [];
      Array.prototype.forEach.call(row.querySelectorAll('input[type="checkbox"]'), function (cb) {
        if (cb.checked) tokens.push(cb.dataset.token);
      });
      map[row.dataset.provider] = tokens;
    });
    return map;
  }

  // Movies / Tv / movies_tv are mutually exclusive; Anime combines freely.
  function bindListeners() {
    var list = el('providerMapList');
    if (!list || list.dataset.bound === '1') return;
    list.dataset.bound = '1';
    list.addEventListener('change', function (ev) {
      var cb = ev.target;
      if (!cb || cb.type !== 'checkbox' || !cb.checked) return;
      if (cb.dataset.token === 'Anime') return;
      var row = cb.closest ? cb.closest('.pmap-row') : null;
      if (!row) return;
      Array.prototype.forEach.call(row.querySelectorAll('input[type="checkbox"]'), function (other) {
        if (other === cb || other.dataset.token === 'Anime') return;
        other.checked = false;
      });
    });
  }

  function load() {
    if (loading) return Promise.resolve();
    loading = true;
    var list = el('providerMapList');
    if (list) {
      clearNode(list);
      var loadingRow = document.createElement('div');
      loadingRow.className = 'pmap-row';
      loadingRow.textContent = 'Loading…';
      list.appendChild(loadingRow);
    }
    return fetch(U('/api/provider-map'), { cache: 'no-store' })
      .then(function (r) {
        if (r.status === 401) throw new Error('Session expired - reload the page and sign in again.');
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(function (js) {
        if (!js || js.success !== true) throw new Error((js && js.error) || 'Load failed');
        render(js.map, js.defaults);
        bindListeners();
        setStatus('');
        loaded = true;
      })
      .catch(function (e) {
        loaded = false;
        renderError('Failed to load the provider map: ' + (e && e.message ? e.message : e), true);
        setStatus(e && e.message ? e.message : 'Load failed', true);
      })
      .finally(function () { loading = false; });
  }

  function save() {
    var btn = el('providerMapSaveBtn');
    if (btn) btn.disabled = true;
    setStatus('Saving…');
    var map = collect();
    var missing = Object.keys(map).filter(function (name) { return !map[name].length; });
    if (missing.length) {
      setStatus(missing.length + ' provider(s) have no category selected', true);
      if (btn) btn.disabled = false;
      return Promise.resolve();
    }
    return fetch(U('/api/provider-map'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ map: map })
    })
      .then(function (r) { return r.json().then(function (js) { return { ok: r.ok, body: js }; }); })
      .then(function (res) {
        if (!res.ok || !res.body || res.body.success !== true) {
          throw new Error((res.body && res.body.error) || 'Save failed');
        }
        render(res.body.map, defaults);
        setStatus('Provider map saved');
        return res.body;
      })
      .catch(function (e) {
        setStatus(e && e.message ? e.message : 'Save failed', true);
      })
      .finally(function () { if (btn) btn.disabled = false; });
  }

  function reset() {
    if (!defaults || !Object.keys(defaults).length) {
      setStatus('Defaults not loaded yet', true);
      return;
    }
    render(defaults, defaults);
    setStatus('Defaults loaded - click Save to apply');
  }

  // Public hook, used by index.js after a config save.
  window.__providerMap = {
    load: load,
    save: save,
    reset: reset,
    get base() { return BASE; },
    get isLoaded() { return loaded; }
  };

  function wire() {
    var refresh = el('providerMapRefreshBtn');
    if (refresh) refresh.addEventListener('click', function () { load(); });
    var resetBtn = el('providerMapResetBtn');
    if (resetBtn) resetBtn.addEventListener('click', reset);
    var saveBtn = el('providerMapSaveBtn');
    if (saveBtn) saveBtn.addEventListener('click', save);

    var panel = el('panel-provider-map');
    if (!panel) return;

    // Populate as soon as the panel is visible. This does not depend on
    // index.js, so an older cached index.js cannot leave the panel empty.
    var observer = new MutationObserver(function () {
      if (panel.classList.contains('active') && !loaded && !loading) load();
    });
    observer.observe(panel, { attributes: true, attributeFilter: ['class'] });

    if (panel.classList.contains('active')) load();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', wire);
  } else {
    wire();
  }
})();
