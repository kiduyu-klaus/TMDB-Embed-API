const axios = require('axios').create({ timeout: 30000 });

const json5 = require('json5');

const crypto = require('node:crypto');

const stringSimilarity = require('string-similarity');

const { getTmdbApiKey } = require('../utils/tmdbKey');
const diagnostics = require('../utils/providerTrace').createProviderTrace('flixcloud', { redact: false });
const tracedGet = (url, options = {}) => diagnostics.axiosGet(axios, url, options);
const tracedPost = (url, data, options = {}) => diagnostics.axiosPost(axios, url, data, options);



const FLIXCLOUD_BASE = 'https://flixcloud.cc';

const REANIME_BASE = 'https://reanime.to';

const ENC_DEC_API = 'https://enc-dec.app/api';

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36';



const FLIXCLOUD_HEADERS = {

    'User-Agent': USER_AGENT,

    'Referer': `${FLIXCLOUD_BASE}/`

};



const REANIME_HEADERS = {

    'User-Agent': USER_AGENT,

    'Accept': 'application/json',

    'Referer': `${REANIME_BASE}/`

};



function validateEncDec(data, path) {

    if (!data || data.status !== 200) {

        console.warn(`[Flixcloud] enc-dec request failed at ${path}: status=${data?.status || 'unknown'}`);

        return null;

    }

    return data.result;

}



function normalizeSubtitles(subtitles) {

    if (!Array.isArray(subtitles)) return [];

    return subtitles.flatMap((subtitle, index) => {

        const url = subtitle?.url || subtitle?.file;

        if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return [];

        const cleanUrl = url.trim();

        const extension = cleanUrl.split('?')[0].split('.').pop()?.toLowerCase();
        const format = String(subtitle.type || extension || 'srt').toLowerCase();
        // SUP is bitmap subtitles and cannot be decoded by Media3 text renderers.
        if (format === 'sup') return [];
        const mimeType = format === 'vtt'
            ? 'text/vtt'
            : format === 'ass' || format === 'ssa'
                ? 'text/x-ssa'
                : 'application/x-subrip';

        const language = subtitle.language || subtitle.lang || subtitle.lan || 'und';

        const label = subtitle.label || subtitle.language || subtitle.lanName || 'Unknown';

        return [{

            id: subtitle.id || `flixcloud-subtitle-${index + 1}`,

            url: cleanUrl,

            mimeType,

            label,

            language,

            headers: {},

            lang: language,

            format

        }];

    });

}



function normalizeTitle(value) {

    return String(value || '')

        .toLowerCase()

        .replace(/[^a-z0-9]+/g, ' ')

        .trim();

}



function candidateTitles(candidate) {

    const title = candidate?.title || {};

    return [title.english, title.romaji, title.user_preferred, title.native]

        .filter(Boolean);

}



function titleScore(candidate, wantedTitle) {

    const normalizedWanted = normalizeTitle(wantedTitle);

    return Math.max(0, ...candidateTitles(candidate).map(title =>

        stringSimilarity.compareTwoStrings(normalizedWanted, normalizeTitle(title))

    ));

}



function isFormatCompatible(format, type) {

    const normalized = String(format || '').toUpperCase();

    return type === 'movie' ? normalized === 'MOVIE' : normalized !== 'MOVIE';

}



async function fetchTmdbMetadata(tmdbId, type) {

    const apiKey = getTmdbApiKey();

    if (!apiKey) throw new Error('TMDB API key is not configured');

    const response = await tracedGet(`https://api.themoviedb.org/3/${type}/${encodeURIComponent(tmdbId)}`, {

        params: { api_key: apiKey },

        timeout: 30000

    });

    return {

        title: type === 'tv' ? response.data?.name : response.data?.title,

        year: Number(String(type === 'tv' ? response.data?.first_air_date : response.data?.release_date).slice(0, 4)) || null

    };

}



