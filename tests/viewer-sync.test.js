const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const PocketScheduleCalendar = require('../schedule-calendar');

function viewer(responses, {
  serverTime = '2026-12-31T14:59:50.000Z', initialPrefs = { view: 'cards' },
  pathname = '/view', query = '', roster = {}, appearanceDates = {}, innerWidth = 1200, staffResponse
} = {}) {
  const elements = new Map();
  const elementListeners = new Map();
  const documentListeners = new Map();
  const intervals = new Map();
  const timeouts = new Map();
  let requests = 0;
  let nextTimer = 0;
  let elapsed = 0;
  function element(id) {
    if (!elements.has(id)) {
      elements.set(id, {
        value: '', textContent: '', innerHTML: '', checked: false, dataset: {}, classList: { toggle() {} },
        addEventListener: (event, listener) => elementListeners.set(id + ':' + event, listener),
        querySelectorAll: () => [], querySelector: () => null,
        showModal() { this.open = true; }
      });
    }
    return elements.get(id);
  }
  const sortButton = { dataset: {}, hasAttribute: name => name === 'data-publish-sort', focus() { this.focused = true; } };
  const panorama = {
    dataset: { timelineKey: 'panorama' }, clientWidth: 1080, scrollLeft: 0, scrollTop: 0,
    style: { setProperty() {} }, querySelectorAll: () => [], addEventListener() {}
  };
  const content = element('content');
  content.querySelectorAll = selector => selector === '[data-timeline-key]' && content.innerHTML.includes('data-timeline-key="panorama"') ? [panorama] : [];
  content.querySelector = selector => selector === '[data-publish-sort]' ? sortButton : null;
  let storedPrefs = JSON.stringify(initialPrefs);
  let currentViewAddress;
  let imageExport;
  const streams = [];
  class EventSource {
    static CLOSED = 2;
    constructor(url) { this.url = url; this.events = new Map(); this.readyState = 1; streams.push(this); }
    addEventListener(event, fn) { this.events.set(event, fn); }
    close() { this.readyState = EventSource.CLOSED; }
    emit(event) { this.events.get(event)?.(); }
  }
  const context = vm.createContext({
    document: { hidden: false, getElementById: element, querySelector: () => null, querySelectorAll: () => [], addEventListener: (name, listener) => documentListeners.set(name, listener) },
    window: { location: { pathname, search: query }, history: { replaceState(_state, _title, address) { currentViewAddress = address; } }, addEventListener() {} },
    URLSearchParams, AbortController,
    localStorage: { getItem: () => storedPrefs, setItem: (_key, value) => { storedPrefs = value; } },
    performance: { now: () => elapsed },
    PocketCalendarDownload: { bind() {} }, PocketScheduleImageExport: { bind(options) { imageExport = options; } }, PocketScheduleCalendar, EventSource, innerWidth,
    setTimeout(run, delay) {
      const id = ++nextTimer;
      timeouts.set(id, { run, delay });
      return id;
    },
    clearTimeout: id => timeouts.delete(id),
    setInterval: (run, delay) => intervals.set(delay, run),
    clearInterval: delay => intervals.delete(delay),
    fetch: async (url, { signal } = {}) => {
      if (url === '/api/view/staff' || url === '/api/staff') {
        if (staffResponse) return staffResponse(signal);
        return { ok: true, json: async () => ({ projects: roster, appearanceDates }) };
      }
      assert.equal(url, '/api/view/data');
      const next = responses[requests++];
      assert.ok(next, 'Unexpected feed request');
      return next.status ? {
        ok: false, status: next.status, headers: { get: () => next.retryAfter }
      } : {
        ok: true, json: async () => ({ version: 'fixture', serverTime, topics: next.topics })
      };
    }
  });
  for (const file of ['schedule.js', 'workflow.js', 'timeline.js', 'staff-display.js', 'viewer.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), context, { filename: file });
  }
  return {
    element, intervals, timeouts, stream: streams[0], panorama, sortButton, address: () => currentViewAddress,
    imageProjectIds: () => Array.from(imageExport.projects(), project => project.id),
    prefs: () => JSON.parse(storedPrefs),
    click: target => documentListeners.get('click')({ target: { closest: () => target } }),
    input(id, value, event = 'change') {
      element(id).value = value;
      elementListeners.get(id + ':' + event)();
    },
    advance: milliseconds => { elapsed += milliseconds; },
    requests: () => requests,
    async runRetry() {
      const [id, { run }] = timeouts.entries().next().value;
      timeouts.delete(id);
      run();
      await settle();
    }
  };
}

function fixture(title) {
  return {
    id: 'fictional-project', title, category: '内容', platforms: [], publishDate: '',
    productionSteps: [{ key: 'shoot', name: '拍摄', startDate: '2026-12-31', endDate: '2026-12-31' }],
    timeZone: 'Asia/Tokyo', progressionMode: 'calendar', notes: {}, preparationTasks: []
  };
}

const settle = () => new Promise(resolve => setImmediate(resolve));

function markers(html, className) {
  return Array.from(html.matchAll(/<[^>]+>/g), ([tag]) => tag)
    .filter(tag => tag.match(/\bclass="([^"]*)"/)?.[1].split(/\s+/).includes(className));
}

function appearanceDay(tag) {
  return tag.match(/\bdata-appearance-date="([^"]+)"/)?.[1];
}

