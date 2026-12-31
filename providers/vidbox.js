/**
 * vidbox — MovieBox scraper (mavonyx implementation).
 * Source: nuvio-plugin-es5/providers/mavonyx.js (getStreams).
 * Keeps the [VidBox] request/response logging layer and the vidbox filename.
 */
const diagnostics = require('../utils/providerTrace').createProviderTrace('VidBox');

let vidboxRequestId = 0;
// Route the scraper's fetch through providerTrace while keeping the [VidBox] request/response logs.
const fetch = (url, options) => {
  const opts = options || {};
  const method = String(opts.method || "GET").toUpperCase();
  const requestUrl = String(url);
  const requestId = ++vidboxRequestId;
  const started = Date.now();
  console.log(`[VidBox][request ${requestId}] ${method} ${requestUrl}`);
  return Promise.resolve()
    .then(() => diagnostics.fetch(requestUrl, opts))
    .then((response) => {
      console.log(`[VidBox][response ${requestId}] ${response.status} ${method} ${requestUrl} (${Date.now() - started}ms)`);
      return response;
    })
    .catch((error) => {
      console.error(`[VidBox][network-error ${requestId}] ${method} ${requestUrl} (${Date.now() - started}ms): ${error && error.message}`);
      throw error;
    });
};

function getStreams(tmdbId, mediaType, season, episode) {
    var PROVIDER = "MovieBox";
    var BASE_URL = "https://officialmoviebox.com";
    var API_BASE = "https://h5-api.aoneroom.com";
    var TMDB_API = "https://api.themoviedb.org/3";
    var TMDB_KEY = (typeof TMDB_API_KEY !== "undefined" && TMDB_API_KEY) || "307b7b8ef035c6aa336900aef4e203bd";
    var USER_AGENT = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36";
    var IS_TV = typeof setTimeout === "undefined" && typeof TextEncoder === "undefined" && typeof crypto === "undefined";
    var IS_SMART = String(fetch).indexOf("__nuvioNativeFetch") !== -1;
    var BLOCKING = IS_TV && !IS_SMART;
    var HEADERS = {
        "User-Agent": USER_AGENT,
        "Accept": "application/json"
    };
    var SETTINGS = typeof SCRAPER_SETTINGS !== "undefined" && SCRAPER_SETTINGS ? SCRAPER_SETTINGS : {};
    var REGIONAL_AUDIO_LABELS = {
        esla: "Espa\u00F1ol [Latino]",
        ptbr: "Portugu\u00EAs [Brasil]",
        es: "Espa\u00F1ol",
        spanish: "Espa\u00F1ol",
        pt: "Portugu\u00EAs",
        portuguese: "Portugu\u00EAs"
    };
    var LANGUAGE_NAMES = {
        en: "English", hi: "Hindi", ta: "Tamil", te: "Telugu", ml: "Malayalam",
        kn: "Kannada", bn: "Bengali", pa: "Punjabi", mr: "Marathi", gu: "Gujarati",
        ur: "Urdu", ar: "Arabic", es: "Spanish", pt: "Portuguese", fr: "French",
        de: "German", it: "Italian", ru: "Russian", ja: "Japanese", ko: "Korean",
        zh: "Chinese", th: "Thai", id: "Indonesian", "in": "Indonesian", ms: "Malay",
        tl: "Tagalog", fil: "Filipino", tr: "Turkish", vi: "Vietnamese", nl: "Dutch",
        pl: "Polish", sv: "Swedish", fa: "Persian", he: "Hebrew", el: "Greek",
        ro: "Romanian", hu: "Hungarian", cs: "Czech", uk: "Ukrainian", da: "Danish",
        fi: "Finnish", no: "Norwegian", bg: "Bulgarian", hr: "Croatian", sr: "Serbian",
        sk: "Slovak", si: "Sinhala", ne: "Nepali", my: "Burmese", km: "Khmer"
    };
    var RESOLUTION_OPTIONS = [
        { settingKey: "res_2160p", resolution: "2160p", enabledByDefault: true },
        { settingKey: "res_1080p", resolution: "1080p", enabledByDefault: true },
        { settingKey: "res_720p", resolution: "720p", enabledByDefault: true }
    ];
    var ALWAYS_ENABLED_TRACKS = ["Original", "English Dub"];
    var KNOWN_RESOLUTIONS = ["2160", "1440", "1080", "720", "480", "360", "240"];
    var QUALITY_RANK = { "2160p": 5, "1440p": 4, "1080p": 3, "720p": 2, "480p": 1 };
    var BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    var BLOCKED_URL_PARTS = ["/preview/", "macdn.aoneroom.com", "b164fbfb43", "80da52722e", "1c7de0bd33", "9a0461bc39",
        "notice.mp4", "please_update", "update_app"];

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
            season: isTv ? parseInt(season, 10) : 0,
            episode: isTv ? parseInt(episode, 10) : 0
        };
    }

    function fetchJson(url, headers, method, body) {
        return Promise.resolve().then(function () {
            var options = { method: method || "GET", headers: headers || HEADERS };
            if (body != null) options.body = body;
            return fetch(url, options);
        }).then(function (res) {
            return res.json();
        }).then(null, function () {
            return null;
        });
    }

    var deviceId = randomDeviceId();

    var clientInfo = JSON.stringify({
        package_name: "com.community.oneroom", version_name: "4.0.03.0930.03", version_code: 50020132,
        os: "android", os_version: "13", install_ch: "ps", device_id: deviceId + deviceId, install_store: "ps",
        brand: "Redmi", model: "23078RKD5C", system_language: "en", net: "NETWORK_WIFI", region: "IN",
        timezone: "Asia/Kolkata", sp_code: "40401", "X-Play-Mode": "2"
    });

    var guestToken = null;
    var tvToken = null;
    var playSession = null;

    function audioTrackSettingKey(label) {
        return "dub_" + label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
    }

    function randomDeviceId() {
        var out = "";
        for (var i = 0; i < 16; i++) {
            out += ("0" + Math.floor(Math.random() * 256).toString(16)).slice(-2);
        }
        return out;
    }

    function flatten(lists) {
        var out = [];
        for (var i = 0; i < lists.length; i++) {
            for (var j = 0; j < (lists[i] || []).length; j++) out.push(lists[i][j]);
        }
        return out;
    }

    function copyObject(source) {
        var copy = {};
        for (var key in source) {
            if (Object.prototype.hasOwnProperty.call(source, key)) copy[key] = source[key];
        }
        return copy;
    }

    function readToggle(key, fallback) {
        var value = SETTINGS[key];
        if (value == null || value === "") return fallback;
        return !(value === false || value === "false");
    }

    function isResolutionEnabled(resolution) {
        if (resolution === "Unknown") return true;
        for (var i = 0; i < RESOLUTION_OPTIONS.length; i++) {
            if (RESOLUTION_OPTIONS[i].resolution === resolution) {
                return readToggle(RESOLUTION_OPTIONS[i].settingKey, RESOLUTION_OPTIONS[i].enabledByDefault);
            }
        }
        return false;
    }

    function capitalize(text) {
        return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
    }

    function extractLanguageBase(rawName) {
        return String(rawName || "").split(/\sdub/i)[0].split(/\ssub/i)[0].trim();
    }

    function toAudioTrackLabel(rawName) {
        var raw = String(rawName || "");
        if (/original/i.test(raw)) return "Original";
        var isHardsub = /\ssub/i.test(raw);
        var base = extractLanguageBase(raw);
        if (!base) return capitalize(raw.trim());
        var regionalLabel = REGIONAL_AUDIO_LABELS[base.toLowerCase()];
        if (regionalLabel) return isHardsub ? regionalLabel + " Hardsub" : regionalLabel;
        return capitalize(base) + (isHardsub ? " Hardsub" : " Dub");
    }

    function toAudioDisplayName(rawName) {
        var raw = String(rawName || "");
        var base = extractLanguageBase(raw);
        var regional = REGIONAL_AUDIO_LABELS[base.toLowerCase()];
        if (/\ssub/i.test(raw)) return (regional || capitalize(base)) + " Hardsub";
        return regional || capitalize(raw.replace(/dub/gi, "Audio"));
    }

    function toLanguageName(rawLanguage) {
        var raw = String(rawLanguage || "").trim();
        var code = raw.toLowerCase();
        return LANGUAGE_NAMES[code] || LANGUAGE_NAMES[code.split("-")[0]] || raw;
    }

    function isArabicLanguage(rawLanguage, languageName) {
        return /^(ar|ara|arabic)\b/i.test(String(rawLanguage || "").trim()) || languageName === "Arabic";
    }

    function isTrackEnabled(track) {
        var label = toAudioTrackLabel(track.language);
        if (label === "Arabic Hardsub") return false;
        return ALWAYS_ENABLED_TRACKS.indexOf(label) !== -1 ||
            readToggle(audioTrackSettingKey(label), true);
    }

    function utf8Bytes(text) {
        var encoded = encodeURIComponent(text);
        var bytes = [];
        var i = 0;
        while (i < encoded.length) {
            if (encoded.charAt(i) === "%") {
                bytes.push(parseInt(encoded.substr(i + 1, 2), 16));
                i += 3;
            } else {
                bytes.push(encoded.charCodeAt(i));
                i += 1;
            }
        }
        return bytes;
    }

    function base64Encode(bytes) {
        var chunks = [];
        for (var i = 0; i < bytes.length; i += 3) {
            var hasB = i + 1 < bytes.length;
            var hasC = i + 2 < bytes.length;
            var a = bytes[i];
            var b = hasB ? bytes[i + 1] : 0;
            var c = hasC ? bytes[i + 2] : 0;
            chunks.push(
                BASE64_ALPHABET.charAt(a >> 2) +
                BASE64_ALPHABET.charAt(((a & 3) << 4) | (b >> 4)) +
                (hasB ? BASE64_ALPHABET.charAt(((b & 15) << 2) | (c >> 6)) : "=") +
                (hasC ? BASE64_ALPHABET.charAt(c & 63) : "=")
            );
        }
        return chunks.join("");
    }

    function decodeBase64(value) {
        var padded = String(value).replace(/\s/g, "");
        var remainder = padded.length % 4;
        while (remainder > 0 && remainder < 4) {
            padded += "=";
            remainder += 1;
        }
        if (!/^[A-Za-z0-9+\/]*={0,2}$/.test(padded)) throw new Error("invalid base64");
        var text = "";
        for (var i = 0; i < padded.length; i += 4) {
            var n0 = BASE64_ALPHABET.indexOf(padded.charAt(i));
            var n1 = BASE64_ALPHABET.indexOf(padded.charAt(i + 1));
            var n2 = padded.charAt(i + 2) === "=" ? -1 : BASE64_ALPHABET.indexOf(padded.charAt(i + 2));
            var n3 = padded.charAt(i + 3) === "=" ? -1 : BASE64_ALPHABET.indexOf(padded.charAt(i + 3));
            text += String.fromCharCode((n0 << 2) | (n1 >> 4));
            if (n2 !== -1) text += String.fromCharCode(((n1 & 15) << 4) | (n2 >> 2));
            if (n3 !== -1) text += String.fromCharCode(((n2 & 3) << 6) | n3);
        }
        return text;
    }

    function md5Bytes(input) {
        var shifts = [[7, 12, 17, 22], [5, 9, 14, 20], [4, 11, 16, 23], [6, 10, 15, 21]];
        var k = [];
        var s = [];
        var i;
        for (i = 0; i < 64; i++) {
            k[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) | 0;
            s[i] = shifts[i >> 4][i & 3];
        }

        var message = input.slice(0);
        message.push(128);
        while (message.length % 64 !== 56) message.push(0);
        var bits = input.length * 8;
        var low = bits % 4294967296;
        var high = Math.floor(bits / 4294967296);
        for (i = 0; i < 4; i++) message.push((low >>> (8 * i)) & 255);
        for (i = 0; i < 4; i++) message.push((high >>> (8 * i)) & 255);

        var a0 = 1732584193;
        var b0 = -271733879;
        var c0 = -1732584194;
        var d0 = 271733878;

        for (var offset = 0; offset < message.length; offset += 64) {
            var m = [];
            for (i = 0; i < 16; i++) {
                m[i] = message[offset + i * 4] | (message[offset + i * 4 + 1] << 8) |
                    (message[offset + i * 4 + 2] << 16) | (message[offset + i * 4 + 3] << 24);
            }
            var a = a0;
            var b = b0;
            var c = c0;
            var d = d0;
            for (i = 0; i < 64; i++) {
                var f;
                var g;
                if (i < 16) {
                    f = (b & c) | (~b & d);
                    g = i;
                } else if (i < 32) {
                    f = (d & b) | (~d & c);
                    g = (5 * i + 1) % 16;
                } else if (i < 48) {
                    f = b ^ c ^ d;
                    g = (3 * i + 5) % 16;
                } else {
                    f = c ^ (b | ~d);
                    g = (7 * i) % 16;
                }
                f = (f + a + k[i] + m[g]) | 0;
                a = d;
                d = c;
                c = b;
                b = (b + ((f << s[i]) | (f >>> (32 - s[i])))) | 0;
            }
            a0 = (a0 + a) | 0;
            b0 = (b0 + b) | 0;
            c0 = (c0 + c) | 0;
            d0 = (d0 + d) | 0;
        }

        var words = [a0, b0, c0, d0];
        var out = [];
        for (i = 0; i < 4; i++) {
            for (var j = 0; j < 4; j++) out.push((words[i] >>> (8 * j)) & 255);
        }
        return out;
    }

    function md5Hex(text) {
        var bytes = md5Bytes(utf8Bytes(text));
        var out = "";
        for (var i = 0; i < bytes.length; i++) out += ("0" + bytes[i].toString(16)).slice(-2);
        return out;
    }

    function hmacMd5Bytes(keyBytes, messageBytes) {
        var inner = [];
        var outer = [];
        for (var i = 0; i < 64; i++) {
            var keyByte = i < keyBytes.length ? keyBytes[i] : 0;
            inner.push(keyByte ^ 54);
            outer.push(keyByte ^ 92);
        }
        return md5Bytes(outer.concat(md5Bytes(inner.concat(messageBytes))));
    }

    function buildClientToken(timestamp) {
        var value = String(timestamp);
        return value + "," + md5Hex(value.split("").reverse().join(""));
    }

    function buildCanonicalString(request) {
        var match = /^[a-z][a-z0-9+.-]*:\/\/[^\/?#]*([^?#]*)(?:\?([^#]*))?/i.exec(request.url);
        var path = match ? match[1] || "" : "";
        var rawQuery = match && match[2] ? match[2] : "";
        var canonicalUrl = path;
        if (rawQuery) {
            var pairs = rawQuery.split("&").map(function (part, index) {
                var pieces = part.split("=");
                return { key: pieces[0], value: pieces[1] === undefined ? "" : pieces[1], index: index };
            });
            pairs.sort(function (a, b) {
                return a.key < b.key ? -1 : a.key > b.key ? 1 : a.index - b.index;
            });
            canonicalUrl = path + "?" + pairs.map(function (pair) {
                return pair.key + "=" + pair.value;
            }).join("&");
        }
        var hasBody = request.body != null;
        var bodyHash = hasBody ? md5Hex(request.body) : "";
        var bodyLength = hasBody ? String(utf8Bytes(request.body).length) : "";
        return request.method.toUpperCase() + "\n" + request.accept + "\n" + request.contentType + "\n" +
            bodyLength + "\n" + request.timestamp + "\n" + bodyHash + "\n" + canonicalUrl;
    }

    function buildRequestSignature(request) {
        var keyText = decodeBase64(decodeBase64("NzZpUmwwN3MweFNOOWpxbUVXQXQ3OUVCSlp1bElRSXNWNjRGWnIyTw=="));
        var keyBytes = [];
        for (var i = 0; i < keyText.length; i++) keyBytes.push(keyText.charCodeAt(i));
        var signature = base64Encode(hmacMd5Bytes(keyBytes, utf8Bytes(buildCanonicalString(request))));
        return request.timestamp + "|2|" + signature;
    }

    function sha256(msg) {
        var K = [], H = [], n = 2, i, t, p;
        for (; K.length < 64; n++) {
            for (p = 2; p * p <= n && n % p; p++) { }
            if (p * p <= n) continue;
            if (H.length < 8) H.push((Math.pow(n, 1 / 2) * 4294967296) | 0);
            K.push((Math.pow(n, 1 / 3) * 4294967296) | 0);
        }
        function r(x, s) { return (x >>> s) | (x << (32 - s)); }
        var m = msg.concat([128]);
        while (m.length % 64 !== 56) m.push(0);
        m = m.concat(word(Math.floor(msg.length / 536870912)), word(msg.length * 8));
        for (var off = 0; off < m.length; off += 64) {
            var w = [], v = H.slice();
            for (i = 0; i < 64; i++) {
                w[i] = i < 16 ? (m[off + i * 4] << 24) | (m[off + i * 4 + 1] << 16) | (m[off + i * 4 + 2] << 8) | m[off + i * 4 + 3] :
                    (w[i - 16] + (r(w[i - 15], 7) ^ r(w[i - 15], 18) ^ (w[i - 15] >>> 3)) + w[i - 7] + (r(w[i - 2], 17) ^ r(w[i - 2], 19) ^ (w[i - 2] >>> 10))) | 0;
                t = (v[7] + (r(v[4], 6) ^ r(v[4], 11) ^ r(v[4], 25)) + ((v[4] & v[5]) ^ (~v[4] & v[6])) + K[i] + w[i]) | 0;
                var t2 = ((r(v[0], 2) ^ r(v[0], 13) ^ r(v[0], 22)) + ((v[0] & v[1]) ^ (v[0] & v[2]) ^ (v[1] & v[2]))) | 0;
                v.pop();
                v[3] = (v[3] + t) | 0;
                v.unshift((t + t2) | 0);
            }
            for (i = 0; i < 8; i++) H[i] = (H[i] + v[i]) | 0;
        }
        var out = [];
        for (i = 0; i < 8; i++) out = out.concat(word(H[i]));
        return out;
    }

    function word(n) {
        return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
    }

    function hmacSha256(key, data) {
        var inner = [], outer = [];
        for (var i = 0; i < 64; i++) {
            inner.push((key[i] || 0) ^ 54);
            outer.push((key[i] || 0) ^ 92);
        }
        return sha256(outer.concat(sha256(inner.concat(data))));
    }

    function hkdf(secret, salt, info) {
        return hmacSha256(hmacSha256(salt, secret), info.concat([1]));
    }

    function aesGcmDecrypt(key, iv, aad, data) {
        var sbox = [], p = 1, q = 1, i, j;
        function xt(x) { return ((x << 1) ^ (x & 128 ? 27 : 0)) & 255; }
        function rot(x, s) { return ((x << s) | (x >> (8 - s))) & 255; }
        do {
            p = p ^ xt(p);
            q ^= q << 1;
            q ^= q << 2;
            q ^= q << 4;
            q &= 255;
            if (q & 128) q ^= 9;
            sbox[p] = q ^ rot(q, 1) ^ rot(q, 2) ^ rot(q, 3) ^ rot(q, 4) ^ 99;
        } while (p !== 1);
        sbox[0] = 99;
        var rk = key.slice(), rcon = 1;
        for (i = 32; i < 240; i += 4) {
            var t = rk.slice(i - 4, i);
            if (i % 32 === 0) {
                t = [sbox[t[1]] ^ rcon, sbox[t[2]], sbox[t[3]], sbox[t[0]]];
                rcon = xt(rcon);
            } else if (i % 32 === 16) {
                t = [sbox[t[0]], sbox[t[1]], sbox[t[2]], sbox[t[3]]];
            }
            for (j = 0; j < 4; j++) rk.push(rk[i - 32 + j] ^ t[j]);
        }
        function block(input) {
            var s = [], round, c, n;
            for (n = 0; n < 16; n++) s[n] = input[n] ^ rk[n];
            for (round = 1; round <= 14; round++) {
                var b = [];
                for (n = 0; n < 16; n++) b[n] = sbox[s[(n + 4 * (n % 4)) % 16]];
                if (round < 14) {
                    for (c = 0; c < 16; c += 4) {
                        var a = b.slice(c, c + 4), x = a[0] ^ a[1] ^ a[2] ^ a[3];
                        for (n = 0; n < 4; n++) b[c + n] = a[n] ^ x ^ xt(a[n] ^ a[(n + 1) % 4]);
                    }
                }
                for (n = 0; n < 16; n++) s[n] = b[n] ^ rk[round * 16 + n];
            }
            return s;
        }
        var zero = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        var h = block(zero);
        var cipher = data.slice(0, data.length - 16);
        var y = zero.slice();
        function mul(x) {
            var z = zero.slice(), v = h.slice();
            for (var bit = 0; bit < 128; bit++) {
                var k;
                if ((x[bit >> 3] >> (7 - (bit & 7))) & 1) for (k = 0; k < 16; k++) z[k] ^= v[k];
                var low = v[15] & 1;
                for (k = 15; k > 0; k--) v[k] = (v[k] >> 1) | ((v[k - 1] & 1) << 7);
                v[0] >>= 1;
                if (low) v[0] ^= 225;
            }
            return z;
        }
        function feed(bytes) {
            for (var o = 0; o < bytes.length; o += 16) {
                for (var k = 0; k < 16; k++) y[k] ^= bytes[o + k] || 0;
                y = mul(y);
            }
        }
        feed(aad);
        feed(cipher);
        feed([0, 0, 0, 0].concat(word(aad.length * 8), [0, 0, 0, 0], word(cipher.length * 8)));
        var first = block(iv.concat(word(1)));
        for (i = 0; i < 16; i++) {
            if ((y[i] ^ first[i]) !== data[cipher.length + i]) throw new Error("bad tag");
        }
        var plain = [], stream;
        for (i = 0; i < cipher.length; i++) {
            if (i % 16 === 0) stream = block(iv.concat(word(i / 16 + 2)));
            plain.push(cipher[i] ^ stream[i % 16]);
        }
        return plain;
    }

    function p256(scalar, point) {
        function limbs(hex) {
            var out = [];
            for (var i = 60; i >= 0; i -= 4) out.push(parseInt(hex.substr(i, 4), 16));
            return out;
        }
        var P = limbs("ffffffff00000001000000000000000000000000ffffffffffffffffffffffff");
        var R2 = limbs("00000004fffffffdfffffffffffffffefffffffbffffffff0000000000000003");
        function reduce(a, top) {
            var d = [], borrow = 0;
            for (var i = 0; i < 16; i++) {
                var v = a[i] - P[i] - borrow;
                borrow = v < 0 ? 1 : 0;
                d.push(v & 65535);
            }
            return top || !borrow ? d : a;
        }
        function add(a, b) {
            var out = [], c = 0;
            for (var i = 0; i < 16; i++) {
                var v = a[i] + b[i] + c;
                out.push(v & 65535);
                c = v >>> 16;
            }
            return reduce(out, c);
        }
        function sub(a, b) {
            var out = [], borrow = 0, c = 0, i, v;
            for (i = 0; i < 16; i++) {
                v = a[i] - b[i] - borrow;
                borrow = v < 0 ? 1 : 0;
                out.push(v & 65535);
            }
            if (!borrow) return out;
            for (i = 0; i < 16; i++) {
                v = out[i] + P[i] + c;
                out[i] = v & 65535;
                c = v >>> 16;
            }
            return out;
        }
        function mul(a, b) {
            var t = [], i, j;
            for (i = 0; i < 34; i++) t[i] = 0;
            for (i = 0; i < 16; i++) {
                for (j = 0; j < 16; j++) t[i + j] += a[i] * b[j];
            }
            for (i = 0; i < 16; i++) {
                var m = t[i] % 65536;
                for (j = 0; j < 16; j++) t[i + j] += m * P[j];
                t[i + 1] += Math.floor(t[i] / 65536);
            }
            var out = [], c = 0;
            for (i = 16; i < 32; i++) {
                var v = t[i] + c;
                out.push(v % 65536);
                c = Math.floor(v / 65536);
            }
            return reduce(out, c + t[32]);
        }
        function zero(a) {
            return a.every(function (v) { return v === 0; });
        }
        var plainOne = limbs("0000000000000000000000000000000000000000000000000000000000000001");
        var one = mul(R2, plainOne);
        function dbl(a) {
            var yy = mul(a[1], a[1]), zz = mul(a[2], a[2]);
            var s = mul(a[0], yy);
            s = add(s, s);
            s = add(s, s);
            var m = mul(sub(a[0], zz), add(a[0], zz));
            m = add(add(m, m), m);
            var x = sub(mul(m, m), add(s, s));
            var y4 = mul(yy, yy);
            y4 = add(y4, y4);
            y4 = add(y4, y4);
            y4 = add(y4, y4);
            var yz = mul(a[1], a[2]);
            return [x, sub(mul(m, sub(s, x)), y4), add(yz, yz)];
        }
        function sum(a, b) {
            if (!a) return b;
            var za = mul(a[2], a[2]), zb = mul(b[2], b[2]);
            var u1 = mul(a[0], zb), u2 = mul(b[0], za);
            var s1 = mul(a[1], mul(b[2], zb)), s2 = mul(b[1], mul(a[2], za));
            var h = sub(u2, u1), r = sub(s2, s1);
            if (zero(h)) return zero(r) ? dbl(a) : null;
            var hh = mul(h, h), hhh = mul(h, hh), v = mul(u1, hh);
            var x = sub(sub(mul(r, r), hhh), add(v, v));
            return [x, sub(mul(r, sub(v, x)), mul(s1, hhh)), mul(h, mul(a[2], b[2]))];
        }
        function fromBytes(b) {
            var out = [];
            for (var i = 31; i > 0; i -= 2) out.push((b[i - 1] << 8) | b[i]);
            return out;
        }
        function toBytes(a) {
            var out = [];
            for (var i = 15; i >= 0; i--) out.push(a[i] >> 8, a[i] & 255);
            return out;
        }
        var base = point ? [fromBytes(point.slice(1, 33)), fromBytes(point.slice(33, 65))] : [
            limbs("6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296"),
            limbs("4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5")
        ];
        base = [mul(base[0], R2), mul(base[1], R2), one];
        var acc = null, i;
        for (i = 0; i < 256; i++) {
            if (acc) acc = dbl(acc);
            if ((scalar[i >> 3] >> (7 - (i & 7))) & 1) acc = sum(acc, base);
        }
        var exp = toBytes(P);
        exp[31] -= 2;
        var inv = one;
        for (i = 0; i < 256; i++) {
            inv = mul(inv, inv);
            if ((exp[i >> 3] >> (7 - (i & 7))) & 1) inv = mul(inv, acc[2]);
        }
        var inv2 = mul(inv, inv);
        var x = mul(mul(acc[0], inv2), plainOne);
        var y = mul(mul(acc[1], mul(inv2, inv)), plainOne);
        return [4].concat(toBytes(x), toBytes(y));
    }

    function randomBytes(count) {
        var out = [];
        for (var i = 0; i < count; i++) out.push(Math.floor(Math.random() * 256));
        return out;
    }

    function encodeUrl64(bytes) {
        return base64Encode(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    }

    function decodeBytes(value) {
        var text = decodeBase64(String(value).replace(/-/g, "+").replace(/_/g, "/"));
        var out = [];
        for (var i = 0; i < text.length; i++) out.push(text.charCodeAt(i));
        return out;
    }

    function prefixed(text) {
        var bytes = utf8Bytes(text);
        return word(bytes.length).concat(bytes);
    }

    function requestToken(path) {
        return fetch(API_BASE + path, {
            headers: {
                "Accept": "application/json",
                "X-Client-Info": JSON.stringify({ timezone: "Asia/Kolkata" }),
                "X-Request-Lang": "en",
                "Referer": "https://movieboxhd.net/",
                "Origin": "https://movieboxhd.net",
                "User-Agent": USER_AGENT,
                "X-Client-Token": buildClientToken(Math.floor(new Date().getTime() / 1000))
            }
        }).then(function (response) {
            return JSON.parse(response.headers.get("x-user")).token || "";
        }).then(null, function () {
            return "";
        });
    }

    // A small detail page carries the same x-user header as the 1 MB home page, which stays as the fallback.
    function fetchGuestToken() {
        return requestToken("/wefeed-h5api-bff/detail?detailPath=the-matrix-WVUBuQIyfv9").then(function (token) {
            return token || requestToken("/wefeed-h5api-bff/home");
        });
    }

    function fetchH5Json(method, pathAndQuery, payload) {
        if (!guestToken) guestToken = fetchGuestToken();
        return guestToken.then(function (token) {
            if (!token) return null;
            return fetchJson(API_BASE + pathAndQuery, {
                "Accept": "application/json",
                "Content-Type": "application/json",
                "X-Client-Info": JSON.stringify({ timezone: "Asia/Kolkata" }),
                "X-Request-Lang": "en",
                "Referer": "https://movieboxhd.net/",
                "Origin": "https://movieboxhd.net",
                "User-Agent": USER_AGENT,
                "Authorization": "Bearer " + token
            }, method, payload ? JSON.stringify(payload) : null);
        }).then(function (json) {
            return json && json.code === 0 ? json.data : null;
        }).then(null, function () {
            return null;
        });
    }

    function negotiateSession(headers) {
        var secret = randomBytes(32);
        var post = copyObject(headers);
        post["Content-Type"] = "application/json";
        var body = JSON.stringify({ v: 1, client_public_key: encodeUrl64(p256(secret)) });
        return fetchJson(API_BASE + "/wefeed-h5api-bff/play/crypto/session", post, "POST", body).then(function (json) {
            var info = json && json.code === 0 && json.crypto;
            if (!info || info.status !== "ok") return null;
            var shared = p256(secret, decodeBytes(info.server_public_key)).slice(1, 33);
            var salt = decodeBytes(info.salt);
            return {
                kid: info.kid,
                site: info.site,
                offset: Number(info.server_time != null ? info.server_time : json.server_time) * 1000 - new Date().getTime(),
                aesKey: hkdf(shared, salt, utf8Bytes(JSON.stringify(["wefeed-play", 1, info.kid, info.site]))),
                signKey: hkdf(shared, salt, utf8Bytes(JSON.stringify(["wefeed-play-sign", 1, info.kid, info.site])))
            };
        });
    }

    function getSession(headers) {
        if (!playSession) {
            playSession = negotiateSession(headers).then(null, function () { return null; });
        }
        return playSession;
    }

    function fetchPlayData(entries, headers) {
        return getSession(headers).then(function (session) {
            if (!session) return null;
            var requestId = encodeUrl64(randomBytes(16));
            var timestamp = String(Math.floor((new Date().getTime() + session.offset) / 1000));
            var sorted = entries.slice().sort(function (a, b) { return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0; });
            var payload = utf8Bytes("wefeed-play-sign-v1").concat(word(sorted.length));
            sorted.forEach(function (entry) {
                payload = payload.concat(prefixed(entry[0]), prefixed(entry[1]));
            });
            payload = payload.concat(prefixed(session.kid), prefixed(requestId), prefixed("1"), prefixed(timestamp));
            var signed = copyObject(headers);
            signed["X-Play-Fingerprint"] = encodeUrl64(utf8Bytes(JSON.stringify({
                v: 1, d: {}, url: headers.Referer, pId: "ssr-movieboxId"
            })));
            signed["X-Play-Key-Id"] = session.kid;
            signed["X-Play-Request-Id"] = requestId;
            signed["X-Play-Sign-Version"] = "1";
            signed["X-Play-Timestamp"] = timestamp;
            signed["X-Play-Signature"] = encodeUrl64(hmacSha256(session.signKey, payload));
            var query = entries.map(function (entry) {
                return encodeURIComponent(entry[0]) + "=" + encodeURIComponent(entry[1]);
            }).join("&");
            return fetchJson(API_BASE + "/wefeed-h5api-bff/subject/play/v2?" + query, signed).then(function (json) {
                if (!json || json.code !== 0 || !json.data) return null;
                if (!json.data.iv || !json.data.ciphertext) return json.data;
                var plain = aesGcmDecrypt(session.aesKey, decodeBytes(json.data.iv),
                    utf8Bytes(JSON.stringify([1, session.kid, session.site, requestId])), decodeBytes(json.data.ciphertext));
                var escaped = plain.map(function (byte) { return "%" + ("0" + byte.toString(16)).slice(-2); }).join("");
                return JSON.parse(decodeURIComponent(escaped));
            });
        }).then(null, function () {
            return null;
        });
    }

    function sendTvRequest(method, path, query, body, token) {
        var now = new Date().getTime();
        var url = "https://tv.aoneroom.com" + path + "?" + query + "host=tv.aoneroom.com";
        var contentType = "application/json;charset=UTF-8";
        var headers = {
            "User-Agent": "com.community.oneroom/50020132 (Linux; U; Android 13; en_US; 23078RKD5C; Build/TQ2A.230405.003; Cronet/135.0.7012.3)",
            "Accept": "application/json",
            "Content-Type": contentType,
            "X-M-Version": "4.0.03.0930.03",
            "X-Sign-Version": "2.0",
            "appid": "4U01pxRu278GqCZKY9",
            "region": "IN",
            "lang": "en",
            "os": "android",
            "X-Timestamp": String(now),
            "Referer": "https://tv.aoneroom.com/",
            "X-Client-Token": buildClientToken(now),
            "x-tr-signature": buildRequestSignature({
                method: method, accept: "application/json", contentType: contentType, url: url, body: body, timestamp: now
            }),
            "X-Play-Mode": "2",
            "X-Client-Info": clientInfo,
            "X-Client-Status": token ? "0" : "1"
        };
        var stamp = String(now) + "000" + Math.floor(Math.random() * 999);
        headers["X-Client-Build"] = stamp + "." + md5Hex("03d4b741632d136bc23e2de4c6adcdb7712f1980b619c183221801730bbd0410oneroom" + stamp);
        if (token) headers["Authorization"] = "Bearer " + token;
        return fetchJson(url, headers, method, body);
    }

    function fetchTvStreams(playback) {
        if (!tvToken) {
            tvToken = sendTvRequest("POST", "/wefeed-tv-bff/user/visitor-login", "", "{}", "").then(function (json) {
                return (json && json.data && json.data.token) || "";
            });
        }
        return tvToken.then(function (token) {
            if (!token) return [];
            var query = "subjectId=" + playback.subjectId + "&se=" + playback.season + "&ep=" + playback.episode + "&vipLevel=1&isVip=true&";
            return sendTvRequest("GET", "/wefeed-tv-bff/subject/play-info/v2", query, null, token).then(function (json) {
                var data = (json && json.code === 0 && json.data) || {};
                return flatten([data.streams, data.resources]);
            });
        }).then(null, function () {
            return [];
        });
    }

    function searchCatalog(keyword) {
        return fetchH5Json("POST", "/wefeed-h5api-bff/subject/search", {
            keyword: keyword,
            page: 1,
            perPage: 24,
            subjectType: mediaType === "tv" ? 2 : 1
        }).then(function (data) {
            if (!data) return null;
            return (data.items || data.list || []).filter(function (subject) {
                return subject && subject.subjectId != null && subject.detailPath && subject.title;
            });
        });
    }

    function fetchTmdbInfo() {
        if (!TMDB_KEY) return Promise.resolve(null);
        var isTv = mediaType === "tv";
        return fetch(TMDB_API + "/" + (isTv ? "tv" : "movie") + "/" + encodeURIComponent(tmdbId) + "?api_key=" + TMDB_KEY, { headers: HEADERS }).then(function (response) {
            if (!response.ok) return null;
            return response.json();
        }).then(function (details) {
            if (!details) return null;
            var titles = [];
            [details.title, details.name, details.original_title, details.original_name].forEach(function (candidate) {
                var title = candidate ? String(candidate).trim() : "";
                if (title && titles.indexOf(title) === -1) titles.push(title);
            });
            if (!titles.length) return null;

            var year = parseInt(String(details.release_date || details.first_air_date || "").slice(0, 4), 10);
            return {
                titles: titles,
                year: isNaN(year) ? null : year,
                rating: typeof details.vote_average === "number" && details.vote_average > 0 ? details.vote_average : null,
                isTv: isTv
            };
        }).then(null, function () {
            return null;
        });
    }

    function normalizeTitle(text) {
        return String(text || "")
            .toLowerCase()
            .replace(/[\u2018\u2019\u201B\u2032]/g, "'")
            .replace(/[^a-z0-9\u00C0-\uFFFF ]/g, " ")
            .replace(/[\u2000-\u3000-\u303F\uFF00-\uFF0F\uFF1A-\uFF20]/g, " ")
            .replace(/\s+/g, " ")
            .trim();
    }

    function stripTitleNoise(text) {
        return String(text || "")
            .replace(/\[.*?\]/g, " ")
            .replace(/\(.*?\)/g, " ")
            .replace(/\b(dub|dubbed|hd|4k|hindi|tamil|telugu|dual audio)\b/gi, " ");
    }

    function tokenSet(text) {
        var parts = text.split(" ");
        var map = Object.create(null);
        var list = [];
        for (var i = 0; i < parts.length; i++) {
            if (parts[i] && map[parts[i]] !== true) {
                map[parts[i]] = true;
                list.push(parts[i]);
            }
        }
        return { map: map, list: list };
    }

    function titlesOverlap(a, b) {
        var tokensA = tokenSet(a);
        var tokensB = tokenSet(b);
        if (!tokensA.list.length || !tokensB.list.length) return false;
        var shared = 0;
        for (var i = 0; i < tokensA.list.length; i++) {
            if (tokensB.map[tokensA.list[i]] === true) shared++;
        }
        return shared >= Math.max(1, Math.floor((Math.min(tokensA.list.length, tokensB.list.length) * 3) / 4));
    }

    function scoreTitleMatch(rawTitle, expectedTitles) {
        var variants = [
            normalizeTitle(rawTitle.split("[")[0].replace(/\(.*?\)/g, " ")),
            normalizeTitle(stripTitleNoise(rawTitle))
        ];
        var score = 0;
        for (var i = 0; i < expectedTitles.length; i++) {
            var normalizedExpected = normalizeTitle(expectedTitles[i]);
            if (!normalizedExpected) continue;
            for (var j = 0; j < variants.length; j++) {
                var variant = variants[j];
                if (!variant) continue;
                if (titlesOverlap(normalizedExpected, variant)) return 50;
                if (normalizedExpected.indexOf(variant) !== -1 || variant.indexOf(normalizedExpected) !== -1) {
                    score = Math.max(score, 20);
                }
            }
        }
        return score;
    }

    function scoreYearMatch(expectedYear, releaseDate) {
        var foundYear = parseInt(String(releaseDate || "").slice(0, 4), 10);
        if (expectedYear == null || isNaN(foundYear)) return 0;
        var difference = Math.abs(foundYear - expectedYear);
        if (difference === 0) return 40;
        if (difference === 1) return 20;
        if (difference >= 4) return -40;
        if (difference >= 2) return -15;
        return 0;
    }

    function scoreRatingMatch(expectedRating, ratingValue) {
        var foundRating = parseFloat(ratingValue);
        if (expectedRating == null || isNaN(foundRating)) return 0;
        var difference = Math.abs(foundRating - expectedRating);
        if (difference <= 0.5) return 10;
        if (difference <= 1.0) return 5;
        return 0;
    }

    function scoreSearchResult(result, metadata) {
        var rawTitle = String(result.title || "");
        var subjectType = parseInt(result.subjectType, 10);
        var resultIsTv = subjectType === 2 || subjectType === 7;
        return (
            scoreTitleMatch(rawTitle, metadata.titles) +
            scoreYearMatch(metadata.year, result.releaseDate) +
            scoreRatingMatch(metadata.rating, result.imdbRatingValue) +
            (metadata.isTv === resultIsTv ? 15 : -30) +
            (rawTitle.indexOf("[") !== -1 ? 0 : 2)
        );
    }

    function findMatchingSubjectId(metadata) {
        var queries = [metadata.titles[0]];
        if (metadata.titles[1] && normalizeTitle(metadata.titles[1]) !== normalizeTitle(metadata.titles[0])) {
            queries.push(metadata.titles[1]);
        }
        function pickSubjectId(list) {
            var bestResult = null;
            var bestScore = -Infinity;
            for (var j = 0; j < list.length; j++) {
                var score = scoreSearchResult(list[j], metadata);
                if (score > bestScore) {
                    bestScore = score;
                    bestResult = list[j];
                }
            }
            return bestResult && bestScore >= 40 ? bestResult : null;
        }
        function trySearch(index) {
            if (index >= queries.length) return Promise.resolve(null);
            return searchCatalog(queries[index]).then(function (list) {
                var match = list && pickSubjectId(list);
                if (match) return match;
                return list ? trySearch(index + 1) : null;
            });
        }
        return trySearch(0);
    }

    function parseResolution(text) {
        var haystack = String(text || "").toLowerCase();
        for (var i = 0; i < KNOWN_RESOLUTIONS.length; i++) {
            if (haystack.indexOf(KNOWN_RESOLUTIONS[i]) !== -1) return KNOWN_RESOLUTIONS[i] + "p";
        }
        return "Unknown";
    }

    function resolutionRank(resolution) {
        return QUALITY_RANK[resolution] || 0;
    }

    function buildSortTag(position) {
        var bits = position.toString(2);
        while (bits.length < 20) bits = "0" + bits;
        return bits.split("").map(function (bit) {
            return bit === "1" ? "\uFEFF" : "\u200B";
        }).join("");
    }

    function detectStreamFormat(declaredFormat, url) {
        var format = String(declaredFormat || "").toUpperCase();
        if (format === "DASH" || url.indexOf(".mpd") !== -1) return "DASH";
        if (format === "HLS" || url.indexOf(".m3u8") !== -1) return "HLS";
        return "MP4";
    }

    function isUsableStream(stream, isTv) {
        if (!stream || stream.vipLocked || (stream.drm && String(stream.drm).trim())) return false;
        var url = String(stream.url || "").trim();
        var lower = url.toLowerCase();
        if (lower.indexOf("https://") !== 0) return false;
        for (var i = 0; i < BLOCKED_URL_PARTS.length; i++) {
            if (lower.indexOf(BLOCKED_URL_PARTS[i]) !== -1) return false;
        }
        var duration = Number(stream.duration || 0);
        return !(duration > 0 && duration <= (isTv ? 120 : 960));
    }

    function extractManifestUrlFromCookie(signCookie) {
        if (!signCookie) return null;

        var edgeMatch = /Edge-Cache-Cookie=urlprefix=([^:;\s]+)/.exec(signCookie);
        if (edgeMatch) {
            try {
                var prefix = decodeBase64(edgeMatch[1].replace(/_/g, "/").replace(/-/g, "+"));
                return prefix.replace(/\/+$/, "") + "/index.mpd";
            } catch (error) {
                return null;
            }
        }

        var policyMatch = /CloudFront-Policy=([^;]+)/.exec(signCookie);
        if (!policyMatch) return null;
        var encodedPolicy = policyMatch[1];
        var decodingAttempts = [
            encodedPolicy.replace(/-/g, "+").replace(/~/g, "/").replace(/_/g, "="),
            encodedPolicy.replace(/-/g, "+").replace(/_/g, "/")
        ];
        for (var i = 0; i < decodingAttempts.length; i++) {
            try {
                var policy = JSON.parse(decodeBase64(decodingAttempts[i]));
                var resource = policy && policy.Statement && policy.Statement[0] && policy.Statement[0].Resource;
                if (resource) {
                    var trimmed = String(resource).replace(/[*\/]+$/, "");
                    return /\.mpd$/i.test(trimmed) ? trimmed : trimmed + "/index.mpd";
                }
            } catch (error) {
                continue;
            }
        }
        return null;
    }

    function buildStreamCandidate(stream, playback) {
        var signCookie = stream.signCookie ? String(stream.signCookie) : "";
        var url = (readToggle("dash", false) && extractManifestUrlFromCookie(signCookie)) || String(stream.url).trim();
        var headers = { "Referer": BASE_URL + "/", "Origin": BASE_URL, "User-Agent": USER_AGENT };
        if (stream.signHeaderKey && stream.signCookie && /^[A-Za-z0-9_-]+$/.test(stream.signHeaderKey)) {
            headers[stream.signHeaderKey] = String(stream.signCookie);
        }
        if (signCookie && detectStreamFormat(stream.format, url) === "DASH") headers["Cookie"] = signCookie;
        var sizes = String(stream.resolutions || stream.resolution || stream.quality || "").split(",").map(function (part) {
            return parseInt(part, 10) || 0;
        });
        var top = Math.max.apply(null, sizes);
        var id = stream.id || stream.resourceId;
        return {
            url: url,
            sourceUrl: String(stream.url).trim(),
            sourceFormat: stream.format,
            format: detectStreamFormat(stream.format, url),
            resolution: parseResolution(top || url),
            headers: headers,
            streamId: id ? String(id) : playback.subjectId + "|" + playback.season + "|" + playback.episode,
            captionFormat: String(stream.format || "MP4")
        };
    }

    function playHeaders(subjectId, detailPath) {
        return {
            "Accept": "application/json",
            "User-Agent": USER_AGENT,
            "x-client-info": JSON.stringify({ timezone: "Asia/Colombo" }),
            "x-source": "",
            "Cookie": "token=",
            "Referer": BASE_URL + "/movies/" + detailPath + "?id=" + subjectId + "&type=%2Fmovie%2Fdetail&lang=en",
            "Origin": BASE_URL,
            "X-Request-Lang": "en"
        };
    }

    function fetchTrackStreams(playback, detailPath) {
        var isTv = mediaType === "tv";
        var headers = playHeaders(playback.subjectId, detailPath);
        var entries = [["subjectId", playback.subjectId], ["detailPath", detailPath]];
        if (isTv) entries.push(["se", String(playback.season)], ["ep", String(playback.episode)]);
        entries.push(["streamSignType", "1"]);

        function usable(list) {
            return list.filter(function (stream) { return isUsableStream(stream, isTv); });
        }

        return fetchPlayData(entries, headers).then(function (data) {
            var list = data ? usable(flatten([data.streams, data.hls, data.dash])) : [];
            return list.length ? list : fetchTvStreams(playback).then(usable);
        }).then(function (list) {
            return list.map(function (stream) { return buildStreamCandidate(stream, playback); });
        });
    }

    function fetchSubtitles(candidate, trackLanguage, subjectId, detailPath) {
        var path = "/wefeed-h5api-bff/subject/caption?format=" + encodeURIComponent(candidate.captionFormat) +
            "&id=" + encodeURIComponent(candidate.streamId) + "&subjectId=" + subjectId + "&detailPath=" + encodeURIComponent(detailPath);

        var headers = { "Accept": "application/json", "User-Agent": USER_AGENT, "Cookie": "token=", "Referer": BASE_URL + "/" };

        return fetchJson(API_BASE + path, headers).then(function (json) {
            return (json && json.data && json.data.captions) || [];
        }).then(function (captions) {
            var audioName = toAudioDisplayName(trackLanguage);
            var subtitles = [];
            captions.forEach(function (caption) {
                if (!caption || !caption.url) return;
                var rawLanguage = caption.lanName || caption.lan || "Unknown";
                var language = toLanguageName(rawLanguage);
                if (isArabicLanguage(rawLanguage, language)) return;
                subtitles.push({ url: caption.url, language: language, name: language + " (" + audioName + ")" });
            });
            return subtitles;
        });
    }

    function extractAudioTracks(subject, subjectId, detailPath) {
        var originalLanguage = "Original";
        var seenIds = Object.create(null);
        var tracks = [];
        (Array.isArray(subject.dubs) ? subject.dubs : []).forEach(function (dub) {
            var dubSubjectId = dub && dub.subjectId != null ? String(dub.subjectId) : "";
            var language = dub ? String(dub.lanName || dub.lanCode || "") : "";
            if (!dubSubjectId || !language) return;
            if (dubSubjectId === subjectId) {
                originalLanguage = language;
                return;
            }
            if (seenIds[dubSubjectId] === true || !dub.detailPath) return;
            seenIds[dubSubjectId] = true;
            tracks.push({ subjectId: dubSubjectId, language: language, detailPath: String(dub.detailPath) });
        });
        tracks.unshift({ subjectId: subjectId, language: originalLanguage, detailPath: detailPath });
        return tracks;
    }

    function resolveAudioTrack(context, track) {
        var playback = { subjectId: track.subjectId, season: context.season, episode: context.episode };
        return fetchTrackStreams(playback, track.detailPath).then(function (streams) {
            var enabled = streams.filter(function (candidate) {
                return isResolutionEnabled(candidate.resolution);
            });
            var dash = readToggle("dash", false);
            var candidates = enabled.filter(function (candidate) {
                return dash ? candidate.format !== "MP4" : candidate.format !== "DASH";
            });
            if (dash && !candidates.length) {
                candidates = enabled.map(function (candidate) {
                    var plain = copyObject(candidate);
                    plain.url = candidate.sourceUrl;
                    plain.format = detectStreamFormat(candidate.sourceFormat, candidate.sourceUrl);
                    plain.headers = copyObject(candidate.headers);
                    delete plain.headers.Cookie;
                    return plain;
                }).filter(function (candidate) {
                    return candidate.format === "MP4";
                });
            }
            console.log("[VidBox][track] " + track.language + " raw=" + streams.length + " res=" + enabled.length + " candidates=" + candidates.length);
            if (!candidates.length && readToggle("res_720p", true)) {
                var fallback = streams.filter(function (candidate) {
                    for (var i = 0; i < RESOLUTION_OPTIONS.length; i++) {
                        if (RESOLUTION_OPTIONS[i].resolution === candidate.resolution) return false;
                    }
                    return true;
                });
                var preferred = fallback.filter(function (candidate) {
                    return dash ? candidate.format !== "MP4" : candidate.format !== "DASH";
                });
                if (preferred.length) fallback = preferred;
                fallback.sort(function (a, b) {
                    return resolutionRank(b.resolution) - resolutionRank(a.resolution);
                });
                candidates = fallback.slice(0, 1);
                console.log("[VidBox][track] " + track.language + " fallback=" + (candidates.length ? candidates[0].resolution : "none"));
            }
            if (!candidates.length) return [];

            var subtitlesPromise = readToggle("subtitles", false)
                ? fetchSubtitles(candidates[0], track.language, track.subjectId, track.detailPath)
                : Promise.resolve([]);
            return subtitlesPromise.then(function (subtitles) {
                return candidates.map(function (candidate) {
                    var entry = copyObject(candidate);
                    entry.language = track.language;
                    entry.subtitles = subtitles;
                    return entry;
                });
            });
        }).then(null, function () {
            return [];
        });
    }

    function dedupe(candidates) {
        var seenUrls = Object.create(null);
        return candidates.filter(function (candidate) {
            if (seenUrls[candidate.url] === true) return false;
            seenUrls[candidate.url] = true;
            return true;
        });
    }

    function sortByResolution(candidates) {
        var entries = candidates.map(function (candidate, index) {
            return { candidate: candidate, index: index };
        });
        entries.sort(function (a, b) {
            return resolutionRank(b.candidate.resolution) - resolutionRank(a.candidate.resolution) || a.index - b.index;
        });
        return entries.map(function (entry) {
            return entry.candidate;
        });
    }

    function toStream(candidate, position) {
        var audioName = toAudioDisplayName(candidate.language);
        var prefix = IS_SMART || (IS_TV && mediaType === "tv") ? "" : buildSortTag(position);
        var quality = candidate.resolution === "Unknown" ? "Auto" : candidate.resolution;
        var label = prefix + PROVIDER + " \u2022 " + audioName + " \u2022 " + quality + " \u2022 " + candidate.format;
        var result = {
            name: label,
            title: label,
            url: candidate.url,
            quality: quality,
            headers: candidate.headers
        };
        if (candidate.format === "HLS") result.type = "hls";
        if (candidate.subtitles.length) result.subtitles = candidate.subtitles;
        return result;
    }

    try {
        var query = buildQuery();
        if (!query) return Promise.resolve([]);

        var tmdbInfo = fetchTmdbInfo();
        if (!guestToken) guestToken = fetchGuestToken();

        return tmdbInfo.then(function (metadata) {
            return metadata ? findMatchingSubjectId(metadata) : null;
        }).then(function (match) {
            if (!match) return [];
            var subjectId = String(match.subjectId);
            var detail = fetchH5Json("GET", "/wefeed-h5api-bff/detail?detailPath=" + encodeURIComponent(match.detailPath), null);
            if (!BLOCKING) getSession(playHeaders(subjectId, String(match.detailPath)));
            return detail.then(function (data) {
                var subject = (data && data.subject) || {};
                var allTracks = extractAudioTracks(subject, subjectId, String(match.detailPath));
                var enabledTracks = allTracks.filter(isTrackEnabled);
                console.log("[VidBox][audio] total=" + allTracks.length + " enabled=" + enabledTracks.length + " [" + enabledTracks.map(function (track) { return track.language; }).join(", ") + "]");
                var context = { season: query.season, episode: query.episode };
                return runAll(enabledTracks, function (track) {
                    return resolveAudioTrack(context, track);
                }).then(function (ready) {
                    return sortByResolution(dedupe(flatten(ready))).map(toStream);
                });
            });
        }).then(null, function () {
            return [];
        });
    } catch (e) {
        return Promise.resolve([]);
    }
}

function onSettings() {
    var always = ["Original", "English Dub"];
    var labels = [
        "Original",
        "Arabic Dub", "Bengali Dub", "English Dub", "Espa\u00F1ol [Latino]", "French Dub",
        "German Dub", "Hindi Dub", "Indonesian Dub", "Italian Dub", "Japanese Dub",
        "Kannada Dub", "Korean Dub", "Malay Dub", "Malayalam Dub", "Portugu\u00EAs",
        "Portugu\u00EAs [Brasil]", "Punjabi Dub", "Russian Dub", "Espa\u00F1ol", "Tagalog Dub",
        "Tamil Dub", "Telugu Dub", "Thai Dub", "Turkish Dub", "Urdu Dub"
    ];
    var layout = [
        { type: "header", label: "MovieBox" },
        {
            type: "toggle",
            key: "subtitles",
            label: "Subtitles",
            defaultValue: false,
            description: "Subtitles for each audio track [Default & Recommended: Disabled]"
        },
        {
            type: "toggle",
            key: "dash",
            label: "DASH streams",
            defaultValue: false,
            description: "Shows DASH streams instead of MP4, falls back to MP4 if a track has no DASH"
        },
        { type: "header", label: "Resolutions" },
        { type: "info", label: "Only the enabled resolutions are returned. Dubs with no 720p+ source fall back to their best available stream." },
        { type: "toggle", key: "res_2160p", label: "2160p (4K)", defaultValue: true },
        { type: "toggle", key: "res_1080p", label: "1080p", defaultValue: true },
        { type: "toggle", key: "res_720p", label: "720p", defaultValue: true },
        { type: "header", label: "Audio tracks" },
        { type: "info", label: "All available audio tracks are on by default. Turned-off tracks are skipped entirely and never requested." }
    ];
    labels.forEach(function (label) {
        if (always.indexOf(label) !== -1) return;
        layout.push({
            type: "toggle",
            key: "dub_" + label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, ""),
            label: label,
            defaultValue: true
        });
    });
    return Promise.resolve(layout);
}

// ---- [VidBox] logging wrapper (kept from the old vidbox.js) ----
var __vidboxCore = getStreams;
var __vidboxOnSettings = onSettings;

function getVidboxStreams(tmdbId, mediaType, season, episode) {
  const started = Date.now();
  const seasonNum = season == null ? 1 : season;
  const episodeNum = episode == null ? 1 : episode;
  console.log(`[VidBox][start] tmdb=${tmdbId} type=${mediaType} season=${seasonNum} episode=${episodeNum}`);
  const args = [tmdbId, mediaType, season, episode];
  return diagnostics.run(function () { return __vidboxCore(tmdbId, mediaType, season, episode); }, args)
    .then(function (streams) {
      const list = Array.isArray(streams) ? streams : [];
      console.log(`[VidBox][finish] streams=${list.length} elapsed=${Date.now() - started}ms`);
      return list;
    })
    .catch(function (error) {
      console.error(`[VidBox][finish] error=${error && error.message} elapsed=${Date.now() - started}ms`);
      return [];
    });
}

module.exports = {
  getVidboxStreams: getVidboxStreams,
  getStreams: getVidboxStreams,
  onSettings: __vidboxOnSettings,
};