async function findReanimeCandidate(tmdbId, title, year, type, seasonNum) {

    const searchResponse = await tracedGet(`${REANIME_BASE}/api/v1/search`, {

        headers: REANIME_HEADERS,

        params: { q: title, limit: 30, offset: 0 },

        timeout: 30000

    });

    const searchResults = Array.isArray(searchResponse.data?.results) ? searchResponse.data.results : [];

    const likelyResults = searchResults

        .filter(item => item?.anime_id && isFormatCompatible(item.format, type))

        .sort((a, b) => titleScore(b, title) - titleScore(a, title))

        .slice(0, 12);



    const detailResults = await Promise.all(likelyResults.map(async item => {

        try {

            const response = await tracedGet(`${REANIME_BASE}/api/v1/anime/${encodeURIComponent(item.anime_id)}`, {

                headers: REANIME_HEADERS,

                timeout: 30000

            });

            return response.data;

        } catch (error) {

            console.warn(`[Flixcloud] ReAnime candidate ${item.anime_id} failed: ${error.message}`);

            return null;

        }

    }));

    const candidates = detailResults.filter(Boolean);

    const wantedTmdbId = Number(tmdbId);

    const wantedSeason = Number(seasonNum || 1);



    const exactMatches = candidates.filter(candidate => Number(candidate.themoviedb_id) === wantedTmdbId);

    if (type === 'tv') {

        const exactSeason = exactMatches.find(candidate =>

            Number(candidate.external_seasons?.tmdb || 1) === wantedSeason

        );

        if (exactSeason) return exactSeason;

    } else if (exactMatches.length > 0) {

        return exactMatches.sort((a, b) => titleScore(b, title) - titleScore(a, title))[0];

    }



    // Some ReAnime records do not carry a TMDB id. Only accept a very close

    // title/year match so an unrelated fuzzy search result is never returned.

    return candidates

        .filter(candidate => titleScore(candidate, title) >= 0.92)

        .filter(candidate => !year || !candidate.season_year || Math.abs(Number(candidate.season_year) - year) <= 1)

        .filter(candidate => type !== 'tv' || Number(candidate.external_seasons?.tmdb || 1) === wantedSeason)

        .sort((a, b) => titleScore(b, title) - titleScore(a, title))[0] || null;

}



async function findFlixcloudEmbedUrls(tmdbId, title, year, type, seasonNum, episodeNum) {
    let candidate = await findReanimeCandidate(tmdbId, title, year, type, seasonNum);
    if (!candidate) return [];

    let episode = type === 'movie' ? 1 : Number(episodeNum);
    let anilistId = Number(candidate.anilist_id || 0);
    if (!Number.isInteger(episode) || episode < 1 || anilistId < 1) return [];

    const fetchServers = async (id, episodeNumber) => tracedGet(`${REANIME_BASE}/api/flix/${id}/${episodeNumber}`, {
        headers: REANIME_HEADERS,
        timeout: 30000
    });
    let response = await fetchServers(anilistId, episode);
    let servers = response.data?.success && Array.isArray(response.data.servers)
        ? response.data.servers
        : [];

    // TMDB numbers a split cour continuously (e.g. episodes 13-24), while
    // ReAnime exposes each cour as a separate 12-episode anime entry.
    const seasonEpisodeCount = Number(candidate.episodes_total);
    if (servers.length === 0 && type === 'tv' && seasonEpisodeCount > 0 && episode > seasonEpisodeCount) {
        const partTwo = await findReanimeCandidate(
            tmdbId,
            `${title} season ${seasonNum || 1} part 2`,
            year,
            type,
            seasonNum
        );
        const localEpisode = episode - seasonEpisodeCount;
        if (partTwo && Number(partTwo.anilist_id) !== anilistId && localEpisode > 0 &&
            (!partTwo.episodes_total || localEpisode <= Number(partTwo.episodes_total))) {
            response = await fetchServers(Number(partTwo.anilist_id), localEpisode);
            servers = response.data?.success && Array.isArray(response.data.servers)
                ? response.data.servers
                : [];
            if (servers.length > 0) {
                candidate = partTwo;
                episode = localEpisode;
                anilistId = Number(partTwo.anilist_id);
            }
        }
    }
    if (servers.length === 0) return [];

    const unique = new Map();
    for (const server of servers) {

        const value = server?.dataLink;

        if (typeof value !== 'string') continue;

        try {

            const parsed = new URL(value);

            if (parsed.protocol !== 'https:' || parsed.hostname !== 'flixcloud.cc' || !parsed.pathname.startsWith('/e/')) continue;

            if (!unique.has(parsed.href)) unique.set(parsed.href, {

                url: parsed.href,

                serverName: server.serverName || 'Flixcloud',

                audioType: server.dataType || null

            });

        } catch (_) {

            // Ignore malformed catalog entries without losing other servers.

        }

    }

    return [...unique.values()];

}



