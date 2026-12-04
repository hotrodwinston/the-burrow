/**
 * THE HOUSE ASSISTANT — the wall's "Ask" door.
 *
 * The old PAT door opened `ws://127.0.0.1:6055`, a Linux Voice Assistant
 * satellite that ships only as reference scripts: unless a household built that
 * hardware, the tile answered nothing. This module is the online replacement.
 *
 * It speaks ONE protocol — the OpenAI-compatible REST surface — so the same code
 * drives a fully local CPU stack (Ollama for chat, a faster-whisper server for
 * STT, Piper for TTS) or any hosted API, chosen purely by environment:
 *
 *   BURROW_ASSISTANT            `off` hides the door and refuses every route\n *   BURROW_ASSISTANT_URL        chat base, e.g. http://ollama:11434/v1
 *   BURROW_ASSISTANT_MODEL      default qwen2.5:3b
 *   BURROW_ASSISTANT_KEY        optional bearer token; local stacks need none
 *   BURROW_ASSISTANT_STT_URL    OpenAI-compatible /audio/transcriptions base
 *   BURROW_ASSISTANT_STT_MODEL  default Systran/faster-whisper-base
 *   BURROW_ASSISTANT_TTS_URL    OpenAI-compatible /audio/speech base
 *   BURROW_ASSISTANT_TTS_MODEL  default tts-1
 *   BURROW_ASSISTANT_VOICE      default alloy
 *
 * Voice is optional: without the STT/TTS bases the door still answers typed
 * questions, and `assistantStatus()` says so honestly.
 *
 * PRIVACY: the question and the answer are never logged, and no key or base URL
 * ever leaves this module in a response. A household's spoken question goes only
 * to the endpoints the household configured.
 */
import { HttpError, badRequest } from './lib/http.ts';

export type AssistantStatus = {
  /** Chat is configured and not switched off: the wall draws the Ask door. */
  configured: boolean;
  /** Speech-to-text and text-to-speech both have an endpoint. */
  voice: boolean;
};

export type ChatConfig = { base: string; model: string; key?: string };
export type VoiceConfig = {
  sttBase: string;
  sttModel: string;
  ttsBase: string | null;
  ttsModel: string;
  voice: string;
};

const DEFAULT_MODEL = 'qwen2.5:3b';
const DEFAULT_STT_MODEL = 'Systran/faster-whisper-base';
const DEFAULT_TTS_MODEL = 'tts-1';
const DEFAULT_VOICE = 'alloy';

/** The most a spoken question may carry; a kitchen sentence is far under this. */
export const MAX_AUDIO_BYTES = 8 * 1024 * 1024;
/** The most a typed question may carry. */
export const MAX_TEXT_CHARS = 2_000;
/** How long the chat may take before the wall gives up. */
export const CHAT_TIMEOUT_MS = 20_000;
/** Speech work (transcribe or synthesize) gets longer: a CPU Whisper is slow. */
export const SPEECH_TIMEOUT_MS = 60_000;

const CHAT_MAX_BYTES = 1_000_000;
const SPEECH_MAX_BYTES = 12_000_000;

const SYSTEM_PROMPT =
  'You are the family assistant on the kitchen wall. Answer briefly and plainly, in at most three short sentences. If you do not know something, say so instead of guessing.';

type FetchFn = typeof fetch;
let fetchImpl: FetchFn = fetch;

/** Tests point the module at a fake house; production never calls this. */
export function setAssistantFetch(next: FetchFn): void {
  fetchImpl = next;
}
export function resetAssistantFetch(): void {
  fetchImpl = fetch;
}

const OFF_VALUES = new Set(['off', 'false', '0', 'no', 'disabled']);

/**
 * The household's off switch. `BURROW_ASSISTANT=off` beats a configured
 * endpoint: no tile, no route, no outbound call. Unset means the door follows
 * whether an endpoint exists at all.
 */
export function assistantOff(env: Record<string, string | undefined> = process.env): boolean {
  const value = trimmed(env.BURROW_ASSISTANT)?.toLowerCase();
  return value !== undefined && OFF_VALUES.has(value);
}

const trimmed = (value: string | undefined): string | undefined => {
  const text = value?.trim();
  return text ? text : undefined;
};

/** Drop a trailing slash so `${base}${path}` never doubles it. */
const baseOf = (value: string): string => value.replace(/\/+$/, '');

