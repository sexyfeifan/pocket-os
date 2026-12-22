// Project-first editing UI; every mutation still uses the existing save queue.
function ganttAppearanceLegend() {
  return '<span class="gantt-appearance-legend"><span class="gantt-appearance-dot" aria-hidden="true"></span>老刀出镜</span>';
}

function workflowDialog(id) {
  let dialog=document.getElementById(id);
  if(!dialog){dialog=document.createElement('dialog');dialog.id=id;dialog.className='workflow-review form-dialog';document.body.appendChild(dialog);}
  return dialog;
}
let newProjectDraft=null, nodeExceptionDraft=null, progressionDraft=null;
function openNewProject(templateId='',sourceId=null) {
  const source=appState.topics.find(t=>t.id===sourceId);
  newProjectDraft={sourceId:source?.id};
  const dialog=workflowDialog('new-project-dialog');
  dialog.innerHTML=`<form onsubmit="event.preventDefault();submitNewProject()">
    <h2>${source?'复制为新项目':'新建项目'}</h2>
    <label class="form-field">项目名称<input class="form-control" id="new-project-name" aria-label="新项目名称" required maxlength="200" placeholder="例如：秋季品牌拍摄" value="${escapeHtml(source?source.title+' · 副本':'')}"></label>
    ${source?'<p class="workflow-help">复制工序结构与准备事项。新项目的日期、完成状态和通告可以稍后填写。</p>':''}
    <details class="new-project-options" ${templateId?'open':''}><summary>模板与推进方式</summary>
      <div class="${source?'':'form-grid'}">
        ${source?'':`<label class="form-field">工序模板<select class="form-control" id="create-template" aria-label="工序模板"><option value="">标准工序</option>${[...PocketWorkflow.templates,...(appState.settings.projectTemplates||[])].map(t=>`<option value="${escapeHtml(t.id)}" ${t.id===templateId?'selected':''}>${escapeHtml(t.name)}</option>`).join('')}</select></label>`}
        <label class="form-field">推进方式<select class="form-control" id="create-progression" aria-label="新项目推进方式"><option value="calendar">按日期自动推进</option><option value="manual">手动确认完成</option></select></label>
      </div>
      <p class="workflow-help">结束日过后显示“按计划结束”。人工确认仍可随时补记。</p>
    </details>
    <div class="form-actions"><button type="button" class="editor-button" onclick="document.getElementById('new-project-dialog').close()">取消</button><button class="editor-button primary-action" type="submit">创建项目</button></div>
  </form>`;
  dialog.showModal();document.getElementById('new-project-name').focus();
}
function submitNewProject() {
  const title=document.getElementById('new-project-name').value.trim();
  if(!title){showToast('请输入项目名称','warn');return;}
  const mode=document.getElementById('create-progression').value==='manual'?'manual':'calendar';
  if(newProjectDraft?.sourceId)duplicateProject(newProjectDraft.sourceId,title,mode);
  else createTopic(document.getElementById('create-template').value,title,mode);
  document.getElementById('new-project-dialog').close();newProjectDraft=null;
}
function statusBadge(t,s) {
  const state=PocketWorkflow.stepState(t,s);
  return `<span class="node-status status-${state}" data-node-status="${escapeHtml(s.key)}">${PocketWorkflow.stateLabels[state]}</span>`;
}
function nodeCompletionIcon(t,s) {
  const state=PocketWorkflow.stepState(t,s);
  return `<span class="node-completion status-${state}" aria-label="${PocketWorkflow.stateLabels[state]}">${state==='done'?'✓':state==='elapsed'?'◷':state==='skipped'?'—':''}</span>`;
}
function nodePositionOptions(topic, movingKey, selectedKey) {
  const others = topic.productionSteps.filter(s => s.key !== movingKey);
  return others.map((s, i) => `<option value="${escapeHtml(s.key)}" ${s.key===selectedKey?'selected':''}>${escapeHtml(i ? '在「'+s.name+'」之前' : '列表首位 · 在「'+s.name+'」之前')}</option>`).join('')
    + `<option value="" ${selectedKey==null?'selected':''}>列表末尾</option>`;
}

function refreshNodePositionLabel(select) {
  const text = select.selectedOptions?.[0]?.textContent;
  if (!text) return;
  const label = document.getElementById(select.getAttribute('aria-describedby'));
  if (!label) return;
  const style = getComputedStyle(select);
  const measure = document.createElement('canvas').getContext('2d');
  measure.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  const available = select.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  label.textContent = measure.measureText(text).width > available ? text : '';
}

function openNodePosition(topic, step, apply, title = '移动节点') {
  const dialog = workflowDialog('node-position-dialog');
  const keys = topic.productionSteps.map(item => item.key);
  const index = keys.indexOf(step.key);
  const selected = index < 0
    ? PocketNodeOrder.placement(topic.productionSteps, step.key, PocketNodeOrder.referenceOrder(topic, step.key)).beforeKey
    : keys[index + 1] || null;

  dialog.innerHTML = `<form><h2>${title} · ${escapeHtml(step.name)}</h2>
    <p class="workflow-help">只调整节点在流程中的位置。</p>
    <label class="form-field">位置<select class="form-control" id="node-position" aria-describedby="node-position-label" onchange="refreshNodePositionLabel(this)">${nodePositionOptions(topic, step.key, selected)}</select></label>
    <p id="node-position-label" class="position-label"></p>
    <div class="form-actions"><button type="button" class="editor-button" onclick="this.closest('dialog').close()">取消</button><button type="submit" class="editor-button primary-action">确认位置</button></div></form>`;
  dialog.querySelector('form').onsubmit = event => {
    event.preventDefault();
    const current = appState.topics.find(item => item.id === topic.id);
    if (!current || !PocketSyncMerge.same(keys, current.productionSteps.map(item => item.key))) {
      dialog.close(); showToast('节点顺序已更新，请重新选择位置。', 'warn'); return;
    }
    const beforeKey = dialog.querySelector('select').value || null;
    dialog.close();
    apply(beforeKey);
    document.getElementById('node-name-' + step.key)?.focus({preventScroll:true});
  };
  dialog.showModal();
  refreshNodePositionLabel(dialog.querySelector('select'));
}

