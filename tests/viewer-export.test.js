const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Schedule = require('../schedule');
const Workflow = require('../workflow');
const Timeline = require('../timeline');

const source = fs.readFileSync(path.join(__dirname, '..', 'viewer-export.js'), 'utf8');

function exportDialog(topics) {
  const handlers = {};
  const fields = Object.fromEntries(['from', 'to', 'layout'].map(name => [name, { value: '' }]));
  const props = [];
  const action = { value: 'download' };
  const form = {
    elements: { namedItem: name => fields[name] },
    querySelectorAll: () => [action],
    addEventListener: (key, handler) => { handlers[key] = handler; }
  };
  const dialog = {
    open: false,
    querySelector: selector => selector === 'form' ? form : { addEventListener() {} },
    showModal() { this.open = true; }
  };
  const elements = { 'export-image-dialog': dialog };
  const context = {
    PocketSchedule: Schedule, PocketWorkflow: { ...Workflow, day: () => '2026-12-07' }, PocketTimeline: Timeline,
    document: {
      getElementById: name => elements[name] ||= {},
      addEventListener: (key, handler) => { handlers[key] = handler; },
      createElement: () => ({ click() {}, remove() {} }),
      body: { append() {} }
    },
    window: Object.fromEntries(['PocketScheduleImage', 'PocketSchedulePanorama'].map((name, index) => [
      name, { render: async data => { props.push({ ...data, layout: index ? 'panorama' : 'table' }); return new Blob(['PNG']); } }
    ])),
    URL: { createObjectURL: () => 'blob:test', revokeObjectURL() {} },
    setTimeout() {}, topics
  };
  vm.runInNewContext(source + '\nPocketScheduleImageExport.bind({projects: () => topics, projectScoped: () => false});', context);
  return {
    fields, props,
    open(layout) {
      dialog.open = false;
      handlers.click({ target: { closest: () => ({ dataset: { scheduleImageLayout: layout } }) } });
    },
    submit() { return handlers.submit({ submitter: action, preventDefault() {} }); }
  };
}

test('默认从完成的前置节点到发片后最后一项，并同时列出未排和不适用节点', async () => {
  const project = {
    id: 'p', title: '示例', publishDate: '2027-01-10',
    notes: { '2026-10-01': '范围外的早期备注', '2026-12-12': '范围内的备注', '2027-03-01': '范围外的后期备注' },
    productionSteps: [
      { key: 'script', name: '脚本', done: true, startDate: '2026-11-23', endDate: '2026-11-24' },
      { key: 'shoot', name: '拍摄', startDate: '2026-12-13', endDate: '2026-12-14' },
      { key: 'review', name: '结案', startDate: '2027-01-11', endDate: '2027-01-22' },
      { key: 'aco', name: '初剪', cleared: true },
      { key: 'bco', name: '复剪', skipped: true, startDate: '2027-04-01', endDate: '2027-04-01' }
    ]
  };
  const exportUI = exportDialog([project]);
  exportUI.open();
  assert.equal(exportUI.fields.from.value, '2026-11-23');
  assert.equal(exportUI.fields.to.value, '2027-01-22');
  await exportUI.submit();
  const [full] = exportUI.props;
  assert.equal(full.layout, 'table');
  assert.deepEqual(Array.from(full.events, event => event.name), ['脚本', '范围内的备注', '拍摄', '结案', '初剪', '复剪']);
  assert.deepEqual(Array.from(full.events.filter(event => event.undated), event => event.status), ['undated', 'skipped']);
  assert.equal(full.events[0].done, true);

  exportUI.fields.from.value = '2026-12-13';
  exportUI.fields.to.value = '2026-12-13';
  await exportUI.submit();
  assert.deepEqual(Array.from(exportUI.props[1].events, event => event.name), ['拍摄']);

  exportUI.open('panorama');
  await exportUI.submit();
  assert.equal(exportUI.props[2].layout, 'panorama');
  assert.equal(exportUI.props[2].start, '2026-11-23');
  assert.equal(exportUI.props[2].end, '2027-01-22');
});

test('发片日、仅有日期备注及无日期项目都有有效的默认范围', async () => {
  const exportUI = exportDialog([{ id: 'p', title: '示例', publishDate: '2027-01-23' }]);
  exportUI.open();
  assert.equal(exportUI.fields.from.value, '2027-01-23');
  assert.equal(exportUI.fields.to.value, '2027-01-23');

  const notes = exportDialog([{ id: 'n', title: '有日期备注', notes: { '2026-11-01': '确定大纲', '2026-11-03': '复核' } }]);
  notes.open();
  assert.equal(notes.fields.from.value, '2026-11-01');
  assert.equal(notes.fields.to.value, '2026-11-03');

  const empty = exportDialog([{ id: 'n', title: '暂无日期', productionSteps: [{ key: 'shoot', name: '拍摄' }] }]);
  empty.open();
  assert.equal(empty.fields.from.value, '2026-12-07');
  assert.equal(empty.fields.to.value, '2026-12-07');
  await empty.submit();
  assert.equal(empty.props[0].events[0].undated, true);
});
