const assert = require('node:assert/strict');
const { test } = require('node:test');
const { render, canvas } = require('../schedule-image');

async function renderToRecordingCanvas(input) {
  const text = [];
  const bars = [];
  const labels = [];
  const plaques = [];
  const rowDividers = [];
  const record = { text, bars, labels, plaques, rowDividers };
  const context = {
    measureText: value => ({ width: [...value].reduce((width, char) => width + (char.charCodeAt(0) > 255 ? 12 : 6), 0) }),
    fillText(value, x, y) {
      text.push(value);
      labels.push({ value, x, y, font: this.font, color: this.fillStyle });
    },
    roundRect(x, y, width, height) {
      if (height === 10) bars.push({ x, y, width, color: this.fillStyle });
      if (this.fillStyle === '#392B21') plaques.push({ x, y, width, height });
    },
    fillRect(x, y, _width, height) {
      if (x === 20 && height === 1 && this.fillStyle === '#BBA896') rowDividers.push(y);
    },
    scale() {}, strokeRect() {}, beginPath() {}, fill() {},
    moveTo() {}, lineTo() {}, stroke() {}
  };
  const canvas = {
    getContext: () => context,
    toBlob(callback, mimeType) {
      record.width = this.width;
      record.height = this.height;
      callback(new Blob(['PNG'], { type: mimeType }));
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

// The legend sits in its own row above the table; the labels on that row name
// the bar colours.
function legendNames(labels, name) {
  const anchor = labels.find(label => label.value === '图例');
  if (!anchor) return [];
  return labels
    .filter(label => label.value === name && label.y === anchor.y && label.x > anchor.x)
    .map(label => label.value);
}

test('PNG renders all passed projects and inclusive dates, independently of any viewer DOM', async () => {
  const { blob, text, bars } = await renderToRecordingCanvas({
    start: '2026-12-31', end: '2027-01-02',
    topics: [{ id: 'a', title: '麦德龙 宁夏', publishDate: '2027-01-06' }, { id: 'b', title: '范围内暂无排期项目' }],
    events: [
      { topicId: 'a', name: '范围前开始', start: '2026-12-30', end: '2026-12-31' },
      { topicId: 'a', name: '范围后结束', start: '2027-01-02', end: '2027-01-06' },
      { topicId: 'a', name: '日期以外', start: '2027-01-03', end: '2027-01-07' },
      { topicId: 'outside', name: '项目以外', start: '2026-12-31', end: '2027-01-02' }
    ]
  });
  assert.equal(blob.type, 'image/png');
  for (const label of ['2026-12-31 至 2027-01-02 · 3 天 · 2 个项目', '12/31', '01/01', '01/02', '麦德龙 宁夏', '范围内暂无排期项目',
    '所选日期内暂无安排', '范围前开始', '范围后结束', '色条箭头表示安排延续到所选日期以外。']) assert(text.includes(label), label);
  assert(!text.includes('日期以外'));
  assert(!text.includes('项目以外'));
  assert.equal(bars.length, 2);
  assert.equal(bars[0].width, bars[1].width);
  assert(bars[1].x > bars[0].x);
  assert(bars[1].y > bars[0].y);
});

test('complete PNG keeps undated and skipped nodes with text but no timeline bars', async () => {
  const { text, bars, labels, rowDividers } = await renderToRecordingCanvas({
    start: '2026-12-04', end: '2027-01-08',
    topics: [{ id: 'a', title: '完整排期' }, { id: 'b', title: '全部待排' }],
    events: [
      { topicId: 'a', key: 'shoot', name: '拍摄', start: '2026-12-04', end: '2026-12-05', statusLabel: '已确认完成' },
      { topicId: 'a', key: 'shoot', name: '拍摄', start: '2026-12-20', end: '2026-12-21', statusLabel: '已确认完成' },
      { topicId: 'a', key: 'note', name: '发布前提醒', start: '2027-01-07', end: '2027-01-07', note: true },
      { topicId: 'a', key: 'outline', name: '大纲', start: '', end: '', undated: true, status: 'undated', statusLabel: '未设置日期' },
      { topicId: 'a', key: 'skip', name: '跳过节点', start: '', end: '', undated: true, status: 'skipped', statusLabel: '不适用' },
      { topicId: 'b', key: 'review', name: '审片', start: '', end: '', undated: true, status: 'waiting', statusLabel: '等待反馈' }
    ]
  });

  for (const date of ['2026-12-04 至 2026-12-05', '2026-12-20 至 2026-12-21']) {
    assert(text.join('').includes(`${date} · 已确认完成`), date);
  }
  for (const label of ['大纲', '未排期', '跳过节点', '不适用', '审片', '未排期 · 等待反馈']) {
    assert(text.includes(label), label);
  }
  // A note is not a node: it gets neither a row nor a bar of its own.
  assert(!text.some(label => label.includes('发布前提醒')), text.join(''));
  // The sheet names its colours in a legend above the table, so "拍摄"
  // appears once in the legend and once per scheduled range in the rows.
  assert.equal(legendNames(labels, '拍摄').length, 1);
  assert.equal(labels.filter(label => label.value === '拍摄' && label.x === 20 + 210 + 12).length, 2);
  assert(!text.includes('所选日期内暂无安排'));
  assert(!text.includes('未排期 · 未设置日期'));
  assert.equal(bars.length, 2);
  const pending = labels.find(label => label.value === '未排期 · 等待反馈');
  assert(pending.y > rowDividers[0] && pending.y + 12 < rowDividers[1]);
});

test('PNG puts each full publish date on one prominent line within its own project group', async () => {
  const { labels, plaques, rowDividers } = await renderToRecordingCanvas({
    start: '2027-01-01', end: '2027-01-01',
    topics: [
      { id: 'first', title: '项目一', publishDate: '2026-12-31' },
      { id: 'second', title: '长项目名称需要换行时保留完整日期徽标'.repeat(3), publishDate: '2027-01-06' },
      { id: 'undated', title: '无发布日期', publishDate: '2027-02-30' }
    ],
    events: []
  });
  assert.equal(plaques.length, 2);
  const dates = labels.filter(label => label.color === '#FFE197');
  assert.deepEqual(dates.map(label => label.value), ['2026.12.31', '2027.01.06']);
  assert.equal(dates[0].font, dates[1].font);
  assert.match(dates[0].font, /^700 23px .*monospace$/);
  for (const [index, date] of dates.entries()) {
    const plaque = plaques[index];
    assert(date.x > plaque.x && date.x < plaque.x + plaque.width);
    assert(date.y > plaque.y && date.y + 23 < plaque.y + plaque.height);
    assert(plaque.y + plaque.height < rowDividers[index]);
  }
  assert(labels.some(label => label.value === '发片日期待定'));
});

test('PNG fits a year on one canvas and prints exact event dates under coarser column labels', async () => {
  const { text, width, bars } = await renderToRecordingCanvas({
    start: '2026-01-01', end: '2026-12-31',
    topics: [{ id: 'a', title: '跨月项目' }],
    events: [{ topicId: 'a', name: '末日发布', start: '2026-12-31', end: '2026-12-31' }]
  });
  assert(text.some(label => label.includes('365 天 · 1 个项目 · 按周')));
  assert(text.includes('末日发布'));
  assert(text.includes('2026-12-31'));
  assert(width < 8192);
  assert.equal(bars.length, 1);
  assert(bars[0].width >= 2);
});

test('PNG bars cover exactly one date width per day on the daily axis', async () => {
  const { bars } = await renderToRecordingCanvas({
    start: '2026-11-02', end: '2027-02-01',
    topics: [{ id: 'a', title: '宽度核对' }],
    events: [
      { topicId: 'a', name: '一天', start: '2026-12-01', end: '2026-12-01', color: '#111111' },
      { topicId: 'a', name: '两天', start: '2026-12-07', end: '2026-12-08', color: '#222222' },
      { topicId: 'a', name: '九天', start: '2026-12-07', end: '2026-12-15', color: '#333333' }
    ]
  });
  const dayWidth = canvas.dateAxis('2026-11-02', '2027-02-01').dayWidth;
  assert.equal(dayWidth, 38);
  const byColor = new Map(bars.map(bar => [bar.color, bar]));
  for (const [color, days] of [['#111111', 1], ['#222222', 2], ['#333333', 9]]) {
    assert.ok(Math.abs(byColor.get(color).width - days * dayWidth) < 1e-9, `${days} 天`);
  }
  assert.ok(Math.abs(byColor.get('#222222').x - byColor.get('#111111').x - 6 * dayWidth) < 1e-9);
});

test('longer ranges still switch to weekly columns and a two-week bar stays two weeks wide', async () => {
  const axis = canvas.dateAxis('2026-01-01', '2026-07-19');
  assert.equal(axis.dayWidth, 8.6);
  assert.equal(axis.columns[1].length, 7);
  const { bars } = await renderToRecordingCanvas({
    start: '2026-01-01', end: '2026-07-19',
    topics: [{ id: 'a', title: '周粒度' }],
    events: [{ topicId: 'a', name: '两周', start: '2026-03-02', end: '2026-03-15', color: '#444444' }]
  });
  assert.ok(Math.abs(bars.find(bar => bar.color === '#444444').width - 14 * 8.6) < 1e-9);
});

test('invalid or reversed dates are rejected before generating a canvas', async () => {
  await assert.rejects(render({ start: '2026-02-31', end: '2026-03-03' }), /有效的开始和结束日期/);
  await assert.rejects(render({ start: '2027-01-01', end: '2026-12-31' }), /不能早于/);
});

test('PNG never turns a date note into a node row or a timeline bar', async () => {
  const { text, bars } = await renderToRecordingCanvas({
    start: '2026-12-01', end: '2026-12-14',
    topics: [{ id: 'a', title: '含日期说明的项目' }],
    events: [
      { topicId: 'a', key: 'outline', name: '大纲', start: '2026-12-03', end: '2026-12-03', color: '#E7CB76' },
      { topicId: 'a', key: 'note', name: '备注 · 菜谱', start: '2026-12-03', end: '2026-12-03', note: true },
      { topicId: 'a', key: 'note', name: '现场提醒', start: '2026-12-09', end: '2026-12-09', note: true }
    ]
  });
  const printed = text.join('');
  assert(!printed.includes('备注'), printed);
  assert(!printed.includes('菜谱'), printed);
  assert(!printed.includes('现场提醒'), printed);
  assert(text.includes('大纲'));
  // Only the real node keeps a bar, so a note can never double up on its own day.
  assert.equal(bars.length, 1);
});

test('PNG names its bar colours in a legend so the sheet explains itself', async () => {
  const { text, labels } = await renderToRecordingCanvas({
    start: '2026-12-01', end: '2026-12-14',
    topics: [{ id: 'a', title: '带图例的项目' }],
    events: [
      { topicId: 'a', name: '拍摄', start: '2026-12-03', end: '2026-12-04', color: '#A5C8E1' },
      { topicId: 'a', name: '发布', start: '2026-12-08', end: '2026-12-08', color: '#B37D56' }
    ]
  });
  assert(text.includes('图例'), text.join(''));
  // Each bar colour is named exactly once, next to its swatch.
  assert.deepEqual(legendNames(labels, '拍摄'), ['拍摄']);
  assert.deepEqual(legendNames(labels, '发布'), ['发布']);
});

test('PNG legend lists only the colours the sheet actually draws', async () => {
  const { text } = await renderToRecordingCanvas({
    start: '2026-12-01', end: '2026-12-14',
    topics: [{ id: 'a', title: '项目' }],
    events: [
      { topicId: 'a', name: '拍摄', start: '2026-12-03', end: '2026-12-04', color: '#A5C8E1' },
      { topicId: 'a', name: '范围之外', start: '2026-12-20', end: '2026-12-21', color: '#123456' }
    ]
  });
  assert(text.includes('拍摄'));
  assert(!text.includes('范围之外'), text.join(''));
});
