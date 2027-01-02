const { installConsoleLogCapture, getConsoleLogs } = require('./utils/consoleLogs');
installConsoleLogCapture();
require('dotenv').config();
const express = require('express');
const cors = require('cors');
const os = require('os');
const {
  config, saveConfigPatch, isValidMovieboxSettings, OVERRIDE_PATH
} = require('./utils/config');
const { authenticate, issueSession, requireAuth, getSession, updatePassword } = require('./utils/auth');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { listProviders, getProvider, getCookieStats, providerServesCategory, reloadProviderMap, getProviderMap } = require('./providers/registry');
const { CATEGORY_TOKENS, DEFAULT_PROVIDER_MAP, normalizeProviderMap } = require('./utils/providerMap');
const { createProxyRoutes, createFlixcloudRoutes, processFlixcloudStreams, processStreamsForProxy } = require('./proxy/proxyServer');
const { resolveImdbId } = require('./utils/tmdb');
const { applyFilters } = require('./utils/streamFilters');
const { requireStreamToken, hashStreamToken, isValidStreamTokenFormat, normalizeTokenHash } = require('./utils/streamToken');

const app = express();
app.set('trust proxy', 1);

function isValidHttpProxyUrl(value) {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' && !!url.hostname && !!url.port &&
      !url.username && !url.password && url.pathname === '/' &&
      !url.search && !url.hash;
  } catch {
    return false;
  }
}

// Raw JSON documents have no HTML icon link. Browsers look at the origin root
// for /favicon.ico, including when the API is mounted under a sub-path.
app.get('/favicon.ico', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'favicon.ico'), { maxAge: '1h' });
});

// --- Sub-path mounting (e.g. hosted at https://host/kiduyuTv_providers) ---
// MOUNT_PATH lets the whole app live under a prefix. Everything below is
// registered on a router, which is then mounted at the prefix. Leave it empty
// to serve from the domain root (plain localhost / Docker setups).
function normalizeMountPath(raw) {
  if (typeof raw !== 'string') return '';
  let value = raw.trim();
  if (!value || value === '/') return '';
  if (!value.startsWith('/')) value = '/' + value;
  return value.replace(/\/+$/, '');
}
const MOUNT_PATH = normalizeMountPath(process.env.MOUNT_PATH);
const router = express.Router();
const errorPages = require('./utils/errorPages').createErrorPages(MOUNT_PATH);
app.use(errorPages.middleware);
router.get('/error.html', (req, res) => errorPages.send(req, res, req.query.status || 500));

if (config.enableProxy) {
  console.log('[startup] enableProxy flag active: mounting proxy routes');
  createProxyRoutes(router, MOUNT_PATH);
} else {
  console.log('[startup] enableProxy flag disabled: proxy routes not mounted');
}
createFlixcloudRoutes(router, MOUNT_PATH);
if (MOUNT_PATH) console.log(`[startup] MOUNT_PATH active: serving under ${MOUNT_PATH}`);

// --- Simple In-Memory Rate Limiting for /auth/login ---
const loginAttempts = new Map(); // key: ip, value: { count, first, last, lockedUntil }
const MAX_ATTEMPTS_WINDOW = 5; // attempts allowed
const WINDOW_MS = 10 * 60 * 1000; // 10 minutes window
const BASE_LOCK_MS = 5 * 60 * 1000; // 5 minutes base lock

function getClientIp(req){
  return (req.headers['x-forwarded-for'] || req.connection.remoteAddress || '').split(',')[0].trim();
}

function recordLoginFailure(ip){
  const now = Date.now();
  let entry = loginAttempts.get(ip);
  if (!entry) {
    entry = { count:1, first: now, last: now, lockedUntil:0 };
    loginAttempts.set(ip, entry);
    return entry;
  }
  // Reset window if outside timeframe and not locked
  if (now - entry.first > WINDOW_MS && now > entry.lockedUntil) {
    entry.count = 1;
    entry.first = now;
  } else {
    entry.count++;
  }
  entry.last = now;
  if (entry.count > MAX_ATTEMPTS_WINDOW) {
    // Exponential backoff lock: base * 2^(count - limit)
    const over = entry.count - MAX_ATTEMPTS_WINDOW;
    const lockMs = BASE_LOCK_MS * Math.min(8, Math.pow(2, over-1));
    entry.lockedUntil = now + lockMs;
  }
  return entry;
}

function canAttempt(ip){
  const entry = loginAttempts.get(ip);
  if (!entry) return { allowed:true };
  const now = Date.now();
  if (entry.lockedUntil && now < entry.lockedUntil) {
    return { allowed:false, retryAfter: Math.ceil((entry.lockedUntil - now)/1000) };
  }
  if (now - entry.first > WINDOW_MS) {
    // Window passed; reset
    loginAttempts.delete(ip);
    return { allowed:true };
  }
  return { allowed:true };
}

function recordLoginSuccess(ip){
  // On success clear state to avoid lingering count
  loginAttempts.delete(ip);
}

// Guard against premature process.exit from imported legacy modules, but allow controlled restarts
const realProcessExit = process.exit.bind(process);
const instanceId = require('crypto').randomUUID();
const { restartMode } = require('./utils/restartMode');
let restartPending = false;
let shutdownManager;
function scheduleRestart() {
  if (restartPending) return;
  restartPending = true;
  // The restart endpoint calls this after its response has flushed.
  setTimeout(() => shutdownManager.shutdown('restart'), 300);
}
let allowControlledExit = false;
process.exit = function(code){
  if (allowControlledExit) return realProcessExit(code);
  console.warn('[diagnostic] Intercepted process.exit with code', code, new Error('exit trace').stack);
  // keep process alive for debugging
};
setImmediate(()=>console.log('[diagnostic] post-start setImmediate fired'));
router.use(cors());
router.use((req, res, next) => {
  if (restartPending) {
    res.setHeader('Connection', 'close');
    return res.status(503).json({ success: false, error: 'SERVER_RESTARTING' });
  }
  next();
});
router.use(express.json());

