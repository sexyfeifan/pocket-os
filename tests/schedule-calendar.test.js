const assert = require('node:assert/strict');
const test = require('node:test');
const { render, periodBounds } = require('../schedule-calendar');

async function record(input) {
  let labels = [];
  let shapes = [];
  const pages = [];
  const canvas = {
    getContext: () => ({
      measureText: value => ({ width: Array.from(value).reduce((width, char) => width + (char.charCodeAt(0) > 255 ? 11 : 6), 0) }),
      fillText: (value, x, y) => labels.push({ value, x, y }),
      fillRect() {}, scale() {}, beginPath() {}, fill() {},
      roundRect(x, y, width, height, radius) { shapes.push({ x, y, width, height, radius, color: this.fillStyle }); }
    }),
    toBlob(callback, type) {
      pages.push({ width: this.width, height: this.height, labels, shapes });
      labels = [];
      shapes = [];
      callback(new Blob(['png'], { type }));
    }
  };
  const before = globalThis.document;
  globalThis.document = { createElement: tag => {
    assert.equal(tag, 'canvas');
    return canvas;
  } };
  try {
    const blobs = await render(input);
    assert.equal(blobs.length, pages.length);
    assert(blobs.every(blob => blob instanceof Blob && blob.type === 'image/png'));
    return pages;
  } finally {
    if (before === undefined) delete globalThis.document;
    else globalThis.document = before;
  }
}

const topic = { id: 'one', title: '制作项目' };
const labelsOf = pages => pages.flatMap(page => page.labels.map(label => label.value));

test('calendar shortcuts use Monday-based weeks and actual month boundaries', () => {
  assert.deepEqual(periodBounds('2027-01-01', 'week'), { start: '2026-12-28', end: '2027-01-03' });
  assert.deepEqual(periodBounds('2024-02-03', 'month'), { start: '2024-02-01', end: '2024-02-29' });
  assert.deepEqual(periodBounds('9999-12-31', 'month'), { start: '9999-12-01', end: '9999-12-31' });
  assert.equal(periodBounds('2027-02-29', 'month'), null);
});

test('month PNG draws selected dates once across years and preserves separated shoots, status and unscheduled nodes', async () => {
  const pages = await record({
    start: '2026-12-30', end: '2027-01-04', mode: 'month', topics: [topic],
    events: [
      { topicId: 'one', name: '拍摄', start: '2026-12-31', end: '2026-12-31' },
      { topicId: 'one', name: '拍摄', start: '2027-01-02', end: '2027-01-02' },
      { topicId: 'one', name: '跨年并行', start: '2026-12-31', end: '2027-01-01', original: true, statusLabel: '等待反馈' },
      { topicId: 'one', name: '现场提醒', start: '2027-01-01', end: '2027-01-01', note: true },
      { topicId: 'one', name: '等待大纲', undated: true, status: 'undated' },
      { topicId: 'one', name: '跳过节点', undated: true, status: 'skipped' },
      { topicId: 'one', name: '范围外', start: '2027-01-05', end: '2027-01-05' },
      { topicId: 'outside', name: '项目外', start: '2027-01-01', end: '2027-01-01' }
    ]
  });
  assert.equal(pages.length, 1);
  const labels = labelsOf(pages);
  for (const date of ['12/30', '12/31', '01/01', '01/02', '01/03', '01/04']) assert.equal(labels.filter(value => value === date).length, 1, date);
  for (const expected of ['2026 年 12 月', '2027 年 1 月', '周一', '周日', '制作项目 · 等待大纲', '未排期节点', '未排期', '不适用']) assert(labels.includes(expected), expected);
  // A date note is not a card of its own in any exported calendar.
  assert(!labels.some(value => value.includes('现场提醒')), labels.join('|'));
  assert.equal(labels.filter(value => value === '制作项目 · 拍摄').length, 2);
  assert.equal(labels.filter(value => value === '制作项目 · 跨年并行').length, 2);
  assert.equal(labels.filter(value => value === '原计划 · 等待反馈').length, 2);
  assert(!labels.some(value => value.includes('范围外') || value.includes('项目外')));
  const firstWeek = pages[0].labels.filter(label => ['周一', '周日', '12/30', '12/31'].includes(label.value));
  assert(firstWeek.find(label => label.value === '周一').x < firstWeek.find(label => label.value === '12/30').x);
  assert(firstWeek.find(label => label.value === '12/30').x < firstWeek.find(label => label.value === '12/31').x);
});

