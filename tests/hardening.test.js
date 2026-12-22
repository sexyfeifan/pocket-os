'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { once } = require('node:events');

const root = path.resolve(__dirname, '..');
const adminPassword = 'hardening-admin';

async function freePort() {
  const probe = net.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  return port;
}

async function startServer(t, { env = {}, prepare } = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'pocket-hardening-'));
  await fs.mkdir(path.join(directory, 'topics'));
  if (prepare) await prepare(directory);
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['server.js'], {
    cwd: root, stdio: 'ignore',
    env: { ...process.env, PORT: String(port), POCKET_OS_DATA_DIR: directory,
      POCKET_OS_PASSWORD: adminPassword, POCKET_OS_VIEW_PASSWORD: '', ...env }
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) { const stopped = once(child, 'exit'); child.kill(); await stopped; }
    await fs.rm(directory, { recursive: true, force: true });
  });
  const auth = 'Basic ' + Buffer.from('editor:' + adminPassword).toString('base64');
  for (let attempt = 0; attempt < 150; attempt++) {
    const ready = await fetch(origin + '/api/system', { headers: { Authorization: auth } }).then(response => response.ok, () => false);
    if (ready) return { origin, auth, directory };
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  throw new Error('hardening test server did not start');
}

test('工作台页面的密码尝试受失败预算和请求限流保护', async t => {
  const { origin, auth } = await startServer(t, { env: { POCKET_OS_API_RATE_LIMIT: '40' } });
  const wrong = 'Basic ' + Buffer.from('editor:wrong-password').toString('base64');
  for (let attempt = 0; attempt < 30; attempt++) {
    assert.equal((await fetch(origin + '/admin', { headers: { Authorization: wrong } })).status, 401, 'attempt ' + attempt);
  }
  // The right password still works; only further wrong guesses are held back.
  assert.equal((await fetch(origin + '/admin', { headers: { Authorization: auth } })).status, 200);
  assert.equal((await fetch(origin + '/admin', { headers: { Authorization: wrong } })).status, 429);
  let limited = false;
  for (let attempt = 0; attempt < 20 && !limited; attempt++) {
    limited = (await fetch(origin + '/admin', { headers: { Authorization: auth } })).status === 429;
  }
  assert.equal(limited, true);
});

test('错误响应不包含堆栈或内部路径', async t => {
  const { origin, auth } = await startServer(t);
  const post = (route, body, headers = { Authorization: auth, 'Content-Type': 'application/json' }) =>
    fetch(origin + route, { method: 'POST', headers, body });
  const malformed = await post('/api/topic/x', '{');
  assert.equal(malformed.status, 400);
  assert.deepEqual(JSON.parse(await malformed.text()), { error: '请求格式无效' });
  const tooLarge = await post('/api/topic/x', JSON.stringify({ pad: 'x'.repeat(11 * 1024 * 1024) }));
  assert.equal(tooLarge.status, 413);
  assert.deepEqual(JSON.parse(await tooLarge.text()), { error: '请求内容过大' });
  // The Feishu callback answers without a password and must not leak a stack either.
  const webhook = await post('/api/feishu-gantt/events', JSON.stringify({ pad: 'x'.repeat(1.2 * 1024 * 1024) }), { 'Content-Type': 'application/json' });
  assert.equal(webhook.status, 413);
  const text = await webhook.text();
  assert.equal(text.includes('at '), false);
  assert.deepEqual(JSON.parse(text), { error: '请求内容过大' });
});

test('公开实时连接有来源上限', async t => {
  const { origin } = await startServer(t);
  const controllers = [];
  t.after(() => controllers.forEach(controller => controller.abort()));
  for (let index = 0; index < 100; index++) {
    const controller = new AbortController();
    controllers.push(controller);
    assert.equal((await fetch(origin + '/api/view/events', { signal: controller.signal })).status, 200, 'connection ' + index);
  }
  const refused = await fetch(origin + '/api/view/events');
  assert.equal(refused.status, 429);
  assert.deepEqual(await refused.json(), { error: '实时连接过多，请稍后重试', retryAfter: 30 });
  controllers[0].abort();
  let accepted = 0;
  for (let attempt = 0; attempt < 20 && !accepted; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 100));
    const controller = new AbortController();
    controllers.push(controller);
    accepted = (await fetch(origin + '/api/view/events', { signal: controller.signal })).status;
  }
  assert.equal(accepted, 200);
});

