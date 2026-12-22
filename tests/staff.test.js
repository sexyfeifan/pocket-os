'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const Staff = require('../staff-model');
const Schedule = require('../schedule');

const day = '2026-12-12';
const nextDay = '2026-12-13';
const designer = 'legacy-designer';
const credentials = password => 'Basic ' + Buffer.from('team:' + password).toString('base64');
const admin = credentials('test-personnel-admin');
const viewer = credentials('test-personnel-viewer');
const legacyKey = 'example-staff-legacy-test';
const originalTopic = {
  id: 'alpha', title: '项目 A', projectCode: 'PLANB-1',
  preparationTasks: [{ id: 'old', text: '历史准备事项', done: false }],
  canboxImport: { director: '不公开的旧导演', design: '不公开的旧设计', editing: '不公开的剪辑',
    color: '不公开的调色', location: '示例场地' },
  productionSteps: [{ key: 'script', name: '脚本', startDate: '2026-12-01', endDate: '2026-12-01' }],
  _version: 7
};
const sourceRows = {
  [day]: [
    { id: 'notice1', name: '现场通告', advertiserNo: 'PLANB-1', startTime: '10:00', status: '已确定',
      director: '同名导演、第二位导演', audio: '录音师', design: '新通告的旧岗位' },
    { id: 'other1', name: '另一个通告', advertiserNo: 'UNRELATED' }
  ],
  [nextDay]: [{ id: 'notice2', name: '第二天', advertiserNo: 'PLANB-1', director: '当天导演',
    customFields: { director: '之前的导演名单', custom_123_1: '当天剪辑', custom_123_3: '不匹配的人员' },
    legacyFields: { custom_123_2: ['当天调色'] } }]
};
let child, location, temporary, source;
const seenDates = [];
let roleSettingsAvailable = true, roleSettingsCalls = 0;

const request = async (route, method = 'GET', body = null, auth = admin, extras = {}) => {
  const headers = { ...extras };
  if (auth) headers.Authorization = auth;
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch(location + route, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: response.status, body: await response.json().catch(() => null) };
};
const version = staff => ({ revision: staff.revision, epoch: staff.epoch });
const add = async (staff, name, roles) => {
  const result = await request('/api/staff/people', 'PUT', { ...version(staff), name, roles });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  return result.body;
};
const noticeRequest = (topic, operation, payload) => request('/api/staff/projects/' + topic + '/' + operation, 'POST', payload);
let staff, first;

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}

test.before(async () => {
  source = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const from = url.searchParams.get('startDate'), to = url.searchParams.get('endDate');
    if (url.pathname === '/api/settings' && req.headers['x-admin-password'] === 'test-planb-password') {
      roleSettingsCalls += 1;
      if (!roleSettingsAvailable) {
        res.statusCode = 503;
        return res.end();
      }
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ roleCategories: [{ key: 'custom_123_1', label: '剪辑' }, { key: 'custom_123_2', label: '调色' },
        { key: 'custom_123_3', label: '剪片' }] }));
    }
    if (url.pathname !== '/api/schedules' || !from || from !== to || req.headers['x-admin-password'] !== 'test-planb-password') {
      res.statusCode = 401;
      return res.end();
    }
    seenDates.push(from);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ [from]: sourceRows[from] || [] }));
  });
  const url = await listen(source);
  temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'pocket-staff-test-'));
  await fs.mkdir(path.join(temporary, 'topics'));
  await fs.writeFile(path.join(temporary, 'topics', 'alpha.json'), JSON.stringify(originalTopic));
  await fs.writeFile(path.join(temporary, 'topics', 'beta.json'), JSON.stringify({ id: 'beta', title: '项目 B', productionSteps: [] }));
  const oldImport = { source: url, noticeId: 'notice2', date: nextDay, label: '第二天', projectCode: 'PLANB-1',
    assignments: { design: [designer] }, sourceNames: { design: ['历史设计人员'] } };
  await fs.writeFile(path.join(temporary, 'app_state.json'), JSON.stringify({
    settings: { theme: 'beige-light', apiKey: legacyKey, canbox: { url }, projectTemplates: [{ id: 'old', name: '历史模板', steps: [], tasks: ['保留'] }],
      staff: { revision: 1, people: [{ id: designer, name: '历史设计人员', roles: ['design'], active: true }],
        projects: { alpha: { team: { design: [designer] }, days: { [day]: { manual: { design: [designer] }, imports: [] },
          [nextDay]: { manual: {}, imports: [oldImport] } }, bindings: [] } } } }
  }));
  const probe = http.createServer();
  location = await listen(probe);
  await new Promise(resolve => probe.close(resolve));
  child = spawn(process.execPath, ['server.js'], { cwd: path.resolve(__dirname, '..'), stdio: 'ignore',
    env: { ...process.env, PORT: new URL(location).port, POCKET_OS_DATA_DIR: temporary,
      POCKET_OS_PASSWORD: 'test-personnel-admin', POCKET_OS_VIEW_PASSWORD: 'test-personnel-viewer' } });
  for (let i = 0; i < 100; i++) {
    const ready = await request('/api/staff').catch(() => null);
    if (ready?.status === 200) { staff = ready.body; return; }
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  throw new Error('staff test server did not start');
});

