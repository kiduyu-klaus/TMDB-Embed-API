'use strict';

/**
 * vidly-embed.js
 * ============================================================================
 * Fetch m3u8 stream sources + subtitles from a vidly.pro EMBED url.
 *
 * ENTRY POINT
 * ---------------------------------------------------------------------------
 *   async function getStreams(tmdbId, mediaType = "movie", season = null, episode = null)
 *
 *   getStreams("1010581")                     -> movie streams
 *   getStreams("1396", "tv", 1, 1)            -> tv episode streams
 *
 * It resolves the vidly.pro page for the given TMDB id, probes every provider
 * exposed by the page, resolves each provider stream to its playable manifest
 * and returns a normalised, flat list of stream objects:
 *
 *   {
 *     name: "Vidly - Singularity [1080p]",
 *     title: "Singularity [1080p]",
 *     url: "https://img.rousav.tech/media/<id>/index.m3u8",
 *     quality: "1080p",
 *     provider: "singularity",
 *     headers: { "User-Agent": "...", "Referer": "https://vidly.pro/", "Origin": "https://vidly.pro" },
 *     format: "hls",
 *     subtitles: [ { lang, language, url, id, label, mimeType, headers } ],
 *     language: "Original",
 *     mimeType: "application/vnd.apple.mpegurl"
 *   }
 *
 * WHAT WAS TRACED (live, https://vidly.pro/movie/1010581)
 * -----------------------------------------------------------------------
 * vidly.pro is a Next.js App Router app. The route group is "(embed)", so the
 * public embed page is:
 *      https://vidly.pro/movie/<tmdbId>
 *      https://vidly.pro/tv/<tmdbId>/<season>/<episode>
 *
 * The server component serialises the <Player> props into the React flight
 * payload (self.__next_f.push([1,"..."])). Two of them matter:
 *
 *      sealed : "v1.<base64url>"  encrypted JSON  -> { provider, servers, streams }
 *      token  : "<session token>" used by /api/sources
 *
 * `sealed` layout is  "v1." + base64url( 12-byte key || ciphertext ).
 * The ciphertext is decrypted with a XTEA-style block cipher whose four 32-bit
 * round keys are derived from the key bytes with FNV-1a over a static salt.
 * The SAME codec decrypts the body of GET /api/sources.
 *
 *      GET /api/sources?kind=movie&provider=<id>&t=<token>&tmdb=<id>
 *      -> 200, body is another v1.* blob: { streams:[{url,type,quality,label,
 *         language,subtitles:[{url,lang,label}]}] }
 *
 *      GET /api/subtitles?kind=movie&tmdb=<id>
 *      -> { subtitles:[{url,lang,label,group,source}] }   (external catalogue)
 *
 * THE THREE EMBED / STREAM URL FORMS AND HOW EACH ONE RESOLVES
 * -----------------------------------------------------------------------
 *  A) DIRECT MASTER  (provider "singularity" / Edge)
 *     https://img.rousav.tech/media/<mediaId>/index.m3u8
 *     -> #EXTM3U master: 3 video variants, 13 #EXT-X-MEDIA:AUDIO renditions and
 *        40 #EXT-X-MEDIA:SUBTITLES renditions (each a media playlist of .vtt
 *        segments).  The CDN has HOTLINK PROTECTION: requests without
 *        `Referer: https://vidly.pro/` are answered 404.
 *
 *  B) PATH-TOKEN PROXY  (provider "citadel")
 *     https://proxy.streamrip.fun/m/<token>
 *     -> a MEDIA playlist (not a master): #EXTINF segments at "/s/<token>" on the
 *        same origin.  These urls are SHORT-LIVED - a stale one answers
 *        {"ok":false,"error":"invalid or expired"}, so always fetch
 *        /api/sources first and use the url immediately.
 *        Each stream also carries `subtitles:[{url,lang,label}]` pointing at a
 *        plain .vtt sidecar (no playlist, no hotlink protection).
 *
 *  C) ?url= WRAPPER  (provider "prism")
 *     https://<proxy-host>/?url=<urlencoded upstream master.m3u8>
 *     The upstream is a CloudFront signed url (Key-Pair-Id / Signature).  The
 *     wrapper forwards the request unsigned, so it currently answers
 *     "502 Upstream manifest returned 404/403" and the inner url answers
 *     403 MissingKey / MissingSignature.  The wrapper is therefore resolved
 *     with a candidate list (wrapper first, then inner) and the failure is
 *     reported per candidate instead of being swallowed.
 *     IMPORTANT: the `subtitles:[...]` sidecars of a prism stream ARE signed
 *     properly and download fine (200, application/x-subrip) - they are the
 *     usable subtitle source for that provider.
 *
 * SUBTITLE SOURCES, IN ORDER OF RELIABILITY
 * -----------------------------------------------------------------------
 *   1. embedded HLS renditions  (#EXT-X-MEDIA:TYPE=SUBTITLES -> .m3u8 -> .vtt)
 *      clean, cue-numbered WebVTT.  They are media playlists: a single-segment
 *      playlist IS the complete .vtt file, so its segment url is handed out
 *      unchanged; a multi-segment playlist is merged into one WebVTT document
 *      and exposed as a `data:text/vtt` url.
 *   2. sidecar tracks on the stream object (`subtitles:[{url,lang,label}]`)
 *      plain .vtt (citadel) or signed .srt (prism) - passed through as-is.
 *   3. the site catalogue GET /api/subtitles (cache.vdrk.site)
 *      note: these files sometimes carry injected promo cues, which
 *      `stripPromos` (default ON) removes.
 *
 * USAGE
 *   ESM:
 *     import { getStreams } from "./vidly-embed.js";
 *     const streams = await getStreams("1010581");
 *     const streams = await getStreams("1396", "tv", 1, 1);
 *
 *   CommonJS (./vidly-embed.cjs):
 *     const { getStreams } = require("./vidly-embed.cjs");
 *     const streams = await getStreams("1010581");
 *
 *   node vidly-embed.js https://vidly.pro/movie/1010581
 *   node vidly-embed.js https://vidly.pro/movie/1010581 --json
 *   node vidly-embed.js https://vidly.pro/movie/1010581 --getstreams
 *   node vidly-embed.js https://vidly.pro/movie/1010581 --servers
 *   node vidly-embed.js https://vidly.pro/movie/1010581 --subtitle en
 *   node vidly-embed.js https://vidly.pro/movie/1010581 --save ./out
 *   node vidly-embed.js "https://proxy.streamrip.fun/m/<token>" --json
 *   node vidly-embed.js "https://img.rousav.tech/media/<id>/index.m3u8" --json
 *
 * PERFORMANCE
 *   The page, every provider's /api/sources, every manifest and every
 *   subtitle rendition are fetched concurrently, and the resolved subtitle
 *   renditions are cached per process.
 *
 * No dependencies. Runs in Node >= 18 and in the browser (the same file is
 * usable as a <script type="module"> - it exposes `window.VidlyEmbed`).
 */

"use strict";

/* ==================================================================== *
 * 0. Constants
 * ==================================================================== */

const ORIGIN = "https://vidly.pro";
const SITE_NAME = "Vidly";
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

/** Headers the hotlink-protected CDN demands. */
const CDN_HEADERS = { referer: ORIGIN + "/", origin: ORIGIN };

/** The same headers, shaped for the public stream objects (title-case). */
const PUBLIC_HEADERS = {
  "User-Agent": UA,
  Referer: ORIGIN + "/",
  Origin: ORIGIN,
};

/** CloudFront signed-url parameters carried by the ?url= wrapper form. */
const SIGN_KEYS = ["Policy", "Signature", "Key-Pair-Id"];

