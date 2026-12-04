/**
 * THE WALL'S ASK DOOR — the online replacement for the local voice satellite.
 *
 * The tile used to open `ws://127.0.0.1:6055`, a satellite that ships only as
 * reference scripts. This one talks to the house's own OpenAI-compatible
 * endpoints through `/api/panel/assistant` (see `server/assistant.ts`), so a
 * fully local CPU stack and a hosted API behave the same here.
 *
 * The tile never claims more than it has: before the status read it says it is
 * checking, and with no endpoint configured it says "not set up" and names the
 * variable to set instead of offering a dead microphone.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import './ask.css';

const STATUS_URL = '/api/panel/assistant';
const ASK_URL = '/api/panel/assistant';
const VOICE_URL = '/api/panel/assistant/voice';

export type AskStatus = { configured: boolean; voice: boolean };
type Answer = { transcript?: string; answer: string; audio_base64?: string; audio_mime?: string };

export function askButtonLine(status: AskStatus | null): string {
  if (status === null) return 'checking…';
  if (!status.configured) return 'not set up';
  return status.voice ? 'asks online · voice' : 'asks online';
}

/** The dock's Ask door and the sheet it opens. */
export function AskButton() {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<AskStatus | null>(null);

  useEffect(() => {
    let live = true;
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(STATUS_URL, { signal: controller.signal });
        const body = (await response.json()) as AskStatus;
        if (live && response.ok) {
          setStatus({ configured: body?.configured === true, voice: body?.voice === true });
        } else if (live) {
          setStatus({ configured: false, voice: false });
        }
      } catch {
        if (live) setStatus({ configured: false, voice: false });
      }
    })();
    return () => {
      live = false;
      controller.abort();
    };
  }, []);

  return (
    <>
      <button
        type="button"
        className="wall-ask-button"
        data-ask="button"
        data-ask-status={status === null ? 'checking' : status.configured ? 'configured' : 'unconfigured'}
        aria-haspopup="dialog"
        aria-label={`Ask: ${askButtonLine(status)}`}
        onClick={() => setOpen(true)}
      >
        <span className="wall-ask-glyph" aria-hidden="true">
          <svg viewBox="0 0 48 48">
            <path d="M9 10h30v22H24l-9 7v-7H9z" />
            <path d="M17 19h14M17 25h9" />
          </svg>
        </span>
        <span className="wall-ask-words"><b>Ask</b><span>{askButtonLine(status)}</span></span>
      </button>
      {open ? <AskSheet status={status} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function AskSheet({ status, onClose }: { status: AskStatus | null; onClose: () => void }) {
  const [text, setText] = useState('');
  const [heard, setHeard] = useState('');
  const [answer, setAnswer] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [recording, setRecording] = useState(false);
  const [speak, setSpeak] = useState(true);

  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  /** True between pointerdown and pointerup: a hold-to-talk press. */
  const pointerHeld = useRef(false);
  /** True when a keyboard Enter/Space started the recording: a press that latches. */
  const latched = useRef(false);

  const stopSpeaking = useCallback(() => {
    audioRef.current?.pause();
    audioRef.current = null;
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) window.speechSynthesis.cancel();
  }, []);

  const stopTracks = useCallback(() => {
    for (const track of streamRef.current?.getTracks() ?? []) track.stop();
    streamRef.current = null;
  }, []);

  const close = useCallback(() => {
    pointerHeld.current = false;
    latched.current = false;
    abortRef.current?.abort();
    abortRef.current = null;
    if (recorderRef.current?.state === 'recording') recorderRef.current.stop();
    recorderRef.current = null;
    stopTracks();
    stopSpeaking();
    onClose();
  }, [onClose, stopSpeaking, stopTracks]);

  useEffect(() => {
    inputRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      // A sheet torn off the wall never leaves the microphone open.
      abortRef.current?.abort();
      pointerHeld.current = false;
      latched.current = false;
      if (recorderRef.current?.state === 'recording') recorderRef.current.stop();
      stopTracks();
      stopSpeaking();
    };
  }, [close, stopSpeaking, stopTracks]);

  const say = useCallback((result: Answer) => {
    if (!speak) return;
    if (result.audio_base64) {
      const audio = new Audio(`data:${result.audio_mime || 'audio/mpeg'};base64,${result.audio_base64}`);
      audioRef.current = audio;
      void audio.play().catch(() => undefined);
      return;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      const line = new SpeechSynthesisUtterance(result.answer);
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(line);
    }
  }, [speak]);

  const run = useCallback(async (body: BodyInit, content_type: string) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    setError('');
    setAnswer('');
    setHeard('');
    stopSpeaking();
    try {
      const response = await fetch(content_type === 'application/json' ? ASK_URL : VOICE_URL, {
        method: 'POST',
        headers: { 'content-type': content_type },
        body,
        signal: controller.signal,
      });
      const data = (await response.json().catch(() => ({}))) as Answer & { message?: string };
      if (!response.ok) {
        setError(data?.message || 'The assistant could not answer.');
        return;
      }
      if (data.transcript) setHeard(data.transcript);
      setAnswer(data.answer);
      say(data);
    } catch (cause) {
      if ((cause as { name?: string })?.name === 'AbortError') return;
      setError('The assistant could not be reached.');
    } finally {
      if (abortRef.current === controller) {
        setBusy(false);
        abortRef.current = null;
      }
    }
  }, [say, stopSpeaking]);

  const ask = useCallback(() => {
    const question = text.trim();
    if (!question || busy) return;
    void run(JSON.stringify({ text: question }), 'application/json');
  }, [busy, run, text]);

  const startRecording = useCallback(async () => {
    if (recording || busy || !status?.voice) return;
    setError('');
    stopSpeaking();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const mime = typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : '';
      const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      chunksRef.current = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size) chunksRef.current.push(event.data);
      };
      recorder.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: mime || 'audio/webm' });
        chunksRef.current = [];
        stopTracks();
        setRecording(false);
        if (blob.size) void run(blob, blob.type || 'audio/webm');
      };
      recorder.start();
      recorderRef.current = recorder;
      setRecording(true);
      // getUserMedia is async: the finger may already be up by the time the
      // recorder starts. A tap that is neither held nor latched stops at once.
      if (!pointerHeld.current && !latched.current) recorder.stop();
    } catch {
      stopTracks();
      setError('No microphone is available here.');
    }
  }, [busy, recording, run, status?.voice, stopSpeaking, stopTracks]);

  const stopRecording = useCallback(() => {
    if (recorderRef.current?.state === 'recording') recorderRef.current.stop();
  }, []);

  const voiceReady = status?.voice === true;

  return (
    <div className="wall-ask" role="dialog" aria-modal="true" aria-labelledby="wall-ask-title" data-ask="sheet">
      <div className="wall-ask-scrim" data-ask="scrim" onClick={close} />
      <div className="wall-ask-card">
        <header className="wall-ask-head">
          <h2 id="wall-ask-title">Ask</h2>
          <button type="button" className="wall-ask-close" aria-label="Close" onClick={close}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </header>

        {status !== null && !status.configured ? (
          <div className="wall-ask-setup" role="status">
            <p>The assistant is not set up yet.</p>
            <p>
              Point it at any OpenAI-compatible endpoint with <code>BURROW_ASSISTANT_URL</code>, and add
              {' '}<code>BURROW_ASSISTANT_STT_URL</code> / <code>BURROW_ASSISTANT_TTS_URL</code> for voice.
            </p>
          </div>
        ) : (
          <>
            <form
              className="wall-ask-form"
              onSubmit={(event) => {
                event.preventDefault();
                ask();
              }}
            >
              <input
                ref={inputRef}
                className="wall-ask-input"
                type="text"
                value={text}
                maxLength={2000}
                placeholder="Ask the house a question"
                aria-label="Your question"
                onChange={(event) => setText(event.target.value)}
                disabled={busy}
              />
              <button type="submit" className="wall-ask-send" disabled={busy || !text.trim()}>
                {busy ? 'Thinking…' : 'Ask'}
              </button>
              <button
                type="button"
                className="wall-ask-mic"
                data-recording={recording ? 'true' : 'false'}
                aria-pressed={recording}
                disabled={busy || !voiceReady}
                aria-label={voiceReady ? (recording ? 'Stop talking' : 'Talk your question') : 'Voice is not set up'}
                onPointerDown={(event) => {
                  if (event.pointerType === 'mouse' && event.button !== 0) return;
                  pointerHeld.current = true;
                  void startRecording();
                }}
                onPointerUp={() => {
                  pointerHeld.current = false;
                  latched.current = false;
                  stopRecording();
                }}
                onPointerLeave={() => {
                  pointerHeld.current = false;
                  latched.current = false;
                  stopRecording();
                }}
                onPointerCancel={() => {
                  pointerHeld.current = false;
                  latched.current = false;
                  stopRecording();
                }}
                onClick={(event) => {
                  // Keyboard activation has no press-and-hold: Enter or Space latches
                  // the recording on, and the next press stops it.
                  if (event.detail !== 0) return;
                  if (recording) {
                    latched.current = false;
                    stopRecording();
                  } else {
                    latched.current = true;
                    void startRecording();
                  }
                }}
              >
                {recording ? 'Listening…' : 'Talk'}
              </button>
            </form>

            <p className="wall-ask-hint">
              {voiceReady ? 'Type a question, or hold Talk and speak.' : 'Voice is not set up; typed questions still work.'}
            </p>

            {heard ? <p className="wall-ask-heard">“{heard}”</p> : null}
            {answer ? (
              <div className="wall-ask-answer" role="status">
                <p>{answer}</p>
                <div className="wall-ask-actions">
                  <button type="button" className="wall-ask-speak" onClick={() => say({ answer })}>Speak</button>
                  <label className="wall-ask-toggle">
                    <input type="checkbox" checked={speak} onChange={(event) => setSpeak(event.target.checked)} />
                    Speak answers
                  </label>
                </div>
              </div>
            ) : null}
            {error ? <p className="wall-ask-error" role="alert">{error}</p> : null}
          </>
        )}
      </div>
    </div>
  );
}
