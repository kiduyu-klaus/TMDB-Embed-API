"use strict";

// Movies-only flow:
//   TMDB (title + year) -> movieshunt.cam/lookup.php?q=<title>
//   -> match hit by title/year -> post page
//   -> abhilinks archive (720p h4 block)
//   -> hubcloud.mov links -> hubcloud page div.vd -> gamerxyt hubcloud.php
//   -> Download [PixelServer] / Download [FSLv2 Server] / direct Download File [size]

const PROVIDER_NAME = 'MoviesHunt';
const BASE = 'https://movieshunt.cam';
const ABHI_BASE = 'https://abhilinks.site';
const TMDB_API = 'https://api.themoviedb.org/3';
const TMDB_API_KEY = process.env.TMDB_API_KEY || require('../utils/tmdbKey').getTmdbApiKey();
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36';
const TIMEOUT = 25000;

const ENTITIES = {
    '&amp;': '&', '&quot;': '"', '&#039;': "'", '&#39;': "'", '&apos;': "'",
    '&#8211;': '-', '&#8212;': '-', '&#8216;': "'", '&#8217;': "'",
    '&#8220;': '"', '&#8221;': '"', '&nbsp;': ' ', '&lt;': '<', '&gt;': '>',
};

function decodeEntities(s) {
    return String(s || '')
        .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(parseInt(n, 10)))
        .replace(/&[a-z]+;|&#\d+;/gi, m => ENTITIES[m] || m);
}

function clean(s) {
    return decodeEntities(String(s || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function hdrs(extra) {
    return Object.assign({
        'User-Agent': UA,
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

async function fetchText(url, headers) {
    try {
        const res = await withTimeout(fetch(url, { headers: hdrs(headers), redirect: 'follow' }));
        if (res && res.ok) return await res.text();
    } catch (_) { /* ignore */ }
    return null;
}

async function fetchJson(url, headers) {
    try {
        const res = await withTimeout(fetch(url, { headers: hdrs(headers), redirect: 'follow' }));
        if (res && res.ok) return await res.json();
    } catch (_) { /* ignore */ }
    return null;
}

function absUrl(path) {
    if (!path) return null;
    if (/^https?:\/\//i.test(path)) return path;
    return BASE + (path.startsWith('/') ? '' : '/') + path;
}

async function getMovieMeta(tmdbId) {
    const data = await fetchJson(`${TMDB_API}/movie/${tmdbId}?api_key=${TMDB_API_KEY}&language=en-US`);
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

async function searchHits(title) {
    for (const q of buildQueries(title)) {
        const data = await fetchJson(`${BASE}/lookup.php?q=${encodeURIComponent(q)}&page=1&per_page=30`);
        const hits = data && Array.isArray(data.hits) ? data.hits : [];
        if (hits.length) {
            return hits
                .map(h => ({ title: clean(h.post_title), url: absUrl(h.permalink) }))
                .filter(h => h.title && h.url);
        }
    }
    return [];
}

function normalize(s) {
    return clean(s).toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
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

async function resolveHubcloud(hubcloudUrl) {
    const page = await fetchText(hubcloudUrl, { Referer: `${ABHI_BASE}/` });
    if (!page) return [];
    const vd = page.match(/<div class="vd[\s\S]*?<a[^>]*href="([^"]+)"/i);
    if (!vd) return [];
    const phpUrl = decodeEntities(vd[1]);
    const php = await fetchText(phpUrl, { Referer: hubcloudUrl, Cookie: 'xla=s4t' });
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

async function buildStreams(entries) {
    const groups = await Promise.all(entries.map(async e => {
        const finals = await resolveHubcloud(e.url);
        return finals.map(f => ({ quality: e.quality || '', ...f }));
    }));

    const streams = [];
    const seen = new Set();
    for (const group of groups) {
        for (const item of group) {
            if (!item.url || seen.has(item.url)) continue;
            seen.add(item.url);
            const q = item.quality ? item.quality.toLowerCase() : '';
            const name = `${PROVIDER_NAME} • ${q ? q + ' • ' : ''}${item.server}`;
            streams.push({
                name,
                title: name,
                url: item.url,
                quality: item.quality || '',
                size: item.size || '',
                server: item.server,
                provider: PROVIDER_NAME,
                headers: { 'User-Agent': UA, 'Accept': '*/*' },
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

async function getStreams(tmdbId, type, season, episode) {
    try {
        if (type === 'tv' || type === 'series') return [];
        if (!/^\d+$/.test(String(tmdbId))) return [];

        const meta = await getMovieMeta(tmdbId);
        if (!meta) return [];

        const hits = await searchHits(meta.title);
        if (!hits.length) return [];

        const best = pickBest(hits, meta);
        if (!best) return [];

        const postHtml = await fetchText(best.url);
        if (!postHtml) return [];

        const abhiUrl = pickMovieAbhi(postHtml);
        if (!abhiUrl) return [];

        const abhiHtml = await fetchText(abhiUrl);
        if (!abhiHtml) return [];

        const entries = extractMovieHubcloud(abhiHtml);
        if (!entries.length) return [];

        return await buildStreams(entries);
    } catch (_) {
        return [];
    }
}

module.exports = { getStreams };