test.after(async () => {
  if (child?.exitCode === null && child.signalCode === null) { const exited = once(child, 'exit'); child.kill(); await exited; }
  if (source) await new Promise(resolve => source.close(resolve));
  if (temporary) await fs.rm(temporary, { recursive: true, force: true });
});

test('手填复用、同名区分、跨岗位履历、过期拒绝和公开数据隔离', async () => {
  assert.deepEqual(staff.roles.map(role => [role.key, role.label]), [['director', '导演'], ['production', '制片'],
    ['photographer', '摄影'], ['audio', '声音'], ['rd', '研发'], ['operational', '运营'], ['business', '商务'],
    ['editing', '剪辑'], ['color', '调色']]);
  assert.deepEqual(staff.legacyRoles, [{ key: 'design', label: '设计' }]);
  const old = version(staff);
  staff = await add(staff, '同名导演', ['director']);
  first = staff.personId;
  staff = await add(staff, '同名导演', ['color', 'editing']);
  const second = staff.personId;
  assert.notEqual(first, second);
  assert.equal((await request('/api/staff/people', 'PUT', { ...version(staff), name: '新设计人员', roles: ['design'] })).status, 400);
  assert.equal((await request('/api/staff/projects/alpha', 'PUT', {
    ...version(staff), assignments: { design: [first] }
  })).status, 400);
  const stale = await request('/api/staff/people', 'PUT', { ...old, name: '过期写入' });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.snapshot.revision, staff.revision);
  const team = await request('/api/staff/projects/alpha', 'PUT', {
    ...version(staff), assignments: { director: [first, second, first], audio: [first], editing: [second], color: [second] }
  });
  assert.equal(team.status, 200, JSON.stringify(team.body));
  staff = team.body;
  assert.deepEqual(staff.projects.alpha.team, { director: [first, second], audio: [first], editing: [second], color: [second], design: [designer] });
  assert.deepEqual(staff.people.find(person => person.id === first).roles, ['director', 'audio']);
  assert.deepEqual(staff.people.find(person => person.id === designer).roles, ['design']);
  const pending = [{ id: 'new_example', name: '临时填写的制片' }];
  const discarded = await request('/api/staff/projects/alpha', 'PUT', {
    ...version(staff), newPeople: pending, assignments: staff.projects.alpha.team
  });
  assert.equal(discarded.status, 400);
  assert.equal((await request('/api/staff')).body.people.length, 3);
  const created = await request('/api/staff/projects/alpha', 'PUT', {
    ...version(staff), newPeople: pending, assignments: { ...staff.projects.alpha.team, production: ['new_example'] }
  });
  assert.equal(created.status, 200);
  staff = created.body;
  const producer = staff.people.find(person => person.name === '临时填写的制片');
  assert.notEqual(producer.id, 'new_example');
  assert.deepEqual(producer.roles, ['production']);
  assert.deepEqual(staff.projects.alpha.team.production, [producer.id]);

  assert.equal((await request('/api/staff', 'GET', null, null)).status, 401);
  assert.equal((await request('/api/staff', 'GET', null, viewer)).status, 403);
  for (const route of ['/admin/timeline', '/staff-ui.js', '/staff-ui.css']) {
    assert.equal((await request(route, 'GET', null, viewer)).status, 403);
    assert.equal((await request(route, 'GET', null, null)).status, 401);
  }
  const internalView = await fetch(location + '/admin/timeline', { headers: { Authorization: admin } });
  assert.equal(internalView.status, 200);
  assert.equal(internalView.headers.get('cache-control'), 'no-store');
  assert.match(await internalView.text(), /<script defer src="\/staff-ui\.js"><\/script>/);
  const publicView = await fetch(location + '/view', { headers: { Authorization: viewer } });
  assert.doesNotMatch(await publicView.text(), /\/staff-ui\.js/);
  const publicReply = await request('/api/view/data', 'GET', null, viewer);
  assert.equal(publicReply.status, 200);
  assert.doesNotMatch(JSON.stringify(publicReply.body), /同名导演|不公开的旧导演/);
  const adminData = await request('/api/data');
  assert.equal(Object.hasOwn(adminData.body.settings, 'staff'), false);
  const oldDetail = await request('/api/public/topics/alpha', 'GET', null, null, { 'x-api-key': legacyKey });
  assert.equal(oldDetail.status, 200);
  assert.doesNotMatch(JSON.stringify(oldDetail.body), /不公开的|示例场地/);
  assert.equal(Object.hasOwn(oldDetail.body, 'canboxImport'), false);
  assert.equal(oldDetail.body.id, 'alpha');
});

