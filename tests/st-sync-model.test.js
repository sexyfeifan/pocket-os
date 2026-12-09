'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Schedule = require('../schedule');
const Workflow = require('../workflow');
const Staff = require('../staff-model');
const { buildPlan, listBindings } = require('../st-sync-model');

const source = 'https://scheduling.example.test';
const first = '2026-12-14';
const second = '2026-12-15';
const later = '2026-12-18';
const shoot = {
  key: 'shoot', name: '拍摄', done: true, skipped: false,
  startDate: first, endDate: second,
  segments: [{ start: first, end: first, label: '内景' }, { start: second, end: second, label: '外景' }]
};
const script = { key: 'script', name: '脚本', startDate: '2026-12-10', endDate: '2026-12-10', done: true };
const makeTopic = () => ({ id: 'topic', title: '已存在项目', publishDate: '2026-12-30', productionSteps: [script, shoot] });
const notice = (id, date, names = ['王导']) => ({
  id, source, date, label: '通告 ' + id, status: '已确认', projectCode: 'ST-1', roles: { director: names }
});
const assigned = Staff.normalize({
  revision: 1, people: [{ id: 'manual', name: '手填人员', roles: ['director'], active: true }],
  projects: { topic: { team: { director: ['manual'] }, days: { [first]: { manual: { director: ['manual'] }, imports: [] } }, bindings: [] } }
});

test('同一拍摄日集合保留原有分段标签，重复同步不重写名单或绑定', () => {
  const notices = [notice('a', first), notice('b', first, ['另一位导演']), notice('c', second)];
  const topic = makeTopic();
  const preview = buildPlan(topic, assigned, source, notices);
  assert.equal(preview.datesChanged, false);
  assert.equal(preview.staffChanged, true);
  assert.deepEqual(preview.after, [{ start: first, end: second }]);
  assert.strictEqual(preview.topic.productionSteps[1], shoot);
  assert.equal(assigned.people.length, 1);
  let nextId = 0;
  const applied = buildPlan(topic, assigned, source, notices, { freshId: () => 'person_' + ++nextId });
  assert.equal(applied.staff.projects.topic.days[first].imports.length, 2);
  assert.deepEqual(applied.staff.projects.topic.days[first].manual.director, ['manual']);
  const repeated = buildPlan(applied.topic, applied.staff, source, [...notices].reverse());
  assert.equal(repeated.datesChanged, false);
  assert.equal(repeated.staffChanged, false);
  assert.equal(repeated.bindingChanged, false);
});

test('隔天通告改期仅修改拍摄节点，迁移通告名单并保留旧日手填', () => {
  const base = buildPlan(makeTopic(), assigned, source, [notice('a', first), notice('b', second)]);
  const updated = buildPlan(base.topic, base.staff, source, [notice('a', later), notice('b', second)]);
  assert.deepEqual(updated.after, [{ start: second, end: second }, { start: later, end: later }]);
  assert.deepEqual(updated.addedDays, [later]);
  assert.deepEqual(updated.removedRanges, [{ start: first, end: first }]);
  assert.strictEqual(updated.topic.productionSteps[0], script);
  assert.equal(updated.topic.productionSteps[1].done, true);
  assert.equal(updated.topic.publishDate, base.topic.publishDate);
  assert.deepEqual(updated.staff.projects.topic.days[first], { manual: { director: ['manual'] }, imports: [] });
  assert.deepEqual(updated.staff.projects.topic.days[later].imports[0].assignments.director,
    base.staff.projects.topic.days[first].imports[0].assignments.director);
  assert.deepEqual(updated.personnel.find(row => row.noticeId === 'a').previousDates, [first]);
});

test('明确取消勾选只移除该通告的来源，手填、班底和其他导入仍保留', () => {
  const base = buildPlan(makeTopic(), assigned, source, [notice('a', first), notice('b', second)]);
  Staff.applyNotice(base.staff, 'topic', notice('outside', later, ['王导']), 'import', {}, () => 'outside-person');
  const updated = buildPlan(base.topic, base.staff, source, [notice('b', second)]);
  assert.deepEqual(updated.removedNotices.map(row => row.id), ['a']);
  assert.deepEqual(updated.personnel.find(row => row.removed).diff.removed, [{ role: 'director', name: '王导' }]);
  assert.equal(updated.staff.projects.topic.days[first].imports.length, 0);
  assert.deepEqual(updated.staff.projects.topic.days[first].manual.director, ['manual']);
  assert.deepEqual(updated.staff.projects.topic.team.director, ['manual']);
  assert.equal(updated.staff.projects.topic.days[later].imports[0].noticeId, 'outside');
});

