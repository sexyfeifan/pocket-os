const express = require('express');
const fs = require('fs/promises');
const fsSync = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { isDeepStrictEqual } = require('node:util');
const Schedule = require('./schedule');
const Workflow = require('./workflow');
const NodeOrder = require('./node-order');
const ImportModel = require('./import-model');
const CalendarExport = require('./calendar-export');
const Canbox = require('./canbox-model');
const Staff = require('./staff-model');
const FeishuGanttProject = require('./feishu-gantt-project');
const { DEFAULT_SOURCE, createSource } = require('./feishu-gantt-source');
const { createEventHandler } = require('./feishu-gantt-events');
const { BackupStore, readTopicDirectory, topicsForRestore, settingsForRestore } = require('./backup-store');
const { buildDigest: buildBarkDigest, sendBark, validBarkConfig } = require('./bark-notify');
let feishuGanttSync;

const app = express();
const PORT = process.env.PORT || 8080;
const DATA_DIR = process.env.POCKET_OS_DATA_DIR
  ? path.resolve(process.env.POCKET_OS_DATA_DIR)
  : path.join(__dirname, 'data');
const TOPICS_DIR = path.join(DATA_DIR, 'topics');
const APP_STATE_FILE = path.join(DATA_DIR, 'app_state.json');
const ST_SYNC_JOURNAL = path.join(DATA_DIR, '.st-sync-pending.json');
const FEISHU_GANTT_JOURNAL = path.join(DATA_DIR, '.feishu-gantt-pending.json');
const PUBLIC_API_KEY_FILE = path.join(DATA_DIR, 'public-api-key.json');
const LEGACY_DATA_FILE = path.join(DATA_DIR, 'schedule_data.json');
const LOG_DIR = path.join(DATA_DIR, 'logs');
const MAX_BACKUP_BYTES = 64 * 1024 * 1024;
const BACKUP_SIZE_ERROR = 'JSON 备份最多 64 MiB。更大的数据请停服备份或恢复整个 Docker 持久化目录。';
const backupJson = express.json({ limit: MAX_BACKUP_BYTES });
const STARTUP_TIME = new Date().toISOString();
const BUILD_VERSION = process.env.APP_VERSION || (() => { try { return JSON.parse(fsSync.readFileSync(path.join(__dirname, 'package.json'), 'utf-8')).version; } catch { return 'dev'; } })();
const ACCESS_PASSWORD = process.env.POCKET_OS_PASSWORD || '';
const VIEW_PASSWORD = process.env.POCKET_OS_VIEW_PASSWORD || '';
const feishuEventToken = process.env.POCKET_OS_FEISHU_EVENT_TOKEN || '';
const feishuEventEncryptKey = process.env.POCKET_OS_FEISHU_EVENT_ENCRYPT_KEY || '';
const feishuInterval = Number(process.env.POCKET_OS_FEISHU_POLL_MINUTES);
if (VIEW_PASSWORD && (!ACCESS_PASSWORD || VIEW_PASSWORD === ACCESS_PASSWORD)) {
  throw new Error('查看密码要求同时设置不同的管理密码 POCKET_OS_PASSWORD');
}
const PUBLIC_VIEW_ENABLED = !VIEW_PASSWORD && (process.env.POCKET_OS_PUBLIC_VIEW || 'true') === 'true';
function originUrl(value) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.href !== url.origin + '/') {
    throw new Error('请使用仅含协议、主机和端口的 HTTP 或 HTTPS 地址');
  }
  return url;
}
const publicOrigin = process.env.POCKET_OS_PUBLIC_ORIGIN?.trim()
  ? originUrl(process.env.POCKET_OS_PUBLIC_ORIGIN.trim()).origin : '';
function allowsWriteOrigin(req) {
  if (req.get('sec-fetch-site') === 'cross-site') return false;
  const origin = req.get('origin');
  if (!origin) return true;
  try {
    const url = originUrl(origin);
    if (publicOrigin) return url.origin === publicOrigin;
    return url.host === originUrl(url.protocol + '//' + req.get('host')).host;
  } catch { return false; }
}
const platformIcons = ['weibo', 'douyin', 'bilibili', 'wechat', 'xiaohongshu', 'orientation'];
const viewPaths = new Set([
  '/', '/view', '/canbox', '/view.webmanifest', '/api/view/data', '/api/view/staff', '/api/view/events', '/api/view/calendar.ics',
  '/ai', '/ai-guide.css', '/ai-guide.js',
  '/schedule.js', '/workflow.js', '/timeline.js', '/viewer.js', '/viewer.css', '/forms.css', '/publish-badge.css', '/calendar-download.js',
  '/viewer-export.js', '/schedule-image.js', '/schedule-panorama.js', '/schedule-calendar.js', '/staff-display.js', '/tool-drawer.js', '/html2canvas.min.js',
  '/schedule-preview', '/schedule-preview.js', '/schedule-preview.css',
  '/vendor/fonts/inter.css', '/vendor/fonts/inter-latin.woff2', '/vendor/fonts/inter-latin-ext.woff2',
  '/icon-192.png', '/icon-512.png', '/apple-touch-icon.png', '/favicon.ico',
  ...platformIcons.map(icon => '/icons/' + icon + '-64.png')
]);
const requestedLimit = Number(process.env.POCKET_OS_API_RATE_LIMIT);
const apiRateMax = Number.isSafeInteger(requestedLimit) && requestedLimit > 0
  ? Math.min(requestedLimit, 10000) : 240;
const apiRateWindow = 60_000;
const apiRequestCounts = new Map();
const authFailureMax = 30;
const authFailures = new Map();
const securityPolicy = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'self'",
  // No eval and no third-party script origin: the stylesheet engine ships with the app.
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "img-src 'self' data: blob:",
  "connect-src 'self'"
].join('; ');

// The reverse proxy rewrites X-Forwarded-For with the real client address, so the
// first entry identifies the client and is not a value the client can choose.
function clientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  const first = typeof forwarded === 'string' ? forwarded.split(',')[0].trim() : '';
  return first || req.socket.remoteAddress || 'unknown';
}

// HSTS only travels over HTTPS, so the plain-HTTP port on the LAN stays unaffected.
function isSecureRequest(req) {
  return Boolean(req.secure)
    || req.get('x-forwarded-proto')?.split(',')[0].trim().toLowerCase() === 'https';
}

// Common browser protections apply to both credential domains.
app.use((req, res, next) => {
  res.setHeader('Content-Security-Policy', securityPolicy);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'same-origin');
  if (isSecureRequest(req)) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
  if (!['GET','HEAD','OPTIONS'].includes(req.method) && !allowsWriteOrigin(req))
    return res.status(403).json({ error: '不接受跨站修改请求' });
  next();
});
function rateLimit(req, res, next) {
  // The Agent router already limits both failure attempts and valid Token requests.
  if (/^\/agent\/v1(?:\/|$)/i.test(req.path)) return next();
  const now = Date.now();
  // Behind the reverse proxy every client shares one socket address, so the
  // quota has to follow the real client instead of the shared connection.
  const ip = clientIp(req);
  let entry = apiRequestCounts.get(ip);
  if (!entry || entry.resetAt <= now) {
    if (!entry && apiRequestCounts.size >= 10000) {
      res.setHeader('Retry-After', '60');
      return res.status(429).json({ error: '请求过于频繁，请稍后重试', retryAfter: 60 });
    }
    entry = { count: 0, resetAt: now + apiRateWindow };
    apiRequestCounts.set(ip, entry);
  }
  const allowed = entry.count < apiRateMax;
  if (allowed) entry.count++;
  res.setHeader('X-RateLimit-Limit', apiRateMax);
  res.setHeader('X-RateLimit-Remaining', apiRateMax - entry.count);
  res.setHeader('X-RateLimit-Reset', Math.ceil(entry.resetAt / 1000));
  if (!allowed) {
    const retryAfter = Math.ceil((entry.resetAt - now) / 1000);
    res.setHeader('Retry-After', retryAfter);
    return res.status(429).json({ error: '请求过于频繁，请稍后重试', retryAfter });
  }
  next();
}
app.use('/api', rateLimit);
// The workbench pages answer with the password check, so they share the same budget.
app.use(['/admin', '/index.html'], rateLimit);
setInterval(() => {
  const now = Date.now();
  for (const [ip, entry] of apiRequestCounts) if (entry.resetAt <= now) apiRequestCounts.delete(ip);
  for (const [ip, entry] of authFailures) if (entry.resetAt <= now) authFailures.delete(ip);
}, apiRateWindow).unref();

app.use(['/api/agent/v1', '/api/integrations/feishu'], (req, res) =>
  res.status(410).json({ error: '旧版飞书项目导入已停用。请在工作台使用飞书甘特图同步。' }));
