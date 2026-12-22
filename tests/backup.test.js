'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { randomUUID } = require('node:crypto');
const { BackupStore, topicsForRestore, readTopicDirectory } = require('../backup-store');
const { settingsForRestore } = require('../backup-store');
const feishuFixture = require('./import-fixture');

const postState = (name, snapshot = 0) => ({ lastModified: '2026-05-06T00:00:00.000Z', settings: { theme: name }, settingsVersion: snapshot });
const topic = id => ({ id, title: id, productionSteps: [] });
const replace = (store, topics, state) => store.replace(() => ({ topics, state }));

test('延期项目可随备份恢复，损坏的延期字段会被拒绝', async t => {
  const { store } = await testStore(t);
  const projectDeferred = { at: '2026-12-07T00:00:00.000Z', reason: '' };
  const archived = topicsForRestore({ topics: [{ ...topic('deferred'), projectDeferred }] });
  await replace(store, archived, postState('restored'));
  assert.deepEqual((await readTopicDirectory(store.topics))[0].projectDeferred, projectDeferred);
  for (const invalid of [null, { ...projectDeferred, at: 'next month' }, { ...projectDeferred, reason: 1 }]) {
    assert.throws(() => topicsForRestore({ topics: [{ ...topic('bad'), projectDeferred: invalid }] }), { status: 400 });
  }
});

async function testStore(t, write = null) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pocket-backup-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const atomic = async (file, value) => {
    const temporary = file + '.tmp';
    await fs.writeFile(temporary, JSON.stringify(value));
    await fs.rename(temporary, file);
  };
  const store = new BackupStore(dir, write ? (file, value) => write(file, value, atomic) : atomic);
  await store.initialize();
  return { dir, store, atomic };
}

test('恢复保留一份完整的恢复前快照，下一次替换上一份快照', async t => {
  const { dir, store } = await testStore(t);
  assert.equal(await store.previous(), null);
  await replace(store, [topic('first')], postState('old'));
  await replace(store, [topic('second')], postState('new', 1));
  const previous = await store.previous();
  assert.deepEqual(previous.topics, [topic('first')]);
  assert.deepEqual(previous.state, postState('old'));
  assert.deepEqual(await readTopicDirectory(store.topics), [topic('second')]);
  assert.equal((await fs.readdir(dir)).filter(name => name.startsWith('.restore-') && !name.endsWith('.json')).length, 1);
});

test('恢复在更新设置后被中断时，重启回到原先的话题与设置并保留上次快照', async t => {
  const { store, atomic } = await testStore(t);
  const earlier = postState('earlier'), current = postState('current', 1), pending = postState('pending', 2);
  await replace(store, [topic('earlier')], earlier);
  await replace(store, [topic('current')], current);
  const id = randomUUID(), dirs = store.workspace(id);
  await fs.mkdir(dirs.staged, { recursive: true });
  await atomic(path.join(dirs.staged, 'pending.json'), topic('pending'));
  await atomic(dirs.previousState, current);
  await atomic(store.journal, { id, hadState: true });
  await fs.rename(store.topics, dirs.previous);
  await fs.rename(dirs.staged, store.topics);
  await atomic(store.state, pending);

  await new BackupStore(store.dataDir, atomic).initialize();
  assert.deepEqual(await store.currentState(), current);
  assert.deepEqual(await readTopicDirectory(store.topics), [topic('current')]);
  assert.deepEqual((await store.previous()).topics, [topic('earlier')]);
  await assert.rejects(fs.stat(store.journal), { code: 'ENOENT' });
  await assert.rejects(fs.stat(dirs.root), { code: 'ENOENT' });
});

test('持久化提交点失败会回滚选题和设置，旧快照仍可用', async t => {
  let fail = false;
  const { store } = await testStore(t, (file, value, write) => {
    if (fail && path.basename(file) === '.restore-last.json') throw new Error('symbolic commit failure');
    return write(file, value);
  });
  const old = postState('old');
  await replace(store, [topic('old')], old);
  fail = true;
  await assert.rejects(replace(store, [topic('new')], postState('new')), /symbolic commit failure/);
  assert.deepEqual(await store.currentState(), old);
  assert.deepEqual(await readTopicDirectory(store.topics), [topic('old')]);
  assert.deepEqual((await store.previous()).topics, []);
});

test('现有设置损坏也可以恢复，提交后的快照保留原始字节', async t => {
  const { store } = await testStore(t);
  await replace(store, [topic('old')], postState('old'));
  const damaged = Buffer.from([0x7b, 0xff, 0x0a]);
  await fs.writeFile(store.state, damaged);
  await assert.rejects(store.currentState(), /应用设置读取失败/);

  const result = await store.replace(previous => {
    assert.equal(previous, null);
    return { topics: [topic('new')], state: postState('new') };
  });
  assert.equal(result.previousSettingsDamaged, true);
  assert.deepEqual(await store.currentState(), postState('new'));
  const archived = await store.previous();
  assert.equal(archived.settingsUnavailable, true);
  assert.equal(archived.state, null);
  assert.deepEqual(archived.topics, [topic('old')]);
  const { id } = JSON.parse(await fs.readFile(store.lastSnapshot, 'utf8'));
  assert.deepEqual(await fs.readFile(store.workspace(id).previousState), damaged);
});

