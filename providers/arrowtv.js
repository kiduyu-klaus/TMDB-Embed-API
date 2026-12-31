/**
 * arrowtv provider — renamed from hdghartv; scrape logic replaced with the new
 * arrowtv.js (Nuvio Cinezo scraper). Keeps the [HDGharTV] logging layer.
 */

const diagnostics = require('../utils/providerTrace').createProviderTrace('ArrowTV');
// Route the inlined scraper's fetch calls through providerTrace so request logs are kept.
const fetch = (url, options) => diagnostics.fetch(url, options);

// ArrowTV (arrowtv.net) Nuvio local scraper.
// arrowtv.net only wraps the Cinezo player (player.cinezo.live), which resolves streams from three public backends
// by TMDB id. This plugin asks those backends directly with the headers the player sends (see README).
// ES5 promise chains, no Buffer/TextEncoder/crypto/setTimeout. Never throws, never rejects.

var LOG = '[ArrowTV]';
// Same UA Nuvio sends by default; the longer "(KHTML, like Gecko) Chrome/131.0.0.0 Safari" form gets a 403 from flikhub and yenime.
var UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';
var PLAYER = 'https://player.cinezo.live';
var HEADERS = { 'User-Agent': UA, 'Referer': PLAYER + '/', 'Origin': PLAYER, 'Accept': '*/*' };
var CACHE_MS = 5 * 60 * 1000;
// Return ready sources quickly instead of waiting on one stalled backend.
var SOURCE_DEADLINE_MS = 5200;
var cache = {};

function log() {
  try { console.log.apply(console, [LOG].concat([].slice.call(arguments))); } catch (e) {}
}

function settings() {
  var s = (typeof SCRAPER_SETTINGS !== 'undefined' && SCRAPER_SETTINGS) || {};
  return {
    dash: s.dash === true || s.dash === 'true',
    subs: s.subs !== false && s.subs !== 'false'
  };
}

function onSettings() {
  return [
    { type: 'header', label: 'ArrowTV' },
    { type: 'info', label: 'Streams come from the Cinezo player that arrowtv.net embeds. No cookie or login needed.' },
    { type: 'toggle', key: 'dash', label: 'Include Zendaya (HEVC DASH, up to 1080p, slow and sometimes 502)', defaultValue: false },
    { type: 'toggle', key: 'subs', label: 'Attach English subtitles', defaultValue: true }
  ];
}

function getJson(url) {
  return fetch(url, { headers: HEADERS }).then(function (r) {
    if (!r || !r.ok) return null;
    return r.text().then(function (t) {
      try { return JSON.parse(t); } catch (e) { return null; }
    });
  }).catch(function (e) { log('fetch failed', url.split('?')[0], String(e && e.message || e)); return null; });
}

function heightOf(q) {
  var m = /(\d{3,4})\s*p?/i.exec(String(q || ''));
  return m ? parseInt(m[1], 10) : 0;
}

function labelFromResolution(res) {
  var m = /^(\d+)x(\d+)$/.exec(String(res || ''));
  if (!m) return '';
  var w = +m[1], h = +m[2];
  if (w >= 3200 || h >= 2000) return '2160p';
  if (w >= 2300 || h >= 1300) return '1440p';
  if (w >= 1700 || h >= 900) return '1080p';
  if (w >= 1100 || h >= 600) return '720p';
  return h ? h + 'p' : '';
}

function isTv(type) { return type === 'tv'; }

// Jennifer: punkflix.net, HLS master with several audio tracks (English present) and English .vtt subtitles.
function inlineSub(x) {
  return fetch(x.url, { headers: HEADERS }).then(function (r) {
    if (!r || !r.ok) return null;
    return r.text().then(function (t) {
      if (!t || t.indexOf('-->') < 0) return null;
      return { url: 'data:text/vtt;charset=utf-8,' + encodeURIComponent(t), lang: 'en', label: x.label };
    });
  }).catch(function () { return null; });
}

