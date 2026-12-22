'use strict';

const express = require('express');
const http = require('node:http');
const https = require('node:https');
const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const Schedule = require('./schedule');
const Staff = require('./staff-model');
const StSync = require('./st-sync-model');
const { recommendNotices } = require('./st-notice-recommendations');

const PREVIEW_EXPIRY = 10 * 60 * 1000;
const MAX_PREVIEWS = 256;
const MAX_PREVIEW_BYTES = 32 * 1024 * 1024;
const MAX_UPSTREAM_BYTES = 2 * 1024 * 1024;
const MAX_SYNC_SELECTION = 500;
const SELECTION_MARGIN_DAYS = 90;
const personId = () => 'person_' + randomUUID();
const stateEpoch = state => state.settingsEpoch ?? null;
const isGeneratedRole = key => typeof key === 'string' && /^custom_\d+_\d+$/.test(key);
const hasGeneratedRoles = row => [row?.customFields, row?.legacyFields].some(fields =>
  fields && typeof fields === 'object' && Object.keys(fields).some(isGeneratedRole));

function canboxJson(config, target, password, timeout = 10000) {
  const headers = { Accept: 'application/json' };
  if (password) {
    if (typeof password !== 'string' || password.length > 512 || /[\r\n]/.test(password)) Staff.fail('通告系统凭证格式无效');
    headers['X-Admin-Password'] = password;
  }
  const client = target.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const failure = (message, status = 502) => reject(Object.assign(new Error(message), { status }));
    const request = client.get(target, { headers, rejectUnauthorized: config.allowSelfSigned !== true, signal: AbortSignal.timeout(timeout) }, response => {
      if (response.statusCode !== 200) {
        response.resume();
        return failure(response.statusCode === 401 || response.statusCode === 403
          ? '通告系统要求有效凭证，请重新连接后重试' : '通告系统未能返回所选日期');
      }
      let size = 0;
      const chunks = [];
      response.on('data', chunk => {
        size += chunk.length;
        if (size > MAX_UPSTREAM_BYTES) {
          failure('通告系统响应超出可读取大小');
          response.destroy();
        } else chunks.push(chunk);
      });
      response.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch { failure('通告系统响应格式无效'); }
      });
      response.on('error', () => failure('通告系统响应中断'));
    });
    request.on('error', error => failure(error.code === 'ABORT_ERR' ? '通告系统读取超时' : '无法连接通告系统'));
  });
}

async function canboxSchedule(config, password, from, to) {
  const source = Staff.sourceString(config?.url);
  const target = new URL(source + '/api/schedules');
  if (from) target.searchParams.set('startDate', from);
  if (to) target.searchParams.set('endDate', to);
  const payload = await canboxJson(config, target, password);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
      Object.entries(payload).some(([day, notices]) => !Schedule.validDate(day) || !Array.isArray(notices))) {
    Staff.fail('通告系统响应格式无效', 502);
  }
  return { source, payload };
}

async function resolveExtraRoles(config, source, items, password) {
  const extraRoles = { keys: new Map() };
  if (!items.some(hasGeneratedRoles)) return extraRoles;
  const settings = await canboxJson(config, new URL(source + '/api/settings'), password, 3000).catch(() => null);
  if (!Array.isArray(settings?.roleCategories)) return extraRoles;
  for (const { key, label } of Staff.roles.filter(role => ['editing', 'color'].includes(role.key))) {
    const matches = new Set(settings.roleCategories.filter(role => role?.label === label && isGeneratedRole(role.key)).map(role => role.key));
    if (matches.size === 1) extraRoles.keys.set(key, matches.values().next().value);
  }
  return extraRoles;
}

async function canboxDate(config, date, password) {
  const { source, payload } = await canboxSchedule(config, password, date, date);
  const items = payload[date] || [];
  if (items.length > 500) Staff.fail('通告系统返回的日程过多', 502);
  const extraRoles = await resolveExtraRoles(config, source, items, password);
  return { source, items, extraRoles };
}

function selectionWindow(from, to, dates) {
  const known = [from, to, ...dates].filter(Schedule.validDate).sort();
  if (!known.length) return null;
  const start = Schedule.addDays(known[0], -SELECTION_MARGIN_DAYS);
  const end = Schedule.addDays(known.at(-1), SELECTION_MARGIN_DAYS);
  return Schedule.validDate(start) && Schedule.validDate(end) && start <= end ? { from: start, to: end } : null;
}

