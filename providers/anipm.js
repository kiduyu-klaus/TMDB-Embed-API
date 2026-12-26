'use strict';

const { getTmdbApiKey } = require('../utils/tmdbKey');

// Detailed request logging with complete, unredacted URLs (local debugging).
// Set PROVIDER_LOG_REDACT=1 to force redaction back on.
const diagnostics = require('../utils/providerTrace').createProviderTrace('AniPM', { redact: false });
const tracedFetch = diagnostics.fetch;

function getStreams(tmdbId, mediaType, season, episode) {
    var args = [tmdbId, mediaType, season, episode];
    return diagnostics.run(function () { return getStreamsImpl.apply(null, args); }, args);
}

function getStreamsImpl(tmdbId, mediaType, season, episode) {
    var BASE_URL = "https://anipm.pk";
    var API_BASE = "https://embed.settlar.io";
    var TMDB_API = "https://api.themoviedb.org/3";
    var ANILIST_API = "https://graphql.anilist.co";
    var KITSU_API = "https://kitsu.io/api/edge";
    var TMDB_KEY = getTmdbApiKey();
    var USER_AGENT = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36";
    // Node runtime: setTimeout/TextEncoder/crypto exist, so this is never the
    // nuvio TV shell or the native smart-fetch path.
    var IS_TV = false;
    var IS_SMART = false;
    var BLOCKING = false;
    var HEADERS = { "User-Agent": USER_AGENT, "Accept": "application/json", "Referer": BASE_URL + "/" };
    var STREAM_HEADERS = { "User-Agent": USER_AGENT, "Referer": API_BASE + "/" };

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
            return { type: "tv", source: anime[1].toLowerCase(), id: anime[2], season: 1, episode: number };
        }
        var isTv = mediaType === "tv";
        if (!/^\d+$/.test(String(tmdbId))) return null;
        if (!isTv && mediaType !== "movie") return null;
        if (isTv && (season == null || episode == null)) return null;
        var episodeNumber = isTv ? Number(episode) : 1;
        if (!(episodeNumber >= 1)) return null;
        return { type: mediaType, id: String(tmdbId), season: isTv ? parseInt(season, 10) : 0, episode: episodeNumber };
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

    function tokenize(value) {
        return String(value || "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    }

    function normalizeTitle(value) {
        return tokenize(value).join("");
    }

    function unique(list) {
        return list.filter(function (item, index) {
            return item && list.indexOf(item) === index;
        });
    }

    function flatten(lists) {
        var out = [];
        for (var i = 0; i < lists.length; i++) {
            for (var j = 0; j < (lists[i] || []).length; j++) out.push(lists[i][j]);
        }
        return out;
    }

    function ordinalOf(number) {
        return ["", "", "2nd", "3rd", "4th", "5th", "6th"][number] || null;
    }

    function buildInfo(names, date, anilistId, isMovie) {
        var titles = unique(names).slice(0, 8);
        if (!titles.length) return null;
        return {
            name: titles[0],
            titles: titles,
            primaryTitles: titles.slice(0, 3),
            year: parseInt(date, 10) || null,
            anilistId: anilistId,
            isMovie: isMovie
        };
    }

    function fetchAnimeInfo(query) {
        if (query.source === "anilist") {
            return fetchJson(ANILIST_API, { "Content-Type": "application/json", "Accept": "application/json" }, JSON.stringify({
                query: "query($id:Int){Media(id:$id,type:ANIME){id format startDate{year} synonyms title{romaji english native}}}",
                variables: { id: parseInt(query.id, 10) }
            })).then(function (data) {
                var media = data && data.data && data.data.Media;
                if (!media) return null;
                var names = media.title || {};
                return buildInfo(
                    [names.english, names.romaji].concat(media.synonyms || [], [names.native]),
                    media.startDate && media.startDate.year,
                    String(media.id),
                    String(media.format || "").toUpperCase() === "MOVIE"
                );
            });
        }
        return fetchJson(KITSU_API + "/anime/" + query.id + "?include=mappings", { "Accept": "application/vnd.api+json" }).then(function (data) {
            var attributes = data && data.data && data.data.attributes;
            if (!attributes) return null;
            var map = attributes.titles || {};
            var mappings = (data.included || []).filter(function (item) {
                return item && item.attributes && item.attributes.externalSite === "anilist/anime";
            });
            return buildInfo(
                [map.en, map.en_us, attributes.canonicalTitle, map.en_jp, map.ja_jp].concat(attributes.abbreviatedTitles || []),
                String(attributes.startDate || "").slice(0, 4),
                mappings.length ? String(mappings[0].attributes.externalId) : null,
                String(attributes.subtype || "").toLowerCase() === "movie"
            );
        });
    }

    function tmdbJson(path) {
        var separator = path.indexOf("?") !== -1 ? "&" : "?";
        return fetchJson(TMDB_API + path + separator + "api_key=" + TMDB_KEY, {
            "User-Agent": USER_AGENT,
            "Accept": "application/json",
            "Referer": "https://www.themoviedb.org/"
        });
    }

    function seasonDateOf(data, id, number) {
        var found = (data.seasons || []).filter(function (item) {
            return item.season_number === number;
        })[0];
        if (found && found.air_date) return Promise.resolve(found.air_date);
        return tmdbJson("/tv/" + id + "/season/" + number + (IS_TV ? "/episode/1" : "")).then(function (seasonData) {
            return seasonData && seasonData.air_date;
        });
    }

    function fetchTmdbInfo(query) {
        var isTv = query.type === "tv";
        return tmdbJson("/" + query.type + "/" + query.id + "?append_to_response=alternative_titles").then(function (data) {
            if (!data) return null;
            var alternatives = (data.alternative_titles && (data.alternative_titles.results || data.alternative_titles.titles)) || [];
            var alternativeTitles = alternatives.map(function (entry) {
                return entry.title;
            }).filter(Boolean).slice(0, 6);
            var primary = (isTv ? [data.name, data.original_name] : [data.title, data.original_title]).filter(Boolean);
            var titles = unique(primary.concat(alternativeTitles));
            var dated = isTv && query.season > 1 ? seasonDateOf(data, query.id, query.season) : Promise.resolve(null);
            return dated.then(function (seasonDate) {
                var date = seasonDate || (isTv ? data.first_air_date : data.release_date);
                return {
                    name: primary[0] || titles[0] || "",
                    primaryTitles: primary,
                    titles: titles,
                    year: parseInt(String(date || "").slice(0, 4), 10) || null
                };
            });
        });
    }

    function fetchInfo(query) {
        if (!query.source) return fetchTmdbInfo(query);
        return fetchAnimeInfo(query).then(function (info) {
            if (info && info.isMovie) {
                query.type = "movie";
                query.episode = 1;
            }
            return info;
        });
    }

    function searchAnime(text) {
        if (!text || text.length < 2) return Promise.resolve([]);
        return fetchJson(BASE_URL + "/api/anime/search?q=" + encodeURIComponent(text)).then(function (data) {
            if (!data) return null;
            return (data.items || []).filter(function (item) {
                return item && item.id != null;
            });
        });
    }

    function usableId(id, anilistId) {
        if (!(id >= 1000000)) return id;
        var parsed = parseInt(anilistId, 10);
        return isNaN(parsed) ? id : parsed;
    }

    function hasSeasonMarker(title, number) {
        if (number < 2) return false;
        var padded = " " + tokenize(title).join(" ") + " ";
        var ordinal = ordinalOf(number);
        var roman = ["", "", "ii", "iii", "iv", "v", "vi"][number];
        var forms = ["season " + number, String(number)];
        if (ordinal) forms.push(ordinal + " season");
        if (roman) forms.push(roman);
        return forms.some(function (form) {
            return padded.indexOf(" " + form + " ") !== -1;
        });
    }

    function scoreName(name, candidate, candidateTokens) {
        var expected = normalizeTitle(name);
        if (!expected) return 0;
        if (candidate === expected) return 100;
        if (candidate.indexOf(expected) === 0 || expected.indexOf(candidate) === 0) return 60;
        var tokens = tokenize(name);
        var shared = tokens.filter(function (token) {
            return candidateTokens.indexOf(token) !== -1;
        }).length;
        return Math.round((shared / Math.max(tokens.length, candidateTokens.length, 1)) * 50);
    }

    function scoreCandidate(post, info, query) {
        var title = post.title || "";
        var candidate = normalizeTitle(title);
        var candidateTokens = tokenize(title);
        var score = info.titles.reduce(function (best, name) {
            var value = scoreName(name, candidate, candidateTokens);
            return value > best ? value : best;
        }, 0);

        if (info.year && post.year) {
            var difference = Math.abs(info.year - post.year);
            score += difference === 0 ? 30 : difference === 1 ? 10 : -30;
        }

        var isTv = query.type === "tv";
        var isMovie = String(post.type || "").toLowerCase() === "movie";
        if (isTv && isMovie) score -= 50;
        if (!isTv && isMovie) score += 20;

        if (isTv) {
            var match = title.toLowerCase().match(/season\s*(\d+)|(\d+)(?:st|nd|rd|th)\s*season/);
            var postSeason = match ? parseInt(match[1] || match[2], 10) : null;
            if (query.season > 1) {
                if (hasSeasonMarker(title, query.season)) score += 40;
                else if (postSeason != null && postSeason !== query.season) score -= 40;
            } else if (postSeason > 1) {
                score -= 40;
            }
        }
        return score;
    }

    function copyItem(item, id) {
        var copy = {};
        Object.keys(item).forEach(function (key) {
            copy[key] = item[key];
        });
        copy.id = id;
        return copy;
    }

    function pickAnime(candidates, info, query) {
        var order = [];
        var byId = Object.create(null);
        candidates.forEach(function (candidate) {
            var id = usableId(candidate.id, candidate.anilistId);
            if (id != null && byId[id] === undefined) {
                byId[id] = copyItem(candidate, id);
                order.push(id);
            }
        });
        for (var i = 0; i < order.length; i++) {
            if (info.anilistId && String(byId[order[i]].anilistId) === info.anilistId) return byId[order[i]];
        }
        var bestMatch = null;
        var bestScore = 49;
        for (var j = 0; j < order.length; j++) {
            var score = scoreCandidate(byId[order[j]], info, query);
            if (score > bestScore) {
                bestMatch = byId[order[j]];
                bestScore = score;
            }
        }
        return bestMatch || (info.anilistId ? { id: Number(info.anilistId), anilistId: info.anilistId } : null);
    }

    function findAnime(info, query) {
        var queries = [];
        var later = query.type === "tv" && query.season > 1;
        var ordinal = ordinalOf(query.season);
        if (later) {
            queries.push(info.name + " season " + query.season);
            if (ordinal) queries.push(info.name + " " + ordinal + " season");
        }
        info.primaryTitles.forEach(function (title) {
            queries.push(title);
            if (later) queries.push(title + " season " + query.season);
        });
        var searches = unique(queries.concat(info.titles.slice(0, 3)));

        var down = false;
        return runAll(searches, function (text) {
            if (BLOCKING && down) return null;
            return searchAnime(text).then(function (items) {
                if (!items && text === searches[0]) down = true;
                return items;
            });
        }).then(function (lists) {
            return pickAnime(flatten(lists), info, query);
        });
    }

    function fetchSeries(id) {
        return fetchJson(BASE_URL + "/api/anime/series/" + id + "?routes=e3").then(function (series) {
            if (!series && id >= 1000000) {
                return fetchJson(BASE_URL + "/api/anime/series/" + (id - 1000000) + "?routes=e3");
            }
            return series;
        });
    }

    function languagesOf(entry, anime) {
        var all = ["sub", "dub"];
        if (entry) {
            return all.filter(function (language) {
                return entry[language] === true;
            });
        }
        var counted = all.filter(function (language) {
            return (anime[language + "Count"] || 0) > 0;
        });
        return counted.length ? counted : all;
    }

    function fetchSelection(job) {
        var path = "?ep=" + job.episode + "&lang=" + job.language + "&backup=1";
        var mirrors = (job.anilistId ? ["anilist/" + job.anilistId] : []).concat(["settlar/" + job.seriesId]);

        function tryMirrors(i) {
            if (i >= mirrors.length) return Promise.resolve(null);
            return fetchJson(BASE_URL + "/api/anime/playback-bootstrap/" + mirrors[i] + path).then(function (data) {
                if (data && data.effectiveLanguage && data.effectiveLanguage !== job.language) data = null;
                return data || tryMirrors(i + 1);
            });
        }

        return tryMirrors(0).then(function (bootstrap) {
            return bootstrap && typeof bootstrap.settlarSelection === "string" ? bootstrap.settlarSelection.trim() : "";
        });
    }

    function variantsOf(job, selection, packages) {
        if (!selection) return [];
        var packageEntry = packages && packages.episodes && packages.episodes[job.episode];
        var label = "Ani.Pm \u2022 " + (job.language === "dub" ? "English" : "Japanese");
        var variants = [{ selection: selection, episode: job.episode, channel: job.language, label: label, subtitles: true }];
        if (packageEntry && packageEntry[job.language + "hard"] === true) {
            variants.push({ selection: selection, episode: job.episode, channel: job.language + "hard", label: label + " \u2022 Hard Sub", subtitles: false });
        }
        return variants;
    }

    function resolveVariant(variant) {
        var url = BASE_URL + "/api/anime/settlar/session?selection=" + encodeURIComponent(variant.selection) +
            "&provider=anipm&ep=" + variant.episode + "&channel=" + variant.channel + "&telemetry=0";
        return fetchJson(url).then(function (session) {
            var token = session && session.embedUrl && /t=([^&]+)/.exec(session.embedUrl);
            if (!token) return null;
            return fetchJson(API_BASE + "/api/embed/session?t=" + token[1], {
                "User-Agent": USER_AGENT,
                "Accept": "application/json",
                "Referer": API_BASE + "/embed/v1"
            }).then(function (embed) {
                if (!embed || typeof embed.source !== "string" || !/^https?:/i.test(embed.source)) return null;
                return toStream({
                    label: variant.label,
                    url: embed.source,
                    quality: "1080p",
                    headers: STREAM_HEADERS,
                    subtitles: variant.subtitles && Array.isArray(embed.subtitles) ? embed.subtitles : []
                });
            });
        });
    }

    function verifyMaster(masterUrl, referer, attempt) {
        return Promise.resolve().then(function () {
            return tracedFetch(masterUrl, { headers: { "User-Agent": USER_AGENT, "Accept": "*/*", "Referer": referer } });
        }).then(function (res) {
            if (!res.ok) return null;
            return res.text().then(function (text) {
                return text.indexOf("#EXTM3U") === 0 ? masterUrl : null;
            });
        }).then(null, function () {
            return null;
        }).then(function (result) {
            if (result || attempt >= 1) return result;
            return verifyMaster(masterUrl, referer, 1);
        });
    }

    function pad4(number) {
        var text = String(number);
        while (text.length < 4) text = "0" + text;
        return text;
    }

    function fetchBetaStreams(job) {
        return fetchJson(BASE_URL + "/api/anime/beta-server/" + job.anilistId).then(function (info) {
            if (!info || info.available !== true) return [];
            if (!Array.isArray(info.episodes) || info.episodes.indexOf(job.episode) === -1) return [];
            var hasLanguage = job.languages.some(function (language) {
                return info[language] === true;
            });
            if (!hasLanguage || !info.path || !info.origin) return [];

            var watchPath = String(info.path).replace(/^\/watch\//, "");
            var split = watchPath.lastIndexOf("-");
            if (split <= 0) return [];

            var origin = String(info.origin).replace(/\/+$/, "");
            var masterUrl = origin + "/hls/" + watchPath.substring(split + 1) + "-" + watchPath.substring(0, split) +
                "/E" + pad4(job.episode) + "/master.m3u8";

            return verifyMaster(masterUrl, origin + "/", 0).then(function (master) {
                if (!master) return [];
                return [toStream({
                    label: "Ani.Pm \u2022 Multi-Dub",
                    url: master,
                    quality: "Auto",
                    headers: { "User-Agent": USER_AGENT, "Referer": origin + "/" },
                    subtitles: []
                })];
            });
        });
    }

    function runJob(job) {
        if (job.kind === "packages") {
            return fetchJson(BASE_URL + "/api/anime/anipm-server/_packages?anilistId=" + encodeURIComponent(job.anilistId));
        }
        return job.kind === "beta" ? fetchBetaStreams(job) : fetchSelection(job);
    }

    function addSubtitles(stream, tracks, seen) {
        var subtitles = [];
        tracks.forEach(function (entry) {
            if (!entry) return;
            var url = entry.url;
            var name = String(entry.label || "Subtitle");
            var urlKey = "url:" + url;
            var labelKey = "label:" + name.trim().toLowerCase();
            if (!/^https?:/i.test(url) || seen[urlKey] === true || seen[labelKey] === true) return;
            seen[urlKey] = true;
            seen[labelKey] = true;
            subtitles.push({ url: url, language: name, name: name, headers: STREAM_HEADERS });
        });
        if (subtitles.length) stream.subtitles = subtitles;
    }

    function dedupe(streams) {
        var seenSubtitles = Object.create(null);
        var seenUrls = Object.create(null);
        return streams.filter(function (stream) {
            if (!stream) return false;
            var tracks = stream.subtitles;
            delete stream.subtitles;
            addSubtitles(stream, tracks, seenSubtitles);
            if (seenUrls[stream.url] === true) return false;
            seenUrls[stream.url] = true;
            return true;
        });
    }

    function collect(anime, query) {
        return fetchSeries(anime.id).then(function (series) {
            var seriesId = series && series.id != null ? series.id : anime.id;
            var rawId = (series && series.anilistId) || anime.anilistId;
            var anilistId = rawId != null ? String(rawId).trim() : "";
            var episodes = (series && series.episodes) || [];
            var entry = null;
            for (var i = 0; i < episodes.length; i++) {
                if (episodes[i] && episodes[i].number === query.episode) {
                    entry = episodes[i];
                    break;
                }
            }
            if (episodes.length && !entry) return [];

            var languages = languagesOf(entry, anime);
            if (!languages.length) return [];

            var selections = languages.map(function (language) {
                return { kind: "selection", language: language, seriesId: seriesId, anilistId: anilistId, episode: query.episode };
            });
            var jobs = selections.slice();
            if (anilistId) {
                jobs.unshift({ kind: "packages", anilistId: anilistId });
                jobs.push({ kind: "beta", anilistId: anilistId, languages: languages, episode: query.episode });
            }

            return runAll(jobs, runJob).then(function (replies) {
                var offset = anilistId ? 1 : 0;
                var variants = flatten(selections.map(function (job, index) {
                    return variantsOf(job, replies[index + offset], anilistId ? replies[0] : null);
                }));
                return runAll(variants, resolveVariant).then(function (streams) {
                    return dedupe(streams.concat(anilistId ? replies[replies.length - 1] || [] : []));
                });
            });
        });
    }

    function toStream(row) {
        return {
            name: row.label,
            title: row.label,
            url: row.url,
            type: "hls",
            quality: row.quality,
            headers: row.headers,
            subtitles: row.subtitles
        };
    }

    try {
        var query = buildQuery();
        if (!query) {
            diagnostics.log('request.rejected', { tmdbId: tmdbId, mediaType: mediaType, season: season, episode: episode });
            return Promise.resolve([]);
        }

        return fetchInfo(query).then(function (info) {
            if (!info || !info.titles.length) {
                diagnostics.log('abort.no_info', { tmdbId: tmdbId });
                return null;
            }
            diagnostics.log('info.resolved', { title: info.name, titles: info.titles.length, year: info.year });
            return findAnime(info, query);
        }).then(function (anime) {
            if (!anime) {
                diagnostics.log('abort.no_match', { tmdbId: tmdbId });
                return [];
            }
            diagnostics.log('anime.selected', { id: anime.id, anilistId: anime.anilistId });
            return collect(anime, query);
        }).then(function (streams) {
            var list = streams || [];
            diagnostics.log('streams.resolved', {
                count: list.length,
                streams: list.map(function (stream) { return { name: stream.name, quality: stream.quality, url: stream.url }; })
            });
            return list;
        }).then(null, function () {
            return [];
        });
    } catch (e) {
        diagnostics.log('extract.error', { tmdbId: tmdbId, error: e.message });
        return Promise.resolve([]);
    }
}

module.exports = { getStreams: getStreams };