const crypto = require("crypto");
const axios = require("axios").create({ timeout: 30000 });
const { inferSubtitleMimeType } = require("../utils/subtitles");

const HEXA_API = "https://theemoviedb.hexa.su/api/tmdb";
const CAP_API = "https://cap.hexa.su/15d2cf0395";
const ENC_DEC_API = "https://enc-dec.app/api";
// Keep a single provider attempt below the aggregate endpoint's 15-second budget.
const REQUEST_TIMEOUT_MS = 30000;

// The cap token is valid for 20 invocations; stay a little under that.
const TOKEN_MAX_USES = 18;

const HEXA_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36",
  Referer: "https://hexa.su/",
  Accept: "text/plain",
  "X-Fingerprint-Lite": "e9136c41504646444",
};

const CHALLENGE_HEADERS = {
  "accept-language":
    "en-US,en;q=0.9,ru;q=0.8,fr;q=0.7,bg;q=0.6,pl;q=0.5,id;q=0.4,zh-CN;q=0.3,zh;q=0.2,ja;q=0.1,es;q=0.1",
  origin: "https://hexa.su",
  referer: "https://hexa.su/",
  "user-agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36 OPR/129.0.0.0 (Edition std-2)",
};

// Headers a player should use when fetching the resulting streams.
const PLAYBACK_HEADERS = {
  "User-Agent": HEXA_HEADERS["User-Agent"],
  Referer: HEXA_HEADERS.Referer,
};

