'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const pkg = require('../package.json');
const hasReleaseFiles = fs.existsSync(path.join(root, 'scripts', 'release.mjs')) && fs.existsSync(path.join(root, 'CHANGELOG.md'));

test('release 脚本 dry-run 打印步骤且不改文件', { skip: !hasReleaseFiles }, () => {
  const next = pkg.version.replace(/(\d+)$/, (m) => String(Number(m) + 1));
  const changelog = path.join(root, 'CHANGELOG.md');
  const before = fs.readFileSync(changelog, 'utf8');
  const out = execFileSync(process.execPath, ['scripts/release.mjs', next, '--notes', '测试', '--dry-run'],
    { cwd: root }).toString();
  assert.match(out, /\(dry-run\)/);
  assert.match(out, new RegExp(next));
  assert.equal(fs.readFileSync(changelog, 'utf8'), before, 'dry-run 不应改 CHANGELOG');
});

test('release 脚本拒绝与当前版本相同的版本号', { skip: !hasReleaseFiles }, () => {
  const r = spawnSync(process.execPath, ['scripts/release.mjs', pkg.version, '--notes', 'x', '--dry-run'],
    { cwd: root });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr.toString(), /版本已是|必须大于当前/);
});

test('release 脚本需要发布说明', { skip: !hasReleaseFiles }, () => {
  const next = pkg.version.replace(/(\d+)$/, (m) => String(Number(m) + 1));
  const r = spawnSync(process.execPath, ['scripts/release.mjs', next, '--dry-run'], { cwd: root });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr.toString(), /--notes/);
});
