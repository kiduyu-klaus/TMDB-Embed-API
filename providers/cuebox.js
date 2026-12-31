/**
 * cuebox provider — renamed from hdmovie2; scrape logic replaced with the new
 * cuebox.js (Nuvio Cuebox scraper). Keeps the [HDMovie2] logging layer.
 */

const diagnostics = require('../utils/providerTrace').createProviderTrace('Cuebox');
// Route the inlined scraper's fetch calls through providerTrace so request logs are kept.
const fetch = (url, options) => diagnostics.fetch(url, options);

/**
 * Cuebox (cuebox.tv) - Nuvio local scraper.
 *
 * cuebox.tv is a catalogue shell: every title is keyed by TMDB id and "playback" is a list of third-party embeds
 * (GET /api/catalog/playback/<movie|tv>/<tmdb>[?season=&episode=] -> VidCore, Vidy, VidBolt, VidSrc, Vidrock, VidLink).
 * This plugin resolves the embeds that are not already covered by other plugins and that a plain fetch can pass:
 *
 *   Vidrock  vidrock.net/api/<movie/id | tv/id/s/e>  -> per-server AES-256-GCM encrypted HLS urls (key is in the site's JS)
 *   VidSrc   vidsrc.sh vs_src.php -> embed -> player page (apiToken) -> data.vidsrc.sh api.php?stream_urls (ChaCha20 in a
 *            per-5-minute WebAssembly module, run here by a tiny i32 interpreter) -> /generate.php token -> /plai/<P>/master.m3u8
 *
 * Every candidate is probed before it is returned: playlist -> (best variant) -> first segment bytes; the quality label is
 * read from the real video (H.264 SPS of the first MPEG-TS segment) or the playlist RESOLUTION, never guessed.
 * Runs in QuickJS: ES5 promise chains, no Buffer/TextEncoder/crypto.subtle/WebAssembly. Never rejects.
 */
"use strict";

var SITE = "https://cuebox.tv";
var UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
var ACCEPT_LANGUAGE = "en-US,en;q=0.9";
var DEFAULT_HOSTS = { vidrock: "https://vidrock.net", vidsrc: "https://vidsrc.sh" };
var VIDROCK_KEY_HEX = "7f3e9c2a8b5d1f4e6a9c3b7d2e5f8a1c4b6d9e2f5a8c1b4d7e9f2a5c8b1d4e7f";
var SUB_API = "https://sub.vdrk.site";
var BUDGET_MS = 4500;
var CACHE_MS = 5 * 60 * 1000;
var HOSTS_MS = 30 * 60 * 1000;
var MAX_STREAMS = 10;
var PROBE_BYTES = 262144;

function log() {
  try { console.log.apply(console, ["[Cuebox]"].concat(Array.prototype.slice.call(arguments))); } catch (e) {}
}

// ---------------------------------------------------------------------------------------------------------------------
// http helpers (every request carries Accept-Language; Nuvio's OkHttp adds none and some backends answer 403 without it)
// ---------------------------------------------------------------------------------------------------------------------
function mkHeaders(extra) {
  var h = { "User-Agent": UA, "Accept-Language": ACCEPT_LANGUAGE, "Accept": "*/*" }, k;
  for (k in (extra || {})) if (Object.prototype.hasOwnProperty.call(extra, k) && extra[k]) h[k] = extra[k];
  return h;
}

function withTimeout(p, ms, ctl, what) {
  if (typeof setTimeout !== "function") return p;
  return new Promise(function (resolve, reject) {
    var t = setTimeout(function () { try { if (ctl) ctl.abort(); } catch (e) {} reject(new Error("timeout " + what)); }, ms);
    p.then(function (v) { clearTimeout(t); resolve(v); }, function (e) { clearTimeout(t); reject(e); });
  });
}

function request(url, headers, ms, what) {
  var ctl = typeof AbortController === "function" ? new AbortController() : null;
  var opts = { headers: mkHeaders(headers) };
  if (ctl) opts.signal = ctl.signal;
  return withTimeout(fetch(url, opts), ms, ctl, what || url);
}

function getText(url, headers, ms, what) {
  return request(url, headers, ms, what).then(function (r) {
    return r.text().then(function (t) { return { status: r.status, text: t || "" }; });
  });
}

function getJson(url, headers, ms, what) {
  return getText(url, headers, ms, what).then(function (r) {
    var j = null;
    try { j = JSON.parse(r.text); } catch (e) {}
    return { status: r.status, json: j };
  });
}

function getBytes(url, headers, ms, what) {
  return request(url, headers, ms, what).then(function (r) {
    return r.arrayBuffer().then(function (ab) { return { status: r.status, bytes: new Uint8Array(ab) }; });
  });
}

