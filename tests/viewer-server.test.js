const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {spawn}=require('node:child_process');
let child,dir,base;
const aiGuideRoutes = ['/ai', '/ai-guide.css', '/ai-guide.js', '/api/view/data?download=1'];
const headers=role=>({Authorization:'Basic '+Buffer.from(role+':'+(role==='editor'?'test-editor-only':'test-viewer-only')).toString('base64'),'Content-Type':'application/json'});
async function request(url,role='viewer',method='GET',body){const res=await fetch(base+url,{method,headers:headers(role),...(body?{body:JSON.stringify(body)}:{})});return res;}
async function startServer({ editorPassword, viewerPassword, publicView }) {
  const listener = net.createServer();
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  base = 'http://127.0.0.1:' + port;
  child = spawn(process.execPath, ['server.js'], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env, PORT: String(port), POCKET_OS_DATA_DIR: dir,
      POCKET_OS_PASSWORD: editorPassword, POCKET_OS_VIEW_PASSWORD: viewerPassword,
      POCKET_OS_PUBLIC_VIEW: publicView
    },
    stdio: 'ignore'
  });
  for(let i=0;i<100;i++){try{if((await request(editorPassword?'/api/system':'/','editor')).ok)return;}catch{}await new Promise(r=>setTimeout(r,40));}throw new Error('server did not start');
}
async function stopServer() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const stopped = new Promise(resolve => child.once('exit', resolve));
  child.kill();
  await stopped;
}
test.before(async()=>{
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pocket-view-test-'));
  await startServer({ editorPassword: 'test-editor-only', viewerPassword: 'test-viewer-only', publicView: 'true' });
});
test.after(async()=>{await stopServer();if(dir)await fs.rm(dir,{recursive:true,force:true});});
test('只读入口要求身份，管理凭证与查看凭证隔离',async()=>{
  assert.equal((await fetch(base+'/view')).status,401);
  for (const route of [...aiGuideRoutes, '/api/view/staff']) {
    assert.equal((await fetch(base + route)).status, 401, route);
    assert.equal((await request(route)).status, 200, route);
  }
  assert.equal((await request('/view')).status,200);assert.equal((await request('/canbox')).status,200);
  for (const route of ['/schedule-preview', '/schedule-preview.js', '/schedule-preview.css']) {
    assert.equal((await fetch(base + route)).status, 401, route);
    assert.equal((await request(route)).status, 200, route);
  }
  assert.equal((await request('/timeline.js')).status,200);
  assert.equal((await request('/calendar-download.js')).status,200);
  assert.equal((await request('/icons/douyin-64.png')).status,200);
  assert.equal((await request('/index.html')).status,403);assert.equal((await request('/','editor')).status,200);
  const manifest=await(await request('/view.webmanifest')).json();assert.equal(manifest.start_url,'/view');
  for(const p of ['/api/data','/api/export','/api/logs','/api/events','/api/public/topics','/api/calendar/events','/api/calendar.ics','/workbench.js','/editor.js'])assert.equal((await request(p)).status,403,p);
  for(const [p,m] of [['/api/topic/test','POST'],['/api/topic/test','DELETE'],['/api/settings','POST'],['/api/settings/apikey','POST'],['/api/log','POST'],['/api/data','POST']])assert.equal((await request(p,'viewer',m,{})).status,403,p);
});
test('只读数据使用白名单并保留拍摄间隔，连续读取不会改动文件',async()=>{
  const topic={id:'secure',title:'只读回归',_version:0,productionSteps:[{key:'shoot',name:'拍摄',startDate:'2026-09-01',endDate:'2026-09-06',segments:[{start:'2026-09-01',end:'2026-09-02'},{start:'2026-09-06',end:'2026-09-06'}]},{key:'custom',name:'审片',cleared:true}],canboxImport:{password:'SECRET', sourceUrl:'https://st.example.test', syncNotices:[{id:'notice',date:'2026-09-06',status:'已确认',laodao:true}]},tmlNote:'SECRET',internalSecret:'SECRET'};
  assert.equal((await request('/api/topic/secure','editor','POST',topic)).status,200);
  const file=path.join(dir,'topics','secure.json'),before=await fs.readFile(file,'utf8');
  for(let i=0;i<3;i++){const res=await request('/api/view/data'),text=await res.text();assert(!text.includes('SECRET'));const data=JSON.parse(text);assert.equal(data.topics[0].productionSteps[0].segments.length,2);assert.equal(data.topics[0].productionSteps.length,2);assert.equal(data.topics[0].appearanceDates,undefined);assert.equal(data.settings,undefined);}
  assert.equal((await fetch(base+'/api/admin/timeline-data')).status,401);
  assert.equal((await request('/api/admin/timeline-data')).status,403);
  const internal=await request('/api/admin/timeline-data','editor');
  assert.equal(internal.status,200);
  assert.equal(internal.headers.get('cache-control'),'no-store');
  const projected=(await internal.json()).topics.find(item=>item.id==='secure');
  assert.deepEqual(projected.appearanceDates,['2026-09-06']);
  assert.equal(projected.canboxImport,undefined);
  assert.equal(await fs.readFile(file,'utf8'),before);
});
test('历史由服务器记录，刷新保留，普通修改不删除历史，旧版本无法覆盖',async()=>{
  let topic=(await(await request('/api/data','editor')).json()).topics.find(t=>t.id==='secure');
  const count=topic.scheduleHistory.length;topic.productionSteps[0].segments[1]={start:'2026-09-08',end:'2026-09-08'};topic.productionSteps[0].endDate='2026-09-08';
  const stale=JSON.parse(JSON.stringify(topic));let saved=await(await request('/api/topic/secure','editor','POST',topic)).json();
  assert.equal(saved.scheduleHistory.length,count+1);assert.equal(saved.scheduleHistory.at(-1).changes[0].key,'shoot');
  assert.equal((await request('/api/topic/secure','editor','POST',stale)).status,409);
  topic=(await(await request('/api/data','editor')).json()).topics.find(t=>t.id==='secure');assert.equal(topic.scheduleHistory.length,count+1);
  topic.title='仅改标题';topic.scheduleHistory=[];saved=await(await request('/api/topic/secure','editor','POST',topic)).json();assert.equal(saved.scheduleHistory.length,count+1);
});
test('自动推进项目读写保留模式、时区与异常，查看不会写入 done 或自动归档',async()=>{
  const topic={id:'auto_mode',title:'日期自动推进',_version:0,progressionMode:'calendar',timeZone:'Asia/Shanghai',productionSteps:[{key:'shoot',name:'拍摄',startDate:'2000-01-01',endDate:'2000-01-02',done:false},{key:'review',name:'审片',startDate:'2000-01-03',endDate:'2000-01-04',exception:{kind:'waiting',reason:'等反馈'}},{key:'unused',name:'不需要',skipped:true}]};
  assert.equal((await request('/api/topic/auto_mode','editor','POST',topic)).status,200);
  const file=path.join(dir,'topics','auto_mode.json'),before=await fs.readFile(file,'utf8');
  for(let i=0;i<3;i++){
    const dto=await(await request('/api/view/data')).json(),out=dto.topics.find(t=>t.id==='auto_mode');
    assert(Number.isFinite(Date.parse(dto.serverTime)));assert.equal(out.progressionMode,'calendar');assert.equal(out.timeZone,'Asia/Shanghai');
    assert.equal(out.productionSteps[0].done,false);assert.equal(out.productionSteps[1].exception.kind,'waiting');assert.equal(out.completed,false);
  }
  assert.equal(await fs.readFile(file,'utf8'),before);
});
test('跨站写请求被拒绝，SSE 查看流不暴露项目内容',async()=>{
  const res=await fetch(base+'/api/settings',{method:'POST',headers:{...headers('editor'),Origin:'https://untrusted.invalid'},body:'{}'});assert.equal(res.status,403);
  const controller=new AbortController();const stream=await fetch(base+'/api/view/events',{headers:headers('viewer'),signal:controller.signal});
  const reader=stream.body.getReader();const first=new TextDecoder().decode((await reader.read()).value);assert(first.includes('connected'));assert(!first.includes('secure'));controller.abort();
});