app.post('/api/feishu-gantt/events', express.raw({ type: 'application/json', limit: '1mb' }),
  createEventHandler({ verificationToken: ACCESS_PASSWORD ? feishuEventToken : '', encryptKey: feishuEventEncryptKey,
    appId: process.env.POCKET_OS_FEISHU_APP_ID?.trim(), source: DEFAULT_SOURCE, onEvent: event => feishuGanttSync.enqueueEvent(event) }));
// Public requests can only read the board. The workbench stays locked until configured.
app.use((req, res, next) => {
  if (/^Bearer\s/i.test(req.headers.authorization || '')) return res.status(403).json({ error: 'Bearer 凭证不能访问此接口' });
  const isRead = ['GET','HEAD'].includes(req.method);
  // 容器健康检查：不需要登录，只回答是否存活与版本，不含任何排期数据。
  if (isRead && (req.path === '/api/health' || req.path === '/api/health/')) return next();
  const isPublicApi = /^\/api\/public\/(?:topics(?:\/[^/]+)?|calendar)\/?$/i.test(req.path);
  // The public API only accepts the key in a header. A key in the query string ends
  // up in proxy logs, browser history and referrers.
  if (isRead && isPublicApi && req.get('x-api-key') !== undefined) return next();
  const isViewPath = isRead && viewPaths.has(req.path);
  if (PUBLIC_VIEW_ENABLED && isViewPath) { req.accessRole = 'viewer'; return next(); }
  if (!ACCESS_PASSWORD) {
    const error = '编辑入口尚未启用，请在部署环境中设置 POCKET_OS_PASSWORD。';
    if (req.path.startsWith('/api/')) return res.status(503).json({ error });
    return res.status(503).send(error);
  }

  const header = req.headers.authorization || '';
  const encoded = header.startsWith('Basic ') ? header.slice(6) : '';
  let password = '';
  try { password = Buffer.from(encoded, 'base64').toString('utf8').split(':').slice(1).join(':'); } catch {}
  const matches = value => {
    const actual = Buffer.from(password), expected = Buffer.from(value);
    return !!value && actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  };
  if (matches(ACCESS_PASSWORD)) { req.accessRole = 'editor'; return next(); }
  if (matches(VIEW_PASSWORD)) {
    req.accessRole = 'viewer';
    if (isViewPath) return next();
    return res.status(403).json({ error: '查看权限不能访问管理功能或修改项目' });
  }
  // Count wrong passwords separately so guessing cannot outrun the request limit.
  const now = Date.now();
  const ip = req.socket.remoteAddress || 'unknown';
  let failure = authFailures.get(ip);
  if (!failure || failure.resetAt <= now) {
    if (!failure && authFailures.size >= 10000) {
      res.setHeader('Retry-After', '60');
      return res.status(429).json({ error: '密码尝试过于频繁，请稍后重试', retryAfter: 60 });
    }
    failure = { count: 0, resetAt: now + apiRateWindow };
    authFailures.set(ip, failure);
  }
  failure.count++;
  if (failure.count > authFailureMax) {
    const retryAfter = Math.ceil((failure.resetAt - now) / 1000);
    res.setHeader('Retry-After', retryAfter);
    return res.status(429).json({ error: '密码尝试过于频繁，请稍后重试', retryAfter });
  }
  res.setHeader('WWW-Authenticate', 'Basic realm="Pocket OS"');
  return res.status(401).send('需要 Pocket OS 访问密码');
});
app.post('/api/data', parseBackupBody);
app.use(express.json({ limit: '10mb' }));
app.get(['/admin', '/index.html'], (req, res) => res.set('Cache-Control', 'no-store').sendFile(path.join(__dirname, 'index.html')));
app.get('/admin/timeline', async (req, res, next) => {
  try {
    const template = await fs.readFile(path.join(__dirname, 'view.html'), 'utf8');
    res.set('Cache-Control', 'no-store').type('html').send(template.replace('<!-- internal-staff -->',
      '<link rel="stylesheet" href="/staff-ui.css"><script defer src="/staff-ui.js"></script>'));
  } catch (error) { next(error); }
});
app.get(['/','/view','/canbox'], (req, res) => res.sendFile(path.join(__dirname, 'view.html')));
app.get('/schedule-preview', (req, res) => res.set('Cache-Control', 'no-store').sendFile(path.join(__dirname, 'schedule-preview.html')));
const aiGuideTemplate = fsSync.readFileSync(path.join(__dirname, 'ai-guide.html'), 'utf8');
app.get('/ai', (req, res) => {
  // Leave the link relative. The text also works in readers that never execute JS.
  const host = req.get('host') || '';
  if (!publicOrigin && !/^(?:[a-z0-9.-]+|\[[a-f0-9:.]+\])(?::\d{1,5})?$/i.test(host)) return res.sendStatus(400);
  const secure = req.secure || req.get('x-forwarded-proto')?.split(',')[0].trim().toLowerCase() === 'https';
  const dataUrl = (publicOrigin || (secure ? 'https://' : 'http://') + host) + '/api/view/data';
  res.set('Cache-Control', 'no-store').type('html').send(aiGuideTemplate.replace('{{DATA_URL}}', dataUrl));
});
for (const file of ['ai-guide.css','ai-guide.js'])
  app.get('/' + file, (req, res) => res.sendFile(path.join(__dirname, file)));
app.get('/view.webmanifest', (req, res) => res.json({ name:'Pocket OS 只读看板', short_name:'排期看板', start_url:'/view', scope:'/view', display:'standalone', theme_color:'#FAF7F2', background_color:'#FAF7F2', icons:[{src:'/icon-192.png',sizes:'192x192',type:'image/png'},{src:'/icon-512.png',sizes:'512x512',type:'image/png'}] }));
for (const file of ['workflow.js','timeline.js','viewer.js','viewer.css','viewer-export.js','schedule-image.js','schedule-panorama.js','schedule-calendar.js','schedule-preview.js','schedule-preview.css','forms.css','publish-badge.css','workbench.js','workbench.css','editor.js','calendar-download.js','node-order.js','sync-merge.js','draft-store.js','canbox-model.js','staff-display.js','staff-ui.js','staff-ui.css','st-sync-ui.js','st-sync-ui.css','tool-drawer.js','feishu-gantt-ui.js','feishu-gantt-ui.css'])
  app.get('/' + file, (req, res) => res.sendFile(path.join(__dirname, file)));
app.get('/manifest.json', (req, res) => res.sendFile(path.join(__dirname, 'manifest.json')));
app.get('/icon-192.png', (req, res) => res.sendFile(path.join(__dirname, 'icon-192.png')));
app.get('/icon-512.png', (req, res) => res.sendFile(path.join(__dirname, 'icon-512.png')));

// 平台图标和横竖屏图标
platformIcons.forEach(icon => {
  app.get(`/icons/${icon}-64.png`, (req, res) => res.sendFile(path.join(__dirname, 'icons', `${icon}-64.png`)));
});
app.get('/apple-touch-icon.png', (req, res) => res.sendFile(path.join(__dirname, 'apple-touch-icon.png')));
app.get('/favicon.ico', (req, res) => res.sendFile(path.join(__dirname, 'favicon.ico')));
app.get('/html2canvas.min.js', (req, res) => res.sendFile(path.join(__dirname, 'html2canvas.min.js')));
app.get('/vendor/tailwind-play.min.js', (req, res) => res.sendFile(path.join(__dirname, 'vendor', 'tailwind-play.min.js')));
// The interface font ships with the app so no page depends on a font CDN.
app.get('/vendor/fonts/inter.css', (req, res) => res.sendFile(path.join(__dirname, 'vendor', 'fonts', 'inter.css')));
app.get('/vendor/fonts/:file', (req, res) => {
  const name = String(req.params.file || '');
  if (!/^inter-[a-z-]+\.woff2$/.test(name)) return res.status(404).json({ error: '字体文件不存在' });
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.sendFile(path.join(__dirname, 'vendor', 'fonts', name));
});
app.get('/schedule.js', (req, res) => res.sendFile(path.join(__dirname, 'schedule.js')));

// ── 初始化目录结构 ──
if (!fsSync.existsSync(DATA_DIR)) fsSync.mkdirSync(DATA_DIR, { recursive: true });
const backupStore = new BackupStore(DATA_DIR, atomicWrite);

