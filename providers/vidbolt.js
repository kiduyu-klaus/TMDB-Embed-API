const BASE_URL = "https://vidbolt.xyz";

// Detailed request logging with complete, unredacted URLs (local debugging).
// Set PROVIDER_LOG_REDACT=1 to force redaction back on.
const diagnostics = require('../utils/providerTrace').createProviderTrace('VidBolt', { redact: false });
const tracedFetch = diagnostics.fetch;

const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36";
const P_HEADERS = {
    "Referer": `${BASE_URL}/`,
    "User-Agent": USER_AGENT,
};

// Player pages only render inside an iframe navigation context; without these
// headers the site returns 404 for every /movie and /tv route.
const EMBED_HEADERS = {
    "User-Agent": USER_AGENT,
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Sec-Fetch-Dest": "iframe",
    "Sec-Fetch-Mode": "navigate",
    "Sec-Fetch-Site": "cross-site",
    "Referer": "https://example.com/",
};

// /api/resolve sits behind Cloudflare and an app-level token. The Sec-Fetch/
// Origin headers satisfy Cloudflare; x-vb-token (scraped from the embed page)
// authorises the request. Without the token the API answers {"error":"Forbidden"}.
function resolveHeaders(token, referer) {
    const headers = {
        "User-Agent": USER_AGENT,
        "Accept": "application/json, text/plain, */*",
        "Referer": referer || `${BASE_URL}/`,
        "Origin": BASE_URL,
        "Sec-Fetch-Site": "same-origin",
        "Sec-Fetch-Mode": "cors",
        "Sec-Fetch-Dest": "empty",
    };
    if (token) headers["x-vb-token"] = token;
    return headers;
}

const SERVERS = ["orion", "atlas", "comet", "quantum", "vega", "dracula", "stray"];
const SERVER_LABELS = {
    orion: "Orion",
    atlas: "Atlas",
    comet: "Comet",
    quantum: "Quantum",
    vega: "Vega",
    dracula: "Dracula",
    stray: "Stray",
};

const QUALITY_ORDER = ["2160p", "1080p", "720p", "480p", "360p", "240p"];

function pickBestQuality(qualities) {
    if (!Array.isArray(qualities)) return null;
    const normalized = qualities.map((q) => String(q).trim().toLowerCase());
    for (const target of QUALITY_ORDER) {
        if (normalized.includes(target)) return target;
    }
    return null;
}

function parseQuality(rawQuality, qualities) {
    const best = pickBestQuality(qualities);
    if (best) return best;
    const normalized = String(rawQuality || "").trim().toLowerCase();
    if (/2160|4k|uhd/.test(normalized)) return "2160p";
    if (/1080|fhd/.test(normalized)) return "1080p";
    if (/720/.test(normalized)) return "720p";
    if (/480/.test(normalized)) return "480p";
    if (/360/.test(normalized)) return "360p";
    return "Auto";
}

// The player bootstraps with a per-page token (window.__vbTok) that the
// /api/resolve endpoint requires via the x-vb-token header.
async function fetchEmbedToken(pagePath) {
    try {
        const response = await tracedFetch(`${BASE_URL}${pagePath}`, { headers: EMBED_HEADERS });
        if (!response.ok) {
            diagnostics.log('embed.empty', { pagePath, status: response.status });
            return null;
        }
        const html = await response.text();
        const match = html.match(/__vbTok\s*=\s*["']([^"']+)["']/);
        const token = match ? match[1] : null;
        diagnostics.log('embed.token', { pagePath, hasToken: Boolean(token) });
        return token;
    } catch (error) {
        diagnostics.log('embed.failed', { pagePath, error: error.message });
        return null;
    }
}

async function fetchResolverPayload(queryString, token, referer) {
    try {
        const response = await tracedFetch(`${BASE_URL}/api/resolve?${queryString}`, { headers: resolveHeaders(token, referer) });
        if (!response.ok) {
            diagnostics.log('resolver.empty', { queryString, status: response.status });
            return null;
        }
        return await response.json();
    } catch (error) {
        diagnostics.log('resolver.failed', { queryString, error: error.message });
        return null;
    }
}

