require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { normalizeTokenHash } = require('./streamToken');
const { normalizeProviderMap } = require('./providerMap');
// Relocated user-config.json into utils directory; maintain backward-compatible fallback
const NEW_OVERRIDE_PATH = path.join(process.cwd(), 'utils', 'user-config.json');
const LEGACY_OVERRIDE_PATH = path.join(process.cwd(), 'user-config.json');
const OVERRIDE_PATH = (fs.existsSync(NEW_OVERRIDE_PATH) || !fs.existsSync(LEGACY_OVERRIDE_PATH)) ? NEW_OVERRIDE_PATH : LEGACY_OVERRIDE_PATH;
const CONFIG_SCHEMA_VERSION = 1; // Increment when structure / semantics change

function parseJsonMaybe(val) {
  if (typeof val !== 'string' || !val) return null;
  const trimmed = val.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try { return JSON.parse(trimmed); } catch { return null; }
  }
  return null;
}

function normalizeMovieboxSettings(value) {
  const settings = typeof value === 'string' ? parseJsonMaybe(value) : value;
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return {};
  return Object.fromEntries(Object.entries(settings).filter(([key, enabled]) =>
    /^(subtitles|all_audio_tracks|hardsub_tracks|debug_logs|proxy_enabled|res_(2160p|1440p|1080p|720p|480p|360p)|dub_[a-z0-9_]+)$/.test(key) &&
    typeof enabled === 'boolean'
  ));
}

function isValidMovieboxSettings(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.entries(value).every(([key, enabled]) =>
    /^(subtitles|all_audio_tracks|hardsub_tracks|debug_logs|proxy_enabled|res_(2160p|1440p|1080p|720p|480p|360p)|dub_[a-z0-9_]+)$/.test(key) &&
    typeof enabled === 'boolean'
  );
}

function parseCookies(raw) {
  if (!raw) return [];
  const text = raw.trim();
  if (!text) return [];
  let arr = [];
  const json = parseJsonMaybe(text);
  if (Array.isArray(json)) arr = json; else {
    arr = text.split(/[,;\n]+/).map(s => s.trim()).filter(Boolean);
  }
  return Array.from(new Set(arr.map(c => c.replace(/^ui=/,'').trim()).filter(Boolean)));
}

function readOverrideFile() {
  try {
    if (fs.existsSync(OVERRIDE_PATH)) {
      const raw = fs.readFileSync(OVERRIDE_PATH, 'utf8');
      const data = JSON.parse(raw);
      return data && typeof data === 'object' ? data : {};
    }
  } catch (e) {
    console.warn('[config] Failed to read override file:', e.message);
  }
  return {};
}

function writeOverrideFile(obj) {
  try {
    fs.writeFileSync(OVERRIDE_PATH, JSON.stringify(obj, null, 2));
    return true;
  } catch (e) {
    console.error('[config] Failed to write override file:', e.message);
    return false;
  }
}

function writeMovieboxSettingsToEnv(settings) {
  const envPath = path.join(process.cwd(), '.env');
  let original;
  try {
    original = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
    const line = `MOVIEBOX_SETTINGS='${JSON.stringify(settings)}'`;
    const updated = /^MOVIEBOX_SETTINGS\s*=.*$/m.test(original)
      ? original.replace(/^MOVIEBOX_SETTINGS\s*=.*$/m, line)
      : `${original}${original && !original.endsWith('\n') ? '\n' : ''}${line}\n`;
    fs.writeFileSync(envPath, updated, 'utf8');
    return original;
  } catch (error) {
    console.error('[config] Failed to write MovieBox settings to .env:', error.message);
    return null;
  }
}

function getProviderNames() {
  try {
    const providersDir = path.join(process.cwd(), 'providers');
    if (!fs.existsSync(providersDir)) return [];
    return fs.readdirSync(providersDir)
      .filter(file => file.endsWith('.js') && file !== 'registry.js')
      .map(file => path.parse(file).name.toLowerCase());
  } catch (e) {
    console.warn('[config] Failed to scan providers directory:', e.message);
    return [];
  }
}

