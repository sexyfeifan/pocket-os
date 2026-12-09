'use strict';
(() => {
  const opener = window.opener;
  const origin = window.location.origin;
  const status = document.getElementById('preview-status');
  const scope = document.getElementById('preview-scope');
  const range = document.getElementById('preview-range');
  const frame = document.getElementById('preview-image-frame');
  const image = document.getElementById('preview-image');
  const scrollHelp = document.getElementById('preview-scroll-help');
  const scale = document.getElementById('preview-scale');
  const download = document.getElementById('preview-download');
  const actions = document.getElementById('preview-actions');
  const pager = document.getElementById('preview-pages');
  const pageLabel = document.getElementById('preview-page');
  const previous = document.getElementById('preview-prev');
  const next = document.getElementById('preview-next');
  let timeout;
  let imageUrl;
  let files = [];
  let page = 0;

  function disconnect() {
    clearTimeout(timeout);
    window.removeEventListener('message', receive);
    window.opener = null;
  }

  function showOriginal(originalSize) {
    frame.dataset.size = originalSize ? 'original' : 'fit';
    scale.setAttribute('aria-pressed', String(originalSize));
    scrollHelp.hidden = frame.hidden || !originalSize || frame.dataset.layout !== 'panorama';
  }

  async function showPage(index) {
    page = index;
    pageLabel.textContent = `第 ${index + 1} / ${files.length} 张`;
    previous.disabled = index === 0;
    next.disabled = index === files.length - 1;
    const file = files[index];
    if (imageUrl) URL.revokeObjectURL(imageUrl);
    const url = imageUrl = URL.createObjectURL(file.blob);
    download.href = url;
    download.download = typeof file.filename === 'string' && file.filename ? file.filename : 'Pocket OS-排期表.png';
    actions.hidden = false;
    scale.disabled = true;
    frame.hidden = true;
    scrollHelp.hidden = true;
    status.hidden = false;
    status.textContent = '正在打开排期表图片…';
    image.src = url;
    try {
      await image.decode();
      if (url !== imageUrl) return;
      scale.disabled = false;
      frame.hidden = false;
      showOriginal(frame.dataset.size === 'original');
      frame.scrollTo(0, 0);
      status.hidden = true;
    } catch {
      if (url !== imageUrl) return;
      status.textContent = '浏览器无法预览这张图片，可以下载 PNG 后查看。';
    }
  }

  function receive(event) {
    if (event.origin !== origin || event.source !== opener || !event.data) return;
    const { type, blob, filename, scope: scopeLabel, from, to, message, layout } = event.data;
    if (type !== 'pocket-schedule-preview-result' && type !== 'pocket-schedule-preview-error') return;
    disconnect();
    if (type === 'pocket-schedule-preview-error') {
      status.textContent = typeof message === 'string' && message ? message : '排期表生成失败，请返回导出窗口重试。';
      return;
    }
    const images = Array.isArray(event.data.files) ? event.data.files : [{ blob, filename }];
    if (!images.length || images.some(file => !(file?.blob instanceof Blob) || file.blob.type !== 'image/png' || !file.blob.size)) {
      status.textContent = '未收到有效的排期表图片，请返回导出窗口重试。';
      return;
    }

    if (typeof scopeLabel === 'string' && scopeLabel) {
      scope.textContent = scopeLabel;
      scope.hidden = false;
    }
    if (typeof from === 'string' && typeof to === 'string') {
      range.textContent = from === to ? from : from + ' 至 ' + to;
      range.hidden = false;
    }
    frame.dataset.layout = layout === 'panorama' ? 'panorama' : 'table';
    showOriginal(layout === 'panorama');
    files = images;
    pager.hidden = files.length === 1;
    showPage(0);
  }

  scale.addEventListener('click', () => showOriginal(frame.dataset.size !== 'original'));
  previous.addEventListener('click', () => { if (page > 0) showPage(page - 1); });
  next.addEventListener('click', () => { if (page < files.length - 1) showPage(page + 1); });

  window.addEventListener('pagehide', event => {
    if (!event.persisted && imageUrl) URL.revokeObjectURL(imageUrl);
  });

  if (!opener || opener.closed) {
    status.textContent = '请在导出排期表窗口选择日期，再点击「在新页预览」。';
    return;
  }
  window.addEventListener('message', receive);
  timeout = setTimeout(() => {
    disconnect();
    status.textContent = '等待排期表超时，请返回导出窗口重试。';
  }, 60_000);
  opener.postMessage({ type: 'pocket-schedule-preview-ready' }, origin);
})();
