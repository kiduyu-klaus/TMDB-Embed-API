const { fetch } = require('../utils/providerFetch');
const { config } = require('../utils/config');
const proxy = require('../utils/providerProxy').createProviderProxy({
    provider: 'Superstream',
    config,
    settingKey: 'superstreamProxyEnabled',
    bypassOrigins: ['https://api.themoviedb.org']
});

function getStreams(tmdbId, mediaType, season, episode) {
    var BASE_URL = "https://vidnest.fun";
    var API_BASE = "https://promox.vidnest.fun";
    var REFERER = BASE_URL + "/";
    var USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36";
    var IS_TV = typeof setTimeout === "undefined" && typeof TextEncoder === "undefined" && typeof crypto === "undefined";
    var SERVERS = [
        { type: "lamda", displayName: "Lamda", movieBase: "/ophim/movie", tvBase: "/ophim/tv" },
        { type: "zeta", displayName: "Zeta", movieBase: "/nextgencloudfabric/movie", tvBase: "/nextgencloudfabric/tv" },
        { type: "filxer", displayName: "Filxer", movieBase: "/rogflix/movie", tvBase: "/rogflix/tv" },
        { type: "ophim", displayName: "Ophim", movieBase: "/primesrc/movie", tvBase: "/primesrc/tv", embed: "vidara" },
        { type: "prime", displayName: "Prime", movieBase: "/primesrc/movie", tvBase: "/primesrc/tv", embed: "luluvdoo" },
        { type: "alfa", displayName: "Alfa", movieBase: "/primesrc/movie", tvBase: "/primesrc/tv", embed: "voe" },
        { type: "beta", displayName: "Beta", movieBase: "/flixhq/movie", tvBase: "/flixhq/tv" },
        { type: "sigma", displayName: "Sigma", movieBase: "/hollymoviehd", tvBase: "/hollymoviehd" },
        { type: "gama", displayName: "Gama", movieBase: "/vidzee/movie", tvBase: "/vidzee/tv" },
        { type: "catflix", displayName: "Catflix", movieBase: "/yflix/movie", tvBase: "/yflix/tv" },
        { type: "hexa", displayName: "Hexa", movieBase: "/vidlink/movie", tvBase: "/vidlink/tv" },
        { type: "delta", displayName: "Delta", movieBase: "/allmovies/movie", tvBase: "/allmovies/tv" }
    ];
    var MEGACLOUD_BASE = "https://megacloud.animanga.fun";
    var UPCLOUD_BASE = "https://upcloud.animanga.fun";
    var VIDPROXY_BASES = [
        "https://vidproxy.earn-2.workers.dev",
        "https://vidproxy.earn-3.workers.dev",
        "https://vidproxy.earn-4.workers.dev",
        "https://vidproxy.earn-5.workers.dev",
        "https://vidproxy.earn-6.workers.dev",
        "https://vidproxy.earn-9.workers.dev",
        "https://vidproxy.earn-10.workers.dev",
        "https://vidproxy.earn-11.workers.dev",
        "https://vidproxy.earn-14.workers.dev"
    ];
    var VIDRIFT_BASES = [
        "https://vidrift-cf.earn-2.workers.dev",
        "https://vidrift-cf.earn-3.workers.dev",
        "https://vidrift-cf.earn-4.workers.dev",
        "https://vidrift-cf.earn-5.workers.dev",
        "https://vidrift-cf.earn-6.workers.dev",
        "https://vidrift-cf.earn-9.workers.dev",
        "https://vidrift-cf.earn-10.workers.dev",
        "https://vidrift-cf.earn-11.workers.dev",
        "https://vidrift-cf.earn-14.workers.dev"
    ];
    var vidriftIndex = Math.floor(Math.random() * VIDRIFT_BASES.length);
    var WYZIE_KEY = "wyzie-bdc33980f1590134693cda293930eade";
    var API_TIMEOUT_MS = 6000;
    var STREAM_TIMEOUT_MS = 4000;
    var SERVER_SUCCESS_GRACE_MS = 3000;
    var SUBTITLE_ORDER = [
        "english", "hindi", "urdu", "arabic", "bengali", "tamil", "telugu", "malayalam",
        "indonesian", "malay", "spanish", "french", "portuguese", "brazilian", "turkish"
    ];
    var LANGUAGE_ALIASES = {
        "en": "english", "eng": "english",
        "hi": "hindi", "hin": "hindi",
        "ur": "urdu", "urd": "urdu",
        "ar": "arabic", "ara": "arabic",
        "bn": "bengali", "ben": "bengali",
        "ta": "tamil", "tam": "tamil",
        "te": "telugu", "tel": "telugu",
        "ml": "malayalam", "mal": "malayalam",
        "id": "indonesian", "ind": "indonesian",
        "ms": "malay", "may": "malay", "msa": "malay",
        "es": "spanish", "spa": "spanish",
        "fr": "french", "fra": "french", "fre": "french",
        "pt": "portuguese", "por": "portuguese",
        "pt-br": "brazilian", "pt_br": "brazilian",
        "tr": "turkish", "tur": "turkish"
    };
    var LANG_LABELS = {
        "original": "Original Audio",
        "latin american spanish": "Espa\u00f1ol [Latino]",
        "brazilian portuguese": "Portugu\u00eas [Brasil]"
    };
    var PRIMES = [];
    for (var n = 2; PRIMES.length < 64; n++) {
        if (PRIMES.every(function (prime) { return n % prime; })) PRIMES.push(n);
    }
    var SHA256_K = PRIMES.map(function (prime) { return (Math.pow(prime, 1 / 3) * 4294967296) | 0; });
    var SHA256_INIT = PRIMES.slice(0, 8).map(function (prime) { return (Math.pow(prime, 0.5) * 4294967296) | 0; });
    var aesSboxCache = null;

    mediaType = String(mediaType || "").toLowerCase().trim();
    if (mediaType === "series" || mediaType === "show" || mediaType === "other") mediaType = "tv";

    function buildQuery(id, type, seasonValue, episodeValue) {
        if (!/^\d+$/.test(String(id))) return null;
        if (type !== "movie" && type !== "tv") return null;
        if (type === "tv" && (seasonValue == null || episodeValue == null)) return null;
        return { id: id, isMovie: type === "movie", type: type, season: seasonValue, episode: episodeValue };
    }

    function runAll(list, fn) {
        if (!IS_TV) {
            return Promise.all(list.map(function (item) {
                return Promise.resolve().then(function () { return fn(item); }).then(null, function () { return null; });
            }));
        }
        var results = [];
        return list.reduce(function (chain, item) {
            return chain
                .then(function () { return fn(item); })
                .then(function (r) { results.push(r); }, function () { results.push(null); });
        }, Promise.resolve()).then(function () { return results; });
    }

    function guard(task, fallback) {
        try {
            return task();
        } catch (e) {
            return fallback(e);
        }
    }

    function fetchText(url, headers, timeoutMs, externalSignal) {
        return Promise.resolve().then(function () {
            var options = { headers: headers };
            var timer = null;
            var signals = [];
            if (timeoutMs && typeof AbortController !== "undefined") {
                var controller = new AbortController();
                signals.push(controller.signal);
                timer = setTimeout(function () { controller.abort(); }, timeoutMs);
            }
            if (externalSignal) signals.push(externalSignal);
            if (signals.length === 1) {
                options.signal = signals[0];
            } else if (signals.length > 1) {
                if (typeof AbortSignal !== "undefined" && typeof AbortSignal.any === "function") {
                    options.signal = AbortSignal.any(signals);
                } else {
                    var combined = new AbortController();
                    signals.forEach(function (signal) {
                        if (signal.aborted) combined.abort();
                        else signal.addEventListener("abort", function () { combined.abort(); }, { once: true });
                    });
                    options.signal = combined.signal;
                }
            }
            var clearTimer = function () {
                if (timer) {
                    clearTimeout(timer);
                    timer = null;
                }
            };
            return fetch(url, options).then(function (response) {
                return response.text().then(function (text) {
                    clearTimer();
                    return {
                        status: response.status,
                        statusText: response.statusText || "",
                        ok: response.ok,
                        getHeader: function (name) {
                            return (response.headers && typeof response.headers.get === "function" && response.headers.get(name)) || "";
                        },
                        text: text
                    };
                }, function () {
                    clearTimer();
                    return null;
                });
            }, function () {
                clearTimer();
                return null;
            });
        });
    }

    function fetchJson(url, headers, timeoutMs) {
        return fetchText(url, headers, timeoutMs).then(function (response) {
            if (!response || !response.ok) return null;
            return guard(function () {
                return JSON.parse(response.text);
            }, function () {
                return null;
            });
        });
    }

    function sanitizeHeaders(rawHeaders) {
        var headers = {};
        var source = rawHeaders || {};
        Object.keys(source).forEach(function (rawName) {
            var name = String(rawName).trim();
            var value = source[rawName];
            if (!name || value == null || typeof value === "object") return;
            if (/^(connection|accept|accept-encoding|host|content-length|range)$/i.test(name)) return;
            var normalizedValue = String(value).trim();
            if (normalizedValue) headers[name] = normalizedValue;
        });
        if (headers.Origin) headers.Origin = headers.Origin.replace(/\/+$/, "");
        if (!headers["User-Agent"]) headers["User-Agent"] = USER_AGENT;
        return headers;
    }

    function fromCodePoint(codePoint) {
        if (codePoint > 0x10FFFF) throw new RangeError("code point");
        if (codePoint <= 0xFFFF) return String.fromCharCode(codePoint);
        var offset = codePoint - 0x10000;
        return String.fromCharCode(0xD800 + (offset >> 10), 0xDC00 + (offset & 0x3FF));
    }

    function decodeUtf8(bytes) {
        var parts = [];
        for (var index = 0; index < bytes.length;) {
            var first = bytes[index++];
            var extra = first < 0x80 ? 0 : first < 0xE0 ? 1 : first < 0xF0 ? 2 : 3;
            var codePoint = extra ? first & (0x3F >> extra) : first;
            for (var k = 0; k < extra; k++) codePoint = (codePoint << 6) | (bytes[index++] & 0x3F);
            parts.push(fromCodePoint(codePoint));
        }
        return parts.join("");
    }

    function decodeBase64(encoded, alphabet) {
        var bytes = [];
        var bitBuffer = 0;
        var bitCount = 0;
        for (var index = 0; index < encoded.length; index++) {
            var value = alphabet.indexOf(encoded.charAt(index));
            if (value < 0) continue;
            bitBuffer = ((bitBuffer << 6) | value) & 0xFFFFFF;
            bitCount += 6;
            if (bitCount >= 8) {
                bitCount -= 8;
                bytes.push((bitBuffer >> bitCount) & 255);
            }
        }
        return bytes;
    }

    function sha256(input) {
        var message = input.concat([0x80]);
        while (message.length % 64 !== 56) message.push(0);
        var bitLength = input.length * 8;
        message.push(0, 0, 0, 0, (bitLength >>> 24) & 255, (bitLength >>> 16) & 255, (bitLength >>> 8) & 255, bitLength & 255);

        var rotateRight = function (value, count) { return (value >>> count) | (value << (32 - count)); };
        var schedule = new Array(64);
        var hash = SHA256_INIT;

        for (var offset = 0; offset < message.length; offset += 64) {
            var i;
            for (i = 0; i < 64; i++) {
                if (i < 16) {
                    schedule[i] = (message[offset + 4 * i] << 24) | (message[offset + 4 * i + 1] << 16) | (message[offset + 4 * i + 2] << 8) | message[offset + 4 * i + 3];
                } else {
                    var sigma0 = rotateRight(schedule[i - 15], 7) ^ rotateRight(schedule[i - 15], 18) ^ (schedule[i - 15] >>> 3);
                    var sigma1 = rotateRight(schedule[i - 2], 17) ^ rotateRight(schedule[i - 2], 19) ^ (schedule[i - 2] >>> 10);
                    schedule[i] = (schedule[i - 16] + sigma0 + schedule[i - 7] + sigma1) | 0;
                }
            }
            var state = hash;
            for (i = 0; i < 64; i++) {
                var a = state[0];
                var b = state[1];
                var c = state[2];
                var d = state[3];
                var e = state[4];
                var f = state[5];
                var g = state[6];
                var h = state[7];
                var temp1 = (h + (rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25)) + ((e & f) ^ (~e & g)) + SHA256_K[i] + schedule[i]) | 0;
                var temp2 = ((rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
                state = [(temp1 + temp2) | 0, a, b, c, (d + temp1) | 0, e, f, g];
            }
            var previous = state;
            hash = hash.map(function (value, index) { return (value + previous[index]) | 0; });
        }
        return hash.reduce(function (digest, value) {
            return digest.concat([(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255]);
        }, []);
    }

    function xtime(value) {
        return ((value << 1) ^ (value & 0x80 ? 0x11b : 0)) & 255;
    }

    function getAesSbox() {
        if (aesSboxCache) return aesSboxCache;
        var exponents = [];
        var logarithms = [];
        for (var i = 0, value = 1; i < 256; i++) {
            exponents[i] = value;
            logarithms[value] = i;
            value ^= xtime(value);
        }
        var table = [];
        for (var index = 0; index < exponents.length; index++) {
            var inverse = index === 0 ? 0 : exponents[255 - logarithms[index]];
            var result = inverse;
            for (var rotation = 0; rotation < 4; rotation++) {
                inverse = ((inverse << 1) | (inverse >> 7)) & 255;
                result ^= inverse;
            }
            table.push(result ^ 0x63);
        }
        aesSboxCache = table;
        return aesSboxCache;
    }

    function expandAesKey(key) {
        var sbox = getAesSbox();
        var substitute = function (byte) { return sbox[byte]; };
        var roundKeys = key.slice();
        var roundConstant = 1;
        for (var i = 32; i < 240; i += 4) {
            var word = roundKeys.slice(i - 4, i);
            if (i % 32 === 0) {
                word = [word[1], word[2], word[3], word[0]].map(substitute);
                word[0] ^= roundConstant;
                roundConstant = xtime(roundConstant);
            } else if (i % 32 === 16) {
                word = word.map(substitute);
            }
            for (var k = 0; k < 4; k++) roundKeys.push(roundKeys[i - 32 + k] ^ word[k]);
        }
        return roundKeys;
    }

    function mixColumnByte(shifted, i) {
        var base = i - (i % 4);
        var at = function (offset) { return shifted[base + ((i % 4) + offset) % 4]; };
        return xtime(at(0)) ^ xtime(at(1)) ^ at(1) ^ at(2) ^ at(3);
    }

    function encryptAesBlock(roundKeys, input) {
        var sbox = getAesSbox();
        var state = input.map(function (byte, i) { return byte ^ roundKeys[i]; });
        for (var round = 1; round <= 14; round++) {
            var next = [];
            for (var column = 0; column < 4; column++) {
                for (var row = 0; row < 4; row++) {
                    next[column * 4 + row] = sbox[state[((column + row) % 4) * 4 + row]];
                }
            }
            if (round < 14) {
                var shifted = next;
                next = [];
                for (var mixIndex = 0; mixIndex < shifted.length; mixIndex++) next.push(mixColumnByte(shifted, mixIndex));
            }
            var roundOffset = round * 16;
            state = next.map(function (byte, i) { return byte ^ roundKeys[roundOffset + i]; });
        }
        return state;
    }

    function decryptResponse(encodedPayload, nonce) {
        var payload = decodeBase64(String(encodedPayload).replace(/-/g, "+").replace(/_/g, "/"), "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/");
        var iv = payload.slice(0, 12);
        var ciphertext = payload.slice(12, payload.length - 16);
        var keyBytes = (nonce + "|K3p8vQ2mX9rL5wZ0fN7bG1sH4tJ6dC9_y8S3wM1nQ5pL2").split("").map(function (char) { return char.charCodeAt(0); });
        var roundKeys = expandAesKey(sha256(keyBytes));
        var plaintext = [];
        for (var offset = 0; offset < ciphertext.length; offset += 16) {
            var counter = offset / 16 + 2;
            var keystream = encryptAesBlock(roundKeys, iv.concat([(counter >>> 24) & 255, (counter >>> 16) & 255, (counter >>> 8) & 255, counter & 255]));
            ciphertext.slice(offset, offset + 16).forEach(function (byte, i) { plaintext.push(byte ^ keystream[i]); });
        }
        return decodeUtf8(plaintext);
    }

    function generateNonce() {
        var alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
        var nonce = "";
        for (var i = 0; i < 22; i++) nonce += alphabet.charAt(Math.floor(Math.random() * alphabet.length));
        return nonce;
    }

    function parseLeadingInt(value) {
        var match = /(\d+)/.exec(String(value || ""));
        return match ? parseInt(match[1], 10) : 0;
    }

    function cleanUrl(value) {
        return String(value == null ? "" : value).trim().replace(/\s+/g, "");
    }

    function cleanHeaders(raw) {
        var headers = {};
        var source = raw && typeof raw === "object" ? raw : {};
        Object.keys(source).forEach(function (key) {
            var value = source[key];
            if (value == null || typeof value === "object") return;
            headers[String(key).trim()] = String(value).trim();
        });
        return headers;
    }

    function buildProxyUrl(base, mediaUrl, headers) {
        return base + "/proxy?url=" + encodeURIComponent(mediaUrl) + "&headers=" + encodeURIComponent(JSON.stringify(headers || {}));
    }

    function makeEntry(url, qualityHint, language, headers) {
        return {
            url: String(url || ""),
            qualityHint: qualityHint == null ? "" : String(qualityHint),
            language: language == null ? "" : String(language),
            headers: headers && typeof headers === "object" ? headers : {}
        };
    }

    function normalizeSubtitleList(rawList) {
        var subtitles = [];
        (Array.isArray(rawList) ? rawList : []).forEach(function (item) {
            if (!item) return;
            var url = item.url || item.file;
            if (!url) return;
            var lang = item.lang || item.label || item.language || "Unknown";
            subtitles.push({
                url: String(url),
                lang: String(lang),
                label: String(item.label || lang)
            });
        });
        return subtitles;
    }

    function processServerResponse(server, payload, query) {
        if (!payload || typeof payload !== "object") return null;
        var streams = [];
        var subtitles = [];
        var needsExternal = false;
        var type = server.type;
        var i, item, list, headers, url;
        var add = function (streamUrl, qualityHint, language, streamHeaders) {
            if (!streamUrl) return;
            streams.push(makeEntry(streamUrl, qualityHint, language, streamHeaders));
        };

        if (type === "lamda") {
            list = Array.isArray(payload.streams) ? payload.streams : [];
            var mapped = [];
            list.forEach(function (stream) {
                if (!stream || !stream.url) return;
                mapped.push(makeEntry(
                    stream.url,
                    stream.quality || stream.language || "auto",
                    stream.language || "",
                    {}
                ));
            });
            if (!mapped.length) return null;
            mapped = sortStable(mapped, function (first, second) {
                return parseLeadingInt(second.qualityHint) - parseLeadingInt(first.qualityHint);
            });
            streams = mapped;
            subtitles = normalizeSubtitleList(payload.subtitles);
            needsExternal = subtitles.length === 0;
        } else if (type === "ophim") {
            list = Array.isArray(payload.sources) ? payload.sources : [];
            list.forEach(function (source) {
                if (!source || !source.url) return;
                add(source.url, source.quality || "auto", source.language || "", {});
            });
            if (!streams.length) return null;
        } else if (type === "catflix") {
            if (!payload.url) return null;
            add(payload.url, "auto", "", {});
        } else if (type === "filxer") {
            if (!payload.url) return null;
            add(payload.url, "auto", "", {});
            needsExternal = query.isMovie;
        } else if (type === "zeta") {
            list = Array.isArray(payload.streams) ? payload.streams : [];
            var zetaProxies = [MEGACLOUD_BASE, UPCLOUD_BASE];
            list.forEach(function (stream, index) {
                if (!stream || !stream.url) return;
                var streamHeaders = stream.headers || {};
                var quality = stream.quality || stream.language || "auto";
                if (index === 0) {
                    zetaProxies.forEach(function (base) {
                        add(buildProxyUrl(base, stream.url, streamHeaders), quality, stream.language || "", {});
                    });
                } else {
                    add(
                        buildProxyUrl(zetaProxies[index % zetaProxies.length], stream.url, streamHeaders),
                        quality,
                        stream.language || "",
                        {}
                    );
                }
            });
            if (!streams.length) return null;
        } else if (type === "gama") {
            list = Array.isArray(payload.streams) ? payload.streams : [];
            list.forEach(function (stream) {
                if (!stream || !stream.url) return;
                add(
                    stream.url,
                    stream.language || stream.quality || "auto",
                    stream.language || "",
                    stream.headers || {}
                );
            });
            if (!streams.length) return null;
            needsExternal = true;
        } else if (type === "beta") {
            if (payload.status !== "success" || !payload.url) return null;
            add(payload.url, payload.quality || "auto", "", {});
            subtitles = normalizeSubtitleList(payload.subtitles);
        } else if (type === "prime") {
            list = Array.isArray(payload.sources) ? payload.sources : [];
            list.forEach(function (source) {
                if (!source || !source.url) return;
                add(source.url, source.quality || "auto", source.language || "", {});
            });
            if (!streams.length) return null;
        } else if (type === "hexa") {
            var hexaStream = payload.data && payload.data.stream;
            if (!hexaStream || !hexaStream.playlist) return null;
            url = cleanUrl(hexaStream.playlist);
            if (!url) return null;
            headers = cleanHeaders(payload.headers || {});
            add(buildProxyUrl(MEGACLOUD_BASE, url, headers), "auto", "", {});
            if (!query.isMovie) {
                var captions = Array.isArray(hexaStream.captions) ? hexaStream.captions : [];
                if (captions.length > 0) {
                    captions.forEach(function (caption) {
                        if (!caption || !caption.url) return;
                        if (caption.type && caption.type !== "vtt" && caption.type !== "srt") return;
                        var label = caption.language || "Unknown";
                        subtitles.push({
                            url: cleanUrl(caption.url),
                            lang: String(label),
                            label: String(label)
                        });
                    });
                } else {
                    needsExternal = true;
                }
            }
        } else if (type === "sigma") {
            list = Array.isArray(payload.streams) ? payload.streams : [];
            var chosen = null;
            for (i = 0; i < list.length; i++) {
                item = list[i];
                if (item && item.type === "hls" && item.language === "GS-25") {
                    chosen = item;
                    break;
                }
            }
            if (!chosen || !chosen.url) return null;
            headers = chosen.headers || {};
            var encodedUrl = encodeURIComponent(chosen.url);
            var encodedHeaders = encodeURIComponent(JSON.stringify(headers));
            var randomProxy = VIDPROXY_BASES[Math.floor(Math.random() * VIDPROXY_BASES.length)];
            add(
                MEGACLOUD_BASE + "/proxy?url=" + encodedUrl + "&headers=" + encodedHeaders,
                chosen.language || "auto",
                "",
                {}
            );
            add(
                randomProxy + "/proxy?url=" + encodedUrl + "&headers=" + encodedHeaders,
                chosen.language || "auto",
                "",
                {}
            );
        } else if (type === "delta") {
            list = Array.isArray(payload.streams) ? payload.streams : [];
            var hindi = null;
            for (i = 0; i < list.length; i++) {
                item = list[i];
                if (item && String(item.language || "").toLowerCase() === "hindi") {
                    hindi = item;
                    break;
                }
            }
            if (!hindi || !hindi.url) return null;
            add(hindi.url, "Hindi", "Hindi", {});
        } else if (type === "alfa") {
            list = Array.isArray(payload.sources) ? payload.sources : [];
            list.forEach(function (source) {
                if (!source || !source.url) return;
                var sourceUrl = String(source.url);
                if (!/^https?:\/\//i.test(sourceUrl)) {
                    sourceUrl = VIDRIFT_BASES[vidriftIndex++ % VIDRIFT_BASES.length] + sourceUrl;
                }
                add(sourceUrl, source.quality || "auto", source.language || "", {});
            });
            if (!streams.length) return null;
        } else {
            return null;
        }

        return { streams: streams, subtitles: subtitles, needsExternal: needsExternal };
    }

    function buildResourceUrl(server, query) {
        var resourcePath = API_BASE + (query.isMovie ? server.movieBase : server.tvBase);
        if (server.type === "sigma") {
            resourcePath += "/" + query.type + "/" + query.id;
            if (!query.isMovie) resourcePath += "/" + query.season + "/" + query.episode;
        } else {
            resourcePath += "/" + query.id;
            if (!query.isMovie) resourcePath += "/" + query.season + "/" + query.episode;
            if (server.embed) resourcePath += "?embed=" + server.embed;
        }
        resourcePath += (resourcePath.indexOf("?") >= 0 ? "&" : "?") + "_n=" + encodeURIComponent(generateNonce());
        return resourcePath;
    }

    function fetchServerResponse(server, query, signal) {
        var resourceUrl = buildResourceUrl(server, query);
        return fetchText(resourceUrl, {
            "User-Agent": USER_AGENT,
            "Referer": REFERER,
            "Origin": BASE_URL
        }, API_TIMEOUT_MS, signal).then(function (response) {
            if (!response || !response.ok) return null;
            var payload = guard(function () {
                return JSON.parse(response.text);
            }, function () {
                return null;
            });
            var decoded = guard(function () {
                if (payload && Number(payload.v) === 2 && typeof payload.d === "string") {
                    return JSON.parse(decryptResponse(payload.d, payload.n));
                }
                return payload;
            }, function () {
                return null;
            });
            if (!decoded || typeof decoded !== "object") return null;
            return guard(function () {
                return processServerResponse(server, decoded, query);
            }, function () {
                return null;
            });
        });
    }

    function extractStreamEntries(payload) {
        return Array.isArray(payload && payload.streams) ? payload.streams : [];
    }

    function fetchExternalSubtitles(query) {
        function addUnique(list, seen, item) {
            if (!item || !item.url) return;
            var key = String(item.lang || "").toLowerCase();
            if (seen[key]) return;
            seen[key] = true;
            list.push({ url: String(item.url), lang: String(item.lang || "Unknown") });
        }
        function fetchJsonWithTimeout(url, timeoutMs) {
            return Promise.resolve().then(function () {
                var options = { headers: { "User-Agent": USER_AGENT } };
                var timer = null;
                if (typeof AbortController !== "undefined") {
                    var controller = new AbortController();
                    options.signal = controller.signal;
                    timer = setTimeout(function () { controller.abort(); }, timeoutMs);
                }
                return fetch(url, options).then(function (response) {
                    if (!response || !response.ok) {
                        if (timer) clearTimeout(timer);
                        return null;
                    }
                    return response.json().then(function (data) {
                        if (timer) clearTimeout(timer);
                        return data;
                    }, function () {
                        if (timer) clearTimeout(timer);
                        return null;
                    });
                }, function () {
                    if (timer) clearTimeout(timer);
                    return null;
                });
            }).then(null, function () {
                return null;
            });
        }

        var results = [];
        var seen = Object.create(null);
        var wyzieUrl = "https://sub.wyzie.io/search?id=" + encodeURIComponent(query.id);
        if (!query.isMovie) wyzieUrl += "&season=" + encodeURIComponent(query.season) + "&episode=" + encodeURIComponent(query.episode);
        wyzieUrl += "&key=" + WYZIE_KEY;

        return fetchJsonWithTimeout(wyzieUrl, 5000).then(function (data) {
            if (Array.isArray(data)) {
                data.forEach(function (item) {
                    if (!item || !item.url) return;
                    addUnique(results, seen, {
                        url: item.url,
                        lang: item.display || item.language || "Unknown"
                    });
                });
            }
            if (results.length) return results;
            var vdrkUrl = query.isMovie
                ? "https://sub.vdrk.site/v2/movie/" + encodeURIComponent(query.id)
                : "https://sub.vdrk.site/v2/tv/" + encodeURIComponent(query.id) + "/" + encodeURIComponent(query.season) + "/" + encodeURIComponent(query.episode);
            return fetchJsonWithTimeout(vdrkUrl, 5000).then(function (fallbackData) {
                if (Array.isArray(fallbackData)) {
                    fallbackData.forEach(function (item) {
                        if (!item || !item.file) return;
                        addUnique(results, seen, {
                            url: item.file,
                            lang: item.label || "Unknown"
                        });
                    });
                }
                return results;
            });
        }).then(function (list) {
            return sortStable(list, function (first, second) {
                var firstEnglish = first.lang.toLowerCase().indexOf("english") >= 0 || first.lang.toLowerCase() === "en";
                var secondEnglish = second.lang.toLowerCase().indexOf("english") >= 0 || second.lang.toLowerCase() === "en";
                return firstEnglish && !secondEnglish ? -1 : !firstEnglish && secondEnglish ? 1 : 0;
            });
        });
    }

    function detectQuality(text) {
        var value = String(text || "");
        if (/\b(4k|2160p?)\b/i.test(value)) return "2160p";
        var match = value.match(/\b(1080|720|480|360)p?\b/i);
        return match ? match[1] + "p" : "Auto";
    }

    function rankOf(quality) {
        if (quality === "2160p") return 4;
        if (quality === "1080p") return 3;
        if (quality === "720p") return 2;
        if (quality === "Auto") return 1;
        return 0;
    }

    function buildSortPrefix(position) {
        var binary = position.toString(2);
        while (binary.length < 20) binary = "0" + binary;
        return binary.split("").map(function (bit) { return bit === "1" ? "\uFEFF" : "\u200B"; }).join("");
    }

    function checkStreamAvailability(candidate) {
        var headers = {};
        var isPlaylist = /\.m3u8(\?|$)/i.test(candidate.url);
        if (IS_TV && !isPlaylist) return Promise.resolve({ verdict: "ok" });
        Object.keys(candidate.headers).forEach(function (name) { headers[name] = candidate.headers[name]; });
        if (!isPlaylist) headers.Range = "bytes=0-2047";

        return fetchText(candidate.url, headers, STREAM_TIMEOUT_MS).then(function (response) {
            if (!response) return { verdict: "unknown" };

            var status = response.status;
            var bodyStart = response.text.replace(/^\uFEFF/, "").replace(/^\s+/, "").slice(0, 600);

            if (status === 200 || status === 206) {
                if (/^#EXTM3U/.test(bodyStart)) return { verdict: "ok", playlistText: response.text };
                if (/<MPD[\s>]/i.test(bodyStart)) return { verdict: "ok" };
                if (/^<(!doctype|html|head|body)/i.test(bodyStart)) return { verdict: "dead" };
                var rangeMatch = response.getHeader("content-range").match(/\/(\d+)\s*$/);
                var contentLength = response.getHeader("content-length");
                return {
                    verdict: "ok",
                    totalBytes: rangeMatch ? Number(rangeMatch[1]) : status === 200 && /^\d+$/.test(contentLength) ? Number(contentLength) : 0
                };
            }
            if (status === 0) {
                return { verdict: /host lookup|ENOTFOUND|getaddrinfo|No address|unreachable/i.test(response.statusText) ? "dead" : "unknown" };
            }
            return { verdict: [401, 403, 426, 427, 429].indexOf(status) !== -1 ? "unknown" : "dead" };
        });
    }

    function labelCodec(codecs, labels) {
        for (var i = 0; i < codecs.length; i++) {
            var codec = codecs[i].trim().toLowerCase();
            for (var j = 0; j < labels.length; j++) {
                if (codec.indexOf(labels[j][0]) === 0) return labels[j][1];
            }
        }
        return "";
    }

    function pickBestVariant(playlistText) {
        var best = { bandwidth: 0, videoCodec: "", audioCodec: "" };
        var pattern = /#EXT-X-STREAM-INF:([^\r\n]*)/g;
        var match;
        while ((match = pattern.exec(playlistText || "")) !== null) {
            var bandwidthMatch = match[1].match(/BANDWIDTH=(\d+)/);
            var bandwidth = bandwidthMatch ? Number(bandwidthMatch[1]) : 0;
            if (bandwidth <= best.bandwidth) continue;
            var codecsMatch = match[1].match(/CODECS="([^"]*)"/);
            var codecs = codecsMatch ? codecsMatch[1].split(",") : [];
            best.bandwidth = bandwidth;
            best.videoCodec = labelCodec(codecs, [["hvc1", "H.265"], ["hev1", "H.265"], ["avc1", "H.264"], ["avc3", "H.264"], ["av01", "AV1"], ["vp09", "VP9"]]);
            best.audioCodec = labelCodec(codecs, [["mp4a", "AAC"], ["ac-3", "AC3"], ["ec-3", "EAC3"], ["opus", "Opus"]]);
        }
        return best;
    }

    function formatBytes(bytes) {
        var gigabytes = bytes / 1073741824;
        return gigabytes >= 1 ? gigabytes.toFixed(2) + " GB" : Math.round(bytes / 1048576) + " MB";
    }

    function describeStream(candidate) {
        var lines = [];
        if (candidate.sizeBytes) lines.push((candidate.totalBytes ? "" : "~") + formatBytes(candidate.sizeBytes));
        var codecs = [candidate.variant.videoCodec, candidate.variant.audioCodec].filter(Boolean);
        if (codecs.length) lines.push(codecs.join(" \u2022 "));
        return lines.join("\n");
    }

    function fetchRuntimeMinutes(query) {
        var apiKey = (typeof globalThis !== "undefined" && globalThis.TMDB_API_KEY) || "439c478a771f35c05022f9feabcca01c";
        var fetchTmdb = function (path) {
            return fetchJson("https://api.themoviedb.org/3" + path + "?api_key=" + apiKey + "&language=en-US", { "User-Agent": USER_AGENT }, API_TIMEOUT_MS);
        };
        if (query.isMovie) {
            return fetchTmdb("/movie/" + query.id).then(function (movie) {
                return (movie && movie.runtime) || 0;
            });
        }
        return fetchTmdb("/tv/" + query.id + "/season/" + query.season + "/episode/" + query.episode).then(function (episodeData) {
            if (episodeData && episodeData.runtime) return episodeData.runtime;
            return fetchTmdb("/tv/" + query.id).then(function (show) {
                return (show && show.episode_run_time && show.episode_run_time[0]) || 0;
            });
        });
    }

    function flag(value) {
        return value ? 1 : 0;
    }

    function sortStable(items, compare) {
        var decorated = items.map(function (item, index) { return { item: item, index: index }; });
        decorated.sort(function (first, second) {
            return compare(first.item, second.item) || (first.index - second.index);
        });
        return decorated.map(function (entry) { return entry.item; });
    }

    function subtitleLanguageParts(language) {
        var value = String(language || "").trim();
        var match = /^(.*?)(\s*\([^)]*\))?$/.exec(value);
        var base = (match && match[1] ? match[1] : value).trim().toLowerCase();
        return {
            base: LANGUAGE_ALIASES[base] || base,
            suffix: (match && match[2] ? match[2] : "").trim().toLowerCase()
        };
    }

    function collectSubtitles(serverResults, externalSubtitles) {
        var subtitles = [];
        var seen = Object.create(null);
        var addSubtitle = function (subtitle) {
            if (!subtitle || !subtitle.url || !/^https?:/i.test(String(subtitle.url))) return;
            var language = String(subtitle.lang || subtitle.label || subtitle.language || "Subtitle").replace(/\s+\d+$/, "").trim();
            if (!language) language = "Subtitle";
            var parts = subtitleLanguageParts(language);
            var key = parts.base + (parts.suffix ? " " + parts.suffix : "");
            if (seen[key]) return;
            seen[key] = true;
            var url = String(subtitle.url);
            subtitles.push({
                url: url,
                language: language,
                name: language
            });
        };
        serverResults.forEach(function (result) {
            if (!result || !result.payload) return;
            (Array.isArray(result.payload.subtitles) ? result.payload.subtitles : []).forEach(addSubtitle);
        });
        (Array.isArray(externalSubtitles) ? externalSubtitles : []).forEach(addSubtitle);
        var subtitleRank = function (language) {
            var index = SUBTITLE_ORDER.indexOf(subtitleLanguageParts(language).base);
            return index < 0 ? 99 : index;
        };
        return sortStable(subtitles, function (first, second) {
            return subtitleRank(first.language) - subtitleRank(second.language);
        }).slice(0, 15);
    }

    function toCandidate(entry, server) {
        var quality = detectQuality(entry.qualityHint + " " + entry.url);
        var rank = rankOf(quality);
        var language = String(entry.language || "").trim();
        var languageKey = language.toLowerCase();
        if (!quality) return null;
        return {
            url: entry.url,
            label: ["VidNest", server.displayName, LANG_LABELS[languageKey] || language].filter(Boolean).join(" \u2022 "),
            groupKey: language ? server.displayName + "|" + languageKey : server.displayName + "||" + entry.url,
            quality: quality,
            serverKey: server.displayName,
            headers: sanitizeHeaders(entry.headers),
            isOriginalAudio: !language || languageKey === "original",
            rank: rank,
            isUnverified: false,
            playlistText: "",
            totalBytes: 0
        };
    }

    function gather(serverResults) {
        var candidates = [];
        serverResults.forEach(function (result) {
            if (!result || !result.payload) return;
            extractStreamEntries(result.payload).slice(0, 6).forEach(function (entry) {
                if (!/^https?:/i.test(entry.url) || /\/embed[/.]|embed\.php/i.test(entry.url)) return;
                var candidate = toCandidate(entry, result.server);
                if (candidate) candidates.push(candidate);
            });
        });
        return candidates;
    }

    function select(candidates, checks, runtimeMinutes) {
        var bestPerGroup = Object.create(null);
        candidates.forEach(function (candidate, index) {
            var check = checks[index] || { verdict: "unknown" };
            if (check.verdict === "dead") return;
            if (check.playlistText) candidate.playlistText = check.playlistText;
            if (check.totalBytes) candidate.totalBytes = check.totalBytes;
            candidate.isUnverified = check.verdict === "unknown";
            candidate.variant = pickBestVariant(candidate.playlistText);
            candidate.sizeBytes = candidate.totalBytes || (candidate.variant.bandwidth && runtimeMinutes ? (candidate.variant.bandwidth * runtimeMinutes * 60) / 8 : 0);

            var current = bestPerGroup[candidate.groupKey];
            if (!current
                || (current.isUnverified && !candidate.isUnverified)
                || (current.isUnverified === candidate.isUnverified && candidate.sizeBytes > current.sizeBytes)) {
                bestPerGroup[candidate.groupKey] = candidate;
            }
        });

        var winners = Object.keys(bestPerGroup).map(function (key) { return bestPerGroup[key]; });
        var verified = winners.filter(function (candidate) { return !candidate.isUnverified; });
        var coveredServers = Object.create(null);
        verified.forEach(function (candidate) { coveredServers[candidate.serverKey] = true; });
        var uncertainByServer = Object.create(null);
        winners.forEach(function (candidate) {
            if (!candidate.isUnverified) return;
            var existing = uncertainByServer[candidate.serverKey];
            if (!existing || candidate.rank > existing.rank) uncertainByServer[candidate.serverKey] = candidate;
        });
        var keptUncertain = Object.keys(uncertainByServer)
            .filter(function (key) { return !coveredServers[key]; })
            .map(function (key) { return uncertainByServer[key]; });

        return sortStable(verified.concat(keptUncertain), function (first, second) {
            return (flag(first.isUnverified) - flag(second.isUnverified))
                || (flag(first.quality === "Auto") - flag(second.quality === "Auto"))
                || (flag(second.isOriginalAudio) - flag(first.isOriginalAudio))
                || (second.rank - first.rank);
        });
    }

    function toStreams(ordered, subtitles) {
        var seenUrls = Object.create(null);
        var streams = [];
        ordered.forEach(function (candidate) {
            if (seenUrls[candidate.url]) return;
            seenUrls[candidate.url] = true;

            var sortPrefix = !(IS_TV && mediaType === "tv") ? buildSortPrefix(streams.length) : "";
            var stream = {
                name: sortPrefix + candidate.label,
                title: sortPrefix + candidate.label,
                url: candidate.url,
                quality: candidate.quality,
                headers: candidate.headers
            };
            var details = describeStream(candidate);
            if (details) stream.size = details;
            if (subtitles.length) stream.subtitles = subtitles;
            streams.push(stream);
        });
        return streams;
    }

    function makeLookup(server, query, signal) {
        return fetchServerResponse(server, query, signal).then(function (payload) {
            var result = { server: server, payload: payload };
            var candidates = gather([result]);
            var checks = runAll(candidates, function (candidate) {
                return checkStreamAvailability(candidate);
            });
            return { result: result, candidates: candidates, checks: checks };
        });
    }

    function lookupAllServers(query) {
        var entries = new Array(SERVERS.length);
        var pending = SERVERS.length;
        var settled = false;
        var resolveAll;
        var resolved = new Promise(function (resolve) { resolveAll = resolve; });
        var controller = typeof AbortController !== "undefined" ? new AbortController() : null;
        var signal = controller ? controller.signal : undefined;
        var graceTimer = null;

        function finish() {
            if (settled) return;
            settled = true;
            if (graceTimer) {
                clearTimeout(graceTimer);
                graceTimer = null;
            }
            if (controller) controller.abort();
            resolveAll(entries.filter(function (entry) { return !!entry; }));
        }

        function armGrace() {
            if (settled) return;
            if (graceTimer) clearTimeout(graceTimer);
            graceTimer = setTimeout(finish, SERVER_SUCCESS_GRACE_MS);
        }

        SERVERS.forEach(function (server, index) {
            Promise.resolve().then(function () {
                return makeLookup(server, query, signal);
            }).then(null, function () {
                return null;
            }).then(function (entry) {
                pending--;
                if (entry) entries[index] = entry;
                if (entry && entry.result.payload) armGrace();
                if (pending === 0) finish();
            });
        });

        return resolved;
    }

    var query = buildQuery(tmdbId, mediaType, season, episode);
    if (query === null) return Promise.resolve([]);

    var jobs = [
        function () {
            return lookupAllServers(query);
        },
        function () {
            return fetchRuntimeMinutes(query);
        },
        function () {
            return fetchExternalSubtitles(query);
        }
    ];

    return runAll(jobs, function (job) { return job(); }).then(function (replies) {
        var entries = replies[0] || [];
        var runtimeMinutes = replies[1] || 0;
        var externalSubtitles = replies[2] || [];
        var serverResults = [];
        var candidates = [];
        var checkPromises = [];
        entries.forEach(function (entry) {
            serverResults.push(entry.result);
            entry.candidates.forEach(function (candidate) { candidates.push(candidate); });
            checkPromises.push(entry.checks);
        });
        if (!candidates.length) return [];
        var subtitles = collectSubtitles(serverResults, externalSubtitles);
        return Promise.all(checkPromises).then(function (groups) {
            var checks = [];
            groups.forEach(function (group) {
                (Array.isArray(group) ? group : []).forEach(function (check) { checks.push(check); });
            });
            return toStreams(select(candidates, checks, runtimeMinutes), subtitles);
        });
    }).then(null, function () {
        return [];
    });
}

module.exports = {
    getSuperstreamProxyStatus: proxy.getStatus,
    getSuperstreamStreams: getStreams,
    getStreams: getStreams
};