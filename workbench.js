// Enhancements use the editor's existing mutation/save pipeline, never a second writer.
let workbenchFilter = { query:'', lifecycle:'', completed:false };
let workbenchReturn = { view:'calendar', top:0, left:0 };
let workbenchCompact = false;
try { workbenchFilter = { ...workbenchFilter, ...JSON.parse(localStorage.getItem('pocket-workbench-filter') || '{}') }; workbenchCompact = localStorage.getItem('pocket-workbench-compact') === 'true'; } catch {}
function filteredWorkbenchTopics() {
  const q=workbenchFilter.query.toLowerCase().trim();
  return appState.topics.filter(t=>!PocketWorkflow.isProjectDeferred(t)
    && (!q || [t.title,PocketWorkflow.businessText(t),...(t.productionSteps||[]).map(s=>s.name)].join(' ').toLowerCase().includes(q))
    && (!workbenchFilter.lifecycle || PocketWorkflow.lifecycle(t)===workbenchFilter.lifecycle));
}
function setWorkbenchFilter() {
  workbenchFilter={query:document.getElementById('workbench-search').value,lifecycle:document.getElementById('workbench-phase').value,completed:document.getElementById('workbench-completed').checked};
  try{localStorage.setItem('pocket-workbench-filter',JSON.stringify(workbenchFilter));}catch{}renderAll();
}
function renderWorkflowOverview() {
  const toolbar=document.getElementById('workflow-toolbar');if(!toolbar)return;
  toolbar.hidden=currentView==='edit';
  const box=document.getElementById('workflow-overview');box.hidden=currentView==='edit';
  const items = filteredWorkbenchTopics().filter(t => !t.completed || workbenchFilter.completed || workbenchFilter.lifecycle === 'completed');
  const entries = PocketWorkflow.overviewPanels(items);
  const expanded = new Set([...box.querySelectorAll('[data-overview-more][open]')].map(item => item.dataset.overviewMore));
  const rowHtml = r => `<button onclick="selectTopic('${r.id}')">${escapeHtml(r.title)}<small>${escapeHtml(r.text)}</small></button>`;
  const open=box.querySelector('details')?.open ?? true;
  box.innerHTML = `<details ${open?'open':''}><summary>工作概览 · 按实际日期查看进展</summary>
    <div class="attention-grid">${entries.map(({title,rows,empty},i)=>`<section><h4>${title} · ${rows.length}</h4>
    ${rows.slice(0,5).map(rowHtml).join('')}${rows.length?'':`<p class="workflow-help">${empty}</p>`}
    ${rows.length>5?`<details data-overview-more="${i}" ${expanded.has(String(i))?'open':''}><summary>查看更多（${rows.length-5}）</summary>${rows.slice(5).map(rowHtml).join('')}</details>`:''}
    </section>`).join('')}</div></details>`;
}
function workflowEditorHtml(t) {
  const mode = PocketWorkflow.mode(t);
  const status = PocketWorkflow.scheduleStatus(t);
  return `
  <div class="section-group">
    <div class="section-group-title">项目操作</div>
    <div class="action-group action-group--lifecycle">
      <button class="editor-button primary-action" onclick="${t.completed?'uncompleteProject':'completeProject'}('${t.id}')">${t.completed?'撤回项目完成':'项目完成并归档'}</button>
      <button class="editor-button" onclick="duplicateProject('${t.id}')">复制为新项目</button>
    </div>
  </div>

  <details id="project-management" class="accordion-row" data-remember>
    <summary class="accordion-row__title">
      <span class="accordion-row__label">项目管理</span>
      <span class="accordion-row__meta">${mode==='calendar'?'按日期自动推进':'手动确认完成'} · ${escapeHtml(status)}</span>
    </summary>
    <div class="settings-grid form-grid">
      <div class="settings-cell">
        <label class="settings-cell__label" for="project-lifecycle">项目状态</label>
        <select class="form-control" id="project-lifecycle" onchange="setLifecycle('${t.id}',this.value)">${Object.entries(PocketWorkflow.lifecycleLabels).map(([k,v])=>`<option value="${k}" ${PocketWorkflow.lifecycle(t)===k?'selected':''}>${v}</option>`).join('')}</select>
      </div>
      <div class="settings-cell">
        <span class="settings-cell__label">排期</span>
        <span class="settings-cell__value">${escapeHtml(status)}</span>
        <button class="settings-cell__action" onclick="confirmNewSchedule('${t.id}')" ${t.projectStatus!=='pending'&&(!PocketWorkflow.stats(t).scheduled||t.scheduleConfirmed)?'disabled':''}>${t.projectStatus==='pending'&&!PocketWorkflow.stats(t).scheduled?'结束调整':'确认当前排期'}</button>
      </div>
      <div class="settings-cell">
        <span class="settings-cell__label">推进方式</span>
        <span class="settings-cell__value">${mode==='calendar'?'按日期自动推进':'手动确认完成'}</span>
        <button class="settings-cell__action" onclick="openProgressionSettings('${t.id}')">修改</button>
      </div>
      <div class="settings-cell">
        <span class="settings-cell__label">时区</span>
        <span class="settings-cell__value">${escapeHtml(PocketWorkflow.zone(t))}</span>
        <button class="settings-cell__action" onclick="openProgressionSettings('${t.id}')">修改</button>
      </div>
    </div>
  </details>

  <details id="project-adjustment" class="accordion-row" data-remember>
    <summary class="accordion-row__title">
      <span class="accordion-row__label">项目整体调整</span>
    </summary>
    <div class="editor-form-inline">
      <label class="form-field">调整原因<input class="form-control" id="pending-reason" data-draft aria-label="项目调整原因" value="${escapeHtml(t.pendingReason||'')}"></label>
      <button class="editor-button" onclick="markProjectPending('${t.id}')">标记调整中</button>
    </div>
  </details>

  <div class="section-group">
    <div class="action-group action-group--normal">
      <button class="editor-button" onclick="exportTml('${t.id}')">下载 TML</button>
      <button class="editor-button" onclick="copyTml('${t.id}')">复制 TML</button>
    </div>
    <div class="action-group action-group--danger">
      <button class="editor-button danger-action" onclick="deleteTopic('${t.id}')">删除项目</button>
    </div>
    <p class="workflow-help">节点结束不会自动归档项目；旧项目默认保持手动规则。模式切换会先预览结果。</p>
  </div>`;
}
function workflowHistoryHtml(t) {
  const history=[...(t.scheduleHistory||[])].reverse();
  return `
  <details id="workflow-history" class="accordion-row" data-remember>
    <summary class="accordion-row__title">
      <span class="accordion-row__label">排期变更记录</span>
      <span class="accordion-row__meta">最近 ${history.length} 次已保存变更</span>
    </summary>
    <p class="workflow-help">记录从 v1.9.7 开始积累，刷新后保留。恢复前可选择节点；已有节点的名称、完成状态和其他项目字段不会被回退。</p>
    ${history.map(h=>`<div class="history-entry"><time>${escapeHtml(new Date(h.at).toLocaleString('zh-CN'))}</time>${(h.changes||[]).map(c=>`<p><strong>${escapeHtml(c.name)}</strong>：${c.added?'新增节点 · ':c.removed?'删除节点 · ':''}${escapeHtml(PocketWorkflow.plannedRangeText(c.before,c.beforeSkipped))} → ${escapeHtml(PocketWorkflow.plannedRangeText(c.after,c.afterSkipped))}</p>`).join('')}<button class="editor-button" onclick="previewHistory('${t.id}','${h.id}')">预览恢复修改前</button></div>`).join('')||'<p class="workflow-help">暂无记录；下次保存排期变化后会出现在这里。</p>'}
  </details>

  <details id="save-project-template" class="accordion-row" data-remember>
    <summary class="accordion-row__title">
      <span class="accordion-row__label">保存为项目模板</span>
    </summary>
    <p class="workflow-help">只保留工序结构和准备事项，不包含日期、完成状态、备注或通告绑定。</p>
    <div class="editor-form-inline">
      <label class="form-field">模板名称<input class="form-control" id="template-name" data-draft placeholder="输入模板名称"></label>
      <button class="editor-button" onclick="saveProjectTemplate('${t.id}')">保存模板</button>
    </div>
    <div>${(appState.settings.projectTemplates||[]).map(p=>`<p class="workflow-help">${escapeHtml(p.name)} <button onclick="deleteProjectTemplate('${p.id}')">删除模板</button></p>`).join('')}</div>
  </details>`;
}
function refreshWorkflowStatus(t) {
  const el=document.getElementById('schedule-status');if(el)el.textContent='排期：'+PocketWorkflow.scheduleStatus(t);
  const outlook=document.getElementById('editor-outlook');if(outlook)outlook.textContent=PocketWorkflow.outlookText(t);
  document.querySelectorAll('[data-node-status]').forEach(el=>{const s=t.productionSteps.find(s=>s.key===el.dataset.nodeStatus);if(s){const state=PocketWorkflow.stepState(t,s);el.textContent=PocketWorkflow.stateLabels[state];el.className='node-status status-'+state;}});
  const progress=document.getElementById('edit-progress');if(progress)progress.textContent=PocketWorkflow.progressText(t);
}
function toggleCompact(enabled){workbenchCompact=enabled;try{localStorage.setItem('pocket-workbench-compact',String(enabled));}catch{}document.getElementById('edit-card-content').classList.toggle('workflow-compact',enabled);}
function setLifecycle(id,value){const t=appState.topics.find(t=>t.id===id);if(!t)return;if(value==='completed'){completeProject(id);return;}t.lifecycle=value;t.completed=false;delete t.completedAt;markUpdated(t);saveData();logAction('topic.status',id,{lifecycle:value});renderAll();}
function duplicateProject(id,title='',progressionMode='calendar'){if(!title){openNewProject('',id);return;}const source=appState.topics.find(t=>t.id===id);if(!source)return;const copy=PocketWorkflow.copyStructure(source);const now=nowISO();const t={id:genId(),title,progressionMode,timeZone:PocketWorkflow.DEFAULT_ZONE,category:copy.category,platforms:copy.platforms,productionSteps:copy.productionSteps.map((step,i)=>({...step,orderRole:PocketNodeOrder.role(source.productionSteps[i])})),preparationTasks:copy.tasks.map((text,i)=>({id:'prep_'+Date.now()+'_'+i,text,done:false})),publishDate:'',completed:false,lifecycle:progressionMode==='manual'?'preparation':undefined,projectStatus:'normal',createdAt:now,updatedAt:now};appState.topics.push(t);markDirty(t.id);saveData();selectTopic(t.id);logAction('topic.duplicate',t.id,{sourceId:id});}
function saveProjectTemplate(id){const t=appState.topics.find(t=>t.id===id),name=document.getElementById('template-name').value.trim();if(!t||!name){showToast('请输入模板名称','warn');return;}const list=appState.settings.projectTemplates||=[];if(list.length>=20){showToast('最多保存 20 个自定义模板','warn');return;}list.push({id:'template_'+Date.now(),name,steps:t.productionSteps.map(s=>({key:s.key,name:s.name,color:s.color})),tasks:t.preparationTasks.map(p=>p.text)});markSettingsDirty('projectTemplates');saveData();renderAll();showToast('模板改动已加入保存队列','info');}
function deleteProjectTemplate(id){if(!confirm('删除此模板？已创建的项目不会受到影响。'))return;appState.settings.projectTemplates=(appState.settings.projectTemplates||[]).filter(t=>t.id!==id);markSettingsDirty('projectTemplates');saveData();renderAll();}

