'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ImportModel = require('../import-model');
const NodeOrder = require('../node-order');
const Schedule = require('../schedule');
const Workflow = require('../workflow');
const fixture = require('./import-fixture');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

test('普通保存继续校验项目号、广告、渠道、横竖屏和历史文档链接', () => {
  assert.doesNotThrow(() => ImportModel.businessFieldsValid(fixture().fields));
  assert.doesNotThrow(() => ImportModel.businessFieldsValid({
    projectCode: '', formats: null, advertising: '', outlineDocument: 'https://example.invalid/outline'
  }));
  for (const [fields, label] of [
    [{ projectCode: 'x'.repeat(101) }, /项目号/],
    [{ advertising: false }, /广告项目/],
    [{ formats: ['方形'] }, /横竖屏/],
    [{ platforms: [''] }, /发布平台/],
    [{ cooperationPlatforms: '抖音' }, /合作渠道/],
    [{ scriptDocument: 'javascript:alert(1)' }, /HTTPS/]
  ]) assert.throws(() => ImportModel.businessFieldsValid(fields), label);
});

test('普通保存保留旧飞书历史和甘特图来源，并拒绝客户端注入绑定', () => {
  const { source, nodes } = fixture();
  const existing = {
    feishuBinding: { source, nodeStates: nodes },
    integrationHistory: [{ kind: 'import', at: source.fetchedAt }],
    integrationReceipts: ['receipt-example'],
    feishuGantt: { recordId: 'gantt-example' }
  };
  const attempted = { title: '本地编辑', feishuBinding: { source: {} }, feishuGantt: null, integrationHistory: [] };
  ImportModel.protectedMetadata(existing, attempted);
  assert.deepEqual(attempted, { ...existing, title: '本地编辑' });
  assert.notStrictEqual(attempted.feishuBinding, existing.feishuBinding);
  ImportModel.protectedMetadata(null, attempted);
  assert.deepEqual(attempted, { title: '本地编辑' });
});

test('项目业务字段继续可编辑，历史资料只读显示并转义旧来源文本', () => {
  const { source } = fixture();
  const topic = {
    id: 'local', title: '本地项目', productionSteps: [], projectCode: '<img src=x>',
    formats: [], platforms: ['团队官网'], cooperationPlatforms: ['抖音', '合作方自有渠道'],
    outlineDocument: 'https://example.invalid/outline', scriptDocument: 'javascript:evil()',
    feishuBinding: { source, nodeStates: [{ sourceName: '<svg onload=alert(1)>', ranges: [], status: 'doing' }] },
    integrationHistory: [{ kind: 'import', at: source.fetchedAt }]
  };
  const saves = [];
  const context = vm.createContext({
    URL, PocketWorkflow: Workflow, PocketNodeOrder: NodeOrder, PocketSchedule: Schedule,
    PLATFORMS: ['抖音', '小红书'], CATEGORIES: ['内容'],
    appState: { topics: [topic] }, _topicConflicts: new Map(), scheduleHistory: new Map(), escapeHtml, shortTime: () => '',
    workflowEditorHtml: () => '', workflowHistoryHtml: () => '',
    markUpdated() {}, saveData() { saves.push(structuredClone(topic)); }, logAction() {}, renderAll() {}
  });
  vm.runInContext(read('editor.js'), context);
  const inline = read('index.html');
  vm.runInContext(inline.slice(inline.indexOf('  function togglePlatform('), inline.indexOf('  function toggleFormat(')), context);
  const html = vm.runInContext('projectEditorHtml(appState.topics[0])', context);
  const [primary, reference] = html.split('<details id="project-reference" class="accordion-row project-reference" data-remember>');
  assert.match(primary, /项目号<input[^>]+value="&lt;img src=x&gt;"/);
  assert.match(primary, /data-platform="团队官网"[^>]*aria-pressed="true"/);
  assert.match(reference, /原合作渠道<\/dt><dd>抖音、合作方自有渠道/);
  assert.match(reference, /href="https:\/\/example\.invalid\/outline"/);
  assert.match(reference, /旧飞书导入记录/);
  assert.match(reference, /&lt;svg/);
  assert.doesNotMatch(reference, /<svg|href="javascript:|从飞书导入|解除绑定/);
  vm.runInContext("editProjectBusinessField('local', 'projectCode', ' DEMO-002 '); editProjectBusinessField('local', 'advertising', '有广告'); togglePlatform('local','抖音'); togglePlatform('local','抖音')", context);
  assert.equal(topic.projectCode, 'DEMO-002');
  assert.equal(topic.advertising, '有广告');
  assert.deepEqual(topic.platforms, ['团队官网']);
  assert.deepEqual(topic.cooperationPlatforms, ['抖音', '合作方自有渠道']);
  assert.equal(saves.length, 4);
});
