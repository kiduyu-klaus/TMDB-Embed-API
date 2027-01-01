'use strict';

const { execFile } = require('node:child_process');
const { getTmdbApiKey } = require('../utils/tmdbKey');

// Detailed request logging with complete, unredacted URLs (local debugging).
// Set PROVIDER_LOG_REDACT=1 to force redaction back on.
const diagnostics = require('../utils/providerTrace').createProviderTrace('WcoFlix', { redact: false });
const tracedFetch = diagnostics.fetch;

const PROVIDER = 'WcoFlix';
const BASE_URL = 'https://www.wcoflix.tv';
const EMBED_BASE = 'https://embed.wcostream.com';
const TMDB_API = 'https://api.themoviedb.org/3';
const ANILIST_API = 'https://graphql.anilist.co';
const KITSU_API = 'https://kitsu.io/api/edge';
const USER_AGENT = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36';
const QUALITIES = [
    { label: '1080p', keys: ['fhd'], setting: 'enable1080p' },
    { label: '720p', keys: ['hd'], setting: 'enable720p' },
    { label: '480p', keys: ['enc', 'sd'], setting: 'enable480p' },
    { label: '360p', keys: ['ld', 'low'], setting: 'enable360p' },
];
const CURL_TIMEOUT_SECONDS = 25;

function buildHeaders(referer) {
    return { 'User-Agent': USER_AGENT, Referer: referer || `${BASE_URL}/` };
}

// wcoflix.tv and embed.wcostream.com answer Node's TLS fingerprint with a
// Cloudflare "Just a moment..." page, so requests fall back to curl (accepted).
function curlText(url, headers) {
    return new Promise((resolve, reject) => {
        // Some bundled curl builds lack zlib and reject --compressed before
        // making a request. Ask the origin for an uncompressed response instead.
        const args = ['-sS', '-m', String(CURL_TIMEOUT_SECONDS)];
        const curlHeaders = { ...(headers || {}) };
        if (!Object.keys(curlHeaders).some((key) => key.toLowerCase() === 'accept-encoding')) {
            curlHeaders['Accept-Encoding'] = 'identity';
        }
        for (const [key, value] of Object.entries(curlHeaders)) {
            args.push('-H', `${key}: ${value}`);
        }
        args.push(url);
        execFile('curl', args, { maxBuffer: 40 * 1024 * 1024 }, (error, stdout) => {
            if (error) reject(error);
            else resolve(stdout);
        });
    });
}

function isChallenge(text) {
    return /Just a moment|Attention Required|cf-browser-verification|__cf_chl_/i.test(String(text || ''));
}

async function fetchText(url, referer, extraHeaders) {
    const headers = { ...buildHeaders(referer), ...extraHeaders };
    try {
        const response = await tracedFetch(url, { headers });
        if (response.ok) {
            const text = await response.text();
            if (!isChallenge(text)) return text;
            diagnostics.log('cf.challenge', { url });
        } else {
            diagnostics.log('http.not_ok', { url, status: response.status });
        }
    } catch (error) {
        diagnostics.log('fetch.error', { url, error: error.message });
    }
    try {
        diagnostics.log('curl.fallback', { url });
        const text = await curlText(url, headers);
        if (isChallenge(text)) {
            diagnostics.log('cf.challenge.curl', { url });
            return '';
        }
        return text;
    } catch (error) {
        diagnostics.log('curl.failed', { url, error: error.message });
        return '';
    }
}

async function fetchJson(url, options) {
    try {
        const response = await tracedFetch(url, options);
        return response.ok ? await response.json() : null;
    } catch {
        return null;
    }
}

