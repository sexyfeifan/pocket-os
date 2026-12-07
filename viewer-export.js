'use strict';
const PocketScheduleImageExport = (() => {
  const S = PocketSchedule;
  const W = PocketWorkflow;
  const T = PocketTimeline;

  function download(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function openPreview() {
    const tab = window.open('/schedule-preview', '_blank');
    if (!tab) throw new Error('浏览器拦截了新页面。请允许弹出窗口，或点击「下载 PNG」。');

    const origin = window.location.origin;
    const ready = new Promise(resolve => {
      const timer = setTimeout(() => finish(false), 12000);
      function finish(success) {
        clearTimeout(timer);
        window.removeEventListener('message', receive);
        resolve(success);
      }
      function receive(event) {
        if (event.source === tab && event.origin === origin && event.data?.type === 'pocket-schedule-preview-ready') finish(true);
      }
      window.addEventListener('message', receive);
    });

    return async message => {
      if (tab.closed) throw new Error('预览页已关闭，请重新打开。');
      if (!(await ready) || tab.closed) throw new Error('预览页连接失败，请重新打开或下载 PNG。');
      tab.postMessage(message, origin);
    };
  }

  function fullDates(projects) {
    const dated = W.events(projects, '0001-01-01', '9999-12-31', true);
    const scheduled = dated.filter(event => !event.note);
    for (const { publishDate } of projects) {
      if (S.validDate(publishDate)) scheduled.push({ start: publishDate, end: publishDate });
    }
    const bounds = T.bounds(scheduled.length ? scheduled : dated);
    if (bounds) return [bounds.first, bounds.last];
    const today = W.day();
    return [today, today];
  }

  function exportEvents(projects, from, to, complete) {
    const events = W.events(projects, from, to, true);
    if (complete) {
      for (const project of projects) {
        for (const step of project.productionSteps || []) {
          if (S.ranges(step).length) continue;
          const status = W.stepState(project, step);
          events.push({ topicId: project.id, key: step.key, name: step.name, undated: true,
            start: '', end: '', status, statusLabel: W.stateLabels[status] });
        }
      }
    }
    return events;
  }

  function bind({ projects, projectScoped, projectById, staff }) {
    const dialog = document.getElementById('export-image-dialog');
    const scope = document.getElementById('export-image-scope');
    const status = document.getElementById('export-image-status');
    const form = dialog.querySelector('form');
    const start = form.elements.namedItem('from');
    const end = form.elements.namedItem('to');
    const layout = form.elements.namedItem('layout');
    const staffOption = form.querySelector('[data-export-staff]');
    const staffCheckbox = form.elements.namedItem('includeStaff');
    const downloads = document.getElementById('export-image-files');
    const actions = form.querySelectorAll('button[name=action]');
    let defaults;
    let presetDates;
    let selectedProject;
    let opening = 0;
    let exporting = false;
    let downloadUrls = [];

    function currentProjects() {
      if (!selectedProject) return projects();
      const project = projectById?.(selectedProject);
      return project ? [project] : [];
    }

    function scoped() { return Boolean(selectedProject) || projectScoped(); }

    function updateOptions() {
      if (staffOption) staffOption.hidden = !staff || layout.value !== 'panorama';
    }

    function clearDownloads() {
      downloadUrls.forEach(url => URL.revokeObjectURL(url));
      downloadUrls = [];
      if (downloads) { downloads.replaceChildren(); downloads.hidden = true; }
    }

    function showDownloads(files) {
      for (const [index, file] of files.entries()) {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(file.blob);
        downloadUrls.push(link.href);
        link.download = file.filename;
        link.textContent = `下载第 ${index + 1} 张 PNG`;
        downloads.append(link);
      }
      downloads.hidden = false;
    }

    function scopeText(items) {
      return scoped() && items.length ? '仅导出 · ' + items[0].title : '当前筛选 · ' + items.length + ' 个项目';
    }

    function showScope(items) {
      scope.textContent = scopeText(items);
      actions.forEach(button => { button.disabled = exporting || !items.length; });
    }

    document.addEventListener('click', event => {
      const trigger = event.target.closest('#export-view-image, [data-schedule-image-export]');
      if (!trigger || dialog.open) return;
      clearDownloads();
      selectedProject = trigger.dataset.scheduleImageProject;
      const items = currentProjects();
      opening++;
      defaults = fullDates(items);
      const from = trigger.dataset.scheduleImageFrom, to = trigger.dataset.scheduleImageTo;
      presetDates = S.validDate(from) && S.validDate(to) && from <= to ? [from, to] : null;
      [start.value, end.value] = presetDates || defaults;
      const preferred = trigger.dataset.scheduleImageLayout;
      layout.value = ['panorama', 'calendar-week', 'calendar-month'].includes(preferred) ? preferred : 'table';
      if (staffCheckbox) staffCheckbox.checked = false;
      updateOptions();
      showScope(items);
      status.textContent = items.length ? '' : '当前没有可导出的项目。请检查搜索或筛选条件。';
      dialog.showModal();
    });
    dialog.querySelector('[data-image-close]').addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', clearDownloads);
    layout.addEventListener('change', updateOptions);

    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (exporting) return;
      const items = currentProjects();
      showScope(items);
      if (!items.length) {
        status.textContent = '当前没有可导出的项目。请检查搜索或筛选条件。';
        return;
      }
      const bounds = fullDates(items);
      if (!presetDates && start.value === defaults[0] && end.value === defaults[1]) {
        defaults = bounds;
        [start.value, end.value] = defaults;
      }
      const from = start.value;
      const to = end.value;
      if (!S.validDate(from) || !S.validDate(to) || to < from) {
        status.textContent = '请选择有效日期，结束日期不能早于开始日期。';
        return;
      }
      const format = layout.value;
      const panorama = format === 'panorama';
      const calendar = format === 'calendar-week' || format === 'calendar-month';
      const includeStaff = panorama && staff && staffCheckbox?.checked;
      const renderer = panorama ? window.PocketSchedulePanorama : calendar ? window.PocketScheduleCalendar : window.PocketScheduleImage;
      if (!renderer) {
        status.textContent = '图片组件加载失败，请刷新后重试。';
        return;
      }

      const request = opening;
      const wantsPreview = event.submitter?.value !== 'download';
      const exportScope = scopeText(items);
      const name = scoped() ? items[0].title.replace(/[\\/:*?"<>|]/g, '-') : '全部筛选项目';
      const label = { panorama: includeStaff ? '连续时间轴_含工作人员' : '连续时间轴', 'calendar-week': '周历', 'calendar-month': '月历' }[format];
      const basename = ['Pocket OS', label, name, from, to].filter(Boolean).join('_');
      let sendPreview;
      exporting = true;
      clearDownloads();
      showScope(items);
      status.textContent = '正在绘制排期表…';
      try {
        // Open within the form gesture so mobile browsers allow the preview tab.
        if (wantsPreview) sendPreview = openPreview();
        const events = exportEvents(items, from, to, from <= bounds[0] && to >= bounds[1]);
        const personnel = includeStaff ? await staff(items, from, to) : undefined;
        const result = await renderer.render({ start: from, end: to, topics: items, events, personnel, today: W.day(), mode: format === 'calendar-week' ? 'week' : 'month' });
        const images = Array.isArray(result) ? result : [result];
        if (!images.length) throw new Error('所选日期内无法生成图片。');
        const files = images.map((blob, index) => ({ blob, filename: basename + (images.length > 1 ? '_' + String(index + 1).padStart(2, '0') : '') + '.png' }));
        if (sendPreview) await sendPreview({ type: 'pocket-schedule-preview-result', ...files[0], files, scope: exportScope, from, to, layout: format });
        else if (dialog.open && request === opening) {
          if (files.length === 1) download(files[0].blob, files[0].filename);
          else showDownloads(files);
        }
        if (dialog.open && request === opening) status.textContent = wantsPreview ? '排期表已在新页打开。' : files.length > 1 ? `已生成 ${files.length} 张日历图片，可按页下载。` : '排期表 PNG 已生成。';
      } catch (error) {
        const message = error.message || '图片生成失败，请重试。';
        if (dialog.open && request === opening) status.textContent = message;
        if (sendPreview) await sendPreview({ type: 'pocket-schedule-preview-error', message }).catch(() => {});
      } finally {
        exporting = false;
        showScope(currentProjects());
      }
    });
  }

  return { bind };
})();
