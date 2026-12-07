'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Schedule = require('../schedule');
const Order = require('../node-order');
const { mergeTopic, sameTopicContent } = require('../sync-merge');

function versions() {
  const steps = Schedule.blankSteps([
    { key: 'script', name: '脚本', color: '#AAAAAA' },
    { key: 'shoot', name: '拍摄', color: '#BBBBBB' },
    { key: 'publish', name: '发布', color: '#CCCCCC' }
  ]);
  Schedule.setRanges(steps[0], [{start: '2026-12-01', end: '2026-12-02'}]);
  Schedule.setRanges(steps[1], [
    {start: '2026-12-05', end: '2026-12-06'},
    {start: '2026-12-09', end: '2026-12-09'}
  ]);
  Schedule.setRanges(steps[2], [{start: '2026-12-15', end: '2026-12-15'}]);
  const base = {
    id: 'example', _version: 8, title: '示例项目', productionSteps: steps,
    notes: {'2026-12-01': '核对物料', '2026-12-15': '发布前验收'},
    publishDate: '2026-12-15', projectStatus: 'normal', scheduleConfirmed: true
  };
  return [base, structuredClone(base), {...structuredClone(base), _version: 9}];
}

test('合并不同节点、日期备注和服务器绑定，保留分段与人工状态', () => {
  const [base, local, server] = versions();
  Schedule.move(local.productionSteps[1], '2026-12-10', 1);
  local.notes['2026-12-03'] = '携带滤镜';
  server.productionSteps[0].done = true;
  server.notes['2026-12-15'] = '已验收';
  server.feishuBinding = { workItem: 'latest' };
  server.scheduleHistory = [{ version: 9 }];
  const { topic, conflicts } = mergeTopic(base, local, server);
  assert.deepEqual(conflicts, []);
  assert.equal(topic._version, 9);
  assert.deepEqual(Schedule.ranges(topic.productionSteps[1]), [
    {start: '2026-12-05', end: '2026-12-06'},
    {start: '2026-12-10', end: '2026-12-10'}
  ]);
  assert.equal(topic.productionSteps[0].done, true);
  assert.deepEqual(topic.notes, {...base.notes, '2026-12-03': '携带滤镜', '2026-12-15': '已验收'});
  assert.deepEqual(topic.feishuBinding, server.feishuBinding);
  assert.deepEqual(topic.scheduleHistory, server.scheduleHistory);
  assert.equal(topic.scheduleConfirmed, false);
  assert.equal(local.productionSteps[0].done, false);
  assert.equal(server.productionSteps[1].segments[1].start, '2026-12-09');
});

test('同一节点与同一天的备注要分开选择，删除备注不会被当成空字符串', () => {
  const [base, local, server] = versions();
  Schedule.move(local.productionSteps[1], '2026-12-10', 1);
  server.productionSteps[1].exception = { kind: 'paused', reason: '待协调' };
  delete local.notes['2026-12-01'];
  server.notes['2026-12-01'] = '接收新物料';
  server.category = '合作';
  const plan = mergeTopic(base, local, server);
  assert.equal(plan.topic, undefined);
  assert.deepEqual(plan.conflicts.map(row => row.id), ['note:2026-12-01', 'step:shoot']);
  assert.equal(mergeTopic(base, local, server, {'step:shoot': 'server'}).topic, undefined);
  const { topic } = mergeTopic(base, local, server, {'note:2026-12-01': 'local', 'step:shoot': 'server'});
  assert(!Object.hasOwn(topic.notes, '2026-12-01'));
  assert.deepEqual(topic.productionSteps[1], server.productionSteps[1]);
  assert.equal(topic.category, '合作');
});

test('发布节点与项目发布日期作为一项冲突处理', () => {
  const [base, local, server] = versions();
  Schedule.move(local.productionSteps[2], '2026-12-16');
  Schedule.syncPublish(local);
  Schedule.move(server.productionSteps[2], '2026-12-18');
  Schedule.syncPublish(server);
  const plan = mergeTopic(base, local, server);
  assert.deepEqual(plan.conflicts.map(row => row.id), ['step:publish']);
  const { topic } = mergeTopic(base, local, server, {'step:publish': 'local'});
  assert.equal(topic.productionSteps[2].startDate, '2026-12-16');
  assert.equal(topic.publishDate, '2026-12-16');
});

test('节点结构或顺序改变时按整组排期确认，保留独立的资料更改', () => {
  const [base, local, server] = versions();
  local.productionSteps.splice(1, 1);
  Schedule.move(server.productionSteps[1], '2026-12-10', 1);
  local.projectCode = 'EX-47';
  assert.deepEqual(mergeTopic(base, local, server).conflicts.map(row => row.id), ['schedule']);
  const { topic } = mergeTopic(base, local, server, { schedule: 'server' });
  assert.deepEqual(topic.productionSteps, server.productionSteps);
  assert.equal(topic.projectCode, local.projectCode);
});

