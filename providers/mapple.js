const crypto = require("crypto");
const os = require("os");
const { Worker } = require("worker_threads");
const diagnostics = require('../utils/providerTrace').createProviderTrace('Mapple');
const tracedFetch = diagnostics.fetch;

const BASE_URL = "https://mapple.fun";
const DESKTOP_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36 OPR/137.0.0.0";
const SUBTITLE_SERVER_ACTION_ID = "408b3c776e981e622e339a1dd7a4372bb6f8295727";
const STREAM_CACHE_TTL_MS = 10 * 60 * 1000;
const SESSION_CACHE_TTL_MS = 15 * 60 * 1000;
const SUBTITLE_CACHE_TTL_MS = 30 * 60 * 1000;
const SOURCE_RESOLVE_TIMEOUT_MS = 4000;

const streamCache = new Map();
const sessionCache = new Map();
const subtitleCache = new Map();

const SOURCES = [
    { name: "Poseidon", key: "s25" },
    { name: "Prometheus", key: "s10" },
    { name: "Zeus", key: "mapple" },
    { name: "Athena", key: "s2" },
    { name: "Astraeus", key: "s28" },
    { name: "Apollo", key: "s19" },
    { name: "Hera", key: "s4" },
    { name: "Persephone", key: "s12" },
    { name: "Aphrodite", key: "s6" },
    { name: "Demeter", key: "s7" },
    { name: "Dionysus", key: "s8" }
];

function hasLeadingZeroBits(hash, bits) {
    const fullBytes = Math.floor(bits / 8);
    const remainingBits = bits % 8;
    for (let i = 0; i < fullBytes; i++) {
        if (hash[i] !== 0) return false;
    }
    if (remainingBits > 0) {
        const mask = 0xff << (8 - remainingBits);
        if ((hash[fullBytes] & mask) !== 0) return false;
    }
    return true;
}

function solveProofOfWorkSync(challenge, difficulty) {
    for (let nonce = 0; nonce <= 50000000; nonce++) {
        const hash = crypto.createHash("sha256").update(`${challenge}${nonce}`).digest();
        if (hasLeadingZeroBits(hash, difficulty)) return String(nonce);
    }
    return null;
}

async function solveProofOfWork(challenge, difficulty) {
    const workerCount = Math.min(
        4,
        typeof os.availableParallelism === "function"
            ? os.availableParallelism()
            : (os.cpus()?.length || 1)
    );
    const maxNonce = 50000000;
    const script = `
        const { parentPort, workerData } = require("worker_threads");
        const crypto = require("crypto");
        function hasLeadingZeroBits(hash, bits) {
            const fullBytes = Math.floor(bits / 8);
            const remainingBits = bits % 8;
            for (let i = 0; i < fullBytes; i++) if (hash[i] !== 0) return false;
            if (remainingBits > 0) {
                const mask = 0xff << (8 - remainingBits);
                if ((hash[fullBytes] & mask) !== 0) return false;
            }
            return true;
        }
        for (let nonce = workerData.start; nonce <= workerData.end; nonce++) {
            const hash = crypto.createHash("sha256")
                .update(workerData.challenge + nonce)
                .digest();
            if (hasLeadingZeroBits(hash, workerData.difficulty)) {
                parentPort.postMessage(String(nonce));
                break;
            }
        }
    `;

    return new Promise(resolve => {
        const workers = [];
        let settled = false;
        const finish = value => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            for (const worker of workers) worker.terminate();
            resolve(value);
        };
        const timer = setTimeout(() => finish(solveProofOfWorkSync(challenge, difficulty)), 12000);
        const chunk = Math.ceil((maxNonce + 1) / workerCount);

        for (let index = 0; index < workerCount; index++) {
            const worker = new Worker(script, {
                eval: true,
                workerData: {
                    challenge,
                    difficulty,
                    start: index * chunk,
                    end: Math.min(maxNonce, (index + 1) * chunk - 1)
                }
            });
            workers.push(worker);
            worker.once("message", finish);
            worker.once("error", () => {
                if (workers.every(item => item.threadId === -1)) finish(null);
            });
        }
    });
}

function createCookieJar() {
    const cookies = new Map();
    return {
        update(response) {
            let values = [];
            try {
                if (typeof response?.headers?.getSetCookie === "function") {
                    values = response.headers.getSetCookie() || [];
                } else {
                    const value = response?.headers?.get("set-cookie");
                    if (value) values = [value];
                }
            } catch (_) {}
            for (const value of values) {
                const pair = value.split(";", 1)[0];
                const separator = pair.indexOf("=");
                if (separator > 0) cookies.set(pair.slice(0, separator), pair.slice(separator + 1));
            }
        },
        serialize() {
            return [...cookies.entries()].map(([key, value]) => `${key}=${value}`).join("; ");
        }
    };
}

