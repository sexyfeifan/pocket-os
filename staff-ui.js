globalThis.PocketStaffUI = (() => {
  'use strict';

  let snapshot;
  let pendingLoad;
  let sessionPassword = () => '';
  let lookupProject = () => undefined;
  let modal;
  let directoryQuery = '';
  let directoryRole = '';
  let working = false;
  let draftId = 0;
  const peopleIndex = new WeakMap();
  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[ch]);
  const pathFor = id => '/api/staff/projects/' + encodeURIComponent(id);
  const currentDay = () => PocketWorkflow.day();
  const assignmentsFor = (data, id) => data?.projects?.[id] || { team: {}, days: {}, bindings: [] };
  const roles = () => snapshot?.roles || [];
  const roleName = role => roles().find(entry => entry.key === role)?.label || role;
  const ids = list => Array.isArray(list) ? list : [];
  const dateWeek = date => date + ' · 周' + '日一二三四五六'[new Date(date + 'T00:00:00Z').getUTCDay()];

  function directoryIndex(data) {
    if (!data) return { byId: new Map(), countByName: new Map() };
    if (peopleIndex.has(data)) return peopleIndex.get(data);
    const byId = new Map(), countByName = new Map();
    for (const person of data.people || []) {
      byId.set(person.id, person);
      countByName.set(person.name, (countByName.get(person.name) || 0) + 1);
    }
    const index = { byId, countByName };
    peopleIndex.set(data, index);
    return index;
  }

  async function request(path, method = 'GET', payload) {
    const options = { method, cache: 'no-store' };
    if (payload !== undefined) {
      options.headers = { 'Content-Type': 'application/json' };
      options.body = JSON.stringify(payload);
    }
    const response = await fetch(path, options);
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(result.error || result.message || '读取或保存工作人员失败，请重试。');
      error.status = response.status;
      throw error;
    }
    return result;
  }

  function accept(data) {
    if (snapshot && snapshot.epoch === data.epoch && data.revision < snapshot.revision) return snapshot;
    const changed = !snapshot || snapshot.epoch !== data.epoch || snapshot.revision !== data.revision;
    snapshot = data;
    if (changed) document.dispatchEvent(new CustomEvent('pocket-staff:changed', { detail: data }));
    return snapshot;
  }

  async function load(force = false) {
    if (!force && snapshot) return snapshot;
    if (!pendingLoad) {
      pendingLoad = request('/api/staff').then(accept).finally(() => { pendingLoad = null; });
    }
    return pendingLoad;
  }

  function projectStaff(id, from = '', to = '', data = snapshot) {
    const project = assignmentsFor(data, id);
    const { byId } = directoryIndex(data);
    const ordered = data?.roles || [];
    const summarize = inputs => ordered.flatMap(({ key, label }) => {
      const members = [...new Set(inputs.flatMap(input => ids(input?.[key])))].map(personId => byId.get(personId)?.name).filter(Boolean);
      return members.length ? [{ role: key, label, people: members }] : [];
    });
    const days = Object.entries(project.days || {}).sort(([a], [b]) => a.localeCompare(b)).flatMap(([date, day]) => {
      if ((from && date < from) || (to && date > to)) return [];
      const rows = summarize([day.manual, ...(day.imports || []).map(item => item.assignments)]);
      return rows.length ? [{ date, roles: rows }] : [];
    });
    return { team: summarize([project.team]), days };
  }

  function staffRows(rows) {
    return '<dl class="staff-summary">' + rows.map(row => '<div><dt>' + esc(row.label) + '</dt><dd>' +
      row.people.map(esc).join('、') + '</dd></div>').join('') + '</dl>';
  }

  function importButton(projectId, { label = '从通告导入人员', date = '', notice = '', source = '', primary = false } = {}) {
    return `<button type="button" class="editor-button${primary ? ' primary-action' : ''}" data-staff="open-import"
      data-project="${esc(projectId)}" data-date="${esc(date)}" data-notice="${esc(notice)}" data-source="${esc(source)}">${esc(label)}</button>`;
  }

  function projectHtml(project) {
    return `<section id="project-staff" class="editor-section staff-project" aria-labelledby="project-staff-heading" tabindex="-1">
      <div class="editor-section__header"><h3 class="editor-section__title" id="project-staff-heading">项目实施人员</h3></div>
      <div class="editor-section__content">
        <div class="staff-actions">
          ${importButton(project.id, { primary: true })}
          <button type="button" class="editor-button" data-staff="edit-team" data-project="${esc(project.id)}">编辑项目班底</button>
          <button type="button" class="editor-button" data-staff="edit-day" data-project="${esc(project.id)}">按日安排</button>
          <button type="button" class="editor-button" data-staff="open-bind" data-project="${esc(project.id)}">关联通告</button>
        </div>
        <p id="project-staff-status" class="staff-result" role="status"></p>
        <div id="project-staff-summary" data-staff-project="${esc(project.id)}"><p class="workflow-help">正在读取项目人员…</p></div>
      </div>
    </section>`;
  }

  function paintProject(id) {
    const target = document.getElementById('project-staff-summary');
    if (target?.dataset.staffProject !== id || !snapshot) return;
    const { team, days } = projectStaff(id);
    const project = assignmentsFor(snapshot, id);
    const bindings = project.bindings || [];
    const teamHtml = team.length ? `<section class="staff-rosters" aria-labelledby="staff-team-heading">
      <h4 id="staff-team-heading">项目班底</h4>${staffRows(team)}</section>` : '';
    const daysHtml = days.length ? `<section class="staff-rosters" aria-labelledby="staff-dates-heading">
      <h4 id="staff-dates-heading">按日人员名单 <small>${days.length} 天</small></h4>
      <div class="staff-day-grid">${days.map(day => `<article class="staff-day" tabindex="-1" data-staff-day="${esc(day.date)}">
        <header class="staff-day-header"><h5><time datetime="${esc(day.date)}">${esc(dateWeek(day.date))}</time></h5>
        <button type="button" class="editor-button" data-staff="edit-day" data-project="${esc(id)}" data-date="${esc(day.date)}">编辑当天</button></header>
        ${staffRows(day.roles)}
      </article>`).join('')}</div>
    </section>` : '';
    const linked = bindings.length ? `<details class="staff-days" data-staff-bindings${target.querySelector('[data-staff-bindings]')?.open || bindings.some(item => !bindingImport(project, item)) ? ' open' : ''}>
      <summary>人员通告来源 · ${bindings.length} 条</summary>
      ${bindings.map(item => {
        const imported = bindingImport(project, item);
        const hasPeople = imported && Object.values(imported.assignments).some(names => names.length);
        const state = hasPeople ? '已导入' : imported ? '已核对 · 无可导入人员' : '仅关联 · 等待导入名单';
        return `<div class="staff-binding"><span><strong>${esc(dateWeek(item.date))} · ${esc(item.label)}</strong><small>${state}</small></span>
          <div class="staff-actions">${importButton(id, { label: imported ? '核对并更新人员' : '导入这份通告的人员',
            date: item.date, notice: item.noticeId, source: item.source })}
          <button type="button" class="editor-button" data-staff="unbind" data-project="${esc(id)}"
            data-source="${esc(item.source)}" data-date="${esc(item.date)}" data-notice="${esc(item.noticeId)}">解除关联</button></div></div>`;
      }).join('')}
    </details>` : '';
    target.innerHTML = (teamHtml || daysHtml ? teamHtml + daysHtml : '<p class="workflow-help staff-empty">还没有保存的项目人员。可以导入通告的当日人员，或手动添加。</p>') + linked;
  }

  function bindingImport(project, { date, noticeId, source }) {
    return project.days[date]?.imports?.find(item => item.noticeId === noticeId && item.source === source);
  }

  function renderProject(id) {
    if (snapshot) paintProject(id);
    load(true).then(() => paintProject(id)).catch(error => {
      const target = document.getElementById('project-staff-summary');
      if (target?.dataset.staffProject === id) target.textContent = error.message;
    });
  }

  function roleOptions(selected, allLabel) {
    const empty = allLabel ? '<option value="">' + esc(allLabel) + '</option>' : '';
    return empty + roles().map(role => `<option value="${esc(role.key)}"${role.key === selected ? ' selected' : ''}>${esc(role.label)}</option>`).join('');
  }

  function peopleSorted(role, pending = []) {
    return [...(snapshot?.people || []), ...pending].sort((a, b) => Number(b.active !== false) - Number(a.active !== false)
      || Number(ids(b.roles).includes(role)) - Number(ids(a.roles).includes(role)) || a.name.localeCompare(b.name, 'zh') || a.id.localeCompare(b.id));
  }

  function personQualifier(person) {
    const usedRoles = ids(person.roles).map(roleName).join(' / ');
    const commonName = directoryIndex(snapshot).countByName.get(person.name) > 1;
    return [usedRoles, commonName ? '编号 ' + person.id.slice(-8) : '', person.active === false ? '已停用' : '',
      person.id.startsWith('new_') ? '待保存' : ''].filter(Boolean).join(' · ');
  }

  function directoryResults() {
    const query = directoryQuery.toLowerCase();
    return peopleSorted(directoryRole).filter(person => (!query || person.name.toLowerCase().includes(query)) &&
      (!directoryRole || ids(person.roles).includes(directoryRole)));
  }

  function paintDirectoryList() {
    const target = document.getElementById('staff-directory-results');
    if (!target || !snapshot) return;
    const rows = directoryResults();
    target.innerHTML = rows.length ? `<ul class="staff-directory-list">${rows.map(person =>
      `<li><span><strong>${esc(person.name)}</strong><small>${esc(personQualifier(person))}</small></span>
      <button type="button" class="editor-button" data-staff="edit-person" data-person="${esc(person.id)}">编辑</button></li>`).join('')}</ul>`
      : '<p class="workflow-help">暂无符合条件的工作人员。</p>';
  }

  async function openDirectory() {
    const target = document.getElementById('staff-directory');
    if (!target) return;
    target.innerHTML = `<section class="staff-directory">
      <header class="staff-directory-heading"><h2>工作人员</h2><button type="button" class="editor-button primary-action" data-staff="add-person">添加工作人员</button></header>
      <div class="form-grid staff-directory-filters">
        <label class="form-field">搜索姓名<input type="search" class="form-control" data-staff-field="directory-query" value="${esc(directoryQuery)}"></label>
        <label class="form-field">按使用岗位筛选<select class="form-control" aria-label="按使用岗位筛选" data-staff-field="directory-role"></select></label>
      </div><div id="staff-directory-results" aria-live="polite">正在读取工作人员…</div>
    </section>`;
    try {
      await load(true);
      target.querySelector('[data-staff-field="directory-role"]').innerHTML = roleOptions(directoryRole, '全部岗位');
      paintDirectoryList();
    } catch (error) {
      target.querySelector('#staff-directory-results').textContent = error.message;
    }
  }

  function writeContext(context) {
    return { revision: context.revision, epoch: context.epoch };
  }

  function assigned(date, projectId) {
    const project = assignmentsFor(snapshot, projectId);
    const selected = date ? project.days?.[date]?.manual : project.team;
    return Object.fromEntries(roles().map(role => [role.key, [...ids(selected?.[role.key])]]));
  }

  function modalRoot() {
    let target = document.getElementById('pocket-staff-dialog');
    if (!target) {
      target = document.createElement('dialog');
      target.id = 'pocket-staff-dialog';
      target.className = 'form-dialog staff-dialog';
      target.setAttribute('aria-labelledby', 'staff-dialog-title');
      document.body.append(target);
    }
    return target;
  }

  function dialogStatus(message) {
    const status = document.getElementById('staff-dialog-status');
    if (status) status.textContent = message;
  }

  function dialogFrame(title, body, action = '') {
    const projectTitle = modal.projectId && lookupProject(modal.projectId)?.title;
    return `<div class="form-heading"><h2 id="staff-dialog-title">${title}</h2>
      <button type="button" class="editor-button form-close" data-staff="close">关闭</button></div>
      ${projectTitle ? `<p class="staff-dialog-project">${esc(projectTitle)}</p>` : ''}
      ${body}<p id="staff-dialog-status" class="workflow-help" role="status"></p>${action}`;
  }

  function openModal(next) {
    modal = { ...next, ...writeContext(snapshot) };
    paintModal();
    const target = modalRoot();
    if (!target.open) target.showModal();
  }

  function paintPerson() {
    const person = modal.person || {};
    return dialogFrame(person.id ? '编辑工作人员' : '添加工作人员', `<form id="staff-person-form">
      <label class="form-field">姓名<input name="name" class="form-control" maxlength="100" required value="${esc(person.name)}"></label>
      <fieldset class="staff-role-options"><legend>使用过的岗位</legend>${roles().map(role =>
        `<label><input type="checkbox" name="roles" value="${esc(role.key)}"${ids(person.roles).includes(role.key) ? ' checked disabled' : ''}> ${esc(role.label)}</label>`).join('')}</fieldset>
      ${person.id ? `<label class="staff-active"><input type="checkbox" name="active"${person.active !== false ? ' checked' : ''}> 在候选中显示</label>` : ''}
      <div class="form-actions"><button class="editor-button primary-action" type="submit">保存人员</button></div>
    </form>`);
  }

  function rosterSelected() {
    return modal.assignments?.[modal.role] || [];
  }

  function rosterDirty() {
    if (modal?.kind !== 'roster') return false;
    return JSON.stringify(modal.assignments) !== modal.savedAssignments;
  }

  function paintRosterChoices() {
    const target = document.getElementById('staff-roster-choices');
    if (!target) return;
    const query = modal.query.toLowerCase();
    const selected = rosterSelected();
    const rows = peopleSorted(modal.role, modal.newPeople).filter(person => (person.active !== false || selected.includes(person.id))
      && (!query || person.name.toLowerCase().includes(query)));
    target.innerHTML = rows.length ? rows.map(person => `<label class="staff-choice">
      <input type="checkbox" value="${esc(person.id)}" data-staff-field="roster-person"${selected.includes(person.id) ? ' checked' : ''}>
      <span>${esc(person.name)}<small>${esc(personQualifier(person))}</small></span>
    </label>`).join('') : '<p class="workflow-help">暂无匹配人名。</p>';
    const selectedSummary = document.getElementById('staff-roster-selected');
    const { byId } = directoryIndex(snapshot);
    const names = selected.map(id => byId.get(id)?.name || modal.newPeople.find(person => person.id === id)?.name).filter(Boolean);
    selectedSummary.textContent = names.length ? '已选 · ' + names.join('、') : '当前岗位未选人员';
    const summary = document.getElementById('staff-roster-summary');
    const filled = roles().filter(role => modal.assignments[role.key]?.length)
      .map(role => role.label + ' ' + modal.assignments[role.key].length + ' 人');
    summary.textContent = filled.length ? filled.join(' · ') : '名单暂无人员';
  }

  function paintRoster() {
    const { date, projectId } = modal;
    const saved = date ? projectStaff(projectId, date, date).days[0]?.roles : [];
    return dialogFrame(date ? '按日安排工作人员' : '编辑项目班底', `
      ${date ? `<label class="form-field">安排日期<input class="form-control" type="date" data-staff-field="roster-date" value="${esc(date)}"></label>` : ''}
      ${saved?.length ? `<details class="staff-saved"><summary>当天已保存的人员</summary>${staffRows(saved)}</details>` : ''}
      <p id="staff-roster-summary" class="workflow-help"></p>
      <div class="form-grid">
        <label class="form-field">岗位<select class="form-control" aria-label="岗位" data-staff-field="roster-role">${roleOptions(modal.role)}</select></label>
        <label class="form-field">搜索候选人<input class="form-control" type="search" data-staff-field="roster-query" value="${esc(modal.query)}"></label>
      </div>
      <p id="staff-roster-selected" class="staff-selected"></p>
      <form id="staff-name-form" class="staff-inline-form">
        <label class="form-field">新增姓名<input name="name" class="form-control" maxlength="100" required></label>
        <button type="submit" class="editor-button">添加到岗位</button>
      </form>
      <div id="staff-roster-choices" class="staff-choices" aria-label="工作人员候选"></div>
    `, `<div class="form-actions"><button type="button" class="editor-button primary-action" data-staff="save-roster">保存人员安排</button></div>`);
  }

  function noticeState(notice) {
    return [notice.startTime, notice.projectCode, notice.status === 'missing' ? '来源已移除或改期' :
      notice.status === 'cancelled' ? '已取消' : notice.status,
    notice.match === 'bound' ? '已绑定' : notice.match === 'project-code' ? '项目号匹配' : ''].filter(Boolean);
  }

  function previewHtml(preview) {
    if (!preview) return '';
    const { added = [], removed = [] } = preview.diff || {};
    const list = (items, title) => items.length ? `<div><strong>${title}</strong><ul>${items.map(item =>
      `<li>${esc(roleName(item.role))} · ${esc(item.name)}</li>`).join('')}</ul></div>` : '';
    const roleRows = roles().flatMap(({ key, label }) => ids(preview.notice?.roles?.[key]).length ?
      [{ label, people: preview.notice.roles[key] }] : []);
    return `<section class="staff-preview" aria-label="导入差异">
      <h3>通告人员 · ${esc(dateWeek(preview.date))}</h3>${roleRows.length ? staffRows(roleRows) : '<p class="workflow-help">通告当前没有可导入的工作人员。</p>'}
      <div class="staff-diff">${list(added, '新增')}${list(removed, '从该通告移除')}
        ${!added.length && !removed.length ? '<p class="workflow-help">本次人员名单没有变动。</p>' : ''}</div>
      ${(preview.requiresMapping || []).map(({ role, name, people }) => `<label class="form-field">
        ${esc(roleName(role))} · ${esc(name)}（确认同名人员）
        <select class="form-control" data-staff-field="notice-mapping" data-role="${esc(role)}" data-name="${esc(name)}">
          <option value="">请选择人员</option><option value="new">建立独立人员记录</option>
          ${people.map(person => `<option value="${esc(person.id)}">${esc(person.name)} · 编号 ${esc(person.id.slice(-8))}</option>`).join('')}
        </select></label>`).join('')}
    </section>`;
  }

  function paintNotice() {
    const project = assignmentsFor(snapshot, modal.projectId);
    const boundToday = project.bindings?.some(item => item.date === modal.date);
    const notices = modal.notices;
    const isBinding = modal.operation === 'bind';
    const preview = modal.preview;
    const hasImport = preview && (Object.values(preview.notice.roles || {}).some(names => names.length) || preview.diff.removed.length);
    const canBind = preview && !['missing', 'cancelled'].includes(preview.notice.status);
    return dialogFrame(isBinding ? '关联人员通告' : '从通告导入人员', `
      <p class="workflow-help">${isBinding ? '按日期选择通告。确认导入会同时关联通告并保存这一天的名单。' : '选择拍摄当天的通告，核对岗位和姓名后保存到项目人员名单。'}</p>
      <div class="form-grid">
        <label class="form-field">通告日期<input class="form-control" type="date" data-staff-field="notice-date" value="${esc(modal.date)}"></label>
        <label class="form-field">Plan B 访问密码（如需）<input class="form-control" type="password" autocomplete="off" data-staff-field="notice-password"></label>
      </div>
      ${boundToday ? '<p class="workflow-help">该日已有绑定通告。</p>' : ''}
      <div class="staff-actions"><button type="button" class="editor-button" data-staff="load-notices">读取当天通告</button></div>
      ${notices ? (notices.length ? `<label class="form-field">选择通告
        <select class="form-control" aria-label="选择通告" data-staff-field="notice-choice">
          <option value="">请选择当天通告</option>${notices.map(notice => `<option value="${esc(notice.id)}"${notice.id === modal.noticeId ? ' selected' : ''}>
            ${esc([notice.label, ...noticeState(notice)].join(' · '))}</option>`).join('')}
        </select>
      </label>` : '<p class="workflow-help">这一天没有可选通告。</p>') : ''}
      ${previewHtml(preview)}
    `, `<div class="form-actions">
      <button type="button" class="editor-button" data-staff="preview-notice"${modal.noticeId ? '' : ' disabled'}>核对通告</button>
      ${isBinding ? `<button type="button" class="editor-button" data-staff="apply-notice" data-staff-operation="bind"${canBind ? '' : ' disabled'}>仅保存关联</button>` : ''}
      <button type="button" class="editor-button primary-action" data-staff="apply-notice" data-staff-operation="import"${hasImport ? '' : ' disabled'}>确认导入当天人员</button>
    </div>`);
  }

  function paintModal() {
    const target = modalRoot();
    target.innerHTML = modal.kind === 'person' ? paintPerson() : modal.kind === 'roster' ? paintRoster() : paintNotice();
    if (modal.kind === 'roster') paintRosterChoices();
    if (modal.kind === 'notice') target.querySelector('[data-staff-field="notice-password"]').value = modal.password;
  }

  function firstRole(assignment) {
    return roles().find(role => assignment[role.key]?.length)?.key || roles()[0]?.key || '';
  }

  function suggestedDate(projectId) {
    const project = assignmentsFor(snapshot, projectId);
    const existing = lookupProject(projectId)?.canboxImport;
    const boundDates = Array.isArray(existing?.dates) ? existing.dates.filter(PocketSchedule.validDate) : [];
    const known = [...Object.keys(project.days || {}), ...(project.bindings || []).map(item => item.date), ...boundDates].sort();
    return known.find(date => date >= currentDay()) || known.at(-1) || currentDay();
  }

  async function openAction(button) {
    const { staff, project, date, person, notice, source } = button.dataset;
    await load(true);
    if (staff === 'add-person' || staff === 'edit-person') {
      openModal({ kind: 'person', person: snapshot.people.find(item => item.id === person) });
    } else if (staff === 'edit-team' || staff === 'edit-day') {
      const assignmentDate = staff === 'edit-day' ? date || suggestedDate(project) : '';
      const assignments = assigned(assignmentDate, project);
      openModal({ kind: 'roster', projectId: project, date: assignmentDate, assignments,
        savedAssignments: JSON.stringify(assignments), role: firstRole(assignments), query: '', newPeople: [] });
    } else if (staff === 'open-bind' || staff === 'open-import') {
      openModal({ kind: 'notice', projectId: project, date: PocketSchedule.validDate(date) ? date : suggestedDate(project),
        password: sessionPassword() || '', operation: staff === 'open-bind' ? 'bind' : 'import',
        preferredNotice: notice, preferredSource: source, noticeId: '', notices: null, preview: null });
    }
  }

  function closeAndRefresh(projectId, result) {
    modalRoot().close();
    modal = null;
    if (projectId) paintProject(projectId);
    paintDirectoryList();
    if (!result) return;
    const summary = document.getElementById('project-staff-summary');
    if (summary?.dataset.staffProject !== projectId) return;
    document.getElementById('project-staff-status').textContent = result.message;
    const focused = result.date && summary.querySelector(`[data-staff-day="${CSS.escape(result.date)}"]`);
    const target = focused || document.getElementById('project-staff');
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'nearest' });
  }

  async function savePerson(form) {
    const data = new FormData(form);
    accept(await request('/api/staff/people', 'PUT', { ...writeContext(modal), id: modal.person?.id,
      name: data.get('name'), roles: data.getAll('roles'), active: !modal.person || data.get('active') !== null }));
    closeAndRefresh();
  }

  function addName(form) {
    const name = new FormData(form).get('name').trim();
    if (!name) throw new Error('请输入人员姓名。');
    const key = value => value.normalize('NFKC').trim().toLocaleLowerCase('zh');
    const same = [...snapshot.people, ...modal.newPeople].filter(person => key(person.name) === key(name) && person.active !== false);
    if (same.length && !window.confirm('候选中已有同名人员。确认新建一条独立记录？取消后可以在候选中选择。')) return;
    const id = 'new_' + (++draftId);
    modal.newPeople.push({ id, name, roles: [modal.role] });
    modal.assignments[modal.role].push(id);
    form.reset();
    modal.query = '';
    modalRoot().querySelector('[data-staff-field="roster-query"]').value = '';
    paintRosterChoices();
    dialogStatus('保存人员安排后，将新增人员写入项目名单和候选。');
  }

  async function saveRoster() {
    dialogStatus('正在保存人员安排…');
    const { projectId, date } = modal;
    const selected = new Set(Object.values(modal.assignments).flat());
    const newPeople = modal.newPeople.filter(person => selected.has(person.id)).map(({ id, name }) => ({ id, name }));
    accept(await request(pathFor(projectId), 'PUT', { ...writeContext(modal),
      date: date || undefined, assignments: modal.assignments, newPeople }));
    closeAndRefresh(projectId, { date, message: date ? `${date} 人员安排已保存。` : '项目班底已保存。' });
  }

  async function loadNotices() {
    if (!modal.date) throw new Error('请选择通告日期。');
    dialogStatus('正在读取当天通告…');
    const data = await request(pathFor(modal.projectId) + '/notices', 'POST', { date: modal.date, password: modal.password });
    modal.notices = data.notices;
    const linked = data.notices.filter(notice => notice.match === 'bound');
    const matching = linked.length ? linked : data.notices.filter(notice => notice.match === 'project-code');
    const preferred = data.source === modal.preferredSource && data.notices.find(notice => notice.id === modal.preferredNotice);
    modal.noticeId = preferred?.id || (matching.length === 1 ? matching[0].id : '');
    modal.preview = null;
    paintModal();
  }

  async function previewNotice() {
    dialogStatus('正在核对通告人员…');
    const revision = writeContext(await load(true));
    modal.preview = await request(pathFor(modal.projectId) + '/preview', 'POST',
      { date: modal.date, noticeId: modal.noticeId, password: modal.password });
    Object.assign(modal, revision);
    paintModal();
  }

  async function applyNotice(operation) {
    const mapping = {};
    if (operation === 'import') {
      for (const input of modalRoot().querySelectorAll('[data-staff-field="notice-mapping"]')) {
        if (!input.value) throw new Error('请为所有同名人员选择记录。');
        (mapping[input.dataset.role] ||= Object.create(null))[input.dataset.name] = input.value === 'new' ? null : input.value;
      }
    }
    const { projectId, date, preview } = modal;
    dialogStatus(operation === 'bind' ? '正在保存通告关联…' : '正在保存当天人员…');
    accept(await request(pathFor(projectId) + '/apply', 'POST',
      { ...writeContext(modal), token: preview.token, action: operation, mapping }));
    if (operation === 'bind') {
      const imported = bindingImport(assignmentsFor(snapshot, projectId), { date, noticeId: preview.notice.id, source: preview.notice.source });
      closeAndRefresh(projectId, { message: `${date} 通告关联已保存。${imported ? '可核对并更新当天人员。' : '可从下方来源继续导入当天人员。'}` });
      return;
    }
    const saved = projectStaff(projectId, date, date).days.length;
    closeAndRefresh(projectId, { date, message: `${date} ${saved ? '人员名单已保存。' : '通告人员已更新，当天暂无人员。'}` });
  }

  async function unbind(button) {
    if (!window.confirm('解除这个人员通告绑定？之前确认导入的名单会保留。')) return;
    await load(true);
    accept(await request(pathFor(button.dataset.project) + '/bindings', 'DELETE', { ...writeContext(snapshot),
      source: button.dataset.source, date: button.dataset.date, noticeId: button.dataset.notice }));
    paintProject(button.dataset.project);
  }

  async function act(fn) {
    if (working) return;
    working = true;
    const target = document.getElementById('pocket-staff-dialog');
    const focused = document.activeElement;
    let controls = [];
    try {
      const task = fn();
      if (task?.then && target?.open) {
        target.setAttribute('aria-busy', 'true');
        controls = [...target.querySelectorAll('button:enabled,input:enabled,select:enabled')];
        for (const control of controls) control.disabled = true;
      }
      await task;
    } catch (error) {
      const message = error.message;
      if (target?.open) dialogStatus(message);
      else if (typeof showToast === 'function') showToast(message, 'warn');
    } finally {
      working = false;
      for (const control of controls) control.disabled = false;
      if (target?.open) target.removeAttribute('aria-busy');
      if (target?.open && controls.includes(focused) && focused.isConnected) focused.focus();
    }
  }

  function init({ planBPassword, getProject } = {}) {
    if (planBPassword) sessionPassword = planBPassword;
    if (getProject) lookupProject = getProject;
  }

  document.addEventListener('click', event => {
    const button = event.target.closest('[data-staff]');
    if (!button) return;
    const key = button.dataset.staff;
    if (key === 'close') {
      if (!working && (!rosterDirty() || window.confirm('人员安排有未保存修改，确认关闭？'))) closeAndRefresh(modal?.projectId);
      return;
    }
    if (key === 'unbind') return act(() => unbind(button));
    if (key === 'apply-notice') return act(() => applyNotice(button.dataset.staffOperation));
    const handlers = { 'save-roster': saveRoster, 'load-notices': loadNotices, 'preview-notice': previewNotice };
    if (handlers[key]) act(handlers[key]);
    else act(() => openAction(button));
  });

  document.addEventListener('submit', event => {
    const form = event.target;
    if (form.id !== 'staff-person-form' && form.id !== 'staff-name-form') return;
    event.preventDefault();
    act(() => form.id === 'staff-person-form' ? savePerson(form) : addName(form));
  });

  document.addEventListener('input', event => {
    const { target } = event;
    const field = target.dataset.staffField;
    if (field === 'directory-query') {
      directoryQuery = target.value;
      paintDirectoryList();
    } else if (field === 'roster-query') {
      modal.query = target.value;
      paintRosterChoices();
    } else if (field === 'notice-password') {
      modal.password = target.value;
    }
  });

  document.addEventListener('change', event => {
    const { target } = event;
    const field = target.dataset.staffField;
    if (field === 'directory-role') {
      directoryRole = target.value;
      paintDirectoryList();
    } else if (field === 'roster-role') {
      modal.role = target.value;
      paintRosterChoices();
    } else if (field === 'roster-person') {
      const selected = rosterSelected();
      modal.assignments[modal.role] = target.checked ? [...new Set([...selected, target.value])] : selected.filter(id => id !== target.value);
      paintRosterChoices();
      modalRoot().querySelector('[data-staff-field="roster-person"][value="' + CSS.escape(target.value) + '"]')?.focus();
    } else if (field === 'roster-date') {
      if (!target.value) { target.value = modal.date; return; }
      if (rosterDirty() && !window.confirm('当前日期有未保存修改，确认切换日期？')) {
        target.value = modal.date;
        return;
      }
      modal.date = target.value;
      modal.assignments = assigned(modal.date, modal.projectId);
      modal.savedAssignments = JSON.stringify(modal.assignments);
      modal.newPeople = [];
      paintModal();
    } else if (field === 'notice-date') {
      if (!target.value) { target.value = modal.date; return; }
      modal.date = target.value;
      modal.noticeId = '';
      modal.preferredNotice = '';
      modal.notices = null;
      modal.preview = null;
      paintModal();
    } else if (field === 'notice-choice') {
      modal.noticeId = target.value;
      modal.preview = null;
      paintModal();
    }
  });

  document.addEventListener('cancel', event => {
    if (event.target.id !== 'pocket-staff-dialog') return;
    if (working || (rosterDirty() && !window.confirm('人员安排有未保存修改，确认关闭？'))) event.preventDefault();
    else modal = null;
  }, true);

  return { init, load, getSnapshot: () => snapshot, openDirectory, projectHtml, renderProject, projectStaff, importButton };
})();
