const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');

const password = 'fixture-editor-password';
const authorization = 'Basic ' + Buffer.from('editor:' + password).toString('base64');
let child;
let dataDir;
let baseUrl;

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function waitForServer() {
  for (let i = 0; i < 120; i++) {
    try {
      const res = await request('/api/system');
      if (res.ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('test server did not start');
}

function request(pathname, options = {}) {
  return fetch(baseUrl + pathname, { ...options, headers: { authorization, ...options.headers } });
}

async function json(pathname, options = {}) {
  const res = await request(pathname, options);
  const body = await res.json();
  return { res, body };
}

test.before(async () => {
  dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'pocket-os-test-'));
  const port = await freePort();
  baseUrl = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['server.js'], {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, PORT: String(port), POCKET_OS_DATA_DIR: dataDir,
      POCKET_OS_PASSWORD: password, POCKET_OS_VIEW_PASSWORD: '' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  await waitForServer();
});

test.after(async () => {
  if (child && !child.killed) child.kill('SIGTERM');
  await fsp.rm(dataDir, { recursive: true, force: true });
});

test(' v1.9.27 排序校验保护原始节点、兼容旧页面普通保存并完整恢复顺序', async () => {
  const id = 'order_edit';
  const path = '/api/topic/' + id;
  const write = (topic, modern = true) => json(path, { method:'POST', headers:{ 'Content-Type':'application/json',
    ...(modern ? { 'X-Pocket-Node-Order':'1' } : {}) }, body:JSON.stringify(topic) });
  const keys = topic => topic.productionSteps.map(step => step.key);
  let result = await write({ id, title:'示例', scheduleConfirmed:true, productionSteps:[
    { key:'script', name:'脚本', orderRole:'original', startDate:'2026-12-10', endDate:'2026-12-10' },
    { key:'custom_old', name:'历史节点', cleared:true },
    { key:'publish', name:'发布', orderRole:'original', startDate:'2026-12-15', endDate:'2026-12-15' }
  ] });
  assert.equal(result.res.status, 200);
  const topic = result.body.topic;
  topic.productionSteps[1].orderRole = 'custom';
  const [script, custom, publish] = topic.productionSteps;
  topic.productionSteps = [custom, script, publish];
  result = await write(topic);
  assert.equal(result.res.status, 200);
  const sorted = result.body.topic;
  assert.equal(sorted.scheduleConfirmed, true);
  assert.deepEqual(sorted.orderHistory.at(-1).before, ['script', 'custom_old', 'publish']);
  const previousClient = structuredClone(sorted);
  previousClient.title = '旧页面改名';
  for (const step of previousClient.productionSteps) delete step.orderRole;
  result = await write(previousClient, false);
  assert.equal(result.res.status, 200);
  const preserved = result.body.topic;
  assert.equal(preserved.title, '旧页面改名');
  assert.deepEqual(preserved.productionSteps.map(step => step.orderRole), ['custom','original','original']);
  const [first, second, third] = preserved.productionSteps;
  result = await write({ ...preserved, productionSteps:[second, first, third] }, false);
  assert.equal(result.res.status, 409);
  assert.equal(result.body.error, 'node-order-refresh');
  assert.deepEqual(keys(result.body.serverTopic), ['custom_old', 'script', 'publish']);
  for (const productionSteps of [[first, third, second], [first, third], [first, {...second, orderRole:'custom'}, third]]) {
    result = await write({ ...preserved, productionSteps });
    assert.equal(result.res.status, 409);
    assert.equal(result.body.error, 'node-order-invalid');
  }
  result = await write({ ...preserved, productionSteps:[first, second, { key:'custom_pending', name:'待排节点', cleared:true, orderRole:'custom' }, third] });
  assert.equal(result.res.status, 200);
  assert.equal(result.body.topic.scheduleConfirmed, true);
  const apiView = await json('/api/view/data');
  const publicTopic = apiView.body.topics.find(item => item.id === id);
  assert.deepEqual(keys(publicTopic), ['custom_old', 'script', 'custom_pending', 'publish']);
  assert(!publicTopic.orderHistory);
  assert(publicTopic.productionSteps.every(step => !step.orderRole));
  const { topicsForRestore } = require('../backup-store');
  const [restored] = topicsForRestore({ topics:[result.body.topic] });
  assert.deepEqual(keys(restored), keys(publicTopic));
  assert.deepEqual(restored.orderHistory, preserved.orderHistory);
});

test('完整恢复会删除备份中不存在的旧选题', async () => {
  const first = {
    settings: {},
    topics: [
      { id: 'keep', title: 'Keep', productionSteps: [] },
      { id: 'stale', title: 'Stale', productionSteps: [] }
    ]
  };
  assert.equal((await json('/api/data', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(first) })).res.status, 200);
  const beforeRestore = (await json('/api/data')).body.topics;
  assert.equal(typeof beforeRestore[0]._syncEpoch, 'string');
  assert.equal(beforeRestore[0]._syncEpoch, beforeRestore[1]._syncEpoch);

  const second = { settings: {}, topics: [{ id: 'keep', title: 'Keep updated', productionSteps: [] }] };
  assert.equal((await json('/api/data', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(second) })).res.status, 200);

  const latest = await json('/api/data');
  assert.deepEqual(latest.body.topics.map(topic => topic.id), ['keep']);
  const restored = latest.body.topics[0];
  assert.notEqual(restored._syncEpoch, beforeRestore[0]._syncEpoch);
  const staleEpoch = await json('/api/topic/keep', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({...restored, _syncEpoch: beforeRestore[0]._syncEpoch, title: 'not saved'})
  });
  assert.equal(staleEpoch.res.status, 409);
  assert.equal(staleEpoch.body.serverTopic.title, restored.title);
  const saved = await json('/api/topic/keep', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({...restored, title: 'kept'})
  });
  assert.equal(saved.res.status, 200);
  assert.equal(saved.body.topic._syncEpoch, restored._syncEpoch);
  assert.equal(saved.body.topic.title, 'kept');
});

