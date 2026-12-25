const { getTmdbApiKey } = require('../utils/tmdbKey');
const { config } = require('../utils/config');

// Detailed request logging with complete, unredacted URLs (local debugging).
// Set PROVIDER_LOG_REDACT=1 to force redaction back on.
const diagnostics = require('../utils/providerTrace').createProviderTrace('Videasy', { redact: false });
const tracedFetch = diagnostics.fetch;
const proxy = require('../utils/providerProxy').createProviderProxy({
    provider: 'Videasy',
    config,
    settingKey: 'videasyProxyEnabled',
    tracedFetch,
    log: diagnostics.log,
    bypassOrigins: ['https://api.themoviedb.org']
});
const providerFetch = proxy.fetch;

const VIDEASY_API = 'https://api.wecollege.net';
const VIDEASY_ORIGIN = 'https://www.vidy.st';

const TMDB_TIMEOUT_MS = 5000;
const SEED_TIMEOUT_MS = 5000;
const SERVER_TIMEOUT_MS = 4000;

// The upstream API checks Origin/Referer against the current vidy.st host.
const VIDEASY_HEADERS = {
    'Accept': '*/*',
    'Accept-Language': 'en-US,en;q=0.9',
    'Origin': VIDEASY_ORIGIN,
    'Referer': `${VIDEASY_ORIGIN}/`,
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36'
};

// Every server of the current vidy.st player. All of them are queried and
// every one contributes its own streams - a dead server only removes its own
// results.
const SERVERS = [
    { id: 'miami', label: 'Miami', language: 'Original' },
    { id: 'boise', label: 'Boise', language: 'Original' },
    { id: 'nashville', label: 'Nashville', language: 'Original', useOriginalTitleAlt: true },
    { id: 'chicago', label: 'Chicago', language: 'Original', useOriginalTitleAlt: true },
    { id: 'vegas', label: 'Vegas', language: 'Original' },
    { id: 'reno', label: 'Reno', language: 'Original' },
    { id: 'oakland', label: 'Oakland', language: 'Original' },
    { id: 'seattle', label: 'Seattle', language: 'Original' },
    { id: 'phoenix', label: 'Phoenix', language: 'Original' },
    { id: 'atlanta', label: 'Atlanta', language: 'Original' },
    { id: 'portland', label: 'Portland', language: 'Original' },
    { id: 'austin', label: 'Austin', language: 'Original' },
    { id: 'dallas', label: 'Dallas', language: 'Original' },
    { id: 'munich', label: 'Munich', language: 'German', queryLanguage: 'german' },
    { id: 'berlin', label: 'Berlin', language: 'German', useGermanTitle: true },
    { id: 'paris', label: 'Paris', language: 'French' },
    { id: 'delhi', label: 'Delhi', language: 'Hindi' },
    { id: 'cancun', label: 'Cancun', language: 'Spanish' }
];