function apiHeaders(referer, jar, json = false) {
    const headers = {
        Accept: "*/*",
        Origin: BASE_URL,
        Referer: referer,
        "User-Agent": DESKTOP_UA
    };
    if (json) headers["Content-Type"] = "application/json";
    const cookie = jar?.serialize();
    if (cookie) headers.Cookie = cookie;
    return headers;
}

async function createSession(tmdbId, mediaType, tvSlug, referer) {
    const cacheKey = `${mediaType}:${tmdbId}:${tvSlug || "-"}`;
    const cached = sessionCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < SESSION_CACHE_TTL_MS) return cached.session;

    const jar = createCookieJar();
    try {
        const home = await tracedFetch(`${BASE_URL}/`, {
            headers: { "User-Agent": DESKTOP_UA, Accept: "text/html" }
        });
        jar.update(home);
        await home.text();

        const bootstrapResponse = await tracedFetch(`${BASE_URL}/api/ui/bootstrap`, {
            method: "POST",
            headers: apiHeaders(referer, jar, true),
            body: "{}"
        });
        jar.update(bootstrapResponse);
        if (!bootstrapResponse.ok) return null;
        const bootstrap = await bootstrapResponse.json();
        const requestToken = bootstrap?.token;
        if (!requestToken) return null;

        const mediaPayload = {
            mediaId: Number(tmdbId),
            mediaType,
            tv_slug: tvSlug,
            requestToken
        };

        const mediaResponse = await tracedFetch(`${BASE_URL}/api/media-session`, {
            method: "POST",
            headers: apiHeaders(referer, jar, true),
            body: JSON.stringify(mediaPayload)
        });
        jar.update(mediaResponse);
        if (!mediaResponse.ok) return null;
        const mediaSession = await mediaResponse.json();

        if (mediaSession?.requiresPow && mediaSession.pow) {
            const nonce = await solveProofOfWork(mediaSession.pow.challenge, mediaSession.pow.difficulty || 18);
            if (nonce === null) return null;
            mediaPayload.pow = {
                challengeId: mediaSession.pow.challengeId,
                nonce
            };
        }

        const playbackResponse = await tracedFetch(`${BASE_URL}/api/media-session`, {
            method: "POST",
            headers: apiHeaders(referer, jar, true),
            body: JSON.stringify(mediaPayload)
        });
        jar.update(playbackResponse);
        if (!playbackResponse.ok) return null;
        const playback = await playbackResponse.json();
        if (!playback?.token) return null;

        const session = { requestToken, playbackToken: playback.token, jar, referer };
        sessionCache.set(cacheKey, { session, ts: Date.now() });
        return session;
    } catch (error) {
        diagnostics.log("session.error", { tmdbId, mediaType, error: error.message });
        return null;
    }
}

async function fetchServerStream(server, tmdbId, mediaType, tvSlug, session) {
    try {
        const prepareResponse = await tracedFetch(`${BASE_URL}/api/media/prepare`, {
            method: "POST",
            headers: apiHeaders(session.referer, session.jar, true),
            body: JSON.stringify({
                data: {
                    mediaId: Number(tmdbId),
                    mediaType,
                    tv_slug: tvSlug,
                    source: server.key
                },
                endpoint: "stream-encrypted",
                requestToken: session.requestToken
            })
        });
        session.jar.update(prepareResponse);
        if (!prepareResponse.ok) return null;
        const prepare = await prepareResponse.json();
        if (!prepare?.url) return null;

        const separator = prepare.url.includes("?") ? "&" : "?";
        const streamUrl =
            `${BASE_URL}${prepare.url}${separator}requestToken=${encodeURIComponent(session.requestToken)}` +
            `&token=${encodeURIComponent(session.playbackToken)}`;
        const resolvedResponse = await tracedFetch(streamUrl, {
            headers: apiHeaders(session.referer, session.jar)
        });
        session.jar.update(resolvedResponse);
        if (!resolvedResponse.ok) return null;
        const resolved = await resolvedResponse.json();
        const url = resolved?.success ? resolved?.data?.stream_url : "";
        if (!url || String(url).includes("playback-unavailable")) return null;

        return {
            name: `Mapple • ${server.name}`,
            title: `Mapple • ${server.name}`,
            source: server.key,
            url,
            quality: "Auto",
            headers: {
                Referer: `${BASE_URL}/`,
                Origin: BASE_URL,
                "User-Agent": DESKTOP_UA
            },
            behaviorHints: {
                notWebReady: true,
                proxyHeaders: {
                    request: {
                        Referer: `${BASE_URL}/`
                    }
                }
            }
        };
    } catch (error) {
        diagnostics.log("source.error", { source: server.key, error: error.message });
        return null;
    }
}