test('两台设备同时导入同一通告时只保存一份，原项目可以保存已关联通告', async () => {
  const sourceUrl = 'https://canbox.example.invalid';
  const makeTopic = id => ({ id, title: id, productionSteps: [], canboxImport: {
    source: 'canbox', sourceUrl, sourceRefs: ['notice:concurrent']
  } });
  const write = topic => json('/api/topic/' + topic.id, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(topic) });
  const attempts = await Promise.all([write(makeTopic('canbox-one')), write(makeTopic('canbox-two'))]);
  assert.deepEqual(attempts.map(result => result.res.status).sort(), [200, 409]);
  const duplicate = attempts.find(result => result.res.status === 409).body;
  const saved = attempts.find(result => result.res.status === 200).body.topic;
  assert.equal(duplicate.error, 'canbox-already-bound');
  assert.equal(duplicate.serverTopic, null);
  assert(duplicate.message.includes(saved.title));
  const update = { ...saved, canboxImport: { ...saved.canboxImport, sourceRefs: [...saved.canboxImport.sourceRefs, 'notice:additional'] } };
  assert.equal((await write(update)).res.status, 200);
  assert.equal((await json('/api/data')).body.topics.filter(topic => topic.id.startsWith('canbox-')).length, 1);
});

test('全量导入拒绝目录穿越和重复 ID', async () => {
  const traversal = await json('/api/data', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ settings: {}, topics: [{ id: '../escaped', title: 'bad' }] })
  });
  assert.equal(traversal.res.status, 400);
  assert.equal(fs.existsSync(path.join(dataDir, 'escaped.json')), false);

  const duplicate = await json('/api/data', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ settings: {}, topics: [{ id: 'same' }, { id: 'same' }] })
  });
  assert.equal(duplicate.res.status, 400);
});

test('旧版本保存返回冲突且不会覆盖服务器数据', async () => {
  const created = await json('/api/topic/conflict_test', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'conflict_test', title: 'server copy', _version: 0, productionSteps: [] })
  });
  assert.equal(created.res.status, 200);
  assert.equal(created.body._version, 1);

  const stale = await json('/api/topic/conflict_test', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'conflict_test', title: 'stale overwrite', _version: 0, productionSteps: [] })
  });
  assert.equal(stale.res.status, 409);
  assert.equal(stale.body.serverTopic.title, 'server copy');

  const latest = await json('/api/data');
  assert.equal(latest.body.topics.find(topic => topic.id === 'conflict_test').title, 'server copy');
});

test('导出使用服务器数据，恢复前快照可下载，格式错误时保留现有数据', async () => {
  const before = (await json('/api/data')).body;
  const settings = { theme: 'beige-light', apiKey: 'fixture-only', canbox: { url: 'https://example.com', password: 'fixture-only' } };
  const restore = (topics, backupSettings = settings) => json('/api/data', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ topics, settings: backupSettings })
  });
  const invalid = await restore([{ id: 'invalid', productionSteps: [{ key: 'publish', startDate: '2026-02-30' }] }]);
  assert.equal(invalid.res.status, 400);
  const unchanged = (await json('/api/data')).body;
  assert.equal(unchanged.settingsEpoch, before.settingsEpoch);
  assert.deepEqual(unchanged.topics, before.topics);

  const restored = await restore([{ id: 'backup_sample', title: 'Server version', productionSteps: [] }]);
  assert.equal(restored.res.status, 200);
  const now = (await json('/api/data')).body;
  assert.equal(now.settingsVersion, before.settingsVersion + 1);
  assert.equal(now.settingsEpoch, restored.body.settingsEpoch);
  const exported = await json('/api/export');
  assert.match(exported.res.headers.get('content-disposition'), /attachment.*pocket-os-backup/);
  assert.deepEqual(exported.body.topics.map(topic => topic.title), ['Server version']);
  assert.deepEqual(exported.body.settings, { theme: 'beige-light', canbox: { url: 'https://example.com' } });

  const past = await json('/api/backups/pre-restore');
  assert.match(past.res.headers.get('content-disposition'), /attachment.*pocket-os-pre-restore/);
  assert.deepEqual(past.body.topics, before.topics);
});

