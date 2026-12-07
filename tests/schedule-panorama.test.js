const assert = require('node:assert/strict');
const { test } = require('node:test');
const { render } = require('../schedule-panorama');

async function recordRender(input) {
  const record = { labels: [], bars: [] };
  const context = {
    measureText(value) { return { width: [...value].reduce((width, char) => width + (char.charCodeAt(0) > 255 ? 12 : 6), 0) }; },
    fillText(value, x, y) { record.labels.push({ value, x, y, color: this.fillStyle }); },
    roundRect(x, y, width, height) {
      if (height === 10) record.bars.push({ x, y, width, color: this.fillStyle });
    },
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
  const firstTitleLine = labels.find(({ value }) => value.startsWith('一个要在最后一天'));
  assert(firstTitleLine.x >= 230 && firstTitleLine.x < bars[0].x);
  assert(width <= 8192);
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
