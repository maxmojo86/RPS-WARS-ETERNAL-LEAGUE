import { BroadcastSpeakerId, CommentaryLine, CommentatorId } from '../../types/league';
import { ALL_BROADCAST_VOICES } from '../broadcast/punditEngine';
import { COMMENTATORS } from './types';

export interface SpeechCallbacks {
  onStart?: (speaker: CommentatorId, line: CommentaryLine) => void;
  onEnd?: (speaker: CommentatorId, line: CommentaryLine) => void;
  onFailure?: (reason: string) => void;
}

export interface SpeechEnqueueOptions {
  /**
   * Guaranteed lines (such as scheduled post-match victory calls and analyst
   * desk turns) are never dropped when the normal commentary queue is full and
   * cannot be evicted by live chatter.
   */
  guaranteed?: boolean;
  /**
   * Interrupts active speech and clears prior queued lines before queueing.
   */
  interrupt?: boolean;
}

export interface SpeechManagerOptions {
  /** Optional duration estimator override (primarily for deterministic testing). */
  estimateDurationMs?: (line: CommentaryLine) => number;
  /** Extra watchdog grace beyond estimated duration before forcing completion. */
  watchdogBufferMs?: number;
  /** Minimum visual hold when falling back mid-line after mute or TTS error. */
  minVisualFallbackMs?: number;
}

interface QueuedSpeechItem {
  line: CommentaryLine;
  guaranteed: boolean;
  sessionId: number;
}

const DEFAULT_WATCHDOG_BUFFER_MS = 2500;
const DEFAULT_MIN_VISUAL_FALLBACK_MS = 650;

export function defaultEstimateSpeechMs(line: CommentaryLine): number {
  return Math.max(2400, Math.min(6800, line.text.length * 46));
}

/**
 * Manages browser Speech Synthesis (TTS) for the 3 animated sports commentators.
 *
 * Guarantees:
 * - Preserves commentator voice profiles (pitch, rate, voice selection).
 * - Scheduled/guaranteed sequences (victory call + all 5 analyst turns) play
 *   strictly in speech-completion order and are never dropped by live queue limits.
 * - Speech synthesis errors or silent stalls fall back cleanly to visual timers
 *   without skipping subtitles or deadlocking the queue.
 * - Disabling voice mid-line cancels audio output while preserving the subtitle
 *   and completing the turn on remaining visual timing; re-enabling resumes
 *   audible commentary from the next line.
 * - Match/session isolation invalidates stale utterance callbacks and timers so
 *   commentary from previous fixtures can never continue into the next match.
 */
export class SpeechManager {
  private enabled = false; // User toggles audio on (browser autoplay policy friendly)
  private volume = 0.92;   // Independent operator commentary volume (0..1)
  private speaking = false;
  private queue: QueuedSpeechItem[] = [];
  private voices: SpeechSynthesisVoice[] = [];
  private callbacks: SpeechCallbacks = {};
  private estimateDurationMs: (line: CommentaryLine) => number;
  private watchdogBufferMs: number;
  private minVisualFallbackMs: number;

  private sessionId = 0;
  private activeItemId = 0;
  private activeTimer: ReturnType<typeof setTimeout> | null = null;
  private activeUtterance: SpeechSynthesisUtterance | null = null;
  private currentLine: CommentaryLine | null = null;
  private currentGuaranteed = false;
  private currentUsingTTS = false;
  private currentStartedAt = 0;
  private currentEstimatedMs = 0;

