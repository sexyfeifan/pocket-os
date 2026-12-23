'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { once } = require('node:events');

test('普通首页、看板和 API 都经过安全头，API 限流覆盖已存在的路由', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'pocket-headers-'));
  let server;
  try {
    const probe = net.createServer().listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const port = probe.address().port;
    await new Promise(resolve => probe.close(resolve));
    const origin = 'http://127.0.0.1:' + port;
    server = spawn(process.execPath, ['server.js'], {
      cwd: path.resolve(__dirname, '..'),
      env: {
        ...process.env, PORT: String(port), POCKET_OS_DATA_DIR: directory,
        POCKET_OS_PASSWORD: 'headers-test-admin', POCKET_OS_VIEW_PASSWORD: '',
        POCKET_OS_PUBLIC_VIEW: 'false', POCKET_OS_API_RATE_LIMIT: '3'
      },
      stdio: 'ignore'
    });
    const headers = { Authorization: 'Basic ' + Buffer.from('editor:headers-test-admin').toString('base64') };
    const get = (route, client) => fetch(origin + route, { headers: client ? { ...headers, 'x-forwarded-for': client } : headers });
    let home;
    for (let attempt = 0; attempt < 120; attempt++) {
      home = await get('/').catch(() => null);
      if (home) break;
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    assert.equal(home?.status, 200);
    for (const response of [home, await get('/view')]) {
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'self'/);
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
      // The app ships its own stylesheet engine and never evaluates strings.
      assert.doesNotMatch(response.headers.get('content-security-policy'), /unsafe-eval/);
      assert.doesNotMatch(response.headers.get('content-security-policy'), /cdn\.tailwindcss\.com/);
      // Plain HTTP must not claim the host is HTTPS-only.
      assert.equal(response.headers.get('strict-transport-security'), null);
      await response.text();
    }
    const secure = await fetch(origin + '/', { headers: { ...headers, 'x-forwarded-proto': 'https' } });
    assert.equal(secure.status, 200);
    assert.match(secure.headers.get('strict-transport-security'), /max-age=\d+/);
    await secure.text();
    // The workbench must not depend on a third-party script host.
    // A separate client address keeps this request out of the shared rate limit.
    const workbench = await get('/admin', '198.51.100.30');
    assert.equal(workbench.status, 200);
    const html = await workbench.text();
    assert.match(html, /\/vendor\/tailwind-play\.min\.js/);
    assert.doesNotMatch(html, /cdn\.tailwindcss\.com/);
    const vendored = await get('/vendor/tailwind-play.min.js', '198.51.100.30');
    assert.equal(vendored.status, 200);
    assert((await vendored.text()).length > 100000);
    for (const [index, route] of ['/api/system', '/api/access', '/api/view/data'].entries()) {
      const response = await get(route);
      assert.equal(response.status, 200, route);
      assert.equal(response.headers.get('x-ratelimit-limit'), '3');
      assert.equal(response.headers.get('x-ratelimit-remaining'), String(2 - index));
      await response.json();
    }
    const limited = await get('/api/system');
    assert.equal(limited.status, 429);
    assert(Number(limited.headers.get('retry-after')) > 0);
    assert.match((await limited.json()).error, /请求过于频繁/);
    assert.equal((await get('/view')).status, 200);
  } finally {
    if (server && server.exitCode === null && server.signalCode === null) {
      const stopped = once(server, 'exit');
      server.kill();
      await stopped;
    }
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('限流按真实客户端分别计数，反代后面的用户不会共用一个配额', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'pocket-ratelimit-'));
  let server;
  try {
    const probe = net.createServer().listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const port = probe.address().port;
    await new Promise(resolve => probe.close(resolve));
    const origin = 'http://127.0.0.1:' + port;
    server = spawn(process.execPath, ['server.js'], {
      cwd: path.resolve(__dirname, '..'),
      env: {
        ...process.env, PORT: String(port), POCKET_OS_DATA_DIR: directory,
        POCKET_OS_PASSWORD: 'ratelimit-test-admin', POCKET_OS_VIEW_PASSWORD: '',
        POCKET_OS_PUBLIC_VIEW: 'false', POCKET_OS_API_RATE_LIMIT: '2'
      },
      stdio: 'ignore'
    });
    const headers = { Authorization: 'Basic ' + Buffer.from('editor:ratelimit-test-admin').toString('base64') };
    const get = (route, client) => fetch(origin + route, { headers: { ...headers, 'x-forwarded-for': client } });
    for (let attempt = 0; attempt < 120; attempt++) {
      if (await fetch(origin + '/', { headers }).catch(() => null)) break;
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    assert.equal((await get('/api/system', '198.51.100.10')).status, 200);
    assert.equal((await get('/api/system', '198.51.100.10')).status, 200);
    assert.equal((await get('/api/system', '198.51.100.10')).status, 429);
    // Another client behind the same proxy still has its own quota.
    const other = await get('/api/system', '198.51.100.11');
    assert.equal(other.status, 200);
    assert.equal(other.headers.get('x-ratelimit-remaining'), '1');
  } finally {
    if (server && server.exitCode === null && server.signalCode === null) {
      const stopped = once(server, 'exit');
      server.kill();
      await stopped;
    }
    await fs.rm(directory, { recursive: true, force: true });
  }
});