test('Plan B 按日绑定、同名确认、重复去重、改期差异及手工来源独立保留', async () => {
  let result = await request('/api/staff/projects/alpha', 'PUT', { ...version(staff), date: day, assignments: { director: [first] } });
  assert.equal(result.status, 200);
  staff = result.body;

  const query = { date: day, password: 'test-planb-password' };
  const listed = await noticeRequest('alpha', 'notices', query);
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.body.notices.map(notice => notice.match), ['project-code', 'other']);
  assert.deepEqual(listed.body.notices[0].roles.director, ['同名导演', '第二位导演']);
  assert.deepEqual(listed.body.notices[0].roles.audio, ['录音师']);
  assert.equal(listed.body.notices[0].roles.design, undefined);
  assert.equal(roleSettingsCalls, 0);
  const preview = async (project = 'alpha', date = day, noticeId = 'notice1') => {
    const result = await noticeRequest(project, 'preview', { ...query, date, noticeId });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    return result.body;
  };
  const apply = (review, action = 'import', mapping, project = 'alpha') => noticeRequest(project, 'apply', {
    ...version(staff), token: review.token, action, password: query.password, ...(mapping ? { mapping } : {})
  });

  let review = await preview();
  assert.equal(review.requiresMapping[0].role, 'director');
  result = await apply(review, 'bind');
  assert.equal(result.status, 200);
  staff = result.body;
  assert.equal(staff.projects.alpha.bindings[0].noticeId, 'notice1');
  assert.equal(staff.projects.alpha.days[day].imports.length, 0);
  const beta = (await request('/api/data')).body.topics.find(topic => topic.id === 'beta');
  const duplicateLegacy = await request('/api/topic/beta', 'POST', { ...beta,
    canboxImport: { sourceUrl: listed.body.source, sourceRefs: ['notice:notice1'] }
  });
  assert.equal(duplicateLegacy.status, 409);
  assert.equal(duplicateLegacy.body.error, 'canbox-already-bound');

  review = await preview();
  assert.equal((await apply(review)).status, 400);
  result = await apply(review, 'import', { director: { 同名导演: first } });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  staff = result.body;
  const firstSaved = version(staff);
  const director = staff.projects.alpha.days[day].imports[0].assignments.director;
  assert.equal(director[0], first);
  assert.equal(director.length, 2);
  assert.equal(staff.projects.alpha.days[day].manual.director[0], first);
  const unchanged = await apply(await preview());
  assert.equal(unchanged.status, 200);
  assert.deepEqual(version(unchanged.body), firstSaved);
  assert.equal(unchanged.body.projects.alpha.days[day].imports.length, 1);
  assert.equal((await apply(await preview('beta'), 'bind', undefined, 'beta')).status, 409);

  result = await apply(await preview('alpha', nextDay, 'notice2'));
  assert.equal(result.status, 200);
  staff = result.body;
  assert.equal(staff.projects.alpha.days[nextDay].imports[0].noticeId, 'notice2');
  const nextImport = staff.projects.alpha.days[nextDay].imports[0];
  assert.deepEqual(nextImport.assignments.design, [designer]);
  assert.deepEqual(nextImport.sourceNames, { design: ['历史设计人员'], director: ['当天导演'], editing: ['当天剪辑'], color: ['当天调色'] });
  assert.ok(roleSettingsCalls > 0);

  roleSettingsAvailable = false;
  const partial = await preview('alpha', nextDay, 'notice2');
  assert.deepEqual(partial.notice.roles, { director: ['当天导演'] });
  assert.deepEqual(partial.notice.unavailableRoles, ['production', 'photographer', 'audio', 'rd', 'operational', 'business', 'editing', 'color']);
  assert.deepEqual(partial.diff.removed, []);
  result = await apply(partial);
  roleSettingsAvailable = true;
  assert.equal(result.status, 200);
  staff = result.body;
  assert.deepEqual(staff.projects.alpha.days[nextDay].imports[0], nextImport);

  sourceRows[day] = sourceRows[day].filter(item => item.id !== 'notice1');
  review = await preview();
  assert.equal(review.notice.status, 'missing');
  assert.equal(review.diff.removed.length, 3);
  result = await apply(review);
  assert.equal(result.status, 200);
  staff = result.body;
  assert.deepEqual(staff.projects.alpha.days[day].imports[0].assignments, {});
  assert.deepEqual(staff.projects.alpha.days[day].manual, { director: [first], design: [designer] });
  assert.equal(staff.projects.alpha.days[nextDay].imports.length, 1);
  assert.ok(seenDates.includes(nextDay));
  assert.deepEqual((await request('/api/data')).body.topics.find(topic => topic.id === 'alpha'), originalTopic);
});

