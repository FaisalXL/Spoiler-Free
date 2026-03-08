(() => {
  'use strict';

  // ─── Markers ──────────────────────────────────────────────────────────────────
  const HIDDEN_ID   = 'data-sf-hidden-id';
  const ANNOUNCE_ID = 'data-sf-announce';

  // ─── Runtime state ────────────────────────────────────────────────────────────
  let entities       = [];
  let enabled        = true;
  let fastPattern    = null;   // combined regex for O(1) pre-screen on non-matching text
  let entityMatchers = [];     // [{ pattern: RegExp, mainKeyword: string }, …]
  let hiddenStore    = new Map();
  let idCounter      = 0;
  let observer       = null;
  let pendingNodes   = new Set();
  let rafScheduled   = false;

  // ═══════════════════════════════════════════════════════════════════════════════
  //  1. INJECTED STYLES — blur via attribute selector, overlay on top
  // ═══════════════════════════════════════════════════════════════════════════════

  function injectStyles() {
    if (document.getElementById('sf-ext-styles')) return;
    const s = document.createElement('style');
    s.id = 'sf-ext-styles';
    s.textContent = `
      .sf-sr-only {
        position: absolute !important;
        width: 1px !important; height: 1px !important;
        padding: 0 !important; margin: -1px !important;
        overflow: hidden !important;
        clip: rect(0,0,0,0) !important;
        white-space: nowrap !important;
        border: 0 !important;
      }

      [data-sf-hidden-id] > :not(.sf-overlay) {
        filter: blur(14px) saturate(0.1) brightness(0.5) !important;
        pointer-events: none !important;
        user-select: none !important;
        transition: filter .3s ease !important;
      }

      .sf-overlay {
        position: absolute !important;
        inset: 0 !important;
        z-index: 2147483646 !important;
        display: flex !important;
        align-items: center !important;
        justify-content: center !important;
        background: transparent !important;
        cursor: pointer !important;
        border-radius: inherit !important;
      }
      .sf-overlay:focus-visible {
        outline: 2px solid rgba(255,255,255,.4) !important;
        outline-offset: -2px !important;
      }

      .sf-overlay-icon {
        all: initial !important;
        display: flex !important;
        align-items: center !important;
        justify-content: center !important;
        width: 36px !important;
        height: 36px !important;
        border-radius: 50% !important;
        background: rgba(0,0,0,.45) !important;
        backdrop-filter: blur(6px) !important;
        -webkit-backdrop-filter: blur(6px) !important;
        color: rgba(255,255,255,.85) !important;
        transition: transform .2s ease, background .2s ease !important;
        cursor: pointer !important;
      }
      .sf-overlay:hover .sf-overlay-icon {
        background: rgba(0,0,0,.65) !important;
        transform: scale(1.1) !important;
      }
      .sf-overlay-icon svg {
        width: 18px !important;
        height: 18px !important;
        flex-shrink: 0 !important;
      }
    `;
    (document.head || document.documentElement).appendChild(s);
  }

  // ═══════════════════════════════════════════════════════════════════════════════
  //  2. BLAST RADIUS ALGORITHM
  // ═══════════════════════════════════════════════════════════════════════════════

  const SEMANTIC_TAGS = new Set([
    'ARTICLE', 'SECTION', 'BLOCKQUOTE', 'LI', 'TR',
    'FIGURE', 'DETAILS', 'ASIDE'
  ]);

  const SEMANTIC_CLASS_RE =
    /\b(post|comment|card|entry|tweet|item|result|snippet|story|thread|reply|message|feed-item|search-result)\b/i;

  const SEMANTIC_ROLES = new Set([
    'article', 'listitem', 'comment', 'row', 'treeitem'
  ]);

  const YT_CONTENT_RE =
    /video|comment|playlist|channel|reel|rich-item|rich-grid-media|compact|shorts|shelf/i;

  const MAX_WALK_DEPTH = 12;
  const MAX_SIZE_RATIO = 0.70;

  function isTooLarge(el) {
    const r = el.getBoundingClientRect();
    return r.height > window.innerHeight * MAX_SIZE_RATIO &&
           r.width  > window.innerWidth  * MAX_SIZE_RATIO;
  }

  function isSemanticContainer(el) {
    if (SEMANTIC_TAGS.has(el.tagName)) return true;

    const cls = typeof el.className === 'string' ? el.className : '';
    if (cls && SEMANTIC_CLASS_RE.test(cls)) return true;

    const role = el.getAttribute('role');
    if (role && SEMANTIC_ROLES.has(role)) return true;

    const tag = el.tagName;
    if (tag.startsWith('YTD-') && YT_CONTENT_RE.test(tag)) return true;
    if (tag.startsWith('SHREDDIT-') && /post|comment/i.test(tag)) return true;

    return false;
  }

  function findBlastRadius(textNode) {
    let cur      = textNode.parentElement;
    let fallback = null;
    let depth    = 0;

    while (cur && cur !== document.body && cur !== document.documentElement && depth < MAX_WALK_DEPTH) {
      if (cur.hasAttribute(HIDDEN_ID)) return null;

      if (isSemanticContainer(cur)) {
        return isTooLarge(cur) ? (fallback || cur) : cur;
      }

      if (!fallback && /^(DIV|P|TD|DD|DT|HEADER|FOOTER|H[1-6])$/.test(cur.tagName)) {
        const r = cur.getBoundingClientRect();
        if (r.height > 16 && r.width > 80 && !isTooLarge(cur)) {
          fallback = cur;
        }
      }

      cur = cur.parentElement;
      depth++;
    }

    return fallback || textNode.parentElement;
  }

  // ═══════════════════════════════════════════════════════════════════════════════
  //  3. ENTITY + ALIAS MATCHING ENGINE
  //
  //  Two-pass strategy for performance:
  //    1) A single combined `fastPattern` regex rejects non-matching text in O(1).
  //    2) Only when the fast regex hits do we iterate `entityMatchers` to find
  //       the exact entity, returning its `mainKeyword` for display.
  // ═══════════════════════════════════════════════════════════════════════════════

  function escapeRegex(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function buildMatchers(ents) {
    entityMatchers = [];
    if (!ents || ents.length === 0) { fastPattern = null; return; }

    const allEscaped = [];

    for (const ent of ents) {
      const terms = [ent.mainKeyword, ...(ent.aliases || [])]
        .map(t => (t || '').trim())
        .filter(Boolean);

      for (const term of terms) {
        const esc = escapeRegex(term);
        allEscaped.push(esc);
        entityMatchers.push({
          pattern: new RegExp('\\b' + esc + '\\b', 'i'),
          mainKeyword: ent.mainKeyword,
        });
      }
    }

    if (allEscaped.length === 0) { fastPattern = null; return; }

    // Longest terms first so "Resident Evil 9" is tried before "Resident Evil"
    allEscaped.sort((a, b) => b.length - a.length);
    entityMatchers.sort((a, b) => b.pattern.source.length - a.pattern.source.length);

    fastPattern = new RegExp('\\b(?:' + allEscaped.join('|') + ')\\b', 'i');
  }

  /**
   * Returns the `mainKeyword` of the first entity whose mainKeyword or any
   * alias matches within `text`, or null if nothing matches.
   */
  function matchEntity(text) {
    if (!fastPattern || !fastPattern.test(text)) return null;
    for (const m of entityMatchers) {
      if (m.pattern.test(text)) return m.mainKeyword;
    }
    return null;
  }

  // ═══════════════════════════════════════════════════════════════════════════════
  //  4. ACCESSIBILITY MUTATOR — blur + overlay
  // ═══════════════════════════════════════════════════════════════════════════════

  function hideContainer(container, mainKeyword) {
    if (container.hasAttribute(HIDDEN_ID)) return;

    const id = 'sf-' + (++idCounter);
    const computed = getComputedStyle(container);

    hiddenStore.set(id, {
      container,
      origAriaHidden: container.getAttribute('aria-hidden'),
      origPosition:   container.style.position,
      origOverflow:   container.style.overflow,
    });

    container.setAttribute(HIDDEN_ID, id);
    container.setAttribute('aria-hidden', 'true');

    if (computed.position === 'static') {
      container.style.position = 'relative';
    }
    container.style.overflow = 'hidden';

    const ann = document.createElement('span');
    ann.className = 'sf-sr-only';
    ann.setAttribute(ANNOUNCE_ID, id);
    ann.setAttribute('role', 'status');
    ann.textContent = `Spoiler content hidden for: ${mainKeyword}`;
    container.parentNode.insertBefore(ann, container);

    const overlay = document.createElement('div');
    overlay.className = 'sf-overlay';
    overlay.setAttribute('role', 'button');
    overlay.setAttribute('tabindex', '0');
    overlay.setAttribute('aria-label', `Spoiler hidden for ${mainKeyword}. Activate to reveal.`);
    overlay.innerHTML =
      `<span class="sf-overlay-icon">` +
        `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">` +
          `<path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/>` +
          `<path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/>` +
          `<path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/>` +
          `<line x1="1" y1="1" x2="23" y2="23"/>` +
        `</svg>` +
      `</span>`;

    const reveal = () => {
      const stored = hiddenStore.get(id);
      if (!stored) return;

      overlay.remove();
      container.removeAttribute(HIDDEN_ID);

      if (stored.origAriaHidden !== null) {
        container.setAttribute('aria-hidden', stored.origAriaHidden);
      } else {
        container.removeAttribute('aria-hidden');
      }
      container.style.position = stored.origPosition;
      container.style.overflow = stored.origOverflow;

      const a = container.parentNode?.querySelector(`[${ANNOUNCE_ID}="${id}"]`);
      if (a) a.remove();

      hiddenStore.delete(id);
    };

    overlay.addEventListener('click', reveal);
    overlay.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); reveal(); }
    });

    container.appendChild(overlay);
  }

  // ═══════════════════════════════════════════════════════════════════════════════
  //  5. DOM SCANNER  (TreeWalker-based)
  // ═══════════════════════════════════════════════════════════════════════════════

  function scanSubtree(root) {
    if (!enabled || !fastPattern) return;

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const p = node.parentElement;
        if (!p) return NodeFilter.FILTER_REJECT;
        if (p.closest(
          `[${HIDDEN_ID}],[${ANNOUNCE_ID}],.sf-overlay,.sf-sr-only,#sf-ext-styles`
        )) return NodeFilter.FILTER_REJECT;

        const tag = p.tagName;
        if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' ||
            tag === 'TEXTAREA' || tag === 'INPUT' || tag === 'SVG') {
          return NodeFilter.FILTER_REJECT;
        }
        return node.textContent.trim().length > 1
          ? NodeFilter.FILTER_ACCEPT
          : NodeFilter.FILTER_SKIP;
      }
    });

    const hits = [];
    let tn;
    while ((tn = walker.nextNode())) {
      const mainKw = matchEntity(tn.textContent);
      if (mainKw) hits.push({ tn, mainKw });
    }

    for (let i = hits.length - 1; i >= 0; i--) {
      const { tn, mainKw } = hits[i];
      if (!tn.parentElement || tn.parentElement.closest(`[${HIDDEN_ID}]`)) continue;
      const container = findBlastRadius(tn);
      if (container && !container.hasAttribute(HIDDEN_ID)) {
        hideContainer(container, mainKw);
      }
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════════
  //  6. MUTATION OBSERVER  –  rAF-batched for performance
  // ═══════════════════════════════════════════════════════════════════════════════

  function startObserver() {
    if (observer) observer.disconnect();

    observer = new MutationObserver(mutations => {
      if (!enabled || !fastPattern) return;

      for (const m of mutations) {
        for (const n of m.addedNodes) {
          if (n.nodeType === Node.ELEMENT_NODE) {
            if (!n.closest(`[${HIDDEN_ID}],.sf-overlay`)) pendingNodes.add(n);
          } else if (n.nodeType === Node.TEXT_NODE && n.textContent.trim().length > 1) {
            const p = n.parentElement;
            if (p && !p.closest(`[${HIDDEN_ID}],.sf-overlay`)) pendingNodes.add(p);
          }
        }
      }

      if (pendingNodes.size && !rafScheduled) {
        rafScheduled = true;
        requestAnimationFrame(flushPending);
      }
    });

    observer.observe(document.body, { childList: true, subtree: true });
  }

  function flushPending() {
    rafScheduled = false;
    if (!enabled || !fastPattern) { pendingNodes.clear(); return; }

    observer?.disconnect();

    const batch = [...pendingNodes];
    pendingNodes.clear();

    for (const node of batch) {
      if (node.isConnected && !node.closest?.(`[${HIDDEN_ID}]`)) {
        scanSubtree(node);
      }
    }

    if (enabled) {
      observer?.observe(document.body, { childList: true, subtree: true });
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════════
  //  7. RESTORE ALL
  // ═══════════════════════════════════════════════════════════════════════════════

  function restoreAll() {
    for (const [id, s] of hiddenStore) {
      if (!s.container.isConnected) continue;

      const overlay = s.container.querySelector(':scope > .sf-overlay');
      if (overlay) overlay.remove();

      s.container.removeAttribute(HIDDEN_ID);
      if (s.origAriaHidden !== null) {
        s.container.setAttribute('aria-hidden', s.origAriaHidden);
      } else {
        s.container.removeAttribute('aria-hidden');
      }
      s.container.style.position = s.origPosition;
      s.container.style.overflow = s.origOverflow;

      document.querySelector(`[${ANNOUNCE_ID}="${id}"]`)?.remove();
    }
    hiddenStore.clear();
  }

  // ═══════════════════════════════════════════════════════════════════════════════
  //  8. INITIALISATION + MIGRATION
  // ═══════════════════════════════════════════════════════════════════════════════

  function genId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  function boot() {
    injectStyles();

    chrome.storage.local.get(['entities', 'keywords', 'enabled'], result => {
      // Migrate legacy flat keyword array → entity objects
      if (result.entities) {
        entities = result.entities;
      } else if (result.keywords?.length) {
        entities = result.keywords.map(k => ({
          id: genId(), mainKeyword: k, aliases: [],
        }));
        chrome.storage.local.set({ entities });
        chrome.storage.local.remove('keywords');
      }

      enabled = result.enabled !== false;
      buildMatchers(entities);

      if (enabled && fastPattern) {
        scanSubtree(document.body);
        startObserver();
      }
    });

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;

      if (changes.entities) {
        entities = changes.entities.newValue || [];
        buildMatchers(entities);
      }
      if (changes.enabled !== undefined) {
        enabled = changes.enabled.newValue !== false;
      }

      if (!enabled) {
        restoreAll();
        observer?.disconnect();
        return;
      }

      restoreAll();
      if (fastPattern) {
        scanSubtree(document.body);
        startObserver();
      }
    });
  }

  if (document.body) boot();
  else document.addEventListener('DOMContentLoaded', boot);
})();