let scheduleReview=null;
function openScheduleReview(topic, incoming, options={}) {
  const current = PocketWorkflow.snapshot(topic);
  const rows = Object.entries(incoming).map(([key, item]) => {
    const before = current.find(s => s.key === key);
    if (item === null) {
      const locked = topic.productionSteps.some(s => s.key === key && s.orderRole === 'original');
      return { key, item, current: before, locked };
    }
    const skipped = item.skipped ?? before?.skipped;
    const ranges = options.source === 'history' && item.skipped === undefined && skipped && !item.ranges.length
      ? before.ranges : item.ranges;
    const reference = options.reference || PocketNodeOrder.referenceOrder(topic, key);
    const position = !before && PocketNodeOrder.placement(topic.productionSteps, key, reference);
    return { key, item: { ...item, skipped, ranges }, current: before, reference, position };
  });
  scheduleReview={topicId:topic.id,epoch:topic._syncEpoch,baseline:JSON.stringify(current),rows,options};
  const dialog=workflowDialog('schedule-review');
  const rangeText = step => PocketWorkflow.plannedRangeText(step?.ranges || [], step?.skipped);
  const rowHtml = rows.map(({key, item, current, locked, position}, i) => {
    const checked = !locked && !options.unchecked && !(options.source === 'canbox' && current?.skipped);
    const result = item === null ? (locked?'保留原始节点':'删除该节点') : escapeHtml(rangeText(item));
    return `<label class="review-row"><input type="checkbox" data-review-index="${i}" ${locked?'disabled':''} ${checked?'checked':''}><div><strong>${escapeHtml(item?.name||current?.name||key)}</strong>
      <div class="schedule-review-comparison form-grid"><p>当前：${escapeHtml(rangeText(current))}</p><p>应用后：${result}</p></div></div></label>
      ${position?.ambiguous?`<label class="form-field">插入位置<select class="form-control" data-review-position="${key}">${nodePositionOptions(topic, '', position.beforeKey)}</select></label>`:''}`;
  }).join('');
  dialog.innerHTML=`<h2>${escapeHtml(options.title||'确认排期变化')}</h2><p class="workflow-help">只应用勾选的节点。</p>${rowHtml}${!rows.length?'<p class="workflow-help">没有日期需要应用。</p>':''}<div class="form-actions"><button type="button" class="editor-button" onclick="document.getElementById('schedule-review').close()">取消</button><button type="button" class="editor-button primary-action" onclick="applyScheduleReview()">确认应用所选</button></div>`;
  dialog.showModal();
}
function applyScheduleReview(){
  const review=scheduleReview,topic=appState.topics.find(t=>t.id===review?.topicId);if(!topic)return;
  if(_topicConflicts.has(topic.id)||topic._syncEpoch!==review.epoch||JSON.stringify(PocketWorkflow.snapshot(topic))!==review.baseline){showToast('预览后排期已变化，请关闭后重新预览','warn');return;}
  const selected=[...document.querySelectorAll('[data-review-index]:checked')].map(el=>review.rows[Number(el.dataset.reviewIndex)]);
  if(!selected.length&&!review.options.onApplied){showToast('请至少勾选一个节点','warn');return;}
  const positions = new Map([...document.querySelectorAll('[data-review-position]')].map(input => [input.dataset.reviewPosition, input.value || null]));
  const applied=changeSchedule(topic,()=>selected.forEach(({key,item,reference})=>{
    const idx=topic.productionSteps.findIndex(s=>s.key===key);
    if(item===null){if(idx>=0)topic.productionSteps.splice(idx,1);return;}
    let step=topic.productionSteps[idx];if(!step){step=PocketSchedule.blankSteps([{key,name:item.name,color:item.color||'#B8D4E3'}])[0];PocketNodeOrder.insertStep(topic.productionSteps, step, reference, positions.get(key));}
    PocketSchedule.setPlannedRanges(step,item.ranges,item.skipped);
  }),{source:review.options.source||'history',steps:selected.map(s=>s.key)});
  if(!applied)return;document.getElementById('schedule-review').close();review.options.onApplied?.();scheduleReview=null;
}
function previewHistory(id,historyId){const t=appState.topics.find(t=>t.id===id),h=t?.scheduleHistory?.find(h=>h.id===historyId);if(!h)return;const incoming={};for(const c of h.changes)incoming[c.key]=h.before.find(s=>s.key===c.key)||null;openScheduleReview(t,incoming,{title:'恢复前预览 · '+new Date(h.at).toLocaleString('zh-CN'),source:'history',reference:h.before});}
function previewCanboxBinding(){
  if(canboxSelected.size!==1){showToast('请选择一个通告','warn');return;}
  const p=canboxProjects[[...canboxSelected][0]],t=appState.topics.find(t=>t.id===selectedTopicId);if(!p||!t)return;
  const bound=PocketCanbox.existingBinding(appState.topics,p,t.id);
  if(bound){showToast(`通告已关联到「${bound.title}」`,'warn');return;}
  const ranges=p.segments||detectShootSegments(p.dates),shoot=t.productionSteps.find(s=>s.key==='shoot');
  openScheduleReview(t,{shoot:{name:shoot?.name||'拍摄',ranges,color:'#A5C8E1'}},{title:'绑定通告 · 核对拍摄日期',source:'canbox',unchecked:!!getStepRanges(shoot).length,onApplied:()=>bindCanboxSelected(false)});
}
function initWorkbench(){
  document.getElementById('workbench-search').value=workbenchFilter.query;document.getElementById('workbench-phase').value=workbenchFilter.lifecycle;document.getElementById('workbench-completed').checked=workbenchFilter.completed;
  fetch('/api/access').then(r=>r.json()).then(data=>{
    const note = document.getElementById('viewer-access-note');
    if (data.viewerEnabled) note.textContent = '看板使用独立查看密码，可将 /view 分享给查看者。';
    else if (data.publicView) note.textContent = '看板已开启免密访问。能访问站点的人都可查看排期。';
    else if (data.protected) note.textContent = '看板使用管理密码。需要分享时可设置独立查看密码。';
    else note.textContent = '当前未设置访问密码，适合可信的本地网络。';
  }).catch(()=>{});
}
initWorkbench();