test('单日通告导入保存出镜来源，标记改期、明确否和取消时不误记人员或排期', async () => {
  const earlier = '2026-12-17';
  const later = '2026-12-20';
  const topicId = 'beta';
  const noticeId = 'appearance_notice';
  const password = 'test-planb-password';
  const topic = (await request('/api/data')).body.topics.find(row => row.id === topicId);
  sourceRows[earlier] = [{ id: noticeId, name: '出镜通告', status: '已确认', laodao: true }];
  const reviewApply = async (date, action = 'import') => {
    const review = await noticeRequest(topicId, 'preview', { date, noticeId, password });
    assert.equal(review.status, 200, JSON.stringify(review.body));
    const save = await noticeRequest(topicId, 'apply', { ...version(staff), token: review.body.token, action, password });
    assert.equal(save.status, 200, JSON.stringify(save.body));
    staff = save.body;
    return review.body;
  };
  const dates = () => Staff.appearanceDates(topic, staff.projects[topicId]);
  await reviewApply(earlier, 'bind');
  assert.deepEqual(dates(), []);
  assert.deepEqual((await reviewApply(earlier)).appearanceChange, { before: '', after: earlier });
  assert.deepEqual(dates(), [earlier]);
  assert.deepEqual(staff.projects[topicId].days[earlier].imports[0].assignments, {});

  sourceRows[later] = sourceRows[earlier];
  delete sourceRows[earlier];
  assert.deepEqual((await reviewApply(later)).appearanceChange, { before: earlier, after: later });
  assert.deepEqual(dates(), [later]);
  assert.equal(staff.projects[topicId].days[earlier].imports[0].laodao, true);

  sourceRows[later][0].laodao = false;
  assert.deepEqual((await reviewApply(later)).appearanceChange, { before: later, after: '' });
  assert.equal(staff.projects[topicId].days[later].imports[0].laodao, false);
  assert.deepEqual(dates(), []);
  sourceRows[later][0].laodao = true;
  await reviewApply(later);
  assert.deepEqual(dates(), [later]);
  sourceRows[later][0].status = '取消';
  assert.deepEqual((await reviewApply(later)).appearanceChange, { before: later, after: '' });
  assert.deepEqual(dates(), []);
  assert.equal(staff.projects[topicId].days[later].imports[0].laodao, undefined);
  assert.deepEqual((await request('/api/data')).body.topics.find(row => row.id === topicId).productionSteps, topic.productionSteps);
});

