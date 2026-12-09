const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'schedule-preview.js'), 'utf8');

test('PNG 预览解码失败时仍保留各页原图的下载入口', async () => {
  const elements = new Map(), windowListeners = new Map(), clicks = new Map(), revoked = [];
  let created = 0;
  function element(id) {
    if (!elements.has(id)) elements.set(id, {
      dataset: {}, hidden: true, setAttribute() {},
      addEventListener: (event, fn) => clicks.set(id + ':' + event, fn)
    });
    return elements.get(id);
  }
  element('preview-image').decode = async () => { throw new Error('decode failed'); };
  const opener = { postMessage() {} };
  const origin = 'http://localhost';
  vm.runInNewContext(source, {
    document: { getElementById: element },
    window: { opener, location: { origin }, addEventListener: (event, fn) => windowListeners.set(event, fn),
      removeEventListener: event => windowListeners.delete(event) },
    Blob, setTimeout: () => 1, clearTimeout() {},
    URL: { createObjectURL: () => 'blob:test-' + ++created, revokeObjectURL: url => revoked.push(url) }
  });
  const files = ['第一页.png', '第二页.png'].map(filename => ({ filename, blob: new Blob(['image'], { type: 'image/png' }) }));
  windowListeners.get('message')({ source: opener, origin, data: { type: 'pocket-schedule-preview-result', files } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(element('preview-actions').hidden, false);
  assert.equal(element('preview-image-frame').hidden, true);
  assert.equal(element('preview-scale').disabled, true);
  assert.equal(element('preview-download').download, '第一页.png');
  assert.equal(element('preview-download').href, 'blob:test-1');
  assert.deepEqual(revoked, []);
  assert.match(element('preview-status').textContent, /可以下载 PNG/);
  assert.equal(element('preview-pages').hidden, false);

  clicks.get('preview-next:click')();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(element('preview-download').download, '第二页.png');
  assert.equal(element('preview-download').href, 'blob:test-2');
  assert.deepEqual(revoked, ['blob:test-1']);
  windowListeners.get('pagehide')({ persisted: false });
  assert.deepEqual(revoked, ['blob:test-1', 'blob:test-2']);
});
