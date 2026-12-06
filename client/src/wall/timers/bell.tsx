/**
 * The wall's own bell (run ISA burrow-wall-command-center, F8).
 *
 * A timer's ring is normally the Pi's: the voice service sounds it on its
 * speaker and the wall only draws the done card. A wall with no voice
 * assistant has no speaker to sound it, so the page rings it itself, with two
 * tones from the browser's own WebAudio (no file to serve, nothing stored).
 * It rings while the done card is up and not before, so it ends when the card
 * does: on STOP, on the feed's stop word, or at the alarm's own limit.
 *
 * It stays quiet whenever a voice assistant answers (`voice`), so a Pi that
 * rings its own alarm is never doubled.
 */
import { useEffect } from 'react';

/** How often the bell rings again while the alarm stands. */
const BELL_EVERY_MS = 3_000;

/** One chime: two tones, each with a short fade, so it carries without sounding like a machine. */
function chime(context: AudioContext): void {
  const at = context.currentTime;
  const gain = context.createGain();
  gain.connect(context.destination);
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(0.3, at + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.9);
  for (const [frequency, offset] of [[880, 0], [660, 0.18]] as const) {
    const tone = context.createOscillator();
    tone.type = 'sine';
    tone.frequency.setValueAtTime(frequency, at + offset);
    tone.connect(gain);
    tone.start(at + offset);
    tone.stop(at + offset + 0.9);
  }
}

/** The wall's bell while an alarm rings and no voice assistant is there to sound it. */
export function TimerBell({ ringing, voice }: { ringing: boolean; voice: boolean }): null {
  useEffect(() => {
    if (!ringing || voice) return undefined;
    // A browser without WebAudio simply has a quiet bell; the card still says what is done.
    const Audio = window.AudioContext;
    if (!Audio) return undefined;
    const context = new Audio();
    // The wall was tapped to set this timer, so the page may sound; a browser that still refuses stays quiet.
    void context.resume().catch(() => {});
    chime(context);
    const again = window.setInterval(() => chime(context), BELL_EVERY_MS);
    return () => {
      window.clearInterval(again);
      void context.close().catch(() => {});
    };
  }, [ringing, voice]);
  return null;
}
