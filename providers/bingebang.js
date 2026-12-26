const fs = require('node:fs');
const path = require('node:path');
const { config } = require('../utils/config');

// Detailed request logging with complete, unredacted URLs (local debugging).
// Set PROVIDER_LOG_REDACT=1 to force redaction back on.
const diagnostics = require('../utils/providerTrace').createProviderTrace('BingeBang', { redact: false });
const fetch = diagnostics.fetch;

const PROXY_LIST_PATH = path.join(__dirname, '..', 'utils', 'vidfast-proxies.json');
const PREFERRED_PROXY = 'http://202.150.89.244:3128';
const PROXY_PROBE_LIMIT = 100;
let bingebangProxyUrl = '';

// Rynara (racz.to) scrape logic, wrapped in the provider diagnostics/logging layer.
var TMDB_API_KEY = "307b7b8ef035c6aa336900aef4e203bd";

function getStreams(tmdbId, mediaType, season, episode) {
  var PROVIDER = "Vidy";
  var BASE_URL = "https://www.racz.to";
  var API_BASE = "https://api.wecollege.net";
  var TMDB_API = "https://api.themoviedb.org/3";
  var TMDB_KEY = (typeof TMDB_API_KEY !== "undefined" && TMDB_API_KEY) || "307b7b8ef035c6aa336900aef4e203bd";
  var USER_AGENT = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36";
  var IS_TV = typeof setTimeout === "undefined" && typeof TextEncoder === "undefined" && typeof crypto === "undefined";
  var IS_SMART = String(fetch).indexOf("__nuvioNativeFetch") !== -1;
  var BLOCKING = IS_TV && !IS_SMART;
  var HEADERS = {
    "User-Agent": USER_AGENT,
    "Accept": "*/*",
    "Accept-Language": "en-US,en;q=0.8",
    "Referer": BASE_URL + "/",
    "Origin": BASE_URL
  };
  var SERVERS = [
    ["miami", "Miami"], ["boise", "Boise"], ["nashville", "Nashville"], ["chicago", "Chicago"],
    ["vegas", "Vegas"], ["reno", "Reno"], ["oakland", "Oakland"], ["seattle", "Seattle"],
    ["phoenix", "Phoenix"], ["atlanta", "Atlanta"], ["portland", "Portland"], ["austin", "Austin"],
    ["dallas", "Dallas"], ["munich", "Munich German"], ["berlin", "Berlin German"],
    ["paris", "Paris French"], ["delhi", "Delhi"], ["cancun", "Cancun Spanish"]
  ];
  var QUALITY_RANK = { "2160p": 3, "1080p": 2, "Auto": 1 };

  mediaType = String(mediaType || "").toLowerCase().trim();
  if (mediaType === "series" || mediaType === "show" || mediaType === "other") mediaType = "tv";

  function runAll(list, fn) {
    var results = new Array(list.length);
    var next = 0;
    var workers = [];
    var width = BLOCKING ? 1 : IS_SMART ? 4 : list.length;

    function worker() {
      var i = next;
      if (i >= list.length) return Promise.resolve();
      next += 1;
      return Promise.resolve()
        .then(function () { return fn(list[i]); })
        .then(function (r) { results[i] = r; }, function () { results[i] = null; })
        .then(worker);
    }

    while (workers.length < width && workers.length < list.length) workers.push(worker());
    return Promise.all(workers).then(function () { return results; });
  }

  function buildQuery() {
    var isTv = mediaType === "tv";
    if (!/^\d+$/.test(String(tmdbId))) return null;
    if (!isTv && mediaType !== "movie") return null;
    if (isTv && (!/^\d+$/.test(String(season)) || !/^\d+$/.test(String(episode)))) return null;
    if (isTv && (Number(season) < 1 || Number(episode) < 1)) return null;
    return {
      id: String(tmdbId),
      season: isTv ? Number(season) : 1,
      episode: isTv ? Number(episode) : 1
    };
  }

  function fetchJson(url, headers) {
    return Promise.resolve()
      .then(function () { return fetch(url, { headers: headers || HEADERS }); })
      .then(function (res) { return res && res.status === 200 ? res.json() : null; })
      .then(null, function () { return null; });
  }

  function parseJson(text) {
    try {
      return JSON.parse(text);
    } catch (e) {
      return null;
    }
  }

  function fetchTmdbInfo(query) {
    var url = TMDB_API + "/" + mediaType + "/" + query.id + "?api_key=" + TMDB_KEY + "&language=en&append_to_response=external_ids,translations";
    return fetchJson(url, { "User-Agent": USER_AGENT, "Accept": "application/json" }).then(function (data) {
      var isTv = mediaType === "tv";
      var title = data && (isTv ? data.name : data.title);
      if (typeof title !== "string" || !title.trim()) return null;
      var external = data.external_ids || {};
      var german = "";
      var list = data.translations && data.translations.translations;
      var entries = (Array.isArray(list) ? list : []).filter(function (item) {
        return !!item && item.iso_639_1 === "de";
      });
      if (entries.length && entries[0].data) german = entries[0].data.title || entries[0].data.name || "";
      return {
        title: title,
        original: String((isTv ? data.original_name : data.original_title) || ""),
        german: german === title ? "" : String(german),
        imdbId: String((!isTv && data.imdb_id) || external.imdb_id || ""),
        year: parseInt(String((isTv ? data.first_air_date : data.release_date) || "").slice(0, 4), 10) || 0
      };
    });
  }

  function multiply(a, b) {
    var low = (a & 65535) * (b & 65535);
    var cross = ((a >>> 16) * (b & 65535) + (a & 65535) * (b >>> 16)) & 65535;
    return (low + cross * 65536) | 0;
  }

  function mix(value) {
    var v = value ^ (value >>> 16);
    v = multiply(v, -2048144789);
    v ^= v >>> 13;
    v = multiply(v, -1028477387);
    return v ^ (v >>> 16);
  }

  function rotate(value, shift) {
    var s = shift & 31;
    return s === 0 ? value : (value << s) | (value >>> (32 - s));
  }

  function keystream(seed, mediaId, length) {
    var hash = -2128831035;
    var slots = new Array(61);
    var out = [];
    var i;
    for (i = 0; i < seed.length; i++) hash = multiply(hash ^ seed.charCodeAt(i), 16777619);
    var n = mix(mix(hash) ^ mix((Number(mediaId) >>> 0) ^ -1640531527));
    for (i = 0; i < 8; i++) {
      var slot = (n >>> 0) % 61;
      n = rotate((n + -1640531527) | 0, 7 + (7 & i));
      slots[slot] = n ^ mix(n);
      n = mix((n + slot) | 0);
    }
    var acc = mix(-1515870811 ^ n);
    for (var counter = 0; out.length < length; counter++) {
      var index = (acc >>> 0) % 61;
      var known = slots[index] !== undefined;
      var salt = (known ? slots[index] : 0) ^ multiply(-1640531527, counter + 1);
      var blended = known ? acc | salt : acc ^ salt;
      var rotated = rotate((blended + acc) | 0, index & 31) ^ rotate(acc, 31 & (index * 7));
      acc = mix((rotated + -1640531527) | 0);
      slots[index] = acc;
      out.push(acc & 255, (acc >>> 8) & 255, (acc >>> 16) & 255, (acc >>> 24) & 255);
    }
    return out;
  }

  function decodeBase64(input) {
    var text = String(input).replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
    if (text.length % 4 === 1 || !/^[A-Za-z0-9+\/]*$/.test(text)) return null;
    var bytes = [];
    var buffer = 0;
    var bits = 0;
    for (var i = 0; i < text.length; i++) {
      buffer = ((buffer << 6) | "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".indexOf(text.charAt(i))) & 16777215;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        bytes.push((buffer >> bits) & 255);
      }
    }
    return bytes;
  }

  function decodeUtf8(bytes) {
    var parts = [];
    for (var i = 0; i < bytes.length; i++) parts.push((bytes[i] < 16 ? "%0" : "%") + bytes[i].toString(16));
    return decodeURIComponent(parts.join(""));
  }

  function decrypt(payload, seed, mediaId) {
    var raw = decodeBase64(payload);
    if (!raw || raw.length <= 4) return null;
    var mask = keystream(seed, mediaId, raw.length);
    var plain = raw.map(function (value, i) { return value ^ mask[i]; });
    if (plain[0] !== 109 || plain[1] !== 118 || plain[2] !== 109 || plain[3] !== 49) return null;
    return decodeUtf8(plain.slice(4));
  }

  function currentSeed(mediaId) {
    if (seedPool.promise && Date.now() < seedPool.expires) return seedPool.promise;
    seedPool.expires = Infinity;
    seedPool.promise = fetchJson(API_BASE + "/seed?mediaId=" + mediaId).then(function (reply) {
      var seed = reply && reply.seed;
      if (typeof seed !== "string" || !seed.trim()) return null;
      seedPool.expires = Date.now() - 5000 + (Number(reply.ttlMs) || 30000);
      return seed;
    });
    return seedPool.promise;
  }

  function encodeForm(value) {
    return encodeURIComponent(value).replace(/[!'()~]/g, function (c) {
      return "%" + c.charCodeAt(0).toString(16).toUpperCase();
    }).replace(/%20/g, "+");
  }

  function encodeTitle(value) {
    return encodeForm(value).replace(/\+/g, "%20").replace(/%/g, "%25");
  }

  function buildSourceUrl(city, query, info, seed) {
    var url = API_BASE + "/" + city + "/sources?title=" + encodeTitle(info.title)
      + "&mediaType=" + mediaType + "&year=" + info.year
      + "&episodeId=" + query.episode + "&seasonId=" + query.season + "&tmdbId=" + query.id;
    if (info.imdbId) url += "&imdbId=" + info.imdbId;
    if (city === "munich") url += "&language=german";
    if (city === "berlin" && info.german) url += "&altTitle=" + encodeTitle(info.german);
    if ((city === "nashville" || city === "chicago") && info.original && info.original !== info.title) {
      url += "&altTitle=" + encodeTitle(info.original);
    }
    return url + "&seed=" + encodeForm(seed);
  }

  function fetchServer(server, query, info) {
    var attempts = -1;
    var strikes = 0;
    var transportRetries = 1;
    var serverRetries = 1;

    function retry() {
      attempts += 1;
      if (attempts >= 6) return null;
      return currentSeed(query.id).then(function (seed) {
        if (!seed) return null;
        return Promise.resolve()
          .then(function () { return fetch(buildSourceUrl(server[0], query, info, seed), { headers: HEADERS }); })
          .then(function (res) {
            if (res.status !== 200) return { status: res.status, body: "" };
            return res.text().then(function (body) { return { status: 200, body: body }; });
          })
          .then(function (reply) {
            if (reply.status === 200) {
              var plain = decrypt(reply.body, seed, query.id);
              if (plain !== null) return parseJson(plain);
              strikes += 1;
              if (strikes >= 2) {
                seedPool.promise = null;
                strikes = 0;
              }
              return retry();
            }
            if (reply.status === 401) {
              strikes += 1;
              if (strikes >= 3) {
                seedPool.promise = null;
                strikes = 0;
              }
              return retry();
            }
            if (reply.status === 500 && serverRetries > 0) {
              serverRetries -= 1;
              return retry();
            }
            return null;
          }, function () {
            if (transportRetries < 1) return null;
            transportRetries -= 1;
            return retry();
          });
      });
    }

    return Promise.resolve(retry());
  }

  function qualityOf(label) {
    var value = label.toLowerCase();
    if (value === "4k") return "2160p";
    if (value === "2160p" || value === "1080p") return value;
    return value === "sd" || /^\d+p$/.test(value) ? "" : "Auto";
  }

  function typeOf(url) {
    var path = url.split("?")[0].toLowerCase();
    if (/\.mpd$/.test(path)) return "dash";
    return url.indexOf("/mp4/") !== -1 || /\.mp4$/.test(path) ? "mp4" : "hls";
  }

  function itemsOf(reply, key) {
    var list = reply && reply[key];
    return (Array.isArray(list) ? list : []).filter(function (item) {
      return !!item && typeof item.url === "string" && /^https?:\/\//.test(item.url);
    });
  }

  function collectStreams(replies) {
    var seen = Object.create(null);
    var rows = [];
    replies.forEach(function (reply, i) {
      itemsOf(reply, "sources").forEach(function (source) {
        var label = String(source.quality || "").trim();
        var quality = qualityOf(label);
        if (!label || !quality || seen[source.url]) return;
        if (SERVERS[i][0] === "austin" && label !== "English") return;
        seen[source.url] = true;
        rows.push({ url: source.url, server: SERVERS[i][1], label: quality === "Auto" ? label : quality, quality: quality, order: rows.length });
      });
    });
    return rows;
  }

  function collectSubtitles(replies) {
    var seenUrls = Object.create(null);
    var seenNames = Object.create(null);
    var subtitles = [];
    replies.forEach(function (reply, i) {
      itemsOf(reply, "subtitles").forEach(function (item) {
        var found = /\.(vtt|srt)$/.exec(item.url.split("?")[0].toLowerCase());
        var format = item.type ? String(item.type).toLowerCase() : found ? found[1] : "";
        var name = String(item.language || "").trim() ? String(item.language) : String(item.lang || "");
        var cut = name.indexOf(" - [");
        if (cut > 0) name = name.slice(0, cut).trim();
        if ((format !== "vtt" && format !== "srt") || !name || seenUrls[item.url]) return;
        seenUrls[item.url] = true;
        var key = name.toLowerCase();
        if (seenNames[key]) name = name + " (" + SERVERS[i][1] + ")";
        seenNames[key] = true;
        subtitles.push({ url: item.url, language: name });
      });
    });
    return subtitles;
  }

  function rank(rows) {
    return rows.sort(function (a, b) {
      return QUALITY_RANK[b.quality] - QUALITY_RANK[a.quality] || a.order - b.order;
    });
  }

  function buildSortTag(rank) {
    var bits = Math.max(0, 11099 - rank).toString(2);
    while (bits.length < 20) bits = "0" + bits;
    return bits.split("").map(function (bit) {
      return bit === "1" ? "\uFEFF" : "\u200B";
    }).join("");
  }

  function toStream(row, position, subtitles) {
    var type = typeOf(row.url);
    var tag = IS_SMART || (IS_TV && mediaType === "tv") ? "" : buildSortTag(11099 - position);
    var label = tag + [PROVIDER, row.server, row.label, type.toUpperCase()].join(" \u2022 ");
    var stream = {
      name: label,
      title: label,
      url: row.url,
      quality: row.quality,
      headers: {
        "User-Agent": USER_AGENT,
        "Accept-Language": "en-US,en;q=0.8",
        "Referer": BASE_URL + "/",
        "Origin": BASE_URL
      }
    };
    if (type !== "mp4") stream.type = type;
    if (subtitles.length) stream.subtitles = subtitles;
    return stream;
  }

  var seedPool = { promise: null, expires: 0 };

  try {
    var query = buildQuery();
    if (!query) return Promise.resolve([]);

    return fetchTmdbInfo(query).then(function (info) {
      if (!info) return [];
      return runAll(SERVERS, function (server) {
        return fetchServer(server, query, info);
      }).then(function (replies) {
        var subtitles = collectSubtitles(replies);
        return rank(collectStreams(replies)).map(function (row, position) {
          return toStream(row, position, subtitles);
        });
      });
    }).then(null, function () {
      return [];
    });
  } catch (e) {
    return Promise.resolve([]);
  }
}

async function wrappedGetStreams(...args) {
  try {
    const streams = await getStreams(...args);
    const list = Array.isArray(streams) ? streams : [];
    diagnostics.log("candidates.found", { count: list.length });
    return list;
  } catch (e) {
    diagnostics.log("provider.failed", { errorType: e && e.name });
    return [];
  }
}

function getBingebangProxyStatus() {
  return {
    enabled: config.bingebangProxyEnabled === true,
    selectedProxy: bingebangProxyUrl || null,
    listAvailable: fs.existsSync(PROXY_LIST_PATH),
    probeLimit: PROXY_PROBE_LIMIT,
    preferredProxy: config.bingebangPreferredProxyEnabled !== false ? PREFERRED_PROXY : null,
    preferredProxyEnabled: config.bingebangPreferredProxyEnabled !== false,
    sharedList: 'utils/vidfast-proxies.json'
  };
}

module.exports = {
  getStreams: (...args) => diagnostics.run(() => wrappedGetStreams(...args), args),
  getBingebangProxyStatus
};