// --- Auth Routes (login before static serving) ---
router.post('/auth/login', (req,res) => {
  const { username, password } = req.body || {};
  const ip = getClientIp(req);
  const attemptState = canAttempt(ip);
  if (!attemptState.allowed) {
    res.setHeader('Retry-After', String(attemptState.retryAfter));
    return res.status(429).json({ success:false, error:'TOO_MANY_ATTEMPTS', retryAfter: attemptState.retryAfter });
  }
  if (!username || !password) return res.status(400).json({ success:false, error:'MISSING_CREDENTIALS' });
  if (!authenticate(username, password)) {
    const entry = recordLoginFailure(ip);
    if (entry.lockedUntil && Date.now() < entry.lockedUntil) {
      const retryAfter = Math.ceil((entry.lockedUntil - Date.now())/1000);
      res.setHeader('Retry-After', String(retryAfter));
      return res.status(429).json({ success:false, error:'LOCKED', retryAfter });
    }
    return res.status(401).json({ success:false, error:'INVALID_CREDENTIALS', remaining: Math.max(0, MAX_ATTEMPTS_WINDOW - entry.count) });
  }
  recordLoginSuccess(ip);
  const token = issueSession(username);
  res.setHeader('Set-Cookie', `session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${12*60*60}`);
  res.json({ success:true, username });
});

router.post('/auth/logout', (req,res) => {
  res.setHeader('Set-Cookie', 'session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
  res.json({ success:true });
});

router.get('/auth/session', (req,res) => {
  const sess = getSession(req);
  if (!sess) return res.json({ authenticated:false });
  res.json({ authenticated:true, username: sess.u });
});

router.post('/auth/change-password', requireAuth, (req,res) => {
  const { oldPassword, newPassword } = req.body || {};
  if (!oldPassword || !newPassword) return res.status(400).json({ success:false, error:'MISSING_FIELDS' });
  const sess = req.session;
  if (!authenticate(sess.u, oldPassword)) return res.status(401).json({ success:false, error:'INVALID_OLD_PASSWORD' });
  if (newPassword.length < 8) return res.status(400).json({ success:false, error:'PASSWORD_TOO_SHORT' });
  if (!updatePassword(sess.u, newPassword)) return res.status(500).json({ success:false, error:'UPDATE_FAILED' });
  res.json({ success:true, message:'PASSWORD_UPDATED' });
});

// --- Admin asset cache-busting -------------------------------------------
// The admin UI is plain static files. If a browser (or a CDN sitting in
// front of the deployment) keeps an older copy of index.js, the Provider Map
// panel renders empty, because the panel is filled in by script. Two
// independent defences:
//   1. admin assets are served with no-store, so nothing is ever reused;
//   2. the admin HTML references them with a ?v=<token> query that changes
//      whenever any admin asset changes, so even a cache that ignores
//      cache headers has to fetch a brand new URL.
const ADMIN_ASSETS = ['index.js', 'provider-map.js', 'style.css', 'material.css', 'bootstrap-config.css', 'login.js'];
const assetVersionState = { token: '', stamp: -1 };

function adminAssetVersion() {
  const dir = path.join(process.cwd(), 'public');
  let stamp = 0;
  for (const name of ADMIN_ASSETS) {
    try {
      const st = fs.statSync(path.join(dir, name));
      stamp += st.size + Math.floor(st.mtimeMs);
    } catch { /* asset not present - ignore */ }
  }
  if (stamp !== assetVersionState.stamp) {
    assetVersionState.stamp = stamp;
    assetVersionState.token = crypto.createHash('sha1').update(String(stamp)).digest('hex').slice(0, 10);
  }
  return assetVersionState.token;
}

// Read an admin HTML file and stamp the asset token into it.
function renderAdminHtml(fileName) {
  const file = path.join(process.cwd(), 'public', fileName);
  const html = fs.readFileSync(file, 'utf8');
  return html.split('__ASSET_V__').join(adminAssetVersion());
}

// Protect config panel (HTML) explicitly before static middleware
router.get('/config.html', (req,res,next) => {
  const sess = getSession(req);
  if (!sess) return res.redirect(302, `${MOUNT_PATH}/`);
  res.setHeader('Cache-Control','no-store, must-revalidate');
  res.setHeader('Pragma','no-cache');
  res.setHeader('Expires','0');
  res.type('html').send(renderAdminHtml('config.html'));
});

// Explicit root handler for login page to ensure no-store
router.get('/', (req,res) => {
  res.setHeader('Cache-Control','no-store, must-revalidate');
  res.setHeader('Pragma','no-cache');
  res.setHeader('Expires','0');
  res.type('html').send(renderAdminHtml('index.html'));
});

// Diagnostics for unexpected exits
process.on('beforeExit', (code) => {
  console.log('[diagnostic] beforeExit code=', code);
});
process.on('exit', (code) => {
  console.log('[diagnostic] exit code=', code);
});
process.on('uncaughtException', (err) => {
  console.error('[diagnostic] uncaughtException', err);
});
process.on('unhandledRejection', (reason) => {
  console.error('[diagnostic] unhandledRejection', reason);
});
// Periodic heartbeat to confirm event loop activity (can be removed later)
let hbCount = 0;
setInterval(()=>{
  hbCount++;
  if (hbCount % 6 === 0) { // every 60s if interval is 10s
    console.log('[diagnostic] heartbeat 60s elapsed, process alive');
  }
}, 10_000).unref();


// --- Metrics (in-memory) ---
const metrics = {
  startTime: Date.now(),
  requestsTotal: 0,
  streamRequests: 0,
  providerCalls: {},
  lastRequestAt: null,
  lastError: null,
  streamsReturned: 0,
  tmdbToImdbLookups: 0
};

router.use((req,res,next)=>{ metrics.requestsTotal++; metrics.lastRequestAt = Date.now(); next(); });
// Serve static UI (login page at /)
// Admin assets (js/css/html) are served with no-store: a stale cached copy of
// index.js is what leaves the Provider Map panel empty, so the admin UI is
// never allowed to be reused from a cache.
router.use((req,res,next)=>{
  if (/\.(?:js|css|html)$/i.test(req.path)) {
    res.setHeader('Cache-Control','no-store, must-revalidate');
    res.setHeader('Pragma','no-cache');
    res.setHeader('Expires','0');
  }
  next();
});
router.use(express.static(path.join(process.cwd(),'public')));

// Config API
// The stream token hash doubles as a bearer credential, so it is only ever
// disclosed to a caller holding a valid admin session.
const REDACTED_TOKEN = '(set — admin session required)';
function redactTokenHashes(source){
  if (!source || typeof source !== 'object') return source;
  if (source.streamTokenHash) source.streamTokenHash = REDACTED_TOKEN;
  return source;
}
router.get('/api/config', (req,res) => {
  const fs = require('fs');
  let override = {};
  try { if (fs.existsSync(OVERRIDE_PATH)) override = JSON.parse(fs.readFileSync(OVERRIDE_PATH,'utf8')); } catch (e) {
    // ignore JSON parse or fs errors reading override; return base config
  }
  const isAdmin = !!getSession(req);
  const mergedOut = isAdmin ? config : redactTokenHashes({ ...config });
  const overrideOut = isAdmin ? override : redactTokenHashes({ ...override });
  res.json({ success:true, merged: mergedOut, override: overrideOut, overridePath: OVERRIDE_PATH });
});
// Saved Fastload benchmark results (latest completed check).
// Public like GET /api/config: the payload contains provider rankings, not
// credentials. Consumers can use the top-level fields or fastloadResults.
router.get('/api/fastload/results', (req,res) => {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  const saved = config.fastloadResults;
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
    return res.json({ success:true, hasResults:false, completedAt:null, category:null,
      checkCount:0, count:0, rows:[], fastloadResults:null });
  }
  const rows = Array.isArray(saved.rows) ? saved.rows : [];
  res.json({
    success:true,
    hasResults:true,
    completedAt: saved.completedAt || null,
    category: saved.category || null,
    checkCount: Number(saved.checkCount) || 0,
    count: rows.length,
    rows,
    fastloadResults: saved
  });
});

