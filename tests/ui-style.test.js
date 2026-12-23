'use strict';

// Interface rules that must hold for every release. They are checked here so a
// new component cannot quietly drift away from the shared spacing, colour and
// type rules. See docs/design-rules.md for the reasoning behind each rule.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');

const STYLE_FILES = [
  'index.html', 'view.html', 'ai-guide.html', 'canbox.html', 'schedule-preview.html',
  'viewer.css', 'forms.css', 'workbench.css', 'publish-badge.css', 'schedule-preview.css',
  'ai-guide.css', 'st-sync-ui.css', 'staff-ui.css', 'feishu-gantt-ui.css',
  'viewer.js', 'editor.js', 'workbench.js', 'workflow.js', 'ai-guide.js',
  'st-sync-ui.js', 'staff-ui.js', 'feishu-gantt-ui.js', 'schedule-image.js', 'schedule-panorama.js'
];

const read = file => fs.readFileSync(path.join(root, file), 'utf8');

// Decorations are not icons. Arrows and ticks are functional marks and stay.
const DECORATIVE_EMOJI = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{1F1E6}-\u{1F1FF}]/u;
const ALLOWED_SYMBOLS = /[\u2190-\u21FF\u2713-\u2718]/u;

const CJK_FONTS = [
  'PingFang SC', 'PingFang TC', 'HarmonyOS Sans SC', 'MiSans', 'Noto Sans SC',
  'Noto Sans CJK SC', 'Source Han Sans SC', 'Microsoft YaHei'
];

// One ladder for corners: 3/4 small marks, 6 tags, 8 controls, 12 panels,
// 16 cards, 20 dialogs.
const RADIUS_LADDER = new Set([3, 4, 6, 8, 12, 16, 20, 24]);

// Module spacing rides the 8px rhythm; 4 and 6 stay available for tight stacks.
const MODULE_SPACING = new Set([0, 2, 4, 6, 8, 12, 16, 20, 24, 32, 40, 48, 56, 64]);

const MODULE_SELECTORS = [
  'header', 'main', '.card', '.panel', '.cards', '.overview-grid', 'dialog',
  '.filters', '.date-controls', '.timeline-tools', '.attention-grid',
  '.detail-project-card', '.workflow-overview', '.workflow-toolbar', '.gantt-scroll',
  '.month-grid', '.calendar-scroll', '.timeline-scroll', '.workflow-review',
  '.tool-drawer', '.editor-outlook', '.sync-comparison', '.staff-directory',
  '.staff-dialog', '.gantt-sync-project', '.st-sync-modes', '.workflow-fields',
  '.workflow-history', '.section-group', '.action-group', '.editor-section',
  '.editor-calendar-section'
];

const AI_COPY = [
  '全链路赋能', '一站式智能', '实时协同核心', '智能化总览', '全面掌控',
  '一键开启高效', '智能洞察', 'AI-powered', 'all-in-one', 'holistic', 'synergy',
  'supercharge', 'seamless workflow', 'empowering'
];

function rulesOf(source) {
  const rules = [];
  const pattern = /([^{}]+)\{([^{}]*)\}/g;
  let match;
  while ((match = pattern.exec(source))) {
    rules.push({ selector: match[1].trim().split('\n').pop().trim(), body: match[2] });
  }
  return rules;
}

test('界面不使用装饰性 emoji', () => {
  const offenders = [];
  for (const file of STYLE_FILES) {
    const source = read(file);
    source.split('\n').forEach((line, index) => {
      for (const char of line) {
        if (!DECORATIVE_EMOJI.test(char) || ALLOWED_SYMBOLS.test(char)) continue;
        offenders.push(`${file}:${index + 1} ${char}`);
      }
    });
  }
  assert.deepEqual(offenders, [], `装饰性 emoji: ${offenders.join(', ')}`);
});