/** Conservative patterns for injected promo/advert cues. */
const PROMO_PATTERNS = [
  /visit\s+\S*\.?\s*to\s+watch\s+all\b/i,
  /\bwatch\s+all\s+sports\b/i,
  /\blive\s?streams?\s+and\s+highlights\b/i,
  /\b(?:free\s+)?(?:download|stream)\s+.{0,24}\b(?:apk|app|mobile)\b/i,
];

/** How many embedded HLS subtitle renditions are merged per stream. */
const MAX_EMBEDDED_SUBTITLES = 10;

/** Upper size of a merged WebVTT payload exposed as a data: url. */
const MAX_MERGED_SUBTITLE_BYTES = 1_500_000;

/* ==================================================================== *
 * 1. The `v1.*` sealed-payload codec
 * ==================================================================== */

/** Static salt used to expand the payload key into XTEA round keys. */
const SEAL_SALT = "vY7#qL2!mZ9@wK4$";

/** base64url -> Uint8Array */
function b64urlToBytes(str) {
  const t = atob(str.replace(/-/g, "+").replace(/_/g, "/"));
  const s = new Uint8Array(t.length);
  for (let i = 0; i < t.length; i++) s[i] = t.charCodeAt(i);
  return s;
}

/** FNV-1a expansion of the 12-byte key into four uint32 round keys. */
function deriveRoundKeys(keyBytes) {
  const keys = [];
  for (let s = 0; s < 4; s++) {
    let n = (0x811c9dc5 ^ (0x9e3779b9 * s)) >>> 0;
    for (let e = 0; e < SEAL_SALT.length; e++) {
      n = Math.imul(n ^ SEAL_SALT.charCodeAt(e), 0x1000193) >>> 0;
    }
    for (let t = 0; t < keyBytes.length; t++) {
      n = Math.imul(n ^ keyBytes[t], 0x1000193) >>> 0;
    }
    keys.push(n);
  }
  return keys;
}

/**
 * Decrypt a `v1.*` payload into a plain object.
 * Used for BOTH the page `sealed` prop and the /api/sources response body.
 * @param {string} payload
 */
function unseal(payload) {
  if (typeof payload !== "string" || !payload.startsWith("v1.")) {
    throw new Error("bad payload: expected a string starting with 'v1.'");
  }
  const raw = b64urlToBytes(payload.slice(3));
  const key = raw.subarray(0, 12);
  const ct = Uint8Array.from(raw.slice(12));

  let [s, n, l, a] = deriveRoundKeys(key);
  let r = 0;
  for (let t = 0; t < ct.length; t++) {
    if ((3 & t) === 0) {
      l >>>= 0;
      a >>>= 0;
      let e = ((s >>> 0) + (n >>> 0)) | 0;
      s = n ^ (n >>> 9);
      n = (l + (l << 3)) | 0;
      l = (((l << 21) | (l >>> 11)) + (e = (e + (a = (a + 1) | 0)) | 0)) | 0;
      r = e >>> 0;
    }
    ct[t] ^= (r >>> ((3 & t) * 8)) & 255;
  }
  return JSON.parse(new TextDecoder().decode(ct));
}

/* ==================================================================== *
 * 2. HTTP
 * ==================================================================== */

let requestSequence = 0;
const REQUEST_TIMEOUT_MS = 6_000;

/**
 * Fetch wrapper used by every network request in this module.
 * Logs the exact URL before sending and the response status after receiving it.
 */
async function loggedFetch(url, options = {}) {
  const requestId = ++requestSequence;
  const method = String(options.method || "GET").toUpperCase();
  const started = Date.now();
  const controller = new AbortController();
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, REQUEST_TIMEOUT_MS);
  console.log(`[vidly][request ${requestId}] ${method} ${url}`);

  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    const elapsed = Date.now() - started;
    const finalUrl = response.url && response.url !== url ? ` finalUrl=${response.url}` : "";
    console.log(
      `[vidly][response ${requestId}] ${response.status} ${response.statusText || ""}` +
      ` ${method} ${url} (${elapsed}ms)${finalUrl}`
    );
    return response;
  } catch (error) {
    const elapsed = Date.now() - started;
    if (timedOut) {
      const timeoutError = new Error(`request timeout after ${REQUEST_TIMEOUT_MS}ms: ${url}`);
      timeoutError.code = "ETIMEDOUT";
      timeoutError.url = url;
      console.error(
        `[vidly][timeout ${requestId}] ${method} ${url} (${elapsed}ms): ` +
        `exceeded ${REQUEST_TIMEOUT_MS}ms`
      );
      throw timeoutError;
    }
    console.error(
      `[vidly][network-error ${requestId}] ${method} ${url} (${elapsed}ms): ${error.message}`
    );
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * GET a URL with the headers the site / CDN expect.
 * @param {string} url
 * @param {{headers?:object}} [opts]
 * @returns {Promise<string>}
 */
async function httpGet(url, opts = {}) {
  const res = await loggedFetch(url, {
    headers: { "user-agent": UA, accept: "*/*", ...(opts.headers || {}) },
    redirect: "follow",
  });
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status} for ${url}`);
    err.status = res.status;
    err.url = url;
    throw err;
  }
  return res.text();
}

/**
 * fetch() with a short retry loop.
 *
 * The origin occasionally resets a TLS connection while several providers are
 * queried in parallel, and a 5xx is worth one more attempt - without this a
 * transient hiccup silently drops a whole provider.
 *
 * @param {string} url
 * @param {object} [opts]
 * @param {number} [attempts]
 */
async function fetchRetry(url, opts = {}, attempts = 3) {
  let lastErr = null;
  for (let i = 0; i < attempts; i++) {
    if (i) await new Promise((r) => setTimeout(r, 300 * i));
    try {
      const res = await loggedFetch(url, opts);
      if (res.status >= 500 && i < attempts - 1) {
        lastErr = new Error(`HTTP ${res.status} for ${url}`);
        try {
          await res.text();
        } catch {
          /* the body is irrelevant for a retry */
        }
        continue;
      }
      return res;
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error(`request failed: ${url}`);
}

/** GET and return the response, throwing on non-2xx. */
async function httpGetRes(url, opts = {}) {
  const res = await loggedFetch(url, {
    headers: { "user-agent": UA, accept: "*/*", ...(opts.headers || {}) },
    redirect: "follow",
  });
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status} for ${url}`);
    err.status = res.status;
    err.url = url;
    throw err;
  }
  return res;
}

/* ==================================================================== *
 * 3. Target parsing
 * ==================================================================== */

/**
 * Turn a vidly.pro url (or a bare TMDB id) into a media descriptor.
 * @param {string} input
 */
function parseTarget(input) {
  let url = String(input).trim();

  if (/^\d+$/.test(url)) {
    return {
      kind: "movie",
      tmdbId: url,
      season: null,
      episode: null,
      url: `${ORIGIN}/movie/${url}`,
    };
  }
  if (!/^https?:\/\//i.test(url)) {
    url = ORIGIN + (url.startsWith("/") ? "" : "/") + url;
  }

  const u = new URL(url);
  const seg = u.pathname.split("/").filter(Boolean);

  // /movie/<tmdbId>  |  /tv/<tmdbId>/<season>/<episode>
  if (seg[0] === "movie" && seg[1]) {
    return { kind: "movie", tmdbId: seg[1], season: null, episode: null, url: u.origin + u.pathname };
  }
  if (seg[0] === "tv" && seg[1]) {
    return {
      kind: "tv",
      tmdbId: seg[1],
      season: seg[2] ?? null,
      episode: seg[3] ?? null,
      url: u.origin + u.pathname,
    };
  }
  throw new Error(`unsupported URL shape: ${u.pathname}`);
}

/** True when the string looks like a vidly.pro page url. */
function isVidlyPage(url) {
  try {
    const u = new URL(url);
    return u.hostname.replace(/^www\./, "") === "vidly.pro" && /^\/(movie|tv)\//.test(u.pathname);
  } catch {
    return false;
  }
}