router.post('/api/config', (req,res) => {
  const patch = req.body || {};
  if (Object.prototype.hasOwnProperty.call(patch, 'proxyAutoDownloadMinutes')) {
    const minutes = Number(patch.proxyAutoDownloadMinutes);
    if (![0, 5, 10, 15].includes(minutes)) return res.status(400).json({ success:false, error:'INVALID_PROXY_AUTO_DOWNLOAD_MINUTES' });
    patch.proxyAutoDownloadMinutes = minutes;
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'movieboxSettings') && !getSession(req)) {
    return res.status(401).json({ success:false, error:'AUTH_REQUIRED' });
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'movieboxSettings') &&
      !isValidMovieboxSettings(patch.movieboxSettings)) {
    return res.status(400).json({ success:false, error:'INVALID_MOVIEBOX_SETTINGS' });
  }
  // Token changes go through the session-guarded /api/stream-token endpoint only.
  delete patch.streamTokenHash;
  delete patch.STREAM_TOKEN_HASH;
  if (patch.port) {
    const p = Number(patch.port); if (!Number.isFinite(p) || p<=0 || p>65535) return res.status(400).json({ success:false, error:'INVALID_PORT'});
    patch.port = p;
  }
  if (patch.defaultProviders && !Array.isArray(patch.defaultProviders)) return res.status(400).json({ success:false, error:'DEFAULT_PROVIDERS_NOT_ARRAY'});
  const ok = saveConfigPatch(patch);
  if (ok && Object.prototype.hasOwnProperty.call(patch, 'proxyAutoDownloadMinutes')) configureProxyListAutoDownload();
  res.json({ success: ok, merged: config });
});

// --- Stream API token management (session required) ---
// The plaintext password is hashed here and discarded; only the digest is stored.
router.post('/api/stream-token', requireAuth, (req,res) => {
  const password = (req.body || {}).password;
  if (!isValidStreamTokenFormat(password)) {
    return res.status(400).json({
      success:false,
      error:'INVALID_TOKEN_PASSWORD',
      message:'Token password must be 8-64 letters or numbers only.'
    });
  }
  const hash = hashStreamToken(password.trim());
  if (!normalizeTokenHash(hash)) {
    return res.status(500).json({ success:false, error:'HASH_FAILED' });
  }
  const ok = saveConfigPatch({ streamTokenHash: hash, STREAM_TOKEN_HASH: null });
  if (!ok) return res.status(500).json({ success:false, error:'SAVE_FAILED' });
  res.json({ success:true, streamTokenHash: normalizeTokenHash(config.streamTokenHash) });
});

// Disable stream endpoint auth by clearing the stored hash.
// NOTE: an empty string (not null) is written on purpose. saveConfigPatch drops
// null keys so they fall back to env, and .env may define STREAM_TOKEN_HASH.
// An explicit '' still normalizes to "unset" but keeps shadowing the env value,
// so this button actually turns auth off.
router.delete('/api/stream-token', requireAuth, (req,res) => {
  const ok = saveConfigPatch({ streamTokenHash: '', STREAM_TOKEN_HASH: null });
  if (!ok) return res.status(500).json({ success:false, error:'SAVE_FAILED' });
  res.json({ success:true, streamTokenHash: null });
});

// Restart endpoint (requires auth via session cookie on /config.html UI)
router.post('/api/restart', (req,res) => {
  const sess = getSession(req);
  if(!sess) return res.status(401).json({ success:false, error:'UNAUTHORIZED' });
  if (restartMode() === 'unavailable') return res.status(503).json({ success: false,
    error: 'RESTART_UNAVAILABLE', message: 'Start the app with npm start, or use the cPanel application manager.' });
  res.once('finish', scheduleRestart);
  res.json({ success:true, message:'RESTARTING', instanceId });
});

