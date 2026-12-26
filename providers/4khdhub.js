/**
 * 4khdhub provider.
 * Scrape logic replaced with hexion.js (scripts/hexion.js).
 * Keeps the [4KHDHub] logging layer and drops streams whose worker subdomain
 * returned HTTP 403 (Google Drive "download quota exceeded" / file not found).
 */

// Worker subdomains observed returning HTTP 403 -> their streams are filtered out.
const FORBIDDEN_WORKER_HOSTS = new Set([
  "damp-surf-942c.yofaw535528352.workers.dev",
  "twilight-lake-88c1.falihog1983218.workers.dev",
  "icy-king-205d.nosise2528.workers.dev",
  "goldmines-cdn.picipa8782.workers.dev",
  "little-tooth-f1b3.tonoji6913.workers.dev",
  "wild-rice-0e72.sefawo38016842.workers.dev",
  "black-base-2521.terapiyo2275489.workers.dev",
  "purple-tooth-dbcf.voleje528933.workers.dev",
  "drive.jodise8832.workers.dev",
  "hubcloud.cloudflarenewcdn.workers.dev",
]);

function workerHostOf(url) {
  try {
    return new URL(String(url)).hostname.toLowerCase();
  } catch (error) {
    return "";
  }
}

function isForbiddenWorkerHost(url) {
  return FORBIDDEN_WORKER_HOSTS.has(workerHostOf(url));
}

