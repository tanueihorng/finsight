// Attachments: the user uploads images or documents in the chat. Types are
// checked by content (magic bytes), not by the name the browser sends. Text is
// extracted locally (PDF, DOCX, plain text) so every model can read documents;
// images go only to models that can see them. Stored 0600 under <home>/uploads.
// Each image also gets a model copy at upload (FEAT-024): shrunk to a size every
// vision provider accepts, so a turn never fails mid-way on a large photo. The
// user's original is kept byte-for-byte.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { AgentError } from './types.ts';
import type { AttachmentBlock } from './types.ts';
import { audit } from './obs/audit.ts';

export const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
/** Long edge of the model copy. Claude's standard tier works at 1,568 px; larger
 *  images are downscaled by the providers anyway, so extra pixels only cost bytes. */
export const MODEL_IMAGE_EDGE = 1568;
/** Smallest per-image limit among the configured vision providers, measured on
 *  the base64 string: Anthropic allows 5 MB on Bedrock and Google Cloud (10 MB on
 *  its own API); OpenAI-compatible and Responses APIs allow more. */
export const MODEL_IMAGE_MAX_BASE64 = 5 * 1024 * 1024;

type ModelCopy = { file: string; mime: string; size: number; width: number; height: number };
type Meta = { id: string; name: string; mime: string; kind: 'image' | 'document'; size: number; width?: number; height?: number; model?: ModelCopy; chars?: number; pages?: number; createdAt: number; extractionVersion?: number; extractionStatus?: 'complete' | 'failed'; extractionWarning?: string };

const base64Length = (bytes: number) => 4 * Math.ceil(bytes / 3);
const mb = (n: number) => (n / 1024 / 1024).toFixed(1) + ' MB';

/**
 * Prepares the copy a vision model receives: oriented upright, long edge at most
 * MODEL_IMAGE_EDGE (never enlarged), JPEG for photos, PNG when that is smaller
 * (screenshots, flat graphics). An image that already fits is used as it is, so
 * small screenshots are never recompressed. Throws BAD_IMAGE if the file cannot
 * be decoded and TOO_LARGE if even the smallest copy exceeds the provider limit.
 */
export async function prepareModelImage(buf: Buffer, mime: string): Promise<{ data: Buffer | null; mime: string; width: number; height: number; originalWidth: number; originalHeight: number }> {
  // failOn 'error': read what a browser would show (a slightly damaged JPEG), not only perfect files.
  const open = () => sharp(buf, { failOn: 'error' });
  const meta = await open().metadata().catch(() => null);
  if (!meta?.width || !meta.height) throw unreadable();
  const rotated = (meta.orientation ?? 1) >= 5;
  const originalWidth = rotated ? meta.height : meta.width, originalHeight = rotated ? meta.width : meta.height;
  const fits = Math.max(originalWidth, originalHeight) <= MODEL_IMAGE_EDGE && (meta.orientation ?? 1) === 1 && (meta.pages ?? 1) === 1;
  if (fits && base64Length(buf.length) <= MODEL_IMAGE_MAX_BASE64) return { data: null, mime, width: originalWidth, height: originalHeight, originalWidth, originalHeight };
  const resized = () => open().rotate().resize({ width: MODEL_IMAGE_EDGE, height: MODEL_IMAGE_EDGE, fit: 'inside', withoutEnlargement: true });
  try {
    const jpeg = async (quality: number) => ({ ...await resized().flatten({ background: '#ffffff' }).jpeg({ quality, mozjpeg: true }).toBuffer({ resolveWithObject: true }), mime: 'image/jpeg' });
    let best = await jpeg(85);
    if (mime !== 'image/jpeg') {
      const png = { ...await resized().png({ compressionLevel: 9 }).toBuffer({ resolveWithObject: true }), mime: 'image/png' };
      if (png.data.length <= best.data.length) best = png;
    }
    if (base64Length(best.data.length) > MODEL_IMAGE_MAX_BASE64) best = await jpeg(60);
    if (base64Length(best.data.length) > MODEL_IMAGE_MAX_BASE64) throw new AgentError('TOO_LARGE', `This image is still ${mb(best.data.length)} after shrinking it to ${best.info.width}×${best.info.height}, over the ${mb(MODEL_IMAGE_MAX_BASE64 * 3 / 4)} that every model accepts. Crop it or save it as JPEG and upload again.`, 413);
    return { data: best.data, mime: best.mime, width: best.info.width, height: best.info.height, originalWidth, originalHeight };
  } catch (e) {
    throw e instanceof AgentError ? e : unreadable();
  }
}
const unreadable = () => new AgentError('BAD_IMAGE', 'This image could not be read. It may be damaged or only partly downloaded; try saving it again as PNG or JPEG.', 415);

