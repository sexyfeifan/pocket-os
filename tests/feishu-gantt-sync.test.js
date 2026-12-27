'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');
const { DEFAULT_SOURCE: source } = require('../feishu-gantt-source');
const Schedule = require('../schedule');
const { topicsForRestore } = require('../backup-store');

const root = path.resolve(__dirname, '..');
const integration = '/api/integrations/feishu-gantt';
const appId = 'cli_fixture_gantt';
const eventToken = 'local-fixture-event-token';
const password = 'isolated-gantt-editor';
const record = (record_id, fields) => ({ record_id, fields });
const scene = (id, name, start, end = start, projectId = 'recPrimary') => record(id, {
  场次名称: name, 开始日期: start, 结束日期: end, 所属项目: { link_record_ids: [projectId] }
});

async function until(check, label) {
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(40);
  }
  assert.fail(`${label} timed out`);
}

async function harness(t, credentials = true) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pocket-gantt-e2e-'));
  const fixturePath = path.join(dir, 'mock-feishu.json');
  const callsPath = path.join(dir, 'mock-feishu-calls.jsonl');
  let child, origin, diagnostics;
  const stop = async () => {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  };
  t.after(async () => {
    await stop();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const request = async (url, { method = 'GET', body, admin = true, headers = {} } = {}) => {
    const response = await fetch(origin + url, {
      method, signal: AbortSignal.timeout(4_000),
      headers: { ...(admin ? { Authorization: 'Basic ' + Buffer.from(`editor:${password}`).toString('base64') } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    return response;
  };
  async function json(url, options, status = 200) {
    const response = await request(url, options);
    const body = await response.text();
    assert.equal(response.status, status, `${url}: ${body}`);
    return JSON.parse(body);
  }
  const post = (url, body = {}, status) => json(url, { method: 'POST', body }, status);
  async function start() {
    const listener = net.createServer().listen(0, '127.0.0.1');
    await once(listener, 'listening');
    const port = listener.address().port;
    await new Promise(resolve => listener.close(resolve));
    origin = `http://127.0.0.1:${port}`;
    diagnostics = '';
    child = spawn(process.execPath, ['--require', path.join(__dirname, 'feishu-gantt-http-fixture.js'), 'server.js'], {
      cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: {
        ...process.env, PORT: String(port), POCKET_OS_DATA_DIR: dir, POCKET_OS_PASSWORD: password,
        POCKET_OS_VIEW_PASSWORD: '', POCKET_OS_PUBLIC_VIEW: 'true', POCKET_OS_PUBLIC_ORIGIN: '',
        POCKET_OS_FEISHU_APP_ID: credentials ? appId : '', POCKET_OS_FEISHU_APP_SECRET: credentials ? 'fake-secret' : '',
        POCKET_OS_FEISHU_EVENT_TOKEN: credentials ? eventToken : '', POCKET_OS_FEISHU_EVENT_ENCRYPT_KEY: '',
        POCKET_OS_FEISHU_POLL_MINUTES: '10', POCKET_TEST_FEISHU_DATA: fixturePath, POCKET_TEST_FEISHU_CALLS: callsPath
      }
    });
    child.stderr.on('data', chunk => { diagnostics += chunk; });
    child.stdout.resume();
    await until(async () => {
      assert.equal(child.exitCode, null, diagnostics);
      return request('/api/system').then(response => response.ok, () => false);
    }, 'Pocket server startup');
  }
  return { start, stop, request, json, post,
    async seed(state, topic) {
      await fs.mkdir(path.join(dir, 'topics'));
      await fs.writeFile(path.join(dir, 'topics', topic.id + '.json'), JSON.stringify(topic));
      await fs.writeFile(path.join(dir, 'app_state.json'), JSON.stringify(state));
    },
    setFixture: fixture => fs.writeFile(fixturePath, JSON.stringify(fixture)),
    getFixture: async () => JSON.parse(await fs.readFile(fixturePath, 'utf8')),
    calls: async () => (await fs.readFile(callsPath, 'utf8')).trim().split('\n').map(line => JSON.parse(line)) };
}

test('Pocket starts with Feishu sync disabled and no credentials', async t => {
  const { start, json, post } = await harness(t, false);
  await start();
  const status = await json(integration + '/status');
  assert.equal(status.configured, false);
  assert.equal(status.enabled, false);
  assert.equal(status.source.baseId, source.baseId);
  await post(integration + '/connection', {}, 503);
});

test('startup fixes previously stored Feishu milestone order with sync disabled', async t => {
  const { start, stop, seed, json } = await harness(t, false);
  const node = (key, name) => ({ key, name, startDate: '2027-01-04', endDate: '2027-01-04' });
  const original = { id: 'old-topic', title: '已有项目', _version: 4, privateProject: false, scheduleConfirmed: true,
    productionSteps: [node('script', '脚本'), node('shoot', '拍摄'), node('acopy', 'ACO'), node('bcopy', 'BCO'),
      node('outline', '大纲'), node('publish', '发布')],
    notes: { '2027-01-04': '项目备注' },
    feishuGantt: { source, recordId: 'recOld', location: '', people: {}, appearance: null,
      hasUsedScenes: false, sceneIds: [], stageKeys: ['outline'] } };
  await seed({ settings: {}, feishuGanttSync: { source, initialized: true, enabled: false } }, original);
  await start();
  const current = async () => (await json('/api/data')).topics[0];
  const repaired = await current();
  assert.deepEqual(repaired.productionSteps.map(step => step.key), ['outline', 'script', 'shoot', 'acopy', 'bcopy', 'publish']);
  assert.equal(repaired.scheduleConfirmed, true);
  assert.deepEqual(repaired.notes, original.notes);
  assert.equal(repaired._version, 5);
  await stop();
  await start();
  assert.equal((await current())._version, 5);
});

test('Feishu sync binds local projects, recovers upstream change and preserves visibility', async t => {
  const { start, stop, request, json, post, setFixture, getFixture, calls } = await harness(t);
  const startUpstreamTitle = '已迁移的项目';
  const laterUpstreamTitle = '飞书改名后的项目';
  const feishuPerson = '飞书后期示例';
  const project = record('recPrimary', { 项目名: startUpstreamTitle, 发布: '2027-01-14', 拍摄地: '青岛',
    粗剪: '2027-01-07', 文案: '2027-01-07', ACO: '2027-01-08', BCO: '2027-01-11',
    老刀出发到达时间: '2026-12-31', 老刀离开时间: '2027-01-01',
    后期: feishuPerson });
  const legacy = record('recLegacy', { 项目名: '飞书单日旧拍摄' });
  const firstScene = scene('recUnitA', '外景甲组', Date.parse('2026-12-30T16:00:00Z'), Date.parse('2026-12-31T16:00:00Z'));
  const secondScene = scene('recUnitB', '内景乙组', '2027-01-04');
  const thirdScene = scene('recUnitC', '并行丙组', '2027-01-04');
  const legacyScene = scene('recLegacyScene', '拍摄', '2027-01-03', '2027-01-03', 'recLegacy');
  const data = { projects: [project, legacy], scenes: [firstScene, secondScene, thirdScene, legacyScene] };
  const config = () => json(integration + '/status');
  const topics = async () => (await json('/api/data')).topics;
  const current = async () => (await topics()).find(topic => topic.id === 'bound-topic');
  const save = topic => post(`/api/topic/${topic.id}`, topic);
  const sync = () => post(integration + '/sync');
  const schedule = topic => topic.productionSteps.map(step => [step.key, Schedule.ranges(step)]);
  const event = (id, action, recordId, tableId = source.sceneTableId) => json('/api/feishu-gantt/events', {
    admin: false, method: 'POST', body: {
      schema: '2.0', header: { event_type: 'drive.file.bitable_record_changed_v1', event_id: id, token: eventToken, app_id: appId },
      event: { file_type: 'bitable', file_token: source.baseId, table_id: tableId,
        action_list: [{ action, record_id: recordId }] }
    }
  });

  await setFixture(data);
  await start();
  assert.equal((await request(integration + '/status', { admin: false })).status, 401);
  const initial = await config();
  assert.equal(initial.configured, true);
  assert.equal(initial.enabled, false);
  assert.equal(initial.initialized, false);
  await post(integration + '/config', { enabled: true }, 409);
  const connection = await post(integration + '/connection');
  assert.equal(connection.fields.scenes.find(field => field.name === '所属项目').linkTableId, source.projectTableId);

  const notice = { syncNotices: [{ id: 'fixture-st', date: '2027-01-04', status: '已确认', laodao: true }] };
  await save({ id: 'bound-topic', title: startUpstreamTitle, projectStatus: 'pending', _version: 0,
    productionSteps: [{ key: 'local-step', name: '人工节点', startDate: '2027-01-02', endDate: '2027-01-02' }],
    notes: { '2027-01-02': 'Pocket 备注' }, canboxImport: notice });
  await save({ id: 'public-topic', title: '普通公开项目', _version: 0,
    productionSteps: [{ key: 'shoot', name: '拍摄', startDate: '2027-01-02', endDate: '2027-01-02' }] });
  const staff = await json('/api/staff');
  await json('/api/staff/projects/bound-topic', { method: 'PUT', body: {
    revision: staff.revision, epoch: staff.epoch, assignments: { director: ['new_local_director'] },
    newPeople: [{ id: 'new_local_director', name: 'Pocket 手填导演' }]
  } });
  const staffed = (await json('/api/staff')).projects['bound-topic'];
  const preview = await post(integration + '/preview');
  assert.equal(preview.projects.find(item => item.recordId === 'recPrimary').suggestedTopicId, 'bound-topic');
  assert.equal((await current()).feishuGantt, undefined);
  const applied = await post(integration + '/bindings', { token: preview.token, scope: 'selected', choices: [
    { recordId: 'recPrimary', action: 'bind', topicId: 'bound-topic' }, { recordId: 'recLegacy', action: 'create' }
  ] });
  assert.equal(applied.lastResult.updated, 1);
  assert.equal(applied.lastResult.created, 1);
  const first = await current();
  assert.equal(first.privateProject, false);
  assert.equal(first.publishDate, '2027-01-14');
  assert.equal(first.feishuGantt.location, '青岛');
  assert.deepEqual(first.feishuGantt.people, { 后期: [feishuPerson] });
  assert.deepEqual(first.feishuGantt.appearance, { start: '2026-12-31', end: '2027-01-01' });
  assert.deepEqual(first.canboxImport, notice);
  assert.equal(first.projectStatus, 'pending');
  assert.deepEqual(first.notes, { '2027-01-02': 'Pocket 备注' });
  assert.deepEqual((await json('/api/staff')).projects['bound-topic'], staffed);
  const nodes = new Map(schedule(first));
  assert.deepEqual(nodes.get('fg_scene_recUnitA'), [{ start: '2026-12-31', end: '2027-01-01' }]);
  assert.deepEqual(nodes.get('fg_scene_recUnitB'), [{ start: '2027-01-04', end: '2027-01-04' }]);
  assert.deepEqual(nodes.get('fg_scene_recUnitC'), nodes.get('fg_scene_recUnitB'));
  assert.equal(nodes.has('fg_legacy_shoot'), false);
  for (const stage of ['fg_stage_rough_cut', 'fg_stage_copywriting', 'acopy', 'bcopy', 'local-step']) assert(nodes.has(stage), stage);
  const created = (await topics()).find(topic => topic.feishuGantt?.recordId === 'recLegacy');
  assert.equal(created.progressionMode, 'calendar');
  assert.equal(created.privateProject, false);
  const legacyProtected = { ...first, privateProject: undefined };
  assert.deepEqual(topicsForRestore({ topics: [first, created] }).map(topic => topic.privateProject), [false, false]);
  assert.equal(topicsForRestore({ topics: [legacyProtected] })[0].privateProject, true);
  assert.deepEqual(new Map(schedule(created)).get('fg_scene_recLegacyScene'), [{ start: '2027-01-03', end: '2027-01-03' }]);

  const beforeManualEdit = await calls();
  await save({ ...first, notes: { ...first.notes, '2027-01-03': '人工新备注' } });
  assert.deepEqual(await calls(), beforeManualEdit);
  assert.deepEqual(await getFixture(), data);
  const idempotent = await sync();
  assert.equal(idempotent.lastResult.unchanged, 2);
  assert.equal((await current())._version, first._version + 1);

  await post(integration + '/config', { enabled: true });
  project.fields.项目名 = laterUpstreamTitle;
  await setFixture(data);
  const beforeEvent = (await config()).lastResult.at;
  await event('rename', 'record_edited', 'recPrimary', source.projectTableId);
  await event('rename', 'record_edited', 'recPrimary', source.projectTableId);
  await until(async () => {
    const state = (await config()).lastResult;
    return state.trigger === 'event' && state.at !== beforeEvent && state.ok;
  }, 'rename event');
  const renamed = await current();
  assert.equal(renamed.title, laterUpstreamTitle);
  assert.equal(renamed._version, first._version + 2);
  assert.equal(renamed.notes['2027-01-03'], '人工新备注');
  assert.deepEqual(renamed.canboxImport, notice);

  data.scenes = [firstScene, thirdScene, legacyScene];
  data.scenesForbidden = true;
  await setFixture(data);
  await post(integration + '/sync', {}, 502);
  assert.equal((await config()).lastResult.ok, false);
  assert.deepEqual(await current(), renamed);
  data.scenesForbidden = false;
  data.offline = true;
  await setFixture(data);
  await post(integration + '/sync', {}, 502);
  assert.deepEqual(await current(), renamed);

  data.offline = false;
  await setFixture(data);
  const beforeDelete = (await config()).lastResult.at;
  await event('deleteB', 'record_deleted', 'recUnitB');
  await until(async () => {
    const result = (await config()).lastResult;
    return result.trigger === 'event' && result.at !== beforeDelete && result.ok;
  }, 'scene deletion event');
  assert.deepEqual((await current()).feishuGantt.sceneIds, ['recUnitA', 'recUnitC']);
  assert.equal(new Map(schedule(await current())).has('fg_scene_recUnitB'), false);

  await stop();
  data.scenes = [firstScene, legacyScene];
  await setFixture(data);
  await start();
  await until(async () => (await config()).lastResult.trigger === 'poll', 'startup gap reconciliation');
  const reconciled = await current();
  assert.equal((await config()).lastResult.ok, true);
  assert.equal(reconciled.title, laterUpstreamTitle);
  assert.deepEqual(reconciled.feishuGantt.sceneIds, ['recUnitA']);
  assert.equal(new Map(schedule(reconciled)).has('fg_scene_recUnitC'), false);
  assert((await calls()).some(call => call.pathname.endsWith('/records/batch_get')));

  const privateNeedles = [feishuPerson, '青岛', '外景甲组'];
  const dates = '?from=2026-12-30&to=2027-01-20';
  const key = (await post('/api/settings/apikey')).apiKey;
  for (const [url, headers] of [
    ['/api/view/data'], ['/api/view/data?download=1'], ['/api/view/staff'], ['/api/view/calendar.ics' + dates],
    ['/api/public/topics', { 'x-api-key': key }], ['/api/public/calendar' + dates, { 'x-api-key': key }]
  ]) {
    const response = await request(url, { admin: false, headers });
    assert.equal(response.status, 200, url);
    const body = await response.text();
    for (const needle of privateNeedles) assert(!body.includes(needle), `${url} contains ${needle}`);
  }
  const publicData = await json('/api/view/data', { admin: false });
  const publicTopic = publicData.topics.find(topic => topic.id === first.id);
  assert.equal(publicTopic.title, laterUpstreamTitle);
  assert.equal(publicTopic.feishuGantt, undefined);
  assert.equal(publicTopic.productionSteps.find(step => step.key === 'fg_scene_recUnitA').name, '拍摄');
  const publicStaff = await json('/api/view/staff', { admin: false });
  assert.deepEqual(publicStaff.projects[first.id].team[0].people, ['Pocket 手填导演']);
  assert.deepEqual(publicStaff.appearanceDates[first.id], ['2026-12-31', '2027-01-01', '2027-01-04']);
  const openApi = { admin: false, headers: { 'x-api-key': key } };
  assert.deepEqual(await json(`/api/public/topics/${first.id}`, openApi), publicTopic);
  // A newly created project publishes its schedule without exposing Feishu people or places.
  const createdPublic = await json(`/api/public/topics/${created.id}`, openApi);
  assert.equal(createdPublic.title, '飞书单日旧拍摄');
  assert.equal(createdPublic.feishuGantt, undefined);
  // An ordinary save cannot change the scope.
  const createdNow = (await topics()).find(topic => topic.id === created.id);
  await save({ ...createdNow, privateProject: true });
  assert.equal((await request(`/api/public/topics/${created.id}`, openApi)).status, 200);
  const internal = (await json('/api/admin/timeline-data')).topics.find(topic => topic.id === first.id);
  assert.deepEqual(internal.feishuGantt.people, { 后期: [feishuPerson] });
  assert(internal.appearanceDates.includes('2026-12-31'));
  assert(internal.appearanceDates.includes('2027-01-01'));
  for (const { pathname, method } of await calls()) {
    assert(method === 'GET' && pathname.endsWith('/fields') || method === 'POST' &&
      /\/(?:tenant_access_token\/internal|records\/(?:search|batch_get))$/.test(pathname), `${method} ${pathname}`);
  }
});

test('a new Feishu project is public and the workbench can hide and republish it', async t => {
  const { start, request, json, post, setFixture } = await harness(t);
  const project = record('recCreated', { 项目名: '飞书新建项目', 发布: '2027-02-20' });
  await setFixture({ projects: [project], scenes: [] });
  await start();
  const preview = await post(integration + '/preview');
  await post(integration + '/bindings', { token: preview.token, scope: 'selected', choices: [
    { recordId: 'recCreated', action: 'create' } ] });
  const created = (await json('/api/data')).topics.find(topic => topic.feishuGantt?.recordId === 'recCreated');
  assert.equal(created.privateProject, false);
  const key = (await post('/api/settings/apikey')).apiKey;
  const current = async () => (await json('/api/data')).topics.find(topic => topic.id === created.id);
  const publicStatus = async () => (await request(`/api/public/topics/${created.id}`, { headers: { 'x-api-key': key } })).status;
  const onBoard = async () => (await json('/api/view/data', { admin: false })).topics.some(topic => topic.id === created.id);
  assert.equal(await publicStatus(), 200);
  assert.equal(await onBoard(), true);

  // A save without an explicit request keeps the current scope.
  await request(`/api/topic/${created.id}`, { method: 'POST', body: { ...created, privateProject: true } });
  assert.equal((await current()).privateProject, false);
  assert.equal(await publicStatus(), 200);

  // The workbench hides the project on purpose.
  await request(`/api/topic/${created.id}`, { method: 'POST', headers: { 'X-Pocket-Visibility': '1' },
    body: { ...(await current()), privateProject: true } });
  assert.equal((await current()).privateProject, true);
  assert.equal(await publicStatus(), 404);
  assert.equal(await onBoard(), false);

  // Later ordinary saves and a sync keep it hidden.
  await request(`/api/topic/${created.id}`, { method: 'POST', body: { ...(await current()), privateProject: false } });
  assert.equal((await current()).privateProject, true);
  await post(integration + '/sync');
  assert.equal((await current()).privateProject, true);
  assert.equal(await onBoard(), false);

  // The workbench publishes it again.
  await request(`/api/topic/${created.id}`, { method: 'POST', headers: { 'X-Pocket-Visibility': '1' },
    body: { ...(await current()), privateProject: false } });
  assert.equal((await current()).privateProject, false);
  assert.equal(await publicStatus(), 200);
  assert.equal(await onBoard(), true);
  const shown = (await json('/api/view/data', { admin: false })).topics.find(topic => topic.id === created.id);
  assert.equal(shown.title, '飞书新建项目');
  assert.equal(shown.feishuGantt, undefined);
});

test('a new Feishu record is created and bound on the next sync when the scope is all', async t => {
  const { start, json, post, setFixture } = await harness(t);
  const first = record('recFirst', { 项目名: '已绑定项目' });
  const added = record('recAdded', { 项目名: '影视飓风-户外挑战直播', 发布: '2027-01-31',
    老刀出发到达时间: '2027-01-28', 老刀离开时间: '2027-01-30' });
  const addedScene = scene('recAddedScene', '拍摄 2027-01-28 至 2027-01-30',
    '2027-01-28', '2027-01-30', 'recAdded');
  await setFixture({ projects: [first], scenes: [] });
  await start();
  const preview = await post(integration + '/preview');
  const applied = await post(integration + '/bindings', { token: preview.token, scope: 'all',
    choices: [{ recordId: 'recFirst', action: 'create' }] });
  assert.equal(applied.bindings.length, 1);

  await setFixture({ projects: [first, added], scenes: [addedScene] });
  const result = await post(integration + '/sync');
  assert.equal(result.lastResult.created, 1);
  const created = (await json('/api/data')).topics.find(topic => topic.feishuGantt?.recordId === 'recAdded');
  assert(created);
  assert.equal(created.privateProject, false);
  assert.deepEqual(created.feishuGantt.appearance, { start: '2027-01-28', end: '2027-01-30' });
  const shoot = created.productionSteps.find(step => step.key === 'fg_scene_recAddedScene');
  assert.deepEqual(Schedule.ranges(shoot), [{ start: '2027-01-28', end: '2027-01-30' }]);
});

test('the sync interval can be changed from the panel API and reports the next poll time', async t => {
  const { start, json, post, setFixture } = await harness(t);
  const project = record('recInterval', { 项目名: '间隔设置' });
  await setFixture({ projects: [project], scenes: [] });
  await start();
  const preview = await post(integration + '/preview');
  await post(integration + '/bindings', { token: preview.token, scope: 'selected', choices: [
    { recordId: 'recInterval', action: 'create' } ] });
  const initial = await json(integration + '/status');
  assert.equal(initial.enabled, false);
  assert.equal(initial.intervalMinutes, 10);
  assert.equal(initial.nextPollAt, null);

  const saved = await post(integration + '/config', { enabled: true, intervalMinutes: 15 });
  assert.equal(saved.enabled, true);
  assert.equal(saved.intervalMinutes, 15);
  assert.ok(Date.parse(saved.nextPollAt) > Date.now() + 14 * 60_000);
  assert.ok(Date.parse(saved.nextPollAt) <= Date.now() + 15 * 60_000 + 2000);

  const changed = await post(integration + '/config', { intervalMinutes: 5 });
  assert.equal(changed.enabled, true);
  assert.equal(changed.intervalMinutes, 5);
  assert.ok(Date.parse(changed.nextPollAt) <= Date.now() + 5 * 60_000 + 2000);

  for (const invalid of [0, 1441, 1.5, '10']) await post(integration + '/config', { intervalMinutes: invalid }, 400);
  const stored = await json('/api/data');
  assert.equal(stored.feishuGanttSync.intervalMinutes, 5);
});