test('自加节点移动与另一设备改期按节点标识合并，不会覆盖同一节点的日期', () => {
  const [base, local, server] = versions();
  const review = { key:'custom_review', name:'内景拍摄', color:'#AABBCC', orderRole:'custom' };
  Schedule.setRanges(review, [{ start:'2026-12-14', end:'2026-12-18' }]);
  for (const topic of [base, local, server]) topic.productionSteps.push(structuredClone(review));
  assert(Order.moveStep(local.productionSteps, review.key, 'shoot'));
  Schedule.move(server.productionSteps[3], '2026-12-20');
  const { topic, conflicts } = mergeTopic(base, local, server);
  assert.deepEqual(conflicts, []);
  assert.deepEqual(Order.keys(topic.productionSteps), ['script', review.key, 'shoot', 'publish']);
  assert.equal(topic.productionSteps[1].startDate, '2026-12-20');
  assert.equal(topic.productionSteps[1].orderRole, 'custom');
  assert.equal(topic.scheduleConfirmed, true);
});

test('新增未排节点与普通编辑合并，保留已确认的日期', () => {
  const [base, local, server] = versions();
  Order.insertStep(local.productionSteps, { key:'custom_new', name:'补拍待定', orderRole:'custom', cleared:true }, undefined, 'publish');
  server.title = '另一设备改名';
  const { topic, conflicts } = mergeTopic(base, local, server);
  assert.deepEqual(conflicts, []);
  assert.equal(topic.title, '另一设备改名');
  assert.equal(topic.productionSteps[2].key, 'custom_new');
  assert.equal(topic.scheduleConfirmed, true);
});

test('项目延期和恢复可与其他设备的排期修改合并', () => {
  const deferral = { at: '2026-12-07T00:00:00.000Z', reason: '等待外部确认' };
  const [base, local, server] = versions();
  local.projectDeferred = deferral;
  Schedule.move(server.productionSteps[1], '2026-12-10', 1);
  const deferred = mergeTopic(base, local, server);
  assert.deepEqual(deferred.conflicts, []);
  assert.deepEqual(deferred.topic.projectDeferred, deferral);
  assert.deepEqual(deferred.topic.productionSteps, server.productionSteps);
  assert.equal(deferred.topic.publishDate, base.publishDate);

  const nextBase = deferred.topic;
  const resumeLocal = structuredClone(nextBase);
  delete resumeLocal.projectDeferred;
  const nextServer = { ...structuredClone(nextBase), _version: nextBase._version + 1 };
  nextServer.notes['2026-12-11'] = '另一端更新';
  const resumed = mergeTopic(nextBase, resumeLocal, nextServer);
  assert.deepEqual(resumed.conflicts, []);
  assert(!Object.hasOwn(resumed.topic, 'projectDeferred'));
  assert.deepEqual(resumed.topic.notes, nextServer.notes);
});

test('确认状态只用于实际核对过的日期，未改日期的双方合并保留确认', () => {
  const [base, local, server] = versions();
  local.category = '合作';
  assert.equal(mergeTopic(base, local, server).topic.scheduleConfirmed, true);
  base.scheduleConfirmed = false;
  server.scheduleConfirmed = false;
  local.scheduleConfirmed = true;
  Schedule.move(server.productionSteps[1], '2026-12-10', 1);
  const { topic } = mergeTopic(base, local, server);
  assert.equal(topic.scheduleConfirmed, false);
});

test('同一变化只保留一次，忽略对象键顺序和服务器历史变更', () => {
  const [base, local, server] = versions();
  local.notes = {'2026-12-15': '发布前验收', '2026-12-01': '已核对'};
  server.notes['2026-12-01'] = '已核对';
  const { topic } = mergeTopic(base, local, server);
  assert(sameTopicContent(topic, server));
  assert(sameTopicContent(topic, {...server, updatedAt: 'later', scheduleHistory: [{server: true}]}));
});

test('没有可靠基线、恢复后的数据和其他设备删除均禁止自动写回', () => {
  const [base, local, server] = versions();
  assert.equal(mergeTopic(undefined, local, server).reason, 'no-base');
  assert.equal(mergeTopic(base, {...local, _version: 6}, server).reason, 'no-base');
  assert.equal(mergeTopic(base, local, {...server, _syncEpoch: 'restored'}).reason, 'no-base');
  assert.equal(mergeTopic(base, local, null).reason, 'deleted');
});

test('未知数据由服务器版本保留，存在本机未知字段修改时需要人工确认', () => {
  const [base, local, server] = versions();
  server.futureExtension = { settings: ['kept'] };
  local.projectCode = 'EX-48';
  assert.deepEqual(mergeTopic(base, local, server).topic.futureExtension, server.futureExtension);
  local.futureExtension = { settings: ['changed'] };
  assert.equal(mergeTopic(base, local, server).reason, 'unknown-fields');
});

test('没有发布节点的旧项目保留独立发布日期，旧格式备注按整组预览', () => {
  const [base, local, server] = versions();
  for (const topic of [base, local, server]) {
    topic.productionSteps.pop();
    topic.notes = { legacy: '旧格式' };
  }
  local.publishDate = '2026-12-23';
  local.notes.legacy = '本机变更';
  server.notes.legacy = '另一台设备变更';
  assert.deepEqual(mergeTopic(base, local, server).conflicts.map(row => row.id), ['notes']);
  const { topic } = mergeTopic(base, local, server, { notes: 'server' });
  assert.equal(topic.publishDate, '2026-12-23');
  assert.deepEqual(topic.notes, server.notes);
});
