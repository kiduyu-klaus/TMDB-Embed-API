function getStreams(tmdbId, mediaType, season, episode) {
    var BASE_URL = "https://kisskh.do";
    var TMDB_API = "https://api.themoviedb.org/3";
    var TMDB_KEY = (typeof TMDB_API_KEY !== "undefined" && TMDB_API_KEY) || require('../utils/tmdbKey').getTmdbApiKey();
    var MOBILE_UA = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36";
    var IS_TV = typeof setTimeout === "undefined" && typeof TextEncoder === "undefined" && typeof crypto === "undefined";
    var IS_SMART = String(fetch).indexOf("__nuvioNativeFetch") !== -1;
    var BLOCKING = IS_TV && !IS_SMART;
    var HEADERS = {
        "User-Agent": MOBILE_UA,
        "Accept": "application/json",
        "Referer": BASE_URL + "/"
    };
    var VIDEO_KEY = "62f176f3bb1b5b8e70e39932ad34a0c7";
    var SUBTITLE_KEY = "VgV52sWhwvBSf8BsM3BRY9weWiiCbtGp";
    var ROUND_KEYS = [
        1332468387, -1641050960, 2136896045, -1629555948, 1399201960, -850809832, -1307058635, 751381793,
        -1933648423, 1106735553, -203378700, -550927659, 766369351, 1817882502, -1615200142, 1083409063,
        -104955314, -1780208184, 173944250, 1254993693, 1422337688, -1054667952, -880990486, -2119136777,
        -1822404972, 1380140484, -1723964626, 412019417, -890799303, -1734066435, 26893779, 420787978,
        -1337058067, 686432784, 695238595, 811911369, -391724567, -1068702727, -381903814, -648522509,
        -1266234148, 1959407397, -1644776673, 1152313324
    ];
    var IV = [22039283, 1457920463, 776125350, -1941999367];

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
        var isTv = mediaType === "tv";
        if (!/^(tt)?\d+$/.test(String(tmdbId))) return null;
        if (!isTv && mediaType !== "movie") return null;
        if (isTv && (season == null || episode == null)) return null;
        return {
            type: mediaType,
            id: String(tmdbId),
            season: isTv ? parseInt(season, 10) : null,
            episode: isTv ? parseInt(episode, 10) : null
        };
    }

    function fetchJson(url, headers) {
        return Promise.resolve().then(function () {
            return fetch(url, { headers: headers || HEADERS });
        }).then(function (res) {
            return res && res.ok ? res.json() : null;
        }).then(null, function () {
            return null;
        });
    }

    function fetchText(url) {
        return Promise.resolve().then(function () {
            return fetch(url, { headers: { "User-Agent": MOBILE_UA, "Referer": BASE_URL + "/", "Origin": BASE_URL } });
        }).then(function (res) {
            return res && res.ok ? res.text() : "";
        }).then(null, function () {
            return "";
        });
    }

    function fetchSiteJson(path) {
        return fetchJson(BASE_URL + path).then(function (data) {
            return data === null ? fetchJson(BASE_URL + path) : data;
        });
    }

    function fetchTmdbData(path) {
        var url = TMDB_API + path + (path.indexOf("?") === -1 ? "?" : "&") + "api_key=" + TMDB_KEY;
        return fetchJson(url, { "User-Agent": MOBILE_UA, "Accept": "application/json" });
    }

    function fetchTmdbId(query) {
        if (query.id.indexOf("tt") !== 0) return Promise.resolve(query.id);
        return fetchTmdbData("/find/" + query.id + "?external_source=imdb_id").then(function (data) {
            var found = data && data[query.type + "_results"];
            return found && found[0] ? found[0].id : null;
        });
    }

    function fetchTmdbInfo(query) {
        return fetchTmdbId(query).then(function (id) {
            return id ? fetchTmdbData("/" + query.type + "/" + id) : null;
        }).then(function (data) {
            if (!data) return null;
            var title = data.title || data.name || data.original_title || data.original_name;
            if (!title) return null;
            return {
                title: String(title),
                year: parseInt(data.release_date || data.first_air_date, 10) || 0,
                seasons: Array.isArray(data.seasons) ? data.seasons : []
            };
        });
    }

    function normalizeTitle(value) {
        return String(value || "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();
    }

    function isYearMatch(post, expectedYear) {
        return !post || !expectedYear || Math.abs(post - expectedYear) <= 1;
    }

    function matchDrama(list, info, query) {
        var target = normalizeTitle(info.title);
        if (!target || !Array.isArray(list)) return null;
        var dated = null;
        var plain = null;
        var seasonal = null;
        for (var i = 0; i < list.length; i++) {
            var raw = String((list[i] && list[i].title) || "");
            var year = parseInt((raw.match(/\((\d{4})\)/) || [])[1], 10) || 0;
            var name = normalizeTitle(raw.replace(/\(\d{4}\)/g, " "));
            if (query.season > 1 && (name === target + " season " + query.season || name === target + " " + query.season)) {
                seasonal = seasonal || list[i];
            } else if ((name === target || (info.year && name === target + " " + info.year)) && isYearMatch(year, info.year)) {
                if (year === info.year || name !== target) dated = dated || list[i];
                else plain = plain || list[i];
            }
        }
        if (seasonal) return { item: seasonal, isAbsolute: false };
        var exact = dated || plain;
        return exact ? { item: exact, isAbsolute: query.season > 1 } : null;
    }

    function matchEpisode(episodes, picked, info, query) {
        if (query.type === "movie") return episodes[episodes.length - 1];
        var wanted = query.episode;
        if (picked.isAbsolute) {
            for (var s = 1; s < query.season; s++) {
                var count = 0;
                for (var j = 0; j < info.seasons.length; j++) {
                    if (info.seasons[j] && info.seasons[j].season_number === s) count = info.seasons[j].episode_count;
                }
                if (!count) return null;
                wanted += count;
            }
        }
        for (var i = 0; i < episodes.length; i++) {
            if (episodes[i] && Number(episodes[i].number) === wanted) return episodes[i];
        }
        return null;
    }

    function fetchTargetEpisode(info, query) {
        return fetchSiteJson("/api/DramaList/Search?q=" + encodeURIComponent(info.title) + "&type=0").then(function (list) {
            var picked = matchDrama(list, info, query);
            if (!picked) return null;
            return fetchSiteJson("/api/DramaList/Drama/" + picked.item.id + "?isq=false").then(function (drama) {
                if (!drama || !Array.isArray(drama.episodes) || !drama.episodes.length) return null;
                return matchEpisode(drama.episodes, picked, info, query);
            });
        });
    }

    function hashString(text) {
        var hash = 0;
        for (var i = 0; i < text.length; i++) hash = (hash << 5) - hash + text.charCodeAt(i);
        return hash;
    }

    function buildSubstitutionBox() {
        var box = [99];
        var p = 1;
        var q = 1;
        do {
            p = (p ^ (p << 1) ^ (p & 128 ? 27 : 0)) & 255;
            q ^= q << 1;
            q ^= q << 2;
            q ^= q << 4;
            q &= 255;
            if (q & 128) q ^= 9;
            var x = q ^ (q << 1) ^ (q << 2) ^ (q << 3) ^ (q << 4);
            box[p] = ((x ^ (x >> 8)) & 255) ^ 99;
        } while (p !== 1);
        return box;
    }

    function doubleByte(value) {
        return ((value << 1) ^ (value & 128 ? 27 : 0)) & 255;
    }

    function readKeyByte(round, i) {
        return (ROUND_KEYS[round * 4 + (i >> 2)] >>> (24 - (i % 4) * 8)) & 255;
    }

    function encryptBlock(block, sbox) {
        var state = block.map(function (value, i) { return value ^ readKeyByte(0, i); });
        for (var round = 1; round <= 10; round++) {
            var next = [];
            for (var i = 0; i < 16; i++) next[i] = sbox[state[(i + (i % 4) * 4) % 16]];
            if (round < 10) {
                for (var c = 0; c < 16; c += 4) {
                    var column = next.slice(c, c + 4);
                    var all = column[0] ^ column[1] ^ column[2] ^ column[3];
                    for (var r = 0; r < 4; r++) next[c + r] = column[r] ^ all ^ doubleByte(column[r] ^ column[(r + 1) % 4]);
                }
            }
            for (var k = 0; k < 16; k++) next[k] ^= readKeyByte(round, k);
            state = next;
        }
        return state;
    }

    function buildAccessKey(episodeId, secret) {
        var parts = ["", String(episodeId), "", "mg3c3b04ba", "2.8.10", secret, "4830201", "kisskh", "kisskh", "kisskh", "kisskh", "kisskh", "kisskh", "00", ""];
        parts.splice(1, 0, String(hashString(parts.join("|"))));
        var text = parts.join("|");
        var pad = 16 - (text.length % 16);
        var total = text.length + pad;
        var sbox = buildSubstitutionBox();
        var previous = [];
        var hex = "";
        for (var j = 0; j < 16; j++) previous[j] = (IV[j >> 2] >>> (24 - (j % 4) * 8)) & 255;
        for (var start = 0; start < total; start += 16) {
            var block = [];
            for (var i = 0; i < 16; i++) {
                block[i] = (start + i < text.length ? text.charCodeAt(start + i) & 255 : pad) ^ previous[i];
            }
            previous = encryptBlock(block, sbox);
            for (var h = 0; h < 16; h++) hex += (previous[h] < 16 ? "0" : "") + previous[h].toString(16);
        }
        return hex.toUpperCase();
    }

    function fetchSubtitles(episodeId) {
        return fetchSiteJson("/api/Sub/" + episodeId + "?kkey=" + buildAccessKey(episodeId, SUBTITLE_KEY)).then(function (subs) {
            if (!Array.isArray(subs)) return [];
            return subs.filter(function (sub) {
                return sub && typeof sub.src === "string" && sub.src.indexOf("http") === 0;
            }).map(function (sub) {
                var label = sub.label || sub.land || "Unknown";
                return { url: sub.src, language: label, name: label };
            });
        });
    }

    function fetchSources(episodeId) {
        return fetchSiteJson("/api/DramaList/Episode/" + episodeId + ".png?err=false&ts=&time=&kkey=" + buildAccessKey(episodeId, VIDEO_KEY));
    }

    function qualityOf(text) {
        var pattern = /RESOLUTION=(\d+)x(\d+)|(2160|1080|720|480|360)p/gi;
        var best = 0;
        var match = pattern.exec(text);
        while (match) {
            var height = match[3] ? Number(match[3]) : Math.max(Number(match[2]), Math.round(Number(match[1]) * 9 / 16));
            best = Math.max(best, height);
            match = pattern.exec(text);
        }
        if (best >= 2000) return "2160p";
        if (best >= 1000) return "1080p";
        if (best >= 700) return "720p";
        if (best >= 460) return "480p";
        return best ? "360p" : "Auto";
    }

    function resolveQuality(row) {
        return (row.isHls ? fetchText(row.url) : Promise.resolve("")).then(function (playlist) {
            var quality = qualityOf(playlist);
            row.quality = quality === "Auto" ? qualityOf(row.url) : quality;
            row.label = "KissKh \u2022 " + (row.isHls ? "HLS" : "MP4");
            return toStream(row);
        });
    }

    function buildStreams(sources, subtitles) {
        var links = [sources.Video || sources.Video_tmp, sources.ThirdParty];
        var seen = {};
        var streams = [];
        for (var i = 0; i < links.length; i++) {
            if (typeof links[i] !== "string") continue;
            var link = links[i].indexOf("//") === 0 ? "https:" + links[i] : links[i];
            var isHls = link.indexOf(".m3u8") !== -1;
            if (link.indexOf("http") !== 0 || (!isHls && link.indexOf(".mp4") === -1) || seen[link]) continue;
            seen[link] = true;
            streams.push({ url: link, isHls: isHls, subtitles: subtitles });
        }
        return runAll(streams, resolveQuality).then(function (rows) {
            return rows.filter(Boolean);
        });
    }

    function toStream(row) {
        var stream = {
            name: row.label,
            title: row.label,
            url: row.url,
            quality: row.quality,
            headers: { "User-Agent": MOBILE_UA, "Referer": BASE_URL + "/", "Origin": BASE_URL }
        };
        if (row.isHls) stream.type = "hls";
        if (row.subtitles.length) stream.subtitles = row.subtitles;
        return stream;
    }

    try {
        var query = buildQuery();
        if (!query) return Promise.resolve([]);

        return fetchTmdbInfo(query).then(function (info) {
            if (!info) return [];
            return fetchTargetEpisode(info, query).then(function (target) {
                if (!target || !target.id) return [];
                return runAll([fetchSources, fetchSubtitles], function (load) {
                    return load(target.id);
                }).then(function (replies) {
                    return replies[0] ? buildStreams(replies[0], replies[1] || []) : [];
                });
            });
        }).then(null, function () {
            return [];
        });
    } catch (e) {
        return Promise.resolve([]);
    }
}

module.exports = { getStreams: getStreams };