import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AskButton, askButtonLine } from '../client/src/wall/ask/Ask.tsx';
import { Dock } from '../client/src/wall/home/Dock.tsx';
import {
  askAudio,
  askText,
  assistantStatus,
  looksLikeAudio,
  resetAssistantFetch,
  setAssistantFetch,
  MAX_TEXT_CHARS,
} from '../server/assistant.ts';
import { HttpError } from '../server/lib/http.ts';

const ENV = {
  BURROW_ASSISTANT_URL: 'http://ollama.local:11434/v1',
  BURROW_ASSISTANT_MODEL: 'qwen2.5:3b',
  BURROW_ASSISTANT_KEY: 'secret-token',
  BURROW_ASSISTANT_STT_URL: 'http://speaches.local:8000/v1',
  BURROW_ASSISTANT_STT_MODEL: 'Systran/faster-whisper-base',
  BURROW_ASSISTANT_TTS_URL: 'http://speaches.local:8000/v1',
  BURROW_ASSISTANT_TTS_MODEL: 'tts-1',
  BURROW_ASSISTANT_VOICE: 'alloy',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const webm = () => new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, 0, 0, 0, 0]);

afterEach(() => resetAssistantFetch());

describe('the house assistant is set up only when a chat endpoint exists', () => {
  test('nothing configured: off, with no voice', () => {
    expect(assistantStatus({})).toEqual({ configured: false, voice: false });
  });

  test('a chat endpoint alone answers typed questions but offers no microphone', () => {
    expect(assistantStatus({ BURROW_ASSISTANT_URL: 'http://house:11434/v1' }))
      .toEqual({ configured: true, voice: false });
  });

  test('speech needs both a transcription endpoint and a chat endpoint', () => {
    expect(assistantStatus({ BURROW_ASSISTANT_URL: 'http://house:11434/v1', BURROW_ASSISTANT_STT_URL: 'http://speech:8000/v1' }))
      .toEqual({ configured: true, voice: true });
    expect(assistantStatus({ BURROW_ASSISTANT_STT_URL: 'http://speech:8000/v1' }))
      .toEqual({ configured: false, voice: false });
  });

  test('an existing OpenAI key is the documented fallback, and neither it nor any base URL reaches the status', () => {
    const env = { BURROW_OPENAI_KEY: 'sk-none-of-your-business' };
    expect(assistantStatus(env)).toEqual({ configured: true, voice: false });
    const shown = JSON.stringify(assistantStatus(env));
    expect(shown).not.toContain('sk-none-of-your-business');
    expect(shown).not.toContain('openai.com');
  });
});

describe('the dock tile is honest about what it has', () => {
  test('its line follows the status, and never promises a service that is not configured', () => {
    expect(askButtonLine(null)).toBe('checking…');
    expect(askButtonLine({ configured: false, voice: false })).toBe('not set up');
    expect(askButtonLine({ configured: true, voice: false })).toBe('asks online');
    expect(askButtonLine({ configured: true, voice: true })).toBe('asks online · voice');
  });

  test('the tile renders as an Ask door before its status read, with no sheet and no microphone', () => {
    const html = renderToStaticMarkup(createElement(AskButton));
    expect(html).toContain('data-ask="button"');
    expect(html).toContain('<b>Ask</b>');
    expect(html).toContain('checking…');
    expect(html).not.toContain('data-ask="sheet"');
    expect(html).not.toContain('<b>PAT</b>');
  });
});