test('按日导入会重新读取上游通告并拒绝保存预览之后的旧名单', async () => {
  const date = '2026-12-21';
  const noticeId = 'preview_freshness';
  const password = 'test-planb-password';
  const upstream = { id: noticeId, name: '重新核对通告', status: '已确认', director: '预览前导演' };
  sourceRows[date] = [upstream];
  const preview = () => noticeRequest('beta', 'preview', { date, noticeId, password });
  const apply = token => noticeRequest('beta', 'apply', { ...version(staff), token, action: 'import', password });
  const old = await preview();
  assert.equal(old.status, 200);
  assert.deepEqual(old.body.notice.roles.director, ['预览前导演']);
  upstream.director = '最新导演';
  const stale = await apply(old.body.token);
  assert.equal(stale.status, 409);
  assert.match(stale.body.error, /通告已更新/);
  assert.deepEqual((await request('/api/staff')).body, staff);

  const refreshed = await preview();
  assert.equal(refreshed.status, 200);
  const saved = await apply(refreshed.body.token);
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  staff = saved.body;
  const importRecord = staff.projects.beta.days[date].imports[0];
  assert.deepEqual(importRecord.sourceNames.director, ['最新导演']);
  const persisted = await fs.readFile(path.join(temporary, 'app_state.json'), 'utf8');
  assert(!persisted.includes(password));
});

test('备份恢复带走人员档案和旧字段，旧快照保留现有人名及幸存项目的分工', async () => {
  const backup = (await request('/api/export')).body;
  const saved = backup.settings.staff;
  assert.equal(saved.people.length, staff.people.length);
  assert.equal(backup.settings.projectTemplates[0].tasks[0], '保留');
  const oldBackup = structuredClone(backup);
  delete oldBackup.settings.staff;
  assert.equal((await request('/api/data', 'POST', oldBackup)).status, 200);
  const older = (await request('/api/staff')).body;
  assert.notEqual(older.epoch, staff.epoch);
  assert.deepEqual(older.projects.alpha.team, staff.projects.alpha.team);
  assert.equal((await request('/api/data', 'POST', backup)).status, 200);
  const restored = (await request('/api/staff')).body;
  assert.deepEqual(restored.people, saved.people);
  assert.deepEqual(restored.projects, saved.projects);
  const bad = structuredClone(backup);
  bad.settings.staff.projects.alpha.team = { director: ['missing-id'] };
  assert.equal((await request('/api/data', 'POST', bad)).status, 400);
  assert.deepEqual((await request('/api/staff')).body, restored);
});