// --- Basic informational endpoints ---
router.get('/api/health', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true, service: 'tmdb-embed-api', instanceId, restartPending, time: new Date().toISOString() });
});

// Metrics endpoint
router.get('/api/metrics', (req,res) => {
  res.json({
    uptimeSeconds: Math.round((Date.now()-metrics.startTime)/1000),
    requestsTotal: metrics.requestsTotal,
    streamRequests: metrics.streamRequests,
    providerCalls: metrics.providerCalls,
    streamsReturned: metrics.streamsReturned,
    tmdbToImdbLookups: metrics.tmdbToImdbLookups,
    lastRequestAt: metrics.lastRequestAt,
    memoryMB: Math.round(process.memoryUsage().rss/1024/1024),
    loadAvg: os.loadavg ? os.loadavg() : [],
    nodeVersion: process.version,
    configDefaults: {
      region: config.defaultRegion,
      providers: config.defaultProviders,
      minQualities: config.minQualities ? Object.keys(config.minQualities).length : 0,
      excludeCodecs: config.excludeCodecs ? Object.keys(config.excludeCodecs).filter(k=>config.excludeCodecs[k]).length : 0,
      febboxCookies: config.febboxCookies.length
    }
  });
});

// Consolidated status (metrics + providers + endpoints)
router.get('/api/status', (req,res) => {
  const endpoints = [
    'GET /api/health',
    'GET /api/metrics',
    'GET /api/status',
    'GET /api/logs (admin session required)',
    'GET /api/providers',
    'GET /api/providers/:name',
    'GET /api/streams/:type/:tmdbId',
    'GET /api/streams/anime/:tmdbId',
    'GET /api/streams/:provider/:type/:tmdbId',
    'POST /api/config',
    'GET /api/config',
    'GET /api/fastload/results'
  ];
  // Determine cookie requirement heuristically (currently Showbox / PStream)
  const cookieRequiredProviders = new Set(['showbox']);
  const providers = listProviders().map(p => {
    const cookieRequired = cookieRequiredProviders.has(p.name);
    const cookieOk = !cookieRequired || (config.febboxCookies && config.febboxCookies.length > 0);
    return { name: p.name, category: p.category, categories: p.categories, serves: p.serves, enabled: p.enabled, cookieRequired, cookieOk };
  });
  res.json({ success:true, providerCheckTmdbId: config.providerCheckTmdbId, animeProviderCheckTmdbId: config.animeProviderCheckTmdbId,
    providerCheckType: config.providerCheckType, providerCheckSeriesTmdbId: config.providerCheckSeriesTmdbId,
    providerCheckSeason: config.providerCheckSeason, providerCheckEpisode: config.providerCheckEpisode, metrics: {
    uptimeSeconds: Math.round((Date.now()-metrics.startTime)/1000),
    requestsTotal: metrics.requestsTotal,
    streamRequests: metrics.streamRequests,
    providerCalls: metrics.providerCalls,
    streamsReturned: metrics.streamsReturned,
    tmdbToImdbLookups: metrics.tmdbToImdbLookups,
    lastRequestAt: metrics.lastRequestAt,
    memoryMB: Math.round(process.memoryUsage().rss/1024/1024)
  }, endpoints, providers });
});

// Console log history is private because provider output can contain request details.
router.get('/api/logs', requireAuth, (req, res) => {
  const rawSince = Number(req.query.since || 0);
  const since = Number.isSafeInteger(rawSince) && rawSince >= 0 ? rawSince : 0;
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.json({ success: true, ...getConsoleLogs(since) });
});

// Providers list
router.get('/api/providers', (req,res) => {
  res.json({ success: true, providers: listProviders() });
});

// Debug environment/config endpoint (do not expose publicly in production)
router.get('/api/debug/env', (req,res) => {
  const cookieStats = getCookieStats ? getCookieStats() : null;
  res.json({
    port: config.port,
    defaultProviders: config.defaultProviders,
    febboxCookieCount: config.febboxCookies.length,
    showboxCacheDir: process.env.SHOWBOX_CACHE_DIR || '(os tmp)',
    nodeVersion: process.version,
    cookieStats
  });
});

// Single provider info
router.get('/api/providers/:name', (req,res) => {
  const p = getProvider(req.params.name);
  if (!p) return res.status(404).json({ success:false, error:'PROVIDER_NOT_FOUND' });
  res.json({ success:true, provider:{ name: p.name, category: p.category, categories: p.categories, serves: p.serves, enabled: p.enabled } });
});

// --- Provider category map (Movies / Tv / movies_tv / Anime) ---
// The map decides which providers answer a movie, series or anime request.
// It is persisted to the override file and reloaded into the registry on save.
router.get('/api/provider-map', requireAuth, (req,res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    success:true,
    tokens: CATEGORY_TOKENS,
    map: getProviderMap(),
    defaults: DEFAULT_PROVIDER_MAP,
    overridePath: OVERRIDE_PATH
  });
});

router.post('/api/provider-map', requireAuth, (req,res) => {
  const incoming = (req.body || {}).map;
  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) {
    return res.status(400).json({ success:false, error:'INVALID_PROVIDER_MAP' });
  }
  const known = listProviders().map(p => p.name);
  const knownSet = new Set(known);
  const ignored = Object.keys(incoming).filter(name => !knownSet.has(String(name).toLowerCase()));
  const normalized = normalizeProviderMap(incoming, known);
  if (!saveConfigPatch({ providerMap: normalized })) {
    return res.status(500).json({ success:false, error:'SAVE_FAILED' });
  }
  reloadProviderMap();
  res.json({ success:true, map: getProviderMap(), ignored });
});

