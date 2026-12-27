'use strict';
(() => {
  const W = PocketWorkflow, S = PocketSchedule, T = PocketTimeline, $ = id => document.getElementById(id);
  const timelineLaneTop = 12;
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  // 搜索命中标出来：把匹配的文字包成 <mark class="hit">，其余照常转义。
  function hl(value){
    const text=String(value ?? '');
    const search=$('search');
    const needle=String((search&&search.value)||'').trim().toLowerCase();
    if(!needle)return esc(text);
    const lower=text.toLowerCase();
    let out='',from=0,at=lower.indexOf(needle);
    while(at!==-1){
      out+=esc(text.slice(from,at))+'<mark class="hit">'+esc(text.slice(at,at+needle.length))+'</mark>';
      from=at+needle.length;at=lower.indexOf(needle,from);
    }
    return out+esc(text.slice(from));
  }
  const today = () => W.day();
  const internal = window.location.pathname === '/admin/timeline' || window.location.pathname === '/admin/timeline/';
  let staffSnapshot, boardStaff, boardAppearanceDates, boardDetailsSignature, staffRequest;
  let staffRefreshQueued = false;
  const viewKeys = ['overview','cards','calendar','panorama'];
  const parameters = new URLSearchParams(window.location.search);
  const requestedView = parameters.get('view');
  const projectScope = parameters.get('project') || '';
  const preferencesKey = internal ? 'pocket-internal-view-prefs' : 'pocket-view-prefs';
  let prefs = {}; try { prefs = JSON.parse(localStorage.getItem(preferencesKey) || '{}'); } catch {}
  const useSavedView = !internal && window.location.pathname !== '/';
  let view = viewKeys.includes(requestedView) ? requestedView
    : useSavedView && viewKeys.includes(prefs.view) ? prefs.view : 'panorama';
  const completedByView = {};
  for (const key of viewKeys) {
    const saved = prefs.completedByView?.[key];
    if (typeof saved === 'boolean') completedByView[key] = saved;
    else if (!prefs.completedByView && prefs.completed === true) completedByView[key] = true;
  }
  let panoramaSort = prefs.panoramaSort === 'desc' ? 'desc' : 'asc';
  let timelineTitleWidth = Number(prefs.timelineTitleWidth) || 180;
  let anchor = today(), topics = [], loaded = false, loading = false, queued = false, lastGood = '', live = false, source, detail = null;
  let situatedProject = false;
  let dayShown = anchor, datesShown = '', topicSnapshot = '';
  let readFailures = 0, readRetry = null;
  const dateText = ranges => W.rangeText(ranges).replaceAll(`${today().slice(0,4)}-`, '');
  const publishDay = topic => S.validDate(topic.publishDate) ? topic.publishDate : '';
  const appearanceLegend = '<p class="timeline-appearance-legend"><span class="timeline-appearance-dot" aria-hidden="true"></span>老刀出镜</p>';
  function appearanceDates(topic) {
    const dates = internal ? topic.appearanceDates
      : boardAppearanceDates && Object.hasOwn(boardAppearanceDates, topic.id) ? boardAppearanceDates[topic.id] : [];
    return Array.isArray(dates) ? dates.filter(S.validDate) : [];
  }
  function comparePublishDay(a, b, direction = 'asc') {
    const dateA = publishDay(a), dateB = publishDay(b);
    if (Boolean(dateA) !== Boolean(dateB)) return dateA ? -1 : 1;
    return (direction === 'desc' ? dateB.localeCompare(dateA) : dateA.localeCompare(dateB))
      || a.title.localeCompare(b.title) || a.id.localeCompare(b.id);
  }
  ['search','phase','category','calendar-mode','zoom'].forEach(id => { if (prefs[id] != null) $(id).value = prefs[id]; });
  if (prefs.timelineRevision !== 198) $('zoom').value = '14';
  refreshCompletedFilter();
  const timelineStates = new Map(), timelineData = new Map();
  function boardViewHref(key, project = '') {
    const query = new URLSearchParams({ view: key });
    if (project) query.set('project', project);
    return (internal ? '/admin/timeline?' : '/view?') + query;
  }
  function refreshCompletedFilter() {
    const completedPhase = $('phase').value === 'completed';
    $('completed').checked = completedPhase || (completedByView[view] ?? (view === 'cards' || Boolean($('search').value.trim())));
    $('completed').disabled = completedPhase;
  }
  function savePrefs() {
    prefs = { view: projectScope ? prefs.view : view, completedByView, timelineRevision:198, panoramaSort, timelineTitleWidth };
    ['search','phase','category','calendar-mode','zoom'].forEach(id => prefs[id] = $(id).value);
    try { localStorage.setItem(preferencesKey, JSON.stringify(prefs)); } catch {}
  }
  function filtered(includeCompleted = $('completed').checked) {
    if (projectScope) return topics.filter(t => t.id === projectScope);
    const query = $('search').value.trim().toLowerCase(), phase = $('phase').value;
    return topics.filter(t => (includeCompleted || phase === 'completed' || !t.completed)
      && (!$('category').value || t.category === $('category').value)
      && (!phase || W.lifecycle(t) === phase)
      && (!query || [t.title,W.businessText(t),...t.productionSteps.map(s => s.name),...Object.values(t.notes || {})].join(' ').toLowerCase().includes(query)))
      .sort((a,b) => comparePublishDay(a,b));
  }
  function panoramaOrder(items) {
    return panoramaSort === 'desc' ? [...items].sort((a,b) => comparePublishDay(a,b,'desc')) : items;
  }
  function badges(t) { return `<span class="badge">${esc(W.lifecycleLabels[W.lifecycle(t)])}</span><span class="badge">排期 · ${esc(W.scheduleStatus(t))}</span>`; }
  function nodes(t, limit = Infinity) {
    return t.productionSteps.slice(0,limit).map(s => `<div class="node"><span>${hl(s.name)}<small class="viewer-node-state">${esc(W.stateLabels[W.stepState(t,s)])}</small></span><time>${esc(W.dateText(s))}</time></div>`).join('');
  }
  function cards(items) {
    return `<div class="cards">${items.map(t => {
      const st = W.stats(t);
      const platformsHtml = t.platforms.map(platform =>
        W.platformIcons([platform], 20) || `<small class="muted">${esc(platform)}</small>`
      ).join('');
      const formatIconsHtml = W.formatIcons(t.formats, 18);
      return `<article class="card"><div class="card-top"><span class="badge">${esc(t.category)}</span><div class="card-platforms">${platformsHtml || '<small class="muted">未设置平台</small>'}${formatIconsHtml}</div></div>
      <h2>${hl(t.title)}</h2>${W.publishBadge(t.publishDate)}<p class="help">${esc(W.businessText(t))}</p><div class="badges">${badges(t)}</div>
      <div class="progress"><span style="width:${st.percent}%"></span></div><small>${esc(W.progressText(t))}</small>
      <div>${nodes(t,6)}</div>${t.productionSteps.length > 6 ? `<span class="extra">另有 ${t.productionSteps.length-6} 个节点</span>` : ''}
      ${staffSummary(t.id, 'card')}
      <button data-topic="${esc(t.id)}">查看项目详情 ↗</button></article>`;
    }).join('')}</div>`;
  }
  function overview(items) {
    return `<div class="overview-grid">${W.overviewPanels(items).map(({title,rows,empty}) => `<section class="panel"><h2>${title}<span>${rows.length}</span></h2>${rows.length ? rows.map(r => `<button class="attention-row" data-topic="${esc(r.id)}">${hl(r.title)}<small>${hl(r.text)}</small></button>`).join('') : `<p class="empty">${empty}</p>`}</section>`).join('')}</div>`;
  }
  function calendarDayButton(day, text, className = '') {
    const label = className ? `查看 ${day} 的安排` : text;
    return `<button class="${className}" data-day="${day}" aria-label="${label}">${text}</button>`;
  }
  function calendarEntries(events, appearing, day) {
    const marked = new Map(appearing.map(t => [t.id, events.find(e => e.topicId === t.id && !e.original &&
      (e.key === 'shoot' || /^fg_(?:scene_|legacy_shoot$)/.test(e.key) || /拍摄|摄制|补拍|内景|外景|棚拍/u.test(e.name)))]));
    return [
      ...events.map(event => ({ ...event, appearance: marked.get(event.topicId) === event })),
      ...appearing.filter(t => !marked.get(t.id)).map(t => ({ topicId: t.id, title: t.title,
        name: '老刀出镜', start: day, end: day, appearance: true, appearanceOnly: true }))
    ];
  }
  function calendarEntry(e, day, mode) {
    const marker = e.appearance ? `<span class="calendar-appearance-marker timeline-appearance-dot" data-appearance-date="${day}" data-appearance-project="${esc(e.topicId)}" role="img" title="老刀出镜" aria-label="老刀出镜"></span>` : '';
    const label = `${e.title} · ${e.name}${e.appearance && !e.appearanceOnly ? ' · 老刀出镜' : ''}`;
    const icon = e.done ? '✓ ' : e.status === 'elapsed' ? '◷ ' : '';
    const dates = e.appearanceOnly ? '' : `${esc(W.rangeText([{ start: e.start, end: e.end }]))}${e.statusLabel ? ' · ' + esc(e.statusLabel) : ''}`;
    const main = mode === 'agenda' ? `${icon}${hl(e.title)}<small>${hl(e.name)}</small>` : `${mode === 'grid' ? icon : ''}${hl(e.title)} · ${hl(e.name)}${mode === 'detail' && dates ? `<small>${dates}</small>` : ''}`;
    const color = /^#[0-9a-f]{6}$/i.test(e.color) ? e.color : '#F2D98B';
    return `<button class="${mode === 'grid' ? 'event' : 'attention-row'}${marker ? ' calendar-event-with-appearance' : ''}" data-topic="${esc(e.topicId)}"${mode === 'grid' ? ` style="--event-bg:${color}44"` : ''} title="${esc(label)}">${marker}${main}</button>`;
  }
  function calendar(items) {
    const week = $('calendar-mode').value === 'week';
    const first = week ? anchor : anchor.slice(0,8)+'01';
    const weekday = (new Date(first+'T00:00:00').getDay()+6)%7;
    const start = S.addDays(first,-weekday), count = week ? 7 : 42, end = S.addDays(start,count-1);
    $('date-label').textContent = week ? `${start} ~ ${end}` : anchor.slice(0,7);
    const events = W.events(items,start,end,true);
    const appearances = new Map();
    for (const topic of items) for (const day of new Set(appearanceDates(topic))) {
      if (day < start || day > end) continue;
      if (!appearances.has(day)) appearances.set(day, []);
      appearances.get(day).push(topic);
    }
    const instructions = '<p class="help calendar-help">点击日期查看当天全部安排，点击节点查看项目。</p>';
    const help = appearances.size ? `<div class="timeline-hints">${instructions}${appearanceLegend}</div>` : instructions;
    if (week && innerWidth <= 640) return `${help}<div class="week-agenda">${Array.from({length:7},(_,i)=>{
      const day=S.addDays(start,i),rows=events.filter(e=>e.start<=day&&e.end>=day);
      // A date note annotates that day; it is never drawn as a production node.
      const nodes=calendarEntries(rows.filter(e=>!e.note), appearances.get(day) || [], day),notes=rows.filter(e=>e.note);
      const dayLabel = `${day} · ${S.weekdayLabel(day)}${day===today()?' · 今天':''}`;
      return `<section class="panel ${day===today()?'agenda-today':''}" data-agenda-date="${day}"><h3>${calendarDayButton(day,dayLabel)}</h3>${nodes.length?nodes.map(e=>calendarEntry(e,day,'agenda')).join(''):'<p class="muted">暂无制作节点</p>'}${notes.map(e=>`<p class="day-note" title="${esc(e.title+' · '+e.name)}">${hl(e.title)} · ${hl(e.name)}</p>`).join('')}</section>`;
    }).join('')}</div>`;
    return `${help}<div class="calendar-scroll"><div class="month-grid">${['一','二','三','四','五','六','日'].map(d => `<div class="weekday">周${d}</div>`).join('')}${Array.from({length:count},(_,i) => {
      const day = S.addDays(start,i), rows = events.filter(e => e.start<=day && e.end>=day);
      // A date note annotates that day; it is never drawn as a production node.
      const nodes = calendarEntries(rows.filter(e => !e.note), appearances.get(day) || [], day), notes = rows.filter(e => e.note);
      let unmarked = Math.max(0, 4 - nodes.filter(e => e.appearance).length);
      const shown = nodes.filter(e => e.appearance || unmarked-- > 0);
      const dayLabel = `${Number(day.slice(-2))}${day===today() ? ' · 今天' : ''}`;
      return `<div class="day ${day.slice(0,7)!==anchor.slice(0,7) ? 'outside' : ''} ${day===today() ? 'today' : ''}">${calendarDayButton(day,dayLabel,'day-number')}${shown.map(e => calendarEntry(e,day,'grid')).join('')}${nodes.length>shown.length ? `<button class="event" data-day="${day}">另有 ${nodes.length-shown.length} 项，展开全部</button>` : ''}${notes.map(e => `<div class="day-note" title="${esc(e.title+' · '+e.name)}">${hl(e.name)}</div>`).join('')}</div>`;
    }).join('')}</div></div>`;
  }
  function timelinePanel(items, key, single = false) {
    const events = W.events(items,'0001-01-01','9999-12-31',true);
    const appearances = single ? [] : items.flatMap(appearanceDates);
    const bounds = T.bounds([...events,...appearances.map(day => ({ start: day, end: day }))]);
    const initialDay = single && bounds ? bounds.first : projectScope ? anchor : today();
    if (!timelineStates.has(key)) timelineStates.set(key,{date:T.add(initialDay,innerWidth<=640?0:-3),fraction:0,top:0});
    timelineData.set(key,{items,events,bounds,single});
    const pages=single ? '<button data-timeline-jump="prev" aria-label="上一屏日期">←</button><button data-timeline-jump="next" aria-label="下一屏日期">→</button>' : '';
    const instructions = `<p class="help">拖动、横向滚动或按 ← → 浏览日期。${single?'<span data-timeline-range></span>':''}</p>`;
    const hints = appearances.length ? `<div class="timeline-hints">${instructions}${appearanceLegend}</div>` : instructions;
    return `<section class="timeline-panel" data-timeline-panel="${esc(key)}"><div class="timeline-tools"><strong>${single?'项目排期日历':'连续时间轴'}</strong>${pages}<button data-timeline-jump="first" ${bounds?'':'disabled'}>首个安排</button><button data-timeline-jump="last" ${bounds?'':'disabled'}>最后安排</button><button data-timeline-jump="today">今天</button><label>跳到日期 <input type="date" aria-label="${single?'项目日历':'全景时间轴'}跳到日期" data-timeline-date></label></div>${hints}<div class="timeline-scroll" tabindex="0" role="region" aria-label="${single?'项目排期日历':'全景时间轴'}" data-timeline-key="${esc(key)}"></div></section>`;
  }
  function panorama(items) {
    return timelinePanel(panoramaOrder(items),'panorama');
  }
  function timelineState(root) { return timelineStates.get(root.dataset.timelineKey); }

  function staffSummary(projectId, placement = 'timeline') {
    const shared = boardStaff && Object.hasOwn(boardStaff, projectId) ? boardStaff[projectId] : null;
    const roster = internal && staffSnapshot
      ? PocketStaffUI.projectStaff(projectId, undefined, undefined, staffSnapshot)
      : shared;
    const rows = PocketStaffDisplay.rows(roster);
    if (!rows.length) return '';
    return `<section class="${placement === 'card' ? 'card-staff' : 'timeline-staff'}" aria-label="工作人员">
      ${rows.map(row => `<div class="staff-display-row" style="--staff-dot:${row.color}">
        <strong>${esc(row.label)}</strong><span class="staff-display-names">${row.people.map(name =>
          `<span class="staff-display-person"><span>${esc(name)}</span></span>`).join('')}</span></div>`).join('')}
    </section>`;
  }

  if (internal) {
    PocketStaffUI.init({ getProject: id => topics.find(topic => topic.id === id) });
    document.title = '内部连续时间轴 · Pocket OS';
    document.querySelector('.brand .badge').textContent = '内部';
    document.querySelector('.viewer-login').textContent = '返回工作台';
  }
  function rememberTimeline(root) {
    const state=timelineState(root), day=root.scrollLeft/state.cell;
    state.date=T.add(state.start,Math.floor(day));state.fraction=day-Math.floor(day);state.top=root.scrollTop;
    const end=T.add(state.date,Math.max(0,Math.ceil((root.clientWidth-state.titleW)/state.cell+state.fraction)-1));
    if (root.dataset.timelineKey==='panorama') $('date-label').textContent=state.date+' ~ '+end;
    else root.closest('.timeline-panel').querySelector('[data-timeline-range]').textContent='当前可见：'+state.date+' ~ '+end;
  }
  function timelineAppearanceMarkers(row, dates, cell) {
    if (!row.appearanceDates?.length) return '';
    return row.appearanceDates.map(day => {
      const index = dates.indexOf(day);
      if (index < 0) return '';
      const label = `${day} · 老刀出镜`;
      return `<span class="timeline-appearance-marker timeline-appearance-dot" style="left:${(index + 0.5) * cell}px" data-appearance-date="${day}" data-appearance-project="${esc(row.id)}" role="img" title="${label}" aria-label="${label}"></span>`;
    }).join('');
  }
  function fitTimelineTitle(block, markerCenters) {
    const title = block.querySelector('.time-title');
    const start = block.offsetLeft;
    const end = start + title.parentElement.offsetWidth;
    const clearance = 8;
    const nearby = markerCenters.filter(center => center + clearance > start && center - clearance < end);
    const width = title.offsetWidth;
    if (!nearby.some(center => center - clearance < start + width)) return;

    // Leave room around dots on the title line. The shooting bar stays anchored to its dates.
    const gaps = [];
    let left = start;
    for (const center of nearby) {
      if (center - clearance > left) gaps.push({ left, width: center - clearance - left });
      left = center + clearance;
    }
    if (left < end) gaps.push({ left, width: end - left });
    const gap = gaps.find(candidate => candidate.width >= width)
      || gaps.reduce((largest, candidate) => !largest || candidate.width > largest.width ? candidate : largest, null);
    if (gap) {
      title.style.marginLeft = (gap.left - start) + 'px';
      title.style.maxWidth = gap.width + 'px';
    }
  }
  function drawTimeline(root) {
    const key=root.dataset.timelineKey, state=timelineState(root), data=timelineData.get(key);
    const mobileTitleWidth = data.single ? 120 : 144;
    const desktopTitleW=Math.max(120,Math.min(360,Math.round(Number(timelineTitleWidth))||180));
    const count=180, titleW=innerWidth<=640?mobileTitleWidth:desktopTitleW, cell=T.cellWidth(root.clientWidth,titleW,data.single?14:Number($('zoom').value)||14);
    const start=T.windowStart(state.date,count), dates=Array.from({length:count},(_,i)=>T.add(start,i));
    Object.assign(state,{start,cell,titleW});
    root.style.setProperty('--timeline-title-width',titleW+'px');
    root.style.setProperty('--timeline-lane-top',timelineLaneTop+'px');
    const rows=data.single ? data.items[0].productionSteps.filter(s=>S.ranges(s).length).map(s=>({title:s.name,subtitle:W.stateLabels[W.stepState(data.items[0],s)],subtitleHtml:'',events:data.events.filter(e=>!e.note&&e.key===s.key)})) : data.items.map(t=>{
      const st = W.stats(t);
      const platformIconsHtml = W.platformIcons(t.platforms, 14);
      const doneText = `${W.mode(t)==='calendar'?'已结束':'已完成'} ${st.settled}/${st.total}`;
      const iconsHtml = platformIconsHtml ? `<span class="timeline-icons">${platformIconsHtml}</span>` : '';
      const progressHtml = `<span class="timeline-progress" title="${esc(W.progressText(t))}">${doneText}</span>`;
      return {id:t.id,title:t.title,publishDate:publishDay(t),staff:staffSummary(t.id),subtitle:'',subtitleHtml:`${iconsHtml}${progressHtml}`,events:data.events.filter(e=>e.topicId===t.id),appearanceDates:appearanceDates(t)};
    });
    if(data.single && data.events.some(e=>e.note))rows.push({title:'日期备注',subtitle:'仅查看',subtitleHtml:'',events:data.events.filter(e=>e.note)});
    if (!rows.length) rows.push({title:'制作节点',subtitle:'暂无日期',subtitleHtml:'',events:[]});
    const viewDay=data.single?W.day(data.items[0]):today(),todayIndex=dates.indexOf(viewDay);
    const sortDirection = panoramaSort==='desc' ? '从最晚到最早' : '从最早到最晚';
    const sortArrow = panoramaSort==='desc' ? '↓' : '↑';
    const columnHeading = data.single ? '节点 / 日期' : `<button type="button" data-publish-sort class="timeline-publish-sort" aria-label="发片日期${sortDirection}排序，点击反转顺序"><strong>项目</strong><span>发片日 ${sortArrow}</span></button>`;
    root.innerHTML=`<div class="timeline" style="width:${titleW+cell*count}px"><div class="timeline-head"><div class="timeline-name ${data.single?'':'timeline-project-head'}" style="width:${titleW}px">${columnHeading}<span class="timeline-width-handle" role="separator" aria-orientation="vertical" aria-label="拖动调整项目列宽" tabindex="-1"></span></div>${dates.map(d=>`<div class="timeline-date ${d===viewDay?'today':''}" style="width:${cell}px"><small>${d.slice(0,4)}</small>${d.slice(5)}<small>${S.weekdayLabel(d)}</small></div>`).join('')}</div>${rows.map(row=>{
      const layout=T.layout(row.events,start,count,cell,Math.max(80,Math.min(220,root.clientWidth-titleW-14)));
      const title = `<span class="timeline-title">${hl(row.title)}</span>`;
      const meta = `<span class="timeline-meta">${row.subtitleHtml || esc(row.subtitle)}</span>`;
      const rowHeading = row.staff
        ? `<div class="timeline-name timeline-project" style="width:${titleW}px"><button type="button" data-topic="${esc(row.id)}" class="timeline-staff-project">${title}</button>${W.publishBadge(row.publishDate, true)}${meta}${row.staff}</div>`
        : row.id
        ? `<button type="button" class="timeline-name timeline-project" style="width:${titleW}px" data-topic="${esc(row.id)}">${title}${W.publishBadge(row.publishDate, true)}${meta}</button>`
        : `<div class="timeline-name" style="width:${titleW}px">${title}${meta}</div>`;
      return `<div class="timeline-row">${rowHeading}<div class="tracks" style="width:${count*cell}px;background-size:${cell}px 100%">${todayIndex<0?'':`<div class="today-line" style="left:${todayIndex*cell}px"></div>`}${layout.blocks.map(e=>e.note?`<button type="button" class="time-item time-note" data-lane="${e.lane}" data-topic="${esc(e.topicId)}" title="${esc(e.title+' · '+e.name)}" style="left:${e.left}px;width:${Math.max(e.width,e.labelWidth)}px"><span class="time-label time-note-label" style="width:${e.labelWidth}px"><span class="time-title">${hl(e.name)}</span></span></button>`:`<button class="time-item" data-lane="${e.lane}" ${data.single?'':`data-topic="${esc(e.topicId)}"`} aria-label="${esc(e.name+' · '+e.start+' ~ '+e.end+' · '+(e.statusLabel||''))}" style="left:${e.left}px;width:${Math.max(e.width,e.labelWidth)}px"><span class="time-label" style="width:${e.labelWidth}px"><span class="time-title">${e.done?'✓ ':e.status==='elapsed'?'◷ ':''}${hl(e.name)}</span>${e.statusLabel?`<small class="viewer-node-state">${esc(e.statusLabel)}</small>`:''}<time>${esc((e.original?'原计划：':'')+W.rangeText([{start:e.start,end:e.end}]))}</time></span><span class="time-bar ${e.settled?'bar-done':''}" style="width:${e.width}px;background:${e.color||'#F2D98B'}">${e.clippedStart?'←':''}${e.clippedEnd?'→':''}</span></button>`).join('')}${layout.blocks.length?'':'<p class="timeline-empty">此时间段暂无安排</p>'}${timelineAppearanceMarkers(row, dates, cell)}</div></div>`;
    }).join('')}</div>`;
    // Only the row with overlapping labels needs additional height.
    root.querySelectorAll('.tracks').forEach(track=>{
      const blocks=[...track.querySelectorAll('.time-item')], heights=[];
      const markerCenters = [...track.querySelectorAll('.timeline-appearance-marker')].map(marker => parseFloat(marker.style.left)).sort((a,b)=>a-b);
      blocks.forEach(b=>{
        const i=Number(b.dataset.lane);
        if (i === 0 && markerCenters.length && !b.classList.contains('time-note')) fitTimelineTitle(b, markerCenters);
        heights[i]=Math.max(heights[i]||0,b.offsetHeight+14);
      });
      const offsets=[];let height=timelineLaneTop;heights.forEach((h,i)=>{offsets[i]=height;height+=h;});
      blocks.forEach(b=>b.style.top=offsets[Number(b.dataset.lane)]+'px');
      track.style.minHeight=Math.max(80,height)+'px';
    });
    root.scrollLeft=(T.number(state.date)-T.number(start)+state.fraction)*cell;root.scrollTop=state.top;
    const widthHandle=root.querySelector?.(('.timeline-width-handle'));
    if(widthHandle)widthHandle.addEventListener('pointerdown',e=>{
      if(e.button!==0||e.pointerType!=='mouse'||innerWidth<=640)return;
      e.preventDefault();e.stopPropagation();
      const startX=e.clientX,startW=state.titleW;
      try{widthHandle.setPointerCapture(e.pointerId);}catch{}
      const move=ev=>{
        const next=Math.max(120,Math.min(360,Math.round(startW+ev.clientX-startX)));
        if(next===timelineTitleWidth)return;
        timelineTitleWidth=next;drawTimeline(root);
      };
      const finish=()=>{
        window.removeEventListener('pointermove',move);window.removeEventListener('pointerup',finish);window.removeEventListener('pointercancel',finish);
        root.classList.remove('resizing-width');savePrefs();
      };
      root.classList.add('resizing-width');
      window.addEventListener('pointermove',move);window.addEventListener('pointerup',finish);window.addEventListener('pointercancel',finish);
    });
    rememberTimeline(root);
  }
  function mountTimelines(scope) {
    scope.querySelectorAll('[data-timeline-key]').forEach(root=>{
      drawTimeline(root);
      const drag=T.gesture();let pointer=null,suppressClick=false,frame=null;
      let samples=[],glideFrame=0;
      const prefersStill=()=>typeof matchMedia==='function'&&matchMedia('(prefers-reduced-motion: reduce)').matches;
      const stopGlide=()=>{if(glideFrame){cancelAnimationFrame(glideFrame);glideFrame=0;}};
      // 松手后按最后一段拖拽速度滑行一小段，再逐渐停下。
      const glide=(vx,vy)=>{
        stopGlide();
        if(prefersStill()||(Math.abs(vx)<0.05&&Math.abs(vy)<0.05))return;
        let previous=performance.now();
        const step=now=>{
          const elapsed=Math.max(0,Math.min(40,now-previous));previous=now;
          root.scrollLeft+=vx*elapsed;root.scrollTop+=vy*elapsed;
          const decay=Math.pow(0.92,elapsed/16.7);
          vx*=decay;vy*=decay;
          if(Math.abs(vx)<0.02&&Math.abs(vy)<0.02){glideFrame=0;return;}
          glideFrame=requestAnimationFrame(step);
        };
        glideFrame=requestAnimationFrame(step);
      };
      root.addEventListener('wheel',e=>{
        stopGlide();
        if(!(e.ctrlKey||e.metaKey))return;
        e.preventDefault();
        const zoomEl=$('zoom');if(!zoomEl)return;
        const next=zoomEl.value==='42'?'14':'42';
        if(zoomEl.value===next)return;
        zoomEl.value=next;zoomEl.dispatchEvent(new Event('change'));
      },{passive:false});
      root.addEventListener('scroll',()=>{
        rememberTimeline(root);
        if(frame)return;
        frame=requestAnimationFrame(()=>{
          frame=null;if(!root.isConnected)return;
          const state=timelineState(root), max=root.scrollWidth-root.clientWidth;
          if((root.scrollLeft<state.cell*7 && state.start>'0001-01-01') || (root.scrollLeft>max-state.cell*7 && T.add(state.start,179)<'9999-12-31'))drawTimeline(root);
        });
      });
      root.addEventListener('pointerdown',e=>{
        if(e.pointerType!=='mouse'||e.button!==0)return;
        stopGlide();samples=[];
        pointer=e.pointerId;suppressClick=false;drag.start(e.clientX,e.clientY);
      });
      root.addEventListener('pointermove',e=>{
        if(pointer!==e.pointerId)return;
        const delta=drag.move(e.clientX,e.clientY);if(!delta)return;
        root.setPointerCapture(e.pointerId);root.classList.add('panning');suppressClick=true;
        root.scrollLeft+=delta.dx;root.scrollTop+=delta.dy;e.preventDefault();
        samples.push({t:performance.now(),dx:delta.dx,dy:delta.dy});
        if(samples.length>24)samples.shift();
      });
      const end=keepVelocity=>{
        if(pointer===null)return;
        const velocity=keepVelocity?T.releaseVelocity(samples,performance.now()):null;
        drag.end();pointer=null;root.classList.remove('panning');samples=[];
        if(velocity)glide(velocity.x,velocity.y);else stopGlide();
      };
      root.addEventListener('pointerup',()=>end(true));
      root.addEventListener('pointercancel',()=>end(false));
      root.addEventListener('lostpointercapture',()=>end(false));
      root.addEventListener('pointerleave',()=>{if(!root.classList.contains('panning'))end(false);});
      root.addEventListener('click',e=>{if(suppressClick){e.preventDefault();e.stopPropagation();suppressClick=false;}},true);
      root.addEventListener('dragstart',e=>e.preventDefault());
      root.addEventListener('keydown',e=>{
        stopGlide();
        if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
        e.preventDefault();
        if(e.key==='Home'||e.key==='End')jumpTimeline(root,e.key==='Home'?'first':'last');
        else {const state=timelineState(root);state.date=T.add(state.date,(e.key==='ArrowLeft'?-1:1)*(e.shiftKey?14:1));drawTimeline(root);}
        root.focus({preventScroll:true});
      });
    });
  }
  function jumpTimeline(root,target) {
    const data=timelineData.get(root.dataset.timelineKey),state=timelineState(root);
    if (target==='prev'||target==='next') {
      const days=T.pageDays(root.clientWidth,state.titleW,state.cell);
      state.date=T.add(state.date,target==='prev'?-days:days);state.fraction=0;
      drawTimeline(root);return;
    }
    const date=target==='first'?data.bounds?.first:target==='last'?data.bounds?.last:target==='today'?(data.single?W.day(data.items[0]):today()):target;
    if(!S.validDate(date))return;
    state.date=T.add(date,innerWidth<=640?0:-2);state.fraction=0;drawTimeline(root);
  }
  let viewTabIndicator=null;
  function placeViewTabIndicator(){
    const nav=document.querySelector('nav[aria-label="看板视图"]');
    if(!nav||typeof document.createElement!=='function')return;
    const active=nav.querySelector('button[aria-pressed="true"]');
    if(!active)return;
    if(!viewTabIndicator||!viewTabIndicator.isConnected){
      viewTabIndicator=document.createElement('span');
      viewTabIndicator.className='view-tab-indicator';
      viewTabIndicator.setAttribute('aria-hidden','true');
      nav.insertBefore(viewTabIndicator,nav.firstChild);
    }
    viewTabIndicator.style.width=active.offsetWidth+'px';
    viewTabIndicator.style.height=active.offsetHeight+'px';
    viewTabIndicator.style.transform='translate('+active.offsetLeft+'px, '+active.offsetTop+'px)';
  }
  let lastRenderedView;
  function render() {
    const scroll = document.querySelector('#content .calendar-scroll');
    const position = scroll ? [scroll.scrollLeft,scroll.scrollTop] : [0,0];
    const items = filtered();
    const exportCurrent = $('export-current-view');
    exportCurrent.hidden = !items.length || !['calendar','panorama'].includes(view);
    if (view === 'calendar') {
      const mode = $('calendar-mode').value === 'week' ? 'week' : 'month';
      const period = PocketScheduleCalendar.periodBounds(anchor, mode);
      exportCurrent.textContent = mode === 'week' ? '导出当前周历' : '导出当前月历';
      exportCurrent.dataset.scheduleImageLayout = 'calendar-' + mode;
      exportCurrent.dataset.scheduleImageFrom = period.start;
      exportCurrent.dataset.scheduleImageTo = period.end;
    } else if (view === 'panorama') {
      exportCurrent.textContent = '导出连续时间轴';
      exportCurrent.dataset.scheduleImageLayout = 'panorama';
      delete exportCurrent.dataset.scheduleImageFrom;
      delete exportCurrent.dataset.scheduleImageTo;
    }
    document.querySelectorAll('[data-view]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.view===view)));
    placeViewTabIndicator();
    $('date-controls').hidden=!['calendar','panorama'].includes(view) || Boolean(projectScope && !items.length);
    $('calendar-mode').hidden=view!=='calendar'; $('zoom').hidden=view!=='panorama';
    $('project-scope').hidden = !projectScope;
    if (projectScope) {
      $('project-scope-name').textContent = items[0] ? '仅查看：' + items[0].title : loaded ? '该项目当前未在只读看板展示' : '正在读取指定项目…';
      $('clear-project-scope').href = boardViewHref(view);
    }

    // 全屏+全景时间轴模式下隐藏筛选区域
    const isFullscreenPanorama = document.fullscreenElement && view === 'panorama';
    const filtersSection = document.querySelector('.filters');
    const header = document.querySelector('header');
    const nav = document.querySelector('nav');
    if (filtersSection) filtersSection.style.display = isFullscreenPanorama || projectScope ? 'none' : '';
    if (header) header.style.display = isFullscreenPanorama ? 'none' : '';
    if (nav) nav.style.display = isFullscreenPanorama ? 'none' : '';

    const archivedHidden = !projectScope && !$('completed').checked ? filtered(true).length - items.length : 0;
    $('count').textContent = `${items.length} 个项目${archivedHidden ? ` · ${archivedHidden} 个已完成未显示` : ''}`;
    const empty = loaded ? projectScope ? '可点击“显示全部项目”返回只读看板。'
      : archivedHidden ? '没有符合条件的项目。勾选“包含已完成”可查看归档项目。'
      : '没有符合条件的项目。可清除筛选，或在工作台创建项目。' : '尚未获取数据，请检查连接后刷新。';
    const emptyState = items.length ? '' : `<p class="empty">${empty}</p>`;
    const showCalendar = loaded && view === 'calendar' && !projectScope;
    const contentEl=$('content');
    contentEl.innerHTML = emptyState + (items.length || showCalendar ? ({overview,cards,calendar,panorama}[view])(items) : '');
    if(view!==lastRenderedView && lastRenderedView!==undefined){
      contentEl.classList.toggle('view-enter',false);
      void contentEl.offsetWidth;
      contentEl.classList.toggle('view-enter',true);
    }
    lastRenderedView=view;
    const next=document.querySelector('#content .calendar-scroll');if(next){next.scrollLeft=position[0];next.scrollTop=position[1];}
    mountTimelines($('content'));
    if(detail && $('detail').open)renderDetail();
  }
  function renderDetail() {
    const y=$('detail').scrollTop;
    if(detail.type==='topic') {
      const t=topics.find(t=>t.id===detail.id);
      $('detail-content').innerHTML=t ? `<div class="detail-project-heading"><h2>${hl(t.title)}</h2>${W.publishBadge(t.publishDate)}</div><div class="detail-view-links" role="group" aria-label="在看板查看当前项目"><a class="edit-login" href="${esc(boardViewHref('calendar',t.id))}">周 / 月日历</a><a class="edit-login" href="${esc(boardViewHref('panorama',t.id))}">全景时间轴</a><button type="button" data-schedule-image-export data-schedule-image-layout="calendar-month" data-schedule-image-project="${esc(t.id)}" aria-haspopup="dialog" aria-controls="export-image-dialog">导出本项目日历</button></div>${timelinePanel([t],'topic:'+t.id,true)}<article class="detail-project-card"><p class="help">${esc(W.businessText(t))}</p><p class="outlook">${esc(W.outlookText(t))}</p><p>${badges(t)}</p><p class="muted">${esc(t.category)} · ${esc(t.platforms.join(' · '))}</p><p>${esc(W.progressText(t))}</p><p class="help">${W.mode(t)==='calendar'?'按日期自动推进 · 按计划完成不代表人工验收':'手动确认完成'} · ${esc(W.zone(t))}</p>${t.pendingReason?`<p>调整原因：${esc(t.pendingReason)}</p>`:''}
      <section><h3>全部制作节点</h3>${nodes(t)}</section>
      <section><h3>日期备注</h3>${Object.keys(t.notes).length?Object.entries(t.notes).sort().map(([d,n])=>`<p><strong>${esc(d)}</strong><br>${esc(n)}</p>`).join(''):'<p class="muted">暂无备注</p>'}</section><p class="help">最近修改：${t.updatedAt?esc(new Date(t.updatedAt).toLocaleString('zh-CN')):'—'}</p></article>` : '<p class="empty">该项目已从工作台移除。</p>';
    } else {
      const items = filtered();
      const rows=W.events(items,detail.id,detail.id,true);
      const appearances = items.filter(topic => appearanceDates(topic).includes(detail.id));
      const nodeRows = rows.filter(e=>!e.note),noteRows = rows.filter(e=>e.note);
      const eventRows = calendarEntries(nodeRows, appearances, detail.id).map(e=>calendarEntry(e,detail.id,'detail')).join('');
      const noteHtml = noteRows.length?`<section><h3>日期备注</h3>${noteRows.map(e=>`<p class="day-note">${hl(e.title)} · ${hl(e.name)}</p>`).join('')}</section>`:'';
      $('detail-content').innerHTML=`<h2>${detail.id} · 当天安排</h2>${eventRows || noteRows.length ? eventRows + noteHtml : '<p class="empty">当天暂无安排</p>'}`;
    }
    mountTimelines($('detail-content'));
    $('detail').scrollTop=y;
  }
  function status(failed = readFailures > 0) {
    $('connection').textContent=failed ? (lastGood?`连接失败 · 当前为 ${lastGood} 的旧数据`:'连接失败，请刷新或检查访问密码') : `${live?'实时同步':'已读取 · 定时刷新'}${lastGood?' · '+lastGood:''}`;
    $('connection').classList.toggle('stale',failed);
  }

  function refreshDisplayedDay(force = false) {
    const current = today();
    if (current !== dayShown && anchor === dayShown) anchor = current;
    dayShown = current;
    const zones = new Set(topics.map(topic => W.zone(topic)));
    const dates = [current, ...[...zones].sort().map(timeZone => W.day({ timeZone }))].join('/');
    if (force || dates !== datesShown) {
      datesShown = dates;
      render();
    }
  }

  function clearReadRetry() {
    if (readRetry !== null) clearTimeout(readRetry);
    readRetry = null;
  }
  function loadStaff() {
    if (staffRequest) return staffRequest;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    const endpoint = internal ? '/api/staff' : '/api/view/staff';
    staffRequest = fetch(endpoint, { cache: 'no-store', signal: controller.signal })
      .then(response => {
        if (!response.ok) throw new Error('人员名单读取失败，请稍后重试。');
        return response.json();
      }).then(staff => {
        if (internal) {
          const changed = staff.revision !== staffSnapshot?.revision || staff.epoch !== staffSnapshot?.epoch;
          staffSnapshot = staff;
          if (changed) refreshDisplayedDay(true);
        } else {
          const { projects, appearanceDates } = staff;
          const signature = JSON.stringify([projects, appearanceDates]);
          const changed = signature !== boardDetailsSignature;
          boardStaff = projects;
          boardAppearanceDates = appearanceDates;
          boardDetailsSignature = signature;
          if (changed) refreshDisplayedDay(true);
        }
        return staff;
      }).finally(() => {
        clearTimeout(timeout);
        staffRequest = null;
        if (staffRefreshQueued) {
          staffRefreshQueued = false;
          if (!document.hidden) refreshStaff();
        }
      });
    return staffRequest;
  }
  function refreshStaff() {
    if (staffRequest) staffRefreshQueued = true;
    else loadStaff().catch(() => {});
  }
  async function load(force = false) {
    if (document.hidden) return;
    if (force) clearReadRetry();
    if (readRetry !== null) return;
    if(loading){queued=true;return;}loading=true;
    let retryAfter = 0;
    try {
      const res=await fetch(internal ? '/api/admin/timeline-data' : '/api/view/data',{cache:'no-store'});
      if (!res.ok) {
        retryAfter = Number(res.headers.get('Retry-After')) * 1000;
        throw new Error('read failed');
      }
      const data=await res.json(); if(!Array.isArray(data.topics))throw new Error('bad data');
      W.setClock(data.serverTime||data.fetchedAt);
      if (!loaded) anchor = today();
      readFailures = 0;
      lastGood = new Date().toLocaleTimeString('zh-CN');
      $('version').textContent = 'v' + data.version;
      const snapshot = JSON.stringify(data.topics);
      const changed = topicSnapshot !== snapshot;
      loaded = true;
      if (changed) {
        topicSnapshot = snapshot;
        topics = data.topics;
        if (projectScope && !situatedProject) {
          const project = topics.find(t => t.id === projectScope);
          if (project) {
            situatedProject = true;
            const planned = W.events([project], '0001-01-01', '9999-12-31', true).filter(e => !e.note);
            const next = planned.find(e => e.end >= anchor);
            anchor = next ? (next.start > anchor ? next.start : anchor) : planned[0]?.start || anchor;
          }
        }
        const category = $('category').value || prefs.category || '';
        $('category').innerHTML = '<option value="">全部分类</option>' + [...new Set(topics.map(t => t.category))].sort()
          .map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
        $('category').value = category;
      }
      status();
      refreshDisplayedDay(changed);
      // A slow roster request must not hold back the schedule or its live updates.
      refreshStaff();
    } catch {
      readFailures++;
      status();
      if (!loaded) refreshDisplayedDay();
      if (!document.hidden) {
        const delay = Math.max(retryAfter || 0, Math.min(30000, 1000 * 2 ** Math.min(readFailures, 5)));
        readRetry = setTimeout(() => { readRetry = null; load(); }, delay);
      }
    } finally {
      loading = false;
      if (queued) { queued = false; load(); }
    }
  }
  document.addEventListener('click',e=>{
    const target=e.target.closest('button');if(!target)return;
    if(target.hasAttribute('data-publish-sort')) {
      panoramaSort = panoramaSort==='asc' ? 'desc' : 'asc';
      timelineStates.get('panorama').top = 0;
      savePrefs();render();$('content').querySelector('[data-publish-sort]')?.focus({preventScroll:true});return;
    }
    if(target.dataset.timelineJump){jumpTimeline(target.closest('.timeline-panel').querySelector('[data-timeline-key]'),target.dataset.timelineJump);return;}
    if(viewKeys.includes(target.dataset.view)){
      view=target.dataset.view;
      window.history.replaceState(null, '', boardViewHref(view,projectScope));
      refreshCompletedFilter();
      savePrefs();render();
    }
    if(target.dataset.topic || target.dataset.day){detail={type:target.dataset.topic?'topic':'day',id:target.dataset.topic||target.dataset.day};if(!$('detail').open)$('detail').showModal();renderDetail();}
  });
  document.addEventListener('change',e=>{if(e.target.matches('[data-timeline-date]'))jumpTimeline(e.target.closest('.timeline-panel').querySelector('[data-timeline-key]'),e.target.value);});
  document.addEventListener('keydown',e=>{
    if(e.defaultPrevented||e.metaKey||e.ctrlKey||e.altKey)return;
    const target=e.target;
    if(target&&typeof target.closest==='function'&&target.closest('input,select,textarea,[contenteditable="true"]'))return;
    if(document.querySelector('dialog[open]'))return;
    if(e.key==='/'){e.preventDefault();const search=$('search');if(search){search.focus();if(typeof search.select==='function')search.select();}return;}
    if(e.key==='t'||e.key==='T'){$('today').click();return;}
    const slot='1234'.indexOf(e.key);
    if(slot>=0){const button=document.querySelector('[data-view="'+viewKeys[slot]+'"]');if(button&&view!==viewKeys[slot])button.click();}
  });
  $('close-detail').onclick=()=>$('detail').close();
  $('detail').addEventListener('close',()=>detail=null);
  ['phase','category','calendar-mode','zoom'].forEach(id=>$(id).addEventListener('change',()=>{if(id==='phase')refreshCompletedFilter();savePrefs();render();}));
  $('search').addEventListener('input', () => { refreshCompletedFilter(); savePrefs(); render(); });
  $('completed').addEventListener('change', () => { completedByView[view] = $('completed').checked; savePrefs(); render(); });
  $('reset').onclick = () => {
    ['search','phase','category'].forEach(id => $(id).value = '');
    delete completedByView[view];
    refreshCompletedFilter(); savePrefs(); render();
  };
  $('refresh').onclick=()=>load(true);
  $('today').onclick=()=>{anchor=today();if(view==='panorama'){const root=$('content').querySelector('[data-timeline-key]');if(root)jumpTimeline(root,'today');return;}render();const agenda=document.querySelector('[data-agenda-date="'+today()+'"]');if(agenda)agenda.scrollIntoView({block:'start',behavior:'smooth'});else{const day=document.querySelector('.day.today');if(day)day.scrollIntoView({block:'nearest',inline:'center',behavior:'smooth'});}};
  function shift(dir){if(view==='panorama'){const root=$('content').querySelector('[data-timeline-key]');if(root)jumpTimeline(root,dir<0?'prev':'next');return;}if(view==='calendar' && $('calendar-mode').value==='month'){const d=new Date(anchor.slice(0,8)+'01T12:00:00');d.setMonth(d.getMonth()+dir);anchor=`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-01`;}else anchor=S.addDays(anchor,dir*7);render();}
  $('prev').onclick=()=>shift(-1);$('next').onclick=()=>shift(1);
  $('fullscreen').onclick=async event=>{const trigger=event.currentTarget;try{if(document.fullscreenElement)await document.exitFullscreen();else await document.documentElement.requestFullscreen();}catch{trigger.textContent='当前浏览器不支持全屏';}};
  if ($('exit-fullscreen')) $('exit-fullscreen').onclick = $('fullscreen').onclick;
  function disconnect() {
    source?.close();
    source = null;
    live = false;
  }
  function connect() {
    disconnect();
    if (typeof EventSource === 'undefined') return;
    const stream = new EventSource(internal ? '/api/events' : '/api/view/events');
    source = stream;
    stream.addEventListener('connected', () => { if (source === stream) { live = true; load(); } });
    for (const event of internal ? ['topic-update', 'topic-delete', 'staff-update', 'full-sync'] : ['changed']) {
      stream.addEventListener(event, () => { if (source === stream) load(); });
    }
    stream.onerror = () => { if (source === stream) { live = false; status(); } };
  }
  let dataTimer, dateTimer;
  function startTimers() {
    dataTimer = setInterval(() => {
      if (document.hidden) return;
      if (!source || source.readyState === EventSource.CLOSED) connect();
      load();
    }, 60000);
    dateTimer = setInterval(() => {
      if (!document.hidden) refreshDisplayedDay();
    }, 15000);
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { disconnect(); clearReadRetry(); return; }
    refreshDisplayedDay();
    load();
    connect();
  });
  window.addEventListener('pagehide', () => {
    clearInterval(dataTimer);
    clearInterval(dateTimer);
    clearReadRetry();
    disconnect();
  });
  window.addEventListener('pageshow', event => {
    if (!event.persisted) return;
    startTimers();
    if (!document.hidden) { refreshDisplayedDay(); load(); connect(); }
  });
  let resizeFrame;window.addEventListener('resize',()=>{cancelAnimationFrame(resizeFrame);resizeFrame=requestAnimationFrame(()=>{document.querySelectorAll('[data-timeline-key]').forEach(root=>{if(root.clientWidth)drawTimeline(root);});placeViewTabIndicator();});});

  PocketCalendarDownload.bind($('sync-dialog'), $('sync-calendar'), internal ? '/api/calendar.ics' : '/api/view/calendar.ics');
  PocketScheduleImageExport.bind({ projects: () => view === 'panorama' ? panoramaOrder(filtered()) : filtered(), projectScoped: () => Boolean(projectScope),
    projectById: id => topics.find(topic => topic.id === id), staff: internal ? async (projects, from, to) => {
      const snapshot = await loadStaff();
      return Object.fromEntries(projects.map(project => [project.id, PocketStaffUI.projectStaff(project.id, from, to, snapshot)]));
    } : null });
  startTimers();
  if (!document.hidden) { load(); connect(); }
})();
