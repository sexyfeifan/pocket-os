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

  function bind({ projects, projectScoped }) {
    const dialog = document.getElementById('export-image-dialog');
    const scope = document.getElementById('export-image-scope');
    const status = document.getElementById('export-image-status');
    const form = dialog.querySelector('form');
    const start = form.elements.namedItem('from');
    const end = form.elements.namedItem('to');
    const layout = form.elements.namedItem('layout');
    const actions = form.querySelectorAll('button[name=action]');
    let defaults;
    let opening = 0;
    let exporting = false;

    function scopeText(items) {
      return projectScoped() && items.length ? '仅导出 · ' + items[0].title : '当前筛选 · ' + items.length + ' 个项目';
    }

    function showScope(items) {
      scope.textContent = scopeText(items);
      actions.forEach(button => { button.disabled = exporting || !items.length; });
    }

    document.addEventListener('click', event => {
      const trigger = event.target.closest('#export-view-image, [data-schedule-image-export]');
      if (!trigger || dialog.open) return;
      const items = projects();
      opening++;
      defaults = fullDates(items);
      [start.value, end.value] = defaults;
      layout.value = trigger.dataset.scheduleImageLayout === 'panorama' ? 'panorama' : 'table';
      showScope(items);
      status.textContent = items.length ? '' : '当前没有可导出的项目。请检查搜索或筛选条件。';
      dialog.showModal();
    });
    dialog.querySelector('[data-image-close]').addEventListener('click', () => dialog.close());

    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (exporting) return;
      const items = projects();
      showScope(items);
      if (!items.length) {
        status.textContent = '当前没有可导出的项目。请检查搜索或筛选条件。';
        return;
      }
      const bounds = fullDates(items);
      if (start.value === defaults[0] && end.value === defaults[1]) {
        defaults = bounds;
        [start.value, end.value] = defaults;
      }
      const from = start.value;
      const to = end.value;
      if (!S.validDate(from) || !S.validDate(to) || to < from) {
        status.textContent = '请选择有效日期，结束日期不能早于开始日期。';
        return;
      }
      const panorama = layout.value === 'panorama';
      const renderer = panorama ? window.PocketSchedulePanorama : window.PocketScheduleImage;
      if (!renderer) {
        status.textContent = '图片组件加载失败，请刷新后重试。';
        return;
      }

      const request = opening;
      const wantsPreview = event.submitter?.value !== 'download';
      const exportScope = scopeText(items);
      const name = projectScoped() ? items[0].title.replace(/[\\/:*?"<>|]/g, '-') : '全部筛选项目';
      const parts = panorama ? ['Pocket OS', '连续时间轴', name] : ['Pocket OS', name];
      const filename = [...parts, from, to].join('_') + '.png';
      let sendPreview;
      exporting = true;
      showScope(items);
      status.textContent = '正在绘制排期表…';
      try {
        // Open within the form gesture so mobile browsers allow the preview tab.
        if (wantsPreview) sendPreview = openPreview();
        const events = exportEvents(items, from, to, from <= bounds[0] && to >= bounds[1]);
        const png = await renderer.render({ start: from, end: to, topics: items, events, today: W.day() });
        if (sendPreview) await sendPreview({ type: 'pocket-schedule-preview-result', blob: png, filename, scope: exportScope, from, to, layout: panorama ? 'panorama' : 'table' });
        else if (dialog.open && request === opening) download(png, filename);
        if (dialog.open && request === opening) status.textContent = wantsPreview ? '排期表已在新页打开。' : '排期表 PNG 已生成。';
      } catch (error) {
        const message = error.message || '图片生成失败，请重试。';
        if (dialog.open && request === opening) status.textContent = message;
        if (sendPreview) await sendPreview({ type: 'pocket-schedule-preview-error', message }).catch(() => {});
      } finally {
        exporting = false;
        showScope(projects());
      }
    });
  }

  return { bind };
})();