function writeModelCopy(dir: string, name: string, p: Awaited<ReturnType<typeof prepareModelImage>>, originalSize: number): ModelCopy {
  if (!p.data) return { file: name, mime: p.mime, size: originalSize, width: p.width, height: p.height };
  // A leading dot: safeName strips those, so no original can share this name.
  const file = p.mime === 'image/png' ? '.model.png' : '.model.jpg';
  fs.writeFileSync(path.join(dir, file), p.data, { mode: 0o600 });
  return { file, mime: p.mime, size: p.data.length, width: p.width, height: p.height };
}

function sniff(buf: Buffer, name: string): { mime: string; kind: 'image' | 'document' } {
  const hex = buf.subarray(0, 12).toString('hex');
  if (hex.startsWith('89504e47')) return { mime: 'image/png', kind: 'image' };
  if (hex.startsWith('ffd8ff')) return { mime: 'image/jpeg', kind: 'image' };
  if (hex.startsWith('47494638')) return { mime: 'image/gif', kind: 'image' };
  if (hex.startsWith('52494646') && buf.subarray(8, 12).toString() === 'WEBP') return { mime: 'image/webp', kind: 'image' };
  if (buf.subarray(0, 5).toString() === '%PDF-') return { mime: 'application/pdf', kind: 'document' };
  if (hex.startsWith('504b0304') && /\.docx$/i.test(name)) return { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', kind: 'document' };
  if (/\.(txt|md|csv|json|tsv|log)$/i.test(name)) {
    const text = buf.toString('utf8');
    if (!text.includes('\u0000') && !text.includes('�')) return { mime: /\.csv$/i.test(name) ? 'text/csv' : /\.json$/i.test(name) ? 'application/json' : 'text/plain', kind: 'document' };
  }
  throw new AgentError('UNSUPPORTED_FILE', 'Supported: PNG, JPEG, GIF, WebP images; PDF, DOCX, TXT, MD, CSV, JSON documents.', 415);
}

const safeName = (n: string) => (n.replace(/[^\w.\- ()]/g, '_').replace(/^\.+/, '').slice(0, 120) || 'file');

async function extractText(buf: Buffer, mime: string): Promise<{ text: string; pages?: number }> {
  if (mime === 'application/pdf') {
    const { extractText: pdfText, getDocumentProxy } = await import('unpdf');
    const pdf = await getDocumentProxy(new Uint8Array(buf));
    const r = await pdfText(pdf, { mergePages: true });
    return { text: String(r.text), pages: r.totalPages };
  }
  if (mime.includes('wordprocessingml')) {
    const mammoth = await import('mammoth');
    const r = await (mammoth as any).default.extractRawText({ buffer: buf });
    return { text: String(r.value) };
  }
  return { text: buf.toString('utf8') };
}

export async function saveUpload(home: string, name: string, dataBase64: string): Promise<Meta> {
  if (typeof dataBase64 !== 'string' || dataBase64.length > MAX_UPLOAD_BYTES * 1.4) throw new AgentError('TOO_LARGE', 'File too large (max 15 MB)', 413);
  const buf = Buffer.from(dataBase64, 'base64');
  if (!buf.length) throw new AgentError('BAD_INPUT', 'Empty file');
  if (buf.length > MAX_UPLOAD_BYTES) throw new AgentError('TOO_LARGE', 'File too large (max 15 MB)', 413);
  const { mime, kind } = sniff(buf, name);
  // Refuse an image no model could take now, at upload, rather than mid-turn.
  const prepared = kind === 'image' ? await prepareModelImage(buf, mime) : null;
  const id = 'up_' + crypto.randomBytes(9).toString('base64url');
  const dir = path.join(home, 'uploads', id);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, safeName(name));
  fs.writeFileSync(file, buf, { mode: 0o600 });
  const meta: Meta = { id, name: safeName(name), mime, kind, size: buf.length, createdAt: Date.now() };
  if (prepared) {
    meta.width = prepared.originalWidth; meta.height = prepared.originalHeight;
    meta.model = writeModelCopy(dir, meta.name, prepared, buf.length);
  }
  if (kind === 'document') {
    meta.extractionVersion = 2; meta.extractionStatus = 'failed';
    try {
      const { text, pages } = await extractText(buf, mime);
      const clean = text.replace(/\u0000/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{4,}/g, '\n\n\n').trim();
      fs.writeFileSync(path.join(dir, 'extracted.txt'), clean, { mode: 0o600 });
      meta.chars = clean.length; meta.pages = pages; meta.extractionVersion = 2;
      if (!clean) throw new Error('no text layer (scanned document?)');
      meta.extractionStatus = 'complete';
    } catch (e) {
      audit('upload.extract_failed', { id, mime, error: String((e as Error).message) });
      meta.chars = 0;
      meta.extractionWarning = 'Document text extraction failed. Re-upload the document to retry (scanned files may need OCR).';
    }
  }
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta), { mode: 0o600 });
  audit('upload', { id, name: meta.name, mime, kind, size: buf.length, chars: meta.chars, pages: meta.pages, ...(meta.model ? { width: meta.width, height: meta.height, modelSize: meta.model.size, modelWidth: meta.model.width, modelHeight: meta.model.height } : {}) });
  return meta;
}

