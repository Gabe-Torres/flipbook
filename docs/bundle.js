/* A Flipbook copy is one file: a short header, JSON, then the original PDF.
   The browser saves it. Nothing is uploaded. */
(() => {
  'use strict';
  const MAGIC = 'FLIPBK01';
  const MAX_JSON = 32 * 1024 * 1024;

  function bytesOf(text) {
    return new TextEncoder().encode(text);
  }

  function textOf(bytes) {
    return new TextDecoder().decode(bytes);
  }

  function magicOf(bytes) {
    let out = '';
    for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
    return out;
  }

  function pack(meta, pdfBlob) {
    if (!pdfBlob || !pdfBlob.size) throw new Error('The original PDF was not kept, so a copy can’t be saved.');
    const json = bytesOf(JSON.stringify(meta || {}));
    if (json.byteLength > MAX_JSON) throw new Error('The notes in this book are too large to save in one file.');
    const header = new Uint8Array(12);
    for (let i = 0; i < MAGIC.length; i++) header[i] = MAGIC.charCodeAt(i);
    new DataView(header.buffer).setUint32(8, json.byteLength, true);
    return new Blob([header, json, pdfBlob], { type: 'application/octet-stream' });
  }

  async function read(file) {
    if (!file || !file.size || file.size < 16) throw new Error('That file is not a Flipbook copy.');
    const headBuf = await file.slice(0, 12).arrayBuffer();
    const head = new Uint8Array(headBuf);
    if (magicOf(head.slice(0, 8)) !== MAGIC) throw new Error('That file is not a Flipbook copy.');
    const len = new DataView(headBuf).getUint32(8, true);
    if (!len || len > MAX_JSON || 12 + len >= file.size) throw new Error('Could not read the notes in that copy.');
    let meta;
    try {
      meta = JSON.parse(textOf(new Uint8Array(await file.slice(12, 12 + len).arrayBuffer())));
    } catch (e) {
      throw new Error('Could not read the notes in that copy.');
    }
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) throw new Error('Could not read the notes in that copy.');
    if (meta.format !== 1) throw new Error('This copy was saved by a newer Flipbook. Reload this site, then try again.');
    const pdfBlob = file.slice(12 + len, file.size, 'application/pdf');
    if (!pdfBlob.size) throw new Error('That copy does not include the PDF.');
    const title = String(meta.title || 'book').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'book';
    const pdfFile = new File([pdfBlob], title.toLowerCase().endsWith('.pdf') ? title : title + '.pdf', { type: 'application/pdf' });
    return { meta, pdfFile };
  }

  window.FlipbookBundle = { MAGIC, pack, read };
})();
