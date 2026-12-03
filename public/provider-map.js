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
    clearNode(node);
    node.textContent = message || '';
    node.classList.toggle('pmap-status--error', !!isError);
    node.classList.toggle('pmap-status--success', !isError && !!message);
    if (message) {
      node.prepend(statusIcon(isError ? 'bi-exclamation-circle' : 'bi-check-circle'));
    }
  }

  function statusIcon(iconClass) {
    var icon = document.createElement('i');
    icon.className = 'bi ' + iconClass;
    icon.setAttribute('aria-hidden', 'true');
    return icon;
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
    var icon = statusIcon('bi-exclamation-triangle');
    icon.className += ' pmap-error__icon';
    box.appendChild(icon);
    var text = document.createElement('span');
    text.textContent = message;
    box.appendChild(text);
    if (retry) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-outline-primary pmap-action pmap-retry';
      btn.appendChild(statusIcon('bi-arrow-clockwise'));
      var label = document.createElement('span');
      label.textContent = 'Retry';
      btn.appendChild(label);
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
    clearNode(summary);
    var providerStat = document.createElement('span');
    providerStat.className = 'pmap-summary__stat';
    providerStat.appendChild(statusIcon('bi-collection'));
    providerStat.appendChild(document.createTextNode(names.length + ' providers'));
    summary.appendChild(providerStat);
    Object.keys(counts).forEach(function (key) {
      var stat = document.createElement('span');
      stat.className = 'pmap-summary__stat';
      stat.appendChild(statusIcon(key === 'Anime' ? 'bi-stars' : 'bi-tags'));
      stat.appendChild(document.createTextNode(key + ': ' + counts[key]));
      summary.appendChild(stat);
    });
  }

  function buildRow(name, categories) {
    var selected = {};
    (categories || []).forEach(function (c) { selected[c] = true; });

    var row = document.createElement('div');
    row.className = 'pmap-row';
    row.setAttribute('data-provider', name);

    var identity = document.createElement('div');
    identity.className = 'pmap-provider';
    var avatar = document.createElement('span');
    avatar.className = 'pmap-provider__avatar';
    avatar.setAttribute('aria-hidden', 'true');
    avatar.textContent = name.replace(/[^a-z0-9]/gi, '').slice(0, 2).toUpperCase() || 'P';
    var label = document.createElement('div');
    label.className = 'pmap-provider__copy';
    var title = document.createElement('span');
    title.className = 'pmap-name';
    title.textContent = name;
    var subtitle = document.createElement('span');
    subtitle.className = 'pmap-provider__selected';
    var selectedCount = (categories || []).length;
    subtitle.textContent = selectedCount + ' category' + (selectedCount === 1 ? '' : 'ies');
    label.appendChild(title);
    label.appendChild(subtitle);
    identity.appendChild(avatar);
    identity.appendChild(label);
    row.appendChild(identity);

    var tokens = document.createElement('div');
    tokens.className = 'pmap-tokens';
    TOKENS.forEach(function (token) {
      var wrap = document.createElement('label');
      wrap.className = 'pmap-check';
      wrap.setAttribute('data-token', token);
      var box = document.createElement('input');
      box.type = 'checkbox';
      box.setAttribute('data-token', token);
      box.checked = !!selected[token];
      var icon = statusIcon(
        token === 'Movies' ? 'bi-camera-reels' :
        token === 'Tv' ? 'bi-tv' :
        token === 'movies_tv' ? 'bi-collection-play' : 'bi-stars'
      );
      icon.className += ' pmap-check__icon';
      var textWrap = document.createElement('span');
      textWrap.className = 'pmap-check__copy';
      var text = document.createElement('span');
      text.className = 'pmap-check__label';
      text.textContent = token;
      textWrap.appendChild(text);
      wrap.appendChild(box);
      wrap.appendChild(icon);
      wrap.appendChild(textWrap);
      wrap.classList.toggle('pmap-check--active', box.checked);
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
      var row = buildRow(name, map[name]);
      row.classList.toggle('pmap-row--configured', (map[name] || []).length > 0);
      list.appendChild(row);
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
      if (!cb || cb.type !== 'checkbox') return;
      var row = cb.closest ? cb.closest('.pmap-row') : null;
      if (!row) return;
      if (cb.checked && cb.dataset.token !== 'Anime') {
        Array.prototype.forEach.call(row.querySelectorAll('input[type="checkbox"]'), function (other) {
          if (other === cb || other.dataset.token === 'Anime') return;
          other.checked = false;
          var otherWrap = other.closest ? other.closest('.pmap-check') : null;
          if (otherWrap) otherWrap.classList.remove('pmap-check--active');
        });
      }
      var wrap = cb.closest ? cb.closest('.pmap-check') : null;
      if (wrap) wrap.classList.toggle('pmap-check--active', cb.checked);
      var count = row.querySelectorAll('input[type="checkbox"]:checked').length;
      var subtitle = row.querySelector('.pmap-provider__selected');
      if (subtitle) subtitle.textContent = count + ' category' + (count === 1 ? '' : 'ies');
      row.classList.toggle('pmap-row--configured', count > 0);
    });
  }

  function bindSearch() {
    var search = el('providerMapSearch');
    if (!search || search.dataset.bound === '1') return;
    search.dataset.bound = '1';
    search.addEventListener('input', function () {
      var query = search.value.trim().toLowerCase();
      var list = el('providerMapList');
      if (!list) return;
      var visible = 0;
      Array.prototype.forEach.call(list.querySelectorAll('.pmap-row[data-provider]'), function (row) {
        var match = row.dataset.provider.toLowerCase().includes(query);
        row.hidden = !match;
        if (match) visible++;
      });
      var summary = el('providerMapSummary');
      if (summary) summary.classList.toggle('pmap-summary--filtered', !!query);
      var countNode = summary && summary.querySelector('.pmap-summary__stat');
      if (countNode && countNode.__providerCount === undefined) {
        countNode.__providerCount = countNode.textContent;
      }
      if (countNode) {
        countNode.textContent = query
          ? visible + ' of ' + (countNode.__providerCount || '').replace(/ providers$/, '') + ' providers'
          : countNode.__providerCount || countNode.textContent;
      }
    });
  }

  function load() {
    if (loading) return Promise.resolve();
    loading = true;
    var list = el('providerMapList');
    if (list) {
      clearNode(list);
      for (var i = 0; i < 6; i++) {
        var skeleton = document.createElement('div');
        skeleton.className = 'pmap-row pmap-row--loading';
        var avatar = document.createElement('span');
        avatar.className = 'pmap-skeleton pmap-skeleton--avatar';
        var copy = document.createElement('span');
        copy.className = 'pmap-skeleton pmap-skeleton--copy';
        var chips = document.createElement('span');
        chips.className = 'pmap-skeleton pmap-skeleton--chips';
        skeleton.appendChild(avatar);
        skeleton.appendChild(copy);
        skeleton.appendChild(chips);
        list.appendChild(skeleton);
      }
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
    bindSearch();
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