function openMoveNode(id, key) {
  const topic = appState.topics.find(t => t.id === id), step = topic?.productionSteps.find(s => s.key === key);
  if (step && PocketNodeOrder.canMove(step)) openNodePosition(topic, step, beforeKey => moveStepOrder(id, key, beforeKey));
}

function editorStepHtml(t,s) {
  const W=PocketWorkflow,rs=getStepRanges(s),multi=rs.length>1,key=s.key;
  const shootSegments=key==='shoot'||(key!=='publish'&&(Array.isArray(s.segments)||
    (Array.isArray(t.canboxImport?.syncNotices)&&t.canboxImport.syncNotices.some(notice=>notice.stepKey===key))));
  const role=PocketNodeOrder.role(s),movable=PocketNodeOrder.canMove(s);
  const input=(r,i,field)=>{
    const isStart=field==='start';
    const fn=multi?`updateStepSegmentDate('${t.id}','${key}',${i},'${field}',this.value)`:`updateStepDate('${t.id}','${key}','${isStart?'startDate':'endDate'}',this.value)`;
    return `<label class="form-field">${key==='publish'?'日期':isStart?'开始':'结束'}<input class="form-control" id="step-${field}-${key}${i?'-'+i:''}" type="date" aria-label="${escapeHtml(s.name)} ${multi?'第'+(i+1)+'段 ':''}${key==='publish'?'日期':isStart?'开始':'结束'}" data-schedule-date data-step="${key}" data-range="${i}" data-field="${field}" value="${r[field]}" onchange="${fn}"></label>`;
  };
  const dates=(rs.length?rs:[{start:'',end:''}]).map((r,i)=>`<div class="node-date-segment">
    ${multi?'<small>第 '+(i+1)+' 段</small>':''}
    <div class="${key==='publish'?'':'form-grid'}">${input(r,i,'start')}${key==='publish'?'':input(r,i,'end')}</div>
    ${multi?`<button class="editor-button" onclick="deleteShootSegment('${t.id}','${key}',${i})" aria-label="移除${escapeHtml(s.name)}第${i+1}段">移除此段</button>`:''}
  </div>`).join('');
  return `<div id="step-row-${key}" class="wf-row node-editor ${s.skipped?'node-skipped':''}" data-node-key="${key}">
    <div class="node-heading">
      ${movable?`<button type="button" class="node-grip" onpointerdown="startNodeDrag(event,'${t.id}','${key}')" onpointermove="moveNodeDrag(event)" onpointerup="dropNodeDrag(event)" onpointercancel="cancelNodeDrag(event)" onlostpointercapture="cancelNodeDrag(event)" onclick="if(event.detail===0||this.dataset.dragged!=='true')openMoveNode('${t.id}','${key}')" aria-label="移动${escapeHtml(s.name)}" title="拖动调整顺序，点击选择位置">⠿</button>`:''}
      <input id="node-name-${key}" aria-label="${escapeHtml(s.name)} 节点名称" value="${escapeHtml(s.name)}" data-node-name="${key}" data-node-topic="${escapeHtml(t.id)}" data-node-baseline="${escapeHtml(s.name)}" onblur="commitEditorNodeName(this)" onkeydown="if(event.key==='Enter' && !event.isComposing)this.blur()" class="node-name">
      <span id="step-duration-${key}" class="workflow-help">${rs.length?calculateStepDuration(s)+'天':''}</span>${statusBadge(t,s)}
    </div>
    ${s.skipped?'<p class="workflow-help">不计入进度；恢复适用时保留原来的日期。</p>':`<div class="node-date-area">${W.exceptionKinds.includes(s.exception?.kind)?`<p class="node-exception">原计划仅供参考 · ${escapeHtml(s.exception.reason||'未填写原因')}。修改日期不会自动解除异常。</p>`:''}${dates}</div>`}
    <div class="node-actions">${s.skipped?'':`<button class="editor-button primary-action" onclick="toggleStepByKey('${t.id}','${key}')">${s.done?'撤回确认':'确认完成'}</button><button class="editor-button" onclick="openNodeException('${t.id}','${key}')">延期 / 暂停</button>${s.exception?`<button class="editor-button" onclick="resumeNode('${t.id}','${key}')">恢复推进</button>`:''}`}
      <button type="button" id="node-more-${key}" class="editor-button" data-node-actions-toggle aria-label="${escapeHtml(s.name)}的更多操作" aria-expanded="false" aria-controls="node-actions-${key}" onclick="toggleNodeActions(this)">更多</button>
    </div>
    ${s.feishuLocation ? `<p class="workflow-help">飞书场次地点 · ${escapeHtml(s.feishuLocation)}</p>` : ''}
    <div id="node-actions-${key}" class="node-more-actions" hidden>
      ${movable?`<button class="editor-button" onclick="openMoveNode('${t.id}','${key}')">移动到…</button>`:role==='legacy'?`<button class="editor-button" onclick="classifyLegacyStep('${t.id}','${key}')">标记为我添加的节点</button>`:''}
      <button class="editor-button" onclick="setNodeSkipped('${t.id}','${key}')">${s.skipped?'恢复适用':'标为不适用'}</button>
      <button class="editor-button" data-needs-date ${rs.length?'':'disabled'} onclick="delayStep('${t.id}','${key}',-1)">前移一天</button><button class="editor-button" data-needs-date ${rs.length?'':'disabled'} onclick="delayStep('${t.id}','${key}',1)">后移一天</button>
      <button class="editor-button" data-needs-date ${rs.length?'':'disabled'} onclick="clearStep('${t.id}','${key}')">清空日期</button>
      ${s.orderRole==='original'?'':`<button class="editor-button danger-action" onclick="deleteStep('${t.id}','${key}')">删除节点</button>`}
      ${shootSegments?`<label class="form-field">新增拍摄段<input class="form-control" type="date" id="new-segment-${key}" data-draft aria-label="新增拍摄段日期"></label><button class="editor-button" onclick="addShootSegment('${t.id}','${key}')">添加拍摄段</button>`:''}
    </div>
  </div>`;
}