describe('a typed question', () => {
  test('calls the chat endpoint with the configured model, a bearer token only when set, and a bounded answer', async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    setAssistantFetch((async (input: RequestInfo | URL, init?: RequestInit) => {
      seen = { url: String(input), init: init ?? {} };
      return json({ choices: [{ message: { content: '  Dinner is at six.  ' } }] });
    }) as unknown as typeof fetch);

    const result = await askText('what time is dinner?', ENV);
    expect(result.answer).toBe('Dinner is at six.');
    expect(seen!.url).toBe('http://ollama.local:11434/v1/chat/completions');
    const headers = seen!.init.headers as Record<string, string>;
    expect(headers.authorization).toBe('Bearer secret-token');
    const body = JSON.parse(String(seen!.init.body));
    expect(body.model).toBe('qwen2.5:3b');
    expect(body.max_tokens).toBe(300);
    expect(body.messages.at(-1)).toEqual({ role: 'user', content: 'what time is dinner?' });
    expect(body.messages[0].role).toBe('system');
  });

  test('a local stack with no key sends no authorization header', async () => {
    let headers: Record<string, string> = {};
    setAssistantFetch((async (_input: RequestInfo | URL, init?: RequestInit) => {
      headers = init?.headers as Record<string, string>;
      return json({ choices: [{ message: { content: 'Yes.' } }] });
    }) as unknown as typeof fetch);
    await askText('is it cold?', { BURROW_ASSISTANT_URL: 'http://house:11434/v1' });
    expect(headers.authorization).toBeUndefined();
  });

  test('refuses empty, non-string and oversized questions before any request', async () => {
    let called = false;
    setAssistantFetch((async () => {
      called = true;
      return json({ choices: [] });
    }) as unknown as typeof fetch);
    for (const value of ['', '   ', null, 42, {}, 'x'.repeat(MAX_TEXT_CHARS + 1)]) {
      await expect(askText(value as unknown, ENV)).rejects.toBeInstanceOf(HttpError);
    }
    expect(called).toBe(false);
  });

  test('an unconfigured house answers 503 rather than calling anything', async () => {
    await expect(askText('hello', {})).rejects.toMatchObject({ status: 503 });
  });

  test('BURROW_ASSISTANT=off switches it off even with an endpoint and a key', () => {
    const env = { ...ENV, BURROW_OPENAI_KEY: 'sk-none-of-your-business', BURROW_ASSISTANT: 'off' };
    expect(assistantStatus(env)).toEqual({ configured: false, voice: false });
  });

  test('switched off, it refuses before any call leaves the house', async () => {
    let called = false;
    setAssistantFetch((async () => { called = true; return json({}); }) as unknown as typeof fetch);
    await expect(askText('hello', { ...ENV, BURROW_ASSISTANT: 'off' })).rejects.toMatchObject({ status: 503 });
    expect(called).toBe(false);
  });

  test('the dock draws its four doors when the assistant is off, and adds the Ask button with it on', () => {
    const off = renderToStaticMarkup(createElement(Dock, { onDoor: () => undefined, pat: null, ask: false }));
    expect(off.match(/data-wall-door=/g)).toHaveLength(4);
    expect(off).toContain('data-wall-door="grocery"');
    expect(off).not.toContain('wall-ask-button');
    const on = renderToStaticMarkup(createElement(Dock, { onDoor: () => undefined, pat: null, ask: true }));
    expect(on.match(/data-wall-door=/g)).toHaveLength(4);
    expect(on).toContain('wall-ask-button');
    const dockCss = readFileSync(new URL('../client/src/wall/wall.css', import.meta.url), 'utf8');
    expect(dockCss).toMatch(/\.wall-dock \{[^}]*height: 120px/);
    expect(dockCss).toMatch(/\.wall-door-slot \{[^}]*display: flex/);
    expect(dockCss).toMatch(/\.wall-door-slot > \* \{[^}]*flex: 1/);
  });

  test('a provider failure is a clean 502, never the provider body', async () => {
    setAssistantFetch((async () => new Response('boom: upstream trace', { status: 500 })) as unknown as typeof fetch);
    const failure = askText('hello', ENV).catch((error: unknown) => error);
    const error = await failure;
    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).status).toBe(502);
    expect(String((error as HttpError).message)).not.toContain('trace');
  });

  test('an answer that is not text is refused', async () => {
    setAssistantFetch((async () => json({ choices: [{ message: { content: '   ' } }] })) as unknown as typeof fetch);
    await expect(askText('hello', ENV)).rejects.toMatchObject({ status: 502 });
  });
});