test('兼容公开日历 API 也不会把拍摄间隔输出成连续事件',async()=>{
  const key=(await(await request('/api/settings/apikey','editor','POST',{})).json()).apiKey;
  const res=await fetch(base+'/api/public/calendar?from=2026-09-03&to=2026-09-04',{headers:{...headers('editor'),'x-api-key':key}});
  assert.equal(res.status,200);assert.equal((await res.json()).events.length,0);
});

test('日历下载保留全天日期和分段，查看导出只包含制作节点', async () => {
  const topic = {
    id: 'calendar_test',
    title: '项目,;明细\\标题' + '长中文标题😀'.repeat(10),
    _version: 0,
    productionSteps: [{
      key: 'shoot', name: '拍摄', done: true,
      segments: [{ start: '2026-12-30', end: '2026-12-31' }, { start: '2027-01-03', end: '2027-01-03' }]
    },{
      key: 'feedback', name: '反馈', startDate: '2026-12-31',
      exception: { kind: 'waiting', reason: 'INTERNAL-REASON' }
    },{
      key: 'unused', name: '不适用测试', skipped: true, startDate: '2026-12-31'
    }],
    notes: { '2026-12-30': 'INTERNAL-NOTE\r\n第二行\r第三行\n第四行' }
  };
  assert.equal((await request('/api/topic/calendar_test', 'editor', 'POST', topic)).status, 200);

  const query = '?from=2026-12-30&to=2027-01-03';
  const admin = await request('/api/calendar.ics' + query, 'editor');
  const viewer = await request('/api/view/calendar.ics' + query);
  const editorView = await request('/api/view/calendar.ics' + query, 'editor');
  assert.equal(admin.status, 200);
  assert.equal(viewer.status, 200);
  assert.match(viewer.headers.get('content-type'), /^text\/calendar;\s*charset=utf-8$/i);
  assert.match(viewer.headers.get('content-disposition'), /attachment; filename="pocket-os-calendar-2026-12-30\.ics"/);
  assert.equal(viewer.headers.get('cache-control'), 'no-store');
  assert.equal((await fetch(base + '/api/view/calendar.ics' + query)).status, 401);

  const raw = await viewer.text();
  const unfolded = raw.replace(/\r\n /g, '');
  assert.equal((unfolded.match(/^BEGIN:VEVENT$/gm) || []).length, 2);
  assert.match(unfolded, /DTSTART;VALUE=DATE:20261230\r\nDTEND;VALUE=DATE:20270101/);
  assert.match(unfolded, /DTSTART;VALUE=DATE:20270103\r\nDTEND;VALUE=DATE:20270104/);
  assert.match(unfolded, /DTSTAMP:\d{8}T\d{6}Z/);
  assert(unfolded.includes('项目\\,\\;明细\\\\标题'));
  assert.equal(unfolded.includes('STATUS:COMPLETED'), false);
  assert.equal(unfolded.includes('不适用测试'), false);
  assert.equal(unfolded.includes('INTERNAL'), false);
  assert.equal((await editorView.text()).includes('INTERNAL'), false);
  assert.equal(raw.endsWith('END:VCALENDAR\r\n'), true);
  assert.equal(/[^\r]\n/.test(raw), false);
  assert(raw.split('\r\n').every(line => Buffer.byteLength(line) <= 75));
  const adminIcs = (await admin.text()).replace(/\r\n /g, '');
  assert(adminIcs.includes('INTERNAL-NOTE\\n第二行\\n第三行\\n第四行'));

  const json = await (await request('/api/calendar/events' + query, 'editor')).json();
  assert.equal(json.total, 3);
  assert.equal(json.events.some(e => e.stepKey === 'feedback'), false);
  assert.equal(json.events.filter(e => e.stepKey === 'shoot').length, 2);
  assert.equal(json.events.find(e => e.stepKey === 'shoot').status, 'COMPLETED');
  assert.equal(json.events.find(e => e.stepKey === 'note').description, topic.notes['2026-12-30']);
  assert.equal((await request('/api/view/calendar.ics?from=2026-02-30')).status, 400);
  assert.equal((await request('/api/view/calendar.ics?from=2026-12-31&to=2026-12-30')).status, 400);
  assert.equal((await request('/api/view/calendar.ics?from=2027-01-01&to=2027-01-02')).status, 404);
});