function jennifer(id, tv, s, e) {
  var url = tv ? 'https://punkflix.net/tv/' + id + '/' + s + '/' + e + '.json' : 'https://punkflix.net/movie/' + id + '.json';
  return getJson(url).then(function (j) {
    if (!j || !j.stream) return null;
    var u = j.stream.hls || j.stream.original;
    if (!u || !/\.m3u8/.test(u)) return null;
    var wanted = [];
    (j.subtitles || []).forEach(function (x) {
      if (x && x.url && x.language === 'eng' && wanted.length < 2) wanted.push({ url: x.url, label: 'English' + (x.title ? ' ' + x.title : '') });
    });
    // The subtitle host wants the player's Referer and Nuvio cannot send headers for subtitles, so inline them.
    return Promise.all(wanted.map(inlineSub)).then(function (subs) {
      var q = labelFromResolution(j.quality && j.quality.resolution) || '1080p';
      return { server: 'Jennifer', streams: [{ url: u, quality: q }], subtitles: subs.filter(Boolean) };
    });
  });
}

// Sadie / Berlin share the flikhub proxy. Sadie answers with one media playlist per quality (+ mirrors).
function flikhub(id, tv, s, e, source, name) {
  var base = 'https://proxy1.flikhub.net/' + (tv ? 'tv?id=' + id + '&season=' + s + '&episode=' + e : 'movie?id=' + id);
  return getJson(base + '&mode=json&sources=' + source + '&hevc=1').then(function (j) {
    if (!j || !j.source || !j.source.url) return null;
    var seen = {}, seenUrl = {}, streams = [];
    var list = (j.source.qualities || []).slice();
    list.sort(function (a, b) { return heightOf(b.quality) - heightOf(a.quality); });
    list.forEach(function (x) {
      if (!x || !x.url || seenUrl[x.url]) return;
      var h = heightOf(x.quality);
      var key = h || String(x.quality);
      if (seen[key]) return;
      seen[key] = 1;
      seenUrl[x.url] = 1;
      streams.push({ url: x.url, quality: h ? h + 'p' : (x.quality || 'Auto') });
    });
    if (!streams.length) streams.push({ url: j.source.url, quality: '' });
    var subs = [];
    (j.subtitles || []).forEach(function (x) {
      if (x && x.file && /^english\d*$/i.test(String(x.label || '')) && subs.length < 2) subs.push({ url: x.file, lang: 'en', label: 'English' });
    });
    return { server: name, streams: streams, subtitles: subs };
  });
}

// Zendaya: proxy.yenime.net, DASH with HEVC video (1080p when the title has it).
function zendaya(id, tv, s, e) {
  var url = tv ? 'https://proxy.yenime.net/tv?id=' + id + '&season=' + s + '&episode=' + e + '&mode=json&sources=zendaya&hevc=1'
    : 'https://proxy.yenime.net/movie?id=' + id + '&mode=json&sources=zendaya&hevc=1';
  return getJson(url).then(function (j) {
    var u = j && j.source && j.source.url;
    if (!u) return null;
    // The json can name an mpd that is already gone (410), so check the manifest itself and read the top height from it.
    return fetch(u, { headers: HEADERS }).then(function (r) {
      if (!r || !r.ok) return null;
      return r.text().then(function (t) {
        if (!t || t.indexOf('<MPD') < 0) return null;
        var top = 0, re = /height="(\d+)"/g, m;
        while ((m = re.exec(t))) { if (+m[1] > top) top = +m[1]; }
        return { server: 'Zendaya (HEVC DASH)', streams: [{ url: u, quality: top ? top + 'p' : '' }], subtitles: [] };
      });
    });
  });
}

function safe(p) { return p.then(function (r) { return r; }, function (e) { log('source error', String(e && e.message || e)); return null; }); }

function waitForSources(jobs, timeoutMs) {
  if (typeof setTimeout !== 'function') return Promise.all(jobs);
  return new Promise(function (resolve) {
    var results = new Array(jobs.length), remaining = jobs.length, done = false;
    var timer = setTimeout(function () {
      if (done) return;
      done = true;
      log('source deadline reached; returning completed sources');
      resolve(results);
    }, timeoutMs);
    if (!remaining) {
      done = true;
      if (typeof clearTimeout === 'function') clearTimeout(timer);
      resolve(results);
      return;
    }
    jobs.forEach(function (job, index) {
      Promise.resolve(job).then(function (result) {
        results[index] = result || null;
        remaining--;
        if (!remaining && !done) {
          done = true;
          if (typeof clearTimeout === 'function') clearTimeout(timer);
          resolve(results);
        }
      }, function () {
        results[index] = null;
        remaining--;
        if (!remaining && !done) {
          done = true;
          if (typeof clearTimeout === 'function') clearTimeout(timer);
          resolve(results);
        }
      });
    });
  });
}

