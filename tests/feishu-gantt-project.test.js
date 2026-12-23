'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { mergeProject, unmanagedShootSteps } = require('../feishu-gantt-project');
const { DEFAULT_SOURCE } = require('../feishu-gantt-source');
const Schedule = require('../schedule');
const NodeOrder = require('../node-order');

const shootDate = { start: '2026-12-02', end: '2026-12-04' };
const revisedDate = { start: '2026-12-03', end: '2026-12-05' };
const firstScene = { recordId: 'recShoot', name: '拍摄 2026-12-02 至 2026-12-04', ...shootDate };

function topic(range = shootDate) {
  return { id: 'local-project', title: '北京烤鸭探店', productionSteps: [
    { key: 'shoot', name: '拍摄', startDate: range.start, endDate: range.end, done: false }
  ] };
}

function project(scenes = [firstScene]) {
  return { recordId: 'recProject', title: '北京-金星鸭', location: '', people: {}, appearance: null,
    publishDate: '', stages: [], scenes, linkedSceneIds: scenes.map(scene => scene.recordId) };
}

function merge(stored, incoming = project(), removableScenes = new Set()) {
  return mergeProject(stored, incoming, DEFAULT_SOURCE, stored.id, removableScenes);
}

function timeline(stored) {
  return stored.productionSteps.map(step => [step.key, step.name, Schedule.ranges(step)]);
}

test('consolidates an identical Feishu scene into the existing confirmed ST shoot', () => {
  const stored = topic();
  stored.productionSteps[0].done = true;
  stored.canboxImport = { syncNotices: [{ id: 'st-confirmed', status: '已确认', date: shootDate.start, stepKey: 'shoot' }] };
  const synced = merge(stored);

  assert.deepEqual(timeline(synced), [['shoot', '拍摄', [shootDate]]]);
  assert.equal(synced.productionSteps[0].done, true);
  assert.deepEqual(synced.canboxImport, stored.canboxImport);
  assert.deepEqual(synced.feishuGantt.sceneIds, [firstScene.recordId]);
  assert.deepEqual(merge(synced), synced);
});

test('uses the Feishu scene date for a confirmed shoot even when Pocket has a different ST date', () => {
  const stored = topic(revisedDate);
  stored.canboxImport = { syncNotices: [{ id: 'st-rescheduled', status: 'confirmed', date: revisedDate.start, stepKey: 'shoot' }] };
  const synced = merge(stored);

  assert.deepEqual(timeline(synced), [['shoot', '拍摄', [shootDate]]]);
  assert.deepEqual(synced.canboxImport, stored.canboxImport);
  assert.deepEqual(synced.feishuGantt.sceneIds, [firstScene.recordId]);
});

test('keeps named parallel shooting units with the same dates as separate steps', () => {
  const stored = topic();
  stored.productionSteps[0].name = '外景拍摄';
  const incoming = project([
    { recordId: 'recIndoor', name: '内景一组', ...shootDate },
    { recordId: 'recOutdoor', name: '外景二组', ...shootDate }
  ]);

  assert.deepEqual(timeline(merge(stored, incoming)), [
    ['shoot', '外景拍摄', [shootDate]],
    ['fg_scene_recIndoor', '内景一组', [shootDate]],
    ['fg_scene_recOutdoor', '外景二组', [shootDate]]
  ]);
});

test('updates a future generic plan once and restores the original range after verified deletion', () => {
  const original = { start: '2027-01-02', end: '2027-01-03' };
  const first = { start: '2027-01-04', end: '2027-01-05' };
  const rescheduled = { start: '2027-01-06', end: '2027-01-08' };
  const firstSync = merge(topic(original), project([{ ...firstScene, name: '拍摄', ...first }]));
  const updated = merge(firstSync, project([{ ...firstScene, name: '拍摄', ...rescheduled }]));

  assert.deepEqual(timeline(firstSync), [['shoot', '拍摄', [first]]]);
  assert.deepEqual(timeline(updated), [['shoot', '拍摄', [rescheduled]]]);
  const unverified = merge(updated, project([]));
  assert.deepEqual(timeline(unverified), [['shoot', '拍摄', [rescheduled]]]);
  assert.deepEqual(unverified.feishuGantt.sceneIds, [firstScene.recordId]);

  const deleted = merge(unverified, project([]), new Set([firstScene.recordId]));
  assert.deepEqual(timeline(deleted), [['shoot', '拍摄', [original]]]);
  assert.deepEqual(deleted.feishuGantt.sceneIds, []);
  assert.deepEqual(merge(deleted, project([])), deleted);
});

