'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const firstDay = '2026-12-10';
const secondDay = '2026-12-11';
const gapDay = '2026-12-12';
const lastDay = '2026-12-13';
const movedDay = '2026-12-17';
const authorization = password => 'Basic ' + Buffer.from('test:' + password).toString('base64');
const adminPassword = 'test-pocket-admin';
const viewPassword = 'test-pocket-viewer';
const sourcePassword = 'test-plan-b';
const version = staff => ({ revision: staff.revision, epoch: staff.epoch });

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}

async function setup(t, { recoverPending = false, extraSteps = [], bulk = false } = {}) {
  const rows = {
    [firstDay]: [
      { id: 'notice_main', name: '拍摄主组', status: '已确认', advertiserNo: 'B-101', location: '一号摄影棚',
        startTime: '09:00', endTime: '11:00', director: '同名导演' },
      { id: 'notice_other', name: '同日补拍组', status: 'confirmed', location: '二号摄影棚', audio: '录音乙' }
    ],
    [secondDay]: [{ id: 'notice_next', name: '次日通告', status: '已完成', director: '导演丙' }],
    [gapDay]: [{ id: 'notice_pending', name: '待确认通告', status: '待确认' }],
    [lastDay]: [{ id: 'notice_last', name: '后续通告', status: '已确认', photographer: '摄影丁' }]
  };
  let fullScans = 0;
  const source = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname !== '/api/schedules' || request.headers['x-admin-password'] !== sourcePassword) {
      response.statusCode = 401;
      return response.end();
    }
    const from = url.searchParams.get('startDate'), to = url.searchParams.get('endDate');
    response.setHeader('Content-Type', 'application/json');
    if (bulk && !from && !to) {
      fullScans += 1;
      // The complete history no longer fits the readable size.
      return response.end(JSON.stringify({ '2000-01-01': [{ id: 'padding', name: 'x'.repeat(2 * 1024 * 1024 + 1024), status: '已确认' }] }));
    }
    response.end(JSON.stringify(Object.fromEntries(Object.entries(rows)
      .filter(([date]) => (!from || from <= date) && (!to || date <= to)))));
  });
  t.after(() => new Promise(resolve => source.close(resolve)));
  const sourceUrl = await listen(source);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'pocket-st-sync-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const topicPath = id => path.join(directory, 'topics', id + '.json');
  const statePath = path.join(directory, 'app_state.json');
  await fs.mkdir(path.join(directory, 'topics'));
  const originalSteps = [
    { key: 'script', name: '脚本', startDate: '2026-12-01', endDate: '2026-12-01', orderRole: 'original' },
    { key: 'shoot', name: '拍摄', startDate: firstDay, endDate: secondDay, done: true, orderRole: 'original' },
    ...extraSteps,
    { key: 'publish', name: '发布', startDate: '2026-12-20', endDate: '2026-12-20', orderRole: 'original' }
  ];
  await fs.writeFile(topicPath('alpha'), JSON.stringify({
    id: 'alpha', title: '已存在项目', projectCode: 'B-101', _version: 7, publishDate: '2026-12-20',
    productionSteps: originalSteps, notes: { [firstDay]: '手填备注' }
  }));
  await fs.writeFile(topicPath('beta'), JSON.stringify({ id: 'beta', title: '另一项目', productionSteps: [] }));
  const person = (id, name, roles) => ({ id, name, roles, active: true });
  await fs.writeFile(statePath, JSON.stringify({ settings: {
    canbox: { url: sourceUrl }, staff: { revision: 1, people: [
      person('hand-written', '手填制片', ['production']),
      person('director-a', '同名导演', ['director']),
      person('director-b', '同名导演', ['director'])
    ], projects: { alpha: {
      team: { production: ['hand-written'] },
      days: { [firstDay]: { manual: { production: ['hand-written'] }, imports: [] } }, bindings: []
    } } }
  } }));
  const journalPath = path.join(directory, '.st-sync-pending.json');
  if (recoverPending) {
    const topic = JSON.parse(await fs.readFile(topicPath('alpha'), 'utf8'));
    const state = JSON.parse(await fs.readFile(statePath, 'utf8'));
    topic._version += 1;
    topic.productionSteps.find(step => step.key === 'shoot').endDate = lastDay;
    state.settings.staff.revision += 1;
    state.settings.staff.projects.alpha.bindings = [
      { source: sourceUrl, noticeId: 'notice_last', date: lastDay, label: '后续通告', projectCode: '' }
    ];
    await fs.writeFile(journalPath, JSON.stringify({ topic, state }));
    await fs.writeFile(topicPath('alpha'), JSON.stringify(topic));
  }
  const probe = http.createServer();
  const base = await listen(probe);
  await new Promise(resolve => probe.close(resolve));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: path.resolve(__dirname, '..'), stdio: 'ignore',
    env: { ...process.env, PORT: new URL(base).port, POCKET_OS_DATA_DIR: directory,
      POCKET_OS_PASSWORD: adminPassword, POCKET_OS_VIEW_PASSWORD: viewPassword }
  });
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const stopped = once(child, 'exit');
    child.kill();
    await stopped;
  });
  async function request(route, method = 'GET', body, password = adminPassword) {
    const response = await fetch(base + route, { method,
      headers: { 'Content-Type': 'application/json', Authorization: authorization(password) },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    return { status: response.status, body: await response.json().catch(() => null) };
  }
  let ready = false;
  for (let attempt = 0; attempt < 100 && !ready; attempt++) {
    ready = (await request('/api/staff').catch(() => null))?.status === 200;
    if (!ready) await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.ok(ready, 'Pocket OS test server did not start');
  const sync = (action, body, id = 'alpha', password) => request(
    '/api/staff/projects/' + id + '/st-sync/' + action, 'POST', { password: sourcePassword, ...body }, password);
  const savedTopic = async () => JSON.parse(await fs.readFile(topicPath('alpha'), 'utf8'));
  return { rows, sync, request, savedTopic, originalSteps, sourceUrl, journalPath,
    fullScans: () => fullScans, setBulk: value => { bulk = value; } };
}

const ok = result => {
  assert.equal(result.status, 200, JSON.stringify(result.body));
  return result.body;
};
const selected = ['notice_main', 'notice_other', 'notice_next', 'notice_last'];
const mappings = { notice_main: { director: { 同名导演: 'director-b' } } };
const wholeRange = { from: firstDay, to: lastDay };
const range = (start, end = start) => ({ start, end });

test('按日多选合并同日并保留隔天，预览同名对应，绑定已有项目及保留手填名单', async t => {
  const { rows, sync, request, savedTopic, originalSteps, sourceUrl } = await setup(t);
  assert.equal((await sync('notices', wholeRange, 'alpha', viewPassword)).status, 403);
  assert.equal((await sync('notices', { from: firstDay, to: '2029-01-01' })).status, 400);
  assert.equal((await sync('notices', { ...wholeRange, source: 'https://old-st.example.test' })).status, 409);
  assert.equal((await sync('preview', { noticeIds: selected, source: 'https://old-st.example.test' })).status, 409);
  const listing = ok(await sync('notices', wholeRange));
  assert.equal(listing.source, sourceUrl);
  assert.equal(listing.connected, true);
  assert.deepEqual(listing.selectedIds, []);
  assert.deepEqual(listing.notices.filter(notice => notice.date === firstDay).map(notice => notice.id),
    ['notice_other', 'notice_main']);
  const firstNotice = listing.notices.find(notice => notice.id === 'notice_main');
  assert.equal(firstNotice.location, '一号摄影棚');
  assert.equal(firstNotice.endTime, '11:00');
  assert.equal(firstNotice.match, 'project-code');
  assert.deepEqual(firstNotice.matchReasons, ['项目号一致', '与已排拍摄日期重合']);
  assert.deepEqual(listing.recommendations, [
    { label: '拍摄主组', projectCode: 'B-101', noticeIds: ['notice_main'], reviewRequired: false }
  ]);
  assert.equal((await savedTopic())._version, 7);
  assert.equal(listing.notices.find(notice => notice.id === 'notice_pending').selectable, false);
  assert.equal(listing.notices.find(notice => notice.id === 'notice_next').selectable, true);
  assert.equal((await sync('preview', { noticeIds: ['notice_pending'] })).status, 409);
  assert.equal((await sync('preview', { noticeIds: ['notice_main', 'notice_main'] })).status, 400);

  const preview = ok(await sync('preview', { noticeIds: selected }));
  assert.deepEqual(preview.after, [range(firstDay, secondDay), range(lastDay)]);
  assert.deepEqual(preview.addedDays, [lastDay]);
  assert.equal(preview.datesChanged, true);
  assert.deepEqual(preview.personnel.find(row => row.noticeId === 'notice_main').requiresMapping[0].people.map(person => person.id),
    ['director-a', 'director-b']);
  assert.equal((await savedTopic())._version, 7);
  assert.equal((await sync('apply', { token: preview.token })).status, 400);
  assert.equal((await savedTopic())._version, 7);

  const applied = ok(await sync('apply', { token: preview.token, mappings }));
  assert.equal(applied.topic.id, 'alpha');
  assert.equal(applied.topic._version, 8);
  assert.equal(applied.topic.publishDate, '2026-12-20');
  assert.deepEqual(applied.topic.notes, { [firstDay]: '手填备注' });
  assert.deepEqual(applied.topic.productionSteps.filter(step => step.key !== 'shoot'),
    originalSteps.filter(step => step.key !== 'shoot'));
  assert.deepEqual(applied.topic.scheduleHistory.at(-1).changes.map(change => change.key), ['shoot']);
  assert.equal(applied.topic.canboxImport.syncNotices.length, 4);
  const dayRoster = applied.staff.projects.alpha.days[firstDay];
  assert.deepEqual(dayRoster.manual, { production: ['hand-written'] });
  assert.equal(dayRoster.imports.length, 2);
  assert.deepEqual(dayRoster.imports.find(item => item.noticeId === 'notice_main').assignments.director, ['director-b']);
  assert.deepEqual(applied.staff.projects.alpha.team, { production: ['hand-written'] });
  assert.equal((await sync('apply', { token: preview.token })).status, 409);
  assert.equal((await sync('preview', { noticeIds: ['notice_main'] }, 'beta')).status, 409);

  const unlink = await request('/api/staff/projects/alpha/bindings', 'DELETE',
    { ...version(applied.staff), source: sourceUrl, date: firstDay, noticeId: 'notice_main' });
  assert.equal(unlink.status, 409);
  const idMove = rows[firstDay].shift();
  rows[movedDay] = [idMove];
  const narrow = ok(await sync('notices', { from: secondDay, to: secondDay }));
  assert.deepEqual([...narrow.selectedIds].sort(), [...selected].sort());
  const movedNotice = narrow.notices.find(notice => notice.id === idMove.id);
  assert.equal(movedNotice.date, movedDay);
  assert.ok(movedNotice.matchWarnings.includes(`通告已从 ${firstDay} 改期至 ${movedDay}`));
  assert.ok(narrow.recommendations.some(item => item.noticeIds.includes(idMove.id)));
  const projectB = '/api/staff/projects/beta/';
  const legacyPreview = ok(await request(projectB + 'preview', 'POST', { date: movedDay, noticeId: idMove.id, password: sourcePassword }));
  assert.equal((await request(projectB + 'apply', 'POST', { ...version(applied.staff), token: legacyPreview.token, action: 'bind' })).status, 409);

  const movePreview = ok(await sync('preview', { noticeIds: selected }));
  assert.deepEqual(movePreview.after, [range(firstDay, secondDay), range(lastDay), range(movedDay)]);
  const moved = ok(await sync('apply', { token: movePreview.token }));
  assert.deepEqual(moved.staff.projects.alpha.days[firstDay].manual, dayRoster.manual);
  assert.deepEqual(moved.staff.projects.alpha.days[firstDay].imports.map(item => item.noticeId), ['notice_other']);
  assert.deepEqual(moved.staff.projects.alpha.days[movedDay].imports[0].assignments.director, ['director-b']);

  assert.equal((await sync('disconnect', { topicVersion: moved.topic._version - 1 })).status, 409);
  const disconnected = ok(await sync('disconnect', { topicVersion: moved.topic._version, topicEpoch: null }));
  assert.equal(disconnected.topic.canboxImport, undefined);
  assert.equal(disconnected.datesChanged, false);
  assert.deepEqual(disconnected.topic.productionSteps, moved.topic.productionSteps);
  assert.deepEqual(disconnected.topic.scheduleHistory, moved.topic.scheduleHistory);
  assert.deepEqual(disconnected.staff.projects.alpha.days, moved.staff.projects.alpha.days);
  assert.deepEqual(disconnected.staff.projects.alpha.bindings, []);
});

test('多拍摄节点由用户确认，所有已绑定通告取消时才清理来源排期', async t => {
  const indoor = { key: 'inside', name: '内景拍摄', orderRole: 'custom', startDate: secondDay, endDate: secondDay };
  const { rows, sync, request } = await setup(t, { extraSteps: [indoor] });
  const ids = ['notice_main', 'notice_next', 'notice_last'];
  const clearing = { noticeIds: [], clearCancelled: true };
  assert.deepEqual(ok(await sync('notices', wholeRange)).shootTargets, [
    { key: 'shoot', name: '拍摄' }, { key: 'inside', name: '内景拍摄' }
  ]);
  assert.equal((await sync('preview', { noticeIds: ids })).status, 400);
  assert.equal((await sync('preview', { noticeIds: ids, stepTargets: { notice_main: 'script' } })).status, 400);
  const preview = ok(await sync('preview', { noticeIds: ids,
    stepTargets: { notice_main: 'shoot', notice_next: 'inside', notice_last: 'inside' } }));
  assert.deepEqual(preview.shootChanges.find(row => row.key === 'inside').after, [range(secondDay), range(lastDay)]);
  const applied = ok(await sync('apply', { token: preview.token, mappings }));
  const topicBefore = applied.topic;
  assert.deepEqual(topicBefore.canboxImport.syncNotices.map(notice => notice.stepKey), ['shoot', 'inside', 'inside']);
  const view = ok(await request('/api/view/data', 'GET', undefined, viewPassword));
  assert.deepEqual(view.topics.find(row => row.id === 'alpha').productionSteps.find(step => step.key === 'inside').segments,
    [range(secondDay), range(lastDay)]);

  const edited = { ...topicBefore, productionSteps: topicBefore.productionSteps.map(step => step.key !== 'inside' ? step : ({
    ...step, endDate: movedDay, segments: [...step.segments, { ...range(movedDay), label: '手填补拍' }]
  })) };
  ok(await request('/api/topic/alpha', 'POST', edited));
  const lastNotice = rows[lastDay][0];
  rows[firstDay][0].status = '已取消';
  rows[secondDay][0].status = 'canceled';
  delete rows[lastDay];
  assert.equal(ok(await sync('notices', wholeRange)).canClearCancelled, false);
  assert.equal((await sync('preview', clearing)).status, 409);

  rows[lastDay] = [{ ...lastNotice, status: '已取消' }];
  assert.equal(ok(await sync('notices', wholeRange)).canClearCancelled, true);
  const clearPreview = ok(await sync('preview', clearing));
  assert.equal(clearPreview.clearCancelled, true);
  assert.deepEqual(clearPreview.shootChanges.find(row => row.key === 'shoot').after, []);
  assert.deepEqual(clearPreview.shootChanges.find(row => row.key === 'inside').after, [range(movedDay)]);
  rows[lastDay] = [lastNotice];
  assert.equal((await sync('apply', { token: clearPreview.token })).status, 409);
  rows[lastDay][0].status = '已取消';
  const verified = ok(await sync('preview', clearing));
  const saved = ok(await sync('apply', { token: verified.token }));
  assert.equal(saved.topic.canboxImport, undefined);
  assert.deepEqual(saved.topic.productionSteps.find(step => step.key === 'inside').segments, [
    { ...range(movedDay), label: '手填补拍' }
  ]);
  assert.equal(saved.topic.productionSteps.find(step => step.key === 'shoot').cleared, true);
  assert.deepEqual(saved.staff.projects.alpha.days, { [firstDay]: { manual: { production: ['hand-written'] }, imports: [] } });
  assert.deepEqual(saved.staff.projects.alpha.team, { production: ['hand-written'] });
  assert.deepEqual(saved.staff.projects.alpha.bindings, []);
});

test('同日更新仅写人员，重试无变化不重写，ST 或 Pocket 修改后拒绝旧预览', async t => {
  const { rows, sync, request, savedTopic } = await setup(t);
  const ids = ['notice_main', 'notice_other', 'notice_next'];
  const firstPreview = ok(await sync('preview', { noticeIds: ids }));
  assert.equal(firstPreview.datesChanged, false);
  const firstApply = ok(await sync('apply', { token: firstPreview.token, mappings }));
  assert.equal(firstApply.bindingChanged, true);
  assert.deepEqual(firstApply.topic.scheduleHistory, []);
  const before = await savedTopic();

  let preview = ok(await sync('preview', { noticeIds: ids }));
  rows[firstDay][1].audio = '改期前调整录音';
  assert.equal((await sync('apply', { token: preview.token })).status, 409);
  assert.deepEqual(await savedTopic(), before);
  assert.equal(ok(await request('/api/staff')).revision, firstApply.staff.revision);

  preview = ok(await sync('preview', { noticeIds: ids }));
  assert.equal(preview.datesChanged, false);
  assert.equal(preview.staffChanged, true);
  const crewOnly = ok(await sync('apply', { token: preview.token }));
  assert.equal(crewOnly.staffChanged, true);
  assert.equal(crewOnly.bindingChanged, false);
  assert.equal(crewOnly.staff.revision, firstApply.staff.revision + 1);
  assert.deepEqual(crewOnly.topic, before);

  preview = ok(await sync('preview', { noticeIds: ids }));
  const identical = ok(await sync('apply', { token: preview.token }));
  assert.deepEqual(identical, { ...crewOnly, staffChanged: false });

  preview = ok(await sync('preview', { noticeIds: ids }));
  ok(await request('/api/topic/alpha', 'POST', { ...before, title: '另一设备改标题' }));
  assert.equal((await sync('apply', { token: preview.token })).status, 409);
  assert.equal((await savedTopic()).title, '另一设备改标题');

  delete rows[secondDay];
  const listing = ok(await sync('notices', wholeRange));
  const missing = listing.notices.find(notice => notice.id === 'notice_next');
  assert.equal(missing.selectable, false);
  assert.equal(missing.status, 'missing');
  assert.ok(listing.selectedIds.includes('notice_next'));
  assert.equal((await sync('preview', { noticeIds: ids })).status, 409);
  preview = ok(await sync('preview', { noticeIds: ids.filter(id => id !== 'notice_next') }));
  assert.deepEqual(preview.removedNotices.map(notice => notice.id), ['notice_next']);
  assert.deepEqual(preview.removedRanges, [range(secondDay)]);
  const removed = ok(await sync('apply', { token: preview.token }));
  assert.equal(removed.staff.projects.alpha.days[secondDay], undefined);
  assert.deepEqual(removed.staff.projects.alpha.days[firstDay].manual, { production: ['hand-written'] });
});

test('中断后启动会补齐尚未写入的人员和关联，沿用已保存的拍摄版本', async t => {
  const { request, savedTopic, journalPath } = await setup(t, { recoverPending: true });
  const topic = await savedTopic();
  assert.equal(topic._version, 8);
  assert.equal(topic.productionSteps.find(step => step.key === 'shoot').endDate, lastDay);
  const staff = ok(await request('/api/staff'));
  assert.equal(staff.revision, 2);
  assert.equal(staff.projects.alpha.bindings[0].noticeId, 'notice_last');
  assert.deepEqual(staff.projects.alpha.days[firstDay].manual, { production: ['hand-written'] });
  await assert.rejects(fs.access(journalPath), { code: 'ENOENT' });
});

test('已有绑定时只读取相关日期范围，通告改到范围外才回退全量', async t => {
  const { rows, sync, fullScans, setBulk } = await setup(t);
  const preview = ok(await sync('preview', { noticeIds: selected }));
  ok(await sync('apply', { token: preview.token, mappings }));
  setBulk(true);
  const listing = ok(await sync('notices', wholeRange));
  assert.deepEqual([...listing.selectedIds].sort(), [...selected].sort());
  const again = ok(await sync('preview', { noticeIds: selected }));
  ok(await sync('apply', { token: again.token, mappings }));
  assert.equal(fullScans(), 0);
  const moved = rows[firstDay].shift();
  rows['2028-01-05'] = [moved];
  const failed = await sync('notices', wholeRange);
  assert.equal(failed.status, 502);
  assert.match(failed.body.error, /超出可读取大小/);
  assert.equal(fullScans(), 1);
  setBulk(false);
  const found = ok(await sync('notices', wholeRange));
  assert.equal(found.notices.find(notice => notice.id === moved.id).date, '2028-01-05');
});
