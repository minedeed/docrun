/**
 * Browser / WebView SpeechSynthesis TTS manager with sentence chunking
 * (prevents WebKitGTK / Chromium long-utterance stall bug).
 */

export interface TtsState {
  supported: boolean;
  speaking: boolean;
  paused: boolean;
  label: string;
  rate: number;
  voiceURI: string;
  chunkIndex: number;
  totalChunks: number;
  currentText: string;
}

type TtsListener = (state: TtsState) => void;

const TTS_RATE_KEY = "docrun_tts_rate_v1";
const TTS_VOICE_KEY = "docrun_tts_voice_v1";

function splitIntoSpeechChunks(text: string): string[] {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (!cleaned) return [];
  const raw = cleaned
    .split(/(?<=[。！？；.!?;])\s+|(?<=[。！？；])/)
    .map((s) => s.trim())
    .filter(Boolean);
  const chunks: string[] = [];
  for (const seg of raw) {
    if (seg.length <= 220) {
      chunks.push(seg);
    } else {
      for (let i = 0; i < seg.length; i += 200) {
        chunks.push(seg.slice(i, i + 200));
      }
    }
  }
  return chunks;
}

function detectLikelyLang(text: string): string {
  const cjk = (text.match(/[\u4e00-\u9fff]/g) ?? []).length;
  return cjk >= Math.max(2, text.length * 0.08) ? "zh-CN" : "en-US";
}

class TtsController {
  private listeners = new Set<TtsListener>();
  private chunks: string[] = [];
  private genId = 0;
  private state: TtsState;

  constructor() {
    const supported =
      typeof window !== "undefined" && "speechSynthesis" in window;
    const savedRate =
      typeof localStorage !== "undefined"
        ? Number(localStorage.getItem(TTS_RATE_KEY) || "1")
        : 1;
    const savedVoice =
      typeof localStorage !== "undefined"
        ? localStorage.getItem(TTS_VOICE_KEY) || ""
        : "";
    this.state = {
      supported,
      speaking: false,
      paused: false,
      label: "",
      rate: Number.isFinite(savedRate) && savedRate >= 0.5 && savedRate <= 2.5 ? savedRate : 1,
      voiceURI: savedVoice,
      chunkIndex: 0,
      totalChunks: 0,
      currentText: "",
    };
  }

  subscribe(fn: TtsListener): () => void {
    this.listeners.add(fn);
    fn(this.state);
    return () => {
      this.listeners.delete(fn);
    };
  }

  getState(): TtsState {
    return this.state;
  }

  getVoices(): SpeechSynthesisVoice[] {
    if (!this.state.supported) return [];
    try {
      return window.speechSynthesis.getVoices();
    } catch {
      return [];
    }
  }

  private emit(patch: Partial<TtsState>) {
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn(this.state);
  }

  speak(text: string, label = "朗读") {
    if (!this.state.supported) return;
    const chunks = splitIntoSpeechChunks(text);
    if (chunks.length === 0) return;
    this.stop();
    this.chunks = chunks;
    this.emit({
      speaking: true,
      paused: false,
      label,
      chunkIndex: 0,
      totalChunks: chunks.length,
      currentText: chunks[0],
    });
    this.playChunk(0, ++this.genId);
  }

  private playChunk(idx: number, runGen: number) {
    if (runGen !== this.genId) return;
    if (idx < 0 || idx >= this.chunks.length) {
      this.stop();
      return;
    }
    const text = this.chunks[idx];
    this.emit({
      speaking: true,
      paused: false,
      chunkIndex: idx,
      currentText: text,
    });

    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.rate = this.state.rate;
      const voices = this.getVoices();
      const chosen =
        voices.find((v) => v.voiceURI === this.state.voiceURI) ??
        voices.find((v) =>
          v.lang.toLowerCase().startsWith(detectLikelyLang(text).slice(0, 2))
        );
      if (chosen) {
        u.voice = chosen;
        u.lang = chosen.lang;
      } else {
        u.lang = detectLikelyLang(text);
      }
      u.onend = () => {
        if (runGen !== this.genId) return;
        if (idx + 1 < this.chunks.length) {
          this.playChunk(idx + 1, runGen);
        } else {
          this.emit({ speaking: false, paused: false, currentText: "" });
        }
      };
      u.onerror = () => {
        if (runGen !== this.genId) return;
        this.emit({ speaking: false, paused: false });
      };
      window.speechSynthesis.speak(u);
    } catch {
      this.emit({ speaking: false, paused: false });
    }
  }

  togglePause() {
    if (!this.state.supported || !this.state.speaking) return;
    try {
      if (this.state.paused) {
        window.speechSynthesis.resume();
        this.emit({ paused: false });
      } else {
        window.speechSynthesis.pause();
        this.emit({ paused: true });
      }
    } catch {
      // Fallback for engines where pause/resume is unsupported
      if (this.state.paused) {
        this.playChunk(this.state.chunkIndex, ++this.genId);
      } else {
        this.genId++;
        window.speechSynthesis.cancel();
        this.emit({ paused: true });
      }
    }
  }

  stepChunk(delta: number) {
    if (!this.state.supported || this.chunks.length === 0) return;
    const next = Math.min(
      this.chunks.length - 1,
      Math.max(0, this.state.chunkIndex + delta)
    );
    this.playChunk(next, ++this.genId);
  }

  setRate(rate: number) {
    const clamped = Math.min(2.5, Math.max(0.5, Number(rate.toFixed(2))));
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(TTS_RATE_KEY, String(clamped));
    }
    this.emit({ rate: clamped });
    if (this.state.speaking && !this.state.paused) {
      this.playChunk(this.state.chunkIndex, ++this.genId);
    }
  }

  setVoiceURI(voiceURI: string) {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(TTS_VOICE_KEY, voiceURI);
    }
    this.emit({ voiceURI });
    if (this.state.speaking && !this.state.paused) {
      this.playChunk(this.state.chunkIndex, ++this.genId);
    }
  }

  stop() {
    this.genId++;
    if (this.state.supported) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
    this.chunks = [];
    this.emit({
      speaking: false,
      paused: false,
      chunkIndex: 0,
      totalChunks: 0,
      currentText: "",
    });
  }
}

export const ttsController = new TtsController();