// 迁移旧版单文件 → 分文件存储
async function migrateFromLegacy() {
  if (!fsSync.existsSync(LEGACY_DATA_FILE)) return;
  try {
    const raw = await fs.readFile(LEGACY_DATA_FILE, 'utf-8');
    const data = JSON.parse(raw);
    if (data.topics && data.topics.length) {
      for (const topic of data.topics) {
        if (!isValidTopicId(topic.id)) throw new Error(`旧数据包含非法选题 ID: ${topic.id}`);
        if (!topic._version) topic._version = 1;
        const topicFile = path.join(TOPICS_DIR, `${topic.id}.json`);
        if (!fsSync.existsSync(topicFile)) {
          await fs.writeFile(topicFile, JSON.stringify(topic, null, 2));
        }
      }
    }
    const appState = { version: BUILD_VERSION, lastModified: data.lastModified, settings: sanitizeSettings(data.settings || { theme: 'beige-light' }) };
    if (!fsSync.existsSync(APP_STATE_FILE)) {
      if (typeof data.settings?.apiKey === 'string' && data.settings.apiKey && !await readPublicKeyDigest()) {
        await atomicWrite(PUBLIC_API_KEY_FILE, { digest: publicKeyDigest(data.settings.apiKey) });
      }
      await fs.writeFile(APP_STATE_FILE, JSON.stringify(appState, null, 2));
    }
    await fs.rename(LEGACY_DATA_FILE, LEGACY_DATA_FILE + '.bak');
    console.log('  ✅ 已从旧版数据迁移');
  } catch (e) { console.error('  ⚠️ 迁移失败:', e.message); }
}

// ── SSE 实时推送 ──
const sseClients = new Set();
const viewClients = new Set();
const MAX_SSE_CLIENTS = 500;
const MAX_SSE_PER_SOURCE = 100;

function acceptStream(clients, req, res, greeting) {
  const source = req.socket.remoteAddress || 'unknown';
  let fromSource = 0;
  for (const client of clients) if (client.sourceAddress === source) fromSource++;
  if (clients.size >= MAX_SSE_CLIENTS || fromSource >= MAX_SSE_PER_SOURCE) {
    res.setHeader('Retry-After', '30');
    return res.status(429).json({ error: '实时连接过多，请稍后重试', retryAfter: 30 });
  }
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders(); res.write(greeting);
  res.sourceAddress = source;
  clients.add(res);
  const cleanup = () => { clearInterval(timer); clients.delete(res); };
  const timer = setInterval(() => { try { res.write(': heartbeat\n\n'); } catch { cleanup(); } }, 20000);
  req.on('close', cleanup);
}

function broadcastSSE(event, data, publicChange = true) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of sseClients) {
    try { res.write(msg); } catch { sseClients.delete(res); }
  }
  if (publicChange) for (const res of viewClients) { try { res.write('event: changed\ndata: {}\n\n'); } catch { viewClients.delete(res); } }
}

app.get('/api/view/data', async (req, res) => {
  try {
    const topics = await withMutationLock(readVisibleTopics);
    const data = { version: BUILD_VERSION, fetchedAt: new Date().toISOString(), serverTime:new Date().toISOString(), topics: topics.map(Workflow.publicTopic) };
    if (req.query.download === '1') res.attachment('pocket-os-public.json');
    res.json(data);
  } catch { res.status(500).json({ error: '看板数据读取失败' }); }
});
app.get('/api/admin/timeline-data', async (req, res) => {
  try {
    const topics = await withMutationLock(async () => {
      const [state, visible] = await Promise.all([readAppState(), readActiveTopics()]);
      const staff = Staff.normalize(state.settings?.staff);
      return visible.map(topic => ({ ...Workflow.publicTopic(topic),
        ...(topic.feishuGantt ? { feishuGantt: { people: topic.feishuGantt.people, location: topic.feishuGantt.location } } : {}),
        appearanceDates: Staff.appearanceDates(topic, Staff.own(staff.projects, topic.id)) }));
    });
    res.json({ version: BUILD_VERSION, serverTime: new Date().toISOString(), topics });
  } catch { res.status(500).json({ error: '内部时间轴数据读取失败' }); }
});
app.get('/api/view/staff', async (req, res) => {
  try {
    const data = await withMutationLock(async () => {
      const [state, topics] = await Promise.all([readAppState(), readVisibleTopics()]);
      const staff = Staff.normalize(state.settings?.staff);
      const appearanceDates = Object.fromEntries(topics.flatMap(topic => {
        const dates = Staff.appearanceDates(topic, Staff.own(staff.projects, topic.id));
        return dates.length ? [[topic.id, dates]] : [];
      }));
      return { projects: Staff.boardRoster(staff, topics.map(topic => topic.id)), appearanceDates };
    });
    res.json(data);
  } catch { res.status(500).json({ error: '看板人员名单读取失败' }); }
});
app.get('/api/view/events', (req, res) => {
  acceptStream(viewClients, req, res, 'event: connected\ndata: {}\n\n');
});
app.get('/api/access', (req, res) => res.json({
  protected: !!ACCESS_PASSWORD,
  viewerEnabled: !!VIEW_PASSWORD,
  publicView: PUBLIC_VIEW_ENABLED
}));

function calendarExport({ includeNotes, format, publicView = false }) {
  return async (req, res) => {
    const range = CalendarExport.dateRange(req.query);
    if (!range) return res.status(400).json({ error: '请选择有效日期，结束日期不能早于开始日期' });
    try {
      const topics = await withMutationLock(publicView ? readVisibleTopics : readAllTopics);
      const events = CalendarExport.eventsForExport(topics, range, { includeNotes });
      if (format === 'json') {
        return res.json({ version: BUILD_VERSION, exportedAt: new Date().toISOString(), ...range, total: events.length, events });
      }
      if (!events.length) return res.status(404).json({ error: '这段时间没有可导出的日程' });
      const calendar = CalendarExport.toIcs(events);
      res.set({
        'Content-Type': 'text/calendar; charset=utf-8',
        'Content-Disposition': 'attachment; filename="pocket-os-calendar-' + range.from + '.ics"'
      });
      return res.send(calendar);
    } catch (error) {
      console.error('日程导出失败:', error.message);
      return res.status(500).json({ error: '日程导出失败，请稍后重试' });
    }
  };
}

app.get('/api/calendar/events', calendarExport({ includeNotes: true, format: 'json' }));
app.get('/api/calendar.ics', calendarExport({ includeNotes: true, format: 'ics' }));
app.get('/api/view/calendar.ics', calendarExport({ includeNotes: false, format: 'ics', publicView: true }));
app.get('/api/events', (req, res) => {
  acceptStream(sseClients, req, res, `event: connected\ndata: ${JSON.stringify({ time: new Date().toISOString() })}\n\n`);
});

// ── 读取辅助 ──
function defaultAppState() {
  return { version: BUILD_VERSION, lastModified: new Date().toISOString(), settings: { theme: 'beige-light' },
    settingsVersion: 0, settingsEpoch: null };
}
function assertSettingsUsable(state) {
  if (state?.settingsDamaged) throw Object.assign(new Error('设置文件已损坏，请先恢复备份或重新配置'), { status: 503 });
}
async function readAppState() {
  try {
    const state = JSON.parse(await fs.readFile(APP_STATE_FILE, 'utf-8'));
    if (!state || typeof state !== 'object' || Array.isArray(state)) throw new SyntaxError('应用设置文件不是对象');
    state.settings = sanitizeSettings(state.settings || {});
    state.settingsVersion = settingsVersion(state);
    state.settingsEpoch = settingsEpoch(state);
    return state;
  }
  catch (error) {
    if (error.code === 'ENOENT') return defaultAppState();
    if (!(error instanceof SyntaxError)) throw error;
    // A damaged settings file must not keep the service down: the restore endpoint repairs it.
    console.error('应用设置文件已损坏，请在工作台恢复备份或重新配置：', error.message);
    return { ...defaultAppState(), settingsDamaged: true };
  }
}

async function readAllTopics() {
  return readTopicDirectory(TOPICS_DIR);
}

async function readActiveTopics() {
  return (await readAllTopics()).filter(topic => !Workflow.isProjectDeferred(topic));
}

function publicScheduleTopic(topic) {
  if (!topic.feishuGantt?.sceneIds?.length) return topic;
  const sceneKeys = new Set(topic.feishuGantt.sceneIds.map(id => 'fg_scene_' + id));
  return { ...topic, productionSteps: (topic.productionSteps || []).map(step =>
    sceneKeys.has(step.key) ? { ...step, name: '拍摄' } : step) };
}

async function readVisibleTopics() {
  return (await readActiveTopics()).filter(topic => !FeishuGanttProject.isPrivate(topic)).map(publicScheduleTopic);
}

async function syncDirectory(directory) {
  let handle;
  try { handle = await fs.open(directory, 'r'); await handle.sync(); }
  catch { /* Some platforms do not support syncing a directory. */ }
  finally { await handle?.close().catch(() => {}); }
}

