'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const password = 'fixture-audit-editor';
const authorization = 'Basic ' + Buffer.from('editor:' + password).toString('base64');
const publicOrigin = 'https://pocket.example.test:8443';
let server, directory, base;

function request(route, { method = 'GET', body, editor = true, headers = {} } = {}) {
  return fetch(base + route, {
    method,
    headers: {
      ...(editor ? { authorization } : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...headers
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
}

test.before(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'pocket-audit-server-'));
  const listener = net.createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  base = 'http://127.0.0.1:' + port;
  server = spawn(process.execPath, ['server.js'], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env, PORT: String(port), POCKET_OS_DATA_DIR: directory,
      POCKET_OS_PASSWORD: password, POCKET_OS_VIEW_PASSWORD: 'fixture-audit-viewer',
      POCKET_OS_PUBLIC_VIEW: 'false', POCKET_OS_PUBLIC_ORIGIN: publicOrigin, POCKET_OS_API_RATE_LIMIT: '120'
    },
    stdio: 'ignore'
  });
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const response = await request('/api/system').catch(() => null);
    if (response?.ok) {
      await response.json();
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  throw new Error('test server did not start');
});

test.after(async () => {
  if (server?.exitCode === null && server.signalCode === null) {
    const stopped = once(server, 'exit');
    server.kill();
    await stopped;
  }
  if (directory) await fs.rm(directory, { recursive: true, force: true });
});

test('普通保存拒绝倒置日期并指出项目，已保存排期仍可导出和恢复', async () => {
  const project = {
    id: 'audit_dates', title: '日期回归项目',
    productionSteps: [{ key: 'shoot', name: '拍摄', startDate: '2030-10-08', endDate: '2030-10-09' }]
  };
  const route = '/api/topic/' + project.id;
  const created = await request(route, { method: 'POST', body: project });
  assert.equal(created.status, 200);
  const { topic: saved } = await created.json();
  const invalid = { ...saved, productionSteps: [{ ...saved.productionSteps[0], endDate: '2030-10-07' }] };
  const result = await request(route, { method: 'POST', body: invalid });
  assert.equal(result.status, 400);
  assert.match((await result.json()).error, /日期回归项目.*audit_dates.*结束日期早于开始日期/);
  const backup = await request('/api/export');
  assert.equal(backup.status, 200);
  const snapshot = await backup.json();
  assert.deepEqual(snapshot.topics.find(topic => topic.id === project.id), saved);
  const restored = await request('/api/data', { method: 'POST', body: snapshot });
  assert.equal(restored.status, 200);
  const current = await (await request('/api/data')).json();
  assert.deepEqual(current.topics.find(topic => topic.id === project.id).productionSteps.map(
    ({ key, name, startDate, endDate }) => ({ key, name, startDate, endDate })
  ), project.productionSteps);
});

test('开放 API Key 可独立读取允许公开的字段，管理、写入和其他入口仍需身份验证', async () => {
  const project = {
    id: 'audit_projection', title: '公开范围回归',
    productionSteps: [{ key: 'shoot', name: '拍摄', startDate: '2030-10-11', endDate: '2030-10-11' }],
    canboxImport: { sourceUrl: 'https://st.example.test', location: '仅工作台可见的地点' },
    tmlNote: '内部导入原文', preparationTasks: [{ text: '内部准备事项' }]
  };
  assert.equal((await request('/api/topic/' + project.id, { method: 'POST', body: project })).status, 200);
  const issued = await request('/api/settings/apikey', { method: 'POST', body: {} });
  assert.equal(issued.status, 200);
  const { apiKey } = await issued.json();
  const keyed = { editor: false, headers: { 'x-api-key': apiKey } };
  const list = await request('/api/public/topics', keyed);
  assert.equal(list.status, 200);
  assert((await list.json()).topics.some(topic => topic.id === project.id));
  const url = '/api/public/topics/' + project.id;
  const detail = await request(url, keyed);
  assert.equal(detail.status, 200);
  const data = await detail.json();
  assert.equal(data.title, project.title);
  assert.equal(data.productionSteps[0].startDate, '2030-10-11');
  for (const field of ['canboxImport', 'tmlNote', 'integrationHistory', 'scheduleHistory', '_version']) {
    assert.equal(Object.hasOwn(data, field), false, field);
  }
  assert.doesNotMatch(JSON.stringify(data), /st\.example\.test|仅工作台可见|内部/);
  const calendar = await request('/api/public/calendar?from=2030-10-11&to=2030-10-11', keyed);
  assert.equal(calendar.status, 200);
  assert.deepEqual((await calendar.json()).events.map(event => event.topicId), [project.id]);
  assert.equal((await request('/api/public/calendar?from=invalid', keyed)).status, 400);
  assert.equal((await request(url, { ...keyed, method: 'HEAD' })).status, 200);
  assert.equal((await request(url, { editor: false })).status, 401);
  // A key in the query string is refused: it would end up in proxy logs and history.
  assert.equal((await request(url + '?key=' + encodeURIComponent(apiKey), { editor: false })).status, 401);
  assert.equal((await request(url, { editor: false, headers: { 'x-api-key': 'incorrect' } })).status, 401);
  for (const route of ['/view', '/api/view/data', '/api/data', '/api/staff', '/api/export', '/api/settings/apikey']) {
    assert.equal((await request(route, keyed)).status, 401, route);
  }
  assert.equal((await request('/api/topic/' + project.id, { ...keyed, method: 'POST', body: project })).status, 401);
});

