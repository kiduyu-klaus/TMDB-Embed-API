const axios = require('axios').create({ timeout: 30000 });
const cheerio = require('cheerio');
const crypto = require('crypto');
const tmdb = require('../utils/tmdb');
const { applyAnimeStreamHeaders } = require('../utils/animeStreamHeaders');
const { seasonNumbers: parseSeasonNumbers, selectSeasonPart } = require('../utils/animeSeasonParts');

const ANIKAI_BASE = 'https://anikai.org';
const ANIKAI_PLAYER_DEFAULT = 'https://play.anikai.org';
// AES-256-GCM key used by play.anikai.org to encrypt the player URL in /get/ responses.
const ANIKAI_PLAYER_KEY = Buffer.from('3cd32c1707da80afcc7cc8783308b2b58da1c3ccaf39f2129b58a23f05c472fa', 'hex');
const MEGAPLAY_AES_KEY = 'i?LMTAx0Q6,:}50U';
const MEGAPLAY_AES_IV = "W0;27ToaUpl_P%'c";
const SUBTITLE_LANGUAGES = {
    english: 'en', arabic: 'ar', bengali: 'bn', filipino: 'fil', hindi: 'hi',
    french: 'fr', spanish: 'es', german: 'de', portuguese: 'pt', russian: 'ru',
    japanese: 'ja', korean: 'ko', chinese: 'zh', tamil: 'ta', telugu: 'te',
    italian: 'it', turkish: 'tr', ukrainian: 'uk', thai: 'th', vietnamese: 'vi',
    persian: 'fa', indonesian: 'id', dutch: 'nl', polish: 'pl', greek: 'el'
};
const SUBTITLE_MIME_TYPES = {
    vtt: 'text/vtt', srt: 'application/x-subrip', ass: 'text/x-ass', ssa: 'text/x-ssa'
};
const PLAYER_IFRAME_HOSTS = new Set([
    'gogoanime.me.uk',
    'gogoanime.me',
    'megaplay.buzz',
    'megaplay.su'
]);

const ANIKAI_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36',
    'Referer': ANIKAI_BASE + '/'
};

// Centralized log helper so every line is consistently tagged and timestamped.
function log(level, msg) {
    const ts = new Date().toISOString();
    const prefix = level === 'error'
        ? `[Anikai][ERROR] ${ts}`
        : level === 'warn'
            ? `[Anikai][WARN]  ${ts}`
            : `[Anikai][INFO]  ${ts}`;
    if (level === 'error') {
        console.error(`${prefix} ${msg}`);
    } else {
        console.log(`${prefix} ${msg}`);
    }
}

function logInfo(msg)  { log('info', msg); }
function logWarn(msg)  { log('warn', msg); }
function logError(msg) { log('error', msg); }

function sanitizeMediaUrl(value) {
    try {
        const url = new URL(value);
        const safePath = url.pathname
            .replace(/(\/uploads\/hls\/)[^/]+/i, '$1[REDACTED]')
            .replace(/(\/anime\/)[^/]+\/[^/]+/i, '$1[REDACTED]/[REDACTED]');
        return `${url.origin}${safePath}${url.search ? '?[query redacted]' : ''}`;
    } catch {
        return '(invalid URL)';
    }
}

// Helper: Resolve title from TMDB
async function getTitleFromTmdb(tmdbId, mediaType) {
    logInfo(`getTitleFromTmdb() called | tmdbId=${tmdbId} mediaType=${mediaType}`);
    try {
        const type = mediaType === 'tv' ? 'tv' : 'movie';
        logInfo(`getTitleFromTmdb() -> fetching TMDB /${type}/${tmdbId}`);
        const data = await tmdb.getDetails(type, tmdbId);
        const resolved = data.name || data.title || null;
        logInfo(`getTitleFromTmdb() <- resolved title="${resolved}" (original_name="${data.original_name || data.original_title || 'n/a'}")`);
        return resolved;
    } catch (e) {
        logError(`getTitleFromTmdb() failed for tmdbId=${tmdbId}: ${e.message}`);
        return null;
    }
}

