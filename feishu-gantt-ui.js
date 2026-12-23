/* global flushSave, _dirtyTopics, _settingsDirty, _topicConflicts, savingPromise */
var PocketFeishuGantt = (() => {
  'use strict';

  const api = '/api/integrations/feishu-gantt';
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char =>
    ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[char]));
  const dateTime = new Intl.DateTimeFormat('zh-CN', {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Shanghai'
  });
  const fieldTypes = { text:'文本', datetime:'日期', person:'人员', link:'关联', formula:'公式',
    2:'数字', 3:'单选', 4:'多选', 7:'复选框', 15:'超链接', 17:'附件', 19:'查找引用', 22:'地理位置' };
  const triggers = { manual:'立即同步', event:'飞书事件', poll:'定期补查', initial:'绑定并同步', bindings:'绑定并同步' };
  let dialog, content, notice, session;

  function button(action, label, { primary = false, disabled = false } = {}) {
    return `<button type="button" class="editor-button${primary ? ' gantt-sync-primary' : ''}" data-gantt-action="${action}"${disabled ? ' disabled' : ''}>${label}</button>`;
  }

  async function request(route, body) {
    const response = await fetch(api + route, {
      cache: 'no-store',
      ...(body === undefined ? {} : {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
      })
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) throw new Error(data?.error || '无法读取同步服务，请检查管理员登录和网络连接。');
    return data;
  }

  async function settleEditor() {
    await flushSave();
    if (_dirtyTopics.size || _settingsDirty || _topicConflicts.size || savingPromise) {
      throw new Error('请先处理工作台待保存的改动与同步冲突。');
    }
  }

  function setNotice(message, error = false) {
    notice.role = error ? 'alert' : 'status';
    notice.classList.toggle('gantt-sync-error', error);
    notice.textContent = message;
  }

  function mount() {
    if (dialog) return;
    dialog = document.createElement('dialog');
    dialog.id = 'feishu-gantt-dialog';
    dialog.className = 'workflow-review form-dialog gantt-sync-dialog';
    dialog.setAttribute('aria-labelledby', 'gantt-sync-title');
    dialog.innerHTML = `<header class="form-heading">
      <h2 id="gantt-sync-title">飞书甘特图同步</h2>
      ${button('close', '关闭')}
    </header><p class="gantt-sync-notice" role="status" aria-live="polite"></p><div class="gantt-sync-content"></div>`;
    content = dialog.querySelector('.gantt-sync-content');
    notice = dialog.querySelector('.gantt-sync-notice');
    dialog.addEventListener('close', () => { if (!dialog.open) session = undefined; });
    dialog.addEventListener('cancel', event => { if (session?.writing) event.preventDefault(); });
    dialog.addEventListener('click', event => {
      const action = event.target.closest('[data-gantt-action]')?.dataset.ganttAction;
      if (action) dispatch(action);
    });
    dialog.addEventListener('change', event => {
      const action = event.target.closest('[data-gantt-choice]');
      if (action) updateTarget(action);
      if (session?.preview) updateCount();
    });
    dialog.addEventListener('input', event => {
      if (!event.target.matches('[data-gantt-search]')) return;
      const query = event.target.value.trim().toLowerCase();
      for (const row of content.querySelectorAll('[data-gantt-project]')) {
        row.hidden = !row.dataset.ganttSearchText.includes(query);
      }
      updateCount();
    });
    document.body.append(dialog);
  }

  async function open() {
    mount();
    if (dialog.open) return;
    session = {};
    content.innerHTML = button('refresh', '刷新状态');
    dialog.showModal();
    await dispatch('refresh');
  }

  function sourceHtml(source) {
    return `<dl class="gantt-sync-source">
      <dt>${escape(source.baseName)}</dt><dd><code>${escape(source.baseId)}</code></dd>
      <dt>${escape(source.projectTableName)}</dt><dd><code>${escape(source.projectTableId)}</code></dd>
      <dt>${escape(source.sceneTableName)}</dt><dd><code>${escape(source.sceneTableId)}</code></dd>
    </dl>`;
  }

  function fieldsHtml(fields) {
    if (!fields) return '';
    return `<details class="gantt-sync-details" open>
      <summary>已读取字段和关联</summary>
      ${[['数据表', fields.projects], ['拍摄场次', fields.scenes]].map(([label, rows]) => `<div class="gantt-sync-field-table">
        <table><caption>${label}</caption><thead><tr><th scope="col">字段名称</th><th scope="col">字段 ID</th><th scope="col">类型</th></tr></thead>
        <tbody>${rows.map(field => `<tr><td>${escape(field.name)}</td><td><code>${escape(field.id)}</code></td>
          <td>${escape(fieldTypes[field.type] || field.type)}${field.typeCode != null ? ` <code>(${escape(field.typeCode)})</code>` : ''}${field.linkTableId ? `<br><code>${escape(field.linkTableId)}</code>` : ''}</td></tr>`).join('')}</tbody></table>
      </div>`).join('')}
    </details>`;
  }

  function resultHtml(result) {
    if (!result) return '<p class="workflow-help">暂无执行记录。</p>';
    const when = new Date(result.at);
    const timestamp = Number.isFinite(when.getTime()) ? dateTime.format(when) : '';
    const label = `${result.ok ? '同步成功' : '同步失败'} · ${triggers[result.trigger] || '同步'}${timestamp ? ' · ' + timestamp : ''}`;
    return `<p class="${result.ok ? '' : 'gantt-sync-error'}">${escape(label)}</p>` + (result.ok
      ? `<p class="workflow-help">新建 ${Number(result.created || 0)} 个 · 更新 ${Number(result.updated || 0)} 个 · 无变化 ${Number(result.unchanged || 0)} 个 · 来源缺失 ${Number(result.missing || 0)} 个</p>${warningsHtml(result.warnings)}`
      : `<p class="workflow-help">${escape(result.error)}</p>`);
  }

  function warningsHtml(warnings) {
    return warnings?.length ? `<div class="gantt-sync-error"><ul>${warnings.map(line => `<li>${escape(line)}</li>`).join('')}</ul></div>` : '';
  }

  function showStatus(current) {
    const { status, connection } = current;
    const ready = status.configured && status.initialized && !status.running;
    const lastSuccess = new Date(status.lastSuccess?.at);
    content.innerHTML = `<section class="gantt-sync-section">
      <h3>飞书来源</h3>
      ${sourceHtml(status.source)}
      <p class="workflow-help">按「所属项目」关联拍摄场次。日期使用 Asia/Shanghai。凭证从 Docker 环境读取。</p>
      <div class="gantt-sync-actions">${button('connection', '测试连接', { disabled: !status.configured })}</div>
      ${fieldsHtml(connection?.fields)}
    </section>
    <section class="gantt-sync-section">
      <h3>同步设置</h3>
      <dl class="gantt-sync-source">
        <dt>自动同步</dt><dd>${status.running ? '同步中' : status.enabled ? '已启用' : '已关闭'}</dd>
        <dt>同步范围</dt><dd>${!status.initialized ? '待首次确认' : status.scope === 'all' ? '所选项目及飞书后续新增' : '已选择的项目'}</dd>
        <dt>飞书事件</dt><dd>${status.eventConfigured ? '接收接口已配置' : '待配置'}</dd>
        <dt>断线补查</dt><dd>每 ${Number(status.intervalMinutes)} 分钟</dd>
        <dt>下次补查</dt><dd>${status.enabled && status.nextPollAt && Number.isFinite(new Date(status.nextPollAt).getTime())
          ? escape(dateTime.format(new Date(status.nextPollAt))) : status.enabled ? '待计算' : '自动同步已关闭'}</dd>
      </dl>
      <div class="gantt-sync-actions">
        <label class="form-field">断线补查间隔（分钟）
          <input class="form-control" type="number" min="1" max="1440" step="1" inputmode="numeric"
            data-gantt-interval value="${Number(status.intervalMinutes)}">
        </label>
        ${button('interval', '保存补查间隔', { disabled: status.running })}
      </div>
      <p class="workflow-help">保存后立即重新计时，并保存到同步设置。范围 1–1440 分钟。</p>
      ${!status.configured ? '<p class="gantt-sync-error">飞书应用凭证尚未配置。配置 Docker 环境后重启 Pocket OS。</p>' : ''}
      <p class="workflow-help">同步只读取飞书。飞书新建项目的排期默认公开，岗位姓名和拍摄地仅在授权工作台可见。绑定已有项目时沿用原有可见范围。</p>
      <div class="gantt-sync-actions">
        ${button('preview', status.initialized ? '预览及管理同步范围' : '首次同步预览', { primary: true, disabled: !status.configured || status.running })}
        ${button(status.enabled ? 'disable' : 'enable', status.enabled ? '关闭自动同步' : '启用自动同步', { disabled: !status.enabled && !ready })}
        ${button('sync', '立即同步', { disabled: !ready })}
      </div>
    </section>
    <section class="gantt-sync-section">
      <div class="gantt-sync-heading"><h3>最近结果</h3>${button('refresh', '刷新状态')}</div>
      ${resultHtml(status.lastResult)}
      ${status.lastResult?.ok === false && Number.isFinite(lastSuccess.getTime())
        ? `<p class="workflow-help">上次成功 · ${escape(dateTime.format(lastSuccess))}</p>` : ''}
      <details class="gantt-sync-details"><summary>项目绑定 (${status.bindings.length})</summary>
        ${status.bindings.length ? `<ul class="gantt-sync-bindings">${status.bindings.map(({ recordId, title, inScope }) => `<li>${escape(title)} <code>${escape(recordId)}</code>${inScope === false ? ' · 已排除' : ''}</li>`).join('')}</ul>` : '<p class="workflow-help">暂无绑定。</p>'}
      </details>
    </section>`;
  }

  function dateRange(range) {
    if (!range?.start) return '';
    return range.end && range.start !== range.end ? `${range.start} 至 ${range.end}` : range.start;
  }

  function projectDetails(project) {
    const ordered = [
      ...project.stages.map(stage => ({ ...stage, dates: dateRange(stage) })),
      ...project.scenes.map(scene => ({ key: 'fg_scene_' + scene.recordId, name: scene.name,
        dates: [dateRange(scene), scene.location].filter(Boolean).join(' · ') })),
      { name: '老刀出镜', dates: dateRange(project.appearance) }
    ].sort((a, b) => (PocketNodeOrder.milestoneRank(a) ?? Infinity) - (PocketNodeOrder.milestoneRank(b) ?? Infinity));
    const rows = [
      ...ordered.map(({ name, dates }) => [name, dates]),
      ...Object.entries(project.people).map(([role, people]) => [role, people.join('、')])
    ].filter(([, value]) => value);
    return rows.length ? `<details class="gantt-sync-project-details"><summary>查看节点、场次和人员</summary>
      <dl class="gantt-sync-source">${rows.map(([label, value]) => `<dt>${escape(label)}</dt><dd>${escape(value)}</dd>`).join('')}</dl></details>` : '';
  }

  function showPreview(current) {
    const { preview, status } = current;
    const existing = new Map(status.bindings.map(({ topicId, title }) => [topicId, title]));
    const targets = new Map(preview.targets.map(target => [target.id, target.title]));
    content.innerHTML = `<section class="gantt-sync-section">
      <h3>${status.initialized ? '绑定与同步范围' : '首次同步预览'}</h3>
      <label class="form-field">同步范围<select class="form-control" data-gantt-scope>
        <option value="selected"${preview.scope === 'all' ? '' : ' selected'}>仅同步所选项目</option>
        <option value="all"${preview.scope === 'all' ? ' selected' : ''}>同时纳入飞书后续新增项目</option>
      </select></label>
      <p class="workflow-help">现有飞书记录需要选择新建、绑定或排除。排除原有绑定会暂停跟进，保留项目与绑定。</p>
      ${warningsHtml(preview.warnings)}
      <label class="form-field">查找飞书项目<input type="search" class="form-control" data-gantt-search placeholder="项目名或记录 ID"></label>
      <p class="workflow-help" data-gantt-count aria-live="polite"></p>
      <div class="gantt-sync-projects">${preview.projects.map((project, i) => {
        const id = escape(project.recordId), title = escape(project.title);
        const boundTitle = existing.get(project.boundTopicId) || targets.get(project.boundTopicId);
        const suggestedTitle = targets.get(project.suggestedTopicId);
        const scheduled = [project.publishDate ? `发布 ${project.publishDate}` : '', project.location].filter(Boolean).join(' · ');
        return `<article class="gantt-sync-project" data-gantt-project="${id}" data-gantt-search-text="${escape(`${project.title} ${project.recordId}`.toLowerCase())}">
          <h4>${title}</h4><p class="workflow-help"><code>${id}</code>${scheduled ? ` · ${escape(scheduled)}` : ''}</p>
          ${project.boundTopicId ? `<p class="workflow-help">已绑定 · ${escape(boundTitle || project.boundTopicId)}</p>` : suggestedTitle ? `<p class="workflow-help">可能对应 · ${escape(suggestedTitle)}</p>` : ''}
          ${projectDetails(project)}
          <div class="form-grid gantt-sync-project-choice">
            <div class="form-field"><label for="gantt-sync-choice-${i}">同步操作</label><select id="gantt-sync-choice-${i}" class="form-control" data-gantt-choice>
              <option value="skip"${project.inScope && project.boundTopicId ? '' : ' selected'}>排除</option>
              ${project.boundTopicId ? `<option value="keep"${project.inScope ? ' selected' : ''}>同步已绑定项目</option>` : '<option value="create">新建 Pocket 项目</option><option value="bind">绑定已有 Pocket 项目</option>'}
            </select></div>
            ${project.boundTopicId ? '' : `<div class="form-field" data-gantt-target-label hidden><label for="gantt-sync-target-${i}">Pocket 项目</label><select id="gantt-sync-target-${i}" class="form-control" data-gantt-target></select></div>`}
          </div>
        </article>`;
      }).join('')}</div>
      ${preview.projects.length ? '' : '<p class="workflow-help">当前来源中没有项目。</p>'}
      <p class="workflow-help">确认后会同步飞书排期和人员。新建项目的排期默认公开，可在「项目设置 → 只读看板」改为仅工作台可见；已有项目沿用原有可见范围。Pocket 备注、状态、手工班底与 ST 通告继续独立保存。</p>
      <div class="form-actions">${button('back', '返回设置')}${button('apply', '确认范围并同步', { primary: true })}</div>
    </section>`;
    updateCount();
  }

  function updateTarget(action) {
    const label = action.closest('[data-gantt-project]').querySelector('[data-gantt-target-label]');
    if (!label) return;
    label.hidden = action.value !== 'bind';
    const select = label.querySelector('select');
    if (!label.hidden && !select.options.length) {
      select.innerHTML = '<option value="">请选择 Pocket 项目</option>' + session.preview.targets.map(target =>
        `<option value="${escape(target.id)}">${escape([target.title, target.projectCode].filter(Boolean).join(' · '))}</option>`).join('');
    }
  }

  function updateCount() {
    const rows = [...content.querySelectorAll('[data-gantt-project]')];
    const selected = rows.filter(row => row.querySelector('[data-gantt-choice]').value !== 'skip').length;
    const shown = rows.filter(row => !row.hidden).length;
    content.querySelector('[data-gantt-count]').textContent = `显示 ${shown} 个项目 · 已纳入 ${selected} 个`;
  }

  function choices() {
    const used = new Set();
    return [...content.querySelectorAll('[data-gantt-project]')].map(row => {
      const action = row.querySelector('[data-gantt-choice]').value;
      const choice = { action, recordId: row.dataset.ganttProject };
      if (action === 'bind') {
        const target = row.querySelector('[data-gantt-target]');
        if (!target.value || used.has(target.value)) {
          content.querySelector('[data-gantt-search]').value = '';
          for (const item of content.querySelectorAll('[data-gantt-project]')) item.hidden = false;
          updateCount();
          target.focus();
          throw new Error(target.value ? '每个 Pocket 项目只能绑定一条飞书记录。' : '请为选择绑定的记录指定 Pocket 项目。');
        }
        used.add(target.value);
        choice.topicId = target.value;
      }
      return choice;
    });
  }

  const pendingMessages = {
    refresh:'正在读取同步状态…', connection:'正在读取字段元数据…', preview:'正在读取飞书排期…',
    apply:'正在核对并同步已选择的项目…', sync:'正在同步…', enable:'正在启用自动同步…', disable:'正在关闭自动同步…',
    interval:'正在保存断线补查间隔…'
  };

  async function dispatch(action) {
    const current = session;
    if (!current) return;
    if (action === 'close') { if (!current.writing) dialog.close(); return; }
    if (current.busy) return;
    current.busy = true;
    current.writing = ['apply', 'sync', 'enable', 'disable', 'interval'].includes(action);
    dialog.setAttribute('aria-busy', 'true');
    const controls = [...content.querySelectorAll(':is(button,select,input):not(:disabled)')];
    const close = dialog.querySelector('[data-gantt-action="close"]');
    if (current.writing) close.disabled = true;
    try {
      // Validate choices before disabling the fields, so the invalid field can receive focus.
      const body = action === 'apply' ? { token: current.preview.token, choices: choices(), scope: content.querySelector('[data-gantt-scope]').value } : null;
      controls.forEach(control => { control.disabled = true; });
      setNotice(pendingMessages[action] || '');
      let message = '';
      switch (action) {
        case 'refresh': current.status = await request('/status'); break;
        case 'connection':
          current.connection = await request('/connection', {});
          message = '连接成功。已核对两张表的字段与关联。';
          break;
        case 'preview':
          await settleEditor();
          current.preview = await request('/preview', {});
          break;
        case 'back': current.preview = null; break;
        case 'apply':
          await settleEditor();
          current.status = await request('/bindings', body);
          current.preview = null;
          message = '已保存绑定和同步范围。';
          break;
        case 'sync':
          await settleEditor();
          current.status = await request('/sync', {});
          break;
        case 'enable': case 'disable':
          if (action === 'enable') await settleEditor();
          current.status = await request('/config', { enabled: action === 'enable' });
          break;
        case 'interval': {
          await settleEditor();
          const input = content.querySelector('[data-gantt-interval]');
          current.status = await request('/config', { intervalMinutes: Number(input?.value) });
          message = '已保存断线补查间隔。';
          break;
        }
      }
      if (session !== current) return;
      if (current.preview) showPreview(current); else showStatus(current);
      setNotice(message);
    } catch (error) {
      if (session === current && action === 'sync') {
        try {
          current.status = await request('/status');
          if (session === current) showStatus(current);
        } catch { /* Keep the last visible status if refreshing also fails. */ }
      }
      if (session === current) setNotice(error.message, true);
    } finally {
      if (session === current) {
        current.busy = current.writing = false;
        dialog.removeAttribute('aria-busy');
        close.disabled = false;
        controls.forEach(control => { control.disabled = false; });
      }
    }
  }

  return { open };
})();