test('同日通告按来源分别显示岗位和姓名，兼容手动安排、汇总名单和历史来源', async () => {
  const state = Staff.normalize();
  const source = 'https://planb.example.test';
  let personId = 0;
  const freshId = () => `person_${++personId}`;
  const importNotice = (date, row) => Staff.applyNotice(state, 'alpha',
    Staff.normalizeNotice({ name: '拍摄通告', status: '已确认', ...row }, source, date), 'import', {}, freshId);

  importNotice(day, { id: 'crewB', director: '陈导', startTime: '13:00' });
  importNotice(day, { id: 'crewA', director: '王导、刘导', startTime: '08:00', endTime: '12:00', location: 'A 棚' });
  importNotice(day, { id: 'crewC', director: '周导', startTime: '13:00' });
  importNotice(nextDay, { id: 'crewD', director: '第四组导演' });
  Staff.setAssignments(state, 'alpha', day, { director: [state.people[0].id] }, [], freshId);

  const topic = { id: 'alpha', canboxImport: { sourceUrl: source,
    syncNotices: [{ id: 'crewA', date: day }, { id: 'crewD', date: nextDay, startTime: '09:00', location: 'B 棚' }] } };
  const data = { ...Staff.normalize(JSON.parse(JSON.stringify(state))), roles: Staff.roles, legacyRoles: Staff.legacyRoles };
  const savedNotice = data.projects.alpha.days[day].imports.find(item => item.noticeId === 'crewA');
  assert.deepEqual([savedNotice.startTime, savedNotice.endTime, savedNotice.location], ['08:00', '12:00', 'A 棚']);
  data.projects.alpha.bindings = data.projects.alpha.bindings.filter(item => item.noticeId !== 'crewC');

  const target = { dataset: { staffProject: 'alpha' }, querySelector: () => null };
  const context = vm.createContext({ PocketSchedule: Schedule, fetch: async () => ({ ok: true, json: async () => data }),
    CustomEvent: class {}, document: { addEventListener() {}, dispatchEvent() {}, getElementById: () => target } });
  vm.runInContext(await fs.readFile(path.resolve(__dirname, '../staff-ui.js'), 'utf8'), context);
  const staffUI = context.PocketStaffUI;
  staffUI.init({ getProject: () => topic });
  await staffUI.load();
  const staffForDate = structuredClone(staffUI.projectStaff('alpha', day, day));
  assert.deepEqual(staffForDate.days.map(item => item.date), [day]);
  assert.deepEqual(staffForDate.days[0].roles[0].people, ['陈导', '王导', '刘导', '周导']);
  assert.deepEqual(staffForDate.days[0].groups.map(group => [group.label, group.roles[0].people]), [
    ['拍摄通告 · 08:00–12:00 · A 棚', ['王导', '刘导']],
    ['拍摄通告 · 13:00 · 通告 1', ['陈导']],
    ['拍摄通告 · 13:00 · 通告 2', ['周导']],
    ['手动安排', ['陈导']]
  ]);
  assert.equal(staffUI.projectStaff('alpha', nextDay, nextDay).days[0].groups[0].label, '拍摄通告 · 09:00 · B 棚');
  assert.doesNotMatch(staffUI.projectHtml(topic), /关联通告|从通告导入人员/);
  assert.equal(typeof staffUI.openPersonnelImport, 'function');
  staffUI.renderProject('alpha');
  assert.match(target.innerHTML, /<dt>导演<\/dt><dd>王导<\/dd><\/div><div><dt>导演<\/dt><dd>刘导<\/dd>/);
  assert.match(target.innerHTML, /历史人员通告来源 · 1 条/);
  assert.match(target.innerHTML, /data-notice="crewB">核对并更新人员/);
  assert.doesNotMatch(target.innerHTML, /data-notice="crew[ACD]"/);
  await staffUI.load();
});

test('通告岗位名单在拆分前就拒绝超大输入', () => {
  const source = 'https://st.example.test';
  assert.throws(() => Staff.normalizeNotice({ id: 'big', director: '甲'.repeat(5000) }, source, day), { status: 502 });
  assert.throws(() => Staff.normalizeNotice({ id: 'many', director: Array.from({ length: 201 }, (_, index) => '人员' + index) }, source, day), { status: 502 });
  assert.throws(() => Staff.normalizeNotice({ id: 'wide', director: Array.from({ length: 50 }, () => '甲'.repeat(200)) }, source, day), { status: 502 });
  assert.deepEqual(Staff.normalizeNotice({ id: 'ok', director: '甲、乙、甲' }, source, day).roles.director, ['甲', '乙']);
});
