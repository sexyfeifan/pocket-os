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

  function defaultDates(projects, projectScoped) {
    if (projectScoped) {
      const scheduled = W.events(projects, '0001-01-01', '9999-12-31', true).filter(event => !event.note);
      const bounds = T.bounds(scheduled);
      if (bounds) return [bounds.first, bounds.last];
    }
    const today = W.day();
    return [today, T.add(today, 13)];
  }

  function bind({ projects, projectScoped }) {
    const dialog = document.getElementById('export-image-dialog');
    const scope = document.getElementById('export-image-scope');
    const status = document.getElementById('export-image-status');
    const form = dialog.querySelector('form');
    const start = form.elements.namedItem('from');
    const end = form.elements.namedItem('to');
    const actions = form.querySelectorAll('button[name=action]');
    let scopeKey;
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
      if (!event.target.closest('#export-view-image, [data-schedule-image-export]') || dialog.open) return;
      const items = projects();
      const scoped = projectScoped();
      const key = scoped ? 'project:' + (items[0]?.id || '') : 'workbench';
      opening++;
      if (key !== scopeKey || !start.value || !end.value) {
        [start.value, end.value] = defaultDates(items, scoped);
        scopeKey = key;
      }
      showScope(items);
      status.textContent = items.length ? '' : '当前没有可导出的项目。请检查搜索或筛选条件。';
      dialog.showModal();
    });
    dialog.querySelector('[data-image-close]').addEventListener('click', () => dialog.close());

    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (exporting) return;
      const from = start.value;
      const to = end.value;
      if (!S.validDate(from) || !S.validDate(to) || to < from) {
        status.textContent = '请选择有效日期，结束日期不能早于开始日期。';
        return;
      }
      const renderer = typeof PocketScheduleImage === 'undefined' ? null : PocketScheduleImage;
      if (!renderer) {
        status.textContent = '图片组件加载失败，请刷新后重试。';
        return;
      }
      const items = projects();
      showScope(items);
      if (!items.length) {
        status.textContent = '当前没有可导出的项目。请检查搜索或筛选条件。';
        return;
      }

      const request = opening;
      const wantsPreview = event.submitter?.value !== 'download';
      const exportScope = scopeText(items);
      const name = projectScoped() ? items[0].title.replace(/[\\/:*?"<>|]/g, '-') : '全部筛选项目';
      const filename = ['Pocket OS', name, from, to].join('_') + '.png';
      let sendPreview;
      exporting = true;
      showScope(items);
      status.textContent = '正在绘制排期表…';
      try {
        // Open within the form gesture so mobile browsers allow the preview tab.
        if (wantsPreview) sendPreview = openPreview();
        const events = W.events(items, from, to, true);
        const png = await renderer.render({ start: from, end: to, topics: items, events });
        if (sendPreview) await sendPreview({ type: 'pocket-schedule-preview-result', blob: png, filename, scope: exportScope, from, to });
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
