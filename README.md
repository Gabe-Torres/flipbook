# Flipbook

Open a PDF like a book. Turn the pages.

**[Open Flipbook](https://gabe-torres.github.io/flipbook/)**

![The shelf. One booklet is saved in the browser, and the button says Choose a PDF.](docs/shelf.png)

Pick a PDF from your device, or drop one on the page. Flipbook draws the pages in the browser and keeps them there. Search, bookmarks, and the last page you were on stay with that book. Nothing is uploaded.

The menu, or the Copy button on the shelf, saves that book to a file. The file holds the PDF, the bookmarks, the notes, and the chapters. Choose the file in another browser and the book opens there, still only on that device.

A sheet that is really two pages side by side, one wide rectangle instead of a normal Letter or A4 page, is cut into a left page and a right page. The checkbox under Choose a PDF turns that off. The original file is left as it is.

A scanned PDF with no text layer can run English text recognition, also on this device. The first time, it loads the recognition files that ship with the app, so it still works after you go offline.

## How to read

On a computer:

- Drag a corner to turn a page, or use the arrows. Home and End jump to the ends.
- The menu’s Page turn control, or `A`, turns the curl off. Instant jumps to the next sheet. That choice stays in this browser for every book. The same menu can play a short paper rustle when a page turns. It starts off. `R` turns the page in the page number a quarter turn clockwise. `E` turns the page beside it when two pages are open. Press either again until that page is upright. A page on its own stays put. That turn stays with this book and is not written into the PDF.
- A thin blue bar along the bottom shows how far through the book you are. Each chapter is a mark. Click or drag the bar to turn to that part. A finished chapter turns that mark green.
- `/` searches. Each match glows on the page. Enter steps to the next glow. Quotes around a phrase look for those exact words. After search, contents, a bookmark, or another jump moves you, Backspace returns to the page you left. Press it again to walk back through the last few jumps. A Back button names the next page until that trail is empty.
- `B` bookmarks the page. You can give it a label. `M` opens the list. Bookmarked pages get a red ribbon.
- `C` opens the contents. If the PDF has an outline, those chapters are listed, including nested ones, and a click turns to that page. A PDF with no outline says so. You can add your own chapters, with a title and a page number. A box beside a chapter marks it finished. Those stay in this browser with the book. The title bar names the chapter you are in, and how many pages are left in it. Both change as you turn. `J` jumps to the next chapter you have not checked off. `D` marks the chapter you are in as finished, and marks it open again if it was already finished. `S` returns to the first page of the chapter you are in.
- `H` opens highlights and notes. Highlight drags a rectangle on the page. Note places a sticky note. Both work on a scanned page. Read mode is for turning pages. Highlights and notes stay in this browser and are not written into the PDF. `K` jumps to the next highlight or sticky note. Backspace returns to the page you left. A box in Notes finds a sticky note or highlight by the words in it. Enter jumps to the next match.
- `Z` or a double-click zooms. `T` opens the thumbnails. `F` is full screen. `G` jumps to a page number.
- Rest the pointer on a control and a note names its key, such as Press A, then closes on its own.
- The cursor starts as the normal one. `N` changes it to a fairy, a small glow, or back to normal. It follows the mouse, stays off a touch screen, and calms down if you have Reduce Motion on. In the menu, a click can play a short sound. You can swap in your own audio file. That file stays on this device.
- The menu also sets the theme: Light, Dark, or System. System follows the device. The choice stays in this browser and covers the library and every saved book. The pages themselves stay as printed. The same menu can dim the page, which warms the sheet and leaves the menus as they are. That starts off. A shadow in the fold darkens where two pages meet. It starts on, and the same menu turns it off.

On a phone:

- Swipe to turn, or use the buttons along the bottom. Pinch to zoom.
- Pages, search, bookmarks, contents, and notes open as full-screen sheets. Highlight and Note pause swipes until you tap Done.
- The fairy stays hidden. There is no pointer for her to follow.

Wide windows show two pages. A phone shows one. The menu can force either.

The app remembers the last page and those settings for each book. When you come back it says "Resumed at page N".

## Offline

Open the link once while you are online, and wait until the corner says "Available offline". After that the app itself opens with the network off. Books you already imported are in this browser, so they open too.

On a phone, use the browser, not a texted file. Then Share, Add to Home Screen. The icon is an open book with a small light. Open that icon once while you are still online.

Your books are not on the server. Clearing this site's data in the browser deletes the copies saved there. The files on your device stay where they are.

If a new version is published, an open copy says "Update available".

## Develop

GitHub Pages serves `docs/index.html` from `main`, same as [Flit](https://github.com/Gabe-Torres/flit).

From this folder:

```bash
python3 -m http.server 8000 --directory docs
```

Open [http://localhost:8000/](http://localhost:8000/).

After you change a file in `docs/`:

```bash
python3 tools/build_sw.py
```

That writes a new cache version into `docs/sw.js`. The browser checks that file and offers the update.

```bash
npm install
npm test
```

The test builds two small original PDFs, one with text and one made only of pictures, and opens them in headless Chrome. It checks import, search, bookmarks, an offline reload, and the phone layout.