/**
 * Build the media descriptor for the getStreams entry point.
 *
 * @param {string|number} tmdbId
 * @param {string} mediaType   "movie" | "tv"
 * @param {number|string|null} season
 * @param {number|string|null} episode
 */
function buildTarget(tmdbId, mediaType = "movie", season = null, episode = null) {
  const id = String(tmdbId ?? "").trim();
  if (!/^\d+$/.test(id)) {
    throw new Error(`getStreams: invalid tmdbId "${tmdbId}" - expected a numeric TMDB id`);
  }

  const kind = /^(tv|series|show|episode)s?$/i.test(String(mediaType ?? "movie")) ? "tv" : "movie";

  if (kind === "tv") {
    const s = Number(season ?? 1);
    const e = Number(episode ?? 1);
    if (!Number.isFinite(s) || !Number.isFinite(e)) {
      throw new Error("getStreams: a tv request needs numeric season and episode");
    }
    return {
      kind: "tv",
      tmdbId: id,
      season: s,
      episode: e,
      url: `${ORIGIN}/tv/${id}/${s}/${e}`,
    };
  }

  return { kind: "movie", tmdbId: id, season: null, episode: null, url: `${ORIGIN}/movie/${id}` };
}

/**
 * Next.js may serialize a large string as a React Flight reference such as
 * `sealed:"$15"`, with the actual value emitted in later script chunks:
 * `15:Tbe4a,` followed by the 0xbe4a-byte string. Reassemble those chunks.
 * @param {string} html
 * @returns {string}
 */
function resolveFlightString(html, reference) {
  if (!reference || !reference.startsWith("$")) return reference;
  const id = reference.slice(1);
  const chunks = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)]
    .map((match) => match[1])
    .map((body) => body.match(/self\.__next_f\.push\(\[1,"([\s\S]*?)"\]\)/)?.[1] || "")
    .filter(Boolean);
  const flight = chunks.join("");
  const marker = flight.match(new RegExp(`${id}:T([0-9a-f]+),`));
  if (!marker) throw new Error(`could not resolve React Flight string ${reference}`);
  const start = marker.index + marker[0].length;
  const length = Number.parseInt(marker[1], 16);
  const value = flight.slice(start, start + length);
  if (value.length !== length) {
    throw new Error(`truncated React Flight string ${reference}`);
  }
  return value;
}

/**
 * Pull the <Player> props out of the Next.js flight payload.
 * @param {string} html
 */
function extractProps(html) {
  const sealedMatch = html.match(/\\?"sealed\\?":\\?"(\$[0-9a-z]+|v1\.[^"\\]+)/i);
  // The page now ships `sealed: null` and the client bootstraps the payload
  // via GET /api/sources?provider=&t=<token>. Keep the page prop as a fallback.
  const sealed = sealedMatch && sealedMatch[1] !== "null"
    ? resolveFlightString(html, sealedMatch[1])
    : null;
  const token = html.match(/\\?"token\\?":\\?"([^"\\]+)/);
  const media = html.match(/\\?"media\\?":\\?{(\\?"kind\\?":\\?"[^"\\]+)/);
  const title = html.match(/\\?"title\\?":\\?"((?:[^"\\]|\\.)*?)\\?"/);
  const year = html.match(/\\?"year\\?":\\?"([^"\\]*)/);

  return {
    sealed,
    token: token ? token[1] : null,
    kind: media ? media[1].match(/\\?"kind\\?":\\?"([^"\\]+)/)?.[1] : null,
    title: title ? title[1].replace(/\\"/g, '"') : null,
    year: year ? year[1] : null,
  };
}

/**
 * Fetch the embed page and decode its sealed prop.
 * Falls back to the bootstrap /api/sources request when the page omits it.
 * @param {object} target
 */
async function fetchPage(target) {
  const html = await httpGet(target.url, {
    headers: { accept: "text/html,application/xhtml+xml,*/*", referer: ORIGIN + "/" },
  });
  const props = extractProps(html);
  if (props.sealed) return { html, props, sealed: unseal(props.sealed) };

  if (!props.token) {
    throw new Error("could not find the 'sealed' payload or session token in the page");
  }
  const sealed = await fetchSources(target, props.token, "");
  return { html, props, sealed };
}

/* ==================================================================== *
 * 4. Site APIs
 * ==================================================================== */

/**
 * GET /api/sources — resolve one provider (server) to its stream list.
 *
 * The session token travels in the `t` parameter (NOT `token`); `token` is
 * kept as a fallback in case the deployment flips back.  The response body is
 * another sealed blob.  The token is bound to a server-side session, so it
 * must come from a freshly loaded page - a stale one answers 404.
 *
 * @param {object} target   {kind,tmdbId,season,episode}
 * @param {string} token
 * @param {string} provider
 */
async function fetchSources(target, token, provider) {
  const build = (param) => {
    const q = new URLSearchParams({ kind: target.kind, provider });
    q.set(param, token);
    q.set("tmdb", target.tmdbId);
    if (target.season) q.set("s", String(target.season));
    if (target.episode) q.set("e", String(target.episode));
    return q.toString();
  };

  let res = null;
  let text = "";
  let lastStatus = 0;
  for (const param of ["t", "token"]) {
    res = await fetchRetry(`${ORIGIN}/api/sources?${build(param)}`, {
      headers: {
        "user-agent": UA,
        accept: "*/*",
        referer: `${ORIGIN}/${target.kind}/${target.tmdbId}`,
      },
    });
    text = await res.text();
    lastStatus = res.status;
    if (res.ok) break;
  }
  if (!res.ok) {
    const err = new Error(`GET /api/sources -> HTTP ${lastStatus}`);
    err.status = lastStatus;
    err.body = text;
    throw err;
  }
  try {
    return unseal(text);
  } catch {
    return JSON.parse(text);
  }
}

/**
 * GET /api/subtitles — the site's external subtitle catalogue.
 * The endpoint intermittently answers with an empty list, so an empty result
 * is retried a couple of times before it is accepted.
 * @param {object} target
 */