test('有损坏的选题文件时，备份会报错而不是返回不全的快照', async () => {
  const broken = path.join(dataDir, 'topics', 'broken_fixture.json');
  await fsp.writeFile(broken, '{');
  try {
    const result = await json('/api/export');
    assert.equal(result.res.status, 500);
    assert.match(result.body.error, /选题文件读取失败.*broken_fixture/);
    assert.equal(result.res.headers.get('content-disposition'), null);
  } finally {
    await fsp.unlink(broken);
  }
});

test('单选题保存要求 URL 与正文 ID 一致', async () => {
  const result = await json('/api/topic/url_id', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'body_id', title: 'bad', _version: 0 })
  });
  assert.equal(result.res.status, 400);
});

test('编辑器删除使用当前版本条件，服务器项目更新后不会删掉另一设备的修改', async () => {
  const url = '/api/topic/delete_conflict';
  const post = body => json(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const remove = revision => json(url, {
    method: 'DELETE', headers: { 'X-Pocket-Topic-Revision': revision + ':' }
  });
  const created = await post({ id: 'delete_conflict', title: 'initial', productionSteps: [] });
  const updated = await post({ ...created.body.topic, title: 'latest' });
  const rejected = await remove(created.body.topic._version);
  assert.equal(rejected.res.status, 409);
  assert.equal(rejected.body.serverTopic.title, 'latest');
  assert.equal((await remove(updated.body.topic._version)).res.status, 200);
  assert(!(await json('/api/data')).body.topics.some(topic => topic.id === 'delete_conflict'));
});

test('日志查询按最新记录优先返回', async () => {
  const date = new Date().toISOString().slice(0, 10);
  for (const action of ['first', 'second']) {
    const result = await json('/api/log', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, timestamp: `${date}T12:00:00.000Z` })
    });
    assert.equal(result.res.status, 200);
  }
  const logs = await json(`/api/logs?date=${date}&page=1`);
  assert.deepEqual(logs.body.logs.slice(0, 2).map(log => log.action), ['second', 'first']);
});

test('有效备份可以恢复损坏设置，恢复前项目仍能下载，损坏原件仅保存在磁盘', async () => {
  const original = (await json('/api/data')).body.topics;
  const stateFile = path.join(dataDir, 'app_state.json');
  const damaged = Buffer.from('{"test":"original incomplete text');
  await fsp.writeFile(stateFile, damaged);
  assert.equal((await json('/api/export')).res.status, 500);

  const restored = await json('/api/data', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ settings: { theme: 'beige-light' }, topics: [{ id: 'recovery_sample', title: '恢复的选题' }] }) });
  assert.equal(restored.res.status, 200);
  assert.equal(restored.body.previousSettingsDamaged, true);
  assert.equal((await json('/api/data')).body.topics[0].id, 'recovery_sample');

  const previous = await json('/api/backups/pre-restore');
  assert.equal(previous.res.headers.get('x-pocket-backup-settings'), 'unavailable');
  assert.equal(previous.body.settingsUnavailable, true);
  assert.deepEqual(previous.body.topics, original);
  assert.deepEqual(previous.body.settings, { theme: 'beige-light' });
  const marker = JSON.parse(await fsp.readFile(path.join(dataDir, '.restore-last.json'), 'utf8'));
  assert.deepEqual(await fsp.readFile(path.join(dataDir, '.restore-' + marker.id, 'previous-app-state.json')), damaged);
});

test('导出的超过 10 MiB 的备份可以直接恢复', async () => {
  const tmlNote = '拍摄'.repeat(500_000);
  for (let i = 0; i < 4; i++) {
    const id = 'large_export_' + i;
    const result = await json('/api/topic/' + id, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, title: '虚构项目 ' + i, tmlNote, productionSteps: [] }) });
    assert.equal(result.res.status, 200);
  }
  const download = await request('/api/export');
  assert.equal(download.status, 200);
  const backup = await download.text();
  assert(Buffer.byteLength(backup) > 10 * 1024 * 1024);
  const restored = await json('/api/data', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: backup });
  assert.equal(restored.res.status, 200);
  assert.equal(restored.body.topicCount, 5);
});

test('健康检查无需登录，只返回 ok 与版本，不泄露排期数据', async () => {
  const res = await fetch(baseUrl + '/api/health');
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(typeof body.version, 'string');
  assert.equal('topics' in body, false);
});

test('未配置 Bark 时试推接口明确报错', async () => {
  const res = await request('/api/notify/bark', { method: 'POST' });
  assert.equal(res.status, 502);
  const body = await res.json();
  assert.match(body.error, /Bark 推送失败/);
});