test('首页直接打开全景时间轴，显式视图链接仍生效', async () => {
  const responses = [{ topics: [fixture('已读取项目')] }];
  const home = viewer(responses, { pathname: '/', initialPrefs: { view: 'cards' } });
  const linked = viewer(responses, { pathname: '/', query: '?view=calendar' });
  await settle();
  assert.match(home.element('content').innerHTML, /data-timeline-key="panorama"/);
  assert.equal(linked.element('export-current-view').dataset.scheduleImageLayout, 'calendar-month');
});

test('没有符合筛选的公开项目时，月历和手机周历仍显示日期', async () => {
  const completed = { ...fixture('历史项目'), completed: true };
  const client = viewer([{ topics: [completed] }], { query: '?view=calendar', innerWidth: 390 });
  await settle();
  const content = client.element('content');
  assert.match(content.innerHTML, /没有符合条件的项目/);
  assert.match(content.innerHTML, /class="month-grid"/);
  assert.doesNotMatch(content.innerHTML, /历史项目/);
  client.input('calendar-mode', 'week');
  assert.match(content.innerHTML, /class="week-agenda"/);
  assert.equal(markers(content.innerHTML, 'panel').length, 7);
  assert.equal(client.element('export-current-view').hidden, true);
});

test('日期备注只作为日期标注，不会被画成制作节点或节点色条', async () => {
  const topic = { ...fixture('带日期说明的项目'), notes: { '2026-12-31': '现场提醒' } };

  const calendar = viewer([{ topics: [topic] }], { initialPrefs: { view: 'calendar', 'calendar-mode': 'month' } });
  await settle();
  const calendarHtml = calendar.element('content').innerHTML;
  assert.equal(markers(calendarHtml, 'day-note').length, 1);
  assert.match(calendarHtml, /现场提醒/);
  // 只有真实的「拍摄」节点占一个色块，备注不占节点位。
  assert.equal(markers(calendarHtml, 'event').length, 1);

  const timeline = viewer([{ topics: [topic] }], { pathname: '/', initialPrefs: { view: 'panorama' } });
  await settle();
  const timelineHtml = timeline.panorama.innerHTML;
  assert.equal(markers(timelineHtml, 'time-note').length, 1);
  assert.match(timelineHtml, /现场提醒/);
  // 备注没有自己的色条，整个项目只有「拍摄」一根色条。
  assert.equal(markers(timelineHtml, 'time-bar').length, 1);
});