function isHttpUrl(value) {
  if (typeof value !== "string") return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function parsePayload(value) {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function validateBridgeResponse(data, label = "decryption") {
  if (
    !data ||
    data.status !== 200 ||
    data.result === undefined ||
    data.result === null
  ) {
    const status = data && data.status !== undefined ? data.status : "unknown";
    const error = data && data.error ? String(data.error) : "unknown";
    throw new Error(`Hexa ${label} failed (status=${status}, error=${error})`);
  }
  return data.result;
}

function inferStreamType(url, rawType) {
  const type = String(rawType || "").toLowerCase();
  if (type.includes("hls") || /\.m3u8(?:$|[?#])/i.test(url)) return "hls";
  if (type.includes("dash") || /\.mpd(?:$|[?#])/i.test(url)) return "dash";
  return "direct";
}

function normalizeQuality(value) {
  const quality = String(value || "Auto").trim();
  if (/^\d{3,4}$/.test(quality)) return `${quality}p`;
  return quality || "Auto";
}

const MEDIA_URL_RE = /\.(?:m3u8|mpd|mp4|mkv|webm|srt|vtt|ass|ssa)(?:$|[?#])/i;
const SKIP_KEYS = ["url", "file", "src", "playlist", "link", "headers"];
// Keys that wrap results rather than naming a server.
const GENERIC_KEY_RE =
  /^(?:sources?|streams?|data|result|results|items|links?|files?|qualities|subtitles?|tracks?|captions?|servers?|playlist|videos?|urls?|headers|images?|response|payload)$/i;

function collectStreamCandidates(
  value,
  inherited = {},
  output = [],
  seenObjects = new Set(),
  nested = false,
) {
  const parsed = parsePayload(value);

  // A decrypted result may be a bare URL string. Nested strings only count
  // when they look like media, so poster/thumbnail URLs are not picked up.
  if (typeof parsed === "string") {
    if (isHttpUrl(parsed) && (!nested || MEDIA_URL_RE.test(parsed))) {
      output.push({
        url: parsed,
        quality: inherited.quality,
        language: inherited.language,
        server: inherited.server,
        type: inherited.type,
        headers: null,
      });
    }
    return output;
  }

  if (!parsed || typeof parsed !== "object") return output;
  if (seenObjects.has(parsed)) return output;
  seenObjects.add(parsed);

  if (Array.isArray(parsed)) {
    parsed.forEach((item) =>
      collectStreamCandidates(item, inherited, output, seenObjects, nested),
    );
    return output;
  }

  const quality =
    parsed.quality || parsed.label || parsed.resolution || inherited.quality;
  const language = parsed.language || parsed.lang || inherited.language;

  // Server name: declared on the object, otherwise inherited from a parent.
  const serverValue = [
    parsed.server,
    parsed.serverName,
    parsed.server_name,
    parsed.provider,
    parsed.source,
    parsed.name,
  ].find((v) => typeof v === "string" && v.trim() && !isHttpUrl(v));
  const server = serverValue ? serverValue.trim() : inherited.server;

  const url =
    parsed.url || parsed.file || parsed.src || parsed.playlist || parsed.link;
  if (isHttpUrl(url)) {
    output.push({
      url,
      quality,
      language,
      server,
      type: parsed.type || parsed.format || inherited.type,
      headers:
        parsed.headers && typeof parsed.headers === "object"
          ? parsed.headers
          : null,
    });
  }

  Object.entries(parsed).forEach(([key, child]) => {
    if (SKIP_KEYS.includes(key)) return;
    const next = { ...inherited, server };
    if (/^\d{3,4}p?$/i.test(key)) {
      next.quality = key;
    } else if (
      !serverValue &&
      (typeof child === "string" || (child && typeof child === "object")) &&
      !GENERIC_KEY_RE.test(key) &&
      !/^\d+$/.test(key)
    ) {
      // Payloads shaped like { alpha: {...}, bravo: {...} } name servers by key.
      next.server = key;
    }
    collectStreamCandidates(child, next, output, seenObjects, true);
  });
  return output;
}

function normalizeSubtitles(payload) {
  const candidates = collectStreamCandidates(payload);
  const seen = new Set();
  return candidates.flatMap((item) => {
    if (!isHttpUrl(item.url) || seen.has(item.url)) return [];
    if (!/\.(?:srt|vtt|ass|ssa)(?:$|[?#])/i.test(item.url)) return [];
    seen.add(item.url);
    const language = String(item.language || item.quality || "Unknown").trim();
    return [
      {
        url: item.url,
        mimeType: inferSubtitleMimeType(item.url),
        label: language,
        language,
        headers: {},
      },
    ];
  });
}

function formatServerLabel(server) {
  const label = String(server || "").trim();
  return label ? label.charAt(0).toUpperCase() + label.slice(1) : "";
}

function normalizeStreams(payload, subtitles = []) {
  const candidates = collectStreamCandidates(payload);
  const seen = new Set();
  return candidates.flatMap((item) => {
    if (!isHttpUrl(item.url)) return [];
    if (/\.(?:srt|vtt|ass|ssa)(?:$|[?#])/i.test(item.url)) return [];
    // Dedupe per server so the same URL listed by two servers is kept for both.
    const serverLabel = formatServerLabel(item.server);
    const dedupeKey = `${serverLabel}|${item.url}`;
    if (seen.has(dedupeKey)) return [];
    seen.add(dedupeKey);
    const type = inferStreamType(item.url, item.type);
    const quality = normalizeQuality(item.quality);
    const languageValue = String(item.language || "").trim();
    const language =
      languageValue &&
      languageValue.toLowerCase() !== quality.toLowerCase() &&
      languageValue.toLowerCase() !== "auto"
        ? ` ${languageValue}`
        : "";
    return [
      {
        name: serverLabel ? `Hexa ${serverLabel}` : "Hexa",
        title: `Hexa${serverLabel ? ` - ${serverLabel}` : ""}${language} - ${quality}`,
        url: item.url,
        quality,
        provider: "hexa",
        type,
        ...(type === "hls"
          ? { mimeType: "application/vnd.apple.mpegurl" }
          : {}),
        ...(type === "dash" ? { mimeType: "application/dash+xml" } : {}),
        headers: item.headers
          ? { ...PLAYBACK_HEADERS, ...item.headers }
          : { ...PLAYBACK_HEADERS },
        subtitles,
      },
    ];
  });
}

function buildHexaUrl(tmdbId, mediaType, seasonNum, episodeNum) {
  const isSeries = mediaType === "tv" || mediaType === "series";
  const id = encodeURIComponent(tmdbId);
  return isSeries
    ? `${HEXA_API}/tv/${id}/season/${seasonNum}/episode/${episodeNum}/images`
    : `${HEXA_API}/movie/${id}/images`;
}

// --- Cap challenge token -------------------------------------------------
// Solve the challenge: request it, have enc-dec.app solve it, then redeem it.
async function solveCapToken() {
  const challenge = (
    await axios.post(`${CAP_API}/challenge`, undefined, {
      headers: CHALLENGE_HEADERS,
      timeout: REQUEST_TIMEOUT_MS,
    })
  ).data;

  const solved = await axios.post(
    `${ENC_DEC_API}/enc-hexa`,
    { challenge_data: challenge },
    {
      headers: { "Content-Type": "application/json" },
      timeout: REQUEST_TIMEOUT_MS,
    },
  );
  const solution = validateBridgeResponse(solved.data, "challenge solving");

  const redeemed = await axios.post(`${CAP_API}/redeem`, solution, {
    headers: { ...CHALLENGE_HEADERS, "Content-Type": "application/json" },
    timeout: REQUEST_TIMEOUT_MS,
  });
  const token = redeemed.data && redeemed.data.token;
  if (typeof token !== "string" || !token) {
    throw new Error("Hexa challenge redeem returned no token");
  }
  return token;
}

// The token is valid for ~20 uses, so cache it and share one in-flight solve.
let cachedToken = null;
let cachedTokenUses = 0;
let pendingToken = null;

async function getCapToken({ forceRefresh = false } = {}) {
  if (forceRefresh) {
    cachedToken = null;
    cachedTokenUses = 0;
  }
  if (cachedToken && cachedTokenUses < TOKEN_MAX_USES) {
    cachedTokenUses += 1;
    return cachedToken;
  }
  if (!pendingToken) {
    pendingToken = solveCapToken()
      .then((token) => {
        cachedToken = token;
        cachedTokenUses = 0;
        return token;
      })
      .finally(() => {
        pendingToken = null;
      });
  }
  const token = await pendingToken;
  cachedTokenUses += 1;
  return token;
}

// --- Main fetch ----------------------------------------------------------
async function fetchEncrypted(sourceUrl, token, key) {
  const response = await axios.get(sourceUrl, {
    headers: {
      ...HEXA_HEADERS,
      "X-Cap-Token": token,
      "X-Api-Key": key,
    },
    responseType: "text",
    transformResponse: [(data) => data],
    timeout: REQUEST_TIMEOUT_MS,
  });
  return typeof response.data === "string"
    ? response.data
    : JSON.stringify(response.data);
}

async function fetchHexaPayload(sourceUrl) {
  // A fresh 32-byte hex key is generated per request and sent to the decryptor.
  const key = crypto.randomBytes(32).toString("hex");
  let encrypted;
  try {
    encrypted = await fetchEncrypted(sourceUrl, await getCapToken(), key);
  } catch (error) {
    if (![401, 403].includes(error.response?.status)) throw error;
    const refreshed = await getCapToken({ forceRefresh: true });
    encrypted = await fetchEncrypted(sourceUrl, refreshed, key);
  }

  const decrypted = await axios.post(
    `${ENC_DEC_API}/dec-hexa`,
    { text: encrypted, key },
    {
      headers: { "Content-Type": "application/json" },
      timeout: REQUEST_TIMEOUT_MS,
    },
  );
  return parsePayload(validateBridgeResponse(decrypted.data));
}

async function getHexaStreams(
  tmdbId,
  mediaType = "movie",
  seasonNum = null,
  episodeNum = null,
) {
  const isSeries = mediaType === "tv" || mediaType === "series";
  const season = Number(seasonNum);
  const episode = Number(episodeNum);
  if (
    isSeries &&
    (!Number.isInteger(season) ||
      season < 1 ||
      !Number.isInteger(episode) ||
      episode < 1)
  ) {
    console.warn("[Hexa] Series request is missing season or episode");
    return [];
  }

  const sourceUrl = buildHexaUrl(tmdbId, mediaType, seasonNum, episodeNum);
  try {
    const payload = await fetchHexaPayload(sourceUrl);
    const subtitles = normalizeSubtitles(payload);
    const streams = normalizeStreams(payload, subtitles);
    const serverNames = [
      ...new Set(streams.map((s) => s.name.replace(/^Hexa\s*/, "") || "default")),
    ];
    console.log(
      `[Hexa] Emitted ${streams.length} stream(s) from ${serverNames.length} server(s) [${serverNames.join(", ")}]; subtitles=${subtitles.length}`,
    );
    return streams;
  } catch (error) {
    console.warn(`[Hexa] Request failed: ${error.message}`);
    return [];
  }
}

module.exports = {
  getHexaStreams,
  buildHexaUrl,
  getCapToken,
  normalizeStreams,
  normalizeSubtitles,
};