function extractSubtitleArray(responseText) {
    for (const line of responseText.split(/\r?\n/)) {
        const match = line.match(/^\d+:([\s\S]*)$/);
        if (!match) continue;
        try {
            const value = JSON.parse(match[1]);
            if (Array.isArray(value) &&
                value.some(item => item && typeof item.url === "string")) {
                return value;
            }
        } catch (_) {}
    }
    return [];
}

async function fetchSubtitles(tmdbId, mediaType, session) {
    const cacheKey = `${mediaType}:${tmdbId}`;
    const cached = subtitleCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < SUBTITLE_CACHE_TTL_MS) return cached.subtitles;

    try {
        const response = await tracedFetch(session.referer, {
            method: "POST",
            headers: {
                ...apiHeaders(session.referer, session.jar),
                Accept: "text/x-component",
                "Next-Action": SUBTITLE_SERVER_ACTION_ID,
                "Content-Type": "text/plain;charset=UTF-8"
            },
            body: JSON.stringify([{ mediaId: Number(tmdbId), mediaType }])
        });
        session.jar.update(response);
        if (!response.ok) return [];
        const text = await response.text();
        const subtitles = extractSubtitleArray(text)
            .filter(subtitle => subtitle && typeof subtitle.url === "string")
            .map(subtitle => ({
                url: subtitle.url,
                lang: subtitle.lang || "und",
                label: subtitle.label || subtitle.lang || "Unknown"
            }));
        subtitleCache.set(cacheKey, { subtitles, ts: Date.now() });
        return subtitles;
    } catch (error) {
        diagnostics.log("subtitles.error", { tmdbId, mediaType, error: error.message });
        return [];
    }
}

async function resolveSources(tmdbId, mediaType, tvSlug, session) {
    const resolved = [];
    let releaseReady;
    const ready = new Promise(resolve => { releaseReady = resolve; });
    let deadlineTimer;
    const deadline = new Promise(resolve => {
        deadlineTimer = setTimeout(resolve, SOURCE_RESOLVE_TIMEOUT_MS);
    });

    const tasks = SOURCES.map(async source => {
        try {
            const stream = await fetchServerStream(source, tmdbId, mediaType, tvSlug, session);
            if (stream) {
                resolved.push(stream);
                if (resolved.length >= 2) releaseReady();
            }
        } catch (_) {}
    });

    await Promise.race([ready, deadline, Promise.all(tasks)]);
    clearTimeout(deadlineTimer);
    return resolved;
}

async function getStreamsImpl(tmdbId, mediaType, season, episode) {
    try {
        if (!/^\d+$/.test(String(tmdbId))) return [];
        const type = mediaType === "tv" ? "tv" : "movie";
        if (type === "tv" && (season == null || episode == null)) return [];

        const tvSlug = type === "tv" ? `${Number(season)}-${Number(episode)}` : "";
        const cacheKey = `${type}:${tmdbId}:${tvSlug || "-"}`;
        const cached = streamCache.get(cacheKey);
        if (cached && Date.now() - cached.ts < STREAM_CACHE_TTL_MS) {
            diagnostics.log("streams.cache-hit", { tmdbId, mediaType: type, count: cached.streams.length });
            return cached.streams;
        }

        const referer = type === "tv"
            ? `${BASE_URL}/watch/tv/${tmdbId}-${Number(season)}-${Number(episode)}`
            : `${BASE_URL}/watch/movie/${tmdbId}`;
        const session = await createSession(tmdbId, type, tvSlug, referer);
        if (!session) return [];

        const [results, subtitles] = await Promise.all([
            resolveSources(tmdbId, type, tvSlug, session),
            fetchSubtitles(tmdbId, type, session)
        ]);
        const seen = new Set();
        const streams = results.filter(stream => {
            if (!stream || !stream.url || seen.has(stream.url)) return false;
            seen.add(stream.url);
            return true;
        }).map(stream => subtitles.length ? { ...stream, subtitles } : stream);
        if (streams.length) streamCache.set(cacheKey, { streams, ts: Date.now() });
        diagnostics.log("streams.resolved", {
            tmdbId,
            mediaType: type,
            season,
            episode,
            attemptedSources: SOURCES.map(source => source.key),
            resolvedSources: streams.map(stream => stream.source),
            count: streams.length
        });
        return streams;
    } catch (error) {
        diagnostics.log("extract.error", { tmdbId, mediaType, season, episode, error: error.message });
        return [];
    }
}

async function getStreams(tmdbId, mediaType, season, episode) {
    const args = [tmdbId, mediaType, season, episode];
    return diagnostics.run(() => getStreamsImpl(...args), args);
}

module.exports = { getStreams };