test('项目卡片默认显示归档，完成筛选按视图保存并可重置', async () => {
  const archived = { ...fixture('以前的项目'), id: 'archived', completed: true };
  const client = viewer([{ topics: [fixture('在做项目'), archived] }], { initialPrefs: { view: 'cards', completed: false } });
  const switchView = view => client.click({ dataset: { view }, hasAttribute: () => false });
  const cards = client.element('content');
  await settle();
  assert.match(cards.innerHTML, /以前的项目/);
  assert.equal(client.element('completed').checked, true);

  client.element('completed').checked = false;
  client.input('completed', '');
  assert.doesNotMatch(cards.innerHTML, /以前的项目/);
  assert.match(client.element('count').textContent, /1 个已完成未显示/);
  switchView('calendar');
  assert.equal(client.element('completed').checked, false);
  client.element('completed').checked = true;
  client.input('completed', '');
  switchView('cards');
  assert.equal(client.element('completed').checked, false);
  assert.deepEqual(client.prefs().completedByView, { cards: false, calendar: true });
  client.element('reset').onclick();
  assert.match(cards.innerHTML, /以前的项目/);
  switchView('calendar');
  assert.equal(client.element('completed').checked, true);
});

test('日历搜索可以找回历史项目，也尊重明确的完成和状态筛选', async () => {
  const archived = { ...fixture('以前的项目'), id: 'archived', completed: true };
  const client = viewer([{ topics: [fixture('在做项目'), archived] }], { query: '?view=calendar' });
  const shownProjects = () => client.imageProjectIds();
  await settle();
  assert.deepEqual(shownProjects(), ['fictional-project']);
  client.input('search', '以前', 'input');
  assert.deepEqual(shownProjects(), ['archived']);
  client.input('phase', 'production');
  assert.deepEqual(shownProjects(), []);
  client.input('phase', '');
  client.element('completed').checked = false;
  client.input('completed', '');
  assert.deepEqual(shownProjects(), []);
  assert.match(client.element('content').innerHTML, /勾选“包含已完成”可查看归档项目/);
  client.input('phase', 'completed');
  assert.deepEqual(shownProjects(), ['archived']);
});

test('只读看板读数据失败保留旧画面，按 Retry-After 自动重试并清除过期提示', async () => {
  const client = viewer([{ topics: [fixture('已读取项目')] }, { status: 429, retryAfter: '7' }, { topics: [fixture('新项目名称')] }]);
  await settle();
  client.stream.emit('changed');
  await settle();
  assert.match(client.element('content').innerHTML, /已读取项目/);
  assert.match(client.element('connection').textContent, /旧数据/);
  assert.equal(client.requests(), 2);
  assert.deepEqual([...client.timeouts.values()].map(timer => timer.delay), [7000]);
  await client.runRetry();
  assert.equal(client.requests(), 3);
  assert.match(client.element('content').innerHTML, /新项目名称/);
  assert.doesNotMatch(client.element('connection').textContent, /旧数据/);
});