export function getUpload(home: string, id: string): (Meta & { file: string; dir: string }) | null {
  if (!/^up_[\w-]{8,}$/.test(id)) return null;
  const dir = path.join(home, 'uploads', id);
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')) as Meta;
    return { ...meta, dir, file: path.join(dir, meta.name) };
  } catch { return null; }
}

export function attachmentBlock(m: Meta): AttachmentBlock {
  return { type: 'attachment', id: m.id, name: m.name, mime: m.mime, kind: m.kind, chars: m.chars };
}

export function documentText(home: string, id: string, maxChars = Infinity): string | null {
  const u = getUpload(home, id); if (!u) return null;
  try { const t = fs.readFileSync(path.join(u.dir, 'extracted.txt'), 'utf8'); return t.length > maxChars ? t.slice(0, maxChars) + `\n…[document truncated: ${t.length} chars total]` : t; }
  catch { return null; }
}

// Encoded copies, so the steps of a turn (each rebuilds the history) read and
// encode an image once. Keyed by the file's identity; bounded by total size.
const encoded = new Map<string, { mime: string; data: string; name: string }>();
const ENCODED_CACHE_CHARS = 64 * 1024 * 1024;
let encodedChars = 0;
function remember(key: string, value: { mime: string; data: string; name: string }) {
  encoded.set(key, value); encodedChars += value.data.length;
  for (const [k, v] of encoded) { if (encodedChars <= ENCODED_CACHE_CHARS || k === key) break; encoded.delete(k); encodedChars -= v.data.length; }
}

/** The model copy of an image upload, base64-encoded. An upload saved before
 *  model copies existed gets one now, once. Null if it is missing or unreadable. */
export async function modelImage(home: string, id: string): Promise<{ mime: string; data: string; name: string } | null> {
  const u = getUpload(home, id); if (!u || u.kind !== 'image') return null;
  let copy = u.model;
  if (!copy) {
    try {
      const original = fs.readFileSync(u.file);
      const prepared = await prepareModelImage(original, u.mime);
      copy = writeModelCopy(u.dir, u.name, prepared, original.length);
      const { file: _file, dir: _dir, ...meta } = u;
      fs.writeFileSync(path.join(u.dir, 'meta.json'), JSON.stringify({ ...meta, width: prepared.originalWidth, height: prepared.originalHeight, model: copy }), { mode: 0o600 });
      audit('upload.model_copy', { id, size: original.length, modelSize: copy.size, modelWidth: copy.width, modelHeight: copy.height });
    } catch (e) {
      audit('upload.model_copy_failed', { id, error: String((e as Error).message) });
      return null;
    }
  }
  const file = path.join(u.dir, copy.file);
  let st: fs.Stats;
  try { st = fs.statSync(file); } catch { return null; }
  const key = `${file}\0${st.size}\0${st.mtimeMs}`;
  const hit = encoded.get(key);
  if (hit) { encoded.delete(key); encoded.set(key, hit); return hit; }
  const value = { mime: copy.mime, data: fs.readFileSync(file).toString('base64'), name: u.name };
  remember(key, value);
  return value;
}

/** Repair older capped extracts from the preserved original upload, locally. */
export async function ensureDocumentText(home: string, id: string): Promise<{ text: string | null; complete: boolean; warning?: string }> {
  const u = getUpload(home, id);
  if (!u || u.kind !== 'document') return { text: null, complete: false };
  if (u.extractionVersion === 2) {
    const text = documentText(home, id);
    const complete = u.extractionStatus !== 'failed' && !!text;
    return { text, complete, warning: complete ? undefined : (u.extractionWarning || 'No document text is available. Re-upload the document to retry.') };
  }
  try {
    const { text, pages } = await extractText(fs.readFileSync(u.file), u.mime);
    const clean = text.replace(/\u0000/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{4,}/g, '\n\n\n').trim();
    const { file: _file, dir: _dir, ...meta } = u;
    fs.writeFileSync(path.join(u.dir, 'extracted.txt'), clean, { mode: 0o600 });
    fs.writeFileSync(path.join(u.dir, 'meta.json'), JSON.stringify({ ...meta, chars: clean.length, pages, extractionVersion: 2, extractionStatus: clean ? 'complete' : 'failed', extractionWarning: clean ? undefined : 'No document text is available. Re-upload the document to retry.' }), { mode: 0o600 });
    return { text: clean, complete: !!clean, warning: clean ? undefined : 'No document text is available. Re-upload the document to retry.' };
  } catch {
    const warning = 'Legacy extraction may be incomplete; the original could not be re-extracted. Re-upload the document.';
    const { file: _file, dir: _dir, ...meta } = u;
    fs.writeFileSync(path.join(u.dir, 'meta.json'), JSON.stringify({ ...meta, extractionVersion: 2, extractionStatus: 'failed', extractionWarning: warning }), { mode: 0o600 });
    return { text: documentText(home, id), complete: false, warning };
  }
}
