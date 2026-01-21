import OpenAI from "openai";

function midiToNoteName(midi) {
  const names = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  const pc = ((midi % 12) + 12) % 12;
  const octave = Math.floor(midi / 12) - 1;
  return `${names[pc]}${octave}`;
}

function noteNameToMidiParsed(note, defaultOctave = 4) {
  const raw = String(note || "").trim();
  // Accepts "C4", "F#3", "Bb2". Also accepts pitch class without octave ("D#").
  const m = raw.match(/^([A-Ga-g])\s*([#b]?)\s*(-?\d+)?$/);
  if (!m) return null;
  const pc = noteNameToPc(`${m[1]}${m[2]}`);
  if (!Number.isFinite(pc)) return null;

  const hasOctave = m[3] != null;
  const octave = hasOctave ? Number(m[3]) : Number(defaultOctave);
  if (!Number.isFinite(octave)) return null;

  const midi = (octave + 1) * 12 + pc;
  if (!Number.isFinite(midi)) return null;
  return { midi, hasOctave };
}

function noteNameToMidiStrict(note) {
  const parsed = noteNameToMidiParsed(note, 4);
  if (!parsed?.hasOctave) return null;
  return parsed.midi;
}

function noteNameToMidiLoose(note, defaultOctave = 4) {
  const parsed = noteNameToMidiParsed(note, defaultOctave);
  return parsed?.midi ?? null;
}

function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function quantize(n, step) {
  if (!Number.isFinite(n)) return n;
  const s = Number(step) || 0;
  if (s <= 0) return n;
  return Math.round(n / s) * s;
}

function minDistanceToScalePc(pc, scalePcs) {
  if (!scalePcs?.size) return null;
  const p = ((pc % 12) + 12) % 12;
  let best = 12;
  for (const s of scalePcs) {
    const spc = ((s % 12) + 12) % 12;
    const d = Math.min((p - spc + 12) % 12, (spc - p + 12) % 12);
    if (d < best) best = d;
    if (best === 0) break;
  }
  return best;
}

function shouldKeepOutOfKeyMidi(midi, scalePcs, flavor, kind) {
  // Flavor policy:
  // - 0–3: strict diatonic (snap everything)
  // - 4–7: allow semitone neighbors (chromatic approach/neighbor tones)
  // - 8–10: allow chromaticism (no snapping; just keep playable ranges)
  const f = clamp(Number.isFinite(flavor) ? flavor : 4, 0, 10);
  if (!scalePcs?.size) return true;
  const pc = ((Number(midi) % 12) + 12) % 12;
  if (scalePcs.has(pc)) return true;
  if (f <= 3) return false;
  if (f >= 8) return true;
  // Soft mode: allow semitone neighbors in melody/bass; chords should remain diatonic.
  const dist = minDistanceToScalePc(pc, scalePcs);
  if (!Number.isFinite(dist)) return false;
  const maxDist = kind === "chord" ? 0 : 1;
  return dist <= maxDist;
}

function normalizeKeyForParsing(keyStr) {
  const raw = String(keyStr || "").trim();
  if (!raw) return raw;

  // Parse a minimal "tonic + optional mode" (major/minor). Anything else is preserved.
  const m = raw.match(/^\s*([A-Ga-g])\s*([#b]?)\s*(major|minor)?\b/i);
  if (!m) return raw;

  const letter = m[1].toUpperCase();
  const acc = m[2] || "";
  const mode = (m[3] || "major").toLowerCase();
  const rest = raw.slice(m[0].length);

  // Prefer enharmonic spellings that avoid double-sharps/double-flats.
  // This keeps our single-accidental parser and scale logic reliable.
  const tonic = `${letter}${acc}`;
  const map = {
    "D#": "Eb",
    "G#": "Ab",
    "A#": "Bb",
    "C#": "Db",
    "F#": "Gb",
    "E#": "F",
    "B#": "C",
    "Cb": "B",
    "Fb": "E",
  };

  const normalizedTonic = map[tonic] || tonic;
  return `${normalizedTonic} ${mode}${rest}`.trim();
}

function parseKeyInfo(keyStr) {
  const raw = String(keyStr || "").trim();
  const m = raw.match(/^\s*([A-Ga-g])\s*([#b]?)\s*(major|minor)?\b/i);
  if (!m) return null;
  const tonicPc = noteNameToPc(`${m[1]}${m[2]}`);
  if (!Number.isFinite(tonicPc)) return null;
  const mode = (m[3] || "major").toLowerCase();
  return { tonicPc, mode };
}

function buildOrderedScalePcs({ tonicPc, mode }) {
  const intervals = mode === "minor" ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11];
  return intervals.map((i) => (tonicPc + i) % 12);
}

function snapPcToNearestScalePc(pc, orderedScalePcs) {
  const p = ((Number(pc) % 12) + 12) % 12;
  let bestPc = orderedScalePcs?.[0];
  let best = 12;
  for (const s of Array.isArray(orderedScalePcs) ? orderedScalePcs : []) {
    const spc = ((s % 12) + 12) % 12;
    const d = Math.min((p - spc + 12) % 12, (spc - p + 12) % 12);
    if (d < best) {
      best = d;
      bestPc = spc;
    }
    if (best === 0) break;
  }
  return Number.isFinite(bestPc) ? bestPc : p;
}

function chordRootPcFromSymbolOrTones(symbol, tones) {
  // Symbol form: "Ebmaj7", "C#sus4", "G#m7", etc.
  const s = String(symbol || "").trim();
  const m = s.match(/^\s*([A-Ga-g])\s*([#b]?)/);
  if (m) {
    const pc = noteNameToPc(`${m[1]}${m[2]}`);
    if (Number.isFinite(pc)) return pc;
  }
  for (const t of Array.isArray(tones) ? tones : []) {
    const pc = noteNameToPc(t);
    if (Number.isFinite(pc)) return pc;
  }
  return null;
}

function buildDiatonicChordTones({ keyInfo, symbol, tones, preferSeventh = true }) {
  if (!keyInfo?.tonicPc) return Array.isArray(tones) ? tones : [];
  const ordered = buildOrderedScalePcs(keyInfo);
  const scaleSet = new Set(ordered);

  let rootPc = chordRootPcFromSymbolOrTones(symbol, tones);
  if (!Number.isFinite(rootPc)) return Array.isArray(tones) ? tones : [];

  // Keep chord roots in the key: if the model gives a non-diatonic chord root at Flavor 4,
  // snap the root to the nearest scale degree and build a diatonic 7th chord from there.
  if (!scaleSet.has(((rootPc % 12) + 12) % 12)) {
    rootPc = snapPcToNearestScalePc(rootPc, ordered);
  }

  const idx = ordered.indexOf(((rootPc % 12) + 12) % 12);
  const rootIdx = idx >= 0 ? idx : 0;

  const chordPcs = [
    ordered[rootIdx],
    ordered[(rootIdx + 2) % 7],
    ordered[(rootIdx + 4) % 7],
  ];
  if (preferSeventh) chordPcs.push(ordered[(rootIdx + 6) % 7]);

  // Optionally add a diatonic 9th for richer color (kept conservative).
  // The resulting voicing is compacted below, so this won't explode range.
  const wantsNinth = /\b9\b|add9|add2|maj9|m9|sus2/i.test(String(symbol || ""));
  const allowNinth = wantsNinth;
  if (allowNinth) chordPcs.push(ordered[(rootIdx + 1) % 7]);

  // Place in a comfortable piano range, then compact.
  const rootMidi = 48 + chordPcs[0]; // around C3..B3
  const midis = chordPcs.map((pc, i) => {
    let m = rootMidi + ((pc - chordPcs[0] + 12) % 12);
    // Spread upper tones upward so they don't collapse into a tight cluster.
    while (i > 0 && m <= rootMidi) m += 12;
    return m;
  });

  const noteNames = midis.map((m) => midiToNoteName(m));
  return compactChordVoicingFromTones(noteNames, 36, 84);
}

function splitChordSymbolRootAndSuffix(symbol) {
  const s = String(symbol || "").trim();
  const m = s.match(/^\s*([A-Ga-g])\s*([#b]?)(.*)$/);
  if (!m) return { root: "", suffix: s };
  const root = `${m[1].toUpperCase()}${m[2] || ""}`;
  const suffix = String(m[3] || "").trim();
  return { root, suffix };
}

function rebuildChordSymbolAndTonesInKey({ keyInfo, symbol, tones, preferSeventh, keyNameForSpelling }) {
  const ordered = buildOrderedScalePcs(keyInfo);
  const scaleSet = new Set(ordered);
  let rootPc = chordRootPcFromSymbolOrTones(symbol, tones);
  if (!Number.isFinite(rootPc)) {
    return { symbol: String(symbol || ""), tones: Array.isArray(tones) ? tones : [] };
  }

  if (!scaleSet.has(((rootPc % 12) + 12) % 12)) {
    rootPc = snapPcToNearestScalePc(rootPc, ordered);
  }

  const preferFlats = preferFlatsForKeyName(keyNameForSpelling);
  const rootName = pcToPitchName(rootPc, preferFlats);
  const { suffix } = splitChordSymbolRootAndSuffix(symbol);
  const normalizedSymbol = `${rootName}${suffix ? suffix : ""}`;

  const rebuiltTones = buildDiatonicChordTones({
    keyInfo,
    symbol: normalizedSymbol,
    tones,
    preferSeventh,
  });

  return { symbol: normalizedSymbol, tones: rebuiltTones };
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

function humanizeMelodyPhrasing(events, { beatsPerBar, totalBars, amount, seedKey }) {
  const space = clamp(Number(amount) || 0, 0, 10);
  if (space <= 0) {
    return { events: Array.isArray(events) ? events : [], report: { applied: false } };
  }

  const t = space / 10;
  const rand = mulberry32(stringHash32(`${seedKey}:melodySpace:${space}`));

  const grid = 0.25;
  const minGapBeats = lerp(0.03, 0.25, t);
  const maxNotesPerBar = Math.round(lerp(9, 4, t));
  const minNotesPerBar = Math.round(lerp(4, 2, t));
  const velVar = lerp(0.06, 0.18, t);

  const list = (Array.isArray(events) ? events : [])
    .map((e) => ({
      tBeats: Number(e?.tBeats),
      durBeats: Number(e?.durBeats),
      midi: Number(e?.midi),
      note: e?.note,
      velocity: Number(e?.velocity),
    }))
    .filter((e) => Number.isFinite(e.tBeats) && Number.isFinite(e.midi))
    .map((e) => ({
      ...e,
      tBeats: Math.max(0, quantize(e.tBeats, grid)),
      durBeats: Math.max(grid, quantize(Number.isFinite(e.durBeats) ? e.durBeats : grid, grid)),
      velocity: clamp(Number.isFinite(e.velocity) ? e.velocity : 0.75, 0.1, 1),
    }))
    .sort((a, b) => a.tBeats - b.tBeats);

  if (!list.length || !Number.isFinite(beatsPerBar) || beatsPerBar <= 0) {
    return { events: list, report: { applied: false } };
  }

  function strongBeatScore(off) {
    // 4/4: 1 and 3 feel strong; 3/4: 1; 6/8: 1 and 4.
    const b = beatsPerBar;
    const offs = b === 4 ? [0, 2] : b === 3 ? [0] : [0, 3];
    let best = 0;
    for (const s of offs) {
      const d = Math.min(Math.abs(off - s), Math.abs(off - (s + b)));
      const score = Math.max(0, 1 - d / 0.35);
      if (score > best) best = score;
    }
    return best;
  }

  function pickSpacedSubset(barEvents, targetCount) {
    if (barEvents.length <= targetCount) return barEvents;
    const selected = [];
    selected.push(barEvents[0]);

    while (selected.length < targetCount) {
      let best = null;
      let bestScore = -Infinity;
      for (const c of barEvents) {
        if (selected.includes(c)) continue;
        let minDist = Infinity;
        for (const s of selected) {
          minDist = Math.min(minDist, Math.abs(c.tBeats - s.tBeats));
        }
        const off = ((c.tBeats % beatsPerBar) + beatsPerBar) % beatsPerBar;
        const score = minDist + 0.35 * strongBeatScore(off) + 0.1 * clamp(c.durBeats, 0, beatsPerBar);
        if (score > bestScore) {
          bestScore = score;
          best = c;
        }
      }
      if (!best) break;
      selected.push(best);
    }
    selected.sort((a, b) => a.tBeats - b.tBeats);
    return selected;
  }

  const out = [];
  let dropped = 0;
  let extended = 0;
  let shortened = 0;

  const inferredTotalBars = Number.isFinite(totalBars) && totalBars > 0
    ? totalBars
    : Math.max(1, Math.ceil((list[list.length - 1].tBeats + list[list.length - 1].durBeats) / beatsPerBar));

  for (let barIdx = 0; barIdx < inferredTotalBars; barIdx += 1) {
    const barStart = barIdx * beatsPerBar;
    const barEnd = barStart + beatsPerBar;

    const barEvents = list.filter((e) => e.tBeats >= barStart && e.tBeats < barEnd);
    if (!barEvents.length) continue;

    // Target density per bar.
    const densityTarget = clamp(
      Math.round(lerp(Math.min(maxNotesPerBar, barEvents.length), minNotesPerBar, t) + (rand() < 0.15 ? 1 : 0)),
      1,
      Math.min(maxNotesPerBar, barEvents.length)
    );

    const chosen = pickSpacedSubset(barEvents, densityTarget);
    dropped += Math.max(0, barEvents.length - chosen.length);

    for (let i = 0; i < chosen.length; i += 1) {
      const e = chosen[i];
      const nextStart = i + 1 < chosen.length ? chosen[i + 1].tBeats : barEnd;
      const desiredEnd = Math.min(barEnd, nextStart - minGapBeats);
      let dur = desiredEnd - e.tBeats;

      // If there's no room, keep it short and let the rest be a rest.
      dur = clamp(dur, grid, beatsPerBar);
      dur = quantize(dur, grid);
      if (!Number.isFinite(dur) || dur < grid) continue;

      if (dur > e.durBeats + 1e-6) extended += 1;
      if (dur < e.durBeats - 1e-6) shortened += 1;

      const velJ = 1 + (rand() * 2 - 1) * velVar;
      const velocity = clamp(e.velocity * velJ, 0.2, 1);
      const midi = clamp(e.midi, 48, 84);
      out.push({
        tBeats: e.tBeats,
        durBeats: dur,
        midi,
        note: midiToNoteName(midi),
        velocity,
      });
    }
  }

  out.sort((a, b) => a.tBeats - b.tBeats);

  return {
    events: out,
    report: {
      applied: true,
      melodySpace: space,
      inputCount: list.length,
      outputCount: out.length,
      dropped,
      extended,
      shortened,
      params: { grid, minGapBeats, maxNotesPerBar, minNotesPerBar },
    },
  };
}

function pick(rand, arr) {
  if (!arr?.length) return undefined;
  return arr[Math.floor(rand() * arr.length)];
}

function getScaleMidisInRange(scalePcs, lo, hi) {
  const out = [];
  for (let m = lo; m <= hi; m += 1) {
    const pc = ((m % 12) + 12) % 12;
    if (scalePcs.has(pc)) out.push(m);
  }
  return out;
}

function compactChordVoicingFromTones(tones, lo = 36, hi = 84) {
  const mids = (Array.isArray(tones) ? tones : [])
    .map((t) => noteNameToMidiLoose(t, 4))
    .filter((m) => Number.isFinite(m));
  if (!mids.length) return Array.isArray(tones) ? tones : [];

  let midis = [...new Set(mids)].sort((a, b) => a - b);
  // Bring everything into range.
  midis = midis.map((m) => {
    let x = m;
    while (x < lo) x += 12;
    while (x > hi) x -= 12;
    return x;
  });
  midis.sort((a, b) => a - b);

  // Compact spread by lowering top notes.
  const maxSpan = 16; // slightly wider than an octave
  let guard = 0;
  while (midis[midis.length - 1] - midis[0] > maxSpan && guard < 32) {
    const top = midis[midis.length - 1];
    const lowered = top - 12;
    if (lowered >= lo) midis[midis.length - 1] = lowered;
    midis.sort((a, b) => a - b);
    guard += 1;
  }

  midis = [...new Set(midis)].sort((a, b) => a - b);
  return midis.map((m) => midiToNoteName(m));
}

function summarizeMelody(events) {
  const list = Array.isArray(events) ? events : [];
  const midis = list.map((e) => Number(e?.midi)).filter((m) => Number.isFinite(m));
  const durs = list.map((e) => Number(e?.durBeats)).filter((d) => Number.isFinite(d));
  const uniqMidis = new Set(midis);
  const uniqDurs = new Set(durs.map((d) => Math.round(d * 1000) / 1000));
  const min = midis.length ? Math.min(...midis) : null;
  const max = midis.length ? Math.max(...midis) : null;
  return {
    count: list.length,
    uniqueMidis: uniqMidis.size,
    uniqueDurs: uniqDurs.size,
    rangeSemitones: min != null && max != null ? max - min : null,
  };
}

function isMelodyBoring(summary) {
  if (!summary) return true;
  // Heuristics tuned to catch "3-note loop" outputs.
  if (summary.count < 24) return true;
  if ((summary.uniqueMidis ?? 0) < 8) return true;
  if ((summary.uniqueDurs ?? 0) < 3) return true;
  if ((summary.rangeSemitones ?? 0) < 7) return true;
  return false;
}

function isBassBoring(events) {
  const list = Array.isArray(events) ? events : [];
  const midis = list.map((e) => Number(e?.midi)).filter((m) => Number.isFinite(m));
  // Allow more "held-note" / chord-locked bass styles.
  if (midis.length < 8) return true;
  const uniq = new Set(midis);
  if (uniq.size < 3) return true;
  return false;
}

function maxEventEndBeats(events) {
  const list = Array.isArray(events) ? events : [];
  let maxEnd = 0;
  for (const e of list) {
    const t = Number(e?.tBeats);
    const d = Number(e?.durBeats);
    if (!Number.isFinite(t) || !Number.isFinite(d)) continue;
    maxEnd = Math.max(maxEnd, t + Math.max(0, d));
  }
  return maxEnd;
}

function isEventListTooShortForSong(events, { beatsPerBar, totalBars }) {
  const bpb = Number(beatsPerBar) || 4;
  const bars = Number(totalBars) || 0;
  if (!Number.isFinite(bpb) || bpb <= 0 || !Number.isFinite(bars) || bars <= 0) return false;
  const expectedEnd = bpb * bars;
  const lastEnd = maxEventEndBeats(events);
  // If we end more than half a bar early, it's effectively "looping" / incomplete.
  return lastEnd < expectedEnd - bpb * 0.5;
}

function isBassTooBusy(events, { beatsPerBar, totalBars }) {
  const list = Array.isArray(events) ? events : [];
  const bpb = Number(beatsPerBar) || 4;
  const bars = Number(totalBars) || 0;
  if (!list.length || !Number.isFinite(bpb) || bpb <= 0 || !Number.isFinite(bars) || bars <= 0) return false;

  const count = list.length;
  const eventsPerBar = count / bars;
  const short = list.filter((e) => Number(e?.durBeats) <= 0.5).length;
  const shortFrac = short / count;

  const busyThreshold = bpb === 3 ? 2.7 : bpb === 6 ? 3.2 : 3.1;
  return eventsPerBar > busyThreshold && shortFrac > 0.55;
}

function smoothChordHarmonicRhythm(structure, { totalBars, flavor, seedKey }) {
  const sections = Array.isArray(structure) ? structure : [];
  const bars = Number(totalBars) || 0;
  if (!sections.length || !Number.isFinite(bars) || bars <= 0) {
    return { structure: sections, report: { applied: false, reason: "noStructure" } };
  }

  const f = clamp(Number.isFinite(flavor) ? flavor : 4, 0, 10);
  const rand = mulberry32(stringHash32(`${seedKey}:harmonicRhythm:v1`));

  // Build chord-by-global-bar objects (carry forward last known chord).
  const byBar = new Array(bars).fill(null);
  let barOffset = 0;
  for (const section of sections) {
    const localBars = Number(section?.bars) || 0;
    const chords = Array.isArray(section?.chords) ? section.chords : [];
    for (const c of chords) {
      const b = Number(c?.bar);
      if (!Number.isFinite(b)) continue;
      const globalBar = b >= 1 && b <= bars ? b : barOffset + b;
      if (globalBar >= 1 && globalBar <= bars) {
        byBar[globalBar - 1] = { bar: globalBar, symbol: c?.symbol ?? "", tones: Array.isArray(c?.tones) ? c.tones : [] };
      }
    }
    barOffset += localBars;
  }
  let last = null;
  for (let i = 0; i < byBar.length; i += 1) {
    if (byBar[i]) last = byBar[i];
    else if (last) byBar[i] = { ...last, bar: i + 1 };
  }
  if (!byBar[0]) {
    return { structure: sections, report: { applied: false, reason: "noChords" } };
  }

  let changes = 0;
  for (let i = 1; i < byBar.length; i += 1) {
    if ((byBar[i]?.symbol ?? "") !== (byBar[i - 1]?.symbol ?? "")) changes += 1;
  }
  const changeRate = byBar.length > 1 ? changes / (byBar.length - 1) : 0;

  // If the model changes chords almost every bar, hold chords across bars.
  // Lower flavor = more likely to hold; higher flavor = more motion allowed.
  const shouldApply = changeRate > 0.75 && f <= 8;
  if (!shouldApply) {
    return { structure: sections, report: { applied: false, reason: "notTooRigid", changeRate } };
  }

  // We only want to smooth rigid chord-per-bar outputs, not flatten musical progressions.
  // Keep the probability conservative; additional gating (tone similarity) is applied below.
  const holdProb = f <= 2 ? 0.32 : f <= 4 ? 0.26 : f <= 6 ? 0.2 : 0.12;

  function tonesToPcSet(tones) {
    const set = new Set();
    for (const t of Array.isArray(tones) ? tones : []) {
      const pc = noteNameToPc(t);
      if (Number.isFinite(pc)) set.add(pc);
    }
    return set;
  }

  function jaccard(a, b) {
    if (!a?.size || !b?.size) return 0;
    let inter = 0;
    for (const x of a) if (b.has(x)) inter += 1;
    const union = a.size + b.size - inter;
    return union > 0 ? inter / union : 0;
  }

  // Only hold across bars if the chord is *very* similar (e.g. extensions/voicings),
  // otherwise we risk wiping out harmonic motion.
  const minSimilarity = 0.6;

  // Track section boundaries so we keep a strong change at section starts.
  const sectionStartBars = new Set();
  {
    let acc = 0;
    for (const s of sections) {
      sectionStartBars.add(acc + 1);
      acc += Number(s?.bars) || 0;
    }
  }

  let heldBars = 0;
  let heldConsidered = 0;
  for (let i = 1; i < byBar.length; i += 1) {
    const barNum = i + 1;
    if (sectionStartBars.has(barNum)) continue;
    const prev = byBar[i - 1];
    const cur = byBar[i];
    if (!prev || !cur) continue;
    if ((cur.symbol ?? "") === (prev.symbol ?? "")) continue;

    heldConsidered += 1;
    const sim = jaccard(tonesToPcSet(prev.tones), tonesToPcSet(cur.tones));
    if (sim < minSimilarity) continue;
    if (rand() < holdProb) {
      byBar[i] = { ...prev, bar: barNum };
      heldBars += 1;
    }
  }

  // Rebuild structure chords with one chord per bar (global bar numbering).
  const nextStructure = sections.map((s) => ({ ...s, chords: [] }));
  let sectionIdx = 0;
  let barInSong = 1;
  for (let si = 0; si < sections.length; si += 1) {
    const sb = Number(sections[si]?.bars) || 0;
    for (let k = 0; k < sb; k += 1) {
      const chord = byBar[barInSong - 1];
      if (chord) {
        nextStructure[si].chords.push({ bar: barInSong, symbol: chord.symbol, tones: chord.tones });
      }
      barInSong += 1;
    }
    sectionIdx += 1;
  }

  let changesAfter = 0;
  for (let i = 1; i < byBar.length; i += 1) {
    if ((byBar[i]?.symbol ?? "") !== (byBar[i - 1]?.symbol ?? "")) changesAfter += 1;
  }
  const changeRateAfter = byBar.length > 1 ? changesAfter / (byBar.length - 1) : 0;

  return {
    structure: nextStructure,
    report: {
      applied: true,
      changeRateBefore: changeRate,
      changeRateAfter,
      heldBars,
      heldConsidered,
      holdProb,
      minSimilarity,
    },
  };
}

function strongBeatOffsets(beatsPerBar) {
  const b = Number(beatsPerBar) || 4;
  if (b === 3) return [0];
  if (b === 6) return [0, 3];
  return [0, 2];
}

function isOnStrongBeat(tBeats, beatsPerBar) {
  const b = Number(beatsPerBar) || 4;
  if (!Number.isFinite(tBeats)) return false;
  const off = ((tBeats % b) + b) % b;
  const strong = strongBeatOffsets(b);
  for (const s of strong) {
    if (Math.abs(off - s) < 1e-6) return true;
  }
  return false;
}

function chordToneMidisNear(midi, chordTones, { lo, hi }) {
  const base = (Array.isArray(chordTones) ? chordTones : [])
    .map((t) => noteNameToMidiLoose(t, 4))
    .filter((m) => Number.isFinite(m));
  if (!base.length || !Number.isFinite(midi)) return [];

  const out = [];
  for (const m0 of base) {
    for (const k of [-24, -12, 0, 12, 24]) {
      const m = m0 + k;
      if (m >= lo && m <= hi) out.push(m);
    }
  }
  // Prefer candidates near the current pitch.
  out.sort((a, b) => Math.abs(a - midi) - Math.abs(b - midi));
  return [...new Set(out)];
}

function tightenMelodyToChords(events, { structure, totalBars, beatsPerBar, scalePcs, flavor, styleStrength, seedKey }) {
  const list = Array.isArray(events) ? events : [];
  const bars = Number(totalBars) || 0;
  if (!list.length || !Array.isArray(structure) || !bars) {
    return { events: list, report: { applied: false, reason: "noData" } };
  }

  const f = clamp(Number.isFinite(flavor) ? flavor : 4, 0, 10);
  const s = clamp(Number(styleStrength) || 0, 0, 10);
  const t = s / 10;
  if (t <= 0) return { events: list, report: { applied: false, reason: "styleStrengthZero" } };

  const rand = mulberry32(stringHash32(`${seedKey}:tightenMelody:v1`));
  const chordByBar = buildChordByBar(structure, bars);

  const maxShift = t >= 0.8 ? 7 : t >= 0.5 ? 5 : 3;
  const prob = lerp(0.18, 0.72, t) * (f >= 7 ? 0.55 : 1);

  let changed = 0;
  let considered = 0;

  const out = list.map((e) => {
    const midi0 = Number(e?.midi);
    const tBeats = Number(e?.tBeats);
    if (!Number.isFinite(midi0) || !Number.isFinite(tBeats)) return e;
    if (!isOnStrongBeat(tBeats, beatsPerBar)) return e;
    const barIdx = Math.floor(tBeats / (Number(beatsPerBar) || 4));
    if (barIdx < 0 || barIdx >= bars) return e;
    const chord = chordByBar[barIdx];
    const tones = chord?.tones;
    if (!Array.isArray(tones) || !tones.length) return e;

    considered += 1;
    if (rand() > prob) return e;

    const candidates = chordToneMidisNear(midi0, tones, { lo: 48, hi: 84 });
    if (!candidates.length) return e;
    let best = candidates[0];
    // Ensure we stay near the current note.
    if (Math.abs(best - midi0) > maxShift) {
      const near = candidates.find((m) => Math.abs(m - midi0) <= maxShift);
      if (!near) return e;
      best = near;
    }

    // Keep in key unless we're in very high flavor.
    let midi = best;
    if (scalePcs && f <= 7) midi = snapMidiToScale(midi, scalePcs, 1);
    midi = clamp(midi, 48, 84);
    if (midi !== midi0) changed += 1;
    return { ...e, midi, note: midiToNoteName(midi) };
  });

  return {
    events: out,
    report: {
      applied: true,
      considered,
      changed,
      prob,
      maxShift,
    },
  };
}

function tightenBassToChords(events, { structure, totalBars, beatsPerBar, scalePcs, flavor, styleStrength, seedKey }) {
  const list = Array.isArray(events) ? events : [];
  const bars = Number(totalBars) || 0;
  if (!list.length || !Array.isArray(structure) || !bars) {
    return { events: list, report: { applied: false, reason: "noData" } };
  }

  const f = clamp(Number.isFinite(flavor) ? flavor : 4, 0, 10);
  const s = clamp(Number(styleStrength) || 0, 0, 10);
  const t = s / 10;
  if (t <= 0) return { events: list, report: { applied: false, reason: "styleStrengthZero" } };

  const rand = mulberry32(stringHash32(`${seedKey}:tightenBass:v1`));
  const chordByBar = buildChordByBar(structure, bars);

  const prob = lerp(0.25, 0.85, t) * (f >= 7 ? 0.65 : 1);
  const maxShift = t >= 0.7 ? 7 : 5;

  let changed = 0;
  let considered = 0;

  const out = list.map((e) => ({ ...e }));
  const bpb = Number(beatsPerBar) || 4;

  for (let barIdx = 0; barIdx < bars; barIdx += 1) {
    const chord = chordByBar[barIdx];
    const tones = chord?.tones;
    if (!Array.isArray(tones) || !tones.length) continue;

    const barStart = barIdx * bpb;
    // Find the first bass event very near the bar start.
    let bestIdx = -1;
    let bestDt = Infinity;
    for (let i = 0; i < out.length; i += 1) {
      const tBeats = Number(out[i]?.tBeats);
      if (!Number.isFinite(tBeats)) continue;
      const dt = Math.abs(tBeats - barStart);
      if (dt < bestDt && dt <= 0.25 + 1e-6) {
        bestDt = dt;
        bestIdx = i;
      }
    }
    if (bestIdx < 0) continue;

    considered += 1;
    if (rand() > prob) continue;

    const midi0 = Number(out[bestIdx]?.midi);
    if (!Number.isFinite(midi0)) continue;

    // Pick a root-ish bass target: use the lowest chord tone, then transpose into bass range.
    const toneMidis = tones
      .map((t0) => noteNameToMidiLoose(t0, 3))
      .filter((m) => Number.isFinite(m))
      .sort((a, b) => a - b);
    if (!toneMidis.length) continue;
    let target = toneMidis[0];
    while (target > 52) target -= 12;
    while (target < 28) target += 12;

    if (Math.abs(target - midi0) > maxShift && rand() < 0.6) continue;

    let midi = target;
    if (scalePcs && f <= 7) midi = snapMidiToScale(midi, scalePcs, 1);
    midi = clamp(midi, 28, 52);
    if (midi !== midi0) {
      changed += 1;
      out[bestIdx] = { ...out[bestIdx], midi, note: midiToNoteName(midi) };
    }
  }

  return {
    events: out,
    report: {
      applied: true,
      considered,
      changed,
      prob,
      maxShift,
    },
  };
}

function buildChordByBar(structure, totalBars) {
  const byBar = new Array(totalBars).fill(null);
  const sections = Array.isArray(structure) ? structure : [];

  // Decide if chord.bar seems global or local.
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
  for (const section of sections) {
    const chords = Array.isArray(section?.chords) ? section.chords : [];
    for (const c of chords) {
      const b = Number(c?.bar) || 1;
      const globalBar = barsLookGlobal ? b : barOffset + b;
      if (globalBar >= 1 && globalBar <= totalBars) {
        byBar[globalBar - 1] = {
          symbol: c?.symbol ?? "",
          tones: Array.isArray(c?.tones) ? c.tones : [],
        };
      }
    }
    barOffset += Number(section?.bars) || 0;
  }

  // Carry forward last known chord.
  let last = null;
  for (let i = 0; i < byBar.length; i += 1) {
    if (byBar[i]) last = byBar[i];
    else byBar[i] = last;
  }
  return byBar;
}

function pcToPitchName(pc, preferFlats) {
  const p = ((Number(pc) % 12) + 12) % 12;
  const sharp = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  const flat = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];
  return (preferFlats ? flat : sharp)[p] || "C";
}

function preferFlatsForKeyName(keyStr) {
  const k = String(keyStr || "").trim();
  const m = k.match(/^\s*([A-Ga-g])\s*([#b]?)/);
  if (!m) return false;
  const tonic = `${m[1].toUpperCase()}${m[2] || ""}`;
  if (tonic.includes("b")) return true;
  // Keys that are conventionally spelled with flats.
  const flatMajor = new Set(["F", "Bb", "Eb", "Ab", "Db", "Gb", "Cb"]);
  const flatMinor = new Set(["D", "G", "C", "F", "Bb", "Eb", "Ab"]); // d,g,c,f,bb,eb,ab minor
  const isMinor = /\bminor\b/i.test(k);
  if (isMinor) return flatMinor.has(tonic.replace(/m(ajor|inor)$/i, ""));
  return flatMajor.has(tonic);
}

function degreeIndexFromChordInKey(chord, keyInfo) {
  if (!keyInfo?.tonicPc) return null;
  const ordered = buildOrderedScalePcs(keyInfo);
  const rootPc = chordRootPcFromSymbolOrTones(chord?.symbol, chord?.tones);
  if (!Number.isFinite(rootPc)) return null;
  const r = ((rootPc % 12) + 12) % 12;
  const idx = ordered.indexOf(r);
  return idx >= 0 ? idx : null;
}

function diatonicChordSuffixByDegree(degreeIdx, mode, { preferSeventh }) {
  const m = String(mode || "major").toLowerCase();
  const i = clamp(Number(degreeIdx) || 0, 0, 6);

  if (preferSeventh) {
    // Major: Imaj7 iim7 iiim7 IVmaj7 V7 vim7 viim7b5
    if (m === "major") return ["maj7", "m7", "m7", "maj7", "7", "m7", "m7b5"][i];
    // Natural minor-ish: i m7, iiø, IIImaj7, ivm7, v7, VImaj7, VII7
    return ["m7", "m7b5", "maj7", "m7", "7", "maj7", "7"][i];
  }

  // Triads
  if (m === "major") return ["", "m", "m", "", "", "m", "dim"][i];
  return ["m", "dim", "", "m", "m", "", ""][i];
}

function buildDiatonicChordForDegree({ keyInfo, degreeIdx, preferSeventh, keyNameForSpelling }) {
  if (!keyInfo?.tonicPc) return null;
  const ordered = buildOrderedScalePcs(keyInfo);
  const idx = clamp(Number(degreeIdx) || 0, 0, 6);
  const rootPc = ordered[idx];
  const preferFlats = preferFlatsForKeyName(keyNameForSpelling);
  const rootName = pcToPitchName(rootPc, preferFlats);
  const suffix = diatonicChordSuffixByDegree(idx, keyInfo?.mode, { preferSeventh });
  const symbol = `${rootName}${suffix}`;
  const tones = buildDiatonicChordTones({
    keyInfo,
    symbol,
    tones: [],
    preferSeventh,
  });
  return { symbol, tones };
}

function rewriteClicheProgressions(structure, { totalBars, keyInfo, keyNameForSpelling, flavor, seedKey }) {
  const bars = Number(totalBars) || 0;
  if (!Array.isArray(structure) || !bars || !keyInfo?.tonicPc) {
    return { structure: Array.isArray(structure) ? structure : [], report: { applied: false, reason: "noData" } };
  }

  if (String(keyInfo?.mode || "major").toLowerCase() !== "major") {
    return { structure, report: { applied: false, reason: "nonMajor" } };
  }

  const rand = mulberry32(stringHash32(`${seedKey}:clicheRewrite:v1`));
  const chordByBar = buildChordByBar(structure, bars);
  const barMeta = buildBarToSectionMeta(structure, bars);

  const degrees = chordByBar.map((c) => {
    const idx = degreeIndexFromChordInKey(c, keyInfo);
    return Number.isFinite(idx) ? idx + 1 : null; // 1..7
  });

  const pat1 = [1, 6, 4, 5];
  const pat2 = [6, 4, 1, 5];

  const hits = [];
  for (let i = 0; i + 3 < degrees.length; i += 1) {
    const win = degrees.slice(i, i + 4);
    if (win.every((x) => Number.isFinite(x))) {
      const is1 = win.every((x, k) => x === pat1[k]);
      const is2 = win.every((x, k) => x === pat2[k]);
      if (is1 || is2) hits.push({ startIdx: i, pattern: is1 ? "I-vi-IV-V" : "vi-IV-I-V" });
    }
  }

  // Only intervene if it repeats ("primary loop").
  if (hits.length < 2) {
    return { structure, report: { applied: false, reason: "notDetected", hits: hits.length } };
  }

  const preferSeventh = clamp(Number.isFinite(flavor) ? flavor : 4, 0, 10) >= 3;

  let changedBars = 0;
  const nextByBar = chordByBar.map((c) => (c ? { ...c } : c));

  for (let h = 0; h < hits.length; h += 1) {
    const start = hits[h].startIdx;
    const meta = barMeta[start] || { name: "Section", isStart: start === 0 };
    const name = String(meta?.name || "").toLowerCase();
    const inChorus = name.includes("chorus");

    // Avoid destabilizing section downbeats.
    if (meta?.isStart) continue;

    // Replace the vi chord with ii or iii (both diatonic and less overused in this loop).
    // In choruses, be slightly more willing to change.
    const replaceProb = inChorus ? 0.85 : 0.6;
    if (rand() > replaceProb) continue;

    const viBar = start + (hits[h].pattern === "I-vi-IV-V" ? 1 : 0);
    const idx = clamp(viBar, 0, bars - 1);

    const replacementDegree = rand() < 0.55 ? 2 : 3; // ii or iii
    const chord = buildDiatonicChordForDegree({
      keyInfo,
      degreeIdx: replacementDegree - 1,
      preferSeventh,
      keyNameForSpelling,
    });
    if (!chord) continue;

    nextByBar[idx] = { symbol: chord.symbol, tones: chord.tones };
    changedBars += 1;
  }

  if (!changedBars) {
    return { structure, report: { applied: false, reason: "noChanges", hits: hits.length } };
  }

  // Rebuild structure with one chord per bar (global bar numbering).
  const sections = Array.isArray(structure) ? structure : [];
  const nextStructure = sections.map((s) => ({ ...s, chords: [] }));
  let barInSong = 1;
  for (let si = 0; si < sections.length; si += 1) {
    const sb = Number(sections[si]?.bars) || 0;
    for (let k = 0; k < sb; k += 1) {
      const chord = nextByBar[barInSong - 1];
      if (chord) {
        nextStructure[si].chords.push({ bar: barInSong, symbol: chord.symbol, tones: chord.tones });
      }
      barInSong += 1;
    }
  }

  return {
    structure: nextStructure,
    report: {
      applied: true,
      hits: hits.length,
      changedBars,
      preferSeventh,
    },
  };
}

function buildBarToSectionMeta(structure, totalBars) {
  const bars = Number(totalBars) || 0;
  const sections = Array.isArray(structure) ? structure : [];
  const out = new Array(Math.max(0, bars)).fill(null);

  let barIdx = 0;
  for (const section of sections) {
    const name = String(section?.name || "").trim() || "Section";
    const count = Math.max(0, Number(section?.bars) || 0);
    for (let k = 0; k < count && barIdx < out.length; k += 1) {
      out[barIdx] = {
        name,
        isStart: k === 0,
      };
      barIdx += 1;
    }
  }

  return out;
}

function generateChordEventsFromStructure(structure, { totalBars, beatsPerBar, flavor, seedKey }) {
  const bars = Number(totalBars) || 0;
  const bpb = Number(beatsPerBar) || 4;
  if (!Array.isArray(structure) || !Number.isFinite(bars) || bars <= 0 || !Number.isFinite(bpb) || bpb <= 0) {
    return { chordEvents: [], report: { applied: false, reason: "noData" } };
  }

  const f = clamp(Number.isFinite(flavor) ? flavor : 4, 0, 10);
  const rand = mulberry32(stringHash32(`${seedKey}:chordEvents:v1`));

  const chordByBar = buildChordByBar(structure, bars);
  const barMeta = buildBarToSectionMeta(structure, bars);

  const mid = bpb === 3 ? 1.5 : bpb === 6 ? 3 : bpb / 2;
  const grid = 0.25;

  function sectionBaseSplitProb(sectionName) {
    const n = String(sectionName || "").toLowerCase();
    if (n.includes("chorus")) return 0.38;
    if (n.includes("bridge")) return 0.28;
    if (n.includes("verse")) return 0.18;
    if (n.includes("intro")) return 0.12;
    if (n.includes("outro")) return 0.12;
    return 0.2;
  }

  function sectionBaseAnticipProb(sectionName) {
    const n = String(sectionName || "").toLowerCase();
    if (n.includes("chorus")) return 0.22;
    if (n.includes("bridge")) return 0.18;
    if (n.includes("verse")) return 0.12;
    if (n.includes("intro")) return 0.08;
    if (n.includes("outro")) return 0.08;
    return 0.12;
  }

  function quantizeBeat(x) {
    return quantize(Number(x), grid);
  }

  function splitAt(segments, tSplit, newChord) {
    const t = Number(tSplit);
    if (!Number.isFinite(t)) return segments;
    const out = [];
    for (const seg of segments) {
      const s = Number(seg?.tBeats);
      const d = Number(seg?.durBeats);
      if (!Number.isFinite(s) || !Number.isFinite(d) || d <= 0) continue;
      const e = s + d;

      if (t <= s + 1e-6 || t >= e - 1e-6) {
        out.push(seg);
        continue;
      }

      const leftDur = t - s;
      const rightDur = e - t;
      out.push({ ...seg, durBeats: leftDur });
      out.push({ tBeats: t, durBeats: rightDur, chord: newChord ?? seg.chord });
    }
    return out;
  }

  const rawSegments = [];
  for (let barIdx = 0; barIdx < bars; barIdx += 1) {
    const cur = chordByBar[barIdx];
    if (!cur) continue;
    const next = barIdx + 1 < bars ? chordByBar[barIdx + 1] : null;

    const meta = barMeta[barIdx] || { name: "Section", isStart: barIdx === 0 };
    const barStart = barIdx * bpb;
    const barEnd = barStart + bpb;

    const curSym = String(cur?.symbol || "");
    const nextSym = String(next?.symbol || "");
    const nextIsDifferent = Boolean(next) && nextSym && nextSym !== curSym;

    // Higher flavor => more rhythmic harmony motion.
    const ft = f / 10;
    const splitProb = clamp(sectionBaseSplitProb(meta.name) + 0.18 * ft, 0, 0.75);
    const anticipProb = clamp(sectionBaseAnticipProb(meta.name) + 0.14 * ft, 0, 0.6);

    // Keep section starts stable; don't do mid-bar chord swaps right on the downbeat.
    const allowRhythmTricks = !meta.isStart;

    let segs = [{ tBeats: barStart, durBeats: bpb, chord: cur }];

    // Mid-bar change (often to the next chord) to avoid "one chord per bar" rigidity.
    if (allowRhythmTricks && nextIsDifferent && rand() < splitProb) {
      const tSplit = quantizeBeat(barStart + mid);
      if (tSplit > barStart + 1e-6 && tSplit < barEnd - 1e-6) {
        segs = splitAt(segs, tSplit, next);
      }
    }

    // Anticipation: bring the next chord in early at the end of the bar.
    if (allowRhythmTricks && nextIsDifferent && rand() < anticipProb) {
      const len = bpb === 6 ? 1 : 0.5;
      const tSplit = quantizeBeat(barEnd - len);
      if (tSplit > barStart + 1e-6 && tSplit < barEnd - 1e-6) {
        segs = splitAt(segs, tSplit, next);
      }
    }

    // Quantize and clamp.
    for (const s of segs) {
      const tBeats = quantizeBeat(s.tBeats);
      let durBeats = quantizeBeat(s.durBeats);
      durBeats = Math.max(grid, durBeats);
      const end = Math.min(barEnd, tBeats + durBeats);
      durBeats = Math.max(grid, end - tBeats);
      rawSegments.push({ tBeats, durBeats, chord: s.chord });
    }
  }

  rawSegments.sort((a, b) => a.tBeats - b.tBeats);

  // Merge adjacent segments if they're effectively the same chord.
  const merged = [];
  const eps = 1e-6;
  for (const seg of rawSegments) {
    const prev = merged[merged.length - 1];
    const sym = String(seg?.chord?.symbol || "");
    const prevSym = String(prev?.chord?.symbol || "");
    const t = Number(seg?.tBeats);
    const d = Number(seg?.durBeats);
    if (!Number.isFinite(t) || !Number.isFinite(d) || d <= 0) continue;

    if (prev && Math.abs((prev.tBeats + prev.durBeats) - t) < eps && sym && sym === prevSym) {
      prev.durBeats += d;
    } else {
      merged.push({ ...seg });
    }
  }

  const chordEvents = merged
    .map((s) => {
      const chord = s.chord || {};
      return {
        tBeats: Number(s.tBeats) || 0,
        durBeats: Number(s.durBeats) || grid,
        symbol: String(chord?.symbol || ""),
        tones: Array.isArray(chord?.tones) ? chord.tones : [],
        velocity: 0.72,
      };
    })
    .filter((e) => Number.isFinite(e.tBeats) && Number.isFinite(e.durBeats) && e.durBeats > 0)
    .sort((a, b) => a.tBeats - b.tBeats);

  const durs = chordEvents.map((e) => e.durBeats);
  const minDur = durs.length ? Math.min(...durs) : null;
  const maxDur = durs.length ? Math.max(...durs) : null;
  const midBar = chordEvents.filter((e) => {
    const off = ((e.tBeats % bpb) + bpb) % bpb;
    return off > 1e-6;
  }).length;

  return {
    chordEvents,
    report: {
      applied: true,
      totalEvents: chordEvents.length,
      midBarEvents: midBar,
      minDurBeats: minDur,
      maxDurBeats: maxDur,
      beatsPerBar: bpb,
      flavor: f,
    },
  };
}

function generateMelody({ scalePcs, structure, totalBars, beatsPerBar, seedKey }) {
  const rand = mulberry32(stringHash32(seedKey));
  const chordByBar = buildChordByBar(structure, totalBars);
  const scaleMidis = getScaleMidisInRange(scalePcs, 60, 84);

  // Rhythmic patterns as offsets within a bar (beats) + durations.
  // These create syncopation and phrase-like shapes without being too dense.
  const patterns4 = [
    { offs: [0, 0.5, 1.5, 2, 3], durs: [0.5, 1, 0.5, 1, 1] },
    { offs: [0, 1, 2, 2.5, 3.5], durs: [1, 1, 0.5, 1, 0.5] },
    { offs: [0.5, 1.5, 2.5, 3], durs: [1, 1, 0.5, 1] },
    { offs: [0, 1.5, 2, 3.5], durs: [1.5, 0.5, 1.5, 0.5] },
  ];
  const patterns3 = [
    { offs: [0, 1, 2], durs: [1, 1, 1] },
    { offs: [0, 0.5, 1.5, 2.5], durs: [0.5, 1, 1, 0.5] },
    { offs: [0.5, 1.5, 2], durs: [1, 0.5, 0.5] },
  ];
  const patterns6 = [
    { offs: [0, 1, 2.5, 3.5, 5], durs: [1, 1.5, 1, 1.5, 1] },
    { offs: [0.5, 2, 3, 4.5], durs: [1.5, 1, 1.5, 1.5] },
  ];

  const patterns =
    beatsPerBar === 4 ? patterns4 : beatsPerBar === 3 ? patterns3 : patterns6;

  const events = [];
  let prev = pick(rand, scaleMidis) ?? 72;

  for (let barIdx = 0; barIdx < totalBars; barIdx += 1) {
    const pat = pick(rand, patterns);
    if (!pat) continue;

    const chord = chordByBar[barIdx];
    const chordMidis = (Array.isArray(chord?.tones) ? chord.tones : [])
      .map((t) => noteNameToMidiLoose(t, 4))
      .filter((m) => Number.isFinite(m))
      .map((m) => {
        // push chord tones into melody range
        let x = m;
        while (x < 60) x += 12;
        while (x > 84) x -= 12;
        return x;
      });
    const chordChoices = chordMidis.length ? chordMidis : scaleMidis;

    for (let i = 0; i < pat.offs.length; i += 1) {
      const tBeats = barIdx * beatsPerBar + pat.offs[i];
      const durBeats = pat.durs[i] ?? 0.5;

      // Mostly chord tones, sometimes diatonic passing/neighbor tone.
      const choosePassing = rand() < 0.22;
      let midi = pick(rand, chordChoices) ?? prev;

      if (choosePassing) {
        const step = rand() < 0.5 ? -1 : 1;
        // Find nearest scale midi one step away.
        const target = midi + step;
        const snapped = snapMidiToScale(target, scalePcs, 2);
        midi = snapped;
      }

      // Encourage melodic contour: avoid long runs of same pitch.
      if (midi === prev && rand() < 0.7) {
        midi = pick(rand, chordChoices) ?? midi;
      }

      // Keep within bounds and diatonic.
      midi = clamp(snapMidiToScale(midi, scalePcs, 2), 60, 84);
      prev = midi;

      events.push({
        tBeats,
        durBeats,
        midi,
        note: midiToNoteName(midi),
        velocity: Math.round((0.55 + rand() * 0.4) * 100) / 100,
      });
    }
  }

  // Ensure monotonic tBeats.
  events.sort((a, b) => a.tBeats - b.tBeats);
  return events;
}

function buildScaleLadder(scalePcs, lo, hi) {
  const out = [];
  for (let m = lo; m <= hi; m += 1) {
    const pc = ((m % 12) + 12) % 12;
    if (scalePcs?.has?.(pc)) out.push(m);
  }
  return out;
}

function nearestIndex(arr, value) {
  if (!arr?.length) return 0;
  let bestIdx = 0;
  let bestD = Infinity;
  for (let i = 0; i < arr.length; i += 1) {
    const d = Math.abs(arr[i] - value);
    if (d < bestD) {
      bestD = d;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function generateMotivicMelody({ scalePcs, structure, totalBars, beatsPerBar, seedKey, motifStrength = 6 }) {
  const mt = clamp(Number(motifStrength) || 0, 0, 10) / 10;
  const rand = mulberry32(stringHash32(`${seedKey}:motif:${motifStrength}`));
  const chordByBar = buildChordByBar(structure, totalBars);
  const ladder = buildScaleLadder(scalePcs, 60, 84);
  if (!ladder.length) {
    return generateMelody({ scalePcs, structure, totalBars, beatsPerBar, seedKey });
  }

  const patterns4 = [
    { offs: [0, 1, 2.5, 3], durs: [1, 1, 0.5, 1] },
    { offs: [0.5, 1.5, 2, 3.5], durs: [1, 0.5, 1, 0.5] },
    { offs: [0, 1.5, 2, 3], durs: [1.5, 0.5, 0.5, 1] },
    { offs: [0, 2, 3.5], durs: [2, 1, 0.5] },
  ];
  const patterns3 = [
    { offs: [0, 1, 2], durs: [1, 1, 1] },
    { offs: [0, 1.5, 2.5], durs: [1.5, 0.5, 0.5] },
  ];
  const patterns6 = [
    { offs: [0, 1.5, 3, 4.5], durs: [1.5, 1.5, 1.5, 1.5] },
    { offs: [0, 2, 3.5, 5], durs: [2, 1.5, 1.5, 1] },
  ];
  const patterns = beatsPerBar === 4 ? patterns4 : beatsPerBar === 3 ? patterns3 : patterns6;

  const motifPat = pick(rand, patterns) ?? patterns[0];
  const motifLen = motifPat.offs.length;
  const motifSteps = new Array(motifLen).fill(0).map((_, i) => {
    if (i === 0) return 0;
    const r = rand();
    if (r < 0.45) return rand() < 0.5 ? -1 : 1;
    if (r < 0.78) return rand() < 0.5 ? -2 : 2;
    return rand() < 0.5 ? -3 : 3;
  });

  const events = [];
  let prevMidi = pick(rand, ladder) ?? 72;
  let prevIdx = nearestIndex(ladder, prevMidi);

  for (let barIdx = 0; barIdx < totalBars; barIdx += 1) {
    const useMotifRhythm = rand() < lerp(0.35, 0.86, mt);
    const pat = useMotifRhythm ? motifPat : pick(rand, patterns);
    if (!pat) continue;

    const chord = chordByBar[barIdx];
    const chordMidis = (Array.isArray(chord?.tones) ? chord.tones : [])
      .map((tn) => noteNameToMidiLoose(tn, 4))
      .filter((m) => Number.isFinite(m))
      .map((m) => {
        let x = m;
        while (x < 60) x += 12;
        while (x > 84) x -= 12;
        return x;
      });
    const chordTargets = chordMidis.length ? chordMidis : ladder;

    // Start near a chord tone each bar.
    let startMidi = pick(rand, chordTargets) ?? prevMidi;
    startMidi = clamp(snapMidiToScale(startMidi, scalePcs, 2), 60, 84);
    prevIdx = nearestIndex(ladder, startMidi);
    prevMidi = ladder[prevIdx] ?? startMidi;

    const barStartBeat = barIdx * beatsPerBar;
    for (let i = 0; i < pat.offs.length; i += 1) {
      const tBeats = barStartBeat + pat.offs[i];
      const durBeats = pat.durs[i] ?? 0.5;

      const follow = rand() < lerp(0.35, 0.9, mt);
      const step = follow
        ? motifSteps[i % motifLen]
        : (rand() < 0.5 ? -1 : 1) * (rand() < 0.7 ? 1 : 2);

      let idx = clamp(prevIdx + step, 0, ladder.length - 1);
      let midi = ladder[idx] ?? prevMidi;

      // Anchor to chord tones more on strong positions.
      const offInBar = pat.offs[i];
      const strong = Math.abs(offInBar - 0) < 1e-6 || Math.abs(offInBar - (beatsPerBar / 2)) < 0.26;
      if (strong && chordTargets.length && rand() < lerp(0.35, 0.75, mt)) {
        const target = pick(rand, chordTargets) ?? midi;
        const targetIdx = nearestIndex(ladder, target);
        idx = clamp(Math.round(lerp(idx, targetIdx, 0.55)), 0, ladder.length - 1);
        midi = ladder[idx] ?? midi;
      }

      if (midi === prevMidi && rand() < 0.65) {
        idx = clamp(idx + (rand() < 0.5 ? -1 : 1), 0, ladder.length - 1);
        midi = ladder[idx] ?? midi;
      }

      midi = clamp(midi, 60, 84);
      prevMidi = midi;
      prevIdx = nearestIndex(ladder, midi);

      events.push({
        tBeats,
        durBeats,
        midi,
        note: midiToNoteName(midi),
        velocity: Math.round((0.58 + rand() * 0.35) * 100) / 100,
      });
    }
  }

  events.sort((a, b) => a.tBeats - b.tBeats);
  return events;
}

function generateBass({ scalePcs, structure, totalBars, beatsPerBar, seedKey, uniqueBass = false }) {
  const rand = mulberry32(stringHash32(`${seedKey}:bass:${uniqueBass ? "unique" : "tight"}`));
  const chordByBar = buildChordByBar(structure, totalBars);
  const scaleMidis = getScaleMidisInRange(scalePcs, 28, 52);

  const events = [];
  for (let barIdx = 0; barIdx < totalBars; barIdx += 1) {
    const chord = chordByBar[barIdx];
    const chordMidis = (Array.isArray(chord?.tones) ? chord.tones : [])
      .map((t) => noteNameToMidiLoose(t, 4))
      .filter((m) => Number.isFinite(m))
      .map((m) => {
        let x = m;
        while (x < 28) x += 12;
        while (x > 52) x -= 12;
        return x;
      });

    const rootish = chordMidis.length ? chordMidis[0] : pick(rand, scaleMidis) ?? 40;
    const thirdish = chordMidis.length ? chordMidis[Math.min(1, chordMidis.length - 1)] : rootish + 3;
    const fifthish = chordMidis.length ? chordMidis[Math.min(2, chordMidis.length - 1)] : rootish + 7;
    const octaveish = rootish + 12;

    const t0 = barIdx * beatsPerBar;
    const u = Boolean(uniqueBass);

    const patterns4_tight = [
      [{ off: 0, dur: 4, choice: rootish }],
      [{ off: 0, dur: 2, choice: rootish }, { off: 2, dur: 2, choice: fifthish }],
      [{ off: 0, dur: 3, choice: rootish }, { off: 3, dur: 1, choice: rootish }],
      [{ off: 0, dur: 2, choice: rootish }, { off: 2.75, dur: 1.25, choice: rootish }],
    ];
    const patterns4_unique = [
      [{ off: 0, dur: 1.5, choice: rootish }, { off: 1.5, dur: 0.5, choice: rootish + (rand() < 0.5 ? -2 : 2) }, { off: 2, dur: 2, choice: fifthish }],
      [{ off: 0, dur: 1, choice: rootish }, { off: 1.5, dur: 0.5, choice: thirdish }, { off: 2, dur: 1, choice: fifthish }, { off: 3, dur: 1, choice: octaveish }],
      [{ off: 0, dur: 2, choice: rootish }, { off: 2, dur: 1, choice: fifthish }, { off: 3.5, dur: 0.5, choice: rootish + (rand() < 0.5 ? -1 : 1) }],
      [{ off: 0, dur: 1.5, choice: rootish }, { off: 2, dur: 1, choice: fifthish }, { off: 3, dur: 1, choice: rootish }],
    ];

    const patterns3_tight = [
      [{ off: 0, dur: 3, choice: rootish }],
      [{ off: 0, dur: 1.5, choice: rootish }, { off: 1.5, dur: 1.5, choice: fifthish }],
    ];
    const patterns3_unique = [
      [{ off: 0, dur: 1, choice: rootish }, { off: 1, dur: 1, choice: fifthish }, { off: 2, dur: 1, choice: octaveish }],
      [{ off: 0, dur: 1.5, choice: rootish }, { off: 1.5, dur: 0.5, choice: thirdish }, { off: 2, dur: 1, choice: rootish }],
    ];

    const patterns6_tight = [
      [{ off: 0, dur: 3, choice: rootish }, { off: 3, dur: 3, choice: fifthish }],
      [{ off: 0, dur: 6, choice: rootish }],
    ];
    const patterns6_unique = [
      [{ off: 0, dur: 1.5, choice: rootish }, { off: 1.5, dur: 1.5, choice: fifthish }, { off: 3, dur: 1.5, choice: octaveish }, { off: 4.5, dur: 1.5, choice: rootish }],
      [{ off: 0, dur: 2, choice: rootish }, { off: 2.5, dur: 0.5, choice: rootish + (rand() < 0.5 ? -2 : 2) }, { off: 3, dur: 3, choice: fifthish }],
    ];

    const patPool =
      beatsPerBar === 3
        ? (u ? patterns3_unique : patterns3_tight)
        : beatsPerBar === 6
          ? (u ? patterns6_unique : patterns6_tight)
          : (u ? patterns4_unique : patterns4_tight);

    const pattern = pick(rand, patPool) ?? patPool[0];
    for (const p of pattern) {
      let midi = Number(p.choice);
      midi = clamp(snapMidiToScale(midi, scalePcs, 2), 28, 52);
      const velBase = u ? 0.62 : 0.58;
      const vel = clamp(velBase + (rand() * 0.22), 0.2, 1);
      events.push({
        tBeats: t0 + p.off,
        durBeats: p.dur,
        midi,
        note: midiToNoteName(midi),
        velocity: Math.round(vel * 100) / 100,
      });
    }
  }

  events.sort((a, b) => a.tBeats - b.tBeats);
  return events;
}

function noteNameToPc(note) {
  const raw = String(note || "").trim();
  const m = raw.match(/^([A-Ga-g])([#b]?)/);
  if (!m) return null;
  const letter = m[1].toUpperCase();
  const accidental = m[2];
  const base = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[letter];
  if (base === undefined) return null;
  const acc = accidental === "#" ? 1 : accidental === "b" ? -1 : 0;
  return (base + acc + 12) % 12;
}

function parseKeyToScalePcs(keyStr) {
  const raw = String(keyStr || "").trim();
  // Accepts things like "C# minor", "Eb major", "A minor".
  // Also accepts bare tonics like "C" (assume major).
  const m = raw.match(/^\s*([A-Ga-g])\s*([#b]?)\s*(major|minor)?\b/i);
  if (!m) return null;
  const tonicPc = noteNameToPc(`${m[1]}${m[2]}`);
  if (!Number.isFinite(tonicPc)) return null;

  const mode = (m[3] || "major").toLowerCase();
  const intervals = mode === "minor" ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11];
  return new Set(intervals.map((i) => (tonicPc + i) % 12));
}

function snapMidiToScale(midi, scalePcs, maxSemitones = 2) {
  if (!Number.isFinite(midi) || !scalePcs?.has) return midi;
  const pc = ((midi % 12) + 12) % 12;
  if (scalePcs.has(pc)) return midi;

  for (let d = 1; d <= maxSemitones; d += 1) {
    const up = midi + d;
    const down = midi - d;
    if (scalePcs.has(((down % 12) + 12) % 12)) return down;
    if (scalePcs.has(((up % 12) + 12) % 12)) return up;
  }
  return midi;
}

function stripJsonFences(text) {
  if (!text) return text;
  const trimmed = text.trim();
  if (!trimmed.startsWith("```")) return trimmed;
  return trimmed
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();
}

export async function POST(req) {
  try {
    const perfNow = () => {
      const p = globalThis?.performance;
      return typeof p?.now === "function" ? p.now() : Date.now();
    };

    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
      return Response.json(
        {
          error:
            "Missing OPENAI_API_KEY. Create a .env.local with OPENAI_API_KEY=...",
        },
        { status: 500 }
      );
    }

    const body = await req.json();
    const mode = (body?.mode ?? "").toString().trim().toLowerCase();
    const userFeedback = (body?.userFeedback ?? "").toString().trim();
    const baseSong = body?.baseSong ?? null;
    const isReviseRequest = mode === "revise" || (userFeedback && baseSong);

    const artist = (body?.artist ?? "").toString().trim();
    const vibe = (body?.vibe ?? "").toString().trim();
    const seed = (body?.seed ?? "").toString().trim();
    const flavorRaw = Number(body?.flavor);
    const flavor = Number.isFinite(flavorRaw) ? clamp(flavorRaw, 0, 10) : 4;
    const melodySpaceRaw = Number(body?.melodySpace);
    const melodySpace = Number.isFinite(melodySpaceRaw) ? clamp(melodySpaceRaw, 0, 10) : 6;
    const humanizeRaw = Number(body?.humanize);
    const humanize = Number.isFinite(humanizeRaw) ? clamp(humanizeRaw, 0, 10) : 4;
    const motifStrengthRaw = Number(body?.motifStrength);
    const motifStrength = Number.isFinite(motifStrengthRaw) ? clamp(motifStrengthRaw, 0, 10) : 6;
    const uniqueBass = Boolean(body?.uniqueBass);
    const styleStrengthRaw = Number(body?.styleStrength);
    const styleStrength = Number.isFinite(styleStrengthRaw)
      ? clamp(styleStrengthRaw, 0, 10)
      : (artist ? 7 : 0);
    const variantsRaw = Number(body?.variants ?? body?.nVariants);
    const variants = Number.isFinite(variantsRaw) ? clamp(variantsRaw, 1, 3) : 1;
    // Default refine to false to keep latency/cost reasonable unless explicitly enabled.
    const refine = body?.refine === undefined ? false : Boolean(body?.refine);
    const debugEnabled = Boolean(body?.debug);

    const requestStartIso = new Date().toISOString();
    const requestStartPerf = perfNow();
    const timeline = [];
    const spanStack = [];

    async function span(name, meta, fn) {
      if (!debugEnabled) return await fn();
      const depth = spanStack.length;
      const startPerf = perfNow();
      const rec = {
        name: String(name || ""),
        depth,
        startMs: Math.round((startPerf - requestStartPerf) * 10) / 10,
        endMs: null,
        durationMs: null,
        meta: meta ?? null,
      };
      timeline.push(rec);
      spanStack.push(rec);
      try {
        return await fn();
      } finally {
        spanStack.pop();
        const endPerf = perfNow();
        rec.endMs = Math.round((endPerf - requestStartPerf) * 10) / 10;
        rec.durationMs = Math.round((endPerf - startPerf) * 10) / 10;
      }
    }

    const client = new OpenAI({ apiKey });
    const model = process.env.OPENAI_MODEL || "gpt-4o-mini";

    // Tune creativity based on flavor.
    // 0 -> conservative, 10 -> more exploratory.
    // Higher styleStrength slightly reduces randomness to keep the "style blueprint" coherent.
    const styleT = clamp(Number(styleStrength) || 0, 0, 10) / 10;
    const baseTemp = 0.65 + (flavor / 10) * 0.6;
    const temperature = Math.round(clamp(baseTemp - 0.15 * styleT, 0.25, 1.4) * 100) / 100;

    const system =
      "You are a music composition engine. You output ONLY valid JSON, no markdown, no commentary.";

    async function callJsonCompletion({ systemPrompt, userPrompt, temp, label, meta }) {
      return await span(
        `openai.chat.completions${label ? `:${label}` : ""}`,
        { model, temperature: Number.isFinite(temp) ? temp : temperature, ...(meta || {}) },
        async () => {
          const completion = await client.chat.completions.create({
            model,
            temperature: Number.isFinite(temp) ? temp : temperature,
            response_format: { type: "json_object" },
            messages: [
              { role: "system", content: systemPrompt },
              { role: "user", content: userPrompt },
            ],
          });

          const text = completion.choices?.[0]?.message?.content ?? "";
          const jsonText = stripJsonFences(text);
          const obj = JSON.parse(jsonText);
          return { obj, text, jsonText, usage: completion?.usage };
        }
      );
    }

    const spaceT = melodySpace / 10;
    const melMin = Math.round(lerp(60, 28, spaceT));
    const melMax = Math.round(lerp(140, 90, spaceT));
    const restGuidance = (() => {
      if (melodySpace >= 8) return "Aim for noticeable rests: in most bars leave ~0.75–1.5 beats empty and use occasional 2–3 beat held notes.";
      if (melodySpace >= 5) return "Include rests regularly: many bars should have at least ~0.5 beat of silence; mix in held notes (1.5–2 beats).";
      return "Keep some breathing room: avoid constant 16th-note streams; mix in held notes and occasional short rests.";
    })();

    // Optional: generate a high-level style blueprint from the inspiration artist.
    // This improves cohesion/"feel" without copying any specific songs.
    let styleProfile = null;
    let styleProfileRawText = null;
    let styleProfileJsonText = null;
    if (!isReviseRequest && artist && styleStrength > 0) {
      try {
        const styleSystem =
          "You are a music style analyst. Output ONLY valid JSON, no markdown, no commentary.";
        const styleUser = `Create a high-level style blueprint for composing an ORIGINAL song that feels inspired by the artist named below.

Artist (inspiration only): ${artist}
Vibe (optional): ${vibe || "(none)"}
Style strength (0-10): ${styleStrength}

Rules (very important):
- Do NOT name or reference any specific songs, lyrics, melodies, or chord progressions from real works.
- Do NOT output any recognizable motifs.
- Only provide abstract, general guidance: typical tempo range, harmonic language, rhythmic feel, arrangement patterns, melodic tendencies, bass approach, sound palette.

Return a single JSON object with this shape:
{
  "tempoBpmRange": [number, number],
  "timeSignatures": string[],
  "harmonicLanguage": string[],
  "chordMovement": string[],
  "melodyGuidelines": string[],
  "bassGuidelines": string[],
  "arrangementGuidelines": string[],
  "motifGuidelines": string[],
  "do": string[],
  "avoid": string[]
}`;

        const styleCompletion = await span(
          "openai.chat.completions:styleProfile",
          { model, temperature: 0.25 },
          async () => {
            return await client.chat.completions.create({
              model,
              temperature: 0.25,
              response_format: { type: "json_object" },
              messages: [
                { role: "system", content: styleSystem },
                { role: "user", content: styleUser },
              ],
            });
          }
        );
        styleProfileRawText = styleCompletion.choices?.[0]?.message?.content ?? "";
        styleProfileJsonText = stripJsonFences(styleProfileRawText);
        styleProfile = JSON.parse(styleProfileJsonText);
      } catch (e) {
        styleProfile = null;
        styleProfileRawText = null;
        styleProfileJsonText = null;
        // Non-fatal: continue without a style profile.
      }
    }

    function buildMainPrompt(variantIndex) {
      const vIdx = Number.isFinite(variantIndex) ? variantIndex : 0;
      const variantLine = variants > 1
        ? `\n  Variation: ${vIdx + 1}/${variants} (make this version meaningfully different from the other variations: different motif contour, bass groove, chord movement, or section contrast while staying coherent)`
        : "";

      return `Compose a fully original song idea with chords, melody, and bassline.${variantLine}

  Flavor (0-10): ${flavor}
  Interpretation:
  - 0–2: safe/pop, diatonic, familiar progressions, straighter rhythms.
  - 3–6: tasteful color (7ths/9ths/sus/add9), inversions, syncopation, stronger motifs.
  - 7–10: experimental (unexpected harmonic motion, more rhythmic variety, bolder voicings). Still playable on piano.

  Melody Space (0-10): ${melodySpace}
  - 0 = dense/continuous
  - 10 = phrased, melodic, with rests + held notes

  Humanize (0-10): ${humanize}
  - 0 = rigid/grid
  - 10 = more dynamic + less robotic feel (still quantized to 0.25 beats)

  Motif (0-10): ${motifStrength}
  - 0 = no intentional repetition
  - 10 = clear 1–2 bar hook that repeats with variation across sections

  Bassline Unique (toggle): ${uniqueBass ? "ON" : "OFF"}
  - OFF: chord-locked, longer notes, minimal fills (avoid "polka" arpeggio loops)
  - ON: still chord-locked, but more motion (passing tones/pickups) when it helps the groove

  Artist Adherence (0-10): ${styleStrength}
  - 0 = loosely inspired
  - 10 = stronger adherence to a high-level style blueprint (still fully original)

  Style Blueprint (high-level): ${styleProfile ? JSON.stringify(styleProfile) : "(none)"}

Constraints:
- Must be original; do NOT quote or reproduce any existing melody/chords from real songs.
- If an artist is provided, use it ONLY as high-level inspiration (instrumentation, tempo range, mood), not as a recognizable imitation.
- Keep it musically playable on piano.

Requested inspiration artist (optional): ${artist || "(none)"}
Vibe (optional): ${vibe || "(none)"}
Seed (optional): ${seed || "(none)"}

Workflow (internal; do NOT add extra fields to the output):
- First, invent 3 candidate 2-bar CHORUS hook motifs (a rhythmic cell + an interval contour).
- Pick the catchiest hook.
- Write the full song by developing that hook:
  - Chorus states the hook clearly (2 bars) and repeats it 2–4 times with small variations.
  - Verse uses a simpler "shadow" of the hook (rhythm or contour) with more space.
  - Bridge provides contrast (register shift, different rhythm, or harmonic twist) then returns to hook material.

Anti-bland constraints (very important):
- Avoid long scalar exercises: do not use more than 4 consecutive stepwise moves (up/down by 1–2 semitones) anywhere in the melody.
- Include at least 3 leaps of 4–9 semitones across the melody, and resolve each leap with stepwise motion.
- Use a distinctive rhythmic cell that recurs (syncopation encouraged). Include at least one pickup/anticipation into a section change.
- Melody and bass must cover the full form: the last melody note and the last bass note should end within the final bar (not 4+ bars early).
- Avoid ultra-cliche main loops: do not use I–vi–IV–V (or vi–IV–I–V) as the primary repeating progression.

Return a single JSON object with this shape:
{
  "title": string,
  "tempoBpm": number,
  "timeSignature": "4/4" | "3/4" | "6/8",
  "key": string,
  "structure": [
    {
      "name": "Intro"|"Verse"|"Chorus"|"Bridge"|"Outro"|string,
      "bars": number,
      "chords": [ { "bar": number, "symbol": string, "tones": string[] } ]
    }
  ],
  "melody": [ { "tBeats": number, "durBeats": number, "midi": number, "note": string, "velocity": number } ],
  "bass":   [ { "tBeats": number, "durBeats": number, "midi": number, "note": string, "velocity": number } ]
}

Rules:
- Total length: 16–32 bars.
- key must include a mode: use a value like "C major" or "A minor" (not just "C").
- Chords: keep one chord per bar in the JSON for simplicity, BUT you may repeat the same chord symbol across multiple consecutive bars (2–4 bar holds are common).
- Harmonic rhythm should feel musical: do NOT feel obligated to change chords every bar; vary the rate of chord changes by section (intro/verse can be slower; chorus can be more active).
- "bar" is the 1-based GLOBAL bar number across the whole song (1..totalBars).
- Harmony should follow the Flavor level: lower flavor = more conventional; higher flavor = more adventurous harmony and voice-leading.
- "tones" should be 4–6 note names when possible (include color tones), all playable on piano.
- Melody: ${melMin}–${melMax} events total; pitches between MIDI 48 and 84.
- Bass: 20–90 events total; pitches between MIDI 28 and 52.
- Melody/bass pitch policy depends on Flavor:
  - Flavor 0–3: strictly diatonic to the stated key.
  - Flavor 4–7: mostly diatonic; occasional chromatic approach/neighbor tones are allowed.
  - Flavor 8–10: may use chromaticism and outside notes sparingly for color.
- Melody should be catchy and varied: use rhythmic syncopation, varied note lengths (0.25/0.5/1/1.5/2/3 beats), and clear 1–2 bar motifs with variation across sections.
- Motif guidance: higher Motif means more repetition of the same rhythmic+interval idea with small variations; lower Motif means more through-composed lines.
- Melody phrasing requirement: ${restGuidance}
- Avoid "machine gun" melody: don't place a new note on every subdivision for long stretches.
- Bass should groove: prioritize roots (and sometimes 5ths/octaves) on strong beats; avoid constant arpeggiation.
- If Bassline Unique is OFF: favor sustained notes (1–4 beats) and simple, supportive movement.
- If Bassline Unique is ON: allow occasional pickups and diatonic approaches (still mostly sustained + chord-locked).
- Chord tones should fit the key at low Flavor. At higher Flavor (7–10), borrowed chords / modal mixture is allowed, but keep it musical and coherent.
- tBeats starts at 0 and increases; last event should end near the end of the song.
- velocity is 0.1–1.0.
`;
    }

    function postProcessSongInPlace(song, debug, variantIndex) {
      // Defensive post-process: keep melody/bass within key so playback doesn't sound "out of key"
      // even if the model slips in chromatic notes.
      const normalizedKey = normalizeKeyForParsing(song?.key);
      if (normalizedKey && normalizedKey !== song?.key) {
        song.key = normalizedKey;
      }

      const scalePcs = parseKeyToScalePcs(song?.key);
      const snapReport =
        debugEnabled
          ? {
              key: song?.key ?? null,
              scaleParsed: Boolean(scalePcs),
              melody: { total: 0, changed: 0, usedNote: 0, usedMidi: 0, mismatchedNoteMidi: 0 },
              bass: { total: 0, changed: 0, usedNote: 0, usedMidi: 0, mismatchedNoteMidi: 0 },
              chords: { totalTones: 0, changedTones: 0 },
              examples: [],
            }
          : null;

      // If we can parse the key, snap notes/tones into the scale.
      if (scalePcs) {
        const keyInfo = parseKeyInfo(song?.key);
        if (Array.isArray(song?.melody)) {
          song.melody = song.melody.map((e) => {
            const midiFromNote = noteNameToMidiStrict(e?.note);
            const midiFromField = Number(e?.midi);
            const midi0 = Number.isFinite(midiFromNote) ? midiFromNote : midiFromField;
            if (!Number.isFinite(midi0)) return e;

            let midi = midi0;
            if (!shouldKeepOutOfKeyMidi(midi0, scalePcs, flavor, "melody")) {
              midi = snapMidiToScale(midi0, scalePcs, 2);
            }
            midi = clamp(midi, 48, 84);

            if (snapReport) {
              snapReport.melody.total += 1;
              if (Number.isFinite(midiFromNote)) snapReport.melody.usedNote += 1;
              else if (Number.isFinite(midiFromField)) snapReport.melody.usedMidi += 1;
              if (Number.isFinite(midiFromNote) && Number.isFinite(midiFromField) && midiFromNote !== midiFromField) {
                snapReport.melody.mismatchedNoteMidi += 1;
              }
              if (midi !== midi0) {
                snapReport.melody.changed += 1;
                if (snapReport.examples.length < 25) {
                  snapReport.examples.push({
                    kind: "melody",
                    tBeats: Number(e?.tBeats) || 0,
                    beforeMidi: midi0,
                    afterMidi: midi,
                    beforeNote: midiToNoteName(midi0),
                    afterNote: midiToNoteName(midi),
                    source: Number.isFinite(midiFromNote) ? "note" : "midi",
                  });
                }
              }
            }
            return { ...e, midi, note: midiToNoteName(midi) };
          });
        }

        if (Array.isArray(song?.bass)) {
          song.bass = song.bass.map((e) => {
            const midiFromNote = noteNameToMidiStrict(e?.note);
            const midiFromField = Number(e?.midi);
            const midi0 = Number.isFinite(midiFromNote) ? midiFromNote : midiFromField;
            if (!Number.isFinite(midi0)) return e;

            let midi = midi0;
            if (!shouldKeepOutOfKeyMidi(midi0, scalePcs, flavor, "bass")) {
              midi = snapMidiToScale(midi0, scalePcs, 2);
            }
            midi = clamp(midi, 28, 52);

            if (snapReport) {
              snapReport.bass.total += 1;
              if (Number.isFinite(midiFromNote)) snapReport.bass.usedNote += 1;
              else if (Number.isFinite(midiFromField)) snapReport.bass.usedMidi += 1;
              if (Number.isFinite(midiFromNote) && Number.isFinite(midiFromField) && midiFromNote !== midiFromField) {
                snapReport.bass.mismatchedNoteMidi += 1;
              }
              if (midi !== midi0) {
                snapReport.bass.changed += 1;
                if (snapReport.examples.length < 25) {
                  snapReport.examples.push({
                    kind: "bass",
                    tBeats: Number(e?.tBeats) || 0,
                    beforeMidi: midi0,
                    afterMidi: midi,
                    beforeNote: midiToNoteName(midi0),
                    afterNote: midiToNoteName(midi),
                    source: Number.isFinite(midiFromNote) ? "note" : "midi",
                  });
                }
              }
            }
            return { ...e, midi, note: midiToNoteName(midi) };
          });
        }

        // Rebuild chord tones as diatonic chords in the key.
        if (Array.isArray(song?.structure)) {
          song.structure = song.structure.map((section) => {
            const chords = Array.isArray(section?.chords) ? section.chords : [];
            const nextChords = chords.map((c) => {
              const tones = Array.isArray(c?.tones) ? c.tones : [];
              const sym = String(c?.symbol || "");
              // Detect common chord qualities (maj7, m7, 7, maj9, etc.).
              // The previous regex missed cases like "maj7" because the 7 is preceded by a letter.
              const preferSeventh = flavor >= 3 || /7|9|11|13/i.test(sym);
              const rebuiltChord = rebuildChordSymbolAndTonesInKey({
                keyInfo,
                symbol: sym,
                tones,
                preferSeventh,
                keyNameForSpelling: song?.key,
              });
              const rebuilt = rebuiltChord.tones;

              if (snapReport) {
                snapReport.chords.totalTones += Array.isArray(tones) ? tones.length : 0;
                const beforeMidis = (Array.isArray(tones) ? tones : [])
                  .map((t) => noteNameToMidiLoose(t, 4))
                  .filter((m) => Number.isFinite(m));
                const afterMidis = (Array.isArray(rebuilt) ? rebuilt : [])
                  .map((t) => noteNameToMidiLoose(t, 4))
                  .filter((m) => Number.isFinite(m));

                const beforeSet = new Set(beforeMidis.map((m) => ((m % 12) + 12) % 12));
                const afterSet = new Set(afterMidis.map((m) => ((m % 12) + 12) % 12));
                let changed = false;
                if (beforeSet.size !== afterSet.size) changed = true;
                else {
                  for (const x of beforeSet) {
                    if (!afterSet.has(x)) {
                      changed = true;
                      break;
                    }
                  }
                }
                if (changed) {
                  snapReport.chords.changedTones += Math.max(1, afterSet.size);
                  if (snapReport.examples.length < 25) {
                    snapReport.examples.push({
                      kind: "chordRebuild",
                      bar: Number(c?.bar) || null,
                      beforeSymbol: c?.symbol ?? null,
                      afterSymbol: rebuiltChord.symbol ?? null,
                      beforeTones: tones,
                      afterTones: rebuilt,
                    });
                  }
                }
              }

              return { ...c, symbol: rebuiltChord.symbol, tones: rebuilt };
            });
            return { ...section, chords: nextChords };
          });
        }

      }

      // The remaining post-process steps should still run even if key parsing fails.
      // (e.g. key="C" without major/minor)
      const beatsPerBar = (() => {
        const raw = String(song?.timeSignature || "4/4");
        const [n] = raw.split("/");
        const beats = Number(n);
        return Number.isFinite(beats) && beats > 0 ? beats : 4;
      })();
      const totalBars = Array.isArray(song?.structure)
        ? song.structure.reduce((sum, s) => sum + (Number(s?.bars) || 0), 0)
        : 0;
      const seedKey = `${song?.title || "song"}|${artist}|${vibe}|${seed || ""}|${song?.key || ""}|style:${styleStrength}|motif:${motifStrength}|ub:${uniqueBass ? 1 : 0}|var:${variantIndex}`;

      // Harmonic rhythm smoothing.
      {
        const hrSeedKey = `${seedKey}|bpb:${beatsPerBar}`;
        const hr = smoothChordHarmonicRhythm(song?.structure, { totalBars, flavor, seedKey: hrSeedKey });
        song.structure = hr.structure;
        if (debug && hr?.report) {
          debug.postProcess = { ...(debug.postProcess || {}), harmonicRhythm: hr.report };
        }
      }

      // Avoid ultra-cliche primary chord loops (e.g. I–vi–IV–V) when they repeat.
      {
        const keyInfo = parseKeyInfo(song?.key);
        if (keyInfo?.tonicPc) {
          const rwSeedKey = `${seedKey}|bpb:${beatsPerBar}`;
          const rw = rewriteClicheProgressions(song?.structure, {
            totalBars,
            keyInfo,
            keyNameForSpelling: song?.key,
            flavor,
            seedKey: rwSeedKey,
          });
          song.structure = rw.structure;
          if (debug && rw?.report) {
            debug.postProcess = { ...(debug.postProcess || {}), harmonyQualityGate: rw.report };
          }
        }
      }

      // Chord timing/events for playback/export (allows mid-bar changes and varied durations).
      {
        const ceSeedKey = `${seedKey}|bpb:${beatsPerBar}`;
        const ce = generateChordEventsFromStructure(song?.structure, {
          totalBars,
          beatsPerBar,
          flavor,
          seedKey: ceSeedKey,
        });
        song.chordEvents = ce.chordEvents;
        if (debug && ce?.report) {
          debug.postProcess = { ...(debug.postProcess || {}), chordEvents: ce.report };
        }
      }

      // Quality gate regen.
      const melSummary = summarizeMelody(song?.melody);
      const melWasBoring = isMelodyBoring(melSummary);
      const melTooFewEvents = Array.isArray(song?.melody) ? song.melody.length < melMin : true;
      const melTooShort = isEventListTooShortForSong(song?.melody, { beatsPerBar, totalBars });
      const bassWasBoring = isBassBoring(song?.bass);
      const bassTooShort = isEventListTooShortForSong(song?.bass, { beatsPerBar, totalBars });
      const bassTooBusy = isBassTooBusy(song?.bass, { beatsPerBar, totalBars });

      if (totalBars > 0 && (melTooShort || melTooFewEvents || (melWasBoring && flavor <= 4))) {
        const useMotifGen = motifStrength >= 4;
        song.melody = useMotifGen
          ? generateMotivicMelody({
              scalePcs,
              structure: song.structure,
              totalBars,
              beatsPerBar,
              seedKey,
              motifStrength,
            })
          : generateMelody({
              scalePcs,
              structure: song.structure,
              totalBars,
              beatsPerBar,
              seedKey,
            });
        if (snapReport) {
          snapReport.melody.regenerated = true;
          if (melTooShort) snapReport.melody.regenReason = "tooShort";
          else if (melTooFewEvents) snapReport.melody.regenReason = "tooFewEvents";
          else snapReport.melody.regenReason = melSummary;
          snapReport.melody.regenMode = useMotifGen ? "motif" : "basic";
        }
      }

      if (
        totalBars > 0 &&
        (
          bassTooShort ||
          (bassWasBoring && flavor <= 4) ||
          (!uniqueBass && bassTooBusy && flavor <= 6)
        )
      ) {
        song.bass = generateBass({
          scalePcs,
          structure: song.structure,
          totalBars,
          beatsPerBar,
          seedKey,
          uniqueBass,
        });
        if (snapReport) {
          snapReport.bass.regenerated = true;
          snapReport.bass.regenUniqueBass = uniqueBass;
          if (bassTooShort) snapReport.bass.regenReason = "tooShort";
          if (!bassWasBoring && bassTooBusy) snapReport.bass.regenReason = "tooBusy";
        }
      }

      // Cohesion tightening.
      {
        const cohSeedKey = `${seedKey}|style:${styleStrength}`;
        const melTight = tightenMelodyToChords(song?.melody, {
          structure: song.structure,
          totalBars,
          beatsPerBar,
          scalePcs,
          flavor,
          styleStrength,
          seedKey: cohSeedKey,
        });
        song.melody = melTight.events;

        const bassTight = tightenBassToChords(song?.bass, {
          structure: song.structure,
          totalBars,
          beatsPerBar,
          scalePcs,
          flavor,
          styleStrength,
          seedKey: cohSeedKey,
        });
        song.bass = bassTight.events;

        if (debug) {
          debug.postProcess = {
            ...(debug.postProcess || {}),
            cohesion: { melody: melTight.report, bass: bassTight.report },
          };
        }
      }

      // Melody phrasing/space post-process.
      if (Array.isArray(song?.melody) && song.melody.length) {
        const phrased = humanizeMelodyPhrasing(song.melody, {
          beatsPerBar,
          totalBars,
          amount: melodySpace,
          seedKey,
        });
        song.melody = phrased.events;
        if (debug) {
          debug.postProcess = { ...(debug.postProcess || {}), melodyPhrasing: phrased.report };
        }
      }

      if (debug && snapReport) {
        debug.postProcess = { ...(debug.postProcess || {}), snapToKey: snapReport };
      }

      return { song, debug };
    }

    async function reviseSongFromUserFeedback(song) {
      const revSystem = "You are a music composition editor. Output ONLY valid JSON, no markdown, no commentary.";
      const beatsPerBar = (() => {
        const raw = String(song?.timeSignature || "4/4");
        const [n] = raw.split("/");
        const beats = Number(n);
        return Number.isFinite(beats) && beats > 0 ? beats : 4;
      })();
      const totalBars = Array.isArray(song?.structure)
        ? song.structure.reduce((sum, s) => sum + (Number(s?.bars) || 0), 0)
        : 0;

      const revUser = `Revise this EXISTING fully-original song JSON based on the user's feedback.

User feedback:
${userFeedback}

Rules:
- Keep it fully original; do NOT imitate or reference real songs.
- Make the MINIMUM changes needed to satisfy the feedback.
- Preserve the overall song schema exactly.
- Keep key/timeSignature/tempoBpm unless the user explicitly requests a change.
- Keep total bar count the same (${totalBars || "(unknown)"}).
- Keep all tBeats/durBeats quantized to 0.25 beats.
- Ensure melody (MIDI 48..84) and bass (MIDI 28..52) remain playable.

Context controls (may guide the edit):
- Flavor: ${flavor}/10
- Artist Adherence: ${styleStrength}/10
- Melody Space: ${melodySpace}/10
- Motif: ${motifStrength}/10
- Bassline Unique: ${uniqueBass ? "ON" : "OFF"}

Song JSON to revise:
${JSON.stringify(song, null, 2)}

Return the FULL revised song JSON (same top-level keys as input).`;

      const { obj } = await callJsonCompletion({
        systemPrompt: revSystem,
        userPrompt: revUser,
        temp: Math.max(0.25, temperature - 0.15),
        label: "reviseFromFeedback",
        meta: { variantIndex: 0 },
      });
      // Basic sanity: require at least structure/melody/bass to exist.
      if (!obj || !Array.isArray(obj?.structure) || !Array.isArray(obj?.melody) || !Array.isArray(obj?.bass)) {
        return song;
      }
      return obj;
    }

    function excerptEvents(events, maxBeats) {
      const list = Array.isArray(events) ? events : [];
      const maxT = Number(maxBeats);
      if (!Number.isFinite(maxT) || maxT <= 0) return list.slice(0, 64);
      return list
        .map((e) => ({ tBeats: Number(e?.tBeats), durBeats: Number(e?.durBeats), midi: Number(e?.midi), note: e?.note }))
        .filter((e) => Number.isFinite(e.tBeats) && e.tBeats < maxT)
        .slice(0, 96);
    }

    async function critiqueSong(song, variantIndex) {
      const critiqueSystem = "You are a music editor. Output ONLY valid JSON, no markdown, no commentary.";
      const beatsPerBar = (() => {
        const raw = String(song?.timeSignature || "4/4");
        const [n] = raw.split("/");
        const beats = Number(n);
        return Number.isFinite(beats) && beats > 0 ? beats : 4;
      })();
      const totalBars = Array.isArray(song?.structure)
        ? song.structure.reduce((sum, s) => sum + (Number(s?.bars) || 0), 0)
        : 0;
      const maxBeats = beatsPerBar * Math.min(8, Math.max(4, totalBars));
      const melSummary = summarizeMelody(song?.melody);
      const bassCount = Array.isArray(song?.bass) ? song.bass.length : 0;
      const chordCount = Array.isArray(song?.structure)
        ? song.structure.reduce((sum, s) => sum + (Array.isArray(s?.chords) ? s.chords.length : 0), 0)
        : 0;

      const critiqueUser = `You are reviewing an ORIGINAL generated song (no copying). Provide feedback and a minimal fix-plan.

Controls:
- Flavor: ${flavor}/10
- Artist Adherence: ${styleStrength}/10
- Melody Space: ${melodySpace}/10
- Motif: ${motifStrength}/10
- Bassline Unique: ${uniqueBass ? "ON" : "OFF"}

Song metadata:
- title: ${String(song?.title || "")}
- tempoBpm: ${Number(song?.tempoBpm) || ""}
- timeSignature: ${String(song?.timeSignature || "")}
- key: ${String(song?.key || "")}
- totalBars: ${totalBars}
- chordEvents: ${chordCount}
- melodySummary: ${JSON.stringify(melSummary)}
- bassEventCount: ${bassCount}

Structure/chords JSON:
${JSON.stringify(song?.structure || [], null, 2)}

Melody excerpt (first bars only):
${JSON.stringify(excerptEvents(song?.melody, maxBeats), null, 2)}

Bass excerpt (first bars only):
${JSON.stringify(excerptEvents(song?.bass, maxBeats), null, 2)}

Return a single JSON object with this shape:
{
  "score": number,
  "issues": string[],
  "revise": { "structure": boolean, "melody": boolean, "bass": boolean },
  "notes": { "structure": string, "melody": string, "bass": string },
  "whyThisFeelsOff": string
}

Guidelines:
- Be specific (e.g., "motif not repeating", "bass too busy", "chords generic", "melody lacks contour").
- Only set revise flags that are truly necessary.`;

      const { obj } = await callJsonCompletion({
        systemPrompt: critiqueSystem,
        userPrompt: critiqueUser,
        temp: 0.2,
        label: "critique",
        meta: { variantIndex },
      });
      return obj;
    }

    async function reviseStructure(song, critique, variantIndex) {
      const revSystem = "You are a music composition editor. Output ONLY valid JSON.";
      const revUser = `Revise ONLY the song's structure/chords to address this feedback, keeping it fully original.

Feedback:
${String(critique?.notes?.structure || "")}

Constraints:
- Keep key: ${String(song?.key || "")}
- Keep timeSignature: ${String(song?.timeSignature || "")}
- Keep total bar count the same as original.
- Keep chord tones 4–6 notes when possible.
- You may repeat chords across bars (2–4 bar holds).

Original structure:
${JSON.stringify(song?.structure || [], null, 2)}

Return JSON: { "structure": [ ... ] }`;

      const { obj } = await callJsonCompletion({
        systemPrompt: revSystem,
        userPrompt: revUser,
        temp: Math.max(0.2, temperature - 0.15),
        label: "reviseStructure",
        meta: { variantIndex },
      });
      if (obj?.structure && Array.isArray(obj.structure)) {
        return { ...song, structure: obj.structure };
      }
      return song;
    }

    async function reviseMelody(song, critique, variantIndex) {
      const revSystem = "You are a music composition editor. Output ONLY valid JSON.";
      const revUser = `Revise ONLY the melody to address this feedback, keeping it fully original.

Feedback:
${String(critique?.notes?.melody || "")}

Constraints:
- Keep key: ${String(song?.key || "")}
- Keep timeSignature: ${String(song?.timeSignature || "")}
- Keep tempoBpm: ${Number(song?.tempoBpm) || ""}
- Must fit the chord progression (provided below) and be catchy with motif/variation.
- Melody Space: ${melodySpace}/10 (${restGuidance})
- Motif: ${motifStrength}/10
- Pitches between MIDI 48 and 84
- Total events between ${melMin} and ${melMax}
- Quantize tBeats/durBeats to 0.25 beats

Chords/structure:
${JSON.stringify(song?.structure || [], null, 2)}

Return JSON: { "melody": [ ...events... ] }`;

      const { obj } = await callJsonCompletion({
        systemPrompt: revSystem,
        userPrompt: revUser,
        temp: Math.max(0.25, temperature - 0.1),
        label: "reviseMelody",
        meta: { variantIndex },
      });
      if (obj?.melody && Array.isArray(obj.melody)) {
        return { ...song, melody: obj.melody };
      }
      return song;
    }

    async function reviseBass(song, critique, variantIndex) {
      const revSystem = "You are a music composition editor. Output ONLY valid JSON.";
      const revUser = `Revise ONLY the bassline to address this feedback, keeping it fully original.

Feedback:
${String(critique?.notes?.bass || "")}

Constraints:
- Keep key: ${String(song?.key || "")}
- Keep timeSignature: ${String(song?.timeSignature || "")}
- Keep tempoBpm: ${Number(song?.tempoBpm) || ""}
- Bassline Unique: ${uniqueBass ? "ON" : "OFF"}
- Must lock to chords and avoid constant arpeggiation.
- Pitches between MIDI 28 and 52
- 20–90 events total
- Quantize tBeats/durBeats to 0.25 beats

Chords/structure:
${JSON.stringify(song?.structure || [], null, 2)}

Return JSON: { "bass": [ ...events... ] }`;

      const { obj } = await callJsonCompletion({
        systemPrompt: revSystem,
        userPrompt: revUser,
        temp: Math.max(0.25, temperature - 0.1),
        label: "reviseBass",
        meta: { variantIndex },
      });
      if (obj?.bass && Array.isArray(obj.bass)) {
        return { ...song, bass: obj.bass };
      }
      return song;
    }

    if (isReviseRequest) {
      if (!baseSong || typeof baseSong !== "object") {
        return Response.json(
          { error: "Missing baseSong for revise request." },
          { status: 400 }
        );
      }
      if (!userFeedback) {
        return Response.json(
          { error: "Missing userFeedback for revise request." },
          { status: 400 }
        );
      }

      let variantDebug =
        debugEnabled
          ? {
              mode: "revise",
              request: { artist, vibe, seed, flavor, styleStrength, melodySpace, humanize, motifStrength, uniqueBass, refine, debug: true },
              model,
              temperature,
              userFeedback,
            }
          : null;

      let songObj = await span("revise.openai", null, async () => await reviseSongFromUserFeedback(baseSong));
      ({ song: songObj, debug: variantDebug } = await span(
        "postProcess",
        { variantIndex: 0 },
        async () => postProcessSongInPlace(songObj, variantDebug, 0)
      ));

      let feedback = { score: null, issues: ["Applied user feedback."], notes: null, whyThisFeelsOff: null, revise: null };
      if (refine) {
        try {
          const critique = await span("refine.critique", { variantIndex: 0 }, async () => await critiqueSong(songObj, 0));
          feedback = {
            score: Number(critique?.score) || null,
            issues: Array.isArray(critique?.issues) ? critique.issues : [],
            notes: critique?.notes ?? null,
            whyThisFeelsOff: critique?.whyThisFeelsOff ?? null,
            revise: critique?.revise ?? null,
          };
          if (variantDebug) variantDebug.refine = { critique };
        } catch {
          // Non-fatal.
        }
      }

      if (debugEnabled && variantDebug) {
        variantDebug.timeline = timeline;
      }
      const debugOut = debugEnabled ? { startedAt: requestStartIso, timeline, variants: [variantDebug] } : null;
      return Response.json(
        debugOut ? { song: songObj, feedback, songs: [{ song: songObj, feedback }], debug: debugOut } : { song: songObj, feedback, songs: [{ song: songObj, feedback }] }
      );
    }

    const songs = [];
    const debugVariants = [];
    for (let i = 0; i < variants; i += 1) {
      const userPrompt = buildMainPrompt(i);
      const { obj: draftSong, text, jsonText, usage } = await callJsonCompletion({
        systemPrompt: system,
        userPrompt,
        temp: temperature,
        label: "draft",
        meta: { variantIndex: i },
      });

      let variantDebug =
        debugEnabled
          ? {
              variantIndex: i,
              request: { artist, vibe, seed, flavor, styleStrength, melodySpace, humanize, motifStrength, uniqueBass, variants, refine, debug: true },
              model,
              temperature,
              prompts: { system, user: userPrompt },
              rawModelOutput: text,
              parsedJsonText: jsonText,
              styleProfile: styleProfile
                ? {
                    profile: styleProfile,
                    rawModelOutput: styleProfileRawText,
                    parsedJsonText: styleProfileJsonText,
                  }
                : null,
              usage,
            }
          : null;

      let songObj = draftSong;
      ({ song: songObj, debug: variantDebug } = await span(
        "postProcess",
        { variantIndex: i },
        async () => postProcessSongInPlace(songObj, variantDebug, i)
      ));

      let feedback = null;
      if (refine) {
        try {
          const critique = await span("refine.critique", { variantIndex: i }, async () => await critiqueSong(songObj, i));
          feedback = {
            score: Number(critique?.score) || null,
            issues: Array.isArray(critique?.issues) ? critique.issues : [],
            notes: critique?.notes ?? null,
            whyThisFeelsOff: critique?.whyThisFeelsOff ?? null,
            revise: critique?.revise ?? null,
          };

          if (variantDebug) {
            variantDebug.refine = { critique };
          }

          const revise = critique?.revise ?? {};
          const doStructure = Boolean(revise?.structure);
          const doMelody = Boolean(revise?.melody);
          const doBass = Boolean(revise?.bass);

          if (doStructure) {
            songObj = await span("refine.reviseStructure", { variantIndex: i }, async () => await reviseStructure(songObj, critique, i));
          }
          if (doMelody) {
            songObj = await span("refine.reviseMelody", { variantIndex: i }, async () => await reviseMelody(songObj, critique, i));
          }
          if (doBass) {
            songObj = await span("refine.reviseBass", { variantIndex: i }, async () => await reviseBass(songObj, critique, i));
          }

          if (doStructure || doMelody || doBass) {
            ({ song: songObj, debug: variantDebug } = await span(
              "postProcess.afterRefine",
              { variantIndex: i },
              async () => postProcessSongInPlace(songObj, variantDebug, i)
            ));
            if (variantDebug) {
              variantDebug.refine.applied = { structure: doStructure, melody: doMelody, bass: doBass };
            }
          }
        } catch (e) {
          feedback = feedback || { issues: [] };
          feedback.issues = [...(feedback.issues || []), "Refine pass failed; returning the initial draft."];
          if (variantDebug) {
            variantDebug.refine = { error: e?.message || String(e) };
          }
        }
      }

      songs.push({ song: songObj, feedback });
      if (debugEnabled) {
        if (variantDebug) variantDebug.timeline = timeline;
        debugVariants.push(variantDebug);
      }
    }

    const debugOut = debugEnabled ? { startedAt: requestStartIso, timeline, variants: debugVariants } : null;
    const first = songs[0] ?? null;
    return Response.json(
      debugOut
        ? { song: first?.song ?? null, feedback: first?.feedback ?? null, songs, debug: debugOut }
        : { song: first?.song ?? null, feedback: first?.feedback ?? null, songs }
    );
  } catch (err) {
    console.error("/api/generate failed", err);
    return Response.json(
      {
        error: "Failed to generate song.",
        detail: err?.message || String(err),
      },
      { status: 500 }
    );
  }
}