  constructor(callbacks?: SpeechCallbacks, options?: SpeechManagerOptions) {
    if (callbacks) this.callbacks = callbacks;
    this.estimateDurationMs =
      options?.estimateDurationMs ?? defaultEstimateSpeechMs;
    this.watchdogBufferMs =
      options?.watchdogBufferMs ?? DEFAULT_WATCHDOG_BUFFER_MS;
    this.minVisualFallbackMs =
      options?.minVisualFallbackMs ?? DEFAULT_MIN_VISUAL_FALLBACK_MS;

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

  public getSessionId(): number {
    return this.sessionId;
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setVolume(volume0to1: number): void {
    this.volume = Math.max(0, Math.min(1, volume0to1));
  }

  public getVolume(): number {
    return this.volume;
  }

  public isSpeaking(): boolean {
    return this.speaking;
  }

  public getCurrentLine(): CommentaryLine | null {
    return this.currentLine;
  }

  public getQueuedCount(): number {
    return this.queue.length;
  }

  /**
   * Returns an estimated remaining duration (ms) for the active line plus all
   * queued lines so broadcast countdowns stay aligned with spoken turns.
   */
  public getEstimatedRemainingMs(): number {
    let total = 0;
    if (this.speaking && this.currentLine) {
      const elapsed = Math.max(0, Date.now() - this.currentStartedAt);
      total += Math.max(this.minVisualFallbackMs, this.currentEstimatedMs - elapsed);
    }
    for (const item of this.queue) {
      total += this.estimateDurationMs(item.line);
    }
    return total;
  }

  /**
   * Toggles spoken Speech Synthesis output:
   * - Disabling during a spoken line stops browser audio WITHOUT clearing the
   *   subtitle or aborting the turn; the active turn finishes using remaining
   *   visual timing and advances naturally to the next queued line.
   * - Re-enabling preserves any currently displayed visual line and resumes
   *   audible Speech Synthesis starting from the next line.
   */
  public setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) return;
    this.enabled = enabled;

    if (!enabled && this.speaking && this.currentLine && this.currentUsingTTS) {
      // Transition active spoken line smoothly to visual timing while preserving subtitle
      const activeSession = this.sessionId;
      const activeItem = this.activeItemId;
      this.currentUsingTTS = false;
      this.clearActiveTimer();
      this.detachAndCancelUtterance();

      const elapsed = Math.max(0, Date.now() - this.currentStartedAt);
      const remainingMs = Math.max(
        this.minVisualFallbackMs,
        this.currentEstimatedMs - elapsed,
      );
      this.scheduleVisualCompletion(activeSession, activeItem, remainingMs);
    }
  }

  /**
   * Immediately cancels active speech, clears all queued lines and timers, and
   * advances the session token so no stale callbacks from a prior fixture can fire.
   */
  public resetSession(): number {
    this.sessionId += 1;
    this.activeItemId += 1;
    this.queue = [];
    this.clearActiveTimer();
    this.detachAndCancelUtterance();
    this.speaking = false;
    this.currentLine = null;
    this.currentGuaranteed = false;
    this.currentUsingTTS = false;
    this.currentStartedAt = 0;
    this.currentEstimatedMs = 0;
    return this.sessionId;
  }

  public clearQueue(): void {
    this.resetSession();
  }

  /**
   * Queues a single commentary line.
   * Guaranteed lines are never dropped even if the normal live queue is full.
   */
  public enqueue(line: CommentaryLine, options?: SpeechEnqueueOptions): void {
    const guaranteed = Boolean(options?.guaranteed);
    const interrupt = Boolean(options?.interrupt);

    if (interrupt) {
      this.interruptActiveAndClearQueue(guaranteed);
      this.queue.push({ line, guaranteed, sessionId: this.sessionId });
      this.processNext();
      return;
    }

    if (guaranteed) {
      // Never drop scheduled/guaranteed dialogue regardless of live queue depth
      this.queue.push({ line, guaranteed: true, sessionId: this.sessionId });
      if (!this.speaking) {
        this.processNext();
      }
      return;
    }

    // Normal live-match commentary: never interrupt or evict scheduled guaranteed dialogue
    const hasGuaranteedActiveOrQueued =
      this.currentGuaranteed || this.queue.some((item) => item.guaranteed);

    if (line.priority === 'urgent' && !hasGuaranteedActiveOrQueued) {
      this.interruptActiveAndClearQueue(false);
      this.queue.push({ line, guaranteed: false, sessionId: this.sessionId });
      this.processNext();
      return;
    }

    // Keep live chatter short while strictly preserving any guaranteed items
    const nonGuaranteedCount = this.queue.filter((item) => !item.guaranteed).length;
    if (nonGuaranteedCount >= 2) {
      if (line.priority === 'high' || line.priority === 'urgent') {
        this.queue = this.queue.filter((item) => item.guaranteed);
        this.queue.push({ line, guaranteed: false, sessionId: this.sessionId });
      } else {
        return;
      }
    } else {
      this.queue.push({ line, guaranteed: false, sessionId: this.sessionId });
    }

    if (!this.speaking) {
      this.processNext();
    }
  }

