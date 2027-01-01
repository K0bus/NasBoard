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

  // Tables: sortable headers, text search and category/tracker filters.
  const collator = new Intl.Collator('fr', { numeric: true, sensitivity: 'base' });
  const cellValue = (row, index) => {
    const cell = row.cells[index];
    return cell?.dataset.value ?? cell?.textContent.trim() ?? '';
  };

  function makeSortable(table) {
    const headers = [...table.tHead.rows[0].cells];
    headers.forEach((th, index) => {
      const kind = th.dataset.sort;
      if (!kind) return;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'sort';
      button.append(...th.childNodes);
      th.append(button);
      th.setAttribute('aria-sort', 'none');
      button.addEventListener('click', () => {
        const ascending = th.getAttribute('aria-sort') !== 'ascending';
        for (const other of headers)
          if (other.dataset.sort) other.setAttribute('aria-sort', 'none');
        th.setAttribute('aria-sort', ascending ? 'ascending' : 'descending');
        const body = table.tBodies[0];
        const rows = [...body.rows].sort((a, b) => {
          const x = cellValue(a, index);
          const y = cellValue(b, index);
          const order = kind === 'num' ? Number(x) - Number(y) : collator.compare(x, y);
          return ascending ? order : -order;
        });
        body.append(...rows);
      });
    });
  }

  function addFilters(table) {
    const rows = [...table.tBodies[0].rows];
    if (rows.length < 4) return;
    const tools = document.createElement('div');
    tools.className = 'table-tools';
    const search = document.createElement('input');
    search.type = 'search';
    search.placeholder = 'Rechercher…';
    search.setAttribute('aria-label', 'Filtrer le tableau');
    tools.append(search);

    const selects = [];
    for (const [key, label] of [
      ['category', 'Toutes les catégories'],
      ['tracker', 'Tous les trackers'],
      ['kind', 'Films et séries'],
      ['watched', 'Vus ou non'],
    ]) {
      const values = [...new Set(rows.map((r) => r.dataset[key]).filter(Boolean))].sort(
        collator.compare,
      );
      if (values.length < 2) continue;
      const select = document.createElement('select');
      select.setAttribute('aria-label', label);
      select.append(new Option(label, ''), ...values.map((v) => new Option(v, v)));
      select.dataset.key = key;
      selects.push(select);
      tools.append(select);
    }
    const count = document.createElement('span');
    count.className = 'muted';
    count.setAttribute('aria-live', 'polite');
    tools.append(count);

    const apply = () => {
      const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
      let shown = 0;
      for (const row of rows) {
        const text = row.textContent.toLowerCase();
        const visible =
          words.every((w) => text.includes(w)) &&
          selects.every((s) => !s.value || row.dataset[s.dataset.key] === s.value);
        row.hidden = !visible;
        if (visible) shown++;
      }
      count.textContent = shown === rows.length ? '' : `${shown} / ${rows.length}`;
    };
    search.addEventListener('input', apply);
    for (const s of selects) s.addEventListener('change', apply);
    table.closest('.table-wrap').before(tools);
  }

  for (const table of document.querySelectorAll('table[data-table]')) {
    if (!table.tHead || !table.tBodies[0]) continue;
    makeSortable(table);
    addFilters(table);
  }

  // A hidden (filtered out) row that stays ticked would still be submitted: say so first.
  for (const form of document.querySelectorAll('form')) {
    form.addEventListener('submit', (event) => {
      if (event.submitter?.name === 'unkeep') return;
      const hidden = [...form.querySelectorAll('tr[hidden] input[name="item"]:checked')];
      if (hidden.length === 0) return;
      const keep = window.confirm(
        `${hidden.length} élément(s) coché(s) sont masqués par un filtre. Les inclure quand même ?`,
      );
      if (!keep) {
        event.preventDefault();
        for (const box of hidden) box.checked = false;
      }
    });
  }

  // Admin › Général: access tokens generated in the browser (the server never sends it back).
  for (const form of document.querySelectorAll('form[data-token-form]')) {
    const button = form.querySelector('[data-generate-token]');
    const input = form.querySelector('input[name="token"]');
    const box = form.querySelector('.webhook-url');
    const code = form.querySelector('[data-token-prefix]');
    if (!button || !input || !window.crypto?.getRandomValues) continue;
    const show = () => {
      if (!box || !code) return;
      box.hidden = input.value.length < 16;
      code.textContent = `${code.dataset.tokenPrefix}${input.value}`;
    };
    button.hidden = false;
    button.addEventListener('click', () => {
      const bytes = new Uint8Array(24);
      window.crypto.getRandomValues(bytes);
      input.value = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
      input.type = 'text';
      show();
    });
    input.addEventListener('input', show);
  }

  // Conteneurs: filter the stacks, open or close them all; both survive the 30 s refresh.
  const stackTools = document.querySelector('[data-stack-tools]');
  const stackRoot = document.getElementById('containers');
  if (stackTools && stackRoot) {
    const search = stackTools.querySelector('input');
    const select = stackTools.querySelector('select');
    const count = stackTools.querySelector('[aria-live]');
    const chosen = new Map(); // stack key → open, as the user left it
    const apply = () => {
      const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
      const cards = [...stackRoot.querySelectorAll('.stack-card')];
      let shown = 0;
      for (const card of cards) {
        const key = card.dataset.key ?? '';
        const text = card.textContent.toLowerCase();
        const visible =
          (!select.value || card.dataset[select.value] === '1') &&
          words.every((w) => text.includes(w));
        card.hidden = !visible;
        if (visible) shown++;
        // While searching, show the matching services; otherwise as the user left the stack.
        card.open = words.length > 0 || (chosen.get(key) ?? card.dataset.defaultOpen === '1');
      }
      count.textContent = shown === cards.length ? '' : `${shown} / ${cards.length}`;
    };
    // Clicks (and Enter/Space) on a summary: the card is about to flip.
    stackRoot.addEventListener('click', (event) => {
      const summary = event.target instanceof Element ? event.target.closest('summary') : null;
      const card = summary?.parentElement;
      if (card?.matches('.stack-card')) chosen.set(card.dataset.key ?? '', !card.open);
    });
    for (const button of stackTools.querySelectorAll('button[data-open]')) {
      button.addEventListener('click', () => {
        for (const card of stackRoot.querySelectorAll('.stack-card'))
          chosen.set(card.dataset.key ?? '', button.dataset.open === '1');
        apply();
      });
    }
    search.addEventListener('input', apply);
    select.addEventListener('change', apply);
    document.body.addEventListener('htmx:afterSwap', (event) => {
      if (event.detail?.target === stackRoot) apply();
    });
    stackTools.hidden = false;
    apply();
  }

  // Curves: crosshair and value under the pointer, or with the arrow keys.
  const chartDate = new Intl.DateTimeFormat('fr-FR', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
  const chartBytes = (bytes) => {
    const units = ['o', 'Ko', 'Mo', 'Go', 'To', 'Po'];
    let value = bytes;
    let i = 0;
    for (; value >= 1024 && i < units.length - 1; i++) value /= 1024;
    const digits = value < 100 ? 2 : 0;
    return `${value.toLocaleString('fr-FR', { maximumFractionDigits: digits })} ${units[i]}`;
  };
  for (const plot of document.querySelectorAll('.chart-plot[data-points]')) {
    const points = JSON.parse(plot.dataset.points);
    const low = Number(plot.dataset.low);
    const high = Number(plot.dataset.high);
    const [start] = points[0];
    const [end] = points[points.length - 1];
    const make = (className) => {
      const el = document.createElement('div');
      el.className = className;
      el.hidden = true;
      plot.append(el);
      return el;
    };
    const cross = make('chart-cross');
    const dot = make('chart-dot');
    const tip = make('chart-tip');
    const value = document.createElement('strong');
    const date = document.createElement('span');
    tip.append(value, date);
    let current = points.length - 1;

    const show = (index) => {
      current = Math.max(0, Math.min(points.length - 1, index));
      const [x, y] = points[current];
      const left = ((x - start) / (end - start)) * 100;
      cross.style.left = `${left}%`;
      dot.style.left = `${left}%`;
      dot.style.top = `${100 - ((y - low) / (high - low)) * 100}%`;
      value.textContent = chartBytes(y);
      date.textContent = chartDate.format(x);
      for (const el of [cross, dot, tip]) el.hidden = false;
      // Beside the crosshair, on whichever side has room.
      tip.style.left = left < 50 ? `calc(${left}% + 12px)` : 'auto';
      tip.style.right = left < 50 ? 'auto' : `calc(${100 - left}% + 12px)`;
      plot.setAttribute('aria-valuenow', String(current));
      plot.setAttribute('aria-valuetext', `${value.textContent}, ${date.textContent}`);
    };
    const hide = () => {
      for (const el of [cross, dot, tip]) el.hidden = true;
    };
    const nearest = (clientX) => {
      const rect = plot.getBoundingClientRect();
      const at = start + ((clientX - rect.left) / rect.width) * (end - start);
      let best = 0;
      points.forEach(([x], i) => {
        if (Math.abs(x - at) < Math.abs(points[best][0] - at)) best = i;
      });
      return best;
    };
    plot.tabIndex = 0;
    plot.setAttribute('role', 'slider');
    plot.setAttribute('aria-label', `${plot.dataset.chart} : parcourir les mesures`);
    plot.setAttribute('aria-valuemin', '0');
    plot.setAttribute('aria-valuemax', String(points.length - 1));
    plot.setAttribute('aria-valuenow', String(current));
    plot.addEventListener('pointermove', (event) => show(nearest(event.clientX)));
    plot.addEventListener('pointerdown', (event) => show(nearest(event.clientX)));
    plot.addEventListener('pointerleave', hide);
    plot.addEventListener('focus', () => show(current));
    plot.addEventListener('blur', hide);
    plot.addEventListener('keydown', (event) => {
      const target = {
        ArrowLeft: current - 1,
        ArrowRight: current + 1,
        Home: 0,
        End: points.length - 1,
      }[event.key];
      if (target === undefined) return;
      event.preventDefault();
      show(target);
    });
  }

  // Quick search (Ctrl+K): apps and pages, from anywhere.
  let quick;
  async function openQuickSearch() {
    if (!quick) {
      const res = await fetch('/api/quick-links').catch(() => undefined);
      if (res?.status === 401) return window.location.assign('/login');
      const links = res?.ok ? await res.json() : undefined;
      if (!links) return;
      quick ??= buildQuickSearch(links);
    }
    if (!quick.open) quick.show();
  }
  const plain = (text) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  function buildQuickSearch(links) {
    const dialog = document.createElement('dialog');
    dialog.className = 'quick';
    dialog.setAttribute('aria-label', 'Recherche rapide');
    const input = document.createElement('input');
    input.type = 'search';
    input.className = 'quick-input';
    input.placeholder = 'Une app, une page…';
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-label', 'Rechercher une app ou une page');
    input.setAttribute('aria-expanded', 'true');
    input.setAttribute('aria-controls', 'quick-list');
    const list = document.createElement('ul');
    list.id = 'quick-list';
    list.setAttribute('role', 'listbox');
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = 'Aucun résultat.';
    dialog.append(input, list, empty);
    document.body.append(dialog);

    let active = 0;
    const items = links.map((link, i) => {
      const li = document.createElement('li');
      li.id = `quick-${i}`;
      li.setAttribute('role', 'option');
      const a = document.createElement('a');
      a.href = link.url;
      a.tabIndex = -1;
      if (link.external) {
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
      }
      if (link.icon) {
        const img = document.createElement('img');
        img.className = 'quick-icon';
        img.src = link.icon;
        img.alt = '';
        a.append(img);
      }
      const name = document.createElement('span');
      name.textContent = link.label;
      const detail = document.createElement('small');
      detail.textContent = link.detail;
      a.append(name, detail);
      a.addEventListener('click', () => dialog.close());
      li.append(a);
      return { li, a, label: plain(link.label), text: plain(`${link.label} ${link.detail}`) };
    });
    let shown = items;
    const select = (index) => {
      for (const { li } of items) li.setAttribute('aria-selected', 'false');
      active = (index + shown.length) % (shown.length || 1);
      const item = shown[active];
      if (!item) return input.removeAttribute('aria-activedescendant');
      item.li.setAttribute('aria-selected', 'true');
      input.setAttribute('aria-activedescendant', item.li.id);
      item.li.scrollIntoView({ block: 'nearest' });
    };
    const filter = () => {
      const words = plain(input.value).split(/\s+/).filter(Boolean);
      const first = words[0] ?? '';
      shown = items
        .filter(({ text }) => words.every((w) => text.includes(w)))
        // Names that start with what was typed come first; the order is kept otherwise.
        .sort((a, b) => Number(b.label.startsWith(first)) - Number(a.label.startsWith(first)));
      list.replaceChildren(...shown.map(({ li }) => li));
      empty.hidden = shown.length > 0;
      select(0);
    };
    input.addEventListener('input', filter);
    input.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown') select(active + 1);
      else if (event.key === 'ArrowUp') select(active - 1);
      else if (event.key === 'Enter') shown[active]?.a.click();
      else return;
      event.preventDefault();
    });
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dialog.close();
    });
    return {
      get open() {
        return dialog.open;
      },
      show() {
        input.value = '';
        dialog.showModal();
        filter();
        input.focus();
      },
    };
  }
  if (document.body.classList.contains('has-nav') && window.HTMLDialogElement) {
    document.addEventListener('keydown', (event) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      if (event.key.toLowerCase() !== 'k') return;
      event.preventDefault();
      void openQuickSearch();
    });
    for (const button of document.querySelectorAll('[data-quick-search]')) {
      button.hidden = false;
      button.addEventListener('click', () => void openQuickSearch());
    }
  }

  // Selects that apply at once (journal filter); the submit button stays for no-JS.
  for (const select of document.querySelectorAll('select[data-autosubmit]')) {
    select.addEventListener('change', () => select.form?.requestSubmit());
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