function decodeEntities(text) {
    return String(text || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"')
        .replace(/&#039;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}

function normalizeTitle(title) {
    return decodeEntities(title).toLowerCase()
        .replace(/\(.*?\)/g, ' ')
        .replace(/\b(english\s+)?(subbed|dubbed)\b/g, ' ')
        .replace(/&/g, ' and ')
        .replace(/[^a-z0-9]+/g, ' ')
        .replace(/\s+/g, ' ').trim();
}

function unique(list) {
    return list.filter((item, index) => item && list.indexOf(item) === index);
}

function flatten(lists) {
    const out = [];
    for (const list of lists) {
        for (const item of list || []) out.push(item);
    }
    return out;
}

function uniqueBy(items, field) {
    const order = [];
    const byKey = Object.create(null);
    for (const item of items) {
        const key = String(item[field]);
        if (byKey[key] === undefined) order.push(key);
        byKey[key] = item;
    }
    return order.map((key) => byKey[key]);
}

function parseJson(text) {
    try {
        return JSON.parse(text);
    } catch {
        return null;
    }
}

function settings() {
    const raw = (typeof globalThis.SCRAPER_SETTINGS === 'object' && globalThis.SCRAPER_SETTINGS) || {};
    return {
        enable1080p: raw.enable1080p !== false,
        enable720p: raw.enable720p !== false,
        enable480p: raw.enable480p === true,
        enable360p: raw.enable360p === true,
    };
}

async function fetchAnimeInfo(animeRef) {
    const source = String(animeRef[1]).toLowerCase();
    const id = animeRef[2];
    if (source === 'anilist') {
        const data = await fetchJson(ANILIST_API, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({
                query: 'query($id:Int){Media(id:$id,type:ANIME){id format startDate{year} synonyms title{romaji english native}}}',
                variables: { id: parseInt(id, 10) },
            }),
        });
        const media = data && data.data && data.data.Media;
        if (!media) return null;
        const names = media.title || {};
        const titles = unique([names.english, names.romaji, ...(media.synonyms || []), names.native]).slice(0, 8);
        if (!titles.length) return null;
        return {
            titles,
            year: (media.startDate && parseInt(media.startDate.year, 10)) || null,
            anilistId: String(media.id),
            isMovie: String(media.format || '').toUpperCase() === 'MOVIE',
        };
    }
    const data = await fetchJson(`${KITSU_API}/anime/${id}?include=mappings`, {
        headers: { Accept: 'application/vnd.api+json' },
    });
    const attributes = data && data.data && data.data.attributes;
    if (!attributes) return null;
    const map = attributes.titles || {};
    const titles = unique([map.en, map.en_us, attributes.canonicalTitle, map.en_jp, map.ja_jp, ...(attributes.abbreviatedTitles || [])]).slice(0, 8);
    if (!titles.length) return null;
    const mappings = (data.included || []).filter((item) => item && item.attributes && item.attributes.externalSite === 'anilist/anime');
    return {
        titles,
        year: parseInt(String(attributes.startDate || '').slice(0, 4), 10) || null,
        anilistId: mappings.length ? String(mappings[0].attributes.externalId) : null,
        isMovie: String(attributes.subtype || '').toLowerCase() === 'movie',
    };
}

async function fetchTmdbTitles(tmdbId, mediaType, animeRef) {
    if (animeRef) {
        const info = await fetchAnimeInfo(animeRef);
        if (!info) return { titles: [], isMovie: false };
        diagnostics.log('anime.resolved', { titles: info.titles, year: info.year, isMovie: info.isMovie });
        return { titles: unique(info.titles.map(normalizeTitle).filter(Boolean)), isMovie: info.isMovie };
    }
    const apiKey = getTmdbApiKey();
    if (!apiKey) return { titles: [], isMovie: false };
    const endpoint = mediaType === 'movie' ? 'movie' : 'tv';
    const details = await fetchJson(`${TMDB_API}/${endpoint}/${tmdbId}?api_key=${apiKey}&append_to_response=alternative_titles`, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    });
    if (!details) return { titles: [], isMovie: false };
    const alternatives = details.alternative_titles || {};
    const alternativeTitles = (alternatives.titles || alternatives.results || [])
        .slice(0, 15)
        .map((alternative) => alternative.title);
    const candidates = [details.title, details.name, details.original_title, details.original_name, ...alternativeTitles];
    const titles = unique(candidates.map(normalizeTitle).filter(Boolean));
    diagnostics.log('tmdb.resolved', { tmdbId, mediaType, titles });
    return { titles, isMovie: false };
}

function parseCatalogPage(html) {
    const source = String(html || '').replace(/\\n/g, ' ');
    const linkPattern = /<li[^>]*>\s*<a\s+href="(\/anime\/[^"]+)"(?:[^>]*?\btitle="([^"]*)")?[^>]*>([^<]{0,120})<\/a>/gi;
    const entries = [];
    const seenPaths = new Set();
    let match;
    while ((match = linkPattern.exec(source)) !== null) {
        const title = decodeEntities(match[2] || match[3] || '').trim();
        if (!title || seenPaths.has(match[1])) continue;
        seenPaths.add(match[1]);
        entries.push({ normalizedTitle: normalizeTitle(title), url: `${BASE_URL}${match[1]}` });
    }
    return entries;
}

async function loadCatalog() {
    const paths = ['/subbed-anime-list', '/dubbed-anime-list', '/cartoon-list'];
    const pages = await Promise.all(paths.map(async (path) => {
        const html = await fetchText(`${BASE_URL}${path}`, `${BASE_URL}/`);
        const entries = parseCatalogPage(html);
        diagnostics.log('catalog.page', { path, entries: entries.length });
        return entries;
    }));
    const catalog = flatten(pages);
    diagnostics.log('catalog.loaded', { entries: catalog.length });
    return catalog;
}