async function canboxSelection(config, password, { from, to, ids, dates = [] }) {
  const scan = async (start, end) => {
    const { source, payload } = await canboxSchedule(config, password, start, end);
    const entries = [];
    for (const [date, rows] of Object.entries(payload)) {
      const withinRange = from && date >= from && date <= to;
      if (withinRange && rows.length > 500) Staff.fail('通告系统返回的日程过多', 502);
      for (const row of rows) {
        if (withinRange || ids.has(row?.id)) entries.push({ date, row });
      }
    }
    return { source, entries, found: new Set(entries.map(entry => entry.row?.id)) };
  };
  // ST can move a notice to a different day without changing its ID. Read the
  // requested range plus the days around known bindings first, and only scan the
  // full source when a bound notice is no longer inside that window.
  let result = null;
  if (!ids.size) result = await scan(from, to);
  else {
    const window = selectionWindow(from, to, dates);
    if (window) result = await scan(window.from, window.to);
    if (!result || [...ids].some(id => !result.found.has(id))) result = await scan();
  }
  const extraRoles = await resolveExtraRoles(config, result.source, result.entries.map(entry => entry.row), password);
  const notices = new Map();
  for (const { date, row } of result.entries) {
    const normalized = Staff.normalizeNotice(row, result.source, date, hasGeneratedRoles(row) ? extraRoles : undefined);
    if (!normalized) continue;
    if (notices.has(normalized.id)) Staff.fail('通告系统存在重复的通告编号，请先核对来源', 409);
    notices.set(normalized.id, {
      ...normalized, location: noticeText(row.location), endTime: noticeText(row.endTime, 30)
    });
  }
  return { source: result.source, notices };
}

function noticeText(value, length = 300) {
  return typeof value === 'string' ? value.trim().slice(0, length) : '';
}

function readNoticeIds(value, clearing = false) {
  if (!Array.isArray(value) || (clearing ? value.length : !value.length) || value.length > MAX_SYNC_SELECTION ||
      value.some(id => typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,220}$/.test(id)) ||
      new Set(value).size !== value.length) Staff.fail('请选择有效且互不重复的已确认通告');
  return new Set(value);
}

function readStepTargets(value, ids) {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.entries(value).some(([id, key]) =>
    !ids.has(id) || typeof key !== 'string' || !/^[A-Za-z0-9_-]{1,220}$/.test(key))) {
    Staff.fail('请核对所选通告对应的拍摄节点');
  }
  return value;
}

function makePreview(cache, entry) {
  const now = Date.now();
  for (const [token, item] of cache) if (item.expires <= now) cache.delete(token);
  // Bound both the entry count and the memory the cached previews hold.
  let bytes = 0;
  for (const item of cache.values()) bytes += item.bytes;
  while (cache.size && (cache.size >= MAX_PREVIEWS || bytes > MAX_PREVIEW_BYTES)) {
    const oldest = cache.keys().next().value;
    bytes -= cache.get(oldest).bytes;
    cache.delete(oldest);
  }
  const token = randomUUID();
  let size = 0;
  try { size = Buffer.byteLength(JSON.stringify(entry)); } catch { size = 0; }
  cache.set(token, { ...entry, bytes: size, expires: now + PREVIEW_EXPIRY });
  return token;
}

function legacyMatch(topic, source, id) {
  const legacy = topic.canboxImport;
  return legacy?.sourceUrl === source && Array.isArray(legacy.sourceRefs) && legacy.sourceRefs.includes('notice:' + id);
}

function managedBinding(topic, source, id) {
  if (!Array.isArray(topic.canboxImport?.syncNotices)) return undefined;
  return StSync.listBindings(topic, source).find(item => item.id === id);
}

function boundMatch(project, notice) {
  return project.bindings.some(item => item.source === notice.source && item.date === notice.date && item.noticeId === notice.id);
}

function noticeMatch(project, topic, notice) {
  if (boundMatch(project, notice) || legacyMatch(topic, notice.source, notice.id)) return 'bound';
  const code = String(topic.projectCode || topic.canboxImport?.advertiserNo || '').trim();
  return code && code.toLowerCase() === notice.projectCode.toLowerCase() ? 'project-code' : 'other';
}