test('恢复在提交点失败时，回滚逐字节恢复损坏设置与原项目', async t => {
  let fail = false;
  const { store } = await testStore(t, (file, value, write) => {
    if (fail && file.endsWith('.restore-last.json')) throw new Error('simulated snapshot commit failure');
    return write(file, value);
  });
  const damaged = Buffer.from([0x00, 0xff, 0x0a]);
  await replace(store, [topic('old')], postState('old'));
  await fs.writeFile(store.state, damaged);
  fail = true;
  await assert.rejects(replace(store, [topic('new')], postState('new')), /simulated snapshot commit failure/);
  assert.deepEqual(await fs.readFile(store.state), damaged);
  assert.deepEqual(await readTopicDirectory(store.topics), [topic('old')]);
  await assert.rejects(fs.stat(store.journal), { code: 'ENOENT' });
});

test('验证兼容旧备份的简单项目，并保留飞书、日历备注与历史', () => {
  const { source, nodes } = feishuFixture();
  const record = { id: 'sample', title: '样例', publishDate: '2026-02-04', preparationTasks: ['选素材'],
    productionSteps: [{ key: 'publish', name: '发布', startDate: '2026-02-03', endDate: '2026-02-03' }],
    notes: { '2026-02-03': '早上发出' }, feishuBinding: { source, nodeStates: nodes },
    scheduleHistory: [{ id: 'history1', before: [], after: [], changes: [] }],
    integrationHistory: [{ id: 'history2', changes: [] }], integrationReceipts: [{ draftId: 'sample_draft' }] };
  const [normalized] = topicsForRestore({ topics: [record] });
  assert.equal(normalized.publishDate, '2026-02-03');
  assert.deepEqual(normalized.preparationTasks, [{ text: '选素材', done: false }]);
  for (const key of ['notes', 'feishuBinding', 'scheduleHistory', 'integrationHistory', 'integrationReceipts']) {
    assert.deepEqual(normalized[key], record[key]);
  }
  assert.throws(() => topicsForRestore({ topics: [{ ...record, notes: { '2026-02-30': 'broken' } }] }), /日期备注格式无效/);
  assert.throws(() => topicsForRestore({ topics: [topic('Sample'), topic('sample')] }), /ID 无效或重复/);
});

test('服务器已提交但读回失败时，页面明确区分并保留原项目', async () => {
  const html = await fs.readFile(path.resolve(__dirname, '../index.html'), 'utf8');
  const script = html.slice(html.indexOf('  let backupRestoreInProgress'), html.indexOf('  // ── CRUD ──'));
  const calls = [], notices = [];
  const dialog = { open: false, showModal() { this.open = true; }, close() { this.open = false; } };
  const ctx = vm.createContext({
    document: { activeElement: null }, workflowDialog: () => dialog, flushSave: async () => {},
    confirm: () => true, alert: message => notices.push(message), clearTimeout: () => {}, saveTimer: null,
    _dirtyTopics: new Set(), _savingTopics: new Set(), _settingsDirty: false,
    _topicConflicts: new Map(), _deletingTopics: new Set(), _topicCommits: 0,
    appState: { topics: [topic('local')] }, logAction: () => {},
    fetch: async (endpoint, options) => {
      calls.push([endpoint, options?.method || 'GET']);
      assert.equal(dialog.open, true);
      if (options?.method === 'POST') return { ok: true, json: async () => ({ success: true, topicCount: 1 }) };
      return { ok: false, status: 500 };
    }
  });
  vm.runInContext(script, ctx);
  await ctx.importData({ target: { files: [{ name: 'test.json', text: async () => JSON.stringify({ topics: [topic('remote')] }) }] } });
  assert.deepEqual(calls, [['/api/data', 'POST'], ['/api/data', 'GET']]);
  assert.deepEqual(ctx.appState.topics, [topic('local')]);
  assert.match(notices[0], /服务器已恢复备份.*刷新页面/);
  assert.equal(dialog.open, false);
});

test('恢复拒绝类型错误的节点标记和非布尔的自签名选项', () => {
  for (const bad of [{ cleared: 'false' }, { skipped: 'no' }, { done: 'yes' }, { duration: 'abc' }]) {
    assert.throws(() => topicsForRestore({ topics: [{ ...topic('bad'),
      productionSteps: [{ key: 'shoot', name: '拍摄', ...bad }] }] }), { status: 400 });
  }
  assert.throws(() => settingsForRestore({ canbox: { url: 'https://st.example.test', allowSelfSigned: 'false' } }), { status: 400 });
  assert.equal(settingsForRestore({ canbox: { url: 'https://st.example.test', allowSelfSigned: true } }).canbox.allowSelfSigned, true);
});

test('损坏的快照指针不会阻止恢复或启动', async t => {
  const { store } = await testStore(t);
  await fs.writeFile(store.lastSnapshot, JSON.stringify({ id: 'short-id' }));
  await replace(store, [topic('first')], postState('first'));
  assert.deepEqual(await readTopicDirectory(store.topics), [topic('first')]);
  assert.deepEqual((await store.previous()).topics, []);
  await fs.writeFile(store.lastSnapshot, JSON.stringify({ id: 'short-id' }));
  assert.equal(await store.previous(), null);
  await fs.writeFile(store.lastSnapshot, '{not json');
  assert.equal(await store.previous(), null);
  await new BackupStore(store.dataDir, store.atomicWrite).initialize();
  assert.deepEqual(await readTopicDirectory(store.topics), [topic('first')]);
});