test('a crowded calendar stays on one image for one project and paginates multiple projects', async () => {
  const events = Array.from({ length: 114 }, (_, index) => ({
    topicId: topic.id, start: '2027-01-05', end: '2027-01-05', name: '节点 ' + index, statusLabel: '进行中'
  }));
  const options = { start: '2027-01-04', end: '2027-01-10', mode: 'week', events };
  const single = await record({ ...options, topics: [topic] });
  assert.equal(single.length, 1);
  const singleLabels = labelsOf(single);
  assert.equal(singleLabels.filter(value => value === '01/05').length, 1);
  assert(!singleLabels.includes('01/05 · 续'));
  for (const event of events) assert.equal(singleLabels.filter(value => value === topic.title + ' · ' + event.name).length, 1, event.name);

  const second = { id: 'other', title: '另一个项目' };
  const pages = await record({ ...options, topics: [topic, second], events: [
    ...events, { topicId: second.id, start: '2027-01-10', end: '2027-01-10', name: '发布' }
  ] });
  assert(pages.length > 1);
  const labels = labelsOf(pages);
  assert(labels.includes('Pocket OS · 周历'));
  assert(labels.includes('01/05 · 续'));
  assert(labels.includes('第 ' + pages.length + ' / ' + pages.length + ' 张'));
  assert.equal(labels.filter(value => value === '另一个项目 · 发布').length, 1);
  for (const event of events) assert.equal(labels.filter(value => value === topic.title + ' · ' + event.name).length, 1, event.name);
  assert(pages.every(page => page.width * page.height <= 14_000_000 && page.height <= 8192));
});

test('enhanced project calendars include the brief and mark only actual appearance dates', async () => {
  const pages = await record({
    start: '2027-01-04', end: '2027-01-10', mode: 'week', today: '2027-01-04',
    topics: [{ ...topic, publishDate: '2027-01-10', platforms: ['抖音', '小红书'], formats: ['竖屏'] }],
    events: [
      { topicId: 'one', name: '外景拍摄', start: '2027-01-04', end: '2027-01-05' },
      { topicId: 'outside', name: '其他项目节点', start: '2027-01-06', end: '2027-01-06' }
    ],
    summary: {
      appearanceDates: ['2027-01-05', '2027-01-06', '2027-01-07', '2027-01-07', '2027-01-11'],
      personnel: {
        team: [{ role: 'director', label: '导演', people: ['张导'] }, { role: 'audio', label: '声音', people: [] }],
        days: [{ date: '2027-01-05', roles: [{ role: 'camera', label: '摄影', people: ['丁师傅', '小李'] }] }]
      },
      keyNodes: [
        { name: '外景拍摄', dates: '2027-01-04 ~ 2027-01-05', status: '进行中' },
        { name: '待审片', dates: '未安排', status: '未设置日期' }
      ]
    }
  });
  assert.equal(pages.length, 1);
  const [page] = pages;
  const labels = labelsOf(pages);
  for (const expected of ['Pocket OS · 项目周历', '制作项目', '发布平台  抖音、小红书    ·    横竖屏  竖屏', '发片日期', '2027.01.10',
    '项目班底', '导演', '张导', '拍摄人员', '当日名单', '摄影', '丁师傅', '小李', '关键节点', '外景拍摄', '2027-01-04 ~ 2027-01-05', '进行中',
    '待审片', '未安排', '未设置日期', '老刀出镜']) assert(labels.includes(expected), expected);
  assert.equal(page.width, 1860);
  const heading = value => page.labels.find(label => label.value === value);
  assert(heading('制作项目').y < heading('周一').y);
  assert(heading('周一').y < heading('关键节点').y);
  assert(heading('关键节点').y < heading('拍摄人员').y);
  assert.equal(heading('节点').y, heading('排期').y);
  assert(!labels.includes('其他项目节点'));
  assert(!labels.includes('声音'));
  assert.equal(labels.filter(label => label === '外景拍摄').length, 3);
  const legend = page.shapes.find(shape => shape.radius === 4);
  const dots = page.shapes.filter(shape => shape !== legend && shape.radius === 4 && shape.color === legend.color);
  assert.equal(dots.length, 3);
  for (const [index, date] of ['01/05', '01/06', '01/07'].entries()) {
    const label = page.labels.find(label => label.value === date);
    assert.equal(dots[index].x - label.x, 98);
    assert.equal(dots[index].y - label.y, 2);
  }
});

test('legacy daily personnel keeps every roster date separate and skips empty or out-of-range dates', async () => {
  const base = [{ role: 'director', label: '导演', people: ['张导'] }, { role: 'production', label: '制片', people: ['小李', '小赵'] }];
  const byDate = [
    ['2027-01-04', base],
    ['2027-01-05', base.slice().reverse()],
    ['2027-01-07', base],
    ['2027-01-08', [{ ...base[0], people: ['王导'] }]],
    ['2027-01-09', []],
    ['2027-01-11', base]
  ];
  const pages = await record({ start: '2027-01-04', end: '2027-01-10', topics: [topic],
    summary: { appearanceDates: [], personnel: { days: byDate.map(([date, roles]) => ({ date, roles })) } } });
  const labels = labelsOf(pages);
  assert.equal(labels.filter(label => label === '张导').length, 3);
  assert.equal(labels.filter(label => label === '王导').length, 1);
  for (const date of ['2027-01-04', '2027-01-05', '2027-01-07', '2027-01-08']) assert.equal(labels.filter(label => label === date).length, 1);
  assert(!labels.includes('2027-01-04 至 2027-01-05'));
  assert(!labels.includes('2027-01-09'));
  assert(!labels.includes('2027-01-11'));
});

