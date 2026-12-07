'use strict';
(() => {
  const button = document.getElementById('export-view-image');
  const status = document.getElementById('export-image-status');
  if (!button || !status) return;

  const scrollers = '.calendar-scroll,.timeline-scroll';
  let renderer;

  function loadRenderer() {
    if (typeof window.html2canvas === 'function') return Promise.resolve(window.html2canvas);
    if (!renderer) {
      renderer = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = '/html2canvas.min.js';
        const finish = success => {
          clearTimeout(timeout);
          script.remove();
          if (success && typeof window.html2canvas === 'function') resolve(window.html2canvas);
          else reject(new Error('图片组件加载失败，请重试。'));
        };
        const timeout = setTimeout(() => finish(false), 15_000);
        script.onload = () => finish(true);
        script.onerror = () => finish(false);
        document.head.appendChild(script);
      }).catch(error => {
        renderer = undefined;
        throw error;
      });
    }
    return renderer;
  }

  function restoreScroll(root, positions) {
    root.querySelectorAll(scrollers).forEach((element, index) => {
      element.scrollLeft = positions[index].x;
      element.scrollTop = positions[index].y;
    });
  }

  function snapshot(source, title) {
    const stage = document.createElement('div');
    stage.setAttribute('aria-hidden', 'true');
    stage.inert = true;
    stage.style.cssText = 'position:fixed;left:-20000px;top:0;padding:16px;display:grid;gap:12px';
    stage.style.width = (source.getBoundingClientRect().width + 32) + 'px';
    const background = getComputedStyle(document.body).backgroundColor;
    stage.style.backgroundColor = background;

    const heading = document.createElement('strong');
    heading.textContent = 'Pocket OS · ' + title;
    heading.style.cssText = 'font-size:20px;line-height:1.35';
    const caption = document.createElement('div');
    caption.style.cssText = 'color:var(--muted);font-size:12px;overflow-wrap:anywhere';
    const dateControls = document.getElementById('date-controls');
    const dates = dateControls && !dateControls.hidden ? document.getElementById('date-label')?.textContent.trim() : '';
    const scope = document.getElementById('project-scope');
    const project = scope && !scope.hidden && scope.getClientRects().length
      ? document.getElementById('project-scope-name')?.textContent.trim() : '';

    const content = source.cloneNode(true);
    content.removeAttribute('id');
    content.removeAttribute('aria-live');
    content.querySelectorAll('.timeline-tools,.timeline-panel > .help,.card > button,:scope > .help').forEach(node => node.remove());
    content.querySelectorAll('.day.today,.agenda-today').forEach(node => {
      node.style.boxShadow = 'none';
      node.style.backgroundColor = '#f6eee7';
    });
    const sourceScrollers = [...source.querySelectorAll(scrollers)];
    const clonedScrollers = [...content.querySelectorAll(scrollers)];
    const positions = sourceScrollers.map((scroller, index) => {
      const copy = clonedScrollers[index];
      const { width, height } = scroller.getBoundingClientRect();
      // Keep the actual scrollport, rather than exporting every off-screen date.
      copy.style.width = width + 'px';
      copy.style.height = height + 'px';
      copy.style.boxSizing = 'border-box';
      return { x: scroller.scrollLeft, y: scroller.scrollTop };
    });
    const count = document.getElementById('count')?.textContent.trim();
    caption.textContent = [project, dates, count ? '筛选后 ' + count : '',
      positions.length ? '滚动区域为当前可见范围' : ''].filter(Boolean).join(' · ');
    stage.append(heading);
    if (caption.textContent) stage.append(caption);
    stage.append(content);
    document.body.appendChild(stage);
    restoreScroll(stage, positions);
    return { stage, background, positions };
  }

  function download(canvas, title) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(blob => {
        if (!blob?.size) {
          reject(new Error('图片生成失败，请重试。'));
          return;
        }
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = 'Pocket OS-' + title.replace(/[\\/:*?"<>|]/g, '-') + '.png';
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        resolve();
      }, 'image/png');
    });
  }

  button.addEventListener('click', async () => {
    const source = document.getElementById('content');
    if (!source?.firstElementChild || source.firstElementChild.classList.contains('empty')) {
      status.textContent = '当前视图没有可导出的内容。';
      return;
    }
    const tab = document.querySelector('nav [data-view][aria-pressed="true"]');
    const title = tab?.dataset.view === 'calendar'
      ? document.getElementById('calendar-mode').selectedOptions[0].textContent.trim()
      : tab?.textContent.trim() || '项目排期';
    let stage;
    button.disabled = true;
    status.textContent = '正在生成图片…';
    try {
      const frame = snapshot(source, title);
      stage = frame.stage;
      const render = await loadRenderer();
      const width = stage.offsetWidth, height = stage.offsetHeight;
      const scale = Math.min(2, 8192 / Math.max(width, height), Math.sqrt(12_000_000 / (width * height)));
      if (scale < 0.5) throw new Error('内容太长，请缩小搜索或筛选范围后导出。');
      const canvas = await render(stage, {
        width, height, scale, backgroundColor: frame.background, logging: false,
        onclone: (_doc, copy) => restoreScroll(copy, frame.positions)
      });
      await download(canvas, title);
      status.textContent = 'PNG 已生成。';
    } catch (error) {
      status.textContent = error.message || '图片生成失败，请重试。';
    } finally {
      stage?.remove();
      button.disabled = false;
    }
  });
})();
