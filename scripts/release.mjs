#!/usr/bin/env node
// 一键发布：升版本 → 写 CHANGELOG → 跑检查 → 提交打标签 → 推 GitHub → 构建镜像
// → 上传 GitHub Release 附件 → 推 Forgejo。默认拒绝在脏工作区上运行。
//
// 用法：
//   node scripts/release.mjs 1.9.72 --notes "本次改了什么" [--notes-file file]
//   node scripts/release.mjs 1.9.72 --notes-file notes.md --dry-run
//
// 可选参数：
//   --dry-run        只打印将要执行的步骤，不改文件、不提交、不构建
//   --skip-docker    不构建 / 推送 Docker 镜像（--skip-docker 时也不会生成 Release 的压缩包）
//   --skip-gh        不创建 GitHub Release
//   --skip-forgejo   不推 Forgejo
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const argv = process.argv.slice(2);
const flag = name => argv.includes(name);
const value = name => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};

const DRY = flag('--dry-run');
const SKIP_DOCKER = flag('--skip-docker');
const SKIP_GH = flag('--skip-gh');
const SKIP_FORGEJO = flag('--skip-forgejo');
const version = argv.find(a => /^\d+\.\d+\.\d+$/.test(a));
const notesArg = value('--notes');
const notesFile = value('--notes-file');

const die = message => { console.error('✗ ' + message); process.exit(1); };
const step = title => console.log('\n▶ ' + title);
const run = (cmd, args, opts = {}) => {
  const line = [cmd, ...args].join(' ');
  if (DRY) { console.log('  $ ' + line); return ''; }
  return execFileSync(cmd, args, { cwd: root, stdio: 'inherit', ...opts });
};

if (!version) die('需要版本号，例如：node scripts/release.mjs 1.9.72 --notes "修复……"');
if (notesArg === undefined && notesFile === undefined) die('需要 --notes "…" 或 --notes-file 路径');

const pkgPath = path.join(root, 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
if (version === pkg.version) die(`版本已是 ${version}`);
const cmp = (a, b) => a.localeCompare(b, undefined, { numeric: true });
if (cmp(version, pkg.version) <= 0) die(`新版本 ${version} 必须大于当前 ${pkg.version}`);

let notes = notesArg;
if (notes === undefined) notes = fs.readFileSync(path.resolve(notesFile), 'utf8');
notes = notes.trim();
if (!notes) die('发布说明不能为空');

// 工作区必须干净、且位于 main 上，避免把别人的改动一起提交。
step('检查工作区');
const branch = DRY ? 'main' : execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: root }).toString().trim();
if (branch !== 'main') die(`当前分支是 ${branch}，发布只能在 main 上进行`);
if (!DRY) {
  const dirty = execFileSync('git', ['status', '--porcelain'], { cwd: root }).toString().trim();
  if (dirty) die('工作区有未提交的改动，请先提交或 stash：\n' + dirty);
} else {
  console.log('  (dry-run) 跳过工作区干净检查');
}

const now = new Date();
const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
const tag = 'v' + version;

const edits = [
  ['package.json', /"version": "[^"]+"/, `"version": "${version}"`],
  ['package-lock.json', /"version": "[^"]+"/, `"version": "${version}"`, 2],
  ['docker-compose.yml', /image: sexyfeifan\/pocket-os:[^\s]+/, `image: sexyfeifan/pocket-os:${version}`],
  ['README.md', /当前镜像版本为 \*\*v[0-9.]+\*\*/, `当前镜像版本为 **v${version}**`],
  ['README.md', /\[v[0-9.]+ Release\]\(https:\/\/github\.com\/sexyfeifan\/pocket-os\/releases\/tag\/v[0-9.]+\)/, `[v${version} Release](https://github.com/sexyfeifan/pocket-os/releases/tag/${tag})`],
];

step(`升版本到 ${version}`);
for (const [file, pattern, replacement, limit] of edits) {
  const full = path.join(root, file);
  const source = fs.readFileSync(full, 'utf8');
  if (!pattern.test(source)) die(`${file} 里找不到要替换的版本标记：${pattern}`);
  let count = 0;
  const next = source.replace(new RegExp(pattern.source, 'g'), match => {
    if (limit !== undefined && count >= limit) return match;
    count++;
    return replacement;
  });
  if (DRY) { console.log(`  (dry-run) ${file} ← ${replacement}`); continue; }
  fs.writeFileSync(full, next);
}