function findCatalogMatches(catalog, titles) {
    const scored = [];
    for (let i = 0; i < catalog.length; i++) {
        const entry = catalog[i];
        const name = entry.normalizedTitle;
        let score = 0;
        for (const title of titles) {
            if (name === title) { score = 100; break; }
            const isPrefixMatch = title.length >= 5 && name.length >= 5
                && (name.startsWith(title) || title.startsWith(name));
            if (isPrefixMatch) {
                const lengthRatio = Math.min(name.length, title.length) / Math.max(name.length, title.length);
                score = Math.max(score, 50 + Math.round(lengthRatio * 40));
            }
        }
        if (score >= 60) scored.push({ entry, score, index: i });
    }
    scored.sort((a, b) => b.score - a.score || a.index - b.index);
    const matches = scored.filter((item) => item.score === scored[0].score).slice(0, 4).map((item) => item.entry);
    diagnostics.log('catalog.matches', { titles, matched: matches.map((m) => m.url), topScore: scored.length ? scored[0].score : null });
    return matches;
}

function parseEpisodeLinks(html) {
    const linkPattern = /<a\s+href="(\/[^"]*?-episode-(\d+)[^"]*)"[^>]*class="dark-episode-item"[^>]*>/gi;
    const episodes = [];
    const seenPaths = new Set();
    const source = String(html || '');
    let match;
    while ((match = linkPattern.exec(source)) !== null) {
        const [tag, path, number] = match;
        if (seenPaths.has(path) || !parseInt(number, 10)) continue;
        seenPaths.add(path);
        const dataLang = tag.match(/data-lang="(sub|dub)"/i);
        const season = path.match(/-season-(\d+)-episode-/i);
        episodes.push({
            url: `${BASE_URL}${path}`,
            number: parseInt(number, 10),
            season: season ? parseInt(season[1], 10) : null,
            language: dataLang ? dataLang[1].toLowerCase()
                : /english-dubbed/i.test(path) ? 'dub'
                    : /english-subbed/i.test(path) ? 'sub' : null,
        });
    }
    return episodes;
}

function selectEpisodes(episodes, mediaType, season, episode) {
    if (mediaType === 'movie') {
        const firstNumber = Math.min(...episodes.map((item) => item.number));
        return episodes.filter((item) => item.number === firstNumber);
    }
    const hasSeasons = episodes.some((item) => item.season !== null);
    return episodes.filter((item) =>
        item.number === (parseInt(episode, 10) || 1)
        && (!hasSeasons || (item.season || 1) === (parseInt(season, 10) || 1)));
}

function languageOf(code) {
    if (code === 'dub') return ' \u2022 English';
    if (code === 'sub') return ' \u2022 Japanese';
    return '';
}

function pickToken(links, keys) {
    for (const key of keys) {
        if (links[key]) return links[key];
    }
    return null;
}

function buildStreams(links, item, playerUrl, set) {
    const streams = [];
    const server = String(links.server).replace(/\/$/, '');
    const baseLabel = PROVIDER + languageOf(item.language);
    const seenTokens = new Set();
    let knownFound = false;
    for (const quality of QUALITIES) {
        const token = pickToken(links, quality.keys);
        if (!token) continue;
        knownFound = true;
        if (!set[quality.setting] || seenTokens.has(token)) continue;
        seenTokens.add(token);
        streams.push({ label: baseLabel, url: `${server}/getvid?evid=${token}`, quality: quality.label, referer: playerUrl });
    }
    if (!knownFound) {
        for (const key of Object.keys(links)) {
            if (key === 'server' || key === 'cdn' || typeof links[key] !== 'string' || !links[key]) continue;
            streams.push({ label: baseLabel, url: `${server}/getvid?evid=${links[key]}`, quality: 'Auto', referer: playerUrl });
            break;
        }
    }
    return streams;
}

async function resolveStreams(item, set) {
    const episodePage = await fetchText(item.url, `${BASE_URL}/`);
    if (!episodePage) {
        diagnostics.log('resolve.no_episode', { episodeUrl: item.url });
        return [];
    }
    const iframe = episodePage.match(/<iframe[^>]+src="(https?:\/\/embed\.wcostream\.com\/inc\/embed\/index\.php\?[^"]+)"/i);
    const embedQuery = iframe && decodeEntities(iframe[1]).split('?')[1];
    if (!embedQuery) {
        diagnostics.log('resolve.no_iframe', { episodeUrl: item.url });
        return [];
    }

    const playerUrl = `${EMBED_BASE}/inc/embed/video-js.php?${embedQuery}`;
    const playerPage = await fetchText(playerUrl, item.url);
    const resolver = playerPage && playerPage.match(/"(\/inc\/embed\/getvidlink\.php\?[^"]+)"/);
    if (!resolver) {
        diagnostics.log('resolve.no_resolver', { playerUrl, bytes: playerPage ? playerPage.length : 0 });
        return [];
    }

    const resolverUrl = `${EMBED_BASE}${decodeEntities(resolver[1])}`;
    const resolverBody = await fetchText(resolverUrl, playerUrl, { 'X-Requested-With': 'XMLHttpRequest' });
    const links = parseJson(resolverBody);
    if (!links || !links.server) {
        diagnostics.log('resolve.no_links', { resolverUrl, body: String(resolverBody).slice(0, 120) });
        return [];
    }

    const streams = buildStreams(links, item, playerUrl, set);
    diagnostics.log('resolve.done', { episodeUrl: item.url, playerUrl, resolverUrl, streams: streams.map((s) => ({ quality: s.quality, url: s.url })) });
    return streams;
}

