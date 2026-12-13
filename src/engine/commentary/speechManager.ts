import { CommentaryLine, CommentatorId } from '../../types/league';
import { COMMENTATORS } from './types';

export interface SpeechCallbacks {
  onStart?: (speaker: CommentatorId, line: CommentaryLine) => void;
  onEnd?: (speaker: CommentatorId, line: CommentaryLine) => void;
}

/**
 * Manages browser Speech Synthesis (TTS) for the 3 animated sports commentators.
 * Assigns distinct voice profiles, handles queue prioritization, and falls back
 * gracefully when voices are muted or unavailable.
 */
export class SpeechManager {
  private enabled = false; // User toggles audio on (browser autoplay policy friendly)
  private speaking = false;
  private queue: CommentaryLine[] = [];
  private voices: SpeechSynthesisVoice[] = [];
  private callbacks: SpeechCallbacks = {};
  private fallbackTimer: ReturnType<typeof setTimeout> | null = null;
  private currentLine: CommentaryLine | null = null;

  constructor(callbacks?: SpeechCallbacks) {
    if (callbacks) this.callbacks = callbacks;
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      const loadVoices = () => {
        this.voices = window.speechSynthesis.getVoices();
      };
      loadVoices();
      window.speechSynthesis.onvoiceschanged = loadVoices;
    }
  }

  public setCallbacks(callbacks: SpeechCallbacks): void {
    this.callbacks = callbacks;
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.stopSpeechOnly();
    }
  }

  public clearQueue(): void {
    this.queue = [];
    this.stopSpeechOnly();
  }

  private stopSpeechOnly(): void {
    if (this.fallbackTimer !== null) {
      globalThis.clearTimeout(this.fallbackTimer);
      this.fallbackTimer = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore browser cancel quirk
      }
    }
    if (this.speaking && this.currentLine) {
      const finished = this.currentLine;
      this.speaking = false;
      this.currentLine = null;
      this.callbacks.onEnd?.(finished.speaker, finished);
    }
  }

  public enqueue(line: CommentaryLine): void {
    // Urgent calls interrupt normal chatter so live broadcast stays snappy
    if (line.priority === 'urgent') {
      this.queue = [line];
      this.stopSpeechOnly();
      this.processNext();
      return;
    }

    // Keep queue short so commentary never falls far behind live action
    if (this.queue.length >= 2) {
      if (line.priority === 'high') {
        this.queue = [line];
      } else {
        return;
      }
    } else {
      this.queue.push(line);
    }

    if (!this.speaking) {
      this.processNext();
    }
  }

  private pickVoiceFor(speaker: CommentatorId): SpeechSynthesisVoice | null {
    if (this.voices.length === 0) return null;
    const enVoices = this.voices.filter((v) => v.lang.toLowerCase().startsWith('en'));
    const pool = enVoices.length > 0 ? enVoices : this.voices;

    if (speaker === 'mara') {
      const female = pool.find((v) =>
        /samantha|victoria|karen|moira|zira|google us english|female/i.test(v.name),
      );
      if (female) return female;
      return pool[Math.min(1, pool.length - 1)];
    }
    if (speaker === 'brix') {
      const deep = pool.find((v) =>
        /daniel|alex|david|fred|arthur|male/i.test(v.name),
      );
      if (deep) return deep;
      return pool[Math.min(2, pool.length - 1)];
    }
    return pool[0];
  }

  private processNext(): void {
    const next = this.queue.shift();
    if (!next) {
      this.speaking = false;
      this.currentLine = null;
      return;
    }

    this.speaking = true;
    this.currentLine = next;
    this.callbacks.onStart?.(next.speaker, next);

    const estimatedMs = Math.max(2400, Math.min(6800, next.text.length * 46));

    const canSpeak =
      this.enabled &&
      typeof window !== 'undefined' &&
      'speechSynthesis' in window &&
      typeof SpeechSynthesisUtterance !== 'undefined';

    if (canSpeak) {
      try {
        const meta = COMMENTATORS[next.speaker];
        const utter = new SpeechSynthesisUtterance(next.text);
        const voice = this.pickVoiceFor(next.speaker);
        if (voice) utter.voice = voice;
        utter.pitch = meta.voicePitch;
        utter.rate = meta.voiceRate;
        utter.volume = 0.92;

        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          if (this.fallbackTimer !== null) {
            globalThis.clearTimeout(this.fallbackTimer);
            this.fallbackTimer = null;
          }
          this.speaking = false;
          this.currentLine = null;
          this.callbacks.onEnd?.(next.speaker, next);
          this.processNext();
        };

        utter.onend = finish;
        utter.onerror = finish;
        window.speechSynthesis.speak(utter);

        // Safety watchdog in case a browser stalls onend
        this.fallbackTimer = globalThis.setTimeout(finish, estimatedMs + 2500);
        return;
      } catch {
        // Fallback to timed visual speaking animation
      }
    }

    // Visual-only commentator cadence (animates 3D commentators & subtitles even when muted)
    this.fallbackTimer = globalThis.setTimeout(() => {
      this.fallbackTimer = null;
      this.speaking = false;
      this.currentLine = null;
      this.callbacks.onEnd?.(next.speaker, next);
      this.processNext();
    }, estimatedMs);
  }
}