async function fetchSubtitleCatalogue(target, opts = {}) {
  const q = new URLSearchParams({ kind: target.kind, tmdb: target.tmdbId });
  if (target.kind === "tv") {
    q.set("s", String(target.season ?? 1));
    q.set("e", String(target.episode ?? 1));
  }
  const retries = opts.retries ?? 2;
  let last = [];

  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 600 * attempt));
    const res = await fetchRetry(`${ORIGIN}/api/subtitles?${q}`, {
      headers: {
        "user-agent": UA,
        accept: "*/*",
        referer: `${ORIGIN}/${target.kind}/${target.tmdbId}`,
      },
    });
    if (!res.ok) {
      const err = new Error(`GET /api/subtitles -> HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    const json = await res.json();
    last = Array.isArray(json.subtitles) ? json.subtitles : [];
    if (last.length) return last;
  }
  return last;
}

/* ==================================================================== *
 * 5. Playlist parsing
 * ==================================================================== */

/** Parse an HLS attribute list, honouring quoted values. */
function parseAttrs(str) {
  const out = {};
  const re = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/g;
  let m;
  while ((m = re.exec(str))) out[m[1]] = m[2].replace(/^"|"$/g, "");
  return out;
}

/**
 * Parse a master OR media playlist.
 *
 * @param {string} text
 * @param {string} baseUrl   the url the playlist was served from - relative
 *                           URIs are resolved against it.
 */
function parsePlaylist(text, baseUrl) {
  const lines = String(text).split(/\r?\n/).map((l) => l.trim());
  const variants = [];
  const audios = [];
  const subtitles = [];
  const otherMedia = [];
  const segments = [];
  const keys = [];
  let initSegment = null;
  let duration = 0;
  let targetDuration = null;
  let mediaSequence = null;
  let isEndList = false;
  const tags = new Set();

  const abs = (rel) => {
    try {
      return new URL(rel, baseUrl).href;
    } catch {
      return rel;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;

    if (line.startsWith("#EXT")) {
      tags.add(line.split(":")[0]);

      if (line.startsWith("#EXT-X-TARGETDURATION:")) {
        targetDuration = Number(line.slice("#EXT-X-TARGETDURATION:".length));
      } else if (line.startsWith("#EXT-X-MEDIA-SEQUENCE:")) {
        mediaSequence = Number(line.slice("#EXT-X-MEDIA-SEQUENCE:".length));
      } else if (line.startsWith("#EXT-X-ENDLIST")) {
        isEndList = true;
      } else if (line.startsWith("#EXT-X-KEY:") || line.startsWith("#EXT-X-SESSION-KEY:")) {
        const a = parseAttrs(line.slice(line.indexOf(":") + 1));
        keys.push({
          method: a.METHOD || null,
          uri: a.URI ? abs(a.URI) : null,
          iv: a.IV || null,
        });
      } else if (line.startsWith("#EXT-X-MAP:")) {
        const a = parseAttrs(line.slice("#EXT-X-MAP:".length));
        initSegment = a.URI ? abs(a.URI) : null;
      } else if (line.startsWith("#EXT-X-MEDIA:")) {
        const a = parseAttrs(line.slice("#EXT-X-MEDIA:".length));
        const entry = {
          type: a.TYPE,
          groupId: a["GROUP-ID"],
          name: a.NAME,
          language: a.LANGUAGE,
          default: a.DEFAULT === "YES",
          autoselect: a.AUTOSELECT === "YES",
          forced: a.FORCED === "YES",
          uri: a.URI ? abs(a.URI) : null,
          playlistUrl: a.URI ? abs(a.URI) : null,
        };
        if (a.TYPE === "AUDIO") audios.push(entry);
        else if (a.TYPE === "SUBTITLES") subtitles.push(entry);
        else otherMedia.push(entry);
      } else if (line.startsWith("#EXT-X-STREAM-INF:")) {
        const a = parseAttrs(line.slice("#EXT-X-STREAM-INF:".length));
        let j = i + 1;
        while (j < lines.length && (!lines[j] || lines[j].startsWith("#"))) j++;
        const rel = lines[j];
        variants.push({
          uri: rel ? abs(rel) : null,
          playlistUrl: rel ? abs(rel) : null,
          bandwidth: a.BANDWIDTH ? Number(a.BANDWIDTH) : null,
          resolution: a.RESOLUTION || null,
          width: a.RESOLUTION ? Number(a.RESOLUTION.split("x")[0]) : null,
          height: a.RESOLUTION ? Number(a.RESOLUTION.split("x")[1]) : null,
          codecs: a.CODECS || null,
          audioGroup: a.AUDIO || null,
          subtitleGroup: a.SUBTITLES || null,
          frameRate: a["FRAME-RATE"] ? Number(a["FRAME-RATE"]) : null,
        });
      } else if (line.startsWith("#EXTINF:")) {
        duration += parseFloat(line.slice("#EXTINF:".length)) || 0;
      }
      continue;
    }

    // plain URI line -> media segment
    segments.push({ uri: abs(line), raw: line });
  }

  const kind = variants.length ? "master" : segments.length ? "media" : "unknown";

  return {
    kind,
    baseUrl,
    variants,
    audios,
    subtitles,
    otherMedia,
    segments,
    segmentCount: segments.length,
    duration: Number(duration.toFixed(3)),
    targetDuration,
    mediaSequence,
    isEndList,
    initSegment,
    keys,
    tags: [...tags],
  };
}

/* ==================================================================== *
 * 6. Embed resolution
 * ==================================================================== */

/**
 * Classify an embedded stream url.
 * @param {string} url
 * @returns {"m3u8"|"wrapper"|"token-proxy"|"unknown"}
 */
function classifyUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return "unknown";
  }
  if (u.pathname.endsWith(".m3u8")) return "m3u8";
  if (u.searchParams.has("url")) return "wrapper";
  if (/\/m\/[^/]+$/.test(u.pathname)) return "token-proxy";
  return "unknown";
}

/**
 * Resolve an embedded stream url into a parsed playlist.
 *
 * Handles the three forms that appear in the wild:
 *   - direct .m3u8                     (singularity / Edge)
 *   - proxy.streamrip.fun/m/<token>    (citadel)   -> media playlist
 *   - <host>/?url=<encoded upstream>   (prism)     -> wrapper, may 502
 *
 * For the wrapper form the inner url is used as a fallback AND as the base
 * for relative URIs (the wrapper proxies that upstream origin).
 *
 * @param {string} url
 * @param {{headers?:object}} [opts]
 */
async function resolveEmbed(url, opts = {}) {
  const kind = classifyUrl(url);
  const attempts = [];
  const candidates = [];

  if (kind === "wrapper") {
    const w = new URL(url);
    const inner = w.searchParams.get("url");
    // the wrapper carries the CloudFront signing of the UPSTREAM
    // (Policy/Signature/Key-Pair-Id) - see the trace notes in the header
    const sign = SIGN_KEYS.filter((k) => w.searchParams.get(k))
      .map((k) => `${k}=${w.searchParams.get(k)}`)
      .join("&");

    // a wrapper serves the upstream body, so relative URIs belong to the
    // upstream origin -> the inner url is used as the playlist base
    candidates.push({ via: "wrapper", url, base: inner || url });
    if (inner) {
      candidates.push({ via: "inner", url: inner, base: inner });
      if (sign) {
        candidates.push({
          via: "inner+signed",
          url: inner + (inner.includes("?") ? "&" : "?") + sign,
          base: inner,
        });
      }
    }
  } else {
    candidates.push({ via: "direct", url, base: url });
  }

  for (const c of candidates) {
    try {
      const text = await httpGet(c.url, { headers: { referer: ORIGIN + "/", ...(opts.headers || {}) } });
      if (!text.includes("#EXTM3U")) {
        attempts.push({ via: c.via, url: c.url, ok: false, error: "response is not an HLS playlist" });
        continue;
      }
      const playlist = parsePlaylist(text, c.base);
      attempts.push({ via: c.via, url: c.url, ok: true, kind: playlist.kind });
      return {
        ok: true,
        input: url,
        inputKind: kind,
        manifestUrl: c.url,
        resolvedVia: c.via,
        playlist,
        raw: text,
        attempts,
      };
    } catch (e) {
      attempts.push({ via: c.via, url: c.url, ok: false, error: e.message, status: e.status ?? null });
    }
  }

  return {
    ok: false,
    input: url,
    inputKind: kind,
    error: "no candidate produced an HLS playlist",
    attempts,
  };
}

/** Fetch + parse a playlist url (master or media). */
async function fetchManifest(url, opts = {}) {
  const text = await httpGet(url, { headers: { referer: ORIGIN + "/", ...(opts.headers || {}) } });
  return parsePlaylist(text, url);
}

/* ==================================================================== *
 * 7. Subtitles
 * ==================================================================== */

/** Split a WebVTT document into cue objects. */
function vttCues(text) {
  const t = String(text).replace(/\r+/g, "");
  const start = t.indexOf("\n\n");
  const body = t.trimStart().startsWith("WEBVTT") ? (start === -1 ? "" : t.slice(start + 2)) : t;
  const cues = [];
  for (const block of body.split(/\n{2,}/)) {
    const lines = block.split("\n").filter((l) => l.length);
    if (!lines.length) continue;
    const ti = lines.findIndex((l) => l.includes("-->"));
    if (ti === -1) continue;
    const bodyText = lines.slice(ti + 1).join("\n").trim();
    if (!bodyText) continue;
    cues.push({ timing: lines[ti].trim(), text: bodyText });
  }
  return cues;
}

/** Split an SRT document into cue objects (timestamps normalised to "."). */
function srtCues(text) {
  const t = String(text).replace(/^\uFEFF/, "").replace(/\r+/g, "");
  const cues = [];
  for (const block of t.split(/\n{2,}/)) {
    const lines = block.split("\n").filter((l) => l.length);
    if (lines.length < 2) continue;
    const ti = lines.findIndex((l) => l.includes("-->"));
    if (ti === -1) continue;
    const bodyText = lines.slice(ti + 1).join("\n").trim();
    if (!bodyText) continue;
    cues.push({
      timing: lines[ti].trim().replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, "$1.$2"),
      text: bodyText,
    });
  }
  return cues;
}

/** True when a cue body looks like an injected promo. */
function isPromoCue(cue) {
  return PROMO_PATTERNS.some((re) => re.test(cue.text));
}

/** Build a WebVTT document from cue objects. */
function buildVtt(cues) {
  if (!cues.length) return "WEBVTT\n\n";
  const body = cues.map((c, i) => `${i + 1}\n${c.timing}\n${c.text}`).join("\n\n");
  return `WEBVTT\n\n${body}\n`;
}

/**
 * Normalise any subtitle payload (WebVTT / SRT / plain) into WebVTT.
 * @param {string} text
 * @param {{stripPromos?:boolean}} [opts]
 */
function toWebVtt(text, opts = {}) {
  const stripPromos = opts.stripPromos !== false;
  const raw = String(text);

  if (raw.trimStart().startsWith("WEBVTT")) {
    const cues = vttCues(raw);
    return buildVtt(stripPromos ? cues.filter((c) => !isPromoCue(c)) : cues);
  }
  if (/-->/.test(raw)) {
    const cues = srtCues(raw);
    return buildVtt(stripPromos ? cues.filter((c) => !isPromoCue(c)) : cues);
  }
  // not a cue format - keep the payload but make it a valid (empty-cue) VTT
  return `WEBVTT\n\n${raw}\n`;
}

/**
 * Download every segment of a WebVTT media playlist and merge the cues.
 * @param {string} playlistUrl
 * @param {{stripPromos?:boolean, headers?:object}} [opts]
 */
async function fetchMergedVtt(playlistUrl, opts = {}) {
  const text = await httpGet(playlistUrl, { headers: { ...CDN_HEADERS, ...(opts.headers || {}) } });
  const list = parsePlaylist(text, playlistUrl);
  const parts = [];
  for (const seg of list.segments) {
    const body = await httpGet(seg.uri, { headers: { ...CDN_HEADERS, ...(opts.headers || {}) } });
    parts.push(body);
  }
  const cues = parts.flatMap((p) => vttCues(p));
  const filtered = opts.stripPromos === false ? cues : cues.filter((c) => !isPromoCue(c));
  return {
    vtt: buildVtt(filtered),
    segmentCount: list.segments.length,
    cueCount: filtered.length,
    droppedPromos: cues.length - filtered.length,
  };
}

/**
 * Download a standalone subtitle file (.vtt or .srt) and convert it.
 * @param {string} url
 */
async function fetchSubtitleFile(url, opts = {}) {
  const res = await httpGetRes(url, { headers: { referer: ORIGIN + "/", ...(opts.headers || {}) } });
  const ct = (res.headers.get("content-type") || "").toLowerCase();
  const body = await res.text();
  return {
    // toWebVtt auto-detects WebVTT vs SubRip and converts SRT -> VTT
    vtt: toWebVtt(body, opts),
    contentType: ct || null,
    bytes: body.length,
  };
}

/**
 * Turn one subtitle descriptor into a WebVTT payload.
 *
 * @param {object} track  {url, lang, label, source, playlistUrl?}
 * @param {{stripPromos?:boolean, headers?:object}} [opts]
 */
async function fetchSubtitleTrack(track, opts = {}) {
  if (track.playlistUrl) {
    const merged = await fetchMergedVtt(track.playlistUrl, opts);
    return {
      ...track,
      from: "hls",
      vtt: merged.vtt,
      cueCount: merged.cueCount,
      segmentCount: merged.segmentCount,
      droppedPromos: merged.droppedPromos,
    };
  }
  const file = await fetchSubtitleFile(track.url, opts);
  return {
    ...track,
    from: track.source || "file",
    vtt: file.vtt,
    bytes: file.bytes,
    contentType: file.contentType,
  };
}

/**
 * Pick the best subtitle track for a language.
 *
 * Every candidate is scored individually (a chained `find` would let a
 * weak match on a later list win over a strong match on an earlier one):
 *
 *   100  language code / label / name is exactly the requested one
 *    80  language code starts with the requested one  ("en" -> "en-us")
 *    60  label merely contains the requested string   ("english" -> "en")
 *
 * Ties are broken towards an exact code match and then towards an embedded
 * HLS rendition, because such a track is guaranteed to be in sync with the
 * playlist it was announced in.
 *
 * @param {Array<object>} list
 * @param {string} lang
 */
function pickSubtitle(list, lang) {
  const want = String(lang).toLowerCase().trim();
  const norm = (s) => String(s || "").toLowerCase().trim();
  let best = null;
  let bestScore = 0;

  for (const item of list || []) {
    const label = norm(item.label ?? item.name);
    const code = norm(item.lang ?? item.language);
    const name = norm(item.name);

    let score = 0;
    if (code && code === want) score = 100;
    else if (label === want || name === want) score = 100;
    else if (code && (code.startsWith(want) || want.startsWith(code))) score = 80;
    else if (label && label.includes(want)) score = 60;
    if (!score) continue;

    if (score === 100 && code === want) score += 5; // exact code beats exact label
    if (item.playlistUrl) score += 3; // embedded rendition = in sync with the stream
    if (item.source === "sidecar") score += 1;

    if (score > bestScore) {
      best = item;
      bestScore = score;
    }
  }
  return best;
}

/* ==================================================================== *
 * 8. Top-level extraction
 * ==================================================================== */

/**
 * Full extraction for a vidly.pro embed page.
 *
 * @param {string} input       vidly.pro url or a bare TMDB id
 * @param {object} [opts]
 * @param {string[]} [opts.servers]      provider ids to probe (default: all)
 * @param {boolean}  [opts.resolve]      resolve every stream to a manifest
 * @param {boolean}  [opts.stripPromos]  drop injected promo cues (default true)
 */
async function extract(input, opts = {}) {
  const target = parseTarget(input);
  const stripPromos = opts.stripPromos !== false;

  const { props, sealed } = await fetchPage(target);
  const streams = Array.isArray(sealed.streams) ? sealed.streams : [];
  const servers = Array.isArray(sealed.servers) ? sealed.servers : [];

  // --- every provider that has a stream list --------------------------
  const wanted = opts.servers || servers.map((s) => s.id);
  const serverResults = [];
  for (const provider of wanted) {
    const meta = servers.find((s) => s.id === provider) || { id: provider, label: provider, tag: null };
    try {
      const out = await fetchSources(target, props.token, provider);
      const list = Array.isArray(out.streams) ? out.streams : Array.isArray(out) ? out : [];
      serverResults.push({ provider, label: meta.label, tag: meta.tag, ok: true, streams: list });
    } catch (e) {
      serverResults.push({
        provider,
        label: meta.label,
        tag: meta.tag,
        ok: false,
        error: e.message,
        status: e.status ?? null,
        streams: [],
      });
    }
  }

  // --- resolve every stream url to a playlist -------------------------
  const manifests = [];
  if (opts.resolve !== false) {
    const all = [];
    for (const s of streams) all.push({ provider: sealed.provider?.id ?? "page", label: s.label, stream: s });
    for (const srv of serverResults) for (const s of srv.streams) all.push({ provider: srv.provider, label: s.label, stream: s });

    const seen = new Set();
    for (const item of all) {
      const url = item.stream?.url;
      if (!url || seen.has(url)) continue;
      seen.add(url);
      const r = await resolveEmbed(url);
      manifests.push({
        provider: item.provider,
        label: item.label,
        quality: item.stream?.quality ?? null,
        language: item.stream?.language ?? null,
        url,
        ok: r.ok,
        error: r.ok ? null : r.error,
        attempts: r.attempts,
        manifestUrl: r.ok ? r.manifestUrl : null,
        resolvedVia: r.ok ? r.resolvedVia : null,
        playlist: r.ok ? r.playlist : null,
        sidecarSubtitles: item.stream?.subtitles ?? [],
      });
    }
  }

  // --- subtitle catalogues --------------------------------------------
  let catalogue = [];
  let catalogueError = null;
  try {
    catalogue = await fetchSubtitleCatalogue(target);
  } catch (e) {
    catalogueError = e.message;
  }

  // embedded HLS renditions, collected from every resolved master
  const embedded = [];
  for (const m of manifests) {
    for (const sub of m.playlist?.subtitles ?? []) {
      embedded.push({
        provider: m.provider,
        url: m.url,
        playlistUrl: sub.playlistUrl,
        name: sub.name,
        lang: sub.language,
        language: sub.language,
        label: sub.name,
        default: sub.default,
        forced: sub.forced,
        groupId: sub.groupId,
      });
    }
  }

  // sidecar tracks carried on the stream objects
  const sidecar = [];
  const sidecarSeen = new Set();
  const addSidecars = (provider, list) => {
    for (const s of list ?? []) {
      for (const sub of s.subtitles ?? []) {
        const key = `${provider}|${sub.url}`;
        if (sidecarSeen.has(key)) continue;
        sidecarSeen.add(key);
        sidecar.push({
          provider,
          url: sub.url,
          lang: sub.lang ?? null,
          label: sub.label ?? null,
          source: "sidecar",
        });
      }
    }
  };
  addSidecars(sealed.provider?.id ?? "page", streams);
  for (const srv of serverResults) addSidecars(srv.provider, srv.streams);

  return {
    target,
    meta: { title: props.title, year: props.year ?? null, token: props.token },
    provider: sealed.provider ?? null,
    servers,
    streams,
    serverResults,
    manifests,
    subtitles: {
      embedded,
      sidecar,
      catalogue,
      catalogueError,
    },
  };
}

/**
 * Extract from a raw embedded stream url (not a vidly page).
 * @param {string} url
 */
async function extractFromEmbed(url, opts = {}) {
  const resolved = await resolveEmbed(url);
  const sidecar = opts.sidecars ?? [];
  return {
    input: url,
    inputKind: classifyUrl(url),
    ok: resolved.ok,
    error: resolved.error ?? null,
    manifestUrl: resolved.manifestUrl ?? null,
    resolvedVia: resolved.resolvedVia ?? null,
    playlist: resolved.playlist ?? null,
    attempts: resolved.attempts ?? [],
    sidecarSubtitles: sidecar,
  };
}

/* ==================================================================== *
 * 9. Normalisation helpers for getStreams
 * ==================================================================== */

/** ISO-639-1 / common codes -> ISO-639-2 (the format the sample uses). */
const ISO3 = {
  en: "eng", eng: "eng",
  es: "spa", spa: "spa",
  fr: "fra", fra: "fra", fre: "fre",
  de: "deu", deu: "deu", ger: "ger",
  it: "ita", ita: "ita",
  pt: "por", por: "por",
  nl: "nld", nld: "nld", dut: "dut",
  ru: "rus", rus: "rus",
  ja: "jpn", jpn: "jpn",
  ko: "kor", kor: "kor",
  zh: "zho", zho: "zho", chi: "chi",
  ar: "ara", ara: "ara",
  hi: "hin", hin: "hin",
  tr: "tur", tur: "tur",
  pl: "pol", pol: "pol",
  ro: "ron", ron: "ron", rum: "rum",
  sv: "swe", swe: "swe",
  no: "nor", nor: "nor",
  da: "dan", dan: "dan",
  fi: "fin", fin: "fin",
  cs: "ces", ces: "ces", cze: "cze",
  el: "ell", ell: "ell", gre: "gre",
  he: "heb", heb: "heb",
  hu: "hun", hun: "hun",
  id: "ind", ind: "ind",
  th: "tha", tha: "tha",
  vi: "vie", vie: "vie",
  uk: "ukr", ukr: "ukr",
  fa: "fas", fas: "fas", per: "per",
  ms: "msa", msa: "msa", may: "may",
  ml: "mal", mal: "mal",
  ta: "tam", tam: "tam",
  te: "tel", tel: "tel",
  bn: "ben", ben: "ben",
  mr: "mar", mar: "mar",
  pa: "pan", pan: "pan",
  gu: "guj", guj: "guj",
  kn: "kan", kan: "kan",
  ur: "urd", urd: "urd",
  eu: "baq", baq: "baq",
  eo: "epo", epo: "epo",
  ka: "geo", geo: "geo", kat: "kat",
  hy: "arm", arm: "arm",
  cy: "wel", wel: "wel",
  ga: "gle", gle: "gle",
  gd: "gla", gla: "gla",
  mt: "mlt", mlt: "mlt",
  la: "lat", lat: "lat",
  tl: "tgl", tgl: "tgl",
  yi: "yid", yid: "yid",
  ceb: "ceb", fil: "fil", haw: "haw",
  mai: "mai", mni: "mni", sat: "sat",
  snd: "snd", doi: "doi", asm: "asm",
  ory: "ory", pus: "pus", kur: "kur",
  hrv: "hrv", slv: "slv", mkd: "mkd",
  bel: "bel", bul: "bul", glg: "glg",
  nso: "nso", sot: "sot", tsn: "tsn",
  sna: "sna", xho: "xho", zul: "zul",
  afr: "afr", amh: "amh", som: "som",
  hau: "hau", ibo: "ibo", yor: "yor",
  kin: "kin", mlg: "mlg", ewe: "ewe",
  und: "und",
};

/**
 * Native-language names, as used by some providers for their sidecar tracks
 * ("اَل" = Arabic, "বাং" = Bengali, "हिन" = Hindi, "中文" = Chinese ...).
 */
const NATIVE_LANGS = {
  "اَل": "ara",
  "العربية": "ara",
  "عربي": "ara",
  "عربى": "ara",
  "اُر": "urd",
  "اردو": "urd",
  "বাং": "ben",
  "বাংলা": "ben",
  "هَر": "heb",
  "עברית": "heb",
  "हिन": "hin",
  "हिन्दी": "hin",
  "हिंदी": "hin",
  "ਪੰਜ": "pan",
  "ਪੰਜਾਬੀ": "pan",
  "рус": "rus",
  "русский": "rus",
  "中文": "zho",
  "简体": "zho",
  "繁体": "zho",
};

/**
 * Guess the language of a label that is written in its own script.
 * @param {string} s
 * @returns {string|null} ISO-639-2 code or null
 */
function detectScriptLang(s) {
  if (/[\u0750-\u077F\u08A0-\u08FF]/.test(s)) return "ara"; // Arabic supplement/extended
  if (/[\u0600-\u06FF]/.test(s)) {
    if (/[\u0679\u0688\u0691\u06BA\u06BE\u06C0\u06CC\u06D2]/.test(s)) return "urd";
    if (/[\u067E\u0686\u0698\u06AF\u06A9\u06CC]/.test(s)) return "fas";
    return "ara";
  }
  if (/[\u0900-\u097F]/.test(s)) return "hin"; // Devanagari
  if (/[\u0980-\u09FF]/.test(s)) return "ben"; // Bengali
  if (/[\u0A00-\u0A7F]/.test(s)) return "pan"; // Gurmukhi
  if (/[\u0A80-\u0AFF]/.test(s)) return "guj"; // Gujarati
  if (/[\u0B00-\u0B7F]/.test(s)) return "tam"; // Tamil
  if (/[\u0B80-\u0BFF]/.test(s)) return "tel"; // Telugu
  if (/[\u0C00-\u0C7F]/.test(s)) return "kan"; // Kannada
  if (/[\u0C80-\u0CFF]/.test(s)) return "mal"; // Malayalam
  if (/[\u0400-\u04FF]/.test(s)) return "rus"; // Cyrillic
  if (/[\u0590-\u05FF]/.test(s)) return "heb"; // Hebrew
  if (/[\u0370-\u03FF]/.test(s)) return "ell"; // Greek
  if (/[\u0E00-\u0E7F]/.test(s)) return "tha"; // Thai
  if (/[\u3040-\u30FF]/.test(s)) return "jpn"; // Kana
  if (/[\uAC00-\uD7AF]/.test(s)) return "kor"; // Hangul
  if (/[\u4E00-\u9FFF]/.test(s)) return "zho"; // CJK
  return null;
}

/**
 * Normalise a language token ("en", "en-US", "English", "اَل") to an
 * ISO-639-2 code.  The result is always ASCII, so it can safely be used
 * inside a subtitle id.
 * @param {string} value
 */
function langCode(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return "und";
  const lower = raw.toLowerCase();

  if (ISO3[lower]) return ISO3[lower];
  if (NATIVE_LANGS[lower]) return NATIVE_LANGS[lower];

  const script = detectScriptLang(raw);
  if (script) return script;

  const base = lower.split(/[-_ ]/)[0];
  if (ISO3[base]) return ISO3[base];
  if (/^[a-z]{2,3}$/.test(base)) return base;
  return "und";
}

/**
 * Normalise a quality token ("1080p", "FHD", "4K", "auto") to a height label.
 * @param {string|number|null} value
 */
function normalizeQuality(value) {
  const s = String(value ?? "").toLowerCase().trim();
  if (!s || s === "auto") return "auto";
  if (/2160|4k|uhd/.test(s)) return "2160p";
  if (/1440|2k/.test(s)) return "1440p";
  if (/1080|full\s*hd|fhd/.test(s)) return "1080p";
  if (/720/.test(s)) return "720p";
  if (/480/.test(s)) return "480p";
  if (/360/.test(s)) return "360p";
  if (/240/.test(s)) return "240p";
  return "auto";
}

/**
 * Derive the container / mime type of a stream url.
 * @param {string} url
 */
function detectFormat(url) {
  const p = String(url ?? "").split("#")[0].split("?")[0].toLowerCase();
  if (p.endsWith(".m3u8") || p.endsWith(".m3u")) {
    return { format: "hls", mimeType: "application/vnd.apple.mpegurl" };
  }
  if (p.endsWith(".mpd")) return { format: "dash", mimeType: "application/dash+xml" };
  if (p.endsWith(".mp4")) return { format: "mp4", mimeType: "video/mp4" };
  if (p.endsWith(".mkv")) return { format: "mkv", mimeType: "video/x-matroska" };
  if (p.endsWith(".webm")) return { format: "webm", mimeType: "video/webm" };
  if (p.endsWith(".ts")) return { format: "ts", mimeType: "video/mp2t" };
  if (p.endsWith(".avi")) return { format: "avi", mimeType: "video/x-msvideo" };
  // token proxies and ?url= wrappers always carry an HLS manifest
  return { format: "hls", mimeType: "application/vnd.apple.mpegurl" };
}

/**
 * The mime type of a standalone subtitle file.
 * @param {string} url
 */
function subtitleMime(url) {
  const p = String(url ?? "").split("#")[0].split("?")[0].toLowerCase();
  if (p.endsWith(".srt")) return "application/x-subrip";
  if (p.endsWith(".ass") || p.endsWith(".ssa")) return "text/x-ssa";
  if (p.endsWith(".ttml") || p.endsWith(".xml")) return "application/ttml+xml";
  if (p.endsWith(".m3u8")) return "application/vnd.apple.mpegurl";
  return "text/vtt";
}

/**
 * Best quality (as a height label) advertised by a parsed playlist.
 * @param {object} playlist
 */
function playlistQuality(playlist) {
  let best = null;
  for (const v of playlist?.variants ?? []) {
    if (v.height && (!best || v.height > best)) best = v.height;
  }
  if (!best) return null;
  if (best >= 2160) return "2160p";
  if (best >= 1440) return "1440p";
  if (best >= 1080) return "1080p";
  if (best >= 720) return "720p";
  if (best >= 480) return "480p";
  if (best >= 360) return "360p";
  if (best >= 240) return "240p";
  return "auto";
}

/**
 * Cache of already resolved embedded subtitle renditions.
 * Keyed by the rendition playlist url - the same master is shared by several
 * provider streams, so the work is done once per process.
 */
const EMBEDDED_SUBTITLE_CACHE = new Map();

/**
 * Resolve an embedded HLS subtitle rendition to a playable subtitle url.
 *
 * The renditions are media playlists of .vtt segments:
 *   - a single-segment playlist IS the complete .vtt file, so the segment url
 *     is handed out unchanged (small payload, directly fetchable);
 *   - a multi-segment playlist is downloaded, merged and exposed as a
 *     `data:text/vtt` url.
 *
 * @param {object} rendition  {playlistUrl, language, name}
 * @param {{stripPromos?:boolean}} [opts]
 * @returns {Promise<{url:string,mimeType:string,direct:boolean}|null>}
 */
async function resolveEmbeddedSubtitleUrl(rendition, opts = {}) {
  if (!rendition?.playlistUrl) return null;
  const key = rendition.playlistUrl;
  if (EMBEDDED_SUBTITLE_CACHE.has(key)) return EMBEDDED_SUBTITLE_CACHE.get(key);

  let result = null;
  try {
    const text = await httpGet(rendition.playlistUrl, { headers: CDN_HEADERS });
    const list = parsePlaylist(text, rendition.playlistUrl);

    if (list.segments.length === 1) {
      result = { url: list.segments[0].uri, mimeType: "text/vtt", direct: true };
    } else if (list.segments.length > 1) {
      const parts = [];
      for (const seg of list.segments) {
        parts.push(await httpGet(seg.uri, { headers: CDN_HEADERS }));
      }
      const cues = parts.flatMap((p) => vttCues(p));
      const filtered = opts.stripPromos === false ? cues : cues.filter((c) => !isPromoCue(c));
      const vtt = buildVtt(filtered);
      if (filtered.length && vtt.length <= MAX_MERGED_SUBTITLE_BYTES) {
        result = {
          url: `data:text/vtt;charset=utf-8,${encodeURIComponent(vtt)}`,
          mimeType: "text/vtt",
          direct: false,
        };
      }
    }
  } catch {
    result = null;
  }

  EMBEDDED_SUBTITLE_CACHE.set(key, result);
  return result;
}

/** Empty the embedded-rendition cache (the URLs are short lived). */
function clearSubtitleCache() {
  EMBEDDED_SUBTITLE_CACHE.clear();
}

/**
 * Build the public subtitle list of a stream.
 *
 * @param {object} params
 * @param {string} params.provider       provider id (used for the subtitle id)
 * @param {object} params.stream         the raw provider stream object
 * @param {object} params.playlist       the resolved playlist (may be null)
 * @param {Array<object>} params.catalogue  site-wide subtitle catalogue
 * @param {boolean} [params.stripPromos]
 */
async function buildSubtitleList({ provider, stream, playlist, catalogue, stripPromos = true }) {
  const out = [];
  const seen = new Set();

  const add = (lang, url, extra = {}) => {
    if (!url) return;
    const key = `${lang}|${url}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({
      lang,
      language: lang,
      url,
      id: "",
      label: lang,
      mimeType: subtitleMime(url),
      headers: { ...PUBLIC_HEADERS },
      ...extra,
    });
  };

  // 1. sidecar tracks carried by the stream itself (.vtt / signed .srt)
  for (const sub of stream?.subtitles ?? []) {
    if (!sub?.url) continue;
    add(langCode(sub.lang ?? sub.language ?? sub.label), sub.url);
  }

  // 2. the site subtitle catalogue (external, plain .vtt files)
  for (const sub of catalogue ?? []) {
    if (!sub?.url) continue;
    add(langCode(sub.lang ?? sub.language ?? sub.label), sub.url);
  }

  // 3. embedded HLS renditions - a single-segment playlist is passed out as
  //    its segment url, a multi-segment one is merged into a WebVTT data url
  const renditions = playlist?.subtitles ?? [];
  const ordered = [...renditions].sort((a, b) => {
    const rank = (r) => {
      const l = String(r.language ?? "").toLowerCase();
      if (l.startsWith("en")) return 0;
      if (r.default) return 1;
      return 2;
    };
    return rank(a) - rank(b);
  });
  const selected = ordered.slice(0, MAX_EMBEDDED_SUBTITLES);
  const embeddedTracks = await Promise.all(
    selected.map((r) => resolveEmbeddedSubtitleUrl(r, { stripPromos }))
  );
  embeddedTracks.forEach((track, i) => {
    if (!track) return;
    const r = selected[i];
    add(langCode(r.language ?? r.name), track.url, { mimeType: track.mimeType });
  });

  // stable, unique ids: <provider>-<index>-<lang>
  out.forEach((s, i) => {
    s.id = `${provider}-${i}-${s.lang}`;
  });

  return out;
}

