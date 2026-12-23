const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const schedule = require('../schedule');

function memoryStorage() {
  const entries = new Map();
  return {
    get length() { return entries.size; },
    key: index => [...entries.keys()][index] ?? null,
    setItem: (key, value) => entries.set(String(key), String(value)),
    getItem: key => entries.get(key) ?? null,
    removeItem: key => entries.delete(key)
  };
}

// Run the actual frontend handlers against isolated data; no real server or user data.
function app({ storage = memoryStorage(), session = memoryStorage(), navigation = 'navigate' } = {}) {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const code = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)]
    .map(m => m[1]).find(s => s.includes('const CATEGORIES'));
  const elements = new Map();
  function element(id) {
    if (!elements.has(id)) elements.set(id, { value: '', innerHTML: '', textContent: '', dataset: {},
      style: {}, classList: { add() {}, remove() {}, toggle() {} }, addEventListener() {}, setAttribute() {}, focus() {}, select() {}, contains() {return false;}, showModal() {this.open=true;}, close() {this.open=false;}, querySelector: () => null, querySelectorAll: () => [] });
    return elements.get(id);
  }
  function createElement(tag) {
    if (tag !== 'div') return element('created');
    return {
      textContent: '',
      get innerHTML() {
        return String(this.textContent).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      }
    };
  }
  const context = vm.createContext({ console, PocketSchedule: schedule, PocketWorkflow: require('../workflow'),
    PocketSyncMerge: require('../sync-merge'), PocketNodeOrder: require('../node-order'), PocketDraftStore: require('../draft-store'),
    PocketCanbox: require('../canbox-model'), PocketTimeline: require('../timeline'), structuredClone,
    setTimeout: () => 1, clearTimeout() {}, setInterval: () => 1, requestAnimationFrame() {},
    document: { addEventListener() {}, removeEventListener() {}, activeElement: null,
      getElementById: element, querySelector: () => element('query'), querySelectorAll: () => [],
      createElement, body: { appendChild: node => elements.set(node.id, node) } },
    window: { addEventListener() {}, innerWidth: 1200 }, navigator: { userAgent: 'test' },
    localStorage: storage, sessionStorage: session,
    performance: {getEntriesByType: () => [{type: navigation}]},
    confirm: () => true, alert() {}, fetch: async () => ({ ok: true, json: async () => ({ _version: 1 }) })
  });
  const workbench = fs.readFileSync(path.join(__dirname,'..','workbench.js'),'utf8');
  vm.runInContext(workbench.slice(0,workbench.lastIndexOf('initWorkbench();')), context);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'..','editor.js'),'utf8'),context);
  vm.runInContext(code.slice(0, code.indexOf('  // ── 初始化 ──')), context);
  const realEditorRender = vm.runInContext('renderEditPage', context);
  const realScheduleRefresh = vm.runInContext('refreshScheduleViews', context);
  const realSidebarRender = vm.runInContext('renderTopicList', context);
  vm.runInContext(`renderAll = renderEditPage = renderTopicList = refreshScheduleViews = refreshWorkflowStatus = showToast = logAction = switchView = loadSystemInfo = initMobile = () => {};
    appState.topics = [{id:'test', title:'Example', _version:0, publishDate:'2026-09-20', preparationTasks:[], productionSteps:[
      {key:'script',name:'脚本',startDate:'2026-09-01',endDate:'2026-09-02',duration:2,done:true},
      {key:'shoot',name:'拍摄',startDate:'2026-09-03',endDate:'2026-09-08',duration:3,segments:[{start:'2026-09-03',end:'2026-09-04'},{start:'2026-09-08',end:'2026-09-08'}]},
      {key:'acopy',name:'ACO',startDate:'2026-09-09',endDate:'2026-09-11',duration:3},
      {key:'custom_review',name:'审片',orderRole:'custom',startDate:'2026-09-12',endDate:'2026-09-12',duration:1},
      {key:'publish',name:'发布',startDate:'2026-09-20',endDate:'2026-09-20',duration:1}
    ]}]; selectedTopicId = 'test';`, context);
  return { context, element, realEditorRender, realScheduleRefresh, realSidebarRender, run: code => vm.runInContext(code, context),
    data: () => JSON.parse(vm.runInContext('JSON.stringify(appState.topics[0])', context)) };
}