test('配置的公开来源可经反向代理保存，其他来源无法借转发主机通过校验', async () => {
  const project = { id: 'audit_proxy', title: '反代回归项目', productionSteps: [] };
  const route = '/api/topic/' + project.id;
  const forwarded = {
    host: '127.0.0.1:' + new URL(base).port,
    origin: publicOrigin,
    'x-forwarded-host': new URL(publicOrigin).host,
    'x-forwarded-proto': 'https'
  };
  const accepted = await request(route, { method: 'POST', body: project, headers: forwarded });
  assert.equal(accepted.status, 200);
  const { topic } = await accepted.json();
  const mismatched = await request(route, {
    method: 'POST',
    body: { ...topic, title: '不应保存' },
    headers: { ...forwarded, origin: 'https://other.example.test', 'x-forwarded-host': 'other.example.test' }
  });
  assert.equal(mismatched.status, 403);
  const data = await (await request('/api/data')).json();
  assert.deepEqual(data.topics.find(candidate => candidate.id === project.id), topic);
  const guide = await request('/ai', { headers: forwarded });
  assert.equal(guide.status, 200);
  assert((await guide.text()).includes(publicOrigin + '/api/view/data'));
});

test('上海日志日跨两个 UTC 文件，筛选后的总数和页码与结果一致', async () => {
  const date = '2030-10-11';
  const previousDate = '2030-10-10';
  const entries = [];
  for (let index = 0; index < 51; index += 1) {
    entries.push({ timestamp: date + 'T05:' + String(index).padStart(2, '0') + ':00.000Z', action: 'save-topic', index });
  }
  for (let index = 0; index < 51; index += 1) {
    entries.push({ timestamp: date + 'T06:' + String(index).padStart(2, '0') + ':00.000Z', action: 'open-project' });
  }
  entries.push({ timestamp: date + 'T16:00:00.000Z', action: 'save-next-day' });
  await Promise.all([
    fs.writeFile(path.join(directory, 'logs', 'activity_log_' + date + '.json'), JSON.stringify(entries)),
    fs.writeFile(path.join(directory, 'logs', 'activity_log_' + previousDate + '.json'), JSON.stringify([
      { timestamp: previousDate + 'T15:59:59.999Z', action: 'save-previous-day' },
      { timestamp: previousDate + 'T16:00:00.000Z', action: 'save-local-midnight' }
    ]))
  ]);
  const unfiltered = await request('/api/logs?date=' + date);
  assert.equal(unfiltered.status, 200);
  assert.equal((await unfiltered.json()).total, 103);
  const filtered = '/api/logs?date=' + date + '&action=save-';
  const first = await request(filtered + '&page=1');
  assert.equal(first.status, 200);
  const firstPage = await first.json();
  assert.equal(firstPage.total, 52);
  assert.equal(firstPage.totalPages, 2);
  assert.deepEqual(firstPage.logs.map(entry => entry.index), Array.from({ length: 50 }, (_, index) => 50 - index));
  const second = await request(filtered + '&page=2');
  assert.equal(second.status, 200);
  const secondPage = await second.json();
  assert.equal(secondPage.page, 2);
  assert.deepEqual(secondPage.logs.map(entry => entry.action), ['save-topic', 'save-local-midnight']);
  assert.equal(secondPage.logs[1].timestamp, previousDate + 'T16:00:00.000Z');
});
