const { getTmdbApiKey } = require('../utils/tmdbKey');

// Detailed request logging with complete, unredacted URLs (local debugging).
// Set PROVIDER_LOG_REDACT=1 to force redaction back on.
const diagnostics = require('../utils/providerTrace').createProviderTrace('MoviesHunt', { redact: false });
const tracedFetch = diagnostics.fetch;

const PROVIDER = 'MoviesHunt';
const BASE_URL = 'https://movieshunt.cam';
const ABHI_BASE = 'https://abhilinks.site';
const TMDB_API = 'https://api.themoviedb.org/3';
const TIMEOUT = 25000;

const USER_AGENTS = [
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Linux; Android 14; Pixel 8 Pro) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Mobile Safari/537.36',
];

const ENTITIES = {
    '&amp;': '&', '&quot;': '"', '&#039;': "'", '&#39;': "'", '&apos;': "'",
    '&#8211;': '-', '&#8212;': '-', '&#8216;': "'", '&#8217;': "'",
    '&#8220;': '"', '&#8221;': '"', '&nbsp;': ' ', '&lt;': '<', '&gt;': '>',
};

function randomUA() {
    return USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)];
}

function decodeEntities(s) {
    return String(s || '')
        .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(parseInt(n, 10)))
        .replace(/&[a-z]+;|&#\d+;/gi, m => ENTITIES[m] || m);
}