async function atomicWrite(filePath, data, options = {}) {
  const tmp = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  // Flush the file before the rename so a power loss cannot leave a truncated record behind.
  await fs.writeFile(tmp, JSON.stringify(data, null, 2), { ...options, flush: true });
  await fs.rename(tmp, filePath);
  await syncDirectory(path.dirname(filePath));
}

async function removeStaleTempFiles(directory) {
  let files;
  try { files = await fs.readdir(directory); } catch { return; }
  await Promise.all(files.filter(name => /\.\d+\.[0-9a-f-]{36}\.tmp$/.test(name))
    .map(name => fs.unlink(path.join(directory, name)).catch(() => {})));
}

async function quarantineJournal(file, label) {
  const target = `${file}.invalid-${Date.now()}`;
  try { await fs.rename(file, target); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  console.error(`${label}无效，已隔离为 ${path.basename(target)}。请核对相关项目与设置，必要时恢复备份。`);
}

// 串行化所有会改变 JSON 文件的操作，避免并发 read-modify-write 丢数据。
let mutationQueue = Promise.resolve();
let stSyncPending = false;
let feishuGanttPending = false;
function withMutationLock(task) {
  const result = mutationQueue.then(async () => {
    if (stSyncPending) await finishStSync();
    if (feishuGanttPending) await finishFeishuGanttSync();
    return task();
  });
  mutationQueue = result.catch(() => {});
  return result;
}

// Both human edits and confirmed imports share the same commit/version/history path.
function prepareTopic(existing, topic, { updateProjectDeferred = false, preserveScheduleConfirmation = false, ...orderOptions } = {}) {
  const existingSteps = existing ? existing.productionSteps || [] : null;
  const incoming = topic.productionSteps === undefined ? existingSteps || [] : topic.productionSteps;
  const order = NodeOrder.checkedSteps(existingSteps, incoming, orderOptions);
  if (order.error) throw Object.assign(new Error(order.message), { orderConflict: order.error, serverTopic: existing });
  const saved = { ...topic, productionSteps: order.steps, _version: (existing?._version || 0) + 1, updatedAt: new Date().toISOString() };
  // Full saves from a stale editor or a confirmed import cannot change manual visibility.
  const deferred = updateProjectDeferred ? topic.projectDeferred : existing?.projectDeferred;
  if (deferred === undefined) delete saved.projectDeferred;
  else if (!Workflow.projectDeferredValid(deferred)) throw Object.assign(new Error('项目延期状态无效'), { status: 400 });
  else saved.projectDeferred = { at: deferred.at, reason: deferred.reason };
  if (existing?._syncEpoch) saved._syncEpoch = existing._syncEpoch;
  else delete saved._syncEpoch;
  saved.scheduleHistory = (Array.isArray(existing?.scheduleHistory) ? existing.scheduleHistory : []).slice(-30);
  saved.orderHistory = (Array.isArray(existing?.orderHistory) ? existing.orderHistory : []).slice(-30);
  if (existingSteps && NodeOrder.orderChanged(existingSteps, saved.productionSteps)) {
    saved.orderHistory.push({ id: crypto.randomUUID(), at: saved.updatedAt,
      before: NodeOrder.keys(existingSteps), after: NodeOrder.keys(saved.productionSteps) });
    saved.orderHistory = saved.orderHistory.slice(-30);
  }
  const before = Workflow.snapshot(existing || {}), after = Workflow.snapshot(saved);
  const changes = Workflow.diff(before, after);
  if (changes.length) {
    saved.scheduleHistory.push({ id: crypto.randomUUID(), at: saved.updatedAt, before, after, changes });
    saved.scheduleHistory = saved.scheduleHistory.slice(-30);
  }
  if (!preserveScheduleConfirmation && existing?.scheduleConfirmed && Workflow.confirmedDatesChanged(before, after)) saved.scheduleConfirmed = false;
  // Validate the final record without filling in defaults on existing nodes.
  topicsForRestore({ topics: [saved] });
  return saved;
}

async function persistTopic(existing, topic, options) {
  const saved = prepareTopic(existing, topic, options);
  await atomicWrite(path.join(TOPICS_DIR, saved.id + '.json'), saved);
  return saved;
}

async function finishStSync() {
  let pending;
  try {
    pending = JSON.parse(await fs.readFile(ST_SYNC_JOURNAL, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    if (error instanceof SyntaxError) await quarantineJournal(ST_SYNC_JOURNAL, 'Plan B 同步恢复记录');
    stSyncPending = false;
    return;
  }
  if (!isValidTopicId(pending.topic?.id) || !pending.state?.settings?.staff) {
    await quarantineJournal(ST_SYNC_JOURNAL, 'Plan B 同步恢复记录');
    stSyncPending = false;
    return;
  }
  await atomicWrite(path.join(TOPICS_DIR, pending.topic.id + '.json'), pending.topic, { flush: true });
  await atomicWrite(APP_STATE_FILE, pending.state, { flush: true });
  await fs.unlink(ST_SYNC_JOURNAL);
  stSyncPending = false;
}

async function commitStSync({ current, topic, state, staff, datesChanged, staffChanged, bindingChanged }) {
  if (staffChanged) assertSettingsUsable(state);
  const topicChanged = datesChanged || bindingChanged;
  const saved = topicChanged ? prepareTopic(current, topic) : current;
  const savedStaff = staffChanged ? { ...staff, revision: staff.revision + 1 } : staff;
  const savedState = staffChanged ? { ...state, settings: { ...state.settings, staff: savedStaff },
    lastModified: new Date().toISOString() } : state;
  if (topicChanged && staffChanged) {
    // Recover both files together before startup or a later request reads either result.
    await atomicWrite(ST_SYNC_JOURNAL, { topic: saved, state: savedState }, { mode: 0o600, flush: true });
    stSyncPending = true;
    await finishStSync();
  } else if (topicChanged) {
    await atomicWrite(path.join(TOPICS_DIR, saved.id + '.json'), saved);
  } else if (staffChanged) {
    await atomicWrite(APP_STATE_FILE, savedState);
  }
  if (topicChanged) broadcastSSE('topic-update', { id: saved.id, _version: saved._version, updatedAt: saved.updatedAt, title: saved.title });
  if (staffChanged) broadcastSSE('staff-update', {});
  return { topic: saved, staff: savedStaff, state: savedState };
}

async function finishFeishuGanttSync() {
  let entry;
  try { entry = JSON.parse(await fs.readFile(FEISHU_GANTT_JOURNAL, 'utf8')); }
  catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    if (error instanceof SyntaxError) await quarantineJournal(FEISHU_GANTT_JOURNAL, '飞书同步恢复记录');
    feishuGanttPending = false;
    return;
  }
  let valid = false;
  try { topicsForRestore({ topics: entry.topics }); valid = !!entry.state?.feishuGanttSync; } catch { valid = false; }
  if (!valid) {
    await quarantineJournal(FEISHU_GANTT_JOURNAL, '飞书同步恢复记录');
    feishuGanttPending = false;
    return;
  }
  for (const topic of entry.topics) await atomicWrite(path.join(TOPICS_DIR, topic.id + '.json'), topic, { flush: true });
  await atomicWrite(APP_STATE_FILE, entry.state, { flush: true });
  await fs.unlink(FEISHU_GANTT_JOURNAL);
  feishuGanttPending = false;
}

async function commitFeishuGanttSync(state, changes) {
  assertSettingsUsable(state);
  if (!changes.length) return atomicWrite(APP_STATE_FILE, state);
  const topics = changes.map(({ existing, next }) => prepareTopic(existing, next, {
    preserveScheduleConfirmation: true, repositioned: FeishuGanttProject.managedMilestoneKeys(next)
  }));
  await atomicWrite(FEISHU_GANTT_JOURNAL, { topics, state }, { mode: 0o600, flush: true });
  feishuGanttPending = true;
  await finishFeishuGanttSync();
  for (const [index, topic] of topics.entries()) {
    const existing = changes[index].existing;
    broadcastSSE('topic-update', { id: topic.id, _version: topic._version, updatedAt: topic.updatedAt, title: topic.title },
      !FeishuGanttProject.isPrivate(topic) || (!!existing && !FeishuGanttProject.isPrivate(existing)));
  }
}

async function repairExistingFeishuProjects() {
  // An administrator can restore only the pre-upgrade project IDs verified as public.
  const requested = new Set((process.env.POCKET_OS_FEISHU_RESTORE_PUBLIC_IDS || '').split(',').map(id => id.trim())
    .filter(id => isValidTopicId(id) && !id.startsWith('fg_')));
  const state = await readAppState();
  if (!state.feishuGanttSync) return;
  const restored = new Set(state.feishuGanttSync.restoredPublicIds || []);
  const previouslyRestored = restored.size;
  const changes = [];
  for (const existing of await readAllTopics()) {
    if (!FeishuGanttProject.sameSource(existing.feishuGantt?.source, DEFAULT_SOURCE) || Workflow.isProjectDeferred(existing)) continue;
    const current = existing.productionSteps || [];
    const productionSteps = NodeOrder.placeManagedMilestones(current, FeishuGanttProject.managedMilestoneKeys(existing));
    const restore = requested.has(existing.id) && !restored.has(existing.id) && FeishuGanttProject.isPrivate(existing);
    if (!restore && NodeOrder.sameKeys(NodeOrder.keys(current), NodeOrder.keys(productionSteps))) continue;
    if (restore) restored.add(existing.id);
    changes.push({ existing, next: { ...existing, productionSteps, ...(restore ? { privateProject: false } : {}) } });
  }
  if (changes.length) await commitFeishuGanttSync({ ...state, feishuGanttSync: {
    ...state.feishuGanttSync, ...(restored.size > previouslyRestored ? { restoredPublicIds: [...restored] } : {})
  } }, changes);
  if (restored.size > previouslyRestored) console.log(`已恢复 ${restored.size - previouslyRestored} 个飞书绑定旧项目的公开排期`);
}

feishuGanttSync = require('./feishu-gantt-sync')({ source: createSource(ACCESS_PASSWORD ? process.env : {}),
  sourceInfo: DEFAULT_SOURCE, readState: readAppState, readTopics: readAllTopics, lock: withMutationLock,
  commit: commitFeishuGanttSync, eventConfigured: !!feishuEventToken,
  intervalMinutes: Number.isSafeInteger(feishuInterval) && feishuInterval >= 1 && feishuInterval <= 1440 ? feishuInterval : 10 });
app.use('/api/integrations/feishu-gantt', feishuGanttSync.router);
app.use('/api/staff', require('./staff-server')({
  readState: readAppState,
  async writeState(state) {
    assertSettingsUsable(state);
    await atomicWrite(APP_STATE_FILE, state);
    broadcastSSE('staff-update', {});
  },
  readTopics: readAllTopics, lock: withMutationLock, commitSync: commitStSync
}));

// ── GET /api/data — 读取全部数据（兼容旧格式）──
app.get('/api/data', async (req, res) => {
  try {
    const [appState, topics] = await withMutationLock(() => Promise.all([readAppState(), readAllTopics()]));
    // 动态版本号：取所有 updatedAt 最大值的时间戳部分
    let maxTs = Date.parse(appState.lastModified || 0) || 0;
    for (const t of topics) {
      const ts = Date.parse(t.updatedAt || 0) || 0;
      if (ts > maxTs) maxTs = ts;
    }
    const dataVersion = BUILD_VERSION + '.' + Math.floor(maxTs / 1000);
    res.json({ ...appState, settings: workbenchSettings(appState.settings), version: dataVersion, serverTime:new Date().toISOString(), topics });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── 校验选题 ID（防止路径遍历）──
function isValidTopicId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9_-]+$/.test(id);
}

// ── POST /api/topic/:id — 保存单个选题（带版本校验）──
app.post('/api/topic/:id', async (req, res) => {
  if (!isValidTopicId(req.params.id)) return res.status(400).json({ success: false, error: 'invalid topic id' });
  try {
    const topic = req.body;
    if (!topic || topic.id !== req.params.id || !isValidTopicId(topic.id)) {
      return res.status(400).json({ success: false, error: 'topic id mismatch' });
    }
    const topicFile = path.join(TOPICS_DIR, `${req.params.id}.json`);
    const clientVersion = topic._version || 0;
    const wantsVisibility = req.get('X-Pocket-Visibility') === '1';

    const saveResult = await withMutationLock(async () => {
      // Two IDs that differ only by case would share one file on case-insensitive volumes.
      const clash = (await fs.readdir(TOPICS_DIR)).find(name => name !== `${req.params.id}.json` &&
        name.toLowerCase() === `${req.params.id}.json`.toLowerCase());
      if (clash) return { idClash: true };
      let existing = null;
      if (fsSync.existsSync(topicFile)) {
        existing = JSON.parse(await fs.readFile(topicFile, 'utf-8'));
        const serverVersion = existing._version || 0;
        if (serverVersion !== clientVersion || existing._syncEpoch !== topic._syncEpoch) {
          return { conflict: true, existing, serverVersion };
        }
      } else if (clientVersion !== 0) {
        return { conflict: true, existing: null, serverVersion: 0 };
      }

      ImportModel.businessFieldsValid(topic);
      ImportModel.protectedMetadata(existing, topic);
      // Visibility only changes when the workbench explicitly asks for it.
      const requestedVisibility = typeof topic.privateProject === 'boolean' ? topic.privateProject : null;
      const visibility = wantsVisibility ? requestedVisibility : null;
      if (existing?.feishuGantt) {
        // A bound project keeps its current scope until the workbench changes it.
        topic.privateProject = visibility === null ? FeishuGanttProject.isPrivate(existing) : visibility;
      } else if (visibility === null) {
        if (requestedVisibility === true || existing?.privateProject === true) topic.privateProject = true;
        else delete topic.privateProject;
      } else if (visibility) topic.privateProject = true;
      else delete topic.privateProject;
      const binding = topic.canboxImport;
      if (binding?.sourceUrl && Array.isArray(binding.sourceRefs) && binding.sourceRefs.length &&
          !isDeepStrictEqual(binding, existing?.canboxImport)) {
        const topics = await readAllTopics();
        let bound = Canbox.existingBinding(topics, binding, topic.id);
        if (!bound) {
          const state = await readAppState();
          const projects = state.settings.staff?.projects;
          bound = topics.find(item => item.id !== topic.id && Staff.own(projects, item.id)?.bindings?.some(notice =>
            notice.source === binding.sourceUrl && binding.sourceRefs.includes('notice:' + notice.noticeId)));
        }
        if (bound) return { duplicateCanbox: true, existing, bound };
      }
      const saved = await persistTopic(existing, topic, {
        modern: req.get('X-Pocket-Node-Order') === '1',
        updateProjectDeferred: req.get('X-Pocket-Project-Deferred') === '1'
      });
      return { saved };
    });

    if (saveResult.idClash) {
      return res.status(400).json({ success: false, error: '选题 ID 与已有项目仅大小写不同，请更换 ID' });
    }
    if (saveResult.duplicateCanbox) {
      return res.status(409).json({ success: false, error: 'canbox-already-bound',
        message: '通告已关联到「' + saveResult.bound.title + '」', serverTopic: saveResult.existing });
    }
    if (saveResult.conflict) {
      return res.status(409).json({
        success: false, error: 'conflict',
        message: '该选题已被其他设备修改，请选择保留哪一版',
        serverVersion: saveResult.serverVersion,
        clientVersion,
        serverTopic: saveResult.existing
      });
    }

    const saved = saveResult.saved;

    // 广播变更
    broadcastSSE('topic-update', { id: saved.id, _version: saved._version, updatedAt: saved.updatedAt, title: saved.title });

    res.json({ success: true, _version: saved._version, updatedAt: saved.updatedAt, scheduleHistory: saved.scheduleHistory, orderHistory: saved.orderHistory,
      scheduleConfirmed: saved.scheduleConfirmed, topic: saved });
  } catch (err) {
    if (err.orderConflict) return res.status(err.serverTopic ? 409 : 400).json({ success: false,
      error: 'node-order-' + err.orderConflict, message: err.message, serverTopic: err.serverTopic });
    res.status(err.status || 500).json({ success: false, error: err.message });
  }
});

// ── DELETE /api/topic/:id — 删除选题 ──
app.delete('/api/topic/:id', async (req, res) => {
  if (!isValidTopicId(req.params.id)) return res.status(400).json({ success: false, error: 'invalid topic id' });
  try {
    const topicFile = path.join(TOPICS_DIR, `${req.params.id}.json`);
    const result = await withMutationLock(async () => {
      const revision = req.get('X-Pocket-Topic-Revision');
      if (revision) {
        let current = null;
        try { current = JSON.parse(await fs.readFile(topicFile, 'utf8')); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
        const activeRevision = (current?._version || 0) + ':' + (current?._syncEpoch || '');
        if (revision !== activeRevision) return { conflict: true, current };
      }
      if (fsSync.existsSync(topicFile)) await fs.unlink(topicFile);
      return { conflict: false };
    });
    if (result.conflict) return res.status(409).json({ error: '项目已在其他设备变化，请重新核对后再删除', serverTopic: result.current });
    broadcastSSE('topic-delete', { id: req.params.id });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

function validStepDefinition(step) {
  return !!step && typeof step === 'object' && !Array.isArray(step) &&
    typeof step.key === 'string' && /^[a-z0-9_-]{1,150}$/i.test(step.key) &&
    typeof step.name === 'string' && step.name.trim().length > 0 && step.name.length <= 200 &&
    (step.color == null || (typeof step.color === 'string' && /^#[a-f0-9]{3}(?:[a-f0-9]{3})?$/i.test(step.color))) &&
    (step.duration == null || Number.isFinite(step.duration));
}
function validStepDefinitions(steps) {
  return Array.isArray(steps) && steps.length <= 200 && steps.every(validStepDefinition) &&
    new Set(steps.map(step => step.key)).size === steps.length;
}
function validProjectTemplate(template) {
  return !!template && typeof template.id === 'string' && /^[a-z0-9_-]{1,150}$/i.test(template.id) &&
    typeof template.name === 'string' && template.name.length > 0 && template.name.length <= 200 &&
    validStepDefinitions(template.steps) && Array.isArray(template.tasks) && template.tasks.length <= 200 &&
    template.tasks.every(task => typeof task === 'string' && task.length <= 2_000);
}
function validCanboxConfig(config) {
  if (!config || Array.isArray(config) || typeof config !== 'object' || typeof config.url !== 'string' ||
      config.url.length > 2_048 || Object.hasOwn(config, 'password') ||
      (config.allowSelfSigned !== undefined && typeof config.allowSelfSigned !== 'boolean')) return false;
  try {
    const url = new URL(config.url);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
  } catch { return false; }
}
const settingFields = {
  theme: value => typeof value === 'string' && value.length <= 80,
  bark: validBarkConfig,
  stepDefs: validStepDefinitions,
  projectTemplates: value => Array.isArray(value) && value.length <= 20 && value.every(validProjectTemplate) &&
    new Set(value.map(template => template.id)).size === value.length,
  canbox: validCanboxConfig
};
function settingsVersion(state) {
  return Number.isSafeInteger(state.settingsVersion) && state.settingsVersion >= 0 ? state.settingsVersion : 0;
}
function settingsEpoch(state) {
  return typeof state.settingsEpoch === 'string' ? state.settingsEpoch : null;
}
function sameSetting(before, after) {
  return isDeepStrictEqual(before ?? null, after ?? null);
}

// Each changed field carries its original value. Older disjoint edits can merge under the write lock.
app.post('/api/settings', async (req, res) => {
  try {
    const { settingsVersion: version, settingsEpoch: epoch, changes } = req.body || {};
    if (!Number.isSafeInteger(version) || version < 0 || (epoch !== null && typeof epoch !== 'string') ||
        !changes || Array.isArray(changes) || typeof changes !== 'object' || !Object.keys(changes).length) {
      return res.status(400).json({ error: '设置请求缺少改动或版本，请刷新页面后重试' });
    }
    const entries = Object.entries(changes);
    const invalidFields = entries.filter(([key, entry]) => !Object.hasOwn(settingFields, key) || !entry ||
      !Object.hasOwn(entry, 'before') || !settingFields[key](entry.value)).map(([key]) => key);
    if (invalidFields.length) {
      return res.status(400).json({ error: '设置字段或格式无效', invalidFields });
    }
    const result = await withMutationLock(async () => {
      const state = await readAppState();
      if (state.settingsDamaged) return { state, damaged: true };
      const staleEpoch = epoch !== state.settingsEpoch || version > state.settingsVersion;
      const conflicts = entries.filter(([key, { before, value }]) =>
        staleEpoch || (!sameSetting(state.settings[key], before) && !sameSetting(state.settings[key], value))
      ).map(([key]) => key);
      if (conflicts.length) return { state, conflicts };
      const changed = entries.some(([key, { value }]) => !sameSetting(state.settings[key], value));
      if (changed) {
        state.settings = sanitizeSettings({ ...state.settings, ...Object.fromEntries(entries.map(([key, entry]) => [key, entry.value])) });
        state.settingsVersion += 1;
        state.lastModified = new Date().toISOString();
        await atomicWrite(APP_STATE_FILE, state);
      }
      return { state, changed };
    });
    const { settings, settingsVersion, settingsEpoch, lastModified } = result.state;
    const snapshot = { settings: workbenchSettings(settings), settingsVersion, settingsEpoch };
    if (result.damaged) return res.status(503).json({ error: '设置文件已损坏，请先恢复备份或重新配置' });
    if (result.conflicts) return res.status(409).json({ ...snapshot, conflicts: result.conflicts, error: '设置已在其他页面修改，请核对' });
    if (result.changed) broadcastSSE('settings-update', { lastModified, settingsVersion, settingsEpoch });
    res.json({ success: true, ...snapshot });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

function parseBackupBody(req, res, next) {
  backupJson(req, res, error => {
    if (!error) return next();
    if (error.type === 'entity.too.large') return res.status(413).json({ success: false, error: BACKUP_SIZE_ERROR });
    if (error.type === 'entity.parse.failed') return res.status(400).json({ success: false, error: '备份文件不是有效的 JSON' });
    next(error);
  });
}

// ── POST /api/data — 在管理权限下从备份恢复全部项目和设置 ──
app.post('/api/data', async (req, res) => {
  try {
    const topics = topicsForRestore(req.body);
    const settings = sanitizeSettings(settingsForRestore(req.body.settings));
    const { state, previousSettingsDamaged } = await withMutationLock(() => backupStore.replace(previous => {
      const syncEpoch = crypto.randomUUID();
      const timestamp = Date.now();
      const restoredSettings = { ...settings };
      // Backups from before the personnel module carry no preference about that directory.
      if (!Object.hasOwn(restoredSettings, 'staff') && previous?.settings?.staff) {
        const staff = Staff.normalize(previous.settings.staff);
        const surviving = new Set(topics.map(topic => topic.id));
        staff.projects = Object.fromEntries(Object.entries(staff.projects).filter(([id]) => surviving.has(id)));
        restoredSettings.staff = staff;
      }
      const nextState = { version: BUILD_VERSION, lastModified: new Date(timestamp).toISOString(), settings: restoredSettings,
        settingsVersion: settingsVersion(previous || {}) + 1, settingsEpoch: syncEpoch };
      const nextTopics = topics.map(topic => ({ ...topic, _version: timestamp, _syncEpoch: syncEpoch,
        updatedAt: typeof topic.updatedAt === 'string' && Number.isFinite(Date.parse(topic.updatedAt))
          ? topic.updatedAt : nextState.lastModified }));
      return { topics: nextTopics, state: nextState };
    }));

    broadcastSSE('full-sync', { lastModified: state.lastModified, topicCount: topics.length });
    res.json({ success: true, message: '备份已完整恢复', lastModified: state.lastModified, topicCount: topics.length,
      settingsEpoch: state.settingsEpoch, previousSettingsDamaged });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, error: err.message });
  }
});

function sanitizeSettings(settings) {
  const clean = settings && typeof settings === 'object' && !Array.isArray(settings) ? JSON.parse(JSON.stringify(settings)) : {};
  delete clean.apiKey;
  if (clean.canbox && typeof clean.canbox === 'object') delete clean.canbox.password;
  return clean;
}

function workbenchSettings(settings) {
  const { staff, ...rest } = settings;
  return rest;
}

function sendBackup(res, { state, topics, label, at = new Date().toISOString(), settingsUnavailable = false }) {
  // Never produce an apparently successful backup that cannot be restored.
  topicsForRestore({ topics });
  const settings = sanitizeSettings(settingsForRestore(state?.settings ?? { theme: 'beige-light' }));
  const data = { version: state?.version || BUILD_VERSION, lastModified: state?.lastModified || at, settings, topics };
  if (settingsUnavailable) data.settingsUnavailable = true;
  const body = JSON.stringify(data);
  if (Buffer.byteLength(body) > MAX_BACKUP_BYTES) {
    return res.status(413).json({ success: false, error: BACKUP_SIZE_ERROR });
  }
  if (settingsUnavailable) res.setHeader('X-Pocket-Backup-Settings', 'unavailable');
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename="pocket-os-${label}-${at.slice(0,10)}.json"`);
  res.send(body);
}

// ── GET /api/export — 导出服务器已保存的完整 JSON ──
app.get('/api/export', async (req, res) => {
  try {
    const [state, topics] = await withMutationLock(() => Promise.all([backupStore.currentState(), readAllTopics()]));
    sendBackup(res, { state, topics, label: 'backup' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/backups/pre-restore', async (req, res) => {
  try {
    const snapshot = await withMutationLock(() => backupStore.previous());
    if (!snapshot) return res.status(404).json({ error: '尚无恢复前快照' });
    sendBackup(res, { ...snapshot, label: 'pre-restore', at: snapshot.createdAt });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── 操作日志 ──
if (!fsSync.existsSync(LOG_DIR)) fsSync.mkdirSync(LOG_DIR, { recursive: true });

function getLogFilePath(date) {
  return path.join(LOG_DIR, `activity_log_${date}.json`);
}

const MAX_LOG_ENTRY_BYTES = 8 * 1024;
const MAX_LOG_ENTRIES = 10000;
// Activity logs live outside the topic files, so they queue among themselves only.
let logQueue = Promise.resolve();
function withLogLock(task) {
  const result = logQueue.then(task);
  logQueue = result.catch(() => {});
  return result;
}

app.post('/api/log', async (req, res) => {
  try {
    const entry = req.body && typeof req.body === 'object' ? { ...req.body } : {};
    const timestamp = entry.timestamp === undefined ? Date.now() : Date.parse(entry.timestamp);
    if (!Number.isFinite(timestamp) || !Schedule.validDate(new Date(timestamp).toISOString().slice(0, 10))) {
      return res.status(400).json({ error: '日志时间无效' });
    }
    entry.timestamp = new Date(timestamp).toISOString();
    entry.ip = clientIp(req);
    const ua = typeof entry.userAgent === 'string' ? entry.userAgent : '';
    const browser = ua.match(/(Chrome|Firefox|Safari|Edge|Opera)\/?[\d.]+/i)?.[0] || ua.match(/(Mozilla\/[\d.]+)/)?.[0] || '未知';
    const os = ua.match(/(Mac OS X|Windows|Linux|Android|iOS)[^;)]*/i)?.[0] || ua.match(/\(([^)]+)\)/)?.[1] || '未知';
    const mobile = /Mobile|Android|iPhone|iPad/i.test(ua);
    entry.device = { browser: browser.trim(), os: os.trim(), mobile };
    const date = entry.timestamp.slice(0, 10);
    const logFile = getLogFilePath(date);
    if (Buffer.byteLength(JSON.stringify(entry)) > MAX_LOG_ENTRY_BYTES) {
      return res.status(413).json({ error: '日志条目过大' });
    }
    await withLogLock(async () => {
      let logs = [];
      try { logs = JSON.parse(await fs.readFile(logFile, 'utf-8')); } catch {}
      if (!Array.isArray(logs)) logs = [];
      logs.push(entry);
      if (logs.length > MAX_LOG_ENTRIES) logs = logs.slice(-MAX_LOG_ENTRIES);
      await atomicWrite(logFile, logs);
    });
    try {
      const files = await fs.readdir(LOG_DIR);
      const cutoff = new Date(); cutoff.setDate(cutoff.getDate() - 30);
      const cutoffStr = cutoff.toISOString().slice(0, 10);
      for (const f of files) {
        const m = f.match(/activity_log_(\d{4}-\d{2}-\d{2})\.json/);
        if (m && m[1] < cutoffStr) await fs.unlink(path.join(LOG_DIR, f)).catch(() => {});
      }
    } catch {}
    res.json({ success: true });
  } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

app.get('/api/logs', async (req, res) => {
  try {
    const date = Schedule.validDate(req.query.date) ? req.query.date : Workflow.day();
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const pageSize = 50;
    const action = typeof req.query.action === 'string' ? req.query.action : '';
    // The on-disk files are UTC buckets. A Shanghai calendar day spans two buckets.
    const buckets = await Promise.all([date, Schedule.addDays(date, -1)].filter(Schedule.validDate).map(async utcDate => {
      try {
        const data = JSON.parse(await fs.readFile(getLogFilePath(utcDate), 'utf-8'));
        return Array.isArray(data) ? data : [];
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return [];
      }
    }));
    const newestFirst = buckets.flat().filter(entry => {
      const timestamp = Date.parse(entry?.timestamp);
      return Number.isFinite(timestamp) && Workflow.day(undefined, timestamp) === date &&
        (!action || (typeof entry.action === 'string' && entry.action.startsWith(action)));
    }).reverse().sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
    res.json({ logs: newestFirst.slice((page - 1) * pageSize, page * pageSize),
      total: newestFirst.length, page, totalPages: Math.ceil(newestFirst.length / pageSize) || 1, date });
  } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

// ── Canbox API 代理 ──
async function getAllowedCanboxHosts() {
  try {
    const appState = await readAppState();
    const url = appState?.settings?.canbox?.url;
    if (!url) return [];
    return [new URL(url).host];
  } catch { return []; }
}

app.post('/api/canbox/proxy', async (req, res) => {
  const targetUrl = req.body?.url;
  if (!targetUrl) return res.status(400).json({ error: 'missing url parameter' });
  let parsed;
  try { parsed = new URL(targetUrl); } catch { return res.status(400).json({ error: 'invalid url' }); }
  if (!['http:', 'https:'].includes(parsed.protocol)) return res.status(400).json({ error: 'only http/https are allowed' });
  const allowed = await getAllowedCanboxHosts();
  if (!allowed.includes(parsed.host)) return res.status(403).json({ error: 'target host not in allowlist', detail: `allowed: ${allowed.join(', ') || '(none)'}` });
  const headers = { 'Accept': 'application/json' };
  for (const [name, value] of [['X-Admin-Password', req.body?.password], ['Authorization', req.body?.token ? `Bearer ${req.body.token}` : '']]) {
    if (!value) continue;
    if (typeof value !== 'string' || value.length > 512 || /[\x00-\x1f\x7f]/.test(value)) {
      return res.status(400).json({ error: '通告系统凭证格式无效' });
    }
    headers[name] = value;
  }
  const appState = await readAppState();
  const allowSelfSigned = appState?.settings?.canbox?.allowSelfSigned === true;
  const transport = parsed.protocol === 'https:' ? https : http;
  let replied = false, timer, proxyReq;
  const reply = (status, body, type = 'application/json') => {
    if (replied) return;
    replied = true;
    clearTimeout(timer);
    res.status(status).setHeader('Content-Type', type).send(body);
  };
  // Bound the whole exchange, not only an idle socket.
  timer = setTimeout(() => { proxyReq?.destroy(new Error('timeout')); reply(504, { error: 'timeout' }); }, 10000);
  try {
    proxyReq = transport.get(targetUrl, { headers, rejectUnauthorized: !allowSelfSigned }, proxyRes => {
      // Collect buffers so a character split across chunks is not decoded twice.
      const chunks = [];
      let size = 0;
      proxyRes.on('data', chunk => {
        size += chunk.length;
        if (size > 10 * 1024 * 1024) {
          proxyReq.destroy(new Error('response too large'));
          reply(502, { error: 'response too large' });
        } else chunks.push(chunk);
      });
      proxyRes.on('end', () => reply(proxyRes.statusCode, Buffer.concat(chunks), proxyRes.headers['content-type'] || 'application/json'));
      proxyRes.on('error', () => reply(502, { error: 'proxy error', detail: '通告系统响应中断' }));
      proxyRes.on('aborted', () => reply(502, { error: 'proxy error', detail: '通告系统响应中断' }));
    });
  } catch (error) {
    return reply(400, { error: 'invalid request', detail: error.message });
  }
  proxyReq.on('error', err => reply(502, { error: 'proxy error', detail: err.message }));
});

// ── 系统状态 ──
app.get(['/api/health', '/api/health/'], (req, res) => {
  res.json({ ok: true, version: BUILD_VERSION, uptimeSeconds: Math.floor(process.uptime()) });
});

app.get('/api/system', (req, res) => {
  const uptimeSeconds = Math.floor((Date.now() - new Date(STARTUP_TIME).getTime()) / 1000);
  const days = Math.floor(uptimeSeconds / 86400);
  const hours = Math.floor((uptimeSeconds % 86400) / 3600);
  const minutes = Math.floor((uptimeSeconds % 3600) / 60);
  const uptime = days > 0 ? `${days}天 ${hours}小时 ${minutes}分钟` : hours > 0 ? `${hours}小时 ${minutes}分钟` : `${minutes}分钟`;
  res.json({ version: BUILD_VERSION, serverTime:new Date().toISOString(), startupTime: STARTUP_TIME, uptime, uptimeSeconds, clients: sseClients.size });
});

// ── 公开只读 API ──
const publicKeyDigest = key => crypto.createHash('sha256').update(key).digest('hex');
async function readPublicKeyDigest() {
  try {
    const { digest } = JSON.parse(await fs.readFile(PUBLIC_API_KEY_FILE, 'utf-8'));
    return typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest) ? digest : null;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}
async function migrateLegacyPublicApiKey() {
  try {
    const state = JSON.parse(await fs.readFile(APP_STATE_FILE, 'utf-8'));
    if (typeof state.settings?.apiKey !== 'string' || !state.settings.apiKey) return;
    if (!await readPublicKeyDigest()) await atomicWrite(PUBLIC_API_KEY_FILE, { digest: publicKeyDigest(state.settings.apiKey) });
    state.settings = sanitizeSettings(state.settings);
    await atomicWrite(APP_STATE_FILE, state);
  } catch (error) {
    if (error.code !== 'ENOENT') console.error('旧版开放 API 凭证迁移失败:', error.message);
  }
}
async function checkApiKey(req, res, next) {
  try {
    const key = req.get('x-api-key') ?? '';
    const digest = await readPublicKeyDigest();
    if (!digest) return res.status(403).json({ error: 'API Key 未设置，请在 Pocket OS 设置中生成' });
    if (typeof key !== 'string' || !crypto.timingSafeEqual(Buffer.from(publicKeyDigest(key), 'hex'), Buffer.from(digest, 'hex'))) {
      return res.status(401).json({ error: 'API Key 无效' });
    }
    next();
  } catch (error) { next(error); }
}

// 生成 API Key
app.get('/api/settings/apikey', async (req, res, next) => {
  try { res.json({ configured: !!await readPublicKeyDigest() }); }
  catch (error) { next(error); }
});
app.post('/api/settings/apikey', express.json(), async (req, res) => {
  try {
    const key = 'pk_' + crypto.randomBytes(24).toString('base64url');
    await withMutationLock(() => atomicWrite(PUBLIC_API_KEY_FILE, { digest: publicKeyDigest(key) }));
    res.json({ success: true, apiKey: key });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/public/topics — 可见选题概览
app.get('/api/public/topics', checkApiKey, async (req, res) => {
  try {
    const topics = await withMutationLock(readVisibleTopics);
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 50));
    const start = (page - 1) * limit;
    const sorted = topics.sort((a, b) => (a.publishDate || 'z').localeCompare(b.publishDate || 'z'));
    const items = sorted.slice(start, start + limit).map(topic => {
      const { id, title, category, platforms, publishDate, completed, updatedAt } = Workflow.publicTopic(topic);
      return { id, title, category, platforms, publishDate, completed, updatedAt,
        progress: Workflow.stats(topic).percent, createdAt: topic.createdAt };
    });
    res.json({ page, limit, total: topics.length, topics: items });
  } catch (err) {
    res.status(500).json({ error: '选题列表读取失败' });
  }
});

// GET /api/public/topics/:id — 单个选题详情
app.get('/api/public/topics/:id', checkApiKey, async (req, res) => {
  if (!isValidTopicId(req.params.id)) return res.status(400).json({ error: 'invalid topic id' });
  try {
    const topicFile = path.join(TOPICS_DIR, `${req.params.id}.json`);
    const topic = await withMutationLock(async () => JSON.parse(await fs.readFile(topicFile, 'utf-8')));
    if (Workflow.isProjectDeferred(topic) || FeishuGanttProject.isPrivate(topic)) return res.status(404).json({ error: '选题不存在' });
    res.json(Workflow.publicTopic(publicScheduleTopic(topic)));
  } catch (err) {
    // A missing, unreadable or damaged record is indistinguishable from a hidden one.
    return res.status(404).json({ error: '选题不存在' });
  }
});

// GET /api/public/calendar — 指定时间范围排期
app.get('/api/public/calendar', checkApiKey, async (req, res) => {
  try {
    const from = req.query.from || Workflow.day();
    if (!Schedule.validDate(from)) return res.status(400).json({ error: '无效日期范围' });
    const to = req.query.to || Schedule.addDays(from, 30);
    if (!Schedule.validDate(to) || from > to) return res.status(400).json({ error: '无效日期范围' });
    const topics = await withMutationLock(readVisibleTopics);
    const events = Workflow.events(topics, from, to).map(e => ({
      topicId:e.topicId,topicTitle:e.title,stepKey:e.key,stepName:e.note?'备注':e.name,
      startDate:e.start,endDate:e.end,done:e.done||false,color:e.color||'#FFF3CD',
      ...(e.note?{note:e.name}:{rangeIndex:e.rangeIndex})
    }));
    res.json({ from, to, events });
  } catch (err) {
    res.status(500).json({ error: '排期读取失败' });
  }
});

// ── 全局错误处理 ──
// Never return a stack trace or an internal message to the browser.
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  const status = Number.isInteger(error.status) ? error.status : Number.isInteger(error.statusCode) ? error.statusCode : 500;
  if (status >= 500) console.error('[ERROR]', req.method, req.originalUrl, error);
  const message = status === 413 ? '请求内容过大' : status === 400 ? '请求格式无效' : status >= 500 ? '服务器处理失败，请稍后重试' : '请求无法处理';
  res.status(status).json({ error: message });
});

process.on('unhandledRejection', (reason, promise) => {
  console.error('[ERROR] Unhandled Rejection at:', promise, 'reason:', reason);
  // 不退出进程，继续运行
});

process.on('uncaughtException', (error) => {
  console.error('[ERROR] Uncaught Exception:', error);
  // 不退出进程，继续运行
});

// ── 到期提醒（Bark）─────────────────────────────────────────────
// 地址与时间优先读工作台「到期提醒」设置；环境变量作为尚未保存过设置时的默认值。
const BARK_ZONE = (() => {
  const zone = (process.env.POCKET_OS_BARK_ZONE || 'Asia/Shanghai').trim();
  try { new Intl.DateTimeFormat('en', { timeZone: zone }); return zone; } catch { return 'Asia/Shanghai'; }
})();
let barkLastSentDay = '';

async function resolvedBarkConfig() {
  let settings = {};
  try { settings = (await readAppState()).settings || {}; } catch {}
  const saved = settings.bark && typeof settings.bark === 'object' ? settings.bark : {};
  const url = (typeof saved.url === 'string' && saved.url.trim()) || (process.env.POCKET_OS_BARK_URL || '').trim();
  const time = (/^([01]\d|2[0-3]):[0-5]\d$/.test(saved.time || '') ? saved.time
    : (process.env.POCKET_OS_BARK_TIME || '').trim()) || '09:00';
  return { url, time, zone: BARK_ZONE };
}

async function runBarkDigest(urlOverride) {
  const config = await resolvedBarkConfig();
  const url = (typeof urlOverride === 'string' && urlOverride.trim()) || config.url;
  if (!url) throw new Error('未配置 Bark 地址');
  const digest = buildBarkDigest(await readAllTopics());
  if (!digest) return { sent: false, reason: '今天没有需要提醒的排期' };
  const result = await sendBark(url, digest);
  return { sent: true, ...result };
}

app.post('/api/notify/bark', async (req, res) => {
  try {
    const override = req.body && typeof req.body.url === 'string' ? req.body.url.trim() : '';
    if (override && !/^https?:\/\//i.test(override)) return res.status(400).json({ error: 'Bark 地址需以 http:// 或 https:// 开头' });
    res.json(await runBarkDigest(override));
  } catch (error) { res.status(502).json({ error: 'Bark 推送失败：' + error.message }); }
});

// 调度始终注册：设置里的 Bark 地址可以随时启停，不需要重启进程。
let barkTickBusy = false;
setInterval(async () => {
  if (barkTickBusy) return;
  barkTickBusy = true;
  try {
    const config = await resolvedBarkConfig();
    if (!config.url) return;
    const now = new Date();
    const clock = new Intl.DateTimeFormat('en-GB', { timeZone: config.zone, hour: '2-digit', minute: '2-digit', hour12: false });
    if (clock.format(now) !== config.time) return;
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: config.zone, year: 'numeric', month: '2-digit', day: '2-digit' })
      .format(now) + '|' + config.url;
    if (day === barkLastSentDay) return;
    barkLastSentDay = day;
    runBarkDigest().then(result => console.log('Bark 定时提醒：', JSON.stringify(result)))
      .catch(error => console.error('Bark 定时提醒失败：', error.message));
  } catch (error) { console.error('Bark 定时检查失败：', error.message); }
  finally { barkTickBusy = false; }
}, 30000).unref?.();

// ── 启动 ──
removeStaleTempFiles(DATA_DIR).then(() => removeStaleTempFiles(TOPICS_DIR))
  .then(() => backupStore.initialize()).then(finishStSync).then(finishFeishuGanttSync).then(migrateFromLegacy).then(migrateLegacyPublicApiKey)
  .then(repairExistingFeishuProjects).then(() => {
  app.listen(PORT, () => {
    feishuGanttSync.start();
    console.log(`\n  ✨ Pocket OS v${BUILD_VERSION} 已启动`);
    console.log(`  ➜ 本地访问: http://localhost:${PORT}`);
    console.log(`  ➜ 数据目录: ${DATA_DIR}`);
    console.log(`  ➜ 多点同步: 已启用 (SSE + 分文件存储)\n`);
  });
}).catch(error => {
  console.error('启动前数据检查失败：', error.message);
  process.exit(1);
});