  /**
   * Queues an ordered multi-line sequence (e.g., victory call + all 5 analyst turns)
   * with guaranteed delivery and speech-completion-driven advancement.
   */
  public enqueueSequence(
    lines: CommentaryLine[],
    options?: { interrupt?: boolean; guaranteed?: boolean },
  ): void {
    if (lines.length === 0) return;

    const guaranteed = options?.guaranteed ?? true;

    if (options?.interrupt) {
      this.interruptActiveAndClearQueue(true);
    }

    for (const line of lines) {
      this.queue.push({
        line,
        guaranteed,
        sessionId: this.sessionId,
      });
    }

    if (!this.speaking) {
      this.processNext();
    }
  }

  private interruptActiveAndClearQueue(clearGuaranteedToo: boolean): void {
    this.activeItemId += 1;
    this.clearActiveTimer();
    this.detachAndCancelUtterance();

    const previousLine = this.currentLine;
    const wasSpeaking = this.speaking;
    this.speaking = false;
    this.currentLine = null;
    this.currentGuaranteed = false;
    this.currentUsingTTS = false;
    this.currentStartedAt = 0;
    this.currentEstimatedMs = 0;

    if (clearGuaranteedToo) {
      this.queue = [];
    } else {
      this.queue = this.queue.filter((item) => item.guaranteed);
    }

    if (wasSpeaking && previousLine) {
      this.callbacks.onEnd?.(previousLine.speaker, previousLine);
    }
  }

  private clearActiveTimer(): void {
    if (this.activeTimer !== null) {
      globalThis.clearTimeout(this.activeTimer);
      this.activeTimer = null;
    }
  }