function normalizeConfig(base) {
  const cfg = { ...base };
  // Marker: if user explicitly provided an empty array for tmdbApiKeys in override file we should not resurrect legacy key
  const explicitEmptyKeys = Array.isArray(cfg.tmdbApiKeys) && cfg.tmdbApiKeys.length === 0 && Object.prototype.hasOwnProperty.call(base,'tmdbApiKeys');
  if (!cfg.configVersion) cfg.configVersion = CONFIG_SCHEMA_VERSION;
  // Derive structured views
  cfg.minQualities = parseJsonMaybe(cfg.minQualitiesRaw) || (cfg.minQualitiesRaw ? { default: cfg.minQualitiesRaw } : null);
  cfg.excludeCodecs = parseJsonMaybe(cfg.excludeCodecsRaw) || null;
  cfg.febboxCookies = Array.isArray(cfg.febboxCookies) ? cfg.febboxCookies : parseCookies(cfg.febboxCookies);
  cfg.movieboxSettings = normalizeMovieboxSettings(cfg.movieboxSettings);
  const autoDownloadMinutes = Number(cfg.proxyAutoDownloadMinutes);
  cfg.proxyAutoDownloadMinutes = [5, 10, 15].includes(autoDownloadMinutes) ? autoDownloadMinutes : 0;
  if (cfg.vidfastProxyEnabled === 'true') cfg.vidfastProxyEnabled = true;
  else if (cfg.vidfastProxyEnabled === 'false') cfg.vidfastProxyEnabled = false;
  if (cfg.vidfastProxyEnabled === undefined) cfg.vidfastProxyEnabled = false;
  if (cfg.vidyProxyEnabled === 'true') cfg.vidyProxyEnabled = true;
  else if (cfg.vidyProxyEnabled === 'false') cfg.vidyProxyEnabled = false;
  if (cfg.vidyProxyEnabled === undefined) cfg.vidyProxyEnabled = false;
  if (cfg.bingebangProxyEnabled === 'true') cfg.bingebangProxyEnabled = true;
  else if (cfg.bingebangProxyEnabled === 'false') cfg.bingebangProxyEnabled = false;
  if (cfg.bingebangProxyEnabled === undefined) cfg.bingebangProxyEnabled = false;
  const legacyPreferredProxyEnabled = cfg.preferredProxyEnabled;
  for (const provider of ['moviebox', 'vidfast', 'vidrock', 'vidy', 'bingebang', 'videasy', 'vidlove', 'superstream', 'bowler', 'cinesrc', 'barbarian', 'framextv', 'miner', 'titan', 'valkyrie']) {
    const key = `${provider}ProxyEnabled`;
    if (provider !== 'moviebox') {
      if (cfg[key] === 'true') cfg[key] = true;
      else if (cfg[key] === 'false') cfg[key] = false;
      if (cfg[key] === undefined) cfg[key] = false;
    }
    const preferredKey = `${provider}PreferredProxyEnabled`;
    if (cfg[preferredKey] === 'true') cfg[preferredKey] = true;
    else if (cfg[preferredKey] === 'false') cfg[preferredKey] = false;
    if (cfg[preferredKey] === undefined) {
      cfg[preferredKey] = legacyPreferredProxyEnabled === undefined
        ? true
        : legacyPreferredProxyEnabled !== false && legacyPreferredProxyEnabled !== 'false';
    }
  }
  delete cfg.preferredProxyEnabled;
  // TMDB multi-key support: allow tmdbApiKeys (array) or legacy single tmdbApiKey
  if (cfg.tmdbApiKeys && !Array.isArray(cfg.tmdbApiKeys)) {
    if (typeof cfg.tmdbApiKeys === 'string') {
      // split by newline/comma/semicolon
      cfg.tmdbApiKeys = cfg.tmdbApiKeys.split(/[\n,;]+/).map(s=>s.trim()).filter(Boolean);
    } else cfg.tmdbApiKeys = [];
  }
  if (!cfg.tmdbApiKeys || !cfg.tmdbApiKeys.length) {
    if (!explicitEmptyKeys && cfg.tmdbApiKey) cfg.tmdbApiKeys = [cfg.tmdbApiKey];
    else cfg.tmdbApiKeys = [];
  }
  // If user explicitly cleared tmdbApiKeys via override, also clear legacy single key so it is not shown
  if (explicitEmptyKeys) {
    cfg.tmdbApiKey = null;
  }
  // Ensure dedupe + trim
  cfg.tmdbApiKeys = Array.from(new Set(cfg.tmdbApiKeys.map(k=>String(k).trim()).filter(Boolean)));
  // Do not expose legacy single-key field in merged config output
  delete cfg.tmdbApiKey;
  
  // Dynamic provider enable flags
  const providerNames = getProviderNames();
  const boolKeys = providerNames.map(name => `enable${name.charAt(0).toUpperCase() + name.slice(1)}Provider`);
  boolKeys.push('disableCache', 'enablePStreamApi', 'disableUrlValidation', 'disable4khdhubUrlValidation', 'enableProxy');
  
  boolKeys.forEach(k=>{ if (cfg[k] === 'true') cfg[k] = true; else if (cfg[k] === 'false') cfg[k] = false; });
  
  // Set defaults for provider enable flags
  providerNames.forEach(name => {
    const flag = `enable${name.charAt(0).toUpperCase() + name.slice(1)}Provider`;
    if (cfg[flag] === undefined) cfg[flag] = true; // Default to enabled
  });
  
  // Default values for other flags
  if (cfg.disableCache === undefined) cfg.disableCache = false;
  if (cfg.enablePStreamApi === undefined) cfg.enablePStreamApi = true;
  if (cfg.enableProxy === undefined) cfg.enableProxy = false; // default off
  // Proxy features removed; always use direct connections
  if (cfg.disableUrlValidation === undefined) cfg.disableUrlValidation = false;
  if (cfg.disable4khdhubUrlValidation === undefined) cfg.disable4khdhubUrlValidation = false;
  // TMDB ID used by the dashboard's "Run Provider Functional Checks" feature
  if (!cfg.providerCheckTmdbId) cfg.providerCheckTmdbId = '278';
  if (!cfg.animeProviderCheckTmdbId) cfg.animeProviderCheckTmdbId = '1363974';
  // MoviesTv functional checks can target either a movie or a specific TV episode
  if (cfg.providerCheckType !== 'series') cfg.providerCheckType = 'movie';
  if (!/^\d+$/.test(String(cfg.providerCheckSeriesTmdbId == null ? '' : cfg.providerCheckSeriesTmdbId))) {
    cfg.providerCheckSeriesTmdbId = '1396';
  }
  const checkSeason = Number(cfg.providerCheckSeason);
  if (!Number.isInteger(checkSeason) || checkSeason < 1) cfg.providerCheckSeason = '1';
  const checkEpisode = Number(cfg.providerCheckEpisode);
  if (!Number.isInteger(checkEpisode) || checkEpisode < 1) cfg.providerCheckEpisode = '1';
  // Stream API token: accept the env-style uppercase alias too (people paste
  // STREAM_TOKEN_HASH straight out of .env into the override file), then keep
  // only a canonical sha256 hex string; anything else means "unset".
  if (!cfg.streamTokenHash && cfg.STREAM_TOKEN_HASH) cfg.streamTokenHash = cfg.STREAM_TOKEN_HASH;
  cfg.streamTokenHash = normalizeTokenHash(cfg.streamTokenHash);
  delete cfg.STREAM_TOKEN_HASH;
  // Provider -> media category map. Overridable from the admin panel; unknown
  // providers are dropped and any provider left without a valid category falls
  // back to its shipped default.
  cfg.providerMap = normalizeProviderMap(cfg.providerMap, getProviderNames());
  return cfg;
}