test('removes imported transit fields without changing user nodes or recreating the imports', () => {
  const stored = merge(topic(), project([]));
  const removed = [
    ['fg_stage_outbound', '去程'], ['fg_stage_return', '回程'], ['fg_stage_end', '结束日期']
  ];
  stored.feishuGantt.stageKeys = removed.map(([key]) => key);
  const custom = { key: 'custom_travel', name: '回程', startDate: shootDate.start, endDate: shootDate.start };
  stored.productionSteps.push(custom, ...removed.map(([key, name]) => ({ ...custom, key, name })));
  const incoming = { ...project([]), stages: removed.map(([key, name]) => ({
    key: key.slice('fg_stage_'.length), name, ...shootDate
  })) };
  const cleaned = merge(stored, incoming);

  assert.deepEqual(cleaned.feishuGantt.stageKeys, []);
  assert.deepEqual(cleaned.productionSteps, [stored.productionSteps[0], custom]);
  assert.deepEqual(merge(cleaned, incoming), cleaned);
});

test('repositions existing and newly imported milestones between the five fixed steps', () => {
  const fixed = ['script', 'shoot', 'acopy', 'bcopy', 'publish'];
  const node = key => ({ key, name: key, orderRole: 'original' });
  const local = { key: 'custom_review', name: '自定义审阅', orderRole: 'custom' };
  const stored = { ...topic(), productionSteps: [node('script'), local, node('shoot'), node('acopy'), node('bcopy'),
    node('outline'), node('publish')] };
  const stages = ['copywriting', 'recipe', 'outline', 'trial', 'rough_cut', 'visit_list'].map(key => ({ key, name: key, ...shootDate }));
  const upstream = { ...project([{ ...firstScene, name: '外景 A 组' }]), stages, publishDate: shootDate.end };
  const synced = merge(stored, upstream);
  const keys = NodeOrder.keys(synced.productionSteps);
  assert.deepEqual(keys, ['fg_stage_visit_list', 'outline', 'fg_stage_recipe', 'script', 'custom_review', 'fg_stage_trial',
    'shoot', 'fg_scene_recShoot', 'fg_stage_rough_cut', 'fg_stage_copywriting', 'acopy', 'bcopy', 'publish']);
  assert.deepEqual(keys.filter(key => fixed.includes(key)), fixed);
  assert.deepEqual(synced.productionSteps.find(step => step.key === local.key), local);
  assert.deepEqual(merge(synced, upstream), synced);
  assert.equal(NodeOrder.checkedSteps(stored.productionSteps, synced.productionSteps).error, 'invalid');
  assert.equal(NodeOrder.checkedSteps(stored.productionSteps, synced.productionSteps, {
    repositioned: new Set(['outline', 'script', 'shoot'])
  }).error, undefined);
  const swapped = [...synced.productionSteps];
  [swapped[3], swapped[6]] = [swapped[6], swapped[3]];
  assert.equal(NodeOrder.checkedSteps(stored.productionSteps, swapped, {
    repositioned: new Set(['outline', 'script', 'shoot'])
  }).error, 'invalid');

  const partial = { ...stored, productionSteps: [node('shoot'), node('bcopy'), node('publish')] };
  const filled = merge(partial, { ...upstream, stages: [...upstream.stages,
    { key: 'script', name: '脚本', ...shootDate }, { key: 'acopy', name: 'ACO', ...shootDate }] });
  assert.deepEqual(NodeOrder.keys(filled.productionSteps).filter(key => fixed.includes(key)), fixed);
});

test('keeps a manual publish date until Feishu provides one', () => {
  const publish = { key: 'publish', name: '发布', startDate: '2027-03-01', endDate: '2027-03-01' };
  const stored = { ...topic(), publishDate: '2027-03-01', productionSteps: [...topic().productionSteps, publish] };
  const first = merge(stored);
  assert.deepEqual(timeline(first).find(([key]) => key === 'publish'), ['publish', '发布', [{ start: '2027-03-01', end: '2027-03-01' }]]);
  assert.equal(first.publishDate, '2027-03-01');
  assert.equal(first.feishuGantt.publishManaged, false);
  assert.deepEqual(merge(first), first);

  const dated = merge(first, { ...project(), publishDate: '2027-03-05' });
  assert.equal(dated.publishDate, '2027-03-05');
  assert.equal(dated.feishuGantt.publishManaged, true);
  const cleared = merge(dated, project());
  assert.deepEqual(timeline(cleared).find(([key]) => key === 'publish'), ['publish', '发布', []]);
  assert.equal(cleared.publishDate, '');

  // A binding made before the flag existed stays managed by Feishu.
  const legacy = { ...stored, feishuGantt: { ...first.feishuGantt, publishManaged: undefined } };
  const legacyCleared = merge(legacy);
  assert.deepEqual(timeline(legacyCleared).find(([key]) => key === 'publish'), ['publish', '发布', []]);
  assert.equal(legacyCleared.publishDate, '');
});