step('写 CHANGELOG');
const changelogPath = path.join(root, 'CHANGELOG.md');
const changelog = fs.readFileSync(changelogPath, 'utf8');
if (!changelog.startsWith('# 更新日志\n\n')) die('CHANGELOG.md 格式不符（应以“# 更新日志”开头）');
if (changelog.includes(`## ${version} —`)) die(`CHANGELOG.md 已经有 ${version}`);
if (DRY) console.log(`  (dry-run) 在 CHANGELOG.md 顶部加入 ${version} 的条目`);
else fs.writeFileSync(changelogPath, '# 更新日志\n\n' +
  `## ${version} — ${date}\n\n${notes}\n\n` + changelog.slice('# 更新日志\n\n'.length));

step('运行 npm run check');
run('npm', ['run', 'check']);

step('提交并打标签');
run('git', ['add', '-A']);
run('git', ['commit', '-m', `release: v${version}\n\n${notes}`]);
run('git', ['tag', tag]);

step('推送到 GitHub');
run('git', ['push', 'origin', 'main']);
run('git', ['push', 'origin', tag]);

if (!SKIP_DOCKER) {
  step('构建并推送 Docker 镜像（amd64 + arm64）');
  run('docker', ['buildx', 'build', '--builder', 'pocket-builder',
    '--platform', 'linux/amd64,linux/arm64', '-t', `sexyfeifan/pocket-os:${version}`, '--push', '.']);

  step('生成并上传 Release 附件');
  const work = DRY ? `/tmp/pocket-release-${version}` : fs.mkdtempSync(path.join(fs.realpathSync(path.join(root, '..')), '.pocket-release-'));
  console.log('  临时目录: ' + work);
  if (!DRY) {
    fs.mkdirSync(path.join(work, 'src'), { recursive: true });
    execFileSync('sh', ['-c', `git archive ${tag} | tar -x -C ${JSON.stringify(path.join(work, 'src'))}`], { cwd: root });
  }
  for (const arch of ['amd64', 'arm64']) {
    const tarball = path.join(work, `pocket-os-${version}-linux-${arch}.tar`);
    run('docker', ['buildx', 'build', '--builder', 'pocket-builder', '--platform', `linux/${arch}`,
      '--build-arg', `VERSION=${version}`, '--output', `type=docker,dest=${tarball}`,
      '-t', `pocket-os:rel-${version}-${arch}`, path.join(work, 'src')]);
    if (!DRY) execFileSync('gzip', ['-9', '-f', tarball]);
  }
  if (DRY) console.log('  $ (在临时目录) shasum -a 256 *.tar.gz > SHA256SUMS');
  else execFileSync('sh', ['-c',
    `shasum -a 256 pocket-os-${version}-linux-amd64.tar.gz pocket-os-${version}-linux-arm64.tar.gz > SHA256SUMS`],
    { cwd: work, stdio: 'inherit' });
  if (!SKIP_GH) {
    run('gh', ['release', 'create', tag, '--repo', 'sexyfeifan/pocket-os', '--title', `Pocket OS ${tag}`,
      '--notes', `${notes}\n\n镜像：sexyfeifan/pocket-os:${version}（linux/amd64、linux/arm64）。`]);
    run('gh', ['release', 'upload', tag,
      path.join(work, `pocket-os-${version}-linux-amd64.tar.gz`),
      path.join(work, `pocket-os-${version}-linux-arm64.tar.gz`),
      path.join(work, 'SHA256SUMS'), '--repo', 'sexyfeifan/pocket-os']);
  }
}

if (!SKIP_FORGEJO) {
  step('推送到 Forgejo');
  run('git', ['push', 'forgejo', 'main']);
  run('git', ['push', 'forgejo', tag]);
  console.log('  提示：Forgejo 的 Release 需要在服务器上同步：');
  console.log('  docker exec -u git forgejo sh -c "cd /var/lib/gitea && forgejo admin repo-sync-releases"');
  console.log('  （同步后若是 is_tag 占位记录，需要转正并上传附件）');
}

step('部署');
console.log('  线上（fnOS）需要在 Docker 界面把 pocket-os 的镜像标签改成 ' + version + ' 并重建；');
console.log('  或用： docker compose pull && docker compose up -d');

console.log(`\n${DRY ? '（dry-run）将发布' : '发布完成'}：${tag}`);