function editorAppearanceDateHtml(topic) {
  const days = globalThis.PocketStaffUI?.appearanceDates?.(topic) ?? PocketSchedule.appearanceDates(topic);
  const ranges = [];
  for (const day of days) {
    const last = ranges.at(-1);
    if (last && PocketSchedule.addDays(last.end, 1) === day) last.end = day;
    else ranges.push({ start: day, end: day });
  }
  const date = day => `<time datetime="${day}">${day}</time>`;
  return ranges.map(({ start, end }) => `<span>${date(start)}${start === end ? '' : ' 至 ' + date(end)}</span>`).join('');
}

function editorWorkflowNodesHtml(topic) {
  const steps = topic.productionSteps;
  const dates = editorAppearanceDateHtml(topic);
  const appearance = `<div class="wf-row node-editor node-appearance" id="editor-appearance-row"${dates ? '' : ' hidden'}>
    <div class="node-heading"><span class="gantt-appearance-dot" aria-hidden="true"></span><strong>老刀出镜</strong></div>
    <div class="node-date-area"><span class="node-appearance-dates" id="editor-appearance-dates">${dates}</span></div>
  </div>`;
  const before = steps.findIndex(step => PocketNodeOrder.milestoneRank(step) > PocketNodeOrder.appearanceMilestoneRank);
  const nodes = steps.map(step => editorStepHtml(topic, step));
  nodes.splice(before < 0 ? nodes.length : before, 0, appearance);
  return nodes.join('');
}

function topicConflictHtml(topic, conflict) {
  const plan = topicMergePlan(topic, conflict);
  if (!plan.reason) {
    return `<div class="node-exception sync-conflict"><p>${plan.conflicts.length ? '两台设备修改了相同的内容，请逐项选择。' : '可以合并当前两份修改。'}</p>
      <button class="editor-button" onclick="openTopicConflictReview('${topic.id}')">对比并合并</button></div>`;
  }
  const message = plan.reason === 'canbox-already-bound' ? '此通告已关联到其他项目。本机草稿可以另存，但副本不会保留通告关联。'
    : ['node-order-refresh','node-order-invalid'].includes(plan.reason) ? '节点结构已更新，本机草稿已保留。可以刷新后核对，或另存本机草稿。'
    : !conflict.serverTopic ? '服务器没有这个项目。本机草稿可另存为新项目。'
    : '两份数据缺少可核对的共同版本。本机草稿可另存为新项目。';
  return `<div class="node-exception sync-conflict"><p>${message}</p><div class="workflow-fields">
    <button class="editor-button" onclick="resolveConflictCopy('${topic.id}')">本机草稿另存为新项目</button>
    <button class="editor-button" onclick="resolveConflictUseServer('${topic.id}')">放弃本机草稿</button></div></div>`;
}

function describeSyncStep(step) {
  if (!step) return '未保留节点';
  let dates;
  try { dates = PocketWorkflow.rangeText(PocketSchedule.ranges({ ...step, skipped: false })); }
  catch { dates = '日期格式需核对'; }
  const exception = step.exception;
  return [
    step.name || step.key, dates,
    step.skipped ? '不适用' : step.done ? '人工确认完成' : '未人工确认',
    exception ? [PocketWorkflow.stateLabels[exception.kind] || exception.kind, exception.reason].filter(Boolean).join(' · ') : '',
    step.color
  ].filter(Boolean).join(' · ');
}

function describeSyncValue(kind, value) {
  if (value === undefined || value === null || value === '') return '未填写';
  if (kind === 'step') return describeSyncStep(value);
  if (kind === 'publish') return describeSyncStep(value.step) + '\n项目发布日期 ' + (value.publishDate || '未填写');
  if (kind === 'schedule') {
    const steps = Array.isArray(value.productionSteps) ? value.productionSteps.map(describeSyncStep) : ['节点格式需核对'];
    return [...steps, '项目发布日期 ' + (value.publishDate || '未填写')].join('\n');
  }
  if (Array.isArray(value)) {
    if (!value.length) return '未填写';
    return value.map(item => typeof item === 'string' ? item : item?.text
      ? (item.done ? '✓ ' : '○ ') + item.text : JSON.stringify(item)).join('\n');
  }
  return typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value);
}