function applyConfigToEnv(cfg){
  // Mirror config values into process.env so legacy provider code continues to work without .env file
  if (cfg.port) process.env.API_PORT = String(cfg.port);
  // Backward compat: set single TMDB_API_KEY env to first key if available
  if (cfg.tmdbApiKeys && cfg.tmdbApiKeys.length) process.env.TMDB_API_KEY = cfg.tmdbApiKeys[0];
  else if (cfg.tmdbApiKey) process.env.TMDB_API_KEY = cfg.tmdbApiKey; else delete process.env.TMDB_API_KEY;
  if (cfg.defaultProviders) process.env.DEFAULT_PROVIDERS = cfg.defaultProviders.join(',');
  if (cfg.minQualitiesRaw) process.env.MIN_QUALITIES = cfg.minQualitiesRaw; else delete process.env.MIN_QUALITIES;
  if (cfg.excludeCodecsRaw) process.env.EXCLUDE_CODECS = cfg.excludeCodecsRaw; else delete process.env.EXCLUDE_CODECS;
  if (cfg.febboxCookies && cfg.febboxCookies.length) process.env.FEBBOX_COOKIES = cfg.febboxCookies.join(',');
  else delete process.env.FEBBOX_COOKIES;
  if (cfg.defaultRegion) process.env.DEFAULT_REGION = cfg.defaultRegion; else delete process.env.DEFAULT_REGION;
  process.env.MOVIEBOX_SETTINGS = JSON.stringify(cfg.movieboxSettings || {});
  
  // Dynamic provider enable flags
  const providerNames = getProviderNames();
  providerNames.forEach(name => {
    const flag = `enable${name.charAt(0).toUpperCase() + name.slice(1)}Provider`;
    const envName = `ENABLE_${name.toUpperCase()}_PROVIDER`;
    process.env[envName] = cfg[flag] ? 'true' : 'false';
  });
  
  // Caching / validation / PStream
  process.env.DISABLE_CACHE = cfg.disableCache ? 'true':'false';
  process.env.ENABLE_PSTREAM_API = cfg.enablePStreamApi ? 'true':'false';
  process.env.DISABLE_URL_VALIDATION = cfg.disableUrlValidation ? 'true':'false';
  process.env.DISABLE_4KHDHUB_URL_VALIDATION = cfg.disable4khdhubUrlValidation ? 'true':'false';
  process.env.ENABLE_PROXY = cfg.enableProxy ? 'true':'false';
  if (cfg.providerCheckTmdbId) process.env.PROVIDER_CHECK_TMDB_ID = String(cfg.providerCheckTmdbId);
  else delete process.env.PROVIDER_CHECK_TMDB_ID;
  if (cfg.streamTokenHash) process.env.STREAM_TOKEN_HASH = cfg.streamTokenHash;
  else delete process.env.STREAM_TOKEN_HASH;
  // Showbox specific
  if (cfg.showboxCacheDir) process.env.SHOWBOX_CACHE_DIR = cfg.showboxCacheDir; else delete process.env.SHOWBOX_CACHE_DIR;
  // Proxy settings removed; ensure legacy envs are cleared
  delete process.env.SHOWBOX_USE_ROTATING_PROXY;
  delete process.env.SHOWBOX_PROXY_URL_VALUE;
  delete process.env.SHOWBOX_PROXY_URL_ALTERNATE;
  delete process.env.VIDZEE_PROXY_URL;
  delete process.env.VIDSRC_PROXY_URL;
  delete process.env.MOVIESMOD_PROXY_URL;
  if (cfg.defaultRegion) process.env.FEBBOX_REGION = cfg.defaultRegion; // alias
}

