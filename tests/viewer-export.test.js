const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Schedule = require('../schedule');
const Workflow = require('../workflow');
const Timeline = require('../timeline');
const NodeOrder = require('../node-order');

const source = fs.readFileSync(path.join(__dirname, '..', 'viewer-export.js'), 'utf8');

function exportDialog(topics, crew, { appearances, singleProject = false } = {}) {
  const handlers = {};
  const fields = Object.fromEntries(['from', 'to', 'layout', 'includeStaff'].map(name => [name, { value: '', addEventListener() {} }]));
  const staffOption = { hidden: true };
  const props = [];
  const action = { value: 'download' };
  const form = {
    elements: { namedItem: name => fields[name] },
    querySelector: () => staffOption,
    querySelectorAll: () => [action],
    addEventListener: (key, handler) => { handlers[key] = handler; }
  };
  const dialog = {
    open: false,
    querySelector: selector => selector === 'form' ? form : { addEventListener() {} },
    addEventListener() {},
    showModal() { this.open = true; }
  };
  const elements = { 'export-image-dialog': dialog, 'export-image-files': { replaceChildren() {} } };
  const context = {
    PocketSchedule: Schedule, PocketWorkflow: { ...Workflow, day: () => '2026-12-07' }, PocketTimeline: Timeline, PocketNodeOrder: NodeOrder,
    document: {
      getElementById: name => elements[name] ||= {},
      addEventListener: (key, handler) => { handlers[key] = handler; },
      createElement: () => ({ click() {}, remove() {} }),
      body: { append() {} }
    },
    window: Object.fromEntries(['PocketScheduleImage', 'PocketSchedulePanorama', 'PocketScheduleCalendar'].map((name, index) => [
      name, { render: async data => { props.push({ ...data, layout: ['table', 'panorama', 'calendar'][index] }); return new Blob(['PNG']); } }
    ])),
    URL: { createObjectURL: () => 'blob:test', revokeObjectURL() {} },
    setTimeout() {}, topics, crew, appearances, singleProject
  };
  vm.runInNewContext(source + '\nPocketScheduleImageExport.bind({projects: () => topics, projectScoped: () => singleProject, projectById: id => topics.find(topic => topic.id === id), staff: crew, appearanceDates: appearances});', context);
  return {
    fields, props, staffOption,
    open(layout, project, from, to, summary = false) {
      dialog.open = false;
      handlers.click({ target: { closest: () => ({ dataset: {
        scheduleImageLayout: layout, scheduleImageProject: project, scheduleImageFrom: from, scheduleImageTo: to,
        ...(summary ? { scheduleImageSummary: '' } : {})
      } }) } });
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

test('日历快捷导出锁定当前项目及可见周期，人员仅可随内部连续时间轴导出', async () => {
  const topics = [
    { id: 'a', title: '甲', notes: { '2026-12-08': '甲备注' } },
    { id: 'b', title: '乙', notes: { '2026-12-08': '乙备注' } }
  ];
  const people = { b: { team: [{ role: 'director', people: ['候选人员'] }], days: [] } };
  const calls = [];
  const exportUI = exportDialog(topics, (items, from, to) => {
    calls.push([items[0].id, from, to]);
    return people;
  });
  exportUI.open('calendar-week', 'b', '2026-12-07', '2026-12-13');
  assert.equal(exportUI.staffOption.hidden, true);
  exportUI.fields.includeStaff.checked = true;
  await exportUI.submit();
  const [calendar] = exportUI.props;
  assert.equal(calendar.layout, 'calendar');
  assert.equal(calendar.mode, 'week');
  assert.equal(calendar.start, '2026-12-07');
  assert.equal(calendar.end, '2026-12-13');
  assert.equal(calendar.topics.length, 1);
  assert.equal(calendar.topics[0].id, 'b');
  assert.equal(calendar.events.length, 1);
  assert.equal(calendar.events[0].name, '乙备注');
  assert.equal(calendar.personnel, undefined);

  exportUI.open('panorama', 'b');
  assert.equal(exportUI.staffOption.hidden, false);
  assert.equal(exportUI.fields.includeStaff.checked, false);
  exportUI.fields.includeStaff.checked = true;
  await exportUI.submit();
  assert.equal(exportUI.props[1].personnel, people);
  assert.deepEqual(calls, [['b', '2026-12-08', '2026-12-08']]);

  const publicUI = exportDialog(topics);
  publicUI.open('panorama');
  assert.equal(publicUI.staffOption.hidden, true);
  publicUI.fields.includeStaff.checked = true;
  await publicUI.submit();
  assert.equal(publicUI.props[0].personnel, undefined);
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

test('单项目编辑页的日历从完整排期、出镜日和人员日期取范围，并保留每个节点', async () => {
  const topic = { id: 'a', title: '甲', publishDate: '2027-01-02', productionSteps: [
    { key: 'shoot', name: '拍摄', segments: [{ start: '2026-12-09', end: '2026-12-10' }, { start: '2026-12-15', end: '2026-12-15' }] },
    { key: 'review-2', name: '客户复核', skipped: true, startDate: '2026-12-27' },
    { key: 'script', name: '脚本', cleared: true }
  ] };
  const team = [{ role: 'director', label: '导演', people: ['甲导演'] }];
  const days = ['2026-12-06', '2026-12-09'].map(date => ({ date, roles: [{ role: 'audio', people: ['甲声音'] }] }));
  let loaded = false;
  const calls = [];
  const staff = async (items, from, to) => {
    calls.push([items.map(item => item.id).join(','), from, to]);
    await Promise.resolve();
    loaded = true;
    return { a: { team, days }, b: { team: [{ role: 'director', people: ['其他项目'] }] } };
  };
  const appearances = project => {
    assert.equal(project.id, 'a');
    assert(loaded, 'appearance metadata must read the refreshed staff snapshot');
    return ['2026-12-09', '2027-01-03', '非法日期'];
  };
  const exportUI = exportDialog([topic, { id: 'b', title: '乙' }], staff, { appearances });
  exportUI.open('calendar-month', 'a', undefined, undefined, true);
  await exportUI.submit();
  const [calendar] = exportUI.props;
  assert.equal(calendar.start, '2026-12-06');
  assert.equal(calendar.end, '2027-01-03');
  assert.equal(calendar.topics.length, 1);
  assert.equal(calendar.summary.personnel.team, team);
  assert.deepEqual(Array.from(calendar.summary.personnel.days, day => day.date), ['2026-12-06', '2026-12-09']);
  assert.deepEqual(Array.from(calendar.summary.appearanceDates), ['2026-12-09', '2027-01-03']);
  assert.deepEqual(Array.from(calendar.summary.keyNodes, node => node.name), ['老刀出镜', '拍摄', '客户复核', '脚本']);
  assert.equal(calendar.summary.keyNodes[0].dates, '2026-12-09，2027-01-03');
  assert.equal(calendar.summary.keyNodes[1].dates, '2026-12-09 ~ 2026-12-10，2026-12-15');
  assert.equal(calendar.summary.keyNodes[2].dates, '原计划 2026-12-27');
  assert.equal(calendar.summary.keyNodes[2].status, '不适用');
  assert.equal(calendar.summary.keyNodes[3].dates, '未安排');
  assert(!calendar.events.some(event => event.undated));
  assert.deepEqual(calls, [['a', '', '']]);

  const drawer = exportDialog([topic], staff, { appearances, singleProject: true });
  drawer.open('calendar-month', undefined, undefined, undefined, true);
  drawer.fields.from.value = '2026-12-09';
  drawer.fields.to.value = '2026-12-10';
  await drawer.submit();
  const [narrow] = drawer.props;
  assert.equal(narrow.start, '2026-12-09');
  assert.equal(narrow.end, '2026-12-10');
  assert.equal(narrow.summary.keyNodes.length, 4);
  assert.deepEqual(Array.from(narrow.summary.appearanceDates), ['2026-12-09']);
  assert.deepEqual(Array.from(narrow.summary.personnel.days, day => day.date), ['2026-12-09']);
  assert.deepEqual(calls, [['a', '', ''], ['a', '', '']]);

  const generic = exportDialog([topic], staff, { appearances });
  generic.open('calendar-month', undefined, undefined, undefined, true);
  await generic.submit();
  assert.equal(generic.props[0].summary, undefined);
  assert.equal(calls.length, 2);
});
