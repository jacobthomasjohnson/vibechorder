export function midiToFrequency(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function midiToNoteName(midi) {
  const names = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  const pc = ((midi % 12) + 12) % 12;
  const octave = Math.floor(midi / 12) - 1;
  return `${names[pc]}${octave}`;
}

export function noteNameToMidiSafe(note) {
  // Accepts things like C4, F#3, Bb2.
  // Also accepts pitch classes without octave (e.g. "D#") and defaults to octave 4.
  const raw = String(note || "").trim();
  const m = raw.match(/^([A-Ga-g])\s*([#b]?)\s*(-?\d+)?$/);
  if (!m) return null;
  const letter = m[1].toUpperCase();
  const accidental = m[2];
  const octave = m[3] == null ? 4 : Number(m[3]);
  const base = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[letter];
  if (base === undefined || !Number.isFinite(octave)) return null;
  const acc = accidental === "#" ? 1 : accidental === "b" ? -1 : 0;
  // MIDI: C4 = 60 => (octave+1)*12 + pc
  return (octave + 1) * 12 + base + acc;
}