/**
 * Turn one resolved provider stream into the public stream object.
 *
 * @param {object} params
 * @param {string} params.providerId
 * @param {string} params.providerLabel
 * @param {object} params.stream      raw stream object from the site
 * @param {object|null} params.resolved  resolveEmbed() result (may be null)
 * @param {Array<object>} params.subtitles
 */
function buildStreamObject({ providerId, providerLabel, stream, resolved, subtitles }) {
  const manifestUrl = resolved?.ok ? resolved.manifestUrl : stream?.url;
  const { format, mimeType } = detectFormat(manifestUrl);

  const quality =
    normalizeQuality(stream?.quality) !== "auto"
      ? normalizeQuality(stream?.quality)
      : playlistQuality(resolved?.playlist) ?? normalizeQuality(stream?.label);

  const title = `${providerLabel} [${quality}]`;

  return {
    name: `${SITE_NAME} - ${title}`,
    title,
    url: manifestUrl,
    quality,
    provider: providerId,
    headers: { ...PUBLIC_HEADERS },
    format,
    subtitles: subtitles ?? [],
    language: stream?.language || "Original",
    mimeType,
  };
}

/* ==================================================================== *
 * 10. THE ENTRY POINT
 * ==================================================================== */

/**
 * Resolve every vidly.pro stream for a TMDB id.
 *
 * @param {string|number} tmdbId
 * @param {string} [mediaType="movie"]   "movie" or "tv"
 * @param {number|null} [season=null]    tv only
 * @param {number|null} [episode=null]   tv only
 * @returns {Promise<Array<object>>}     normalised stream objects
 *
 * @example
 *   const streams = await getStreams("1010581");
 *   const streams = await getStreams("1396", "tv", 1, 1);
 */