describe('a spoken question', () => {
  test('transcribes with multipart, answers, then speaks — and hands back bytes as base64', async () => {
    const calls: string[] = [];
    setAssistantFetch((async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith('/audio/transcriptions')) {
        const form = init!.body as FormData;
        expect(form.get('model')).toBe('Systran/faster-whisper-base');
        expect(form.get('file')).toBeInstanceOf(Blob);
        return json({ text: 'what time is dinner' });
      }
      if (url.endsWith('/chat/completions')) {
        return json({ choices: [{ message: { content: 'At six.' } }] });
      }
      if (url.endsWith('/audio/speech')) {
        return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200, headers: { 'content-type': 'audio/mpeg' } });
      }
      throw new Error(`unexpected call ${url}`);
    }) as unknown as typeof fetch);

    const result = await askAudio(webm(), 'audio/webm', ENV);
    expect(result.transcript).toBe('what time is dinner');
    expect(result.answer).toBe('At six.');
    expect(result.audio_mime).toBe('audio/mpeg');
    expect(result.audio_base64).toBe(Buffer.from([1, 2, 3, 4]).toString('base64'));
    expect(calls).toEqual([
      'http://speaches.local:8000/v1/audio/transcriptions',
      'http://ollama.local:11434/v1/chat/completions',
      'http://speaches.local:8000/v1/audio/speech',
    ]);
  });

  test('a house with no TTS still answers in words', async () => {
    setAssistantFetch((async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/audio/transcriptions')) return json({ text: 'hello' });
      if (url.endsWith('/chat/completions')) return json({ choices: [{ message: { content: 'Hi.' } }] });
      throw new Error(`unexpected call ${url}`);
    }) as unknown as typeof fetch);
    const result = await askAudio(webm(), 'audio/webm', {
      BURROW_ASSISTANT_URL: ENV.BURROW_ASSISTANT_URL,
      BURROW_ASSISTANT_STT_URL: ENV.BURROW_ASSISTANT_STT_URL,
    });
    expect(result).toEqual({ transcript: 'hello', answer: 'Hi.' });
  });

  test('an OpenAI fallback key is never handed to a separate local speech endpoint', async () => {
    const seen: Record<string, string>[] = [];
    setAssistantFetch((async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      seen.push((init?.headers ?? {}) as Record<string, string>);
      if (url.endsWith('/audio/transcriptions')) return json({ text: 'hello' });
      if (url.endsWith('/chat/completions')) return json({ choices: [{ message: { content: 'Hi.' } }] });
      throw new Error(`unexpected call ${url}`);
    }) as unknown as typeof fetch);
    await askAudio(webm(), 'audio/webm', {
      BURROW_OPENAI_KEY: 'sk-local-never',
      BURROW_ASSISTANT_STT_URL: 'http://speech.local:8000/v1',
    });
    expect(seen[0]?.authorization).toBeUndefined();
    expect(seen[1]?.authorization).toBe('Bearer sk-local-never');
  });

  test('a body that is not a real audio container is refused before transcription', async () => {
    let called = false;
    setAssistantFetch((async () => {
      called = true;
      return json({ text: '' });
    }) as unknown as typeof fetch);
    await expect(askAudio(new Uint8Array([0x3c, 0x68, 0x74, 0x6d, 0x6c, 0x3e, 0, 0, 0, 0, 0, 0]), 'audio/webm', ENV))
      .rejects.toMatchObject({ status: 400 });
    expect(called).toBe(false);
  });

  test('the magic-byte check knows the containers the wall can record', () => {
    expect(looksLikeAudio(webm())).toBe(true);
    expect(looksLikeAudio(new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0, 0, 0, 0, 0, 0, 0, 0]))).toBe(true);
    expect(looksLikeAudio(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45]))).toBe(true);
    expect(looksLikeAudio(new Uint8Array([0, 0, 0, 0, 0x66, 0x74, 0x79, 0x70, 0, 0, 0, 0]))).toBe(true);
    expect(looksLikeAudio(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0, 0, 0, 0, 0, 0, 0, 0]))).toBe(false);
    expect(looksLikeAudio(new Uint8Array([0x1a, 0x45]))).toBe(false);
  });

  test('voice refuses a house with no transcription endpoint', async () => {
    await expect(askAudio(webm(), 'audio/webm', { BURROW_ASSISTANT_URL: ENV.BURROW_ASSISTANT_URL }))
      .rejects.toMatchObject({ status: 503 });
  });
});
