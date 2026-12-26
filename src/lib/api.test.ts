import { describe, it, expect } from 'vitest';
import { Hono } from 'hono';
import { jsonBody, optionalJsonBody, MAX_JSON_BODY_BYTES } from '@/lib/api';
import { AppError } from '@/lib/errors';

/** Echoes what the reader made of the request: its result, or the error's status. */
const probe = new Hono().post('/:reader', async (c) => {
  const declared = c.req.header('content-length') ?? null;
  const read = c.req.param('reader') === 'optional' ? optionalJsonBody : jsonBody;
  try {
    return c.json({ declared, body: await read(c) });
  } catch (err) {
    if (!(err instanceof AppError)) throw err;
    return c.json({ declared, code: err.code, message: err.message }, err.status as 400);
  }
});

/** Send `text` as a stream, so the request carries no Content-Length. */
async function send(text: string, reader: 'required' | 'optional' = 'required'): Promise<Record<string, unknown>> {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });
  const init: RequestInit & { duplex: 'half' } = { method: 'POST', body: stream, duplex: 'half' };
  const res = await probe.request(new Request(`http://test/${reader}`, init));
  return { status: res.status, ...((await res.json()) as Record<string, unknown>) };
}

/** A JSON object of exactly `bytes` ASCII bytes. */
const objectOfSize = (bytes: number): string => `{"a":"${'x'.repeat(bytes - 8)}"}`;

describe('jsonBody', () => {
  it('refuses an oversized body that declares no length', async () => {
    const res = await send(objectOfSize(MAX_JSON_BODY_BYTES + 1));
    expect(res).toMatchObject({ declared: null, status: 413, code: 'PAYLOAD_TOO_LARGE' });
  });

  it('counts bytes, not characters', async () => {
    // Two bytes per 'é': under the cap in characters, over it in bytes.
    const text = `{"a":"${'é'.repeat(MAX_JSON_BODY_BYTES / 2)}"}`;
    expect(text.length).toBeLessThan(MAX_JSON_BODY_BYTES);
    expect(await send(text)).toMatchObject({ status: 413, code: 'PAYLOAD_TOO_LARGE' });
  });

  it('parses a body exactly at the cap', async () => {
    const res = await send(objectOfSize(MAX_JSON_BODY_BYTES));
    expect(res).toMatchObject({ declared: null, status: 200 });
    expect((res.body as { a: string }).a).toHaveLength(MAX_JSON_BODY_BYTES - 8);
  });

  it('refuses invalid or empty JSON', async () => {
    for (const text of ['{oops', '']) {
      expect(await send(text), text).toMatchObject({
        status: 400,
        message: 'Request body must be valid JSON.',
      });
    }
  });

  it('refuses JSON that is not an object', async () => {
    for (const text of ['[1]', 'null', '3']) {
      expect(await send(text), text).toMatchObject({
        status: 400,
        message: 'Request body must be a JSON object.',
      });
    }
  });
});

describe('optionalJsonBody', () => {
  it('reads an empty body as no fields, and a real one as jsonBody does', async () => {
    expect(await send('', 'optional')).toMatchObject({ status: 200, body: {} });
    expect(await send('{"publish":false}', 'optional')).toMatchObject({ status: 200, body: { publish: false } });
  });

  it('never mistakes a malformed or oversized body for an absent one', async () => {
    expect(await send('{"publish": fals', 'optional')).toMatchObject({ status: 400 });
    expect(await send(objectOfSize(MAX_JSON_BODY_BYTES + 1), 'optional')).toMatchObject({ status: 413 });
  });
});