test('每个字体栈都指定了中文回退', () => {
  const missing = [];
  for (const file of STYLE_FILES) {
    if (!/\.(css|html)$/.test(file)) continue;
    const source = read(file);
    const stacks = source.match(/font-family\s*:\s*[^;{}]+/g) || [];
    const shorthands = source.match(/(?<![\w-])font\s*:\s*[^;{}]+/g) || [];
    for (const stack of [...stacks, ...shorthands]) {
      if (/inherit|initial|unset/i.test(stack)) continue;
      if (!CJK_FONTS.some(font => stack.includes(font))) {
        missing.push(`${file}: ${stack.replace(/\s+/g, ' ').trim().slice(0, 90)}`);
      }
    }
  }
  assert.deepEqual(missing, [], `缺少中文回退的字体栈:\n${missing.join('\n')}`);
});

test('页面不依赖第三方字体 CDN', () => {
  const offenders = [];
  for (const file of [...STYLE_FILES, 'server.js']) {
    const source = read(file);
    if (/fonts\.googleapis\.com|fonts\.gstatic\.com/.test(source)) offenders.push(file);
  }
  assert.deepEqual(offenders, [], `仍引用外部字体 CDN: ${offenders.join(', ')}`);
});

test('内容安全策略不再放行外部字体域', () => {
  const policy = read('server.js').match(/const securityPolicy = \[([\s\S]*?)\]\.join/);
  assert.ok(policy, '找不到 securityPolicy');
  assert.ok(!/fonts\.googleapis\.com|fonts\.gstatic\.com/.test(policy[1]), 'CSP 仍放行外部字体域');
});

test('圆角只使用共享阶梯', () => {
  const offenders = [];
  for (const file of STYLE_FILES) {
    if (!/\.(css|html)$/.test(file)) continue;
    for (const rule of rulesOf(read(file))) {
      for (const match of rule.body.matchAll(/border-radius\s*:\s*([^;}]+)/g)) {
        const pixels = [...match[1].matchAll(/(\d+)px/g)].map(item => Number(item[1]));
        for (const value of pixels) {
          if (!RADIUS_LADDER.has(value)) offenders.push(`${file} ${rule.selector} → ${value}px`);
        }
      }
    }
  }
  assert.deepEqual(offenders, [], `圆角超出阶梯:\n${offenders.join('\n')}`);
});

test('模块级间距落在 8px 栅格上', () => {
  const offenders = [];
  for (const file of STYLE_FILES) {
    if (!/\.(css|html)$/.test(file)) continue;
    for (const rule of rulesOf(read(file))) {
      if (!MODULE_SELECTORS.some(name => rule.selector.includes(name))) continue;
      for (const match of rule.body.matchAll(/(?<![\w-])(margin|padding|gap)(?:-[a-z]+)?\s*:\s*([^;}]+)/g)) {
        const pixels = [...match[2].matchAll(/(\d+)px/g)].map(item => Number(item[1]));
        for (const value of pixels) {
          if (!MODULE_SPACING.has(value)) {
            offenders.push(`${file} ${rule.selector} → ${match[1]}:${match[2].trim()}`);
          }
        }
      }
    }
  }
  assert.deepEqual(offenders, [], `模块间距超出栅格:\n${offenders.join('\n')}`);
});

test('数字与日期列使用等宽数字', () => {
  const covers = (file, selector) => rulesOf(read(file)).some(rule =>
    rule.selector.split(',').some(part => part.trim() === selector)
    && /tabular-nums/.test(rule.body));
  for (const selector of ['.timeline-progress', '.timeline-date', '.node time', '.filters #count', '.card .date']) {
    assert.ok(covers('viewer.css', selector), `${selector} 未启用 tabular-nums`);
  }
  assert.ok(covers('workbench.css', '.attention-grid small'), '工作台数字列未启用 tabular-nums');
  assert.ok(covers('publish-badge.css', '.publish-badge__date'), '发片日期未启用 tabular-nums');
});

