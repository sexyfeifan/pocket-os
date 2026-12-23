const assert = require('node:assert/strict');
const { test } = require('node:test');
const { render } = require('../schedule-panorama');
const { canvas } = require('../schedule-image');

async function recordRender(input) {
  const record = { labels: [], bars: [], staffDots: [] };
  const context = {
    measureText(value) { return { width: [...value].reduce((width, char) => width + (char.charCodeAt(0) > 255 ? 12 : 6), 0) }; },
    fillText(value, x, y) { record.labels.push({ value, x, y, color: this.fillStyle }); },
    roundRect(x, y, width, height) {
      if (height === 10) record.bars.push({ x, y, width, color: this.fillStyle });
    },
    arc(x, y, radius) { record.staffDots.push({ x, y, radius, color: this.fillStyle }); },
    scale(x, y) { record.scaleX = x; record.scaleY = y; },
    fillRect() {}, strokeRect() {}, beginPath() {}, fill() {},
    moveTo() {}, lineTo() {}, stroke() {}
  };
  const canvas = {
    getContext: () => context,
    toBlob(callback, type) {
      record.width = this.width;
      record.height = this.height;
      callback(new Blob(['PNG'], { type }));
    }
  };
  const previous = globalThis.document;
  globalThis.document = { createElement(tag) {
    assert.equal(tag, 'canvas');
    return canvas;
  } };
  try {
    record.blob = await render(input);
    return record;
  } finally {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  }
}

test('continuous PNG draws one project group with earlier and last-day bars, overlapping lanes and undated nodes', async () => {
  const { labels, bars, width, scaleX, blob } = await recordRender({
    start: '2026-12-31', end: '2027-02-15', today: '2027-01-02',
    topics: [{ id: 'a', title: '项目一', publishDate: '2027-02-10' }, { id: 'b', title: '项目二' }],
    events: [
      { topicId: 'a', name: '已结脚本', start: '2026-12-31', end: '2026-12-31', statusLabel: '已确认完成', color: '#1a0' },
      { topicId: 'a', name: '外景拍摄', start: '2027-01-03', end: '2027-01-06', color: '#1188aa' },
      { topicId: 'a', name: '内景拍摄', start: '2027-01-04', end: '2027-01-07', color: '#b98761' },
      { topicId: 'a', name: '发片后验收', start: '2027-02-15', end: '2027-02-15', color: '#912' },
      { topicId: 'a', name: '未排补拍', undated: true, status: 'undated' },
      { topicId: 'b', name: '备选流程', undated: true, status: 'skipped' },
      { topicId: 'outside', name: '其他项目', start: '2027-01-04', end: '2027-01-05' }
    ]
  });
  assert.equal(blob.type, 'image/png');
  const text = labels.map(label => label.value);
  for (const value of ['Pocket OS · 连续时间轴', '2026-12-31 至 2027-02-15 · 47 天 · 2 个项目', '项目一', '项目二', '2027.02.10',
    '已结脚本', '已确认完成', '发片后验收', '2027-02-15', '未排补拍 · 未排期', '备选流程 · 不适用']) assert(text.includes(value), value);
  assert(!text.includes('其他项目'));
  assert.equal(bars.length, 4);
  const outdoor = bars.find(bar => bar.color === '#1188aa');
  const indoor = bars.find(bar => bar.color === '#b98761');
  assert(indoor.x > outdoor.x && indoor.x < outdoor.x + outdoor.width);
  assert.notEqual(indoor.y, outdoor.y);
  const finalBar = bars.find(bar => bar.color === '#912');
  assert(width > 5000);
  assert(finalBar.x + finalBar.width < width / scaleX);
  assert(finalBar.x + finalBar.width > width / scaleX - 30);
});

test('continuous PNG can show a year without losing the last day and keeps edge labels inside the canvas', async () => {
  const { labels, width, bars } = await recordRender({
    start: '2027-01-01', end: '2027-12-31',
    topics: [{ id: 'a', title: '跨年项目' }],
    events: [{ topicId: 'a', name: '一个要在最后一天显示的很长很长的节点名称', start: '2027-12-31', end: '2027-12-31' }]
  });
  assert(labels.some(({ value }) => value === '2027-01-01 至 2027-12-31 · 365 天 · 1 个项目 · 按周'));
  assert(labels.some(({ value }) => value === '2027-12-31'));
  assert.equal(bars.length, 1);
  // The legend names the same node above the table; the lane label is the
  // one that sits in the label column.
  const firstTitleLine = labels.find(({ value, x }) => value.startsWith('一个要在最后一天') && x >= 230);
  assert(firstTitleLine.x >= 230 && firstTitleLine.x < bars[0].x);
  assert(width <= 8192);
});

