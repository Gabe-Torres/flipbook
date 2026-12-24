/**
 * Headless checks: import, search, bookmarks across reload, offline reload, mobile layout.
 * Uses the system Chrome. Serves docs/ itself so paths match GitHub Pages.
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const docs = path.join(root, 'docs');
const shots = process.env.SHOTS || '/opt/cursor/artifacts';
fs.mkdirSync(shots, { recursive: true });

const samples = spawnSync('python3', [path.join(root, 'tools', 'make_samples.py')], { encoding: 'utf8' });
if (samples.status !== 0) {
  console.error(samples.stdout, samples.stderr);
  process.exit(1);
}
const [textPdf, imagePdf] = samples.stdout.trim().split('\n').filter(Boolean);

const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.gz': 'application/gzip',
  '.wasm': 'application/wasm',
  '.bcmap': 'application/octet-stream',
  '.pfb': 'application/octet-stream',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8'
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/') rel = '/index.html';
  const file = path.normalize(path.join(docs, rel));
  if (!file.startsWith(docs)) {
    res.writeHead(403); res.end('no'); return;
  }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); res.end('missing ' + rel); return; }
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, { 'content-type': types[ext] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(data);
  });
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const origin = `http://127.0.0.1:${port}/`;
console.log('serving', origin);

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage']
});
const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'allow' });
const page = await context.newPage();
page.on('pageerror', (err) => console.log('PAGEERROR', err.message));
page.on('console', (msg) => {
  if (msg.type() === 'error') console.log('CONSOLE', msg.text());
});
page.on('requestfailed', (req) => console.log('REQUESTFAIL', req.url(), req.failure() && req.failure().errorText));

const fail = async (message) => {
  const dest = path.join(shots, 'failure.png');
  try { await page.screenshot({ path: dest, fullPage: true }); } catch (e) {}
  console.error('FAIL', message);
  console.error('screenshot', dest);
  await browser.close();
  server.close();
  process.exit(1);
};

const shot = async (name) => {
  const dest = path.join(shots, name);
  await page.screenshot({ path: dest });
  console.log('shot', dest);
};

try {
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#dropzone');
  await page.waitForFunction(() => window.__storagePersistResult, null, { timeout: 10000 });
  const persist = await page.evaluate(() => window.__storagePersistResult);
  console.log('persist', persist);
  if (!persist || persist === 'error' || persist === 'unsupported') await fail('persist() was not called: ' + persist);
  await shot('library_empty.png');
  const progressHidden = await page.evaluate(() => document.querySelector('#progress').classList.contains('hidden'));
  if (!progressHidden) await fail('progress bar showed before a book was open');

  const dropped = await page.evaluate(async (b64) => {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const file = new File([bytes], 'harbor-notes.pdf', { type: 'application/pdf' });
    const dt = new DataTransfer();
    dt.items.add(file);
    const event = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt });
    const saw = !!(event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files.length);
    document.dispatchEvent(event);
    return { saw, files: event.dataTransfer ? event.dataTransfer.files.length : -1 };
  }, fs.readFileSync(textPdf).toString('base64'));
  console.log('drop event', dropped);
  if (!dropped.saw) await fail('synthetic drop did not carry the file');

  await page.waitForSelector('body.reading', { timeout: 60000 });
  await page.waitForFunction(() => window.__flipbook && window.__flipbook.pageCount === 6, null, { timeout: 20000 });
  await page.waitForFunction(() => {
    const img = document.querySelector('#book .page img');
    return img && img.naturalWidth > 0;
  }, null, { timeout: 20000 });
  const mode = await page.evaluate(() => window.__flipbook.mode);
  console.log('mode', mode);
  if (mode !== 'landscape') await fail('expected a two-page spread on desktop, got ' + mode);
  await page.evaluate(() => window.__flipbook.go(1, false));
  await page.waitForFunction(() => window.__flipbook.current === 1);
  await page.waitForTimeout(400);
  await shot('reader_spread.png');

  await page.hover('#btnSidebar');
  await page.waitForFunction(() => {
    const toast = document.querySelector('#toast');
    const msg = document.querySelector('#toast .msg');
    return toast && !toast.classList.contains('hidden') && msg && msg.textContent === 'Press T';
  }, null, { timeout: 4000 });
  await page.mouse.move(8, 8);
  await page.waitForFunction(() => document.querySelector('#toast').classList.contains('hidden'), null, { timeout: 4000 });
  await page.evaluate(() => window.FlipbookToast('Pages turn instantly'));
  await page.hover('#btnNext');
  await page.waitForTimeout(700);
  const keptToast = await page.locator('#toast .msg').innerText();
  if (keptToast !== 'Pages turn instantly') await fail('shortcut note replaced a status message: ' + keptToast);
  await page.mouse.move(8, 8);
  await page.evaluate(() => document.querySelector('#toast').classList.add('hidden'));

  await page.click('[data-open="menu"]');
  await page.hover('#animSeg');
  await page.waitForFunction(() => {
    const msg = document.querySelector('#toast .msg');
    return msg && msg.textContent === 'Press A';
  }, null, { timeout: 4000 });
  await page.click('#animSeg [data-anim="off"]');
  const jumped = await page.evaluate(() => {
    const from = window.__flipbook.current;
    window.__flipbook.next();
    return { from, to: window.__flipbook.current, saved: localStorage.getItem('flipbook.animate') };
  });
  if (!(jumped.to > jumped.from)) await fail('turning animation off did not jump to the next page');
  if (jumped.saved !== '0') await fail('instant page turns were not saved');
  const paperStartsOff = await page.locator('#paperSound').isChecked();
  if (paperStartsOff) await fail('paper sound should start off');
  await page.click('#paperSound');
  const paperOn = await page.evaluate(() => {
    const before = window.Fairy.soundsStarted;
    const from = window.__flipbook.current;
    window.__flipbook.next();
    return {
      saved: localStorage.getItem('flipbook.paper'),
      heard: window.Fairy.soundsStarted > before && window.Fairy.lastSound === 'paper',
      moved: window.__flipbook.current > from
    };
  });
  if (paperOn.saved !== '1' || !paperOn.heard || !paperOn.moved) await fail('paper sound did not play on a page turn: ' + JSON.stringify(paperOn));
  const jumpQuiet = await page.evaluate(() => {
    const before = window.Fairy.soundsStarted;
    window.__flipbook.go(0, false);
    return window.__flipbook.current === 0 && window.Fairy.soundsStarted === before;
  });
  if (!jumpQuiet) await fail('a long jump played the paper sound');
  await page.click('#paperSound');
  const paperOff = await page.evaluate(() => {
    const before = window.Fairy.soundsStarted;
    window.__flipbook.next();
    return {
      saved: localStorage.getItem('flipbook.paper'),
      silent: window.Fairy.soundsStarted === before,
      moved: window.__flipbook.current > 0
    };
  });
  if (paperOff.saved === '1' || !paperOff.silent || !paperOff.moved) await fail('paper sound stayed on: ' + JSON.stringify(paperOff));
  const dimStartsOff = await page.locator('#pageDim').isChecked();
  if (dimStartsOff) await fail('page dim should start off');
  await page.click('#pageDim');
  const dimOn = await page.evaluate(() => ({
    saved: localStorage.getItem('flipbook.dim'),
    attr: document.documentElement.getAttribute('data-page'),
    book: getComputedStyle(document.querySelector('#book')).filter,
    frame: getComputedStyle(document.querySelector('#zFrame')).filter,
    library: getComputedStyle(document.querySelector('#library')).filter,
    toast: document.querySelector('#toast .msg') && document.querySelector('#toast .msg').textContent
  }));
  if (dimOn.saved !== '1' || dimOn.attr !== 'dim' || !/sepia/.test(dimOn.book) || !/sepia/.test(dimOn.frame) || dimOn.library !== 'none') {
    await fail('page dim did not warm the sheet: ' + JSON.stringify(dimOn));
  }
  if (dimOn.toast !== 'Page dimmed') await fail('page dim toast: ' + dimOn.toast);
  await page.click('#pageDim');
  const dimOff = await page.evaluate(() => ({
    saved: localStorage.getItem('flipbook.dim'),
    attr: document.documentElement.getAttribute('data-page'),
    book: getComputedStyle(document.querySelector('#book')).filter,
    toast: document.querySelector('#toast .msg') && document.querySelector('#toast .msg').textContent
  }));
  if (dimOff.saved === '1' || dimOff.attr || dimOff.book !== 'none' || dimOff.toast !== 'Page at full brightness') {
    await fail('page dim stayed on: ' + JSON.stringify(dimOff));
  }
  const foldStartsOn = await page.locator('#foldShadow').isChecked();
  if (!foldStartsOn) await fail('fold shadow should start on');
  await page.evaluate(() => window.__flipbook.go(1, false));
  await page.waitForFunction(() => {
    const book = document.querySelector('#book');
    return window.__flipbook.current === 1 && book && book.classList.contains('spread')
      && book.querySelector('.page.--left') && book.querySelector('.page.--right');
  });
  const foldSpread = await page.evaluate(() => {
    const shade = (el) => {
      if (!el) return 'missing';
      const after = getComputedStyle(el, '::after');
      return after.content === 'none' ? 'none' : after.backgroundImage;
    };
    return {
      spread: document.querySelector('#book').classList.contains('spread'),
      attr: document.documentElement.getAttribute('data-fold'),
      left: shade(document.querySelector('#book .page.--left')),
      right: shade(document.querySelector('#book .page.--right'))
    };
  });
  if (!foldSpread.spread || foldSpread.attr !== 'on' || !/linear-gradient/.test(foldSpread.left) || !/linear-gradient/.test(foldSpread.right)) {
    await fail('fold shadow missing on a spread: ' + JSON.stringify(foldSpread));
  }
  await page.evaluate(() => window.__flipbook.go(0, false));
  await page.waitForFunction(() => window.__flipbook.current === 0 && !document.querySelector('#book').classList.contains('spread'));
  const foldCover = await page.evaluate(() => {
    const book = document.querySelector('#book');
    const pages = [...book.querySelectorAll('.page')].map((el) => getComputedStyle(el, '::after').content);
    return { spread: book.classList.contains('spread'), pages };
  });
  if (foldCover.spread || foldCover.pages.some((content) => content !== 'none')) {
    await fail('fold shadow showed on the cover: ' + JSON.stringify(foldCover));
  }
  await page.evaluate(() => window.__flipbook.go(1, false));
  await page.waitForFunction(() => window.__flipbook.current === 1 && document.querySelector('#book').classList.contains('spread'));
  await page.click('#foldShadow');
  const foldOff = await page.evaluate(() => ({
    saved: localStorage.getItem('flipbook.fold'),
    attr: document.documentElement.getAttribute('data-fold'),
    left: getComputedStyle(document.querySelector('#book .page.--left'), '::after').content,
    toast: document.querySelector('#toast .msg') && document.querySelector('#toast .msg').textContent
  }));
  if (foldOff.saved !== '0' || foldOff.attr || foldOff.left !== 'none' || foldOff.toast !== 'Fold shadow off') {
    await fail('fold shadow stayed on: ' + JSON.stringify(foldOff));
  }
  await page.click('#foldShadow');
  const foldBack = await page.evaluate(() => ({
    saved: localStorage.getItem('flipbook.fold'),
    attr: document.documentElement.getAttribute('data-fold'),
    left: getComputedStyle(document.querySelector('#book .page.--left'), '::after').backgroundImage,
    toast: document.querySelector('#toast .msg') && document.querySelector('#toast .msg').textContent
  }));
  if (foldBack.saved !== '1' || foldBack.attr !== 'on' || !/linear-gradient/.test(foldBack.left) || foldBack.toast !== 'Shadow in the fold') {
    await fail('fold shadow did not return: ' + JSON.stringify(foldBack));
  }
  await page.click('#animSeg [data-anim="on"]');
  await page.click('[data-close="menu"]');
  await page.evaluate(() => window.__flipbook.go(1, false));
  await page.waitForFunction(() => window.__flipbook.current === 1);

  const progressAt = await page.evaluate(() => {
    const bar = document.querySelector('#progress');
    const fill = document.querySelector('.progress-fill');
    return {
      hidden: bar.classList.contains('hidden'),
      now: bar.getAttribute('aria-valuenow'),
      max: bar.getAttribute('aria-valuemax'),
      width: fill.style.width
    };
  });
  if (progressAt.hidden || progressAt.now !== '2' || progressAt.max !== '6' || progressAt.width !== '20%') {
    await fail('progress bar did not match page 2 of 6: ' + JSON.stringify(progressAt));
  }
  await page.click('[data-open="contents"]');
  await page.fill('#chapterTitle', 'The lamp');
  await page.fill('#chapterPage', '4');
  await page.click('#chapterSave');
  await page.waitForFunction(() => {
    const tick = document.querySelector('.progress-tick');
    const title = document.querySelector('#bookTitle');
    const name = title && title.querySelector('.bookname');
    return tick && tick.dataset.title === 'The lamp' && tick.dataset.page === '3'
      && name && name.textContent === 'Harbor Notes' && !title.querySelector('.chapter')
      && document.querySelector('#pageInput').value === '2';
  }, null, { timeout: 10000 });
  const tickBox = await page.locator('.progress-tick').boundingBox();
  const progressBox = await page.locator('#progress').boundingBox();
  await page.mouse.move(tickBox.x + tickBox.width / 2, progressBox.y + progressBox.height / 2);
  await page.waitForFunction(() => {
    const tip = document.querySelector('#progressTip');
    return tip && !tip.classList.contains('hidden') && tip.textContent === 'The lamp · 4';
  }, null, { timeout: 4000 });
  await page.click('#chapterList .done-toggle');
  await page.waitForFunction(async () => {
    const id = new URLSearchParams(location.hash.slice(1)).get('b');
    const book = await BookDB.getBook(id);
    const row = document.querySelector('#chapterList .chapter-row');
    const tick = document.querySelector('.progress-tick');
    const box = document.querySelector('#chapterList .done-toggle');
    return book && Array.isArray(book.doneChapters) && book.doneChapters.length === 1
      && row && row.classList.contains('done')
      && tick && tick.classList.contains('done')
      && box && box.getAttribute('aria-pressed') === 'true'
      && window.__flipbook.current === 1;
  }, null, { timeout: 10000 });
  await page.keyboard.press('d');
  await page.waitForFunction(() => {
    const msg = document.querySelector('#toast .msg');
    const row = document.querySelector('#chapterList .chapter-row');
    return window.__flipbook.current === 1
      && msg && msg.textContent === 'No chapter has started on this page.'
      && row && row.classList.contains('done');
  });
  await page.keyboard.press('j');
  await page.waitForFunction(() => {
    const msg = document.querySelector('#toast .msg');
    return window.__flipbook.current === 1 && msg && msg.textContent === 'Every chapter is checked off.';
  });
  await page.click('#chapterList .done-toggle');
  await page.waitForFunction(() => {
    const row = document.querySelector('#chapterList .chapter-row');
    return row && !row.classList.contains('done');
  });
  await page.click('#btnNextChapter');
  await page.waitForFunction(() => {
    const msg = document.querySelector('#toast .msg');
    const back = document.querySelector('#btnBack');
    return window.__flipbook.current === 3
      && msg && msg.textContent === 'Next: The lamp'
      && back && !back.classList.contains('hidden') && back.textContent === 'Back to 2';
  });
  await page.keyboard.press('d');
  await page.waitForFunction(async () => {
    const id = new URLSearchParams(location.hash.slice(1)).get('b');
    const book = await BookDB.getBook(id);
    const tick = document.querySelector('.progress-tick');
    const msg = document.querySelector('#toast .msg');
    return book && Array.isArray(book.doneChapters) && book.doneChapters.length === 1
      && tick && tick.classList.contains('done')
      && msg && msg.textContent === 'The lamp is finished.'
      && window.__flipbook.current === 3;
  }, null, { timeout: 10000 });
  await page.keyboard.press('d');
  await page.waitForFunction(async () => {
    const id = new URLSearchParams(location.hash.slice(1)).get('b');
    const book = await BookDB.getBook(id);
    const tick = document.querySelector('.progress-tick');
    const msg = document.querySelector('#toast .msg');
    return book && Array.isArray(book.doneChapters) && book.doneChapters.length === 0
      && tick && !tick.classList.contains('done')
      && msg && msg.textContent === 'The lamp is open again.'
      && window.__flipbook.current === 3;
  }, null, { timeout: 10000 });
  await page.keyboard.press('j');
  await page.waitForFunction(() => {
    const msg = document.querySelector('#toast .msg');
    return window.__flipbook.current === 3 && msg && msg.textContent === 'The unfinished chapters are behind this page.';
  });
  await page.keyboard.press('Backspace');
  await page.waitForFunction(() => window.__flipbook.current === 1 && document.querySelector('#btnBack').classList.contains('hidden'));
  await page.click('#chapterList .done-toggle');
  await page.waitForFunction(async () => {
    const id = new URLSearchParams(location.hash.slice(1)).get('b');
    const book = await BookDB.getBook(id);
    const row = document.querySelector('#chapterList .chapter-row');
    return book && Array.isArray(book.doneChapters) && book.doneChapters.length === 1
      && row && row.classList.contains('done')
      && window.__flipbook.current === 1;
  }, null, { timeout: 10000 });
  await page.evaluate(async () => {
    const id = new URLSearchParams(location.hash.slice(1)).get('b');
    await BookDB.putOutline(id, [
      { title: 'Part', page: null, items: [
        { title: 'Forest', page: 1, items: [{ title: 'Temple', page: 2, items: [] }] }
      ]}
    ]);
  });
  await page.click('[data-close="contents"]');
  const track = await page.locator('#progressTrack').boundingBox();
  await page.mouse.click(track.x + track.width - 1, track.y + track.height / 2);
  await page.waitForFunction(() => {
    const chapter = document.querySelector('#bookTitle .chapter');
    const phone = document.querySelector('#bookTitlePhone .chapter');
    const left = document.querySelector('#bookTitle .remain');
    return window.__flipbook.current === 5
      && chapter && chapter.textContent === 'The lamp'
      && phone && phone.textContent === 'The lamp'
      && left && left.textContent === '1 page left'
      && document.querySelector('#bookTitlePhone .remain').textContent === '1 page left'
      && document.title === 'The lamp — Harbor Notes'
      && document.querySelector('#pageInput').value === '6';
  });
  await page.keyboard.press('s');
  await page.waitForFunction(() => {
    const msg = document.querySelector('#toast .msg');
    const back = document.querySelector('#btnBack');
    return window.__flipbook.current === 3
      && msg && msg.textContent === 'Start: The lamp'
      && back && !back.classList.contains('hidden') && back.textContent === 'Back to 6';
  });
  await page.keyboard.press('s');
  await page.waitForFunction(() => {
    const msg = document.querySelector('#toast .msg');
    const back = document.querySelector('#btnBack');
    return window.__flipbook.current === 3
      && msg && msg.textContent === 'This is the start of The lamp.'
      && back && !back.classList.contains('hidden') && back.textContent === 'Back to 6';
  });
  await page.keyboard.press('Backspace');
  await page.waitForFunction(() => window.__flipbook.current === 5 && document.querySelector('#btnBack').classList.contains('hidden'));
  await page.evaluate(() => window.__flipbook.go(1, false));
  await page.waitForFunction(() => window.__flipbook.current === 1 && !document.querySelector('#bookTitle .chapter') && !document.querySelector('#bookTitle .remain') && document.title === 'Harbor Notes — Flipbook');
  await page.keyboard.press('s');
  await page.waitForFunction(() => {
    const msg = document.querySelector('#toast .msg');
    return window.__flipbook.current === 1 && msg && msg.textContent === 'No chapter has started on this page.';
  });
  await page.click('[data-open="contents"]');
  await page.click('#chapterList .jump');
  await page.waitForFunction(() => {
    const back = document.querySelector('#btnBack');
    return window.__flipbook.current === 3 && back && !back.classList.contains('hidden') && back.textContent === 'Back to 2';
  });
  await page.fill('#searchInput', 'marigold');
  await page.waitForSelector('.result', { timeout: 10000 });
  await page.locator('.result', { hasText: 'Page 6' }).click();
  await page.waitForFunction(() => {
    const back = document.querySelector('#btnBack');
    return window.__flipbook.current === 5 && back && !back.classList.contains('hidden') && back.textContent === 'Back to 4';
  });
  await page.locator('#searchInput').evaluate((el) => el.blur());
  await page.waitForFunction(() => document.activeElement !== document.querySelector('#searchInput'));
  await page.keyboard.press('Backspace');
  await page.waitForFunction(() => {
    const msg = document.querySelector('#toast .msg');
    const back = document.querySelector('#btnBack');
    return window.__flipbook.current === 3
      && back && !back.classList.contains('hidden') && back.textContent === 'Back to 2'
      && msg && msg.textContent === 'Back to page 4';
  });
  await page.keyboard.press('Backspace');
  await page.waitForFunction(() => {
    const msg = document.querySelector('#toast .msg');
    return window.__flipbook.current === 1
      && document.querySelector('#btnBack').classList.contains('hidden')
      && msg && msg.textContent === 'Back to page 2';
  });
  await page.keyboard.press('Backspace');
  await page.waitForFunction(() => window.__flipbook.current === 1);
  await page.click('[data-close="contents"]');

  await page.fill('#searchInput', 'marigold');
  await page.waitForSelector('.result', { timeout: 10000 });
  const searchText = await page.locator('#searchResults').innerText();
  console.log('search', searchText.replace(/\s+/g, ' ').slice(0, 240));
  if (!/marigold/i.test(searchText)) await fail('search did not find marigold');
  if (!/Page 2/.test(searchText)) await fail('search snippet missed page 2');
  await page.waitForFunction(() => document.querySelectorAll('#book .search-glow').length >= 2, null, { timeout: 10000 });
  const glows = await page.evaluate(() => [...document.querySelectorAll('#book .search-glow')].map((node) => {
    const page = node.closest('.page');
    return {
      page: page ? +page.dataset.i : -1,
      x: parseFloat(node.style.left),
      y: parseFloat(node.style.top),
      w: parseFloat(node.style.width),
      h: parseFloat(node.style.height)
    };
  }));
  console.log('search glows', JSON.stringify(glows));
  const onPage = glows.find((glow) => glow.page === 1);
  if (!onPage) await fail('marigold did not glow on page 2');
  if (!(onPage.y > 5 && onPage.y < 45 && onPage.w > 2 && onPage.w < 40)) {
    await fail('marigold glow is not on the word: ' + JSON.stringify(onPage));
  }
  await page.press('#searchInput', 'Enter');
  await page.waitForFunction(() => {
    const glows = [...document.querySelectorAll('#book .page[data-i="1"] .search-glow')];
    return glows.length === 2 && glows[0].classList.contains('current') && !glows[1].classList.contains('current') && window.__flipbook.current === 1;
  });
  await page.press('#searchInput', 'Enter');
  await page.waitForFunction(() => {
    const glows = [...document.querySelectorAll('#book .page[data-i="1"] .search-glow')];
    return glows[1] && glows[1].classList.contains('current') && !glows[0].classList.contains('current') && window.__flipbook.current === 1;
  });
  await page.press('#searchInput', 'Enter');
  await page.waitForFunction(() => {
    const glow = document.querySelector('#book .search-glow.current');
    const back = document.querySelector('#btnBack');
    return glow && +glow.closest('.page').dataset.i === 5 && window.__flipbook.current === 5
      && back && !back.classList.contains('hidden') && back.textContent === 'Back to 2';
  });
  await page.locator('#searchInput').evaluate((el) => el.blur());
  await page.waitForFunction(() => document.activeElement !== document.querySelector('#searchInput'));
  await page.keyboard.press('Backspace');
  await page.waitForFunction(() => window.__flipbook.current === 1 && document.querySelector('#btnBack').classList.contains('hidden'));
  await shot('search_results.png');
  await page.locator('.result').first().click();
  await page.waitForFunction(() => window.__flipbook.current === 1);

  await page.fill('#pageInput', '4');
  await page.press('#pageInput', 'Enter');
  await page.waitForFunction(() => window.__flipbook.current === 3);
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  await page.keyboard.press('b');
  await page.waitForSelector('#dialog:not(.hidden)');
  await page.fill('#dlgLabel', 'Copper bell');
  await page.click('#dlgForm button[type="submit"]');
  await page.waitForFunction(async () => {
    const id = new URLSearchParams(location.hash.slice(1)).get('b');
    const book = await BookDB.getBook(id);
    return book && book.lastPage === 3 && (book.bookmarks || []).some((mark) => mark.label === 'Copper bell');
  }, null, { timeout: 10000 });
  await page.click('[data-open="bookmarks"]');
  await page.waitForSelector('.bmitem');
  const marks = await page.locator('#bmList').innerText();
  if (!marks.includes('Copper bell')) await fail('bookmark label missing before reload');
  await page.evaluate(() => window.__flipbook.go(1, false));
  await page.click('.bmitem .t');
  await page.waitForFunction(() => {
    const back = document.querySelector('#btnBack');
    return window.__flipbook.current === 3 && back && !back.classList.contains('hidden') && back.textContent === 'Back to 2';
  });
  await page.click('#btnBack');
  await page.waitForFunction(() => window.__flipbook.current === 1 && document.querySelector('#btnBack').classList.contains('hidden'));
  await page.evaluate(() => window.__flipbook.go(3, false));
  await page.waitForFunction(() => window.__flipbook.current === 3);
  await shot('bookmarks.png');
  await page.click('[data-open="menu"]');
  await page.click('#btnTurnPage');
  await page.waitForFunction(async () => {
    const el = document.querySelector('#book .page[data-i="3"]');
    const img = el && el.querySelector('img');
    const thumb = document.querySelector('#thumbs .thumb[data-i="3"]');
    const other = document.querySelector('#book .page[data-i="1"]');
    const id = new URLSearchParams(location.hash.slice(1)).get('b');
    const book = await BookDB.getBook(id);
    const msg = document.querySelector('#toast .msg');
    return el && el.dataset.turn === '1'
      && img && getComputedStyle(img).transform !== 'none'
      && thumb && thumb.dataset.turn === '1'
      && other && !other.dataset.turn
      && book && book.turns && book.turns[3] === 1
      && msg && msg.textContent === 'Page 4 turned right.';
  }, null, { timeout: 10000 });
  await page.click('[data-close="menu"]');
  await page.keyboard.press('k');
  await page.waitForFunction(() => {
    const msg = document.querySelector('#toast .msg');
    return window.__flipbook.current === 3 && msg && msg.textContent === 'This book has no notes.';
  });
  const noteIds = await page.evaluate(async () => {
    const id = new URLSearchParams(location.hash.slice(1)).get('b');
    const area = await BookDB.putAnnotation({ bookId: id, page: 1, kind: 'area', x: 0.1, y: 0.2, w: 0.3, h: 0.08, text: '' });
    const here = await BookDB.putAnnotation({ bookId: id, page: 3, kind: 'note', x: 0.2, y: 0.4, text: 'Bring the compass' });
    const later = await BookDB.putAnnotation({ bookId: id, page: 5, kind: 'note', x: 0.3, y: 0.2, text: 'Last lamp' });
    return [area.id, here.id, later.id];
  });

  await page.evaluate(async () => {
    const blob = new Blob([new Uint8Array([255, 216, 255, 217])], { type: 'image/jpeg' });
    await BookDB.putPage({ bookId: 'orphan-left-behind', index: 0, image: blob, thumb: blob });
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('body.reading', { timeout: 20000 });
  await page.waitForFunction(() => {
    const msg = document.querySelector('#toast .msg');
    return msg && /Resumed at page 4/.test(msg.textContent || '');
  }, null, { timeout: 10000 });
  await page.waitForFunction(() => window.__flipbook && window.__flipbook.current === 3);
  await page.waitForFunction(() => {
    const el = document.querySelector('#book .page[data-i="3"]');
    return el && el.dataset.turn === '1';
  });
  await page.keyboard.press('r');
  await page.waitForFunction(async () => {
    const el = document.querySelector('#book .page[data-i="3"]');
    const id = new URLSearchParams(location.hash.slice(1)).get('b');
    const book = await BookDB.getBook(id);
    const msg = document.querySelector('#toast .msg');
    return el && el.dataset.turn === '2' && book && book.turns && book.turns[3] === 2
      && msg && msg.textContent === 'Page 4 upside down.';
  }, null, { timeout: 10000 });
  await page.keyboard.press('r');
  await page.waitForFunction(() => {
    const el = document.querySelector('#book .page[data-i="3"]');
    const msg = document.querySelector('#toast .msg');
    return el && el.dataset.turn === '3' && msg && msg.textContent === 'Page 4 turned left.';
  });
  await page.keyboard.press('r');
  await page.waitForFunction(async () => {
    const el = document.querySelector('#book .page[data-i="3"]');
    const id = new URLSearchParams(location.hash.slice(1)).get('b');
    const book = await BookDB.getBook(id);
    const msg = document.querySelector('#toast .msg');
    return el && !el.dataset.turn && book && !(book.turns && book.turns[3])
      && msg && msg.textContent === 'Page 4 upright.';
  }, null, { timeout: 10000 });
  await page.click('[data-open="menu"]');
  const rightReady = await page.locator('#btnTurnRight').isEnabled();
  if (!rightReady) await fail('right-hand turn was disabled on a spread');
  await page.click('#btnTurnRight');
  await page.waitForFunction(async () => {
    const right = document.querySelector('#book .page[data-i="4"]');
    const img = right && right.querySelector('img');
    const left = document.querySelector('#book .page[data-i="3"]');
    const thumb = document.querySelector('#thumbs .thumb[data-i="4"]');
    const id = new URLSearchParams(location.hash.slice(1)).get('b');
    const book = await BookDB.getBook(id);
    const msg = document.querySelector('#toast .msg');
    return right && right.dataset.turn === '1'
      && img && getComputedStyle(img).transform !== 'none'
      && left && !left.dataset.turn
      && thumb && thumb.dataset.turn === '1'
      && book && book.turns && book.turns[4] === 1 && !book.turns[3]
      && msg && msg.textContent === 'Page 5 turned right.';
  }, null, { timeout: 10000 });
  await page.click('[data-close="menu"]');
  await page.keyboard.press('e');
  await page.waitForFunction(() => {
    const el = document.querySelector('#book .page[data-i="4"]');
    const msg = document.querySelector('#toast .msg');
    return el && el.dataset.turn === '2' && msg && msg.textContent === 'Page 5 upside down.';
  });
  await page.keyboard.press('e');
  await page.waitForFunction(() => {
    const el = document.querySelector('#book .page[data-i="4"]');
    const msg = document.querySelector('#toast .msg');
    return el && el.dataset.turn === '3' && msg && msg.textContent === 'Page 5 turned left.';
  });
  await page.keyboard.press('e');
  await page.waitForFunction(async () => {
    const el = document.querySelector('#book .page[data-i="4"]');
    const id = new URLSearchParams(location.hash.slice(1)).get('b');
    const book = await BookDB.getBook(id);
    const msg = document.querySelector('#toast .msg');
    return el && !el.dataset.turn && book && !(book.turns && book.turns[4])
      && msg && msg.textContent === 'Page 5 upright.';
  }, null, { timeout: 10000 });
  await page.evaluate(() => window.__flipbook.go(0, false));
  await page.waitForFunction(() => {
    const btn = document.querySelector('#btnTurnRight');
    return window.__flipbook.current === 0 && btn && btn.disabled;
  });
  await page.keyboard.press('e');
  await page.waitForFunction(() => {
    const el = document.querySelector('#book .page[data-i="0"]');
    const msg = document.querySelector('#toast .msg');
    return window.__flipbook.current === 0 && el && !el.dataset.turn
      && msg && msg.textContent === 'This page is by itself.';
  });
  await page.evaluate(() => window.__flipbook.go(3, false));
  await page.waitForFunction(() => window.__flipbook.current === 3);
  await page.keyboard.press('z');
  await page.waitForSelector('#zoom:not(.hidden)');
  await page.keyboard.press('e');
  await page.waitForFunction(async () => {
    const right = document.querySelector('#book .page[data-i="4"]');
    const frame = document.querySelector('#zFrame');
    const id = new URLSearchParams(location.hash.slice(1)).get('b');
    const book = await BookDB.getBook(id);
    const msg = document.querySelector('#toast .msg');
    return right && right.dataset.turn === '1'
      && frame && !frame.dataset.turn
      && book && book.turns && book.turns[4] === 1
      && msg && msg.textContent === 'Page 5 turned right.';
  }, null, { timeout: 10000 });
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector('#zoom').classList.contains('hidden'));
  await page.keyboard.press('e');
  await page.keyboard.press('e');
  await page.keyboard.press('e');
  await page.waitForFunction(async () => {
    const el = document.querySelector('#book .page[data-i="4"]');
    const id = new URLSearchParams(location.hash.slice(1)).get('b');
    const book = await BookDB.getBook(id);
    return window.__flipbook.current === 3 && el && !el.dataset.turn && book && !(book.turns && book.turns[4]);
  }, null, { timeout: 10000 });
  await page.keyboard.press('k');
  await page.waitForFunction(() => {
    const msg = document.querySelector('#toast .msg');
    const back = document.querySelector('#btnBack');
    const mark = document.querySelector('#book .mark-note.current');
    return window.__flipbook.current === 3
      && msg && msg.textContent === 'Next: Bring the compass'
      && back && back.classList.contains('hidden')
      && mark && mark.getAttribute('aria-label') === 'Note: Bring the compass';
  });
  await page.keyboard.press('k');
  await page.waitForFunction(() => {
    const msg = document.querySelector('#toast .msg');
    const back = document.querySelector('#btnBack');
    const mark = document.querySelector('#book .mark-note.current');
    return window.__flipbook.current === 5
      && msg && msg.textContent === 'Next: Last lamp'
      && back && !back.classList.contains('hidden') && back.textContent === 'Back to 4'
      && mark && mark.getAttribute('aria-label') === 'Note: Last lamp';
  });
  await page.keyboard.press('k');
  await page.waitForFunction(() => {
    const msg = document.querySelector('#toast .msg');
    const back = document.querySelector('#btnBack');
    return window.__flipbook.current === 5
      && msg && msg.textContent === 'No notes after this one.'
      && back && back.textContent === 'Back to 4';
  });
  await page.keyboard.press('Backspace');
  await page.waitForFunction(() => window.__flipbook.current === 3 && document.querySelector('#btnBack').classList.contains('hidden'));
  await page.click('[data-open="notes"]');
  await page.fill('#noteFind', 'zzzz');
  await page.press('#noteFind', 'Enter');
  await page.waitForFunction(() => {
    const msg = document.querySelector('#toast .msg');
    const box = document.querySelector('#noteList');
    return window.__flipbook.current === 3
      && msg && msg.textContent === 'No notes contain that.'
      && box && box.textContent.includes('No notes contain that.');
  });
  await page.fill('#noteFind', 'last lamp');
  await page.waitForFunction(() => {
    const rows = [...document.querySelectorAll('#noteList .note-row')];
    return rows.length === 1 && rows[0].innerText.includes('Last lamp');
  });
  await page.press('#noteFind', 'Enter');
  await page.waitForFunction(() => {
    const msg = document.querySelector('#toast .msg');
    const back = document.querySelector('#btnBack');
    return window.__flipbook.current === 5
      && msg && msg.textContent === 'Note: Last lamp'
      && back && !back.classList.contains('hidden') && back.textContent === 'Back to 4';
  });
  await page.fill('#noteFind', '');
  await page.locator('#noteFind').evaluate((el) => el.blur());
  await page.waitForFunction(() => document.activeElement !== document.querySelector('#noteFind'));
  await page.keyboard.press('Backspace');
  await page.waitForFunction(() => window.__flipbook.current === 3 && document.querySelector('#btnBack').classList.contains('hidden'));
  await page.click('[data-close="notes"]');
  await page.evaluate(async (ids) => {
    for (const id of ids) await BookDB.deleteAnnotation(id);
  }, noteIds);
  const marksAfter = await page.evaluate(() => window.__flipbook.bookmarks.map((mark) => mark.label));
  console.log('bookmarks after reload', marksAfter);
  if (!marksAfter.includes('Copper bell')) await fail('bookmark did not survive reload');
  await page.click('[data-open="contents"]');
  await page.waitForFunction(() => {
    const row = document.querySelector('#chapterList .chapter-row.done');
    const box = document.querySelector('#chapterList .done-toggle');
    const tick = document.querySelector('.progress-tick.done');
    const heading = document.querySelector('#outlineList .toc-heading');
    const toggles = document.querySelectorAll('#outlineList .done-toggle');
    const chapter = document.querySelector('#bookTitle .chapter');
    return row && box && box.getAttribute('aria-pressed') === 'true' && tick
      && heading && heading.textContent === 'Part'
      && toggles.length === 2 && [...toggles].every((btn) => btn.getAttribute('aria-pressed') === 'false')
      && chapter && chapter.textContent === 'The lamp';
  }, null, { timeout: 10000 });
  await page.click('#outlineList .done-toggle');
  await page.waitForFunction(async () => {
    const id = new URLSearchParams(location.hash.slice(1)).get('b');
    const book = await BookDB.getBook(id);
    const keys = book && book.doneChapters || [];
    const forestRow = document.querySelector('#outlineList .toc-row');
    const forestTick = [...document.querySelectorAll('.progress-tick')].find((tick) => tick.dataset.title === 'Forest');
    return keys.length === 2 && keys.indexOf('o:1:Forest') !== -1
      && forestRow && forestRow.classList.contains('done')
      && forestTick && forestTick.classList.contains('done') && forestTick.dataset.page === '1'
      && window.__flipbook.current === 3;
  }, null, { timeout: 10000 });
  await page.click('#outlineList .done-toggle');
  await page.click('#chapterList .done-toggle');
  await page.waitForFunction(async () => {
    const id = new URLSearchParams(location.hash.slice(1)).get('b');
    const book = await BookDB.getBook(id);
    return book && (!book.doneChapters || book.doneChapters.length === 0)
      && !document.querySelector('#chapterList .chapter-row.done')
      && !document.querySelector('#outlineList .toc-row.done');
  }, null, { timeout: 10000 });
  await page.click('#chapterList .mini.danger');
  await page.waitForFunction(() => !document.querySelector('.progress-tick[data-title="The lamp"]')
    && document.querySelector('#bookTitle .chapter')
    && document.querySelector('#bookTitle .chapter').textContent === 'Temple');
  await page.click('[data-close="contents"]');
  await page.evaluate(() => window.__flipbook.go(1, false));
  await page.waitForFunction(() => window.__flipbook.current === 1
    && document.querySelector('#bookTitle .chapter')
    && document.querySelector('#bookTitle .chapter').textContent === 'Temple'
    && document.querySelector('#bookTitle .remain')
    && document.querySelector('#bookTitle .remain').textContent === '4 pages left');
  await page.evaluate(() => window.__flipbook.go(0, false));
  await page.waitForFunction(() => window.__flipbook.current === 0 && !document.querySelector('#bookTitle .chapter') && !document.querySelector('#bookTitle .remain'));
  await page.evaluate(() => window.__flipbook.go(3, false));
  await page.waitForFunction(() => window.__flipbook.current === 3
    && document.querySelector('#bookTitle .chapter')
    && document.querySelector('#bookTitle .chapter').textContent === 'Temple'
    && document.querySelector('#bookTitle .remain')
    && document.querySelector('#bookTitle .remain').textContent === '2 pages left'
    && document.title === 'Temple — Harbor Notes');
  await page.evaluate(() => BookDB.vacuum());
  await page.waitForFunction(async () => {
    const row = await BookDB.getPage('orphan-left-behind', 0);
    return !row;
  }, null, { timeout: 10000 });
  await page.evaluate(async () => {
    const id = new URLSearchParams(location.hash.slice(1)).get('b');
    const blob = new Blob([new Uint8Array([255, 216, 255, 217])], { type: 'image/jpeg' });
    await BookDB.putPage({ bookId: id, index: 99, image: blob, thumb: blob });
    await BookDB.putPage({ bookId: 'other-book', index: 0, image: blob, thumb: blob });
    await BookDB.deleteBook('other-book');
    const kept = await BookDB.getPage(id, 99);
    const gone = await BookDB.getPage('other-book', 0);
    if (!kept || !kept.image || gone) throw new Error('deleteBook removed the wrong pages');
  });
  await shot('resumed.png');

  await page.click('#btnLibrary');
  await page.waitForSelector('.bookcard h3');
  await page.click('.bookcard button:nth-of-type(2)');
  await page.fill('.nameedit', 'Port Notes');
  await page.press('.nameedit', 'Enter');
  await page.waitForFunction(() => document.querySelector('.bookcard h3') && document.querySelector('.bookcard h3').textContent === 'Port Notes');
  await shot('library_with_book.png');

  await page.setInputFiles('#fileInput', imagePdf);
  await page.waitForSelector('#ocrOffer:not(.hidden)', { timeout: 60000 });
  await shot('ocr_offer.png');
  await page.click('#ocrRun');
  await page.waitForSelector('body.reading', { timeout: 180000 });
  await page.waitForFunction(() => window.__flipbook && window.__flipbook.pageCount === 3, null, { timeout: 20000 });
  const ocrText = await page.evaluate(async () => {
    const id = new URLSearchParams(location.hash.slice(1)).get('b');
    return (await BookDB.getTexts(id)).join('\n');
  });
  console.log('ocr text', ocrText.replace(/\s+/g, ' ').slice(0, 400));
  if (!/cobalt|lantern/i.test(ocrText)) await fail('OCR did not read the scanned page');
  await page.fill('#searchInput', 'lantern');
  await page.waitForSelector('.result', { timeout: 10000 });
  const ocrSearch = await page.locator('#searchResults').innerText();
  if (!/lantern/i.test(ocrSearch)) await fail('search missed OCR text');
  await shot('ocr_search.png');

  await page.click('#btnLibrary');
  await page.waitForSelector('.bookcard');
  page.once('dialog', (dialog) => dialog.accept());
  const cards = page.locator('.bookcard');
  const count = await cards.count();
  let deleted = false;
  for (let i = 0; i < count; i++) {
    const title = await cards.nth(i).locator('h3').innerText();
    if (/lantern|cobalt|scan/i.test(title) || title === '' || /untitled/i.test(title) || title.toLowerCase().includes('lantern-scan') || title === 'lantern-scan') {
      await cards.nth(i).locator('button', { hasText: 'Delete' }).click();
      deleted = true;
      break;
    }
  }
  if (!deleted) {
    const titles = await page.locator('.bookcard h3').allInnerTexts();
    console.log('titles', titles);
    // The image PDF has an empty title, so the card uses the file name.
    const scan = page.locator('.bookcard', { hasText: 'lantern-scan' });
    if (await scan.count()) {
      page.once('dialog', (dialog) => dialog.accept());
      await scan.locator('button', { hasText: 'Delete' }).click();
      deleted = true;
    } else await fail('could not find the scanned book to delete: ' + titles.join(' | '));
  }
  await page.waitForFunction(() => document.querySelectorAll('.bookcard').length === 1);

  await page.waitForFunction(() => navigator.serviceWorker && navigator.serviceWorker.controller, null, { timeout: 90000 });
  console.log('service worker is controlling the page');
  await context.setOffline(true);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#dropzone', { timeout: 15000 });
  const offlineTitle = await page.locator('.bookcard h3').innerText();
  console.log('offline library', offlineTitle);
  if (offlineTitle !== 'Port Notes') await fail('offline library lost the book: ' + offlineTitle);
  await page.click('.bookcard');
  await page.waitForSelector('body.reading', { timeout: 15000 });
  await page.waitForFunction(() => window.__flipbook && window.__flipbook.pageCount === 6 && window.__flipbook.current === 3);
  await page.fill('#searchInput', 'compass');
  await page.waitForSelector('.result', { timeout: 10000 });
  await shot('offline_reload.png');

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => document.body.classList.contains('phone'));
  const bars = await page.evaluate(() => ({
    top: getComputedStyle(document.querySelector('.topbar')).display,
    bottom: getComputedStyle(document.querySelector('.bottombar')).display,
    phonebar: getComputedStyle(document.querySelector('.phonebar')).display,
    mode: window.__flipbook.mode
  }));
  console.log('mobile', bars);
  if (bars.top !== 'none' || bars.bottom === 'none' || bars.phonebar === 'none') await fail('mobile chrome is wrong ' + JSON.stringify(bars));
  if (bars.mode !== 'portrait') await fail('phone should be one page, got ' + bars.mode);
  const phoneChapter = await page.locator('#bookTitlePhone .chapter').innerText();
  if (phoneChapter !== 'Temple') await fail('phone title did not follow the chapter: ' + phoneChapter);
  const phoneLeft = await page.locator('#bookTitlePhone .remain').innerText();
  if (phoneLeft !== '3 pages left') await fail('phone did not count pages left in the chapter: ' + phoneLeft);
  await page.waitForTimeout(300);
  await shot('mobile_reader.png');

  await page.click('#btnLibraryPhone');
  await page.waitForSelector('#library .bookcard');
  await shot('mobile_library.png');

  await context.setOffline(false);
  const sourceId = await page.evaluate(async () => {
    const books = await BookDB.listBooks();
    const book = books.find((item) => item.title === 'Port Notes');
    if (!book) throw new Error('missing Port Notes');
    const saved = await BookDB.putChapter({ bookId: book.id, title: 'The quay', page: 2, created: 5 });
    await BookDB.putAnnotation({ bookId: book.id, page: 2, kind: 'note', x: 0.2, y: 0.3, text: 'Bring the compass' });
    await BookDB.putAnnotation({ bookId: book.id, page: 1, kind: 'area', x: 0.1, y: 0.1, w: 0.4, h: 0.08, text: '' });
    await BookDB.patchBook(book.id, { doneChapters: ['c:' + saved.id, 'o:2:Temple'] });
    return book.id;
  });
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('.bookcard', { hasText: 'Port Notes' }).locator('button', { hasText: /^Copy$/ }).click()
  ]);
  if (download.suggestedFilename() !== 'Port Notes.flipbook') await fail('copy file name was ' + download.suggestedFilename());
  const copyPath = path.join(shots, 'port-notes.flipbook');
  await download.saveAs(copyPath);
  const packed = fs.readFileSync(copyPath);
  if (packed.slice(0, 8).toString() !== 'FLIPBK01') await fail('copy file is missing its header');
  const stayed = await page.evaluate(async (id) => {
    const book = await BookDB.getBook(id);
    const notes = await BookDB.listAnnotations(id);
    return { title: book && book.title, notes: notes.length, cards: document.querySelectorAll('.bookcard').length };
  }, sourceId);
  if (stayed.title !== 'Port Notes' || stayed.notes !== 2 || stayed.cards !== 1) await fail('saving a copy changed the original book: ' + JSON.stringify(stayed));

  const context2 = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'allow' });
  const page2 = await context2.newPage();
  page2.on('pageerror', (err) => console.log('PAGEERROR', err.message));
  const failCopy = async (message) => {
    try { await page2.screenshot({ path: path.join(shots, 'failure-copy.png'), fullPage: true }); } catch (e) {}
    await fail(message);
  };
  await page2.goto(origin, { waitUntil: 'domcontentloaded' });
  await page2.waitForSelector('#fileInput');
  const badPath = path.join(shots, 'not-a-copy.flipbook');
  fs.writeFileSync(badPath, 'hello');
  await page2.setInputFiles('#fileInput', badPath);
  await page2.waitForFunction(() => {
    const msg = document.querySelector('#toast .msg');
    return msg && msg.textContent === 'That file is not a Flipbook copy.';
  });
  if (await page2.locator('.bookcard').count()) await failCopy('a file that is not a copy was saved as a book');
  await page2.setInputFiles('#fileInput', copyPath);
  await page2.waitForSelector('body.reading', { timeout: 60000 });
  await page2.waitForFunction(() => {
    const msg = document.querySelector('#toast .msg');
    return window.__flipbook && window.__flipbook.title === 'Port Notes'
      && window.__flipbook.current === 3
      && window.__flipbook.pageCount === 6
      && msg && msg.textContent === 'Resumed at page 4';
  }, null, { timeout: 20000 });
  await page2.click('[data-open="notes"]');
  await page2.waitForFunction(() => {
    const text = document.querySelector('#noteList') && document.querySelector('#noteList').innerText;
    return text && text.includes('Bring the compass') && text.includes('Highlight') && text.includes('Rectangle on the page');
  });
  await page2.click('[data-close="notes"]');
  await page2.click('[data-open="bookmarks"]');
  await page2.waitForFunction(() => {
    const text = document.querySelector('#bmList') && document.querySelector('#bmList').innerText;
    return text && text.includes('Copper bell');
  });
  await page2.click('[data-close="bookmarks"]');
  await page2.click('[data-open="contents"]');
  await page2.waitForFunction(() => {
    const row = document.querySelector('#chapterList .chapter-row.done');
    const temple = [...document.querySelectorAll('#outlineList .toc-row')].find((el) => el.textContent.includes('Temple'));
    const heading = document.querySelector('#outlineList .toc-heading');
    return row && row.textContent.includes('The quay')
      && temple && temple.classList.contains('done')
      && heading && heading.textContent === 'Part';
  });
  const moved = await page2.evaluate(async () => {
    const id = new URLSearchParams(location.hash.slice(1)).get('b');
    const book = await BookDB.getBook(id);
    const notes = await BookDB.listAnnotations(id);
    const chapters = await BookDB.listChapters(id);
    return {
      id,
      bookmarks: (book.bookmarks || []).map((mark) => mark.label),
      done: book.doneChapters || [],
      notes: notes.map((note) => ({ kind: note.kind, page: note.page, text: note.text })),
      chapter: chapters.map((ch) => ({ id: ch.id, title: ch.title, page: ch.page }))
    };
  });
  console.log('moved copy', JSON.stringify(moved));
  if (!moved.id || moved.id === sourceId) await failCopy('the copy opened as the same book');
  if (!moved.bookmarks.includes('Copper bell')) await failCopy('bookmark did not travel');
  const note = moved.notes.find((item) => item.kind === 'note');
  const area = moved.notes.find((item) => item.kind === 'area');
  if (!note || note.text !== 'Bring the compass' || note.page !== 2) await failCopy('note did not travel: ' + JSON.stringify(moved.notes));
  if (!area || area.page !== 1) await failCopy('highlight did not travel');
  const chapter = moved.chapter.find((item) => item.title === 'The quay');
  if (!chapter || chapter.page !== 2) await failCopy('chapter did not travel');
  if (!moved.done.includes('c:' + chapter.id) || !moved.done.includes('o:2:Temple')) await failCopy('finished chapters did not travel: ' + JSON.stringify(moved.done));
  await context2.close();

  console.log('ALL CHECKS PASSED');
} catch (err) {
  console.error(err);
  await fail(err.message || String(err));
}

await browser.close();
server.close();
