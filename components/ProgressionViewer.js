"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import PianoKeyboard from "./PianoKeyboard";
import {
  normalizePC,
  voiceChord,
  midiToName,
  suggestRightHandFingering,
  chooseRange,
} from "@/lib/music";

export default function ProgressionViewer({ idea }) {
  const steps = idea?.progression ?? [];
  const [idx, setIdx] = useState(0);
  const [playing, setPlaying] = useState(false);
  const timerRef = useRef(null);

  // Voice-leading: convert pitch-class notes to midis across the whole progression
  const voiced = useMemo(() => {
    const out = [];
    let prev = null;
    for (const step of steps) {
      const pcs = (step.notes || []).map(normalizePC);
      const midis = voiceChord(pcs, prev, { anchor: 60 });
      out.push({ ...step, midis });
      prev = midis;
    }
    return out;
  }, [steps]);

  const current = voiced[idx] ?? { chord: "", notes: [], midis: [] };
  const range = useMemo(
    () => chooseRange(current.midis.length ? current.midis : [60]),
    [current]
  );
  const fingering = suggestRightHandFingering(current.midis);
  const durationMs = Math.max(
    300,
    Math.round((current.duration_bars ?? 1) * 2000)
  );

  useEffect(() => {
    if (!playing) return;
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      setIdx((i) => (i + 1) % voiced.length);
    }, durationMs);
    return () => clearTimeout(timerRef.current);
  }, [playing, idx, durationMs, voiced.length]);

  // Optional: simple web-audio blip
  function pingNotes(midis) {
    try {
      const ac = new (window.AudioContext || window.webkitAudioContext)();
      midis.forEach((m, k) => {
        const osc = ac.createOscillator();
        const g = ac.createGain();
        osc.type = "sine";
        osc.frequency.value = 440 * Math.pow(2, (m - 69) / 12);
        g.gain.value = 0.0008; // very soft
        osc.connect(g).connect(ac.destination);
        const t0 = ac.currentTime + 0.02 * k; // tiny spread
        osc.start(t0);
        osc.stop(t0 + 0.4);
      });
    } catch {}
  }

  return (
    <div className="space-y-4">
      <header className="space-y-1">
        <h3 className="text-lg font-semibold">{idea?.title || "Idea"}</h3>
        <div className="text-sm text-neutral-400">
          Key: {idea?.key || "—"}
          {idea?.tempo_bpm ? ` — ${Math.round(idea.tempo_bpm)} bpm` : ""}
        </div>
      </header>

      <div className="flex items-center gap-2">
        <button
          onClick={() => setIdx((i) => (i - 1 + voiced.length) % voiced.length)}
          className="rounded bg-white/10 px-3 py-1 hover:bg-white/20"
        >
          Prev
        </button>
        <button
          onClick={() => setPlaying((p) => !p)}
          className="rounded bg-white/10 px-3 py-1 hover:bg-white/20"
        >
          {playing ? "Pause" : "Play"}
        </button>
        <button
          onClick={() => {
            setPlaying(false);
            setIdx((i) => (i + 1) % voiced.length);
            pingNotes(current.midis);
          }}
          className="rounded bg-white/10 px-3 py-1 hover:bg-white/20"
        >
          Next
        </button>
        <div className="ml-4 text-sm text-neutral-400">
          Step {idx + 1} / {voiced.length}
        </div>
      </div>

      <div className="overflow-x-auto rounded border border-neutral-700 p-3">
        <PianoKeyboard range={range} activeMidis={current.midis} />
      </div>

      <div className="rounded border border-neutral-700 p-3">
        <div className="font-mono">Chord: {current.chord || "—"}</div>
        <div className="text-sm text-neutral-300">
          Notes: {Array.isArray(current.notes) ? current.notes.join(", ") : "—"}
        </div>
        <div className="text-sm text-neutral-300">
          Voicing: {current.midis.map(midiToName).join(", ")}
        </div>
        <div className="text-sm text-neutral-300">
          Suggested right-hand fingering: {fingering.join("-")}
        </div>
        <div className="text-xs text-neutral-500">
          duration_bars: {current.duration_bars ?? 1}
        </div>
      </div>
    </div>
  );
}
