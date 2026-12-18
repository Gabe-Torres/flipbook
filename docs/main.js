/* Library, import, and the service worker. Books never leave this browser. */
(() => {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  let currentId = null;
  let currentAbort = null;
  let shellReady = false;
  const urls = new Map();
  let coverUrls = [];

  function toast(msg, action, fn, ms) {
    if (window.FlipbookToast) window.FlipbookToast(msg, action, fn, ms);
  }

  function fmt(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(n < 10240 ? 1 : 0) + ' KB';
    if (n < 1073741824) return (n / 1048576).toFixed(n < 104857600 ? 1 : 0) + ' MB';
    return (n / 1073741824).toFixed(2) + ' GB';
  }

  function isPdf(file) {
    if (!file) return false;
    const type = String(file.type || '').toLowerCase();
    if (type === 'application/pdf' || type === 'application/x-pdf') return true;
    if (/\.pdf$/i.test(file.name || '')) return true;
    // Safari often reports a chosen PDF with a blank type.
    return !type || type === 'application/octet-stream';
  }

  function setPill(cls, text) {
    document.querySelectorAll('.offline-pill').forEach((pill) => {
      pill.className = 'offline-pill ' + (cls || '');
      const label = pill.querySelector('.txt');
      if (label) label.textContent = text;
    });
  }

  async function rememberPersist() {
    if (!navigator.storage || !navigator.storage.persist) {
      window.__storagePersistResult = 'unsupported';
      return false;
    }
    try {
      const ok = await navigator.storage.persist();
      window.__storagePersistResult = ok ? 'persisted' : 'requested';
      return ok;
    } catch (e) {
      window.__storagePersistResult = 'error';
      return false;
    }
  }

  async function storageSummary() {
    let usage = 0;
    let quota = 0;
    let persisted = false;
    if (navigator.storage && navigator.storage.estimate) {
      try {
        const est = await navigator.storage.estimate();
        usage = est.usage || 0;
        quota = est.quota || 0;
      } catch (e) {}
    }
    if (navigator.storage && navigator.storage.persisted) {
      try { persisted = await navigator.storage.persisted(); } catch (e) {}
    }
    let bookBytes = 0;
    try {
      const books = await BookDB.listBooks();
      bookBytes = books.reduce((sum, book) => sum + (book.bytes || 0), 0);
    } catch (e) {}
    const offline = shellReady
      ? 'The app is saved on this device and opens offline.'
      : 'After this page loads once online, it opens offline.';
    const keep = persisted
      ? 'This browser has agreed to keep saved books.'
      : 'If storage gets tight, the browser may clear saved books.';
    return {
      short: `Books ${fmt(bookBytes)} · site ${fmt(usage)}${quota ? ' of ' + fmt(quota) : ''}`,
      offlineLine: offline,
      detail: `${offline} Books stored here use about ${fmt(bookBytes)}. ${keep}`
    };
  }

  async function refreshStorageLabels() {
    const summary = await storageSummary();
    const lib = $('#libStorage');
    if (lib) lib.textContent = summary.short;
    const status = document.querySelector('#menuSheet .offline-status');
    const info = $('#storageInfo');
    if (status) status.textContent = summary.offlineLine;
    if (info) info.textContent = summary.detail;
  }

  function revokeUrls() {
    urls.forEach((url) => URL.revokeObjectURL(url));
    urls.clear();
  }

  async function objectUrl(bookId, index, kind) {
    const key = bookId + ':' + kind + ':' + index;
    if (urls.has(key)) return urls.get(key);
    const record = await BookDB.getPage(bookId, index);
    const blob = record && record[kind];
    if (!blob) return '';
    const url = URL.createObjectURL(blob);
    urls.set(key, url);
    return url;
  }

  function makeSession(book, texts, explicitPage) {
    const id = book.id;
    const width = book.pageWidth || 612;
    const height = book.pageHeight || 792;
    const sparse = window.PdfImport && PdfImport.textIsSparse(texts);
    return {
      title: book.title,
      texts,
      ratio: height / width,
      pageWidth: width,
      pageHeight: height,
      state: {
        page: book.lastPage || 0,
        layout: book.layout || 'auto',
        zoom: book.zoom || 1,
        sidebar: !!book.sidebar
      },
      bookId: id,
      outline: Array.isArray(book.outline) ? book.outline : [],
      chapters: book.chapters || [],
      bookmarks: book.bookmarks || [],
      recent: book.recent || [],
      doneChapters: Array.isArray(book.doneChapters) ? book.doneChapters : [],
      turns: book.turns && typeof book.turns === 'object' && !Array.isArray(book.turns) ? book.turns : {},
      explicitPage: explicitPage == null ? null : explicitPage,
      hasPdf: !!book.hasPdf,
      showOcr: book.ocr !== 'done' && !!sparse,
      getPageUrl: (index) => objectUrl(id, index, 'image'),
      getThumbUrl: (index) => objectUrl(id, index, 'thumb'),
      onState: (patch) => BookDB.patchBook(id, patch),
      onBookmarks: (list) => BookDB.patchBook(id, { bookmarks: list }),
      onRecent: (list) => BookDB.patchBook(id, { recent: list }),
      onDone: (list) => BookDB.patchBook(id, { doneChapters: list }),
      onLibrary: () => showLibrary(),
      onDownload: () => downloadPdf(id, book.title),
      onSaveCopy: () => saveCopy(id),
      onOcr: () => runOcr(id),
      loadRuns: () => loadTextRuns(id, book)
    };
  }

  async function loadTextRuns(id, book) {
    const stored = await BookDB.getRuns(id);
    if (stored.ready) return stored.runs;
    if (book.ocr === 'done' || !book.hasPdf || !window.PdfImport || !PdfImport.textRunsFromBlob) return stored.runs;
    const blob = await BookDB.getPdf(id);
    if (!blob) return stored.runs;
    const extracted = await PdfImport.textRunsFromBlob(blob, book.pageCount || 0);
    const useful = extracted.some((list) => list && list.length);
    if (!useful) return stored.runs;
    for (let i = 0; i < extracted.length; i++) await BookDB.putRuns(id, i, extracted[i] || []);
    return extracted;
  }

  async function openBook(id, explicitPage) {
    const book = await BookDB.getBook(id);
    if (!book) {
      toast('That book is not saved in this browser.');
      await showLibrary();
      return;
    }
    try {
      const stored = await BookDB.getOutline(id);
      if (stored) book.outline = stored;
      else if (book.hasPdf && window.PdfImport && PdfImport.outlineFromBlob) {
        const blob = await BookDB.getPdf(id);
        const outline = blob ? await PdfImport.outlineFromBlob(blob) : [];
        await BookDB.putOutline(id, outline);
        book.outline = outline;
      } else {
        book.outline = [];
        await BookDB.putOutline(id, []);
      }
      book.chapters = await BookDB.listChapters(id);
    } catch (e) {
      book.outline = book.outline || [];
      book.chapters = book.chapters || [];
    }
    const texts = await BookDB.getTexts(id);
    Reader.close();
    revokeUrls();
    currentId = id;
    document.body.classList.add('reading');
    try {
      await Reader.open(makeSession(book, texts, explicitPage == null ? null : explicitPage));
    } catch (err) {
      console.error(err);
      toast('Could not open that book.');
      await showLibrary();
      return;
    }
    history.replaceState(null, '', '#b=' + encodeURIComponent(id));
    await BookDB.patchBook(id, { lastOpened: Date.now() });
  }

  function hideToast() {
    const toastBox = document.getElementById('toast');
    if (toastBox) toastBox.classList.add('hidden');
  }

  async function showLibrary() {
    if (window.Reader) Reader.close();
    hideToast();
    revokeUrls();
    currentId = null;
    document.body.classList.remove('reading');
    document.title = 'Flipbook';
    history.replaceState(null, '', location.pathname + location.search);
    await refreshLibrary();
  }

  function subtitle(book) {
    const pages = `${book.pageCount} page${book.pageCount === 1 ? '' : 's'}`;
    return book.lastPage > 0 ? `${pages} · last page ${book.lastPage + 1}` : pages;
  }

  function startRename(card, book) {
    const heading = card.querySelector('h3');
    if (!heading) return;
    const input = document.createElement('input');
    input.className = 'nameedit';
    input.value = book.title || '';
    input.maxLength = 140;
    input.setAttribute('aria-label', 'Book title');
    heading.replaceWith(input);
    input.focus();
    input.select();
    let done = false;
    const finish = async (save) => {
      if (done) return;
      done = true;
      if (save) {
        const title = input.value.trim() || book.title || 'Untitled book';
        await BookDB.patchBook(book.id, { title });
      }
      await refreshLibrary();
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); }
    });
    input.addEventListener('blur', () => finish(true));
  }

  async function refreshLibrary() {
    const list = $('#bookList');
    const empty = $('#emptyLib');
    if (!list) return;
    coverUrls.forEach((url) => URL.revokeObjectURL(url));
    coverUrls = [];
    list.replaceChildren();
    let books = [];
    try { books = await BookDB.listBooks(); } catch (e) {}
    if (empty) empty.hidden = books.length > 0;
    for (const book of books) {
      const card = document.createElement('article');
      card.className = 'bookcard';
      card.dataset.id = book.id;
      const img = document.createElement('img');
      img.className = 'cover';
      img.alt = '';
      const meta = document.createElement('div');
      meta.className = 'meta';
      const heading = document.createElement('h3');
      heading.textContent = book.title || 'Untitled book';
      const sub = document.createElement('p');
      sub.className = 'sub';
      sub.textContent = subtitle(book);
      meta.append(heading, sub);
      const acts = document.createElement('div');
      acts.className = 'cardacts';
      const openBtn = mkButton('Open');
      const renameBtn = mkButton('Rename');
      renameBtn.setAttribute('aria-label', `Rename ${book.title || 'book'}`);
      const deleteBtn = mkButton('Delete');
      deleteBtn.setAttribute('aria-label', `Delete ${book.title || 'book'}`);
      const copyBtn = mkButton('Copy');
      copyBtn.setAttribute('aria-label', `Save a copy of ${book.title || 'this book'}`);
      acts.append(openBtn, renameBtn, deleteBtn, copyBtn);
      card.append(img, meta, acts);
      openBtn.addEventListener('click', (e) => { e.stopPropagation(); openBook(book.id); });
      renameBtn.addEventListener('click', (e) => { e.stopPropagation(); startRename(card, book); });
      deleteBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const name = book.title || 'this book';
        if (!confirm(`Delete "${name}" from this browser? The file on your device is not touched.`)) return;
        await BookDB.deleteBook(book.id);
        if (currentId === book.id) await showLibrary();
        else await refreshLibrary();
      });
      copyBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        saveCopy(book.id);
      });
      card.addEventListener('click', (e) => {
        if (e.target.closest('button, input')) return;
        openBook(book.id);
      });
      // Title goes up before the cover read. A cleanup lock on covers must not
      // leave the shelf looking empty.
      list.appendChild(card);
      try {
        const cover = await BookDB.getCover(book.id);
        if (cover) {
          const url = URL.createObjectURL(cover);
          coverUrls.push(url);
          img.src = url;
        }
      } catch (e) {}
    }
    await refreshStorageLabels();
  }

  function mkButton(text) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = text;
    return button;
  }

  function showProgress(progress) {
    const titles = { read: 'Opening PDF', render: 'Rendering pages', save: 'Saving on this device', ocr: 'Recognizing text' };
    $('#impTitle').textContent = titles[progress.phase] || 'Working';
    const statusText = $('#impStatusText');
    const detail = String(progress.detail || '').replace(/(?:\u2026|\.{1,3})\s*$/, '');
    if (statusText) statusText.textContent = detail;
    else $('#impStatus').textContent = detail;
    let fraction = 0.08;
    if (progress.total) fraction = Math.max(0.08, progress.current / progress.total);
    else if (typeof progress.fraction === 'number') fraction = Math.max(0.08, progress.fraction);
    $('#impBar').style.width = Math.round(Math.min(1, fraction) * 100) + '%';
    $('#impDetail').textContent = progress.phase === 'ocr'
      ? 'English recognition stays on this device.'
      : 'Nothing is uploaded.';
  }

  function askOcr() {
    return new Promise((resolve) => {
      const box = $('#ocrOffer');
      box.classList.remove('hidden');
      const finish = (value) => {
        box.classList.add('hidden');
        $('#ocrRun').onclick = null;
        $('#ocrSkip').onclick = null;
        resolve(value);
      };
      $('#ocrRun').onclick = () => finish(true);
      $('#ocrSkip').onclick = () => finish(false);
    });
  }

  function cleanTurns(raw, pageCount) {
    const out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    Object.keys(raw).forEach((key) => {
      if (!/^\d+$/.test(key)) return;
      const page = pageInBook(Number(key), pageCount);
      const quarter = raw[key] | 0;
      if (page == null || quarter < 1 || quarter > 3) return;
      out[page] = quarter;
    });
    return out;
  }

  function pageInBook(value, pageCount) {
    if (value == null || value === '') return null;
    const n = value | 0;
    if (n < 0 || n >= pageCount) return null;
    return n;
  }

  function cleanOutline(nodes, pageCount, depth) {
    if (!Array.isArray(nodes) || depth > 12) return [];
    return nodes.slice(0, 400).map((node) => {
      const page = node && node.page == null ? null : pageInBook(node.page, pageCount);
      return {
        title: String(node && node.title || '').replace(/\s+/g, ' ').trim().slice(0, 200),
        page,
        items: cleanOutline(node && node.items, pageCount, depth + 1)
      };
    }).filter((node) => node.title);
  }

  async function applyCopy(id, meta) {
    const book = await BookDB.getBook(id);
    if (!book) return { quietOcr: false };
    const pageCount = book.pageCount || 0;
    const bookmarks = [];
    (Array.isArray(meta.bookmarks) ? meta.bookmarks : []).slice(0, 500).forEach((mark) => {
      const page = pageInBook(mark && mark.page, pageCount);
      if (page == null || bookmarks.some((item) => item.page === page)) return;
      bookmarks.push({
        page,
        label: String(mark.label || '').slice(0, 80),
        ts: Number(mark.ts) || Date.now()
      });
    });
    bookmarks.sort((a, b) => a.page - b.page);
    const idMap = {};
    for (const ch of (Array.isArray(meta.chapters) ? meta.chapters : []).slice(0, 400)) {
      const page = pageInBook(ch && ch.page, pageCount);
      const title = String(ch && ch.title || '').replace(/\s+/g, ' ').trim().slice(0, 120);
      if (page == null || !title) continue;
      try {
        const saved = await BookDB.putChapter({ bookId: id, title, page, created: Number(ch.created) || Date.now() });
        if (ch.id) idMap[String(ch.id)] = saved.id;
      } catch (e) {}
    }
    const done = [];
    (Array.isArray(meta.doneChapters) ? meta.doneChapters : []).slice(0, 800).forEach((key) => {
      const text = String(key || '').slice(0, 180);
      if (text.startsWith('c:')) {
        const next = idMap[text.slice(2)];
        if (next) done.push('c:' + next);
      } else if (/^o:\d+:\S/.test(text)) done.push(text);
    });
    for (const note of (Array.isArray(meta.notes) ? meta.notes : []).slice(0, 2000)) {
      const page = pageInBook(note && note.page, pageCount);
      if (page == null) continue;
      try {
        await BookDB.putAnnotation({
          bookId: id,
          page,
          kind: note.kind === 'note' ? 'note' : 'area',
          x: note.x,
          y: note.y,
          w: note.w,
          h: note.h,
          text: note.text || '',
          created: Number(note.created) || Date.now()
        });
      } catch (e) {}
    }
    if (Array.isArray(meta.outline) && meta.outline.length) {
      try { await BookDB.putOutline(id, cleanOutline(meta.outline, pageCount, 0)); } catch (e) {}
    }
    let restoredText = false;
    if (meta.ocr === 'done' && Array.isArray(meta.texts)) {
      const current = await BookDB.getTexts(id);
      for (const row of meta.texts.slice(0, 2000)) {
        if (!row || row.index == null) continue;
        const index = row.index | 0;
        if (index < 0 || index >= pageCount || current[index]) continue;
        const text = String(row.text || '');
        if (!text && !(row.runs && row.runs.length)) continue;
        await BookDB.putText(id, index, text, row.runs || []);
        if (text) restoredText = true;
      }
    }
    const layouts = ['auto', 'single', 'spread'];
    const lastPage = pageInBook(meta.lastPage, pageCount);
    const patch = {
      title: String(meta.title || book.title || 'Untitled book').slice(0, 140),
      bookmarks,
      recent: (Array.isArray(meta.recent) ? meta.recent : []).map((item) => String(item || '').slice(0, 80)).filter(Boolean).slice(0, 8),
      doneChapters: done,
      layout: layouts.includes(meta.layout) ? meta.layout : (book.layout || 'auto'),
      sidebar: !!meta.sidebar,
      zoom: Math.min(8, Math.max(0.25, Number(meta.zoom) || book.zoom || 1))
    };
    if (lastPage != null) patch.lastPage = lastPage;
    const turns = cleanTurns(meta.turns, pageCount);
    if (Object.keys(turns).length) patch.turns = turns;
    if (restoredText) patch.ocr = 'done';
    else if (meta.ocr === 'skipped') patch.ocr = 'skipped';
    await BookDB.patchBook(id, patch);
    return { quietOcr: restoredText || meta.ocr === 'skipped' };
  }

  async function importOne(file, opts) {
    const ac = new AbortController();
    currentAbort = ac;
    $('#importer').classList.remove('hidden');
    showProgress({ phase: 'read', current: 0, total: 1, detail: file.name || 'PDF' });
    let result = null;
    const split = opts && Object.prototype.hasOwnProperty.call(opts, 'split') ? opts.split : splitWideOn();
    if (window.BookDB && BookDB.setImporting) BookDB.setImporting(true);
    try {
      result = await PdfImport.importFile(file, { signal: ac.signal, onProgress: showProgress, split });
    } catch (err) {
      console.error(err);
      toast((err && err.message) || 'Could not open that PDF');
      if (!document.body.classList.contains('reading')) await refreshLibrary();
      return;
    } finally {
      if (window.BookDB && BookDB.setImporting) BookDB.setImporting(false);
      $('#importer').classList.add('hidden');
      currentAbort = null;
    }
    if (!result) {
      toast('Import cancelled');
      return;
    }
    if (opts && opts.after) {
      try {
        await opts.after(result);
      } catch (err) {
        console.error(err);
        toast((err && err.message) || 'The PDF opened, but the bookmarks and notes could not be added.');
      }
    }
    if (result.needsOcr) {
      const run = await askOcr();
      if (run) {
        const ocrAbort = new AbortController();
        currentAbort = ocrAbort;
        $('#importer').classList.remove('hidden');
        try {
          await PdfImport.ocrBook(result.id, { signal: ocrAbort.signal, onProgress: showProgress });
        } catch (err) {
          console.error(err);
          if (!(ocrAbort.signal.aborted || (err && err.name === 'AbortError'))) {
            toast((err && err.message) || 'Text recognition failed. The book is still saved.');
          } else toast('Text recognition cancelled. The book is still saved.');
        } finally {
          $('#importer').classList.add('hidden');
          currentAbort = null;
        }
      } else {
        await BookDB.patchBook(result.id, { ocr: 'skipped' });
      }
    }
    await rememberPersist();
    await openBook(result.id);
    if (result.splitSheets) {
      const count = result.splitSheets;
      toast(count === 1 ? 'Split 1 wide sheet into two pages.' : `Split ${count} wide sheets into two pages each.`);
    }
  }

  function downloadName(title, ext) {
    const safe = String(title || 'book').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'book';
    return safe.toLowerCase().endsWith(ext) ? safe : safe + ext;
  }

  function saveBlob(blob, filename) {
    const link = document.createElement('a');
    const url = URL.createObjectURL(blob);
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  async function saveCopy(id) {
    if (!window.FlipbookBundle) {
      toast('Could not save a copy.');
      return;
    }
    const book = await BookDB.getBook(id);
    if (!book) {
      toast('That book is not saved in this browser.');
      return;
    }
    const pdf = await BookDB.getPdf(id);
    if (!pdf) {
      toast('The original PDF was not kept, so a copy can’t be saved.');
      return;
    }
    const chapters = await BookDB.listChapters(id);
    const notes = await BookDB.listAnnotations(id);
    const outline = await BookDB.getOutline(id);
    const meta = {
      format: 1,
      title: book.title || 'Untitled book',
      lastPage: book.lastPage | 0,
      layout: book.layout || 'auto',
      zoom: book.zoom || 1,
      sidebar: !!book.sidebar,
      split: (book.splitSheets || 0) > 0,
      bookmarks: (book.bookmarks || []).map((mark) => ({ page: mark.page, label: mark.label || '', ts: mark.ts || 0 })),
      recent: (book.recent || []).slice(0, 8),
      doneChapters: Array.isArray(book.doneChapters) ? book.doneChapters : [],
      chapters: chapters.map((ch) => ({ id: ch.id, title: ch.title, page: ch.page, created: ch.created || 0 })),
      notes: notes.map((note) => ({
        page: note.page, kind: note.kind, x: note.x, y: note.y, w: note.w, h: note.h, text: note.text || '', created: note.created || 0
      }))
    };
    if (Array.isArray(outline) && outline.length) meta.outline = outline;
    const turns = cleanTurns(book.turns, book.pageCount || 0);
    if (Object.keys(turns).length) meta.turns = turns;
    if (book.ocr === 'done' || book.ocr === 'skipped') meta.ocr = book.ocr;
    if (book.ocr === 'done') {
      const texts = await BookDB.getTexts(id);
      const runs = await BookDB.getRuns(id);
      meta.texts = texts.map((text, index) => ({
        index,
        text: text || '',
        runs: (runs.runs && runs.runs[index]) || []
      })).filter((row) => row.text || row.runs.length);
    }
    let blob;
    try { blob = FlipbookBundle.pack(meta, pdf); }
    catch (err) {
      toast((err && err.message) || 'Could not save a copy.');
      return;
    }
    saveBlob(blob, downloadName(book.title, '.flipbook'));
    toast('Saved a copy on this device. Nothing was uploaded.');
  }

  async function isCopy(file) {
    if (!file) return false;
    if (/\.flipbook$/i.test(file.name || '')) return true;
    try {
      const bytes = new Uint8Array(await file.slice(0, 8).arrayBuffer());
      let magic = '';
      for (let i = 0; i < bytes.length; i++) magic += String.fromCharCode(bytes[i]);
      return !!(window.FlipbookBundle && magic === FlipbookBundle.MAGIC);
    } catch (e) {
      return false;
    }
  }

  async function importCopy(file) {
    if (!window.FlipbookBundle) {
      toast('Could not open that copy.');
      return;
    }
    let packed;
    try {
      packed = await FlipbookBundle.read(file);
    } catch (err) {
      toast((err && err.message) || 'That file is not a Flipbook copy.');
      return;
    }
    await importOne(packed.pdfFile, {
      split: packed.meta.split === true,
      after: async (result) => {
        const applied = await applyCopy(result.id, packed.meta);
        if (applied.quietOcr) result.needsOcr = false;
      }
    });
  }

  async function importFiles(fileList) {
    const files = [...fileList];
    if (!files.length) {
      toast('Choose a PDF, or a copy you saved.');
      return;
    }
    let any = false;
    for (const file of files) {
      if (await isCopy(file)) {
        any = true;
        await importCopy(file);
      } else if (isPdf(file)) {
        any = true;
        await importOne(file);
      }
    }
    if (!any) toast('Choose a PDF, or a copy you saved.');
    if (!document.body.classList.contains('reading')) await refreshLibrary();
  }

  async function runOcr(id) {
    const ac = new AbortController();
    currentAbort = ac;
    $('#importer').classList.remove('hidden');
    try {
      const texts = await PdfImport.ocrBook(id, { signal: ac.signal, onProgress: showProgress });
      if (currentId === id && texts) {
        Reader.setTexts(texts);
        Reader.setFlags({ showOcr: false });
      }
      toast('Text recognition finished. Search is ready.');
    } catch (err) {
      console.error(err);
      if (ac.signal.aborted || (err && err.name === 'AbortError')) toast('Text recognition cancelled');
      else toast((err && err.message) || 'Text recognition failed');
    } finally {
      $('#importer').classList.add('hidden');
      currentAbort = null;
    }
  }

  async function downloadPdf(id, title) {
    const blob = await BookDB.getPdf(id);
    if (!blob) {
      toast('The original PDF was not kept on this device.');
      return;
    }
    const link = document.createElement('a');
    const url = URL.createObjectURL(blob);
    const safe = (title || 'book').replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'book';
    link.href = url;
    link.download = /\.pdf$/i.test(safe) ? safe : safe + '.pdf';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  function registerSW() {
    const secure = window.isSecureContext && location.protocol !== 'file:';
    if (!secure || !('serviceWorker' in navigator)) {
      setPill('warn', 'Online only');
      return;
    }
    setPill('busy', 'Saving…');
    let hadController = !!navigator.serviceWorker.controller;
    let refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadController && !refreshing) {
        toast('Update available', 'Reload', () => { refreshing = true; location.reload(); }, 20000);
      }
      hadController = true;
    });
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
      reg.update().catch(() => {});
      return navigator.serviceWorker.ready;
    }).then(() => {
      shellReady = true;
      setPill('ok', 'Available offline');
      refreshStorageLabels();
    }).catch((err) => {
      console.error(err);
      shellReady = false;
      setPill('warn', 'Online only');
    });
  }

  function carriesFiles(event) {
    return !!(event.dataTransfer && event.dataTransfer.types && [...event.dataTransfer.types].includes('Files'));
  }

  function splitWideOn() {
    const box = $('#splitWide');
    return !box || box.checked;
  }

  function wireShell() {
    const splitBox = $('#splitWide');
    if (splitBox) {
      try { if (localStorage.getItem('flipbook.splitWide') === '0') splitBox.checked = false; } catch (e) {}
      splitBox.addEventListener('change', () => {
        try { localStorage.setItem('flipbook.splitWide', splitBox.checked ? '1' : '0'); } catch (e) {}
      });
    }
    $('#fileInput').addEventListener('change', () => {
      const files = [...$('#fileInput').files];
      if (!files.length) return;
      // Clear the input only after the read. Safari drops the file if the
      // input is reset first, so the choice looks like it never uploaded.
      importFiles(files).finally(() => { $('#fileInput').value = ''; });
    });
    const zone = $('#dropzone');
    window.addEventListener('dragenter', (event) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      zone.classList.add('over');
    });
    window.addEventListener('dragover', (event) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      zone.classList.add('over');
    });
    window.addEventListener('dragleave', (event) => {
      if (event.target === zone || event.target === document.documentElement) zone.classList.remove('over');
    });
    window.addEventListener('drop', (event) => {
      zone.classList.remove('over');
      const files = event.dataTransfer && event.dataTransfer.files;
      if (!files || !files.length) return;
      event.preventDefault();
      importFiles(files);
    });
    $('#impCancel').addEventListener('click', () => { if (currentAbort) currentAbort.abort(); });
    document.addEventListener('flipbook-menu', () => { refreshStorageLabels(); });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && currentAbort && !$('#importer').classList.contains('hidden')) {
        currentAbort.abort();
        return;
      }
      if (document.body.classList.contains('reading')) return;
      const tag = event.target && event.target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if ((event.key === 'n' || event.key === 'N') && window.Fairy && !event.metaKey && !event.ctrlKey && !event.altKey) {
        if (!Fairy.supported) toast('A custom cursor needs a mouse or trackpad');
        else {
          Fairy.cycle();
          toast(Fairy.cursor === 'off' ? 'Normal cursor (N to change)' : Fairy.label + ' cursor (N to change)');
        }
      }
    });
  }

  async function boot() {
    wireShell();
    registerSW();
    rememberPersist();
    try {
      await BookDB.open();
    } catch (err) {
      console.error(err);
      toast('This browser blocked local storage, so books can’t be saved here.');
      return;
    }
    // Cleanup holds the page store. On Safari that scan of a saved book is slow,
    // so running it at startup made the site sit there and the next import wait
    // on "Rendering pages". The shelf and the open book come first.
    const params = new URLSearchParams((location.hash || '').replace(/^#/, ''));
    const id = params.get('b');
    let explicit = null;
    if (params.has('p')) {
      const page = parseInt(params.get('p'), 10);
      if (!Number.isNaN(page)) explicit = page - 1;
    }
    if (id) {
      const book = await BookDB.getBook(id);
      if (book) {
        await openBook(id, explicit);
        scheduleVacuum();
        return;
      }
    }
    await refreshLibrary();
    scheduleVacuum();
  }

  function scheduleVacuum() {
    setTimeout(() => {
      if (currentAbort) return;
      BookDB.vacuum().catch((err) => console.error(err));
    }, 120000);
  }

  window.FlipbookApp = { openBook, showLibrary, importFiles, refreshLibrary };
  boot();
})();
