import { AnnotationMode, getDocument, GlobalWorkerOptions, OPS, Util } from './vendor/pdfjs/pdf.min.mjs';

const pdfAsset = (file) => new URL('./vendor/pdfjs/' + file, import.meta.url).href;
const ocrAsset = (file) => new URL('./vendor/tesseract/' + file, import.meta.url).href;
GlobalWorkerOptions.workerSrc = pdfAsset('pdf.worker.min.mjs');

const MAX_FILE_BYTES = 15 * 1024 * 1024;
const MAX_PAGES = 20;
const MAX_DIMENSION = 2400;
const MAX_IMAGE_PIXELS = 20_000_000;
const MAX_CANVAS_DIMENSION = 1800;
const MAX_PREVIEW_BASE64_BYTES = 64 * 1024 * 1024;
const MAX_TEXT_ITEMS = 20_000;
const MAX_TEXT_LENGTH = 160_000;
const MIN_OCR_CONFIDENCE = 72;
const MIN_CONFLICT_CONFIDENCE = 88;
const UNKNOWN_TITLE = 'Unrecognized page';
const FIELDS = {
  'Invoice': ['Supplier', 'Invoice ID', 'Issued', 'Currency', 'Services', 'Materials', 'Total'],
  'Purchase policy': ['Supplier', 'Effective', 'Limit'],
  'Payment ledger': ['Supplier', 'Paid ID'],
};
const TITLE_NAMES = Object.keys(FIELDS);
const FIELD_NAMES = [...new Set(Object.values(FIELDS).flat())].sort((a, b) => b.length - a.length);
const MONEY_FIELDS = new Set(['Services', 'Materials', 'Total', 'Limit']);
const ID_FIELDS = new Set(['Invoice ID', 'Paid ID']);
const DATE_FIELDS = new Set(['Issued', 'Effective']);
const IMAGE_OPERATORS = new Set([
  OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintInlineImageXObjectGroup,
  OPS.paintImageXObjectRepeat, OPS.paintImageMaskXObject, OPS.paintImageMaskXObjectGroup,
  OPS.paintImageMaskXObjectRepeat,
]);

function clean(text) {
  return text.trim().replace(/\s+/g, ' ');
}

function normalizeValue(field, raw) {
  if (MONEY_FIELDS.has(field)) {
    const value = raw.replace(/^\$\s+/, '$');
    return /^\$(?:\d+|\d{1,3}(?:,\d{3})+)\.\d{2}$/.test(value) && value.length <= 22 ? value : null;
  }
  if (ID_FIELDS.has(field)) return /^[A-Za-z0-9][A-Za-z0-9._/-]{0,95}$/.test(raw) ? raw : null;
  if (DATE_FIELDS.has(field)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
    const parsed = new Date(raw + 'T00:00:00Z');
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().startsWith(raw + 'T') ? raw : null;
  }
  if (field === 'Currency') return /^[A-Z]{3}$/.test(raw) ? raw : null;
  return raw.length <= 150 && /[\p{L}\p{N}]/u.test(raw) ? raw : null;
}

function fieldPrefix(text) {
  return FIELD_NAMES.find((name) => {
    const tail = text.slice(name.length);
    return name.toLowerCase() === text.slice(0, name.length).toLowerCase() && /^(?:$|[\s:=])/.test(tail);
  });
}

function enclose(tokens, width, height) {
  const box = [width, height, 0, 0];
  for (const { box: [x0, y0, x1, y1] } of tokens) {
    box[0] = Math.min(box[0], x0);
    box[1] = Math.min(box[1], y0);
    box[2] = Math.max(box[2], x1);
    box[3] = Math.max(box[3], y1);
  }
  return box.map((coord, i) => Math.round(Math.max(0, Math.min(i % 2 ? height : width, coord)) * 100) / 100);
}

