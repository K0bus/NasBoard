// Progressive enhancement only: every page works without this file.
(() => {
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  // Mark the navigation link of the current section.
  const path = window.location.pathname;
  for (const link of document.querySelectorAll('.mainnav a')) {
    const href = link.getAttribute('href') ?? '';
    const current = href === '/' ? path === '/' : path === href || path.startsWith(`${href}/`);
    if (current) link.setAttribute('aria-current', 'page');
  }

  // Theme toggle: auto → light → dark (theme.js applies it).
  const NEXT = { auto: 'light', light: 'dark', dark: 'auto' };
  const LABEL = { auto: 'automatique', light: 'clair', dark: 'sombre' };
  const theme = window.nasboardTheme;
  for (const toggle of document.querySelectorAll('.theme-toggle')) {
    if (!theme) break;
    const label = () => {
      const text = `Thème : ${LABEL[theme.read()]}`;
      toggle.setAttribute('aria-label', text);
      toggle.title = text;
    };
    label();
    toggle.hidden = false;
    toggle.addEventListener('click', () => {
      theme.set(NEXT[theme.read()]);
      label();
    });
  }

  // Ripple from the pointer position on buttons and navigation links.
  const RIPPLE_TARGETS = '.button, .nav-link, button.link';
  document.addEventListener('pointerdown', (event) => {
    if (reduceMotion.matches || event.button !== 0) return;
    const target = event.target instanceof Element ? event.target.closest(RIPPLE_TARGETS) : null;
    if (!target || target.matches(':disabled')) return;
    const rect = target.getBoundingClientRect();
    const size = Math.max(rect.width, rect.height) * 2;
    const ripple = document.createElement('span');
    ripple.className = 'ripple';
    ripple.style.width = `${size}px`;
    ripple.style.height = `${size}px`;
    ripple.style.left = `${event.clientX - rect.left - size / 2}px`;
    ripple.style.top = `${event.clientY - rect.top - size / 2}px`;
    target.appendChild(ripple);
    ripple.addEventListener('animationend', () => ripple.remove(), { once: true });
  });
})();
