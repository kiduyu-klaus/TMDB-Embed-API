const diagnostics = require("../utils/providerTrace").createProviderTrace("AnimeDekho");
const fetch = diagnostics.fetch;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __commonJS = (cb, mod) => function __require() {
  return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
};
var __async = (__this, __arguments, generator) => {
  return new Promise((resolve, reject) => {
    var fulfilled = (value) => {
      try {
        step(generator.next(value));
      } catch (e) {
        reject(e);
      }
    };
    var rejected = (value) => {
      try {
        step(generator.throw(value));
      } catch (e) {
        reject(e);
      }
    };
    var step = (x) => x.done ? resolve(x.value) : Promise.resolve(x.value).then(fulfilled, rejected);
    step((generator = generator.apply(__this, __arguments)).next());
  });
};

// src/utils/extractors.js
var require_extractors = __commonJS({
  "src/utils/extractors.js"(exports2, module2) {
    var cheerio2 = require("cheerio");
    function unpack(packed) {
      const regex = new RegExp('eval\\s*\\(\\s*function\\s*\\(\\s*p\\s*,\\s*a\\s*,\\s*c\\s*,\\s*k\\s*,\\s*e\\s*,\\s*d\\s*\\).*?return\\s+p\\s*}\\s*\\(\\s*\\"(.*?)\\"\\s*,\\s*(\\d+)\\s*,\\s*(\\d+)\\s*,\\s*\\"(.*?)\\"\\.split\\(\\"\\|\\"\\)', "s");
      let match = packed.match(regex);
      if (!match) {
        const regexSq = new RegExp("eval\\s*\\(\\s*function\\s*\\(\\s*p\\s*,\\s*a\\s*,\\s*c\\s*,\\s*k\\s*,\\s*e\\s*,\\s*d\\s*\\).*?return\\s+p\\s*}\\s*\\(\\s*\\'(.*?)\\'\\s*,\\s*(\\d+)\\s*,\\s*(\\d+)\\s*,\\s*\\'(.*?)\\'\\.split\\(\\'\\|\\'\\)", "s");
        match = packed.match(regexSq);
      }
      if (!match)
        return null;
      let p = match[1];
      const a = parseInt(match[2], 10);
      let c = parseInt(match[3], 10);
      const k = match[4].split("|");
      function e(c2) {
        return (c2 < a ? "" : e(Math.floor(c2 / a))) + (c2 % a > 35 ? String.fromCharCode(c2 % a + 29) : (c2 % a).toString(36));
      }
      while (c--) {
        if (k[c]) {
          const pattern = new RegExp("\\b" + e(c) + "\\b", "g");
          p = p.replace(pattern, k[c]);
        }
      }
      return p;
    }
    function extractVidmoly(url) {
      return __async(this, null, function* () {
        try {
          const res = yield fetch(url, { headers: { "Referer": url } });
          const html = yield res.text();
          const m = html.match(/file:\s*["'](.*?m3u8.*?)["']/);
          if (m)
            return { url: m[1], quality: "Unknown", source: "Vidmoly" };
        } catch (e) { diagnostics.log("stage.failed", { errorType: e.name, stage: "server/extractor" }); }
        return null;
      });
    }
    function extractFilemoon(url) {
      return __async(this, null, function* () {
        try {
          const res = yield fetch(url, { headers: { "Referer": url } });
          const html = yield res.text();
          const unpacked = unpack(html);
          if (unpacked) {
            const m = unpacked.match(/file:\s*["'](.*?m3u8.*?)["']/);
            if (m)
              return { url: m[1], quality: "Unknown", source: "Filemoon" };
          }
        } catch (e) { diagnostics.log("stage.failed", { errorType: e.name, stage: "server/extractor" }); }
        return null;
      });
    }
    function extractStreamhide(url) {
      return __async(this, null, function* () {
        try {
          const res = yield fetch(url, { headers: { "Referer": url } });
          const html = yield res.text();
          const unpacked = unpack(html);
          if (unpacked) {
            const m = unpacked.match(/sources:\s*\[\s*{\s*file:\s*["'](.*?m3u8.*?)["']/);
            if (m)
              return { url: m[1], quality: "Unknown", source: "Streamhide" };
          }
        } catch (e) { diagnostics.log("stage.failed", { errorType: e.name, stage: "server/extractor" }); }
        return null;
      });
    }
    function extractVoe(url) {
      return __async(this, null, function* () {
        try {
          const res = yield fetch(url);
          const html = yield res.text();
          const m = html.match(/hls':\s*'(.*?)'/);
          if (m)
            return { url: m[1], quality: "Unknown", source: "Voe" };
        } catch (e) { diagnostics.log("stage.failed", { errorType: e.name, stage: "server/extractor" }); }
        return null;
      });
    }
    function extract2(url) {
      return __async(this, null, function* () {
        if (!url)
          return null;
        const lowerUrl = url.toLowerCase();
        if (lowerUrl.includes("vidmoly")) {
          return yield extractVidmoly(url);
        } else if (lowerUrl.includes("filemoon") || lowerUrl.includes("abyssplayer") || lowerUrl.includes("rubystm")) {
          return yield extractFilemoon(url);
        } else if (lowerUrl.includes("streamhide") || lowerUrl.includes("cloudy.upns") || lowerUrl.includes("gdmirrorbot") || lowerUrl.includes("emturbovid")) {
          return yield extractStreamhide(url);
        } else if (lowerUrl.includes("voe.sx") || lowerUrl.includes("voe.network")) {
          return yield extractVoe(url);
        }
        return null;
      });
    }
    module2.exports = { extract: extract2 };
  }
});

// src/providers/anime-dekho.js
var cheerio = require("cheerio");
var BASE_URL = "https://animedekho.tv";
var TMDB_API_KEY = "1865f43a0549ca50d341dd9ab8b29f49";
var HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36",
  "Referer": `${BASE_URL}/`
};
function getStreams(tmdbId, mediaType, season, episode) {
  return __async(this, null, function* () {
    try {
      const tmdbUrl = `https://api.themoviedb.org/3/${mediaType}/${tmdbId}?api_key=${TMDB_API_KEY}`;
      const mediaInfo = yield (yield fetch(tmdbUrl, { skipSizeCheck: true })).json();
      const title = mediaInfo.title || mediaInfo.name;
      diagnostics.log("tmdb.resolved", { title, found: !!title });
      if (!title)
        { diagnostics.log("stage.empty", { location: "anime-dekho:147" }); return []; }

      const norm = (v) => String(v || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
      const wantNorm = norm(title);

      // Search: /browse/?q=<title> renders /series/<slug>/ (and /movie/<slug>/) cards.
      const searchUrl = `${BASE_URL}/browse/?q=${encodeURIComponent(title)}`;
      const searchHtml = yield (yield fetch(searchUrl, { headers: HEADERS, skipSizeCheck: true })).text();
      const $ = cheerio.load(searchHtml);
      const seen = new Set();
      const cards = [];
      $("a[href*='/series/'], a[href*='/movie/']").each((_, el) => {
        const href = $(el).attr("href");
        if (!href) return;
        const abs = href.startsWith("http") ? href : BASE_URL + href;
        if (seen.has(abs)) return;
        seen.add(abs);
        const label = ($(el).attr("title") || $(el).text() || $(el).find("img").attr("alt") || "").trim();
        cards.push({ href: abs, label });
      });
      cards.sort((a, b) => (norm(a.label).includes(wantNorm) ? 0 : 1) - (norm(b.label).includes(wantNorm) ? 0 : 1));
      const candidate = cards[0];
      diagnostics.log("search.selected", { url: candidate && candidate.href, count: cards.length });
      if (!candidate)
        { diagnostics.log("stage.empty", { location: "anime-dekho:search" }); return []; }

      const wantSeason = season || 1;
      const wantEp = episode || 1;
      const epRe = /\/episode\/[^"']*-(\d+)x(\d+)\/?$/i;

      // Episode page: use the series page directly when it already hosts a player
      // (movies / single), otherwise follow the matching /episode/<slug>-SxE/ link.
      let episodeUrl = null;
      let episodeHtml = null;
      const seriesHtml = yield (yield fetch(candidate.href, { headers: HEADERS, skipSizeCheck: true })).text();
      const $s = cheerio.load(seriesHtml);
      if ($s("#dgt-watch[data-term]").length) {
        episodeUrl = candidate.href;
        episodeHtml = seriesHtml;
      } else {
        let fallbackState = null;
        $s("a[href*='/episode/']").each((_, el) => {
          const href = $s(el).attr("href");
          const m = href && href.match(epRe);
          if (!m) return;
          const abs = href.startsWith("http") ? href : BASE_URL + href;
          if (+m[1] === wantSeason && +m[2] === wantEp) { episodeUrl = abs; }
          else if (!fallbackState && +m[1] === wantSeason) fallbackState = abs;
        });
        if (!episodeUrl) episodeUrl = fallbackState;
      }
      diagnostics.log("episode.selected", { url: episodeUrl });
      if (!episodeUrl)
        { diagnostics.log("stage.empty", { location: "anime-dekho:episode" }); return []; }
      if (!episodeHtml)
        episodeHtml = yield (yield fetch(episodeUrl, { headers: HEADERS, skipSizeCheck: true })).text();

      const $e = cheerio.load(episodeHtml);
      const watch = $e("#dgt-watch");
      const postId = +(watch.attr("data-title") || 0);
      const episodeId = +(watch.attr("data-term") || 0);
      const nonceMatch = episodeHtml.match(/"nonce":"([a-f0-9]+)"/i);
      const nonce = nonceMatch ? nonceMatch[1] : "";
      diagnostics.log("page.parsed", { postId, episodeId, hasNonce: !!nonce });
      if (!postId || !episodeId)
        { diagnostics.log("stage.empty", { location: "anime-dekho:watch-attrs" }); return []; }

      // Sources: POST /wp-json/dgt/v1/watch. Guests hit an ad/Turnstile gate (unsolvable server-side).
      const apiResponse = yield (yield fetch(`${BASE_URL}/wp-json/dgt/v1/watch`, {
        method: "POST",
        headers: Object.assign({}, HEADERS, {
          "Content-Type": "application/json",
          "Accept": "application/json",
          "Origin": BASE_URL,
          "Referer": episodeUrl,
          ...(nonce ? { "X-WP-Nonce": nonce } : {})
        }),
        body: JSON.stringify({ post_id: postId, episode_id: episodeId })
      })).json();

      if (!apiResponse || apiResponse.gated) {
        diagnostics.log("stage.empty", { location: "anime-dekho:gated" });
        console.warn("[AnimeDekho] stream sources are behind an ad/Turnstile gate for guests");
        return [];
      }

      const sources = Array.isArray(apiResponse.sources) ? apiResponse.sources : [];
      const streams = sources
        .filter((src) => src && (src.embed || src.url) && src.show_embed !== false)
        .map((src) => ({
          url: src.embed || src.url,
          quality: src.quality || "Unknown",
          title: `AnimeDekho${src.server ? " - " + src.server : ""} [S${wantSeason}E${wantEp}]`,
          subtitles: []
        }));
      diagnostics.log("servers.parsed", { count: streams.length });
      return streams;
    } catch (e) {
      diagnostics.log("provider.failed", { errorType: e.name });
      { diagnostics.log("stage.empty", { location: "anime-dekho:217" }); return []; }
    }
  });
}
var { extract } = require_extractors();
function wrappedGetStreams(...args) {
  return __async(this, null, function* () {
    const streams = yield getStreams(...args);
    diagnostics.log("candidates.found", { count: streams.length });
    const finalStreams = [];
    for (const s of streams) {
      if (!s.url)
        continue;
      diagnostics.log("server.start", { url: s.url });
      const ext = yield extract(s.url);
      diagnostics.log("server.resolved", { url: s.url, extracted: !!ext, source: ext?.source });
      if (ext) {
        s.url = ext.url;
        if (ext.quality !== "Unknown")
          s.quality = ext.quality;
        finalStreams.push(s);
      } else if (s.url.includes(".mp4") || s.url.includes(".m3u8") || s.url.includes(".mkv") || s.url.includes(".avi") || s.url.startsWith("magnet:") || s.url.includes("/api/file/") || s.url.includes(".cloudflarestorage.com")) {
        finalStreams.push(s);
      }
    }
    return finalStreams;
  });
}
module.exports = { getStreams: (...args) => diagnostics.run(() => wrappedGetStreams(...args), args) };
