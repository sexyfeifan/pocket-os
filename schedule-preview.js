'use strict';
(() => {
  const opener = window.opener;
  const origin = window.location.origin;
  const status = document.getElementById('preview-status');
  const scope = document.getElementById('preview-scope');
  const range = document.getElementById('preview-range');
  const frame = document.getElementById('preview-image-frame');
  const image = document.getElementById('preview-image');
  const scale = document.getElementById('preview-scale');
  const download = document.getElementById('preview-download');
  const actions = document.getElementById('preview-actions');
  let timeout;
  let imageUrl;

  function disconnect() {
    clearTimeout(timeout);
    window.removeEventListener('message', receive);
    window.opener = null;
  }

  function receive(event) {
    if (event.origin !== origin || event.source !== opener || !event.data) return;
    const { type, blob, filename, scope: scopeLabel, from, to, message } = event.data;
    if (type !== 'pocket-schedule-preview-result' && type !== 'pocket-schedule-preview-error') return;
    disconnect();
    if (type === 'pocket-schedule-preview-error') {
      status.textContent = typeof message === 'string' && message ? message : '排期表生成失败，请返回导出窗口重试。';
      return;
    }
    if (!(blob instanceof Blob) || blob.type !== 'image/png' || !blob.size) {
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
    imageUrl = URL.createObjectURL(blob);
    image.addEventListener('load', () => {
      download.href = imageUrl;
      download.download = typeof filename === 'string' && filename ? filename : 'Pocket OS-排期表.png';
      actions.hidden = false;
      frame.hidden = false;
      status.hidden = true;
    }, { once: true });
    image.addEventListener('error', () => {
      URL.revokeObjectURL(imageUrl);
      imageUrl = undefined;
      status.textContent = '排期表图片无法打开，请返回导出窗口重试。';
    }, { once: true });
    image.src = imageUrl;
  }

  scale.addEventListener('click', () => {
    const originalSize = frame.dataset.size !== 'original';
    frame.dataset.size = originalSize ? 'original' : 'fit';
    scale.setAttribute('aria-pressed', String(originalSize));
  });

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
