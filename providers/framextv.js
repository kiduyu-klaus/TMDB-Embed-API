/* FrameXTV provider aggregating streams from all active FrameXTV upstream providers. */
(function () {
  'use strict';

  const diagnostics = require('../utils/providerTrace').createProviderTrace('FrameXTV');


  const { config } = require('../utils/config');

  const proxy = require('../utils/providerProxy').createProviderProxy({

    provider: 'FrameXTV',

    config,

    settingKey: 'framextvProxyEnabled',

    tracedFetch: diagnostics.fetch,

    bypassOrigins: ['https://api.themoviedb.org']

  });

  const fetch = proxy.fetch;
  const API = 'https://edge2.framextv.app';
  const SITE_ORIGIN = 'https://framextv.pro';
  const API_HEADERS = {
    Accept: 'application/json',
    Origin: SITE_ORIGIN,
    Referer: SITE_ORIGIN + '/'
  };
  const TARGET_PROVIDERS = [
    'vega', 'light', 'cobalt', 'zenith', 'polaris'
  ];
  const PROVIDER_CONCURRENCY = 4;
  const EXPAND_CONCURRENCY = 6;
  const REQUEST_TIMEOUT_MS = 25000;

  function fetchWithin(url, options, milliseconds) {
    const work = Promise.resolve().then(function () { return fetch(url, options); });
    if (typeof setTimeout !== 'function' || typeof clearTimeout !== 'function') return work;
    return new Promise(function (resolve, reject) {
      const timer = setTimeout(function () { reject(new Error('Request timeout')); }, milliseconds);
      work.then(function (value) { clearTimeout(timer); resolve(value); }, function (error) { clearTimeout(timer); reject(error); });
    });
  }

  function mapLimit(items, limit, iteratee) {
    const results = new Array(items.length);
    let next = 0;
    function worker() {
      if (next >= items.length) return Promise.resolve();
      const index = next++;
      return Promise.resolve().then(function () { return iteratee(items[index], index); })
        .then(function (value) { results[index] = value; return worker(); },
          function () { results[index] = undefined; return worker(); });
    }
    const workers = [];
    const count = Math.min(limit, items.length);
    for (let i = 0; i < count; i++) workers.push(worker());
    return Promise.all(workers).then(function () { return results; });
  }

  function httpUrl(value) {
    if (typeof value !== 'string') return '';
    value = value.trim();
    if (/^\/\//.test(value)) value = 'https:' + value;
    if (/^\/api\//.test(value)) return API + value;
    return /^https?:\/\//i.test(value) ? value : '';
  }

  function isPlaceholderUrl(url) {
    // Requests without a browser Origin/Referer are answered with this
    // placeholder clip instead of real streams; never expose it to clients.
    try {
      const pathname = new URL(url).pathname;
      return /(?:^|\/)bumper\.m3u8$/i.test(pathname);
    } catch (_) {
      return false;
    }
  }

  function headers(value) {
    const result = {};
    if (!value || typeof value !== 'object' || Array.isArray(value)) return result;
    Object.keys(value).forEach(function (key) {
      if (typeof value[key] === 'string') result[key] = value[key];
    });
    return result;
  }

  function subtitles(value) {
    const seen = {};
    return (Array.isArray(value) ? value : []).map(function (item) {
      if (!item || typeof item !== 'object') return null;
      const url = httpUrl(item.url);
      if (!url || isPlaceholderUrl(url) || seen[url]) return null;
      seen[url] = true;
      const language = item.language || item.lang || '';
      const lang = item.lang || item.language || '';
      return {
        id: item.id || url,
        url: url,
        label: item.label || item.name || language || lang || 'Unknown',
        lang: lang,
        language: language || lang,
        format: item.format,
        source: item.source,
        isDefault: item.isDefault === true,
        headers: headers(item.headers)
      };
    }).filter(function (item) { return item !== null; });
  }

  function normalize(payload, providerName, providerId) {
    if (!payload || payload.success === false || !Array.isArray(payload.sources)) return [];
    const label = providerName || payload.provider || providerId || 'Auto';
    const payloadSubtitles = Array.isArray(payload.subtitles) ? payload.subtitles : [];
    const seen = {};
    return payload.sources.map(function (source) {
      if (!source || typeof source !== 'object') return null;
      const url = httpUrl(source.url);
      const type = String(source.type || '').toLowerCase();
      // A web player cannot be played as a media stream by Nuvio.
      if (!url || isPlaceholderUrl(url) || type === 'iframe' || type === 'embed' || seen[url]) return null;
      seen[url] = true;
      const server = source.server || payload.provider || label || 'Auto';
      let quality = typeof source.quality === 'string' && source.quality.trim()
        ? source.quality : 'Auto';
      // Some API fields are server tags (dcloud/tcloud), not resolutions.
      const sourceTag = /(?:\d+p|\b4k\b|\bauto\b)/i.test(quality) ? '' : quality;
      if (sourceTag) quality = 'Unknown';
      const audio = (Array.isArray(source.audioTracks) ? source.audioTracks : []).map(function (track) {
        return track && (track.label || track.language);
      }).filter(Boolean).join(', ');
      const requestHeaders = headers(payload.headers);
      const sourceHeaders = headers(source.headers);
      Object.keys(sourceHeaders).forEach(function (key) { requestHeaders[key] = sourceHeaders[key]; });
      return {
        name: 'FrameXTV | ' + label,
        title: 'FrameXTV | ' + server + (sourceTag ? ' (' + sourceTag + ')' : '') +
          ' | ' + quality + (audio ? ' | ' + audio : ''),
        quality: quality,
        _audio: audio,
        _provider: providerId || payload.provider || label,
        url: url,
        headers: requestHeaders,
        subtitles: subtitles(payloadSubtitles
          .concat(Array.isArray(source.subtitles) ? source.subtitles : [])),
        _type: source.type
      };
    }).filter(function (item) { return item !== null; });
  }

  function resolveUrl(value, base) {
    if (typeof value !== 'string' || !value.trim()) return '';
    value = value.trim();
    // Resolve before invoking URL: Nuvio runtimes provide a limited URL shim.
    if (/^\/\//.test(value)) value = 'https:' + value;
    else if (!/^https?:\/\//i.test(value)) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return '';
      let parent = String(base || API + '/').split('#')[0];
      const origin = parent.match(/^https?:\/\/[^/?#]+/i);
      if (!origin) return '';
      if (value.charAt(0) === '?') value = parent.split('?')[0] + value;
      else if (value.charAt(0) === '#') value = parent + value;
      else if (value.charAt(0) === '/') value = origin[0] + value;
      else {
        parent = parent.split('?')[0];
        if (parent === origin[0]) parent += '/';
        value = parent.replace(/\/[^/]*$/, '/') + value;
      }
    }
    const parts = value.match(/^(https?:\/\/[^/?#]+)([^?#]*)([\s\S]*)$/i);
    if (!parts) return '';
    const path = parts[2] || '/', resolved = [];
    path.split('/').forEach(function (segment) {
      if (segment === '..') { if (resolved.length > 1) resolved.pop(); }
      else if (segment !== '.') resolved.push(segment);
    });
    const tail = /\/(?:\.|\.\.)$/.test(path) ? '/' : '';
    let finalPath = resolved.join('/') || '/';
    if (tail && finalPath.charAt(finalPath.length - 1) !== '/') finalPath += tail;
    value = parts[1] + finalPath + parts[3];
    try {
      const url = new URL(value);
      return /^https?:$/.test(url.protocol) ? url.href : '';
    } catch (_) { return ''; }
  }

  function attributes(line) {
    const result = {};
    const regex = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/g;
    let match;
    while ((match = regex.exec(line))) result[match[1]] = match[2].replace(/^"|"$/g, '');
    return result;
  }

  function qualityLabel(attrs) {
    const resolution = String(attrs.RESOLUTION || '').match(/^(\d+)x(\d+)$/);
    if (!resolution) return '';
    const width = Number(resolution[1]);
    const height = Number(resolution[2]);
    // Cinematic streams are cropped: 1920x800 is still the 1080p tier.
    const tier = width >= 3840 ? 2160 : width >= 2560 ? 1440 : width >= 1920 ? 1080
      : width >= 1280 ? 720 : width >= 854 ? 480 : width >= 640 ? 360 : height;
    return (tier === 2160 ? '4K' : tier + 'p') +
      (attrs['VIDEO-RANGE'] && attrs['VIDEO-RANGE'] !== 'SDR' ? ' ' + attrs['VIDEO-RANGE'] : '');
  }

  function parseMaster(text, base) {
    if (!/^\s*#EXTM3U/.test(text)) return null;
    const lines = text.split(/\r?\n/);
    const variants = [];
    const audioGroups = {}, subtitleGroups = {};
    let pending = null;
    lines.forEach(function (line) {
      line = line.trim();
      if (line.indexOf('#EXT-X-MEDIA:') === 0) {
        const media = attributes(line);
        if (media.TYPE === 'AUDIO' && media.URI) audioGroups[media['GROUP-ID']] = true;
        if (media.TYPE === 'SUBTITLES' && media.URI) subtitleGroups[media['GROUP-ID']] = true;
      }
      if (line.indexOf('#EXT-X-STREAM-INF:') === 0) pending = attributes(line);
      else if (pending && line && line.charAt(0) !== '#') {
        const url = resolveUrl(line, base);
        if (url) variants.push({ url: url, quality: qualityLabel(pending),
          bandwidth: Number(pending.BANDWIDTH || 0), audioGroup: pending.AUDIO || '', subtitleGroup: pending.SUBTITLES || '' });
        pending = null;
      }
    });
    return { variants: variants, audioGroups: audioGroups, subtitleGroups: subtitleGroups };
  }

  function copyStream(stream, url, quality, extra) {
    return { name: stream.name, title: stream.title.split(' | ').slice(0, 2).join(' | ') +
      ' | ' + quality + (stream._audio ? ' | ' + stream._audio : '') + (extra ? ' | ' + extra : ''),
      quality: quality, url: url, type: stream._type || stream.type || '',
      headers: stream.headers, subtitles: stream.subtitles, _provider: stream._provider };
  }

  function expandQualities(stream) {
    const original = copyStream(stream, stream.url, stream.quality, 'API source');
    const isHls = stream._type === 'hls' || /\.m3u8(?:[?#]|$)/i.test(stream.url);
    if (!isHls) {
      diagnostics.log('source.kept', {
        type: stream._type || 'unknown',
        quality: stream.quality,
        url: stream.url
      });
      return Promise.resolve([original]);
    }
    diagnostics.log('playlist.probe.start', { quality: stream.quality, url: stream.url });
    return Promise.resolve().then(function () {
      return fetchWithin(stream.url, { headers: stream.headers }, 10000);
    }).then(function (response) {
      diagnostics.log('playlist.response', {
        status: response.status,
        url: response.url || stream.url
      });
      if (!response.ok) { const error = new Error('Playlist HTTP ' + response.status); error.status = response.status; throw error; }
      return response.text().then(function (text) { return { text: text, base: response.url || stream.url }; });
    }).then(function (response) {
      const master = parseMaster(response.text, response.base);
      // Drop confirmed HTML error pages. Retain API URLs when a probe fails.
      if (!master) {
        const isErrorPage = /^\s*(?:<!doctype|<html|[[{])/i.test(response.text);
        diagnostics.log('playlist.invalid', {
          characters: response.text.length,
          isErrorPage: isErrorPage,
          action: isErrorPage ? 'drop source' : 'retain API source'
        });
        return isErrorPage ? [] : [original];
      }
      if (!master.variants.length) {
        diagnostics.log('playlist.empty', { action: 'retain API source' });
        return [original];
      }
      const qualities = [];
      master.variants.forEach(function (variant) {
        if (variant.quality && qualities.indexOf(variant.quality) < 0) qualities.push(variant.quality);
      });
      diagnostics.log('playlist.variants.parsed', {
        count: master.variants.length,
        qualities: qualities
      });
      const auto = copyStream(stream, stream.url, 'Auto', qualities.length ? qualities.join(' / ') : 'Adaptive');
      const seen = {};
      const output = [auto];
      master.variants.sort(function (a, b) { return b.bandwidth - a.bandwidth; }).forEach(function (variant) {
        // External audio/subtitle renditions need the parent master.
        if (master.audioGroups[variant.audioGroup] || master.subtitleGroups[variant.subtitleGroup]) return;
        if (seen[variant.url]) return;
        seen[variant.url] = true;
        const quality = variant.quality || (variant.bandwidth ?
          (variant.bandwidth / 1000000).toFixed(1) + ' Mbps' : 'Unknown');
        output.push(copyStream(stream, variant.url, quality,
          variant.bandwidth ? (variant.bandwidth / 1000000).toFixed(1) + ' Mbps' : ''));
      });
      diagnostics.log('playlist.expanded', { streams: output.length });
      return output;
    }).catch(function (error) {
      diagnostics.log('playlist.probe.failed', {
        url: stream.url,
        errorType: error.name,
        status: error.status
      });
      if (error.status === 404 || error.status === 410) return [];
      diagnostics.log('source.retained', { reason: 'playlist probe failed' });
      return [original];
    });
  }

  function getProviderList() {
    return Promise.resolve().then(function () {
      return fetchWithin(API + '/api/providers', { headers: API_HEADERS }, 15000);
    }).then(function (response) {
      if (!response.ok) {
        const error = new Error('Providers HTTP ' + response.status);
        error.status = response.status;
        throw error;
      }
      return response.json();
    }).then(function (payload) {
      const list = Array.isArray(payload)
        ? payload
        : (payload && Array.isArray(payload.providers) ? payload.providers : []);
      const byId = {};
      list.forEach(function (item) {
        if (!item) return;
        const id = typeof item === 'string' ? item : item.id;
        if (typeof id !== 'string') return;
        byId[id.toLowerCase()] = typeof item === 'string' ? { id: id } : item;
      });
      return TARGET_PROVIDERS.map(function (id) {
        const info = byId[id] || {};
        return {
          id: id,
          name: info.name || (id.charAt(0).toUpperCase() + id.slice(1))
        };
      });
    }).catch(function (error) {
      diagnostics.log('providers.list.failed', {
        errorType: error && error.name,
        status: error && error.status
      });
      return TARGET_PROVIDERS.map(function (id) {
        return { id: id, name: id.charAt(0).toUpperCase() + id.slice(1) };
      });
    });
  }

  function fetchProviderStreams(provider, query) {
    const url = API + '/api/stream?' + query + '&provider=' + encodeURIComponent(provider.id);
    return Promise.resolve().then(function () {
      return fetchWithin(url, { headers: API_HEADERS }, REQUEST_TIMEOUT_MS);
    }).then(function (response) {
      if (!response.ok) {
        const error = new Error('API HTTP ' + response.status);
        error.status = response.status;
        throw error;
      }
      return response.json();
    }).then(function (payload) {
      const sourceCount = payload && Array.isArray(payload.sources) ? payload.sources.length : 0;
      const subtitleCount = payload && Array.isArray(payload.subtitles) ? payload.subtitles.length : 0;
      const ok = !!payload && payload.success !== false;
      diagnostics.log('provider.parsed', {
        provider: provider.id,
        ok: ok,
        sources: sourceCount,
        subtitles: subtitleCount,
        code: payload && payload.code,
        error: payload && payload.error ? String(payload.error).slice(0, 160) : undefined
      });
      if (!ok) return { provider: provider, ok: false, streams: [], subtitles: [] };
      const payloadName = typeof payload.provider === 'string' && payload.provider
        ? payload.provider.charAt(0).toUpperCase() + payload.provider.slice(1) : '';
      const streams = normalize(payload, provider.name || payloadName || provider.id, provider.id);
      return {
        provider: provider,
        ok: streams.length > 0,
        streams: streams,
        subtitles: subtitles(payload.subtitles)
      };
    }).catch(function (error) {
      diagnostics.log('provider.failed', {
        provider: provider.id,
        errorType: error && error.name,
        code: error && error.code,
        status: error && error.status
      });
      return { provider: provider, ok: false, streams: [], subtitles: [] };
    });
  }

  function getStreams(tmdbId, mediaType, season, episode) {
    let type = String(mediaType || '').toLowerCase();
    if (type === 'series') type = 'tv';
    const id = String(tmdbId == null ? '' : tmdbId).replace(/^tmdb[:/]/i, '').trim();
    diagnostics.log('lookup.start', {
      tmdbId: id,
      mediaType: type,
      season: type === 'tv' ? season : undefined,
      episode: type === 'tv' ? episode : undefined
    });
    if (type !== 'movie' && type !== 'tv') {
      diagnostics.log('lookup.rejected', { reason: 'unsupported media type', mediaType: type });
      return Promise.resolve([]);
    }
    if (!/^[1-9]\d*$/.test(id)) {
      diagnostics.log('lookup.rejected', { reason: 'invalid TMDB ID', tmdbId: id });
      return Promise.resolve([]);
    }
    let query = 'type=' + encodeURIComponent(type) + '&id=' + encodeURIComponent(id);
    if (type === 'tv') {
      const s = String(season == null ? '' : season);
      const e = String(episode == null ? '' : episode);
      // Season 0 is valid for specials. Never silently request episode 1.
      if (!/^\d+$/.test(s) || !/^[1-9]\d*$/.test(e)) {
        diagnostics.log('lookup.rejected', {
          reason: 'invalid TV episode coordinates',
          season: s,
          episode: e
        });
        return Promise.resolve([]);
      }
      query += '&season=' + encodeURIComponent(s) + '&episode=' + encodeURIComponent(e);
    }
    diagnostics.log('source-list.request', { provider: TARGET_PROVIDERS.join(','), query: query });
    return getProviderList().then(function (providers) {
      diagnostics.log('providers.selected', { providers: providers.map(function (p) { return p.id; }) });
      return mapLimit(providers, PROVIDER_CONCURRENCY, function (provider) {
        return fetchProviderStreams(provider, query);
      });
    }).then(function (results) {
      const subtitleMap = new Map();
      function addSubtitle(item) {
        if (!item || !item.url || subtitleMap.has(item.url)) return;
        subtitleMap.set(item.url, item);
      }
      results.forEach(function (result) {
        if (!result) return;
        result.subtitles.forEach(addSubtitle);
        result.streams.forEach(function (stream) {
          (stream.subtitles || []).forEach(addSubtitle);
        });
      });
      const mergedSubtitles = Array.from(subtitleMap.values());
      const streamMap = new Map();
      results.forEach(function (result) {
        if (!result) return;
        result.streams.forEach(function (stream) {
          if (streamMap.has(stream.url)) return;
          // Every stream exposes the full subtitle set gathered from all providers.
          stream.subtitles = mergedSubtitles.slice();
          streamMap.set(stream.url, stream);
        });
      });
      const streams = Array.from(streamMap.values());
      diagnostics.log('aggregate.ready', {
        providersWithStreams: results
          .filter(function (result) { return result && result.streams.length > 0; })
          .map(function (result) { return result.provider.id; }),
        streams: streams.length,
        subtitles: mergedSubtitles.length
      });
      return mapLimit(streams, EXPAND_CONCURRENCY, expandQualities).then(function (groups) {
        const result = [];
        const seen = {};
        groups.forEach(function (group) {
          if (!Array.isArray(group)) return;
          group.forEach(function (stream) {
            if (!seen[stream.url]) { seen[stream.url] = true; result.push(stream); }
          });
        });
        diagnostics.log('lookup.complete', { streams: result.length });
        return result;
      });
    }).catch(function (error) {
      diagnostics.log('lookup.failed', {
        errorType: error && error.name,
        code: error && error.code
      });
      return [];
    });
  }

  module.exports = {

    getFramextvProxyStatus: proxy.getStatus,

    getStreams: function () {
      const args = Array.prototype.slice.call(arguments);
      return diagnostics.run(function () {
        return getStreams.apply(null, args);
      }, args);
    }
  };
}());