function groupRows(tokens) {
  const rows = [];
  const sorted = tokens.sort((a, b) => a.box[3] - b.box[3]);
  for (const token of sorted) {
    const height = token.box[3] - token.box[1];
    const row = rows.at(-1);
    if (row && token.box[3] - row.bottom <= Math.max(2, Math.min(height, row.height) * 0.4)) {
      row.tokens.push(token);
    } else {
      rows.push({ bottom: token.box[3], height, tokens: [token] });
    }
  }
  return rows.map(({ tokens }) => {
    tokens.sort((a, b) => a.box[0] - b.box[0]);
    let text = '';
    let right = -Infinity;
    let confidence = 100;
    for (const token of tokens) {
      const space = token.confidence !== undefined || token.box[0] - right > 0.9;
      text += (space ? ' ' : '') + token.text;
      right = token.box[2];
      confidence = Math.min(confidence, token.confidence ?? 100);
    }
    return { text: clean(text), confidence, tokens };
  });
}

function nativeRows(content, viewport) {
  const tokens = [];
  let textLength = 0;
  let unsupported = false;
  const unitScale = Math.hypot(viewport.transform[0], viewport.transform[1]);
  if (content.items.length > MAX_TEXT_ITEMS) throw new Error('A PDF page exceeds the text complexity limit.');
  for (const item of content.items) {
    if (!item.str?.trim()) continue;
    textLength += item.str.length;
    if (textLength > MAX_TEXT_LENGTH) throw new Error('A PDF page exceeds the text complexity limit.');
    const [a, b, c, d, x, y] = Util.transform(viewport.transform, item.transform);
    const size = Math.hypot(c, d);
    const advance = item.width * unitScale;
    if (!size || !advance || a <= 0 || Math.abs(b) > Math.abs(a) * 0.08 || Math.abs(c) > Math.abs(d) * 0.1) {
      unsupported = true;
      continue;
    }
    const style = content.styles[item.fontName];
    const ascent = style?.ascent || (style?.descent ? 1 + style.descent : 0.8);
    const box = [x, y - size * ascent, x + advance, y + size * (1 - ascent)];
    if (box[2] <= 0 || box[3] <= 0 || box[0] >= viewport.width || box[1] >= viewport.height) continue;
    tokens.push({ text: clean(item.str), box });
  }
  return { rows: groupRows(tokens), unsupported };
}

function tsvRows(tsv, scale) {
  const tokens = [];
  for (const line of (tsv ?? '').split('\n')) {
    const [level, , , , , , left, top, wordWidth, wordHeight, certainty, text] = line.split('\t');
    const [x, y, w, h, confidence] = [left, top, wordWidth, wordHeight, certainty].map(Number);
    if (level !== '5' || !text?.trim() || !Number.isFinite(confidence) || !w || !h) continue;
    tokens.push({
      text: clean(text),
      box: [x / scale, y / scale, (x + w) / scale, (y + h) / scale],
      confidence,
    });
  }
  return groupRows(tokens);
}

function headings(rows) {
  const upper = new Set(rows.filter((row) => row.confidence >= MIN_OCR_CONFIDENCE).map((row) => row.text.toLowerCase()));
  return TITLE_NAMES.filter((name) => upper.has(name.toLowerCase()));
}

function parseRows(rows, title, viewport, fromOcr = false) {
  const fields = new Map();
  const issues = [];
  const allowed = FIELDS[title] ?? FIELD_NAMES;
  for (const row of rows) {
    const text = row.text;
    if (!text || (fromOcr && row.confidence < MIN_OCR_CONFIDENCE)) continue;
    if (TITLE_NAMES.some((name) => name.toLowerCase() === text.toLowerCase())) continue;
    if (/^(?:NORTH QUAY\s*(?:\/\s*)?SYNTHETIC RECORD|ILLUSTRATIVE DATA ONLY(?:\s+PAGE [O0-9]{1,3})?|PAGE [O0-9]{1,3})$/i.test(text)) continue;
    const field = fieldPrefix(text);
    if (!field || !allowed.includes(field)) {
      if (/\p{L}|\d/u.test(text)) issues.push('Read text outside the supported headings and fields.');
      continue;
    }
    let raw = clean(text.slice(field.length).replace(/^\s*[:=]\s*/, ''));
    if (!raw) continue; // A visible label may have an image-only value.
    if (fromOcr && field === 'Currency') raw = raw.toUpperCase();
    const value = normalizeValue(field, raw);
    if (value === null) {
      issues.push('A value for ' + field + ' is unreadable or unsupported.');
      continue;
    }
    const candidate = {
      field,
      value,
      box: enclose(row.tokens, viewport.width, viewport.height),
      confidence: Math.round(row.confidence * 100) / 100,
    };
    if (!fields.has(field)) fields.set(field, []);
    fields.get(field).push(candidate);
  }
  return { fields, issues };
}