function build(results, cfg) {
  var out = [];
  var jen = null, sad = null, zen = null;
  results.forEach(function (r) {
    if (!r) return;
    if (r.server === 'Jennifer') jen = r; else if (r.server === 'Sadie') sad = r; else zen = r;
  });
  var best = jen || sad || zen;
  if (!best) return out;
  function subsFor(r) {
    if (!cfg.subs) return [];
    var subs = (r && r.subtitles && r.subtitles.length ? r.subtitles : null) || (jen && jen.subtitles.length ? jen.subtitles : null) || (sad && sad.subtitles.length ? sad.subtitles : null) || [];
    return subs.slice(0, 2);
  }
  function entry(name, title, st, r) {
    return { name: name, title: title, url: st.url, quality: st.quality, size: '', headers: HEADERS, subtitles: subsFor(r) };
  }
  out.push(entry('ArrowTV Auto (Best)', best.server + (best.streams[0].quality ? ' ' + best.streams[0].quality : ''), best.streams[0], best));
  [jen, sad, zen].forEach(function (r) {
    if (!r) return;
    if (r === zen && !cfg.dash) return;
    r.streams.forEach(function (st) {
      out.push(entry('ArrowTV ' + r.server, r.server + (st.quality ? ' ' + st.quality : ''), st, r));
    });
  });
  return out;
}

function getStreams(tmdbId, mediaType, season, episode) {
  try {
    var id = String(tmdbId == null ? '' : tmdbId).trim();
    if (!/^\d{1,9}$/.test(id)) return Promise.resolve([]);
    var tv = isTv(mediaType);
    if (!tv && mediaType !== 'movie') return Promise.resolve([]);
    var s = tv ? (parseInt(season, 10) >= 0 ? parseInt(season, 10) : 1) : 0;
    var e = tv ? (parseInt(episode, 10) > 0 ? parseInt(episode, 10) : 1) : 0;
    var cfg = settings();
    var key = [id, tv ? 'tv' : 'movie', s, e, cfg.dash, cfg.subs].join(':');
    var hit = cache[key];
    if (hit && Date.now() - hit.t < CACHE_MS) return Promise.resolve(hit.v);
    var jobs = [safe(jennifer(id, tv, s, e)), safe(flikhub(id, tv, s, e, 'sadie', 'Sadie'))];
    if (cfg.dash) jobs.push(safe(zendaya(id, tv, s, e)));
    return waitForSources(jobs, SOURCE_DEADLINE_MS).then(function (results) {
      var out = build(results, cfg);
      log(mediaType, id, tv ? 'S' + s + 'E' + e : '', '->', out.length, 'streams');
      if (out.length) cache[key] = { t: Date.now(), v: out };
      return out;
    }).catch(function (err) { log('failed', String(err && err.message || err)); return []; });
  } catch (err) {
    log('failed', String(err && err.message || err));
    return Promise.resolve([]);
  }
}

if (typeof module !== 'undefined' && module.exports) module.exports = { getStreams: getStreams, onSettings: onSettings };
else { global.getStreams = getStreams; global.onSettings = onSettings; }