router.get('/api/providers/moviebox/settings', requireAuth, async (_req, res) => {
  try {
    const layout = await require('./providers/moviebox').onSettings();
    res.json({ success:true, layout, settings: config.movieboxSettings || {} });
  } catch (error) {
    console.error('[api] failed to load MovieBox settings:', error.message);
    res.status(500).json({ success:false, error:'SETTINGS_UNAVAILABLE' });
  }
});

const PROXY_AUTO_DOWNLOAD_FILES = ['vidfast-proxies.json', 'moviebox-proxies.json'];
let proxyAutoDownloadTimer = null;
let proxyAutoDownloadInFlight = null;

async function refreshAllProxyJsonFiles() {
  const response = await fetch(
    'https://api.proxyscrape.com/v4/free-proxy-list/get?request=display_proxies&proxy_format=protocolipport&format=json',
    { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(15000) }
  );
  if (!response.ok) throw new Error(`ProxyScrape returned HTTP ${response.status}`);
  const payload = await response.json();
  if (!payload || !Array.isArray(payload.proxies) || payload.proxies.length === 0) throw new Error('ProxyScrape returned an invalid or empty proxy list');

  const fs = require('fs');
  const serialized = `${JSON.stringify(payload)}\n`;
  const replacements = [];
  try {
    for (const file of PROXY_AUTO_DOWNLOAD_FILES) {
      const target = path.join(__dirname, 'utils', file);
      const temporary = `${target}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
      fs.writeFileSync(temporary, serialized);
      replacements.push({ target, temporary });
    }
    for (const file of replacements) fs.renameSync(file.temporary, file.target);
  } finally {
    for (const file of replacements) {
      try { if (fs.existsSync(file.temporary)) fs.unlinkSync(file.temporary); }
      catch (error) { console.warn('[proxy-auto-download] unable to remove temporary file:', error.message); }
    }
  }
  const usableCount = payload.proxies.filter(proxy =>
    proxy && proxy.alive === true && proxy.ssl === true &&
    proxy.protocol === 'http' && proxy.anonymity !== 'transparent' &&
    isValidHttpProxyUrl(proxy.proxy)
  ).length;
  return { count: payload.proxies.length, usableCount, files: PROXY_AUTO_DOWNLOAD_FILES.map(file => `utils/${file}`) };
}

function runProxyAutoDownload() {
  if (proxyAutoDownloadInFlight) return proxyAutoDownloadInFlight;
  proxyAutoDownloadInFlight = refreshAllProxyJsonFiles()
    .then(result => console.info('[proxy-auto-download] replaced proxy lists', result))
    .catch(error => console.error('[proxy-auto-download] refresh failed:', error.message))
    .finally(() => { proxyAutoDownloadInFlight = null; });
  return proxyAutoDownloadInFlight;
}

function configureProxyListAutoDownload() {
  if (proxyAutoDownloadTimer) clearInterval(proxyAutoDownloadTimer);
  proxyAutoDownloadTimer = null;
  const minutes = Number(config.proxyAutoDownloadMinutes);
  if (![5, 10, 15].includes(minutes)) {
    console.info('[proxy-auto-download] disabled');
    return;
  }
  console.info(`[proxy-auto-download] refreshing both proxy lists every ${minutes} minutes`);
  proxyAutoDownloadTimer = setInterval(() => { void runProxyAutoDownload(); }, minutes * 60 * 1000);
  proxyAutoDownloadTimer.unref?.();
  void runProxyAutoDownload();
}

async function downloadProviderProxyList(providerName, res) {
  try {
    const response = await fetch(
      'https://api.proxyscrape.com/v4/free-proxy-list/get?request=display_proxies&proxy_format=protocolipport&format=json',
      { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(15000) }
    );
    if (!response.ok) {
      console.error('[api] ProxyScrape returned HTTP', response.status);
      return res.status(502).json({ success:false, error:'PROXY_LIST_UNAVAILABLE' });
    }
    const payload = await response.json();
    if (!payload || !Array.isArray(payload.proxies)) {
      return res.status(502).json({ success:false, error:'INVALID_PROXY_LIST' });
    }
    payload.proxies = payload.proxies.map(proxy => {
      if (!proxy || typeof proxy !== 'object' || typeof proxy.proxy !== 'string') return proxy;
      return {
        ...proxy,
        proxy: /^https?:\/\//i.test(proxy.proxy)
          ? proxy.proxy.trim().replace(/\/+$/, '')
          : proxy.proxy
      };
    });
    const proxyListPath = path.join(__dirname, 'utils', `${providerName}-proxies.json`);
    const temporaryPath = `${proxyListPath}.${process.pid}.${Date.now()}.tmp`;
    const fs = require('fs');
    fs.writeFileSync(temporaryPath, JSON.stringify(payload));
    fs.renameSync(temporaryPath, proxyListPath);
    const usableCount = payload.proxies.filter(proxy =>
      proxy && proxy.alive === true && proxy.ssl === true &&
      proxy.protocol === 'http' && proxy.anonymity !== 'transparent' &&
      isValidHttpProxyUrl(proxy.proxy)
    ).length;
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success:true, count:payload.proxies.length, usableCount, file:`utils/${providerName}-proxies.json` });
  } catch (error) {
    console.error(`[api] failed to download ProxyScrape list for ${providerName}:`, error.name);
    res.status(502).json({ success:false, error:'PROXY_LIST_UNAVAILABLE' });
  }
}

router.post('/api/providers/moviebox/proxies', requireAuth, (_req, res) =>
  downloadProviderProxyList('moviebox', res)
);

router.post('/api/providers/vidfast/proxies', requireAuth, (_req, res) =>
  downloadProviderProxyList('vidfast', res)
);

router.post('/api/providers/vidy/proxies', requireAuth, (_req, res) =>
  downloadProviderProxyList('vidfast', res)
);

router.post('/api/providers/bingebang/proxies', requireAuth, (_req, res) =>
  downloadProviderProxyList('vidfast', res)
);

const sharedProxyProviders = [
  { slug: 'videasy', module: 'videasy', status: 'getVideasyProxyStatus' },
  { slug: 'vidlove', module: 'vidlove', status: 'getVidloveProxyStatus' },
  { slug: 'superstream', module: 'superstream', status: 'getSuperstreamProxyStatus' },
  { slug: 'bowler', module: 'bower', status: 'getBowlerProxyStatus' },
  { slug: 'cinesrc', module: 'cinesrc', status: 'getCinesrcProxyStatus' },
  { slug: 'barbarian', module: 'Barbarian', status: 'getBarbarianProxyStatus' },
  { slug: 'framextv', module: 'framextv', status: 'getFramextvProxyStatus' },
  { slug: 'miner', module: 'miner', status: 'getMinerProxyStatus' },
  { slug: 'titan', module: 'titan', status: 'getTitanProxyStatus' },
  { slug: 'valkyrie', module: 'valkyrie', status: 'getValkyrieProxyStatus' },
  { slug: 'vidrock', module: 'vidrock', status: 'getVidrockProxyStatus' }
];

for (const provider of sharedProxyProviders) {
  router.post(`/api/providers/${provider.slug}/proxies`, requireAuth, (_req, res) =>
    downloadProviderProxyList('vidfast', res)
  );
}

router.get('/api/providers/moviebox/proxy-status', requireAuth, (_req, res) => {
  const { getMovieboxProxyStatus } = require('./providers/moviebox');
  res.setHeader('Cache-Control', 'no-store');
  res.json({ success:true, ...getMovieboxProxyStatus() });
});

router.get('/api/providers/vidfast/proxy-status', requireAuth, (_req, res) => {
  const { getVidfastProxyStatus } = require('./providers/vidfast');
  res.setHeader('Cache-Control', 'no-store');
  res.json({ success:true, ...getVidfastProxyStatus() });
});

router.post('/api/providers/vidfast/proxy-settings', requireAuth, (req, res) => {
  const enabled = req.body && req.body.enabled;
  const usePreferredProxy = req.body && req.body.usePreferredProxy;
  if (typeof enabled !== 'boolean' || (usePreferredProxy !== undefined && typeof usePreferredProxy !== 'boolean')) {
    return res.status(400).json({ success:false, error:'INVALID_VIDFAST_PROXY_SETTING' });
  }
  const patch = { vidfastProxyEnabled: enabled };
  if (usePreferredProxy !== undefined) patch.vidfastPreferredProxyEnabled = usePreferredProxy;
  if (!saveConfigPatch(patch)) {
    return res.status(500).json({ success:false, error:'SETTINGS_SAVE_FAILED' });
  }
  res.json({ success:true, enabled:config.vidfastProxyEnabled, usePreferredProxy:config.vidfastPreferredProxyEnabled });
});

router.get('/api/providers/vidy/proxy-status', requireAuth, (_req, res) => {
  const { getVidyProxyStatus } = require('./providers/vidy');
  res.setHeader('Cache-Control', 'no-store');
  res.json({ success:true, ...getVidyProxyStatus() });
});

router.post('/api/providers/vidy/proxy-settings', requireAuth, (req, res) => {
  const enabled = req.body && req.body.enabled;
  const usePreferredProxy = req.body && req.body.usePreferredProxy;
  if (typeof enabled !== 'boolean' || (usePreferredProxy !== undefined && typeof usePreferredProxy !== 'boolean')) {
    return res.status(400).json({ success:false, error:'INVALID_VIDY_PROXY_SETTING' });
  }
  const patch = { vidyProxyEnabled: enabled };
  if (usePreferredProxy !== undefined) patch.vidyPreferredProxyEnabled = usePreferredProxy;
  if (!saveConfigPatch(patch)) {
    return res.status(500).json({ success:false, error:'SETTINGS_SAVE_FAILED' });
  }
  res.json({ success:true, enabled:config.vidyProxyEnabled, usePreferredProxy:config.vidyPreferredProxyEnabled });
});

router.get('/api/providers/bingebang/proxy-status', requireAuth, (_req, res) => {
  const { getBingebangProxyStatus } = require('./providers/bingebang');
  res.setHeader('Cache-Control', 'no-store');
  res.json({ success:true, ...getBingebangProxyStatus() });
});

router.post('/api/providers/bingebang/proxy-settings', requireAuth, (req, res) => {
  const enabled = req.body && req.body.enabled;
  const usePreferredProxy = req.body && req.body.usePreferredProxy;
  if (typeof enabled !== 'boolean' || (usePreferredProxy !== undefined && typeof usePreferredProxy !== 'boolean')) {
    return res.status(400).json({ success:false, error:'INVALID_BINGEBANG_PROXY_SETTING' });
  }
  const patch = { bingebangProxyEnabled: enabled };
  if (usePreferredProxy !== undefined) patch.bingebangPreferredProxyEnabled = usePreferredProxy;
  if (!saveConfigPatch(patch)) {
    return res.status(500).json({ success:false, error:'SETTINGS_SAVE_FAILED' });
  }
  res.json({ success:true, enabled:config.bingebangProxyEnabled, usePreferredProxy:config.bingebangPreferredProxyEnabled });
});

for (const provider of sharedProxyProviders) {
  const settingKey = `${provider.slug}ProxyEnabled`;
  router.get(`/api/providers/${provider.slug}/proxy-status`, requireAuth, (_req, res) => {
    const { [provider.status]: getProxyStatus } = require(`./providers/${provider.module}`);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success:true, ...getProxyStatus() });
  });
  router.post(`/api/providers/${provider.slug}/proxy-settings`, requireAuth, (req, res) => {
    const enabled = req.body && req.body.enabled;
    const usePreferredProxy = req.body && req.body.usePreferredProxy;
    if (typeof enabled !== 'boolean' || (usePreferredProxy !== undefined && typeof usePreferredProxy !== 'boolean')) {
      return res.status(400).json({ success:false, error:`INVALID_${provider.slug.toUpperCase()}_PROXY_SETTING` });
    }
    const patch = { [settingKey]: enabled };
    if (usePreferredProxy !== undefined) patch[`${provider.slug}PreferredProxyEnabled`] = usePreferredProxy;
    if (!saveConfigPatch(patch)) {
      return res.status(500).json({ success:false, error:'SETTINGS_SAVE_FAILED' });
    }
    res.json({ success:true, enabled:config[settingKey], usePreferredProxy:config[`${provider.slug}PreferredProxyEnabled`] });
  });
}

router.post('/api/providers/moviebox/settings', requireAuth, (req, res) => {
  const settingsPatch = req.body && req.body.settings;
  const usePreferredProxy = req.body && req.body.usePreferredProxy;
  if (usePreferredProxy !== undefined && typeof usePreferredProxy !== 'boolean') {
    return res.status(400).json({ success:false, error:'INVALID_MOVIEBOX_PREFERRED_PROXY_SETTING' });
  }
  if (!isValidMovieboxSettings(settingsPatch)) {
    return res.status(400).json({ success:false, error:'INVALID_MOVIEBOX_SETTINGS' });
  }
  const settings = { ...(config.movieboxSettings || {}), ...settingsPatch };
  if (!isValidMovieboxSettings(settings)) {
    return res.status(400).json({ success:false, error:'INVALID_MOVIEBOX_SETTINGS' });
  }
  const patch = { movieboxSettings: settings };
  if (usePreferredProxy !== undefined) patch.movieboxPreferredProxyEnabled = usePreferredProxy;
  if (!saveConfigPatch(patch)) {
    return res.status(500).json({ success:false, error:'SETTINGS_SAVE_FAILED' });
  }
  res.json({ success:true, settings: config.movieboxSettings, usePreferredProxy:config.movieboxPreferredProxyEnabled });
});

function providerSupportsCategory(provider, category) {
  return providerServesCategory(provider.categories || provider.category, category);
}

// Map a request type onto the provider category that answers it.
function categoryForType(type) {
  if (type === 'anime') return 'Anime';
  if (type === 'movie') return 'Movies';
  return 'Tv';
}

const PROVIDER_TIMEOUT_MS = Number(process.env.PROVIDER_TIMEOUT_MS || 10000);

function fetchProviderWithTimeout(prov, params) {
  let timer;
  const work = Promise.resolve().then(() => prov.fetch(params));
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(`Provider timed out after ${PROVIDER_TIMEOUT_MS}ms`);
      error.code = 'PROVIDER_TIMEOUT';
      reject(error);
    }, PROVIDER_TIMEOUT_MS);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

function sendStreamError(req, res, error) {
  const message = error && error.message ? error.message : 'Failed to fetch streams';
  const { provider = 'aggregate', type, tmdbId } = req.params;
  metrics.lastError = message;
  console.error(`[api] HTTP 500 fetching streams: provider=${provider} type=${type} tmdbId=${tmdbId} season=${req.query.season || '-'} episode=${req.query.episode || '-'}: ${message}`);
  res.status(500).json({ success:false, error:'INTERNAL_ERROR', message });
}

// Aggregate streams across all enabled providers
router.get('/api/streams/:type/:tmdbId', requireStreamToken, async (req,res) => {
  const { type, tmdbId } = req.params;
  if (!['movie','series','anime'].includes(type)) return res.status(400).json({ success:false, error:'INVALID_TYPE' });
  const category = categoryForType(type);
  const season = req.query.season ? Number(req.query.season) : null;
  const episode = req.query.episode ? Number(req.query.episode) : null;
  try {
    metrics.streamRequests++;
    const tmdbType = type === 'movie' || (type === 'anime' && season === null && episode === null) ? 'movie' : 'tv';
    const imdbId = await resolveImdbId(tmdbType, tmdbId); if (imdbId) metrics.tmdbToImdbLookups++;
    const availableProviders = listProviders().filter(p => providerSupportsCategory(p, category)).map(p => p.name);
    const configuredProviders = config.defaultProviders.length ? config.defaultProviders : availableProviders;
    const categoryConfiguredProviders = configuredProviders.filter(name => availableProviders.includes(name));
    const selectedProviders = category === 'Anime' && categoryConfiguredProviders.length === 0
      ? availableProviders
      : categoryConfiguredProviders;
    const providerTimings = {};
    const results = await Promise.all(selectedProviders.map(async name => {
      const prov = getProvider(name);
      if (!prov || !prov.enabled || !providerSupportsCategory(prov, category)) return [];
      metrics.providerCalls[name] = (metrics.providerCalls[name]||0)+1;
      try {
        console.log(`[api] invoking provider ${name} for tmdbId=${tmdbId}`);
        const t0 = Date.now();
        const r = await fetchProviderWithTimeout(prov, { tmdbId, type, season, episode, imdbId, filters:{ } });
        providerTimings[name] = Date.now()-t0;
        console.log(`[api] provider ${name} returned ${Array.isArray(r)?r.length:0} streams`);
        return r;
      } catch (e) {
        console.error(`[api] provider ${name} failed:`, e.message);
        providerTimings[name] = null;
        return [];
      }
    }));
    let streams = results.flat();
    streams = applyFilters(streams, 'aggregate', config.minQualities, config.excludeCodecs);
    metrics.streamsReturned += streams.length;
    const serverUrl = `${req.protocol}://${req.get('host')}${MOUNT_PATH}`;
    streams = processFlixcloudStreams(streams, serverUrl);
    if (config.enableProxy) {
      streams = processStreamsForProxy(streams, serverUrl);
    }
    res.json({ success:true, tmdbId, imdbId, count: streams.length, providerTimings, streams });
  } catch (e) {
    sendStreamError(req, res, e);
  }
});