/**
 * The chat endpoint. The documented variable wins; an existing OpenAI key is the
 * only fallback, so a household already using the Remembrall's AI can ask
 * questions without learning a second provider.
 */
export function assistantChatConfig(env: Record<string, string | undefined> = process.env): ChatConfig | null {
  if (assistantOff(env)) return null;
  const base = trimmed(env.BURROW_ASSISTANT_URL);
  const key = trimmed(env.BURROW_ASSISTANT_KEY);
  if (base) {
    return { base: baseOf(base), model: trimmed(env.BURROW_ASSISTANT_MODEL) ?? DEFAULT_MODEL, ...(key ? { key } : {}) };
  }
  const openAi = trimmed(env.BURROW_OPENAI_KEY) ?? trimmed(env.OPENAI_API_KEY);
  if (openAi) {
    return { base: 'https://api.openai.com/v1', model: trimmed(env.BURROW_ASSISTANT_MODEL) ?? 'gpt-4o-mini', key: openAi };
  }
  return null;
}

/** Speech is configured only when a transcription endpoint exists. */
export function assistantVoiceConfig(env: Record<string, string | undefined> = process.env): VoiceConfig | null {
  const sttBase = trimmed(env.BURROW_ASSISTANT_STT_URL);
  if (!sttBase) return null;
  const ttsBase = trimmed(env.BURROW_ASSISTANT_TTS_URL);
  return {
    sttBase: baseOf(sttBase),
    sttModel: trimmed(env.BURROW_ASSISTANT_STT_MODEL) ?? DEFAULT_STT_MODEL,
    ttsBase: ttsBase ? baseOf(ttsBase) : null,
    ttsModel: trimmed(env.BURROW_ASSISTANT_TTS_MODEL) ?? DEFAULT_TTS_MODEL,
    voice: trimmed(env.BURROW_ASSISTANT_VOICE) ?? DEFAULT_VOICE,
  };
}

/** What the wall's tile says, and whether the mic is worth drawing. */
export function assistantStatus(env: Record<string, string | undefined> = process.env): AssistantStatus {
  const chat = assistantChatConfig(env) !== null;
  const voice = chat && assistantVoiceConfig(env) !== null;
  return { configured: chat, voice };
}

function unavailable(): HttpError {
  return new HttpError(503, 'The assistant is not set up on this house.', 'assistant_unavailable');
}

function failed(what: string): HttpError {
  return new HttpError(502, `The assistant could not ${what} right now.`, 'assistant_failed');
}

/** Read a response body under a cap, so a hostile endpoint cannot exhaust memory. */
async function boundedText(response: Response, cap: number): Promise<string> {
  const length = Number(response.headers.get('content-length') ?? '');
  if (Number.isFinite(length) && length > cap) throw failed('answer');
  const text = await response.text();
  if (text.length > cap) throw failed('answer');
  return text;
}

async function boundedBytes(response: Response, cap: number): Promise<Uint8Array> {
  const length = Number(response.headers.get('content-length') ?? '');
  if (Number.isFinite(length) && length > cap) throw failed('speak');
  const buffer = await response.arrayBuffer();
  if (buffer.byteLength > cap) throw failed('speak');
  return new Uint8Array(buffer);
}