function clean(s) {
    return decodeEntities(String(s || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function normalize(s) {
    return clean(s).toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
}

function hdrs(ua, extra) {
    return Object.assign({
        'User-Agent': ua,
        'Accept-Language': 'en-US,en;q=0.9',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    }, extra || {});
}

function withTimeout(promise, ms = TIMEOUT) {
    return Promise.race([
        promise,
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms)),
    ]);
}

async function fetchText(url, options) {
    try {
        const res = await withTimeout(tracedFetch(url, options || {}));
        if (res && res.ok) return await res.text();
    } catch { /* ignore upstream failure */ }
    return null;
}

async function fetchJson(url, options) {
    try {
        const res = await withTimeout(tracedFetch(url, options || {}));
        if (res && res.ok) return await res.json();
    } catch { /* ignore upstream failure */ }
    return null;
}

function absUrl(path) {
    if (!path) return null;
    if (/^https?:\/\//i.test(path)) return path;
    return BASE_URL + (path.startsWith('/') ? '' : '/') + path;
}

async function getMovieMeta(tmdbId, ua) {
    const apiKey = getTmdbApiKey();
    if (!apiKey) return null;
    const data = await fetchJson(
        `${TMDB_API}/movie/${tmdbId}?api_key=${apiKey}&language=en-US`,
        { headers: hdrs(ua) }
    );
    if (!data || !data.title) return null;
    return { title: data.title, year: String(data.release_date || '').slice(0, 4) };
}

function buildQueries(title) {
    const list = [title];
    const noThe = title.replace(/^the\s+/i, '').trim();
    if (noThe && noThe !== title) list.push(noThe);
    const firstWords = title.split(/\s+/).slice(0, 3).join(' ');
    if (firstWords.length > 2 && !list.includes(firstWords)) list.push(firstWords);
    return [...new Set(list)].filter(q => q.length >= 2);
}

async function searchHits(title, ua) {
    for (const q of buildQueries(title)) {
        const data = await fetchJson(
            `${BASE_URL}/lookup.php?q=${encodeURIComponent(q)}&page=1&per_page=30`,
            { headers: hdrs(ua) }
        );
        const hits = data && Array.isArray(data.hits) ? data.hits : [];
        if (hits.length) {
            return hits
                .map(h => ({ title: clean(h.post_title), url: absUrl(h.permalink) }))
                .filter(h => h.title && h.url);
        }
    }
    return [];
}

function scoreHit(hit, meta) {
    const t = normalize(hit.title);
    const target = normalize(meta.title);
    let score = 0;

    if (t === target) score += 100;
    else if (t.includes(target) || target.includes(t)) score += 60;
    else {
        const words = target.split(' ').filter(w => w.length > 1);
        const hitWords = t.split(' ');
        let matched = 0;
        for (const w of words) {
            if (hitWords.some(h => h === w || h.startsWith(w) || w.startsWith(h))) matched++;
        }
        if (matched >= Math.min(words.length, 2)) score += 40;
    }

    if (meta.year) {
        if (hit.title.includes(meta.year)) score += 20;
        else {
            const years = [...hit.title.matchAll(/\b(19|20)\d{2}\b/g)].map(m => m[0]);
            if (years.length && !years.includes(meta.year)) score -= 10;
        }
    }

    if (/season|series|episode/i.test(hit.title)) score -= 25;
    else score += 10;

    return score;
}

function pickBest(hits, meta) {
    let best = null, bestScore = 0;
    for (const hit of hits) {
        const s = scoreHit(hit, meta);
        if (s > bestScore) { best = hit; bestScore = s; }
    }
    return bestScore > 0 ? best : null;
}

function headingBlocks(html, tag) {
    const blocks = [];
    const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>\\s*<div class="downloads-btns-div">([\\s\\S]*?)<\\/div>`, 'gi');
    let m;
    while ((m = re.exec(html)) !== null) blocks.push({ text: clean(m[1]), html: m[2] });
    return blocks;
}

function abhiLinkIn(html) {
    const m = html.match(/href="(https:\/\/abhilinks\.(?:site|life)\/archives\/\d+\/?)"/i);
    return m ? m[1] : null;
}

function qualityOf(text) {
    const m = text.match(/(2160|1080|720|480)\s*p/i);
    return m ? m[1] + 'P' : '';
}

function pickMovieAbhi(postHtml) {
    const blocks = headingBlocks(postHtml, 'h4').filter(b => abhiLinkIn(b.html));
    const p720 = blocks.find(b => /720p/i.test(b.text) && !/480p/i.test(b.text));
    const chosen = p720 || blocks[0];
    return chosen ? abhiLinkIn(chosen.html) : null;
}

function hubcloudLinksIn(html) {
    return [...html.matchAll(/href="(https:\/\/hubcloud\.mov\/(?:drive|video)\/[^"]+)"/gi)].map(m => m[1]);
}

function extractMovieHubcloud(abhiHtml) {
    const entries = [];
    for (const b of headingBlocks(abhiHtml, 'h4')) {
        const quality = qualityOf(b.text);
        if (!quality) continue;
        for (const url of hubcloudLinksIn(b.html)) entries.push({ quality, url });
    }
    return entries;
}

async function resolveHubcloud(hubcloudUrl, ua) {
    const page = await fetchText(hubcloudUrl, { headers: hdrs(ua, { Referer: `${ABHI_BASE}/` }), redirect: 'follow' });
    if (!page) return [];
    const vd = page.match(/<div class="vd[\s\S]*?<a[^>]*href="([^"]+)"/i);
    if (!vd) return [];
    const phpUrl = decodeEntities(vd[1]);
    const php = await fetchText(phpUrl, { headers: hdrs(ua, { Referer: hubcloudUrl, Cookie: 'xla=s4t' }), redirect: 'follow' });
    if (!php) return [];

    const out = [];
    for (const m of php.matchAll(/<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
        const href = decodeEntities(m[1]);
        const text = clean(m[2]);
        if (!/^https?:\/\//i.test(href)) continue;

        if (/pixeldrain\.dev/i.test(href) && /pixel\s*server/i.test(text)) {
            out.push({ url: href, server: 'PixelServer' });
        } else if (/fsl\s*v?2?\s*server/i.test(text)) {
            out.push({ url: href, server: 'FSLv2' });
        } else if (/download\s*file\s*\[/i.test(text) && !/hubcloud\.mov\/tg/i.test(href)) {
            const size = (text.match(/\[([^\]]+)\]/) || [])[1] || '';
            out.push({ url: href, server: 'Direct', size });
        }
    }
    return out;
}

async function buildStreams(entries, ua) {
    const groups = await Promise.all(entries.map(async e => {
        const finals = await resolveHubcloud(e.url, ua);
        return finals.map(f => ({ quality: e.quality || '', ...f }));
    }));

    const streams = [];
    const seen = new Set();
    for (const group of groups) {
        for (const item of group) {
            if (!item.url || seen.has(item.url)) continue;
            seen.add(item.url);
            const q = item.quality ? item.quality.toLowerCase() : '';
            const name = `${PROVIDER} • ${q ? q + ' • ' : ''}${item.server}`;
            streams.push({
                name,
                title: name,
                url: item.url,
                quality: item.quality || '',
                size: item.size || '',
                server: item.server,
                provider: PROVIDER,
                headers: { 'User-Agent': ua, 'Accept': '*/*' },
            });
        }
    }

    // Prefer pixeldrain.dev: if it covers 480p/720p/1080p, ignore other servers.
    const pixel = streams.filter(s => s.server === 'PixelServer');
    const pixelQualities = new Set(pixel.map(s => s.quality));
    if (pixelQualities.has('480P') && pixelQualities.has('720P') && pixelQualities.has('1080P')) {
        return pixel;
    }

    return streams;
}

async function getStreams(tmdbId, mediaType, season, episode) {
    const args = [tmdbId, mediaType, season, episode];
    return diagnostics.run(() => getStreamsImpl(...args), args);
}

async function getStreamsImpl(tmdbId, mediaType, season, episode) {
    try {
        if (mediaType === 'tv' || mediaType === 'series') {
            diagnostics.log('unsupported.media', { tmdbId, mediaType });
            return [];
        }
        if (!/^\d+$/.test(String(tmdbId))) {
            diagnostics.log('abort.bad_id', { tmdbId, mediaType });
            return [];
        }

        const ua = randomUA();
        const meta = await getMovieMeta(tmdbId, ua);
        if (!meta) {
            diagnostics.log('abort.no_tmdb', { tmdbId, mediaType });
            return [];
        }
        diagnostics.log('tmdb.resolved', { tmdbId, title: meta.title, year: meta.year });

        const hits = await searchHits(meta.title, ua);
        diagnostics.log('search.results', { title: meta.title, count: hits.length });
        if (!hits.length) {
            diagnostics.log('abort.no_results', { title: meta.title });
            return [];
        }

        const best = pickBest(hits, meta);
        diagnostics.log('search.match', best ? { title: best.title, url: best.url } : { matched: false });
        if (!best) {
            diagnostics.log('abort.no_match', { title: meta.title });
            return [];
        }

        const postHtml = await fetchText(best.url, { headers: hdrs(ua), redirect: 'follow' });
        if (!postHtml) {
            diagnostics.log('abort.no_post', { url: best.url });
            return [];
        }

        const abhiUrl = pickMovieAbhi(postHtml);
        diagnostics.log('abhilinks.selected', { url: abhiUrl });
        if (!abhiUrl) {
            diagnostics.log('abort.no_abhilinks', { url: best.url });
            return [];
        }

        const abhiHtml = await fetchText(abhiUrl, { headers: hdrs(ua, { Referer: best.url }), redirect: 'follow' });
        if (!abhiHtml) {
            diagnostics.log('abort.no_abhilinks_html', { url: abhiUrl });
            return [];
        }

        const entries = extractMovieHubcloud(abhiHtml);
        diagnostics.log('hubcloud.links', { count: entries.length, links: entries });
        if (!entries.length) {
            diagnostics.log('abort.no_hubcloud', { url: abhiUrl });
            return [];
        }

        const streams = await buildStreams(entries, ua);
        diagnostics.log('streams.resolved', {
            count: streams.length,
            streams: streams.map(s => ({ name: s.name, quality: s.quality, url: s.url })),
        });
        return streams;
    } catch (error) {
        diagnostics.log('extract.error', { tmdbId, mediaType, error: error?.message || String(error || 'unknown error') });
        return [];
    }
}

module.exports = { getStreams };