function encodeRfc3986(value) {
    return encodeURIComponent(value).replace(/[!'()*]/g, character =>
        `%${character.charCodeAt(0).toString(16).toUpperCase()}`
    );
}

// The upstream expects a double encoded title: "Game of Thrones" -> "Game%20of%20Thrones"
// -> "Game%2520of%2520Thrones".
function doubleEncode(value) {
    return encodeRfc3986(encodeRfc3986(value));
}

function withTimeout(factory, ms, label) {
    const controller = new AbortController();
    const timer = setTimeout(() => {
        try { controller.abort(new Error(`${label} hard timeout ${ms}ms`)); } catch { /* noop */ }
    }, ms);
    return Promise.resolve()
        .then(() => factory(controller.signal))
        .finally(() => clearTimeout(timer));
}

// ---------------------------------------------------------------------------
// vidy.st source payload decryption (client-side stream cipher).
// The payload is base64url ("mvm1" magic + ciphertext) XORed with a PRNG
// stream derived from the per-request seed and the TMDB id.
// ---------------------------------------------------------------------------
const CIPHER_CONSTANTS = [
    1116352408, 1899447441, 3049323471, 3921009573, 961987163, 1508970993,
    2453635748, 2870763221, 3624381080, 310598401, 607225278, 1426881987,
    1925078388, 2162078206, 2614888103, 3248222580
];
const PAYLOAD_MAGIC = [109, 118, 109, 49]; // "mvm1"

function mix32(value) {
    value >>>= 0;
    value ^= value >>> 16;
    value = Math.imul(value, 2246822507) >>> 0;
    value ^= value >>> 13;
    value = Math.imul(value, 3266489909) >>> 0;
    value ^= value >>> 16;
    return value >>> 0;
}

function rotateLeft32(value, amount) {
    value >>>= 0;
    amount &= 31;
    if (amount === 0) return value >>> 0;
    return (value << amount | value >>> (32 - amount)) >>> 0;
}

function isEvenPair(value) {
    return (value * (value + 1) & 1) === 0;
}

function isOddPair(value) {
    return (value * (value + 1) & 1) === 1;
}

function fnvLikeHash(text) {
    let hash = 2166136261;
    for (let i = 0; i < text.length; i++) {
        hash = Math.imul(hash ^ text.charCodeAt(i), 16777619) >>> 0;
    }
    return mix32(hash);
}

function seedAccumulator(text) {
    let acc = 1732584193;
    for (let i = 0; i < text.length; i++) {
        acc = rotateLeft32((acc ^ Math.imul(text.charCodeAt(i), CIPHER_CONSTANTS[15 & i])) >>> 0, 5);
    }
    return mix32(acc);
}

function rc4State(key) {
    const state = Array(256);
    for (let i = 0; i < 256; i++) state[i] = i;
    let j = 0;
    for (let i = 0; i < 256; i++) {
        j = j + state[i] + key.charCodeAt(i % key.length) & 255;
        const swap = state[i];
        state[i] = state[j];
        state[j] = swap;
    }
    return state;
}

function buildCipherState(seed, mediaId) {
    if (isOddPair(seed.length)) {
        return {
            state: rc4State(seed),
            acc: seedAccumulator(seed) >>> 0
        };
    }

    const state = Array(61);
    let acc = mix32(fnvLikeHash(seed) ^ mix32((mediaId >>> 0) ^ 2654435769)) >>> 0;
    for (let i = 0; i < 8; i++) {
        if (isEvenPair(i)) {
            const slot = acc % 61;
            acc = rotateLeft32((acc + 2654435769) >>> 0, 7 + (7 & i));
            state[slot] = (acc ^ mix32(acc)) >>> 0;
            acc = mix32((acc + slot) >>> 0);
        } else {
            state[i] = CIPHER_CONSTANTS[15 & i];
        }
    }
    return { state, acc: mix32(2779096485 ^ acc) >>> 0 };
}

function nextCipherWord(cipherState, counter) {
    const state = cipherState.state;
    let acc = cipherState.acc;
    const slot = acc % 61;
    const missing = 0 - Number(slot in state);
    const slotValue = state[slot] >>> 0;
    const mixed = (slotValue ^ Math.imul(2654435769, counter + 1) >>> 0) >>> 0;
    const diff = ((acc ^ mixed) >>> 0 | (acc & mixed & missing) >>> 0) >>> 0;
    acc = mix32(((rotateLeft32((diff + acc) >>> 0, 31 & slot) ^ rotateLeft32(acc, 31 & Math.imul(slot, 7))) >>> 0) + 2654435769 >>> 0);
    state[slot] = acc >>> 0;
    cipherState.acc = acc;
    return acc >>> 0;
}

function decodeBase64Url(value) {
    const normalized = String(value)
        .replace(/-/g, '+')
        .replace(/_/g, '/')
        .padEnd(4 * Math.ceil(String(value).length / 4), '=');
    return new Uint8Array(Buffer.from(normalized, 'base64'));
}

function decryptSourcesPayload(encryptedText, seed, mediaId) {
    const ciphertext = decodeBase64Url(encryptedText);
    const cipherState = buildCipherState(seed, Number(mediaId));
    const plain = new Uint8Array(ciphertext.length);
    let counter = 0;

    for (let offset = 0; offset < ciphertext.length;) {
        const word = nextCipherWord(cipherState, counter++);
        plain[offset++] = word & 255;
        if (offset < ciphertext.length) plain[offset++] = word >>> 8 & 255;
        if (offset < ciphertext.length) plain[offset++] = word >>> 16 & 255;
        if (offset < ciphertext.length) plain[offset++] = word >>> 24 & 255;
    }

    for (let i = 0; i < ciphertext.length; i++) plain[i] ^= ciphertext[i];
    for (let i = 0; i < PAYLOAD_MAGIC.length; i++) {
        if (plain[i] !== PAYLOAD_MAGIC[i]) {
            throw new Error('decrypt failed: bad seed or tampered payload');
        }
    }
    return Buffer.from(plain.subarray(PAYLOAD_MAGIC.length)).toString('utf8');
}

function getSources(payload) {
    let parsed = payload;
    if (typeof parsed === 'string') {
        try {
            parsed = JSON.parse(parsed);
        } catch {
            return [];
        }
    }
    if (Array.isArray(parsed)) return parsed;
    return parsed && Array.isArray(parsed.sources) ? parsed.sources : [];
}

function getSubtitles(payload) {
    const subtitles = payload && !Array.isArray(payload) ? payload.subtitles : null;
    if (!Array.isArray(subtitles)) return [];
    return subtitles.filter(entry => entry && typeof entry.url === 'string' && entry.url);
}

function buildServerQuery(server, details, tmdbId, seasonNum, episodeNum, seed) {
    const mediaType = details.type === 'tv' ? 'tv' : 'movie';
    const title = details.title || '';
    const params = new URLSearchParams();
    params.set('title', encodeRfc3986(title));
    params.set('mediaType', mediaType);
    params.set('year', String(details.year || ''));
    if (details.totalSeasons) params.set('totalSeasons', String(details.totalSeasons));
    if (mediaType === 'tv') {
        params.set('episodeId', String(episodeNum));
        params.set('seasonId', String(seasonNum));
    }
    params.set('tmdbId', String(tmdbId));
    params.set('imdbId', details.imdbId || '');
    if (server.queryLanguage) params.set('language', server.queryLanguage);
    if (server.useOriginalTitleAlt && details.originalTitle && details.originalTitle !== title) {
        params.set('altTitle', encodeRfc3986(details.originalTitle));
    } else if (server.useGermanTitle && details.germanTitle) {
        params.set('altTitle', encodeRfc3986(details.germanTitle));
    }
    params.set('seed', seed);
    return params.toString();
}

function buildSourceUrl(server, details, tmdbId, seasonNum, episodeNum, seed) {
    return `${VIDEASY_API}/${server.id}/sources?${buildServerQuery(server, details, tmdbId, seasonNum, episodeNum, seed)}`;
}

async function fetchSeed(tmdbId, signal) {
    const response = await providerFetch(
        `${VIDEASY_API}/seed?mediaId=${encodeURIComponent(tmdbId)}`,
        { headers: VIDEASY_HEADERS, signal }
    );
    if (!response.ok) throw new Error(`seed HTTP ${response.status}`);
    const data = await response.json();
    if (!data || !data.seed) throw new Error('seed missing from response');
    return data.seed;
}

async function getVideasyStreams(tmdbId, mediaType = 'movie', seasonNum = null, episodeNum = null) {
    const args = [tmdbId, mediaType, seasonNum, episodeNum];
    return diagnostics.run(() => getVideasyStreamsImpl(...args), args);
}

async function getVideasyStreamsImpl(tmdbId, mediaType, seasonNum, episodeNum) {
    const isSeries = mediaType === 'tv' || mediaType === 'series';
    if (isSeries && (!Number.isInteger(Number(seasonNum)) || Number(seasonNum) < 1 ||
        !Number.isInteger(Number(episodeNum)) || Number(episodeNum) < 1)) {
        diagnostics.log('abort.missing_episode', { tmdbId, mediaType, seasonNum, episodeNum });
        return [];
    }

    const tmdbKey = getTmdbApiKey();
    if (!tmdbKey) {
        diagnostics.log('abort.no_tmdb_key', { tmdbId, mediaType });
        return [];
    }

    // ---- TMDB metadata ----
    let details;
    try {
        const type = isSeries ? 'tv' : 'movie';
        const url = `https://api.themoviedb.org/3/${type}/${encodeURIComponent(tmdbId)}` +
            `?api_key=${encodeURIComponent(tmdbKey)}` +
            `&append_to_response=external_ids,alternative_titles`;
        const data = await withTimeout(async signal => {
            const response = await providerFetch(url, { signal });
            if (!response.ok) throw new Error(`TMDB HTTP ${response.status}`);
            return response.json();
        }, TMDB_TIMEOUT_MS, 'tmdb');

        if (!data || data.status_code) {
            diagnostics.log('abort.tmdb_error', { tmdbId, status: data && data.status_code });
            return [];
        }
        const alternate = data.alternative_titles || {};
        const alternateEntries = alternate.results || alternate.titles || [];
        const germanEntry = alternateEntries.find(entry =>
            String((entry && entry.iso_3166_1) || '').toUpperCase() === 'DE'
        );
        details = {
            title: data.title || data.name || '',
            originalTitle: data.original_title || data.original_name || '',
            year: (data.release_date || data.first_air_date || '').split('-')[0],
            imdbId: (data.external_ids && data.external_ids.imdb_id) || '',
            germanTitle: germanEntry && germanEntry.title ? germanEntry.title : '',
            totalSeasons: data.number_of_seasons || null,
            type
        };
    } catch (error) {
        diagnostics.log('abort.tmdb_failed', {
            tmdbId,
            errorType: error && error.name,
            error: error && error.message
        });
        return [];
    }

    if (!details.title) {
        diagnostics.log('abort.no_title', { tmdbId, mediaType });
        return [];
    }
    diagnostics.log('tmdb.resolved', {
        tmdbId, mediaType, title: details.title, year: details.year,
        imdbId: details.imdbId, germanTitle: details.germanTitle
    });

    // ---- Seed ----
    let seed;
    try {
        seed = await withTimeout(signal => fetchSeed(tmdbId, signal), SEED_TIMEOUT_MS, 'seed');
    } catch (error) {
        diagnostics.log('abort.seed_failed', {
            tmdbId,
            errorType: error && error.name,
            error: error && error.message
        });
        return [];
    }
    diagnostics.log('seed.resolved', { tmdbId, hasSeed: !!seed });

    // ---- Query every server; each one has its own hard budget ----
    const started = Date.now();
    const settled = await Promise.allSettled(SERVERS.map(server =>
        withTimeout(
            signal => fetchServerStreamsWithSignal(server, details, tmdbId, seasonNum, episodeNum, seed, signal),
            SERVER_TIMEOUT_MS,
            `server ${server.id}`
        )
    ));

    const streams = [];
    const seen = new Set();
    const failed = [];
    settled.forEach((result, index) => {
        const server = SERVERS[index];
        if (result.status === 'rejected') {
            const reason = result.reason;
            const message = reason && reason.message ? reason.message : String(reason);
            failed.push({ server: server.id, error: message });
            diagnostics.log('server.failed', { server: server.id, error: message });
            return;
        }
        const value = Array.isArray(result.value) ? result.value : [];
        value.forEach(stream => {
            if (!stream || !stream.url) return;
            if (seen.has(stream.url)) return;
            seen.add(stream.url);
            streams.push(stream);
        });
    });

    diagnostics.log('streams.resolved', {
        tmdbId, mediaType, seasonNum, episodeNum,
        servers: SERVERS.length,
        failedServers: failed,
        elapsedMs: Date.now() - started,
        count: streams.length
    });
    return streams;
}

async function fetchServerStreamsWithSignal(server, details, tmdbId, seasonNum, episodeNum, seed, outerSignal) {
    const url = buildSourceUrl(server, details, tmdbId, seasonNum, episodeNum, seed);
    diagnostics.log('server.request', { server: server.id, label: server.label, url });

    let encryptedText;
    {
        const response = await providerFetch(url, {
            headers: VIDEASY_HEADERS,
            signal: outerSignal
        });
        if (!response.ok) {
            diagnostics.log('server.http_error', { server: server.id, status: response.status });
            return [];
        }
        encryptedText = await response.text();
    }

    if (!encryptedText || encryptedText.length < 20 || encryptedText.startsWith('<')) {
        diagnostics.log('server.empty_response', {
            server: server.id,
            length: encryptedText ? encryptedText.length : 0
        });
        return [];
    }

    let payload;
    try {
        payload = JSON.parse(decryptSourcesPayload(encryptedText, seed, tmdbId));
    } catch (error) {
        diagnostics.log('server.decrypt_failed', {
            server: server.id,
            errorType: error && error.name,
            error: error && error.message
        });
        return [];
    }

    const sources = getSources(payload);
    const subtitles = getSubtitles(payload);
    const kept = sources.filter(source => source && typeof source.url === 'string' && source.url);
    diagnostics.log('server.result', {
        server: server.id,
        label: server.label,
        total: sources.length,
        kept: kept.length,
        dropped: sources.length - kept.length,
        qualities: kept.map(source => source.quality || 'Auto')
    });

    return kept.map(source => {
        const quality = source.quality || 'Auto';
        const name = `Videasy ${server.label} ${quality}`;
        return {
            name,
            title: `${name} - ${server.language}`,
            url: source.url,
            quality,
            language: server.language,
            provider: 'Videasy',
            subtitles: subtitles.map(subtitle => ({ ...subtitle })),
            headers: {
                Referer: VIDEASY_HEADERS.Referer,
                Origin: VIDEASY_HEADERS.Origin
            }
        };
    });
}

module.exports = {
    getVideasyStreams,
    getStreams: getVideasyStreams,
    buildSourceUrl,
    SERVERS,
    getVideasyProxyStatus: proxy.getStatus
};
