const { getDetails } = require('../utils/tmdb');
const { adaptProvider } = require('../utils/providerAdapter');

const { fetch } = require('../utils/providerFetch');

const BASE_URL = (process.env.HDMOVIE2_BASE_URL || 'https://newhdmovie2.cz/').replace(/\/$/, '');
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36';
const MAX_SERVERS = 4;
// Cap per-embed resolution so a single hanging enc-dec call can't stall the whole result.
const EMBED_TIMEOUT_MS = 18000;

const PAGE_HEADERS = {
  'User-Agent': USER_AGENT,
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  Origin: BASE_URL,
  Referer: `${BASE_URL}/`
};

function decodeHtml(value) {
  return String(value || '')
    .replace(/&amp;/g, '&')
    .replace(/&#8211;|&ndash;/g, '–')
    .replace(/&#8217;|&rsquo;/g, '’')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function normalizeTitle(value) {
  return decodeHtml(value)
    .toLowerCase()
    .replace(/\b(hindi|dubbed|dual audio|web[- ]?dl|bluray|netflix|amzn|hd)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function titleBeforeYear(value) {
  return String(value || '').split(/\(\d{4}\)/, 1)[0];
}

async function fetchText(url, options = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      ...options,
      headers: { ...PAGE_HEADERS, ...(options.headers || {}) },
      signal: controller.signal
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.text();
  } finally {
    clearTimeout(timer);
  }
}

function parseSearchResults(html) {
  const results = [];
  const seen = new Set();
  const articlePattern = /<article[^>]*>([\s\S]*?)<\/article>/gi;
  let articleMatch;

  while ((articleMatch = articlePattern.exec(html)) !== null) {
    const article = articleMatch[1];
    const linkMatch = article.match(/href=["'](https?:\/\/[^"']+\/movie\/([^"'/]+)\/)["']/i);
    const titleMatch = article.match(/alt=["']([^"']+)["']/i);
    if (!linkMatch || !titleMatch || seen.has(linkMatch[1])) continue;

    const title = decodeHtml(titleMatch[1]).trim();
    const yearMatch = title.match(/\((\d{4})\)/);
    seen.add(linkMatch[1]);
    results.push({
      url: linkMatch[1],
      slug: linkMatch[2],
      title,
      year: yearMatch ? Number(yearMatch[1]) : null
    });
  }
  return results;
}

function selectMatchingResult(results, title, year) {
  const expectedTitle = normalizeTitle(title);
  return results
    .map(result => {
      const candidateTitle = normalizeTitle(titleBeforeYear(result.title));
      const titleMatches = candidateTitle === expectedTitle;
      const yearMatches = !year || !result.year || Math.abs(result.year - year) <= 1;
      return {
        ...result,
        score: (titleMatches ? 100 : 0) + (yearMatches ? 20 : 0) - Math.abs(candidateTitle.length - expectedTitle.length)
      };
    })
    .filter(result => normalizeTitle(titleBeforeYear(result.title)) === expectedTitle)
    .filter(result => !year || !result.year || Math.abs(result.year - year) <= 1)
    .sort((a, b) => b.score - a.score)[0] || null;
}

async function searchMovie(title, year) {
  const html = await fetchText(`${BASE_URL}/?s=${encodeURIComponent(title)}`);
  const results = parseSearchResults(html);
  const match = selectMatchingResult(results, title, year);
  console.log(`[HDMovie2] Search candidates=${results.length}; matched=${Boolean(match)}`);
  return match;
}

function extractEmbedUrl(value) {
  const cleaned = decodeHtml(value).replace(/\\\//g, '/');
  const iframe = cleaned.match(/src=["']([^"']+)["']/i);
  const rawUrl = iframe ? iframe[1] : cleaned.trim();
  if (!rawUrl) return null;
  try {
    return new URL(rawUrl, BASE_URL).href;
  } catch {
    return null;
  }
}

const DEC_API = 'https://enc-dec.app/api/dec-abyss';
const DEC_HEADERS = {
  'User-Agent': USER_AGENT,
  Accept: 'application/json',
  'Content-Type': 'application/json',
  Origin: 'https://enc-dec.app',
  Referer: 'https://enc-dec.app/'
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function qualityFromLabel(label) {
  const value = String(label || '').trim();
  return /^\d{3,4}p$/i.test(value) ? value.toLowerCase() : 'Auto';
}

function playerHeaders(playerUrl) {
  const origin = new URL(playerUrl).origin;
  // Stream CDN returns 404 when an Origin header is present; UA + Referer suffice.
  return { 'User-Agent': USER_AGENT, Referer: `${origin}/` };
}

// Decode an Abyss ("const datas = ...") payload via enc-dec; occasionally 5xx, so retry.
async function decodeAbyss(text, playerUrl) {
  const body = JSON.stringify({ text });
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(DEC_API, {
        method: 'POST',
        headers: DEC_HEADERS,
        body,
        signal: AbortSignal.timeout(10000)
      });
      if (res.ok) {
        const data = await res.json();
        const sources = data && data.result && data.result.sources;
        if (Array.isArray(sources) && sources.length) {
          return sources
            .filter((source) => source && source.url && source.status !== false)
            .map((source) => ({
              url: source.url,
              quality: qualityFromLabel(source.type),
              type: /\.m3u8(\?|$)/i.test(source.url) ? 'hls' : 'mp4',
              headers: playerHeaders(playerUrl)
            }));
        }
      }
    } catch {
      // transient — retry below
    }
    await sleep(300 * (attempt + 1));
  }
  return [];
}

async function resolvePlayer(playerUrl) {
  const html = await fetchText(playerUrl, { headers: { Referer: `${BASE_URL}/` } });

  const datas = html.match(/const\s+datas\s*=\s*["']([^"']+)["']/);
  if (datas) {
    const streams = await decodeAbyss(datas[1], playerUrl);
    if (streams.length) return streams;
  }

  const streamUrl = html.match(/data-stream-url=["']([^"']+)["']/i);
  if (streamUrl && /^https?:\/\//i.test(decodeHtml(streamUrl[1]))) {
    const origin = new URL(playerUrl).origin;
    return [{
      url: new URL(decodeHtml(streamUrl[1]), origin).href,
      quality: 'Auto',
      type: 'hls',
      headers: playerHeaders(playerUrl)
    }];
  }

  const sniff = html.match(/sniff\s*\(\s*["'][^"']+["']\s*,\s*["'](\d+)["']\s*,\s*["']([a-f0-9]+)["']/i);
  if (sniff) {
    const origin = new URL(playerUrl).origin;
    return [{
      url: `${origin}/m3u8/${sniff[1]}/${sniff[2]}/master.m3u8?s=1&cache=1`,
      quality: 'Auto',
      type: 'hls',
      headers: playerHeaders(playerUrl)
    }];
  }

  return [];
}

function parseEmbeds(html) {
  const urls = [];
  const seen = new Set();
  const pattern = /data-(?:source|first)-embed='([^']*)'/gi;
  let match;
  while ((match = pattern.exec(html)) !== null) {
    const url = extractEmbedUrl(match[1]);
    if (url && !seen.has(url)) {
      seen.add(url);
      urls.push(url);
    }
  }
  return urls;
}

async function extractHdmovie2Streams(tmdbId, mediaType = 'movie') {
  // HDMovie2 publishes TV seasons as complete videos rather than episode files.
  // Returning those for an episode request would play the wrong media.
  if (mediaType !== 'movie') {
    console.log('[HDMovie2] Series extraction is unsupported because pages are season-complete videos');
    return [];
  }

  try {
    const details = await getDetails('movie', tmdbId);
    const title = details?.title || details?.name;
    const releaseDate = details?.release_date || '';
    const year = /^\d{4}/.test(releaseDate) ? Number(releaseDate.slice(0, 4)) : null;
    if (!title) return [];

    const result = await searchMovie(title, year);
    if (!result) return [];

    const pageHtml = await fetchText(result.url, { headers: { Referer: `${BASE_URL}/` } });
    const embeds = parseEmbeds(pageHtml).slice(0, MAX_SERVERS);
    if (!embeds.length) {
      console.log('[HDMovie2] No player embeds found on page');
      return [];
    }

    const settled = await Promise.allSettled(
      embeds.map((url) => Promise.race([
        resolvePlayer(url),
        new Promise((resolve) => setTimeout(() => resolve([]), EMBED_TIMEOUT_MS))
      ]))
    );
    const streams = [];
    for (const entry of settled) {
      if (entry.status === 'fulfilled' && Array.isArray(entry.value)) {
        streams.push(...entry.value);
      }
    }

    const seen = new Set();
    const unique = streams.filter((stream) => {
      if (!stream.url || seen.has(stream.url)) return false;
      seen.add(stream.url);
      return true;
    });

    console.log(`[HDMovie2] embeds=${embeds.length} streams=${unique.length}`);
    return unique.map((stream, index) => ({
      name: 'HDMovie2',
      title: `HDMovie2 - Server ${index + 1}`,
      url: stream.url,
      quality: stream.quality,
      type: stream.type,
      headers: stream.headers
    }));
  } catch (error) {
    console.error(`[HDMovie2] Extraction failed: ${error.message}`);
    return [];
  }
}

const baseGetHdmovie2Streams = adaptProvider({
  id: 'hdmovie2',
  label: 'HDMovie2',
  extractor: extractHdmovie2Streams,
  timeoutMs: 75000,
  headers: {
    userAgent: USER_AGENT,
    origin: BASE_URL,
    referer: `${BASE_URL}/`
  }
});

// The stream CDN answers 404 when an Origin header is present; adaptProvider
// always derives one, so strip it and keep only User-Agent + Referer.
async function getHdmovie2Streams(...args) {
  const streams = await baseGetHdmovie2Streams(...args);
  return streams.map((stream) => {
    if (!stream.headers || !stream.headers.Origin) return stream;
    const headers = { ...stream.headers };
    delete headers.Origin;
    return { ...stream, headers };
  });
}

module.exports = { getHdmovie2Streams };
