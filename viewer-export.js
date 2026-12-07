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
    const button = document.getElementById('export-view-image');
    const dialog = document.getElementById('export-image-dialog');
    const scope = document.getElementById('export-image-scope');
    const status = document.getElementById('export-image-status');
    const form = dialog.querySelector('form');
    const start = form.elements.namedItem('from');
    const end = form.elements.namedItem('to');
    const submit = form.querySelector('[type=submit]');
    let opening = 0;
    let exporting = false;

    function showScope(items) {
      scope.textContent = projectScoped && items.length
        ? '仅导出 · ' + items[0].title
        : '当前筛选 · ' + items.length + ' 个项目';
      submit.disabled = exporting || !items.length;
    }

    button.addEventListener('click', () => {
      const items = projects();
      opening++;
      if (!start.value || !end.value) {
        [start.value, end.value] = defaultDates(items, projectScoped);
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
      exporting = true;
      submit.disabled = true;
      status.textContent = '正在绘制排期表…';
      try {
        const events = W.events(items, from, to, true);
        const png = await renderer.render({ start: from, end: to, topics: items, events });
        if (!dialog.open || request !== opening) return;

        const name = projectScoped ? items[0].title.replace(/[\\/:*?"<>|]/g, '-') : '全部筛选项目';
        download(png, [ 'Pocket OS', name, from, to ].join('_') + '.png');
        status.textContent = '排期表 PNG 已生成。';
      } catch (error) {
        if (dialog.open && request === opening) status.textContent = error.message || '图片生成失败，请重试。';
      } finally {
        exporting = false;
        showScope(projects());
      }
    });
  }

  return { bind };
})();