test('导出图片带有说明颜色含义的图例', () => {
  const image = read('schedule-image.js');
  assert.match(image, /function legendEntries\(/, '排期表导出缺少图例');
  assert.match(image, /function drawLegend\(/, '排期表导出缺少图例绘制');
  assert.match(image, /drawLegend\(ctx, legend/, '排期表导出没有调用图例');
  const panorama = read('schedule-panorama.js');
  assert.match(panorama, /helpers\.drawLegend\(/, '全景导出没有调用图例');
});

test('界面文案不使用 AI 腔套话', () => {
  const offenders = [];
  for (const file of STYLE_FILES) {
    if (!/\.(html|js)$/.test(file)) continue;
    const source = read(file);
    for (const phrase of AI_COPY) {
      if (source.includes(phrase)) offenders.push(`${file}: ${phrase}`);
    }
  }
  assert.deepEqual(offenders, [], `AI 腔文案:\n${offenders.join('\n')}`);
});

test('界面文案不含装饰性感叹号', () => {
  const offenders = [];
  for (const file of ['index.html', 'view.html', 'ai-guide.html']) {
    const source = read(file);
    for (const match of source.matchAll(/>([^<>]{0,40})[!！]([^<>]{0,40})</g)) {
      const context = `${match[1]}!${match[2]}`;
      if (/[=!<>]/.test(context)) continue;
      offenders.push(`${file}: ${context.trim()}`);
    }
  }
  assert.deepEqual(offenders, [], `文案中的感叹号:\n${offenders.join('\n')}`);
});

test('交互动效尊重系统的减少动态偏好', () => {
  const css = read('viewer.css');
  assert.match(css, /prefers-reduced-motion/, '视觉动效没有 reduced-motion 处理');
  const js = read('viewer.js');
  assert.match(js, /prefers-reduced-motion/, '惯性拖拽没有检查 reduced-motion');
  assert.match(js, /view-tab-indicator/, '缺少视图标签滑块');
});

test('加载骨架与弹窗动效存在，并带静态回退', () => {
  const html = read('view.html');
  assert.match(html, /class="loading-skeleton"/, 'view.html 缺少加载骨架');
  const css = read('viewer.css');
  assert.match(css, /\.loading-skeleton/, '缺少骨架样式');
  assert.match(css, /dialog\[open\]\{animation:dialogIn/, '弹窗缺少打开动画');
  assert.match(css, /loading-skeleton span\{animation:none\}/, '骨架没有 reduced-motion 回退');
  const js = read('viewer.js');
  assert.match(js, /e\.key==='\/'/, '缺少 / 搜索快捷键');
  assert.match(js, /'1234'\.indexOf\(e\.key\)/, '缺少 1–4 切换视图快捷键');
});

test('列宽把手、搜索高亮与日期胶囊都已接线', () => {
  const viewer = read('viewer.js');
  assert.match(viewer, /timeline-width-handle/, '缺少时间轴列宽把手');
  assert.match(viewer, /prefs\.timelineTitleWidth/, '列宽没有持久化');
  assert.match(viewer, /function hl\(/, '缺少搜索高亮函数');
  assert.match(viewer, /<mark class="hit">/, '没有输出高亮标记');
  const css = read('viewer.css');
  assert.match(css, /mark\.hit\{/, '缺少高亮样式');
  const admin = read('index.html');
  assert.match(admin, /id="ganttDragPill"/, '缺少拖拽日期胶囊元素');
  assert.match(admin, /placeGanttDragPill\(/, '没有显示日期胶囊');
  assert.match(admin, /hideGanttDragPill\(/, '没有隐藏日期胶囊');
});

test('设置弹窗里 Bark 区块在可滚动内容内，没有被提前闭合的 div 挤出去', () => {
  const html = read('index.html');
  const open = html.indexOf('class="flex-1 overflow-y-auto form-panel-section"');
  const bark = html.indexOf('id="bark-url"');
  assert.ok(open > 0 && bark > open);
  let depth = 0;
  const token = /<div\b|<\/div>/g;
  token.lastIndex = open;
  let match;
  while ((match = token.exec(html)) && match.index < bark) depth += match[0] === '</div>' ? -1 : 1;
  assert.ok(depth > 0, `Bark 区块的 div 深度是 ${depth}，应在滚动容器里面`);
});
