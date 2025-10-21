"use client";

import { useMemo, useState, useEffect } from "react";
import PianoKeyboard from "./PianoKeyboard";
import {
  normalizePC,
  midiToName,
  pcIndex,
  generateChordVariations,
} from "@/lib/music";

// Draw exactly this window on every chord
const KEY_RANGE = { first: 36, last: 96 };

export default function ChordKeyboard({ step, index }) {
  const [varIdx, setVarIdx] = useState(0);
  const [add7th, setAdd7th] = useState(false);
  const [add9th, setAdd9th] = useState(false);

  // whenever the chord symbol changes, reset back to variation #0 and clear toggles
  useEffect(() => {
    setVarIdx(0);
    setAdd7th(false);
    setAdd9th(false);
  }, [step.chord]);

  // API notes -> sorted MIDIs
  const apiMidis = useMemo(() => {
    const names = Array.isArray(step?.notes) ? step.notes : [];
    return names
      .map((n) => {
        // parse "C#4" style into a MIDI number
        const m = /^([A-Ga-g])([#bx𝄪♯]*)?([+-]?\d+)$/.exec(n.trim());
        if (!m) return null;
        const letter = m[1].toUpperCase();
        const accRaw = m[2] || "";
        const acc = accRaw
          .replace(/x|𝄪/g, "##")
          .replace(/♯/g, "#")
          .replace(/𝄫/g, "bb");
        const octave = parseInt(m[3], 10);
        const NAT = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
        let semis = NAT[letter];
        for (const ch of acc) semis += ch === "#" ? 1 : ch === "b" ? -1 : 0;
        return 12 * (octave + 1) + (((semis % 12) + 12) % 12);
      })
      .filter((m) => m != null)
      .sort((a, b) => a - b);
  }, [step.notes]);

  // extract pitch-classes from the API names
  const pcs = useMemo(
    () => (step?.notes || []).map((n) => normalizePC(n)),
    [step.notes]
  );

  // parse root pitch-class index from chord symbol
  const rootPC = useMemo(() => {
    const m = /^([A-Ga-g])([#bx𝄪♯]*)?/.exec(step?.chord || "");
    if (!m) return pcIndex(pcs[0] || "C");
    const base = m[1].toUpperCase();
    const acc = (m[2] || "")
      .replace(/x|𝄪/g, "##")
      .replace(/♯/g, "#")
      .replace(/𝄫/g, "bb");
    return pcIndex(base + acc);
  }, [step.chord, pcs]);

  // build our list of variations (API + computed)
  const variations = useMemo(() => {
    const out = [];
    if (apiMidis.length) {
      out.push({ label: "Default Chord", midis: apiMidis });
    }
    const rootIdx = rootPC;
    const basePCs = pcs.map((p) => pcIndex(p));
    const computed = generateChordVariations(basePCs, rootIdx, 3).map(
      (midis, i) => ({
        label: `Variation ${i + 1}`,
        midis,
      })
    );
    const seen = new Set(out.map((v) => v.midis.join(",")));
    for (const v of computed) {
      const key = v.midis
        .slice()
        .sort((a, b) => a - b)
        .join(",");
      if (!seen.has(key)) {
        out.push(v);
        seen.add(key);
      }
    }
    return out;
  }, [apiMidis, pcs, rootPC]);

  const cur = variations[varIdx] || { label: "—", midis: [] };

  // compute the actual notes displayed: start with cur.midis, then layer 7th/9th above its top
  const displayMidis = useMemo(() => {
    const out = [...cur.midis];
    if (out.length === 0) return out;

    function nearestAbove(pc, floor) {
      let m = floor - ((floor - pc + 12) % 12);
      while (m <= floor) m += 12;
      return m;
    }

    let top = Math.max(...out);

    if (add7th) {
      const sym = (step.chord || "").toLowerCase();
      // choose interval: maj7 = 11, otherwise minor7 = 10
      const interval = /\bmaj7\b/.test(sym)
        ? 11
        : /\bm7\b/.test(sym) || /\b7\b/.test(sym)
        ? 10
        : 10;
      const pc7 = (rootPC + interval) % 12;
      const m7 = nearestAbove(pc7, top);
      out.push(m7);
      top = Math.max(top, m7);
    }

    if (add9th) {
      const pc9 = (rootPC + 2) % 12;
      const m9 = nearestAbove(pc9, top);
      out.push(m9);
      top = Math.max(top, m9);
    }

    // dedupe & sort
    return Array.from(new Set(out)).sort((a, b) => a - b);
  }, [cur.midis, rootPC, add7th, add9th, step.chord]);

  // find the rootMidi for coloring
  const rootMidi = useMemo(() => {
    if (!displayMidis.length) return undefined;
    const candidates = displayMidis
      .filter((m) => ((m % 12) + 12) % 12 === rootPC)
      .sort((a, b) => a - b);
    return candidates[0] ?? displayMidis[0];
  }, [displayMidis, rootPC]);

  return (
    <div className="rounded border border-neutral-700 p-3 space-y-3">
      <div className="flex items-center justify-between">
        <div className="text-sm text-neutral-400">Chord #{index + 1}</div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() =>
              setVarIdx((i) => (i - 1 + variations.length) % variations.length)
            }
            className="rounded bg-white/10 px-2 py-1 text-sm hover:bg-white/20"
          >
            &#8249; Variant
          </button>
          <button
            type="button"
            onClick={() => setVarIdx((i) => (i + 1) % variations.length)}
            className="rounded bg-white/10 px-2 py-1 text-sm hover:bg-white/20"
          >
            Variant &#8250;
          </button>
          <button
            type="button"
            onClick={() => setAdd7th((v) => !v)}
            className={`rounded px-2 py-1 text-sm ${
              add7th ? "bg-green-700" : "bg-white/10"
            } hover:bg-white/20`}
          >
            {add7th ? "- 7th Note" : "+ 7th Note"}
          </button>
          <button
            type="button"
            onClick={() => setAdd9th((v) => !v)}
            className={`rounded px-2 py-1 text-sm ${
              add9th ? "bg-green-700" : "bg-white/10"
            } hover:bg-white/20`}
          >
            {add9th ? "- 9th Note" : "+ 9th Note"}
          </button>
        </div>
      </div>

      <div className="font-mono">Chord Name: {step?.chord || "—"}</div>
      <div className="text-sm">Notes Included: {(step?.notes || []).join(", ")}</div>
      <div className="text-sm text-neutral-400">
        Variation: {cur.label} — Voicing:{" "}
        {displayMidis.map(midiToName).join(", ")}
      </div>

      <div className="overflow-x-auto pt-2">
        <PianoKeyboard
          midis={displayMidis}
          rootMidi={rootMidi}
          range={KEY_RANGE}
        />
      </div>
    </div>
  );
}
