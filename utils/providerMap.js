'use strict';

// Provider -> media category mapping.
//
// The map decides which providers are asked for a given request type:
//
//   'Movies'    - resolves movies only
//   'Tv'        - resolves TV series only
//   'movies_tv' - resolves both movies and TV series
//   'Anime'     - resolves anime (movies and series alike)
//
// A provider can hold more than one category. MovieBox, for example, serves
// Hollywood movies and anime, so it is mapped to ['movies_tv', 'Anime'].
//
// The defaults below are the shipped classification. They can be overridden
// at runtime from the admin panel ("Provider Map"), which persists the map to
// utils/user-config.json under the "providerMap" key.

const CATEGORY_TOKENS = ['Movies', 'Tv', 'movies_tv', 'Anime'];

// Which provider tokens answer a request for each request category.
// 'movies_tv' is the wildcard that answers both a movie request and a
// series request.
const CATEGORY_SERVED_BY = {
    Movies: ['Movies', 'movies_tv'],
    Tv: ['Tv', 'movies_tv'],
    Anime: ['Anime']
};

// The inverse: which request categories a single provider token covers.
const TOKEN_COVERS = {
    Movies: ['Movies'],
    Tv: ['Tv'],
    movies_tv: ['Movies', 'Tv'],
    Anime: ['Anime']
};

const DEFAULT_PROVIDER_MAP = {
    "4khdhub": ["movies_tv"],
    "a111477": ["movies_tv"],
    "allwish": ["Anime"],
    "anikage": ["Anime"],
    "anicine": ["Anime"],
    "anikoto": ["Anime"],
    "anime-dekho": ["Anime"],
    "animekai": ["Anime"],
    "animekhor": ["Anime"],
    "animeonsen": ["Anime"],
    "animepika": ["Anime"],
    "animesalt": ["Anime"],
    "anizone": ["Anime"],
    "anipm": ["Anime"],
    "anv": ["Anime"],
    "barbarian": ["movies_tv"],
    "bingebang": ["movies_tv","Anime"],
    "bower": ["movies_tv"],
    "byse": ["movies_tv"],
    "castletv": ["movies_tv"],
    "cinejoy": ["movies_tv"],
    "cinejoytv": ["movies_tv"],
    "cinesrc": ["movies_tv"],
    "cinestream": ["movies_tv"],
    "dahmermovies": ["movies_tv"],
    "desiflix": ["movies_tv"],
    "dexter": ["movies_tv"],
    "duro": ["movies_tv"],
    "flixcloud": ["Anime"],
    "framextv": ["movies_tv"],
    "arrowtv": ["movies_tv"],
    "cuebox": ["movies_tv"],
    "hexa": ["movies_tv"],
    "hianime": ["Anime"],
    "kickassanime": ["Anime"],
    "kisskh": ["movies_tv","Anime"],
    "mapple": ["movies_tv"],
    "megaplay": ["Anime"],
    "meowtv": ["movies_tv"],
    "miner": ["movies_tv"],
    "moviebox": ["movies_tv","Anime"],
    "moviesdrive1": ["movies_tv"],
    "movieshunt": ["movies_tv"],
    "moviesjoy": ["movies_tv"],
    "movix": ["movies_tv"],
    "netmirror": ["movies_tv"],
    "noxpulse": ["movies_tv"],
    "onetouchtv": ["movies_tv"],
    "playimdb": ["movies_tv"],
    "reanime": ["Anime"],
    "showbox": ["movies_tv"],
    "streamflix": ["movies_tv"],
    "superstream": ["movies_tv"],
    "titan": ["movies_tv"],
    "toonix": ["Anime"],
    "toonworld4all": ["Anime"],
    "uhdmovies": ["movies_tv"],
    "valkyrie": ["movies_tv"],
    "vaplayer": ["movies_tv"],
    "vegamovies": ["movies_tv"],
    "vidbolt": ["movies_tv"],
    "vidbox": ["movies_tv"],
    "videasy": ["movies_tv"],
    "vidfast": ["movies_tv"],
    "vidlink": ["movies_tv"],
    "vidlove": ["movies_tv"],
    "vidly": ["movies_tv"],
    "vidrock": ["movies_tv"],
    "vidsrc": ["movies_tv"],
    "vidy": ["movies_tv"],
    "vixsrc": ["movies_tv"],
    "watchanimeworld": ["Anime"],
    "wcoflix": ["Anime"],
    "zxcstreams": ["movies_tv"],};

function isPlainObject(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

// Coerce a stored value into a clean array of category tokens.
function normalizeCategories(value) {
    const list = Array.isArray(value) ? value : (typeof value === 'string' ? [value] : []);
    const tokens = [];
    for (const token of list) {
        if (typeof token !== 'string') continue;
        const trimmed = token.trim();
        if (!CATEGORY_TOKENS.includes(trimmed)) continue;
        if (!tokens.includes(trimmed)) tokens.push(trimmed);
    }
    return tokens;
}

// Merge a stored map over the defaults. Unknown providers are dropped and
// known providers always end up with at least one valid category.
function normalizeProviderMap(raw, knownNames) {
    const source = isPlainObject(raw) ? raw : {};
    const names = Array.isArray(knownNames) && knownNames.length
        ? knownNames.map(name => String(name).toLowerCase())
        : Object.keys(DEFAULT_PROVIDER_MAP);
    const result = {};
    for (const name of names) {
        const stored = Object.prototype.hasOwnProperty.call(source, name)
            ? normalizeCategories(source[name])
            : [];
        const fallback = normalizeCategories(DEFAULT_PROVIDER_MAP[name]);
        const categories = stored.length ? stored : fallback;
        if (categories.length) result[name] = categories;
    }
    return result;
}

// Does a provider answer requests for this category?
function providerServesCategory(categories, category) {
    const list = Array.isArray(categories) ? categories : [categories];
    const wanted = CATEGORY_SERVED_BY[category] || [category];
    return wanted.some(token => list.includes(token));
}

// The request categories a provider effectively serves, expanded from the
// wildcard. A provider mapped to 'movies_tv' serves both Movies and Tv.
function effectiveCategories(categories) {
    const list = Array.isArray(categories) ? categories : [categories];
    const expanded = [];
    for (const token of list) {
        for (const alias of TOKEN_COVERS[token] || []) {
            if (!expanded.includes(alias)) expanded.push(alias);
        }
    }
    return expanded;
}

module.exports = {
    CATEGORY_TOKENS,
    CATEGORY_SERVED_BY,
    TOKEN_COVERS,
    DEFAULT_PROVIDER_MAP,
    normalizeCategories,
    normalizeProviderMap,
    providerServesCategory,
    effectiveCategories
};
