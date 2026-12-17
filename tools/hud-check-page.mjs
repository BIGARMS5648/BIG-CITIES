// In-page checks for tools/hud-check.mjs. Each function is passed to page.evaluate, so it must be
// self-contained (no imports, no outer variables).

/** Layout violations on the current page, as strings. */
export function layoutProblems() {
  const out = [];
  const vw = innerWidth;
  const vh = innerHeight;
  const roots = [...document.querySelectorAll('.hud-app, .bc-modal')];
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    return el.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true });
  };
  const label = (el) => {
    const w = el.closest('[data-widget]')?.getAttribute('data-widget');
    const cls = typeof el.className === 'string' && el.className ? ` .${el.className.split(' ')[0]}` : '';
    const txt = (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 30);
    return `${w ? `[${w}] ` : ''}<${el.tagName.toLowerCase()}${cls}> "${txt}"`;
  };
  const rectOf = (el) => el.getBoundingClientRect();
  const scrolls = (el) => /auto|scroll/.test(getComputedStyle(el).overflowY);
  const inside = (r, b, tol = 1) => r.left >= b.left - tol && r.top >= b.top - tol && r.right <= b.right + tol && r.bottom <= b.bottom + tol;
  const overlap = (p, q) => Math.min(p.right, q.right) - Math.max(p.left, q.left) > 1 && Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) > 1;
  const fmt = (r) => `${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}`;
  // The part of a box left visible by its scrolling ancestors (null when scrolled out of sight).
  const clipped = (el, r) => {
    let box = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      if (!scrolls(a)) continue;
      const c = a.getBoundingClientRect();
      box = { left: Math.max(box.left, c.left), top: Math.max(box.top, c.top), right: Math.min(box.right, c.right), bottom: Math.min(box.bottom, c.bottom) };
      if (box.right - box.left < 1 || box.bottom - box.top < 1) return null;
    }
    return box;
  };
  const all = roots.flatMap((r) => [...r.querySelectorAll('*')]).filter((el) => !(el instanceof SVGElement && el.tagName !== 'svg') && visible(el));
  const viewport = { left: 0, top: 0, right: vw, bottom: vh };

  // 1. Containment: inside the nearest box (panel, dialog, tab panel, control) and the viewport; with a
  //    scroller in between, inside that scroller's scroll area instead (and never sideways).
  const BOX = '.bc-panel, [role=dialog], .bc-tabs__panel, button, [role=tab], [role=tooltip]';
  for (const el of all) {
    const r = rectOf(el);
    const seen = clipped(el, r);
    if (seen && !inside(seen, viewport)) out.push(`outside viewport: ${label(el)} at ${fmt(r)}`);
    let a = el.parentElement;
    let scroller = null;
    while (a && !a.matches(BOX) && !a.matches('.hud-app, .bc-modal')) {
      if (!scroller && scrolls(a)) scroller = a;
      a = a.parentElement;
    }
    if (scroller) {
      const s = rectOf(scroller);
      const area = { left: s.left + scroller.clientLeft, right: s.left + scroller.clientLeft + scroller.clientWidth, top: s.top - scroller.scrollTop, bottom: s.top - scroller.scrollTop + scroller.scrollHeight };
      if (!inside(r, area)) out.push(`outside its scroll area: ${label(el)} at ${fmt(r)} in ${label(scroller)}`);
    } else if (a && a.matches(BOX) && !el.matches('.hud-item__art, .bc-modal__scrim')) {
      const b = rectOf(a);
      if (!inside(r, b)) out.push(`outside its box: ${label(el)} at ${fmt(r)} in ${label(a)} at ${fmt(b)}`);
    }
  }

  // 2. Scrolling regions: only declared ones scroll, never sideways, and an edge with more content fades.
  for (const el of all) {
    const canY = el.scrollHeight > el.clientHeight + 1 && scrolls(el);
    const declared = el.hasAttribute('data-scroll');
    if (canY && !declared && el.tagName !== 'HTML') out.push(`undeclared scroll area: ${label(el)}`);
    if (!declared) continue;
    if (el.scrollWidth > el.clientWidth + 1) out.push(`scrolls sideways: ${label(el)} ${el.scrollWidth} in ${el.clientWidth}`);
    if (canY) {
      const more = el.dataset.more ?? '';
      const st = getComputedStyle(el);
      const mask = st.maskImage || st.webkitMaskImage || 'none';
      const wantEnd = el.scrollTop + el.clientHeight < el.scrollHeight - 1;
      if (!el.classList.contains('hud-scroll') || (wantEnd && !/end|both/.test(more)) || mask === 'none') out.push(`scroll area cut without a fade: ${label(el)} (more="${more}")`);
    }
  }

  // 3. No two pieces of content (text, icons, pictures) overlap, and no two controls overlap.
  const isContent = (el) => el.matches('.bc-icon, img, canvas, svg, .hud-thumb, .hud-map__preview, .hud-savethumb') || [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
  // Compared within one layer only: the HUD, or one dialog (a dialog covers the HUD on purpose).
  const layer = (el) => el.closest('.bc-modal') ?? el.closest('.hud-app');
  // An inline element broken over lines is compared line box by line box.
  const boxesOf = (el) => (getComputedStyle(el).display === 'inline' ? [...el.getClientRects()] : [rectOf(el)]).map((r) => clipped(el, r)).filter(Boolean);
  const pairs = (list, what) => {
    const rects = list.map(boxesOf);
    const layers = list.map(layer);
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        if (layers[i] !== layers[j] || list[i].contains(list[j]) || list[j].contains(list[i])) continue;
        if (rects[i].some((p) => rects[j].some((q) => overlap(p, q)))) out.push(`${what} overlap: ${label(list[i])} and ${label(list[j])}`);
      }
    }
  };
  pairs(all.filter(isContent), 'content');
  pairs(all.filter((el) => el.matches('button, a[href], input:not([type=hidden]), select, textarea, [role=slider], [role=tab], [role=switch]')), 'control');

  // 4. No overlapping HUD widgets (dialogs sit above the HUD on purpose and are not widgets).
  const widgets = [...document.querySelectorAll('.hud-app [data-widget]')].filter(visible);
  pairs(widgets, 'widget');

  // 5. No clipped text: every element that clips (overflow other than visible) shows all its content,
  //    unless it is a declared scroll area itself or a declared ellipsis with a title. Elements inside
  //    a scroll area are checked too (the scroller's own clipping is the only one excused).
  for (const el of all) {
    if (el.hasAttribute('data-scroll')) continue;
    const s = getComputedStyle(el);
    if (s.overflowX === 'visible' && s.overflowY === 'visible') continue;
    if (el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1) continue;
    if ((el.dataset.clip === 'ellipsis' && el.title) || !(el.textContent ?? '').trim()) continue;
    out.push(`clipped: ${label(el)} ${el.scrollWidth}x${el.scrollHeight} in ${el.clientWidth}x${el.clientHeight}`);
  }
  return out;
}

