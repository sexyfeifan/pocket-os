'use strict';

const express = require('express');
const http = require('node:http');
const https = require('node:https');
const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const Schedule = require('./schedule');
const Staff = require('./staff-model');

const PREVIEW_EXPIRY = 10 * 60 * 1000;
const MAX_PREVIEWS = 256;
const MAX_UPSTREAM_BYTES = 2 * 1024 * 1024;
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
    const request = client.get(target, { headers, rejectUnauthorized: !config.allowSelfSigned, signal: AbortSignal.timeout(timeout) }, response => {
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

async function canboxDate(config, date, password) {
  const source = Staff.sourceString(config?.url);
  const target = new URL(source + '/api/schedules');
  target.searchParams.set('startDate', date);
  target.searchParams.set('endDate', date);
  const payload = await canboxJson(config, target, password);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
      Object.entries(payload).some(([day, notices]) => !Schedule.validDate(day) || !Array.isArray(notices))) {
    Staff.fail('通告系统响应格式无效', 502);
  }
  const items = payload[date] || [];
  if (items.length > 500) Staff.fail('通告系统返回的日程过多', 502);
  const extraRoles = { keys: new Map(), unavailable: new Set() };
  if (items.some(hasGeneratedRoles)) {
    const settings = await canboxJson(config, new URL(source + '/api/settings'), password, 3000).catch(() => null);
    for (const { key, label } of Staff.roles.filter(role => ['editing', 'color'].includes(role.key))) {
      if (!Array.isArray(settings?.roleCategories)) extraRoles.unavailable.add(key);
      else {
        const matches = new Set(settings.roleCategories.filter(role => role?.label === label && isGeneratedRole(role.key)).map(role => role.key));
        if (matches.size === 1) extraRoles.keys.set(key, matches.values().next().value);
        if (matches.size > 1) extraRoles.unavailable.add(key);
      }
    }
  }
  return { source, items, extraRoles };
}

function legacyMatch(topic, source, id) {
  const legacy = topic.canboxImport;
  return legacy?.sourceUrl === source && Array.isArray(legacy.sourceRefs) && legacy.sourceRefs.includes('notice:' + id);
}

function boundMatch(project, notice) {
  return project.bindings.some(item => item.source === notice.source && item.date === notice.date && item.noticeId === notice.id);
}

function noticeMatch(project, topic, notice) {
  if (boundMatch(project, notice) || legacyMatch(topic, notice.source, notice.id)) return 'bound';
  const code = String(topic.projectCode || topic.canboxImport?.advertiserNo || '').trim();
  return code && code.toLowerCase() === notice.projectCode.toLowerCase() ? 'project-code' : 'other';
}

module.exports = function createStaff({ readState, writeState, readTopics, lock }) {
  const router = express.Router();
  const previews = new Map();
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

  async function lookup(id, input) {
    const { date, password } = input || {};
    if (!Schedule.validDate(date)) Staff.fail('请选择有效日期');
    const { state, staff, topic, project } = await lock(async () => {
      const state = await readState();
      const staff = getStaff(state);
      const { topic, project } = await projectFor(staff, id);
      return { state, staff, topic, project };
    });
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
    return { state, staff, project, source, notices: available };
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
    const { state, staff, project, notices } = await lookup(req.params.id, req.body);
    const notice = notices.find(item => item.id === req.body.noticeId);
    if (!notice) Staff.fail('所选日期没有这条通告，请重新读取', 404);
    const now = Date.now();
    for (const [token, entry] of previews) if (entry.expires <= now) previews.delete(token);
    if (previews.size >= MAX_PREVIEWS) previews.delete(previews.keys().next().value);
    const token = randomUUID();
    previews.set(token, { id: req.params.id, notice, revision: staff.revision, epoch: stateEpoch(state), expires: now + PREVIEW_EXPIRY });
    res.json({ token, date: notice.date, notice, ...Staff.buildPreview(staff, project, notice) });
  }));

  router.post('/projects/:id/apply', safe(async (req, res) => {
    const { token, action, mapping } = req.body || {};
    if (!['bind', 'import'].includes(action)) Staff.fail('请选择绑定或提取人员');
    const entry = previews.get(token);
    if (!entry || entry.id !== req.params.id || entry.expires <= Date.now()) Staff.fail('通告预览已失效，请重新读取', 409);
    res.json(await update(req.body, async (state, staff) => {
      if (entry.revision !== staff.revision || entry.epoch !== stateEpoch(state) ||
          entry.notice.source !== Staff.sourceString(state.settings?.canbox?.url)) {
        Staff.fail('名单或通告连接已更新，请重新预览', 409);
      }
      const topics = await readTopics();
      await projectFor(staff, req.params.id, topics);
      if (topics.some(topic => topic.id !== req.params.id && (legacyMatch(topic, entry.notice.source, entry.notice.id) ||
          boundMatch(Staff.own(staff.projects, topic.id) || Staff.emptyProject(), entry.notice)))) {
        Staff.fail('此通告已关联另一个项目，请核对后再绑定', 409);
      }
      Staff.applyNotice(staff, req.params.id, entry.notice, action, mapping, personId);
    }));
    previews.delete(token);
  }));

  router.delete('/projects/:id/bindings', safe(async (req, res) => {
    const { source, noticeId, date } = req.body || {};
    if (typeof source !== 'string' || typeof noticeId !== 'string' || !Schedule.validDate(date)) Staff.fail('通告绑定格式无效');
    res.json(await update(req.body, async (state, staff) => {
      const { project } = await projectFor(staff, req.params.id);
      const key = Staff.noticeKey({ source, noticeId, date });
      project.bindings = project.bindings.filter(item => Staff.noticeKey(item) !== key);
    }));
  }));

  return router;
};
