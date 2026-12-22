// Pure presentation/workflow rules, shared by the editor, viewer and server.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./schedule'));
  else root.PocketWorkflow = factory(root.PocketSchedule);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (S) {
  const lifecycleLabels = { preparation: '筹备', production: '制作中', feedback: '待反馈', completed: '已完成' };
  const DEFAULT_ZONE = 'Asia/Shanghai';
  let clockAnchor = null, monotonicAnchor = 0;
  const monotonic=()=>typeof performance!=='undefined'?performance.now():Date.now();
  const instant=()=>clockAnchor===null?Date.now():clockAnchor+monotonic()-monotonicAnchor;
  function setClock(iso) { const n=Date.parse(iso); if(Number.isFinite(n)){clockAnchor=n;monotonicAnchor=monotonic();} }
  const formatters=new Map();
  function validZone(zone) { try { if(typeof zone!=='string'||!zone)return false;if(!formatters.has(zone))formatters.set(zone,new Intl.DateTimeFormat('en',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}));return true; } catch {return false;} }
  function zone(topic) { return validZone(topic?.timeZone) ? topic.timeZone : DEFAULT_ZONE; }
  function day(topic, at = instant()) {
    const tz=zone(topic);validZone(tz);
    const parts=formatters.get(tz).formatToParts(new Date(at));
    return ['year','month','day'].map(k=>parts.find(p=>p.type===k).value).join('-');
  }
  function mode(topic) { return topic?.progressionMode === 'calendar' ? 'calendar' : 'manual'; }
  const stateLabels={undated:'未设置日期',upcoming:'未开始',active:'进行中',between:'等待下一拍摄段',elapsed:'按计划结束',done:'已确认完成',overdue:'已过结束日',delayed:'延期 · 日期待定',paused:'已暂停',waiting:'等待反馈',skipped:'不适用'};
  const exceptionKinds=['delayed','paused','waiting'];
  function stepState(topic,step,today=day(topic)) {
    if(step.skipped)return 'skipped';
    if(exceptionKinds.includes(step.exception?.kind))return step.exception.kind;
    if(step.done)return 'done';
    const rs=S.ranges(step);if(!rs.length)return 'undated';
    if(rs.at(-1).end<today)return mode(topic)==='calendar'?'elapsed':'overdue';
    if(rs.some(r=>r.start<=today&&r.end>=today))return 'active';
    return rs[0].start>today?'upcoming':'between';
  }
  function settled(topic,step,today) { return ['done','elapsed'].includes(stepState(topic,step,today)); }
  function dateText(step) { const rs=S.ranges(step);return rs.length?(exceptionKinds.includes(step.exception?.kind)?'原计划：':'')+rangeText(rs):'—'; }
  function stats(topic, today=day(topic)) {
    const all = topic.productionSteps || [], steps=all.filter(s=>!s.skipped);
    const states=steps.map(s=>stepState(topic,s,today)), done=states.filter(s=>s==='done').length, planned=states.filter(s=>s==='elapsed').length;
    const hasDates = steps.map(s => S.ranges(s).length > 0);
    const settled = done + planned;
    const percent = steps.length
      ? (settled === steps.length ? 100 : Math.min(99, Math.round(settled / steps.length * 100)))
      : 0;
    return { total: steps.length, done, planned, settled, skipped:all.length-steps.length,
      scheduled: hasDates.filter(Boolean).length,
      unscheduled: states.filter(state => state === 'undated').length,
      percent };
  }
  function progressText(topic, today) {
    const s = stats(topic,today);
    return mode(topic)==='calendar' ? `已结束 ${s.settled}/${s.total} 个节点 · 按计划 ${s.planned} · 人工确认 ${s.done}` : `已完成 ${s.done}/${s.total} 个节点`;
  }
  function lifecycle(topic) {
    return topic.completed ? 'completed' : ['preparation','production','feedback'].includes(topic.lifecycle)
      ? topic.lifecycle : stats(topic).scheduled ? 'production' : 'preparation';
  }
  function projectDeferredValid(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value)
      && typeof value.at === 'string'
      && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value.at)
      && Number.isFinite(Date.parse(value.at)) && new Date(value.at).toISOString() === value.at
      && typeof value.reason === 'string' && value.reason.length <= 500;
  }
  function isProjectDeferred(topic) { return projectDeferredValid(topic?.projectDeferred); }
  // A project bound to Feishu stays inside the workbench until it is explicitly published.
  function privateProject(topic) {
    if (!topic || typeof topic !== 'object') return false;
    if (topic.privateProject === true) return true;
    if (topic.privateProject === false) return false;
    return Object.hasOwn(topic, 'feishuGantt');
  }
  function scheduleStatus(topic) {
    if (isProjectDeferred(topic)) return '延期中';
    if (topic.projectStatus === 'pending') return '调整中';
    const s = stats(topic);
    if (!s.scheduled) return '暂无日期';
    return topic.scheduleConfirmed ? '已确认' : '已有安排';
  }
  function events(topics, from, to, includeCompleted = false, today) {
    const out = [];
    for (const t of topics) {
      if (t.completed && !includeCompleted) continue;
      const currentDay=today||day(t);
      for (const s of t.productionSteps || []) S.ranges(s).forEach((r, rangeIndex) => {
        if (r.end >= from && r.start <= to) out.push({ topicId: t.id, title: t.title, key: s.key, name: s.name,
          start: r.start, end: r.end, rangeIndex, done: !!s.done, color: s.color,
          status:stepState(t,s,currentDay), statusLabel:stateLabels[stepState(t,s,currentDay)], settled:settled(t,s,currentDay), original:exceptionKinds.includes(s.exception?.kind) });
      });
      for (const [date, note] of Object.entries(t.notes || {})) if (S.validDate(date) && date >= from && date <= to)
        out.push({ topicId: t.id, title: t.title, key: 'note', name: String(note), start: date, end: date, note: true });
    }
    return out.sort((a, b) => a.start.localeCompare(b.start) || String(a.title).localeCompare(String(b.title)));
  }
  function outlook(topic, today=day(topic)) {
    const all = events([topic], '0001-01-01', '9999-12-31',false,today).filter(e => !e.note && !e.settled && !exceptionKinds.includes(e.status));
    const current = all.filter(e => e.start <= today && e.end >= today).sort((a,b) => a.end.localeCompare(b.end));
    const future = all.filter(e => e.start > today);
    // Completion belongs to a node, not an individual shooting segment. An earlier
    // segment is not overdue while that same node still has a current/future segment.
    return { current, next: future.filter(e => e.start === future[0]?.start),
      overdue: all.filter(e => e.end < today && !all.some(other => other.key === e.key && other.end > e.end)) };
  }
  function outlookText(topic, today=day(topic)) {
    if (isProjectDeferred(topic)) return '项目已延期' + (topic.projectDeferred.reason ? '：' + topic.projectDeferred.reason : '');
    if (topic.completed) return '项目已完成';
    const o = outlook(topic, today), parts = [];
    if (o.current.length) parts.push('当前：' + o.current.map(e => `${e.name} · ${e.end} 结束`).join('；'));
    if (o.next.length) parts.push('接下来：' + o.next.map(e => `${e.name} · ${e.start} 开始${e.end !== e.start ? `，${e.end} 结束` : '（当天结束）'}`).join('；'));
    const exceptions=(topic.productionSteps||[]).filter(s=>exceptionKinds.includes(stepState(topic,s,today)));
    if(exceptions.length)parts.unshift(exceptions.map(s=>s.name+' · '+stateLabels[stepState(topic,s,today)]).join('；'));
    if(topic.projectStatus==='pending')parts.unshift('项目调整中'+(topic.pendingReason?'：'+topic.pendingReason:''));
    if(lifecycle(topic)==='feedback')parts.unshift('项目等待反馈');
    if (!parts.length) parts.push('暂无后续日期安排，不代表排期未完成');
    const undated = stats(topic, today).unscheduled;
    if (undated) parts.push(`${undated} 个节点待排`);
    return parts.join('。');
  }
  function attention(topics, today) {
    const active = topics.filter(t => !t.completed && !isProjectDeferred(t));
    const rows = active.map(t => ({ topic:t, ...outlook(t, today) }));
    return { today: rows.flatMap(o => o.current).sort((a,b) => a.end.localeCompare(b.end)),
      upcoming: rows.flatMap(o => o.next).sort((a,b) => a.start.localeCompare(b.start)),
      overdue: rows.flatMap(o => o.overdue).sort((a,b) => a.end.localeCompare(b.end)),
      exceptions: active.flatMap(t=>(t.productionSteps||[]).filter(s=>exceptionKinds.includes(stepState(t,s,today))).map(s=>({id:t.id,title:t.title+' · '+s.name,text:stateLabels[stepState(t,s,today)]+(s.exception?.reason?' · '+s.exception.reason:'')}))),
      unresolved: active.filter(t => t.projectStatus === 'pending' || lifecycle(t) === 'feedback'),
      quiet: rows.filter(o => !o.current.length && !o.next.length && !o.overdue.length && !(o.topic.productionSteps||[]).some(s=>exceptionKinds.includes(stepState(o.topic,s,today))) && o.topic.projectStatus !== 'pending' && lifecycle(o.topic) !== 'feedback').map(o => o.topic) };
  }
  function overviewPanels(topics, today) {
    const visible = topics.filter(t => !isProjectDeferred(t));
    const a = attention(visible, today);
    const completed = visible.filter(t => t.completed);
    const undated = new Map(visible.filter(t => !t.completed).map(t => [t.id, stats(t, today).unscheduled]));
    const eventRow = (e,text) => ({ id:e.topicId, title:`${e.title} · ${e.name}`,
      text: undated.get(e.topicId) ? `${text} · 另有 ${undated.get(e.topicId)} 个节点待排` : text });
    const panels = [
      { title:'当前节点 · 结束时间', empty:'当前没有日期覆盖今天的未完成节点', rows:a.today.map(e => eventRow(e, `${e.end} 结束 · ${e.start} 开始`)) },
      { title:'下一节点 · 开始时间', empty:'暂无后续日期安排，不代表排期未完成', rows:a.upcoming.map(e => eventRow(e, `${e.start} 开始 · ${e.end === e.start ? '当天' : e.end}结束`)) },
      { title:'已过结束日 · 待核对', empty:'没有已过结束日的未完成节点', rows:a.overdue.map(e => eventRow(e, `${e.end} 已过结束日 · 尚未标记完成`)) },
      { title:'异常 · 延期 / 暂停 / 等待', empty:'没有人工标记的异常', rows:[...a.exceptions,...a.unresolved.map(t => ({id:t.id,title:t.title,text:[lifecycle(t)==='feedback'?'待反馈':'',t.projectStatus==='pending'?'调整中':'',t.pendingReason||''].filter(Boolean).join(' · ')}))] }
    ];
    if (a.quiet.length) panels.push({title:'暂无后续安排',rows:a.quiet.map(t => ({
      id:t.id,title:t.title,text:undated.get(t.id) ? `${undated.get(t.id)} 个节点待排` : progressText(t,today)
    }))});
    if (completed.length) {
      const archived = {title:'已完成项目',rows:completed.map(t => ({
        id:t.id,title:t.title,text:t.publishDate ? '发布 ' + t.publishDate : '项目已完成'
      }))};
      if (completed.length === visible.length) return [archived];
      panels.push(archived);
    }
    return panels;
  }
  function snapshot(topic) {
    return (topic.productionSteps || []).map(s => ({
      key: s.key, name: s.name, color: s.color, skipped: !!s.skipped,
      ranges: S.ranges(s.skipped ? { ...s, skipped:false } : s)
    }));
  }
  function diff(before, after) {
    const keys = [...new Set([...before, ...after].map(s => s.key))];
    return keys.flatMap(key => {
      const a = before.find(s => s.key === key), b = after.find(s => s.key === key);
      if (a && b && !!a.skipped === !!b.skipped && JSON.stringify(a.ranges) === JSON.stringify(b.ranges)) return [];
      return [{ key, name: b?.name || a?.name || key, before: a?.ranges || [], after: b?.ranges || [],
        beforeSkipped: !!a?.skipped, afterSkipped: !!b?.skipped,
        added: !a, removed: !b }];
    });
  }
  function confirmedDatesChanged(before, after) {
    const dated = steps => steps.filter(step => !step.skipped && step.ranges.length)
      .map(step => ({ key: step.key, ranges: step.ranges }));
    return diff(dated(before), dated(after)).length > 0;
  }
  function rangeText(ranges) { return ranges.length ? ranges.map(r => r.start === r.end ? r.start : `${r.start} ~ ${r.end}`).join('，') : '未安排'; }
  function plannedRangeText(ranges, skipped) {
    if (!skipped) return rangeText(ranges);
    return ranges.length ? `不适用（保留计划 ${rangeText(ranges)}）` : '不适用';
  }
  function publicTopic(t) {
    // Explicit allowlist: no settings, API keys, source imports, drafts or history.
    const steps = [...(t.productionSteps || [])];
    if (!steps.some(s=>s.key==='publish') && S.validDate(t.publishDate)) steps.push({key:'publish',name:'发布',color:'#B37D56',startDate:t.publishDate,endDate:t.publishDate});
    const publishDate = S.ranges(steps.find(s=>s.key==='publish'))[0]?.start || '';
    return { id: t.id, title: String(t.title || '未命名项目'), category: t.category || '内容',
      platforms: Array.isArray(t.platforms) ? t.platforms.map(String) : [], publishDate,
      projectCode: typeof t.projectCode==='string'?t.projectCode.slice(0,100):'',
      formats: Array.isArray(t.formats)?t.formats.filter(v=>['横屏','竖屏'].includes(v)):[],
      advertising: ['有广告','无广告'].includes(t.advertising)?t.advertising:'',
      cooperationPlatforms: Array.isArray(t.cooperationPlatforms)?t.cooperationPlatforms.filter(v=>typeof v==='string').slice(0,20):[],
      completed: !!t.completed, lifecycle: lifecycle(t), projectStatus: t.projectStatus, progressionMode:mode(t), timeZone:zone(t),
      scheduleConfirmed: !!t.scheduleConfirmed, pendingReason: String(t.pendingReason || ''), updatedAt: t.updatedAt,
      productionSteps: steps.map(s => {
        const ranges = S.ranges(s);
        return { key: s.key, name: String(s.name || s.key),
          skipped:!!s.skipped, ...(exceptionKinds.includes(s.exception?.kind)?{exception:{kind:s.exception.kind,reason:String(s.exception.reason||'')}}:{}),
          color: /^#[0-9a-f]{6}$/i.test(s.color) ? s.color : '#B37D56', done: !!s.done, cleared: !ranges.length,
          startDate: ranges[0]?.start || '', endDate: ranges.at(-1)?.end || '',
          ...(s.key === 'shoot' || (s.key !== 'publish' && Array.isArray(s.segments) && s.segments.length) ? { segments: ranges.map(({ start, end, label }) =>
            ({ start, end, ...(typeof label === 'string' ? { label } : {}) })) } : {}) };
      }),
      notes: Object.fromEntries(Object.entries(t.notes || {}).filter(([d]) => S.validDate(d)).map(([d,n]) => [d,String(n)])),
      preparationTasks: [] };
  }
  const templates = []; // 移除内置模板，只保留用户自定义模板
  function blueprint(id, defaults, customs = []) {
    const custom = customs.find(t => t.id === id), builtin = templates.find(t => t.id === id);
    const defs = custom?.steps || (builtin ? builtin.steps.map(([key,name]) => ({key,name,color: defaults.find(d=>d.key===key)?.color || '#B8D4E3'})) : defaults);
    return { productionSteps: S.blankSteps(defs), tasks: custom?.tasks || builtin?.tasks || [] };
  }
  function copyStructure(topic) {
    return { title: (topic.title || '项目') + ' · 副本', category: topic.category || '内容', platforms: [...(topic.platforms || [])],
      productionSteps: S.blankSteps(topic.productionSteps || []), tasks: (topic.preparationTasks || []).map(p=>p.text) };
  }
  function businessText(t) {
    const formats = Array.isArray(t.formats) ? t.formats : [], partners = Array.isArray(t.cooperationPlatforms) ? t.cooperationPlatforms : [];
    return [t.projectCode,formats.join(' / '),t.advertising,partners.length?'合作：'+partners.join(' / '):''].filter(Boolean).join(' · ');
  }

  // 平台图标映射
  const platformIconMap = {
    '微博': 'weibo',
    '抖音': 'douyin',
    '哔哩哔哩': 'bilibili',
    'B站': 'bilibili',
    'Bilibili': 'bilibili',
    '视频号': 'wechat',
    '微信视频号': 'wechat',
    '小红书': 'xiaohongshu',
    'RedNote': 'xiaohongshu'
  };

  // 获取平台图标 HTML
  const escapeAttribute = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function platformIcons(platforms, size = 16) {
    if (!Array.isArray(platforms) || !platforms.length) return '';
    return platforms.map(p => {
      const iconKey = platformIconMap[p] || platformIconMap[p.replace(/\s/g, '')];
      if (!iconKey) return '';
      return `<img src="/icons/${iconKey}-64.png" alt="${escapeAttribute(p)}" title="${escapeAttribute(p)}" class="platform-icon" style="width:${size}px;height:${size}px;">`;
    }).filter(Boolean).join('');
  }

  // 获取横竖屏图标 HTML
  function formatIcons(formats, size = 16) {
    if (!Array.isArray(formats) || !formats.length) return '';
    return formats.map(f => {
      const rotation = f === '横屏' ? 'transform:rotate(-90deg)' : '';
      return `<img src="/icons/orientation-64.png" alt="${escapeAttribute(f)}" title="${escapeAttribute(f)}" class="format-icon" style="width:${size}px;height:${size}px;${rotation}">`;
    }).join('');
  }

  function publishBadge(date, compact = false) {
    const formatted = S.formatPublishDate(date);
    const variants = (compact ? ' publish-badge--compact' : '') + (formatted ? '' : ' publish-badge--undated');
    const value = formatted
      ? `<time class="publish-badge__date" datetime="${date}">${formatted}</time>`
      : '<span class="publish-badge__pending">待定</span>';
    return `<span class="publish-badge${variants}"><span class="publish-badge__label">发片日期</span>${value}</span>`;
  }

  return { DEFAULT_ZONE, setClock, validZone, zone, day, mode, stateLabels, exceptionKinds, stepState, settled, dateText, stats, progressText, lifecycle, lifecycleLabels, projectDeferredValid, isProjectDeferred, privateProject, scheduleStatus, events, outlook, outlookText, attention, overviewPanels, snapshot, diff, confirmedDatesChanged, rangeText, plannedRangeText, publicTopic, templates, blueprint, copyStructure, businessText, platformIcons, formatIcons, publishBadge };
});
