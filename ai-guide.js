(() => {
  const source = document.getElementById('prompt-source');
  const prompt = document.getElementById('ai-prompt');
  const copy = document.getElementById('copy-prompt');
  const status = document.getElementById('copy-status');

  // The browser knows the visitor's public origin even if the proxy replaced Host.
  source.textContent = source.href;
  copy.hidden = false;
  copy.addEventListener('click', async () => {
    const copied = '已复制完整提示词，可以粘贴到 AI 对话框。';
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(prompt.textContent);
        status.textContent = copied;
        return;
      } catch { /* Fall back to the page selection. */ }
    }

    const selection = window.getSelection();
    if (!selection) {
      status.textContent = '请选中完整提示词，再使用系统复制。';
      return;
    }
    const range = document.createRange();
    range.selectNodeContents(prompt);
    selection.removeAllRanges();
    selection.addRange(range);
    try {
      if (document.execCommand('copy')) {
        selection.removeAllRanges();
        status.textContent = copied;
        return;
      }
    } catch { /* Leave the full prompt selected for manual copy. */ }
    status.textContent = '已选中完整提示词，请使用系统复制操作。';
  });
})();
