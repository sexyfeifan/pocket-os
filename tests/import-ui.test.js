'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

test('新生成的飞书凭证直接显示，生成期间关闭操作不会丢失唯一响应', async () => {
  const handlers = {};
  const dialog = {
    open: false,
    innerHTML: '',
    setAttribute() {},
    addEventListener(name, handler) { handlers[name] = handler; },
    showModal() { this.open = true; },
    close() { this.open = false; handlers.close(); },
    querySelector() { return null; },
    querySelectorAll() { return []; }
  };
  const token = 'poi_example_token_only_available_once';
  let configRequests = 0;
  let finishRotation;
  const pendingRotation = new Promise(resolve => { finishRotation = resolve; });
  const response = body => ({ ok: true, json: async () => body });
  const context = vm.createContext({
    location: { origin: 'https://example.test' },
    document: { getElementById: () => null, createElement: () => dialog, body: { appendChild() {} } },
    flushSave: async () => {}, _dirtyTopics: new Set(), _settingsDirty: false, _topicConflicts: new Map(),
    savingPromise: null,
    async fetch(url) {
      switch (url.split('/').at(-1).split('?')[0]) {
        case 'config':
          if (++configRequests > 2) throw new Error('模拟再次读取设置失败');
          return response({ enabled: true, token: { active: true, suffix: 'old_id' } });
        case 'imports': return response({ total: 0, page: 1, pages: 0, items: [] });
        case 'token': return response(await pendingRotation);
        default: throw new Error('Unexpected request: ' + url);
      }
    }
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'imports.js'), 'utf8'), context);
  await context.PocketImports.open();
  const click = action => {
    const button = { dataset: { importAction: action }, isConnected: true, disabled: false };
    handlers.click({ target: { closest: () => button } });
  };
  const settled = () => new Promise(resolve => setImmediate(resolve));
  click('settings');
  await settled();
  assert.match(dialog.innerHTML, /old_id/);

  click('token');
  click('close');
  assert.equal(dialog.open, true);
  let cancelled = false;
  handlers.cancel({ preventDefault() { cancelled = true; } });
  assert.equal(cancelled, true);
  finishRotation({ token });
  await settled();
  assert.equal(configRequests, 2);
  assert.match(dialog.innerHTML, /尾号 e_once/);
  assert(dialog.innerHTML.includes(token));
  assert.match(dialog.innerHTML, /复制凭证/);
  click('close');
  assert.equal(dialog.open, false);
  assert.equal(dialog.innerHTML, '');
});
