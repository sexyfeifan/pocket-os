'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

let dir, child, base;
const testKey = 'pk_example_old_credential';
const adminPassword = 'settings-test-admin';
function request(route, body, headers = {}) {
  return fetch(base + route, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization:'Basic ' + Buffer.from('editor:' + adminPassword).toString('base64'), 'Content-Type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
}
const state = async () => (await request('/api/data')).json();

test.before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pocket-settings-test-'));
  await fs.writeFile(path.join(dir, 'app_state.json'), JSON.stringify({ settings: { theme: 'initial', apiKey: testKey } }));
  const probe = net.createServer().listen(0, '::');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  base = 'http://127.0.0.1:' + port;
  child = spawn(process.execPath, ['server.js'], {
    cwd: path.resolve(__dirname, '..'), stdio: 'ignore', env: {
      ...process.env, PORT: String(port), POCKET_OS_DATA_DIR: dir,
      POCKET_OS_PASSWORD: adminPassword, POCKET_OS_VIEW_PASSWORD: ''
    }
  });
  for (let attempt = 0; attempt < 120; attempt++) {
    if (await request('/api/system').then(response => response.ok, () => false)) return;
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  throw new Error('isolated settings server did not start');
});
test.after(async () => {
  if (child?.exitCode === null && child.signalCode === null) { const exited = once(child, 'exit'); child.kill(); await exited; }
  if (dir) await fs.rm(dir, { recursive: true, force: true });
});

test('旧 API Key 迁移后仍可用，设置、数据和备份不包含凭证', async () => {
  assert.equal((await request('/api/public/topics', undefined, {'x-api-key': testKey})).status, 200);
  assert.equal((await (await request('/api/settings/apikey')).json()).configured, true);
  for (const route of ['/api/data', '/api/export', '/api/settings/apikey']) {
    const response = await request(route);
    assert.equal(response.status, 200);
    assert.equal((await response.text()).includes(testKey), false);
  }
  assert(!(await fs.readFile(path.join(dir, 'app_state.json'), 'utf8')).includes(testKey));
  assert(!(await fs.readFile(path.join(dir, 'public-api-key.json'), 'utf8')).includes(testKey));
});

test('设置跨设备补丁合并不同字段，同字段过期时拒绝覆盖，换钥不受影响', async () => {
  const base = await state();
  const patch = changes => request('/api/settings', {
    settingsVersion: base.settingsVersion, settingsEpoch: base.settingsEpoch, changes
  });
  const issued = await (await request('/api/settings/apikey', {})).json();
  const theme = await patch({ theme: { before: 'initial', value: 'first-theme' } });
  assert.equal(theme.status, 200);
  const template = [{id: 'test_template', name: '模板', steps: [], tasks: []}];
  const templates = await patch({ projectTemplates: { before: null, value: template } });
  assert.equal(templates.status, 200);
  assert.deepEqual((await templates.json()).settings, {theme: 'first-theme', projectTemplates: template});
  const conflict = await patch({ theme: { before: 'initial', value: 'second-theme' } });
  assert.equal(conflict.status, 409);
  assert.deepEqual((await conflict.json()).conflicts, ['theme']);
  assert.equal((await patch({ apiKey: { before: null, value: 'unexpected' } })).status, 400);
  assert.equal((await request('/api/public/topics', undefined, {'x-api-key': issued.apiKey})).status, 200);
  assert.equal((await request('/api/public/topics', undefined, {'x-api-key': testKey})).status, 401);
});

test('备份恢复切换设置纪元，旧补丁需要核对，当前凭证继续可用', async () => {
  const before = await state();
  const { apiKey } = await (await request('/api/settings/apikey', {})).json();
  const restored = await request('/api/data', { topics: [], settings: {theme: before.settings.theme, apiKey: 'pk_obsolete_backup'} });
  assert.equal(restored.status, 200, JSON.stringify(await restored.json()));
  const after = await state();
  assert(after.settingsVersion > before.settingsVersion);
  assert.notEqual(after.settingsEpoch, before.settingsEpoch);
  const older = await request('/api/settings', {settingsVersion:before.settingsVersion,settingsEpoch:before.settingsEpoch,
    changes:{theme:{before:before.settings.theme,value:'must-be-reviewed'}}});
  assert.equal(older.status,409);
  assert.equal((await state()).settings.theme,before.settings.theme);
  assert.equal((await request('/api/public/topics', undefined, {'x-api-key':apiKey})).status,200);
});

test('Bark 提醒设置可通过设置接口保存并校验地址', async () => {
  const base = await state();
  const patch = changes => request('/api/settings', {
    settingsVersion: base.settingsVersion, settingsEpoch: base.settingsEpoch, changes
  });
  const bad = await patch({ bark: { before: base.settings.bark ?? null, value: { url: 'ftp://example.com/key', time: '09:00' } } });
  assert.equal(bad.status, 400);
  const good = await patch({ bark: { before: base.settings.bark ?? null, value: { url: 'https://bark.example.com:8443/KEY/title/body?group=example', time: '09:00' } } });
  assert.equal(good.status, 200);
  const after = await state();
  assert.equal(after.settings.bark.url, 'https://bark.example.com:8443/KEY/title/body?group=example');
  assert.equal(after.settings.bark.time, '09:00');
});