/** Marks the controls Tab must reach (inside the top dialog when one is open); returns their count and the unnamed ones. */
export function tabTargets() {
  const dialogs = [...document.querySelectorAll('.bc-modal [role=dialog]')];
  const scope = dialogs.at(-1) ?? document.querySelector('.hud-app');
  const sel = 'a[href],button:not([disabled]),input:not([disabled]):not([type=hidden]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
  const els = [...scope.querySelectorAll(sel)].filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden' && el.tabIndex >= 0;
  });
  const named = (el) => {
    if ((el.getAttribute('aria-label') ?? '').trim()) return true;
    const by = el.getAttribute('aria-labelledby');
    if (by && by.split(' ').some((id) => document.getElementById(id)?.textContent?.trim())) return true;
    if (el.labels?.length && [...el.labels].some((l) => l.textContent.trim())) return true;
    return !!((el.textContent ?? '').trim() || (el.title ?? '').trim());
  };
  els.forEach((el, i) => el.setAttribute('data-tab-probe', String(i)));
  return { count: els.length, dialog: dialogs.length > 0, unnamed: els.filter((el) => !named(el)).map((el) => el.outerHTML.slice(0, 90)) };
}

/** Where focus is now: probe id, box (panel or dialog), rectangle, and whether it is inside the top dialog. */
export function focusInfo() {
  const el = document.activeElement;
  const dialogs = [...document.querySelectorAll('.bc-modal [role=dialog]')];
  const top = dialogs.at(-1);
  const r = el?.getBoundingClientRect();
  // Focus scrolls its region, so positions are taken in content coordinates (scroll offsets added back).
  let shift = 0;
  for (let a = el?.parentElement; a && a !== document.body; a = a.parentElement) if (/auto|scroll/.test(getComputedStyle(a).overflowY)) shift += a.scrollTop;
  const box = el?.closest('.bc-panel, [role=dialog], [data-widget]');
  if (box && !box.dataset.boxId) box.dataset.boxId = String(Math.random()).slice(2, 10);
  return {
    id: el?.closest('[data-tab-probe]')?.getAttribute('data-tab-probe') ?? null,
    box: box?.dataset.boxId ?? null,
    top: (r?.top ?? 0) + shift,
    height: r?.height ?? 0,
    left: r?.left ?? 0,
    cy: r ? r.top + shift + r.height / 2 : 0,
    inDialog: top ? !!el && top.contains(el) : true,
    what: el ? el.outerHTML.slice(0, 80) : 'nothing',
  };
}

/**
 * Clicks enabled, visible controls not in `done` in turn (new ones too, as dialogs open) and lists
 * those that asked the kit for no sound. Stops after a click that took untested controls away (a
 * dialog closed), so the caller reloads and goes on. Runs in the page; needs window.__hud.sounds.
 * Links do not navigate (their default is cancelled); the selected tab is skipped (re-selecting it
 * does nothing, so it stays silent on purpose).
 */
export async function silentControls(done) {
  const stopNav = (e) => { if (e.target instanceof Element && e.target.closest('a[href]')) e.preventDefault(); };
  document.addEventListener('click', stopNav, true);
  const sounds = window.__hud.sounds;
  const keyOf = (el) => [el.tagName.toLowerCase(), el.getAttribute('class') ?? '', el.getAttribute('aria-label') ?? '', (el.textContent ?? '').trim().slice(0, 40)].join(' | ');
  const tested = new Set(done);
  const fresh = [];
  const silent = [];
  const open = () => [...document.querySelectorAll('button, a[href], [role=tab], summary, [role=switch]')].filter((e) => !tested.has(keyOf(e)) && !e.disabled && e.getAttribute('aria-selected') !== 'true' && e.checkVisibility() && !e.closest('[inert]'));
  for (let n = 0; n < 300; n++) {
    const before = open();
    const el = before[0];
    if (!el) break;
    const key = keyOf(el);
    tested.add(key);
    fresh.push(key);
    const heard = sounds.length;
    sessionStorage.setItem('hud-sweep', JSON.stringify({ key, heard: Number(sessionStorage.getItem('hud-sounds') ?? 0) }));
    el.click();
    await new Promise((r) => setTimeout(r, 40));
    if (sounds.length === heard) silent.push(key);
    const now = new Set(open().map(keyOf));
    if (before.slice(1).some((e) => !now.has(keyOf(e)))) break;
  }
  document.removeEventListener('click', stopNav, true);
  return { silent, fresh };
}
