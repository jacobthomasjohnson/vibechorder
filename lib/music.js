// lib/music.js

export const NOTE_PCS = [
  "C",
  "C#",
  "D",
  "D#",
  "E",
  "F",
  "F#",
  "G",
  "G#",
  "A",
  "A#",
  "B",
];

// Natural letter to semitone index
const NAT = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

// Convert Unicode and odd forms to plain accidentals and strip octave digits.
// Returns canonical sharp-based name (e.g., "E#" -> "F", "Cb" -> "B") via NOTE_PCS.
export function normalizePC(x) {
  const pc = pcIndex(x);
  return NOTE_PCS[pc];
}

// Return pitch-class index 0..11 from string like "E#", "Cb", "F##", "Gbb", "C#4", or a number.
export function pcIndex(x) {
  if (typeof x === "number") return ((x % 12) + 12) % 12;

  // String normalize: trim and replace Unicode accidentals
  let s = String(x).trim();
  s = s
    .replace(/[♯𝄪]/g, (ch) => (ch === "𝄪" ? "##" : "#"))
    .replace(/[♭𝄫]/g, (ch) => (ch === "𝄫" ? "bb" : "b"));

  // Strip trailing octave digits, e.g., "C#4" -> "C#"
  const m = /^([A-Ga-g])([#bx]*)[+-]?\d*$/.exec(s);
  if (!m) throw new Error(`Unknown note: ${x}`);

  const letter = m[1].toUpperCase();
  let accStr = m[2] || "";

  // Support 'x' for double-sharp
  accStr = accStr.replace(/x/g, "##");

  let acc = 0;
  for (const ch of accStr) {
    if (ch === "#") acc += 1;
    else if (ch === "b") acc -= 1;
    else throw new Error(`Unknown accidental '${ch}' in note: ${x}`);
  }

  const base = NAT[letter];
  if (base == null) throw new Error(`Unknown note letter: ${x}`);

  // Wrap to 0..11
  return (((base + acc) % 12) + 12) % 12;
}

export function midiToName(m) {
  const pc = ((m % 12) + 12) % 12;
  const oct = Math.floor(m / 12) - 1;
  return `${NOTE_PCS[pc]}${oct}`;
}

/**
 * Voice a chord (array of pitch-classes like ["F#","A","C#","E"]) near an anchor (C4=60).
 * Returns ascending MIDI array for a compact, playable voicing.
 */


function avg(a) {
  return a.reduce((x, y) => x + y, 0) / a.length;
}

/**
 * Given a list of MIDI notes, returns an octave-snapped range {first,last} (inclusive),
 * padded by padOctaves and clamped to sane bounds.
 */
export function rangeFromMidis(
  midis,
  { padOctaves = 0, clamp = { min: 36, max: 96 } } = {}
) {
  const lo = Math.min(...midis);
  const hi = Math.max(...midis);
  let first = Math.floor(lo / 12) * 12;
  let last = Math.ceil((hi + 1) / 12) * 12 - 1;
  first -= 12 * padOctaves;
  last += 12 * padOctaves;
  first = Math.max(first, clamp.min);
  last = Math.min(last, clamp.max);
  return { first, last };
}

function findRootWithinClamp(rootPC, clampMin, clampMax) {
  // Try from low to high octaves
  for (let octave = 0; octave <= 10; octave++) {
    const midi = rootPC + 12 * octave;
    if (midi >= clampMin && midi <= clampMax) return midi;
  }

  // Fallback: clampMin wrapped to nearest rootPC
  const wrapped = clampMin + ((rootPC - (clampMin % 12) + 12) % 12);
  return wrapped <= clampMax ? wrapped : clampMax;
}

// --- Voicing utilities for inversions/variations ---

// Public: make sure the lowest note is the root's pitch-class
// (wraps the stricter internal version to avoid breaking external imports)
export function putRootOnBottom(midis, rootPC) {
  return putRootOnBottomStrict(midis, rootPC);
}

export function generateChordVariations(pcs, rootPC, variationCount = 3) {
  const baseRootMidi = 48 + (rootPC % 12); // Put root in first octave (MIDI 48–59)
  const upperRange = [60, 83]; // Notes go into octaves 2 and 3

  const upperCandidates = [];
  const seenPCs = new Set([rootPC]); // prevent duplicates

  for (let i = upperRange[0]; i <= upperRange[1]; i++) {
    const pc = i % 12;
    if (!seenPCs.has(pc) && pcs.includes(pc)) {
      upperCandidates.push(i);
      seenPCs.add(pc);
    }
  }

  const variations = [];
  for (let v = 0; v < variationCount; v++) {
    const shift = v % 3;
    const rotated = upperCandidates.map(
      (midi, i) => midi + (i >= shift ? 0 : 12)
    );
    const voiced = [baseRootMidi, ...rotated.slice(0, pcs.length - 1)];
    variations.push(voiced.sort((a, b) => a - b));
  }

  return variations;
}

// --- Internal helpers for strict bass placement & clamping ---

// Transpose entire array by +/- 12*k
function transposeAll(midis, semitones) {
  return midis.map((m) => m + semitones);
}

// Ensure the chord contains the root; if not, add one strictly below current min
function ensureRootPresent(midis, rootPC) {
  const out = [...midis].sort((a, b) => a - b);
  const hasRoot = out.some((m) => ((m % 12) + 12) % 12 === rootPC);
  if (hasRoot) return out;

  const low = out[0];
  const lowPC = ((low % 12) + 12) % 12;
  const delta = (lowPC - rootPC + 12) % 12 || 12; // strictly below
  out.unshift(low - delta);
  return out.sort((a, b) => a - b);
}

// Strict: allow lowering upper notes (not only raising the bass) until lowest is root
function putRootOnBottomStrict(midis, rootPC) {
  if (!midis?.length) return midis;
  const out = [...midis].sort((a, b) => a - b);
  let guard = 0;

  while (((out[0] % 12) + 12) % 12 !== rootPC && guard < 24) {
    // Try to lower some note above the bass
    let moved = false;
    for (let i = 1; i < out.length; i++) {
      const cand = out[i] - 12;
      if (cand < out[0]) {
        out[i] = cand;
        out.sort((a, b) => a - b);
        moved = true;
        break;
      }
    }
    // If we couldn't lower anything, raise the lowest (fallback)
    if (!moved) {
      out[0] += 12;
      out.sort((a, b) => a - b);
    }
    guard++;
  }
  return out;
}

export function voiceChordWithinFixedRange(pcs, rootPC) {
  const baseRootMidi = 48 + (rootPC % 12); // First octave root (C3 = 48)
  const upperRange = [60, 83]; // C4–B5

  const upperMidis = [];
  const seenPCs = new Set([rootPC]);

  for (let i = upperRange[0]; i <= upperRange[1]; i++) {
    const pc = i % 12;
    if (!seenPCs.has(pc) && pcs.includes(pc)) {
      upperMidis.push(i);
      seenPCs.add(pc);
    }
  }

  return [baseRootMidi, ...upperMidis];
}

export function voiceChordWithRootBottom(pcs, rootPC) {
  return voiceChordWithinFixedRange(pcs.map(pcIndex), rootPC);
}
