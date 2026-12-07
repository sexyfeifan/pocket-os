(() => {
  const source = document.getElementById('prompt-source');
  const prompt = document.getElementById('ai-prompt');
  const copy = document.getElementById('copy-prompt');
  const status = document.getElementById('copy-status');

  // The browser knows the visitor's public origin even if the proxy replaced Host.
  source.textContent = source.href;
  copy.hidden = false;
  copy.addEventListener('click', async () => {
    try {
      if (!navigator.clipboard) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(prompt.textContent);
      status.textContent = '已复制完整提示词，可以粘贴到 AI 对话框。';
    } catch {
      const selection = window.getSelection();
      if (selection) {
        const range = document.createRange();
        range.selectNodeContents(prompt);
        selection.removeAllRanges();
        selection.addRange(range);
      }
      status.textContent = selection ? '已选中完整提示词，请使用系统复制操作。' : '请选择完整提示词并使用系统复制操作。';
    }
  });
})();