  private detachAndCancelUtterance(): void {
    if (this.activeUtterance) {
      this.activeUtterance.onend = null;
      this.activeUtterance.onerror = null;
      this.activeUtterance = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore browser cancel quirk
      }
    }
  }

  private pickVoiceFor(voiceId: BroadcastSpeakerId): SpeechSynthesisVoice | null {
    if (this.voices.length === 0) return null;
    const enVoices = this.voices.filter((v) =>
      v.lang.toLowerCase().startsWith('en'),
    );
    const pool = enVoices.length > 0 ? enVoices : this.voices;

    if (voiceId === 'mara' || voiceId === 'celeste') {
      const female = pool.find((v) =>
        /samantha|victoria|karen|moira|zira|google us english|female/i.test(
          v.name,
        ),
      );
      if (female) return female;
      return pool[Math.min(1, pool.length - 1)];
    }
    if (voiceId === 'brix' || voiceId === 'gideon') {
      const deep = pool.find((v) =>
        /daniel|alex|david|fred|arthur|male/i.test(v.name),
      );
      if (deep) return deep;
      return pool[Math.min(2, pool.length - 1)];
    }
    if (voiceId === 'mike' || voiceId === 'tomas') {
      return pool[Math.min(3, pool.length - 1)] ?? pool[0];
    }
    return pool[0];
  }

  private scheduleVisualCompletion(
    expectedSession: number,
    expectedItem: number,
    delayMs: number,
  ): void {
    this.clearActiveTimer();
    this.activeTimer = globalThis.setTimeout(() => {
      this.completeCurrentItem(expectedSession, expectedItem);
    }, Math.max(0, delayMs));
  }

  private completeCurrentItem(
    expectedSession: number,
    expectedItem: number,
  ): void {
    // Reject any stale callback or timer from a cancelled/previous match
    if (
      expectedSession !== this.sessionId ||
      expectedItem !== this.activeItemId ||
      !this.speaking ||
      !this.currentLine
    ) {
      return;
    }

    const finishedLine = this.currentLine;
    this.clearActiveTimer();
    if (this.activeUtterance) {
      this.activeUtterance.onend = null;
      this.activeUtterance.onerror = null;
      this.activeUtterance = null;
    }
    this.speaking = false;
    this.currentLine = null;
    this.currentGuaranteed = false;
    this.currentUsingTTS = false;
    this.currentStartedAt = 0;
    this.currentEstimatedMs = 0;

    this.callbacks.onEnd?.(finishedLine.speaker, finishedLine);

    // Only advance if the onEnd callback did not reset the session
    if (expectedSession === this.sessionId && !this.speaking) {
      this.processNext();
    }
  }

  private processNext(): void {
    // Discard any stale queued entries from an older session
    while (this.queue.length > 0 && this.queue[0].sessionId !== this.sessionId) {
      this.queue.shift();
    }

    const nextItem = this.queue.shift();
    if (!nextItem) {
      this.speaking = false;
      this.currentLine = null;
      this.currentGuaranteed = false;
      this.currentUsingTTS = false;
      return;
    }

    const next = nextItem.line;
    const itemSession = this.sessionId;
    this.activeItemId += 1;
    const itemId = this.activeItemId;

    const estimatedMs = this.estimateDurationMs(next);
    this.speaking = true;
    this.currentLine = next;
    this.currentGuaranteed = nextItem.guaranteed;
    this.currentUsingTTS = false;
    this.currentStartedAt = Date.now();
    this.currentEstimatedMs = estimatedMs;

    this.callbacks.onStart?.(next.speaker, next);

    // Guard in case onStart reset the session
    if (itemSession !== this.sessionId || itemId !== this.activeItemId) {
      return;
    }

    const canSpeak =
      this.enabled &&
      typeof window !== 'undefined' &&
      'speechSynthesis' in window &&
      typeof SpeechSynthesisUtterance !== 'undefined';

    if (canSpeak && this.volume > 0.01) {
      try {
        const voiceKey: BroadcastSpeakerId = next.voiceId ?? next.speaker;
        const meta = ALL_BROADCAST_VOICES[voiceKey] ?? COMMENTATORS[next.speaker];
        const utter = new SpeechSynthesisUtterance(next.text);
        const voice = this.pickVoiceFor(voiceKey);
        if (voice) utter.voice = voice;
        utter.pitch = meta.voicePitch;
        utter.rate = meta.voiceRate;
        utter.volume = this.volume;

        this.activeUtterance = utter;
        this.currentUsingTTS = true;

        utter.onend = () => {
          if (
            itemSession !== this.sessionId ||
            itemId !== this.activeItemId ||
            !this.currentUsingTTS
          ) {
            return;
          }
          this.completeCurrentItem(itemSession, itemId);
        };

        utter.onerror = () => {
          if (
            itemSession !== this.sessionId ||
            itemId !== this.activeItemId ||
            !this.currentUsingTTS
          ) {
            return;
          }
          this.callbacks.onFailure?.('Web SpeechSynthesis utterance error; fell back to visual timer');
          // Speech synthesis failed: preserve subtitle and complete turn via visual timeout fallback
          this.currentUsingTTS = false;
          if (this.activeUtterance === utter) {
            this.activeUtterance.onend = null;
            this.activeUtterance.onerror = null;
            this.activeUtterance = null;
          }
          const elapsed = Math.max(0, Date.now() - this.currentStartedAt);
          const remainingMs = Math.max(
            this.minVisualFallbackMs,
            estimatedMs - elapsed,
          );
          this.scheduleVisualCompletion(itemSession, itemId, remainingMs);
        };

        window.speechSynthesis.speak(utter);

        // Watchdog timeout fallback in case browser speechSynthesis silently stalls
        this.clearActiveTimer();
        this.activeTimer = globalThis.setTimeout(() => {
          if (itemSession !== this.sessionId || itemId !== this.activeItemId) {
            return;
          }
          this.callbacks.onFailure?.('SpeechSynthesis silent stall watchdog triggered');
          this.detachAndCancelUtterance();
          this.completeCurrentItem(itemSession, itemId);
        }, estimatedMs + this.watchdogBufferMs);
        return;
      } catch {
        this.callbacks.onFailure?.('Synchronous SpeechSynthesis.speak exception');
        // Synchronous speechSynthesis.speak failure: fall back to visual timer
        this.currentUsingTTS = false;
        this.activeUtterance = null;
      }
    }

    // Visual-only commentator cadence (animates 3D commentators & subtitles when muted or headless)
    this.scheduleVisualCompletion(itemSession, itemId, estimatedMs);
  }
}