// Provider-specific streams
router.get('/api/streams/:provider/:type/:tmdbId', requireStreamToken, async (req,res) => {
  const { provider, type, tmdbId } = req.params;
  if (!['movie','series','anime'].includes(type)) return res.status(400).json({ success:false, error:'INVALID_TYPE' });
  const category = categoryForType(type);
  const season = req.query.season ? Number(req.query.season) : null;
  const episode = req.query.episode ? Number(req.query.episode) : null;
  const prov = getProvider(provider);
  if (!prov) return res.status(404).json({ success:false, error:'PROVIDER_NOT_FOUND' });
  if (!providerSupportsCategory(prov, category)) return res.status(404).json({ success:false, error:'PROVIDER_NOT_IN_CATEGORY' });
  if (!prov.enabled) return res.status(503).json({ success:false, error:'PROVIDER_DISABLED' });
  try {
    metrics.streamRequests++;
    metrics.providerCalls[prov.name] = (metrics.providerCalls[prov.name]||0)+1;
    const tmdbType = type === 'movie' || (type === 'anime' && season === null && episode === null) ? 'movie' : 'tv';
    // KissKH resolves directly from TMDB metadata and never consumes IMDb IDs.
    // Skip this optional network lookup so it cannot delay the provider request.
    const imdbId = prov.name === 'kisskh' ? null : await resolveImdbId(tmdbType, tmdbId);
    if (imdbId) metrics.tmdbToImdbLookups++;
    const t0 = Date.now();
    let streams = await fetchProviderWithTimeout(prov, { tmdbId, type, season, episode, imdbId, filters:{} });
    const providerTimings = { [prov.name]: Date.now()-t0 };
    streams = applyFilters(streams, prov.name, config.minQualities, config.excludeCodecs);
    metrics.streamsReturned += streams.length;
    const serverUrl = `${req.protocol}://${req.get('host')}${MOUNT_PATH}`;
    streams = processFlixcloudStreams(streams, serverUrl);
    if (config.enableProxy) {
      streams = processStreamsForProxy(streams, serverUrl);
    }
    res.json({ success:true, provider: prov.name, tmdbId, imdbId, count: streams.length, providerTimings, streams });
  } catch (e) {
    sendStreamError(req, res, e);
  }
});