test('关闭公开看板仍可保护首页，默认首页只读，编辑始终需要登录', async () => {
  await stopServer();
  await startServer({ editorPassword: 'test-editor-only', viewerPassword: '', publicView: 'false' });
  let status = await (await request('/api/access', 'editor')).json();
  assert.deepEqual(status, { protected: true, viewerEnabled: false, publicView: false });
  const path = '/api/view/calendar.ics?from=2026-12-30&to=2027-01-03';
  for (const route of ['/', '/view', '/canbox', '/api/view/data', '/api/view/staff', '/api/view/events', path, ...aiGuideRoutes]) {
    assert.equal((await fetch(base + route)).status, 401, route);
  }
  assert.equal((await request('/view', 'editor')).status, 200);

  await stopServer();
  await startServer({ editorPassword: 'test-editor-only', viewerPassword: '' });
  status = await (await request('/api/access', 'editor')).json();
  assert.deepEqual(status, { protected: true, viewerEnabled: false, publicView: true });
  for (const route of ['/', '/view', '/canbox', '/api/view/data', '/icons/douyin-64.png', '/forms.css', '/publish-badge.css', '/tool-drawer.js', '/viewer-export.js', '/schedule-image.js', '/schedule-panorama.js', '/schedule-preview', '/schedule-preview.js', '/schedule-preview.css', '/html2canvas.min.js', path, ...aiGuideRoutes]) {
    assert.equal((await fetch(base + route)).status, 200, route);
  }
  const home = await (await fetch(base + '/')).text();
  assert.match(home, /<title>Pocket OS · 只读看板<\/title>/);
  assert.match(home, /href="\/admin">登录编辑/);
  assert.match(home, /href="\/ai">AI 读取指南/);
  assert.match(home, /href="\/forms\.css"/);
  assert.match(home, /href="\/publish-badge\.css"/);
  assert.match(home, /id="export-view-image"/);
  assert.match(home, /<details class="tool-drawer" data-tool-drawer>[\s\S]+?id="sync-calendar"/);
  assert.doesNotMatch(home.match(/<div class="viewer-tools"[^>]*>([\s\S]*?)<\/div>/)?.[1] || '', /导出/);
  assert.match(home, /id="export-image-dialog"/);
  assert.match(home, /name="layout"[^>]*><option value="table">排期明细表<\/option><option value="panorama">连续时间轴/);
  assert.match(home, /name="action" value="preview">在新页预览/);
  const preview = await fetch(base + '/schedule-preview');
  assert.equal(preview.headers.get('cache-control'), 'no-store');
  assert.match(await preview.text(), /src="\/schedule-preview\.js"/);
  const locked = await fetch(base + '/admin');
  assert.equal(locked.status, 401);
  assert.match(locked.headers.get('www-authenticate'), /^Basic /);
  const admin = await request('/admin', 'editor');
  assert.equal(admin.status, 200);
  const adminPage = await admin.text();
  assert.match(adminPage, /id="export-view-image"/);
  assert.match(adminPage, /<details class="tool-drawer" data-tool-drawer>[\s\S]+?id="export-view-image"/);
  assert.match(adminPage, /id="export-image-dialog"/);
  assert.match(adminPage, /id="edit-card-content"/);
  assert.match(adminPage, /href="\/ai" target="_blank" rel="noopener"[^>]*>AI 读取指南/);
  assert.match(adminPage, /class="workspace-view" href="\/view"[^>]*>只读看板/);
  assert.match(adminPage, /href="\/view\?view=calendar"[^>]*>周 \/ 月日历/);
  assert.match(adminPage, /href="\/view\?view=panorama"[^>]*>全景时间轴/);
  assert.match(adminPage, /href="\/forms\.css"/);
  assert.match(adminPage, /飞书甘特图同步/);
  assert.doesNotMatch(adminPage, /从飞书项目导入|\/imports\.(?:js|css)/);
  const oldDraftId = 'fi_' + 'a'.repeat(40);
  const oldReview = await fetch(base + '/?import=' + oldDraftId, { redirect: 'manual' });
  assert.equal(oldReview.status, 200);
  assert.match(await oldReview.text(), /<title>Pocket OS · 只读看板<\/title>/);
  const retiredAgent = await fetch(base + '/api/agent/v1/imports', { method: 'POST', headers: { Authorization: 'Bearer retired-token' } });
  assert.equal(retiredAgent.status, 410);
  assert.match((await retiredAgent.json()).error, /飞书甘特图同步/);
  assert.equal((await request('/api/integrations/feishu/config', 'editor')).status, 410);
  assert.equal((await request('/api/integrations/feishu-gantt/status', 'editor')).status, 200);
  assert.equal((await fetch(base + '/api/calendar.ics')).status, 401);
  assert.equal((await fetch(base + '/api/calendar/events')).status, 401);
  assert.equal((await fetch(base + '/api/data')).status, 401);
  assert.equal((await fetch(base + '/api/data', { method: 'POST' })).status, 401);
  const topic = { id:'public-auth-check', title:'登录后创建', productionSteps:[] };
  const editPath = '/api/topic/' + topic.id;
  assert.equal((await fetch(base + editPath, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(topic) })).status, 401);
  assert.equal((await request(editPath, 'editor', 'POST', topic)).status, 200);
  assert((await (await fetch(base + '/api/view/data')).json()).topics.some(item => item.id === topic.id));

  await stopServer();
  await startServer({ editorPassword: '', viewerPassword: '', publicView: '' });
  assert.equal((await fetch(base + '/')).status, 200);
  assert.equal((await fetch(base + '/view')).status, 200);
  assert.equal((await fetch(base + path)).status, 200);
  assert.equal((await fetch(base + '/admin')).status, 503);
  assert.equal((await fetch(base + '/api/calendar/events')).status, 503);
  assert.equal((await request(editPath, 'editor', 'POST', topic)).status, 503);
});

