import { useEffect, useState } from "react";
import {
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Square,
  Volume2,
} from "lucide-react";
import { ttsController, type TtsState } from "../lib/tts";

const RATES = [0.75, 1, 1.25, 1.5, 1.75, 2];

export default function TtsPlayerBar() {
  const [tts, setTts] = useState<TtsState>(() => ttsController.getState());
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(() =>
    ttsController.getVoices()
  );

  useEffect(() => {
    const unsub = ttsController.subscribe(setTts);
    const refreshVoices = () => setVoices(ttsController.getVoices());
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.onvoiceschanged = refreshVoices;
    }
    return () => {
      unsub();
    };
  }, []);

  if (!tts.speaking && !tts.paused) return null;

  return (
    <div className="docrun-no-print docrun-popover fixed bottom-16 left-1/2 z-50 flex w-[min(94vw,36rem)] -translate-x-1/2 flex-col gap-1.5 rounded-2xl border border-sky-500/40 px-3.5 py-2.5 text-xs shadow-2xl backdrop-blur lg:bottom-9">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Volume2 className="h-3.5 w-3.5 shrink-0 text-sky-400" />
          <span className="truncate font-medium text-slate-100">
            {tts.label || "语音朗读"}
          </span>
          <span className="shrink-0 font-mono text-[10px] text-slate-400">
            {tts.chunkIndex + 1}/{Math.max(1, tts.totalChunks)}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => ttsController.stepChunk(-1)}
            disabled={tts.chunkIndex <= 0}
            className="rounded p-1 text-slate-300 hover:bg-slate-800 disabled:opacity-35"
            title="上一句"
          >
            <SkipBack className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => ttsController.togglePause()}
            className="rounded-md bg-sky-500/20 p-1.5 text-sky-300 hover:bg-sky-500/30"
            title={tts.paused ? "继续朗读" : "暂停朗读"}
          >
            {tts.paused ? (
              <Play className="h-3.5 w-3.5" />
            ) : (
              <Pause className="h-3.5 w-3.5" />
            )}
          </button>
          <button
            type="button"
            onClick={() => ttsController.stepChunk(1)}
            disabled={tts.chunkIndex + 1 >= tts.totalChunks}
            className="rounded p-1 text-slate-300 hover:bg-slate-800 disabled:opacity-35"
            title="下一句"
          >
            <SkipForward className="h-3.5 w-3.5" />
          </button>
          <select
            value={tts.rate}
            onChange={(e) => ttsController.setRate(Number(e.target.value))}
            className="rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 font-mono text-[10px] text-slate-200"
            title="语速"
          >
            {RATES.map((r) => (
              <option key={r} value={r}>
                {r}x
              </option>
            ))}
          </select>
          {voices.length > 0 && (
            <select
              value={tts.voiceURI}
              onChange={(e) => ttsController.setVoiceURI(e.target.value)}
              className="hidden max-w-[120px] truncate rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 text-[10px] text-slate-200 sm:block"
              title="朗读音色"
            >
              <option value="">自动音色</option>
              {voices.slice(0, 40).map((v) => (
                <option key={v.voiceURI} value={v.voiceURI}>
                  {v.name} ({v.lang})
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={() => ttsController.stop()}
            className="rounded p-1 text-slate-400 hover:bg-rose-500/20 hover:text-rose-300"
            title="停止朗读"
          >
            <Square className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {tts.currentText && (
        <p className="line-clamp-2 text-[11px] leading-relaxed text-slate-400">
          {tts.currentText}
        </p>
      )}
    </div>
  );
}