test('设置文件损坏时服务仍可启动，恢复备份后修复', async t => {
  const { origin, auth } = await startServer(t, {
    prepare: async directory => {
      await fs.writeFile(path.join(directory, 'topics', 'kept.json'), JSON.stringify({ id: 'kept', title: '保留项目', productionSteps: [] }));
      await fs.writeFile(path.join(directory, 'app_state.json'), '{"settings":');
    }
  });
  const read = async () => (await fetch(origin + '/api/data', { headers: { Authorization: auth } })).json();
  const damaged = await read();
  assert.equal(damaged.settingsDamaged, true);
  assert.deepEqual(damaged.topics.map(topic => topic.id), ['kept']);
  const save = await fetch(origin + '/api/settings', { method: 'POST', headers: { Authorization: auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ settingsVersion: 0, settingsEpoch: null, changes: { theme: { before: 'beige-light', value: 'dark' } } }) });
  assert.equal(save.status, 503);
  const restore = await fetch(origin + '/api/data', { method: 'POST', headers: { Authorization: auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ settings: { theme: 'dark' }, topics: [{ id: 'restored', title: '恢复项目', productionSteps: [] }] }) });
  assert.equal(restore.status, 200, await restore.text());
  const repaired = await read();
  assert.equal(repaired.settingsDamaged, undefined);
  assert.equal(repaired.settings.theme, 'dark');
  assert.deepEqual(repaired.topics.map(topic => topic.id), ['restored']);
});

test('无效的同步恢复记录和遗留临时文件不会阻止启动', async t => {
  const { directory } = await startServer(t, {
    prepare: async directory => {
      await fs.writeFile(path.join(directory, '.st-sync-pending.json'), '{broken');
      await fs.writeFile(path.join(directory, '.feishu-gantt-pending.json'), JSON.stringify({ topics: 'nope' }));
      await fs.writeFile(path.join(directory, 'topics', 'kept.json.123.11111111-2222-3333-4444-555555555555.tmp'), 'partial');
      await fs.writeFile(path.join(directory, 'app_state.json.456.11111111-2222-3333-4444-555555555555.tmp'), 'partial');
    }
  });
  const names = await fs.readdir(directory);
  assert.equal(names.includes('.st-sync-pending.json'), false);
  assert.equal(names.includes('.feishu-gantt-pending.json'), false);
  assert.equal(names.filter(name => name.startsWith('.st-sync-pending.json.invalid-')).length, 1);
  assert.equal(names.filter(name => name.startsWith('.feishu-gantt-pending.json.invalid-')).length, 1);
  assert.deepEqual((await fs.readdir(path.join(directory, 'topics'))), []);
});

test('仅大小写不同的选题 ID 会被拒绝', async t => {
  const { origin, auth } = await startServer(t);
  const post = (id, version) => fetch(origin + '/api/topic/' + id, { method: 'POST', headers: { Authorization: auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, title: id, _version: version, productionSteps: [] }) });
  assert.equal((await post('CaseTopic', 0)).status, 200);
  const clash = await post('casetopic', 0);
  assert.equal(clash.status, 400);
  assert.match((await clash.json()).error, /大小写/);
});

test('通告代理按字节拼接响应并校验凭证', async t => {
  const payload = Buffer.from(JSON.stringify({ '2026-12-12': [{ id: 'n1', name: '拍摄通告测试'.repeat(20000) }] }), 'utf8');
  let seenPassword = null;
  const upstream = http.createServer((request, response) => {
    seenPassword = request.headers['x-admin-password'];
    response.setHeader('Content-Type', 'application/json');
    // Split the body inside a multi-byte character.
    const cut = payload.indexOf(Buffer.from('拍', 'utf8')) + 1;
    response.write(payload.subarray(0, cut));
    setTimeout(() => response.end(payload.subarray(cut)), 10);
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => upstream.close(resolve)));
  const upstreamUrl = 'http://127.0.0.1:' + upstream.address().port;
  const { origin, auth } = await startServer(t, {
    prepare: directory => fs.writeFile(path.join(directory, 'app_state.json'), JSON.stringify({ settings: { canbox: { url: upstreamUrl } } }))
  });
  const proxy = body => fetch(origin + '/api/canbox/proxy', { method: 'POST', headers: { Authorization: auth, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const ok = await proxy({ url: upstreamUrl + '/api/schedules', password: 'plan-b-password' });
  assert.equal(ok.status, 200);
  assert.equal(seenPassword, 'plan-b-password');
  const text = await ok.text();
  assert.equal(text.includes('\uFFFD'), false);
  assert.deepEqual(JSON.parse(text), JSON.parse(payload.toString('utf8')));
  assert.equal((await proxy({ url: upstreamUrl + '/api/schedules', password: 'bad\r\npassword' })).status, 400);
});

test('日志条目有大小上限', async t => {
  const { origin, auth } = await startServer(t);
  const post = body => fetch(origin + '/api/log', { method: 'POST', headers: { Authorization: auth, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await post({ action: 'test.small' })).status, 200);
  assert.equal((await post({ action: 'test.big', detail: 'x'.repeat(20 * 1024) })).status, 413);
});