async function getStreams(tmdbId, mediaType = "movie", season = null, episode = null) {
  const target = buildTarget(tmdbId, mediaType, season, episode);
  console.log(
    `[vidly][getStreams] start kind=${target.kind} tmdb=${target.tmdbId}` +
    ` season=${target.season ?? "-"} episode=${target.episode ?? "-"}`
  );
  const { props, sealed } = await fetchPage(target);
  console.log(
    `[vidly][getStreams] page parsed title=${JSON.stringify(props.title || "")}` +
    ` token=${props.token ? "present" : "missing"}`
  );

  // --- collect the provider ids advertised by the page -----------------
  const providerIds = [];
  const providerLabels = new Map();
  const addProvider = (id, label) => {
    const key = id ? String(id) : null;
    if (!key || providerIds.includes(key)) return;
    providerIds.push(key);
    providerLabels.set(key, label ? String(label) : key);
  };

  addProvider(sealed?.provider?.id, sealed?.provider?.label);
  for (const srv of sealed?.servers ?? []) {
    if (typeof srv === "string") addProvider(srv, srv);
    else addProvider(srv?.id ?? srv?.provider, srv?.label ?? srv?.name);
  }
  console.log(`[vidly][getStreams] providers=${JSON.stringify(providerIds)}`);

  // --- collect the raw stream objects of every provider -----------------
  const sources = [];
  const seenUrls = new Set();
  const register = (providerId, stream) => {
    const url = stream?.url;
    if (!url || seenUrls.has(url)) return;
    seenUrls.add(url);
    sources.push({ providerId, stream });
  };

  for (const s of sealed?.streams ?? []) register(providerIds[0] ?? "page", s);

  // --- fetch the stream list of every provider (in parallel) -------------
  const perProvider = await Promise.all(
    providerIds.map(async (providerId) => {
      if (!props.token) {
        console.warn(`[vidly][provider ${providerId}] skipped: missing session token`);
        return { providerId, streams: [] };
      }
      try {
        const out = await fetchSources(target, props.token, providerId);
        const list = Array.isArray(out?.streams) ? out.streams : Array.isArray(out) ? out : [];
        console.log(`[vidly][provider ${providerId}] sources=${list.length}`);
        return { providerId, streams: list };
      } catch (error) {
        console.warn(`[vidly][provider ${providerId}] failed: ${error.message}`);
        // a single provider failing must not kill the whole extraction
        return { providerId, streams: [] };
      }
    })
  );

  // registered in provider order so the result stays deterministic
  for (const { providerId, streams: list } of perProvider) {
    for (const s of list) register(providerId, s);
  }

  if (!sources.length) {
    console.warn(`[vidly][getStreams] no sources found for ${target.kind} ${target.tmdbId}`);
    throw new Error(`getStreams: no stream sources found for ${target.kind} ${target.tmdbId}`);
  }
  console.log(`[vidly][getStreams] unique raw sources=${sources.length}`);

  // --- the site-wide subtitle catalogue ---------------------------------
  let catalogue = [];
  try {
    catalogue = await fetchSubtitleCatalogue(target);
  } catch {
    catalogue = [];
  }
  console.log(`[vidly][subtitles] catalogue=${catalogue.length}`);

  // --- resolve + normalise every stream (in parallel) -------------------
  const results = await Promise.all(
    sources.map(async ({ providerId, stream }) => {
      let resolved = null;
      try {
        resolved = await resolveEmbed(stream.url);
      } catch (error) {
        console.warn(`[vidly][resolve] failed provider=${providerId} url=${stream.url}: ${error.message}`);
        resolved = null;
      }

      const providerLabel = providerLabels.get(providerId) ?? providerId;

      // A stream that cannot be resolved is still returned with its raw url so
      // that a transient CDN hiccup does not empty the result.
      const subtitles = await buildSubtitleList({
        provider: providerId,
        stream,
        playlist: resolved?.ok ? resolved.playlist : null,
        catalogue,
        stripPromos: true,
      });

      return buildStreamObject({
        providerId,
        providerLabel,
        stream,
        resolved,
        subtitles,
      });
    })
  );

  console.log(`[vidly][getStreams] complete streams=${results.length}`);
  return results;
}

module.exports = { getStreams };
