'use strict';

for (const drawer of document.querySelectorAll('[data-tool-drawer]')) {
  const trigger = drawer.querySelector('summary');
  function close(restoreFocus) {
    drawer.open = false;
    if (restoreFocus) trigger.focus();
  }

  drawer.addEventListener('click', event => {
    if (drawer.open && event.target.closest('[data-drawer-action]')) close(true);
  }, true);
  document.addEventListener('pointerdown', event => {
    if (drawer.open && !drawer.contains(event.target)) close(drawer.contains(document.activeElement));
  });
  document.addEventListener('keydown', event => {
    if (drawer.open && event.key === 'Escape' && !event.defaultPrevented) {
      event.preventDefault();
      close(true);
    }
  });
}
