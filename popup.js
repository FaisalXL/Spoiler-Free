document.addEventListener('DOMContentLoaded', () => {
  const toggle   = document.getElementById('toggle');
  const form     = document.getElementById('add-form');
  const mainIn   = document.getElementById('main-input');
  const aliasIn  = document.getElementById('alias-input');
  const list     = document.getElementById('entity-list');
  const emptyEl  = document.getElementById('empty-state');
  const countEl  = document.getElementById('entity-count');
  const themeBtn = document.getElementById('theme-btn');

  let entities = [];
  let enabled  = true;
  let theme    = 'dark';

  const fetchingIds = new Set();

  // ── Helpers ──────────────────────────────────────────────────────────

  function genId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  function parseAliases(raw) {
    return raw.split(',').map(s => s.trim()).filter(Boolean);
  }

  // ── Load (with migration from legacy flat keywords) ─────────────────

  chrome.storage.local.get(['entities', 'keywords', 'enabled', 'theme'], r => {
    if (r.entities) {
      entities = r.entities;
    } else if (r.keywords?.length) {
      entities = r.keywords.map(k => ({
        id: genId(), mainKeyword: k, aliases: [],
      }));
      chrome.storage.local.set({ entities });
      chrome.storage.local.remove('keywords');
    }

    enabled = r.enabled !== false;
    theme   = r.theme || 'dark';

    toggle.checked = enabled;
    applyTheme();
    syncState();
    render();
  });

  // ── Toggle (enable / disable) ───────────────────────────────────────

  toggle.addEventListener('change', () => {
    enabled = toggle.checked;
    chrome.storage.local.set({ enabled });
    syncState();
  });

  function syncState() {
    document.body.classList.toggle('disabled', !enabled);
  }

  // ── Theme ───────────────────────────────────────────────────────────

  themeBtn.addEventListener('click', () => {
    theme = theme === 'dark' ? 'light' : 'dark';
    chrome.storage.local.set({ theme });
    applyTheme();
  });

  function applyTheme() {
    document.body.setAttribute('data-theme', theme);
  }

  // ── Wikidata alias fetcher ──────────────────────────────────────────

  const WD_API = 'https://www.wikidata.org/w/api.php';

  async function fetchWikidataAliases(query) {
    // Step 1: find the top Wikidata entity matching the query
    const searchRes = await fetch(WD_API + '?' + new URLSearchParams({
      action: 'wbsearchentities',
      search: query,
      language: 'en',
      format: 'json',
      origin: '*',
      limit: '1',
    }));
    if (!searchRes.ok) return [];
    const searchData = await searchRes.json();

    const top = searchData.search?.[0];
    if (!top) return [];

    // Step 2: fetch the full alias set (en + mul for Latin-script coverage)
    const entityRes = await fetch(WD_API + '?' + new URLSearchParams({
      action: 'wbgetentities',
      ids: top.id,
      props: 'aliases',
      format: 'json',
      origin: '*',
    }));
    if (!entityRes.ok) return [];
    const entityData = await entityRes.json();

    const aliasMap = entityData.entities?.[top.id]?.aliases || {};
    const en  = (aliasMap.en  || []).map(a => a.value);
    const mul = (aliasMap.mul || []).map(a => a.value);

    // Include the entity's canonical label (may differ from user input)
    const all = [top.label, ...en, ...mul].filter(Boolean);

    const seen = new Set();
    const unique = [];
    for (const a of all) {
      const key = a.toLowerCase();
      if (!seen.has(key)) { seen.add(key); unique.push(a); }
    }
    return unique;
  }

  // ── Add entity ──────────────────────────────────────────────────────

  form.addEventListener('submit', e => {
    e.preventDefault();
    addEntity();
  });

  async function addEntity() {
    const subject = mainIn.value.trim();
    if (!subject) return;

    if (entities.some(e => e.mainKeyword.toLowerCase() === subject.toLowerCase())) {
      mainIn.select();
      mainIn.style.borderColor = 'var(--danger)';
      setTimeout(() => { mainIn.style.borderColor = ''; }, 500);
      return;
    }

    const manualAliases = parseAliases(aliasIn.value);
    const id = genId();

    // Save immediately so the content script picks it up right away
    entities.push({ id, mainKeyword: subject, aliases: manualAliases });
    chrome.storage.local.set({ entities });
    mainIn.value  = '';
    aliasIn.value = '';
    mainIn.focus();

    // Show fetching indicator while we enhance with Wikidata
    fetchingIds.add(id);
    render();

    try {
      const wdAliases = await fetchWikidataAliases(subject);
      const ent = entities.find(e => e.id === id);

      if (ent && wdAliases.length) {
        // Deduplicate against mainKeyword + any manual aliases already present
        const seen = new Set([
          ent.mainKeyword.toLowerCase(),
          ...ent.aliases.map(a => a.toLowerCase()),
        ]);
        const fresh = wdAliases
          .filter(a => !seen.has(a.toLowerCase()))
          .slice(0, 5);

        if (fresh.length) {
          ent.aliases = [...ent.aliases, ...fresh];
          chrome.storage.local.set({ entities });
        }
      }
    } catch {
      // Graceful degradation — entity already saved with manual aliases
    }

    fetchingIds.delete(id);
    render();
  }

  // ── Remove entity ───────────────────────────────────────────────────

  function removeEntity(id) {
    entities = entities.filter(e => e.id !== id);
    fetchingIds.delete(id);
    chrome.storage.local.set({ entities });
    render();
  }

  // ── Render ──────────────────────────────────────────────────────────

  const X_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';

  function render() {
    list.innerHTML = '';
    const has = entities.length > 0;

    emptyEl.style.display = has ? 'none' : '';
    list.style.display    = has ? ''     : 'none';
    countEl.textContent   = has
      ? `${entities.length} subject${entities.length !== 1 ? 's' : ''}`
      : '';

    entities.forEach((ent, i) => {
      const li = document.createElement('li');
      li.className = 'entity-item';
      li.style.animationDelay = `${i * 25}ms`;

      const info = document.createElement('div');
      info.className = 'entity-info';

      const main = document.createElement('div');
      main.className = 'entity-main';
      main.textContent = ent.mainKeyword;
      info.appendChild(main);

      const isFetching = fetchingIds.has(ent.id);
      const hasAliases = ent.aliases?.length > 0;

      if (hasAliases || isFetching) {
        const sub = document.createElement('div');
        sub.className = 'entity-aliases';

        if (isFetching && !hasAliases) {
          sub.classList.add('entity-fetching');
          sub.textContent = 'Fetching aliases\u2026';
        } else if (isFetching && hasAliases) {
          sub.textContent = ent.aliases.join(', ');
          const dot = document.createElement('span');
          dot.className = 'entity-fetching';
          dot.textContent = ' \u00b7 fetching\u2026';
          sub.appendChild(dot);
        } else {
          sub.textContent = ent.aliases.join(', ');
        }

        info.appendChild(sub);
      }

      const btn = document.createElement('button');
      btn.className = 'entity-remove';
      btn.setAttribute('aria-label', `Remove ${ent.mainKeyword}`);
      btn.innerHTML = X_SVG;
      btn.addEventListener('click', () => removeEntity(ent.id));

      li.appendChild(info);
      li.appendChild(btn);
      list.appendChild(li);
    });
  }
});
