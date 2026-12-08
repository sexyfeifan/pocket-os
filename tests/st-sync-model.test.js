'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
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