function flixcloudSha256(value) {
    return crypto.createHash('sha256').update(value).digest('hex');
}

function flixcloudBase64(value) {
    return typeof value === 'string' && value ? Buffer.from(value, 'base64') : Buffer.alloc(0);
}


function decodeFlixcloudPlaylist(text, keyBase64) {
    const raw = String(text || '').trim();
    if (raw.startsWith('#EXTM3U')) return raw;
    const key = flixcloudBase64(keyBase64);
    if (key.length !== 32) throw new Error('playlist key missing');
    const data = flixcloudBase64(raw);
    if (!data.length) throw new Error('empty playlist');
    const decoded = Buffer.alloc(data.length);
    for (let i = 0; i < data.length; i++) decoded[i] = data[i] ^ key[i % key.length];
    const result = decoded.toString('utf8');
    if (!result.startsWith('#EXTM3U')) throw new Error('playlist decrypt failed');
    return result;
}

function deriveFlixcloudFields(seed) {
    let first = seed;
    for (let i = 0; i < 3; i++) first = flixcloudSha256(first + i);
    let second = first;
    for (let i = 0; i < 3; i++) second = flixcloudSha256(second + i);
    return {
        keyField: `kf_${first.substring(8, 16)}`,
        ivField: `ivf_${first.substring(16, 24)}`,
        containerName: `cd_${first.substring(24, 32)}`,
        arrayName: `ad_${first.substring(32, 40)}`,
        objectName: `od_${first.substring(40, 48)}`,
        tokenField: `${first.substring(48, 64)}_${first.substring(56, 64)}`,
        keyFrag2Field: `${second.substring(0, 16)}_${second.substring(16, 24)}`
    };
}

async function runFlixcloudWasm(wasmBase64, fragment, keyFragment, tokenBytes, seedInt) {
    const wasmBytes = flixcloudBase64(wasmBase64);
    if (!wasmBytes.length) throw new Error('w_payload missing');
    const { instance } = await WebAssembly.instantiate(wasmBytes, {});
    const exports = instance.exports;
    if (!exports.memory || typeof exports._s !== 'function' || typeof exports._r !== 'function') {
        throw new Error('Flixcloud WASM exports missing');
    }
    const memory = exports.memory;
    const len = fragment.length;
    const fragmentPtr = 1000;
    const keyPtr = fragmentPtr + len;
    const tokenPtr = keyPtr + len;
    const outPtr = tokenPtr + len;
    let heap = new Uint8Array(memory.buffer);
    if (heap.length < outPtr + len) {
        memory.grow(Math.ceil((outPtr + len - heap.length) / 65536));
        heap = new Uint8Array(memory.buffer);
    }
    heap.set(fragment, fragmentPtr);
    heap.set(keyFragment, keyPtr);
    heap.set(tokenBytes, tokenPtr);
    exports._s(seedInt);
    exports._r(fragmentPtr, keyPtr, tokenPtr, outPtr, len);
    const keyMaterial = Buffer.from(heap.subarray(outPtr, outPtr + len));
    let playlistKey = null;
    if (typeof exports._c === 'function') {
        const playlistKeyPtr = exports._c();
        const keyBytes = Buffer.from(new Uint8Array(memory.buffer).subarray(playlistKeyPtr, playlistKeyPtr + 32));
        if (keyBytes.length === 32) playlistKey = keyBytes.toString('base64');
    }
    if (!playlistKey) throw new Error('playlist key missing');
    return { keyMaterial, playlistKey };
}

