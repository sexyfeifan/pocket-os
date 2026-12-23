'use strict';

const express = require('express');
const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const Project = require('./feishu-gantt-project');

const initial = { enabled: false, initialized: false, scope: 'selected', selectedIds: [], excludedIds: [], seenIds: [] };
const dateNow = () => new Date().toISOString();
const errorWithStatus = (message, status = 400) => Object.assign(new Error(message), { status });
const fail = (message, status) => { throw errorWithStatus(message, status); };
const validInterval = value => Number.isSafeInteger(value) && value >= 1 && value <= 1440;

module.exports = function createFeishuGanttSync({ source, sourceInfo, readState, readTopics, lock, commit, intervalMinutes, eventConfigured }) {
  const router = express.Router();
  const defaultIntervalMinutes = validInterval(intervalMinutes) ? intervalMinutes : 10;
  const previews = new Map();
  let running = false;
  let eventTimer;
  let pollTimer = null;
  let nextPollAt = null;
  let queuedEvent = false;
  const deletedScenes = new Set();

  function config(state) {
    const saved = state.feishuGanttSync;
    const settings = Project.sameSource(saved?.source, sourceInfo) ? { ...initial, ...saved } : { ...initial };
    return { ...settings, intervalMinutes: validInterval(settings.intervalMinutes) ? settings.intervalMinutes : defaultIntervalMinutes };
  }

  function inScope(settings, id) {
    return settings.scope === 'all' ? !settings.excludedIds.includes(id) : settings.selectedIds.includes(id);
  }

  async function context() {
    const [state, topics] = await Promise.all([readState(), readTopics()]);
    const settings = config(state);
    const bindings = new Map(topics.filter(topic => Project.sameSource(topic.feishuGantt?.source, sourceInfo))
      .map(topic => [topic.feishuGantt.recordId, topic]));
    return { state, topics, settings, bindings };
  }

  function status({ settings, bindings }) {
    return { configured: source.configured, source: sourceInfo, eventConfigured, intervalMinutes: settings.intervalMinutes, running,
      enabled: settings.enabled && source.configured, initialized: settings.initialized, scope: settings.scope,
      lastResult: settings.lastResult || null, lastSuccess: settings.lastSuccess || null,
      nextPollAt: settings.enabled && source.configured ? nextPollAt : null,
      bindings: [...bindings].map(([recordId, topic]) => ({ recordId, topicId: topic.id, title: topic.title,
        inScope: inScope(settings, recordId) })) };
  }

  const revision = ({ state, settings }) => settings.revision + ':' + (state.settingsEpoch || '');
  const topicRevision = topic => [topic?._version || 0, topic?._syncEpoch || ''];
  const sourceProjects = snapshot => new Map(snapshot.projects.map(project => [project.recordId, project]));
  const ensureConfigured = () => { if (!source.configured) fail('请先在 Docker 环境配置飞书应用凭证', 503); };
  const serialize = fn => async (...args) => {
    if (running) fail('同步正在运行，请稍后再试', 409);
    running = true;
    try { await fn(...args); }
    finally {
      running = false;
      if (queuedEvent) scheduleEvents();
    }
  };

  function projectChoices(snapshot, body, current, savedPreview) {
    const { scope, choices } = body;
    if (!['all', 'selected'].includes(scope) || !Array.isArray(choices)) fail('请选择同步范围并确认项目对应关系');
    const byRecord = new Map(snapshot.projects.map(item => [item.recordId, item]));
    const topics = new Map(current.topics.map(topic => [topic.id, topic]));
    const requested = new Map();
    const targets = new Set();
    for (const choice of choices) {
      const { recordId, action, topicId } = choice || {};
      if (!byRecord.has(recordId) || requested.has(recordId) || !['create', 'bind', 'skip', 'keep'].includes(action)) {
        fail('项目选择无效，请重新预览');
      }
      const bound = current.bindings.get(recordId);
      if (bound && !['skip', 'keep'].includes(action)) fail('已有绑定只能调整同步范围', 409);
      if (!bound && action === 'keep') fail('项目的绑定已变化，请重新预览', 409);
      if (action === 'bind') {
        const target = topics.get(topicId);
        if (!target || target.feishuGantt || targets.has(topicId) ||
            !isDeepStrictEqual(topicRevision(target), savedPreview.targets.get(topicId))) {
          fail('所选 Pocket 项目已更新或被绑定，请重新预览', 409);
        }
        targets.add(topicId);
      }
      requested.set(recordId, { action, topicId });
    }
    const selectedIds = new Set(current.settings.selectedIds);
    const excludedIds = new Set(current.settings.excludedIds);
    for (const { recordId } of snapshot.projects) {
      const choice = requested.get(recordId);
      const bound = current.bindings.get(recordId);
      if (!choice && !bound) fail('请确认未绑定项目的处理方式');
      if (bound && !isDeepStrictEqual(topicRevision(bound), savedPreview.boundRevisions.get(recordId))) {
        fail('已有 Pocket 项目已更新，请重新预览', 409);
      }
      const included = choice ? choice.action !== 'skip' : inScope(current.settings, recordId);
      if (included) {
        selectedIds.add(recordId);
        excludedIds.delete(recordId);
      } else {
        selectedIds.delete(recordId);
        excludedIds.add(recordId);
      }
    }
    if (!snapshot.projects.some(item => selectedIds.has(item.recordId))) fail('请至少选择一个飞书项目');
    return { choices: requested, scope, selectedIds: [...selectedIds], excludedIds: [...excludedIds] };
  }

  async function removalEvidence(current, snapshot, explicitDeletes, scope = current.settings) {
    const present = new Set(snapshot.sceneRecordIds || snapshot.projects.flatMap(item => item.scenes.map(scene => scene.recordId)));
    const missing = new Set();
    for (const project of snapshot.projects) {
      if (!inScope(scope, project.recordId)) continue;
      const bound = current.bindings.get(project.recordId);
      for (const id of bound?.feishuGantt.sceneIds || []) if (!present.has(id)) missing.add(id);
    }
    const needsConfirmation = [...missing].filter(id => !explicitDeletes.has(id));
    const confirmed = needsConfirmation.length ? await source.confirmMissingScenes(needsConfirmation) : [];
    return new Set([...present, ...[...missing].filter(id => explicitDeletes.has(id)), ...confirmed]);
  }

  function plan(current, snapshot, trigger, removable, selection) {
    const settings = { ...current.settings, source: Project.identity(sourceInfo), ...selection, initialized: true };
    const choices = settings.choices;
    delete settings.choices;
    const changes = [];
    const incoming = new Set(snapshot.projects.map(item => item.recordId));
    const seen = new Set(current.settings.seenIds);
    const warningSet = new Set(snapshot.warnings || []);
    const result = { at: dateNow(), trigger, ok: true, created: 0, updated: 0, unchanged: 0,
      missing: [...current.bindings.keys()].filter(id => inScope(settings, id) && !incoming.has(id)).length,
      warnings: [] };
    const topics = new Map(current.topics.map(topic => [topic.id, topic]));
    for (const project of snapshot.projects) {
      const id = project.recordId;
      if (!inScope(settings, id)) continue;
      const choice = choices?.get(id);
      const existing = current.bindings.get(id) || (choice?.action === 'bind' ? topics.get(choice.topicId) : null);
      // Deleting a Pocket project does not recreate an already seen record on the next scan.
      if (!existing && !choice && seen.has(id)) { result.missing++; continue; }
      const next = Project.mergeProject(existing, project, snapshot.source, existing?.id || 'fg_' + randomUUID(), removable);
      const leftovers = Project.unmanagedShootSteps(next);
      if (leftovers.length) warningSet.add(`「${next.title}」有未被飞书场次表管理的手工拍摄节点：${leftovers.map(step => step.name).join('、')}。请在项目编辑页的节点「更多 → 删除节点」核对后删除，或标为不适用。`);
      if (!existing || !isDeepStrictEqual(existing, next)) {
        changes.push({ existing, next });
        if (existing) result.updated++;
        else result.created++;
      } else result.unchanged++;
      seen.add(id);
    }
    if (selection) snapshot.projects.forEach(item => seen.add(item.recordId));
    result.warnings = [...warningSet];
    return { state: { ...current.state, feishuGanttSync: { ...settings, seenIds: [...seen],
      revision: selection ? randomUUID() : settings.revision, lastResult: result, lastSuccess: result } }, changes };
  }

  async function recordFailure(before, trigger, error) {
    await lock(async () => {
      const current = await context();
      if (revision(current) !== revision(before)) return;
      const lastResult = { at: dateNow(), trigger, ok: false,
        error: error.status && error.status < 600 ? error.message : '飞书同步失败，请检查连接和工作台日志' };
      await commit({ ...current.state, feishuGanttSync: { ...current.settings, source: Project.identity(sourceInfo), lastResult } }, []);
    });
  }

  function assertCurrent(before, current) {
    if (revision(current) !== revision(before)) fail('同步范围或项目数据已恢复，请重新预览', 409);
  }

  const run = serialize(async (trigger, explicitDeletes = new Set()) => {
    const before = await lock(context);
    if (trigger !== 'manual' && (!before.settings.enabled || !source.configured)) return;
    ensureConfigured();
    if (!before.settings.initialized) fail('请先确认首次同步预览和对应关系', 409);
    try {
      const snapshot = await source.readSnapshot();
      const removable = await removalEvidence(before, snapshot, explicitDeletes);
      await lock(async () => {
        const current = await context();
        assertCurrent(before, current);
        const next = plan(current, snapshot, trigger, removable);
        await commit(next.state, next.changes);
      });
    } catch (error) {
      await recordFailure(before, trigger, error);
      throw error;
    }
  });

  function scheduleEvents() {
    if (eventTimer || running) return;
    eventTimer = setTimeout(() => {
      eventTimer = undefined;
      if (running) return;
      queuedEvent = false;
      const evidence = new Set(deletedScenes);
      deletedScenes.clear();
      run('event', evidence).catch(() => {});
    }, 700);
    eventTimer.unref?.();
  }

  function enqueueEvent({ tableId, deletedRecordIds }) {
    if (tableId === sourceInfo.sceneTableId) for (const id of deletedRecordIds) {
      if (deletedScenes.size < 3_000 && Project.recordId(id)) deletedScenes.add(id);
    }
    queuedEvent = true;
    scheduleEvents();
  }

  function schedulePoll(settings = {}) {
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = null;
    nextPollAt = null;
    if (!source.configured) return;
    const minutes = validInterval(settings.intervalMinutes) ? settings.intervalMinutes : defaultIntervalMinutes;
    nextPollAt = new Date(Date.now() + minutes * 60_000).toISOString();
    pollTimer = setTimeout(async () => {
      pollTimer = null;
      nextPollAt = null;
      if (!running) {
        try { await run('poll'); } catch { /* recorded by recordFailure */ }
      }
      let latest;
      try { latest = (await lock(context)).settings; } catch { latest = settings; }
      schedulePoll(latest);
    }, minutes * 60_000);
    pollTimer.unref?.();
  }

  function start() {
    if (!source.configured) return;
    lock(context).then(({ settings }) => schedulePoll(settings)).catch(() => {});
    run('poll').catch(() => {});
  }

  const route = handler => (req, res, next) => {
    if (req.accessRole !== 'editor') return res.status(403).json({ error: '需要工作台管理权限' });
    return Promise.resolve().then(() => handler(req, res)).catch(error => {
      if (!error.status) console.error('飞书甘特图同步:', error.message);
      res.status(error.status || 500).json({ error: error.status ? error.message : '飞书甘特图同步操作失败' });
    });
  };
  router.get('/status', route(async (req, res) => res.json(status(await lock(context)))));
  router.post('/connection', route(async (req, res) => { ensureConfigured(); res.json(await source.inspect()); }));
  router.post('/preview', route(async (req, res) => {
    ensureConfigured();
    const before = await lock(context);
    const snapshot = await source.readSnapshot();
    const current = await lock(context);
    assertCurrent(before, current);
    for (const [key, preview] of previews) if (preview.expires <= Date.now() || previews.size >= 12) previews.delete(key);
    const token = randomUUID();
    const targets = current.topics.filter(topic => !topic.feishuGantt);
    previews.set(token, { snapshot, revision: revision(current), expires: Date.now() + 10 * 60_000,
      targets: new Map(targets.map(topic => [topic.id, topicRevision(topic)])),
      boundRevisions: new Map([...current.bindings].map(([id, topic]) => [id, topicRevision(topic)])) });
    res.json({ token, warnings: snapshot.warnings || [], scope: current.settings.initialized ? current.settings.scope : 'selected',
      targets: targets.map(({ id, title, projectCode }) => ({ id, title, projectCode })),
      projects: snapshot.projects.map(project => {
        const boundTopicId = current.bindings.get(project.recordId)?.id;
        const matches = targets.filter(topic => topic.title?.trim() === project.title);
        return { ...project, boundTopicId, inScope: Boolean(boundTopicId && inScope(current.settings, project.recordId)),
          suggestedTopicId: matches.length === 1 ? matches[0].id : undefined };
      }) });
  }));
  router.post('/bindings', route(async (req, res) => {
    const apply = serialize(async () => {
      ensureConfigured();
      const preview = previews.get(req.body?.token);
      const before = await lock(context);
      if (!preview || preview.expires <= Date.now() || preview.revision !== revision(before)) fail('预览已过期，请重新读取', 409);
      const snapshot = await source.readSnapshot();
      if (!isDeepStrictEqual(sourceProjects(snapshot), sourceProjects(preview.snapshot)) ||
          !isDeepStrictEqual(snapshot.sceneRecordIds, preview.snapshot.sceneRecordIds)) fail('飞书数据已更新，请重新预览', 409);
      const removable = await removalEvidence(before, snapshot, new Set(), projectChoices(snapshot, req.body, before, preview));
      await lock(async () => {
        const current = await context();
        assertCurrent(before, current);
        const selection = projectChoices(snapshot, req.body, current, preview);
        const next = plan(current, snapshot, 'initial', removable, selection);
        await commit(next.state, next.changes);
        previews.delete(req.body.token);
      });
    });
    await apply();
    res.json(status(await lock(context)));
  }));
  router.post('/config', route(async (req, res) => {
    const body = req.body || {};
    const hasEnabled = typeof body.enabled === 'boolean';
    const hasInterval = body.intervalMinutes !== undefined;
    if (!hasEnabled && !hasInterval) fail('请选择启用或停用同步');
    if (hasInterval && !validInterval(body.intervalMinutes)) fail('断线补查间隔应为 1 到 1440 分钟的整数');
    await lock(async () => {
      const current = await context();
      if (hasEnabled && body.enabled) {
        ensureConfigured();
        if (!current.settings.initialized) fail('请先确认首次同步预览和对应关系', 409);
      }
      await commit({ ...current.state, feishuGanttSync: { ...current.settings,
        source: Project.identity(sourceInfo), revision: randomUUID(),
        ...(hasEnabled ? { enabled: body.enabled } : {}),
        ...(hasInterval ? { intervalMinutes: body.intervalMinutes } : {}) } }, []);
    });
    const after = await lock(context);
    schedulePoll(after.settings);
    res.json(status(after));
  }));
  router.post('/sync', route(async (req, res) => {
    await run('manual');
    res.json(status(await lock(context)));
  }));
  return { router, start, enqueueEvent };
};