test('识别历史通告并保护项目延期或其他来源的绑定', () => {
  const topic = makeTopic();
  topic.canboxImport = { sourceUrl: source, sourceRefs: ['campaign:old', 'notice:old'], dates: [first] };
  assert.deepEqual(listBindings(topic, source), [{ id: 'old', date: first, label: topic.title }]);
  assert.throws(() => buildPlan({ ...topic, projectDeferred: { at: '2026-12-01T00:00:00.000Z', reason: '' } },
    assigned, source, [notice('a', first)]), { status: 409 });
  assert.throws(() => buildPlan(topic, assigned, 'https://other.example.test', [notice('a', first)]), { status: 409 });
});

test('清除已取消的旧绑定时保留无法确认来源的原拍摄日期', () => {
  const topic = makeTopic();
  topic.canboxImport = { sourceUrl: source, sourceRefs: ['notice:old'], dates: [first] };
  const cleared = buildPlan(topic, assigned, source, [], { cancelledIds: new Set(['old']) });
  assert.equal(cleared.topic.canboxImport, undefined);
  assert.equal(cleared.datesChanged, false);
  assert.strictEqual(cleared.topic.productionSteps, topic.productionSteps);
  topic.canboxImport.sourceRefs.push('legacy:' + JSON.stringify([second, '历史通告']));
  assert.throws(() => buildPlan(topic, assigned, source, [], { cancelledIds: new Set(['old']) }), /确认所有原通告已取消/);
});

test('老刀出镜采用已确认通告的严格布尔字段并保留未知状态', () => {
  const normalize = (laodao, status = '已确认') => Staff.normalizeNotice({ id: 'notice', status, laodao }, source, first);
  assert.equal(normalize(true).laodao, true);
  assert.equal(normalize(false, '已完成').laodao, false);
  for (const [flag, status] of [['true', '已确认'], [true, '待确认'], [true, '取消'], [undefined, '已确认']]) {
    assert.equal(Object.hasOwn(normalize(flag, status), 'laodao'), false);
  }
  const topic = { ...makeTopic(), canboxImport: { sourceUrl: source, sourceRefs: ['notice:a'], laodao: true, dates: [first] } };
  assert.deepEqual(Staff.appearanceDates(topic, assigned.projects.topic), []);
  const unknown = buildPlan(topic, assigned, source, [notice('a', first)]);
  assert.equal(unknown.topic.canboxImport.laodao, true);
  assert.deepEqual(unknown.appearanceChanges, []);
  assert.deepEqual(Staff.appearanceDates(unknown.topic, unknown.staff.projects.topic), []);
  const explicitlyFalse = buildPlan(unknown.topic, unknown.staff, source, [{ ...notice('a', first), laodao: false }]);
  assert.equal(explicitlyFalse.topic.canboxImport.laodao, undefined);
  assert.equal(explicitlyFalse.topic.canboxImport.syncNotices[0].laodao, false);
  assert.equal(explicitlyFalse.appearanceChanged, true);
});

test('按通告 ID 更新出镜日期，聚合多条来源并撤下明确取消的标记', () => {
  const appear = (id, date) => ({ ...notice(id, date), laodao: true });
  const firstPlan = buildPlan(makeTopic(), assigned, source, [appear('a', first), appear('b', first), notice('c', second)]);
  assert.deepEqual(Staff.appearanceDates(firstPlan.topic, firstPlan.staff.projects.topic), [first]);
  assert.deepEqual(firstPlan.appearanceChanges.map(({ noticeId, before, after }) => [noticeId, before, after]),
    [['a', '', first], ['b', '', first]]);
  const unverified = buildPlan(firstPlan.topic, firstPlan.staff, source, [notice('a', first), appear('b', first), notice('c', second)]);
  assert.deepEqual(unverified.appearanceChanges, [{ noticeId: 'a', label: '通告 a', before: first, after: first, unverified: true }]);
  assert.deepEqual(Staff.appearanceDates(unverified.topic, unverified.staff.projects.topic), [first]);
  const moved = buildPlan(firstPlan.topic, firstPlan.staff, source,
    [appear('a', later), { ...notice('b', first), laodao: false }, notice('c', second)]);
  assert.deepEqual(Staff.appearanceDates(moved.topic, moved.staff.projects.topic), [later]);
  assert.deepEqual(moved.appearanceChanges.map(({ noticeId, before, after }) => [noticeId, before, after]),
    [['b', first, ''], ['a', first, later]]);
  const removed = buildPlan(moved.topic, moved.staff, source, [notice('c', second)]);
  assert.deepEqual(Staff.appearanceDates(removed.topic, removed.staff.projects.topic), []);
  assert.deepEqual(removed.appearanceChanges.map(({ noticeId, before, after }) => [noticeId, before, after]), [['a', later, '']]);
});