test('只读卡片和全景左列显示看板名单，随后实时变更可清除该项目名单', async () => {
  const listed = { ...fixture('有人员项目'), publishDate: '2027-01-02' };
  const other = { ...fixture('空名单项目'), id: 'no-roster' };
  const roster = {
    [listed.id]: { team: [], days: [{ date: '2026-12-02', roles: [{ role: 'audio', label: '声音', people: ['甲 & 乙'] }] }] }
  };
  const client = viewer([{ topics: [listed, other] }, { topics: [listed, other] }], { roster });
  await settle();
  const cards = client.element('content').innerHTML;
  assert.equal([...cards.matchAll(/class="card-staff"/g)].length, 1);
  assert.match(cards, /class="card-staff"[\s\S]+?--staff-dot:#[a-f0-9]{6}[\s\S]+?声音[\s\S]+?甲 &amp; 乙[\s\S]+?查看项目详情/i);
  assert.doesNotMatch(cards.match(/class="card-staff"[^>]*>([\s\S]*?)<\/section>/)?.[1] || '', /2026-12-02/);
  client.click({ dataset: { view: 'panorama' }, hasAttribute: () => false });
  assert.match(client.panorama.innerHTML, /有人员项目[\s\S]+?2027\.01\.02[\s\S]+?class="timeline-meta"[\s\S]+?class="timeline-staff"[\s\S]+?甲 &amp; 乙/);
  delete roster[listed.id];
  client.stream.emit('changed');
  await settle();
  assert.doesNotMatch(client.panorama.innerHTML, /甲 &amp; 乙/);
});

test('人员请求挂起时排期仍能首次加载与实时更新，超时后可重新读取名单', async () => {
  const listed = fixture('首个项目名称');
  const updated = { ...listed, title: '更新后的项目名称' };
  const roster = { [listed.id]: { team: [{ role: 'audio', label: '声音', people: ['恢复后的工作人员'] }] } };
  let staffCalls = 0, firstSignal;
  const client = viewer([{ topics: [listed] }, { topics: [updated] }], {
    staffResponse(signal) {
      staffCalls++;
      if (staffCalls > 1) return { ok: true, json: async () => ({ projects: roster, appearanceDates: {} }) };
      firstSignal = signal;
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    }
  });
  await settle();
  assert.match(client.element('content').innerHTML, /首个项目名称/);
  assert.equal(staffCalls, 1);
  client.stream.emit('changed');
  await settle();
  assert.match(client.element('content').innerHTML, /更新后的项目名称/);
  assert.equal(staffCalls, 1);
  assert.deepEqual([...client.timeouts.values()].map(timer => timer.delay), [10000]);
  await client.runRetry();
  assert.equal(firstSignal.aborted, true);
  assert.equal(staffCalls, 2);
  assert.match(client.element('content').innerHTML, /恢复后的工作人员/);
  assert.equal(client.timeouts.size, 0);
});

test('月历和周历按项目日期显示出镜，优先标注当天拍摄并保留只有出镜的项目', async () => {
  const first = fixture('外景拍摄');
  first.productionSteps.unshift({ ...first.productionSteps[0], key: 'script', name: '脚本' });
  first.productionSteps.push({ ...first.productionSteps[1], key: 'extra-shoot', name: '补拍' });
  const second = { ...fixture('同日项目'), id: 'same-day-project' };
  const unrelated = { ...fixture('没有出镜的项目'), id: 'unrelated-project' };
  const appearanceDates = {
    [first.id]: ['2026-12-31'],
    [second.id]: ['2026-12-31', '2027-01-01'],
    'not-a-public-project': ['2026-12-30']
  };
  const response = [{ topics: [first, second, unrelated] }];
  const desktop = viewer(response, { appearanceDates, initialPrefs: { view: 'calendar', 'calendar-mode': 'month' } });
  const mobile = viewer(response, { appearanceDates, initialPrefs: { view: 'calendar', 'calendar-mode': 'week' }, innerWidth: 390 });
  await settle();

  function verifyMarkers(client, viewClass) {
    const html = client.element('content').innerHTML;
    assert.match(html, viewClass);
    const dates = markers(html, 'calendar-appearance-marker');
    assert.deepEqual(dates.map(appearanceDay), ['2026-12-31', '2026-12-31', '2027-01-01']);
    const entries = Array.from(html.matchAll(/<button[^>]*data-topic="[^"]+"[^>]*>[\s\S]*?<\/button>/g), match => match[0]);
    assert.equal(entries.filter(button => button.includes('data-topic="fictional-project"') && button.includes('calendar-appearance-marker')).length, 1);
    assert(entries.some(button => button.includes('title="外景拍摄 · 拍摄 · 老刀出镜"') && button.includes('calendar-appearance-marker')));
    assert(!entries.some(button => button.includes('data-topic="unrelated-project"') && button.includes('calendar-appearance-marker')));
    assert.doesNotMatch(html, /<button[^>]*data-day="[^"]+"[^>]*>[^<]*<span[^>]*calendar-appearance-marker/);
  }

  verifyMarkers(desktop, /month-grid/);
  desktop.input('calendar-mode', 'week');
  assert.equal(desktop.element('export-current-view').dataset.scheduleImageLayout, 'calendar-week');
  verifyMarkers(desktop, /month-grid/);
  verifyMarkers(mobile, /week-agenda/);

  mobile.click({ dataset: { day: '2027-01-01' }, hasAttribute: () => false });
  assert.equal(mobile.element('detail').open, true);
  const detail = mobile.element('detail-content').innerHTML;
  assert.match(detail, /data-topic="same-day-project"[^>]*title="同日项目 · 老刀出镜"/);
  assert.doesNotMatch(detail, /当天暂无安排|data-topic="fictional-project"/);
});

test('只读全景出镜按项目显示和筛选，日期映射单独变化时实时清除标记', async () => {
  const first = fixture('出镜项目');
  const second = { ...fixture('同日项目'), id: 'same-day-project' };
  const third = { ...fixture('普通项目'), id: 'no-appearance' };
  const topics = [first, second, third];
  const appearanceDates = { [first.id]: ['2026-12-31'], [second.id]: ['2026-12-31'] };
  const client = viewer([{ topics }, { topics }], { appearanceDates, initialPrefs: { view: 'panorama' } });
  const projectMarkers = () => markers(client.panorama.innerHTML, 'timeline-appearance-marker');
  const appearanceProjects = () => projectMarkers().map(tag => tag.match(/\bdata-appearance-project="([^"]+)"/)?.[1]).sort();
  const legend = () => client.element('content').innerHTML;
  await settle();

  assert.deepEqual(appearanceProjects(), [first.id, second.id].sort());
  assert.deepEqual(projectMarkers().map(appearanceDay), ['2026-12-31', '2026-12-31']);
  for (const tag of projectMarkers()) assert.match(tag, /aria-label="[^"]*老刀出镜/);
  assert.match(legend(), /timeline-appearance-legend/);

  client.input('search', '普通项目', 'input');
  assert.deepEqual(projectMarkers(), []);
  assert.doesNotMatch(legend(), /timeline-appearance-legend/);
  client.input('search', '出镜项目', 'input');
  assert.deepEqual(appearanceProjects(), [first.id]);
  assert.match(legend(), /timeline-appearance-legend/);

  delete appearanceDates[first.id];
  client.stream.emit('changed');
  await settle();
  assert.equal(client.requests(), 2);
  assert.deepEqual(projectMarkers(), []);
  assert.doesNotMatch(legend(), /timeline-appearance-legend/);

  client.input('search', '', 'input');
  assert.deepEqual(appearanceProjects(), [second.id]);
  assert.match(legend(), /timeline-appearance-legend/);
});

test('东京项目跨午夜时，看板本地重绘状态，无需等服务器给出新快照', async () => {
  const client = viewer([{ topics: [fixture('跨时区拍摄')] }, { topics: [fixture('周期刷新后的项目')] }]);
  await settle();
  assert.match(client.element('content').innerHTML, /进行中/);
  client.advance(15000);
  client.intervals.get(15000)();
  assert.match(client.element('content').innerHTML, /按计划完成/);
  assert.equal(client.requests(), 1);
  client.intervals.get(60000)();
  await settle();
  assert.equal(client.requests(), 2);
  assert.match(client.element('content').innerHTML, /周期刷新后的项目/);
});

test('全景标注发片日期并可反向排序，同日按项目名，未定排最后', async () => {
  const projects = [
    { ...fixture('无日期'), id: 'undated' },
    { ...fixture('B 计划'), id: 'same-second', publishDate: '2027-01-02' },
    { ...fixture('近期计划'), id: 'earlier', publishDate: '2026-12-30' },
    { ...fixture('最晚计划'), id: 'latest', publishDate: '2027-01-20' },
    { ...fixture('A 计划'), id: 'same-first', publishDate: '2027-01-02' }
  ];
  const client = viewer([{ topics: projects }], { initialPrefs: { view: 'panorama' } });
  const order = () => Array.from(client.panorama.innerHTML.matchAll(/class="timeline-name timeline-project"[^>]+data-topic="([^"]+)"/g), match => match[1]);
  await settle();
  assert.deepEqual(order(), ['earlier','same-first','same-second','latest','undated']);
  assert.deepEqual(client.imageProjectIds(), order());
  assert.match(client.panorama.innerHTML, /发片日期<\/span><time class="publish-badge__date" datetime="2027-01-02">2027\.01\.02<\/time>/);
  assert.match(client.panorama.innerHTML, /publish-badge--undated[^>]*>.*?发片日期<\/span><span class="publish-badge__pending">待定<\/span>/);
  assert.match(client.panorama.innerHTML, /发片日 ↑/);
  assert.doesNotMatch(client.element('content').innerHTML, /data-timeline-range/);

  client.click(client.sortButton);
  assert.deepEqual(order(), ['latest','same-first','same-second','earlier','undated']);
  assert.deepEqual(client.imageProjectIds(), order());
  assert.match(client.panorama.innerHTML, /发片日 ↓/);
  assert.equal(client.prefs().panoramaSort, 'desc');
  assert.equal(client.sortButton.focused, true);

  client.click({ dataset: { view: 'cards' }, hasAttribute: () => false });
  const cardHtml = client.element('content').innerHTML;
  assert.ok(cardHtml.indexOf('近期计划') < cardHtml.indexOf('最晚计划'));
  assert.match(cardHtml, /datetime="2026-12-30">2026\.12\.30<\/time>/);
  client.element('search').value = '最晚';
  assert.deepEqual(client.imageProjectIds(), ['latest']);
});

test('直达周/月日历时项目范围只匹配公开项目 ID，并与常用筛选和视图隔离', async () => {
  const selected = { ...fixture('同名项目'), completed: true };
  const other = { ...fixture('同名项目'), id: 'other-project' };
  const client = viewer([{ topics: [selected, other] }], {
    query: '?view=calendar&project=fictional-project',
    initialPrefs: { view: 'cards', search: '保存的筛选条件' }
  });
  await settle();
  assert.match(client.element('content').innerHTML, /month-grid/);
  assert.match(client.element('content').innerHTML, /data-topic="fictional-project"/);
  assert.doesNotMatch(client.element('content').innerHTML, /data-topic="other-project"/);
  assert.equal(client.element('project-scope-name').textContent, '仅查看：同名项目');
  assert.equal(client.element('clear-project-scope').href, '/view?view=calendar');
  assert.deepEqual(client.imageProjectIds(), ['fictional-project']);
  const exportCurrent = client.element('export-current-view');
  assert.equal(exportCurrent.textContent, '导出当前月历');
  assert.equal(exportCurrent.dataset.scheduleImageFrom, '2026-12-01');
  assert.equal(exportCurrent.dataset.scheduleImageTo, '2026-12-31');
  assert.doesNotMatch(client.element('content').innerHTML, /导出当前月历/);

  client.click({ dataset: { view: 'panorama' }, hasAttribute: () => false });
  assert.equal(client.address(), '/view?view=panorama&project=fictional-project');
  assert.equal(client.prefs().view, 'cards');
  assert.equal(client.prefs().search, '保存的筛选条件');
  assert.match(client.panorama.innerHTML, /data-topic="fictional-project"/);
  assert.doesNotMatch(client.panorama.innerHTML, /data-topic="other-project"/);
  assert.deepEqual(client.imageProjectIds(), ['fictional-project']);
  assert.equal(exportCurrent.dataset.scheduleImageLayout, 'panorama');
  assert.equal(exportCurrent.dataset.scheduleImageFrom, undefined);
});

test('不可见项目的直达范围不会展开所有项目，未知视图回到普通偏好', async () => {
  const unavailable = viewer([{ topics: [fixture('仍在看板的其他项目')] }], { query: '?view=panorama&project=not-public' });
  const fallback = viewer([{ topics: [fixture('按偏好查看')] }], { query: '?view=invalid' });
  await settle();
  assert.doesNotMatch(unavailable.element('content').innerHTML, /仍在看板的其他项目|data-timeline-key/);
  assert.equal(unavailable.element('project-scope-name').textContent, '该项目当前未在只读看板展示');
  assert.equal(unavailable.element('clear-project-scope').href, '/view?view=panorama');
  assert.deepEqual(unavailable.imageProjectIds(), []);
  assert.match(fallback.element('content').innerHTML, /class="cards"/);
  assert.equal(fallback.element('project-scope').hidden, true);
});

test('项目状态选为已完成时，复选框同步勾选并锁定', async () => {
  const board = viewer([{ topics: [fixture('已完成项目')] }], { initialPrefs: { view: 'overview' } });
  await settle();
  assert.equal(board.element('completed').checked, false);
  board.input('phase', 'completed');
  assert.equal(board.element('completed').checked, true);
  assert.equal(board.element('completed').disabled, true);
  board.input('phase', '');
  assert.equal(board.element('completed').checked, false);
  assert.equal(board.element('completed').disabled, false);
});