function hexionGetStreams(tmdbId, mediaType, season, episode) {
    var BASE_URL = "https://4khdhub.lol";
    var TMDB_API = "https://api.themoviedb.org/3";
    var MEGA_API = "https://g.api.mega.co.nz/cs";
    var TMDB_KEY = (typeof TMDB_API_KEY !== "undefined" && TMDB_API_KEY) || "307b7b8ef035c6aa336900aef4e203bd";
    var MOBILE_UA = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36";
    var IS_TV = typeof setTimeout === "undefined" && typeof TextEncoder === "undefined" && typeof crypto === "undefined";
    var IS_SMART = String(fetch).indexOf("__nuvioNativeFetch") !== -1;
    var BLOCKING = IS_TV && !IS_SMART;
    var HEADERS = { "User-Agent": MOBILE_UA };
    var API_HEADERS = { "User-Agent": MOBILE_UA, "Accept": "application/json" };
    var runtimeMinutes = null;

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

    function request(url, options) {
        return Promise.resolve().then(function () { return fetch(url, options); }).then(null, function () { return null; });
    }

    function readText(res) {
        if (!res) return Promise.resolve("");
        return res.text().then(function (text) { return text || ""; }, function () { return ""; });
    }

    function fetchText(url, headers) {
        return request(url, { headers: headers || HEADERS }).then(readText);
    }

    function fetchPage(url, headers) {
        return request(url, { headers: headers || HEADERS }).then(function (res) {
            return readText(res).then(function (html) {
                return { url: (res && res.url) || url, html: html };
            });
        });
    }

    function parseJson(text) {
        try {
            return JSON.parse(text);
        } catch (e) {
            return null;
        }
    }

    function fetchJson(url, headers) {
        return request(url, { headers: headers || API_HEADERS }).then(function (res) {
            return res && res.ok ? readText(res).then(parseJson) : null;
        });
    }

    function getHeader(res, name) {
        return (res && res.headers && res.headers.get(name)) || "";
    }

    function decodeEntities(text) {
        var named = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " " };
        return String(text || "").replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, function (all, code) {
            var key = code.toLowerCase();
            if (key.charAt(0) === "#") {
                var num = key.charAt(1) === "x" ? parseInt(key.slice(2), 16) : parseInt(key.slice(1), 10);
                return num > 0 && num < 65536 ? String.fromCharCode(num) : all;
            }
            return Object.prototype.hasOwnProperty.call(named, key) ? named[key] : all;
        });
    }

    function decodeBase64(input) {
        var chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        var clean = String(input || "").replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
        var bytes = "";
        var buffer = 0;
        var bits = 0;
        if (!clean || clean.length % 4 === 1 || /[^A-Za-z0-9+\/]/.test(clean)) return "";
        for (var i = 0; i < clean.length; i++) {
            buffer = ((buffer << 6) | chars.indexOf(clean.charAt(i))) & 4095;
            bits += 6;
            if (bits >= 8) {
                bits -= 8;
                bytes += String.fromCharCode((buffer >> bits) & 255);
            }
        }
        try {
            return decodeURIComponent(bytes.replace(/[\s\S]/g, function (c) {
                return "%" + (c.charCodeAt(0) < 16 ? "0" : "") + c.charCodeAt(0).toString(16);
            }));
        } catch (e) {
            return bytes;
        }
    }

    function decodeParam(value) {
        try {
            return decodeURIComponent(value);
        } catch (e) {
            return value;
        }
    }

    function originOf(url) {
        var match = /^(https?:\/\/[^\/?#]+)/i.exec(url);
        return match ? match[1] : url;
    }

    function toAbsoluteUrl(url, base) {
        if (!url) return "";
        if (/^https?:\/\//i.test(url)) return url;
        if (url.indexOf("//") === 0) return "https:" + url;
        if (url.charAt(0) === "/") return originOf(base) + url;
        if (url.charAt(0) === "?") return base.split("?")[0] + url;
        return base.split("?")[0].replace(/[^\/]*$/, "") + url;
    }

    function getAttr(tag, name) {
        var match = new RegExp("\\s" + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s\"'>]+))", "i").exec(tag);
        return match ? decodeEntities(match[1] || match[2] || match[3] || "") : "";
    }

    function hasClass(tag, name) {
        return (" " + getAttr(tag, "class").replace(/\s+/g, " ") + " ").indexOf(" " + name + " ") !== -1;
    }

    function findElements(html, test) {
        var opener = /<([a-z][a-z0-9]*)\b(?:"[^"]*"|'[^']*'|[^<>"'])*>/gi;
        var found = [];
        var match = opener.exec(html);
        while (match) {
            if (test(match[0])) {
                var tags = new RegExp("<(/?)" + match[1] + "\\b[^<>]*>", "gi");
                var depth = 1;
                var inner = html.length;
                tags.lastIndex = opener.lastIndex;
                var next = tags.exec(html);
                while (next) {
                    depth += next[1] ? -1 : 1;
                    if (depth === 0) {
                        inner = next.index;
                        break;
                    }
                    next = tags.exec(html);
                }
                found.push({ tag: match[0], inner: html.slice(opener.lastIndex, inner) });
            }
            match = opener.exec(html);
        }
        return found;
    }

    function byClass(html, name) {
        return findElements(html, function (tag) { return hasClass(tag, name); });
    }

    function textOf(html) {
        return decodeEntities(String(html || "").replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
    }

    function firstText(html, name) {
        var list = byClass(html, name);
        return list.length ? textOf(list[0].inner) : "";
    }

    function anchorsOf(html) {
        var pattern = /(<a\b(?:"[^"]*"|'[^']*'|[^<>"'])*>)([\s\S]*?)<\/a>/gi;
        var list = [];
        var match = pattern.exec(html);
        while (match) {
            list.push({ href: getAttr(match[1], "href").trim(), id: getAttr(match[1], "id"), text: textOf(match[2]) });
            match = pattern.exec(html);
        }
        return list;
    }

    function normalizeTitle(value) {
        return String(value || "")
            .toLowerCase()
            .replace(/\([^)]*\)|\[[^\]]*\]/g, " ")
            .replace(/&/g, " and ")
            .replace(/['\u2019]/g, "")
            .replace(/[\s!-\/:-@\[-\x60{-~\u2013\u2014]+/g, " ")
            .trim();
    }

    function scoreTitleMatch(candidate, expected) {
        var a = normalizeTitle(candidate);
        var b = normalizeTitle(expected);
        if (!a || !b) return 0;
        if (a === b) return 2;
        return (a + " ").indexOf(b + " ") === 0 ? 1 : 0;
    }

    function isYearMatch(post, expectedYear) {
        return !post || !expectedYear || Math.abs(post - expectedYear) <= 1;
    }

    function fetchTmdbInfo(id, type) {
        var url = TMDB_API + "/" + type + "/" + id + "?api_key=" + TMDB_KEY + "&append_to_response=alternative_titles";
        return fetchJson(url).then(function (data) {
            if (!data) return null;
            var alt = data.alternative_titles || {};
            var extra = (alt.titles || alt.results || []).filter(function (item) {
                return item && /^(US|GB|IN)$/.test(item.iso_3166_1);
            }).map(function (item) { return item.title; });
            var titles = [data.title || data.name, data.original_title || data.original_name].concat(extra).filter(function (t, i, all) {
                return t && normalizeTitle(t) && all.indexOf(t) === i;
            }).slice(0, 4);
            var year = parseInt(String(data.release_date || data.first_air_date || "").slice(0, 4), 10) || 0;
            runtimeMinutes = type === "tv" ?
                ((data.episode_run_time && data.episode_run_time[0]) || (data.last_episode_to_air && data.last_episode_to_air.runtime) || null) :
                (data.runtime || null);
            return titles.length ? { titles: titles, year: year } : null;
        });
    }

    function parseCards(html) {
        return byClass(html, "movie-card").map(function (card) {
            var img = /<img\b[^<>]*>/i.exec(card.inner);
            var year = /\d{4}/.exec(firstText(card.inner, "movie-card-meta"));
            var url = toAbsoluteUrl(getAttr(card.tag, "href"), BASE_URL + "/");
            return {
                url: url,
                title: firstText(card.inner, "movie-card-title") || (img ? getAttr(img[0], "alt").trim() : ""),
                year: year ? parseInt(year[0], 10) : 0,
                isSeries: url.indexOf("-series-") !== -1
            };
        }).filter(function (card) { return card.url && card.title; });
    }

    function pickCard(cards, title, info, isTv) {
        var best = null;
        var bestScore = 0;
        cards.forEach(function (card) {
            var match = scoreTitleMatch(card.title, title);
            var close = isYearMatch(card.year, info.year);
            if (!match || (!isTv && card.isSeries)) return;
            if (!close && !(isTv && match === 2 && card.year > info.year)) return;
            if (match === 1 && card.year !== info.year) return;
            var score = match * 8 + (card.isSeries === isTv ? 4 : 0) + (card.year === info.year ? 2 : close ? 1 : 0);
            if (score > bestScore) {
                best = card;
                bestScore = score;
            }
        });
        return best;
    }

    function searchSite(info, isTv, index) {
        if (index >= info.titles.length) return Promise.resolve(null);
        var title = info.titles[index].replace(/\([^)]*\)|\[[^\]]*\]/g, " ").replace(/\s+/g, " ").trim() || info.titles[index];
        return fetchText(BASE_URL + "/?s=" + encodeURIComponent(title).replace(/%20/g, "+")).then(function (html) {
            var card = pickCard(parseCards(html), title, info, isTv);
            return card || searchSite(info, isTv, index + 1);
        });
    }

    function webLinks(html) {
        return anchorsOf(html).map(function (a) { return a.href; }).filter(function (href, i, all) {
            return /^http/.test(href) && href.indexOf("t.me") === -1 && all.indexOf(href) === i;
        });
    }

    function movieFiles(html) {
        return byClass(html, "download-item").map(function (item) {
            var name = firstText(item.inner, "file-title");
            var header = byClass(item.inner, "download-header")[0];
            var size = "";
            if (header) {
                if (!name) name = textOf(header.inner.replace(/<([a-z0-9]+)\b[^>]*>[\s\S]*?<\/\1>/gi, " "));
                byClass(header.inner, "badge").forEach(function (badge) {
                    if (!size && /\d\s*(GB|MB)/i.test(textOf(badge.inner))) size = textOf(badge.inner);
                });
            }
            var text = name + " " + (header ? textOf(header.inner) : "");
            return { name: name, text: text, size: size, links: webLinks(item.inner) };
        }).filter(function (file) { return file.links.length; });
    }

    function episodeFiles(html, target) {
        var section = findElements(html, function (tag) { return getAttr(tag, "id") === "episodes"; })[0];
        var files = [];
        if (!section) return files;
        byClass(section.inner, "season-item").forEach(function (group) {
            if (!hasClass(group.tag, "episode-item")) return;
            var match = /S(\d+)/i.exec(firstText(group.inner, "episode-title")) || /(\d+)/.exec(firstText(group.inner, "episode-number"));
            var groupSeason = match ? parseInt(match[1], 10) : 1;
            byClass(group.inner, "episode-download-item").forEach(function (item) {
                var name = firstText(item.inner, "episode-file-title");
                var found = /(\d+)/.exec(firstText(item.inner, "badge-psa")) || /E(\d+)/i.exec(name);
                if (!found) return;
                var links = webLinks(byClass(item.inner, "episode-links").map(function (box) { return box.inner; }).join(""));
                if (!links.length) return;
                var text = name + " " + textOf(item.inner.replace(/<a\b[\s\S]*?<\/a>/gi, " "));
                files.push({
                    season: groupSeason,
                    episode: parseInt(found[1], 10),
                    name: name,
                    text: text,
                    size: firstText(item.inner, "badge-size"),
                    links: links
                });
            });
        });
        return selectEpisode(files, target);
    }

    function selectEpisode(files, target) {
        var wanted = target;
        if (target.position != null) {
            var keys = files.filter(function (f) { return f.season >= 2; })
                .sort(function (a, b) { return a.season - b.season || a.episode - b.episode; })
                .filter(function (f, i, all) {
                    return i === 0 || f.season !== all[i - 1].season || f.episode !== all[i - 1].episode;
                });
            wanted = keys[target.position];
            if (!wanted) return [];
        }
        return files.filter(function (f) { return f.season === wanted.season && f.episode === wanted.episode; });
    }

    function fetchTarget(query) {
        var plain = { season: query.season, episode: query.episode };
        if (query.id !== "65942") return Promise.resolve(plain);
        return fetchJson(TMDB_API + "/tv/" + query.id + "?api_key=" + TMDB_KEY).then(function (show) {
            var seasons = ((show && show.seasons) || []).map(function (s) { return s.season_number; }).filter(function (n) { return n > 0; });
            return runAll(seasons, function (n) {
                return fetchJson(TMDB_API + "/tv/" + query.id + "/season/" + n + "?api_key=" + TMDB_KEY);
            }).then(function (lists) {
                if (!lists.length || lists.some(function (l) { return !l || !l.episodes; })) return null;
                var all = lists.reduce(function (sum, l) { return sum.concat(l.episodes); }, []).sort(function (a, b) {
                    return a.season_number - b.season_number || a.episode_number - b.episode_number;
                });
                for (var i = 0; i < all.length; i++) {
                    if (all[i].season_number === query.season && all[i].episode_number === query.episode) {
                        return i < 25 ? { season: 1, episode: i + 1 } : { position: i - 25 };
                    }
                }
                return null;
            });
        });
    }

    function parseSizeToBytes(text) {
        var match = /(\d+(?:\.\d+)?)\s*(TB|GB|MB|KB)/i.exec(text || "");
        if (!match) return 0;
        var power = { KB: 1, MB: 2, GB: 3, TB: 4 }[match[2].toUpperCase()];
        return Math.round(parseFloat(match[1]) * Math.pow(1024, power));
    }

    function resolutionOf(text) {
        var match = /(2160p|1440p|1080p|720p|576p|480p|360p)/i.exec(text);
        if (match) return match[1].toLowerCase();
        return /\b4K\b|UHD/i.test(text) ? "2160p" : "";
    }

    function makeRow(file, server, url, referer) {
        var link = String(url || "").trim().replace(/ /g, "%20");
        if (!/^https?:\/\/[^\s]+$/i.test(link)) return [];
        return [{
            server: server,
            url: link,
            referer: referer || "",
            text: file.text.toLowerCase(),
            resolution: resolutionOf(file.name) || resolutionOf(file.text),
            size: file.size,
            bytes: parseSizeToBytes(file.size)
        }];
    }

    function decodeGreen(url) {
        return fetchText(url, { "User-Agent": MOBILE_UA, "Referer": BASE_URL + "/" }).then(function (body) {
            var match = /s\('o','([^']+)'/.exec(body);
            if (!match) return "";
            var rotated = decodeBase64(decodeBase64(match[1])).replace(/[a-z]/gi, function (c) {
                var base = c <= "Z" ? 65 : 97;
                return String.fromCharCode((c.charCodeAt(0) - base + 13) % 26 + base);
            });
            var data = parseJson(decodeBase64(rotated));
            return data && data.o ? decodeBase64(data.o) : "";
        });
    }

    function probe(url, headers) {
        var options = { headers: { "User-Agent": MOBILE_UA, "Range": "bytes=0-0" }, redirect: "manual" };
        if (headers) options.headers.Referer = headers.Referer;
        return request(url, options).then(function (res) {
            if (!res) return "";
            var location = getHeader(res, "location");
            return location ? toAbsoluteUrl(location, url) : res.url || url;
        });
    }

    function resolveFinalUrl(url, hops, stop) {
        return probe(url).then(function (next) {
            if (!next || next === url || hops >= 6 || /\.(mkv|mp4)(\?|$)/i.test(next) || (stop && next.indexOf(stop) !== -1)) return next;
            return resolveFinalUrl(next, hops + 1, stop);
        });
    }

    function t3(file, href) {
        return resolveFinalUrl(href, 0).then(function (direct) {
            return direct === href ? [] : makeRow(file, "T3", direct);
        });
    }

    function tenGbps(file, href) {
        return resolveFinalUrl(href, 0, "link=").then(function (found) {
            var url = found || href;
            var at = url.indexOf("link=");
            if (at !== -1) url = decodeParam(url.slice(at + 5));
            if (url === href && !/googleusercontent|\.(mkv|mp4)(\?|$)/i.test(url)) return [];
            return makeRow(file, "10Gbps", url);
        });
    }

    function gdrive(file, href) {
        var url = href;
        if (/drive\.google/i.test(href)) {
            var id = /\/file\/d\/([A-Za-z0-9_-]+)/.exec(href) || /[?&]id=([A-Za-z0-9_-]+)/.exec(href);
            if (id) url = "https://drive.usercontent.google.com/download?id=" + id[1] + "&export=download&confirm=t";
        }
        return makeRow(file, "GDrive", url);
    }

    function watch(file, href) {
        var match = /[?&]u=([^&]+)/.exec(href);
        var real = match ? decodeBase64(decodeParam(match[1])) : "";
        return real.indexOf("googleusercontent") !== -1 ? [] : makeRow(file, "Watch", real);
    }

    function pixel(file, href) {
        var match = /\/(?:u|file)\/([A-Za-z0-9]+)/i.exec(href);
        if (!match || match[1].toLowerCase() === "negn6f") return [];
        var host = /pixeldrain\.com/i.test(href) ? "https://pixeldrain.com" : "https://pixeldrain.dev";
        return fetchJson(host + "/api/file/" + match[1] + "/info").then(function (info) {
            if (!info || info.can_download === false) return [];
            if (info.size != null && !(Number(info.size) > 0)) return [];
            return makeRow(file, "Pixel", host + "/api/file/" + match[1], host + "/");
        });
    }

    function buzz(file, href) {
        var last = href.replace(/\/+$/, "").split("/").pop();
        var found = /^[a-z0-9]{8,20}$/i.test(last) ? null : /([a-z0-9]{8,20})\/?(?:\?[^\/]*)?$/i.exec(href);
        var id = found ? found[1] : last;

        return fetchPage(originOf(href) + "/" + id, { "User-Agent": MOBILE_UA }).then(function (landing) {
            var page = landing.html;
            var base = originOf(landing.url);
            var pageUrl = base + "/" + id;
            var link = /<a[^>]*hx-get=["']([^"']*download[^"']*)["']/i.exec(page) || /href=["']([^"']*\/download[^"']*)["']/i.exec(page);
            if (!link) return [];
            var value = decodeEntities(link[1]);
            var token = /^http/.test(value) ? value : base + "/" + value.replace(/^\/+/, "");
            var headers = {
                "User-Agent": MOBILE_UA,
                "HX-Request": "true",
                "HX-Current-URL": pageUrl,
                "Sec-Fetch-Dest": "empty",
                "Sec-Fetch-Mode": "cors",
                "Sec-Fetch-Site": "same-origin",
                "Accept": "*/*",
                "Referer": pageUrl,
                "Range": "bytes=0-0"
            };
            return request(token, { headers: headers, redirect: "manual" }).then(function (res) {
                var direct = getHeader(res, "hx-redirect") || getHeader(res, "location");
                if (/^http/.test(direct)) return makeRow(file, "Buzz", direct);
                return readText(res).then(function (text) {
                    var urls = text.match(/https?:\/\/[^\s"'<>]+/g) || [];
                    for (var i = 0; i < urls.length; i++) {
                        if (/download/i.test(urls[i]) || /\.(mkv|mp4|avi|webm|m4v|ts)(\?|$)/i.test(urls[i])) return makeRow(file, "Buzz", urls[i]);
                    }
                    return [];
                });
            });
        });
    }

    function mgt(file, href) {
        var handle = href.replace(/\/+$/, "").split("/").pop();
        var options = {
            method: "POST",
            headers: { "User-Agent": MOBILE_UA, "Content-Type": "application/json" },
            body: "[{\"a\":\"f\",\"c\":1,\"r\":1}]"
        };
        return request(MEGA_API + "?x=" + handle, options).then(readText).then(function (text) {
            var data = parseJson(text);
            var nodes = (data && data[0] && data[0].f) || [];
            var best = null;
            for (var i = 0; i < nodes.length; i++) {
                var node = nodes[i];
                if (node && node.t === 0 && node.h && (!best || Number(node.s || 0) > Number(best.s || 0))) best = node;
            }
            if (!best) return [];
            var url = MEGA_API + "/g?x=" + handle + "&n=" + best.h + "&fn=video.mkv";
            return probe(url, { Referer: "https://transfer.it/" }).then(function (direct) {
                return direct === url || direct.indexOf("transfer.it") !== -1 ? [] : makeRow(file, "Mega", direct);
            });
        });
    }

    function pickButton(file, text, href) {
        var label = text.toLowerCase();
        var link = href.toLowerCase();
        if (!/^http/.test(href) || !/^(download|watch)/.test(label)) return [];
        if (/telegram|zipdisk|tbox/.test(label) || /\.zip$/.test(link.split("?")[0])) return [];
        if (link.indexOf("/drive/zd/") !== -1 || link.indexOf("pixel.hubcloud") !== -1) return [];
        if (label.indexOf("t3") !== -1 || link.indexOf("t3dl.php") !== -1) return t3(file, href);
        if (label.indexOf("10gbps") !== -1 || link.indexOf("gpdl") !== -1) return tenGbps(file, href);
        if (link.indexOf("drive.google") !== -1 || link.indexOf("googleusercontent") !== -1) return gdrive(file, href);
        if (label.indexOf("fslv2") !== -1) return makeRow(file, "FSLv2", href);
        if (label.indexOf("fsl") !== -1) return makeRow(file, "FSL", href);
        if (label.indexOf("buzz") !== -1) return buzz(file, href);
        if (label.indexOf("mgt") !== -1 || link.indexOf("transfer.it") !== -1) return mgt(file, href);
        if (label.indexOf("pixel") !== -1 || link.indexOf("pixeldrain") !== -1) return pixel(file, href);
        if (label.indexOf("download file") !== -1) return makeRow(file, "HubCloud", href);
        if (label.indexOf("watch") === 0) return watch(file, href);
        return [];
    }

    function parseJsPixel(html) {
        var vars = {};
        var out = {};
        var declared = /var\s+([A-Za-z_]\w*)\s*=\s*["']([^"']+)["']/g;
        var byVariable = /getElementById\(\s*["']([^"']+)["']\s*\)\s*\.\s*href\s*=\s*([A-Za-z_]\w*)/g;
        var byValue = /getElementById\(\s*["']([^"']+)["']\s*\)\s*\.\s*href\s*=\s*["']([^"']+)["']/g;
        var match = declared.exec(html);
        var fallback = "";
        while (match) {
            vars["$" + match[1]] = match[2];
            if (/pixeldrain/i.test(match[2])) {
                if (match[1].indexOf("pxl") === 0) out["$" + match[1]] = match[2];
                if (!fallback) fallback = match[2];
            }
            match = declared.exec(html);
        }
        if (!out.$pxl && fallback) out.$pxl = fallback;
        match = byVariable.exec(html);
        while (match) {
            if (vars["$" + match[2]]) out["$" + match[1]] = vars["$" + match[2]];
            match = byVariable.exec(html);
        }
        match = byValue.exec(html);
        while (match) {
            out["$" + match[1]] = match[2];
            match = byValue.exec(html);
        }
        return out;
    }

    function readButtons(file, html) {
        var live = parseJsPixel(html);
        var seen = {};
        var picks = [];
        anchorsOf(html).forEach(function (a) {
            var href = a.href;
            if (live["$" + a.id]) href = live["$" + a.id];
            else if (a.id.indexOf("pxl") === 0 || href.toLowerCase().indexOf("negn6f") !== -1) href = live.$pxl || href;
            if (!href || seen["$" + href]) return;
            seen["$" + href] = true;
            picks.push({ text: a.text, href: href });
        });
        return runAll(picks, function (pick) {
            return pickButton(file, pick.text, pick.href);
        }).then(function (lists) {
            return lists.reduce(function (all, list) { return all.concat(list || []); }, []);
        });
    }

    function hubCloud(file, url) {
        return fetchPage(url).then(function (drive) {
            var button = anchorsOf(drive.html).filter(function (a) { return a.id === "download"; })[0];
            var script = /var url\s*=\s*'([^']+)'/.exec(drive.html);
            var gamer = button && /^http/.test(button.href) ? button.href : script ? script[1] : "";
            if (!gamer) return [];
            return fetchText(gamer, { "User-Agent": MOBILE_UA, "Referer": drive.url }).then(function (html) {
                return readButtons(file, html);
            });
        });
    }

    function tzHeader() {
        var minutes = -new Date().getTimezoneOffset();
        var abs = Math.abs(minutes);
        return (minutes < 0 ? "-" : "+") + Math.floor(abs / 60) + "." + (abs % 60 < 10 ? "0" : "") + abs % 60;
    }

    function readLanding(file, url, referer) {
        return fetchText(url, { "User-Agent": MOBILE_UA, "Referer": referer }).then(function (html) {
            var rows = [];
            anchorsOf(html).forEach(function (a) {
                var href = toAbsoluteUrl(a.href, url);
                if (!/^http/.test(href) || href.indexOf("hubdrive.blog") !== -1) return;
                var isButton = /^(download here|try instant)/i.test(a.text);
                if (!isButton && !/workers\.dev|\.r2\.dev|r2\.cloudflarestorage\.com|data\.gd/i.test(href)) return;
                rows = rows.concat(makeRow(file, /workers\.dev/i.test(href) ? "gDrive" : "HubDrive", href));
            });
            return rows;
        });
    }

    function hubDriveInstant(file, pageUrl, downId) {
        var match = /\/file\/([A-Za-z0-9]+)/.exec(pageUrl);
        var id = downId || (match ? match[1] : "");
        if (!id) return Promise.resolve([]);
        var options = {
            method: "POST",
            headers: {
                "User-Agent": MOBILE_UA,
                "Content-Type": "application/x-www-form-urlencoded",
                "X-Requested-With": "XMLHttpRequest",
                "X-Tz": tzHeader(),
                "Referer": pageUrl
            },
            body: "id=" + encodeURIComponent(id)
        };
        return request(originOf(pageUrl) + "/ajax.php?ajax=direct-download", options).then(readText).then(function (text) {
            var data = parseJson(text);
            if (!data || String(data.code) !== "200") return [];
            var path = typeof data.file === "string" ? data.file : "";
            var name = /[?&]n=([^&]+)/.exec(path);
            var isZip = name && /\.zip$/i.test(decodeBase64(decodeParam(name[1])));
            var gd = (data.data && typeof data.data.gd === "string" && data.data.gd) || "";
            var direct = /googleusercontent|drive\.google/.test(gd) ? [] : makeRow(file, "HubDrive", gd);
            if (!path || isZip) return direct;
            return readLanding(file, toAbsoluteUrl(path, originOf(pageUrl) + "/"), pageUrl).then(function (rows) {
                return rows.concat(direct);
            });
        });
    }

    function hubDrive(file, url, openDrive) {
        return fetchPage(url).then(function (page) {
            if (!page.html) return null;
            var cloud = anchorsOf(page.html).filter(function (a) {
                return a.href.indexOf("hubcloud") !== -1 && a.href.indexOf("/drive/") !== -1;
            })[0];
            var node = findElements(page.html, function (tag) { return getAttr(tag, "id") === "down-id"; })[0];
            var branches = [
                function () { return hubDriveInstant(file, page.url, node ? textOf(node.inner) : ""); },
                function () { return openDrive(file, cloud ? cloud.href : ""); }
            ];
            return runAll(branches, function (branch) { return branch(); }).then(function (parts) {
                return { file: file, rows: parts[0] || [], drive: parts[1] };
            });
        });
    }

    function resolveLink(job, openDrive) {
        var direct = job.link.indexOf("hubcloud") !== -1 || job.link.indexOf("hubdrive") !== -1;
        return (direct ? Promise.resolve(job.link) : decodeGreen(job.link)).then(function (target) {
            if (target.indexOf("hubdrive") !== -1) return hubDrive(job.file, target, openDrive);
            return openDrive(job.file, target).then(function (drive) {
                return { file: job.file, rows: [], drive: drive };
            });
        });
    }

    function resolveFiles(files) {
        var opened = {};
        var jobs = files.reduce(function (all, file) {
            return all.concat(file.links.map(function (link) { return { file: file, link: link }; }));
        }, []);

        function openDrive(file, url) {
            if (url.indexOf("hubcloud") === -1) return Promise.resolve(null);
            var id = /\/(?:drive|file)\/([A-Za-z0-9]+)/.exec(url);
            var key = "$" + (id ? id[1] : url);
            if (!opened[key]) opened[key] = hubCloud(file, url).then(null, function () { return []; });
            return opened[key].then(function (rows) { return { key: key, rows: rows }; });
        }

        return runAll(jobs, function (job) {
            return resolveLink(job, openDrive);
        }).then(function (found) {
            var seen = {};
            return found.filter(Boolean).reduce(function (all, entry) {
                var drive = entry.drive;
                var rows = all.concat(entry.rows);
                if (!drive || seen[drive.key]) return rows;
                seen[drive.key] = true;
                return drive.rows.reduce(function (list, row) {
                    return list.concat(makeRow(entry.file, row.server, row.url, row.referer));
                }, rows);
            }, []);
        });
    }

    function buildSortTag(score) {
        var bits = Math.max(0, 11099 - score).toString(2);
        while (bits.length < 20) bits = "0" + bits;
        return bits.split("").map(function (bit) { return bit === "1" ? "\uFEFF" : "\u200B"; }).join("");
    }

    function formatBitrate(bytes, minutes) {
        if (!bytes || !minutes) return "";
        return ((bytes * 8) / (minutes * 60) / 1000000).toFixed(1) + " Mbps";
    }

    function enrichMetadata(src, qualityStr, serverLabel, sizeStr, sizeBytes) {
        var bullet = " \u2022 ";

        var R51 = "5[.\\s]?1";
        var R71 = "7[.\\s]?1";
        var AUDIO_TABLE = [
            [new RegExp("ddp.?" + R51 + ".*truehd.*" + R71 + "|truehd.*" + R71 + ".*ddp.?" + R51, "i"), "DDP 5.1 + TrueHD 7.1"],
            [new RegExp("ddp.?" + R51 + ".*ddp.?" + R71 + "|ddp.?" + R71 + ".*ddp.?" + R51, "i"), "DDP 5.1 + DDP 7.1"],
            [new RegExp("ddp.?" + R51 + ".*aac.?" + R71 + "|aac.?" + R71 + ".*ddp.?" + R51, "i"), "DDP 5.1 + AAC 7.1"],
            [new RegExp("ddp.?" + R51, "i"), "DDP 5.1"],
            [/truehd/i, "TrueHD 7.1"],
            [new RegExp("aac.*" + R71 + "|" + R71 + ".*aac", "i"), "AAC 7.1"],
            [/aac/i, "AAC 5.1"]
        ];
        var LANGUAGE_PATTERNS = [
            [/\b(?:english|eng)\b/i, "English"],
            [/\bhindi\b/i, "Hindi"],
            [/\btamil\b/i, "Tamil"],
            [/\btelugu\b/i, "Telugu"],
            [/\bmalayalam\b/i, "Malayalam"],
            [/\bkannada\b/i, "Kannada"],
            [/\b(?:bengali|bangla)\b/i, "Bengali"],
            [/\bpunjabi\b/i, "Punjabi"],
            [/\bmarathi\b/i, "Marathi"]
        ];

        var langParts = [];
        for (var i = 0; i < LANGUAGE_PATTERNS.length; i++) {
            if (LANGUAGE_PATTERNS[i][0].test(src)) langParts.push(LANGUAGE_PATTERNS[i][1]);
        }

        var source = "WEB-DL";
        var isRemux = false;
        if (/\bremux\b/i.test(src)) {
            source = "Blu-ray";
            isRemux = true;
        } else if (/\bblu[-\s]?ray\b/i.test(src)) {
            source = "Blu-ray";
        } else if (/\b(?:webrip|hdrip)\b/i.test(src)) {
            source = "WEB-Rip";
        }

        var isImax = /\bimax\b/i.test(src);
        var bit10Tag = /\b10[\s-]?bit\b/i.test(src) ? "10Bit" : "";
        var dvTag = /\b(?:dv|dolby[\s-]?vision)\b/i.test(src) ? "DV" : "";

        var hdrTag = "";
        if (/\b(?:hdr10\+|hdr10p)\b/i.test(src)) hdrTag = "HDR10+";
        else if (/\bhdr10\b/i.test(src)) hdrTag = "HDR10";
        else if (/\bhdr\b/i.test(src)) hdrTag = "HDR";
        else if (/\bsdr\b/i.test(src)) hdrTag = "SDR";

        var codec = /\b(?:hevc|x265|h\.?265)\b/i.test(src) ? "H.265" : "H.264";

        var audio = "";
        for (var j = 0; j < AUDIO_TABLE.length; j++) {
            if (AUDIO_TABLE[j][0].test(src)) {
                audio = AUDIO_TABLE[j][1];
                break;
            }
        }
        if (/\batmos\b/i.test(src)) audio = audio ? audio + " Atmos" : "Atmos";

        var title = ["4kHdHub", qualityStr, sizeStr].filter(Boolean).join(bullet);

        var langLine = langParts.length ? [String(qualityStr || "").toUpperCase()].concat(langParts).filter(Boolean).join(bullet) : "";
        var sourceLine = [source, isRemux && "REMUX", isImax && "IMAX", serverLabel, formatBitrate(sizeBytes, runtimeMinutes)].filter(Boolean).join(bullet);
        var techLine = [bit10Tag, dvTag, hdrTag, codec, audio].filter(Boolean).join(bullet);

        return { title: title, quality: [langLine, sourceLine, techLine].filter(Boolean).join("\n") };
    }

    function rank(rows) {
        var seen = {};
        var sorted = rows.map(function (row, i) { return { row: row, i: i }; }).sort(function (a, b) {
            return (parseInt(b.row.resolution, 10) || 0) - (parseInt(a.row.resolution, 10) || 0) ||
                b.row.bytes - a.row.bytes ||
                a.i - b.i;
        }).filter(function (entry) {
            if (seen["$" + entry.row.url]) return false;
            seen["$" + entry.row.url] = true;
            return true;
        });
        return sorted.map(function (entry, position) { return toStream(entry.row, sorted.length - position); });
    }

    function toStream(row, score) {
        var tag = IS_SMART || (IS_TV && mediaType === "tv") ? "" : buildSortTag(score);
        var meta = enrichMetadata(row.text, row.resolution, row.server, row.size, row.bytes);
        var stream = {
            name: tag + meta.title,
            title: tag + meta.title,
            url: row.url,
            quality: meta.quality,
            headers: { "User-Agent": MOBILE_UA }
        };
        if (row.referer) stream.headers.Referer = row.referer;
        return stream;
    }

    try {
        var query = buildQuery();
        if (!query) return Promise.resolve([]);
        var isTv = query.type === "tv";

        return fetchTmdbInfo(query.id, query.type).then(function (info) {
            if (!info) return [];
            return searchSite(info, isTv, 0).then(function (card) {
                if (!card) return [];
                return fetchText(card.url).then(function (html) {
                    if (!html) return [];
                    if (!isTv) return resolveFiles(movieFiles(html)).then(rank);
                    return fetchTarget(query).then(function (target) {
                        if (!target) return [];
                        return resolveFiles(episodeFiles(html, target)).then(rank);
                    });
                });
            });
        }).then(null, function () { return []; });
    } catch (e) {
        return Promise.resolve([]);
    }
}

function getStreams(tmdbId, type, season, episode) {
  console.log(`[4KHDHub] Start tmdb=${tmdbId} type=${type} season=${season} episode=${episode}`);
  return Promise.resolve()
    .then(() => hexionGetStreams(tmdbId, type, season, episode))
    .then((streams) => {
      const list = Array.isArray(streams) ? streams : [];
      console.log(`[4KHDHub] Found ${list.length} raw stream(s)`);
      let dropped = 0;
      const kept = list.filter((stream) => {
        if (stream && isForbiddenWorkerHost(stream.url)) {
          dropped += 1;
          console.log(`[4KHDHub] Dropped blacklisted 403 host: ${workerHostOf(stream.url)}`);
          return false;
        }
        return true;
      });
      console.log(`[4KHDHub] Returning ${kept.length} stream(s) (dropped ${dropped} blacklisted)`);
      return kept;
    })
    .catch((error) => {
      console.log(`[4KHDHub] Error: ${error && error.message}`);
      return [];
    });
}

module.exports = { get4KHDHubStreams: getStreams, getStreams };
