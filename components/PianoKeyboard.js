"use client";

import clsx from "clsx";

const BLACKS = new Set([1, 3, 6, 8, 10]);
const WHITE_TO_BLACK = { 0: 1, 2: 3, 5: 6, 7: 8, 9: 10 }; // C,D,F,G,A -> sharps

/**
 * Responsive multi-octave piano. Stretches to container width.
 * Height is fixed; widths are percentage-based.
 *
 * Props:
 * - midis: number[]                 // exact keys to light
 * - rootMidi?: number               // exact root midi to color darker
 * - range: { first: number, last: number }
 * - height?: number                 // px height of the keyboard (default 80)
 * - blackWidthRatio?: number        // width of a black key vs a white key (0..1, default 0.6)
 * - blackHeightRatio?: number       // height of a black key vs board height (0..1, default 0.65)
 */
export default function PianoKeyboard({
  midis = [],
  rootMidi,
  range,
  height = 80,
  blackWidthRatio = 0.6,
  blackHeightRatio = 0.65,
}) {
  const { first, last } = range;
  const active = new Set(midis);
  const rootSet = rootMidi == null ? new Set() : new Set([rootMidi]);

  const whites = [];
  const blacks = [];
  for (let m = first; m <= last; m++) {
    const pc = ((m % 12) + 12) % 12;
    if (BLACKS.has(pc)) blacks.push({ midi: m, pc });
    else whites.push({ midi: m, pc });
  }

  const whiteIndexByMidi = new Map(whites.map((w, i) => [w.midi, i]));
  const nWhites = whites.length;
  const whiteWidthPct = 100 / nWhites;
  const blackWidthPct = whiteWidthPct * blackWidthRatio;

  // Left offset (in %) for a black key based on the white to its left
  function leftPctForBlack(midi, pc) {
    const leftPC = Object.entries(WHITE_TO_BLACK).find(([, b]) => b === pc)?.[0];
    if (leftPC == null) return null;

    for (let mm = midi - 1; mm >= first; mm--) {
      const mpc = ((mm % 12) + 12) % 12;
      if (!BLACKS.has(mpc) && Number(leftPC) === mpc) {
        const idx = whiteIndexByMidi.get(mm);
        if (idx != null) {
          // right edge of left white = (idx + 1) * whiteWidthPct
          return (idx + 1) * whiteWidthPct - blackWidthPct / 2;
        }
      }
    }
    return null;
  }

  return (
    <div className="relative w-full" style={{ height }}>
      {/* Whites */}
      <div className="absolute inset-0 flex">
        {whites.map((w) => {
          const isActive = active.has(w.midi);
          const isRoot = rootSet.has(w.midi);
          const bg = isRoot ? "bg-sky-800" : isActive ? "bg-sky-500" : "bg-white";
          return (
            <div
              key={`w-${w.midi}`}
              className={clsx("relative border border-neutral-900", bg)}
              style={{ width: `${whiteWidthPct}%`, height: "100%" }}
            />
          );
        })}
      </div>

      {/* Blacks */}
      <div className="absolute inset-0">
        {blacks.map((b) => {
          const left = leftPctForBlack(b.midi, b.pc);
          if (left == null) return null;

          const isActive = active.has(b.midi);
          const isRoot = rootSet.has(b.midi);
          const bg = isRoot ? "bg-sky-800" : isActive ? "bg-sky-500" : "bg-black";

          return (
            <div
              key={`b-${b.midi}`}
              className={clsx("absolute z-10 border border-neutral-900", bg)}
              style={{
                top: 0,
                left: `${left}%`,
                width: `${blackWidthPct}%`,
                height: `${Math.round(blackHeightRatio * 100)}%`,
              }}
            />
          );
        })}
      </div>
    </div>
  );
}