test('ST 省略岗位或出镜字段时保留已确认数据，明确空名单或否时撤下', () => {
  const normalize = (fields, date = first) => Staff.normalizeNotice({ id: 'a', status: '已确认', ...fields }, source, date);
  const known = buildPlan(makeTopic(), assigned, source, [normalize({ photographer: ['摄影甲'], laodao: true })]);
  const unknown = buildPlan(known.topic, known.staff, source, [normalize({ photographer: null })]);
  assert.deepEqual(unknown.personnel[0].retainedRoles, ['photographer']);
  assert.deepEqual(unknown.personnel[0].diff.removed, []);
  assert.deepEqual(unknown.staff, known.staff);
  assert.equal(unknown.bindingChanged, false);
  assert.equal(unknown.appearanceChanged, false);
  assert.deepEqual(Staff.appearanceDates(unknown.topic, unknown.staff.projects.topic), [first]);
  const moved = buildPlan(unknown.topic, unknown.staff, source, [normalize({}, later)]);
  assert.deepEqual(Staff.appearanceDates(moved.topic, moved.staff.projects.topic), [later]);
  assert.deepEqual(moved.staff.projects.topic.days[later].imports[0].sourceNames.photographer, ['摄影甲']);
  const rejected = buildPlan(moved.topic, moved.staff, source, [normalize({ photographer: [], laodao: false }, later)]);
  assert.deepEqual(rejected.personnel[0].diff.removed, [{ role: 'photographer', name: '摄影甲' }]);
  assert.deepEqual(Staff.appearanceDates(rejected.topic, rejected.staff.projects.topic), []);
  assert.deepEqual(rejected.staff.projects.topic.days[later].imports[0].assignments, {});
});

test('分别选定内外景节点，仅更新对应归属，隔天排期在公开视图保留', () => {
  const indoor = { key: 'indoor', name: '内景拍摄', startDate: second, endDate: second, orderRole: 'custom' };
  const topic = { ...makeTopic(), productionSteps: [script, { ...shoot, name: '外景拍摄' }, indoor] };
  const notices = [notice('outside', first), notice('inside1', second), notice('inside2', later)];
  assert.throws(() => buildPlan(topic, assigned, source, notices), /选择对应的拍摄节点/);
  assert.throws(() => buildPlan(topic, assigned, source, notices,
    { stepTargets: { inside1: 'script', inside2: 'indoor', outside: 'shoot' } }), /选择对应的拍摄节点/);
  const bound = buildPlan(topic, assigned, source, notices,
    { stepTargets: { inside1: 'indoor', inside2: 'indoor', outside: 'shoot' } });
  const indoorRanges = [{ start: second, end: second }, { start: later, end: later }];
  assert.deepEqual(bound.shootChanges.map(change => change.key), ['shoot', 'indoor']);
  assert.deepEqual(Schedule.ranges(bound.topic.productionSteps[2]), indoorRanges);
  assert.deepEqual(Schedule.ranges(Workflow.publicTopic(bound.topic).productionSteps[2]), indoorRanges);
  assert.deepEqual(bound.topic.canboxImport.syncNotices.map(notice => notice.stepKey), ['shoot', 'indoor', 'indoor']);
  const updated = buildPlan(bound.topic, bound.staff, source, [notice('outside', first), notice('inside1', first), notice('inside2', later)]);
  assert.strictEqual(updated.topic.productionSteps[1], bound.topic.productionSteps[1]);
  assert.deepEqual(Schedule.ranges(updated.topic.productionSteps[2]), [{ start: first, end: first }, { start: later, end: later }]);
  assert.equal(updated.shootChanges.filter(change => change.datesChanged)[0].key, 'indoor');
});
