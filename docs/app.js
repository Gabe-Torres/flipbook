/* Flipbook reader. Page images and text come from the book open in this browser. */
(() => {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const V = window.APP_VERSION || { version: 'dev' };

  let SESSION = null;
  let RATIO = 1.35;
  let epoch = 0;
  let bookmarks = [];
  let trail = [];
  let recent = [];
  let bookId = '';
  let outline = [];
  let chapters = [];
  let doneKeys = new Set();
  let annotations = [];
  let annoMode = 'read';
  let activeNote = '';
  let noteFindAt = -1;
  let chapterEdit = '';
  let noteEdit = null;
  let markDrag = null;
  let DATA = { pages: [] };
  let flip = null, mode = null, imgs = [], current = 0, N = 0, phone = false, land = false;
  let wired = false;
  const state = { page: 0, layout: 'auto', zoom: 1, sidebar: false };

  function toast(msg, action, fn, ms = 2600) {
    const t = $('#toast'); if (!t) return;
    toast._hint = false;
    $('.msg', t).textContent = msg;
    const a = $('.act', t);
    if (action) { a.textContent = action; a.classList.remove('hidden'); a.onclick = () => { t.classList.add('hidden'); fn(); }; }
    else a.classList.add('hidden');
    t.classList.remove('hidden');
    clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add('hidden'), ms);
  }
  window.FlipbookToast = toast;

  // Hover or keyboard focus on a control names its shortcut, then the note closes itself.
  // A status message that is already on screen stays put.
  let hintTimer = 0;
  function showHint(key) {
    const msg = 'Press ' + key;
    const t = $('#toast');
    if (!t || !key) return;
    if (!t.classList.contains('hidden') && !toast._hint) return;
    if (toast._hint && !t.classList.contains('hidden') && $('.msg', t).textContent === msg) return;
    toast(msg, null, null, 2000);
    toast._hint = true;
  }
  function shortcutEl(target) {
    return target && target.closest ? target.closest('[data-shortcut]') : null;
  }
  document.addEventListener('pointerover', (e) => {
    if (e.pointerType === 'touch' || !matchMedia('(hover: hover)').matches) return;
    const el = shortcutEl(e.target);
    if (!el || el.contains(e.relatedTarget)) return;
    clearTimeout(hintTimer);
    hintTimer = setTimeout(() => {
      if (!el.isConnected || (!el.matches(':hover') && document.activeElement !== el)) return;
      showHint(el.dataset.shortcut);
    }, 400);
  });
  document.addEventListener('pointerout', (e) => {
    const el = shortcutEl(e.target);
    if (!el || el.contains(e.relatedTarget)) return;
    clearTimeout(hintTimer);
  });
  document.addEventListener('focusin', (e) => {
    const el = shortcutEl(e.target);
    if (!el || !el.matches(':focus-visible')) return;
    clearTimeout(hintTimer);
    showHint(el.dataset.shortcut);
  });

  function saveState() {
    if (!SESSION) return;
    state.page = current;
    SESSION.onState && SESSION.onState({
      lastPage: current,
      layout: state.layout,
      zoom: state.zoom,
      sidebar: !!state.sidebar
    });
  }
  function saveBookmarks() { if (SESSION && SESSION.onBookmarks) SESSION.onBookmarks(bookmarks.slice()); }
  function saveRecent() { if (SESSION && SESSION.onRecent) SESSION.onRecent(recent.slice()); }
  let turns = {};
  function cleanTurns(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    Object.keys(raw).forEach((key) => {
      const page = Number(key);
      const quarter = raw[key] | 0;
      if (!Number.isInteger(page) || page < 0 || page >= N || quarter < 1 || quarter > 3) return;
      out[page] = quarter;
    });
    return out;
  }
  function turnOf(page) {
    const quarter = turns[page] | 0;
    return quarter >= 1 && quarter <= 3 ? quarter : 0;
  }
  function applyTurn(el, page) {
    if (!el) return;
    const quarter = turnOf(page);
    if (quarter) el.dataset.turn = String(quarter);
    else delete el.dataset.turn;
  }
  function paintTurns() {
    $$('#book .page').forEach((el) => applyTurn(el, +el.dataset.i));
    $$('#thumbs .thumb').forEach((el) => applyTurn(el, +el.dataset.i));
    $$('.result').forEach((el) => applyTurn(el, +el.dataset.i));
    applyTurn($('#zFrame'), zPage);
  }
  function saveTurns() {
    if (SESSION && SESSION.onState) SESSION.onState({ turns: { ...turns } });
  }
  function turnMessage(page, quarter) {
    const n = page + 1;
    if (quarter === 1) return 'Page ' + n + ' turned right.';
    if (quarter === 2) return 'Page ' + n + ' upside down.';
    if (quarter === 3) return 'Page ' + n + ' turned left.';
    return 'Page ' + n + ' upright.';
  }
  function turnPage(page) {
    if (!SESSION || !N) return;
    page = page == null ? current : page | 0;
    if (page < 0 || page >= N) return;
    const next = (turnOf(page) + 1) % 4;
    if (next === 0) delete turns[page];
    else turns[page] = next;
    paintTurns();
    saveTurns();
    toast(turnMessage(page, next));
  }
  function spreadOf(index) {
    if (mode === 'landscape' && index > 0) {
      const left = index % 2 === 1 ? index : index - 1;
      return [left, left + 1].filter((page) => page < N);
    }
    return [index];
  }
  function rightHandPage() {
    const pages = spreadOf(zoomOpen() ? zPage : current);
    return pages.length > 1 ? pages[1] : -1;
  }
  function turnRightPage() {
    if (!SESSION || !N) return;
    const page = rightHandPage();
    if (page < 0) {
      toast('This page is by itself.');
      return;
    }
    turnPage(page);
  }
  function renderTurnRight() {
    const btn = $('#btnTurnRight');
    if (!btn) return;
    const pages = spreadOf(current);
    const right = pages.length > 1 ? pages[1] : -1;
    btn.disabled = right < 0;
    btn.setAttribute('aria-label', right < 0 ? 'This page is by itself.' : 'Turn page ' + (right + 1));
  }

  function detectDevice() {
    const coarsePointer = matchMedia('(pointer: coarse)').matches;
    const w = innerWidth, h = innerHeight;
    phone = w <= 700 || (coarsePointer && Math.min(w, h) <= 520);
    land = phone && w > h;
    document.body.classList.toggle('phone', phone);
    document.body.classList.toggle('land', land);
    placeSearch();
  }
  const coarse = () => matchMedia('(pointer: coarse)').matches || (navigator.maxTouchPoints > 0 && !matchMedia('(hover: hover)').matches);
  function stageBox() {
    const st = $('#stage'); const cs = getComputedStyle(st);
    let w = st.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    let h = st.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    if (w < 20) w = Math.max(200, innerWidth - 24);
    if (h < 20) h = Math.max(200, innerHeight - 120);
    return { w, h };
  }
  function computeLayout() {
    const { w, h } = stageBox();
    const pwSpread = Math.min(w / 2, h / RATIO), pwSingle = Math.min(w, h / RATIO);
    let m;
    if (state.layout === 'single') m = 'portrait';
    else if (state.layout === 'spread') m = 'landscape';
    else m = phone ? 'portrait' : ((w >= 700 && pwSpread >= pwSingle * 0.7) ? 'landscape' : 'portrait');
    const pw = Math.max(50, Math.floor(m === 'landscape' ? pwSpread : pwSingle));
    return { m, pw, ph: Math.floor(pw * RATIO) };
  }
  function sizeBook(L) {
    const b = $('#book'); if (!b) return;
    b.style.width = (L.m === 'landscape' ? L.pw * 2 : L.pw) + 'px';
    b.style.height = L.ph + 'px';
  }
  function build(startAt) {
    const myEpoch = epoch;
    const L = computeLayout(); mode = L.m;
    if (flip) { try { flip.destroy(); } catch (e) {} flip = null; }
    $('#bookWrap').innerHTML = '<div id="book"></div>';
    sizeBook(L);
    imgs = [];
    const nodes = [];
    for (let i = 0; i < N; i++) {
      const d = document.createElement('div');
      d.className = 'page'; d.dataset.density = (i === 0 || i === N - 1) ? 'hard' : 'soft'; d.dataset.i = i;
      const im = document.createElement('img'); im.alt = `Page ${i + 1}`; im.draggable = false; im.decoding = 'async';
      d.appendChild(im); nodes.push(d); imgs.push(im);
    }
    const pw = SESSION.pageWidth || 1000;
    const ph = SESSION.pageHeight || Math.round(pw * RATIO);
    const curl = curls();
    flip = new St.PageFlip($('#book'), {
      width: pw, height: ph, size: 'stretch',
      minWidth: L.m === 'portrait' ? 100000 : 50, maxWidth: 4000, minHeight: 50, maxHeight: 6000,
      showCover: true, usePortrait: true, autoSize: false, drawShadow: curl,
      maxShadowOpacity: 0.5, flippingTime: phone ? 550 : 700, mobileScrollSupport: false,
      showPageCorners: curl && annoMode === 'read' && !phone && !coarse(), disableFlipByClick: true,
      useMouseEvents: curl && annoMode === 'read' && !coarse(), swipeDistance: 30,
      startPage: Math.max(0, Math.min(N - 1, startAt || 0))
    });
    flip.loadFromHTML(nodes);
    installBackwardTurn(flip);
    flip.on('flip', (e) => { if (myEpoch === epoch) onPage(e.data); });
    flip.on('changeState', (e) => {
      if (myEpoch !== epoch || !e || e.data !== 'flipping') return;
      paperArmed = true;
      playPaperSound();
    });
    renderRibbons();
    paintMarks();
    paintTurns();
    onPage(flip.getCurrentPageIndex());
  }
  function relayout(force) {
    if (!SESSION || !N) return;
    const wasPhone = phone, wasLand = land;
    detectDevice();
    const L = computeLayout();
    if (force || L.m !== mode || wasPhone !== phone || wasLand !== land) { build(current); return; }
    sizeBook(L); if (flip) flip.update();
  }
  let rt = null;
  const onResize = () => {
    if (!document.body.classList.contains('reading')) return;
    sizeBook(computeLayout());
    clearTimeout(rt); rt = setTimeout(() => relayout(false), 160);
    if (zoomOpen()) zoomApply();
  };
  addEventListener('resize', () => { onResize(); layoutThumbs(); });
  addEventListener('orientationchange', () => setTimeout(() => relayout(true), 250));

  function visiblePages() {
    return spreadOf(current);
  }
  function ensureLoaded(i) {
    const myEpoch = epoch;
    const jobs = [];
    for (let k = i - 2; k <= i + 4; k++) {
      if (k < 0 || k >= N || !imgs[k] || imgs[k].getAttribute('src') || imgs[k].dataset.loading) continue;
      imgs[k].dataset.loading = '1';
      const index = k;
      jobs.push(SESSION.getPageUrl(index).then((url) => {
        if (myEpoch !== epoch || !imgs[index]) return;
        if (url) imgs[index].src = url;
      }).catch(() => {}));
    }
    return Promise.all(jobs);
  }
  function onPage(i) {
    if (!SESSION) return;
    const step = Math.abs(i - current);
    if (step > 0 && step <= 2 && !paperArmed) playPaperSound();
    paperArmed = false;
    current = i; ensureLoaded(i);
    const input = $('#pageInput');
    if (input) input.value = i + 1;
    $$('.bb-num').forEach((el) => { el.textContent = i + 1; });
    $$('.thumb.current').forEach((t) => t.classList.remove('current'));
    const th = $(`.thumb[data-i="${i}"]`);
    if (th) { th.classList.add('current'); if (!$('#sidebar').classList.contains('hidden')) th.scrollIntoView({ block: 'nearest' }); }
    state.page = i;
    saveState();
    updateBmToggle();
    renderProgress();
    renderHeading();
    paintFold();
  }
  let turningBack = false;
  let paperArmed = false;
  function curls() {
    try { return localStorage.getItem('flipbook.animate') !== '0'; } catch (e) { return true; }
  }
  function paperOn() {
    try { return localStorage.getItem('flipbook.paper') === '1'; } catch (e) { return false; }
  }
  function pageDimOn() {
    try { return localStorage.getItem('flipbook.dim') === '1'; } catch (e) { return false; }
  }
  function applyPageDim() {
    if (pageDimOn()) document.documentElement.setAttribute('data-page', 'dim');
    else document.documentElement.removeAttribute('data-page');
  }
  function setPageDim(on, announce) {
    try { localStorage.setItem('flipbook.dim', on ? '1' : '0'); } catch (e) {}
    applyPageDim();
    renderMenu();
    if (announce) toast(on ? 'Page dimmed' : 'Page at full brightness');
  }
  applyPageDim();
  function foldOn() {
    try { return localStorage.getItem('flipbook.fold') !== '0'; } catch (e) { return true; }
  }
  function applyFold() {
    if (foldOn()) document.documentElement.setAttribute('data-fold', 'on');
    else document.documentElement.removeAttribute('data-fold');
  }
  function paintFold() {
    const book = $('#book');
    if (!book) return;
    book.classList.toggle('spread', visiblePages().length > 1);
  }
  function setFold(on, announce) {
    try { localStorage.setItem('flipbook.fold', on ? '1' : '0'); } catch (e) {}
    applyFold();
    renderMenu();
    if (announce) toast(on ? 'Shadow in the fold' : 'Fold shadow off');
  }
  applyFold();
  function playPaperSound() {
    if (!paperOn() || !window.Fairy || !Fairy.playPaper) return;
    Fairy.playPaper();
  }
  function setPaper(on) {
    try { localStorage.setItem('flipbook.paper', on ? '1' : '0'); } catch (e) {}
    if (on) playPaperSound();
  }
  function setPageTurn(on, announce) {
    try { localStorage.setItem('flipbook.animate', on ? '1' : '0'); } catch (e) {}
    turningBack = false;
    renderMenu();
    if (SESSION && N) build(current);
    if (announce) toast(on ? 'Page turn animation on' : 'Pages turn instantly');
  }
  function showJumpBack() {
    const btn = $('#btnBack');
    if (!btn) return;
    const dest = trail.length ? trail[trail.length - 1] : null;
    btn.classList.toggle('hidden', dest == null);
    if (dest == null) return;
    btn.textContent = 'Back to ' + (dest + 1);
    btn.setAttribute('aria-label', 'Back to page ' + (dest + 1));
  }
  function rememberJump(dest) {
    dest = dest | 0;
    if (dest === current || dest < 0 || dest >= N) return;
    if (trail[trail.length - 1] !== current) {
      trail.push(current);
      if (trail.length > 8) trail.shift();
    }
    showJumpBack();
  }
  function jumpBack() {
    if (!trail.length) return;
    const dest = trail.pop();
    showJumpBack();
    go(dest, false);
    toast('Back to page ' + (dest + 1));
  }
  function go(i, doAnim = true) {
    i = Math.max(0, Math.min(N - 1, i | 0));
    ensureLoaded(i);
    if (!flip || turningBack) return;
    const from = flip.getCurrentPageIndex();
    const distance = Math.abs(i - from);
    const portrait = onePage(flip);
    const curl = doAnim && curls();
    if (curl && portrait && i < from) {
      if (from - i === 1) curlPortraitBack(flip);
      else flip.turnToPage(i);
      return;
    }
    if (curl && distance > 0 && distance <= 2) viaLib(() => flip.flip(i));
    else flip.turnToPage(i);
  }
  function viaLib(fn) { if (!flip) return; const st = flip.getSettings(); st.disableFlipByClick = false; try { fn(); } finally { st.disableFlipByClick = true; } }
  function instantStep(dir) {
    const cur = flip.getCurrentPageIndex();
    let dest;
    if (onePage(flip)) dest = cur + dir;
    else if (dir > 0) dest = cur === 0 ? 1 : cur + 2;
    else dest = cur <= 1 ? 0 : cur - 2;
    if (dest >= 0 && dest < N && dest !== cur) flip.turnToPage(dest);
  }
  const next = () => {
    if (!flip || turningBack) return;
    ensureLoaded(current + (onePage(flip) ? 1 : 2));
    if (curls()) viaLib(() => flip.flipNext()); else instantStep(1);
  };
  const prev = () => {
    if (!flip || turningBack) return;
    ensureLoaded(current - 1);
    if (curls()) viaLib(() => flip.flipPrev()); else instantStep(-1);
  };
  function onePage(book) {
    return mode === 'portrait' || !!(book && book.getOrientation && book.getOrientation() === 'portrait');
  }
  // In one-page mode the library curls backward on a page that sits off screen,
  // so nothing moves until the snap. Run the same forward curl, mirrored, with
  // the previous page underneath. Wide spreads already curl the left page.
  function installBackwardTurn(book) {
    const orig = book.flipPrev.bind(book);
    book.flipPrev = (corner) => {
      if (onePage(book)) curlPortraitBack(book);
      else orig(corner);
    };
  }
  function curlPortraitBack(book) {
    if (turningBack || !book) return;
    const from = book.getCurrentPageIndex();
    if (from <= 0) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      book.turnToPage(from - 1);
      return;
    }
    const pages = book.getPageCollection();
    const host = document.getElementById('book');
    const prevImg = imgs[from - 1];
    if (!prevImg || !prevImg.getAttribute('src')) {
      turningBack = true;
      ensureLoaded(from - 1).then(() => {
        turningBack = false;
        if (flip !== book || book.getCurrentPageIndex() !== from) return;
        curlPortraitBack(book);
      });
      return;
    }
    const stamp = epoch;
    turningBack = true;
    host.classList.add('curl-back');
    const origBottom = pages.getBottomPage.bind(pages);
    const origShowNext = pages.showNext.bind(pages);
    const savedIndex = pages.currentPageIndex;
    let restored = false;
    const restore = () => {
      if (restored) return;
      restored = true;
      pages.getBottomPage = origBottom;
      pages.showNext = origShowNext;
      if (pages.currentPageIndex === 0 && savedIndex !== 0) pages.currentPageIndex = savedIndex;
      host.classList.remove('curl-back');
      turningBack = false;
    };
    pages.getBottomPage = function(direction) {
      if (direction === 0) {
        const prev = this.pages[from - 1];
        if (prev) return prev;
      }
      return origBottom(direction);
    };
    pages.showNext = function() {
      pages.getBottomPage = origBottom;
      pages.showNext = origShowNext;
      host.classList.remove('curl-back');
      turningBack = false;
      restored = true;
      if (stamp === epoch && flip === book) this.show(from - 1);
    };
    // A forward curl is refused on the last page. The check only reads the index.
    if (savedIndex >= book.getPageCount() - 1) pages.currentPageIndex = Math.max(0, savedIndex - 1);
    viaLib(() => book.flipNext('top'));
    const ms = (book.getSettings && book.getSettings().flippingTime) || 700;
    setTimeout(() => {
      if (!turningBack || stamp !== epoch) return;
      restore();
      if (flip === book && book.getCurrentPageIndex() === from) book.turnToPage(from - 1);
    }, ms + 400);
  }

  (function gestures() {
    const stage = $('#stage');
    let down = null, lastTap = null, tapTimer = null, pinchActive = false;
    const pts = new Map();
    stage.addEventListener('pointerdown', (e) => {
      if (!SESSION || annoMode !== 'read') return;
      pts.set(e.pointerId, e);
      down = pts.size === 1 ? { x: e.clientX, y: e.clientY, t: Date.now() } : null;
    });
    const end = (e) => {
      const had = pts.has(e.pointerId); pts.delete(e.pointerId);
      if (!had || !down) { if (!pts.size) down = null; return; }
      const dx = e.clientX - down.x, dy = e.clientY - down.y, dt = Date.now() - down.t; down = null;
      if (!SESSION || !flip || annoMode !== 'read') return;
      if (Math.hypot(dx, dy) > 12) {
        if (!coarse() || pinchActive) return;
        if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.3 && dt < 900) { if (dx < 0) next(); else prev(); }
        return;
      }
      if (dt > 450) return;
      if (e.target.closest('button')) return;
      const x = e.clientX, y = e.clientY;
      if (lastTap && Date.now() - lastTap.t < 320 && Math.hypot(x - lastTap.x, y - lastTap.y) < 40) {
        clearTimeout(tapTimer); lastTap = null; zoomOpenAt(pageAtPoint(x), x, y); return;
      }
      lastTap = { x, y, t: Date.now() };
      clearTimeout(tapTimer);
      tapTimer = setTimeout(() => {
        lastTap = null;
        const book = $('#book'); if (!book) return;
        const r = book.getBoundingClientRect();
        if (x < r.left || x > r.right || y < r.top || y > r.bottom) return;
        const f = (x - r.left) / r.width;
        if (phone || mode === 'portrait') { if (f < 0.35) prev(); else if (f > 0.65) next(); }
        else { if (f < 0.5) prev(); else next(); }
      }, 300);
    };
    stage.addEventListener('pointerup', end);
    stage.addEventListener('pointercancel', (e) => { pts.delete(e.pointerId); down = null; });

    addEventListener('touchstart', (e) => {
      if (!SESSION || zoomOpen() || annoMode !== 'read' || e.touches.length < 2 || !e.target.closest('#stage')) return;
      e.preventDefault(); e.stopPropagation();
      try { if (flip && flip.ui) flip.ui.touchPoint = null; } catch (er) {}
      const [a, b] = e.touches; const cx = (a.clientX + b.clientX) / 2, cy = (a.clientY + b.clientY) / 2;
      pinchActive = true; setTimeout(() => { pinchActive = false; }, 600);
      zoomOpenAt(pageAtPoint(cx, cy), cx, cy, 1);
      startPinch(e.touches);
    }, { capture: true, passive: false });
  })();
  function pageAtPoint(x) {
    const vis = visiblePages(); if (vis.length < 2) return vis[0];
    const r = $('#book').getBoundingClientRect(); return x < r.left + r.width / 2 ? vis[0] : vis[1];
  }

  let zScale = 1, zPage = 0, pinchS = null;
  const zoomOpen = () => !$('#zoom').classList.contains('hidden');
  function zoomOpenAt(i, cx, cy, scale) {
    zPage = i == null ? current : i;
    $('#zoom').classList.remove('hidden');
    zScale = scale || (state.zoom > 1 ? state.zoom : 1);
    zoomShow(); zoomApply();
    if (cx != null) {
      const s = $('#zScroll');
      requestAnimationFrame(() => {
        s.scrollLeft = (s.scrollWidth - s.clientWidth) * (cx / innerWidth);
        s.scrollTop = (s.scrollHeight - s.clientHeight) * (cy / innerHeight);
      });
    }
  }
  function zoomShow() {
    const i = zPage;
    const myEpoch = epoch;
    SESSION.getPageUrl(i).then((url) => {
      if (myEpoch !== epoch || i !== zPage) return;
      $('#zImg').src = url || '';
    }).catch(() => {});
    $('#zLabel').textContent = `Page ${i + 1}`;
    paintZoomMarks();
    paintSearchGlows();
    paintTurns();
  }
  function fitWidth() { const s = $('#zScroll'); return Math.min(s.clientWidth - (phone ? 8 : 40), (s.clientHeight - (phone ? 8 : 40)) / RATIO); }
  function zoomApply() {
    $('#zImg').style.width = Math.round(fitWidth() * zScale) + 'px';
    $('#zImg').style.margin = phone ? '4px auto' : '';
    $('#zPct').textContent = Math.round(zScale * 100) + '%';
  }
  function zoomTo(scale, cx, cy) {
    const s = $('#zScroll'), r = s.getBoundingClientRect();
    cx = cx == null ? s.clientWidth / 2 : cx - r.left; cy = cy == null ? s.clientHeight / 2 : cy - r.top;
    const old = zScale; zScale = Math.max(0.5, Math.min(6, scale));
    const rx = (s.scrollLeft + cx) / Math.max(1, s.scrollWidth), ry = (s.scrollTop + cy) / Math.max(1, s.scrollHeight);
    zoomApply();
    if (old !== zScale) { s.scrollLeft = rx * s.scrollWidth - cx; s.scrollTop = ry * s.scrollHeight - cy; }
    state.zoom = zScale; saveState();
  }
  const zoomBy = (f, cx, cy) => zoomTo(zScale * f, cx, cy);
  const zoomClose = () => { $('#zoom').classList.add('hidden'); if (zPage !== current) go(zPage, false); };
  function zStep(d) { const n = zPage + d; if (n < 0 || n >= N) return; zPage = n; zoomShow(); $('#zScroll').scrollTop = 0; }
  function startPinch(touches) {
    const [a, b] = touches;
    pinchS = { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), s: zScale };
  }
  (function zoomGestures() {
    const s = $('#zScroll'); let d = null;
    s.addEventListener('mousedown', (e) => { d = { x: e.clientX, y: e.clientY, l: s.scrollLeft, t: s.scrollTop }; s.classList.add('drag'); e.preventDefault(); });
    addEventListener('mousemove', (e) => { if (!d) return; s.scrollLeft = d.l - (e.clientX - d.x); s.scrollTop = d.t - (e.clientY - d.y); });
    addEventListener('mouseup', () => { d = null; s.classList.remove('drag'); });
    s.addEventListener('wheel', (e) => { if (e.ctrlKey || e.metaKey) { e.preventDefault(); zoomBy(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX, e.clientY); } }, { passive: false });
    $('#zImg').addEventListener('dblclick', (e) => zoomTo(zScale < 1.9 ? 2.5 : 1, e.clientX, e.clientY));
    let sw = null, lastTap = 0;
    addEventListener('touchstart', (e) => {
      if (!zoomOpen() || !e.target.closest('#zScroll')) return;
      if (e.touches.length === 2) { e.preventDefault(); startPinch(e.touches); sw = null; }
      else if (e.touches.length === 1) { const t = e.touches[0]; sw = { x: t.clientX, y: t.clientY, t: Date.now() }; }
    }, { passive: false });
    addEventListener('touchmove', (e) => {
      if (!zoomOpen() || !pinchS) return;
      if (e.touches.length >= 2) {
        e.preventDefault(); e.stopPropagation();
        const [a, b] = e.touches;
        zoomTo(pinchS.s * Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) / pinchS.d, (a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
      }
    }, { capture: true, passive: false });
    addEventListener('touchend', (e) => {
      if (pinchS && e.touches.length < 2) { pinchS = null; e.stopPropagation(); if (zScale < 1) zoomTo(1); return; }
      if (!zoomOpen() || !sw || e.touches.length) return;
      const t = e.changedTouches[0], dx = t.clientX - sw.x, dy = t.clientY - sw.y, dt = Date.now() - sw.t; sw = null;
      if (Math.hypot(dx, dy) < 10 && dt < 300) {
        if (Date.now() - lastTap < 320) { lastTap = 0; zoomTo(zScale < 1.9 ? 2.5 : 1, t.clientX, t.clientY); } else lastTap = Date.now();
      } else if (zScale <= 1.05 && Math.abs(dx) > 60 && Math.abs(dy) < 80 && dt < 600) zStep(dx < 0 ? 1 : -1);
    }, { capture: true });
  })();
  addEventListener('gesturestart', (e) => e.preventDefault());

  function buildThumbs() {
    const box = $('#thumbs'); const frag = document.createDocumentFragment();
    const myEpoch = epoch;
    for (let i = 0; i < N; i++) {
      const t = document.createElement('div'); t.className = 'thumb'; t.dataset.i = i;
      const im = document.createElement('img'); im.alt = ''; im.decoding = 'async';
      const aspect = RATIO > 0.2 ? 1 / RATIO : 0.772;
      im.width = 200; im.height = Math.max(1, Math.round(200 / aspect));
      const label = document.createElement('span'); label.textContent = String(i + 1);
      t.appendChild(im); t.appendChild(label);
      const index = i;
      SESSION.getThumbUrl(index).then((url) => { if (myEpoch === epoch && url) im.src = url; }).catch(() => {});
      t.onclick = () => { go(index); if (phone) closeSheet('sidebar'); };
      frag.appendChild(t);
    }
    box.appendChild(frag);
    layoutThumbs();
    paintTurns();
  }
  function layoutThumbs() {
    const grid = $('#thumbs');
    if (!grid) return;
    const card = grid.querySelector('.thumb');
    const width = card ? card.clientWidth : 0;
    if (width < 16) return;
    const ratio = RATIO > 0.2 ? RATIO : 1.3;
    const height = Math.max(48, Math.round(width * ratio));
    const px = height + 'px';
    grid.style.setProperty('--thumb-h', px);
    grid.style.gridAutoRows = px;
    grid.querySelectorAll('.thumb').forEach((el) => { el.style.height = px; el.style.minHeight = px; });
  }
  function setSidebar(open) {
    $('#sidebar').classList.toggle('hidden', !open);
    document.body.classList.toggle('sb', open && !phone);
    if (!phone) { state.sidebar = open; saveState(); relayout(true); }
    const th = $('.thumb.current'); if (open && th) th.scrollIntoView({ block: 'center' });
    if (open) requestAnimationFrame(layoutThumbs);
  }

  const SHEETS = { search: '#searchSheet', bookmarks: '#bookmarksSheet', contents: '#contentsSheet', notes: '#notesSheet', menu: '#menuSheet', sidebar: '#sidebar' };
  const PANEL_SHEETS = ['bookmarks', 'contents', 'notes', 'menu', 'search'];
  function blockersOpen() {
    const importer = $('#importer'), offer = $('#ocrOffer');
    return (importer && !importer.classList.contains('hidden')) || (offer && !offer.classList.contains('hidden'));
  }
  function openSheet(name) {
    if (!SESSION || blockersOpen()) return;
    if (name === 'sidebar') { setSidebar($('#sidebar').classList.contains('hidden')); return; }
    if (name === 'search' && !phone) { $('#searchInput').focus(); $('#searchResults').classList.remove('hidden'); renderSearch($('#searchInput').value); return; }
    for (const k of PANEL_SHEETS) if (k !== name) $(SHEETS[k]).classList.add('hidden');
    const el = $(SHEETS[name]);
    el.classList.remove('hidden');
    if (name === 'bookmarks') renderBookmarks();
    if (name === 'contents') renderContents();
    if (name === 'notes') renderNotes();
    if (name === 'menu') { renderMenu(); document.dispatchEvent(new CustomEvent('flipbook-menu')); }
    if (name === 'search') { $('#searchResults').classList.remove('hidden'); renderSearch($('#searchInput').value); setTimeout(() => $('#searchInput').focus(), 50); }
  }
  function closeSheet(name) {
    if (name === 'sidebar') { if (!$('#sidebar').classList.contains('hidden')) setSidebar(false); return; }
    const el = $(SHEETS[name]); if (el) el.classList.add('hidden');
    if (name === 'search') { const input = $('#searchInput'); if (input) input.blur(); }
  }
  const anySheetOpen = () => ['#searchSheet', '#bookmarksSheet', '#contentsSheet', '#notesSheet', '#menuSheet'].some((s) => !$(s).classList.contains('hidden')) || (phone && !$('#sidebar').classList.contains('hidden'));
  function closeAll() { PANEL_SHEETS.forEach(closeSheet); if (phone) closeSheet('sidebar'); }
  function placeSearch() {
    const s = $('#search'); if (!s) return;
    if (phone && s.parentElement.id !== 'searchSheet') $('#searchSheet').appendChild(s);
    if (!phone && s.parentElement.id === 'searchSheet') { $('.topbar .tools').before(s); $('#searchSheet').classList.add('hidden'); }
  }

  const isBm = (p) => bookmarks.some((b) => b.page === p);
  function updateBmToggle() {
    const on = visiblePages().some(isBm);
    $$('.bm-toggle').forEach((b) => {
      b.classList.toggle('on', on);
      const label = b.querySelector('span') || b;
      label.textContent = on ? '★' : '☆';
      b.title = on ? 'Remove bookmark (B)' : 'Bookmark this page (B)';
    });
    $$('.thumb.bm').forEach((t) => t.classList.remove('bm'));
    bookmarks.forEach((b) => { const t = $(`.thumb[data-i="${b.page}"]`); if (t) t.classList.add('bm'); });
    const count = $('#bmCount');
    if (count) count.textContent = bookmarks.length ? `${bookmarks.length}` : '';
  }
  function renderRibbons() {
    $$('.page .ribbon').forEach((r) => r.remove());
    bookmarks.forEach((b) => {
      const pg = imgs[b.page] && imgs[b.page].parentElement;
      if (pg) { const r = document.createElement('div'); r.className = 'ribbon'; pg.appendChild(r); }
    });
  }
  function upsertBookmark(page, label) {
    page = Math.max(0, Math.min(N - 1, page));
    const ex = bookmarks.find((b) => b.page === page);
    if (ex) ex.label = label; else bookmarks.push({ page, label, ts: Date.now() });
    bookmarks.sort((a, b) => a.page - b.page);
    saveBookmarks(); renderRibbons(); updateBmToggle(); renderBookmarks();
  }
  function removeBookmark(page, undo = true) {
    const ex = bookmarks.find((b) => b.page === page); if (!ex) return;
    bookmarks = bookmarks.filter((b) => b.page !== page);
    saveBookmarks(); renderRibbons(); updateBmToggle(); renderBookmarks();
    if (undo) toast(`Removed bookmark on page ${page + 1}`, 'Undo', () => upsertBookmark(ex.page, ex.label), 4000);
  }
  function toggleBookmark() {
    const vis = visiblePages(); const marked = vis.find(isBm);
    if (marked != null) removeBookmark(marked); else openBmDialog(vis[0]);
  }
  function openBmDialog(page) {
    const ex = bookmarks.find((b) => b.page === page);
    $('#dlgTitle').textContent = ex ? 'Edit bookmark' : 'Add bookmark';
    $('#dlgPage').value = page + 1; $('#dlgPage').max = N; $('#dlgLabel').value = ex ? ex.label : '';
    $('#dlgRemove').classList.toggle('hidden', !ex);
    $('#dialog').classList.remove('hidden');
    $('#dlgLabel').focus();
  }
  const closeDialog = () => { $('#dialog').classList.add('hidden'); if (document.activeElement && document.activeElement.closest('#dialog')) document.activeElement.blur(); };
  function renderBookmarks() {
    const list = $('#bmList'); if (!list) return;
    if (!bookmarks.length) { list.replaceChildren(); list.innerHTML = '<div class="bm-empty">No bookmarks yet.<br>Tap the star or press B on any page.</div>'; return; }
    list.innerHTML = bookmarks.map((b) => `<div class="bmitem" data-p="${b.page}">
      <img alt="">
      <div class="t"><b>Page ${b.page + 1}</b><div>${esc(b.label || pageTitle(b.page))}</div></div>
      <div class="acts"><button class="edit" type="button" aria-label="Edit label">✎</button><button class="del" type="button" aria-label="Delete">🗑</button></div></div>`).join('');
    const myEpoch = epoch;
    $$('.bmitem', list).forEach((el) => {
      const p = +el.dataset.p;
      SESSION.getThumbUrl(p).then((url) => { if (myEpoch === epoch && url) el.querySelector('img').src = url; }).catch(() => {});
      el.onclick = (e) => {
        if (e.target.closest('.edit')) { openBmDialog(p); return; }
        if (e.target.closest('.del')) { removeBookmark(p); return; }
        rememberJump(p); go(p); if (phone) closeSheet('bookmarks');
      };
    });
  }
  function pageTitle(i) {
    const text = DATA.pages[i] ? DATA.pages[i].text : '';
    const lines = (text || '').split('\n').map((s) => s.trim()).filter((s) => s.length > 3 && /[a-z]{3}/i.test(s));
    return lines[0] ? lines[0].slice(0, 50) : 'No text on this page';
  }

  const norm = (s) => (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  let NORM = [];
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function snippet(text, ntext, terms) {
    let pos = -1, len = 0;
    for (const t of terms) { const p = ntext.indexOf(t); if (p >= 0 && (pos < 0 || p < pos)) { pos = p; len = t.length; } }
    if (pos < 0) return esc((text || '').slice(0, 140));
    const a = Math.max(0, pos - 60), b = Math.min(text.length, pos + len + 90);
    let s = esc(text.slice(a, b).replace(/\s+/g, ' '));
    for (const t of terms) s = s.replace(new RegExp('(' + t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'gi'), '<mark>$1</mark>');
    return (a > 0 ? '… ' : '') + s + (b < text.length ? ' …' : '');
  }
  const count = (nt, t) => { let c = 0, p = 0; while ((p = nt.indexOf(t, p)) >= 0) { c++; p += t.length; } return c; };
  let lastHits = [], activeIdx = -1, activeSpot = -1;
  let searchTerms = [], searchPhrase = false;
  let pageRuns = null, runsPromise = null;
  function addRecent(q) {
    q = q.trim(); if (q.length < 2) return;
    recent = [q, ...recent.filter((r) => r.toLowerCase() !== q.toLowerCase())].slice(0, 8);
    saveRecent();
  }
  function searchWord(text) {
    return norm(text).replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  }
  function boxesForPage(page) {
    const runs = pageRuns && pageRuns[page] || [];
    if (!runs.length || !searchTerms.length) return [];
    const words = runs.map((run) => ({ ...run, n: searchWord(run.text) })).filter((run) => run.n);
    if (searchPhrase) {
      const phrase = searchTerms[0];
      const joined = words.map((word) => word.n).join(' ');
      const picked = new Set();
      let at = 0;
      while (phrase && (at = joined.indexOf(phrase, at)) >= 0) {
        let cursor = 0;
        for (let i = 0; i < words.length; i++) {
          const end = cursor + words[i].n.length;
          if (end > at && cursor < at + phrase.length) picked.add(i);
          cursor = end + 1;
        }
        at += Math.max(1, phrase.length);
      }
      return [...picked].sort((a, b) => a - b).map((i) => words[i]);
    }
    return words.filter((word) => searchTerms.some((term) => word.n.includes(term)));
  }
  function searchSpots() {
    const spots = [];
    lastHits.forEach((hit) => {
      const boxes = pageRuns ? boxesForPage(hit.i) : [];
      if (!boxes.length) spots.push({ page: hit.i, n: -1 });
      else boxes.forEach((_, n) => spots.push({ page: hit.i, n }));
    });
    return spots;
  }
  function paintSearchGlows() {
    const spot = activeSpot >= 0 ? searchSpots()[activeSpot] : null;
    $$('#book .page').forEach((pageEl) => {
      let layer = pageEl.querySelector(':scope > .search-glows');
      if (!layer) {
        layer = document.createElement('div');
        layer.className = 'search-glows';
        pageEl.appendChild(layer);
      }
      const page = +pageEl.dataset.i;
      const boxes = boxesForPage(page);
      layer.replaceChildren();
      boxes.forEach((box, n) => {
        const glow = document.createElement('i');
        glow.className = 'search-glow' + (spot && spot.page === page && spot.n === n ? ' current' : '');
        glow.style.left = (box.x * 100) + '%';
        glow.style.top = (box.y * 100) + '%';
        glow.style.width = (box.w * 100) + '%';
        glow.style.height = (box.h * 100) + '%';
        layer.appendChild(glow);
      });
    });
    const zoomLayer = $('#zSearch');
    if (zoomLayer) {
      zoomLayer.replaceChildren();
      if (zoomOpen()) {
        boxesForPage(zPage).forEach((box, n) => {
          const glow = document.createElement('i');
          glow.className = 'search-glow' + (spot && spot.page === zPage && spot.n === n ? ' current' : '');
          glow.style.left = (box.x * 100) + '%';
          glow.style.top = (box.y * 100) + '%';
          glow.style.width = (box.w * 100) + '%';
          glow.style.height = (box.h * 100) + '%';
          zoomLayer.appendChild(glow);
        });
      }
    }
  }
  function revealGlow(spot) {
    if (!spot || spot.n < 0 || !zoomOpen()) return;
    const boxes = boxesForPage(spot.page);
    const box = boxes[spot.n];
    if (!box) return;
    if (zPage !== spot.page) { zPage = spot.page; zoomShow(); }
    requestAnimationFrame(() => {
      const scroll = $('#zScroll');
      const frame = $('#zFrame');
      if (!scroll || !frame) return;
      scroll.scrollLeft = box.x * frame.clientWidth + box.w * frame.clientWidth / 2 - scroll.clientWidth / 2;
      scroll.scrollTop = box.y * frame.clientHeight + box.h * frame.clientHeight / 2 - scroll.clientHeight / 2;
    });
  }
  function ensureRuns() {
    if (pageRuns || !SESSION || !SESSION.loadRuns) return Promise.resolve(pageRuns);
    if (!runsPromise) {
      const myEpoch = epoch;
      runsPromise = SESSION.loadRuns().then((runs) => {
        if (myEpoch !== epoch) return pageRuns;
        pageRuns = Array.isArray(runs) ? runs : [];
        if (searchTerms.length) paintSearchGlows();
        return pageRuns;
      }).catch(() => {
        if (myEpoch === epoch) pageRuns = [];
        return pageRuns;
      });
    }
    return runsPromise;
  }
  function stepSearch(delta) {
    const spots = searchSpots();
    if (!spots.length) return;
    let idx = activeSpot;
    if (idx < 0 || idx >= spots.length) idx = delta > 0 ? -1 : 0;
    activeSpot = (idx + delta + spots.length) % spots.length;
    const spot = spots[activeSpot];
    setActive(lastHits.findIndex((hit) => hit.i === spot.page));
    if (spot.page !== current) { rememberJump(spot.page); go(spot.page, false); }
    paintSearchGlows();
    revealGlow(spot);
  }
  function renderSearch(q) {
    const box = $('#searchResults');
    $$('.thumb.hit').forEach((t) => t.classList.remove('hit'));
    q = (q || '').trim();
    if (q.length < 2) {
      lastHits = [];
      searchTerms = [];
      searchPhrase = false;
      activeSpot = -1;
      paintSearchGlows();
      if (recent.length) {
        box.innerHTML = `<div class="meta"><span>Recent searches</span><button class="clr" type="button">Clear</button></div>` + recent.map((r) => `<div class="recent" data-q="${esc(r)}">${esc(r)}</div>`).join('');
        $('.clr', box).onclick = (e) => { e.stopPropagation(); recent = []; saveRecent(); renderSearch(''); };
        $$('.recent', box).forEach((el) => el.onclick = (e) => { e.stopPropagation(); $('#searchInput').value = el.dataset.q; renderSearch(el.dataset.q); addRecent(el.dataset.q); });
        box.classList.remove('hidden');
      } else { box.innerHTML = phone ? `<div class="meta">Type to search all ${N} pages</div>` : ''; box.classList.toggle('hidden', !phone); }
      return;
    }
    const phrase = /^".*"$/.test(q);
    const terms = phrase ? [norm(q.slice(1, -1))] : norm(q).split(/\s+/).filter(Boolean);
    searchPhrase = phrase;
    searchTerms = terms.map((term) => term.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')).filter(Boolean);
    const hits = [];
    for (let i = 0; i < N; i++) { const nt = NORM[i] || ''; if (terms.every((t) => nt.includes(t))) hits.push({ i, score: terms.reduce((s, t) => s + count(nt, t), 0) }); }
    lastHits = hits; activeIdx = -1; activeSpot = -1;
    ensureRuns();
    hits.forEach((h) => { const th = $(`.thumb[data-i="${h.i}"]`); if (th) th.classList.add('hit'); });
    const total = hits.reduce((s, h) => s + h.score, 0);
    const myEpoch = epoch;
    box.innerHTML = `<div class="meta"><span>${hits.length ? `${total} match${total === 1 ? '' : 'es'} on ${hits.length} page${hits.length === 1 ? '' : 's'}` : 'No matches'}</span><span>${phone ? '' : 'Enter = next'}</span></div>` +
      hits.slice(0, 200).map((h, k) => `<div class="result" data-k="${k}" data-i="${h.i}"><img alt=""><div><div class="pg">Page ${h.i + 1} · ${h.score}×${isBm(h.i) ? ' · ★' : ''}</div><div class="snip">${snippet(DATA.pages[h.i].text || '', NORM[h.i] || '', terms)}</div></div></div>`).join('');
    box.classList.remove('hidden');
    $$('.result', box).forEach((r) => {
      const i = +r.dataset.i;
      SESSION.getThumbUrl(i).then((url) => { if (myEpoch === epoch && url) r.querySelector('img').src = url; }).catch(() => {});
      r.onclick = (e) => { e.stopPropagation(); addRecent(q); setActive(+r.dataset.k); const spot = searchSpots().findIndex((item) => item.page === +r.dataset.i); activeSpot = spot; rememberJump(+r.dataset.i); go(+r.dataset.i); paintSearchGlows(); if (phone) closeSheet('search'); };
    });
    paintSearchGlows();
    paintTurns();
  }
  function setActive(k) {
    activeIdx = k; $$('.result').forEach((r) => r.classList.toggle('active', +r.dataset.k === k));
    const el = $(`.result[data-k="${k}"]`); if (el) el.scrollIntoView({ block: 'nearest' });
  }

  function renderMenu() {
    $$('#layoutSeg button').forEach((b) => b.classList.toggle('on', b.dataset.layout === state.layout));
    const curlOn = curls();
    $$('#animSeg button').forEach((b) => {
      const on = (b.dataset.anim === 'on') === curlOn;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    const paper = $('#paperSound');
    if (paper) paper.checked = paperOn();
    const dim = $('#pageDim');
    if (dim) dim.checked = pageDimOn();
    const fold = $('#foldShadow');
    if (fold) fold.checked = foldOn();
    const version = $('#versionInfo');
    if (version) version.textContent = `Version ${V.version}`;
    const menuPage = $('#menuPage');
    if (menuPage) menuPage.max = N;
    if (window.Theme) {
      $$('#themeSeg button').forEach((b) => {
        const on = b.dataset.theme === Theme.choice;
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
    }
    if (window.Fairy) {
      $$('#fairySeg button').forEach((b) => b.classList.toggle('on', b.dataset.cursor === Fairy.cursor));
      $('#fairySound').checked = Fairy.sound;
      $('.fairy-note').classList.toggle('hidden', Fairy.supported);
      renderSoundNote();
    }
    const download = $('#btnDownloadPdf');
    const saveCopy = $('#btnSaveCopy');
    const ocr = $('#btnOcr');
    const kept = !!(SESSION && SESSION.hasPdf);
    if (download) download.classList.toggle('hidden', !kept);
    if (saveCopy) saveCopy.classList.toggle('hidden', !kept);
    if (ocr) ocr.classList.toggle('hidden', !(SESSION && SESSION.showOcr));
  }
  function renderSoundNote() {
    const note = $('#customSoundNote');
    const reset = $('#btnSoundReset');
    if (!note || !window.Fairy) return;
    const apply = () => {
      if (Fairy.customName) {
        note.textContent = Fairy.customName + ' is saved on this device only. It is never uploaded.';
        if (reset) reset.classList.remove('hidden');
      } else {
        note.textContent = 'Built-in sound. A custom file stays on this device and is never uploaded.';
        if (reset) reset.classList.add('hidden');
      }
    };
    if (Fairy.refreshCustom) Fairy.refreshCustom().then(apply).catch(apply);
    else apply();
  }
  function soundFileOk(file) {
    const name = (file && file.name) || '';
    const type = (file && file.type) || '';
    return /\.(mp3|wav|m4a|ogg)$/i.test(name) || /audio\/(mpeg|wav|wave|x-wav|mp4|aac|x-m4a|m4a|ogg)/i.test(type);
  }
  // The chapter in effect on the furthest visible page, and how many pages of it are left,
  // including that page. The next contents entry, outline or one you added, ends the chapter.
  // A nested entry beats its parent on the same page. A chapter you added beats an outline entry there.
  function chapterView() {
    const none = { title: '', left: 0, key: '', page: -1 };
    if (!SESSION || !N) return none;
    const pages = visiblePages();
    const page = pages.length ? pages[pages.length - 1] : current;
    let best = null;
    const consider = (start, title, depth, key) => {
      if (!Number.isInteger(start) || start < 0 || start > page || start >= N) return;
      const name = String(title || '').replace(/\s+/g, ' ').trim();
      if (!name) return;
      if (!best || start > best.page || (start === best.page && depth > best.depth)) best = { page: start, title: name, depth, key };
    };
    const walk = (nodes, depth) => {
      for (const node of nodes || []) {
        if (!node) continue;
        consider(node.page, node.title, depth, outlineKey(node.page, node.title));
        if (node.items && node.items.length) walk(node.items, depth + 1);
      }
    };
    walk(outline, 0);
    for (const ch of chapters) consider(ch.page, ch.title, 1000, chapterKey(ch.id));
    if (!best) return none;
    let next = N;
    const note = (start) => {
      if (!Number.isInteger(start) || start <= best.page || start >= N) return;
      if (start < next) next = start;
    };
    const walkNext = (nodes) => {
      for (const node of nodes || []) {
        if (!node) continue;
        note(node.page);
        if (node.items && node.items.length) walkNext(node.items);
      }
    };
    walkNext(outline);
    for (const ch of chapters) note(ch.page);
    const left = next - page;
    return { title: best.title, left: left > 0 ? left : 0, key: best.key, page: best.page };
  }
  function pagesLeftText(n) {
    if (!n) return '';
    return n === 1 ? '1 page left' : n + ' pages left';
  }
  function renderHeading() {
    const book = (SESSION && SESSION.title) || 'Flipbook';
    const view = chapterView();
    const chapter = view.title;
    const leftText = pagesLeftText(view.left);
    const paint = (el) => {
      if (!el) return;
      el.replaceChildren();
      const name = document.createElement('span');
      name.className = 'bookname';
      name.textContent = book;
      el.appendChild(name);
      if (chapter) {
        const mark = document.createElement('span');
        mark.className = 'chapter';
        mark.textContent = chapter;
        el.appendChild(mark);
      }
      if (leftText) {
        const remain = document.createElement('span');
        remain.className = 'remain';
        remain.textContent = leftText;
        el.appendChild(remain);
      }
      el.setAttribute('aria-label', chapter ? book + ', ' + chapter + (leftText ? ', ' + leftText : '') : book);
    };
    paint($('#bookTitle'));
    paint($('#bookTitlePhone'));
    const here = $('#chapterHere');
    if (here) {
      here.textContent = chapter;
      here.classList.toggle('hidden', !chapter);
    }
    const left = $('#chapterLeft');
    if (left) {
      left.textContent = leftText;
      left.classList.toggle('hidden', !leftText);
    }
    const pocket = $('.bb-chapter');
    if (pocket) {
      pocket.replaceChildren();
      if (chapter) {
        const name = document.createElement('span');
        name.className = 'name';
        name.textContent = chapter;
        pocket.appendChild(name);
        if (leftText) {
          const remain = document.createElement('span');
          remain.className = 'remain';
          remain.textContent = leftText;
          pocket.appendChild(remain);
        }
      }
      pocket.classList.toggle('hidden', !chapter);
    }
    if (!SESSION) document.title = 'Flipbook';
    else document.title = chapter ? chapter + ' — ' + book : (book === 'Flipbook' ? 'Flipbook' : book + ' — Flipbook');
    renderDoneChapter();
    renderChapterStart();
    renderTurnRight();
  }
  function renderDoneChapter() {
    const btn = $('#btnDoneChapter');
    if (!btn) return;
    const view = chapterView();
    const on = !!(view.key && doneKeys.has(view.key));
    btn.disabled = !view.key;
    btn.textContent = on ? 'Open this chapter again' : 'Check off this chapter';
    btn.setAttribute('aria-label', view.key
      ? (on ? 'Mark ' + view.title + ' unfinished' : 'Mark ' + view.title + ' finished')
      : 'No chapter has started on this page');
  }
  function toggleChapterHere() {
    if (!SESSION || !N) return;
    const view = chapterView();
    if (!view.key) {
      toast('No chapter has started on this page.');
      return;
    }
    const on = doneKeys.has(view.key);
    toggleDone(view.key);
    toast(on ? view.title + ' is open again.' : view.title + ' is finished.');
  }
  function renderChapterStart() {
    const btn = $('#btnChapterStart');
    if (!btn) return;
    const view = chapterView();
    btn.disabled = !view.key;
    btn.setAttribute('aria-label', view.key
      ? 'Go to the start of ' + view.title
      : 'No chapter has started on this page');
  }
  function jumpChapterStart() {
    if (!SESSION || !N) return;
    const view = chapterView();
    if (!view.key) {
      toast('No chapter has started on this page.');
      return;
    }
    if (visiblePages().includes(view.page)) {
      toast('This is the start of ' + view.title + '.');
      return;
    }
    rememberJump(view.page);
    go(view.page, false);
    toast('Start: ' + view.title);
  }
  function noteLabel(mark) {
    if (mark.kind === 'note') {
      const text = String(mark.text || '').replace(/\s+/g, ' ').trim();
      return (text || 'Empty note').slice(0, 80);
    }
    return 'Highlight on page ' + (mark.page + 1);
  }
  function jumpNextNote() {
    if (!SESSION || !N) return;
    if (!annotations.length) {
      toast('This book has no notes.');
      return;
    }
    const pages = visiblePages();
    const first = pages.length ? pages[0] : current;
    const last = pages.length ? pages[pages.length - 1] : current;
    const at = activeNote ? annotations.findIndex((mark) => mark.id === activeNote) : -1;
    let start;
    if (at >= 0 && annotations[at].page >= first && annotations[at].page <= last) start = at + 1;
    else {
      start = annotations.findIndex((mark) => mark.page >= first);
      if (start < 0) start = annotations.length;
    }
    const next = annotations[start];
    if (!next) {
      const here = at >= 0 && annotations[at].page >= first && annotations[at].page <= last;
      toast(here ? 'No notes after this one.' : 'The notes are behind this page.');
      return;
    }
    activeNote = next.id;
    if (!pages.includes(next.page)) {
      rememberJump(next.page);
      go(next.page, false);
    }
    if (phone) closeSheet('notes');
    paintMarks();
    renderNotes();
    toast('Next: ' + noteLabel(next));
  }
  function noteFindTerms() {
    const q = ($('#noteFind') && $('#noteFind').value || '').trim();
    if (q.length < 2) return null;
    const terms = norm(q).split(/\s+/).filter(Boolean);
    return terms.length ? terms : null;
  }
  function noteCovers(mark, run) {
    const w = Number(mark.w) || 0;
    const h = Number(mark.h) || 0;
    if (w <= 0 || h <= 0) return false;
    const x = Number(mark.x) || 0;
    const y = Number(mark.y) || 0;
    const rx = Number(run.x) || 0;
    const ry = Number(run.y) || 0;
    const rw = Number(run.w) || 0;
    const rh = Number(run.h) || 0;
    return rx < x + w && rx + rw > x && ry < y + h && ry + rh > y;
  }
  function noteHaystack(mark) {
    const bits = [mark.text || ''];
    if (mark.kind !== 'note') {
      const runs = pageRuns && pageRuns[mark.page] || [];
      bits.push(runs.filter((run) => noteCovers(mark, run)).map((run) => run.text).join(' '));
    }
    return norm(bits.join(' '));
  }
  function noteMatches(mark, terms) {
    const hay = noteHaystack(mark);
    return terms.every((term) => hay.includes(term));
  }
  function foundNotes() {
    const terms = noteFindTerms();
    if (!terms) return annotations.slice();
    return annotations.filter((mark) => noteMatches(mark, terms));
  }
  function showFoundNote(mark) {
    activeNote = mark.id;
    if (!visiblePages().includes(mark.page)) {
      rememberJump(mark.page);
      go(mark.page, false);
    }
    if (phone) closeSheet('notes');
    paintMarks();
    renderNotes();
    toast(mark.kind === 'note' ? 'Note: ' + noteLabel(mark) : noteLabel(mark));
  }
  function jumpFoundNote() {
    if (!SESSION || !N) return;
    const terms = noteFindTerms();
    if (!terms) { toast('Type a few words.'); return; }
    const go = () => {
      const matches = foundNotes();
      if (!matches.length) { toast('No notes contain that.'); renderNotes(); return; }
      if (noteFindAt < 0 || noteFindAt >= matches.length) {
        const pages = visiblePages();
        const first = pages.length ? pages[0] : current;
        const ahead = matches.findIndex((mark) => mark.page >= first);
        noteFindAt = ahead >= 0 ? ahead : 0;
      } else noteFindAt = (noteFindAt + 1) % matches.length;
      showFoundNote(matches[noteFindAt]);
    };
    if (!pageRuns) ensureRuns().then(go);
    else go();
  }
  function applyTexts(texts) {
    DATA = { pages: texts.map((text) => ({ text: text || '' })) };
    N = DATA.pages.length;
    NORM = DATA.pages.map((p) => norm(p.text));
  }

  function wire() {
    if (wired) return;
    wired = true;
    $('#btnPrev').onclick = prev; $('#btnNext').onclick = next; $('#navPrev').onclick = prev; $('#navNext').onclick = next;
    $('.bb-prev').onclick = prev; $('.bb-next').onclick = next;
    $('.bb-page').onclick = () => openSheet('menu');
    $('#btnFirst').onclick = () => go(0, false); $('#btnLast').onclick = () => go(N - 1, false);
    const back = $('#btnBack');
    if (back) back.onclick = () => jumpBack();
    $('#btnSidebar').onclick = () => setSidebar($('#sidebar').classList.contains('hidden'));
    $('#btnZoom').onclick = () => zoomOpenAt(visiblePages()[0]);
    $('#btnFull').onclick = () => { if (document.fullscreenElement) document.exitFullscreen(); else if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {}); };
    $('#btnLibrary').onclick = () => SESSION && SESSION.onLibrary && SESSION.onLibrary();
    $('#btnLibraryPhone').onclick = () => SESSION && SESSION.onLibrary && SESSION.onLibrary();
    $('#btnLibraryMenu').onclick = () => SESSION && SESSION.onLibrary && SESSION.onLibrary();
    $('#btnDownloadPdf').onclick = () => SESSION && SESSION.onDownload && SESSION.onDownload();
    const saveCopy = $('#btnSaveCopy');
    if (saveCopy) saveCopy.onclick = () => SESSION && SESSION.onSaveCopy && SESSION.onSaveCopy();
    const nextChapter = $('#btnNextChapter');
    if (nextChapter) nextChapter.onclick = () => jumpNextUnfinished();
    const doneChapter = $('#btnDoneChapter');
    if (doneChapter) doneChapter.onclick = () => toggleChapterHere();
    const chapterStart = $('#btnChapterStart');
    if (chapterStart) chapterStart.onclick = () => jumpChapterStart();
    const nextNote = $('#btnNextNote');
    if (nextNote) nextNote.onclick = () => jumpNextNote();
    const turnBtn = $('#btnTurnPage');
    if (turnBtn) turnBtn.onclick = () => turnPage();
    const turnRight = $('#btnTurnRight');
    if (turnRight) turnRight.onclick = () => turnRightPage();
    $('#btnOcr').onclick = () => SESSION && SESSION.onOcr && SESSION.onOcr();
    $$('[data-open]').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); openSheet(b.dataset.open); }));
    $$('[data-close]').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); closeSheet(b.dataset.close); }));
    $$('.bm-toggle').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); if (SESSION) toggleBookmark(); }));
    $('.bm-add').onclick = () => openBmDialog(visiblePages()[0]);
    $('#pageInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { go((+e.target.value || 1) - 1, false); e.target.blur(); } });
    $('#pageInput').addEventListener('change', (e) => go((+e.target.value || 1) - 1, false));
    $('#menuGo').onclick = () => { const v = +$('#menuPage').value; if (v) { go(v - 1, false); closeSheet('menu'); } };
    $('#menuPage').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#menuGo').click(); });
    $$('#layoutSeg button').forEach((b) => b.onclick = () => { state.layout = b.dataset.layout; saveState(); renderMenu(); relayout(true); });
    $$('#animSeg button').forEach((b) => b.onclick = () => setPageTurn(b.dataset.anim === 'on', true));
    const paperBox = $('#paperSound');
    if (paperBox) paperBox.onchange = (e) => setPaper(e.target.checked);
    const dimBox = $('#pageDim');
    if (dimBox) dimBox.onchange = (e) => setPageDim(e.target.checked, true);
    const foldBox = $('#foldShadow');
    if (foldBox) foldBox.onchange = (e) => setFold(e.target.checked, true);
    $$('#themeSeg button').forEach((b) => b.onclick = () => { if (window.Theme) { Theme.set(b.dataset.theme); renderMenu(); } });
    $$('#markSeg button').forEach((b) => b.onclick = () => setAnnoMode(b.dataset.mode));
    const chapterForm = $('#chapterForm');
    if (chapterForm) chapterForm.onsubmit = (e) => { e.preventDefault(); saveChapter(); };
    const chapterCancel = $('#chapterCancel');
    if (chapterCancel) chapterCancel.onclick = () => { chapterEdit = ''; renderContents(); };
    const noteForm = $('#noteForm');
    if (noteForm) noteForm.onsubmit = (e) => { e.preventDefault(); saveNoteDialog(); };
    $('#noteCancel').onclick = closeNoteDialog;
    $('#noteDelete').onclick = () => { if (noteEdit && noteEdit.id) removeAnnotation(noteEdit.id); closeNoteDialog(); };
    $('#noteDialog').addEventListener('click', (e) => { if (e.target.id === 'noteDialog') closeNoteDialog(); });
    $('#annoDone').onclick = () => setAnnoMode('read');
    $$('#fairySeg button').forEach((b) => b.onclick = () => { if (window.Fairy) { Fairy.setCursor(b.dataset.cursor); renderMenu(); } });
    $('#fairySound').onchange = (e) => { if (window.Fairy) Fairy.setSound(e.target.checked); };
    const playSound = $('#btnPlaySound');
    if (playSound) playSound.onclick = () => { if (window.Fairy) Fairy.preview(); };
    const pickSound = $('#btnCustomSound');
    const soundInput = $('#customSoundFile');
    if (pickSound && soundInput) pickSound.onclick = () => soundInput.click();
    if (soundInput) soundInput.onchange = async () => {
      const file = soundInput.files && soundInput.files[0];
      soundInput.value = '';
      if (!file || !window.Fairy) return;
      if (!soundFileOk(file)) { toast('Choose an mp3, wav, m4a, or ogg file.'); return; }
      if (file.size > 1048576) { toast('That sound is over 1 MB.'); return; }
      // Unlock in this gesture. The file is read afterward, then Play can use it.
      Fairy.unlock();
      try {
        const bytes = await file.arrayBuffer();
        const kept = bytes.slice(0);
        await BookDB.putClickSound({ name: file.name, type: file.type, bytes });
        Fairy.setCustom(kept, file.name, file.type);
        toast('Saved on this device. It is never uploaded.');
        renderSoundNote();
        if (Fairy.sound) Fairy.preview();
      } catch (err) {
        toast((err && err.message) || 'Could not save that sound.');
      }
    };
    const resetSound = $('#btnSoundReset');
    if (resetSound) resetSound.onclick = async () => {
      try { await BookDB.clearClickSound(); } catch (e) {}
      if (window.Fairy) Fairy.clearCustom();
      toast('Using the built-in sound.');
      renderSoundNote();
    };
    $('#btnResetData').onclick = () => {
      if (!confirm('Clear bookmarks and recent searches for this book?')) return;
      bookmarks = []; recent = []; saveBookmarks(); saveRecent();
      renderRibbons(); updateBmToggle(); renderBookmarks(); toast('Bookmarks and searches cleared');
    };
    $('#dlgForm').onsubmit = (e) => { e.preventDefault(); const p = (+$('#dlgPage').value || current + 1) - 1; upsertBookmark(p, $('#dlgLabel').value.trim()); closeDialog(); toast(`Bookmarked page ${p + 1}`); };
    $('#dlgCancel').onclick = closeDialog;
    $('#dlgRemove').onclick = () => { removeBookmark((+$('#dlgPage').value) - 1); closeDialog(); };
    $('#dialog').addEventListener('click', (e) => { if (e.target.id === 'dialog') closeDialog(); });
    $('#zClose').onclick = zoomClose; $('#zIn').onclick = () => zoomBy(1.25); $('#zOut').onclick = () => zoomBy(1 / 1.25);
    $('#zFit').onclick = () => zoomTo(zScale === 1 ? (($('#zScroll').clientWidth - 40) / fitWidth()) : 1);
    $('#zPrev').onclick = () => zStep(-1); $('#zNext').onclick = () => zStep(1);
    const si = $('#searchInput'); let st = null, rt2 = null;
    si.addEventListener('input', () => { clearTimeout(st); st = setTimeout(() => renderSearch(si.value), 120); clearTimeout(rt2); rt2 = setTimeout(() => { if (lastHits.length) addRecent(si.value); }, 2000); });
    si.addEventListener('focus', () => { if (SESSION) renderSearch(si.value); });
    si.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (!lastHits.length) return; e.preventDefault(); addRecent(si.value);
        stepSearch(e.key === 'ArrowUp' ? -1 : 1);
        if (phone && e.key === 'Enter') { si.blur(); closeSheet('search'); }
      } else if (e.key === 'Escape') { if (phone) closeSheet('search'); else { si.value = ''; renderSearch(''); $('#searchResults').classList.add('hidden'); si.blur(); } }
    });
    const noteFind = $('#noteFind');
    let noteFindTimer = 0;
    if (noteFind) {
      noteFind.addEventListener('input', () => {
        noteFindAt = -1;
        clearTimeout(noteFindTimer);
        noteFindTimer = setTimeout(() => {
          renderNotes();
          if (noteFindTerms()) ensureRuns().then(() => renderNotes());
        }, 120);
      });
      noteFind.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); jumpFoundNote(); }
        else if (e.key === 'Escape') {
          e.preventDefault();
          if (noteFind.value) { noteFind.value = ''; noteFindAt = -1; renderNotes(); }
          else closeSheet('notes');
        }
      });
    }
    document.addEventListener('click', (e) => { if (!phone && !e.target.closest('.search')) { const box = $('#searchResults'); if (box) box.classList.add('hidden'); } });
    document.addEventListener('keydown', (e) => {
      if (!SESSION || blockersOpen()) return;
      if (!$('#dialog').classList.contains('hidden')) { if (e.key === 'Escape') closeDialog(); return; }
      if (!$('#noteDialog').classList.contains('hidden')) { if (e.key === 'Escape') closeNoteDialog(); return; }
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
      if (zoomOpen()) {
        if (e.key === 'Escape') zoomClose(); else if (e.key === '+' || e.key === '=') zoomBy(1.25); else if (e.key === '-') zoomBy(1 / 1.25);
        else if (e.key === 'ArrowRight') zStep(1); else if (e.key === 'ArrowLeft') zStep(-1);
        else if (e.key === 'r' || e.key === 'R') { e.preventDefault(); turnPage(zPage); }
        else if (e.key === 'e' || e.key === 'E') { e.preventDefault(); turnRightPage(); }
        return;
      }
      if (e.key === 'Escape' && anySheetOpen()) { closeAll(); return; }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      switch (e.key) {
        case 'ArrowRight': case 'PageDown': case ' ': e.preventDefault(); next(); break;
        case 'ArrowLeft': case 'PageUp': e.preventDefault(); prev(); break;
        case 'Home': go(0, false); break;
        case 'Backspace': if (trail.length) { e.preventDefault(); jumpBack(); } break;
        case 'End': go(N - 1, false); break;
        case '/': e.preventDefault(); openSheet('search'); break;
        case 'Enter': if (lastHits.length) { e.preventDefault(); stepSearch(1); } break;
        case 'z': case 'Z': zoomOpenAt(visiblePages()[0]); break;
        case 't': case 'T': setSidebar($('#sidebar').classList.contains('hidden')); break;
        case 'f': case 'F': $('#btnFull').click(); break;
        case 'g': case 'G': e.preventDefault(); if (phone) openSheet('menu'); else { $('#pageInput').focus(); $('#pageInput').select(); } break;
        case 'b': case 'B': e.preventDefault(); toggleBookmark(); break;
        case 'm': case 'M': openSheet('bookmarks'); break;
        case 'c': case 'C': openSheet('contents'); break;
        case 'j': case 'J': e.preventDefault(); jumpNextUnfinished(); break;
        case 'd': case 'D': e.preventDefault(); toggleChapterHere(); break;
        case 's': case 'S': e.preventDefault(); jumpChapterStart(); break;
        case 'h': case 'H': openSheet('notes'); break;
        case 'k': case 'K': e.preventDefault(); jumpNextNote(); break;
        case 'a': case 'A': e.preventDefault(); setPageTurn(!curls(), true); break;
        case 'r': case 'R': e.preventDefault(); turnPage(); break;
        case 'e': case 'E': e.preventDefault(); turnRightPage(); break;
        case 'n': case 'N':
          if (window.Fairy) {
            if (!Fairy.supported) toast('A custom cursor needs a mouse or trackpad');
            else {
              Fairy.cycle();
              toast(Fairy.cursor === 'off' ? 'Normal cursor (N to change)' : Fairy.label + ' cursor (N to change)');
            }
            renderMenu();
          }
          break;
        default: break;
      }
    });
    document.addEventListener('fairychange', () => { if (SESSION) renderMenu(); });
  }

  function clamp01(n) {
    const x = Number(n);
    if (!Number.isFinite(x)) return 0;
    return Math.min(1, Math.max(0, x));
  }
  function pageOfLayer(layer) {
    if (!layer) return -1;
    if (layer.id === 'zMarks') return zPage;
    const page = layer.closest('.page');
    return page ? +page.dataset.i : -1;
  }
  function normFromEvent(layer, event) {
    const rect = layer.getBoundingClientRect();
    return {
      x: clamp01((event.clientX - rect.left) / Math.max(1, rect.width)),
      y: clamp01((event.clientY - rect.top) / Math.max(1, rect.height))
    };
  }
  function markButton(mark) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.mark = mark.id;
    btn.className = (mark.kind === 'note' ? 'mark-note' : 'mark-area') + (mark.id === activeNote ? ' current' : '');
    btn.style.left = (mark.x * 100) + '%';
    btn.style.top = (mark.y * 100) + '%';
    if (mark.kind === 'area') {
      btn.style.width = (mark.w * 100) + '%';
      btn.style.height = (mark.h * 100) + '%';
      btn.setAttribute('aria-label', `Highlight on page ${mark.page + 1}`);
    } else {
      btn.textContent = '✎';
      btn.setAttribute('aria-label', mark.text ? `Note: ${mark.text}` : 'Sticky note');
    }
    return btn;
  }
  function fillLayer(layer, page) {
    if (!layer) return;
    layer.replaceChildren();
    annotations.filter((mark) => mark.page === page).forEach((mark) => layer.appendChild(markButton(mark)));
  }
  function paintMarks() {
    $$('#book .page').forEach((page) => {
      let layer = page.querySelector('.marks');
      if (!layer) {
        layer = document.createElement('div');
        layer.className = 'marks';
        page.appendChild(layer);
      }
      fillLayer(layer, +page.dataset.i);
    });
    paintZoomMarks();
    paintSearchGlows();
  }
  function paintZoomMarks() {
    fillLayer($('#zMarks'), zPage);
  }
  function renderMarkMode() {
    $$('#markSeg button').forEach((b) => {
      const on = b.dataset.mode === annoMode;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    const hints = {
      read: 'Read mode turns pages as usual. Highlight drags a rectangle. Note places a sticky note. Both work on a scanned page.',
      area: 'Drag a rectangle on the page. Page turns are paused until you tap Done.',
      note: 'Tap the page where the note should sit. Page turns are paused until you tap Done.'
    };
    const hint = $('#markHint');
    if (hint) hint.textContent = hints[annoMode] || hints.read;
    const banner = $('#annoBanner');
    const text = $('#annoBannerText');
    if (banner) banner.classList.toggle('hidden', annoMode === 'read');
    if (text) text.textContent = annoMode === 'area' ? 'Drag to highlight. Tap a highlight to remove it.' : 'Tap the page to add a note. Tap a note to edit it.';
    document.body.classList.toggle('annotating', annoMode !== 'read');
  }
  function setAnnoMode(mode) {
    annoMode = mode === 'area' || mode === 'note' ? mode : 'read';
    if (flip) {
      const settings = flip.getSettings();
      settings.useMouseEvents = curls() && annoMode === 'read' && !coarse();
      settings.showPageCorners = curls() && annoMode === 'read' && !phone && !coarse();
      settings.drawShadow = curls();
    }
    renderMarkMode();
    if (annoMode !== 'read') closeSheet('notes');
  }
  // Shallowest outline entries that name a page themselves. Chapters added here get a tick too.
  function chapterMarks() {
    const marks = [];
    const seen = new Set();
    const add = (page, title, key) => {
      if (!Number.isInteger(page) || page < 0 || page >= N || seen.has(page)) return;
      seen.add(page);
      const name = String(title || 'Chapter').replace(/\s+/g, ' ').trim() || 'Chapter';
      marks.push({ page, title: name, done: doneKeys.has(key) });
    };
    let level = Array.isArray(outline) ? outline : [];
    for (let depth = 0; depth < 8 && level.length; depth++) {
      const found = [];
      for (const node of level) {
        if (Number.isInteger(node.page) && node.page >= 0) {
          found.push({ page: node.page, title: node.title, key: outlineKey(node.page, node.title) });
        }
      }
      if (found.length) {
        found.forEach((mark) => add(mark.page, mark.title, mark.key));
        break;
      }
      level = level.flatMap((node) => node.items || []);
    }
    for (const ch of chapters) add(ch.page, ch.title, chapterKey(ch.id));
    marks.sort((a, b) => a.page - b.page);
    return marks;
  }
  function progressRatio(page) {
    if (N <= 1) return page > 0 ? 1 : 0;
    return Math.max(0, Math.min(1, page / (N - 1)));
  }
  function pageFromProgressX(clientX) {
    const track = $('#progressTrack');
    if (!track || N <= 1) return 0;
    const rect = track.getBoundingClientRect();
    const t = Math.min(1, Math.max(0, (clientX - rect.left) / (rect.width || 1)));
    return Math.round(t * (N - 1));
  }
  function hideProgressTip() {
    const tip = $('#progressTip');
    if (tip) tip.classList.add('hidden');
  }
  function showProgressTip(page, clientX) {
    const tip = $('#progressTip');
    const host = $('#progress');
    if (!tip || !host) return;
    let title = '';
    let done = false;
    for (const mark of chapterMarks()) if (mark.page <= page) { title = mark.title; done = !!mark.done; }
    tip.textContent = title ? title + (done ? ' · done' : '') + ' · ' + (page + 1) : 'Page ' + (page + 1);
    tip.classList.remove('hidden');
    const hostRect = host.getBoundingClientRect();
    const width = tip.offsetWidth;
    const x = clientX - hostRect.left - width / 2;
    tip.style.left = Math.max(0, Math.min(hostRect.width - width, x)) + 'px';
  }
  function renderProgress() {
    const bar = $('#progress');
    if (!bar) return;
    const on = !!(SESSION && N > 0);
    bar.classList.toggle('hidden', !on);
    if (!on) { hideProgressTip(); return; }
    const page = Math.max(0, Math.min(N - 1, current));
    const marks = chapterMarks();
    let here = '';
    for (const mark of marks) if (mark.page <= page) here = mark.title;
    bar.setAttribute('aria-valuemin', '1');
    bar.setAttribute('aria-valuemax', String(Math.max(1, N)));
    bar.setAttribute('aria-valuenow', String(page + 1));
    bar.setAttribute('aria-valuetext', here ? here + ', page ' + (page + 1) + ' of ' + N : 'Page ' + (page + 1) + ' of ' + N);
    const fill = $('.progress-fill', bar);
    if (fill) fill.style.width = (progressRatio(page) * 100) + '%';
    const ticks = $('.progress-ticks', bar);
    if (!ticks) return;
    ticks.replaceChildren();
    for (const mark of marks) {
      const tick = document.createElement('i');
      tick.className = 'progress-tick' + (mark.done ? ' done' : (mark.page <= page ? ' seen' : ''));
      tick.style.left = (progressRatio(mark.page) * 100) + '%';
      tick.dataset.page = String(mark.page);
      tick.dataset.title = mark.title;
      ticks.appendChild(tick);
    }
  }
  function bindProgress() {
    const bar = $('#progress');
    if (!bar || bar.dataset.bound) return;
    bar.dataset.bound = '1';
    let scrubbing = false;
    const scrub = (e) => {
      const page = pageFromProgressX(e.clientX);
      showProgressTip(page, e.clientX);
      if (page !== current) go(page, false);
    };
    bar.addEventListener('pointerdown', (e) => {
      if (e.button != null && e.button !== 0) return;
      scrubbing = true;
      bar.classList.add('scrub');
      if (bar.setPointerCapture) bar.setPointerCapture(e.pointerId);
      scrub(e);
    });
    bar.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch' && !scrubbing) return;
      if (scrubbing) scrub(e);
      else showProgressTip(pageFromProgressX(e.clientX), e.clientX);
    });
    const endScrub = () => { scrubbing = false; bar.classList.remove('scrub'); };
    bar.addEventListener('pointerup', endScrub);
    bar.addEventListener('pointercancel', endScrub);
    bar.addEventListener('pointerleave', () => { if (!scrubbing) hideProgressTip(); });
    bar.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); go(current + 1, false); }
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); go(current - 1, false); }
      else if (e.key === 'Home') { e.preventDefault(); e.stopPropagation(); go(0, false); }
      else if (e.key === 'End') { e.preventDefault(); e.stopPropagation(); go(N - 1, false); }
    });
  }
  function chapterKey(id) { return 'c:' + id; }
  function outlineKey(page, title) {
    return 'o:' + page + ':' + String(title || '').replace(/\s+/g, ' ').trim();
  }
  function saveDone() {
    if (SESSION && SESSION.onDone) SESSION.onDone([...doneKeys].sort());
  }
  function toggleDone(key) {
    if (doneKeys.has(key)) doneKeys.delete(key);
    else doneKeys.add(key);
    saveDone();
    renderContents();
    renderProgress();
    renderDoneChapter();
  }
  function chapterStops() {
    const stops = [];
    const walk = (nodes) => {
      for (const node of nodes || []) {
        if (!node) continue;
        const title = String(node.title || '').replace(/\s+/g, ' ').trim();
        if (title && Number.isInteger(node.page) && node.page >= 0 && node.page < N) {
          stops.push({ page: node.page, title, key: outlineKey(node.page, title) });
        }
        if (node.items && node.items.length) walk(node.items);
      }
    };
    walk(outline);
    for (const ch of chapters) {
      const title = String(ch.title || '').replace(/\s+/g, ' ').trim();
      if (!title || !Number.isInteger(ch.page) || ch.page < 0 || ch.page >= N) continue;
      stops.push({ page: ch.page, title, key: chapterKey(ch.id) });
    }
    stops.sort((a, b) => a.page - b.page);
    return stops;
  }
  function jumpNextUnfinished() {
    if (!SESSION || !N) return;
    const stops = chapterStops();
    if (!stops.length) {
      toast('This book has no chapters to check off.');
      return;
    }
    const pages = visiblePages();
    const page = pages.length ? pages[pages.length - 1] : current;
    const next = stops.find((stop) => stop.page > page && !doneKeys.has(stop.key));
    if (!next) {
      const anyOpen = stops.some((stop) => !doneKeys.has(stop.key));
      toast(anyOpen ? 'The unfinished chapters are behind this page.' : 'Every chapter is checked off.');
      return;
    }
    rememberJump(next.page);
    go(next.page, false);
    if (phone) closeSheet('contents');
    toast('Next: ' + next.title);
  }
  function doneToggle(key, title) {
    const on = doneKeys.has(key);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'done-toggle' + (on ? ' on' : '');
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    btn.setAttribute('aria-label', on ? title + ' is finished' : 'Mark ' + title + ' finished');
    btn.textContent = on ? '✓' : '';
    btn.onclick = (e) => { e.stopPropagation(); toggleDone(key); };
    return btn;
  }
  function renderToc(nodes) {
    const ul = document.createElement('ul');
    ul.className = 'toc';
    nodes.forEach((node) => {
      const li = document.createElement('li');
      if (node.page == null) {
        const heading = document.createElement('div');
        heading.className = 'toc-heading';
        heading.textContent = node.title;
        li.appendChild(heading);
      } else {
        const row = document.createElement('div');
        const key = outlineKey(node.page, node.title);
        row.className = 'toc-row' + (doneKeys.has(key) ? ' done' : '');
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'toc-item';
        btn.innerHTML = `<span class="toc-label"></span><small></small>`;
        btn.querySelector('.toc-label').textContent = node.title;
        btn.querySelector('small').textContent = String(node.page + 1);
        btn.onclick = () => { rememberJump(node.page); go(node.page, false); if (phone) closeSheet('contents'); };
        row.append(doneToggle(key, node.title), btn);
        li.appendChild(row);
      }
      if (node.items && node.items.length) li.appendChild(renderToc(node.items));
      ul.appendChild(li);
    });
    return ul;
  }
  function renderContents() {
    const list = $('#outlineList');
    const empty = $('#outlineEmpty');
    if (!list) return;
    list.replaceChildren();
    const hasOutline = outline && outline.length;
    if (empty) empty.classList.toggle('hidden', !!hasOutline);
    if (hasOutline) list.appendChild(renderToc(outline));
    const save = $('#chapterSave');
    const cancel = $('#chapterCancel');
    const title = $('#chapterTitle');
    const page = $('#chapterPage');
    const editing = chapters.find((ch) => ch.id === chapterEdit);
    if (save) save.textContent = editing ? 'Save' : 'Add';
    if (cancel) cancel.classList.toggle('hidden', !editing);
    if (title && document.activeElement !== title) title.value = editing ? editing.title : '';
    if (page) {
      page.max = N || 1;
      if (document.activeElement !== page) page.value = editing ? String(editing.page + 1) : '';
    }
    const box = $('#chapterList');
    if (!box) return;
    box.replaceChildren();
    if (!chapters.length) {
      const p = document.createElement('p');
      p.className = 'muted small';
      p.textContent = 'No chapters added on this device.';
      box.appendChild(p);
      return;
    }
    chapters.forEach((ch) => {
      const row = document.createElement('div');
      const key = chapterKey(ch.id);
      row.className = 'chapter-row' + (doneKeys.has(key) ? ' done' : '');
      const jump = document.createElement('button');
      jump.type = 'button';
      jump.className = 'jump';
      jump.innerHTML = '<span class="toc-label"></span><small></small>';
      jump.querySelector('.toc-label').textContent = ch.title;
      jump.querySelector('small').textContent = 'p. ' + (ch.page + 1);
      jump.onclick = () => { rememberJump(ch.page); go(ch.page, false); if (phone) closeSheet('contents'); };
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'mini';
      edit.textContent = 'Edit';
      edit.onclick = () => { chapterEdit = ch.id; renderContents(); $('#chapterTitle').focus(); };
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'mini danger';
      remove.textContent = 'Remove';
      remove.onclick = () => deleteChapter(ch.id);
      row.append(doneToggle(key, ch.title), jump, edit, remove);
      box.appendChild(row);
    });
  }
  async function saveChapter() {
    if (!bookId) return;
    const title = ($('#chapterTitle').value || '').replace(/\s+/g, ' ').trim();
    const page = (+$('#chapterPage').value || 0) - 1;
    if (!title) { toast('Give the chapter a title.'); return; }
    if (page < 0 || page >= N) { toast('That page is not in this book.'); return; }
    const existing = chapters.find((ch) => ch.id === chapterEdit);
    try {
      const saved = await BookDB.putChapter({
        id: existing && existing.id, bookId, title, page, created: existing && existing.created
      });
      if (existing) Object.assign(existing, saved);
      else chapters.push(saved);
      chapters.sort((a, b) => a.page - b.page || a.created - b.created);
      chapterEdit = '';
      renderContents();
      renderProgress();
      renderHeading();
      toast(existing ? 'Chapter updated.' : 'Chapter added on this device.');
    } catch (err) {
      toast((err && err.message) || 'Could not save that chapter.');
    }
  }
  async function deleteChapter(id) {
    try { await BookDB.deleteChapter(id); } catch (e) {}
    chapters = chapters.filter((ch) => ch.id !== id);
    if (chapterEdit === id) chapterEdit = '';
    if (doneKeys.delete(chapterKey(id))) saveDone();
    renderContents();
    renderProgress();
    renderHeading();
    toast('Chapter removed.');
  }
  function renderNotes() {
    renderMarkMode();
    const box = $('#noteList');
    if (!box) return;
    box.replaceChildren();
    if (!annotations.length) {
      const p = document.createElement('p');
      p.className = 'muted';
      p.textContent = 'No highlights or notes yet.';
      box.appendChild(p);
      return;
    }
    const terms = noteFindTerms();
    const shown = terms ? annotations.filter((mark) => noteMatches(mark, terms)) : annotations;
    if (!shown.length) {
      const p = document.createElement('p');
      p.className = 'muted';
      p.textContent = 'No notes contain that.';
      box.appendChild(p);
      return;
    }
    shown.forEach((mark) => {
      const row = document.createElement('div');
      row.className = 'note-row' + (mark.id === activeNote ? ' on' : '');
      const jump = document.createElement('button');
      jump.type = 'button';
      jump.className = 'jump';
      const kind = document.createElement('div');
      kind.className = 'kind';
      kind.textContent = mark.kind === 'note' ? 'Note' : 'Highlight';
      const label = document.createElement('div');
      label.className = 'toc-label';
      label.textContent = mark.kind === 'note' ? (mark.text || 'Empty note') : 'Rectangle on the page';
      const where = document.createElement('small');
      where.textContent = 'p. ' + (mark.page + 1);
      jump.append(kind, label, where);
      jump.onclick = () => {
        if (terms) {
          noteFindAt = shown.findIndex((item) => item.id === mark.id);
          showFoundNote(mark);
          return;
        }
        go(mark.page, false);
        if (phone) closeSheet('notes');
      };
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'mini';
      edit.textContent = 'Edit';
      edit.onclick = () => openMark(mark.id);
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'mini danger';
      remove.textContent = 'Remove';
      remove.onclick = () => removeAnnotation(mark.id);
      row.append(jump, edit, remove);
      box.appendChild(row);
    });
  }
  function showNoteDialog(mark) {
    noteEdit = mark;
    $('#noteDlgTitle').textContent = mark.kind === 'note' ? 'Sticky note' : 'Highlight';
    $('#noteDlgMeta').textContent = `Page ${mark.page + 1}. Saved only in this browser.`;
    $('#noteTextLabel').classList.toggle('hidden', mark.kind !== 'note');
    $('#noteText').value = mark.text || '';
    $('#noteSave').classList.toggle('hidden', mark.kind !== 'note');
    $('#noteDialog').classList.remove('hidden');
    if (mark.kind === 'note') $('#noteText').focus();
  }
  function openMark(id) {
    const mark = annotations.find((item) => item.id === id);
    if (mark) showNoteDialog(mark);
  }
  function closeNoteDialog() {
    noteEdit = null;
    const dialog = $('#noteDialog');
    if (dialog) dialog.classList.add('hidden');
  }
  async function saveNoteDialog() {
    if (!noteEdit || noteEdit.kind !== 'note') { closeNoteDialog(); return; }
    const text = ($('#noteText').value || '').trim();
    if (!text) { toast('Write a note, or remove it.'); return; }
    try {
      const saved = await BookDB.putAnnotation({ ...noteEdit, bookId, kind: 'note', text });
      const index = annotations.findIndex((item) => item.id === saved.id);
      if (index >= 0) annotations[index] = saved;
      else annotations.push(saved);
      annotations.sort((a, b) => a.page - b.page || a.y - b.y || a.created - b.created);
      paintMarks();
      renderNotes();
      closeNoteDialog();
    } catch (err) {
      toast((err && err.message) || 'Could not save that note.');
    }
  }
  async function removeAnnotation(id) {
    try { await BookDB.deleteAnnotation(id); } catch (e) {}
    annotations = annotations.filter((item) => item.id !== id);
    paintMarks();
    renderNotes();
    toast('Removed.');
  }
  async function addAnnotation(partial) {
    const saved = await BookDB.putAnnotation({ ...partial, bookId });
    annotations.push(saved);
    annotations.sort((a, b) => a.page - b.page || a.y - b.y || a.created - b.created);
    paintMarks();
    renderNotes();
    return saved;
  }
  function onMarkPointerDown(event) {
    if (annoMode === 'read' || !SESSION) return;
    const layer = event.target.closest && event.target.closest('.marks');
    if (!layer) return;
    const page = pageOfLayer(layer);
    if (page < 0 || page >= N) return;
    event.preventDefault();
    event.stopPropagation();
    const existing = event.target.closest('[data-mark]');
    if (existing) { openMark(existing.dataset.mark); return; }
    const start = normFromEvent(layer, event);
    markDrag = { layer, page, pointer: event.pointerId, start, x: start.x, y: start.y, moved: false };
    try { layer.setPointerCapture(event.pointerId); } catch (e) {}
  }
  function onMarkPointerMove(event) {
    if (!markDrag || event.pointerId !== markDrag.pointer) return;
    const point = normFromEvent(markDrag.layer, event);
    if (Math.hypot(point.x - markDrag.start.x, point.y - markDrag.start.y) > 0.01) markDrag.moved = true;
    markDrag.x = point.x;
    markDrag.y = point.y;
    if (annoMode !== 'area') return;
    let draft = markDrag.layer.querySelector('.mark-draft');
    if (!draft) {
      draft = document.createElement('div');
      draft.className = 'mark-draft';
      markDrag.layer.appendChild(draft);
    }
    const x = Math.min(markDrag.start.x, point.x);
    const y = Math.min(markDrag.start.y, point.y);
    draft.style.left = (x * 100) + '%';
    draft.style.top = (y * 100) + '%';
    draft.style.width = (Math.abs(point.x - markDrag.start.x) * 100) + '%';
    draft.style.height = (Math.abs(point.y - markDrag.start.y) * 100) + '%';
  }
  async function onMarkPointerUp(event) {
    if (!markDrag || event.pointerId !== markDrag.pointer) return;
    const drag = markDrag;
    markDrag = null;
    const draft = drag.layer.querySelector('.mark-draft');
    if (draft) draft.remove();
    const point = normFromEvent(drag.layer, event);
    try {
      if (annoMode === 'area' && drag.moved) {
        const x = Math.min(drag.start.x, point.x);
        const y = Math.min(drag.start.y, point.y);
        const w = Math.abs(point.x - drag.start.x);
        const h = Math.abs(point.y - drag.start.y);
        if (w >= 0.02 && h >= 0.02) await addAnnotation({ page: drag.page, kind: 'area', x, y, w, h, text: '' });
      } else if (annoMode === 'note' && !drag.moved) {
        showNoteDialog({ page: drag.page, kind: 'note', x: point.x, y: point.y, text: '' });
      }
    } catch (err) {
      toast((err && err.message) || 'Could not save that mark.');
    }
  }
  document.addEventListener('pointerdown', onMarkPointerDown, true);
  document.addEventListener('pointermove', onMarkPointerMove, true);
  document.addEventListener('pointerup', onMarkPointerUp, true);
  document.addEventListener('pointercancel', (event) => {
    if (!markDrag || event.pointerId !== markDrag.pointer) return;
    const draft = markDrag.layer.querySelector('.mark-draft');
    if (draft) draft.remove();
    markDrag = null;
  }, true);

  function publishDebug() {
    window.__flipbook = {
      get current() { return current; },
      get mode() { return mode; },
      get phone() { return phone; },
      get bookmarks() { return bookmarks.map((b) => ({ ...b })); },
      get pageCount() { return N; },
      get visible() { return visiblePages(); },
      get annoMode() { return annoMode; },
      get title() { return SESSION ? SESSION.title : ''; },
      get animate() { return curls(); },
      go, next, prev, setPageTurn
    };
  }

  async function open(session) {
    close();
    SESSION = session;
    epoch++;
    RATIO = session.ratio > 0.2 && session.ratio < 5 ? session.ratio : 1.35;
    document.documentElement.style.setProperty('--page-aspect', String(1 / RATIO));
    applyTexts(session.texts || []);
    Object.assign(state, {
      page: session.state && session.state.page || 0,
      layout: (session.state && session.state.layout) || 'auto',
      zoom: (session.state && session.state.zoom) || 1,
      sidebar: !!(session.state && session.state.sidebar)
    });
    bookmarks = (session.bookmarks || []).map((b) => ({ ...b }));
    recent = (session.recent || []).slice();
    bookId = session.bookId || '';
    turns = cleanTurns(session.turns);
    outline = Array.isArray(session.outline) ? session.outline : [];
    chapters = Array.isArray(session.chapters) ? session.chapters.map((ch) => ({ ...ch })) : [];
    doneKeys = new Set(Array.isArray(session.doneChapters) ? session.doneChapters : []);
    chapterEdit = '';
    annoMode = 'read';
    try { annotations = bookId ? await BookDB.listAnnotations(bookId) : []; }
    catch (e) { annotations = []; }
    zScale = state.zoom || 1;
    renderHeading();
    $$('.pageCount').forEach((el) => { el.textContent = N; });
    const input = $('#pageInput');
    if (input) { input.max = N; input.value = 1; }
    detectDevice();
    wire();
    $('#thumbs').innerHTML = '';
    $('#searchInput').value = '';
    $('#searchResults').classList.add('hidden');
    $('#searchResults').innerHTML = '';
    buildThumbs();
    let start = Math.max(0, Math.min(N - 1, state.page || 0));
    let resumed = false;
    if (session.explicitPage != null && !Number.isNaN(session.explicitPage)) start = Math.max(0, Math.min(N - 1, session.explicitPage));
    else if (start > 0) resumed = true;
    if (state.sidebar && !phone) { $('#sidebar').classList.remove('hidden'); document.body.classList.add('sb'); }
    else { $('#sidebar').classList.add('hidden'); document.body.classList.remove('sb'); }
    build(start);
    renderMarkMode();
    bindProgress();
    renderProgress();
    await ensureLoaded(start);
    updateBmToggle();
    renderMenu();
    publishDebug();
    if (resumed) toast(`Resumed at page ${start + 1}`, 'Start over', () => go(0, false), 5000);
  }

  function close() {
    epoch++;
    if (flip) { try { flip.destroy(); } catch (e) {} flip = null; }
    const wrap = $('#bookWrap');
    if (wrap) wrap.innerHTML = '<div id="book"></div>';
    const thumbs = $('#thumbs');
    if (thumbs) thumbs.innerHTML = '';
    imgs = [];
    SESSION = null;
    current = 0;
    N = 0;
    DATA = { pages: [] };
    const zoom = $('#zoom');
    if (zoom) zoom.classList.add('hidden');
    const dialog = $('#dialog');
    if (dialog) dialog.classList.add('hidden');
    PANEL_SHEETS.forEach((name) => { const el = $(SHEETS[name]); if (el) el.classList.add('hidden'); });
    bookId = '';
    outline = [];
    chapters = [];
    trail = [];
    showJumpBack();
    doneKeys = new Set();
    annotations = [];
    activeNote = '';
    noteFindAt = -1;
    const noteFind = $('#noteFind');
    if (noteFind) noteFind.value = '';
    annoMode = 'read';
    turns = {};
    chapterEdit = '';
    const banner = $('#annoBanner');
    if (banner) banner.classList.add('hidden');
    document.body.classList.remove('annotating');
    pageRuns = null;
    runsPromise = null;
    searchTerms = [];
    lastHits = [];
    activeSpot = -1;
    paintSearchGlows();
    renderProgress();
    renderHeading();
    const noteBox = $('#noteDialog');
    if (noteBox) noteBox.classList.add('hidden');
  }

  function setTexts(texts) {
    if (!SESSION) return;
    const page = current;
    applyTexts(texts);
    pageRuns = null;
    runsPromise = null;
    if ($('#searchInput').value.trim().length >= 2) renderSearch($('#searchInput').value);
    publishDebug();
    current = page;
  }

  function setFlags(flags) {
    if (!SESSION) return;
    Object.assign(SESSION, flags);
    renderMenu();
  }

  window.Reader = { open, close, setTexts, setFlags, toast, isOpen: () => !!SESSION };
})();
