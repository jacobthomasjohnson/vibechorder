"use client";

import clsx from "clsx";
import { pcIndex } from "@/lib/music";

const BLACKS = new Set([1, 3, 6, 8, 10]); // pitch classes
const WHITE_TO_BLACK = { 0: 1, 2: 3, 5: 6, 7: 8, 9: 10 }; // C,D,F,G,A -> sharps

export default function KeyboardByMidis({
  midis = [], // exact keys to light (e.g., [61,64,68,71])
  rootMidi, // optional root to darken
  range, // { first, last } inclusive; required
  whiteW = 40,
  whiteH = 160,
  blackW = 24,
  blackH = 100,
}) {
  const { first, last } = range;
  const active = new Set(midis);
  const activePCs = new Set(midis.map((m) => ((m % 12) + 12) % 12));
  const rootPC = rootMidi == null ? undefined : ((rootMidi % 12) + 12) % 12;

  // Build whites and blacks in range
  const whites = [];
  const blacks = [];
  for (let m = first; m <= last; m++) {
    const pc = ((m % 12) + 12) % 12;
    if (BLACKS.has(pc)) blacks.push({ midi: m, pc });
    else whites.push({ midi: m, pc });
  }
  const containerW = whites.length * whiteW;
  const whiteIndexByMidi = new Map(whites.map((w, i) => [w.midi, i]));

  function leftForBlack(midi, pc) {
    const leftPC = Object.entries(WHITE_TO_BLACK).find(
      ([, b]) => b === pc
    )?.[0];
    if (leftPC == null) return null;
    for (let m = midi - 1; m >= first; m--) {
      const mpc = ((m % 12) + 12) % 12;
      if (!BLACKS.has(mpc) && Number(leftPC) === mpc) {
        const idx = whiteIndexByMidi.get(m);
        if (idx != null) return (idx + 1) * whiteW - blackW / 2;
      }
    }
    return null;
  }

  return (
    <div className="relative" style={{ width: containerW, height: whiteH }}>
      {/* Whites */}
      <div className="absolute inset-0 flex">
        {whites.map((w) => {
          // color by MIDI if available; otherwise by pitch class (lights all same PCs)
          const isActive = active.has(w.midi) || activePCs.has(w.pc);
          const isRoot =
            rootPC === w.pc && (rootMidi ? active.has(w.midi) || true : true);
          const bg = isRoot
            ? "bg-sky-800"
            : isActive
            ? "bg-sky-500"
            : "bg-white";
          return (
            <div
              key={`w-${w.midi}`}
              className={clsx("relative border border-neutral-900", bg)}
              style={{ width: whiteW, height: whiteH }}
            />
          );
        })}
      </div>

      {/* Blacks */}
      <div className="absolute inset-0">
        {blacks.map((b) => {
          const left = leftForBlack(b.midi, b.pc);
          if (left == null) return null;
          const isActive = active.has(b.midi) || activePCs.has(b.pc);
          const isRoot =
            rootPC === b.pc && (rootMidi ? active.has(b.midi) || true : true);
          const bg = isRoot
            ? "bg-sky-800"
            : isActive
            ? "bg-sky-500"
            : "bg-black";
          return (
            <div
              key={`b-${b.midi}`}
              className={clsx("absolute z-10 border border-neutral-900", bg)}
              style={{ top: 0, left, width: blackW, height: blackH }}
            />
          );
        })}
      </div>
    </div>
  );
}