test('新建先输入名称，打开和取消不写入空项目，提交后默认自动推进',()=>{
  const a=app(),before=a.data();a.run('createTopic()');
  assert.equal(a.run('appState.topics.length'),1);assert.deepEqual(a.data(),before);
  a.element('new-project-name').value='';a.run('submitNewProject()');assert.equal(a.run('appState.topics.length'),1);
  a.element('new-project-name').value='新项目';a.element('create-template').value='talk';a.element('create-progression').value='calendar';a.run('submitNewProject()');
  assert.equal(a.run('appState.topics.length'),2);assert.equal(a.run('appState.topics[1].progressionMode'),'calendar');
});
test('编辑页、侧栏和卡片使用真实渲染函数，日期入口在节点前，管理操作在末尾',()=>{
  const a=app();const html=a.run('projectEditorHtml(appState.topics[0])');
  const calendarHeading = html.indexOf('<h3>项目日历</h3>');
  assert(html.indexOf('项目设置')<calendarHeading);assert(calendarHeading<html.indexOf('制作节点'));
  assert(html.indexOf('制作节点')<html.indexOf('项目管理'));assert(!html.includes('id="topic-publish"'));
  assert.match(a.run('renderTopicItem(appState.topics[0])'),/topic-item/);
  a.run('renderCardList(); renderTopicSummaries()');
});
test('侧栏和卡片转义导入的拍摄日期范围与横竖屏标记',()=>{
  const a=app();
  a.run(`appState.topics[0].canboxImport = {shootStart:'<img src=x onerror=alert(1)>', shootEnd:'2026-12-05'};
    appState.topics[0].formats = ['x" onerror="alert(1)'];`);
  const item=a.run('renderTopicItem(appState.topics[0])');
  assert.doesNotMatch(item,/<img src=x|onerror="alert/);
  assert.match(item,/alt="x&quot; onerror=&quot;alert\(1\)"/);
  a.run('renderTopicSummaries()');
  const card=a.element('topic-summaries').innerHTML;
  assert.doesNotMatch(card,/<img src=x|onerror="alert/);
  assert.match(card,/&lt;img src=x onerror=alert\(1\)&gt;~2026-12-05/);
});
test('可见性修改在保存途中不会被旧响应覆盖',async()=>{
  const a=app();
  const calls=[];
  let release;
  const inFlight=new Promise(resolve=>{release=resolve;});
  a.context.fetch=async(url,options)=>{
    calls.push({headers:options.headers,body:JSON.parse(options.body)});
    if(calls.length===1)await inFlight;
    return {ok:true,status:200,json:async()=>({_version:1,topic:{...JSON.parse(options.body),_version:1}})};
  };
  const first=a.run(`editProjectVisibility('test','private'); flushSave()`);
  a.run(`editProjectVisibility('test','public')`);
  release();
  await first;
  assert.equal(a.run('appState.topics[0].privateProject'),false);
  assert.equal(a.run(`_visibilityChanged.has('test')`),true);
  await a.run('flushSave()');
  assert.equal(calls.length,2);
  assert.equal(calls[0].headers['X-Pocket-Visibility'],'1');
  assert.equal(calls[1].headers['X-Pocket-Visibility'],'1');
  assert.equal(calls[1].body.privateProject,false);
});
test('自动合并保留本机尚未提交的可见性修改',()=>{
  const a=app();
  a.run(`_topicBases.set('test', PocketSyncMerge.baseSnapshot(appState.topics[0])); editProjectVisibility('test','private');`);
  a.run(`reconcileRemoteTopic('test', { ...structuredClone(appState.topics[0]), _version: 5, privateProject: false, title: '服务器版本' })`);
  assert.equal(a.run('appState.topics[0].title'),'服务器版本');
  assert.equal(a.run('appState.topics[0].privateProject'),true);
  assert.equal(a.run(`_dirtyTopics.has('test')`),true);
  assert.equal(a.run(`_visibilityChanged.has('test')`),true);
});
test('草稿记录尚未提交的可见性修改',()=>{
  const a=app();
  a.run(`editProjectVisibility('test','private')`);
  assert.deepEqual(JSON.parse(a.run('JSON.stringify(currentPendingDraft())')).visibility,['test']);
});
test('保存失败后重试间隔递增',async()=>{
  const a=app();
  const delays=[];
  a.context.setTimeout=(run,delay)=>{delays.push(delay);return delays.length;};
  a.context.fetch=async()=>{throw new Error('offline');};
  a.run(`markDirty('test')`);
  for(let attempt=0;attempt<3;attempt++)await a.run('flushSave()');
  assert.deepEqual(delays,[1500,3000,6000]);
});
test('编辑页在第一条拍摄前只读显示老刀出镜，并在名单刷新后原位更新', () => {
  const a = app();
  const editor = () => a.run('projectEditorHtml(appState.topics[0])');
  assert.match(editor(), /id="editor-appearance-row" hidden/);
  a.run(`const topic = appState.topics[0];
    topic.feishuGantt = {appearance: {start: '2026-09-03', end: '2026-09-04'}};
    topic.canboxImport = {syncNotices: [
      {id: 'noticed', date: '2026-09-04', status: '已确认', laodao: true},
      {id: 'pending', date: '2026-09-05', status: '待确认', laodao: true},
      {id: 'later', date: '2026-09-08', status: '已确认', laodao: true}
    ]};`);
  const before = a.data();
  const html = editor();
  const row = html.slice(html.indexOf('id="editor-appearance-row"'), html.indexOf('id="step-row-shoot"'));
  assert(html.indexOf('id="step-row-script"') < html.indexOf('id="editor-appearance-row"'));
  assert.match(row, /<strong>老刀出镜<\/strong>/);
  assert.match(row, /2026-09-03<\/time> 至 <time datetime="2026-09-04">2026-09-04<\/time>/);
  assert.match(row, /<time datetime="2026-09-08">2026-09-08<\/time>/);
  assert.doesNotMatch(row, /2026-09-05|data-node-key|<input|<button/);
  assert.deepEqual(a.data(), before);

  a.run(`currentView = 'edit'; delete topic.feishuGantt; delete topic.canboxImport;
    refreshGanttAppearanceMarkers();`);
  assert.equal(a.element('editor-appearance-row').hidden, true);
  assert.equal(a.element('editor-appearance-dates').innerHTML, '');
  a.context.PocketStaffUI = {appearanceDates: () => ['2026-09-09'], projectHtml: () => ''};
  a.run(`topic.productionSteps = topic.productionSteps.filter(step => step.key !== 'shoot');
    refreshGanttAppearanceMarkers();`);
  assert.equal(a.element('editor-appearance-row').hidden, false);
  assert.match(a.element('editor-appearance-dates').innerHTML, /2026-09-09/);
  const withoutShoot = editor();
  assert(withoutShoot.indexOf('id="editor-appearance-row"') < withoutShoot.indexOf('id="step-row-acopy"'));
});
test('单项目日历 PNG 使用页首的项目入口，延期时隐藏', () => {
  const a = app();
  const editor = () => a.run('projectEditorHtml(appState.topics[0])');
  const html = editor();
  const headerActions = html.slice(html.indexOf('class="editor-top-actions"'), html.indexOf('class="editor-project-heading"'));
  assert.match(headerActions, /data-schedule-image-summary\s+data-schedule-image-layout="calendar-month" data-schedule-image-project="test"/);
  assert.equal((html.match(/导出单项目日历/g) || []).length, 1);
  a.run("appState.topics[0].projectDeferred = { at: '2026-12-07T00:00:00.000Z', reason: '' }");
  assert.doesNotMatch(editor(), /导出单项目日历/);
});
test('工作台排期表沿用列表筛选，项目编辑只导出当前项目，延期项目排除', () => {
  const a = app();
  a.run(`appState.topics.push(
    { ...appState.topics[0], id: 'other', title: '另一项目', publishDate: '2026-09-10' },
    { ...appState.topics[0], id: 'done', title: 'Example 已完成', completed: true, publishDate: '2026-09-22' },
    { ...appState.topics[0], id: 'deferred', title: 'Example 延期', projectDeferred: { at: '2026-12-07T00:00:00.000Z', reason: '' } }
  );`);
  const exportedIds = () => Array.from(a.run('workbenchScheduleExportProjects().map(topic => topic.id)'));
  assert.deepEqual(exportedIds(), ['other', 'test']);
  a.run(`currentView = 'card'; workbenchFilter.query = 'Example'; workbenchFilter.completed = true;`);
  assert.deepEqual(exportedIds(), ['test', 'done']);
  a.run(`workbenchFilter.completed = false; workbenchFilter.lifecycle = 'completed';`);
  assert.deepEqual(exportedIds(), ['done']);
  a.run(`currentView = 'edit'; selectedTopicId = 'other';`);
  assert.deepEqual(exportedIds(), ['other']);
  a.run('refreshDrawerExports()');
  assert.equal(a.element('export-view-image').textContent, '导出本项目排期表 PNG');
  assert.equal(a.element('export-project-calendar').hidden, false);
  a.run(`selectedTopicId = 'deferred';`);
  assert.deepEqual(exportedIds(), []);
  a.run('refreshDrawerExports()');
  assert.equal(a.element('export-project-calendar').hidden, true);
});
test('工作台已完成分组记住展开，搜索可找到归档项目并保留延期分组', () => {
  const a = app();
  const list = a.element('topic-list');
  const completedGroup = /<details id="completed-projects"[^>]*>/;
  a.run(`appState.topics.push(
    { ...appState.topics[0], id: 'archived', title: '归档拍摄', completed: true },
    { ...appState.topics[0], id: 'otherArchive', title: '别的归档', completed: true },
    { ...appState.topics[0], id: 'deferred', title: '待恢复', projectDeferred: { at: '2026-12-07T00:00:00.000Z', reason: '' } }
  );`);
  a.realSidebarRender();
  assert.doesNotMatch(list.innerHTML.match(completedGroup)[0], /\bopen\b/);
  list.querySelector = selector => selector === '#completed-projects' ? { open: true } : null;
  a.realSidebarRender();
  assert.match(list.innerHTML.match(completedGroup)[0], /\bopen\b/);

  list.querySelector = () => null;
  a.element('workbench-search').value = '没有这条记录';
  a.run('setWorkbenchFilter()');
  a.realSidebarRender();
  assert.doesNotMatch(list.innerHTML, completedGroup);
  a.element('workbench-search').value = '';
  a.run('setWorkbenchFilter()');
  a.realSidebarRender();
  assert.match(list.innerHTML.match(completedGroup)[0], /\bopen\b/);

  a.element('workbench-search').value = '归档拍摄';
  a.run('setWorkbenchFilter()');
  a.realSidebarRender();
  assert.match(list.innerHTML.match(completedGroup)[0], /\bopen\b/);
  assert.match(list.innerHTML, /归档拍摄/);
  assert.doesNotMatch(list.innerHTML, /别的归档/);
  assert.match(list.innerHTML, /延期项目[\s\S]*待恢复/);
  assert.deepEqual(Array.from(a.run('activeTopics().map(topic => topic.id)')), ['archived']);
  a.element('workbench-completed').checked = false;
  a.run('setWorkbenchFilter(true)');
  assert.deepEqual(Array.from(a.run('activeTopics().map(topic => topic.id)')), []);
});
test('修改和清除发片日会原地刷新编辑头部、日历与日期输入框', () => {
  const a = app();
  const header = a.element('editor-publish-date');
  const dateInput = { value: '2026-09-20', dataset: { step: 'publish', field: 'publishDate' } };
  a.context.document.querySelectorAll = selector => selector === '#edit-card-content [data-schedule-date]' ? [dateInput] : [];
  a.context.document.activeElement = dateInput;
  a.context.refreshScheduleViews = a.realScheduleRefresh;
  a.run("initGanttRange(); currentView='edit'; updatePublishDate('test','2027-01-06')");
  assert.match(header.innerHTML, /datetime="2027-01-06">2027\.01\.06<\/time>/);
  assert.match(a.element('edit-gantt-container').innerHTML, /datetime="2027-01-06"/);
  assert.equal(dateInput.value, '2027-01-06');
  assert.equal(a.context.document.activeElement, dateInput);
  a.run("updatePublishDate('test','')");
  assert.match(header.innerHTML, /publish-badge--undated/);
  assert.doesNotMatch(header.innerHTML, /datetime=/);
  assert.equal(dateInput.value, '');
});
test('异常暂停不改任何日期；过期窗口被拒绝；人工完成可解除异常',()=>{
  const a=app(),before=a.data();a.run("openNodeException('test','shoot')");
  a.element('exception-kind').value='waiting';a.element('exception-reason').value='客户未反馈';a.run('applyNodeException()');
  const after=a.data();assert.deepEqual(after.productionSteps[1].segments,before.productionSteps[1].segments);
  assert.equal(after.productionSteps[1].exception.kind,'waiting');
  assert.deepEqual(after.productionSteps[2],before.productionSteps[2]);
  a.run("openNodeException('test','shoot');appState.topics[0].productionSteps[1].name='已变更'");
  a.element('exception-kind').value='paused';a.run('applyNodeException()');
  assert.equal(a.data().productionSteps[1].exception.kind,'waiting');
  a.run("toggleStep('test',1)");assert.equal(a.data().productionSteps[1].done,true);assert.equal(a.data().productionSteps[1].exception,undefined);
});
test('具体延期只改当前节点并撤回其人工确认，无效日期不清除原异常',()=>{
  const a=app();a.run("appState.topics[0].productionSteps[2].exception={kind:'paused'};openNodeException('test','acopy',true)");
  const start={value:'2099-01-10'},end={value:'2099-01-09'};a.context.document.querySelectorAll=selector=>selector==='[data-exception-start]'?[start]:selector==='[data-exception-end]'?[end]:[];
  a.element('exception-kind').value='reschedule';a.run('applyNodeException()');assert.equal(a.data().productionSteps[2].exception.kind,'paused');
  end.value='2099-01-12';a.run('applyNodeException()');assert.equal(a.data().productionSteps[2].startDate,'2099-01-10');assert.equal(a.data().productionSteps[2].exception,undefined);
  assert.equal(a.data().publishDate,'2026-09-20');
});
test('标为不适用可恢复原日期，发布字段一致；日期撤销保留后来添加的暂停',()=>{
  const a=app();a.run("setNodeSkipped('test','publish')");assert.equal(a.data().publishDate,'');
  a.run("setNodeSkipped('test','publish')");assert.equal(a.data().publishDate,'2026-09-20');
  a.run("updateStepDate('test','acopy','startDate','2026-09-10');appState.topics[0].productionSteps[2].exception={kind:'paused'};undoSchedule('test')");
  assert.equal(a.data().productionSteps[2].exception.kind,'paused');
});
test('工作台色块与概览一致，多段拍摄尚有后续段不误报前段延期',()=>{
  const a=app();
  a.run("todayStr = () => '2026-09-06'");
  const blocks=JSON.parse(a.run("JSON.stringify(buildMergedBlocks([appState.topics[0].productionSteps[1]],['2026-09-03','2026-09-04','2026-09-05','2026-09-06','2026-09-07','2026-09-08']))"));
  assert.equal(blocks.length,2);assert(blocks.every(b=>!b.conflict));
});

function noticeCell(html, date) {
  const cell = html.match(new RegExp('<td data-notice-date="' + date + '"[^>]*>([\\s\\S]*?)</td>'));
  assert.ok(cell, 'Missing date cell ' + date);
  return cell[1];
}

test('通告单未定发布日期也显示早期备注、完整日期及分段拍摄', () => {
  const a = app();
  a.run(`appState.topics[0].publishDate = '';
    appState.topics[0].productionSteps = [
      {key:'shoot', name:'拍摄', color:'#12AB45', segments:[{start:'2026-12-02',end:'2026-12-03'},{start:'2026-12-07',end:'2026-12-07'}], exception:{kind:'paused'}},
      {key:'publish', name:'发布', cleared:true},
      {key:'script', name:'脚本', skipped:true, startDate:'2026-10-01', endDate:'2026-10-01'}
    ];
    appState.topics[0].notes = {'2026-11-29':'准备物料 <测试>\\n确认场地', '2026-12-05':'分段间的备注', '2026-13-01':'无效备注'};`);
  const plan = JSON.parse(a.run('JSON.stringify(noticeDatePlan(appState.topics[0]))'));
  assert.deepEqual(plan.months, ['2026-11', '2026-12']);
  assert.equal(plan.pubDate, '');
  assert.deepEqual(plan.entries.map(e => [e.start, e.end, e.original]), [
    ['2026-12-02', '2026-12-03', true], ['2026-12-07', '2026-12-07', true]
  ]);
  const html = a.run('noticeSheetHtml(appState.topics[0])');
  assert.match(noticeCell(html, '2026-11-29'), /准备物料 &lt;测试&gt;\n确认场地/);
  assert.match(noticeCell(html, '2026-12-02'), /拍摄 · 第 1 段（原计划）/);
  assert.match(noticeCell(html, '2026-12-03'), /拍摄 · 第 1 段（原计划）/);
  assert.match(noticeCell(html, '2026-12-05'), /分段间的备注/);
  assert.doesNotMatch(noticeCell(html, '2026-12-05'), /拍摄/);
  assert.match(noticeCell(html, '2026-12-07'), /拍摄 · 第 2 段（原计划）/);
  assert.doesNotMatch(html, /发布日期|无效备注|脚本/);
});

test('通告单支持纯备注、跨年份和旧格式发布日期，来源范围不会填入当前排期', () => {
  const a = app();
  a.run(`appState.topics[0].productionSteps = [];
    appState.topics[0].publishDate = '';
    appState.topics[0].notes = {'2027-02-28':'仅备注'};
    appState.topics[0].canboxImport = {shootStart:'2026-11-28',shootEnd:'2026-12-05'};`);
  let html = a.run('noticeSheetHtml(appState.topics[0])');
  assert.match(noticeCell(html, '2027-02-28'), /仅备注/);
  assert.match(html, /来源日期范围[^]*2026-11-28 ~ 2026-12-05/);
  assert.doesNotMatch(html, /data-notice-date="2026|暂无日期安排/);
  a.run(`appState.topics[0].publishDate = '2026-12-31';
    appState.topics[0].productionSteps = [{key:'custom_review', name:'审片', startDate:'2026-12-31', endDate:'2027-01-02'}];`);
  html = a.run('noticeSheetHtml(appState.topics[0])');
  assert.match(html, /发布日期/);
  assert.match(noticeCell(html, '2026-12-31'), /审片[^]*发布/);
  assert.match(noticeCell(html, '2027-01-02'), /审片/);
});

test('弹出窗口被拦截时通告单 PNG 可在页面内预览及下载', async () => {
  const a = app();
  const dialog = {
    replaceChildren(...children) { this.children = children; },
    prepend(child) { this.children.unshift(child); },
    showModal() { this.open = true; },
    close() { this.open = false; }
  };
  const createElement = a.context.document.createElement;
  a.context.document.createElement = tag => {
    if (tag !== 'div') return { tag, style: {}, addEventListener(type, listener) { this[type] = listener; } };
    const escapeNode = createElement(tag);
    let html;
    return { style: {}, offsetWidth: 820, offsetHeight: 500, remove() { this.removed = true; },
      set textContent(text) { escapeNode.textContent = text; },
      get innerHTML() { return html ?? escapeNode.innerHTML; },
      set innerHTML(value) { html = value; }
    };
  };
  let renderNode;
  a.context.document.body.appendChild = node => { renderNode = node; };
  a.context.window.open = () => null;
  a.context.noticePreviewDialog = dialog;
  a.run('workflowDialog = () => noticePreviewDialog');
  a.context.html2canvas = async (node, options) => {
    assert.equal(node, renderNode);
    assert.equal(options.scale, 2);
    assert.match(node.innerHTML, /通告单/);
    return { toDataURL: () => 'data:image/png;base64,dGVzdA==' };
  };
  await a.run('exportCalendarImage()');
  assert.equal(dialog.open, true);
  assert.equal(dialog.children[1].download, 'Example_通告单.png');
  assert.equal(dialog.children[2].src, dialog.children[1].href);
  assert.equal(renderNode.removed, true);
  dialog.children[0].click();
  assert.equal(dialog.open, false);
});

test('新建项目全部未安排，Canbox 仅填写实际拍摄日期', () => {
  const a = app(); a.run("createTopic('', '测试新项目')");
  const topic = JSON.parse(a.run('JSON.stringify(appState.topics[1])'));
  assert.equal(topic.publishDate, '');
  assert.ok(topic.productionSteps.every(s => !s.startDate && s.cleared));
  const imported = JSON.parse(a.run("JSON.stringify(stepsFromCanbox([{start:'2026-09-03',end:'2026-09-04'},{start:'2026-09-08',end:'2026-09-08'}]))"));
  assert.equal(imported.filter(s => s.startDate).length, 1);
  assert.equal(imported.find(s => s.key === 'shoot').duration, 3);
});

test('模板和复制项目只保留结构，不复制日期、完成状态、通告或历史', () => {
  const a=app();a.run("createTopic('','标准测试')");
  const templated=JSON.parse(a.run('JSON.stringify(appState.topics[1])'));
  assert(templated.productionSteps.length>0);
  assert(templated.productionSteps.every(s=>s.cleared&&!s.done&&!s.startDate));
  assert.equal(templated.preparationTasks.length,0);
  a.run("appState.topics[0].canboxImport={secret:'old'}; appState.topics[0].scheduleHistory=[{}]; duplicateProject('test','复制测试')");
  const copy=JSON.parse(a.run('JSON.stringify(appState.topics[2])'));
  assert(copy.productionSteps.every(s=>!s.startDate&&!s.done));
  assert.equal(copy.canboxImport,undefined);assert.equal(copy.scheduleHistory,undefined);assert.equal(copy.publishDate,'');
});

test('逐项预览只修改勾选节点，过期预览不能覆盖更新后的排期',()=>{
  const a=app(),before=a.data();
  a.run("openScheduleReview(appState.topics[0],{script:{name:'脚本',ranges:[{start:'2026-10-01',end:'2026-10-02'}]},acopy:{name:'ACO',ranges:[{start:'2026-10-03',end:'2026-10-03'}]}})");
  a.context.document.querySelectorAll=selector=>selector==='[data-review-index]:checked'?[{dataset:{reviewIndex:'1'}}]:[];
  a.run('applyScheduleReview()');
  assert.deepEqual(a.data().productionSteps[0],before.productionSteps[0]);
  assert.equal(a.data().productionSteps[2].startDate,'2026-10-03');
  a.run("openScheduleReview(appState.topics[0],{script:{name:'脚本',ranges:[{start:'2026-11-01',end:'2026-11-02'}]}}); updateStepDate('test','acopy','endDate','2026-10-05')");
  a.context.document.querySelectorAll=selector=>selector==='[data-review-index]:checked'?[{dataset:{reviewIndex:'0'}}]:[];a.run('applyScheduleReview()');
  assert.deepEqual(a.data().productionSteps[0],before.productionSteps[0]);
});

test('排期确认不会更改项目状态；改期撤回确认，排序不撤回确认',()=>{
  const a=app();a.run("appState.topics[0].lifecycle='feedback';confirmNewSchedule('test')");
  assert.equal(a.data().scheduleConfirmed,true);assert.equal(a.data().lifecycle,'feedback');
  const original = a.data();
  a.run("moveStepOrder('test','shoot','script')");assert.deepEqual(a.data(), original);
  a.run("moveStepOrder('test','custom_review','shoot')");assert.equal(a.data().scheduleConfirmed,true);
  assert.deepEqual(a.data().productionSteps, [original.productionSteps[0], original.productionSteps[3], original.productionSteps[1], original.productionSteps[2], original.productionSteps[4]]);
  a.run("undoSchedule('test')");assert.deepEqual(a.data().productionSteps,original.productionSteps);assert.equal(a.data().scheduleConfirmed,true);
  a.run("updatePublishDate('test','2026-10-01')");assert.equal(a.data().scheduleConfirmed,false);assert.equal(a.data().lifecycle,'feedback');
});

test('TML 可取消单个节点与备注，不改变未勾选内容',()=>{
  const a=app(),before=a.data();
  a.run("tmlTopicId='test';tmlParsed={steps:{script:{selected:false,startDate:'2026-10-01',endDate:'2026-10-02'},acopy:{startDate:'2026-10-03',endDate:'2026-10-04'}},notes:{'2026-10-03':['不应用']},selectedNotes:{'2026-10-03':false}};applyTml()");
  assert.deepEqual(a.data().productionSteps[0],before.productionSteps[0]);assert.equal(a.data().productionSteps[2].endDate,'2026-10-04');assert.equal(a.data().notes['2026-10-03'],undefined);
});

test('日历放置可与其他节点重叠，不推挤前后节点；保留拍摄段间隔', () => {
  const a = app(), before = a.data();
  a.run("addStepFromPopup('test','shoot','2026-09-01')");
  const after = a.data();
  assert.deepEqual(after.productionSteps.filter(s => s.key !== 'shoot'), before.productionSteps.filter(s => s.key !== 'shoot'));
  assert.deepEqual(after.productionSteps[1].segments.map(r => [r.start, r.end]), [['2026-09-01','2026-09-02'],['2026-09-06','2026-09-06']]);
  assert.equal(after.publishDate, before.publishDate);
});

test('拖动第二拍摄段只移动所选段，支持自定义节点，禁止跨项目误放', () => {
  const a = app(), before = a.data();
  startGanttDrag(a, 'shoot', 1);
  dropGanttNode(a, 'test', '2026-09-10');
  const after = a.data();
  assert.deepEqual(after.productionSteps[1].segments[0], before.productionSteps[1].segments[0]);
  assert.equal(after.productionSteps[1].segments[1].start, '2026-09-10');
  assert.deepEqual(after.productionSteps.filter(s => s.key !== 'shoot'), before.productionSteps.filter(s => s.key !== 'shoot'));
  startGanttDrag(a, 'custom_review');
  dropGanttNode(a, 'test', '2026-09-20');
  assert.equal(a.data().productionSteps[3].startDate, '2026-09-20');
  const snapshot = a.data();
  startGanttDrag(a, 'script');
  dropGanttNode(a, 'another', '2026-09-20');
  assert.deepEqual(a.data(), snapshot);
});

test('直接日期编辑、前后移和缩放只修改当前节点，撤销恢复日期', () => {
  const a = app(), before = a.data();
  a.run("updateStepDate('test','acopy','endDate','2026-09-25'); delayStep('test','acopy',-1)");
  assert.deepEqual(a.data().productionSteps.filter(s => s.key !== 'acopy'), before.productionSteps.filter(s => s.key !== 'acopy'));
  a.run("ganttResizeStart({preventDefault(){},stopPropagation(){},clientX:0},'test','acopy','right'); ganttResizeMove({clientX:CELL_W*2}); ganttResizeEnd()");
  assert.equal(a.data().productionSteps[2].endDate, '2026-09-26');
  a.run("undoSchedule('test')");
  assert.equal(a.data().productionSteps[2].endDate, '2026-09-24');
});

test('发布节点在所有操作后保持同一天且与发布日期一致', () => {
  const a = app(), before = a.data().productionSteps.slice(0,4);
  a.run("updatePublishDate('test','2026-09-05'); delayStep('test','publish',1)");
  assert.equal(a.data().publishDate, '2026-09-06');
  assert.equal(a.data().productionSteps[4].endDate, '2026-09-06');
  a.run("clearStep('test','publish')"); assert.equal(a.data().publishDate, '');
  a.run("undoSchedule('test')"); assert.equal(a.data().publishDate, '2026-09-06');
  assert.deepEqual(a.data().productionSteps.slice(0,4), before);
});

test('无效日期或拍摄段重叠会拒绝，原排期不变；清空不会留下幽灵拍摄段', () => {
  const a = app(), before = a.data();
  a.run("updateStepDate('test','script','endDate','2026-02-30'); updateStepSegmentDate('test','shoot',1,'start','2026-09-04')");
  assert.deepEqual(a.data(), before);
  a.run("clearStep('test','shoot')");
  assert.equal(schedule.ranges(a.data().productionSteps[1]).length, 0);
  a.run("undoSchedule('test')");
  assert.deepEqual(a.data().productionSteps, before.productionSteps);
});

test('节点可任意顺序完成；删除和排序在重新加载时不会还原', async () => {
  const a = app();
  a.run("toggleStep('test',3); moveStepOrder('test','custom_review','acopy'); deleteStep('test','script')");
  assert.equal(a.data().productionSteps.find(s => s.key === 'custom_review').done, true);
  const saved = a.data();
  a.context.fetch = async () => ({ ok: true, json: async () => ({topics:[saved],settings:{}}) });
  a.run('localStorage.removeItem(_browserDraftStore.ownKey)');
  await a.run('loadData()');
  assert.deepEqual(a.data().productionSteps, saved.productionSteps);
});

test('TML 仅修改指定工序，不删除其他排期，过去月份不猜成明年', () => {
  const a = app(), before = a.data();
  a.element('tml-input').value = 'ACO 9.15';
  a.run("tmlTopicId='test'; tmlParsed={steps:{acopy:{startDate:'2026-09-15',endDate:'2026-09-15'}},notes:{}}; applyTml()");
  assert.deepEqual(a.data().productionSteps.filter(s => s.key !== 'acopy'), before.productionSteps.filter(s => s.key !== 'acopy'));
  assert.equal(a.run("parseTmlDate('1.15',2026)"), '2026-01-15');
  assert.equal(a.run("parseTmlRange('9.15-12',2026)"), null);
  a.run("openTmlModal('test')"); assert.equal(a.element('tml-year').value, 2026);
});

test('保存中继续编辑会顺序保存，版本号连续，不取消在途请求', async () => {
  const a = app(), requests = [];
  let release;
  a.context.fetch = async (url, options) => {
    assert.equal(options.signal, undefined);
    requests.push(JSON.parse(options.body));
    if (requests.length === 1) await new Promise(resolve => { release = resolve; });
    return { ok: true, json: async () => ({_version:requests.length}) };
  };
  a.run("markDirty('test')");
  const first = a.run('flushSave()');
  a.run("updateStepDate('test','acopy','endDate','2026-09-24')");
  const coalesced = a.run('flushSave()');
  assert.equal(requests.length, 1);
  release(); await first; await coalesced;
  await a.run('flushSave()');
  assert.equal(requests.length, 2);
  assert.equal(requests[0]._version, 0); assert.equal(requests[1]._version, 1);
  assert.equal(requests[1].productionSteps[2].endDate, '2026-09-24');
  assert.equal(a.run('_topicConflicts.size'), 0);
});

const reply = (body, status = 200) => ({ ok: status < 300, status, json: async () => structuredClone(body) });

test('工作台合并 SSE 通知，读取失败等待 Retry-After 并自动恢复最新项目', async () => {
  const a = app(), base = { ...a.data(), _version: 1 };
  const updated = { ...base, _version: 2, title: '服务器新名称' };
  a.context.fetch = async () => reply({ topics: [base] });
  await a.run('loadData()');
  let requests = 0;
  const timer = [];
  a.context.fetch = async () => ++requests === 1
    ? { ok: false, status: 429, headers: { get: key => key === 'Retry-After' ? '6' : null } }
    : reply({ topics: [updated] });
  a.context.setTimeout = (run, delay) => {
    timer.push({ run, delay });
    return timer.length;
  };
  a.run('queueSyncedTopics(); queueSyncedTopics()');
  assert.equal(timer.length, 1);
  await timer.shift().run();
  assert.equal(requests, 1);
  assert.equal(a.data().title, base.title);
  assert.equal(a.run('_sseReadFailures'), 1);
  assert.equal(timer.length, 1);
  assert.equal(timer[0].delay, 6000);
  await timer.shift().run();
  assert.equal(requests, 2);
  assert.equal(a.data().title, updated.title);
  assert.equal(a.run('_sseReadFailures'), 0);
  assert.equal(timer.length, 0);
});

test('跨设备调整节点顺序和名称时，保留聚焦的输入并核对同字段更改', async () => {
  const a = app(), base = { ...a.data(), _version: 1 };
  a.context.fetch = async () => reply({ topics: [base] });
  await a.run('loadData()');
  const oldInput = {
    id: 'node-name-acopy', dataset: { nodeTopic:'test', nodeName:'acopy', nodeBaseline:'ACO' },
    value:'本机剪辑草稿', selectionStart:3, selectionEnd:4, closest:() => true
  };
  const newInput = a.element(oldInput.id);
  newInput.dataset = { nodeTopic:'test', nodeName:'acopy', nodeBaseline:'远端剪辑' };
  newInput.isConnected = true;
  newInput.setSelectionRange = (...range) => { newInput.selection = range; };
  a.context.document.activeElement = oldInput;
  a.element('back-to-calendar').lastChild = {};
  a.context.actualEditorRender = a.realEditorRender;
  a.run("renderedTopicId = 'test'; ganttStartDate = '2026-09-01'; renderAll = renderEditPage = actualEditorRender; _sseSource = {}");
  const steps = structuredClone(base.productionSteps);
  steps.find(step => step.key === 'acopy').name = '远端剪辑';
  const [moved] = steps.splice(3, 1);
  steps.splice(1, 0, moved);
  a.context.fetch = async () => reply({ topics: [{ ...base, _version: 2, productionSteps: steps }] });
  await a.run("refreshSyncedTopics(_sseSource, { id:'test' })");
  assert.equal(a.data().productionSteps[1].key, 'custom_review');
  assert.equal(newInput.value, oldInput.value);
  assert.equal(newInput.dataset.nodeBaseline, 'ACO');
  assert.deepEqual(newInput.selection, [3, 4]);
  let confirmation;
  a.context.confirm = message => { confirmation = message; return false; };
  a.context.renamedNode = newInput;
  a.run('commitEditorNodeName(renamedNode)');
  assert.match(confirmation, /远端剪辑/);
  assert.equal(newInput.value, '远端剪辑');
  assert.equal(a.data().productionSteps.find(step => step.key === 'acopy').name, '远端剪辑');
  a.context.document.activeElement = null;
  newInput.value = '确认采用本机名称';
  a.run('commitEditorNodeName(renamedNode)');
  assert.equal(a.data().productionSteps.find(step => step.key === 'acopy').name, newInput.value);
  assert.equal(a.data().productionSteps[2].name, '拍摄');
});

test('远端删除正在输入的节点时，未提交的名称进入可恢复同步草稿', async () => {
  const a = app(), base = { ...a.data(), _version: 1 };
  a.context.fetch = async () => reply({ topics: [base] });
  await a.run('loadData()');
  a.context.document.activeElement = {
    dataset: { nodeTopic:'test', nodeName:'acopy', nodeBaseline:'ACO' }, value:'尚未提交的名称'
  };
  a.context.fetch = async () => reply({ topics: [{ ...base, _version: 2,
    productionSteps: base.productionSteps.filter(step => step.key !== 'acopy') }] });
  await a.run("_sseSource = {}; refreshSyncedTopics(_sseSource, { id:'test' })");
  assert.equal(a.run('_topicConflicts.size'), 1);
  assert.equal(a.data().productionSteps.find(step => step.key === 'acopy').name, '尚未提交的名称');
  assert.match(a.run('JSON.stringify(_browserDraftStore.current()?.payload.topics)'), /尚未提交的名称/);
});

test('409 后使用最新版本重试独立变更，其他设备的备注和多段拍摄都保留', async () => {
  const a = app(), base = { ...a.data(), _version: 1 }, writes = [];
  const server = { ...base, _version: 2, notes: {'2026-09-08': '带备用电池'} };
  a.context.fetch = async (url, options) => {
    if (url === '/api/data') return reply({ topics: [base] });
    const posted = JSON.parse(options.body);
    writes.push(posted);
    return writes.length === 1 ? reply({serverTopic: server}, 409) : reply({topic: {...posted, _version: 3}});
  };
  await a.run('loadData()');
  a.run("updateStepSegmentDate('test','shoot',1,'end','2026-09-09')");
  await a.run('flushSave()');
  assert.equal(a.run('_topicConflicts.size'), 0);
  assert.equal(a.data()._version, 2);
  await a.run('flushSave()');
  assert.equal(writes[0]._version, 1);
  assert.equal(writes[1]._version, 2);
  assert.deepEqual(writes[1].notes, server.notes);
  assert.deepEqual(schedule.ranges(writes[1].productionSteps[1]), [
    {start:'2026-09-03',end:'2026-09-04'}, {start:'2026-09-08',end:'2026-09-09'}
  ]);
  assert.equal(a.data()._version, 3);
});

test('在途编辑以实际提交快照作为基线，同一字段冲突须在对比框手动选择', async () => {
  const a = app(), base = { ...a.data(), _version: 1 };
  let finish, writes = 0;
  a.context.fetch = async (url, options) => {
    if (url === '/api/data') return reply({ topics: [base] });
    const posted = JSON.parse(options.body);
    if (++writes === 1) {
      await new Promise(resolve => { finish = resolve; });
      return reply({ topic: {...posted, _version: 2} });
    }
    return reply({ serverTopic: {...posted, _version: 3, title: '服务器的新名称'} }, 409);
  };
  await a.run('loadData()');
  a.run("appState.topics[0].projectCode='EX-42';markDirty('test');saveData()");
  const first = a.run('flushSave()');
  a.run("commitTitle('test','本机的新名称')");
  finish();
  await first;
  assert.equal(a.run("_topicBases.get('test').title"), base.title);
  await a.run('flushSave()');
  assert.equal(a.run('_topicConflicts.size'), 1);
  a.run("openTopicConflictReview('test')");
  const dialog = a.element('topic-conflict-review');
  assert.match(dialog.innerHTML, /本机的新名称/);
  assert.match(dialog.innerHTML, /服务器的新名称/);
  a.run('applyTopicConflictReview()');
  assert.equal(a.run('_topicConflicts.size'), 1);
  dialog.querySelectorAll = () => [{dataset: {syncIndex:'0'}, value:'server'}];
  a.run('applyTopicConflictReview()');
  assert.equal(a.run('_topicConflicts.size'), 0);
  assert.equal(a.data().title, '服务器的新名称');
  assert.equal(a.data().projectCode, 'EX-42');
});

test('SSE 与保存交错时丢弃过时的项目列表，保留已经提交的项目', async () => {
  const a = app(), base = { ...a.data(), _version: 1 };
  a.context.fetch = async () => reply({ topics: [base] });
  await a.run('loadData()');
  const readingStarted = Promise.withResolvers();
  const finishReading = Promise.withResolvers();
  let reads = 0, saved;
  a.context.fetch = async (url, options) => {
    if (url !== '/api/data') {
      saved = {...JSON.parse(options.body), _version: 2};
      return reply({topic: saved});
    }
    if (++reads === 1) {
      readingStarted.resolve();
      await finishReading.promise;
      return reply({topics: []});
    }
    return reply({topics: [saved]});
  };
  const refresh = a.run('_sseSource={};refreshSyncedTopics(_sseSource)');
  await readingStarted.promise;
  a.run("commitTitle('test','保留本机提交')");
  await a.run('flushSave()');
  finishReading.resolve();
  await refresh;
  assert.equal(reads, 2);
  assert.equal(a.data().title, '保留本机提交');
  assert.equal(a.data()._version, 2);
});

test('刷新能用保存在草稿中的基线合并独立修改，跨恢复纪元时只恢复草稿供人工处理', async () => {
  const a = app(), base = { ...a.data(), _version: 1 };
  a.context.fetch = async () => reply({ topics: [base] });
  await a.run('loadData()');
  a.run("commitTitle('test','未保存的新名称')");
  a.run('persistLocalDraft(true)');
  const pending = a.run('_browserDraftStore.current()');
  assert.equal(pending.payload.bases[0].title, base.title);

  const remote = {...base, _version: 2, notes: {'2026-09-08': '服务器备注'}};
  const b = app({storage: a.context.localStorage, session: a.context.sessionStorage, navigation: 'reload'});
  b.context.fetch = async () => reply({topics: [remote]});
  await b.run('loadData()');
  assert.equal(b.data().title, '未保存的新名称');
  assert.deepEqual(b.data().notes, remote.notes);
  assert.equal(b.run('_dirtyTopics.size'), 1);

  const c = app();
  c.context.fetch = async () => reply({topics: [{...remote, _syncEpoch:'backup-restore'}]});
  c.context.recovery = pending;
  await c.run('loadData(recovery)');
  assert.equal(c.run('_topicConflicts.size'), 1);
  assert.equal(c.run('_dirtyTopics.size'), 0);
  assert.equal(c.data().title, '未保存的新名称');
  assert.match(c.run('projectEditorHtml(appState.topics[0])'), /本机草稿另存为新项目/);
});

test('干净标签页不会清掉另一个标签页草稿；复制或重载新标签不会重放活跃草稿', async () => {
  const storage = memoryStorage();
  const a = app({ storage });
  const base = { ...a.data(), _version: 1 };
  a.context.fetch = async () => reply({ topics: [base] });
  await a.run('loadData()');
  a.run("commitTitle('test','标签 A 的草稿')");
  const originalKey = a.run('_browserDraftStore.ownKey');
  const duplicateSession = memoryStorage();
  for (let i = 0; i < a.context.sessionStorage.length; i++) {
    const key = a.context.sessionStorage.key(i);
    duplicateSession.setItem(key, a.context.sessionStorage.getItem(key));
  }
  const b = app({ storage, session: duplicateSession, navigation: 'reload' });
  b.context.fetch = async () => reply({ topics: [base] });
  await b.run('loadData()');
  b.run('persistLocalDraft(true)');
  assert.equal(b.data().title, base.title);
  assert.equal(b.run('_dirtyTopics.size'), 0);
  assert.equal(JSON.parse(storage.getItem(originalKey)).payload.topics[0].title, '标签 A 的草稿');
  a.run('persistLocalDraft(true)');
  const refreshed = app({ storage, session: a.context.sessionStorage, navigation: 'reload' });
  refreshed.context.fetch = async () => reply({ topics: [base] });
  await refreshed.run('loadData()');
  assert.equal(refreshed.data().title, '标签 A 的草稿');
  assert.equal(refreshed.run('_dirtyTopics.size'), 1);
  assert.equal(storage.getItem(originalKey), null);
});

test('Canbox 列表显示单日通告日期，合并后保留间隔，重新拉取时跳过已导入项目', () => {
  const a = app();
  a.run(`canboxProjects = PocketCanbox.candidates({
    '2026-12-11': [{id:'row1',name:'测试通告',type:'视频'}],
    '2026-12-13': [{id:'row2',name:'测试通告',type:'视频'}]
  }, 'https://canbox.example.invalid'); renderCanboxProjectList()`);
  // The date carries a line icon, not a decorative emoji.
  assert.match(a.element('canbox-project-list').innerHTML, /field-icon[\s\S]*?<\/svg> 2026-12-11/);
  a.run('canboxSelectAll(); combineCanboxSelected()');
  assert.match(a.element('canbox-project-list').innerHTML, /2026-12-11，2026-12-13/);
  a.run('selectTopic = () => {}; importCanboxSelected(); importCanboxSelected()');
  assert.equal(a.run('appState.topics.length'), 2);
  const topic = JSON.parse(a.run('JSON.stringify(appState.topics[1])'));
  assert.deepEqual(schedule.ranges(topic.productionSteps.find(step => step.key === 'shoot')).map(range => range.start),
    ['2026-12-11', '2026-12-13']);
  assert.equal(topic.publishDate, '');
});

test('普通设置只提交被修改字段，同一字段冲突保留到人工确认', async () => {
  const a = app(), base = a.data(), requests = [];
  const start = { topics: [base], settingsVersion: 3, settingsEpoch: null,
    settings: { theme: 'beige-light', projectTemplates: [{ id: 'old' }] } };
  a.context.fetch = async (url, options) => {
    if (url === '/api/data') return reply(start);
    assert.equal(url, '/api/settings');
    requests.push(JSON.parse(options.body));
    return requests.length === 1
      ? reply({...start, settingsVersion: 4, settings: { theme: 'server-theme', projectTemplates: [{ id: 'old' }] }}, 409)
      : reply({...start, settingsVersion: 5, settings: { theme: 'local-theme', projectTemplates: [{ id: 'old' }] }});
  };
  await a.run('loadData()');
  a.run("appState.settings.theme='local-theme';markSettingsDirty('theme');saveData()");
  await a.run('flushSave()');
  assert.deepEqual(requests[0], {settingsVersion:3,settingsEpoch:null,changes:{theme:{before:'beige-light',value:'local-theme'}}});
  assert.equal(a.run('appState.settings.theme'), 'local-theme');
  assert.equal(a.run('hasWritableSettings()'), false);
  await a.run('flushSave()');
  assert.equal(requests.length, 1);
  a.run('openSettingsConflict()');
  const dialog = a.element('settings-conflict-dialog');
  assert.match(dialog.innerHTML, /server-theme/);
  dialog.querySelectorAll = () => [{ dataset: {setting:'theme'}, value:'local' }];
  a.run('applySettingsConflict()');
  await a.run('flushSave()');
  assert.deepEqual(requests[1], {settingsVersion:4,settingsEpoch:null,changes:{theme:{before:'server-theme',value:'local-theme'}}});
  assert.equal(a.run('_settingsDirty'), false);
  assert.equal(a.run('appState.settings.projectTemplates[0].id'), 'old');
});

test('标准工序空名称留在设置页，服务器拒绝的草稿等到修改后再提交', async () => {
  const a = app(), requests = [];
  const step = { key: 'script', name: '脚本', color: '#B37D56' };
  const start = { topics: [a.data()], settingsVersion: 1, settingsEpoch: null, settings: { stepDefs: [step] } };
  a.context.fetch = async (url, options) => {
    if (url === '/api/data') return reply(start);
    if (url === '/api/settings/apikey') return reply({ configured: false });
    assert.equal(url, '/api/settings');
    const { changes } = JSON.parse(options.body);
    requests.push(changes.stepDefs.value);
    return requests.length === 1
      ? reply({ error: '设置字段或格式无效', invalidFields: ['stepDefs'] }, 400)
      : reply({ ...start, settingsVersion: 2, settings: { stepDefs: changes.stepDefs.value } });
  };
  let closed = 0;
  a.element('settings-modal').classList.add = () => { closed++; };
  await a.run('loadData()');
  a.run("openSettings();settingsDraft[0].name='   '");
  await a.run('saveSettings()');
  assert.equal(requests.length, 0);
  assert.equal(closed, 0);

  a.run("settingsDraft[0].name='试拍';settingsDraft[0].color='invalid'");
  await a.run('saveSettings()');
  await a.run('flushSave()');
  assert.equal(requests.length, 1);
  assert.equal(closed, 0);
  assert.equal(a.run('hasWritableSettings()'), false);
  assert.equal(a.run('getStepDefs()[0].name'), '脚本');

  a.run("settingsDraft[0].color='#B37D56'");
  await a.run('saveSettings()');
  assert.equal(requests.length, 2);
  assert.equal(closed, 1);
  assert.equal(a.run('getStepDefs()[0].name'), '试拍');
});

test('保存被拒后保留项目草稿，新修改才重新提交', async () => {
  const a = app(), base = a.data(), requests = [];
  a.context.fetch = async (url, options) => {
    if (url === '/api/data') return reply({ topics: [base] });
    const posted = JSON.parse(options.body);
    requests.push(posted);
    return requests.length === 1 ? reply({ error: '结束日期早于开始日期' }, 400)
      : reply({ topic: { ...posted, _version: 1 } });
  };
  await a.run('loadData()');
  a.run("appState.topics[0].productionSteps[0].endDate='2026-08-01';markDirty('test');saveData()");
  await a.run('flushSave()');
  await a.run('flushSave()');
  assert.equal(requests.length, 1);
  assert.equal(a.run('currentPendingDraft().topics.length'), 1);
  assert.match(a.run("_topicValidationErrors.get('test')"), /结束日期早于开始日期/);
  a.run("appState.topics[0].productionSteps[0].endDate='2026-09-02';markDirty('test');saveData()");
  await a.run('flushSave()');
  assert.equal(requests.length, 2);
  assert.equal(a.run('currentPendingDraft().topics.length'), 0);
});

test('TML 往返保留 ST 自定义拍摄节点的非连续日期', () => {
  const a = app();
  const parsed = JSON.parse(a.run(`(() => {
    const step = appState.topics[0].productionSteps.find(item => item.key === 'custom_review');
    step.name = '内景拍摄';
    PocketSchedule.setRanges(step, [{ start: '2026-09-12', end: '2026-09-12' }, { start: '2026-09-15', end: '2026-09-16' }]);
    const text = tmlScheduleLines(appState.topics[0]).join('\\n');
    PocketSchedule.clear(step);
    return JSON.stringify(parseTmlText(text, appState.topics[0], 2026));
  })()`));
  assert.deepEqual(parsed.steps.custom_review.segments, [
    { start: '2026-09-12', end: '2026-09-12' }, { start: '2026-09-15', end: '2026-09-16' }
  ]);
  assert.deepEqual(parsed.warnings, []);
});

test('SSE 判断远端已删除时保留本机草稿，另存使用不同的项目 ID', async () => {
  const a = app(), base = { ...a.data(), _version: 1, feishuBinding: {workItem: 'example'} };
  a.context.fetch = async () => reply({ topics: [base] });
  await a.run('loadData()');
  a.run("commitTitle('test','留存拍摄草稿')");
  a.context.fetch = async () => reply({topics: []});
  await a.run("_sseSource={};refreshSyncedTopics(_sseSource,{id:'test'})");
  assert.equal(a.run("_topicConflicts.get('test').serverTopic"), null);
  assert.equal(a.run('_dirtyTopics.size'), 0);
  a.run("selectTopic=()=>{};resolveConflictCopy('test')");
  assert.equal(a.run('appState.topics.length'), 1);
  const copy = a.data();
  assert.notEqual(copy.id, base.id);
  assert.equal(copy._version, 0);
  assert.equal(copy.title, '留存拍摄草稿（本机副本）');
  assert.equal(copy.feishuBinding, undefined);
  assert.deepEqual(copy.productionSteps, base.productionSteps);
});

test('单日工序改开始日期仍为一天；无开始日期时设置结束也可建立单日节点', () => {
  const step = {key:'edit',startDate:'2026-09-10',endDate:'2026-09-10'};
  schedule.updateDate(step, 'startDate', '2026-09-25');
  assert.equal(step.endDate, '2026-09-25');
  schedule.clear(step); schedule.updateDate(step, 'endDate', '2026-09-29');
  assert.equal(step.startDate, '2026-09-29');
  assert.equal(step.duration, 1);
});

test('通告绑定只补空拍摄节点，不覆盖现有拍摄或其他节点', () => {
  const a = app(), before = a.data();
  a.run("canboxProjects=[{name:'通告',dates:['2026-10-01','2026-10-03']}]; canboxSelected=new Set([0]); bindCanboxSelected()");
  assert.deepEqual(a.data().productionSteps, before.productionSteps);
  a.run("clearStep('test','shoot'); bindCanboxSelected()");
  assert.equal(a.data().productionSteps[1].segments.length, 2);
  assert.deepEqual(a.data().productionSteps.filter(s=>s.key!=='shoot'), before.productionSteps.filter(s=>s.key!=='shoot'));
});

test('撤销日期修改保留随后更改的节点名称和完成状态', () => {
  const a = app();
  a.run("delayStep('test','acopy',1); updateStepName('test','acopy','剪辑初版'); toggleStep('test',2); undoSchedule('test')");
  assert.equal(a.data().productionSteps[2].name, '剪辑初版');
  assert.equal(a.data().productionSteps[2].done, true);
  assert.equal(a.data().productionSteps[2].startDate, '2026-09-09');
});

test('TML 识别已存在的自定义工序，保留原节点与其他日期', () => {
  const a = app(), before = a.data();
  a.run("openTmlModal('test')");
  a.element('tml-input').value = '审片 9.21';
  a.run('parseTml(); applyTml()');
  assert.equal(a.data().productionSteps.find(s=>s.key==='custom_review').startDate, '2026-09-21');
  assert.deepEqual(a.data().productionSteps.filter(s=>s.key!=='custom_review'), before.productionSteps.filter(s=>s.key!=='custom_review'));
});

test('TML 复制和导出用节点标识区分同名节点，节点改名或移动顺序后仍对应原节点', () => {
  const a = app();
  a.run(`const fixture = appState.topics[0];
    fixture.productionSteps[0].name = fixture.productionSteps[3].name = '客户确认';
    fixture.productionSteps[2].name = '2026-12-05';
    exportTml('test')`);
  const exported = a.element('tml-input').value;
  let copied;
  a.context.navigator.clipboard = {writeText: async text => { copied = text; }};
  a.run("copyTml('test')");
  for (const text of [exported, copied]) {
    assert.match(text, /客户确认 2026-09-01 ~ 2026-09-02(?: ✓)? \[节点:script\]/);
    assert.match(text, /客户确认 2026-09-12 \[节点:custom_review\]/);
  }
  a.run("openTmlModal('test')");
  a.element('tml-input').value = exported;
  a.run('parseTml()');
  assert.equal(a.run('tmlParsed.steps.acopy.startDate'), '2026-09-09');
  assert.match(a.element('tml-preview').innerHTML, /客户确认（第 1 个节点）/);
  assert.match(a.element('tml-preview').innerHTML, /客户确认（第 4 个节点）/);
  a.run('applyTml()');
  assert.equal(a.data().productionSteps.find(step => step.key === 'script').startDate, '2026-09-01');
  assert.equal(a.data().productionSteps.find(step => step.key === 'custom_review').startDate, '2026-09-12');

  a.run(`fixture.productionSteps.reverse();
    fixture.productionSteps.find(step => step.key === 'script').name = '客户确认脚本';
    openTmlModal('test')`);
  a.element('tml-input').value = copied.replace('2026-09-12 [节点:custom_review]', '2026-10-12 [节点:custom_review]');
  a.run('parseTml(); applyTml()');
  assert.equal(a.data().productionSteps.find(step => step.key === 'script').startDate, '2026-09-01');
  assert.equal(a.data().productionSteps.find(step => step.key === 'custom_review').startDate, '2026-10-12');
});

test('旧 TML 遇到同名节点时明确提示并跳过，其他日期和备注照常应用', () => {
  const a = app();
  a.run("appState.topics[0].productionSteps[0].name = appState.topics[0].productionSteps[3].name = '客户确认'; openTmlModal('test')");
  const before = a.data();
  a.element('tml-input').value = '客户确认 10.1\n客户确认 10.3\nACO 10.4\n10.5 备用样品';
  a.run('parseTml()');
  const preview = a.element('tml-preview').innerHTML;
  assert.match(preview, /匹配到多个节点[，]已跳过/);
  assert.doesNotMatch(preview, /tmlParsed.steps\['script'\]|tmlParsed.steps\['custom_review'\]/);
  a.run('applyTml()');
  assert.deepEqual(a.data().productionSteps[0], before.productionSteps[0]);
  assert.deepEqual(a.data().productionSteps[3], before.productionSteps[3]);
  assert.equal(a.data().productionSteps[2].startDate, '2026-10-04');
  assert.deepEqual(a.data().notes, {'2026-10-05':'备用样品'});
});

test('跨项目 TML 在标识不同时按唯一名称匹配，冲突日期跳过且备注中的标识按文字保留', () => {
  const a = app();
  a.run("openTmlModal('test')");
  a.element('tml-input').value = [
    '审片 2026-10-08 [节点:custom_other_project]',
    'ACO 2026-10-10 [节点:custom_first_aco]',
    'ACO 2026-10-12 [节点:custom_second_aco]',
    '素材脚本 2026-10-13 [节点:custom_unmapped]',
    '发布 2026-11-11 [节点:!!]',
    '--- 备注 ---',
    '2026-10-08  交接备注 2026-11-01 [节点:script]'
  ].join('\n');
  a.run('parseTml()');
  assert.match(a.element('tml-preview').innerHTML, /同一节点日期不同/);
  assert.match(a.element('tml-preview').innerHTML, /节点标识无效/);
  a.run('applyTml()');
  assert.equal(a.data().productionSteps[3].startDate, '2026-10-08');
  assert.equal(a.data().productionSteps[2].startDate, '2026-09-09');
  assert.equal(a.data().productionSteps[0].startDate, '2026-09-01');
  assert.equal(a.data().publishDate, '2026-09-20');
  assert.deepEqual(a.data().notes, {'2026-10-08':'交接备注 2026-11-01 [节点:script]','2026-10-13':'素材脚本'});
});

test('导出和复制的 TML 可导回跨年和多段拍摄，备注只输出一次并保留换行与重复文字', () => {
  const source = app();
  const attached = '第一行\n第一行\n\n  2027-01-08 下一行仍是备注';
  const detached = '单独备注\n\n(保留括号)\n  缩进';
  source.context.fixtureNotes = { '2027-01-01': attached, '2027-01-20': detached };
  source.run(`const fixture = appState.topics[0];
    PocketSchedule.setRanges(fixture.productionSteps[0],[{start:'2026-12-30',end:'2027-01-02'}]);
    PocketSchedule.setRanges(fixture.productionSteps[1],[{start:'2027-01-01',end:'2027-01-02'},{start:'2027-01-05',end:'2027-01-05'}]);
    PocketSchedule.setRanges(fixture.productionSteps[4],[{start:'2027-02-01',end:'2027-02-01'}]);
    syncPublishFromStep(fixture);
    fixture.notes = fixtureNotes;
    exportTml('test')`);
  const exported = source.element('tml-input').value;
  assert.equal((exported.match(/\(2027-01-01\)/g) || []).length, 1);
  let copied;
  source.context.navigator.clipboard = { writeText: async value => { copied = value; } };
  source.run("copyTml('test')");

  for (const text of [exported, copied]) {
    const a = app();
    a.run("openTmlModal('test')");
    a.element('tml-year').value = 2032;
    a.element('tml-input').value = text;
    a.run('parseTml(); applyTml()');
    assert.deepEqual(a.data().notes, { '2027-01-01': attached, '2027-01-20': detached });
    assert.equal(a.data().publishDate, '2027-02-01');
    assert.deepEqual(a.data().productionSteps.map(step => schedule.ranges(step)), source.data().productionSteps.map(step => schedule.ranges(step)));
    a.run("openTmlModal('test')");
    a.element('tml-input').value = text;
    a.run('parseTml(); applyTml()');
    assert.deepEqual(a.data().notes, { '2027-01-01': attached, '2027-01-20': detached });
  }
});

test('TML 兼容旧跨年、月日、简写和旧版重叠工序导出的重复备注', () => {
  const a = app();
  a.run("openTmlModal('test')");
  a.element('tml-year').value = 2026;
  a.element('tml-input').value = [
    '脚本 12.28-1.3', '  (1.2 留样)', '  (1.2 留样)', '  (1.2 收件)',
    '拍摄 1 12月30日～1月3日', '  (1.2 留样)', '  (1.2 留样)', '  (1.2 收件)',
    '拍摄 2 2027-01-05', 'ACO 7.23–25', '发布 2027-01-08'
  ].join('\n');
  a.run('parseTml(); applyTml()');
  assert.equal(a.data().productionSteps[0].endDate, '2027-01-03');
  assert.equal(a.data().productionSteps[2].endDate, '2026-07-25');
  assert.deepEqual(a.data().productionSteps[1].segments.map(segment => [segment.start, segment.end]), [
    ['2026-12-30', '2027-01-03'], ['2027-01-05', '2027-01-05']
  ]);
  assert.deepEqual(a.data().notes, { '2027-01-02': '留样\n留样\n收件' });
  assert.equal(a.data().publishDate, '2027-01-08');
  assert.equal(a.run("parseTmlDate('2027-02-29',2028)"), null);
  assert.equal(a.run("parseTmlRange('2027-12-31 ~ 2027-01-01',2028)"), null);
});

test('改动 TML 文本后须重新预览，选择导入不适用节点也保留其状态', () => {
  const a = app();
  a.run("setNodeSkipped('test','acopy'); openTmlModal('test')");
  a.element('tml-input').value = 'ACO 2028-04-15';
  a.run('parseTml()');
  assert.equal(a.run('tmlParsed.steps.acopy.selected'), false);
  assert.match(a.element('tml-preview').innerHTML, /不适用/);
  a.element('tml-input').value = 'ACO 2028-04-16';
  a.run('tmlParsed.steps.acopy.selected = true; applyTml()');
  assert.equal(a.data().productionSteps[2].startDate, '2026-09-09');
  a.run('parseTml(); tmlParsed.steps.acopy.selected = true; applyTml()');
  assert.equal(a.data().productionSteps[2].startDate, '2028-04-16');
  assert.equal(a.data().productionSteps[2].skipped, true);
  assert.deepEqual(schedule.ranges(a.data().productionSteps[2]), []);
});

test('旧排期历史保留不适用日期，新历史可还原当时的适用性和发布约束', () => {
  const a = app(), original = a.data();
  a.run(`const t = appState.topics[0];
    setNodeSkipped('test','publish');
    const skipped = PocketWorkflow.snapshot(t);
    setNodeSkipped('test','publish');
    const active = PocketWorkflow.snapshot(t);
    t.scheduleHistory = [
      {id:'new-skipped',before:skipped,changes:PocketWorkflow.diff(skipped,active)},
      {id:'new-active',before:active,changes:PocketWorkflow.diff(active,skipped)},
      {id:'old',before:[{key:'publish',name:'发布',color:'#fff',ranges:[]}],changes:[{key:'publish'}]}
    ];
    previewHistory('test','new-skipped')`);
  a.element('schedule-review');
  a.context.document.querySelectorAll = selector => selector === '[data-review-index]:checked' ? [{dataset:{reviewIndex:'0'}}] : [];
  a.run('applyScheduleReview()');
  assert.equal(a.data().productionSteps[4].skipped, true);
  assert.equal(a.data().publishDate, '');
  a.run("previewHistory('test','old'); applyScheduleReview()");
  assert.equal(a.data().productionSteps[4].skipped, true);
  assert.equal(a.data().productionSteps[4].startDate, original.publishDate);
  a.run("previewHistory('test','new-active'); applyScheduleReview()");
  assert.equal(a.data().productionSteps[4].skipped, false);
  assert.equal(a.data().publishDate, original.publishDate);
});

test('应用通告日期预览对不适用节点默认不勾选，勾选也只改保留的计划', () => {
  const a = app();
  a.run(`const t = appState.topics[0];
    t.canboxImport = { shootSegments: [{start:'2026-10-10',end:'2026-10-11'}] };
    setNodeSkipped('test','shoot');
    importShootDates('test')`);
  const dialog = a.element('schedule-review');
  assert.doesNotMatch(dialog.innerHTML.match(/<input[^>]+>/)[0], /checked/);
  assert.match(dialog.innerHTML, /不适用/);
  a.context.document.querySelectorAll = selector => selector === '[data-review-index]:checked' ? [{dataset:{reviewIndex:'0'}}] : [];
  a.run('applyScheduleReview()');
  assert.equal(a.data().productionSteps[1].skipped, true);
  assert.deepEqual(schedule.ranges(a.data().productionSteps[1]), []);
  a.run("setNodeSkipped('test','shoot')");
  assert.deepEqual(schedule.ranges(a.data().productionSteps[1]), [{start:'2026-10-10',end:'2026-10-11'}]);
});

test('页面内联脚本和共享日期模块可解析', () => {
  for (const file of ['index.html', 'canbox.html']) {
    const html = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    for (const match of html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)) new vm.Script(match[1], { filename: file });
  }
});

test('从色块中部拖动保持抓取偏移，覆盖其他色块也可独立落位', () => {
  const a = app(), before = a.data();
  a.run("ganttDragStart({clientX:81,clientY:10,currentTarget:{getBoundingClientRect(){return {left:0}},classList:{add(){}}}},'test','acopy',0,'2026-09-09'); ganttDropOnRow({clientX:CELL_W*12+1,preventDefault(){},currentTarget:{getBoundingClientRect(){return {left:0,width:CELL_W*30}},classList:{remove(){}}}},'test','2026-09-01')");
  // CELL_W is 80: a grab one day into the block lands on Sep 13, so its start is Sep 12.
  assert.equal(a.data().productionSteps[2].startDate, '2026-09-12');
  assert.deepEqual(a.data().productionSteps.filter(s=>s.key!=='acopy'), before.productionSteps.filter(s=>s.key!=='acopy'));
});

function startGanttDrag(a, key, rangeIndex = 0) {
  a.run(`ganttDragStart({clientX:0,currentTarget:{getBoundingClientRect(){return {left:0}},classList:{add(){}}}},'test',${JSON.stringify(key)},${rangeIndex})`);
}

function dropGanttNode(a, id, date) {
  a.run(`ganttDrop({preventDefault(){},currentTarget:{classList:{remove(){}}}},${JSON.stringify(id)},${JSON.stringify(date)})`);
}

function startGanttResize(a) {
  const block = { style: { left: '2px', width: '156px', visibility: '' } };
  a.context.resizePreviewBlock = block;
  a.run("ganttResizeStart({button:0,clientX:0,preventDefault(){},stopPropagation(){},currentTarget:{closest(){return resizePreviewBlock}}},'test','script','right','2026-09-01','2026-09-30')");
  return block.style;
}

async function syncGanttTopic(a, topic) {
  a.context.fetch = async () => reply({ topics: [topic] });
  await a.run("_sseSource={};refreshSyncedTopics(_sseSource,{id:'test'})");
}

test('甘特缩放预览只移动色块，收到同节点新排期后拒绝保存旧日期', async () => {
  const a = app(), base = { ...a.data(), _version: 1 };
  a.context.fetch = async () => reply({ topics: [base] });
  await a.run('loadData()');
  const before = a.data(), style = startGanttResize(a);
  a.run('ganttResizeMove({clientX:CELL_W*2})');
  assert.equal(style.width, '316px');
  assert.deepEqual(a.data(), before);
  assert.equal(a.run('_dirtyTopics.size'), 0);

  const remote = structuredClone(before);
  remote._version = 2;
  schedule.setRanges(remote.productionSteps[0], [{ start:'2026-09-10', end:'2026-09-12' }]);
  await syncGanttTopic(a, remote);
  a.run('ganttResizeMove({clientX:CELL_W*3}); ganttResizeEnd()');
  assert.equal(style.width, '156px');
  assert.deepEqual(a.data().productionSteps[0], remote.productionSteps[0]);
  assert.equal(a.data()._version, 2);
  assert.equal(a.run('_dirtyTopics.size'), 0);
});

test('甘特缩放可用 Escape 取消，非法范围和未移动也不生成排期变更', () => {
  const a = app(), before = a.data(), style = startGanttResize(a);
  a.run("ganttResizeMove({clientX:CELL_W*2}); ganttResizeEscape({key:'Escape',preventDefault(){},stopImmediatePropagation(){}}); ganttResizeEnd()");
  assert.equal(style.width, '156px');
  startGanttResize(a);
  a.run('ganttResizeMove({clientX:-CELL_W*2}); ganttResizeEnd()');
  startGanttResize(a);
  a.run('ganttResizeEnd()');
  assert.deepEqual(a.data(), before);
  assert.equal(a.run('scheduleHistory.has("test")'), false);
  assert.equal(a.run('_dirtyTopics.size'), 0);
});

test('拖动中的拍摄段在另一设备插入一段后停止，避免按旧索引移动另一段', async () => {
  const a = app(), base = { ...a.data(), _version: 1 };
  a.context.fetch = async () => reply({ topics: [base] });
  await a.run('loadData()');
  startGanttDrag(a, 'shoot', 1);

  const remote = structuredClone(a.data());
  remote._version = 2;
  schedule.setRanges(remote.productionSteps[1], [{ start:'2026-09-01', end:'2026-09-01' }, ...schedule.ranges(remote.productionSteps[1])]);
  await syncGanttTopic(a, remote);
  dropGanttNode(a, 'test', '2026-09-20');
  assert.deepEqual(a.data().productionSteps[1], remote.productionSteps[1]);
  assert.equal(a.run('_dirtyTopics.size'), 0);
});

test('甘特缩放保留不同节点的同步修改，撤销只还原本次改动的日期', async () => {
  const a = app(), base = { ...a.data(), _version: 1 };
  a.context.fetch = async () => reply({ topics: [base] });
  await a.run('loadData()');
  const before = a.data();
  startGanttResize(a);
  a.run('ganttResizeMove({clientX:CELL_W*2})');

  const remote = structuredClone(before);
  remote._version = 2;
  schedule.setRanges(remote.productionSteps[2], [{ start:'2026-09-25', end:'2026-09-26' }]);
  await syncGanttTopic(a, remote);
  a.run('ganttResizeEnd()');
  assert.equal(a.data().productionSteps[0].endDate, '2026-09-04');
  assert.deepEqual(a.data().productionSteps[2], remote.productionSteps[2]);

  a.context.fetch = async (url, options) => {
    const submitted = JSON.parse(options.body);
    assert.equal(submitted._version, 2);
    return reply({ topic: { ...submitted, _version: 3 } });
  };
  await a.run('flushSave()');
  const latest = { ...a.data(), _version: 4, notes: { '2026-09-08': '确认备用机位' } };
  latest.productionSteps[0].name = '拍摄脚本';
  schedule.setRanges(latest.productionSteps[2], [{ start:'2026-09-27', end:'2026-09-28' }]);
  await syncGanttTopic(a, latest);
  a.run("undoSchedule('test')");
  assert.equal(a.data().productionSteps[0].endDate, before.productionSteps[0].endDate);
  assert.equal(a.data().productionSteps[0].name, latest.productionSteps[0].name);
  assert.deepEqual(a.data().productionSteps[2], latest.productionSteps[2]);
  assert.deepEqual(a.data().notes, latest.notes);
});

test('服务器再次调整被移动的同一节点后，撤销保留服务器排期', async () => {
  const a = app(), base = { ...a.data(), _version: 1 };
  a.context.fetch = async () => reply({ topics: [base] });
  await a.run('loadData()');
  startGanttDrag(a, 'acopy');
  dropGanttNode(a, 'test', '2026-09-15');
  a.context.fetch = async (url, options) => reply({ topic: { ...JSON.parse(options.body), _version: 2 } });
  await a.run('flushSave()');

  const remote = { ...a.data(), _version: 3 };
  schedule.setRanges(remote.productionSteps[2], [{ start:'2026-09-18', end:'2026-09-19' }]);
  await syncGanttTopic(a, remote);
  a.run("undoSchedule('test')");
  assert.deepEqual(a.data().productionSteps[2], remote.productionSteps[2]);
  assert.equal(a.run('_dirtyTopics.size'), 0);
});

test('鼠标和触屏的节点排序只移动自加节点，顺序同时变化会取消拖放', () => {
  const a = app();
  a.run("currentView='edit'; appState.topics[0].productionSteps.splice(1,0,{key:'legacy_review',name:'旧审片'});");
  const before = a.data();
  assert.doesNotMatch(a.run("editorStepHtml(appState.topics[0],appState.topics[0].productionSteps[0])"), /class="node-grip"/);
  assert.doesNotMatch(a.run("editorStepHtml(appState.topics[0],appState.topics[0].productionSteps[1])"), /class="node-grip"/);
  assert.match(a.run("editorStepHtml(appState.topics[0],appState.topics[0].productionSteps[4])"), /onpointerdown="startNodeDrag/);

  const classes = () => ({add() {}, remove() {}, toggle() {}});
  const bounds = (top, bottom) => ({top, bottom, left: 0, right: 400, height: bottom - top});
  const list = {classList: classes(), getBoundingClientRect: () => bounds(0, 630)};
  list.children = before.productionSteps.map((step, index) => ({
    dataset: {nodeKey: step.key}, classList: classes(), parentElement: list,
    getBoundingClientRect: () => bounds(index * 100 + 30, (index + 1) * 100 + 30)
  }));
  const handleRow = list.children[4];
  list.children.unshift({dataset: {}, classList: classes(), getBoundingClientRect: () => bounds(0, 30)});
  const handle = {dataset: {}, closest: () => handleRow, setPointerCapture() {}, hasPointerCapture: () => false};
  const event = (y, pointerType) => ({button: 0, pointerId: 1, pointerType, clientX: 10, clientY: y, currentTarget: handle, preventDefault() {}});
  a.context.document.querySelector = () => null;
  a.context.document.getElementById = id => id==='step-row-custom_review' ? null : a.element(id);
  a.context.mouseStart = event(450, 'mouse');
  a.context.mouseDrop = event(10, 'mouse');
  a.context.touchStart = event(450, 'touch');
  a.context.touchDrop = event(580, 'touch');

  a.run("startNodeDrag(mouseStart,'test','legacy_review');");
  assert.equal(a.run('nodeOrderDrag'), null);
  a.run("startNodeDrag(mouseStart,'test','custom_review');moveNodeDrag(mouseDrop);dropNodeDrag(mouseDrop);");
  const moved = a.data();
  assert.equal(moved.productionSteps[0].key, 'custom_review');
  const locked = topic => topic.productionSteps.filter(step => step.orderRole !== 'custom');
  assert.deepEqual(locked(moved), locked(before));
  assert.equal(moved.publishDate, before.publishDate);

  a.run("startNodeDrag(touchStart,'test','custom_review');moveNodeDrag(touchDrop);appState.topics[0].productionSteps.push({key:'custom_other',orderRole:'custom'});dropNodeDrag(touchDrop);");
  assert.equal(a.data().productionSteps[0].key, 'custom_review');
  assert.equal(a.data().productionSteps.at(-1).key, 'custom_other');
  assert.equal(a.run('nodeOrderDrag'), null);
});

test('点击甘特色块定位稳定的节点标识和对应拍摄段', () => {
  const a = app();
  const events = [];
  a.context.selectForTest = id => events.push(['open', id]);
  a.context.clickForTest = { stopPropagation: () => events.push(['stop']) };
  const row = a.element('step-row-shoot');
  row.scrollIntoView = options => events.push(['scroll', options.block]);
  row.querySelector = selector => selector.includes('data-range="1"')
    ? { focus: options => events.push(['focus-segment', options.preventScroll]) }
    : selector === '.node-name:enabled' ? { focus: () => events.push(['focus-name']) } : null;

  a.run(`renderGanttTable('test-gantt', ['2026-09-03', '2026-09-04', '2026-09-08'], [appState.topics[0]], false, true)`);
  assert.match(a.element('test-gantt').innerHTML, /onGanttBlockClick\(event,'test','shoot',1\)/);

  a.run("selectTopic = selectForTest; onGanttBlockClick(clickForTest, 'test', 'shoot', 1)");
  assert.deepEqual(events, [['stop'], ['open', 'test'], ['scroll', 'center'], ['focus-segment', true]]);
  events.length = 0;
  a.run("onGanttBlockClick(clickForTest, 'test', 'shoot', 0)");
  assert.deepEqual(events, [['stop'], ['open', 'test'], ['scroll', 'center'], ['focus-name']]);
});

test('甘特缩放时显示目标日期胶囊，取消后隐藏', () => {
  const a = app();
  a.run("ganttResizeStart({button:0,clientX:0,preventDefault(){},stopPropagation(){},currentTarget:{closest(){return null}}},'test','script','right','2026-09-01','2026-09-30')");
  a.run('ganttResizeMove({clientX:CELL_W*2})');
  const pill = a.element('ganttDragPill');
  assert.equal(pill.hidden, false);
  const expected = a.run("(function(){var r=getStepRanges(appState.topics.find(t=>t.id==='test').productionSteps.find(s=>s.key==='script'))[0];return ganttDateSpanText(r.start,PocketSchedule.addDays(r.end,2))})()");
  assert.equal(pill.textContent, expected);
  a.run('ganttResizeCancel()');
  assert.equal(pill.hidden, true);
  assert.equal(a.run("ganttDateSpanText('2026-12-01','2026-12-05')"), '2026-12-01 → 2026-12-05 · 5 天');
});