async function decryptFlixcloudLocally(embeddedData) {
    const seed = String(embeddedData?.obfuscation_seed || '');
    if (!seed) throw new Error('obfuscation_seed missing');
    const fields = deriveFlixcloudFields(seed);
    const container = embeddedData.obfuscated_crypto_data?.[fields.containerName];
    const array = container?.[fields.arrayName];
    const object = array?.[0]?.[fields.objectName];
    if (!object) throw new Error('obfuscated crypto fields missing');
    const fragment = flixcloudBase64(object[fields.keyField]);
    const iv = flixcloudBase64(object[fields.ivField]);
    const keyFragment = flixcloudBase64(embeddedData[fields.keyFrag2Field]);
    const token = String(embeddedData[fields.tokenField] || '');
    if (!fragment.length || !iv.length || !keyFragment.length || !token) {
        throw new Error('local key material missing');
    }

    const tokenResponse = await tracedGet(`${FLIXCLOUD_BASE}/api/m3u8/${encodeURIComponent(token)}`, {
        headers: FLIXCLOUD_HEADERS,
        timeout: 30000
    });
    const tokenData = tokenResponse.data;
    const videoBytes = flixcloudBase64(tokenData?.[flixcloudSha256(`${token}vid`).slice(0, 10)]);
    const tokenBytes = flixcloudBase64(tokenData?.[flixcloudSha256(`${token}key`).slice(0, 10)]);
    if (!videoBytes.length || !tokenBytes.length) throw new Error('token API fields missing');

    const wasm = await runFlixcloudWasm(
        embeddedData.w_payload,
        fragment,
        keyFragment,
        tokenBytes,
        parseInt(seed.slice(0, 8), 16)
    );
    const derived = crypto.pbkdf2Sync(wasm.keyMaterial, Buffer.from(seed), 1000, 32, 'sha256');
    for (let i = 0; i < 32; i++) derived[i] ^= seed.charCodeAt(i % seed.length) & 0xff;
    const aesKey = crypto.createHash('sha256').update(derived).digest();
    const decipher = crypto.createDecipheriv('aes-256-cbc', aesKey, iv);
    const streamUrl = Buffer.concat([decipher.update(videoBytes), decipher.final()])
        .toString('utf8')
        .replace(/\0+$/, '')
        .trim();
    if (!/^https?:\/\//i.test(streamUrl)) throw new Error('decrypted stream URL invalid');
    return { streamUrl, wPayload: String(embeddedData.w_payload || ''), playlistKey: wasm.playlistKey };
}

function flixcloudManifestUrl(streamUrl, wPayload) {
    return `${ENC_DEC_API}/parse-flixcloud?${new URLSearchParams({
        url: streamUrl,
        w_payload: String(wPayload || '')
    })}`;
}

function flixcloudKeyUrl(streamUrl) {
    try {
        return new URL('key.bin', streamUrl).href;
    } catch (_) {
        return null;
    }
}

async function tracedGetWithRetry(url, options = {}, attempts = 2) {
    let lastError;
    for (let attempt = 1; attempt <= attempts; attempt++) {
        try {
            return await tracedGet(url, options);
        } catch (error) {
            lastError = error;
            if (attempt < attempts) await new Promise(resolve => setTimeout(resolve, attempt * 1000));
        }
    }
    throw lastError;
}

async function postEncDecWithRetry(path, payload, attempts = 3, timeout = 45000) {
    let lastError;
    for (let attempt = 1; attempt <= attempts; attempt++) {
        try {
            return await tracedPost(path, payload, { timeout });
        } catch (error) {
            lastError = error;
            if (attempt < attempts) await new Promise(resolve => setTimeout(resolve, attempt * 1500));
        }
    }
    throw lastError;
}

async function resolveFlixcloudUrl(embedUrl) {

    const pageResponse = await tracedGet(embedUrl, {

        headers: FLIXCLOUD_HEADERS,

        timeout: 30000

    });

    const html = typeof pageResponse.data === 'string' ? pageResponse.data : '';

    const match = html.match(/type:\s*["']data["']\s*,\s*data:\s*(\{.*?\})\s*,\s*uses:/s);

    if (!match) return null;

    let embeddedData;

    try {

        embeddedData = json5.parse(match[1]);

    } catch (error) {

        console.warn(`[Flixcloud] Embedded data parse failed: ${error.message}`);

        return null;

    }

    const subtitles = normalizeSubtitles(embeddedData.subtitles);
    delete embeddedData.subtitles;

    // The embed page carries everything needed to derive the stream URL. Do it
    // locally first: enc-dec.app's token/stream endpoints are slow and rate
    // limited, which previously made every embed fail with 502/timeouts.
    try {
        const local = await decryptFlixcloudLocally(embeddedData);
        return {
            manifestUrl: local.streamUrl,
            keyUrl: flixcloudKeyUrl(local.streamUrl),
            playlistKey: local.playlistKey,
            subtitles,
            headers: FLIXCLOUD_HEADERS
        };
    } catch (localError) {
        console.warn(`[Flixcloud] Local decrypt failed: ${localError.message}`);
    }

    const tokenPath = `${ENC_DEC_API}/dec-flixcloud?type=token`;

    const tokenResponse = await postEncDecWithRetry(tokenPath, { data: embeddedData }, 3, 30000);

    const tokenData = validateEncDec(tokenResponse.data, tokenPath);

    if (!tokenData?.token || !tokenData.context) return null;

    const encryptedResponse = await tracedGetWithRetry(`${FLIXCLOUD_BASE}/api/m3u8/${encodeURIComponent(tokenData.token)}`, {
        headers: FLIXCLOUD_HEADERS,
        timeout: 30000
    });

    const streamPath = `${ENC_DEC_API}/dec-flixcloud?type=stream`;

    const streamResponse = await postEncDecWithRetry(streamPath, {

        data: {

            context: tokenData.context,

            stream_response: encryptedResponse.data

        }

    }, 3, 60000);

    const streamData = validateEncDec(streamResponse.data, streamPath);
    if (!streamData?.stream || !streamData.context?.w_payload) return null;

    return {
        manifestUrl: flixcloudManifestUrl(streamData.stream, streamData.context.w_payload),
        keyUrl: flixcloudKeyUrl(streamData.stream),
        subtitles,
        headers: FLIXCLOUD_HEADERS
    };
}

async function mapWithConcurrency(items, limit, mapper) {
    const results = new Array(items.length);
    let nextIndex = 0;
    const worker = async () => {
        while (nextIndex < items.length) {
            const index = nextIndex++;
            results[index] = await mapper(items[index], index);
        }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return results;
}

async function inspectFlixcloudManifest(streamUrl, headers, playlistKey) {
    try {
        const masterResponse = await tracedGetWithRetry(streamUrl, {
            headers,
            timeout: 30000,
            responseType: 'text'
        }, 2);
        const masterText = decodeFlixcloudPlaylist(masterResponse.data, playlistKey);
        const childLine = masterText.split(/\r?\n/).find(line => line && !line.startsWith('#'));
        if (!childLine) return { playable: false, keyUrl: null };
        const childUrl = new URL(childLine.trim(), streamUrl).href;
        const childResponse = await tracedGetWithRetry(childUrl, {
            headers,
            timeout: 30000,
            responseType: 'text'
        }, 2);
        const childText = decodeFlixcloudPlaylist(childResponse.data, playlistKey);
        if (!childText.startsWith('#EXTM3U')) return { playable: false, keyUrl: null };
        const keyLine = childText.split(/\r?\n/).find(line => line.startsWith('#EXT-X-KEY:'));
        const keyUri = keyLine?.match(/URI="([^"]+)"/)?.[1];
        let keyUrl = null;
        if (keyUri) {
            try { keyUrl = new URL(keyUri, childUrl).href; } catch (_) { /* ignore malformed key URI */ }
        }
        return { playable: true, keyUrl };
    } catch (_) {
        return { playable: false, keyUrl: null };
    }
}

async function isPlayableManifest(manifestUrl, headers) {
    try {
        const masterResponse = await tracedGetWithRetry(manifestUrl, {
            headers,
            timeout: 30000,
            responseType: 'text'
        }, 2);
        const masterText = String(masterResponse.data || '');
        if (!masterText.startsWith('#EXTM3U')) return false;
        const childLine = masterText.split(/\r?\n/).find(line => /^https?:\/\//i.test(line.trim()));
        if (!childLine) return false;
        const childUrl = new URL(childLine.trim(), manifestUrl).href;
        const mediaResponse = await tracedGetWithRetry(childUrl, {
            headers,
            timeout: 30000,
            responseType: 'text'
        }, 2);
        return String(mediaResponse.data || '').startsWith('#EXTM3U');
    } catch (_) {
        return false;
    }
}

async function getFlixcloudStreams(tmdbId, mediaType = 'movie', seasonNum = null, episodeNum = null) {
    const args = [tmdbId, mediaType, seasonNum, episodeNum];
    return diagnostics.run(() => getFlixcloudStreamsImpl(...args), args);
}

async function getFlixcloudStreamsImpl(tmdbId, mediaType = 'movie', seasonNum = null, episodeNum = null) {

    const type = mediaType === 'tv' || mediaType === 'series' ? 'tv' : 'movie';

    console.log(`[Flixcloud] Fetching ${type} streams for TMDB ID: ${tmdbId}`);

    try {

        if (type === 'tv' && (!Number(seasonNum) || !Number(episodeNum))) {

            console.warn('[Flixcloud] TV request is missing season or episode');

            return [];

        }

        const metadata = await fetchTmdbMetadata(tmdbId, type);

        if (!metadata.title) return [];

        const embeds = await findFlixcloudEmbedUrls(

            tmdbId,

            metadata.title,

            metadata.year,

            type,

            seasonNum,

            episodeNum

        );

        if (embeds.length === 0) {

            console.log(`[Flixcloud] No matching ReAnime sources for TMDB ID: ${tmdbId}`);

            return [];

        }



        const resolvedResults = await mapWithConcurrency(embeds, 2, async embed => {

            try {

                const resolved = await resolveFlixcloudUrl(embed.url);
                let playable = false;
                let keyUrl = resolved?.keyUrl || null;
                if (resolved) {
                    if (resolved.playlistKey) {
                        const manifest = await inspectFlixcloudManifest(resolved.manifestUrl, resolved.headers, resolved.playlistKey);
                        playable = manifest.playable;
                        keyUrl = manifest.keyUrl || keyUrl;
                    } else {
                        playable = await isPlayableManifest(resolved.manifestUrl, resolved.headers);
                    }
                }
                if (!resolved || !playable) {
                    console.warn(`[Flixcloud] ${embed.serverName} returned an unplayable manifest`);
                    return null;
                }

                return { ...embed, ...resolved, keyUrl };

            } catch (error) {

                console.warn(`[Flixcloud] ${embed.serverName} resolution failed: ${error.message}`);

                return null;

            }

        });

        const uniqueStreams = new Map();

        for (const stream of resolvedResults.filter(Boolean)) {

            if (uniqueStreams.has(stream.manifestUrl)) continue;

            const audioSuffix = stream.audioType ? ` ${stream.audioType.toUpperCase()}` : '';

            uniqueStreams.set(stream.manifestUrl, {

                name: `Flixcloud ${stream.serverName}${audioSuffix}`,

                title: `${metadata.title} - ${stream.serverName}${audioSuffix}`,

                url: stream.manifestUrl,

                quality: 'Auto',

                type: 'hls',

                provider: 'flixcloud',

                mimeType: 'application/vnd.apple.mpegurl',
                headers: stream.headers,
                hlsKeyUrl: stream.keyUrl || null,
                hlsPlaylistKey: stream.playlistKey || null,
                subtitles: stream.subtitles

            });

        }

        console.log(`[Flixcloud] Total streams: ${uniqueStreams.size}`);

        return [...uniqueStreams.values()];

    } catch (error) {

        console.error(`[Flixcloud] Error: ${error.message}`);

        return [];

    }

}



module.exports = {

    getFlixcloudStreams,

    resolveFlixcloudUrl,

    findFlixcloudEmbedUrls,

    findReanimeCandidate

};
