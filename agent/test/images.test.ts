// FEAT-024: every vision brain gets a right-sized model copy of an image,
// prepared once; the user's original stays on disk unchanged. Synthetic images only.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { loadConfig } from '../src/config.ts';
import { openDb } from '../src/store/db.ts';
import * as store from '../src/store/db.ts';
import { saveUpload, getUpload, modelImage, MODEL_IMAGE_EDGE, MODEL_IMAGE_MAX_BASE64 } from '../src/uploads.ts';
import { attachmentTools } from '../src/tools/attachments.ts';
import { ToolRegistry } from '../src/tools/registry.ts';
import { BrainManifest } from '../src/brains/types.ts';
import type { StepRequest } from '../src/brains/types.ts';
import { toAnthropicMessages } from '../src/brains/anthropic.ts';
import { toOpenAiMessages } from '../src/brains/openai.ts';
import { toResponsesInput } from '../src/brains/responses.ts';
import { ChatEngine } from '../src/chat/engine.ts';
import { EventBus } from '../src/chat/bus.ts';
import type { ImageBlock } from '../src/types.ts';

function fixture(t: { after: (fn: () => void | Promise<void>) => void }) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kestrel-images-'));
  const cfg = loadConfig({ AGENT_HOME: home, FINSIGHT_DATA_DIR: home, RECORDS_DIR: home } as NodeJS.ProcessEnv);
  const db = openDb(':memory:'); const thread = store.createThread(db);
  const finsight = { get: async () => { throw new Error('No network in image fixture'); } };
  const engine = new ChatEngine({ cfg, db, tools: new ToolRegistry().add(...attachmentTools), brains: new Map(), finsight, bus: new EventBus(db) });
  t.after(async () => { await engine.drain(); db.close(); fs.rmSync(home, { recursive: true, force: true }); });
  return { home, db, thread, engine };
}
async function wait(db: ReturnType<typeof openDb>, turnId: string) {
  for (let i = 0; i < 1000; i++) {
    const row = db.prepare('SELECT status,error FROM turns WHERE id=?').get(turnId) as { status: string; error: string };
    if (row.status !== 'running') return row;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('turn did not finish');
}
const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');
const images = (req: StepRequest) => req.messages.flatMap((m) => m.blocks).filter((b): b is ImageBlock => b.type === 'image');
const manifest = (id: string, transport: string) => BrainManifest.parse({ apiVersion: 1, kind: 'brain', id, label: id, transport, model: 'test', pricing: { inputPerM: 0, outputPerM: 0, version: 'test' }, capabilities: { tools: true, streaming: true, vision: true, contextTokens: 1_000_000 }, maxOutputTokens: 1000, costTier: '$' });

// A 6000×4000 "photo": blocky colour noise as JPEG, padded with APP15 segments
// to exactly `size` bytes, like a large phone photo carrying metadata.
let photoCache: Buffer | null = null;
async function bigPhoto(size = 12 * 1024 * 1024): Promise<Buffer> {
  if (photoCache) return photoCache;
  const noise = crypto.randomBytes(600 * 400 * 3);
  const jpeg = await sharp(noise, { raw: { width: 600, height: 400, channels: 3 } }).resize(6000, 4000, { kernel: 'nearest' }).jpeg({ quality: 92 }).toBuffer();
  assert.ok(jpeg.length < size, `base photo ${jpeg.length} bytes already exceeds ${size}`);
  const segments: Buffer[] = [];
  let missing = size - jpeg.length;
  while (missing > 0) {
    const data = Math.min(65533, missing - 4);
    const take = data < 0 ? 0 : data;
    const seg = Buffer.alloc(4 + take, 0x20); seg[0] = 0xff; seg[1] = 0xef; seg.writeUInt16BE(take + 2, 2);
    segments.push(seg); missing -= seg.length;
  }
  photoCache = Buffer.concat([jpeg.subarray(0, 2), ...segments, jpeg.subarray(2)]);
  assert.equal(photoCache.length, size);
  return photoCache;
}
// A small screenshot: flat background with dark "text" bars, as PNG.
async function screenshot(width = 800, height = 600): Promise<Buffer> {
  const bars = Array.from({ length: 20 }, (_, i) => ({ input: { create: { width: 300 + (i % 5) * 60, height: 8, channels: 3 as const, background: '#1a1a1a' } }, left: 20, top: 20 + i * 24 }));
  return sharp({ create: { width, height, channels: 3, background: '#f5f5f5' } }).composite(bars).png().toBuffer();
}

test('a 12 MB 6000×4000 photo gets a copy under the provider limit; aspect kept; original byte-identical', async (t) => {
  const f = fixture(t);
  const photo = await bigPhoto(), before = sha(photo);
  const up = await saveUpload(f.home, 'IMG_0001.jpg', photo.toString('base64'));
  assert.equal(up.size, photo.length); assert.equal(up.width, 6000); assert.equal(up.height, 4000);
  const copy = up.model!;
  assert.equal(copy.mime, 'image/jpeg'); assert.equal(copy.width, MODEL_IMAGE_EDGE); assert.equal(copy.height, Math.round(MODEL_IMAGE_EDGE * 4000 / 6000));
  assert.ok(Math.abs(copy.width / copy.height - 1.5) < 0.002, 'aspect ratio preserved');
  const u = getUpload(f.home, up.id)!;
  const stored = fs.readFileSync(path.join(u.dir, copy.file));
  assert.equal(stored.length, copy.size); assert.ok(4 * Math.ceil(stored.length / 3) <= MODEL_IMAGE_MAX_BASE64);
  const m = await sharp(stored).metadata(); assert.equal(m.width, copy.width); assert.equal(m.height, copy.height);
  assert.equal(fs.statSync(path.join(u.dir, copy.file)).mode & 0o777, 0o600);
  assert.equal(sha(fs.readFileSync(u.file)), before, 'original unchanged on disk');
  assert.equal(sha(photo), before);
});

test('a small screenshot is sent as it is: not enlarged, not recompressed', async (t) => {
  const f = fixture(t);
  const png = await screenshot();
  const up = await saveUpload(f.home, 'screen.png', png.toString('base64'));
  assert.deepEqual(up.model, { file: 'screen.png', mime: 'image/png', size: png.length, width: 800, height: 600 });
  assert.deepEqual(fs.readdirSync(getUpload(f.home, up.id)!.dir).sort(), ['meta.json', 'screen.png']);
  const img = await modelImage(f.home, up.id);
  assert.equal(img!.data, png.toString('base64'), 'pixels and bytes identical, so text stays as legible as the original');
});

test('a large screenshot keeps PNG when PNG is smaller; EXIF rotation is applied', async (t) => {
  const f = fixture(t);
  const wide = await saveUpload(f.home, 'wide.png', (await screenshot(3200, 2000)).toString('base64'));
  assert.equal(wide.model!.mime, 'image/png'); assert.equal(wide.model!.width, MODEL_IMAGE_EDGE); assert.equal(wide.model!.height, 980);
  // Stored 2000×1000 with "rotate 90°": upright it is 1000×2000.
  const sideways = await sharp({ create: { width: 2000, height: 1000, channels: 3, background: '#808080' } }).jpeg().withMetadata({ orientation: 6 }).toBuffer();
  const up = await saveUpload(f.home, 'phone.jpg', sideways.toString('base64'));
  assert.equal(up.width, 1000); assert.equal(up.height, 2000);
  assert.equal(up.model!.width, 784); assert.equal(up.model!.height, MODEL_IMAGE_EDGE);
});

test('an unreadable image is refused at upload with a clear message, and nothing is stored', async (t) => {
  const f = fixture(t);
  const header = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  await assert.rejects(saveUpload(f.home, 'broken.png', header.toString('base64')), (e: any) => e.code === 'BAD_IMAGE' && e.status === 415 && /could not be read/.test(e.message));
  assert.ok(!fs.existsSync(path.join(f.home, 'uploads')) || fs.readdirSync(path.join(f.home, 'uploads')).length === 0);
});

test('an upload saved before model copies existed gets one the first time it is used', async (t) => {
  const f = fixture(t);
  const photo = await bigPhoto(), up = await saveUpload(f.home, 'old.jpg', photo.toString('base64'));
  const u = getUpload(f.home, up.id)!;
  const { model, width, height, ...legacy } = JSON.parse(fs.readFileSync(path.join(u.dir, 'meta.json'), 'utf8'));
  fs.rmSync(path.join(u.dir, model.file)); fs.writeFileSync(path.join(u.dir, 'meta.json'), JSON.stringify(legacy));
  assert.equal(getUpload(f.home, up.id)!.model, undefined);
  const img = await modelImage(f.home, up.id);
  assert.equal(img!.mime, 'image/jpeg'); assert.ok(img!.data.length <= MODEL_IMAGE_MAX_BASE64);
  const after = getUpload(f.home, up.id)!;
  assert.equal(after.model!.width, MODEL_IMAGE_EDGE); assert.equal(after.width, 6000);
  assert.equal(sha(fs.readFileSync(after.file)), sha(photo));
});

test('a turn with several steps reads and encodes each image copy once', async (t) => {
  const f = fixture(t);
  const up = await saveUpload(f.home, 'IMG_0002.jpg', (await bigPhoto()).toString('base64'));
  const copyPath = path.join(getUpload(f.home, up.id)!.dir, up.model!.file);
  const reads = mock.method(fs, 'readFileSync');
  const encodes = mock.method(Buffer.prototype, 'toString');
  t.after(() => { reads.mock.restore(); encodes.mock.restore(); });
  const seen: string[] = [];
  f.engine.setBrain('vision', { kind: 'api', manifest: manifest('vision', 'mock'), async step(req) {
    const [img] = images(req); seen.push(img!.data);
    if (seen.length < 3) return { blocks: [{ type: 'tool_call', id: `c${seen.length}`, name: 'list_attachments', args: {} }], usage: { inputTokens: 1, outputTokens: 1 }, stopReason: 'tool_use' };
    return { blocks: [{ type: 'text', text: 'Seen' }], usage: { inputTokens: 1, outputTokens: 1 }, stopReason: 'end' };
  } });
  const turn = f.engine.send({ threadId: f.thread.id, content: 'What is in this photo?', brain: 'vision', attachmentIds: [up.id] });
  assert.equal((await wait(f.db, turn.turnId)).status, 'succeeded');
  assert.equal(seen.length, 3); assert.ok(seen.every((d) => d === seen[0]));
  assert.equal(reads.mock.calls.filter((c) => c.arguments[0] === copyPath).length, 1, 'copy read once');
  assert.equal(encodes.mock.calls.filter((c: { arguments: unknown[]; this: Buffer }) => c.arguments[0] === 'base64' && c.this.length === up.model!.size).length, 1, 'copy encoded once');
});

// Each vision transport, with a mock step that translates the request exactly
// as the real brain does before sending it to the provider.
const transports: [string, (req: StepRequest) => string][] = [
  ['anthropic', (req) => JSON.stringify(toAnthropicMessages('t-anthropic', req.messages))],
  ['openai-compatible', (req) => JSON.stringify(toOpenAiMessages(req.system, req.messages))],
  ['openai-responses', (req) => JSON.stringify(toResponsesInput(req.messages, { brain: 't-openai-responses', model: 'test', origin: 'test' }))],
];
for (const [transport, translate] of transports) {
  test(`${transport} transport sends the model copy, not the original`, async (t) => {
    const f = fixture(t);
    const photo = await bigPhoto();
    const up = await saveUpload(f.home, 'IMG_0003.jpg', photo.toString('base64'));
    const copy = fs.readFileSync(path.join(getUpload(f.home, up.id)!.dir, up.model!.file)).toString('base64');
    let payload = '';
    const id = `t-${transport}`;
    f.engine.setBrain(id, { kind: 'api', manifest: manifest(id, transport), async step(req) {
      payload = translate(req);
      return { blocks: [{ type: 'text', text: 'ok' }], usage: { inputTokens: 1, outputTokens: 1 }, stopReason: 'end' };
    } });
    const turn = f.engine.send({ threadId: f.thread.id, content: 'Describe', brain: id, attachmentIds: [up.id] });
    assert.equal((await wait(f.db, turn.turnId)).status, 'succeeded');
    assert.ok(payload.includes(copy), 'copy in provider payload');
    assert.ok(!payload.includes(photo.subarray(0, 3000).toString('base64')), 'original not in provider payload');
    assert.ok(payload.length < MODEL_IMAGE_MAX_BASE64 + 10_000);
  });
}
