"use client";

import { useMemo, useRef, useState } from "react";
import { getAudioContext, playInstrumentTone } from "./audio";
import { midiToFrequency, noteNameToMidiSafe } from "./music";

function parseBeatsPerBar(timeSignature) {
  const raw = String(timeSignature || "4/4");
  const [n] = raw.split("/");
  const beats = Number(n);
  return Number.isFinite(beats) && beats > 0 ? beats : 4;
}

function buildChordTimeline(structure) {
  // Produces [{ globalBar, symbol, tones: ["C4",...]}].
  // Supports two input conventions:
  // - Global bars: chord.bar is 1..totalBars
  // - Local bars: chord.bar is 1..section.bars
  const sections = Array.isArray(structure) ? structure : [];

  const barsLookGlobal = (() => {
    for (const section of sections) {
      const bars = Number(section?.bars) || 0;
      const chords = Array.isArray(section?.chords) ? section.chords : [];
      for (const c of chords) {
        const b = Number(c?.bar);
        if (!Number.isFinite(b)) continue;
        if (bars > 0 && b > bars) return true;
      }
    }
    return false;
  })();

  let barOffset = 0;
  const timeline = [];
  for (const section of sections) {
    const chords = Array.isArray(section?.chords) ? section.chords : [];
    for (const c of chords) {
      const barNum = Number(c?.bar) || 1;
      const globalBar = barsLookGlobal ? barNum : barOffset + barNum;
      timeline.push({ globalBar, symbol: c?.symbol, tones: c?.tones || [] });
    }
    barOffset += Number(section?.bars) || 0;
  }

  timeline.sort((a, b) => a.globalBar - b.globalBar);
  return timeline;
}

function buildChordEvents(structure, beatsPerBar) {
  const timeline = buildChordTimeline(structure);
  return timeline
    .map((c) => {
      const tBeats = (Math.max(1, Number(c.globalBar) || 1) - 1) * beatsPerBar;
      const midis = (c.tones || [])
        .map((t) => noteNameToMidiSafe(t))
        .filter((m) => Number.isFinite(m));
      return {
        tBeats,
        durBeats: beatsPerBar,
        midis,
        velocity: 0.7,
        symbol: c.symbol,
      };
    })
    .sort((a, b) => a.tBeats - b.tBeats);
}

function normalizeSongChordEvents(chordEvents, beatsPerBar) {
  const bpb = Number(beatsPerBar) || 4;
  const list = Array.isArray(chordEvents) ? chordEvents : [];
  return list
    .map((e) => {
      const tBeats = Number(e?.tBeats);
      const durBeats = Number(e?.durBeats);
      const tones = Array.isArray(e?.tones) ? e.tones : [];
      const midis = tones
        .map((t) => noteNameToMidiSafe(t))
        .filter((m) => Number.isFinite(m));

      return {
        tBeats: Number.isFinite(tBeats) ? tBeats : 0,
        durBeats: Number.isFinite(durBeats) ? Math.max(0.05, durBeats) : bpb,
        midis,
        velocity: Math.min(1, Math.max(0.1, Number(e?.velocity) || 0.7)),
        symbol: String(e?.symbol || ""),
      };
    })
    .filter((e) => Number.isFinite(e.tBeats) && Number.isFinite(e.durBeats) && e.durBeats > 0)
    .sort((a, b) => a.tBeats - b.tBeats);
}

function findChordAtBeat(chordEvents, beat) {
  const now = Number(beat);
  const list = Array.isArray(chordEvents) ? chordEvents : [];
  if (!Number.isFinite(now) || !list.length) return null;

  // Prefer the chord whose window contains now.
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const e = list[i];
    if (!Number.isFinite(e?.tBeats) || !Number.isFinite(e?.durBeats)) continue;
    if (e.tBeats <= now && now < e.tBeats + e.durBeats) return e;
  }

  // Otherwise fall back to the last chord that started before now.
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const e = list[i];
    if (!Number.isFinite(e?.tBeats)) continue;
    if (e.tBeats <= now) return e;
  }

  return list[0] || null;
}

function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}