test('公开 AI 指南无需运行脚本即可读取，JSON 下载与看板使用相同的字段和顺序', async () => {
  await stopServer();
  await startServer({ editorPassword: 'test-editor-only', viewerPassword: '', publicView: 'true' });
  const fixture = { id: 'ai-guide-sample', title: '公开示例', completed: true, internalSecret: 'SECRET',
    productionSteps: [{ key: 'shoot', name: '拍摄' }, { key: 'publish', name: '发布' }] };
  assert.equal((await request('/api/topic/' + fixture.id, 'editor', 'POST', fixture)).status, 200);
  const page = await fetch(base + '/ai');
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('cache-control'), 'no-store');
  const html = await page.text();
  assert.ok(html.includes(base + '/api/view/data'));
  for (const text of ['请作为我的 Pocket OS 项目排期助手', '另起一行写下要查的问题', '未来两周有哪些项目要发片',
    '哪些项目已经有排期', '这个月有哪些拍摄日期重叠', 'href="/api/view/data?download=1"', 'href="/">返回只读看板']) {
    assert.ok(html.includes(text), text);
  }
  const prompt = html.match(/<pre id="ai-prompt">([\s\S]+?)<\/pre>/)?.[1];
  assert.ok(prompt?.startsWith('请作为我的 Pocket OS 项目排期助手'));
  assert.match(prompt, /pocket_data="\$\(mktemp\)" &amp;&amp;\s+curl --fail --silent --show-error --max-time 120/);
  // A transport interruption must not cost the whole briefing: retry, and verify the file.
  assert.match(prompt, /--retry 3 --retry-delay 2 --retry-all-errors/);
  assert.match(prompt, /命令返回非零退出码就说明这次没有拿到完整文件/);
  assert.ok(prompt.includes(`--output "$pocket_data" '<a id="prompt-source" href="/api/view/data">${base}/api/view/data</a>'`));
  assert.match(prompt, /如果没有终端，用联网或 HTTP 工具对命令里的地址发起 GET/);
  assert.match(prompt, /同时检查 notes 中该日期范围内的日期备注/);
  assert.match(prompt, /传输中断时立刻重取一次再判断/);
  assert.match(html, /id="copy-prompt"[^>]*>复制完整提示词<\/button>[\s\S]+?id="ai-prompt"/);
  assert.match(html, /<\/pre>[\s\S]+?<h2 id="usage-heading">如何使用<\/h2>[\s\S]+?以下为虚构示例[\s\S]+?你的问题[\s\S]+?AI 的回答/);
  assert.doesNotMatch(prompt, /如何回答|我的问题是|如何使用|虚构示例|DEMO-01|\/api\/view\/staff/);
  assert.doesNotMatch(html, /\{\{DATA_URL\}\}|\/api\/agent\/v1|\/api\/export/);
  const forwardedPage = await new Promise((resolve, reject) => {
    require('node:http').get(base + '/ai', { headers: { Host: 'schedule.example:8443', 'X-Forwarded-Proto': 'https' } }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve(body));
      res.on('error', reject);
    }).on('error', reject);
  });
  assert.ok(forwardedPage.includes('https://schedule.example:8443/api/view/data'));
  const api = await fetch(base + '/api/view/data');
  const file = await fetch(base + '/api/view/data?download=1');
  assert.equal(api.headers.get('content-disposition'), null);
  assert.match(file.headers.get('content-disposition'), /attachment; filename="pocket-os-public\.json"/);
  assert.match(file.headers.get('content-type'), /^application\/json/);
  const snapshot = await file.json();
  assert.deepEqual(snapshot.topics, (await api.json()).topics);
  const returned = snapshot.topics.find(topic => topic.id === fixture.id);
  assert.equal(returned.completed, true);
  assert.deepEqual(returned.productionSteps.map(step => step.key), ['shoot', 'publish']);
  assert.ok(Number.isFinite(Date.parse(snapshot.fetchedAt)));
  assert.ok(!JSON.stringify(snapshot).includes('SECRET'));
});

