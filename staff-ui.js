globalThis.PocketStaffUI = (() => {
  'use strict';

  let snapshot;
  let pendingLoad;
  let sessionPassword = () => '';
  let lookupProject = () => undefined;
  let modal;
  let directoryQuery = '';
  let working = false;
  let draftId = 0;
  const peopleIndex = new WeakMap();
  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[ch]);
  const pathFor = id => '/api/staff/projects/' + encodeURIComponent(id);
  const currentDay = () => PocketWorkflow.day();
  const assignmentsFor = (data, id) => data?.projects?.[id] || { team: {}, days: {}, bindings: [] };
  const appearanceDates = (topic, data = snapshot) => PocketSchedule.appearanceDates(topic, assignmentsFor(data, topic?.id));
  const roles = () => snapshot?.roles || [];
  const displayRoles = (data = snapshot) => [...(data?.roles || []), ...(data?.legacyRoles || [])
    .map(role => ({ ...role, label: `${role.label}（历史）`, legacy: true }))];
  const roleName = role => displayRoles().find(entry => entry.key === role)?.label || role;
  const ids = list => Array.isArray(list) ? list : [];
  const nameKey = value => value.normalize('NFKC').trim().toLocaleLowerCase('zh-CN');
  const dateWeek = date => date + ' · 周' + '日一二三四五六'[new Date(date + 'T00:00:00Z').getUTCDay()];

  function directoryIndex(data) {
    if (!data) return { byId: new Map(), countByName: new Map() };
    if (peopleIndex.has(data)) return peopleIndex.get(data);
    const byId = new Map(), countByName = new Map();
    for (const person of data.people || []) {
      byId.set(person.id, person);
      const key = nameKey(person.name);
      countByName.set(key, (countByName.get(key) || 0) + 1);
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
    const topic = lookupProject(id);
    const binding = topic?.canboxImport;
    const syncedNotices = new Map(ids(binding?.syncNotices).map(notice => [notice.id, notice]));
    const { byId } = directoryIndex(data);
    const summarize = inputs => displayRoles(data).flatMap(({ key, label }) => {
      const members = [...new Set(inputs.flatMap(input => ids(input?.[key])))].map(personId => byId.get(personId)?.name).filter(Boolean);
      return members.length ? [{ role: key, label, people: members }] : [];
    });
    const days = Object.entries(project.days || {}).sort(([a], [b]) => a.localeCompare(b)).flatMap(([date, day]) => {
      if ((from && date < from) || (to && date > to)) return [];
      const rows = summarize([day.manual, ...(day.imports || []).map(item => item.assignments)]);
      if (!rows.length) return [];
      const imported = ids(day.imports).flatMap(item => {
        const roles = summarize([item.assignments]);
        if (!roles.length) return [];
        const synced = item.source === binding?.sourceUrl ? syncedNotices.get(item.noticeId) : undefined;
        const details = synced?.date === date ? synced : {};
        const start = item.startTime || details.startTime;
        const end = item.endTime || details.endTime;
        const time = start && end && start !== end ? `${start}–${end}` : start || end;
        const label = [item.label || details.label || '通告', time, item.location || details.location].filter(Boolean).join(' · ');
        return [{ ...item, roles, label, timeKey: start ? start.padStart(5, '0') : '99:99' }];
      }).sort((a, b) => a.timeKey.localeCompare(b.timeKey) || a.label.localeCompare(b.label, 'zh-CN') ||
        a.noticeId.localeCompare(b.noticeId) || a.source.localeCompare(b.source));
      const labelCounts = new Map();
      for (const { label } of imported) labelCounts.set(label, (labelCounts.get(label) || 0) + 1);
      const labelOrders = new Map();
      const groups = imported.map(({ label, roles, noticeId }) => {
        const order = (labelOrders.get(label) || 0) + 1;
        labelOrders.set(label, order);
        return { kind: 'notice', label: labelCounts.get(label) > 1 ? `${label} · 通告 ${order}` : label, noticeId, roles };
      });
      const manual = summarize([day.manual]);
      if (manual.length) groups.push({ kind: 'manual', label: '手动安排', roles: manual });
      return [{ date, roles: rows, groups }];
    });
    const feishuTeam = Object.entries(topic?.feishuGantt?.people || {})
      .filter(([, people]) => people.length)
      .map(([label, people]) => ({ role: 'feishu-' + label, label, people }));
    return { team: summarize([project.team]), feishuTeam, days };
  }

  function staffRows(rows, separatePeople = false) {
    return '<dl class="staff-summary">' + rows.flatMap(row => {
      const names = row.people.map(esc);
      return (separatePeople ? names : [names.join('、')]).map(name =>
        `<div><dt>${esc(row.label)}</dt><dd>${name}</dd></div>`);
    }).join('') + '</dl>';
  }

  function staffGroups(groups) {
    return groups.map(({ label, roles }) => `<div class="staff-day-group">
      <p class="staff-day-group-title">${esc(label)}</p>${staffRows(roles, true)}</div>`).join('');
  }

  function legacyBindings(id) {
    const activeBinding = lookupProject(id)?.canboxImport;
    const managed = new Set(ids(activeBinding?.syncNotices).map(notice => notice.id));
    return ids(assignmentsFor(snapshot, id).bindings)
      .filter(item => !(item.source === activeBinding?.sourceUrl && managed.has(item.noticeId)));
  }

  function projectHtml(project) {
    return `<section id="project-staff" class="editor-section staff-project" aria-labelledby="project-staff-heading" tabindex="-1">
      <div class="editor-section__header"><h3 class="editor-section__title" id="project-staff-heading">项目实施人员</h3></div>
      <div class="editor-section__content">
        ${project.feishuGantt ? `<p class="workflow-help">飞书甘特图 · 仅工作台可见${project.feishuGantt.location ? ' · 拍摄地 ' + esc(project.feishuGantt.location) : ''}</p>` : ''}
        <div class="staff-actions">
          <button type="button" class="editor-button" data-staff="edit-team" data-project="${esc(project.id)}">编辑项目班底</button>
        </div>
        <p id="project-staff-status" class="staff-result" role="status"></p>
        <div id="project-staff-summary" data-staff-project="${esc(project.id)}"><p class="workflow-help">正在读取项目人员…</p></div>
      </div>
    </section>`;
  }

  function paintProject(id) {
    const target = document.getElementById('project-staff-summary');
    if (target?.dataset.staffProject !== id || !snapshot) return;
    const { team, feishuTeam, days } = projectStaff(id);
    const project = assignmentsFor(snapshot, id);
    const topic = lookupProject(id);
    const bindings = legacyBindings(id);
    const appearanceDays = new Set(appearanceDates(topic, snapshot));
    const teamHtml = team.length ? `<section class="staff-rosters" aria-labelledby="staff-team-heading">
      <h4 id="staff-team-heading">项目班底</h4>${staffRows(team)}</section>` : '';
    const feishuHtml = feishuTeam.length ? `<section class="staff-rosters" aria-labelledby="staff-feishu-heading">
      <h4 id="staff-feishu-heading">飞书项目人员</h4>${staffRows(feishuTeam)}</section>` : '';
    const daysHtml = days.length ? `<section class="staff-rosters" aria-labelledby="staff-dates-heading">
      <h4 id="staff-dates-heading">按日人员名单 <small>${days.length} 天</small></h4>
      <div class="staff-day-grid">${days.map(day => `<article class="staff-day" tabindex="-1" data-staff-day="${esc(day.date)}">
        <header class="staff-day-header"><h5><time datetime="${esc(day.date)}">${esc(dateWeek(day.date))}</time>${appearanceDays.has(day.date) ? ' · 老刀出镜' : ''}</h5>
        <button type="button" class="editor-button" data-staff="edit-day" data-project="${esc(id)}" data-date="${esc(day.date)}">编辑手动安排</button></header>
        ${staffGroups(day.groups)}
      </article>`).join('')}</div>
    </section>` : '';
    const linked = bindings.length ? `<details class="staff-days" data-staff-bindings${target.querySelector('[data-staff-bindings]')?.open || bindings.some(item => !bindingImport(project, item)) ? ' open' : ''}>
      <summary>历史人员通告来源 · ${bindings.length} 条</summary>
      ${bindings.map(item => {
        const imported = bindingImport(project, item);
        const hasPeople = imported && Object.values(imported.assignments).some(names => names.length);
        const state = hasPeople ? '已导入' : imported ? '已核对 · 无可导入人员' : '仅关联 · 等待导入名单';
        return `<div class="staff-binding"><span><strong>${esc(dateWeek(item.date))} · ${esc(item.label)}</strong><small>${state}${item.laodao === true && imported?.laodao === true ? ' · 老刀出镜' : ''}</small></span>
          <div class="staff-actions"><button type="button" class="editor-button" data-staff="open-import" data-project="${esc(id)}"
            data-source="${esc(item.source)}" data-date="${esc(item.date)}" data-notice="${esc(item.noticeId)}">${imported ? '核对并更新人员' : '导入这份通告的人员'}</button>
          <button type="button" class="editor-button" data-staff="unbind" data-project="${esc(id)}"
            data-source="${esc(item.source)}" data-date="${esc(item.date)}" data-notice="${esc(item.noticeId)}">解除关联</button></div></div>`;
      }).join('')}
    </details>` : '';
    target.innerHTML = (teamHtml + feishuHtml + daysHtml || '<p class="workflow-help staff-empty">还没有保存的项目人员。可编辑项目班底，或在项目日历中安排当天人员。</p>') + linked;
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

  function peopleSorted(role, pending = []) {
    return [...(snapshot?.people || []), ...pending].sort((a, b) => Number(b.active !== false) - Number(a.active !== false)
      || Number(ids(b.roles).includes(role)) - Number(ids(a.roles).includes(role)) || a.name.localeCompare(b.name, 'zh') || a.id.localeCompare(b.id));
  }

  function sameNameCount(person, pending = []) {
    const key = nameKey(person.name);
    return (directoryIndex(snapshot).countByName.get(key) || 0) + pending.filter(item => nameKey(item.name) === key).length;
  }

  function personQualifier(person, pending = []) {
    const usedRoles = ids(person.roles).map(roleName).join(' / ');
    return [usedRoles, sameNameCount(person, pending) > 1 ? '编号 ' + person.id.slice(-8) : '', person.active === false ? '已停用' : '',
      person.id.startsWith('new_') ? '待保存' : ''].filter(Boolean).join(' · ');
  }

  function directoryGroup(role, people) {
    const { key, label, legacy } = role;
    const list = people.length ? `<ul class="staff-directory-list">${people.map(person => `<li>
      <span><strong>${esc(person.name)}</strong><small>${esc(personQualifier(person))}</small></span>
      <button type="button" class="editor-button" data-staff="edit-person" data-person="${esc(person.id)}" aria-label="编辑 ${esc(person.name)}">编辑</button>
    </li>`).join('')}</ul>` : `<p class="workflow-help">${directoryQuery ? '没有匹配姓名。' : '暂无人员。'}</p>`;
    return `<section class="staff-directory-group" aria-labelledby="staff-directory-${esc(key)}" data-staff-directory-role="${esc(key)}">
      <header><h3 id="staff-directory-${esc(key)}">${esc(label)}</h3>
      ${legacy ? '' : `<button type="button" class="editor-button" data-staff="add-person" data-role="${esc(key)}" aria-label="添加${esc(label)}人员">添加</button>`}</header>${list}
    </section>`;
  }

  function paintDirectoryList() {
    const target = document.getElementById('staff-directory-results');
    if (!target || !snapshot) return;
    const query = nameKey(directoryQuery);
    const people = peopleSorted('').filter(person => !query || nameKey(person.name).includes(query));
    const groups = displayRoles().map(role => ({ role, people: people.filter(person => ids(person.roles).includes(role.key)) }));
    const unassigned = people.filter(person => !ids(person.roles).length);
    if (unassigned.length) groups.push({ role: { key: 'unassigned', label: '未分类' }, people: unassigned });
    target.innerHTML = groups.filter(group => !group.role.legacy || group.people.length)
      .map(group => directoryGroup(group.role, group.people)).join('');
  }

  async function openDirectory() {
    const target = document.getElementById('staff-directory');
    if (!target) return;
    target.innerHTML = `<section class="staff-directory">
      <header class="staff-directory-heading"><h2>工作人员</h2><button type="button" class="editor-button primary-action" data-staff="add-person">添加工作人员</button></header>
      <div class="staff-directory-filters">
        <label class="form-field">搜索姓名<input type="search" class="form-control" data-staff-field="directory-query" value="${esc(directoryQuery)}"></label>
      </div><div id="staff-directory-results" class="staff-directory-grid">正在读取工作人员…</div>
    </section>`;
    try {
      await load(true);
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
    const historical = displayRoles().filter(role => role.legacy && ids(person.roles).includes(role.key));
    return dialogFrame(person.id ? '编辑工作人员' : '添加工作人员', `<form id="staff-person-form">
      <label class="form-field">姓名<input name="name" class="form-control" maxlength="100" required value="${esc(person.name)}"></label>
      <fieldset class="staff-role-options"><legend>使用过的岗位</legend>${roles().map(role =>
        `<label><input type="checkbox" name="roles" value="${esc(role.key)}"${ids(person.roles).includes(role.key) ? ' checked disabled' : modal.initialRole === role.key ? ' checked' : ''}> ${esc(role.label)}</label>`).join('')}</fieldset>
      ${historical.length ? `<p class="workflow-help">${historical.map(role => esc(role.label)).join('、')}</p>` : ''}
      ${person.id ? `<label class="staff-active"><input type="checkbox" name="active"${person.active !== false ? ' checked' : ''}> 在候选中显示</label>` : ''}
      <div class="form-actions"><button class="editor-button primary-action" type="submit">保存人员</button></div>
    </form>`);
  }

  function rosterDirty() {
    if (modal?.kind !== 'roster') return false;
    return JSON.stringify(modal.assignments) !== modal.savedAssignments;
  }

  function rosterRow(role) {
    return modalRoot().querySelector(`[data-staff-roster-role="${CSS.escape(role)}"]`);
  }

  function paintRosterChips(role) {
    const row = rosterRow(role);
    const target = row.querySelector('.staff-roster-chips');
    const { byId } = directoryIndex(snapshot);
    const people = modal.assignments[role].map(id => byId.get(id) || modal.newPeople.find(person => person.id === id)).filter(Boolean);
    target.hidden = !people.length;
    target.innerHTML = people.map(person => {
      const qualifier = personQualifier(person, modal.newPeople);
      return `<span class="staff-roster-chip" title="${esc(qualifier)}"><span>${esc(person.name)}</span>
        ${sameNameCount(person, modal.newPeople) > 1 ? `<small>编号 ${esc(person.id.slice(-8))}</small>` : ''}
        <button type="button" data-staff="remove-roster-person" data-person="${esc(person.id)}"
          aria-label="${esc(`移除${roleName(role)}的手动安排：${person.name}${qualifier ? `，${qualifier}` : ''}`)}">×</button></span>`;
    }).join('');
  }

  function paintRosterCandidates(row) {
    const role = row.dataset.staffRosterRole;
    const target = row.querySelector('.staff-roster-candidates');
    const query = nameKey(row.querySelector('input').value);
    const manual = modal.assignments[role];
    const imports = assignmentsFor(snapshot, modal.projectId).days?.[modal.date]?.imports || [];
    const imported = new Set(imports.flatMap(item => ids(item.assignments?.[role])));
    const people = peopleSorted(role, modal.newPeople);
    const rows = people.filter(person => person.active !== false && !manual.includes(person.id) &&
      (query ? nameKey(person.name).includes(query) : ids(person.roles).includes(role)));
    const exact = query && people.some(person => nameKey(person.name) === query);
    target.hidden = false;
    target.innerHTML = `${rows.slice(0, 12).map(person => {
      const qualifier = [personQualifier(person, modal.newPeople), imported.has(person.id) ? '来自通告，可保留为手动安排' : ''].filter(Boolean).join(' · ');
      return `<button type="button" class="staff-candidate" data-staff="choose-roster-person" data-person="${esc(person.id)}">
        <strong>${esc(person.name)}</strong><small>${esc(qualifier)}</small></button>`;
    }).join('')}
      ${rows.length > 12 ? '<p class="workflow-help">继续输入以缩小范围。</p>' : ''}
      ${!rows.length && !exact ? `<p class="workflow-help">${query ? '没有匹配的候选人。' : '输入姓名以查找候选人。'}</p>` : ''}
      ${exact ? '<button type="button" class="staff-candidate staff-homonym" data-staff="add-roster-homonym">新建同名人员</button>' : ''}`;
  }

  function paintRoster() {
    const { date, projectId } = modal;
    const saved = projectStaff(projectId, date, date);
    const groups = saved.days[0]?.groups || [];
    const legacyKeys = new Set(displayRoles().filter(role => role.legacy).map(role => role.key));
    const historical = (date ? groups.find(group => group.kind === 'manual')?.roles || [] : saved.team)
      .filter(row => legacyKeys.has(row.role));
    const imported = date ? groups.filter(group => group.kind === 'notice') : [];
    return dialogFrame(date ? '编辑当天手动安排' : '编辑项目班底', `
      ${date ? `<p class="staff-roster-date"><time datetime="${esc(date)}">${esc(dateWeek(date))}</time></p>` : ''}
      <div class="staff-roster-roles">${roles().map(({ key, label }) => `
        <section class="staff-roster-row" data-staff-roster-role="${esc(key)}" aria-labelledby="staff-roster-${esc(key)}">
          <h3 id="staff-roster-${esc(key)}">${esc(label)}</h3>
          <div class="staff-roster-content"><div class="staff-roster-chips" hidden></div>
            <form class="staff-roster-search" data-staff-roster-form>
              <input name="name" class="form-control" type="search" data-staff-field="roster-query" maxlength="100" autocomplete="off"
                placeholder="搜索或填写姓名" aria-label="${esc(label)}姓名">
              <button type="submit" class="editor-button" aria-label="添加${esc(label)}人员">添加</button>
            </form>
            <div class="staff-roster-candidates" hidden></div>
          </div>
        </section>`).join('')}</div>
      ${historical.length ? `<div class="staff-roster-history">${staffRows(historical, Boolean(date))}</div>` : ''}
      ${imported.length ? `<section class="staff-rosters staff-roster-history" aria-label="当天通告人员">
        <h4>当天通告人员</h4>${staffGroups(imported)}</section>` : ''}
    `, `<div class="form-actions staff-roster-actions"><button type="button" class="editor-button primary-action" data-staff="save-roster">保存人员安排</button></div>`);
  }

  function noticeState(notice) {
    return [notice.startTime, notice.projectCode, notice.status === 'missing' ? '来源已移除或改期' :
      notice.status === 'cancelled' ? '已取消' : notice.status,
    notice.match === 'bound' ? '已绑定' : notice.match === 'project-code' ? '项目号匹配' : '',
    notice.laodao === true ? '老刀出镜' : ''].filter(Boolean);
  }

  function previewHtml(preview) {
    if (!preview) return '';
    const { added = [], removed = [] } = preview.diff || {};
    const list = (items, title) => items.length ? `<div><strong>${title}</strong><ul>${items.map(item =>
      `<li>${esc(roleName(item.role))} · ${esc(item.name)}</li>`).join('')}</ul></div>` : '';
    const roleRows = roles().flatMap(({ key, label }) => ids(preview.notice?.roles?.[key]).length ?
      [{ label, people: preview.notice.roles[key] }] : []);
    const unavailable = ids(preview.notice?.unavailableRoles).map(roleName);
    const { before, after, unverified } = preview.appearanceChange || {};
    const appearance = before && after ? `老刀出镜改期 ${before} → ${after}`
      : after ? `新增老刀出镜 ${after}` : before ? (unverified ? `来源未提供老刀出镜标记，${before} 待核对` : `撤下老刀出镜 ${before}`)
        : preview.notice?.laodao === true ? '老刀出镜' : '';
    return `<section class="staff-preview" aria-label="导入差异">
      <h3>通告人员 · ${esc(dateWeek(preview.date))}</h3>${roleRows.length ? staffRows(roleRows, true) : '<p class="workflow-help">通告当前没有可导入的工作人员。</p>'}
      ${appearance ? `<p class="workflow-help">${esc(appearance)}</p>` : ''}
      ${unavailable.length ? `<p class="workflow-help">暂时无法读取${esc(unavailable.join('、'))}岗位，已保存的对应人员会保留。</p>` : ''}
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
    const { notices, pinned, preview } = modal;
    const hasPeople = preview && (Object.values(preview.notice.roles || {}).some(names => names.length) || preview.diff.removed.length);
    const hasImport = hasPeople || typeof preview?.notice.laodao === 'boolean' || preview?.appearanceChange;
    return dialogFrame(pinned ? '核对历史通告人员' : '从通告导入人员', `
      ${pinned ? `<p class="staff-roster-date"><time datetime="${esc(modal.date)}">${esc(dateWeek(modal.date))}</time> · ${esc(pinned.label)}</p>`
        : '<p class="workflow-help">选择拍摄当天的通告，核对岗位和姓名后保存到项目人员名单。</p>'}
      <div${pinned ? '' : ' class="form-grid"'}>
        ${pinned ? '' : `<label class="form-field">通告日期<input class="form-control" type="date" data-staff-field="notice-date" value="${esc(modal.date)}"></label>`}
        <label class="form-field">Plan B 访问密码（如需）<input class="form-control" type="password" autocomplete="off" data-staff-field="notice-password"></label>
      </div>
      ${!pinned && boundToday ? '<p class="workflow-help">该日已有绑定通告。</p>' : ''}
      ${pinned ? '' : '<div class="staff-actions"><button type="button" class="editor-button" data-staff="load-notices">读取当天通告</button></div>'}
      ${notices ? (notices.length ? `<label class="form-field">选择通告
        <select class="form-control" aria-label="选择通告" data-staff-field="notice-choice">
          <option value="">请选择当天通告</option>${notices.map(notice => `<option value="${esc(notice.id)}"${notice.id === modal.noticeId ? ' selected' : ''}>
            ${esc([notice.label, ...noticeState(notice)].join(' · '))}</option>`).join('')}
        </select>
      </label>` : '<p class="workflow-help">这一天没有可选通告。</p>') : ''}
      ${previewHtml(preview)}
    `, `<div class="form-actions">
      <button type="button" class="editor-button" data-staff="preview-notice"${modal.noticeId ? '' : ' disabled'}>核对通告</button>
      <button type="button" class="editor-button primary-action" data-staff="apply-notice"${hasImport ? '' : ' disabled'}>${pinned ? '确认更新当天人员' : '确认导入当天人员'}</button>
    </div>`);
  }

  function paintModal() {
    const target = modalRoot();
    target.classList.toggle('staff-roster-dialog', modal.kind === 'roster');
    target.innerHTML = modal.kind === 'person' ? paintPerson() : modal.kind === 'roster' ? paintRoster() : paintNotice();
    if (modal.kind === 'roster') for (const { key } of roles()) paintRosterChips(key);
    if (modal.kind === 'notice') target.querySelector('[data-staff-field="notice-password"]').value = modal.password;
  }

  function suggestedDate(projectId) {
    const project = assignmentsFor(snapshot, projectId);
    const existing = lookupProject(projectId)?.canboxImport;
    const boundDates = Array.isArray(existing?.dates) ? existing.dates.filter(PocketSchedule.validDate) : [];
    const known = [...Object.keys(project.days || {}), ...(project.bindings || []).map(item => item.date), ...boundDates].sort();
    return known.find(date => date >= currentDay()) || known.at(-1) || currentDay();
  }

  function openNoticeImport(projectId, day, pinned, password = sessionPassword() || '') {
    const date = PocketSchedule.validDate(day) ? day : suggestedDate(projectId);
    openModal({ kind: 'notice', projectId, date, pinned, password,
      noticeId: pinned?.noticeId || '', notices: null, preview: null });
  }

  async function openPersonnelImport(projectId, { date, password } = {}) {
    await load(true);
    openNoticeImport(projectId, date, undefined, password);
  }

  async function openAction(button) {
    const { staff, project, date, person, notice, source, role } = button.dataset;
    await load(true);
    if (staff === 'add-person' || staff === 'edit-person') {
      openModal({ kind: 'person', person: snapshot.people.find(item => item.id === person), initialRole: role });
    } else if (staff === 'edit-team' || staff === 'edit-day') {
      if (staff === 'edit-day' && !PocketSchedule.validDate(date)) return;
      const assignmentDate = staff === 'edit-day' ? date : '';
      const assignments = assigned(assignmentDate, project);
      openModal({ kind: 'roster', projectId: project, date: assignmentDate, assignments,
        savedAssignments: JSON.stringify(assignments), newPeople: [] });
    } else if (staff === 'open-import') {
      const binding = legacyBindings(project).find(item => item.noticeId === notice && item.source === source && item.date === date);
      if (!binding) throw new Error('该历史人员通告关联已变化，请重新打开项目。');
      openNoticeImport(project, date, binding);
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

  function editRosterPerson(row, id, remove = false) {
    const role = row.dataset.staffRosterRole;
    const manual = modal.assignments[role];
    if (remove) {
      modal.assignments[role] = manual.filter(member => member !== id);
      modal.newPeople = modal.newPeople.filter(person => Object.values(modal.assignments).some(assigned => assigned.includes(person.id)));
    } else if (!manual.includes(id)) {
      manual.push(id);
      const pending = modal.newPeople.find(person => person.id === id);
      if (pending && !pending.roles.includes(role)) pending.roles.push(role);
    }
    row.querySelector('input').focus();
    for (const { key } of roles()) paintRosterChips(key);
    paintRosterCandidates(row);
  }

  function addName(row, homonym = false) {
    const input = row.querySelector('input');
    const name = input.value.trim();
    if (!name) throw new Error('请输入人员姓名。');
    const matches = peopleSorted(row.dataset.staffRosterRole, modal.newPeople).filter(person => nameKey(person.name) === nameKey(name));
    const active = matches.filter(person => person.active !== false);
    if (matches.length && !homonym) {
      if (active.length === 1) {
        input.value = '';
        editRosterPerson(row, active[0].id);
      } else {
        paintRosterCandidates(row);
        dialogStatus(active.length ? '有同名记录，请按编号选择人员。' : '同名人员已停用。可以新建独立记录，或到工作人员页启用原记录。');
      }
      return;
    }
    if (homonym && !window.confirm('确认新建一条独立的同名人员记录？')) return;
    const id = 'new_' + (++draftId);
    modal.newPeople.push({ id, name, roles: [row.dataset.staffRosterRole] });
    input.value = '';
    editRosterPerson(row, id);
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
    modal.noticeId = matching.length === 1 ? matching[0].id : '';
    modal.preview = null;
    paintModal();
  }

  async function previewNotice() {
    dialogStatus('正在核对通告人员…');
    const revision = writeContext(await load(true));
    const preview = await request(pathFor(modal.projectId) + '/preview', 'POST',
      { date: modal.date, noticeId: modal.noticeId, password: modal.password });
    if (modal.pinned && (preview.notice.source !== modal.pinned.source || preview.notice.id !== modal.pinned.noticeId ||
        preview.date !== modal.pinned.date)) throw new Error('当前 ST 服务与历史通告来源不一致。');
    modal.preview = preview;
    Object.assign(modal, revision);
    paintModal();
  }

  async function applyNotice() {
    const mapping = {};
    for (const input of modalRoot().querySelectorAll('[data-staff-field="notice-mapping"]')) {
      if (!input.value) throw new Error('请为所有同名人员选择记录。');
      (mapping[input.dataset.role] ||= Object.create(null))[input.dataset.name] = input.value === 'new' ? null : input.value;
    }
    const { projectId, date, preview, password } = modal;
    dialogStatus('正在保存当天人员…');
    try {
      accept(await request(pathFor(projectId) + '/apply', 'POST',
        { ...writeContext(modal), token: preview.token, action: 'import', mapping, password }));
    } catch (error) {
      if (error.status === 409) {
        modal.preview = null;
        paintModal();
      }
      throw error;
    }
    const saved = projectStaff(projectId, date, date).days.length;
    const status = preview.appearanceChange ? '通告出镜标记已更新。' : saved ? '人员名单已保存。' : '通告人员已更新，当天暂无人员。';
    closeAndRefresh(projectId, { date, message: `${date} ${status}` });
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
    const row = button.closest('[data-staff-roster-role]');
    if (key === 'choose-roster-person' || key === 'remove-roster-person') {
      return act(() => editRosterPerson(row, button.dataset.person, key === 'remove-roster-person'));
    }
    if (key === 'add-roster-homonym') return act(() => addName(row, true));
    const handlers = { 'save-roster': saveRoster, 'load-notices': loadNotices, 'preview-notice': previewNotice, 'apply-notice': applyNotice };
    if (handlers[key]) act(handlers[key]);
    else act(() => openAction(button));
  });

  document.addEventListener('submit', event => {
    const form = event.target;
    if (form.id !== 'staff-person-form' && !form.hasAttribute('data-staff-roster-form')) return;
    event.preventDefault();
    act(() => form.id === 'staff-person-form' ? savePerson(form) : addName(form.closest('[data-staff-roster-role]')));
  });

  document.addEventListener('input', event => {
    const { target } = event;
    const field = target.dataset.staffField;
    if (field === 'directory-query') {
      directoryQuery = target.value;
      paintDirectoryList();
    } else if (field === 'roster-query') {
      paintRosterCandidates(target.closest('[data-staff-roster-role]'));
    } else if (field === 'notice-password') {
      modal.password = target.value;
    }
  });

  document.addEventListener('focusin', ({ target }) => {
    if (modal?.kind !== 'roster' || working || target.closest('.staff-roster-actions')) return;
    const row = target.closest('[data-staff-roster-role]');
    for (const candidateList of modalRoot().querySelectorAll('.staff-roster-candidates:not([hidden])')) {
      if (!row?.contains(candidateList)) candidateList.hidden = true;
    }
    if (target.dataset.staffField === 'roster-query') paintRosterCandidates(row);
  });

  document.addEventListener('change', event => {
    const { target } = event;
    const field = target.dataset.staffField;
    if (field === 'notice-date') {
      if (!target.value) { target.value = modal.date; return; }
      modal.date = target.value;
      modal.noticeId = '';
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

  return { init, load, getSnapshot: () => snapshot, openDirectory, projectHtml, renderProject, projectStaff, appearanceDates, openPersonnelImport };
})();