let topicConflictReview = null;
function openTopicConflictReview(id) {
  const topic = appState.topics.find(item => item.id === id), conflict = _topicConflicts.get(id);
  if (!topic || !conflict) return;
  const plan = topicMergePlan(topic, conflict);
  if (plan.reason) { renderAll(); return; }
  topicConflictReview = { id, conflict, local: structuredClone(topic), rows: plan.conflicts };
  const dialog = workflowDialog('topic-conflict-review');
  const nodeNames = new Map([...(conflict.serverTopic?.productionSteps || []), ...topic.productionSteps].map(step => [step.key, step.name]));
  const renderChoice = (index, side, label, kind, value) => `<label class="sync-choice">
    <input type="radio" name="sync-${index}" data-sync-index="${index}" value="${side}" required>
    <span><strong>${label}</strong><span class="sync-value">${escapeHtml(kind === 'order' ? value.map(key => nodeNames.get(key) || key).join('\n') : describeSyncValue(kind, value))}</span></span></label>`;
  dialog.innerHTML = `<form onsubmit="event.preventDefault();applyTopicConflictReview()">
    <h2>对比同步冲突</h2><p class="workflow-help">${escapeHtml(topic.title)} · 独立修改会一起保留。</p>
    ${plan.conflicts.map((row, index) => `<fieldset class="sync-comparison"><legend>${escapeHtml(row.label)}</legend>
      <div class="sync-options">${renderChoice(index, 'local', '本机草稿', row.kind, row.local)}
      ${renderChoice(index, 'server', '服务器版本', row.kind, row.server)}</div></fieldset>`).join('')}
    <div class="form-actions"><button type="button" class="editor-button" onclick="document.getElementById('topic-conflict-review').close()">稍后处理</button>
    <button class="editor-button primary-action" type="submit">应用选择并保存</button></div></form>`;
  if (!dialog.open) dialog.showModal();
}

function applyTopicConflictReview() {
  const review = topicConflictReview, dialog = document.getElementById('topic-conflict-review');
  if (!review) return;
  const topic = appState.topics.find(item => item.id === review.id), conflict = _topicConflicts.get(review.id);
  if (!topic || conflict !== review.conflict || !PocketSyncMerge.same(topic, review.local)) {
    dialog.close();
    topicConflictReview = null;
    showToast('项目在对比期间已更新，请重新打开对比', 'warn');
    return;
  }
  const choices = Object.fromEntries([...dialog.querySelectorAll('[data-sync-index]:checked')].map(input =>
    [review.rows[Number(input.dataset.syncIndex)].id, input.value]));
  const plan = topicMergePlan(topic, conflict, choices);
  if (!plan.topic) { showToast('请为每一项冲突选择要保留的内容', 'warn'); return; }
  applyMergePlan(topic.id, plan, conflict.serverTopic);
  dialog.close();
  topicConflictReview = null;
  renderAll();
}

function editProjectBusinessField(id, key, value) {
  const topic = appState.topics.find(item => item.id === id);
  if (!topic || !['projectCode', 'advertising'].includes(key)) return;
  topic[key] = value.trim();
  markUpdated(topic);
  saveData();
}

function editProjectVisibility(id, value) {
  const topic = appState.topics.find(item => item.id === id);
  if (!topic || !['public', 'private'].includes(value)) return;
  topic.privateProject = value === 'private';
  _visibilityChanged.add(id);
  _visibilityRevision.set(id, (_visibilityRevision.get(id) || 0) + 1);
  markUpdated(topic);
  saveData();
}

function referenceLink(value, label = value) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password) {
      return `<a href="${escapeHtml(url.href)}" target="_blank" rel="noopener">${escapeHtml(label)}</a>`;
    }
  } catch { /* Historical document fields may contain plain text. */ }
  return escapeHtml(value);
}

function projectReferenceHtml(topic) {
  const platforms = Array.isArray(topic.cooperationPlatforms) ? topic.cooperationPlatforms.filter(value => typeof value === 'string') : [];
  const documents = [['大纲文档', topic.outlineDocument], ['脚本文档', topic.scriptDocument]].filter(([, value]) => value);
  const source = topic.feishuBinding?.source;
  const history = [...(topic.integrationHistory || [])].reverse();
  if (!platforms.length && !documents.length && !source && !history.length) return '';
  const sourceNodes = topic.feishuBinding?.nodeStates || [];
  const stateLabel = { not_started: '未开始', doing: '进行中', finished: '已完成', unknown: '未知' };
  const actionLabel = { import: '确认导入', unlink: '解除绑定', undo: '撤回导入' };
  const dateText = value => new Date(value).toLocaleString('zh-CN');
  const historyText = value => {
    if (Array.isArray(value)) {
      if (value[0] && typeof value[0] === 'object') return PocketWorkflow.rangeText(value);
      return value.join(' / ') || '未填写';
    }
    return value == null || value === '' ? '未填写' : String(value);
  };
  return `<details id="project-reference" class="accordion-row project-reference" data-remember>
    <summary class="accordion-row__title"><span class="accordion-row__label">历史资料</span></summary>
    <div class="project-reference-content">
      ${platforms.length || documents.length ? `<dl class="project-reference-data">
        ${platforms.length ? `<dt>原合作渠道</dt><dd>${escapeHtml(platforms.join('、'))}</dd>` : ''}
        ${documents.map(([label, value]) => `<dt>${label}</dt><dd>${referenceLink(value)}</dd>`).join('')}
      </dl>` : ''}
      ${source || history.length ? `<section class="project-feishu-history">
        <h4>旧飞书导入记录</h4>
        ${source ? `<p>飞书 ID ${escapeHtml(source.workItemId)}${source.url ? ` · ${referenceLink(source.url, '打开来源 ↗')}` : ''}</p>
          <p class="workflow-help">上次读取 ${escapeHtml(dateText(source.fetchedAt))}</p>
          ${sourceNodes.length ? `<div class="project-reference-nodes">${sourceNodes.map(node => `<p>${escapeHtml(node.sourceName)} · ${escapeHtml(stateLabel[node.status] || node.status)} · 原计划 ${escapeHtml(PocketWorkflow.rangeText(node.ranges))}</p>`).join('')}</div>` : ''}` : ''}
        ${history.map(item => `<div class="history-entry"><p>${escapeHtml(dateText(item.at))} · ${escapeHtml(actionLabel[item.kind] || item.kind)}</p>
          ${(item.changes || []).map(change => `<p class="workflow-help">${escapeHtml(change.label)}：${escapeHtml(historyText(change.before))} → ${escapeHtml(historyText(change.after))}</p>`).join('')}</div>`).join('')}
      </section>` : ''}
    </div></details>`;
}