test('dated notice groups keep individual role and name entries under a single date heading', async () => {
  const cameras = people => [{ role: 'photographer', label: '摄影', people }];
  const date = '2027-01-05';
  const pages = await record({ start: '2027-01-04', end: '2027-01-10', topics: [topic],
    summary: { personnel: { days: [
      { date, roles: cameras(['汇总名单']), groups: [
        { label: '甲组通告', roles: cameras(['冯晓', '苏越']) }, { label: '乙组通告', roles: cameras(['周含', '周含']) },
        { label: '空组', roles: [] }
      ] },
      { date, groups: [{ label: '手动安排', roles: cameras(['叶明']) }] }
    ] } } });
  const labels = labelsOf(pages);
  assert.deepEqual(labels.slice(labels.indexOf(date)), [date,
    '甲组通告', '摄影', '冯晓', '摄影', '苏越', '乙组通告', '摄影', '周含', '摄影', '周含', '手动安排', '摄影', '叶明']);
  assert.equal(labels.filter(label => label === date).length, 1);
  assert.equal(pages.flatMap(page => page.shapes).filter(shape => shape.radius === 3).length, 5);
});

test('a single-project calendar includes the entire month and staff roster in one PNG', async () => {
  const days = Array.from({ length: 31 }, (_, index) => ({ date: `2027-01-${String(index + 1).padStart(2, '0')}`,
    roles: Array.from({ length: 6 }, (_, role) => ({ role: `岗位 ${role}`, people: [`工作人员 ${index}-${role}`] })) }));
  const pages = await record({ start: '2027-01-01', end: '2027-01-31', topics: [topic],
    summary: { personnel: { days }, appearanceDates: [] } });
  assert.equal(pages.length, 1);
  const labels = labelsOf(pages);
  for (const day of days) assert.equal(labels.filter(label => label === day.date).length, 1, day.date);
  for (const value of ['01/01', '01/15', '01/31', '工作人员 0-0', '工作人员 30-5']) assert(labels.includes(value), value);
  assert(pages.every(page => page.width * page.height <= 14_000_000 && page.height <= 8192));
});

test('one large notice group stays with the later date without continuation headers', async () => {
  const firstDay = '2027-01-05';
  const secondDay = '2027-01-06';
  const people = Array.from({ length: 240 }, (_, index) => '摄影成员' + index);
  const pages = await record({ start: '2027-01-04', end: '2027-01-10', topics: [topic],
    summary: { personnel: { days: [
      { date: firstDay, groups: [{ label: '外景拍摄组', roles: [{ role: 'photographer', label: '摄影', people }] }] },
      { date: secondDay, groups: [{ label: '棚内拍摄组', roles: [{ role: 'photographer', label: '摄影', people: ['棚内成员'] }] }] }
    ] } } });
  assert.equal(pages.length, 1);
  const labels = labelsOf(pages);
  assert.equal(labels.filter(label => label === firstDay).length, 1);
  assert.equal(labels.filter(label => label === secondDay).length, 1);
  assert(!labels.includes(`${firstDay} · 续`));
  assert.equal(labels.filter(label => label === '外景拍摄组').length, 1);
  assert.deepEqual(labels.filter(label => label.startsWith('摄影成员')), people);
  assert(labels.indexOf(secondDay) > labels.indexOf(people.at(-1)));
  assert(pages.every(page => page.width * page.height <= 14_000_000 && page.height <= 8192));
});

test('an oversized single calendar reports the image limit instead of creating pages or truncating dates', async () => {
  await assert.rejects(
    record({ start: '2027-01-01', end: '2030-12-31', topics: [topic], summary: {} }),
    /超出清晰的单张 PNG 容量/
  );
});

test('a single calendar rejects impossible date ranges before creating a canvas or inspecting events', async () => {
  const before = globalThis.document;
  let canvasCreated = false;
  globalThis.document = { createElement() { canvasCreated = true; throw new Error('unexpected canvas allocation'); } };
  try {
    await assert.rejects(
      render({ start: '0001-01-01', end: '9999-12-31', topics: [topic] }),
      /超出清晰的单张 PNG 容量/
    );
    await assert.rejects(
      render({ start: '0000-12-31', end: '0001-01-05', topics: [topic] }),
      /请选择有效的日历日期范围/
    );
    assert.equal(canvasCreated, false);
  } finally {
    if (before === undefined) delete globalThis.document;
    else globalThis.document = before;
  }
});
