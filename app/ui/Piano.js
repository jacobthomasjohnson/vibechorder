"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { midiToNoteName, midiToFrequency } from "./music";
import { getAudioContext, playTone } from "./audio";

const BLACK_PCS = new Set([1, 3, 6, 8, 10]);
const DEFAULT_WINDOW_START_MIDI = 60 - 12;

function isBlack(midi) {
  return BLACK_PCS.has(midi % 12);
}

export default function Piano({
  startMidi = 21,
  endMidi = 108,
  activeMidis = [],
  disabled = false,
  visibleOctaves = 3,
}) {
  const viewportRef = useRef(null);
  const [viewportWidth, setViewportWidth] = useState(0);

  const { whiteKeys, blackKeys, whiteCount, whiteIndexByMidi } = useMemo(() => {
    const whites = [];
    const blacks = [];
    const whiteIndexMap = new Map();
    for (let midi = startMidi; midi <= endMidi; midi += 1) {
      const note = midiToNoteName(midi);
      if (!isBlack(midi)) {
        const whiteIndex = whites.length;
        whites.push({ midi, note, whiteIndex });
        whiteIndexMap.set(midi, whiteIndex);
      } else {
        blacks.push({ midi, note, afterWhiteIndex: whites.length - 1 });
      }
    }
    return {
      whiteKeys: whites,
      blackKeys: blacks,
      whiteCount: whites.length,
      whiteIndexByMidi: whiteIndexMap,
    };
  }, [startMidi, endMidi]);

  const active = useMemo(() => new Set(activeMidis || []), [activeMidis]);

  const visibleWhiteCount = Math.max(7, visibleOctaves * 7);
  const windowSemis = Math.max(12, visibleOctaves * 12);

  const windowStartMidi = useMemo(() => {
    // Sliding window: keep active notes visible within a fixed viewport.
    if (!activeMidis?.length) return DEFAULT_WINDOW_START_MIDI;

    const minMidi = Math.min(...activeMidis);
    const maxMidi = Math.max(...activeMidis);

    // Center around the average; start window on a C so it feels like "octaves".
    const center = Math.round((minMidi + maxMidi) / 2);
    let desiredStart = cMidiOfOctave(octaveFromMidi(center) - 1);

    // Clamp to playable range.
    const minStart = alignToC(startMidi);
    const maxStart = alignToC(endMidi - windowSemis + 1);
    desiredStart = clamp(desiredStart, minStart, maxStart);

    // If the spread fits, try to contain all notes; otherwise just keep center.
    if (maxMidi - minMidi <= windowSemis - 1) {
      // Shift down if max is out of view.
      if (maxMidi > desiredStart + windowSemis - 1) {
        desiredStart = alignToC(maxMidi - windowSemis + 1);
      }
      // Shift up if min is out of view.
      if (minMidi < desiredStart) {
        desiredStart = alignToC(minMidi);
      }
      desiredStart = clamp(desiredStart, minStart, maxStart);
    }

    return desiredStart;
  }, [activeMidis, startMidi, endMidi, windowSemis]);

  const whiteWidth = useMemo(() => {
    // Responsive sizing: fit exactly N white keys into viewport.
    const w = Math.floor((viewportWidth || 0) / visibleWhiteCount);
    return clamp(w, 18, 34);
  }, [viewportWidth, visibleWhiteCount]);

  const blackWidth = useMemo(() => Math.floor(whiteWidth * 0.62), [whiteWidth]);

  const fullWidthPx = useMemo(() => whiteCount * whiteWidth, [whiteCount, whiteWidth]);

  const windowOffsetPx = useMemo(() => {
    // Align windowStartMidi to a visible C (always a white key).
    const start = alignToC(windowStartMidi);
    const whiteIdx = whiteIndexByMidi.get(start);
    if (typeof whiteIdx !== "number") return 0;
    return whiteIdx * whiteWidth;
  }, [windowStartMidi, whiteIndexByMidi, whiteWidth]);

  function onKeyDown(midi) {
    if (disabled) return;
    const ctx = getAudioContext();
    if (!ctx) return;
    const freq = midiToFrequency(midi);
    playTone({
      ctx,
      frequency: freq,
      durationMs: 220,
      gain: 0.12,
      type: "sine",
    });
  }

  useEffect(() => {
    // Track viewport width (responsive key sizing).
    const el = viewportRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      setViewportWidth(el.clientWidth);
    });
    ro.observe(el);
    setViewportWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <div className="text-sm font-semibold">Piano</div>
        <div className="ui-muted text-xs">Click keys to hear notes</div>
      </div>

      <div
        className="ui-surface relative select-none rounded-2xl p-3"
      >
        <div
          ref={viewportRef}
          className="piano-viewport relative h-[160px] overflow-hidden rounded-xl"
        >
          <div
            className="relative h-full"
            style={{
              width: fullWidthPx,
              transform: `translateX(${-windowOffsetPx}px)`,
              transition: "transform 420ms cubic-bezier(0.2, 0.8, 0.2, 1)",
            }}
          >
            {whiteKeys.map((k) => {
              const isActive = active.has(k.midi);
              const showLabel = k.midi % 12 === 0; // label only C notes
              return (
                <button
                  key={k.midi}
                  onMouseDown={() => onKeyDown(k.midi)}
                  className={
                    "piano-white absolute top-0 h-full rounded-b-lg transition-colors " +
                    (isActive ? "piano-white-active" : "")
                  }
                  style={{ left: k.whiteIndex * whiteWidth, width: whiteWidth }}
                  title={`${k.note} (MIDI ${k.midi})`}
                  aria-label={k.note}
                  type="button"
                >
                  {showLabel ? (
                    <span className="ui-muted absolute bottom-2 left-2 text-[10px]">
                      {k.note}
                    </span>
                  ) : null}
                </button>
              );
            })}

            {blackKeys.map((k) => {
              const isActive = active.has(k.midi);
              const x = (k.afterWhiteIndex + 1) * whiteWidth - blackWidth / 2;
              return (
                <button
                  key={k.midi}
                  onMouseDown={() => onKeyDown(k.midi)}
                  className={
                    "piano-black absolute top-0 z-10 h-[100px] rounded-b-lg text-white shadow transition-colors " +
                    (isActive ? "piano-black-active" : "")
                  }
                  style={{ left: x, width: blackWidth }}
                  title={`${k.note} (MIDI ${k.midi})`}
                  aria-label={k.note}
                  type="button"
                />
              );
            })}
          </div>
        </div>

        <div className="ui-muted mt-3 flex items-center justify-between text-xs">
          <div>
            Window: {midiToNoteName(alignToC(windowStartMidi))} → {midiToNoteName(alignToC(windowStartMidi) + windowSemis - 1)}
          </div>
          <div>
            Showing {visibleOctaves} octaves
          </div>
        </div>
      </div>
    </div>
  );
}

function clamp(n, lo, hi) {
  if (!Number.isFinite(n)) return lo;
  return Math.min(hi, Math.max(lo, n));
}

function octaveFromMidi(midi) {
  return Math.floor(midi / 12) - 1;
}

function cMidiOfOctave(octave) {
  return (octave + 1) * 12;
}

function alignToC(midi) {
  const oct = octaveFromMidi(midi);
  return cMidiOfOctave(oct);
}