function originOf(u) {
  var m = /^(https?:\/\/[^\/?#]+)/i.exec(String(u || ""));
  return m ? m[1] : "";
}

function absUrl(base, rel) {
  rel = String(rel || "").replace(/^\s+|\s+$/g, "");
  if (/^https?:\/\//i.test(rel)) return rel;
  try { return new URL(rel, base).toString(); } catch (e) {}
  if (rel.charAt(0) === "/") return originOf(base) + rel;
  return base.replace(/[?#].*$/, "").replace(/[^\/]*$/, "") + rel;
}

// ---------------------------------------------------------------------------------------------------------------------
// quality from the real picture size
// ---------------------------------------------------------------------------------------------------------------------
function qualityOf(w, h) {
  var eff = Math.max(h || 0, Math.round((w || 0) * 9 / 16));
  if (eff >= 2000) return "2160p";
  if (eff >= 1300) return "1440p";
  if (eff >= 1000) return "1080p";
  if (eff >= 680) return "720p";
  if (eff >= 450) return "480p";
  if (eff >= 330) return "360p";
  return "240p";
}
function qualityNum(q) { return parseInt(String(q), 10) || 0; }

// ---------------------------------------------------------------------------------------------------------------------
// MPEG-TS: width/height from the first H.264 SPS (segments may sit behind a fake image header, so sync is searched)
// ---------------------------------------------------------------------------------------------------------------------
function tsSync(b) {
  var i, n = b.length;
  for (i = 0; i + 376 < n && i < 4096; i++) if (b[i] === 0x47 && b[i + 188] === 0x47 && b[i + 376] === 0x47) return i;
  return -1;
}

function spsSize(d) {
  var pos = 0, i;
  function bit() { var r = (d[pos >> 3] >> (7 - (pos & 7))) & 1; pos++; return r; }
  function bits(k) { var r = 0; while (k--) r = (r * 2) + bit(); return r; }
  function ue() { var z = 0; while (bit() === 0 && z < 32) z++; return z ? (Math.pow(2, z) - 1) + bits(z) : 0; }
  function se() { var k = ue(); return k & 1 ? (k + 1) >> 1 : -(k >> 1); }
  var profile = bits(8); bits(8); bits(8); ue();
  var chroma = 1;
  if ([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].indexOf(profile) >= 0) {
    chroma = ue(); if (chroma === 3) bit();
    ue(); ue(); bit();
    if (bit()) {
      for (i = 0; i < (chroma !== 3 ? 8 : 12); i++) {
        if (bit()) { var sz = i < 6 ? 16 : 64, last = 8, next = 8, s; for (s = 0; s < sz; s++) { if (next) next = (last + se() + 256) % 256; last = next === 0 ? last : next; } }
      }
    }
  }
  ue();
  var poc = ue();
  if (poc === 0) ue(); else if (poc === 1) { bit(); se(); se(); var nc = ue(); for (i = 0; i < nc; i++) se(); }
  ue(); bit();
  var wm = ue() + 1, hm = ue() + 1, fmo = bit();
  if (!fmo) bit();
  bit();
  var cl = 0, cr = 0, ct = 0, cb = 0;
  if (bit()) { cl = ue(); cr = ue(); ct = ue(); cb = ue(); }
  var cux = chroma === 0 || chroma === 3 ? 1 : 2, cuy = (chroma === 1 ? 2 : 1) * (2 - fmo);
  if (chroma === 0) { cux = 1; cuy = 2 - fmo; }
  return { codec: "h264", width: wm * 16 - cux * (cl + cr), height: (2 - fmo) * hm * 16 - cuy * (ct + cb) };
}

function tsVideoInfo(b, start) {
  var n = b.length, i, pmtPid = -1, vpid = -1, vtype = 0, chunks = [], total = 0;
  for (i = start; i + 188 <= n; i += 188) {
    if (b[i] !== 0x47) continue;
    var pusi = (b[i + 1] & 0x40) !== 0, pid = ((b[i + 1] & 0x1f) << 8) | b[i + 2], afc = (b[i + 3] >> 4) & 3, off = i + 4;
    if (afc === 2) continue;
    if (afc === 3) off += 1 + b[off];
    if (off >= i + 188) continue;
    if (pid === 0 && pmtPid < 0 && pusi) {
      var p = off + 1 + b[off], sl = ((b[p + 1] & 0x0f) << 8) | b[p + 2], q = p + 8, end = p + 3 + sl - 4;
      while (q + 4 <= end) { var pn = (b[q] << 8) | b[q + 1]; if (pn !== 0) { pmtPid = ((b[q + 2] & 0x1f) << 8) | b[q + 3]; break; } q += 4; }
    } else if (pid === pmtPid && vpid < 0 && pusi) {
      var p2 = off + 1 + b[off], sl2 = ((b[p2 + 1] & 0x0f) << 8) | b[p2 + 2], pil = ((b[p2 + 10] & 0x0f) << 8) | b[p2 + 11];
      var q2 = p2 + 12 + pil, end2 = p2 + 3 + sl2 - 4;
      while (q2 + 5 <= end2) {
        var st = b[q2], ep = ((b[q2 + 1] & 0x1f) << 8) | b[q2 + 2], il = ((b[q2 + 3] & 0x0f) << 8) | b[q2 + 4];
        if (st === 0x1b || st === 0x24 || st === 0x02) { vpid = ep; vtype = st; break; }
        q2 += 5 + il;
      }
    } else if (vpid >= 0 && pid === vpid) {
      chunks.push(b.subarray(off, i + 188)); total += i + 188 - off;
      if (total > 60000) break;
    }
  }
  if (vtype === 0x24) return { codec: "hevc" };
  if (vtype !== 0x1b || !chunks.length) return null;
  var v = new Uint8Array(total), o = 0;
  for (i = 0; i < chunks.length; i++) { v.set(chunks[i], o); o += chunks[i].length; }
  for (i = 0; i + 4 < v.length; i++) {
    if (v[i] === 0 && v[i + 1] === 0 && v[i + 2] === 1 && (v[i + 3] & 0x9f) === 0x07) {
      var rb = [], j = i + 4, zeros = 0;
      for (; j < v.length && j < i + 4 + 160; j++) {
        if (v[j] === 0 && v[j + 1] === 0 && (v[j + 2] === 0 || v[j + 2] === 1)) break;
        if (zeros >= 2 && v[j] === 3) { zeros = 0; continue; }
        rb.push(v[j]); zeros = v[j] === 0 ? zeros + 1 : 0;
      }
      try { return spsSize(rb); } catch (e) { return null; }
    }
  }
  return null;
}


// fMP4 init segment: picture size from the avcC box (H.264) or codec from hvcC
function initSize(b) {
  var i, n = b.length;
  for (i = 4; i + 16 < n; i++) {
    if (b[i] === 0x68 && b[i + 1] === 0x76 && b[i + 2] === 0x63 && b[i + 3] === 0x43) return { codec: "hevc" };
    if (b[i] === 0x61 && b[i + 1] === 0x76 && b[i + 2] === 0x63 && b[i + 3] === 0x43) {
      var p = i + 4;
      if (!(b[p + 5] & 0x1f)) return null;
      var len = (b[p + 6] << 8) | b[p + 7], rb = [], z = 0, j;
      for (j = p + 9; j < p + 8 + len && j < n; j++) {
        if (z >= 2 && b[j] === 3) { z = 0; continue; }
        rb.push(b[j]); z = b[j] === 0 ? z + 1 : 0;
      }
      try { return spsSize(rb); } catch (e) { return null; }
    }
  }
  return null;
}
// Some desktop runtimes hand binary bodies back re-encoded as UTF-8 text (every high byte becomes EF BF BD); such bytes cannot be judged
function mangled(b) {
  var n = 0, i;
  for (i = 0; i + 2 < b.length && i < 4096; i++) if (b[i] === 0xef && b[i + 1] === 0xbf && b[i + 2] === 0xbd) { n++; i += 2; }
  return n >= 8;
}

function fmp4Kind(b) {
  if (b.length < 12) return false;
  var t = String.fromCharCode(b[4], b[5], b[6], b[7]);
  return t === "ftyp" || t === "styp" || t === "moof" || t === "sidx";
}

// ---------------------------------------------------------------------------------------------------------------------
// HLS probe: playlist -> best variant -> first segment. Resolves {w,h,quality,codec,container,prefix} or null (dead / not media)
// ---------------------------------------------------------------------------------------------------------------------
function parseAttr(line, name) {
  var m = new RegExp("[,:]" + name + "=(\"[^\"]*\"|[^,]*)").exec(line);
  return m ? m[1].replace(/^"|"$/g, "") : "";
}

function pickVariant(text, base) {
  var lines = text.split(/\r?\n/), best = null, i;
  for (i = 0; i < lines.length; i++) {
    if (lines[i].indexOf("#EXT-X-STREAM-INF") !== 0) continue;
    var next = lines[i + 1] && lines[i + 1].charAt(0) !== "#" ? lines[i + 1] : null;
    if (!next) continue;
    var res = /RESOLUTION=(\d+)x(\d+)/.exec(lines[i]), bw = parseInt(parseAttr(lines[i], "BANDWIDTH"), 10) || 0;
    var v = { url: absUrl(base, next), w: res ? +res[1] : 0, h: res ? +res[2] : 0, bw: bw };
    if (!best || v.h > best.h || (v.h === best.h && v.bw > best.bw)) best = v;
  }
  return best;
}

function firstSegment(text, base) {
  var lines = text.split(/\r?\n/), i;
  for (i = 0; i < lines.length; i++) {
    var l = lines[i].replace(/^\s+|\s+$/g, "");
    if (l && l.charAt(0) !== "#") return absUrl(base, l);
  }
  return "";
}

function probeHls(url, headers, hintHeight) {
  var res = null;
  return getText(url, headers, 7000, "playlist").then(function (r) {
    if (r.status !== 200 || r.text.indexOf("#EXTM3U") < 0) throw new Error("playlist " + r.status);
    var best = null, isMaster = r.text.indexOf("#EXT-X-STREAM-INF") >= 0;
    if (isMaster) {
      best = pickVariant(r.text, url);
      if (!best) throw new Error("no variant");
      res = { w: best.w, h: best.h };
      return getText(best.url, headers, 7000, "variant").then(function (v) {
        if (v.status !== 200 || v.text.indexOf("#EXTM3U") < 0) throw new Error("variant " + v.status);
        return { text: v.text, base: best.url, key: /#EXT-X-KEY:(?!METHOD=NONE)/.test(v.text) };
      });
    }
    return { text: r.text, base: url, key: /#EXT-X-KEY:(?!METHOD=NONE)/.test(r.text) };
  }).then(function (media) {
    if (media.key) throw new Error("encrypted segments");
    var seg = firstSegment(media.text, media.base);
    if (!seg) throw new Error("no segment");
    var h2 = {}, k;
    for (k in headers) h2[k] = headers[k];
    h2.Range = "bytes=0-" + (PROBE_BYTES - 1);
    return getBytes(seg, h2, 8000, "segment").then(function (s) {
      var b = s.bytes;
      if ((s.status !== 200 && s.status !== 206) || b.length < 376) throw new Error("segment " + s.status + " " + b.length + "B");
      var sync = tsSync(b), out = { w: res ? res.w : 0, h: res ? res.h : 0, codec: "h264", container: "ts", prefix: 0, fromPlaylist: !!(res && res.h) };
      if (sync >= 0) {
        out.prefix = sync;
        var info = tsVideoInfo(b, sync);
        if (info && info.width) { out.w = info.width; out.h = info.height; out.fromPlaylist = false; }
        else if (info && info.codec === "hevc") out.codec = "hevc";
      } else if (fmp4Kind(b)) out.container = "fmp4";
      else if (mangled(b)) out.unverified = true;
      else throw new Error("segment is not media");
      var pre = Promise.resolve(), mp = out.container === "fmp4" ? /#EXT-X-MAP:URI="([^"]+)"/.exec(media.text) : null;
      if (mp) {
        pre = getBytes(absUrl(media.base, mp[1]), headers, 6000, "init").then(function (m) {
          var inf = m.status === 200 ? initSize(m.bytes) : null;
          if (inf && inf.width) { out.w = inf.width; out.h = inf.height; out.fromPlaylist = false; }
          else if (inf && inf.codec === "hevc") out.codec = "hevc";
        }, function () {});
      }
      return pre.then(function () {
        if (!out.h && hintHeight) { out.h = hintHeight; out.w = Math.round(hintHeight * 16 / 9); }
        if (!out.h) throw new Error("size unknown");
        out.quality = qualityOf(out.w, out.h);
        var durs = media.text.match(/#EXTINF:[\d.]+/g) || [], total = 0, di;
        for (di = 0; di < durs.length; di++) total += parseFloat(durs[di].slice(8));
        out.sig = out.w + "x" + out.h + ":" + durs.length + ":" + Math.round(total);
        return out;
      });
    });
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Vidrock: AES-256-GCM, decrypt only (tag not checked) = AES-256-CTR with counter block iv(12) || 00000002.
// Plain-JS AES because runtimes differ: the desktop crypto-js shim has no CTR, Nuvio-KE has no crypto.subtle.
// ---------------------------------------------------------------------------------------------------------------------
var AES_SBOX = null;
function aesInit() {
  if (AES_SBOX) return;
  var s = [], p = 1, q = 1, x;
  function rotl8(v, n) { return ((v << n) | (v >> (8 - n))) & 255; }
  do {
    p = (p ^ ((p << 1) & 255) ^ (p & 0x80 ? 0x1b : 0)) & 255;
    q ^= q << 1; q ^= q << 2; q ^= q << 4; q &= 255;
    if (q & 0x80) q ^= 0x09;
    x = q ^ rotl8(q, 1) ^ rotl8(q, 2) ^ rotl8(q, 3) ^ rotl8(q, 4);
    s[p] = (x ^ 0x63) & 255;
  } while (p !== 1);
  s[0] = 0x63;
  AES_SBOX = s;
}

function aesRoundKeys(key) {
  var nk = key.length / 4, nr = nk + 6, total = 4 * (nr + 1), w = [], i, j, t, rcon = 1;
  for (i = 0; i < nk; i++) w[i] = [key[4 * i], key[4 * i + 1], key[4 * i + 2], key[4 * i + 3]];
  for (i = nk; i < total; i++) {
    t = w[i - 1].slice();
    if (i % nk === 0) {
      t = [AES_SBOX[t[1]] ^ rcon, AES_SBOX[t[2]], AES_SBOX[t[3]], AES_SBOX[t[0]]];
      rcon = ((rcon << 1) ^ (rcon & 0x80 ? 0x1b : 0)) & 255;
    } else if (nk > 6 && i % nk === 4) t = [AES_SBOX[t[0]], AES_SBOX[t[1]], AES_SBOX[t[2]], AES_SBOX[t[3]]];
    w[i] = [w[i - nk][0] ^ t[0], w[i - nk][1] ^ t[1], w[i - nk][2] ^ t[2], w[i - nk][3] ^ t[3]];
  }
  var rk = [];
  for (i = 0; i < total; i++) for (j = 0; j < 4; j++) rk.push(w[i][j]);
  return { rk: rk, nr: nr };
}

function aesEncryptBlock(ks, inp) {
  var rk = ks.rk, nr = ks.nr, st = inp.slice(), r, i, t, a0, a1, a2, a3;
  function xt(v) { return ((v << 1) ^ (v & 0x80 ? 0x1b : 0)) & 255; }
  for (i = 0; i < 16; i++) st[i] ^= rk[i];
  for (r = 1; r <= nr; r++) {
    for (i = 0; i < 16; i++) st[i] = AES_SBOX[st[i]];
    t = st[1]; st[1] = st[5]; st[5] = st[9]; st[9] = st[13]; st[13] = t;
    t = st[2]; st[2] = st[10]; st[10] = t; t = st[6]; st[6] = st[14]; st[14] = t;
    t = st[15]; st[15] = st[11]; st[11] = st[7]; st[7] = st[3]; st[3] = t;
    if (r < nr) {
      for (i = 0; i < 16; i += 4) {
        a0 = st[i]; a1 = st[i + 1]; a2 = st[i + 2]; a3 = st[i + 3];
        st[i] = xt(a0) ^ (xt(a1) ^ a1) ^ a2 ^ a3;
        st[i + 1] = a0 ^ xt(a1) ^ (xt(a2) ^ a2) ^ a3;
        st[i + 2] = a0 ^ a1 ^ xt(a2) ^ (xt(a3) ^ a3);
        st[i + 3] = (xt(a0) ^ a0) ^ a1 ^ a2 ^ xt(a3);
      }
    }
    for (i = 0; i < 16; i++) st[i] ^= rk[16 * r + i];
  }
  return st;
}

function aesCtrDecrypt(keyBytes, counter, data) {
  aesInit();
  var ks = aesRoundKeys(keyBytes), ctr = counter.slice(), out = "", i, j, ksb;
  for (i = 0; i < data.length; i += 16) {
    ksb = aesEncryptBlock(ks, ctr);
    for (j = 0; j < 16 && i + j < data.length; j++) out += String.fromCharCode(data[i + j] ^ ksb[j]);
    for (j = 15; j >= 12; j--) { ctr[j] = (ctr[j] + 1) & 255; if (ctr[j]) break; }
  }
  return out;
}

function hexBytes(h) { var o = [], i; for (i = 0; i < h.length; i += 2) o.push(parseInt(h.substr(i, 2), 16)); return o; }

function vidrockDecrypt(b64u) {
  var t = String(b64u).replace(/-/g, "+").replace(/_/g, "/");
  while (t.length % 4) t += "=";
  var bin = atob(t), i;
  if (bin.length < 29) throw new Error("ciphertext too short");
  var counter = [], data = [];
  for (i = 0; i < 12; i++) counter.push(bin.charCodeAt(i) & 255);
  counter.push(0, 0, 0, 2);
  for (i = 12; i < bin.length - 16; i++) data.push(bin.charCodeAt(i) & 255);
  return aesCtrDecrypt(hexBytes(VIDROCK_KEY_HEX), counter, data);
}

function sourceVidrock(ctx, origin) {
  var path = ctx.type === "movie" ? "movie/" + ctx.id : "tv/" + ctx.id + "/" + ctx.season + "/" + ctx.episode;
  return getJson(origin + "/api/" + path, { "Referer": origin + "/" + path }, 7000, "vidrock api").then(function (r) {
    if (r.status !== 200 || !r.json || typeof r.json !== "object") throw new Error("vidrock api " + r.status);
    var out = [], k;
    for (k in r.json) {
      var v = r.json[k];
      if (!v || !v.url || typeof v.url !== "string") continue;
      var u = "";
      try { u = vidrockDecrypt(v.url); } catch (e) { log("vidrock decrypt failed for", k, String(e && e.message || e)); }
      if (!/^https?:\/\//.test(u)) continue;
      var m = /\/(\d{3,4})\/[^\/]*$/.exec(u.split("?")[0]);
      out.push({
        source: "Vidrock", server: k, lang: v.language || "", url: u,
        headers: { "User-Agent": UA, "Referer": origin + "/", "Origin": origin },
        hint: m ? parseInt(m[1], 10) : 0
      });
    }
    return out;
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// VidSrc (vidsrc.sh -> embed host -> player page -> data api -> wasm decrypt -> generate.php token -> /plai master)
// ---------------------------------------------------------------------------------------------------------------------
function WasmMini(bytes) {
  var b = bytes, p = 8, i, k;
  function leb() { var r = 0, s = 0, c; do { c = b[p++]; r |= (c & 0x7f) << s; s += 7; } while (c & 0x80); return r >>> 0; }
  function sleb() { var r = 0, s = 0, c; do { c = b[p++]; r |= (c & 0x7f) << s; s += 7; } while (c & 0x80); if (s < 32 && (c & 0x40)) r |= (-1 << s); return r | 0; }
  var secs = {};
  while (p < b.length) { var sid = b[p++]; var len = leb(); secs[sid] = { s: p, e: p + len }; p += len; }
  if (secs[2]) throw new Error("wasm imports unsupported");
  var types = [], fts = [], globals = [], exps = {}, bodies = [];
  p = secs[1].s; var nt = leb();
  for (i = 0; i < nt; i++) { p++; var np = leb(); p += np; var nr = leb(); p += nr; types.push({ np: np, nr: nr }); }
  p = secs[3].s; var nf = leb(); for (i = 0; i < nf; i++) fts.push(leb());
  p = secs[5].s; leb(); var mflag = b[p++]; var minPages = leb(); var maxPages = mflag & 1 ? leb() : 65536;
  p = secs[6].s; var ng = leb();
  for (i = 0; i < ng; i++) { p++; p++; p++; globals.push(sleb()); p++; }
  p = secs[7].s; var ne = leb();
  for (i = 0; i < ne; i++) { var l = leb(), nm = ""; for (k = 0; k < l; k++) nm += String.fromCharCode(b[p++]); var kind = b[p++]; var ix = leb(); exps[nm] = { kind: kind, idx: ix }; }
  var mem = new Uint8Array(minPages * 65536);
  p = secs[10].s; var nb = leb();
  for (i = 0; i < nb; i++) {
    var sz = leb(), end = p + sz, nl = leb(), nlocals = 0;
    for (k = 0; k < nl; k++) { nlocals += leb(); p++; }
    var ops = [], ctl = [];
    while (p < end) {
      var op = b[p++], a = 0;
      if (op === 0x02 || op === 0x03 || op === 0x04) { a = b[p++]; ctl.push(ops.length); }
      else if (op === 0x05) { ops[ctl[ctl.length - 1]].els = ops.length; }
      else if (op === 0x0b) { if (ctl.length) ops[ctl.pop()].end = ops.length; }
      else if (op === 0x0c || op === 0x0d) a = leb();
      else if (op === 0x0e) { var n = leb(); a = []; for (k = 0; k <= n; k++) a.push(leb()); }
      else if (op === 0x10) a = leb();
      else if (op === 0x11) { a = leb(); leb(); }
      else if (op >= 0x20 && op <= 0x24) a = leb();
      else if (op >= 0x28 && op <= 0x3e) { leb(); a = leb(); }
      else if (op === 0x3f || op === 0x40) p++;
      else if (op === 0x41) a = sleb();
      else if (op === 0x42 || op === 0x43 || op === 0x44 || op === 0xfc) throw new Error("wasm opcode 0x" + op.toString(16));
      ops.push({ op: op, a: a, end: 0, els: -1 });
    }
    p = end;
    bodies.push({ ops: ops, nlocals: nlocals });
  }
  if (secs[11]) {
    p = secs[11].s;
    var nd = leb();
    for (i = 0; i < nd; i++) {
      if (leb() !== 0) throw new Error("wasm data flag");
      p++; var off = sleb(); p++; var dl = leb();
      for (k = 0; k < dl; k++) mem[off + k] = b[p++];
    }
  }
  function ld32(a) { return (mem[a] | (mem[a + 1] << 8) | (mem[a + 2] << 16) | (mem[a + 3] << 24)) | 0; }
  function st32(a, v) { mem[a] = v & 255; mem[a + 1] = (v >>> 8) & 255; mem[a + 2] = (v >>> 16) & 255; mem[a + 3] = (v >>> 24) & 255; }
  function grow(n) { var old = mem.length / 65536; if (old + n > maxPages) return -1; var nm2 = new Uint8Array((old + n) * 65536); nm2.set(mem); mem = nm2; return old; }
  function call(fi, args) {
    var f = bodies[fi], ty = types[fts[fi]], ops = f.ops, loc = args.slice(), st = [], lab = [], pc = 0, o, x, y, z, q;
    for (q = 0; q < f.nlocals; q++) loc.push(0);
    lab.push({ cont: ops.length - 1, sh: 0, ar: ty.nr, loop: false });
    function br(d) {
      var li = lab.length - 1 - d, L = lab[li];
      if (L.loop) { st.length = L.sh; lab.length = li + 1; pc = L.cont + 1; }
      else { var keep = L.ar ? st[st.length - 1] : 0; st.length = L.sh; if (L.ar) st.push(keep); lab.length = li + 1; pc = L.cont; }
    }
    while (pc < ops.length) {
      o = ops[pc++];
      switch (o.op) {
        case 0x00: throw new Error("wasm unreachable");
        case 0x01: break;
        case 0x02: lab.push({ cont: o.end, sh: st.length, ar: o.a === 0x40 ? 0 : 1, loop: false }); break;
        case 0x03: lab.push({ cont: pc - 1, sh: st.length, ar: 0, loop: true }); break;
        case 0x04: x = st.pop(); lab.push({ cont: o.end, sh: st.length, ar: o.a === 0x40 ? 0 : 1, loop: false }); if (!x) pc = o.els >= 0 ? o.els + 1 : o.end; break;
        case 0x05: pc = lab[lab.length - 1].cont; break;
        case 0x0b: lab.pop(); break;
        case 0x0c: br(o.a); break;
        case 0x0d: if (st.pop()) br(o.a); break;
        case 0x0e: x = st.pop() >>> 0; br(x < o.a.length - 1 ? o.a[x] : o.a[o.a.length - 1]); break;
        case 0x0f: br(lab.length - 1); break;
        case 0x10: { var ct = types[fts[o.a]], av = [], j; for (j = 0; j < ct.np; j++) av.unshift(st.pop()); var rv = call(o.a, av); if (ct.nr) st.push(rv); break; }
        case 0x1a: st.pop(); break;
        case 0x1b: z = st.pop(); y = st.pop(); x = st.pop(); st.push(z ? x : y); break;
        case 0x20: st.push(loc[o.a]); break;
        case 0x21: loc[o.a] = st.pop(); break;
        case 0x22: loc[o.a] = st[st.length - 1]; break;
        case 0x23: st.push(globals[o.a]); break;
        case 0x24: globals[o.a] = st.pop(); break;
        case 0x28: x = (st.pop() >>> 0) + o.a; st.push(ld32(x)); break;
        case 0x2d: x = (st.pop() >>> 0) + o.a; st.push(mem[x]); break;
        case 0x36: y = st.pop(); x = (st.pop() >>> 0) + o.a; st32(x, y); break;
        case 0x3a: y = st.pop(); x = (st.pop() >>> 0) + o.a; mem[x] = y & 255; break;
        case 0x3f: st.push(mem.length / 65536); break;
        case 0x40: st.push(grow(st.pop())); break;
        case 0x41: st.push(o.a); break;
        case 0x45: st.push(st.pop() === 0 ? 1 : 0); break;
        case 0x46: y = st.pop(); x = st.pop(); st.push(x === y ? 1 : 0); break;
        case 0x47: y = st.pop(); x = st.pop(); st.push(x !== y ? 1 : 0); break;
        case 0x48: y = st.pop(); x = st.pop(); st.push(x < y ? 1 : 0); break;
        case 0x49: y = st.pop(); x = st.pop(); st.push((x >>> 0) < (y >>> 0) ? 1 : 0); break;
        case 0x4a: y = st.pop(); x = st.pop(); st.push(x > y ? 1 : 0); break;
        case 0x4b: y = st.pop(); x = st.pop(); st.push((x >>> 0) > (y >>> 0) ? 1 : 0); break;
        case 0x4c: y = st.pop(); x = st.pop(); st.push(x <= y ? 1 : 0); break;
        case 0x4d: y = st.pop(); x = st.pop(); st.push((x >>> 0) <= (y >>> 0) ? 1 : 0); break;
        case 0x4e: y = st.pop(); x = st.pop(); st.push(x >= y ? 1 : 0); break;
        case 0x4f: y = st.pop(); x = st.pop(); st.push((x >>> 0) >= (y >>> 0) ? 1 : 0); break;
        case 0x67: st.push(Math.clz32(st.pop())); break;
        case 0x6a: y = st.pop(); x = st.pop(); st.push((x + y) | 0); break;
        case 0x6b: y = st.pop(); x = st.pop(); st.push((x - y) | 0); break;
        case 0x6c: y = st.pop(); x = st.pop(); st.push(Math.imul(x, y)); break;
        case 0x6d: y = st.pop(); x = st.pop(); if (!y) throw new Error("wasm div0"); st.push((x / y) | 0); break;
        case 0x6e: y = st.pop(); x = st.pop(); if (!y) throw new Error("wasm div0"); st.push(((x >>> 0) / (y >>> 0)) | 0); break;
        case 0x6f: y = st.pop(); x = st.pop(); if (!y) throw new Error("wasm div0"); st.push((x % y) | 0); break;
        case 0x70: y = st.pop(); x = st.pop(); if (!y) throw new Error("wasm div0"); st.push(((x >>> 0) % (y >>> 0)) | 0); break;
        case 0x71: y = st.pop(); x = st.pop(); st.push(x & y); break;
        case 0x72: y = st.pop(); x = st.pop(); st.push(x | y); break;
        case 0x73: y = st.pop(); x = st.pop(); st.push(x ^ y); break;
        case 0x74: y = st.pop(); x = st.pop(); st.push(x << (y & 31)); break;
        case 0x75: y = st.pop(); x = st.pop(); st.push(x >> (y & 31)); break;
        case 0x76: y = st.pop(); x = st.pop(); st.push((x >>> (y & 31)) | 0); break;
        case 0x77: y = st.pop(); x = st.pop(); y &= 31; st.push(((x << y) | (x >>> (32 - y))) | 0); break;
        case 0x78: y = st.pop(); x = st.pop(); y &= 31; st.push(((x >>> y) | (x << (32 - y))) | 0); break;
        default: throw new Error("wasm opcode 0x" + o.op.toString(16));
      }
    }
    return ty.nr ? st[st.length - 1] | 0 : 0;
  }
  this.decrypt = function (enc) {
    var ptr = call(exps.alloc.idx, [enc.length]) >>> 0;
    mem.set(enc, ptr);
    var n = call(exps.decrypt.idx, [ptr, enc.length]), out = "", j;
    for (j = 0; j < n; j++) out += String.fromCharCode(mem[ptr + 12 + j]);
    return out;
  };
}

function b64Bytes(s) {
  var bin = atob(String(s).replace(/-/g, "+").replace(/_/g, "/")), out = new Uint8Array(bin.length), i;
  for (i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function unescapeJsonUrl(s) { return String(s).replace(/\\u0026/g, "&").replace(/\\\//g, "/"); }

function sourceVidsrc(ctx, origin) {
  var path = ctx.type === "movie" ? "movie/" + ctx.id : "tv/" + ctx.id + "/" + ctx.season + "/" + ctx.episode;
  var q = "type=" + ctx.type + "&id=" + ctx.id + (ctx.type === "tv" ? "&season=" + ctx.season + "&episode=" + ctx.episode : "") + "&po=" + encodeURIComponent(SITE);
  var base = "", apiJson = null, hosts = null;
  return getJson(origin + "/vs_src.php?" + q, { "Referer": origin + "/embed/" + path }, 6000, "vidsrc src").then(function (r) {
    if (!r.json || !r.json.src) throw new Error("vidsrc src " + r.status + " " + (r.json && r.json.error || ""));
    base = originOf(r.json.src);
    return getText(r.json.src, { "Referer": origin + "/" }, 6000, "vidsrc embed");
  }).then(function (r) {
    var m = /"playerUrl":"([^"]+)"/.exec(r.text);
    if (!m) throw new Error("vidsrc embed " + r.status + ": no playerUrl");
    return getText(base + unescapeJsonUrl(m[1]), { "Referer": base + "/" }, 6000, "vidsrc player");
  }).then(function (r) {
    var tok = /"apiToken":"([^"]+)"/.exec(r.text), api = /"api":"([^"]+)"/.exec(r.text), sb = /"streamBase":"([^"]+)"/.exec(r.text);
    if (!tok || !(api || sb)) {
      var gr = /"gateReason":"([^"]*)"/.exec(r.text);
      throw new Error("vidsrc player " + r.status + ": no apiToken (gated" + (gr ? ": " + gr[1] : "") + ")");
    }
    var url = api ? unescapeJsonUrl(api[1]) : unescapeJsonUrl(sb[1]) + "&season=" + ctx.season + "&episode=" + ctx.episode + "&stream_urls";
    url += (url.indexOf("?") > -1 ? "&" : "?") + "api_token=" + encodeURIComponent(tok[1]);
    return getJson(url, { "Referer": base + "/", "Origin": base }, 6000, "vidsrc api");
  }).then(function (r) {
    var d = r.json && r.json.data;
    if (!d || !d.stream_urls) throw new Error("vidsrc api " + r.status + ": no stream_urls");
    apiJson = r.json;
    if (typeof d.stream_urls !== "string") return d.stream_urls;
    var vs = r.json.vs;
    if (!vs) throw new Error("vidsrc api: encrypted without vs");
    var enc = b64Bytes(d.stream_urls);
    if (vs.wasm) return new WasmMini(b64Bytes(vs.wasm)).decrypt(enc).split("\n");
    return getBytes(vs.wasm_url, { "Referer": base + "/" }, 6000, "vidsrc wasm").then(function (w) {
      if (w.status !== 200 || w.bytes.length < 64) throw new Error("vidsrc wasm " + w.status);
      return new WasmMini(w.bytes).decrypt(enc).split("\n");
    });
  }).then(function (urls) {
    urls = urls.filter(function (u) { return /^https?:\/\//.test(u); });
    if (!urls.length) throw new Error("vidsrc: no urls");
    var host = originOf(urls[0]), gen = apiJson.gen_token || "";
    return getText(host + "/generate.php?api_token=" + encodeURIComponent(gen), { "Referer": base + "/", "Origin": base }, 6000, "vidsrc token").then(function (t) {
      var tk = (t.text || "").replace(/^\s+|\s+$/g, "");
      if (tk.charAt(0) === "\"" || tk.charAt(0) === "{") { try { var tj = JSON.parse(tk); tk = typeof tj === "string" ? tj : (tj.token || tj.data || ""); } catch (e) {} }
      if (t.status !== 200 || !tk) throw new Error("vidsrc token " + t.status);
      var out = [];
      urls.forEach(function (u, i) {
        var pm = /\/(?:plp|pl|pla|pli|plai)\/([A-Za-z0-9_-]{40,160})/.exec(u);
        if (!pm) return;
        out.push({
          source: "VidSrc", server: urls.length > 1 ? "#" + (i + 1) : "", lang: "", 
          url: originOf(u) + "/plai/" + pm[1] + "/master.m3u8?token=" + encodeURIComponent(tk),
          headers: { "User-Agent": UA, "Referer": base + "/", "Origin": base }, hint: 0
        });
      });
      return out;
    });
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// subtitles (vidrock's open subtitle index, keyed by TMDB id)
// ---------------------------------------------------------------------------------------------------------------------
function englishSubtitles(ctx) {
  var path = ctx.type === "movie" ? "movie/" + ctx.id : "tv/" + ctx.id + "/" + ctx.season + "/" + ctx.episode;
  function pick(list) {
    var i;
    if (!list || !list.length) return null;
    for (i = 0; i < list.length; i++) if (list[i] && list[i].label === "English" && /^https?:\/\//.test(list[i].file || "")) return list[i].file;
    return null;
  }
  return getJson(SUB_API + "/v2/" + path, {}, 2500, "subs v2").then(function (r) {
    var f = pick(r.json);
    if (f) return f;
    return getJson(SUB_API + "/v1/" + path, {}, 2500, "subs v1").then(function (r1) { return pick(r1.json); });
  }).then(function (f) { return f ? [{ url: f, lang: "en", label: "English" }] : []; }, function () { return []; });
}

// ---------------------------------------------------------------------------------------------------------------------
// orchestration
// ---------------------------------------------------------------------------------------------------------------------
var hostCache = null;
function resolveHosts(ctx) {
  if (hostCache && Date.now() - hostCache.t < HOSTS_MS) return Promise.resolve(hostCache.hosts);
  var url = SITE + "/api/catalog/playback/" + ctx.type + "/" + ctx.id + (ctx.type === "tv" ? "?season=" + ctx.season + "&episode=" + ctx.episode : "");
  return getJson(url, { "Referer": SITE + "/" }, 2500, "cuebox playback").then(function (r) {
    var hosts = { vidrock: DEFAULT_HOSTS.vidrock, vidsrc: DEFAULT_HOSTS.vidsrc }, embeds = r.json && r.json.embeds, found = false;
    if (embeds && embeds.length) {
      embeds.forEach(function (e) {
        var o = e && e.src ? originOf(e.src) : "";
        if (/^https:\/\//.test(o) && (e.id === "vidrock" || e.id === "vidsrc")) { hosts[e.id] = o; found = true; }
      });
    }
    if (found) hostCache = { t: Date.now(), hosts: hosts };
    return hosts;
  }).then(null, function () { return { vidrock: DEFAULT_HOSTS.vidrock, vidsrc: DEFAULT_HOSTS.vidsrc }; });
}

function resolveTitle(ctx) {
  return getJson(SITE + "/api/catalog/title/" + ctx.type + "/" + ctx.id, { "Referer": SITE + "/" }, 2500, "cuebox title").then(function (r) {
    if (r.status === 404) return { missing: true };
    var it = r.json && r.json.item;
    return it && it.title ? { title: String(it.title), year: it.year ? String(it.year) : "" } : { };
  }).then(null, function () { return { }; });
}

var cache = {};

function collectUntil(tasks, ms) {
  return new Promise(function (resolve) {
    var done = 0, fin = false, timer = null;
    function finish() { if (!fin) { fin = true; if (timer !== null && typeof clearTimeout === "function") clearTimeout(timer); resolve(); } }
    function tick() { done++; if (done >= tasks.length) finish(); }
    if (!tasks.length) { finish(); return; }
    tasks.forEach(function (t) { t.then(tick, tick); });
    if (typeof setTimeout === "function" && !fin) timer = setTimeout(finish, ms);
  });
}

function langRank(l) { return /^english$/i.test(l) || !l ? 0 : 1; }

function buildStreams(found, ctx, titleInfo, subs) {
  var base = (titleInfo.title ? titleInfo.title + (titleInfo.year ? " (" + titleInfo.year + ")" : "") : "Cuebox") + (ctx.type === "tv" ? " S" + ctx.season + "E" + ctx.episode : "");
  var seen = {}, list = [], bestPerLang = {}, i, order = { "VidSrc": 0, "Vidrock": 1 };
  found.sort(function (a, b) {
    return langRank(a.lang) - langRank(b.lang) || qualityNum(b.probe.quality) - qualityNum(a.probe.quality) || a.probe.prefix - b.probe.prefix ||
      order[a.source] - order[b.source] || (a.server < b.server ? -1 : a.server > b.server ? 1 : 0);
  });
  for (i = 0; i < found.length; i++) {
    var f = found[i], dupKey = f.source + "|" + f.lang + "|" + f.probe.sig;
    if (seen[f.url] || seen[dupKey]) continue;
    seen[f.url] = 1; seen[dupKey] = 1;
    // other audio languages: keep only the best server per language
    if (langRank(f.lang)) { if (bestPerLang[f.lang]) continue; bestPerLang[f.lang] = 1; }
    list.push(f);
  }
  var streams = list.slice(0, MAX_STREAMS).map(function (f) {
    var size = f.probe.w && f.probe.h ? f.probe.w + "x" + f.probe.h : "";
    var detail = [f.lang, size, f.probe.codec === "hevc" ? "HEVC" : "H.264", f.probe.container === "fmp4" ? "fMP4" : "TS"].filter(function (x) { return x; }).join(" - ");
    var label = f.source + (f.server ? " " + f.server : "");
    return {
      name: "Cuebox - " + label + " " + f.probe.quality,
      title: base + "\n" + label + " - " + detail,
      url: f.url,
      quality: f.probe.quality,
      size: "",
      headers: f.headers,
      subtitles: subs
    };
  });
  if (streams.length) {
    var auto = {}, k;
    for (k in streams[0]) auto[k] = streams[0][k];
    auto.name = "Cuebox - Auto (Best) " + streams[0].quality;
    streams.unshift(auto);
  }
  return streams;
}

function run(ctx) {
  var found = [], notes = [], titleInfo = {};
  return Promise.all([resolveTitle(ctx), resolveHosts(ctx)]).then(function (r) {
    titleInfo = r[0];
    if (titleInfo.missing) return null;
    var hosts = r[1];
    function candidates(srcP) {
      return srcP.then(function (list) {
        return collectUntil(list.map(function (c) {
          return probeHls(c.url, c.headers, c.hint).then(function (pr) { c.probe = pr; found.push(c); }, function (e) { notes.push(c.source + " " + c.server + ": " + String(e && e.message || e)); });
        }), BUDGET_MS);
      }, function (e) { notes.push("source failed: " + String(e && e.message || e)); });
    }
    var subsP = englishSubtitles(ctx);
    var tasks = [candidates(sourceVidrock(ctx, hosts.vidrock)), candidates(sourceVidsrc(ctx, hosts.vidsrc))];
    return Promise.all([collectUntil(tasks, BUDGET_MS), subsP]);
  }).then(function (r) {
    if (!r) return { streams: [], missing: true, notes: notes };
    return { streams: buildStreams(found.slice(), ctx, titleInfo, r[1]), notes: notes };
  });
}

function getStreams(tmdbId, mediaType, season, episode) {
  try {
    var id = String(tmdbId == null ? "" : tmdbId).replace(/^\s+|\s+$/g, "");
    var type = mediaType === "tv" || mediaType === "series" ? "tv" : mediaType === "movie" ? "movie" : "";
    if (!/^\d{1,9}$/.test(id) || !type) return Promise.resolve([]);
    var s = parseInt(season, 10), e = parseInt(episode, 10);
    if (type === "tv") { if (!(s >= 0)) s = 1; if (!(e >= 1)) e = 1; }
    var ctx = { type: type, id: id, season: type === "tv" ? s : 0, episode: type === "tv" ? e : 0 };
    var key = type + ":" + id + ":" + ctx.season + ":" + ctx.episode, hit = cache[key];
    if (hit && Date.now() - hit.t < CACHE_MS) return Promise.resolve(hit.streams);
    var t0 = Date.now();
    return withTimeout(run(ctx), 5200, null, "response budget").then(function (r) {
      log(key, r.streams.length, "streams in", Date.now() - t0, "ms", r.notes.length ? "| " + r.notes.join(" | ") : "");
      if (r.streams.length || r.missing) cache[key] = { t: Date.now(), streams: r.streams };
      return r.streams;
    }).then(null, function (err) {
      log("failed:", String(err && err.message || err));
      return [];
    });
  } catch (err) {
    log("failed:", String(err && err.message || err));
    return Promise.resolve([]);
  }
}

if (typeof module !== "undefined" && module.exports) module.exports = { getStreams: getStreams, _internals: { WasmMini: WasmMini, vidrockDecrypt: vidrockDecrypt, tsVideoInfo: tsVideoInfo, tsSync: tsSync, qualityOf: qualityOf } };
else { global.getStreams = getStreams; }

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
    return Promise.race([req, new Promise(function (res) { setTimeout(function () { res(null); }, 800); })]);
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
  function withinResponseBudget(p, ms, fallback) {
    if (typeof setTimeout !== 'function') return Promise.resolve(p);
    return new Promise(function (resolve) {
      var done = false;
      var timer = setTimeout(function () { done = true; resolve(fallback); }, ms);
      Promise.resolve(p).then(function (value) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(value);
      }, function () {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(fallback);
      });
    });
  }
  function getStreams() {
    var work;
    try { work = Promise.resolve(inner.apply(null, arguments)).then(resolveAuto).then(apply); }
    catch (e) { work = Promise.resolve([]); }
    return withinResponseBudget(work, 6400, []);
  }
  if (hasModule) module.exports = { getStreams: getStreams, onSettings: onSettings };
  else { global.getStreams = getStreams; global.onSettings = onSettings; }
})();

// ---- [HDMovie2] logging wrapper (kept from the old hdmovie2.js) ----
var __cueboxCore = module.exports.getStreams;
var __cueboxOnSettings = module.exports.onSettings;

function getCueboxStreams(tmdbId, mediaType, season, episode) {
  console.log(`[HDMovie2] Fetching streams for TMDB ID: ${tmdbId}, Type: ${mediaType}` + (mediaType === "tv" ? `, Season: ${season}, Episode: ${episode}` : ""));
  const args = [tmdbId, mediaType, season, episode];
  return diagnostics.run(function () { return __cueboxCore(tmdbId, mediaType, season, episode); }, args)
    .then(function (streams) {
      var list = Array.isArray(streams) ? streams : [];
      console.log(`[HDMovie2] ${tmdbId} streams ready: ${list.length}`);
      return list;
    })
    .catch(function (error) {
      console.log(`[HDMovie2] Error: ${error && error.message ? error.message : error}`);
      console.log(`[HDMovie2] ${tmdbId} streams ready: 0`);
      return [];
    });
}

module.exports = {
  getCueboxStreams: getCueboxStreams,
  getStreams: getCueboxStreams,
  onSettings: __cueboxOnSettings,
};