// ---- Yosu user settings (appended to every provider by build.js; edit tail.js, not providers/) ----
// Settings gear of the plugin row: resolution toggles, size limits, blocked words, hide subtitles, sort.
// Values arrive in SCRAPER_SETTINGS (per provider). Streams whose resolution or size cannot be read are kept.
(function () {
  var RES = [
    { key: 'res_4k', id: '4k', label: '4K / 2160p' },
    { key: 'res_1080p', id: '1080p', label: '1080p' },
    { key: 'res_720p', id: '720p', label: '720p' },
    { key: 'res_480p', id: '480p', label: '480p' },
    { key: 'res_360p', id: '360p', label: '360p' }
  ];
  var RANK = { '4k': 0, '1080p': 1, '720p': 2, '480p': 3, '360p': 4, unknown: 5 };

  function settings() { return (typeof SCRAPER_SETTINGS !== 'undefined' && SCRAPER_SETTINGS) || {}; }
  function on(v, dflt) { return v === undefined || v === null || v === '' ? dflt : (v === true || v === 'true'); }
  function numOrNull(v) { var n = parseFloat(v); return isFinite(n) && n >= 0 ? n : null; }
  function textOf(s) { return [s.name, s.title, s.quality, s.size].filter(Boolean).join(' '); }
  function parseRes(t) {
    if (/2160p|\b4k\b|\buhd\b/i.test(t)) return '4k';
    var r = ['1080p', '720p', '480p', '360p'];
    for (var i = 0; i < r.length; i++) if (t.toLowerCase().indexOf(r[i]) >= 0) return r[i];
    var h = /\b(\d{3,4})p\b/i.exec(t);   // odd heights (1079p, 800p) go to the nearest bucket
    if (h) { var n = +h[1]; return n >= 1800 ? '4k' : n >= 900 ? '1080p' : n >= 600 ? '720p' : n >= 420 ? '480p' : n >= 300 ? '360p' : 'unknown'; }
    return 'unknown';
  }
  function parseGB(t) {
    var m = /(\d+(?:\.\d+)?)\s*(GB|MB)/i.exec(t);
    if (!m) return null;
    var n = parseFloat(m[1]);
    return m[2].toUpperCase() === 'MB' ? n / 1024 : n;
  }

  // Bare heights ("1080", 2160, "4K") become "1080p" / "2160p" so Nuvio's resolution filters and parseRes recognise them.
  function fixQuality(s) {
    var q = s.quality;
    if (q === undefined || q === null || q === '') return s;
    var f = String(q).trim(), m = /^(\d{3,4})$/.exec(f);
    f = m ? m[1] + 'p' : /^(4k|uhd)$/i.test(f) ? '2160p' : f;
    if (f === q) return s;
    var o = {}; for (var k in s) o[k] = s[k];
    o.quality = f;
    return o;
  }

  // "Auto" streams are never listed. An adaptive playlist labelled Auto gets the real height of its best variant when its master
  // playlist can be read (RESOLUTION=WxH); anything still unlabelled afterwards is dropped.
  function isAuto(s) { return /\bauto\b/i.test(String(s.quality || '')) || /\bauto\b/i.test((s.name || '') + ' ' + (s.title || '')); }
  function bucket(w, h) {
    var e = Math.max(h, Math.round(w * 9 / 16));
    return e >= 1800 ? '2160p' : e >= 1000 ? '1080p' : e >= 700 ? '720p' : e >= 450 ? '480p' : '360p';
  }
  function probe(s) {
    if (!/^https?:/i.test(s.url || '') || typeof fetch !== 'function') return Promise.resolve(null);
    var req = fetch(s.url, { headers: s.headers || {} }).then(function (r) {
      return r.status === 200 ? r.text() : '';
    }).then(function (t) {
      var re = /RESOLUTION=(\d+)x(\d+)/gi, m, best = null;
      while ((m = re.exec(t))) { var h = +m[2], w = +m[1]; if (!best || h > best.h) best = { w: w, h: h }; }
      return best ? bucket(best.w, best.h) : null;
    }).then(null, function () { return null; });
    if (typeof setTimeout !== 'function') return req;
    return Promise.race([req, new Promise(function (res) { setTimeout(function () { res(null); }, 900); })]);
  }
  function relabel(s, q) {
    var o = {}; for (var k in s) o[k] = s[k];
    o.quality = q;
    o.name = String(s.name || '').replace(/\s*\(?\bauto\b\)?(\s*\(best\))?\s*/ig, ' ').replace(/\s+/g, ' ').trim() + ' ' + q;
    if (s.title) o.title = String(s.title).replace(/auto( \(up to \d+p\))?( hls)?/ig, q);
    return o;
  }
  function resolveAuto(streams) {
    if (!Array.isArray(streams)) return streams;
    var keep = streams.filter(function (s) { return s && !/\bauto\s*\(best\)/i.test(s.name || ''); });
    return Promise.all(keep.map(function (s) {
      if (!isAuto(s)) return s;
      return probe(s).then(function (q) { return q ? relabel(s, q) : null; });
    })).then(function (rows) { return rows.filter(function (s) { return s; }); });
  }

  function apply(streams) {
    if (!Array.isArray(streams)) return streams;
    var st = settings();
    var allowed = {};
    RES.forEach(function (r) { allowed[r.id] = on(st[r.key], true); });
    var minGB = numOrNull(st.min_gb), maxGB = numOrNull(st.max_gb);
    var block = String(st.block || '').toLowerCase().split(',').map(function (b) { return b.trim(); }).filter(Boolean);
    var hideSubs = on(st.hide_subs, false);
    var sort = st.sort === 'quality' || st.sort === 'size' ? st.sort : 'provider';

    var rows = [];
    streams.forEach(function (s, n) {
      if (!s) return;
      s = fixQuality(s);
      var t = textOf(s), res = parseRes(t), gb = parseGB(t), low = t.toLowerCase();
      if (res !== 'unknown' && !allowed[res]) return;
      if (gb !== null && ((minGB !== null && gb < minGB) || (maxGB !== null && gb > maxGB))) return;
      if (block.some(function (b) { return low.indexOf(b) >= 0; })) return;
      var out = s;
      if (hideSubs && s.subtitles) { out = {}; for (var k in s) if (k !== 'subtitles') out[k] = s[k]; }
      rows.push({ s: out, r: RANK[res], gb: gb, n: n, a: /\bauto\b/i.test(s.name || s.title || '') ? 0 : 1 });
    });
    // "Auto (Best)" entries stay on top whichever sort is chosen
    if (sort === 'quality') rows.sort(function (a, b) { return a.a - b.a || a.r - b.r || a.n - b.n; });
    else if (sort === 'size') rows.sort(function (a, b) { return a.a - b.a || (a.gb === null) - (b.gb === null) || (b.gb || 0) - (a.gb || 0) || a.n - b.n; });
    return rows.map(function (x) { return x.s; });
  }

  // The provider's own settings (cookie, User-Agent, server toggles) come first and are kept as they are.
  function onSettings() {
    var own = typeof ownSettings === 'function' ? ownSettings() : [];
    var ownKeys = own.map(function (o) { return o.key; });
    var out = own.slice();
    out.push({ type: 'header', label: 'Resolutions to show' });
    RES.forEach(function (r) { out.push({ type: 'toggle', key: r.key, label: r.label, defaultValue: true }); });
    out.push({ type: 'info', label: 'Streams with no detectable resolution or size are always kept.' });
    out.push({ type: 'header', label: 'Size' });
    out.push({ type: 'text', key: 'min_gb', label: 'Minimum size (GB)', placeholder: 'no minimum' });
    out.push({ type: 'text', key: 'max_gb', label: 'Maximum size (GB)', placeholder: 'no maximum' });
    out.push({ type: 'header', label: 'Filtering' });
    out.push({ type: 'text', key: 'block', label: 'Blocked words', placeholder: 'cam, hdcam, hindi', description: 'Comma separated. A stream is hidden if its name or title contains any of them.' });
    if (ownKeys.indexOf('subtitles') < 0) out.push({ type: 'toggle', key: 'hide_subs', label: 'Hide subtitles', description: 'Drop the subtitles a stream comes with.', defaultValue: false });
    out.push({
      type: 'select', key: 'sort', label: 'Sort', defaultValue: 'provider',
      options: [
        { label: "Provider's order", value: 'provider' },
        { label: 'Best quality first', value: 'quality' },
        { label: 'Largest first', value: 'size' }
      ]
    });
    return out;
  }

  var hasModule = typeof module !== 'undefined' && module.exports;
  var host = hasModule ? module.exports : global;
  var inner = host.getStreams;
  var ownSettings = host.onSettings;
  function getStreams() { return Promise.resolve(inner.apply(null, arguments)).then(resolveAuto).then(apply); }
  if (hasModule) module.exports = { getStreams: getStreams, onSettings: onSettings };
  else { global.getStreams = getStreams; global.onSettings = onSettings; }
})();

// ---- [HDGharTV] logging wrapper (kept from the old hdghartv.js) ----
var __arrowtvCore = module.exports.getStreams;
var __arrowtvOnSettings = module.exports.onSettings;

function getArrowtvStreams(tmdbId, mediaType, season, episode) {
  console.log(`[HDGharTV] Fetching streams for TMDB ID: ${tmdbId}, Type: ${mediaType}` + (mediaType === "tv" ? `, Season: ${season}, Episode: ${episode}` : ""));
  const args = [tmdbId, mediaType, season, episode];
  return diagnostics.run(function () { return __arrowtvCore(tmdbId, mediaType, season, episode); }, args)
    .then(function (streams) {
      var list = Array.isArray(streams) ? streams : [];
      console.log(`[HDGharTV] ${tmdbId} streams ready: ${list.length}`);
      return list;
    })
    .catch(function (error) {
      console.log(`[HDGharTV] Error: ${error && error.message ? error.message : error}`);
      console.log(`[HDGharTV] ${tmdbId} streams ready: 0`);
      return [];
    });
}

module.exports = {
  getArrowtvStreams: getArrowtvStreams,
  getStreams: getArrowtvStreams,
  onSettings: __arrowtvOnSettings,
};
