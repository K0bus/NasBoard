// Loaded synchronously in <head> so the right theme is painted first (the CSP forbids inline scripts).
// Preference: "auto" (follows the system), "light" or "dark", kept in localStorage.
(() => {
  const KEY = 'nasboard-theme';
  const COLORS = { light: '#f4f1ff', dark: '#0e0c1d' };
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  const root = document.documentElement;
  // Used when localStorage is unavailable (private mode): the choice lasts for this page only.
  let memo = 'auto';

  const read = () => {
    let v = memo;
    try {
      v = localStorage.getItem(KEY) ?? 'auto';
    } catch {
      // Keep the in-memory choice.
    }
    return v === 'light' || v === 'dark' ? v : 'auto';
  };

  const apply = () => {
    const pref = read();
    const theme = pref === 'auto' ? (media.matches ? 'dark' : 'light') : pref;
    root.dataset.theme = theme;
    root.dataset.themePref = pref;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', COLORS[theme]);
  };

  const set = (pref) => {
    memo = pref;
    try {
      if (pref === 'auto') localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, pref);
    } catch {
      // Private mode: memo keeps it.
    }
    apply();
  };

  apply();
  media.addEventListener('change', apply);
  window.nasboardTheme = { read, set, apply };
})();