async function fetchEpisodes(match, mediaType, season, episode) {
    const html = await fetchText(match.url, `${BASE_URL}/`);
    return selectEpisodes(parseEpisodeLinks(html), mediaType, season, episode);
}

function resWeight(quality) {
    const q = String(quality || '').toUpperCase();
    if (q === '1080P') return 4;
    if (q === '720P') return 3;
    if (q === '480P') return 2;
    if (q === '360P') return 1;
    return 0;
}

function rank(streams) {
    return streams
        .map((row, index) => ({ row, index }))
        .sort((a, b) => resWeight(b.row.quality) - resWeight(a.row.quality) || a.index - b.index)
        .map((entry) => entry.row);
}

function toStream(row) {
    return {
        name: row.label,
        title: row.label,
        url: row.url,
        quality: row.quality,
        headers: buildHeaders(row.referer),
    };
}

function buildQuery(tmdbId, mediaType, season, episode, animeRef) {
    if (!animeRef && !/^\d+$/.test(String(tmdbId))) return null;
    if (mediaType !== 'movie' && mediaType !== 'tv') return null;
    if (mediaType === 'tv' && (season == null || episode == null)) return null;
    return { mediaType, season, episode };
}

async function getStreams(tmdbId, mediaType, season, episode) {
    const args = [tmdbId, mediaType, season, episode];
    return diagnostics.run(() => getStreamsImpl(...args), args);
}

async function getStreamsImpl(tmdbId, mediaType, season, episode) {
    try {
        let type = String(mediaType || '').toLowerCase().trim();
        if (type === 'series' || type === 'show' || type === 'other') type = 'tv';

        const animeRef = /^(kitsu|anilist):(\d+)(?::(\d+))?$/i.exec(String(tmdbId).trim());
        if (animeRef) {
            type = 'tv';
            season = 1;
            episode = Number(animeRef[3] || episode || 1);
        }

        const query = buildQuery(tmdbId, type, season, episode, animeRef);
        if (!query) {
            diagnostics.log('request.rejected', { tmdbId, mediaType, season, episode });
            return [];
        }
        const set = settings();

        const [info, catalog] = await Promise.all([
            fetchTmdbTitles(tmdbId, query.mediaType, animeRef),
            loadCatalog(),
        ]);
        if (animeRef && info.isMovie) {
            query.mediaType = 'movie';
            query.episode = 1;
        }
        if (!info.titles.length) {
            diagnostics.log('abort.no_titles', { tmdbId, mediaType });
            return [];
        }

        const episodeGroups = await Promise.all(
            findCatalogMatches(catalog, info.titles).map((match) => fetchEpisodes(match, query.mediaType, query.season, query.episode))
        );
        const episodes = uniqueBy(flatten(episodeGroups), 'url');
        diagnostics.log('episodes.selected', {
            count: episodes.length,
            episodes: episodes.map((item) => ({ url: item.url, number: item.number, season: item.season, language: item.language })),
        });
        if (!episodes.length) return [];

        const streamGroups = await Promise.all(episodes.map((item) => resolveStreams(item, set)));
        const streams = rank(uniqueBy(flatten(streamGroups), 'url')).map(toStream);
        diagnostics.log('streams.resolved', {
            count: streams.length,
            streams: streams.map((stream) => ({ name: stream.name, quality: stream.quality, url: stream.url })),
        });
        return streams;
    } catch (error) {
        diagnostics.log('extract.error', { tmdbId, mediaType, season, episode, error: error.message });
        return [];
    }
}

function onSettings() {
    return Promise.resolve([
        { type: 'header', label: 'WcoFlix' },
        { type: 'header', label: 'Resolution' },
        { type: 'toggle', key: 'enable1080p', label: '1080p', description: '1080p', defaultValue: true },
        { type: 'toggle', key: 'enable720p', label: '720p', description: '720p', defaultValue: true },
        { type: 'toggle', key: 'enable480p', label: '480p', description: '480p', defaultValue: false },
        { type: 'toggle', key: 'enable360p', label: '360p', description: '360p', defaultValue: false },
    ]);
}

module.exports = { getStreams, onSettings };
