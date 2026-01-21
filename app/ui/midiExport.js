"use client";

import { noteNameToMidiSafe } from "./music";

function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}

function encodeVlq(value) {
  // Variable Length Quantity (7-bit chunks, MSB continuation)
  let v = Math.max(0, value | 0);
  const bytes = [v & 0x7f];
  v >>= 7;
  while (v > 0) {
    bytes.unshift((v & 0x7f) | 0x80);
    v >>= 7;
  }
  return bytes;
}

function strBytes(s) {
  return Array.from(new TextEncoder().encode(String(s)));
}

function u16be(n) {
  const v = n & 0xffff;
  return [(v >> 8) & 0xff, v & 0xff];
}

function u32be(n) {
  const v = n >>> 0;
  return [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
}

function parseTimeSignature(ts) {
  const raw = String(ts || "4/4").trim();
  const [nnRaw, ddRaw] = raw.split("/");
  const nn = clamp(Number(nnRaw) || 4, 1, 32);
  const dd = [1, 2, 4, 8, 16, 32].includes(Number(ddRaw)) ? Number(ddRaw) : 4;
  return { nn, dd };
}

function beatsPerBarFromTimeSignature(ts) {
  // Matches the app's playback semantics: beatsPerBar = numerator.
  const { nn } = parseTimeSignature(ts);
  return nn;
}

function toVelocity01(v) {
  const n = Number(v);
  return Number.isFinite(n) ? clamp(n, 0.05, 1) : 0.8;
}

function addMetaEvent(track, deltaTicks, type, dataBytes) {
  track.push(...encodeVlq(deltaTicks), 0xff, type, dataBytes.length, ...dataBytes);
}

function addMidiEvent(track, deltaTicks, status, data1, data2) {
  track.push(...encodeVlq(deltaTicks), status & 0xff, data1 & 0x7f, data2 & 0x7f);
}

function addProgramChange(track, deltaTicks, channel, program) {
  track.push(
    ...encodeVlq(deltaTicks),
    ((0xc0 | (channel & 0x0f)) & 0xff),
    (program & 0x7f)
  );
}

function buildTrackChunk(trackBytes) {
  return [...strBytes("MTrk"), ...u32be(trackBytes.length), ...trackBytes];
}

function buildHeaderChunk({ format, ntrks, division }) {
  return [
    ...strBytes("MThd"),
    ...u32be(6),
    ...u16be(format),
    ...u16be(ntrks),
    ...u16be(division),
  ];
}

function buildNoteEvents(notes, { channel, ppq }) {
  const events = [];
  for (const n of Array.isArray(notes) ? notes : []) {
    const tick = Math.max(0, Math.round(Number(n?.tick) || 0));
    const dur = Math.max(1, Math.round(Number(n?.durTicks) || ppq / 4));
    const midi = clamp(Math.round(Number(n?.midi) || 60), 0, 127);
    const vel = clamp(Math.round(toVelocity01(n?.velocity01) * 127), 1, 127);

    events.push({ tick, kind: "on", midi, vel, channel });
    events.push({ tick: tick + dur, kind: "off", midi, vel: 0, channel });
  }

  events.sort((a, b) => {
    if (a.tick !== b.tick) return a.tick - b.tick;
    if (a.kind !== b.kind) return a.kind === "off" ? -1 : 1;
    return a.midi - b.midi;
  });

  return events;
}

function buildFormat0Midi({
  tempoBpm,
  timeSignature,
  trackName,
  channel = 0,
  ppq = 480,
  notes = [], // [{tick, durTicks, midi, velocity01}]
}) {
  const bpm = clamp(Number(tempoBpm) || 100, 30, 300);
  const { nn, dd } = parseTimeSignature(timeSignature);
  const ddPow = Math.round(Math.log2(dd));

  // Collect note-on/note-off events.
  const events = [];
  for (const n of Array.isArray(notes) ? notes : []) {
    const tick = Math.max(0, Math.round(Number(n?.tick) || 0));
    const dur = Math.max(1, Math.round(Number(n?.durTicks) || ppq / 4));
    const midi = clamp(Math.round(Number(n?.midi) || 60), 0, 127);
    const vel = clamp(Math.round(toVelocity01(n?.velocity01) * 127), 1, 127);

    events.push({ tick, kind: "on", midi, vel });
    events.push({ tick: tick + dur, kind: "off", midi, vel: 0 });
  }

  // Sort: by tick, then note-off before note-on at the same tick.
  events.sort((a, b) => {
    if (a.tick !== b.tick) return a.tick - b.tick;
    if (a.kind !== b.kind) return a.kind === "off" ? -1 : 1;
    return a.midi - b.midi;
  });

  const track = [];

  // Track name
  if (trackName) {
    const nameBytes = strBytes(trackName);
    addMetaEvent(track, 0, 0x03, nameBytes);
  }

  // Tempo
  const mpqn = Math.round(60000000 / bpm); // microseconds per quarter note
  addMetaEvent(track, 0, 0x51, [(mpqn >> 16) & 0xff, (mpqn >> 8) & 0xff, mpqn & 0xff]);

  // Time signature
  // cc = 24 MIDI clocks/metronome click, bb = 8 32nd notes/quarter.
  addMetaEvent(track, 0, 0x58, [nn & 0xff, ddPow & 0xff, 24, 8]);

  // Program change (optional); use Acoustic Grand Piano (0)
  track.push(...encodeVlq(0), (0xc0 | (channel & 0x0f)) & 0xff, 0x00);

  // Notes
  let lastTick = 0;
  for (const e of events) {
    const delta = Math.max(0, e.tick - lastTick);
    lastTick = e.tick;

    if (e.kind === "on") {
      addMidiEvent(track, delta, 0x90 | (channel & 0x0f), e.midi, e.vel);
    } else {
      addMidiEvent(track, delta, 0x80 | (channel & 0x0f), e.midi, 0);
    }
  }

  // End of track
  addMetaEvent(track, 0, 0x2f, []);

  const trackChunk = buildTrackChunk(track);
  const headerChunk = buildHeaderChunk({ format: 0, ntrks: 1, division: ppq });
  return new Uint8Array([...headerChunk, ...trackChunk]);
}

function buildFormat1Midi({
  tempoBpm,
  timeSignature,
  title,
  ppq = 480,
  melodyNotes = [],
  bassNotes = [],
  chordNotes = [],
}) {
  const bpm = clamp(Number(tempoBpm) || 100, 30, 300);
  const { nn, dd } = parseTimeSignature(timeSignature);
  const ddPow = Math.round(Math.log2(dd));
  const mpqn = Math.round(60000000 / bpm);

  // Track 0: conductor/meta
  const meta = [];
  addMetaEvent(meta, 0, 0x03, strBytes(String(title || "Song")));
  addMetaEvent(meta, 0, 0x51, [(mpqn >> 16) & 0xff, (mpqn >> 8) & 0xff, mpqn & 0xff]);
  addMetaEvent(meta, 0, 0x58, [nn & 0xff, ddPow & 0xff, 24, 8]);
  addMetaEvent(meta, 0, 0x2f, []);

  // Track 1: melody (channel 0)
  const melody = [];
  addMetaEvent(melody, 0, 0x03, strBytes(`${title || "Song"} - Melody`));
  addProgramChange(melody, 0, 0, 0);

  const melEvents = buildNoteEvents(melodyNotes, { channel: 0, ppq });
  let lastTick = 0;
  for (const e of melEvents) {
    const delta = Math.max(0, e.tick - lastTick);
    lastTick = e.tick;
    if (e.kind === "on") addMidiEvent(melody, delta, 0x90 | 0, e.midi, e.vel);
    else addMidiEvent(melody, delta, 0x80 | 0, e.midi, 0);
  }
  addMetaEvent(melody, 0, 0x2f, []);

  // Track 2: bass (channel 1)
  const bass = [];
  addMetaEvent(bass, 0, 0x03, strBytes(`${title || "Song"} - Bass`));
  addProgramChange(bass, 0, 1, 32); // Acoustic Bass

  const bassEvents = buildNoteEvents(bassNotes, { channel: 1, ppq });
  lastTick = 0;
  for (const e of bassEvents) {
    const delta = Math.max(0, e.tick - lastTick);
    lastTick = e.tick;
    if (e.kind === "on") addMidiEvent(bass, delta, 0x90 | 1, e.midi, e.vel);
    else addMidiEvent(bass, delta, 0x80 | 1, e.midi, 0);
  }
  addMetaEvent(bass, 0, 0x2f, []);

  // Track 3: chords (channel 2)
  const chords = [];
  addMetaEvent(chords, 0, 0x03, strBytes(`${title || "Song"} - Chords`));
  addProgramChange(chords, 0, 2, 0);

  const chordEvents = buildNoteEvents(chordNotes, { channel: 2, ppq });
  lastTick = 0;
  for (const e of chordEvents) {
    const delta = Math.max(0, e.tick - lastTick);
    lastTick = e.tick;
    if (e.kind === "on") addMidiEvent(chords, delta, 0x90 | 2, e.midi, e.vel);
    else addMidiEvent(chords, delta, 0x80 | 2, e.midi, 0);
  }
  addMetaEvent(chords, 0, 0x2f, []);

  const header = buildHeaderChunk({ format: 1, ntrks: 4, division: ppq });
  const chunks = [
    ...buildTrackChunk(meta),
    ...buildTrackChunk(melody),
    ...buildTrackChunk(bass),
    ...buildTrackChunk(chords),
  ];

  return new Uint8Array([...header, ...chunks]);
}

function buildChordTimeline(structure) {
  // Same logic as player: supports global or local chord.bar.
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

function buildChordNotesFromChordEvents(chordEvents, { ppq }) {
  const notes = [];
  for (const e of Array.isArray(chordEvents) ? chordEvents : []) {
    const tBeats = Number(e?.tBeats);
    const durBeats = Number(e?.durBeats);
    if (!Number.isFinite(tBeats) || !Number.isFinite(durBeats) || durBeats <= 0) continue;

    const velocity01 = toVelocity01(e?.velocity ?? 0.75);
    const tones = Array.isArray(e?.tones) ? e.tones : [];
    const midis = tones
      .map((t) => noteNameToMidiSafe(t))
      .filter((m) => Number.isFinite(m));

    for (const midi of midis) {
      notes.push({
        tick: Math.round(tBeats * ppq),
        durTicks: Math.round(Math.max(0.05, durBeats) * ppq),
        midi,
        velocity01,
      });
    }
  }
  return notes;
}

export function buildMidiForMelody(song) {
  const ppq = 480;
  const notes = (Array.isArray(song?.melody) ? song.melody : [])
    .map((e) => {
      const tBeats = Number(e?.tBeats);
      const durBeats = Number(e?.durBeats);
      const midi = Number(e?.midi);
      if (!Number.isFinite(tBeats) || !Number.isFinite(durBeats) || !Number.isFinite(midi)) return null;
      return {
        tick: Math.round(tBeats * ppq),
        durTicks: Math.round(Math.max(0.05, durBeats) * ppq),
        midi,
        velocity01: toVelocity01(e?.velocity),
      };
    })
    .filter(Boolean);

  return buildFormat0Midi({
    tempoBpm: song?.tempoBpm,
    timeSignature: song?.timeSignature,
    trackName: `${song?.title || "Song"} - Melody`,
    channel: 0,
    ppq,
    notes,
  });
}

export function buildMidiForBass(song) {
  const ppq = 480;
  const notes = (Array.isArray(song?.bass) ? song.bass : [])
    .map((e) => {
      const tBeats = Number(e?.tBeats);
      const durBeats = Number(e?.durBeats);
      const midi = Number(e?.midi);
      if (!Number.isFinite(tBeats) || !Number.isFinite(durBeats) || !Number.isFinite(midi)) return null;
      return {
        tick: Math.round(tBeats * ppq),
        durTicks: Math.round(Math.max(0.05, durBeats) * ppq),
        midi,
        velocity01: toVelocity01(e?.velocity),
      };
    })
    .filter(Boolean);

  return buildFormat0Midi({
    tempoBpm: song?.tempoBpm,
    timeSignature: song?.timeSignature,
    trackName: `${song?.title || "Song"} - Bass`,
    channel: 1,
    ppq,
    notes,
  });
}

export function buildMidiForChords(song) {
  const ppq = 480;
  const beatsPerBar = beatsPerBarFromTimeSignature(song?.timeSignature);

  const notes = (() => {
    if (Array.isArray(song?.chordEvents) && song.chordEvents.length) {
      return buildChordNotesFromChordEvents(song.chordEvents, { ppq });
    }

    const timeline = buildChordTimeline(song?.structure || []);
    const out = [];
    for (const c of timeline) {
      const globalBar = Math.max(1, Number(c?.globalBar) || 1);
      const tBeats = (globalBar - 1) * beatsPerBar;
      const durBeats = beatsPerBar;
      const velocity01 = 0.75;

      const tones = Array.isArray(c?.tones) ? c.tones : [];
      const midis = tones
        .map((t) => noteNameToMidiSafe(t))
        .filter((m) => Number.isFinite(m));

      for (const midi of midis) {
        out.push({
          tick: Math.round(tBeats * ppq),
          durTicks: Math.round(durBeats * ppq),
          midi,
          velocity01,
        });
      }
    }
    return out;
  })();

  return buildFormat0Midi({
    tempoBpm: song?.tempoBpm,
    timeSignature: song?.timeSignature,
    trackName: `${song?.title || "Song"} - Chords`,
    channel: 2,
    ppq,
    notes,
  });
}

export function buildMidiForAll(song) {
  const ppq = 480;

  const melodyNotes = (Array.isArray(song?.melody) ? song.melody : [])
    .map((e) => {
      const tBeats = Number(e?.tBeats);
      const durBeats = Number(e?.durBeats);
      const midi = Number(e?.midi);
      if (!Number.isFinite(tBeats) || !Number.isFinite(durBeats) || !Number.isFinite(midi)) return null;
      return {
        tick: Math.round(tBeats * ppq),
        durTicks: Math.round(Math.max(0.05, durBeats) * ppq),
        midi,
        velocity01: toVelocity01(e?.velocity),
      };
    })
    .filter(Boolean);

  const bassNotes = (Array.isArray(song?.bass) ? song.bass : [])
    .map((e) => {
      const tBeats = Number(e?.tBeats);
      const durBeats = Number(e?.durBeats);
      const midi = Number(e?.midi);
      if (!Number.isFinite(tBeats) || !Number.isFinite(durBeats) || !Number.isFinite(midi)) return null;
      return {
        tick: Math.round(tBeats * ppq),
        durTicks: Math.round(Math.max(0.05, durBeats) * ppq),
        midi,
        velocity01: toVelocity01(e?.velocity),
      };
    })
    .filter(Boolean);

  const beatsPerBar = beatsPerBarFromTimeSignature(song?.timeSignature);
  const chordNotes = (() => {
    if (Array.isArray(song?.chordEvents) && song.chordEvents.length) {
      return buildChordNotesFromChordEvents(song.chordEvents, { ppq });
    }

    const timeline = buildChordTimeline(song?.structure || []);
    const out = [];
    for (const c of timeline) {
      const globalBar = Math.max(1, Number(c?.globalBar) || 1);
      const tBeats = (globalBar - 1) * beatsPerBar;
      const durBeats = beatsPerBar;
      const velocity01 = 0.75;
      const tones = Array.isArray(c?.tones) ? c.tones : [];
      const midis = tones
        .map((t) => noteNameToMidiSafe(t))
        .filter((m) => Number.isFinite(m));
      for (const midi of midis) {
        out.push({
          tick: Math.round(tBeats * ppq),
          durTicks: Math.round(durBeats * ppq),
          midi,
          velocity01,
        });
      }
    }
    return out;
  })();

  return buildFormat1Midi({
    tempoBpm: song?.tempoBpm,
    timeSignature: song?.timeSignature,
    title: song?.title || "Song",
    ppq,
    melodyNotes,
    bassNotes,
    chordNotes,
  });
}

export function downloadMidiBytes(bytes, filename) {
  const blob = new Blob([bytes], { type: "audio/midi" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename || "track.mid";
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