module.exports = function createStaff({ readState, writeState, readTopics, lock, commitSync }) {
  const router = express.Router();
  const previews = new Map();
  const syncPreviews = new Map();
  const safe = handler => async (req, res) => {
    try { await handler(req, res); }
    catch (error) {
      const status = error.status || 500;
      res.status(status).json({ error: status === 500 ? '工作人员数据暂时无法读取或保存' : error.message,
        ...(error.snapshot ? { snapshot: error.snapshot } : {}) });
    }
  };
  router.use((req, res, next) => {
    if (req.accessRole !== 'editor') return res.status(403).json({ error: '需要编辑权限' });
    res.set('Cache-Control', 'no-store');
    next();
  });

  const getStaff = state => Staff.normalize(state.settings?.staff);
  const snapshot = (state, staff, extra = {}) => ({ ...staff, epoch: stateEpoch(state), roles: Staff.roles,
    legacyRoles: Staff.legacyRoles, ...extra });

  function checkRevision(input, state, staff) {
    if (input?.revision !== staff.revision || input?.epoch !== stateEpoch(state)) {
      throw Object.assign(new Error('工作人员名单已更新，请刷新后重试'), { status: 409, snapshot: snapshot(state, staff) });
    }
  }

  async function projectFor(staff, id, topics = null) {
    const list = topics || await readTopics();
    const topic = list.find(item => item.id === id);
    if (!topic) Staff.fail('项目不存在', 404);
    return { topic, project: Staff.own(staff.projects, id) || Staff.emptyProject() };
  }

  async function update(input, action) {
    return lock(async () => {
      const state = await readState();
      const staff = getStaff(state);
      checkRevision(input, state, staff);
      const previous = structuredClone(staff);
      const extra = await action(state, staff);
      const normalized = Staff.normalize(staff);
      if (!isDeepStrictEqual(previous, normalized)) {
        normalized.revision += 1;
        state.settings = { ...state.settings, staff: normalized };
        state.lastModified = new Date().toISOString();
        await writeState(state);
      }
      return snapshot(state, normalized, extra);
    });
  }

  async function lookup(id, input, preview) {
    const { date, password } = input || {};
    if (!Schedule.validDate(date)) Staff.fail('请选择有效日期');
    const context = await lock(() => projectContext(id));
    const { state, staff, topic, project } = context;
    if (preview) {
      assertSyncFresh(preview, context);
      checkRevision(input, state, staff);
      checkNoticeClaims(context, preview.notice.source, [preview.notice]);
    }
    const config = state.settings?.canbox;
    if (!config?.url) Staff.fail('请先配置拍摄通告地址');
    const { source, items, extraRoles } = await canboxDate(config, date, password);
    const notices = items.map(item => Staff.normalizeNotice(item, source, date, hasGeneratedRoles(item) ? extraRoles : undefined)).filter(Boolean);
    // A missing notice is only actionable if this project already linked it on this day.
    const known = [...project.bindings, ...(Staff.own(project.days, date)?.imports || [])];
    for (const item of known) {
      if (item.source === source && item.date === date && !notices.some(notice => notice.id === item.noticeId)) {
        notices.push({ id: item.noticeId, source, date, label: item.label, projectCode: item.projectCode,
          startTime: '', status: 'missing', roles: {} });
      }
    }
    const available = notices.map(notice => ({ ...notice, match: noticeMatch(project, topic, notice) }));
    const priority = { bound: 0, 'project-code': 1, other: 2 };
    available.sort((a, b) => priority[a.match] - priority[b.match] || a.startTime.localeCompare(b.startTime) || a.label.localeCompare(b.label, 'zh-CN'));
    return { state, staff, topic, project, source, notices: available };
  }

  async function projectContext(id) {
    const state = await readState();
    const staff = getStaff(state);
    const topics = await readTopics();
    return { state, staff, topics, ...await projectFor(staff, id, topics) };
  }

  function noticeClaims(context, source) {
    const claimed = new Set();
    for (const topic of context.topics) {
      if (topic.id === context.topic.id) continue;
      for (const item of StSync.listBindings(topic, source)) claimed.add(item.id);
      const legacy = topic.canboxImport;
      if (legacy?.sourceUrl === source && Array.isArray(legacy.sourceRefs)) {
        for (const ref of legacy.sourceRefs) {
          if (typeof ref === 'string' && ref.startsWith('notice:')) claimed.add(ref.slice(7));
        }
      }
      for (const item of Staff.own(context.staff.projects, topic.id)?.bindings || []) {
        if (item.source === source) claimed.add(item.noticeId);
      }
    }
    return claimed;
  }

  function syncConfig(state) {
    const config = state.settings?.canbox;
    if (!config?.url) Staff.fail('请先配置 Plan B 服务地址');
    return config;
  }

  function assertRequestedSource(config, requestedSource) {
    if (requestedSource !== undefined &&
        Staff.sourceString(requestedSource) !== Staff.sourceString(config.url)) {
      Staff.fail('ST 服务地址已变化，请重新打开并读取通告', 409);
    }
  }

  async function selectedNotices(config, password, ids, clearing = false, dates = []) {
    const { source, notices } = await canboxSelection(config, password, { ids, dates });
    const selected = [...ids].map(id => notices.get(id));
    if (clearing) {
      if (!selected.length || selected.some(notice => notice?.status !== 'cancelled')) {
        Staff.fail('ST 尚未确认所有原通告已取消，请重新读取通告', 409);
      }
      return { source, notices: [], cancelled: selected };
    }
    if (selected.some(notice => !Staff.confirmedNotice(notice))) {
      Staff.fail('所选通告有取消、待确认或已不存在的记录，请重新读取并核对所选通告', 409);
    }
    return { source, notices: selected };
  }

  function checkNoticeClaims(context, source, notices) {
    const claimed = noticeClaims(context, source);
    if (notices.some(notice => claimed.has(notice.id))) {
      Staff.fail('所选通告已关联其他 Pocket OS 项目，请核对绑定', 409);
    }
  }

  function assertSyncFresh(entry, context) {
    if (entry.epoch !== stateEpoch(context.state) || entry.revision !== context.staff.revision ||
        !isDeepStrictEqual(entry.config, context.state.settings?.canbox) ||
        !isDeepStrictEqual(entry.topicVersion, topicVersion(context.topic))) {
      Staff.fail('项目、人员名单或 Plan B 连接已更新，请重新预览', 409);
    }
  }

  function topicVersion(topic) {
    return [topic._version, topic._syncEpoch, topic.updatedAt];
  }

  router.get('/', safe(async (req, res) => {
    const state = await lock(readState);
    res.json(snapshot(state, getStaff(state)));
  }));

  router.put('/people', safe(async (req, res) => {
    res.json(await update(req.body, (state, staff) => ({ personId: Staff.upsertPerson(staff, req.body, personId) })));
  }));

  router.put('/projects/:id', safe(async (req, res) => {
    res.json(await update(req.body, async (state, staff) => {
      await projectFor(staff, req.params.id);
      Staff.setAssignments(staff, req.params.id, req.body.date, req.body.assignments, req.body.newPeople, personId);
    }));
  }));

  router.post('/projects/:id/notices', safe(async (req, res) => {
    const { source, notices } = await lookup(req.params.id, req.body);
    res.json({ source, notices });
  }));

  router.post('/projects/:id/preview', safe(async (req, res) => {
    const { state, staff, topic, project, notices } = await lookup(req.params.id, req.body);
    const notice = notices.find(item => item.id === req.body.noticeId);
    if (!notice) Staff.fail('所选日期没有这条通告，请重新读取', 404);
    const token = makePreview(previews, { id: req.params.id, notice, config: state.settings.canbox,
      revision: staff.revision, epoch: stateEpoch(state), topicVersion: topicVersion(topic) });
    res.json({ token, date: notice.date, notice, ...Staff.buildPreview(staff, project, notice) });
  }));

  router.post('/projects/:id/apply', safe(async (req, res) => {
    const { token, action, mapping, password } = req.body || {};
    if (!['bind', 'import'].includes(action)) Staff.fail('请选择绑定或提取人员');
    const entry = previews.get(token);
    if (!entry || entry.id !== req.params.id || entry.expires <= Date.now()) Staff.fail('通告预览已失效，请重新读取', 409);
    const { notices } = await lookup(req.params.id, { ...req.body, date: entry.notice.date, password }, entry);
    const notice = notices.find(item => item.id === entry.notice.id);
    if (!isDeepStrictEqual(entry.notice, notice)) Staff.fail('Plan B 通告已更新，请重新预览', 409);
    const saved = await update(req.body, async (state, staff) => {
      if (previews.get(token) !== entry || entry.expires <= Date.now()) Staff.fail('通告预览已失效，请重新读取', 409);
      const topics = await readTopics();
      const project = await projectFor(staff, req.params.id, topics);
      assertSyncFresh(entry, { state, staff, topic: project.topic });
      checkNoticeClaims({ ...project, topics, staff }, notice.source, [notice]);
      const syncBinding = managedBinding(project.topic, notice.source, notice.id);
      if (syncBinding && (syncBinding.date !== notice.date || !Staff.confirmedNotice(notice))) {
        Staff.fail('已同步的通告有改期或状态变化，请在“同步 Plan B 通告”中核对', 409);
      }
      Staff.applyNotice(staff, req.params.id, notice, action, mapping, personId);
    });
    previews.delete(token);
    res.json(saved);
  }));

  router.delete('/projects/:id/bindings', safe(async (req, res) => {
    const { source, noticeId, date } = req.body || {};
    if (typeof source !== 'string' || typeof noticeId !== 'string' || !Schedule.validDate(date)) Staff.fail('通告绑定格式无效');
    res.json(await update(req.body, async (state, staff) => {
      const { topic, project } = await projectFor(staff, req.params.id);
      if (managedBinding(topic, source, noticeId)) {
        Staff.fail('该通告由项目同步管理，请在“同步 Plan B 通告”中调整绑定', 409);
      }
      const key = Staff.noticeKey({ source, noticeId, date });
      project.bindings = project.bindings.filter(item => Staff.noticeKey(item) !== key);
    }));
  }));

  router.post('/projects/:id/st-sync/notices', safe(async (req, res) => {
    const { from, to, password } = req.body || {};
    if (!Schedule.validDate(from) || !Schedule.validDate(to) || to < from || to > Schedule.addDays(from, 365)) {
      Staff.fail('请选择不超过 366 天的查询范围');
    }
    const context = await lock(() => projectContext(req.params.id));
    const config = context.state.settings?.canbox;
    if (!config?.url) return res.json({ connected: false, source: '', notices: [], selectedIds: [], recommendations: [] });
    assertRequestedSource(config, req.body?.source);
    const source = Staff.sourceString(config.url);
    const bindings = StSync.listBindings(context.topic, source);
    const boundById = new Map(bindings.map(binding => [binding.id, binding]));
    const ids = new Set(bindings.map(item => item.id));
    const { notices } = await canboxSelection(config, password, { from, to, ids, dates: bindings.map(item => item.date) });
    const claimed = noticeClaims(context, source);
    const available = [...notices.values()].map(notice => ({
      ...notice, match: ids.has(notice.id) ? 'bound' : noticeMatch(context.project, context.topic, notice),
      selectable: Staff.confirmedNotice(notice) && !claimed.has(notice.id),
      ...(boundById.get(notice.id)?.stepKey ? { stepKey: boundById.get(notice.id).stepKey } : {}),
      ...(claimed.has(notice.id) ? { unavailableReason: '已关联其他项目' } : {})
    }));
    for (const binding of bindings) {
      if (!notices.has(binding.id)) available.push({
        id: binding.id, source, date: binding.date || '', label: binding.label || binding.id,
        projectCode: '', startTime: '', endTime: '', location: '', status: 'missing',
        roles: {}, match: 'bound', selectable: false
      });
    }
    available.sort((a, b) => a.date.localeCompare(b.date) ||
      a.startTime.localeCompare(b.startTime) || a.label.localeCompare(b.label, 'zh-CN'));
    const known = new Map(context.project.bindings.filter(binding => binding.source === source)
      .map(binding => [binding.noticeId, { ...binding, id: binding.noticeId }]));
    for (const binding of bindings) {
      const previous = known.get(binding.id);
      known.set(binding.id, { ...binding, date: binding.date || previous?.date });
    }
    const result = recommendNotices({ topic: context.topic, source, notices: available, bindings: [...known.values()] });
    res.json({ connected: true, source, ...result, selectedIds: [...ids],
      shootTargets: StSync.shootTargets(context.topic, bindings),
      canClearCancelled: StSync.canClearBindings(context.topic, source) &&
        [...ids].every(id => notices.get(id)?.status === 'cancelled') });
  }));

  router.post('/projects/:id/st-sync/preview', safe(async (req, res) => {
    const clearing = req.body?.clearCancelled === true;
    const ids = readNoticeIds(req.body?.noticeIds, clearing);
    const stepTargets = readStepTargets(req.body?.stepTargets, ids);
    const context = await lock(() => projectContext(req.params.id));
    const config = syncConfig(context.state);
    assertRequestedSource(config, req.body?.source);
    const bindingSource = Staff.sourceString(config.url);
    if (clearing && !StSync.canClearBindings(context.topic, bindingSource)) {
      Staff.fail('项目没有可完整核对取消状态的 ST 通告绑定', 409);
    }
    const boundNotices = StSync.listBindings(context.topic, bindingSource);
    const verifyIds = clearing ? new Set(boundNotices.map(notice => notice.id)) : ids;
    const dates = boundNotices.map(notice => notice.date);
    const { source, notices, cancelled } = await selectedNotices(config, req.body?.password, verifyIds, clearing, dates);
    checkNoticeClaims(context, source, notices);
    const { topic: _topic, staff: _staff, ...preview } = StSync.buildPlan(context.topic, context.staff, source, notices,
      { stepTargets, cancelledIds: clearing ? verifyIds : undefined });
    const token = makePreview(syncPreviews, { id: req.params.id, config, notices, cancelled, clearing, stepTargets, verifyIds, dates,
      revision: context.staff.revision, epoch: stateEpoch(context.state), topicVersion: topicVersion(context.topic) });
    res.json({ ...preview, title: context.topic.title, token, notices, clearCancelled: clearing });
  }));

  router.post('/projects/:id/st-sync/apply', safe(async (req, res) => {
    const { token, password, mappings } = req.body || {};
    const entry = syncPreviews.get(token);
    if (!entry || entry.id !== req.params.id || entry.expires <= Date.now()) {
      Staff.fail('同步预览已失效，请重新预览', 409);
    }
    assertSyncFresh(entry, await lock(() => projectContext(req.params.id)));
    const { source, notices, cancelled } = await selectedNotices(entry.config, password, entry.verifyIds, entry.clearing, entry.dates || []);
    if (!isDeepStrictEqual(entry.notices, notices) || !isDeepStrictEqual(entry.cancelled, cancelled)) {
      Staff.fail('Plan B 通告已更新，请重新预览', 409);
    }
    const result = await lock(async () => {
      if (syncPreviews.get(token) !== entry || entry.expires <= Date.now()) {
        Staff.fail('同步预览已失效，请重新预览', 409);
      }
      const context = await projectContext(req.params.id);
      assertSyncFresh(entry, context);
      checkNoticeClaims(context, source, notices);
      const { topic, staff, datesChanged, staffChanged, bindingChanged, appearanceChanged } =
        StSync.buildPlan(context.topic, context.staff, source, notices, {
          mappings, freshId: personId, stepTargets: entry.stepTargets, cancelledIds: entry.clearing ? entry.verifyIds : undefined
        });
      const saved = await commitSync({ current: context.topic, topic, state: context.state, staff,
        datesChanged, staffChanged, bindingChanged });
      syncPreviews.delete(token);
      return { topic: saved.topic, staff: snapshot(saved.state || context.state, saved.staff),
        datesChanged, staffChanged, bindingChanged, appearanceChanged };
    });
    res.json(result);
  }));

  router.post('/projects/:id/st-sync/disconnect', safe(async (req, res) => {
    const { topicVersion: expectedVersion, topicEpoch: expectedEpoch = null } = req.body || {};
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0 ||
        (expectedEpoch !== null && typeof expectedEpoch !== 'string')) Staff.fail('项目版本格式无效');
    const result = await lock(async () => {
      const { state, staff, topic: current, project } = await projectContext(req.params.id);
      if ((current._version || 0) !== expectedVersion || (current._syncEpoch ?? null) !== expectedEpoch) {
        Staff.fail('项目已更新，请刷新后重新核对关联', 409);
      }
      const managed = current.canboxImport;
      if (!Array.isArray(managed?.syncNotices)) {
        return { topic: current, staff: snapshot(state, staff), datesChanged: false, staffChanged: false, bindingChanged: false };
      }
      const ids = new Set(managed.syncNotices.map(notice => notice.id));
      const bindings = project.bindings.filter(item => item.source !== managed.sourceUrl || !ids.has(item.noticeId));
      const staffChanged = bindings.length !== project.bindings.length;
      if (staffChanged) staff.projects[current.id] = { ...project, bindings };
      const { canboxImport: _binding, ...topic } = current;
      const saved = await commitSync({ current, topic, state, staff, datesChanged: false, staffChanged, bindingChanged: true });
      return { topic: saved.topic, staff: snapshot(saved.state || state, saved.staff),
        datesChanged: false, staffChanged, bindingChanged: true };
    });
    res.json(result);
  }));

  return router;
};