// --- Mount the router, then start listening ---
if (MOUNT_PATH) {
  // Canonicalize the bare prefix to a trailing slash so the browser always
  // resolves relative asset URLs and the client-side BASE the same way.
  // This must run before the router mount, otherwise the router's own '/'
  // handler would answer first and the browser would keep the slashless URL.
  app.use((req, res, next) => {
    if (req.path === MOUNT_PATH) return res.redirect(301, `${MOUNT_PATH}/`);
    return next();
  });
  app.use(MOUNT_PATH, router);
  app.use((req, res, next) => {
    if (req.path === MOUNT_PATH || req.path.startsWith(`${MOUNT_PATH}/`)) return next();
    // A 302 degrades a POST to a GET in most clients, which would break stale
    // cached clients posting to the unprefixed path. Forward them instead.
    // The router's own routes are registered WITHOUT the prefix (Express strips
    // it when mounting), and req.url is already prefix-free here, so hand it
    // over untouched rather than re-adding MOUNT_PATH.
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return router(req, res, next);
    }
    return res.redirect(302, MOUNT_PATH + req.originalUrl);
  });
} else {
  app.use(router);
}

app.use(errorPages.notFound);
app.use(errorPages.onError);

const PORT = config.port;
const HOST = process.env.BIND_HOST || '0.0.0.0';
const server = app.listen(PORT, HOST, () => {
  configureProxyListAutoDownload();
  const base = `http://${HOST}:${PORT}${MOUNT_PATH}`;
  console.log(`KiduyuTvProviders listening on ${base}`);
  if (HOST !== 'localhost') {
    console.log(`Local access (if running on your machine): http://localhost:${PORT}${MOUNT_PATH}`);
  }
  console.log('Endpoints:');
  console.log(`  GET  ${MOUNT_PATH}/api/health`);
  console.log(`  GET  ${MOUNT_PATH}/api/metrics`);
  console.log(`  GET  ${MOUNT_PATH}/api/providers`);
  console.log(`  GET  ${MOUNT_PATH}/api/fastload/results`);
  console.log(`  GET  ${MOUNT_PATH}/api/streams/:type/:id`);
  console.log(`  POST ${MOUNT_PATH}/api/streams/:type/:id`);
  if (!config.febboxCookies || config.febboxCookies.length === 0) {
    console.warn('[startup][warning] No FEBBOX_COOKIES configured. Showbox / PStream related streams may be unavailable. Set FEBBOX_COOKIES in your environment to enable these sources.');
  }
});