function decryptMegaPlaySources(encodedPayload) {
    if (typeof encodedPayload !== 'string' || !encodedPayload) return null;

    const base64 = encodedPayload.replace(/-/g, '+').replace(/_/g, '/');
    const paddedBase64 = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=');
    const key = Buffer.alloc(32);
    Buffer.from(MEGAPLAY_AES_KEY, 'utf8').copy(key, 0, 0, 32);
    const iv = Buffer.alloc(16);
    Buffer.from(MEGAPLAY_AES_IV, 'utf8').copy(iv, 0, 0, 16);

    const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
    const plaintext = Buffer.concat([
        decipher.update(Buffer.from(paddedBase64, 'base64')),
        decipher.final()
    ]).toString('utf8');
    return JSON.parse(plaintext);
}

function getPlayableSourceUrl(value, baseUrl) {
    if (typeof value !== 'string' || !value.trim()) return null;
    try {
        const url = new URL(value.trim(), baseUrl);
        if (!['http:', 'https:'].includes(url.protocol)) return null;
        if (!/\.(?:m3u8|mp4|mpd)(?:$|[?#])/i.test(url.href)) return null;
        return url.href;
    } catch {
        return null;
    }
}

function normalizeMegaPlayTracks(tracks, playerUrl) {
    if (!Array.isArray(tracks)) return [];
    const subtitleHeaders = {
        Referer: `${new URL(playerUrl).origin}/`,
        'User-Agent': ANIKAI_HEADERS['User-Agent']
    };

    return tracks.map((track, index) => {
        if (!track || typeof track !== 'object') return null;
        const kind = String(track.kind || '').toLowerCase();
        if (kind && !/caption|subtitle/.test(kind)) return null;
        const rawUrl = track.file || track.url;
        if (typeof rawUrl !== 'string' || !rawUrl) return null;

        let subtitleUrl;
        let extension = '';
        try {
            const parsedUrl = new URL(rawUrl, playerUrl);
            if (!['http:', 'https:'].includes(parsedUrl.protocol)) return null;
            subtitleUrl = parsedUrl.href;
            extension = parsedUrl.pathname.split('.').pop().toLowerCase();
        } catch {
            return null;
        }

        const hint = String(track.language || track.lang || track.label || '').trim();
        const lowerHint = hint.toLowerCase();
        const languageMatch = lowerHint.match(/^[a-z]{2,3}(?:[-_][a-z0-9]+)*$/i);
        const namedLanguage = Object.entries(SUBTITLE_LANGUAGES)
            .find(([name]) => lowerHint === name || lowerHint.startsWith(`${name} `) || lowerHint.startsWith(`${name} (`));
        const language = languageMatch
            ? lowerHint.replace(/_/g, '-')
            : (namedLanguage ? namedLanguage[1] : 'und');

        return {
            id: `animekai-${index}-${language}`,
            url: subtitleUrl,
            lang: language,
            label: String(track.label || track.language || track.lang || language).trim(),
            mimeType: track.mimeType || SUBTITLE_MIME_TYPES[extension] || 'text/vtt',
            language,
            headers: { ...subtitleHeaders }
        };
    }).filter(Boolean);
}

function buildMegaPlayMetadata(sourceData, sourceUrl, playerUrl) {
    const result = { url: sourceUrl, referer: playerUrl };
    const subtitles = normalizeMegaPlayTracks(sourceData && sourceData.tracks, playerUrl);
    if (subtitles.length) result.subtitles = subtitles;
    if (sourceData && sourceData.intro != null) result.intro = sourceData.intro;
    if (sourceData && sourceData.outro != null) result.outro = sourceData.outro;
    return result;
}

// Resolve direct player URLs, GoGoAnime iframe wrappers, and MegaPlay source payloads.
async function resolveDirectM3u8(playerUrl, depth = 0) {
    if (depth > 3) {
        logWarn('resolveDirectM3u8() stopped following player iframes after maximum depth');
        return null;
    }
    logInfo(`resolveDirectM3u8() called | playerUrl=${sanitizeMediaUrl(playerUrl)}`);
    try {
        const parsedUrl = new URL(playerUrl);
        const host = parsedUrl.host;
        logInfo(`resolveDirectM3u8() parsed host=${host}`);

        logInfo(`resolveDirectM3u8() -> GET ${sanitizeMediaUrl(playerUrl)}`);
        const t0 = Date.now();
        const { data: html, status: status1 } = await axios.get(playerUrl, {
            headers: {
                'User-Agent': ANIKAI_HEADERS['User-Agent'],
                'Referer': parsedUrl.origin + '/'
            },
            timeout: 30000
        });
        logInfo(`resolveDirectM3u8() <- GET ${sanitizeMediaUrl(playerUrl)} | status=${status1} bytes=${html.length} took=${Date.now() - t0}ms`);

        // MegaPlay currently places the actual HLS URL directly in JWPlayer's
        // setup({ file: "..." }). It has no numeric title file-ID or data-id.
        const jwFileMatch = html.match(/\bfile\s*:\s*["']([^"']+)["']/i);
        if (jwFileMatch) {
            const sourceCandidate = jwFileMatch[1]
                .replace(/\\\//g, '/')
                .replace(/\\u0026/gi, '&');
            const directSourceUrl = new URL(sourceCandidate, playerUrl).href;
            if (/\.(?:m3u8|mp4|mpd)(?:$|[?#])/i.test(directSourceUrl)) {
                logInfo(`resolveDirectM3u8() found JWPlayer direct source | ${sanitizeMediaUrl(directSourceUrl)}`);
                return { url: directSourceUrl, referer: playerUrl };
            }
            logWarn(`resolveDirectM3u8() JWPlayer file field was not a supported media URL | ${sanitizeMediaUrl(directSourceUrl)}`);
        } else {
            logInfo('resolveDirectM3u8() no JWPlayer file field found; trying legacy file-ID extraction');
        }

        const iframeSrc = cheerio.load(html)('iframe[src]').first().attr('src');
        if (iframeSrc) {
            const iframeUrl = new URL(iframeSrc, playerUrl);
            const iframeHost = iframeUrl.hostname.toLowerCase();
            if (['http:', 'https:'].includes(iframeUrl.protocol) && PLAYER_IFRAME_HOSTS.has(iframeHost)) {
                logInfo(`resolveDirectM3u8() following trusted player iframe | ${sanitizeMediaUrl(iframeUrl.href)}`);
                return resolveDirectM3u8(iframeUrl.href, depth + 1);
            }
        }

        let fileId = null;
        let fileIdSource = null;
        const titleMatch = html.match(/<title>File ([0-9]+)/i);
        if (titleMatch) {
            fileId = titleMatch[1];
            fileIdSource = '<title>File …';
        } else {
            const dataIdMatch = html.match(/data-id=["']([0-9]+)["']/i);
            if (dataIdMatch) {
                fileId = dataIdMatch[1];
                fileIdSource = 'data-id attr';
            }
        }
        logInfo(`resolveDirectM3u8() extracted fileId=${fileId} source=${fileIdSource || 'NONE'}`);

        if (!fileId) {
            logWarn(`resolveDirectM3u8() aborting: no fileId found in player HTML`);
            return null;
        }

        const getSourcesUrl = `https://${host}/stream/getSources?id=${fileId}`;
        logInfo(`resolveDirectM3u8() -> GET ${getSourcesUrl}`);
        const t1 = Date.now();
        const { data: sourcesJson, status: status2 } = await axios.get(getSourcesUrl, {
            headers: {
                'User-Agent': ANIKAI_HEADERS['User-Agent'],
                'Referer': playerUrl,
                'X-Requested-With': 'XMLHttpRequest'
            },
            timeout: 30000
        });
        logInfo(`resolveDirectM3u8() <- GET getSources | status=${status2} took=${Date.now() - t1}ms`);
        logInfo(`resolveDirectM3u8() sourcesJson keys=${sourcesJson ? Object.keys(sourcesJson).join(',') : 'null'}`);

        if (sourcesJson && sourcesJson.sources && sourcesJson.sources.file) {
            const sourceUrl = getPlayableSourceUrl(sourcesJson.sources.file, playerUrl);
            if (sourceUrl) {
                logInfo(`resolveDirectM3u8() SUCCESS | source=${sanitizeMediaUrl(sourceUrl)}`);
                return buildMegaPlayMetadata(sourcesJson, sourceUrl, playerUrl);
            }
        }

        if (sourcesJson && sourcesJson.enc) {
            try {
                const decrypted = decryptMegaPlaySources(sourcesJson.enc);
                const sourceUrl = getPlayableSourceUrl(decrypted && decrypted.file, playerUrl);
                if (sourceUrl) {
                    logInfo(`resolveDirectM3u8() decrypted MegaPlay source | ${sanitizeMediaUrl(sourceUrl)}`);
                    return buildMegaPlayMetadata({ ...sourcesJson, ...decrypted }, sourceUrl, playerUrl);
                }
                logWarn(`resolveDirectM3u8() decrypted MegaPlay payload had no supported media file`);
            } catch (error) {
                logWarn(`resolveDirectM3u8() could not decrypt MegaPlay enc payload: ${error.message}`);
            }
        } else {
            logWarn(`resolveDirectM3u8() response had neither .sources.file nor an enc payload`);
        }
        return null;
    } catch (e) {
        logError(`resolveDirectM3u8() failed for ${sanitizeMediaUrl(playerUrl)}: ${e.message}`);
        return null;
    }
}

// Helper: Normalize string for comparison
function normalize(str) {
    if (!str) return '';
    const out = str.toLowerCase()
        .replace(/[^a-z0-9]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    // Verbose: print before/after for short strings to keep output readable
    if (str && str.length <= 80) {
        logInfo(`normalize() in="${str}" out="${out}"`);
    }
    return out;
}

// anikai.org renders search hits as <article class="anime-card">. Legacy
// .aitem/.bsx layouts are still parsed for older mirrors.
function parseAnimeKaiSearchResults(html) {
    const $ = cheerio.load(html || '');
    const results = [];

    $('article.anime-card').each((_, card) => {
        const $card = $(card);
        const titleLink = $card.find('h2.card-title a').first();
        const href = $card.find('a.poster-link').first().attr('href') || titleLink.attr('href');
        const title = titleLink.attr('data-title-en') || titleLink.attr('data-title-jp') || titleLink.text().trim();
        if (!href || !title) return;

        try {
            results.push({
                href: new URL(href, ANIKAI_BASE).href,
                title: title.trim(),
                type: $card.find('.card-format').first().text().trim().toLowerCase(),
                animeId: $card.attr('data-id') || ''
            });
        } catch (error) {
            logWarn(`parseAnimeKaiSearchResults() skipped invalid href: ${error.message}`);
        }
    });

    if (results.length) return results;

    $('.aitem, .bsx').each((_, card) => {
        const anchor = $(card).find('a.title, a.tip').first();
        const href = anchor.attr('href');
        const title = anchor.attr('data-en') || anchor.attr('title') ||
            anchor.find('h2').first().text().trim() || anchor.text().trim();
        if (!href || !title) return;

        try {
            results.push({
                href: new URL(href, ANIKAI_BASE).href,
                title: title.trim(),
                type: ($(card).find('.info b, .typez').first().text().trim()).toLowerCase()
            });
        } catch (error) {
            logWarn(`parseAnimeKaiSearchResults() skipped invalid href: ${error.message}`);
        }
    });

    return results;
}

function buildAnimeSearchQuery(title, seasonNum) {
    return seasonNum > 1 ? `${title} season ${seasonNum}` : title;
}

function matchAnimeSearchResults(results, title, seasonNum = 1, seasonName = null, mediaType = 'tv') {
    const normalizedTitle = normalize(title);
    const normalizedSeasonName = seasonName ? normalize(seasonName) : '';

    const canonicalMovieTitle = (value) => value
        .replace(/\b(?:dub|dubbed|sub|subbed)\b/g, '')
        .replace(/\bthe movie\b/g, '')
        .replace(/\bmovie\b/g, '')
        .replace(/\s+/g, ' ')
        .trim();

    const matched = results.filter((result) => {
        const normalizedResult = normalize(result.title);
        if (mediaType === 'movie') {
            return (!result.type || result.type === 'movie') &&
                canonicalMovieTitle(normalizedResult) === canonicalMovieTitle(normalizedTitle);
        }
        if (!normalizedResult.includes(normalizedTitle)) return false;
        if (result.type && result.type !== 'tv') return false;

        const seasonNumbers = parseSeasonNumbers(normalizedResult);
        if (seasonNumbers.some((number) => number !== Number(seasonNum || 1))) return false;

        if (Number(seasonNum || 1) > 1) {
            const hasRequestedSeason = seasonNumbers.includes(Number(seasonNum)) ||
                (normalizedSeasonName && normalizedResult.includes(normalizedSeasonName));
            if (!hasRequestedSeason) return false;
        }

        return true;
    });

    // Season 1 cards carry no season number, so OADs/specials whose titles merely
    // contain the series name also pass the filter. Prefer the exact base title.
    if (Number(seasonNum || 1) === 1 && mediaType !== 'movie') {
        const exact = matched.filter((result) => normalize(result.title) === normalizedTitle);
        if (exact.length) return exact;
    }
    return matched;
}

function findEpisodeUrl(html, episodeNum, baseUrl) {
    const $ = cheerio.load(html || '');
    const targetEpisode = String(episodeNum || 1);
    const currentEpisodeLink = $('a.ep-item[data-number]').filter((_, element) =>
        Number($(element).attr('data-number')) === Number(targetEpisode)
    ).first().attr('href');
    if (currentEpisodeLink) return new URL(currentEpisodeLink, baseUrl).href;

    const episodeNumber = $('.epl-num').filter((_, element) => $(element).text().trim() === targetEpisode).first();
    const linkedHref = episodeNumber.closest('a').attr('href');
    if (linkedHref) return new URL(linkedHref, baseUrl).href;

    const escapedEpisode = targetEpisode.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const fallback = html.match(new RegExp(`href=["']([^"']*episode-${escapedEpisode}(?!\\d)[^"']*)["']`, 'i'));
    return fallback ? new URL(fallback[1], baseUrl).href : null;
}

function extractAnimeKaiServerOptions(html) {
    const $ = cheerio.load(html || '');
    const servers = [];
    const parseEmbed = (encoded, name, language = '') => {
        try {
            const decoded = Buffer.from(encoded, 'base64').toString('utf8');
            const $embed = cheerio.load(decoded);
            const iframeUrl = $embed('iframe').first().attr('src');
            if (iframeUrl) servers.push({ name: name.trim() || 'Server', language: language.trim(), url: iframeUrl });
            else logWarn(`extractAnimeKaiServerOptions() decoded server "${name.trim()}" without an iframe src`);
        } catch (error) {
            logWarn(`extractAnimeKaiServerOptions() could not decode server "${name.trim()}": ${error.message}`);
        }
    };

    $('.ak-srv-links .ak-srv-btn[data-value]').each((_, button) => {
        const element = $(button);
        parseEmbed(element.attr('data-value'), element.text(), element.attr('data-lang') || '');
    });

    // Current AnimeKai pages encode iframe markup in data-hash attributes.
    if (servers.length === 0) {
        $('.player-servers .server-item a[data-hash]').each((_, button) => {
            const element = $(button);
            parseEmbed(element.attr('data-hash'), element.text(), element.attr('data-type') || '');
        });
    }

    // Keep support for older AnimeKai episode pages that expose mirrors as <option>s.
    if (servers.length === 0) {
        $('option[value]').each((_, option) => {
            const element = $(option);
            const value = element.attr('value') || '';
            if (/^[A-Za-z0-9+/=]{20,}$/.test(value)) parseEmbed(value, element.text());
        });
    }

    return servers;
}

function parseAnikaiWatchPage(html) {
    const $ = cheerio.load(html || '');
    const root = $('#watch-page').first();
    if (!root.length) return null;

    const player = (root.attr('data-player') || ANIKAI_PLAYER_DEFAULT).replace(/\/+$/, '');
    const servers = [];
    $('.server-options button[data-server]').each((_, button) => {
        const el = $(button);
        if (el.attr('disabled') != null) return;
        const value = String(el.attr('data-server') || '').trim();
        if (value && !servers.includes(value)) servers.push(value);
    });
    const audios = [];
    $('.server-options button[data-audio]').each((_, button) => {
        const value = String($(button).attr('data-audio') || '').trim().toLowerCase();
        if (value && !audios.includes(value)) audios.push(value);
    });
    const defaultServer = String(root.attr('data-server-default') || '').trim();
    if (!servers.length && defaultServer) servers.push(defaultServer);

    return {
        animeId: String(root.attr('data-id') || '').trim(),
        seal: String(root.attr('data-seal') || '').trim(),
        player,
        defaultServer,
        servers,
        audios: audios.length ? audios : ['sub']
    };
}

async function fetchAnikaiEpisodes(animeId) {
    if (!animeId) return [];
    const url = `${ANIKAI_BASE}/episodes/${encodeURIComponent(animeId)}.json`;
    const { data, status } = await axios.get(url, { headers: ANIKAI_HEADERS, timeout: 15000, validateStatus: () => true });
    if (status !== 200 || !Array.isArray(data)) {
        logWarn(`fetchAnikaiEpisodes() ${url} status=${status} payload=${typeof data}`);
        return [];
    }
    return data.map((entry) => {
        if (!Array.isArray(entry)) return null;
        const number = Number(entry[0]);
        if (!Number.isFinite(number)) return null;
        return { number, title: String(entry[1] || ''), date: entry[2] || '' };
    }).filter(Boolean);
}

// /get/ returns { mode: "embed", info: base64url(IV || AES-GCM ciphertext || tag) }.
function decryptAnikaiPlayerInfo(info) {
    const buffer = Buffer.from(String(info || ''), 'base64url');
    if (buffer.length < 28) throw new Error('player info is too short');
    const decipher = crypto.createDecipheriv('aes-256-gcm', ANIKAI_PLAYER_KEY, buffer.subarray(0, 12));
    decipher.setAuthTag(buffer.subarray(buffer.length - 16));
    return Buffer.concat([decipher.update(buffer.subarray(12, buffer.length - 16)), decipher.final()]).toString('utf8');
}

async function fetchAnikaiPlayerUrl(meta, episode, server, audio) {
    if (!meta || !meta.seal || !meta.player) return null;
    const endpoint = `${meta.player}/get/${encodeURIComponent(meta.seal)}.${encodeURIComponent(episode)}.${encodeURIComponent(server)}.${encodeURIComponent(audio)}`;
    const request = () => axios.get(endpoint, {
        headers: {
            'User-Agent': ANIKAI_HEADERS['User-Agent'],
            'Referer': `${meta.player}/watch`,
            'Origin': meta.player,
            'Accept': '*/*'
        },
        timeout: 15000,
        validateStatus: () => true
    });
    let response = await request();
    if (response.status === 429 || response.status === 503) {
        await new Promise((resolve) => setTimeout(resolve, 1200));
        response = await request();
    }
    const { data, status } = response;
    if (status !== 200 || !data || data.mode !== 'embed' || !data.info) {
        logInfo(`fetchAnikaiPlayerUrl() ep=${episode} server=${server} audio=${audio} unavailable (status=${status} mode=${data && data.mode})`);
        return null;
    }
    try {
        const playerUrl = decryptAnikaiPlayerInfo(data.info);
        if (!/^https?:\/\//i.test(playerUrl)) throw new Error(`unexpected player URL "${playerUrl.slice(0, 80)}"`);
        logInfo(`fetchAnikaiPlayerUrl() ep=${episode} server=${server} audio=${audio} -> ${sanitizeMediaUrl(playerUrl)}`);
        return playerUrl;
    } catch (error) {
        logWarn(`fetchAnikaiPlayerUrl() could not decrypt player info: ${error.message}`);
        return null;
    }
}

// Resolve the season name and episode count together from cached TMDB metadata.
async function getSeasonMetadataFromTmdb(tmdbId, seasonNum) {
    logInfo(`getSeasonMetadataFromTmdb() called | tmdbId=${tmdbId} seasonNum=${seasonNum}`);
    try {
        const data = await tmdb.getSeasonDetails(tmdbId, seasonNum);
        if (!data) {
            logWarn(`getSeasonMetadataFromTmdb() returned no TMDB data for tmdbId=${tmdbId} season=${seasonNum}`);
            return null;
        }
        logInfo(`getSeasonMetadataFromTmdb() <- name="${data.name}" episode_count=${data.episodes ? data.episodes.length : 'n/a'}`);
        return data;
    } catch (e) {
        logError(`getSeasonMetadataFromTmdb() failed for tmdbId=${tmdbId} S${seasonNum}: ${e.message}`);
        return null;
    }
}

function getStreamFormat(url) {
    const pathname = new URL(url).pathname.toLowerCase();
    if (pathname.endsWith('.mpd')) {
        return { type: 'dash', format: 'dash', mimeType: 'application/dash+xml' };
    }
    if (pathname.endsWith('.mp4')) {
        return { type: 'direct', format: 'mp4', mimeType: 'video/mp4' };
    }
    return { type: 'hls', format: 'hls', mimeType: 'application/vnd.apple.mpegurl' };
}

const ANIKAI_CATALOG_TTL_MS = 10 * 60 * 1000;
let anikaiCatalogCache = { fetchedAt: 0, entries: [] };

function normalizeCatalogTitle(value) {
    return String(value || '').toLowerCase().replace(/[^a-z0-9]/g, ' ').replace(/\s+/g, ' ').trim();
}

async function fetchAnikaiCatalog() {
    if (anikaiCatalogCache.entries.length && Date.now() - anikaiCatalogCache.fetchedAt < ANIKAI_CATALOG_TTL_MS) {
        return anikaiCatalogCache.entries;
    }
    const url = `${ANIKAI_BASE}/catalog-index.json`;
    const started = Date.now();
    const request = () => axios.get(url, { headers: ANIKAI_HEADERS, timeout: 30000, validateStatus: () => true });
    let response = await request();
    if (response.status === 429 || response.status === 503) {
        await new Promise((resolve) => setTimeout(resolve, 1200));
        response = await request();
    }
    const { data, status } = response;
    if (status !== 200 || !Array.isArray(data)) {
        logWarn(`fetchAnikaiCatalog() ${url} status=${status} payload=${typeof data}`);
        if (anikaiCatalogCache.entries.length) {
            logWarn('fetchAnikaiCatalog() serving stale catalog');
            return anikaiCatalogCache.entries;
        }
        return [];
    }
    anikaiCatalogCache = { fetchedAt: Date.now(), entries: data };
    logInfo(`fetchAnikaiCatalog() loaded ${data.length} entries in ${Date.now() - started}ms`);
    return data;
}

async function searchAnikaiCatalog(query) {
    const needle = normalizeCatalogTitle(query);
    if (!needle) return [];
    const entries = await fetchAnikaiCatalog();
    const results = [];
    for (const entry of entries) {
        const titles = [entry.n, entry.j, entry.na].filter(Boolean).map(normalizeCatalogTitle);
        if (!titles.some((value) => value.includes(needle))) continue;
        const slug = String(entry.s || '').trim();
        if (!slug) continue;
        results.push({
            href: `${ANIKAI_BASE}/watch/${slug}/`,
            title: String(entry.n || entry.j || entry.na || slug).trim(),
            type: String(entry.f || '').toLowerCase(),
            animeId: String(entry.i || ''),
            year: entry.y,
            episodeCount: entry.tt
        });
    }
    return results;
}

async function getAnimekaiStreams(tmdbId, mediaType = 'tv', seasonNum = null, episodeNum = null) {
    const requestedSeason = Number(seasonNum || 1);
    const requestedEpisode = Number(episodeNum || 1);
    logInfo(`getAnimekaiStreams() START | tmdbId=${tmdbId} mediaType=${mediaType} season=${requestedSeason} episode=${requestedEpisode}`);
    try {
        const tmdbMediaType = mediaType === 'anime'
            ? (seasonNum == null && episodeNum == null ? 'movie' : 'tv') : mediaType;
        const title = await getTitleFromTmdb(tmdbId, tmdbMediaType);
        if (!title) {
            logWarn('getAnimekaiStreams() aborting: TMDB returned no title');
            return [];
        }

        let seasonDetails = null;
        if (tmdbMediaType === 'tv') {
            seasonDetails = await getSeasonMetadataFromTmdb(tmdbId, requestedSeason);
        }

        const searchTitle = tmdbMediaType === 'movie' ? title : buildAnimeSearchQuery(title, requestedSeason);
        logInfo(`getAnimekaiStreams() searching catalog for "${searchTitle}"`);
        const searchStart = Date.now();
        let results = await searchAnikaiCatalog(searchTitle);
        if (!results.length && requestedSeason > 1) {
            logInfo(`getAnimekaiStreams() no catalog hit for "${searchTitle}"; retrying with "${title}"`);
            results = await searchAnikaiCatalog(title);
        }
        if (!results.length && tmdbMediaType === 'movie') {
            const baseTitle = title.split(':')[0].trim();
            if (baseTitle && baseTitle !== title) {
                logInfo(`getAnimekaiStreams() no catalog hit for "${searchTitle}"; retrying with "${baseTitle}"`);
                results = await searchAnikaiCatalog(baseTitle);
            }
        }
        logInfo(`getAnimekaiStreams() catalog search returned ${results.length} cards took=${Date.now() - searchStart}ms`);
        const matchFor = (html) => matchAnimeSearchResults(html, title, requestedSeason, seasonDetails?.name, tmdbMediaType);
        const selectFor = (matched) => tmdbMediaType === 'movie'
            ? { results: matched, episode: 1, part: null }
            : selectSeasonPart(matched, requestedEpisode, seasonDetails?.episodes?.length);
        let selection = selectFor(matchFor(results));
        const matchingResults = selection.results;
        const sourceEpisode = selection.episode;
        logInfo(`S${requestedSeason}E${requestedEpisode} -> part=${selection.part || 'unsplit'} episode=${sourceEpisode}`);
        logInfo(`getAnimekaiStreams() found ${results.length} search cards; ${matchingResults.length} match the requested title/season`);
        matchingResults.forEach((item, index) => logInfo(`  [match ${index + 1}] "${item.title}" (${item.type || 'type unknown'})`));
        if (matchingResults.length === 0) {
            logWarn(`getAnimekaiStreams() no matching AnimeKai results for "${searchTitle}"`);
            return [];
        }

        const candidateSettlements = await Promise.allSettled(matchingResults.map(async (item) => {
            try {
                const watchStart = Date.now();
                const { data: watchHtml, status: watchStatus } = await axios.get(item.href, { headers: ANIKAI_HEADERS, timeout: 20000, validateStatus: () => true });
                logInfo(`AnimeKai watch page "${item.title}" status=${watchStatus} bytes=${watchHtml ? watchHtml.length : 0} took=${Date.now() - watchStart}ms`);
                if (watchStatus !== 200) return [];

                const meta = parseAnikaiWatchPage(watchHtml);
                if (!meta || !meta.seal || !meta.animeId) {
                    logWarn(`AnimeKai watch page for "${item.title}" is missing player metadata`);
                    return [];
                }
                const episodes = await fetchAnikaiEpisodes(meta.animeId);
                logInfo(`AnimeKai "${item.title}" animeId=${meta.animeId} episodes=${episodes.length} audios=[${meta.audios.join(',')}] servers=[${meta.servers.join(',')}]`);
                if (!episodes.some((entry) => entry.number === Number(sourceEpisode))) {
                    logWarn(`AnimeKai "${item.title}" has no episode ${sourceEpisode} in its catalog`);
                    return [];
                }

                const tasks = [];
                for (const audio of meta.audios) {
                    for (const server of meta.servers) {
                        tasks.push((async () => {
                            const playerUrl = await fetchAnikaiPlayerUrl(meta, sourceEpisode, server, audio);
                            if (!playerUrl) return null;
                            const resolved = await resolveDirectM3u8(playerUrl);
                            if (!resolved) return null;
                            const origin = new URL(resolved.referer || playerUrl).origin;
                            const label = `${item.title} - Server ${server} - ${audio.toUpperCase()}`;
                            const stream = {
                                name: `AnimeKai - ${label}`,
                                title: label,
                                url: resolved.url,
                                quality: 'Auto',
                                ...getStreamFormat(resolved.url),
                                provider: 'animekai',
                                headers: { Referer: `${origin}/`, Origin: origin },
                                subtitles: resolved.subtitles || []
                            };
                            if (resolved.intro != null) stream.intro = resolved.intro;
                            if (resolved.outro != null) stream.outro = resolved.outro;
                            return applyAnimeStreamHeaders(stream);
                        })());
                    }
                }
                const settled = await Promise.allSettled(tasks);
                return settled.flatMap((entry) => {
                    if (entry.status === 'rejected') {
                        logWarn(`Server resolution failed for "${item.title}": ${entry.reason.message}`);
                        return [];
                    }
                    return entry.value ? [entry.value] : [];
                });
            } catch (error) {
                logError(`Failed processing AnimeKai result "${item.title}": ${error.message}`);
                return [];
            }
        }));

        const seenUrls = new Set();
        const streams = candidateSettlements.flatMap((settlement) => {
            if (settlement.status === 'rejected') {
                logWarn(`AnimeKai result task failed: ${settlement.reason.message}`);
                return [];
            }
            return settlement.value;
        }).filter((stream) => {
            if (!stream || !stream.url || seenUrls.has(stream.url)) return false;
            seenUrls.add(stream.url);
            return true;
        });
        logInfo(`getAnimekaiStreams() END | matchingResults=${matchingResults.length} streams=${streams.length}`);
        return streams;
    } catch (error) {
        logError(`getAnimekaiStreams() unhandled error: ${error.message}`);
        if (error.stack) logError(error.stack);
        return [];
    }
}
module.exports = { getAnimekaiStreams, parseAnimeKaiSearchResults, resolveDirectM3u8, decryptMegaPlaySources, normalizeMegaPlayTracks, buildAnimeSearchQuery, matchAnimeSearchResults, findEpisodeUrl, extractAnimeKaiServerOptions, parseAnikaiWatchPage, fetchAnikaiEpisodes, decryptAnikaiPlayerInfo, fetchAnikaiPlayerUrl, fetchAnikaiCatalog, searchAnikaiCatalog };