test('continuous PNG never turns a date note into a lane label or a bar', async () => {
  const { labels, bars } = await recordRender({
    start: '2026-12-01', end: '2026-12-14',
    topics: [{ id: 'a', title: '含日期说明的项目' }],
    events: [
      { topicId: 'a', name: '大纲', start: '2026-12-03', end: '2026-12-03', color: '#E7CB76' },
      { topicId: 'a', name: '备注 · 菜谱', start: '2026-12-03', end: '2026-12-03', note: true },
      { topicId: 'a', name: '现场提醒', start: '2026-12-09', end: '2026-12-09', note: true }
    ]
  });
  const text = labels.map(label => label.value).join('|');
  assert(!text.includes('备注'), text);
  assert(!text.includes('菜谱'), text);
  assert(!text.includes('现场提醒'), text);
  assert(text.includes('大纲'));
  assert.equal(bars.length, 1);
});

test('continuous PNG uses a denser date grid for many overlapping project rows without dropping events', async () => {
  const topics = Array.from({ length: 36 }, (_, index) => ({ id: String(index), title: `项目 ${index + 1}` }));
  const events = topics.flatMap(topic => ['脚本', '内景', '外景'].map(name => ({
    topicId: topic.id, name, start: '2027-01-02', end: '2027-01-04', statusLabel: '未开始'
  })));
  events.push({ topicId: '35', name: '最后验收', start: '2027-12-31', end: '2027-12-31' });
  const { labels, bars, width, height, scaleX } = await recordRender({ start: '2027-01-01', end: '2027-12-31', topics, events });
  assert(width / scaleX < 5450);
  assert(width * height <= 14_000_000);
  assert.equal(bars.length, events.length);
  assert(labels.some(({ value }) => value === '项目 36'));
  assert(labels.some(({ value }) => value === '最后验收'));
  assert(labels.some(({ value }) => value === '2027-12-31'));
});

test('continuous PNG bars stay exactly one day wide per date on the fitted axis', async () => {
  const { bars, width, scaleX } = await recordRender({
    start: '2026-11-02', end: '2027-02-01',
    topics: [{ id: 'a', title: '宽度核对' }],
    events: [
      { topicId: 'a', name: '一天', start: '2026-12-01', end: '2026-12-01', color: '#111111' },
      { topicId: 'a', name: '两天', start: '2026-12-07', end: '2026-12-08', color: '#222222' },
      { topicId: 'a', name: '九天', start: '2026-12-07', end: '2026-12-15', color: '#333333' }
    ]
  });
  const layoutWidth = width / scaleX;
  const timelineWidth = layoutWidth - canvas.margin * 2 - canvas.projectWidth;
  const dayWidth = timelineWidth / 92;
  const byColor = new Map(bars.map(bar => [bar.color, bar]));
  for (const [color, days] of [['#111111', 1], ['#222222', 2], ['#333333', 9]]) {
    assert.ok(Math.abs(byColor.get(color).width - days * dayWidth) < 1e-6, `${days} 天`);
  }
  assert.ok(Math.abs(byColor.get('#222222').x - byColor.get('#111111').x - 6 * dayWidth) < 1e-6);
});

test('continuous PNG wraps colored personnel names in the project column and respects the selected dates', async () => {
  const longName = '这个名字需要在项目左栏对齐并自动换行';
  const start = '2027-01-02', end = '2027-01-05';
  const { labels, staffDots } = await recordRender({ start, end, topics: [{ id: 'a', title: '人员项目' }], events: [],
    personnel: { a: {
      team: [{ role: 'director', label: '导演', people: ['项目甲', longName] }],
      days: [
        { date: '2027-01-01', roles: [{ role: 'director', label: '导演', people: ['较早人员'] }] },
        { date: start, roles: [{ role: 'director', label: '导演', people: ['项目甲', '当日乙'] }] },
        { date: end, roles: [{ role: 'audio', label: '声音', people: ['声音丙'] }] },
        { date: '2027-01-06', roles: [{ role: 'director', label: '导演', people: ['较晚人员'] }] }
      ]
    } }
  });
  const counts = value => labels.filter(label => label.value === value).length;
  for (const value of ['项目甲', '当日乙', '声音丙', '导演', '声音']) assert.equal(counts(value), 1);
  for (const value of ['项目班底', start, end, '较早人员', '较晚人员']) assert.equal(counts(value), 0);
  assert.equal(staffDots.length, 4);
  assert(staffDots.every(dot => dot.radius === 3));
  const nameColumn = labels.find(label => label.value === '项目甲').x;
  const wrappedAt = labels.findIndex(label => label.value.startsWith('这个名字需要'));
  assert.equal(labels[wrappedAt].value + labels[wrappedAt + 1].value, longName);
  assert.equal(labels[wrappedAt].x, nameColumn);
  assert.equal(labels[wrappedAt + 1].x, nameColumn);
  assert(labels[wrappedAt + 1].y > labels[wrappedAt].y);
  assert(labels[wrappedAt].x + [...labels[wrappedAt].value].length * 12 < canvas.margin + canvas.projectWidth);
  for (const role of ['导演', '声音']) assert.equal(labels.find(label => label.value === role).color, canvas.colors.ink);
  assert.equal(new Set(staffDots.slice(0, 3).map(dot => dot.color)).size, 1);
  assert.notEqual(staffDots[0].color, staffDots.at(-1).color);
});
