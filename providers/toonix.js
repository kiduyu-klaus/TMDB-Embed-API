const diagnostics = require('../utils/providerTrace').createProviderTrace('Toonix', { redact: false });
const tracedFetch = diagnostics.fetch;
const { getTmdbApiKey } = require('../utils/tmdbKey');

function getStreams(tmdbId, mediaType, season, episode) {
    var args = [tmdbId, mediaType, season, episode];
    return diagnostics.run(function () { return getStreamsImpl.apply(null, args); }, args);
}

function getStreamsImpl(tmdbId, mediaType, season, episode) {
    var PROVIDER = "Toonix";
    var BASE_URL = "https://toonix.bond";
    var DEC_API = "https://enc-dec.app/api/dec-abyss";
    var REFERER = "https://player.abyssplayer.com/";
    var TMDB_API = "https://api.themoviedb.org/3";
    var ANILIST_API = "https://graphql.anilist.co";
    var KITSU_API = "https://kitsu.io/api/edge";
    var TMDB_KEY = (typeof TMDB_API_KEY !== "undefined" && TMDB_API_KEY) || getTmdbApiKey();
    var USER_AGENT = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36";
    var IS_TV = typeof setTimeout === "undefined" && typeof TextEncoder === "undefined" && typeof crypto === "undefined";
    var IS_SMART = String(fetch).indexOf("__nuvioNativeFetch") !== -1;
    var BLOCKING = IS_TV && !IS_SMART;
    var HEADERS = {
        "User-Agent": USER_AGENT,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9"
    };
    var QUALITY_RANK = { "2160p": 5, "1080p": 4, "720p": 3, "480p": 2, "360p": 1, "Auto": 0 };

    mediaType = String(mediaType || "").toLowerCase().trim();
    if (mediaType === "series" || mediaType === "show" || mediaType === "other") mediaType = "tv";

    function runAll(list, fn) {
        var results = new Array(list.length);
        var next = 0;
        var workers = [];
        var width = BLOCKING ? 1 : IS_SMART ? 4 : list.length;

        function worker() {
            var i = next;
            if (i >= list.length) return Promise.resolve();
            next += 1;
            return Promise.resolve()
                .then(function () { return fn(list[i]); })
                .then(function (r) { results[i] = r; }, function () { results[i] = null; })
                .then(worker);
        }

        while (workers.length < width && workers.length < list.length) workers.push(worker());
        return Promise.all(workers).then(function () { return results; });
    }

    function buildQuery() {
        var anime = /^(kitsu|anilist):(\d+)(?::(\d+))?$/i.exec(String(tmdbId).trim());
        if (anime) {
            var number = Number(anime[3] || episode || 1);
            if (!(number >= 1)) return null;
            return { type: "tv", source: anime[1].toLowerCase(), id: anime[2], season: null, part: null, offset: null, episode: number };
        }
        var isTv = mediaType === "tv";
        if (!/^\d+$/.test(String(tmdbId))) return null;
        if (!isTv && mediaType !== "movie") return null;
        if (isTv && (season == null || episode == null)) return null;
        return {
            type: mediaType,
            id: String(tmdbId),
            season: isTv ? parseInt(season, 10) : null,
            episode: isTv ? parseInt(episode, 10) : null
        };
    }

    function fetchJson(url, headers, body) {
        return Promise.resolve().then(function () {
            var options = { headers: headers || HEADERS };
            if (body) {
                options.method = "POST";
                options.body = body;
            }
            return tracedFetch(url, options);
        }).then(function (res) {
            return res.ok ? res.json() : null;
        }).then(null, function () {
            return null;
        });
    }

    function fetchText(url, headers) {
        return Promise.resolve().then(function () {
            return tracedFetch(url, { headers: headers || HEADERS });
        }).then(function (res) {
            return res && res.ok ? res.text() : "";
        }).then(null, function () {
            return "";
        });
    }

    function fetchTmdbInfo(id, type) {
        return fetchJson(TMDB_API + "/" + type + "/" + id + "?api_key=" + TMDB_KEY + "&append_to_response=alternative_titles", { "User-Agent": USER_AGENT, "Accept": "application/json" }).then(function (data) {
            if (!data) return null;
            var alternatives = data.alternative_titles || {};
            var others = (alternatives.results || alternatives.titles || []).filter(function (item) {
                return item && /^(US|GB|IN|JP)$/.test(item.iso_3166_1);
            }).map(function (item) {
                return item.title;
            });
            var titles = [data.name || data.title, data.original_name || data.original_title].concat(others).filter(function (title, index, list) {
                return title && list.indexOf(title) === index;
            });
            if (!titles.length) return null;
            return { titles: titles, year: parseInt(String(data.first_air_date || data.release_date || "").slice(0, 4), 10) || null };
        });
    }

    function fetchAnimeInfo(query) {
        function build(names, year, anilistId, isMovie, media) {
            var titles = names.filter(function (title, index) {
                return title && names.indexOf(title) === index;
            }).slice(0, 8);
            if (!titles.length) return null;
            return { name: titles[0], titles: titles, year: parseInt(year, 10) || null, anilistId: anilistId, isMovie: isMovie, media: media };
        }
        if (query.source === "anilist") {
            return fetchJson(ANILIST_API, { "Content-Type": "application/json", "Accept": "application/json", "User-Agent": USER_AGENT }, JSON.stringify({
                query: "query($id:Int){Media(id:$id,type:ANIME){id format episodes startDate{year} synonyms title{romaji english native} relations{edges{relationType node{id format}}}}}",
                variables: { id: parseInt(query.id, 10) }
            })).then(function (data) {
                var media = data && data.data && data.data.Media;
                if (!media) return null;
                var map = media.title || {};
                return build([map.english, map.romaji].concat(media.synonyms || [], [map.native]), media.startDate && media.startDate.year, String(media.id), media.format === "MOVIE", media);
            });
        }
        return fetchJson(KITSU_API + "/anime/" + query.id + "?include=mappings", { "Accept": "application/vnd.api+json", "User-Agent": USER_AGENT }).then(function (data) {
            var attributes = data && data.data && data.data.attributes;
            if (!attributes) return null;
            var map = attributes.titles || {};
            var mappings = (data.included || []).filter(function (item) {
                return item && item.attributes && item.attributes.externalSite === "anilist/anime" && /^\d+$/.test(String(item.attributes.externalId));
            });
            return build([map.en, map.en_us, attributes.canonicalTitle, map.en_jp, map.ja_jp].concat(attributes.abbreviatedTitles || []), String(attributes.startDate || "").slice(0, 4), mappings.length ? String(mappings[0].attributes.externalId) : null, String(attributes.subtype || "").toLowerCase() === "movie", null);
        });
    }

    function parseMarker(titles) {
        var mark = { season: null, part: null };
        var roman = { II: 2, III: 3, IV: 4, V: 5, VI: 6 };
        for (var i = 0; i < titles.length; i++) {
            var text = String(titles[i] || "");
            var season = /\b(\d+)(?:st|nd|rd|th)\s+season\b/i.exec(text) || /\bseason\s+(\d+)\b/i.exec(text);
            var numeral = /\s(II|III|IV|V|VI)(?=$|\s*:|\s+(?:Part|Cour)\b)/.exec(text);
            var part = /\b(?:part|cour)\s+(\d+)\b/i.exec(text) || /\b(\d+)(?:st|nd|rd|th)\s+(?:part|cour)\b/i.exec(text);
            if (!mark.season && season) mark.season = parseInt(season[1], 10);
            if (!mark.season && numeral) mark.season = roman[numeral[1]];
            if (!mark.part && part) mark.part = parseInt(part[1], 10);
        }
        return mark;
    }

    function titlesOf(media) {
        var map = media.title || {};
        return [map.english, map.romaji].concat(media.synonyms || []);
    }

    function fetchMedia(id) {
        return fetchJson(ANILIST_API, { "Content-Type": "application/json", "Accept": "application/json", "User-Agent": USER_AGENT }, JSON.stringify({
            query: "query($id:Int){Media(id:$id,type:ANIME){id format episodes synonyms title{romaji english} relations{edges{relationType node{id format}}}}}",
            variables: { id: parseInt(id, 10) }
        })).then(function (data) {
            return (data && data.data && data.data.Media) || null;
        });
    }

    function prequelOf(media) {
        var edges = (media.relations && media.relations.edges) || [];
        var found = edges.filter(function (edge) {
            return edge && edge.relationType === "PREQUEL" && edge.node && /^(TV|TV_SHORT|ONA|MOVIE|OVA|SPECIAL)$/.test(edge.node.format);
        });
        var series = found.filter(function (edge) {
            return /^(TV|TV_SHORT|ONA)$/.test(edge.node.format);
        });
        return (series[0] || found[0] || { node: null }).node;
    }

    function countSeasons(chain) {
        var season = 0;
        var offset = 0;
        var previous = null;
        chain.forEach(function (media) {
            if (!/^(TV|TV_SHORT|ONA)$/.test(media.format)) return;
            var mark = parseMarker(titlesOf(media));
            var next = mark.season || (!previous ? 1 : mark.part > 1 ? season : season + 1);
            if (next !== season) offset = 0;
            else if (offset !== null) offset = previous.episodes ? offset + previous.episodes : null;
            season = next;
            previous = media;
        });
        return { season: season || 1, offset: offset };
    }

    function resolveSeason(media) {
        var mark = parseMarker(titlesOf(media));
        if (mark.season && !(mark.part > 1)) return Promise.resolve({ season: mark.season, part: mark.part, offset: 0 });
        var seen = {};
        function walk(current, chain) {
            seen[current.id] = true;
            var node = prequelOf(current);
            if (!node || seen[node.id]) {
                var result = countSeasons(chain);
                var offset = mark.part > 1 && result.offset === 0 ? null : result.offset;
                return Promise.resolve({ season: mark.season || result.season, part: mark.part, offset: offset });
            }
            if (chain.length >= 12) return Promise.resolve(null);
            return fetchMedia(node.id).then(function (previous) {
                return previous ? walk(previous, [previous].concat(chain)) : null;
            });
        }
        return walk(media, [media]);
    }

    function decodeEntities(text) {
        return String(text)
            .replace(/&#x([0-9a-f]+);/gi, function (all, code) { return String.fromCharCode(parseInt(code, 16)); })
            .replace(/&#(\d+);/g, function (all, code) { return String.fromCharCode(parseInt(code, 10)); })
            .replace(/&quot;/g, "\"")
            .replace(/&apos;/g, "'")
            .replace(/&amp;/g, "&");
    }

    function normalizeTitle(value) {
        return String(value || "")
            .toLowerCase()
            .replace(/&/g, " and ")
            .replace(/['\u2019`]/g, "")
            .replace(/[^a-z0-9]+/g, " ")
            .trim();
    }

    function scoreTitleMatch(candidate, expected) {
        var left = normalizeTitle(candidate);
        var right = normalizeTitle(expected);
        if (!left || !right) return 0;
        if (left.replace(/ /g, "") === right.replace(/ /g, "")) return 2;
        return left.indexOf(right + " ") === 0 ? 1 : 0;
    }

    function isYearMatch(post, expectedYear) {
        return !post || !expectedYear || Math.abs(post - expectedYear) <= 1;
    }

    function parseJson(text) {
        try {
            return JSON.parse(text);
        } catch (e) {
            return null;
        }
    }

    function parseFlight(html) {
        var chunk = /self\.__next_f\.push\(\[1,"([^"\\]*(?:\\[\s\S][^"\\]*)*)"\]\)/g;
        var parts = [];
        var match;
        while ((match = chunk.exec(html))) {
            var text = parseJson("\"" + match[1] + "\"");
            if (text !== null) parts.push(text);
        }
        return parts.join("");
    }

    function fetchPage(url) {
        return fetchText(url).then(function (html) {
            if (/just a moment|cf-browser-verification|challenge-platform|attention required/i.test(html)) return "";
            var title = /<title>([^<]*)<\/title>/.exec(html);
            return title && title[1].indexOf("Not found") === 0 ? "" : html;
        });
    }

    function arraysAfter(flight, key) {
        var found = [];
        var from = flight.indexOf(key);
        while (from >= 0) {
            var start = from + key.length - 1;
            var depth = 0;
            var quoted = false;
            var end = -1;
            for (var i = start; i < flight.length && end < 0; i++) {
                var c = flight.charAt(i);
                if (quoted) {
                    if (c === "\\") i++;
                    else if (c === "\"") quoted = false;
                } else if (c === "\"") {
                    quoted = true;
                } else if (c === "[") {
                    depth++;
                } else if (c === "]") {
                    depth--;
                    if (depth === 0) end = i + 1;
                }
            }
            var list = end < 0 ? null : parseJson(flight.slice(start, end).replace(/"\$undefined"/g, "null"));
            if (list) found = found.concat(list);
            from = flight.indexOf(key, list ? end : from + key.length);
        }
        return found.filter(function (item) {
            return item && typeof item === "object";
        });
    }

    function parseSearchResults(html) {
        var body = String(html).split(/<h3[^>]*>\s*More like this\s*<\/h3>/i)[0];
        var anchor = /<a\s[^>]*?href="(\/(?:show|title)\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
        var cards = [];
        var match;
        while ((match = anchor.exec(body))) {
            var heading = /<h3[^>]*>([\s\S]*?)<\/h3>/.exec(match[2]);
            var alt = /<img\s[^>]*?alt="([^"]+)"/.exec(match[2]);
            var title = (heading && heading[1].replace(/<[^>]*>/g, "").trim()) || (alt && alt[1]);
            var year = /<span[^>]*>\s*((?:19|20)\d\d)\s*<\/span>/.exec(match[2]);
            if (title) cards.push({ href: match[1], names: [decodeEntities(title)], year: year ? parseInt(year[1], 10) : null });
        }
        return cards;
    }

    function parseCards(flight) {
        return arraysAfter(flight, "\"cards\":[").filter(function (card) {
            return typeof card.href === "string" && /^\/(show|title)\//.test(card.href) && card.title;
        }).map(function (card) {
            return { href: card.href, names: [card.title].concat(card.aka || []), year: parseInt(card.year, 10) || null };
        });
    }

    function pickCard(cards, info, type) {
        var prefix = type === "movie" ? "/title/" : "/show/";
        var best = null;
        var bestScore = 0;
        cards.forEach(function (card) {
            if (card.href.indexOf(prefix) !== 0) return;
            var match = 0;
            card.names.forEach(function (name) {
                info.titles.forEach(function (title) {
                    match = Math.max(match, scoreTitleMatch(name, title));
                });
            });
            if (!match || (match === 1 && !(card.year && info.year))) return;
            var dated = isYearMatch(card.year, info.year);
            if (!dated && (type === "movie" || match === 1)) return;
            var score = match * 2 + (dated ? 1 : 0);
            if (score > bestScore) {
                best = card;
                bestScore = score;
            }
        });
        return best;
    }

    function searchSite(info, type) {
        var titles = info.titles.filter(function (title) {
            return normalizeTitle(title);
        }).slice(0, 3);
        var empty = true;

        function search(title) {
            return fetchPage(BASE_URL + "/search?q=" + encodeURIComponent(title)).then(function (html) {
                var cards = parseSearchResults(html);
                if (cards.length) empty = false;
                return pickCard(cards, info, type);
            });
        }

        function attempt(i) {
            if (i >= titles.length) return Promise.resolve(null);
            return search(titles[i]).then(function (card) {
                return card || attempt(i + 1);
            });
        }

        var found = BLOCKING
            ? attempt(0)
            : search(titles[0]).then(function (card) {
                if (card) return card;
                return runAll(titles.slice(1), search).then(function (cards) {
                    return cards.filter(Boolean)[0] || null;
                });
            });

        return found.then(function (card) {
            if (card || !empty) return card;
            return fetchPage(BASE_URL + "/search").then(function (html) {
                return pickCard(parseCards(parseFlight(html)), info, type);
            });
        });
    }

    function toAbsoluteUrl(url, base) {
        if (/^https?:\/\//i.test(url)) return url;
        if (url.indexOf("//") === 0) return "https:" + url;
        if (url.charAt(0) === "/") return BASE_URL + url;
        return base.split("?")[0].replace(/[^\/]*$/, "") + url;
    }

    function qualityOf(height) {
        var h = parseInt(height, 10);
        if (h >= 2160) return "2160p";
        if (h >= 1080) return "1080p";
        if (h >= 720) return "720p";
        if (h >= 480) return "480p";
        return h >= 360 ? "360p" : "Auto";
    }

    function makeRow(name, url, quality, referer, isHls) {
        var parts = [PROVIDER, name];
        if (quality !== "Auto") parts.push(quality);
        return { label: parts.join(" \u2022 "), url: url, quality: quality, referer: referer, isHls: isHls };
    }

    function resolveHls(name, url) {
        var referer = BASE_URL + "/";
        return fetchText(url, { "User-Agent": USER_AGENT, "Referer": referer }).then(function (text) {
            if (text.indexOf("#EXTM3U") !== 0) return [];
            if (text.indexOf("#EXT-X-STREAM-INF") === -1) return [makeRow(name, url, "Auto", referer, true)];
            var rows = [];
            var height = null;
            text.split("\n").forEach(function (raw) {
                var line = raw.trim();
                if (line.indexOf("#EXT-X-STREAM-INF") === 0) {
                    var size = /RESOLUTION=\d+x(\d+)/.exec(line);
                    height = size ? size[1] : null;
                } else if (line && line.charAt(0) !== "#") {
                    rows.push(makeRow(name, toAbsoluteUrl(line, url), qualityOf(height), referer, true));
                    height = null;
                }
            });
            return rows;
        });
    }

    function resolveHydrax(name, url) {
        return fetchJson(url).then(function (data) {
            return ((data && data.qualities) || []).filter(function (item) {
                return item && item.src;
            }).map(function (item) {
                return makeRow(name, toAbsoluteUrl(item.src, url), qualityOf(item.label), BASE_URL + "/", false);
            });
        });
    }

    function resolveAbyss(name, url) {
        return fetchPage(url).then(function (html) {
            var payload = /const\s+datas\s*=\s*"([^"]+)"/.exec(html);
            if (!payload) return [];
            return fetchJson(DEC_API, {
                "User-Agent": USER_AGENT,
                "Accept": "application/json",
                "Content-Type": "application/json",
                "Origin": "https://enc-dec.app",
                "Referer": "https://enc-dec.app/"
            }, "{\"text\":\"" + payload[1] + "\"}").then(function (data) {
                var sources = data && Number(data.status) === 200 && data.result && data.result.sources;
                return (sources || []).filter(function (item) {
                    return item && item.url && item.status !== false;
                }).map(function (item) {
                    return makeRow(name, item.url, qualityOf(item.type), REFERER, false);
                });
            });
        });
    }

    function buildJobs(flight, pageUrl) {
        var jobs = [];
        arraysAfter(flight, "\"servers\":[").forEach(function (server, index) {
            var name = server.key === "ra" ? "Ani" : server.key === "ad-hx" ? "Sora" : "Server " + (index + 1);
            var versions = (server.versions || []).filter(function (version) {
                return version;
            });
            if (server.embed || server.direct) {
                var src = (versions[0] && versions[0].src) || server.src;
                if (!src) return;
                var hydrax = server.direct || src.indexOf("/api/hydrax/") !== -1;
                jobs.push({ run: hydrax ? resolveHydrax : resolveAbyss, name: name, url: toAbsoluteUrl(src, pageUrl) });
                return;
            }
            (versions.length ? versions : [{ src: server.src }]).forEach(function (version) {
                if (!version.src) return;
                var tag = versions.length > 1 && version.label ? " \u2022 " + version.label : "";
                jobs.push({ run: resolveHls, name: name + tag, url: toAbsoluteUrl(version.src, pageUrl) });
            });
        });
        var legacy = /"legacySrc":"([^"]+)"/.exec(flight);
        if (legacy) {
            var url = toAbsoluteUrl(legacy[1], pageUrl);
            if (url.indexOf("archive.org") !== -1 || /\.mp4$/.test(url)) {
                jobs.push({ run: function () { return [makeRow("Legacy", url, "Auto", BASE_URL + "/", false)]; }, name: "Legacy", url: url });
            } else {
                jobs.push({ run: resolveHls, name: "Legacy", url: url });
            }
        }
        return jobs;
    }

    function resolveJobs(jobs) {
        function run(list) {
            return runAll(list, function (job) {
                return job.run(job.name, job.url);
            }).then(function (results) {
                return results.reduce(function (all, rows) {
                    return all.concat(rows || []);
                }, []);
            });
        }

        return run(jobs.filter(function (job) {
            return job.run !== resolveAbyss;
        })).then(function (rows) {
            if (rows.length) return rows;
            return run(jobs.filter(function (job) {
                return job.run === resolveAbyss;
            }));
        });
    }

    function buildSortTag(position) {
        var bits = position.toString(2);
        while (bits.length < 20) bits = "0" + bits;
        return bits.split("").map(function (bit) {
            return bit === "1" ? "\uFEFF" : "\u200B";
        }).join("");
    }

    function rank(rows) {
        var seen = {};
        return rows.filter(function (row) {
            if (!/^https?:\/\//i.test(row.url) || seen[row.url]) return false;
            seen[row.url] = true;
            return true;
        }).map(function (row, index) {
            return { row: row, index: index };
        }).sort(function (a, b) {
            return QUALITY_RANK[b.row.quality] - QUALITY_RANK[a.row.quality] || a.index - b.index;
        }).map(function (entry, position) {
            return toStream(entry.row, position);
        });
    }

    function findPage(query, info) {
        var target = info;
        var number = query.episode;
        var lookup = Promise.resolve(query.season);
        if (query.source) {
            target = {
                titles: info.titles.map(function (title) {
                    return title.replace(/\b(\d+(st|nd|rd|th)\s+season|season\s+\d+|(part|cour)\s+\d+|final season)\b/gi, " ").replace(/\s(II|III|IV|V|VI)(?=\s*$|\s*:)/, "").replace(/\s+/g, " ").trim();
                }),
                year: null
            };
            if (query.type === "tv") {
                var media = info.media ? Promise.resolve(info.media) : info.anilistId ? fetchMedia(info.anilistId) : Promise.resolve(null);
                lookup = media.then(function (found) {
                    if (found) return resolveSeason(found);
                    var mark = parseMarker(info.titles);
                    return { season: mark.season || 1, part: mark.part, offset: mark.part > 1 ? null : 0 };
                }).then(function (result) {
                    if (!result || (result.part > 1 && result.offset === null)) return null;
                    number = query.episode + (result.offset || 0);
                    return result.season;
                });
            }
        }
        return lookup.then(function (resolved) {
            if (query.type === "tv" && resolved == null) return null;
            return searchSite(target, query.type).then(function (card) {
                if (!card) return null;
                if (query.type === "movie") return BASE_URL + card.href.replace("/title/", "/watch/");
                return BASE_URL + card.href.replace(/\/+$/, "") + "/" + resolved + "/" + number;
            });
        });
    }

    function toStream(row, position) {
        var label = (IS_SMART || (IS_TV && mediaType === "tv") ? "" : buildSortTag(position)) + row.label;
        var stream = {
            name: label,
            title: label,
            url: row.url,
            quality: row.quality,
            headers: { "User-Agent": USER_AGENT, "Referer": row.referer }
        };
        stream.type = row.isHls ? "hls" : "mp4";
        return stream;
    }

    try {
        var query = buildQuery();
        if (!query) {
            diagnostics.log('request.rejected', { tmdbId: tmdbId, mediaType: mediaType, season: season, episode: episode });
            return Promise.resolve([]);
        }

        var lookup = function () {
            return query.source
                ? fetchAnimeInfo(query).then(function (info) {
                    if (info && info.isMovie) {
                        query.type = "movie";
                        query.episode = 1;
                        mediaType = "movie";
                    } else {
                        mediaType = "tv";
                    }
                    return info;
                })
                : fetchTmdbInfo(query.id, query.type);
        };

        return lookup().then(function (info) {
            if (!info) {
                diagnostics.log('abort.no_info', { tmdbId: tmdbId, type: query.type });
                return [];
            }
            diagnostics.log('info.resolved', { tmdbId: tmdbId, type: query.type, titles: info.titles, year: info.year });
            return findPage(query, info).then(function (pageUrl) {
                if (!pageUrl) {
                    diagnostics.log('abort.no_page', { tmdbId: tmdbId, titles: info.titles });
                    return [];
                }
                diagnostics.log('page.resolved', { pageUrl: pageUrl });
                return fetchPage(pageUrl).then(function (html) {
                    if (!html) {
                        diagnostics.log('abort.empty_page', { pageUrl: pageUrl });
                        return [];
                    }
                    var jobs = buildJobs(parseFlight(html), pageUrl);
                    diagnostics.log('jobs.built', { pageUrl: pageUrl, count: jobs.length, jobs: jobs.map(function (job) { return { name: job.name, url: job.url }; }) });
                    return resolveJobs(jobs);
                }).then(rank).then(function (streams) {
                    diagnostics.log('streams.resolved', {
                        pageUrl: pageUrl,
                        count: streams.length,
                        streams: streams.map(function (stream) {
                            return { name: String(stream.name).replace(/[\u200b\ufeff]/g, ''), quality: stream.quality, type: stream.type || 'mp4', url: stream.url };
                        })
                    });
                    return streams;
                });
            });
        }).then(null, function (error) {
            diagnostics.log('flow.failed', { tmdbId: tmdbId, error: error && error.message });
            return [];
        });
    } catch (e) {
        diagnostics.log('extract.error', { tmdbId: tmdbId, mediaType: mediaType, season: season, episode: episode, error: e.message });
        return Promise.resolve([]);
    }
}

module.exports = { getStreams: getStreams };