function stringHash32(s) {
  // FNV-1a 32-bit
  const str = String(s ?? "");
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function rand() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export default function SongPlayer({ song, track, selectionMidis = [], humanize = 0, children }) {
  const [isPlaying, setIsPlaying] = useState(false);
  const [beat, setBeat] = useState(0);

  const rafRef = useRef(null);
  const startMsRef = useRef(0);
  const audioStartTimeRef = useRef(0);
  const lastMelodyIdxRef = useRef(-1);
  const lastBassIdxRef = useRef(-1);
  const lastChordIdxRef = useRef(-1);

  const tempo = Number(song?.tempoBpm) || 100;
  const beatsPerBar = parseBeatsPerBar(song?.timeSignature);

  const humanizeAmt = clamp(Number(humanize) || 0, 0, 10);
  const humanizeT = humanizeAmt / 10;
  const maxJitterSec = 0.025 * humanizeT; // up to ±25ms
  const gainVar = 0.14 * humanizeT; // up to ±14%

  const melodyEvents = useMemo(() => {
    const list = song?.melody;
    return (Array.isArray(list) ? list : [])
      .map((e) => ({
        tBeats: Number(e.tBeats) || 0,
        durBeats: Math.max(0.05, Number(e.durBeats) || 0.25),
        midi: Number(e.midi) || 60,
        velocity: Math.min(1, Math.max(0.1, Number(e.velocity) || 0.7)),
      }))
      .sort((a, b) => a.tBeats - b.tBeats);
  }, [song]);

  const bassEvents = useMemo(() => {
    const list = song?.bass;
    return (Array.isArray(list) ? list : [])
      .map((e) => ({
        tBeats: Number(e.tBeats) || 0,
        durBeats: Math.max(0.05, Number(e.durBeats) || 0.25),
        midi: Number(e.midi) || 40,
        velocity: Math.min(1, Math.max(0.1, Number(e.velocity) || 0.75)),
      }))
      .sort((a, b) => a.tBeats - b.tBeats);
  }, [song]);

  const chordTimeline = useMemo(
    () => buildChordTimeline(song?.structure || []),
    [song]
  );

  const chordEvents = useMemo(() => {
    if (Array.isArray(song?.chordEvents) && song.chordEvents.length) {
      return normalizeSongChordEvents(song.chordEvents, beatsPerBar);
    }
    return buildChordEvents(song?.structure || [], beatsPerBar);
  }, [song, beatsPerBar]);

  const currentBar = useMemo(() => {
    return Math.max(1, Math.floor(beat / beatsPerBar) + 1);
  }, [beat, beatsPerBar]);

  const activeMidis = useMemo(() => {
    // If we're not playing, highlight the current selection (learning mode).
    if (!isPlaying) return Array.isArray(selectionMidis) ? selectionMidis : [];

    const now = beat;
    const active = [];

    const shouldMelody = track === "melody" || track === "all";
    const shouldBass = track === "bass" || track === "all";
    const shouldChords = track === "chords" || track === "all";

    if (shouldMelody) {
      for (const e of melodyEvents) {
        if (e.tBeats <= now && now < e.tBeats + e.durBeats) active.push(e.midi);
      }
    }

    if (shouldBass) {
      for (const e of bassEvents) {
        if (e.tBeats <= now && now < e.tBeats + e.durBeats) active.push(e.midi);
      }
    }

    if (shouldChords) {
      const chord = findChordAtBeat(chordEvents, now);
      for (const m of Array.isArray(chord?.midis) ? chord.midis : []) {
        if (Number.isFinite(m)) active.push(m);
      }
    }

    return active;
  }, [beat, track, chordEvents, melodyEvents, bassEvents, selectionMidis, isPlaying]);

  function normalizeKind(kind) {
    const k = String(kind || "").toLowerCase();
    if (k === "chords" || k === "melody" || k === "bass") return k;
    // "all" (or unknown) auditions should default to a neutral lead.
    return "melody";
  }

  function audition(midis, kind = track) {
    const mids = Array.isArray(midis) ? midis.filter((m) => Number.isFinite(m)) : [];
    if (!mids.length) return;

    const ctx = getAudioContext();
    if (!ctx) return;
    ctx.resume?.();

    const startTime = ctx.currentTime + 0.02;
    const durMs = 850;

    const inst = normalizeKind(kind);

    const perNoteGain = 0.12 / Math.sqrt(mids.length);
    for (const midi of mids) {
      playInstrumentTone({
        ctx,
        instrument: inst,
        frequency: midiToFrequency(midi),
        startTime,
        durationMs: durMs,
        gain: perNoteGain,
      });
    }
  }

  function stop() {
    setIsPlaying(false);
    setBeat(0);
    lastMelodyIdxRef.current = -1;
    lastBassIdxRef.current = -1;
    lastChordIdxRef.current = -1;
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
  }

  function start() {
    const ctx = getAudioContext();
    if (!ctx) return;
    ctx.resume?.();
    setIsPlaying(true);
    setBeat(0);
    lastMelodyIdxRef.current = -1;
    lastBassIdxRef.current = -1;
    lastChordIdxRef.current = -1;
    startMsRef.current = performance.now();
    // Small delay so scheduling is stable and simultaneous notes really land together.
    audioStartTimeRef.current = ctx.currentTime + 0.05;

    const lookaheadSec = 0.15;
    const lookaheadBeats = (lookaheadSec * tempo) / 60;

    function beatToAudioTime(b) {
      return audioStartTimeRef.current + (b * 60) / tempo;
    }

    function stableRandForEvent(kind, e) {
      const key = `${song?.title || "song"}|${song?.key || ""}|${tempo}|${song?.timeSignature || ""}|${kind}|${e.tBeats}|${e.midi}`;
      return mulberry32(stringHash32(key));
    }

    const loop = () => {
      const elapsedSec = (performance.now() - startMsRef.current) / 1000;
      const nowBeats = (elapsedSec * tempo) / 60;
      setBeat(nowBeats);

      const shouldMelody = track === "melody" || track === "all";
      const shouldBass = track === "bass" || track === "all";
      const shouldChords = track === "chords" || track === "all";

      if (shouldMelody && melodyEvents.length) {
        let idx = lastMelodyIdxRef.current + 1;
        while (idx < melodyEvents.length && melodyEvents[idx].tBeats <= nowBeats + lookaheadBeats) {
          const e = melodyEvents[idx];
          const durMs = (e.durBeats * 60 * 1000) / tempo;
          const rand = humanizeAmt > 0 ? stableRandForEvent("melody", e) : null;
          const jitter = rand ? (rand() * 2 - 1) * maxJitterSec : 0;
          const gainJ = rand ? 1 + (rand() * 2 - 1) * gainVar : 1;
          playInstrumentTone({
            ctx,
            instrument: "melody",
            frequency: midiToFrequency(e.midi),
            startTime: beatToAudioTime(e.tBeats) + jitter,
            durationMs: durMs,
            gain: (track === "all" ? 0.07 : 0.09) * e.velocity * gainJ,
          });
          lastMelodyIdxRef.current = idx;
          idx += 1;
        }
      }

      if (shouldBass && bassEvents.length) {
        let idx = lastBassIdxRef.current + 1;
        while (idx < bassEvents.length && bassEvents[idx].tBeats <= nowBeats + lookaheadBeats) {
          const e = bassEvents[idx];
          const durMs = (e.durBeats * 60 * 1000) / tempo;
          const rand = humanizeAmt > 0 ? stableRandForEvent("bass", e) : null;
          const jitter = rand ? (rand() * 2 - 1) * maxJitterSec : 0;
          const gainJ = rand ? 1 + (rand() * 2 - 1) * gainVar : 1;
          playInstrumentTone({
            ctx,
            instrument: "bass",
            frequency: midiToFrequency(e.midi),
            startTime: beatToAudioTime(e.tBeats) + jitter,
            durationMs: durMs,
            gain: (track === "all" ? 0.055 : 0.08) * e.velocity * gainJ,
          });
          lastBassIdxRef.current = idx;
          idx += 1;
        }
      }

      if (shouldChords && chordEvents.length) {
        let idx = lastChordIdxRef.current + 1;
        while (idx < chordEvents.length && chordEvents[idx].tBeats <= nowBeats + lookaheadBeats) {
          const c = chordEvents[idx];
          const startTime = beatToAudioTime(c.tBeats);
          const durMs = (c.durBeats * 60 * 1000) / tempo;
          const mids = Array.isArray(c.midis) ? c.midis : [];
          const base = track === "all" ? 0.055 : 0.11;
          const perNoteGain = mids.length ? base / Math.sqrt(mids.length) : 0;
          for (const midi of mids) {
            playInstrumentTone({
              ctx,
              instrument: "chords",
              frequency: midiToFrequency(midi),
              startTime,
              durationMs: durMs,
              gain: perNoteGain,
            });
          }
          lastChordIdxRef.current = idx;
          idx += 1;
        }
      }

      rafRef.current = requestAnimationFrame(loop);
    };

    rafRef.current = requestAnimationFrame(loop);
  }

  const controls = (
    <div className="flex items-center gap-2">
      <button
        onClick={() => (isPlaying ? stop() : start())}
        className={
          "ui-btn px-3 py-2 text-sm " + (isPlaying ? "ui-btn-secondary" : "ui-btn-primary")
        }
        type="button"
      >
        {isPlaying ? "Stop" : "Play"}
      </button>
      <div className="ui-muted text-xs">
        {isPlaying ? `Beat ${beat.toFixed(1)}` : "Click a pill to audition"}
      </div>
    </div>
  );

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">{controls}</div>
      {children({ activeMidis, currentBar, isPlaying, audition })}
    </div>
  );
}