function abortable(promise, signal) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    function abort() { reject(signal.reason); }
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

export async function extractPdf(data, { onProgress, signal } = {}) {
  if (!(data instanceof Uint8Array) || !data.length) throw new TypeError('Choose a PDF file to extract.');
  if (data.byteLength > MAX_FILE_BYTES) throw new Error('The PDF exceeds the 15 MiB file limit.');
  signal?.throwIfAborted();

  let page = 0;
  let totalPages = 0;
  let ocrStatus;
  const report = (phase, step, message) => onProgress?.({
    phase,
    page,
    totalPages,
    progress: totalPages ? Math.max(0, page - 1 + step) / totalPages : 0,
    message,
  });
  report('loading', 0, 'Opening the PDF locally.');

  const loading = getDocument({
    data: data.slice(),
    cMapUrl: pdfAsset('cmaps/'),
    standardFontDataUrl: pdfAsset('standard_fonts/'),
    iccUrl: pdfAsset('iccs/'),
    wasmUrl: pdfAsset('wasm/'),
    enableXfa: false,
    stopAtErrors: true,
    maxImageSize: MAX_IMAGE_PIXELS,
    canvasMaxAreaInBytes: 32_000_000,
  });
  let ocrWorker;
  let ocrStartup;
  let render;
  let canvas;
  let closed = false;

  async function recognize(scale) {
    report('ocr', 0.45, 'Reading scanned text locally.');
    if (!ocrStartup) {
      const { default: { createWorker, OEM, PSM } } = await abortable(import(ocrAsset('tesseract.esm.min.js')), signal);
      let rejectWorker;
      const failed = new Promise((_, reject) => { rejectWorker = reject; });
      const start = createWorker('eng', OEM.LSTM_ONLY, {
        workerPath: ocrAsset('worker.min.js'),
        corePath: ocrAsset('tesseract-core-lstm.js'),
        langPath: ocrAsset(''),
        workerBlobURL: false,
        cacheMethod: 'none',
        logger: ({ status, progress }) => {
          if (!closed && ocrStatus && status === 'recognizing text') ocrStatus(progress);
        },
        errorHandler: (error) => rejectWorker(new Error(String(error))),
      }).then(async (worker) => {
        if (closed) {
          await worker.terminate();
          throw new Error('OCR was closed.');
        }
        ocrWorker = worker;
        await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT });
        return worker;
      });
      ocrStartup = Promise.race([start, failed]);
    }
    const worker = await abortable(ocrStartup, signal);
    await abortable(worker.setParameters({ user_defined_dpi: String(Math.round(scale * 72)) }), signal);
    ocrStatus = (progress) => report('ocr', 0.45 + progress * 0.5, 'Reading scanned text locally.');
    try {
      const { data: recognized } = await abortable(worker.recognize(canvas, {}, { tsv: true, text: false }), signal);
      return tsvRows(recognized.tsv, scale);
    } finally {
      ocrStatus = null;
    }
  }

  try {
    const documentProxy = await abortable(loading.promise, signal);
    totalPages = documentProxy.numPages;
    if (totalPages < 1 || totalPages > MAX_PAGES) throw new Error('The PDF must contain 1 to 20 pages.');

    const pages = [];
    let previewSize = 0;
    for (page = 1; page <= totalPages; page += 1) {
      signal?.throwIfAborted();
      report('extracting', 0, 'Reading page ' + page + ' of ' + totalPages + '.');
      const source = await abortable(documentProxy.getPage(page), signal);
      const viewport = source.getViewport({ scale: 1 });
      const { width, height } = viewport;
      if (![width, height].every((dimension) => dimension >= 1 && dimension <= MAX_DIMENSION)) {
        throw new Error('Page ' + page + ' exceeds the 2400-point dimension limit.');
      }

      const [content, operators] = await abortable(Promise.all([
        source.getTextContent(),
        source.getOperatorList({ annotationMode: AnnotationMode.DISABLE }),
      ]), signal);
      const native = nativeRows(content, viewport);
      const nativeTitles = headings(native.rows);
      let title = nativeTitles.length === 1 ? nativeTitles[0] : UNKNOWN_TITLE;
      const nativeFields = parseRows(native.rows, title, viewport);
      const imagePresent = operators.fnArray.some((operator) => IMAGE_OPERATORS.has(operator));
      const needsOcr = imagePresent || native.unsupported || (FIELDS[title] ?? []).some((field) => !nativeFields.fields.has(field))
        || title === UNKNOWN_TITLE;
      const scale = Math.min(needsOcr ? 3 : 1.6, MAX_CANVAS_DIMENSION / Math.max(width, height));
      const renderViewport = source.getViewport({ scale });
      canvas = document.createElement('canvas');
      canvas.width = Math.ceil(renderViewport.width);
      canvas.height = Math.ceil(renderViewport.height);
      report('rendering', 0.2, 'Rendering page ' + page + ' of ' + totalPages + '.');
      render = source.render({ canvas, viewport: renderViewport, annotationMode: AnnotationMode.DISABLE });
      await abortable(render.promise, signal);
      render = null;
      signal?.throwIfAborted();

      const issues = [...nativeFields.issues];
      let recognizedFields = new Map();
      if (needsOcr) {
        try {
          const recognizedRows = await recognize(scale);
          const ocrTitles = headings(recognizedRows);
          const allTitles = new Set([...nativeTitles, ...ocrTitles]);
          title = allTitles.size === 1 ? [...allTitles][0] : UNKNOWN_TITLE;
          const recognized = parseRows(recognizedRows, title, viewport, true);
          recognizedFields = recognized.fields;
          issues.push(...recognized.issues);
          if (imagePresent && !recognizedRows.some((row) => row.confidence >= MIN_OCR_CONFIDENCE)) {
            issues.push('Image content could not be read with sufficient OCR confidence.');
          }
        } catch {
          signal?.throwIfAborted();
          issues.push('Local OCR could not complete for this page.');
        }
      }
      if (title === UNKNOWN_TITLE) issues.push('Page heading is missing, ambiguous, or unsupported.');
      if (native.unsupported) issues.push('Some PDF text uses an unsupported orientation.');

      const fields = {};
      const boxes = {};
      const ocr = [];
      for (const field of FIELDS[title] ?? FIELD_NAMES) {
        const nativeValues = nativeFields.fields.get(field) ?? [];
        const ocrValues = recognizedFields.get(field) ?? [];
        if (nativeValues.length) {
          if (nativeValues.length > 1) issues.push('Multiple selectable values for ' + field + '.');
          const [value] = nativeValues;
          const different = ocrValues.filter((result) => result.value !== value.value && result.confidence >= MIN_CONFLICT_CONFIDENCE);
          if (different.length) {
            ocr.push(...different);
            issues.push('Selectable text and OCR disagree on ' + field + '.');
          }
          if (nativeValues.length === 1) {
            fields[field] = value.value;
            boxes[field] = value.box;
          }
          continue;
        }
        ocr.push(...ocrValues);
        if (ocrValues.length > 1) issues.push('Multiple scanned values for ' + field + '.');
        if (ocrValues.length === 1) {
          fields[field] = ocrValues[0].value;
          boxes[field] = ocrValues[0].box;
        }
      }

      const pngUrl = canvas.toDataURL('image/png');
      if (!pngUrl.startsWith('data:image/png;base64,')) throw new Error('A PDF page could not be rendered.');
      const png = pngUrl.slice('data:image/png;base64,'.length);
      previewSize += png.length;
      if (previewSize > MAX_PREVIEW_BASE64_BYTES) throw new Error('The PDF exceeds the combined preview size limit.');
      pages.push({
        page, title, fields, boxes, width, height, png, ocr, issues: [...new Set(issues)],
      });
      canvas.width = 0;
      canvas.height = 0;
      canvas = null;
      source.cleanup();
      report('extracting', 1, 'Read page ' + page + ' of ' + totalPages + '.');
    }
    page = totalPages;
    report('complete', 1, 'Finished reading the PDF locally.');
    return { pages };
  } finally {
    closed = true;
    render?.cancel();
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
    await Promise.allSettled([loading.destroy(), ocrWorker?.terminate()]);
  }
}