function projectEditorHtml(t) {
  const W=PocketWorkflow,cb=t.canboxImport,conflict=_topicConflicts.get(t.id);
  const stSync = typeof PocketStSync === 'object' ? PocketStSync : null;
  const boundStDetails = stSync?.boundDetails(t) || '';
  const platforms = Array.isArray(t.platforms) ? t.platforms.filter(value => typeof value === 'string') : [];
  const platformOptions = [...new Set([...PLATFORMS, ...platforms])];
  const deferred = W.isProjectDeferred(t);
  const visibility = W.privateProject(t) ? 'private' : 'public';
  return `<article id="card-${t.id}" class="project-editor topic-card">
  <div class="editor-top"><span>${deferred?'项目已延期':'编辑项目'}</span><div class="editor-top-actions">
    ${deferred||!t.completed?`<button type="button" class="project-defer-button" onclick="openProjectDeferral('${t.id}')">${deferred?'恢复项目':'延期项目'}</button>`:''}
    <button type="button" data-save-status onclick="flushSave()" aria-live="polite">已保存</button>
    ${deferred?'':`<button type="button" class="editor-button project-calendar-export" data-schedule-image-export data-schedule-image-summary
      data-schedule-image-layout="calendar-month" data-schedule-image-project="${escapeHtml(t.id)}" aria-haspopup="dialog"
      aria-controls="export-image-dialog">导出单项目日历</button>`}
  </div></div>
  ${conflict ? topicConflictHtml(t, conflict) : ''}
  <div class="editor-project-heading">
    <label class="form-field editor-title-field">项目名称<input class="form-control project-title" id="topic-title" aria-label="项目名称" value="${escapeHtml(t.title)}" oninput="commitTitle('${t.id}',this.value)" onblur="if(!this.value.trim())this.value='新选题'"></label>
    <div id="editor-publish-date">${W.publishBadge(t.publishDate)}</div>
    ${stSync && !deferred ? `<div class="action-buttons editor-project-actions">${stSync.button(t)}</div>` : ''}
  </div>
  <div class="editor-outlook" id="editor-outlook">${escapeHtml(W.outlookText(t))}</div>

  <section class="editor-section project-settings" aria-labelledby="project-settings-title">
    <div class="editor-section__header">
      <h3 id="project-settings-title" class="editor-section__title">项目设置</h3>
    </div>
    <div class="editor-section__content">
      <div class="project-settings-fields">
        <label class="editor-field form-field">分类<select class="form-control" aria-label="项目分类" onchange="selectCategory('${t.id}',this.value)">${CATEGORIES.map(c=>`<option ${t.category===c?'selected':''}>${c}</option>`).join('')}</select></label>
        <label class="editor-field form-field">项目号<input id="business-code" class="form-control" data-draft maxlength="100" value="${escapeHtml(t.projectCode || '')}" onchange="editProjectBusinessField('${t.id}','projectCode',this.value)"></label>
        <label class="editor-field form-field">广告项目<select class="form-control" aria-label="广告项目" onchange="editProjectBusinessField('${t.id}','advertising',this.value)">
          ${['', '有广告', '无广告'].map(value => `<option value="${value}" ${(t.advertising || '') === value ? 'selected' : ''}>${value || '未填写'}</option>`).join('')}
        </select></label>
        <label class="editor-field form-field">只读看板<select class="form-control" aria-label="只读看板可见性" onchange="editProjectVisibility('${t.id}',this.value)">
          <option value="public" ${visibility==='public'?'selected':''}>公开显示</option>
          <option value="private" ${visibility==='private'?'selected':''}>仅工作台可见</option>
        </select></label>
      </div>
      <p class="workflow-help">${visibility==='private'
        ? '隐藏后项目只出现在工作台，不进入只读看板、公开日历和 AI 排期数据。'
        : (t.feishuGantt
          ? '公开时飞书场次显示为「拍摄」，拍摄地和飞书人员不会出现在看板。'
          : '公开后项目出现在只读看板、公开日历和 AI 排期数据。')}</p>
      <div class="editor-field-row" role="group" aria-labelledby="publish-platform-label">
        <span class="editor-field-label" id="publish-platform-label">发布平台</span>
        <div class="platform-selector">
          ${platformOptions.map(platform => {
            const icon = W.platformIcons([platform], 16);
            return `<button type="button" data-platform="${escapeHtml(platform)}" onclick="togglePlatform('${t.id}',this.dataset.platform)" aria-pressed="${platforms.includes(platform)}" class="platform-btn">${icon?`<span aria-hidden="true">${icon}</span>`:''}<span>${escapeHtml(platform)}</span></button>`;
          }).join('')}
        </div>
      </div>
      <div class="editor-field-row" role="group" aria-labelledby="project-format-label">
        <span class="editor-field-label" id="project-format-label">横竖屏</span>
        <div class="format-selector">
          ${['横屏', '竖屏'].map(v => {
            const isChecked = (t.formats || []).includes(v);
            return `<label class="format-option"><input type="checkbox" ${isChecked ? 'checked ' : ''}onchange="toggleFormat('${t.id}','${v}',this.checked)"><span aria-hidden="true">${W.formatIcons([v],18)}</span><span>${v}</span></label>`;
          }).join('')}
        </div>
      </div>
    </div>
  </section>

  ${typeof PocketStaffUI==='object'?PocketStaffUI.projectHtml(t):''}
  <section class="editor-calendar-section">
    <div class="editor-section-head"><h3>项目日历</h3>
      <button class="editor-button" onclick="scrollEditorCalendar('first')">首个安排</button><button class="editor-button" onclick="scrollEditorCalendar('today')">今天</button><button class="editor-button" onclick="scrollEditorCalendar('last')">最后安排</button></div>
    <p class="workflow-help">拖动空白处浏览日期，拖动节点色块修改该节点的日期。</p>
    <div id="edit-gantt-wrapper" class="gantt-scroll" tabindex="0" role="region" aria-label="项目排期日历"><div id="edit-gantt-container"></div></div>
    ${ganttAppearanceLegend()}
    <div class="action-buttons calendar-import-actions" role="group" aria-label="导入安排">
      ${!stSync && !deferred
        ? `<button type="button" class="editor-button" onclick="openCanboxLink('${t.id}')">${cb?'更换 / 同步拍摄排期':'从通告绑定拍摄排期'}</button>` : ''}
      <button type="button" class="editor-button" onclick="openTmlModal('${t.id}')">导入 TML</button>
    </div>
  </section>
  <section aria-label="制作流程"><div class="editor-section-head"><h3>制作节点</h3><button id="undo-schedule" onclick="undoSchedule('${t.id}')" ${scheduleHistory.get(t.id)?.length?'':'disabled'} class="editor-button">撤销排期修改</button></div>
  <p id="edit-progress" class="workflow-help">${escapeHtml(W.progressText(t))}</p><p class="workflow-help">${W.mode(t)==='calendar'?'结束日过后自动显示“按计划结束”，不代表人工验收。':'此项目保持手动确认完成。'} · 时区 ${escapeHtml(W.zone(t))}</p>
  <div class="node-list">${editorWorkflowNodesHtml(t)}</div>
  <form onsubmit="event.preventDefault();addCustomStep('${t.id}')" class="editor-add-node">
    <div class="form-grid">
      <label class="form-field">新工序名称<input class="form-control" id="new-step-name" data-draft aria-label="新工序名称" placeholder="例如：审片、调色"></label>
      <label class="form-field">插入位置<select class="form-control" id="new-step-position" data-draft aria-describedby="new-step-position-label" onchange="refreshNodePositionLabel(this)">${nodePositionOptions(t,'',t.productionSteps.find(s=>s.key==='publish')?.key)}</select></label>
    </div>
    <p id="new-step-position-label" class="position-label"></p>
    <div class="form-actions"><button class="editor-button">添加节点</button></div>
  </form></section>
  <details id="project-notes" class="accordion-row" data-remember>
    <summary class="accordion-row__title">
      <span class="accordion-row__label">日期备注</span>
      <span class="accordion-row__meta">${Object.keys(t.notes||{}).length} 条</span>
    </summary>
    <p class="workflow-help">点击项目日历的空日期可添加或修改备注。</p>
    ${Object.entries(t.notes||{}).sort().map(([d,n])=>`<p class="workflow-help">${escapeHtml(d)} · ${escapeHtml(n)}</p>`).join('')}
  </details>

  ${boundStDetails || (cb?`<details id="bound-canbox" class="accordion-row" data-remember>
    <summary class="accordion-row__title">
      <span class="accordion-row__label">拍摄排期关联的通告</span>
    </summary>
    <p class="workflow-help">${escapeHtml(PocketWorkflow.rangeText(cb.shootSegments||cb.segments||detectShootSegments(cb.dates||[])))}</p>
    ${canboxMetadata(cb)}
    <p class="workflow-help">名单以「项目实施人员」里按日期保存的记录为准。</p>
    <div class="workflow-fields">
      <button class="editor-button" onclick="importShootDates('${t.id}')">预览应用拍摄日期</button>
      <button class="editor-button" onclick="unlinkCanbox('${t.id}')">解除绑定</button>
    </div>
  </details>`:'')}

  ${t.tmlNote?`<details id="project-tml" class="accordion-row" data-remember>
    <summary class="accordion-row__title">
      <span class="accordion-row__label">TML 原文</span>
    </summary>
    <pre id="tml-note-display" class="workflow-help">${escapeHtml(t.tmlNote)}</pre>
    <button class="editor-button" onclick="editTmlNote('${t.id}')">编辑原文</button>
  </details>`:''}

  ${workflowEditorHtml(t)}
  ${projectReferenceHtml(t)}
  <div id="history-container">${workflowHistoryHtml(t)}</div>

  <div class="metadata-bar">
    <span>创建 ${shortTime(t.createdAt)}</span>
    <span>修改 ${shortTime(t.updatedAt)}</span>
  </div>
</article>`;
}
function quickStepAction(id,key) {
  const t=appState.topics.find(t=>t.id===id),s=t?.productionSteps.find(s=>s.key===key);
  if(!s)return;
  if(PocketWorkflow.mode(t)==='calendar'||s.exception)selectTopic(id);else toggleStepByKey(id,key);
}
function scrollEditorCalendar(target) {
  const topic=appState.topics.find(t=>t.id===selectedTopicId);if(!topic)return;
  const events=PocketWorkflow.events([topic],'0001-01-01','9999-12-31',true),dates=getGanttDates();
  const date=(target==='first'?events[0]?.start:target==='last'?events.reduce((d,e)=>e.end>d?e.end:d,''):null)||PocketWorkflow.day(topic);
  if(!date)return;
  if(!dates.includes(date)){ganttStartDate=new Date(addDays(date,-10)+'T12:00:00');ganttTotalDays=GANTT_INITIAL_DAYS;refreshScheduleViews();}
  const wrapper=document.getElementById('edit-gantt-wrapper');
  // The editor uses the same fixed day-cell width as its existing drag calculations.
  if(wrapper)wrapper.scrollLeft=Math.max(0,(getGanttDates().indexOf(date)-2)*CELL_W);
}
function onEditorGanttScroll() {
  const wrapper=document.getElementById('edit-gantt-wrapper'),topic=appState.topics.find(t=>t.id===selectedTopicId);
  if(!wrapper||!topic||wrapper.dataset.extending)return;
  let left=wrapper.scrollLeft;
  if(left<150){ganttStartDate.setDate(ganttStartDate.getDate()-30);ganttTotalDays+=30;left+=30*CELL_W;}
  else if(left+wrapper.clientWidth>wrapper.scrollWidth-150)ganttTotalDays+=30;
  else return;
  wrapper.dataset.extending='true';renderGanttTable('edit-gantt-container',getGanttDates(),[topic],false,true);wrapper.scrollLeft=left;
  requestAnimationFrame(()=>delete wrapper.dataset.extending);
}
function mountEditorTimelinePan(wrapper) {
  const gesture = PocketTimeline.gesture();
  let pointer = null, moved = false;
  wrapper.onpointerdown = event => {
    if (event.pointerType !== 'mouse' || event.button !== 0 || event.target.closest('[draggable=true],button,input,.resize-handle')) return;
    pointer = event.pointerId;
    moved = false;
    gesture.start(event.clientX, event.clientY);
  };
  wrapper.onpointermove = event => {
    if (pointer !== event.pointerId) return;
    const delta = gesture.move(event.clientX, event.clientY);
    if (!delta) return;
    if (!moved) wrapper.setPointerCapture(pointer);
    moved = true;
    wrapper.classList.add('is-panning');
    wrapper.scrollLeft += delta.dx;
  };
  const end = () => { pointer = null; gesture.end(); wrapper.classList.remove('is-panning'); };
  wrapper.onpointerup = wrapper.onpointercancel = wrapper.onlostpointercapture = end;
  wrapper.onpointerleave = () => { if (!moved) end(); };
  wrapper.addEventListener('click', event => {
    if (!moved) return;
    moved = false;
    event.stopImmediatePropagation();
    event.preventDefault();
  }, true);
  wrapper.onkeydown = event => {
    if (event.target !== wrapper || !['ArrowLeft','ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    wrapper.scrollLeft += (event.key === 'ArrowLeft' ? -1 : 1) * CELL_W * (event.shiftKey ? 14 : 1);
  };
}
function setNodeSkipped(id,key) {
  const t=appState.topics.find(t=>t.id===id),s=t?.productionSteps.find(item=>item.key===key);if(!s)return;
  changeSchedule(t,()=>{s.skipped=!s.skipped;},{action:'applicability',step:s.name});
}
function openNodeException(id,key,forceDates=false) {
  const t=appState.topics.find(t=>t.id===id),s=t?.productionSteps.find(s=>s.key===key);if(!s||s.skipped)return;
  nodeExceptionDraft={id,key,baseline:JSON.stringify(s)};
  const rs=getStepRanges(s),dialog=workflowDialog('node-exception-dialog');
  dialog.innerHTML=`<form onsubmit="event.preventDefault();applyNodeException()">
    <h2>${escapeHtml(s.name)} · 调整安排</h2>
    <p class="workflow-help">只处理当前节点，其他节点不会自动改期。原计划：${escapeHtml(PocketWorkflow.rangeText(rs))}</p>
    <div class="form-grid">
      <label class="form-field">处理方式<select class="form-control" id="exception-kind" aria-label="处理方式" onchange="renderExceptionDates()"><option value="reschedule">改到具体日期</option><option value="delayed" ${!forceDates?'selected':''}>延期，日期待定</option><option value="paused">暂停</option><option value="waiting">等待反馈</option></select></label>
      <label class="form-field">原因（选填）<input class="form-control" id="exception-reason" aria-label="延期或暂停原因" maxlength="500" value="${escapeHtml(s.exception?.reason||'')}" placeholder="例如：客户反馈未到"></label>
    </div>
    <div id="exception-dates" class="exception-date-groups"${forceDates?'':' hidden'}>
      ${(rs.length?rs:[{start:'',end:''}]).map((r,i)=>`<div class="${s.key==='publish'?'':'form-grid'}">
        <label class="form-field">${s.key==='publish'?'发布日期':`第 ${i+1} 段开始`}<input class="form-control" type="date" aria-label="${s.key==='publish'?'调整发布日期':`调整第${i+1}段开始`}" data-exception-start value="${r.start}"></label>
        ${s.key==='publish'?'':`<label class="form-field">第 ${i+1} 段结束<input class="form-control" type="date" aria-label="调整第${i+1}段结束" data-exception-end value="${r.end}"></label>`}
      </div>`).join('')}
    </div>
    <p class="workflow-help">日期待定、暂停或等待会停止自动推进，原日期保留为参考。具体新日期的最后结束日不能早于今天，保存后恢复推进并撤回此节点的人工完成确认。</p>
    <div class="form-actions"><button type="button" class="editor-button" onclick="document.getElementById('node-exception-dialog').close()">取消</button><button type="submit" class="editor-button primary-action">应用到此节点</button></div>
  </form>`;
  dialog.showModal();renderExceptionDates();
}
function renderExceptionDates(){document.getElementById('exception-dates').hidden=document.getElementById('exception-kind').value!=='reschedule';}
function applyNodeException() {
  const d=nodeExceptionDraft,t=appState.topics.find(t=>t.id===d?.id),s=t?.productionSteps.find(s=>s.key===d?.key);if(!s)return;
  if(JSON.stringify(s)!==d.baseline){showToast('节点已变化，请关闭后重新打开调整窗口','warn');return;}
  const kind=document.getElementById('exception-kind').value,reason=document.getElementById('exception-reason').value.trim();
  const before=JSON.stringify(s);
  if(kind==='reschedule'){
    const starts=[...document.querySelectorAll('[data-exception-start]')],ends=[...document.querySelectorAll('[data-exception-end]')];
    const ranges=starts.map((e,i)=>({start:e.value,end:s.key==='publish'?e.value:ends[i].value}));
    if(!ranges.length||ranges.some(r=>!PocketSchedule.validDate(r.start)||!PocketSchedule.validDate(r.end))||ranges.reduce((d,r)=>r.end>d?r.end:d,'')<PocketWorkflow.day(t)){showToast('请选择有效日期，最后结束日不能早于今天','warn');return;}
    if(!changeSchedule(t,()=>{PocketSchedule.setRanges(s,ranges);s.done=false;delete s.exception;},{action:'reschedule',step:s.name,reason}))return;
  }else{
    if(!PocketWorkflow.exceptionKinds.includes(kind))return;
    if(!changeSchedule(t,()=>{s.exception={kind,reason,at:nowISO()};s.done=false;},{action:kind,step:s.name,reason}))return;
  }
  logAction('step.exception',t.id,{step:s.name,kind,reason,before:JSON.parse(before),after:s});document.getElementById('node-exception-dialog').close();nodeExceptionDraft=null;
}
function resumeNode(id,key) {
  const t=appState.topics.find(t=>t.id===id),s=t?.productionSteps.find(s=>s.key===key);if(!s?.exception)return;
  if(PocketWorkflow.mode(t)==='calendar'&&getStepRanges(s).at(-1)?.end<PocketWorkflow.day(t)){openNodeException(id,key,true);return;}
  changeSchedule(t,()=>delete s.exception,{action:'resume',step:s.name});
}
function openProgressionSettings(id) {
  const t=appState.topics.find(t=>t.id===id);if(!t)return;progressionDraft={id,version:t._version};
  const W=PocketWorkflow,zones=[...new Set([W.zone(t),'Asia/Shanghai','Asia/Tokyo','Europe/London','America/New_York','America/Los_Angeles','UTC'])];
  const dialog=workflowDialog('progression-dialog');
  dialog.innerHTML=`<h2>推进方式与项目时区</h2>
    <div class="form-grid">
      <label class="form-field">推进方式<select class="form-control" id="progression-mode" aria-label="推进方式" onchange="previewProgression()"><option value="manual" ${W.mode(t)==='manual'?'selected':''}>手动确认完成</option><option value="calendar" ${W.mode(t)==='calendar'?'selected':''}>按日期自动推进</option></select></label>
      <label class="form-field">项目时区<select class="form-control" id="progression-zone" aria-label="项目时区" onchange="previewProgression()">${zones.map(z=>`<option ${z===W.zone(t)?'selected':''}>${z}</option>`).join('')}</select></label>
    </div>
    <p id="progression-preview" class="workflow-help"></p>
    <p class="workflow-help">结束日之后才算按计划结束。此设置不改日期、不清除人工确认，也不会自动归档项目。</p>
    <div class="form-actions"><button type="button" class="editor-button" onclick="document.getElementById('progression-dialog').close()">取消</button><button type="button" class="editor-button primary-action" onclick="applyProgression()">确认应用</button></div>`;
  dialog.showModal();previewProgression();
}
function previewProgression() {
  const t=appState.topics.find(t=>t.id===progressionDraft?.id);if(!t)return;
  const copy={...t,progressionMode:document.getElementById('progression-mode').value,timeZone:document.getElementById('progression-zone').value};
  document.getElementById('progression-preview').textContent='切换后：'+PocketWorkflow.progressText(copy)+'。项目今天为 '+PocketWorkflow.day(copy)+'。';
}
function applyProgression() {
  const t=appState.topics.find(t=>t.id===progressionDraft?.id);if(!t)return;
  if(t._version!==progressionDraft.version){showToast('项目已更新，请关闭后重新核对','warn');return;}
  const mode=document.getElementById('progression-mode').value,zone=document.getElementById('progression-zone').value;
  if(!['calendar','manual'].includes(mode)||!PocketWorkflow.validZone(zone))return;
  t.progressionMode=mode;t.timeZone=zone;markUpdated(t);saveData();logAction('topic.progression',t.id,{mode,zone});document.getElementById('progression-dialog').close();renderAll();
}

function canboxMetadata(cb) {
  return [['location','拍摄地'],['director','导演'],['production','制片'],['photographer','摄影'],['audio','声音'],['rd','研发'],['operational','运营'],['business','商务'],['advertiserNo','商单']].filter(([key])=>cb[key]).map(([key,label])=>`<p class="workflow-help">${label}：${escapeHtml(cb[key])}</p>`).join('');
}