test('项目延期从默认看板和日历消失，旧页保存与恢复都保留原排期', async () => {
  const seed = {
    id: 'defer-sample', title: '延期回归', publishDate: '2030-05-11', scheduleConfirmed: true,
    projectStatus: 'pending', pendingReason: '原有调整', lifecycle: 'production',
    productionSteps: [{ key: 'shoot', name: '拍摄', startDate: '2030-05-02', endDate: '2030-05-03', done: false },
      { key: 'publish', name: '发布', startDate: '2030-05-11', endDate: '2030-05-11' }],
    notes: { '2030-05-02': '原备注' },
    canboxImport: { sourceUrl: 'https://st.example.test', syncNotices: [
      { id: 'source_1', date: '2030-05-02', status: '已确认', laodao: true, label: '不公开的通告详情' },
      { id: 'source_2', date: '2030-05-02', status: '已完成', laodao: true },
      { id: 'source_3', date: '2030-05-03', status: '已确认', laodao: false },
      { id: 'source_4', date: '2030-05-03', status: '取消', laodao: true }
    ] }
  };
  const defer = { at: '2030-05-01T13:00:00.000Z', reason: '私有延期说明' };
  const update = (topic, modern = true) => fetch(base + '/api/topic/' + seed.id, {
    method: 'POST', headers: { ...headers('editor'), ...(modern ? { 'X-Pocket-Project-Deferred': '1' } : {}) },
    body: JSON.stringify(topic)
  });
  const allTopics = async () => (await (await request('/api/data', 'editor')).json()).topics;
  const publicTopics = async (download = '') => (await (await fetch(base + '/api/view/data' + download)).json()).topics;
  const bookingWindow = '?from=2030-05-01&to=2030-05-12';

  let response = await update(seed);
  assert.equal(response.status, 200);
  const original = (await response.json()).topic;
  assert((await publicTopics()).some(t => t.id === seed.id));
  const directory = await (await request('/api/staff', 'editor')).json();
  response = await request('/api/staff/projects/' + seed.id, 'editor', 'PUT', {
    revision: directory.revision, epoch: directory.epoch, date: '2030-05-02',
    assignments: { audio: ['new_schedule_sample'] }, newPeople: [{ id: 'new_schedule_sample', name: '看板收音样例' }]
  });
  assert.equal(response.status, 200);
  const publicStaff = async () => {
    const response = await fetch(base + '/api/view/staff');
    assert.equal(response.status, 200);
    return response.json();
  };
  const staffView = await publicStaff();
  assert.deepEqual(staffView.projects[seed.id], {
    team: [], days: [{ date: '2030-05-02', roles: [{ role: 'audio', label: '声音', people: ['看板收音样例'] }] }]
  });
  assert.deepEqual(staffView.appearanceDates[seed.id], ['2030-05-02']);
  assert.equal(Object.hasOwn(staffView.appearanceDates, 'ai-guide-sample'), false);
  assert.doesNotMatch(JSON.stringify(staffView), /source_[1-4]|不公开的通告详情|st\.example\.test|laodao/);
  assert.equal((await fetch(base + '/api/staff')).status, 401);
  for (const query of ['', '?download=1']) {
    assert.doesNotMatch(JSON.stringify(await publicTopics(query)), /看板收音样例|appearanceDates|不公开的通告详情/);
  }
  let privateTopic = { ...original, projectDeferred: defer };
  response = await update(privateTopic);
  assert.equal(response.status, 200);
  privateTopic = (await response.json()).topic;
  assert.deepEqual(privateTopic.projectDeferred, defer);
  assert.deepEqual(privateTopic.productionSteps, original.productionSteps);
  assert.deepEqual(privateTopic.scheduleHistory, original.scheduleHistory);
  assert.equal(privateTopic.scheduleConfirmed, true);
  assert.equal(privateTopic.projectStatus, 'pending');
  assert.equal(privateTopic.lifecycle, 'production');
  assert.equal(privateTopic.publishDate, original.publishDate);
  assert.equal((await update(original, false)).status, 409);

  // A pre-upgrade editor without the new field can still rename a freshly read project.
  const { projectDeferred: omitted, ...legacyDraft } = privateTopic;
  response = await update({ ...legacyDraft, title: '旧标签页改名' }, false);
  assert.equal(response.status, 200);
  privateTopic = (await response.json()).topic;
  assert.deepEqual(privateTopic.projectDeferred, defer);
  assert.deepEqual((await allTopics()).find(t => t.id === seed.id), privateTopic);
  assert.equal((await update({ ...privateTopic, projectDeferred: { at: '2030-02-31T13:00:00.000Z', reason: '' } })).status, 400);

  for (const query of ['', '?download=1']) assert(!(await publicTopics(query)).some(t => t.id === seed.id));
  const deferredStaff = await publicStaff();
  assert.equal(Object.hasOwn(deferredStaff.projects, seed.id), false);
  assert.equal(Object.hasOwn(deferredStaff.appearanceDates, seed.id), false);
  assert.equal((await fetch(base + '/api/view/calendar.ics' + bookingWindow)).status, 404);
  const adminCalendar = await (await request('/api/calendar/events' + bookingWindow, 'editor')).json();
  assert.equal(adminCalendar.total, 0);
  const { apiKey } = await (await request('/api/settings/apikey', 'editor', 'POST', {})).json();
  const keyRead = url => fetch(base + url, { headers: { ...headers('editor'), 'x-api-key': apiKey } });
  const list = await (await keyRead('/api/public/topics')).json();
  assert(!list.topics.some(t => t.id === seed.id));
  assert.equal((await keyRead('/api/public/topics/' + seed.id)).status, 404);
  assert.deepEqual((await (await keyRead('/api/public/calendar' + bookingWindow)).json()).events, []);

  const backupResponse = await request('/api/export', 'editor');
  assert.equal(backupResponse.status, 200);
  assert.deepEqual((await backupResponse.json()).topics.find(t => t.id === seed.id).projectDeferred, defer);

  delete privateTopic.projectDeferred;
  response = await update(privateTopic);
  assert.equal(response.status, 200);
  const recovered = (await response.json()).topic;
  assert(!Object.hasOwn(recovered, 'projectDeferred'));
  assert.deepEqual(recovered.productionSteps, original.productionSteps);
  assert.deepEqual(recovered.notes, original.notes);
  assert.equal(recovered.publishDate, original.publishDate);
  assert.equal(recovered.scheduleConfirmed, true);
  assert.equal(recovered.projectStatus, 'pending');
  assert.equal((await fetch(base + '/api/view/calendar.ics' + bookingWindow)).status, 200);
  assert((await publicTopics()).some(t => t.id === seed.id));
});
