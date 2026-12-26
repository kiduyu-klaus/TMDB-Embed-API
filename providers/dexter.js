'use strict';

const { fetch } = require('../utils/providerFetch');

const PROVIDER = 'Dexter';
const BASE_URL = 'https://dexter.pw';
const LOG_LEVEL = Number.parseInt(process.env.DEXTER_LOG_LEVEL || '1', 10);

function describeUrl(value) {
    try {
        const url = new URL(value);
        return `${url.origin}${url.pathname}`;
    } catch {
        return '[invalid-url]';
    }
}

function dexterLog(level, event, details = {}) {
    const levels = { error: 0, warn: 1, info: 1, debug: 2 };
    if (LOG_LEVEL < (levels[level] ?? 1)) return;
    const safeDetails = { ...details };
    for (const key of ['url', 'playlistUrl']) {
        if (safeDetails[key]) safeDetails[key] = describeUrl(safeDetails[key]);
    }
    console.log(`[${PROVIDER}][${level.toUpperCase()}] ${event}`, safeDetails);
}

// Sylphera (cno.to) scrape logic, wrapped in the Dexter logging layer.
function getStreams(tmdbId, mediaType, season, episode) {
    var PROVIDER = "Cno";
    var BASE_URL = "https://cno.to";
    var USER_AGENT = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36";
    var BETA_URL = "https://beta.cno.to";
    var BETA_AGENT = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36";
    var BETA_HEADERS = {
        "User-Agent": BETA_AGENT,
        "Accept": "*/*",
        "Referer": BETA_URL + "/",
        "Origin": BETA_URL,
        "Sec-Fetch-Site": "same-origin",
        "Sec-Fetch-Mode": "cors",
        "Sec-Fetch-Dest": "empty"
    };
    var IS_TV = typeof setTimeout === "undefined" && typeof TextEncoder === "undefined" && typeof crypto === "undefined";
    var IS_SMART = String(fetch).indexOf("__nuvioNativeFetch") !== -1;
    var BLOCKING = IS_TV && !IS_SMART;
    var HEADERS = {
        "User-Agent": USER_AGENT,
        "Accept": "application/json, text/plain, */*",
        "Accept-Language": "en-US,en;q=0.9",
        "Referer": BASE_URL + "/"
    };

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
                .then(function () {
                    return fn(list[i]);
                })
                .then(function (r) {
                    results[i] = r;
                }, function () {
                    results[i] = null;
                })
                .then(worker);
        }

        while (workers.length < width && workers.length < list.length) workers.push(worker());
        return Promise.all(workers).then(function () {
            return results;
        });
    }

    function buildQuery() {
        var isTv = mediaType === "tv";
        if (!/^\d+$/.test(String(tmdbId))) return null;
        if (!isTv && mediaType !== "movie") return null;
        if (isTv && (season == null || episode == null)) return null;
        if (isTv && (!/^\d+$/.test(String(season)) || !/^\d+$/.test(String(episode)))) return null;
        return {
            type: mediaType,
            id: String(tmdbId),
            season: isTv ? parseInt(season, 10) : null,
            episode: isTv ? parseInt(episode, 10) : null
        };
    }

    function fetchJson(url) {
        return Promise.resolve().then(function () {
            return fetch(url, {
                headers: HEADERS
            });
        }).then(function (res) {
            return res.ok ? res.json() : null;
        }).then(null, function () {
            return null;
        });
    }

    function fetchText(url) {
        return Promise.resolve().then(function () {
            return fetch(url, {
                headers: HEADERS
            });
        }).then(function (res) {
            return res && res.ok ? res.text() : "";
        }).then(null, function () {
            return "";
        });
    }

    function hasOwnHls(detail) {
        var sources = detail && Array.isArray(detail.sources) ? detail.sources : [];
        if (sources.length === 0) return true;
        return sources.some(function (source) {
            return !!source && source.kind === "hls" && source.own === true;
        });
    }

    function passToken(script, callbackName, base, agent) {
        var captured = null;
        try {
            var win = {
                document: {
                    nodeType: 9,
                    nodeName: "#document",
                    childNodes: [{}, {}],
                    documentElement: {
                        nodeType: 1,
                        nodeName: "HTML",
                        childNodes: [{}, {}],
                        tagName: "HTML",
                        style: {},
                        dataset: {}
                    },
                    head: {
                        appendChild: function () { },
                        nodeType: 1,
                        nodeName: "HEAD",
                        tagName: "HEAD",
                        childNodes: []
                    },
                    body: {
                        nodeType: 1,
                        nodeName: "BODY",
                        tagName: "BODY",
                        childNodes: []
                    },
                    createElement: function (tag) {
                        var up = String(tag || "").toUpperCase();
                        return {
                            nodeType: 1,
                            nodeName: up,
                            tagName: up,
                            canPlayType: function () {
                                return "";
                            },
                            childNodes: [],
                            style: {},
                            dataset: {}
                        };
                    }
                },
                navigator: {
                    userAgent: agent || USER_AGENT,
                    platform: "Win32",
                    vendor: "Google Inc.",
                    vendorSub: "",
                    language: "en-US",
                    languages: ["en-US", "en"],
                    maxTouchPoints: 0,
                    hardwareConcurrency: 8
                },
                setTimeout: function () {
                    return 1;
                },
                clearTimeout: function () { },
                location: {
                    href: (base || BASE_URL) + "/",
                    protocol: "https:",
                    host: (base || BASE_URL).replace("https://", "")
                },
                screen: {
                    width: 1920,
                    height: 1080,
                    colorDepth: 24
                },
                innerWidth: 1920,
                innerHeight: 1080,
                devicePixelRatio: 1
            };
            win.self = win;
            win.window = win;
            win[callbackName] = function () {
                captured = arguments.length ? String(arguments[0]) : null;
            };
            new Function("window", script)(win);
        } catch (e) {
            return null;
        }
        return captured !== null && /^[0-9a-z]{6,8}\.[\w-]{12}\.[\w-]{16}$/.test(captured) ? captured : null;
    }

    function mintGate() {
        var kinds = ["pass.js", "pass.txt", "pass.js"];

        function attempt(i, lastError) {
            if (i >= kinds.length) return Promise.resolve("g=x-" + lastError);
            var callbackName = "__p" + (Math.random().toString(16) + "0000000000").slice(2, 12);
            var stamp = Math.random().toString(36).slice(2, 10);
            return fetchText(BASE_URL + "/api/s/21/" + kinds[i] + "?c=" + callbackName + "&_=" + stamp).then(function (script) {
                if (!script) return attempt(i + 1, lastError);
                var token = passToken(script, callbackName);
                if (token) return "g=" + token;
                return attempt(i + 1, "empty");
            });
        }

        return attempt(0, "load");
    }

    function masterUrl(query) {
        return query.type === "tv" ?
            BASE_URL + "/api/s/21/tv/" + query.id + "/" + query.season + "/" + query.episode + "?v=3" :
            BASE_URL + "/api/s/21/movie/" + query.id + "?v=3";
    }

    function parseVariants(body) {
        var out = [];
        var lines = String(body).split(/\r\n|\n|\r/).map(function (line) {
            return line.trim();
        });
        for (var i = 0; i < lines.length; i++) {
            if (lines[i].indexOf("#EXT-X-STREAM-INF") !== 0) continue;
            var m = /RESOLUTION=\d+x(\d+)/.exec(lines[i]);
            if (!m) continue;
            var uri = null;
            for (var j = i + 1; j < lines.length; j++) {
                if (lines[j].indexOf("http") === 0) {
                    uri = lines[j];
                    break;
                }
                if (lines[j].indexOf("#") === 0) break;
            }
            if (uri !== null) out.push({
                height: parseInt(m[1], 10),
                url: uri
            });
        }
        return out;
    }

    function fetchBeta(path) {
        return Promise.resolve().then(function () {
            return fetch(BETA_URL + path, {
                headers: BETA_HEADERS
            });
        }).then(function (res) {
            return res.text().then(function (body) {
                return {
                    status: res.status,
                    url: res.url || "",
                    body: String(body)
                };
            });
        }).then(null, function () {
            return {
                status: 0,
                url: "",
                body: ""
            };
        });
    }

    function isPlaylist(reply) {
        return reply.status === 200 && reply.body.trim().indexOf("#EXTM3U") === 0;
    }

    function parseBetaVariants(body) {
        var out = [];
        var lines = String(body).split(/\r\n|\n|\r/);
        for (var i = 0; i + 1 < lines.length; i++) {
            if (lines[i].indexOf("#EXT-X-STREAM-INF") !== 0) continue;
            var m = /RESOLUTION=(\d+)x(\d+)/.exec(lines[i]);
            var uri = lines[i + 1].trim();
            if (!m || !uri || uri.charAt(0) === "#") continue;
            var width = parseInt(m[1], 10);
            var height = parseInt(m[2], 10);
            // widescreen frames such as 3840x1600 are ranked by width
            var tier = width >= 3200 ? 2160 : width >= 1800 ? 1080 : width >= 1200 ? 720 : height;
            out.push({
                height: tier,
                path: uri.replace(BETA_URL, "")
            });
        }
        return out.sort(function (a, b) {
            return b.height - a.height;
        });
    }

    function mintBetaGate(count) {
        var callbackName = "__p" + (Math.random().toString(16) + "0000000000").slice(2, 12);
        return fetchBeta("/screen-api/pass.js?c=" + callbackName + "&_=" + Date.now().toString(36)).then(function (reply) {
            var token = reply.status === 200 ? passToken(reply.body, callbackName, BETA_URL, BETA_AGENT) : null;
            if (token) return token;
            return count < 2 ? mintBetaGate(count + 1) : "";
        });
    }

    function betaRow(height, path, subtitles) {
        return {
            label: "Cno Beta \u2022 " + height + "p",
            url: BETA_URL + path,
            quality: qualityOfHeight(height),
            height: height,
            headers: BETA_HEADERS,
            subtitles: subtitles
        };
    }

    function betaAuto(path, subtitles) {
        var row = betaRow(0, path, subtitles);
        row.label = "Cno Beta \u2022 Auto";
        row.quality = "Auto";
        row.height = -1;
        return row;
    }

    function betaSubtitles(path) {
        // no timer means a slow subtitle build cannot be cut off, so skip it
        if (typeof setTimeout !== "function") return Promise.resolve([]);
        var request = fetchBeta(path).then(function (reply) {
            return reply.status === 200 && reply.body.trim().indexOf("WEBVTT") === 0 ? [{
                url: BETA_URL + path,
                language: "en",
                name: "English"
            }] : [];
        });
        // the site can take 10-20 s to build a subtitle file: do not hold the streams for it
        return new Promise(function (resolve) {
            var timer = setTimeout(function () {
                resolve([]);
            }, 1500);
            request.then(function (list) {
                clearTimeout(timer);
                resolve(list);
            });
        });
    }

    function fetchLibrary(query) {
        return fetchBeta("/screen-api/tv/" + query.id + "/episode/" + query.season + "/" + query.episode + "?site=dexter").then(function (reply) {
            var m = reply.status === 200 ? /ani\.pm\/embed\/ani\/(\d+)\/(\d+)\//.exec(reply.body) : null;
            if (!m) return [];
            var number = String(parseInt(m[2], 10));
            while (number.length < 4) number = "0" + number;
            return fetchBeta("/anime/" + m[1]).then(function (page) {
                var slug = new RegExp("/anime/([a-z0-9-]+)-" + m[1] + "(?:[/?#]|$)").exec(page.url);
                if (!slug) return [];
                var path = "/hls/" + m[1] + "-" + slug[1] + "/E" + number + "/master.m3u8";
                return fetchBeta(path).then(function (master) {
                    var variants = isPlaylist(master) ? parseBetaVariants(master.body) : [];
                    if (!variants.length) return [];
                    var row = betaAuto(path, []);
                    row.label += " Library";
                    return [row];
                });
            });
        });
    }

    function fetchServer(query, key, retried) {
        return mintBetaGate(0).then(function (token) {
            return fetchBeta("/screen/master/" + key + (token ? "?g=" + token : "")).then(function (master) {
                if (master.status === 403 && token && !retried) return fetchServer(query, key, true);
                if (!isPlaylist(master) || master.body.indexOf("/screen/pl/") === -1) return [];
                var variants = parseBetaVariants(master.body);
                if (!variants.length) return [];
                // a master is served even for missing titles, so check one variant
                return runAll(["probe", "subtitles"], function (job) {
                    return job === "probe" ? fetchBeta(variants[0].path) : betaSubtitles("/screen/subs/" + key + "/en.vtt");
                }).then(function (parts) {
                    if (!parts[0] || !isPlaylist(parts[0])) return [];
                    var subtitles = parts[1] || [];
                    var auto = betaAuto("/screen/master/" + key + "/index.m3u8" + (token ? "?g=" + token : ""), subtitles);
                    return [auto].concat(variants.filter(function (variant) {
                        return variant.height >= 720;
                    }).map(function (variant) {
                        return betaRow(variant.height, variant.path, subtitles);
                    }));
                });
            });
        });
    }

    function withDeadline(request, ms) {
        if (typeof setTimeout !== "function") return request;
        return new Promise(function (resolve) {
            var timer = setTimeout(function () {
                resolve([]);
            }, ms);
            request.then(function (rows) {
                clearTimeout(timer);
                resolve(rows);
            }, function () {
                clearTimeout(timer);
                resolve([]);
            });
        });
    }

    function fetchBetaRows(query) {
        var key = query.type === "tv" ?
            "tv/" + query.id + "/" + query.season + "/" + query.episode :
            "movie/" + query.id;
        return fetchServer(query, key, false).then(function (rows) {
            if (rows.length || query.type !== "tv") return rows;
            return fetchLibrary(query);
        });
    }

    function qualityOfHeight(height) {
        if (height >= 2160) return "2160p";
        if (height >= 1440) return "Auto";
        if (height >= 1080) return "1080p";
        if (height >= 720) return "720p";
        if (height >= 480) return "480p";
        if (height >= 360) return "360p";
        return "Auto";
    }

    function fetchRows(query) {
        return mintGate().then(function (gate) {
            var url = masterUrl(query) + "&" + gate;

            function attempt(count) {
                if (count >= 2) return Promise.resolve([{
                    label: PROVIDER + " \u2022 Auto",
                    url: url,
                    quality: "Auto",
                    height: -1
                }]);
                return fetchText(url).then(function (body) {
                    var variants = parseVariants(body);
                    if (variants.length === 0) return attempt(count + 1);
                    return [{
                        label: PROVIDER + " \u2022 Auto",
                        url: url,
                        quality: "Auto",
                        height: -1
                    }].concat(variants
                        .filter(function (variant) {
                            return variant.height >= 720;
                        })
                        .map(function (variant, index) {
                            return {
                                variant: variant,
                                index: index
                            };
                        })
                        .sort(function (a, b) {
                            return b.variant.height - a.variant.height || a.index - b.index;
                        })
                        .map(function (entry) {
                            return {
                                label: PROVIDER + " \u2022 " + entry.variant.height + "p",
                                height: entry.variant.height,
                                url: entry.variant.url,
                                quality: qualityOfHeight(entry.variant.height)
                            };
                        }));
                });
            }

            return attempt(0);
        });
    }

    function fetchSubtitles(query) {
        var listUrl = query.type === "tv" ?
            BASE_URL + "/api/subs/list/tv/" + query.id + "/" + query.season + "/" + query.episode :
            BASE_URL + "/api/subs/list/movie/" + query.id;
        return fetchJson(listUrl).then(function (data) {
            var files = data && Array.isArray(data.files) ? data.files : [];
            var seen = [];
            var out = [];
            for (var i = 0; i < files.length; i++) {
                var file = files[i];
                if (!file || typeof file !== "object") continue;
                if (typeof file.id !== "string" || !file.id.trim()) continue;
                var key = file.lang + "|" + (file.hi === true) + "|" + (file.forced === true);
                if (seen.indexOf(key) !== -1) continue;
                seen.push(key);
                var label = typeof file.label === "string" && file.label.trim() ?
                    file.label :
                    typeof file.lang === "string" && file.lang.trim() ? file.lang : "Subtitle";
                if (file.hi === true) label += " SDH";
                if (file.forced === true) label += " forced";
                var tag = typeof file.lang === "string" ? file.lang.trim().replace(/_/g, "-") : "";
                var language = /^[a-z]{2,3}(-[a-zA-Z0-9]{2,8})?$/.test(tag) ? tag.split("-")[0] : label;
                var url = query.type === "tv" ?
                    BASE_URL + "/api/subs/file/tv/" + query.id + "/" + query.season + "/" + query.episode + "/" + file.id + ".vtt" :
                    BASE_URL + "/api/subs/file/movie/" + query.id + "/" + file.id + ".vtt";
                out.push({
                    url: url,
                    language: language,
                    name: label
                });
            }
            return out;
        });
    }

    function buildSortTag(position) {
        var bits = position.toString(2);
        while (bits.length < 20) bits = "0" + bits;
        return bits.split("").map(function (bit) {
            return bit === "1" ? "\uFEFF" : "\u200B";
        }).join("");
    }

    function toStream(row, position, subtitles) {
        var label = (IS_SMART || (IS_TV && mediaType === "tv") ? "" : buildSortTag(position)) + row.label;
        var stream = {
            name: label,
            title: label,
            url: row.url,
            quality: row.quality,
            type: "hls",
            headers: row.headers || {
                "User-Agent": USER_AGENT,
                "Referer": BASE_URL + "/"
            }
        };
        if (subtitles.length) stream.subtitles = subtitles;
        return stream;
    }

    try {
        var query = buildQuery();
        if (!query) return Promise.resolve([]);

        var mainJob = runAll(["detail", "rows", "subtitles"], function (job) {
            if (job === "detail") return fetchJson(BASE_URL + "/api/" + query.type + "/" + query.id);
            return job === "rows" ? fetchRows(query) : fetchSubtitles(query);
        }).then(function (parts) {
            if (!hasOwnHls(parts[0])) return [];
            return (parts[1] || []).map(function (row) {
                row.subtitles = parts[2] || [];
                return row;
            });
        });

        return runAll(["main", "beta"], function (job) {
            return job === "main" ? mainJob : withDeadline(fetchBetaRows(query), 5000);
        }).then(function (parts) {
            var rows = (parts[0] || []).concat(parts[1] || []).map(function (row, index) {
                return {
                    row: row,
                    index: index
                };
            }).sort(function (a, b) {
                return (b.row.height || 0) - (a.row.height || 0) || a.index - b.index;
            });
            var seen = [];
            var streams = [];
            for (var i = 0; i < rows.length; i++) {
                var row = rows[i].row;
                if (seen.indexOf(row.url) !== -1) continue;
                seen.push(row.url);
                streams.push(toStream(row, streams.length, row.subtitles || []));
            }
            return streams;
        }).then(null, function () {
            return [];
        });
    } catch (e) {
        return Promise.resolve([]);
    }
}

async function getStreamsWithLogs(tmdbId, mediaType, season, episode) {
    const started = Date.now();
    dexterLog('info', 'provider.start', { tmdbId, mediaType, season, episode });
    try {
        const streams = await getStreams(tmdbId, mediaType, season, episode);
        const list = Array.isArray(streams) ? streams : [];
        dexterLog('info', 'candidates.found', { streams: list.length });
        dexterLog('info', 'provider.done', { tmdbId, mediaType, season, episode, streams: list.length, elapsedMs: Date.now() - started });
        return list;
    } catch (error) {
        dexterLog('error', 'provider.failed', { tmdbId, mediaType, season, episode, elapsedMs: Date.now() - started, error: error.message });
        return [];
    }
}

module.exports = { getStreams: getStreamsWithLogs };
