import { badRequest, payloadTooLarge } from './http.ts';
import { assertWellFormedJson } from './text.ts';

export type JsonBodyOptions = { optional?: boolean; invalidMessage?: string; maxBytes?: number };
export type BinaryBodyOptions = { format: 'binary'; bytes: number };
export type BoundedBinaryBodyOptions = { format: 'binary'; maxBytes: number };
export type MultipartBodyOptions = { format: 'multipart'; maxBytes?: number };

/** Caps for parsed bodies, so one request cannot make the server buffer without limit. */
export const MAX_JSON_BYTES = 2_000_000;
export const MAX_MULTIPART_BYTES = 24 * 1024 * 1024;

/** Read the request body into memory, refusing more than `maxBytes` whether declared or streamed. */
async function readCapped(req: Request, maxBytes: number, tooLarge: string): Promise<Uint8Array> {
  const declared = Number(req.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > maxBytes) throw payloadTooLarge(tooLarge);
  if (!req.body) return new Uint8Array();
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      total += next.value.byteLength;
      if (total > maxBytes) throw payloadTooLarge(tooLarge);
      chunks.push(next.value);
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/** Byte-only ingress: never decode video bytes, and never buffer a whole chunk.
 * The caller must consume to completion before committing its write. Breaking
 * early cancels the transport; short, overlong and aborted bodies are errors.
 */
async function* binaryChunks(req: Request, bytes: number, exact = true): AsyncGenerator<Uint8Array> {
  if (!req.body) {
    if ((exact && bytes) || req.signal.aborted) throw badRequest('The chunk did not arrive whole. Try it again.');
    return;
  }
  const reader = req.body.getReader();
  let received = 0;
  const abort = () => { void reader.cancel().catch(() => {}); };
  req.signal.addEventListener('abort', abort, { once: true });
  try {
    while (true) {
      if (req.signal.aborted) throw badRequest('The chunk did not arrive whole. Try it again.');
      const next = await reader.read();
      if (req.signal.aborted) throw badRequest('The chunk did not arrive whole. Try it again.');
      if (next.done) break;
      if (next.value.byteLength > bytes - received) throw badRequest('The chunk was larger than promised. Try it again.');
      received += next.value.byteLength;
      yield next.value;
    }
    if (exact && received !== bytes) throw badRequest('The chunk did not arrive whole. Try it again.');
  } finally {
    req.signal.removeEventListener('abort', abort);
    // Cancellation is advisory; a broken sender must not hold the upload lock.
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** All inbound body decoding lives here, before any route can write its strings. */
export function readRequestBody(req: Request, options: BinaryBodyOptions): Promise<AsyncGenerator<Uint8Array>>;
export function readRequestBody(req: Request, options: BoundedBinaryBodyOptions): Promise<AsyncGenerator<Uint8Array>>;
export function readRequestBody(req: Request, options: MultipartBodyOptions): Promise<FormData>;
export function readRequestBody<T>(req: Request, options?: JsonBodyOptions): Promise<T>;
export async function readRequestBody(req: Request, options: JsonBodyOptions | BinaryBodyOptions | BoundedBinaryBodyOptions | MultipartBodyOptions = {}): Promise<unknown> {
  if ('format' in options) {
    if (options.format === 'binary') {
      const bytes = 'bytes' in options ? options.bytes : options.maxBytes;
      if (!Number.isSafeInteger(bytes) || bytes < 0) throw badRequest('A whole, nonnegative byte cap is required.');
      return binaryChunks(req, bytes, 'bytes' in options);
    }
    const maxBytes = options.maxBytes ?? MAX_MULTIPART_BYTES;
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw badRequest('A whole, nonnegative byte cap is required.');
    const bytes = await readCapped(req, maxBytes, 'that upload is too large');
    const contentType = req.headers.get('content-type');
    let form: FormData;
    try {
      if (!contentType) throw new Error('no content type');
      form = await new Response(bytes as unknown as BodyInit, { headers: { 'content-type': contentType } }).formData();
    } catch {
      throw badRequest('expected a multipart upload');
    }
    for (const [key, value] of form) {
      assertWellFormedJson([key, typeof value === 'string' ? value : value.name]);
    }
    return form;
  }
  const maxBytes = options.maxBytes ?? MAX_JSON_BYTES;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw badRequest('A whole, nonnegative byte cap is required.');
  const bytes = await readCapped(req, maxBytes, 'that request is too large');
  const raw = new TextDecoder().decode(bytes);
  let parsed: unknown;
  try {
    parsed = options.optional && !raw.trim() ? {} : JSON.parse(raw);
  } catch {
    throw badRequest(options.invalidMessage ?? 'expected a JSON body');
  }
  assertWellFormedJson(parsed);
  return parsed;
}