function loadConfig() {
  // Start with env for backward compat, then override with user-config.json
  const envCfg = {
    port: Number(process.env.API_PORT) || 8787,
    defaultRegion: process.env.DEFAULT_REGION || process.env.FEBBOX_REGION || null,
  defaultProviders: (process.env.DEFAULT_PROVIDERS || '').split(/[\s,]+/).map(p=>p.trim().toLowerCase()).filter(Boolean),
    minQualitiesRaw: process.env.MIN_QUALITIES || null,
    excludeCodecsRaw: process.env.EXCLUDE_CODECS || null,
    tmdbApiKey: process.env.TMDB_API_KEY || null,
  tmdbApiKeys: parseJsonMaybe(process.env.TMDB_API_KEYS) || null,
    febboxCookies: parseCookies(process.env.FEBBOX_COOKIES),
    // Extended advanced config (may not exist in env)
    disableCache: process.env.DISABLE_CACHE,
    enablePStreamApi: process.env.ENABLE_PSTREAM_API,
    showboxCacheDir: process.env.SHOWBOX_CACHE_DIR || null,
    // Proxy/env paths removed; always direct connections
    disableUrlValidation: process.env.DISABLE_URL_VALIDATION,
    disable4khdhubUrlValidation: process.env.DISABLE_4KHDHUB_URL_VALIDATION,
    enableProxy: process.env.ENABLE_PROXY,
    providerCheckTmdbId: process.env.PROVIDER_CHECK_TMDB_ID || null,
    streamTokenHash: process.env.STREAM_TOKEN_HASH || null,
    movieboxSettings: parseJsonMaybe(process.env.MOVIEBOX_SETTINGS)
  };
  
  // Dynamic provider enable flags from env
  const providerNames = getProviderNames();
  providerNames.forEach(name => {
    const envName = `ENABLE_${name.toUpperCase()}_PROVIDER`;
    envCfg[`enable${name.charAt(0).toUpperCase() + name.slice(1)}Provider`] = process.env[envName];
  });
  
  const override = readOverrideFile();
  const merged = { ...envCfg, ...override };
  const normalized = normalizeConfig(merged);
  applyConfigToEnv(normalized); // ensure providers see updated process.env values
  return normalized;
}

const config = loadConfig();

function saveConfigPatch(patch) {
  const currentOverride = readOverrideFile();
  const updated = { ...currentOverride, ...patch };
  delete updated.preferredProxyEnabled;
  if (!updated.configVersion) updated.configVersion = CONFIG_SCHEMA_VERSION;
  // Remove keys set to null to fall back to env
  Object.keys(updated).forEach(k => { if (updated[k] === null) delete updated[k]; });
  let previousEnv = null;
  if (Object.prototype.hasOwnProperty.call(patch, 'movieboxSettings')) {
    const settings = normalizeMovieboxSettings(patch.movieboxSettings);
    if (!isValidMovieboxSettings(patch.movieboxSettings)) return false;
    previousEnv = writeMovieboxSettingsToEnv(settings);
    if (previousEnv === null) return false;
    updated.movieboxSettings = settings;
  }
  if (writeOverrideFile(updated)) {
    Object.assign(config, loadConfig());
    return true;
  }
  if (previousEnv !== null) {
    try {
      fs.writeFileSync(path.join(process.cwd(), '.env'), previousEnv, 'utf8');
    } catch (error) {
      console.error('[config] Failed to restore .env after MovieBox config save failed:', error.message);
    }
  }
  return false;
}

module.exports = {
  config,
  reloadConfig: () => Object.assign(config, loadConfig()),
  saveConfigPatch,
  isValidMovieboxSettings,
  OVERRIDE_PATH,
  CONFIG_SCHEMA_VERSION
};
