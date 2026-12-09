globalThis.PocketStSync = (() => {
  'use strict';

  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
  const translations = {
    confirmed: '已确认', completed: '已完成', pending: '待确认',
    cancelled: '已取消', canceled: '已取消', missing: '未找到',
    'bound-elsewhere': '已绑定其他项目'
  };
  const departmentNames = {
    director: '导演', production: '制片', photographer: '摄影', audio: '声音',
    rd: '研发', operational: '运营', business: '商务', editing: '剪辑', color: '调色'
  };
  const roleLabel = role => PocketStaffUI.getSnapshot()?.roles?.find(item => item.key === role)?.label
    || departmentNames[role] || role;
  const dayLabel = date => PocketSchedule.validDate(date)
    ? date + ' · ' + PocketSchedule.weekdayLabel(date) : '日期待核对';
  const statusLabel = notice => translations[notice.status] || notice.status || '状态未提供';
  const boundNotices = project => Array.isArray(project.canboxImport?.syncNotices) ? project.canboxImport.syncNotices : [];
  const route = (id, action) => '/api/staff/projects/' + encodeURIComponent(id) + '/st-sync/' + action;

  let options;
  let current;
  let trigger;
  let opener;

  async function request(action, body) {
    const response = await fetch(route(current.project.id, action), {
      method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, password: current.password || undefined })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw Object.assign(new Error(result.error || '同步请求失败，请重试。'), { status: response.status });
    }
    return result;
  }

  function dialog() {
    let target = document.getElementById('st-sync-dialog');
    if (!target) {
      target = document.createElement('dialog');
      target.id = 'st-sync-dialog';
      target.className = 'form-dialog st-sync-dialog';
      target.setAttribute('aria-labelledby', 'st-sync-title');
      target.addEventListener('cancel', event => {
        if (current?.busy) event.preventDefault();
      });
      target.addEventListener('close', () => {
        current = undefined;
        if (trigger?.isConnected && !document.querySelector('dialog[open]')) trigger.focus();
      });
      document.body.append(target);
    }
    return target;
  }

  function defaultRange(project) {
    const keys = new Set(['shoot', ...boundNotices(project).map(notice => notice.stepKey)]);
    const ranges = (project.productionSteps || []).filter(step => keys.has(step.key))
      .flatMap(PocketSchedule.ranges).sort((a, b) => a.start.localeCompare(b.start));
    if (!ranges.length) {
      const hasPublishDate = PocketSchedule.validDate(project.publishDate);
      const anchor = hasPublishDate ? project.publishDate : PocketWorkflow.day(project);
      return {
        from: PocketSchedule.addDays(anchor, hasPublishDate ? -30 : -7),
        to: PocketSchedule.addDays(anchor, hasPublishDate ? 7 : 30)
      };
    }
    const first = ranges[0].start;
    const last = ranges.reduce((end, range) => range.end > end ? range.end : end, first);
    const limit = PocketSchedule.addDays(first, 365);
    if (last > limit) return { from: first, to: limit, rangeTruncated: true };

    const startWithMargin = PocketSchedule.addDays(first, -7);
    const earliestAllowed = PocketSchedule.addDays(last, -365);
    const from = startWithMargin < earliestAllowed ? earliestAllowed : startWithMargin;
    const endWithMargin = PocketSchedule.addDays(last, 30);
    const latestAllowed = PocketSchedule.addDays(from, 365);
    return { from, to: endWithMargin < latestAllowed ? endWithMargin : latestAllowed };
  }

  function open(mode, button) {
    if (!options || dialog().open) return;
    trigger = button;
    opener = mode;
    const connection = options.getConnection();
    if (mode === 'settings') {
      current = { mode, connection };
    } else {
      const project = options.getProject(button.dataset.project);
      if (!project) return;
      if (mode === 'disconnect') {
        current = { mode, project, connection };
        render();
        dialog().showModal();
        return;
      }
      current = {
        project, mode, connection, password: connection.password || '', ...defaultRange(project),
        notices: new Map(), recommendations: [], selected: new Map(), targets: [], stepTargets: new Map(),
        canClearCancelled: false, loaded: false, filter: '', selectionMode: 'smart'
      };
    }
    render();
    dialog().showModal();
  }

  function frame(title, body, footer) {
    return `<header class="form-heading st-sync-header">
      <h2 id="st-sync-title">${title}</h2><button type="button" class="editor-button form-close" data-st-sync-action="close">关闭</button>
    </header>
    <div class="st-sync-body">${body}</div>
    <p id="st-sync-status" class="st-sync-status" role="status"></p>
    ${footer ? `<footer class="form-actions st-sync-footer">${footer}</footer>` : ''}`;
  }

  function connectionView() {
    const { url, allowSelfSigned, password } = current.connection;
    return frame('ST 服务设置', `
      <form id="st-sync-connection" class="st-sync-stack" data-st-sync-form="connection">
        <label class="form-field">ST 服务地址
          <input class="form-control" name="url" type="url" required value="${escape(url)}" placeholder="https://planb.example.com">
        </label>
        <label class="form-field">ST 访问密码（如需）
          <input class="form-control" name="password" type="password" autocomplete="off"
            ${password ? 'placeholder="留空时沿用原地址的会话密码"' : ''}>
        </label>
        <p class="workflow-help">服务地址保存到工作台设置，访问密码仅在当前页面会话中使用。</p>
        ${allowSelfSigned ? '<p class="workflow-help">此连接已配置允许自签名证书。</p>' : ''}
      </form>`,
    `${opener === 'settings' ? '' : '<button type="button" class="editor-button" data-st-sync-action="return">返回选通告</button>'}
    <button type="submit" form="st-sync-connection" class="editor-button primary-action">保存 ST 服务设置</button>`);
  }

  function roleSummary(notice) {
    const labels = Object.entries(notice.roles || {}).filter(([, names]) => names?.length)
      .map(([role, names]) => `${roleLabel(role)} ${names.join('、')}`);
    return labels.length ? `<span class="st-sync-people">${escape(labels.join(' · '))}</span>` : '';
  }

  function filteredNotices() {
    const query = current.filter.toLocaleLowerCase();
    return [...current.notices.values()].filter(notice => {
      const fields = [notice.label, notice.projectCode, notice.location, notice.date];
      return fields.some(value => String(value || '').toLocaleLowerCase().includes(query));
    });
  }

  function noticeCard(notice, smart) {
    const isSelected = current.selected.has(notice.id);
    const meta = [[notice.startTime, notice.endTime].filter(Boolean).join('–'), notice.location,
      notice.projectCode].filter(Boolean).join(' · ');
    const reasons = smart ? notice.matchReasons : [];
    const warnings = notice.matchWarnings;
    const match = notice.match === 'bound' && !reasons?.includes('本项目已绑定') ? '已关联'
      : notice.match === 'project-code' && !reasons?.includes('项目号一致') ? '项目号匹配' : '';
    return `<label class="st-sync-notice">
      <input type="checkbox" data-st-sync-notice="${escape(notice.id)}" ${isSelected ? 'checked' : ''}
        ${!notice.selectable && !isSelected ? 'disabled' : ''}>
      <span class="st-sync-notice-content">
        <span class="st-sync-notice-heading"><strong>${escape(notice.label)}</strong>
          <span class="st-sync-badge${notice.selectable ? ' st-sync-badge--ready' : ''}">${escape(notice.unavailableReason || statusLabel(notice))}</span>
          ${match ? `<span class="st-sync-badge">${match}</span>` : ''}
          ${notice.laodao === true && PocketSchedule.confirmedNotice(notice) ? '<span class="st-sync-badge">老刀出镜</span>' : ''}
        </span>
        ${meta ? `<span class="st-sync-notice-meta">${escape(meta)}</span>` : ''}
        ${roleSummary(notice)}
        ${reasons?.length ? `<span class="st-sync-match-reasons">${escape(reasons.join(' · '))}</span>` : ''}
        ${warnings?.length ? `<span class="st-sync-match-warnings">${escape(warnings.join(' · '))}</span>` : ''}
        ${!notice.selectable && isSelected ? '<span class="st-sync-notice-meta" data-st-sync-unavailable>需要核对来源，或取消勾选后才能预览同步。</span>' : ''}
      </span>
    </label>`;
  }

  function dateCards(notices, smart) {
    const days = new Map();
    for (const notice of notices) {
      if (!days.has(notice.date)) days.set(notice.date, []);
      days.get(notice.date).push(notice);
    }
    const dayHeading = smart ? 'h4' : 'h3';
    const pickAllLabel = current.filter ? '全选当天筛选到的通告' : '全选当天可用通告';
    return [...days].sort(([first], [second]) => first.localeCompare(second)).map(([date, dayNotices]) => {
      const canPick = dayNotices.some(notice => notice.selectable);
      return `<section class="st-sync-day" aria-label="${escape(dayLabel(date))}">
        <header><${dayHeading}>${escape(dayLabel(date))}</${dayHeading}>
          ${smart ? '' : `<label class="st-sync-day-select"><input type="checkbox" data-st-sync-day="${escape(date)}"
            ${canPick ? '' : 'disabled'}>${pickAllLabel}</label>`}
        </header>
        <div class="st-sync-day-notices">${dayNotices.map(notice => noticeCard(notice, smart)).join('')}</div>
      </section>`;
    }).join('');
  }

  function dateNoticeCount(notices) {
    const dates = new Set(notices.map(notice => notice.date).filter(PocketSchedule.validDate));
    return `${notices.length} 条通告 · ${dates.size} 个拍摄日`;
  }

  function recommendationCards(visible) {
    const byId = new Map(visible.map(notice => [notice.id, notice]));
    return current.recommendations.map(group => {
      const notices = group.noticeIds.map(id => byId.get(id)).filter(Boolean);
      if (!notices.length) return '';
      const selectable = notices.filter(notice => notice.selectable);
      const selectableDays = new Set(selectable.map(notice => notice.date).filter(PocketSchedule.validDate)).size;
      return `<section class="st-sync-recommendation" aria-label="${escape([group.label, group.projectCode].filter(Boolean).join(' · '))}">
        <header class="st-sync-recommendation-header">
          <div>
            <h3>${escape(group.label)}${group.reviewRequired ? ' <span class="st-sync-badge st-sync-badge--review">需核对</span>' : ''}</h3>
            <p class="st-sync-notice-meta">${escape([group.projectCode, `${notices.length} 条通告`,
              `可选 ${selectableDays} 个拍摄日`].filter(Boolean).join(' · '))}</p>
          </div>
          ${!group.reviewRequired && selectable.length ? `<button type="button" class="editor-button"
            data-st-sync-action="select-group">${current.filter ? '选中本组筛选结果' : '选择这组通告'}</button>` : ''}
        </header>
        ${group.reviewRequired ? '<p class="st-sync-review-note">请核对下列原因后逐条选择。</p>' : ''}
        <div class="st-sync-grid">${dateCards(notices, true)}</div>
      </section>`;
    }).join('');
  }

  function selectionView() {
    const { project, from, to, loaded, password, filter, connection, selectionMode } = current;
    const readEnd = current.readFrom?.slice(0, 4) === current.readTo?.slice(0, 4) ? current.readTo?.slice(5) : current.readTo;
    const readPeriod = current.readFrom === current.readTo ? current.readFrom : current.readFrom + ' 至 ' + readEnd;
    const savedUrl = connection.url
      ? `<span class="st-sync-source">${escape(connection.url)}</span>`
      : '<span class="workflow-help">请先填写 ST 服务地址。</span>';
    const queryForm = `<section class="st-sync-source-bar" aria-label="ST 连接">${savedUrl}
        <button type="button" class="editor-button" data-st-sync-action="configure">ST 服务设置</button>
      </section><form class="st-sync-stack" data-st-sync-form="notices">
        <div class="form-grid">
          <label class="form-field">开始日期<input class="form-control" name="from" type="date" required value="${escape(from)}"></label>
          <label class="form-field">结束日期<input class="form-control" name="to" type="date" required value="${escape(to)}"></label>
        </div>
        ${current.rangeTruncated ? '<p class="workflow-help">拍摄跨度超过单次查询范围，可以移动日期继续勾选。</p>' : ''}
        <div class="form-actions form-actions--split st-sync-read">
          <label class="form-field">ST 访问密码（如需）<input class="form-control" name="password" type="password" autocomplete="off" value="${escape(password)}"></label>
          <button type="submit" class="editor-button" ${connection.url ? '' : 'disabled'}>读取 ST 通告</button>
        </div>
      </form>`;
    return frame('绑定 ST 通告并同步', `
      <p class="st-sync-project">${escape(project.title)}${project.projectCode ? ` <small>${escape(project.projectCode)}</small>` : ''}</p>
      <p class="workflow-help">选择已确认或已完成的通告，核对拍摄日期和按日人员后再保存。</p>
      <div class="st-sync-modes" role="group" aria-label="通告选择方式">
        <button type="button" class="editor-button" data-st-sync-mode="smart" aria-pressed="${selectionMode === 'smart'}">智能匹配</button>
        <button type="button" class="editor-button" data-st-sync-mode="manual" aria-pressed="${selectionMode === 'manual'}">手动选择</button>
      </div>
      ${loaded ? `<details class="st-sync-query"><summary>修改查询范围 · ${escape(readPeriod)}</summary>
        ${queryForm}</details>` : queryForm}
      <label class="form-field st-sync-filter${loaded ? ' st-sync-filter--loaded' : ''}">
        <span>筛选通告</span>
        <input class="form-control" data-st-sync-filter type="search" value="${escape(filter)}" placeholder="项目名、项目号、日期或地点">
      </label>
      ${loaded ? `<div id="st-sync-days" class="st-sync-results" role="region" aria-label="按日期选择通告" tabindex="-1"></div>
      <details class="st-sync-picked">
        <summary id="st-sync-selection-count" aria-live="polite"></summary>
        ${current.targets.length > 1 ? '<p class="workflow-help">为每条通告选择对应的拍摄节点，同一天可以分别同步到不同节点。</p>' : ''}
        <div id="st-sync-selected"></div>
      </details>` : ''}
      <details class="st-sync-query">
        <summary>更多通告操作</summary>
        <p class="workflow-help">仅补录当天人员时，可保留原有拍摄排期。</p>
        <button type="button" class="editor-button" data-st-sync-action="people-only">仅导入当天人员</button>
      </details>`,
    loaded ? `<span id="st-sync-preview-count"></span>
      ${current.canClearCancelled ? '<button type="button" class="editor-button" data-st-sync-action="clear-cancelled">查看取消通告差异</button>' : ''}
      <button type="button" class="editor-button primary-action" data-st-sync-action="preview">查看同步差异</button>` : '');
  }

  function updateDayChecks() {
    for (const check of dialog().querySelectorAll('[data-st-sync-day]')) {
      const day = check.closest('.st-sync-day');
      const boxes = [...day.querySelectorAll('[data-st-sync-notice]')].filter(box =>
        current.notices.get(box.dataset.stSyncNotice)?.selectable);
      const checked = boxes.filter(box => box.checked).length;
      check.checked = checked > 0 && checked === boxes.length;
      check.indeterminate = checked > 0 && checked < boxes.length;
    }
  }

  function updateSelections() {
    const summary = document.getElementById('st-sync-selection-count');
    if (!summary) return;
    const entries = [...current.selected.values()].sort((a, b) => String(a.date).localeCompare(String(b.date)));
    const count = `已选 ${dateNoticeCount(entries)}`;
    summary.textContent = count;
    document.getElementById('st-sync-preview-count').textContent = count;
    document.getElementById('st-sync-selected').innerHTML = entries.length ? entries.map(notice => `
      <div class="st-sync-picked-row">
        <span id="st-sync-selection-${escape(notice.id)}">${escape([notice.date, notice.label || '待核对的通告',
          notice.selectable ? '' : notice.unavailableReason || statusLabel(notice)].filter(Boolean).join(' · '))}</span>
        ${notice.selectable && current.targets.length > 1 ? `<label class="form-field st-sync-target">拍摄节点
          <select class="form-control" data-st-sync-target="${escape(notice.id)}" aria-describedby="st-sync-selection-${escape(notice.id)}" required>
            <option value="">选择对应节点</option>
            ${current.targets.map(({ key, name }) => `<option value="${escape(key)}" ${current.stepTargets.get(notice.id) === key ? 'selected' : ''}>${escape(name)}</option>`).join('')}
          </select></label>` : ''}
        <button type="button" class="editor-button" data-st-sync-action="remove" data-notice="${escape(notice.id)}">取消选择</button>
      </div>`).join('') : '<p class="workflow-help">从上方日期卡片勾选通告。</p>';
    const preview = dialog().querySelector('[data-st-sync-action="preview"]');
    if (preview) preview.disabled = !entries.length || entries.some(notice => !notice.selectable);
    const clearing = dialog().querySelector('[data-st-sync-action="clear-cancelled"]');
    if (clearing) clearing.hidden = entries.some(notice => notice.selectable);
    for (const checkbox of dialog().querySelectorAll('[data-st-sync-notice]')) {
      const id = checkbox.dataset.stSyncNotice;
      checkbox.checked = current.selected.has(id);
      checkbox.disabled = !checkbox.checked && !current.notices.get(id)?.selectable;
      if (!checkbox.checked) checkbox.closest('.st-sync-notice')?.querySelector('[data-st-sync-unavailable]')?.remove();
    }
    for (const button of dialog().querySelectorAll('[data-st-sync-action="select-group"]')) {
      button.disabled = groupNotices(button).every(notice => current.selected.has(notice.id));
    }
    updateDayChecks();
  }

  function renderDates() {
    const results = document.getElementById('st-sync-days');
    if (!results) return;
    const visible = filteredNotices();
    let message = '';
    if (!visible.length) {
      message = current.filter ? '没有符合筛选条件的通告。' : '所选日期内没有通告。可以调整起止日期后再读取。';
    } else if (current.selectionMode === 'smart') {
      const cards = recommendationCards(visible);
      results.innerHTML = cards;
      if (!cards) message = '没有符合当前条件的推荐。可以切到「手动选择」查看通告。';
    } else {
      results.innerHTML = `<div class="st-sync-grid">${dateCards(visible, false)}</div>`;
    }
    if (message) results.innerHTML = `<p class="st-sync-empty">${message}</p>`;
    updateSelections();
  }

  function rangeList(ranges, empty = '未安排') {
    if (!ranges?.length) return `<p class="workflow-help">${empty}</p>`;
    return '<ul>' + ranges.map(range => `<li>${escape(range.start)}${range.end && range.end !== range.start
      ? ` 至 ${escape(range.end)}` : ''}${range.label ? ` · ${escape(range.label)}` : ''}</li>`).join('') + '</ul>';
  }

  function personnelView(entry) {
    const changed = (entry.diff?.added || []).map(({ role, name }) =>
      `<li><span class="st-sync-add">新增</span> ${escape(roleLabel(role))} · ${escape(name)}</li>`)
      .concat((entry.diff?.removed || []).map(({ role, name }) =>
        `<li><span class="st-sync-remove">移除通告来源</span> ${escape(roleLabel(role))} · ${escape(name)}</li>`));
    const mapping = (entry.requiresMapping || []).map(({ role, name, people }) => `
      <label class="form-field">确认同名人员 · ${escape(roleLabel(role))} · ${escape(name)}
        <select class="form-control" required data-st-sync-person="${escape(entry.noticeId)}" data-role="${escape(role)}" data-name="${escape(name)}">
          <option value="">请选择人员</option>
          ${people.map(person => `<option value="${escape(person.id)}">${escape(person.name)} · 编号 ${escape(person.id.slice(-8))}</option>`).join('')}
          <option value="new">建立独立人员记录</option>
        </select>
      </label>`).join('');
    return `<article class="st-sync-diff-row"><h4>${escape(dayLabel(entry.date))} · ${escape(entry.label)}</h4>
      ${entry.previousDates?.length ? `<p class="workflow-help">原导入日期 ${escape(entry.previousDates.join('、'))}</p>` : ''}
      ${changed.length ? `<ul>${changed.join('')}</ul>` : '<p class="workflow-help">岗位和姓名相同。</p>'}
      ${entry.retainedRoles?.length ? `<p class="workflow-help">ST 未提供${escape(entry.retainedRoles.map(roleLabel).join('、'))}，沿用上次名单。</p>` : ''}
      ${mapping}</article>`;
  }

  function shootDiff(data) {
    return `<article class="st-sync-diff-row"><h4>${escape(data.shootName)}</h4>
      <p>${data.createShoot ? '新增拍摄节点。' : data.datesChanged ? '将更新该节点的拍摄日期。' : '拍摄日期一致。'}</p>
      ${data.shootStatus ? `<p class="workflow-help">当前节点状态 ${escape(data.shootStatus)}</p>` : ''}
      <div class="form-grid st-sync-diff-grid">
        <div><h4>Pocket OS 当前拍摄日</h4>${rangeList(data.before)}</div>
        <div><h4>同步后的拍摄日</h4>${rangeList(data.after)}</div>
      </div>
      ${data.addedDays?.length ? `<p class="workflow-help">新增日期 ${escape(data.addedDays.join('、'))}</p>` : ''}
      ${data.removedRanges?.length ? `<div class="workflow-help">移除日期${rangeList(data.removedRanges)}</div>` : ''}
    </article>`;
  }

  function previewView() {
    const data = current.preview;
    const removed = data.removedNotices || [];
    return frame('核对 ST 同步差异', `
      <p class="st-sync-project">${escape(current.project.title)}</p>
      <form id="st-sync-apply" data-st-sync-form="apply" class="st-sync-stack">
        <section class="st-sync-diff-block"><h3>拍摄排期</h3>
          ${data.clearCancelled && data.shootChanges?.length === 0 ? '<p>现有拍摄排期保留。</p>'
            : (data.shootChanges || [data]).map(shootDiff).join('')}
        </section>
        <section class="st-sync-diff-block"><h3>通告与按日人员</h3>
          <p>${data.clearCancelled ? 'ST 已确认原通告全部取消。本次清除这些通告同步的安排。'
            : `本次核对 ${data.notices?.length || 0} 条通告。`}手填名单和项目班底保留。</p>
          ${removed.length ? `<p class="workflow-help">取消绑定 ${escape(removed.map(item =>
            [item.date, item.label || item.id || item].filter(Boolean).join(' ')).join('、'))}</p>` : ''}
          ${(data.personnel || []).map(personnelView).join('')}
          ${!data.staffChanged && !data.bindingChanged ? '<p class="workflow-help">通告关联和按日人员一致。</p>' : ''}
        </section>
        ${data.appearanceChanges?.length ? `<section class="st-sync-diff-block"><h3>老刀出镜</h3><ul>
          ${data.appearanceChanges.map(({ label, before, after, unverified }) => `<li>${escape(label)} · ${escape(unverified
            ? `来源未提供出镜标记，沿用上次记录 ${after}` : before && after
              ? `改期 ${before} → ${after}` : after ? `新增 ${after}` : `撤下 ${before}`)}</li>`).join('')}
        </ul></section>` : ''}
      </form>`,
    `<button type="button" class="editor-button" data-st-sync-action="back">返回选通告</button>
     <button type="submit" form="st-sync-apply" class="editor-button primary-action">${data.clearCancelled ? '确认清除取消通告' : '确认绑定并同步'}</button>`);
  }

  function render() {
    const target = dialog();
    if (current.mode === 'settings') target.innerHTML = connectionView();
    else if (current.mode === 'disconnect') target.innerHTML = frame('解除 ST 通告绑定',
      `<p class="st-sync-project">${escape(current.project.title)}</p>
      <p class="workflow-help">解除这组通告的关联。项目当前的拍摄日期、已导入人员和手填名单都会保留。</p>`,
      '<button type="button" class="editor-button" data-st-sync-action="close">取消</button>' +
      '<button type="button" class="editor-button primary-action" data-st-sync-action="disconnect">确认解除绑定</button>');
    else {
      target.innerHTML = current.preview ? previewView() : selectionView();
      if (!current.preview && current.loaded) renderDates();
    }
  }

  async function busy(message, task) {
    if (!current || current.busy) return;
    const state = current;
    const target = dialog();
    const focused = document.activeElement;
    const controls = [...target.querySelectorAll('button:enabled, input:enabled, select:enabled')];
    const status = document.getElementById('st-sync-status');
    state.busy = true;
    target.setAttribute('aria-busy', 'true');
    for (const control of controls) control.disabled = true;
    status.classList.remove('st-sync-status--error');
    status.textContent = message;
    try {
      await task();
    } catch (error) {
      if (error.status === 409 && state.preview) {
        state.preview = undefined;
        render();
      }
      const line = document.getElementById('st-sync-status');
      line.textContent = error.message;
      line.classList.add('st-sync-status--error');
    } finally {
      state.busy = false;
      for (const control of controls) control.disabled = false;
      target.removeAttribute('aria-busy');
      if (status.textContent === message) status.textContent = '';
      if (target.open && focused?.isConnected && focused.closest?.('#st-sync-dialog')) focused.focus();
    }
  }

  async function load(data) {
    current.from = data.get('from');
    current.to = data.get('to');
    current.password = data.get('password');
    if (current.from > current.to) throw new Error('结束日期不能早于开始日期。');
    await options.prepare(current.project.id);
    const response = await request('notices', { from: current.from, to: current.to, source: current.connection.url });
    current.notices = new Map(response.notices.map(notice => [notice.id, notice]));
    current.recommendations = Array.isArray(response.recommendations) ? response.recommendations : [];
    current.targets = response.shootTargets || [];
    current.canClearCancelled = response.canClearCancelled === true;
    current.loadedSource = response.source;
    current.readFrom = current.from;
    current.readTo = current.to;
    if (!current.loaded) {
      for (const id of response.selectedIds) {
        current.selected.set(id, { id, label: '已关联的通告', selectable: false });
      }
    }
    for (const notice of current.notices.values()) {
      if (current.selected.has(notice.id)) current.selected.set(notice.id, notice);
      if (!current.stepTargets.has(notice.id) && current.targets.some(target => target.key === notice.stepKey)) {
        current.stepTargets.set(notice.id, notice.stepKey);
      }
    }
    for (const [id, notice] of current.selected) {
      if (!current.notices.has(id) && notice.date >= current.from && notice.date <= current.to) {
        current.selected.set(id, { ...notice, status: 'missing', selectable: false });
      }
    }
    options.setSessionPassword(current.password, response.source);
    current.loaded = true;
    render();
    document.getElementById('st-sync-days').focus({ preventScroll: true });
  }

  async function preview(clearCancelled = false) {
    await options.prepare(current.project.id);
    const noticeIds = clearCancelled ? [] : [...current.selected.keys()];
    const stepTargets = Object.fromEntries(noticeIds.map(id => [id, current.stepTargets.get(id)])
      .filter(([, key]) => current.targets.some(target => target.key === key)));
    current.preview = await request('preview', { noticeIds, source: current.loadedSource, stepTargets, clearCancelled });
    render();
    document.getElementById('st-sync-title').setAttribute('tabindex', '-1');
    document.getElementById('st-sync-title').focus();
  }

  async function apply(form) {
    if (!form.reportValidity()) return;
    const mappings = Object.create(null);
    for (const choice of form.querySelectorAll('[data-st-sync-person]')) {
      const byRole = mappings[choice.dataset.stSyncPerson] ||= Object.create(null);
      const byName = byRole[choice.dataset.role] ||= Object.create(null);
      byName[choice.dataset.name] = choice.value === 'new' ? null : choice.value;
    }
    const project = current.project.id;
    await options.prepare(project);
    const data = await request('apply', { token: current.preview.token, mappings });
    dialog().close();
    options.synced(project, data);
  }

  async function saveConnection(data) {
    let entered;
    try { entered = PocketCanbox.sourceAddress(String(data.get('url') || '').trim()); }
    catch { throw new Error('请输入有效的 ST 服务地址。'); }
    const sameSource = entered === current.connection.url;
    await options.saveConnection({
      url: entered, password: data.get('password') || (sameSource ? current.connection.password : ''),
      allowSelfSigned: sameSource && current.connection.allowSelfSigned
    }, current.connection.baseline);
    if (opener === 'settings') {
      dialog().close();
      options.notify('ST 服务设置已保存。');
    } else {
      const next = options.getConnection();
      if (current.connection.url !== next.url) {
        current.notices.clear();
        current.recommendations = [];
        current.selected.clear();
        current.targets = [];
        current.stepTargets.clear();
        current.canClearCancelled = false;
        current.loaded = false;
      }
      current.connection = next;
      current.password = next.password;
      current.mode = 'selection';
      render();
    }
  }

  function select(notice, checked) {
    if (checked && notice.selectable) current.selected.set(notice.id, notice);
    else current.selected.delete(notice.id);
  }

  function groupNotices(button) {
    const group = button.closest('.st-sync-recommendation');
    return [...group.querySelectorAll('[data-st-sync-notice]')]
      .map(input => current.notices.get(input.dataset.stSyncNotice)).filter(notice => notice?.selectable);
  }

  function changeSelectionMode(mode) {
    current.selectionMode = mode;
    for (const button of dialog().querySelectorAll('[data-st-sync-mode]')) {
      button.setAttribute('aria-pressed', String(button.dataset.stSyncMode === mode));
    }
    renderDates();
  }

  async function disconnect() {
    const id = current.project.id;
    const topic = await options.prepare(id);
    const response = await request('disconnect', { topicVersion: Number(topic._version || 0), topicEpoch: topic._syncEpoch ?? null });
    dialog().close();
    options.synced(id, response, '已解除 ST 通告绑定，拍摄日期和人员名单已保留。');
  }

  document.addEventListener('click', event => {
    const entry = event.target.closest('[data-st-sync-open]');
    if (entry) return open(entry.dataset.stSyncOpen, entry);
    if (!current || current.busy) return;
    const mode = event.target.closest('[data-st-sync-mode]');
    if (mode) return changeSelectionMode(mode.dataset.stSyncMode);
    const button = event.target.closest('[data-st-sync-action]');
    if (!button) return;
    switch (button.dataset.stSyncAction) {
      case 'close': return dialog().close();
      case 'disconnect': return busy('正在解除 ST 通告绑定…', disconnect);
      case 'configure':
        current.mode = 'settings';
        current.connection.password = current.password;
        return render();
      case 'people-only': return busy('正在读取项目人员…', async () => {
        const { project, from, to, password } = current;
        await PocketStaffUI.openPersonnelImport(project.id, { date: from === to ? from : undefined, password });
        dialog().close();
      });
      case 'return':
        current.mode = 'selection';
        return render();
      case 'back':
        current.preview = undefined;
        return render();
      case 'remove': {
        current.selected.delete(button.dataset.notice);
        updateSelections();
        document.getElementById('st-sync-selection-count').focus();
        return;
      }
      case 'select-group':
        for (const notice of groupNotices(button)) select(notice, true);
        updateSelections();
        if (button.disabled) document.getElementById('st-sync-days').focus({ preventScroll: true });
        return;
      case 'clear-cancelled': return busy('正在核对已取消的通告…', () => preview(true));
      case 'preview': {
        const missing = [...dialog().querySelectorAll('[data-st-sync-target]')].find(input => !input.value);
        if (missing) {
          missing.closest('details').open = true;
          missing.focus();
          missing.reportValidity();
          return;
        }
        return busy('正在核对日期和人员…', preview);
      }
    }
  });

  document.addEventListener('submit', event => {
    const { target: form } = event;
    if (!form.dataset.stSyncForm || !current) return;
    event.preventDefault();
    if (form.dataset.stSyncForm === 'apply') return busy('正在保存通告、拍摄日期和人员…', () => apply(form));
    const data = new FormData(form);
    if (form.dataset.stSyncForm === 'notices') return busy('正在读取通告…', () => load(data));
    if (form.dataset.stSyncForm === 'connection') return busy('正在保存连接…', () => saveConnection(data));
  });

  document.addEventListener('change', event => {
    if (!current?.loaded || current.busy) return;
    const { target } = event;
    if (target.dataset.stSyncTarget) {
      current.stepTargets.set(target.dataset.stSyncTarget, target.value);
    } else if (target.dataset.stSyncNotice) {
      const notice = current.notices.get(target.dataset.stSyncNotice);
      select(notice, target.checked);
      updateSelections();
    } else if (target.dataset.stSyncDay) {
      for (const checkbox of target.closest('.st-sync-day').querySelectorAll('[data-st-sync-notice]')) {
        const notice = current.notices.get(checkbox.dataset.stSyncNotice);
        if (notice.selectable) select(notice, target.checked);
      }
      updateSelections();
    }
  });

  document.addEventListener('input', ({ target }) => {
    if (!current || current.busy) return;
    if (target.hasAttribute('data-st-sync-filter')) {
      current.filter = target.value.trim();
      renderDates();
    } else if (target.form?.dataset.stSyncForm === 'notices') {
      if (target.name === 'password') current.password = target.value;
      if (target.name === 'from' && PocketSchedule.validDate(target.value)) current.from = target.value;
      if (target.name === 'to' && PocketSchedule.validDate(target.value)) current.to = target.value;
    }
  });

  return {
    init(callbacks) { options = callbacks; },
    button(project) {
      const refs = project.canboxImport?.sourceRefs;
      const hasBindings = boundNotices(project).length || (Array.isArray(refs) && refs.some(ref =>
        typeof ref === 'string' && ref.startsWith('notice:')));
      const label = hasBindings ? '核对并同步 ST 通告' : '绑定 ST 通告并同步';
      return `<button type="button" class="editor-button primary-action" data-st-sync-open="selection"
        data-project="${escape(project.id)}" aria-haspopup="dialog">${label}</button>`;
    },
    boundDetails(project) {
      const notices = boundNotices(project);
      if (!notices.length) return '';
      return `<details id="bound-canbox" class="accordion-row" data-remember>
        <summary class="accordion-row__title">
          <span class="accordion-row__label">已绑定 ST 通告</span><span class="accordion-row__meta">${notices.length} 条</span>
        </summary>
        <ul class="st-sync-bound-list">${notices.map(notice => `<li>
          <strong>${escape(dayLabel(notice.date))} · ${escape(notice.label)}</strong>
          <span class="workflow-help">${escape([[notice.startTime, notice.endTime].filter(Boolean).join('–'),
            notice.location, project.productionSteps?.find(step => step.key === notice.stepKey)?.name,
            statusLabel(notice), notice.laodao === true && PocketSchedule.confirmedNotice(notice) ? '老刀出镜' : '']
            .filter(Boolean).join(' · '))}</span>
        </li>`).join('')}</ul>
        <button type="button" class="editor-button" data-st-sync-open="disconnect" data-project="${escape(project.id)}"
          aria-haspopup="dialog">解除 ST 通告绑定</button>
      </details>`;
    }
  };
})();