function parseSources(payload) {
    const stream = payload && payload.stream;
    const rawSources = stream && Array.isArray(stream.sources) ? stream.sources : [];
    const seenUrls = new Set();
    const candidates = [];

    for (const source of rawSources) {
        if (!source || typeof source.url !== "string" || !source.url || seenUrls.has(source.url)) continue;
        seenUrls.add(source.url);
        candidates.push({ url: source.url, quality: parseQuality(source.quality || source.name, source.qualities) });
    }

    return {
        candidates,
        serverName: stream && typeof stream.server === "string" ? stream.server : "",
    };
}

async function locateSources(queryString, token, referer) {
    const results = await Promise.all([
        (async () => {
            const parsed = parseSources(await fetchResolverPayload(queryString, token, referer));
            const serverName = parsed.serverName || 'default';
            diagnostics.log('resolver.primary', { queryString, candidates: parsed.candidates.length, server: serverName });
            return { requestedServer: 'default', candidates: parsed.candidates, serverName };
        })(),
        SERVERS.map(async (server) => {
            const parsed = parseSources(await fetchResolverPayload(`${queryString}&prefer=${server}`, token, referer));
            diagnostics.log('resolver.fallback', { server, candidates: parsed.candidates.length, serverName: parsed.serverName });
            return { requestedServer: server, candidates: parsed.candidates, serverName: parsed.serverName || server };
        })
    ].flat());

    const candidatesByUrl = new Map();
    for (const result of results) {
        for (const candidate of result.candidates) {
            const existing = candidatesByUrl.get(candidate.url);
            if (existing) {
                if (!existing.requestedServers.includes(result.requestedServer)) {
                    existing.requestedServers.push(result.requestedServer);
                }
                continue;
            }
            candidatesByUrl.set(candidate.url, {
                ...candidate,
                serverName: result.serverName,
                requestedServers: [result.requestedServer],
            });
        }
    }

    const candidates = [...candidatesByUrl.values()];
    const serverResults = results.map(({ requestedServer, serverName, candidates: serverCandidates }) => ({
        requestedServer,
        serverName,
        candidates: serverCandidates.length,
    }));
    diagnostics.log('resolver.aggregate', { serverResults, uniqueCandidates: candidates.length });
    return { candidates, serverResults };
}

function formatServer(serverName) {
    if (!serverName) return "";
    const label = SERVER_LABELS[serverName.toLowerCase()] || `${serverName.charAt(0).toUpperCase()}${serverName.slice(1)}`;
    return ` \u2022 ${label}`;
}

async function getStreams(tmdbId, mediaType, season, episode) {
    const args = [tmdbId, mediaType, season, episode];
    return diagnostics.run(() => getStreamsImpl(...args), args);
}

async function getStreamsImpl(tmdbId, mediaType, season, episode) {
    if (!/^\d+$/.test(String(tmdbId))) {
        diagnostics.log('request.rejected', { tmdbId, mediaType });
        return [];
    }

    const isSeries = mediaType === "tv";
    if (!isSeries && mediaType !== "movie") {
        diagnostics.log('request.rejected', { tmdbId, mediaType });
        return [];
    }
    if (isSeries && (season == null || episode == null)) {
        diagnostics.log('request.rejected', { tmdbId, mediaType, season, episode });
        return [];
    }

    const pagePath = isSeries ? `/tv/${tmdbId}/${season}/${episode}` : `/movie/${tmdbId}`;
    const queryString = isSeries
        ? `type=tv&id=${tmdbId}&season=${season}&episode=${episode}&hevc=0`
        : `type=movie&id=${tmdbId}&hevc=0`;
    const referer = `${BASE_URL}${pagePath}`;

    const token = await fetchEmbedToken(pagePath);
    const { candidates, serverResults } = await locateSources(queryString, token, referer);

    const streams = candidates.map(({ url, quality, serverName, requestedServers }) => {
        const serverLabel = formatServer(serverName);
        const label = `VidBolt${serverLabel} \u2022 ${quality}`;
        return {
            name: label,
            title: label,
            url,
            quality,
            server: serverName,
            requestedServers,
            headers: P_HEADERS,
        };
    });

    diagnostics.log('streams.resolved', {
        count: streams.length,
        serverResults,
        streams: streams.map((s) => ({ name: s.name, quality: s.quality, server: s.server, requestedServers: s.requestedServers, url: s.url }))
    });

    return streams;
}

module.exports = { getStreams };