server.on('error', (err)=>{ console.error('[diagnostic] server error', err); });

// Close this application's resources before notifying its process supervisor.
const { resources, createShutdownManager } = require('./utils/appLifecycle');
shutdownManager = createShutdownManager(server, {
  resources,
  beforeExit(reason) {
    if (proxyAutoDownloadTimer) clearInterval(proxyAutoDownloadTimer);
    if (reason !== 'restart' || restartMode() !== 'passenger') return;
    const fs = require('fs');
    fs.mkdirSync(path.join(process.cwd(), 'tmp'), { recursive: true });
    fs.writeFileSync(path.join(process.cwd(), 'tmp', 'restart.txt'), String(Date.now()));
  },
  exit(code, reason) {
    allowControlledExit = true;
    if (reason === 'restart') {
      const mode = restartMode();
      if (mode === 'launcher') return realProcessExit(75);
      if (mode === 'execve') {
        try {
          process.execve(process.execPath, [process.execPath, ...process.execArgv, ...process.argv.slice(1)], process.env);
        } catch (error) {
          console.error('[control] process replacement failed:', error.code);
          return realProcessExit(1);
        }
      }
    }
    realProcessExit(code);
  },
});
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.once(signal, () => {
    restartPending = true;
    shutdownManager.shutdown(signal);
  });
}
