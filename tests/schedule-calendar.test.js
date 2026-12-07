const assert = require('node:assert/strict');
const test = require('node:test');
const { render, periodBounds } = require('../schedule-calendar');

async function record(input) {
  let labels = [];
  const pages = [];
  const canvas = {
    getContext: () => ({
      measureText: value => ({ width: Array.from(value).reduce((width, char) => width + (char.charCodeAt(0) > 255 ? 11 : 6), 0) }),
      fillText: (value, x, y) => labels.push({ value, x, y }),
      fillRect() {}, scale() {}, beginPath() {}, roundRect() {}, fill() {}
    }),
    toBlob(callback, type) {
      pages.push({ width: this.width, height: this.height, labels });
      labels = [];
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

test('month PNG draws selected dates once across years and preserves separated shoots, status, notes and unscheduled nodes', async () => {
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
  for (const expected of ['2026 年 12 月', '2027 年 1 月', '周一', '周日', '制作项目 · 备注 · 现场提醒', '制作项目 · 等待大纲', '未排期节点', '未排期', '不适用']) assert(labels.includes(expected), expected);
  assert.equal(labels.filter(value => value === '制作项目 · 拍摄').length, 2);
  assert.equal(labels.filter(value => value === '制作项目 · 跨年并行').length, 2);
  assert.equal(labels.filter(value => value === '原计划 · 等待反馈').length, 2);
  assert(!labels.some(value => value.includes('范围外') || value.includes('项目外')));
  const firstWeek = pages[0].labels.filter(label => ['周一', '周日', '12/30', '12/31'].includes(label.value));
  assert(firstWeek.find(label => label.value === '周一').x < firstWeek.find(label => label.value === '12/30').x);
  assert(firstWeek.find(label => label.value === '12/30').x < firstWeek.find(label => label.value === '12/31').x);
});

test('a crowded day paginates all entries, with no per-day item cap or duplicated events', async () => {
  const events = Array.from({ length: 114 }, (_, index) => ({
    topicId: topic.id, start: '2027-01-05', end: '2027-01-05', name: '节点 ' + index, statusLabel: '进行中'
  }));
  const pages = await record({ start: '2027-01-04', end: '2027-01-10', mode: 'week', topics: [topic], events });
  assert(pages.length > 1);
  const labels = labelsOf(pages);
  assert(labels.includes('Pocket OS · 周历'));
  assert(labels.includes('01/05 · 续'));
  assert(labels.includes('第 ' + pages.length + ' / ' + pages.length + ' 张'));
  for (const event of events) assert.equal(labels.filter(value => value === topic.title + ' · ' + event.name).length, 1, event.name);
  assert(pages.every(page => page.width * page.height <= 14_000_000 && page.height <= 8192));
});