/** A typed question, answered. One short exchange; no history is kept. */
export async function askText(
  input: unknown,
  env: Record<string, string | undefined> = process.env,
): Promise<{ answer: string }> {
  if (typeof input !== 'string') throw badRequest('ask a question in words');
  const text = input.trim();
  if (!text) throw badRequest('ask a question in words');
  if (text.length > MAX_TEXT_CHARS) throw badRequest('that question is too long');

  const config = assistantChatConfig(env);
  if (!config) throw unavailable();

  let response: Response;
  try {
    response = await fetchImpl(`${config.base}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(config.key ? { authorization: `Bearer ${config.key}` } : {}),
      },
      body: JSON.stringify({
        model: config.model,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: text },
        ],
        max_tokens: 300,
        temperature: 0.4,
      }),
      signal: AbortSignal.timeout(CHAT_TIMEOUT_MS),
    });
  } catch {
    throw failed('answer');
  }
  if (!response.ok) throw failed('answer');

  let parsed: unknown;
  try {
    parsed = JSON.parse(await boundedText(response, CHAT_MAX_BYTES));
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw failed('answer');
  }

  const choices = (parsed as { choices?: unknown } | null)?.choices;
  const first = Array.isArray(choices) ? choices[0] : undefined;
  const content = (first as { message?: { content?: unknown } } | undefined)?.message?.content;
  if (typeof content !== 'string' || !content.trim()) throw failed('answer');
  return { answer: content.trim() };
}

/** A real audio container, judged by its first bytes — never by the filename. */
export function looksLikeAudio(bytes: Uint8Array): boolean {
  const at = (offset: number, ...values: number[]) =>
    values.every((value, index) => bytes[offset + index] === value);
  if (bytes.length < 12) return false;
  // WebM / Matroska
  if (at(0, 0x1a, 0x45, 0xdf, 0xa3)) return true;
  // Ogg
  if (at(0, 0x4f, 0x67, 0x67, 0x53)) return true;
  // WAV
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x41, 0x56, 0x45)) return true;
  // MP4 / M4A: "....ftyp"
  if (at(4, 0x66, 0x74, 0x79, 0x70)) return true;
  return false;
}

/**
 * A spoken question: transcribe, answer, and (when TTS is configured) speak the
 * answer back. The transcript is returned so the wall can show what it heard.
 */
export async function askAudio(
  bytes: Uint8Array,
  mime: string,
  env: Record<string, string | undefined> = process.env,
): Promise<{ transcript: string; answer: string; audio_base64?: string; audio_mime?: string }> {
  if (!bytes.length) throw badRequest('say something first');
  if (bytes.length > MAX_AUDIO_BYTES) throw badRequest('that recording is too long');
  if (!looksLikeAudio(bytes)) throw badRequest('that is not an audio recording');

  const chat = assistantChatConfig(env);
  const voice = assistantVoiceConfig(env);
  if (!chat) throw unavailable();
  if (!voice) throw new HttpError(503, 'This house has no speech recognition set up.', 'assistant_no_voice');

  // Speech may live on a different host than chat (a local Whisper server next to
  // a hosted chat API). Only the assistant's OWN key goes there: the OpenAI
  // fallback key must never be handed to another endpoint.
  const speechKey = trimmed(env.BURROW_ASSISTANT_KEY);

  const form = new FormData();
  form.append('model', voice.sttModel);
  form.append(
    'file',
    new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], {
      type: mime || 'application/octet-stream',
    }),
    mime.includes('ogg') ? 'question.ogg' : mime.includes('wav') ? 'question.wav' : 'question.webm',
  );

  let heard: Response;
  try {
    heard = await fetchImpl(`${voice.sttBase}/audio/transcriptions`, {
      method: 'POST',
      headers: speechKey ? { authorization: `Bearer ${speechKey}` } : {},
      body: form,
      signal: AbortSignal.timeout(SPEECH_TIMEOUT_MS),
    });
  } catch {
    throw failed('hear that');
  }
  if (!heard.ok) throw failed('hear that');

  let transcript: string;
  try {
    const parsed = JSON.parse(await boundedText(heard, CHAT_MAX_BYTES)) as { text?: unknown };
    transcript = typeof parsed.text === 'string' ? parsed.text.trim() : '';
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw failed('hear that');
  }
  if (!transcript) throw new HttpError(422, 'I did not catch that.', 'assistant_no_speech');

  const { answer } = await askText(transcript, env);
  if (!voice.ttsBase) return { transcript, answer };

  let spoken: Response;
  try {
    spoken = await fetchImpl(`${voice.ttsBase}/audio/speech`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(speechKey ? { authorization: `Bearer ${speechKey}` } : {}),
      },
      body: JSON.stringify({
        model: voice.ttsModel,
        voice: voice.voice,
        input: answer,
        response_format: 'mp3',
      }),
      signal: AbortSignal.timeout(SPEECH_TIMEOUT_MS),
    });
  } catch {
    // A house that can answer but not speak is still useful: hand back the words.
    return { transcript, answer };
  }
  if (!spoken.ok) return { transcript, answer };

  try {
    const audio = await boundedBytes(spoken, SPEECH_MAX_BYTES);
    return {
      transcript,
      answer,
      audio_base64: Buffer.from(audio).toString('base64'),
      audio_mime: spoken.headers.get('content-type') || 'audio/mpeg',
    };
  } catch {
    return { transcript, answer };
  }
}
