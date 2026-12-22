'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const Schedule = require('./schedule');
const Workflow = require('./workflow');
const ImportModel = require('./import-model');
const NodeOrder = require('./node-order');
const Staff = require('./staff-model');
const FeishuGanttProject = require('./feishu-gantt-project');

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]+$/.test(value);
const restoreId = value => typeof value === 'string' && /^[0-9a-f-]{36}$/.test(value);
const safeColor = value => typeof value === 'string' &&
  /^(?:#[0-9a-f]{3,8}|[a-z]{1,30}|(?:rgb|rgba|hsl|hsla)\([\d.,% +\-]+\))$/i.test(value);

function invalid(label, message) {
  const error = new Error(label + '：' + message);
  error.status = 400;
  throw error;
}

function array(value, label) {
  if (value == null) return [];
  if (!Array.isArray(value)) invalid(label, '应为数组');
  return value;
}

function record(value, label) {
  if (!isRecord(value)) invalid(label, '应为对象');
  return value;
}

function dates(value, label) {
  const ranges = array(value, label).map((range, index) => {
    record(range, label + '第 ' + (index + 1) + ' 段');
    if (!Schedule.validDate(range.start) || !Schedule.validDate(range.end) || range.end < range.start) {
      invalid(label, '日期段无效');
    }
    return { ...range };
  }).sort((a, b) => a.start.localeCompare(b.start));
  if (ranges.some((range, i) => i > 0 && range.start <= ranges[i - 1].end)) invalid(label, '日期段重叠');
  return ranges;
}

function checkDate(value, label) {
  if (value != null && value !== '' && !Schedule.validDate(value)) invalid(label, '日期应为 YYYY-MM-DD');
}

function steps(value, label, historical = false) {
  const keys = new Set();
  return array(value, label).map((step, index) => {
    const name = label + '第 ' + (index + 1) + ' 项';
    record(step, name);
    if (!validId(step.key) || keys.has(step.key)) invalid(name, '节点标识无效或重复');
    keys.add(step.key);
    if (step.name != null && typeof step.name !== 'string') invalid(name, '节点名称应为文字');
    if (step.color != null && step.color !== '' && !safeColor(step.color)) invalid(name, '节点颜色无效');
    for (const flag of ['cleared', 'skipped', 'done']) {
      if (step[flag] !== undefined && typeof step[flag] !== 'boolean') invalid(name, '节点状态标记无效');
    }
    if (step.duration !== undefined && (typeof step.duration !== 'number' || !Number.isFinite(step.duration))) {
      invalid(name, '节点时长无效');
    }
    const normalized = { ...step, name: step.name || step.key, color: step.color || '#B37D56' };
    if (historical) {
      normalized.ranges = dates(step.ranges, name);
      return normalized;
    }
    checkDate(step.startDate, name + '开始日期');
    checkDate(step.endDate, name + '结束日期');
    if (step.startDate && step.endDate && step.endDate < step.startDate) invalid(name, '结束日期早于开始日期');
    if (step.key === 'publish' && step.startDate && step.endDate && step.startDate !== step.endDate) {
      invalid(name, '发布节点只能选择一天');
    }
    if (step.segments != null) {
      normalized.segments = dates(step.segments, name);
      if (step.key === 'publish' && (normalized.segments.length > 1 ||
          normalized.segments.some(segment => segment.start !== segment.end))) invalid(name, '发布节点只能选择一天');
    }
    if (step.exception != null) record(step.exception, name + '异常状态');
    return normalized;
  });
}

function binding(value, label) {
  record(value, label);
  const source = record(value.source, label + '来源');
  for (const key of ['projectKey', 'workItemType', 'workItemId', 'templateId']) {
    if (!validId(source[key])) invalid(label, '来源项目、空间或模板标识无效');
  }
  if (!['project.feishu.cn', 'meegle.com'].includes(source.host)) invalid(label, '来源站点无效');
  for (const node of array(value.nodeStates, label + '节点')) {
    record(node, label + '节点');
    if (!Array.isArray(node.ranges)) invalid(label, '来源节点缺少日期段');
    dates(node.ranges, label + '节点');
  }
}

function topicsForRestore(payload) {
  record(payload, '备份');
  if (!Array.isArray(payload.topics)) invalid('备份', '缺少选题数组');
  const seenIds = new Set(), seenSources = new Set(), seenGanttRecords = new Set();
  return payload.topics.map((item, index) => {
    let label = '第 ' + (index + 1) + ' 个选题';
    record(item, label);
    if (!validId(item.id) || item.id.length > 220 || seenIds.has(item.id.toLowerCase())) invalid(label, '选题 ID 无效或重复');
    seenIds.add(item.id.toLowerCase());
    label = typeof item.title === 'string' && item.title.trim()
      ? `项目「${item.title.trim().slice(0, 100)}」（${item.id}）` : `选题 ${item.id}`;
    if (item.title != null && typeof item.title !== 'string') invalid(label, '项目名称应为文字');
    const topic = { ...item, title: item.title?.trim() || '未命名选题' };
    if (item.projectDeferred !== undefined) {
      if (!Workflow.projectDeferredValid(item.projectDeferred)) invalid(label, '延期状态无效');
      topic.projectDeferred = { at: item.projectDeferred.at, reason: item.projectDeferred.reason };
    }
    topic.productionSteps = steps(item.productionSteps, label + '制作节点');
    const order = NodeOrder.checkedSteps(null, topic.productionSteps);
    if (order.error) invalid(label + '制作节点', order.message);
    topic.preparationTasks = array(item.preparationTasks, label + '准备事项').map(task => {
      if (typeof task === 'string') return { text: task, done: false };
      record(task, label + '准备事项');
      if (task.text != null && typeof task.text !== 'string') invalid(label, '准备事项应为文字');
      return task;
    });
    for (const key of ['platforms', 'cooperationPlatforms', 'formats']) {
      if (item[key] === undefined) continue;
      topic[key] = array(item[key], label + ' ' + key);
      if (topic[key].some(entry => typeof entry !== 'string')) invalid(label, key + '应为文字列表');
    }
    if (item.notes != null) {
      topic.notes = record(item.notes, label + '日期备注');
      for (const [date, note] of Object.entries(topic.notes)) {
        if (!Schedule.validDate(date) || typeof note !== 'string') invalid(label, '日期备注格式无效');
      }
    }
    checkDate(item.publishDate, label + '发布日期');
    const publish = topic.productionSteps.find(step => step.key === 'publish');
    if (publish) topic.publishDate = Schedule.ranges(publish)[0]?.start || '';
    if (item.canboxImport != null) {
      const canbox = record(item.canboxImport, label + 'Canbox 通告');
      const segments = canbox.shootSegments ?? canbox.segments;
      if (segments != null) dates(segments, label + '通告日期段');
      for (const date of array(canbox.dates, label + '通告日期')) checkDate(date, label + '通告日期');
    }
    if (item.feishuBinding != null) {
      binding(item.feishuBinding, label + '飞书绑定');
      const sourceKey = ImportModel.sourceKey(item.feishuBinding.source);
      if (seenSources.has(sourceKey)) invalid(label, '同一飞书项目存在多个绑定');
      seenSources.add(sourceKey);
    }
    if (item.privateProject !== undefined && typeof item.privateProject !== 'boolean') invalid(label, '工作台可见范围无效');
    if (item.feishuGantt !== undefined) {
      if (!FeishuGanttProject.metadataValid(item.feishuGantt)) invalid(label, '飞书甘特图绑定无效');
      const { source, recordId } = item.feishuGantt;
      const key = JSON.stringify([...Object.values(FeishuGanttProject.identity(source)), recordId]);
      if (seenGanttRecords.has(key)) invalid(label, '同一飞书甘特图记录存在多个绑定');
      seenGanttRecords.add(key);
      topic.privateProject = FeishuGanttProject.isPrivate(item);
    }
    if (item.scheduleHistory != null) topic.scheduleHistory = array(item.scheduleHistory, label + '排期历史').map(change => {
      record(change, label + '排期历史');
      if (!validId(change.id)) invalid(label, '历史记录 ID 无效');
      const before = steps(change.before, label + '历史节点', true), after = steps(change.after, label + '历史节点', true);
      const changes = array(change.changes, label + '历史变更').map(row => {
        record(row, label + '历史变更');
        if (!validId(row.key)) invalid(label, '历史节点标识无效');
        return { ...row, before: dates(row.before, label + '历史日期'), after: dates(row.after, label + '历史日期') };
      });
      return { ...change, before, after, changes };
    });
    if (item.orderHistory != null) topic.orderHistory = array(item.orderHistory, label + '顺序历史').map(change => {
      record(change, label + '顺序历史');
      if (!validId(change.id)) invalid(label, '顺序历史 ID 无效');
      for (const order of [change.before, change.after]) {
        if (!Array.isArray(order) || !order.every(validId) || new Set(order).size !== order.length) invalid(label, '顺序历史节点无效或重复');
      }
      return change;
    });
    for (const entry of array(item.integrationHistory, label + '飞书历史')) {
      record(entry, label + '飞书历史');
      for (const change of array(entry.changes, label + '飞书历史变更')) record(change, label + '飞书历史变更');
      if (entry.before?.productionSteps != null) steps(entry.before.productionSteps, label + '飞书历史节点');
    }
    for (const receipt of array(item.integrationReceipts, label + '导入回执')) record(receipt, label + '导入回执');
    return topic;
  });
}

function settingsForRestore(value) {
  const settings = { ...record(value ?? {}, '备份设置') };
  if (settings.stepDefs != null) settings.stepDefs = steps(settings.stepDefs, '标准制作流程');
  if (settings.projectTemplates != null) {
    settings.projectTemplates = array(settings.projectTemplates, '项目模板').map(template => {
      record(template, '项目模板');
      if (!validId(template.id) || typeof template.name !== 'string') invalid('项目模板', '标识或名称无效');
      const tasks = array(template.tasks, '项目模板准备事项');
      if (tasks.some(task => typeof task !== 'string')) invalid('项目模板准备事项', '应为文字列表');
      return { ...template, steps: steps(template.steps, '项目模板节点'), tasks };
    });
  }
  if (settings.canbox != null) record(settings.canbox, 'Canbox 设置');
  if (settings.canbox != null && settings.canbox.allowSelfSigned !== undefined &&
      typeof settings.canbox.allowSelfSigned !== 'boolean') {
    invalid('Canbox 设置', '自签名证书选项无效');
  }
  if (Object.hasOwn(settings, 'staff')) settings.staff = Staff.normalize(settings.staff);
  return settings;
}

function parseRecord(json) {
  const data = JSON.parse(json);
  if (!isRecord(data)) throw new Error('应为 JSON 对象');
  return data;
}

async function readJson(file, label, optional = false) {
  try {
    return parseRecord(await fs.readFile(file, 'utf-8'));
  } catch (error) {
    if (optional && error.code === 'ENOENT') return null;
    throw new Error(label + '读取失败（' + path.basename(file) + '）', { cause: error });
  }
}

async function readStateFile(file) {
  let bytes;
  try { bytes = await fs.readFile(file); }
  catch (error) {
    if (error.code === 'ENOENT') return { bytes: null, state: null };
    throw new Error('应用设置读取失败（' + path.basename(file) + '）', { cause: error });
  }
  let state = null;
  try { state = parseRecord(bytes.toString('utf8')); } catch {}
  return { bytes, state };
}

async function readTopicDirectory(directory) {
  let files;
  try { files = await fs.readdir(directory); } catch (error) {
    throw new Error('选题目录读取失败', { cause: error });
  }
  const topics = [];
  for (const file of files.filter(name => name.endsWith('.json')).sort()) {
    const topic = await readJson(path.join(directory, file), '选题文件');
    if (!validId(topic.id) || file !== topic.id + '.json') {
      throw new Error('选题文件与 ID 不一致（' + file + '）');
    }
    topics.push(topic);
  }
  return topics;
}

async function exists(file) {
  try { await fs.stat(file); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

class BackupStore {
  constructor(dataDir, atomicWrite) {
    this.dataDir = dataDir;
    this.topics = path.join(dataDir, 'topics');
    this.state = path.join(dataDir, 'app_state.json');
    this.journal = path.join(dataDir, '.restore-journal.json');
    this.lastSnapshot = path.join(dataDir, '.restore-last.json');
    this.atomicWrite = atomicWrite;
  }

  workspace(id) {
    if (!restoreId(id)) throw new Error('恢复事务标识无效');
    const root = path.join(this.dataDir, '.restore-' + id);
    return { root, staged: path.join(root, 'next-topics'), previous: path.join(root, 'previous-topics'),
      previousState: path.join(root, 'previous-app-state.json'), discarded: path.join(root, 'discarded-topics') };
  }

  async currentState() {
    return readJson(this.state, '应用设置', true);
  }

  async readSnapshotMarker() {
    // A damaged pointer cannot name a workspace, so it counts as no earlier snapshot.
    let marker = null;
    try { marker = await readJson(this.lastSnapshot, '恢复快照记录', true); } catch { marker = null; }
    return marker && restoreId(marker.id) && typeof marker.createdAt === 'string' ? marker : null;
  }

  async recover() {
    const pending = await readJson(this.journal, '恢复记录', true);
    if (!pending) return;
    const dirs = this.workspace(pending.id);
    const committed = await this.readSnapshotMarker();
    if (committed?.id === pending.id) {
      await this.finishCommit(pending);
      return;
    }
    if (await exists(dirs.previous)) {
      // Restore settings before exchanging the directories so a second interruption is retryable.
      if (pending.hadState) {
        const rollback = path.join(dirs.root, 'rollback-app-state.tmp');
        await fs.writeFile(rollback, await fs.readFile(dirs.previousState), { mode: 0o600, flush: true });
        await fs.rename(rollback, this.state);
      } else {
        await fs.rm(this.state, { force: true });
      }
      if (await exists(this.topics)) await fs.rename(this.topics, dirs.discarded);
      await fs.rename(dirs.previous, this.topics);
    }
    await fs.unlink(this.journal);
    await fs.rm(dirs.root, { recursive: true, force: true });
  }

  async initialize() {
    await this.recover();
    if (!await exists(this.topics)) {
      const oldBackups = (await fs.readdir(this.dataDir)).filter(name => /^\.topics-backup-[0-9a-f-]{36}$/.test(name));
      if (oldBackups.length > 1) throw new Error('检测到多份旧版恢复暂存，请先核对并恢复正确的选题目录');
      if (oldBackups.length === 1) {
        await fs.rename(path.join(this.dataDir, oldBackups[0]), this.topics);
      } else {
        await fs.mkdir(this.topics, { recursive: true });
      }
    }
  }

  async replace(buildReplacement) {
    await this.recover();
    const { bytes, state } = await readStateFile(this.state);
    const { topics, state: nextState } = buildReplacement(state);
    const id = randomUUID(), dirs = this.workspace(id);
    const previousSnapshot = await this.readSnapshotMarker();
    const journal = { id, previousId: previousSnapshot?.id, hadState: bytes !== null };
    await fs.mkdir(dirs.root, { mode: 0o700 });
    try {
      await fs.mkdir(dirs.staged);
      for (const topic of topics) {
        await fs.writeFile(path.join(dirs.staged, topic.id + '.json'), JSON.stringify(topic, null, 2), { flag: 'wx', flush: true });
      }
      if (bytes !== null) await fs.writeFile(dirs.previousState, bytes, { mode: 0o600, flush: true });
      await this.atomicWrite(this.journal, journal);
      await fs.rename(this.topics, dirs.previous);
      await fs.rename(dirs.staged, this.topics);
      await this.atomicWrite(this.state, nextState);
      // The snapshot pointer is the commit point. Its target retains all pre-restore data.
      await this.atomicWrite(this.lastSnapshot, { id, createdAt: nextState.lastModified });
    } catch (error) {
      await this.recover();
      await fs.rm(dirs.root, { recursive: true, force: true });
      throw error;
    }
    try {
      await this.finishCommit(journal);
    } catch (error) {
      // Replacement is already committed. Startup can clear any stale journal.
      console.error('恢复已提交，清理暂存失败：', error.message);
    }
    return { state: nextState, previousSettingsDamaged: bytes !== null && state === null };
  }

  async finishCommit({ previousId, id }) {
    if (restoreId(previousId) && previousId !== id) {
      await fs.rm(this.workspace(previousId).root, { recursive: true, force: true })
        .catch(error => console.error('清理旧恢复暂存失败：', error.message));
    }
    await fs.unlink(this.journal);
  }

  async previous() {
    const marker = await this.readSnapshotMarker();
    if (!marker) return null;
    const dirs = this.workspace(marker.id);
    const [{ bytes, state }, topics] = await Promise.all([
      readStateFile(dirs.previousState),
      readTopicDirectory(dirs.previous)
    ]);
    return { state, topics, createdAt: marker.createdAt, settingsUnavailable: bytes !== null && state === null };
  }
}

module.exports = { BackupStore, topicsForRestore, settingsForRestore, readTopicDirectory };