test('retires the cooking and scout node types Feishu no longer provides', () => {
  const stored = merge(topic(), project([]));
  stored.productionSteps.push(
    { key: 'fg_stage_cooking', name: '做菜', startDate: '2026-12-07', endDate: '2026-12-09' },
    { key: 'fg_stage_scout_list', name: '探点清单', startDate: '2026-12-01', endDate: '2026-12-01' }
  );
  stored.feishuGantt.stageKeys.push('fg_stage_cooking', 'fg_stage_scout_list');
  const synced = merge(stored, project([]));

  assert.deepEqual(synced.productionSteps.map(step => step.key), ['shoot']);
  assert.deepEqual(synced.feishuGantt.stageKeys, []);
});

test('corrects a completed main shoot and shows 补充拍摄 scenes under the 拍摄 name', () => {
  const stored = topic();
  stored.productionSteps[0].done = true;
  const incoming = project([
    { ...firstScene, name: '拍摄 2026-12-02 至 2026-12-04' },
    { recordId: 'recExtra', name: '补充拍摄 2026-12-21 至 2026-12-22',
      start: '2026-12-21', end: '2026-12-22' }
  ]);
  const synced = merge(stored, incoming);
  const dates = new Map(timeline(synced).map(([key, name, ranges]) => [key, { name, ranges }]));

  assert.deepEqual(dates.get('shoot'), { name: '拍摄', ranges: [shootDate] });
  assert.deepEqual(dates.get('fg_scene_recExtra'), { name: '拍摄',
    ranges: [{ start: '2026-12-21', end: '2026-12-22' }] });
  assert.equal(dates.has('fg_scene_recShoot'), false);
  assert.equal(synced.productionSteps.find(step => step.key === 'shoot').done, true);
});

test('corrects a renamed main shoot and reports manual shoot nodes the scene table cannot replace', () => {
  const stored = topic();
  stored.productionSteps[0].name = '外景拍摄';
  stored.productionSteps.push(
    { key: 'custom_indoor', name: '内景拍摄', startDate: '2026-12-14', endDate: '2026-12-18' }
  );
  const incoming = project([{ ...firstScene, name: '拍摄 2026-12-13 至 2026-12-17',
    start: '2026-12-13', end: '2026-12-17' }]);
  const synced = merge(stored, incoming);

  assert.deepEqual(timeline(synced).find(([key]) => key === 'shoot'),
    ['shoot', '拍摄', [{ start: '2026-12-13', end: '2026-12-17' }]]);
  assert.equal(synced.productionSteps.some(step => step.key.startsWith('fg_scene_')), false);
  assert.deepEqual(unmanagedShootSteps(synced).map(step => step.key), ['custom_indoor']);
});

test('falls back to 拍摄开始/拍摄结束 only for a project without scene rows', () => {
  const fallback = { start: '2027-01-04', end: '2027-01-07' };
  const stored = topic({ start: '2026-12-28', end: '2026-12-30' });
  const synced = merge(stored, { ...project([]), shootFallback: fallback });

  assert.deepEqual(timeline(synced), [['shoot', '拍摄', [fallback]]]);
  assert.equal(synced.productionSteps.filter(step => step.key === 'shoot').length, 1);
  assert.deepEqual(unmanagedShootSteps(synced), []);

  // The scene table still wins when both sources are present.
  const both = merge(stored, { ...project([{ ...firstScene, ...shootDate }]), shootFallback: fallback });
  assert.deepEqual(timeline(both).find(([key]) => key === 'shoot'), ['shoot', '拍摄', [shootDate]]);

  // A scene that disappears falls back to the table field instead of
  // resurrecting the old pre-sync date kept for undo.
  const bound = merge(topic({ start: '2026-12-09', end: '2026-12-16' }), incomingWithScene());
  const recovered = merge(bound, { ...project([]), shootFallback: fallback }, new Set([firstScene.recordId]));
  assert.deepEqual(timeline(recovered), [['shoot', '拍摄', [fallback]]]);
});

function incomingWithScene() {
  return project([{ ...firstScene, name: '拍摄 2026-12-02 至 2026-12-04' }]);
}
