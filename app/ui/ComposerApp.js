"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Piano from "./Piano";
import SongPlayer from "./SongPlayer";
import DebugTimeline from "./DebugTimeline";
import { midiToNoteName, noteNameToMidiSafe } from "./music";
import {
  buildMidiForBass,
  buildMidiForChords,
  buildMidiForAll,
  buildMidiForMelody,
  downloadMidiBytes,
} from "./midiExport";

function classNames(...parts) {
  return parts.filter(Boolean).join(" ");
}

function Spinner({ className }) {
  return (
    <div
      className={classNames(
        "ui-spinner h-4 w-4 animate-spin rounded-full border-2",
        className
      )}
      aria-label="Loading"
    />
  );
}

function ToggleSwitch({ checked, onChange, label = "", disabled = false }) {
  return (
    <label
      className={classNames("ui-switch", disabled ? "ui-switch-disabled" : "")}
      aria-disabled={disabled ? "true" : "false"}
    >
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        disabled={disabled}
      />
      <span className="ui-switch-track" aria-hidden="true">
        <span className="ui-switch-thumb" />
      </span>
      {label ? <span className="ui-switch-text">{label}</span> : null}
    </label>
  );
}

function LoadingFun() {
  return (
    <div className="ui-surface flex items-center gap-3 rounded-xl px-4 py-3 text-sm">
      <div className="relative h-7 w-7">
        <div className="absolute inset-0 rounded-full border" style={{ borderColor: "var(--ui-border)" }} />
        <div className="ui-spinner absolute inset-0 animate-spin rounded-full border-2 border-transparent" />
        <div className="absolute left-1/2 top-1/2 h-1.5 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full" style={{ background: "var(--ui-text)" }} />
      </div>
      <div>
        <div className="font-medium">Composing…</div>
        <div className="ui-muted text-xs">
          This can take a bit — we’re building chords, melody, and bass.
        </div>
      </div>
    </div>
  );
}

const SAVED_STORAGE_KEY = "aicompose:savedGenerations:v1";
const SAVED_MAX_ITEMS = 25;

function safeJsonParse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function safeNowIso() {
  try {
    return new Date().toISOString();
  } catch {
    return "";
  }
}

function safeRandomId() {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  } catch {
    // ignore
  }
  return `${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
}

function computeTotalBars(song) {
  const structure = Array.isArray(song?.structure) ? song.structure : [];
  return structure.reduce((sum, s) => sum + (Number(s?.bars) || 0), 0);
}

function normalizeSnapshot({ outputs, activeOutput, request }) {
  const list = Array.isArray(outputs) ? outputs : [];
  const idx = Math.max(0, Math.min(Number(activeOutput) || 0, list.length - 1));
  return {
    outputs: list,
    activeOutput: idx,
    request: request ?? null,
  };
}

function snapshotToSummary(snapshot) {
  const song = snapshot?.outputs?.[snapshot?.activeOutput]?.song ?? null;
  return {
    title: String(song?.title || "Untitled").trim() || "Untitled",
    tempoBpm: Number(song?.tempoBpm) || 100,
    key: String(song?.key || "").trim() || "(unknown key)",
    timeSignature: String(song?.timeSignature || "4/4").trim() || "4/4",
    totalBars: computeTotalBars(song),
  };
}

function buildAicompFile({ snapshot, meta }) {
  return {
    format: "aicompose",
    version: 1,
    exportedAt: safeNowIso(),
    meta: meta || null,
    data: normalizeSnapshot(snapshot || {}),
  };
}

function downloadJsonObject(obj, filename) {
  const text = JSON.stringify(obj, null, 2);
  const blob = new Blob([text], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function safeFilenameBase(title) {
  const safe = String(title || "song")
    .trim()
    .replace(/[^a-z0-9\- _]+/gi, "")
    .replace(/\s+/g, " ")
    .slice(0, 64);
  return safe || "song";
}

export default function ComposerApp() {
  const [artist, setArtist] = useState("");
  const [vibe, setVibe] = useState("minimal, modern, catchy");
  const [seed, setSeed] = useState("");
  const [flavor, setFlavor] = useState(5); // 0 (safe/pop) .. 10 (experimental)
  const [styleStrength, setStyleStrength] = useState(5); // 0 (loose inspiration) .. 10 (strong style adherence)
  const [melodySpace, setMelodySpace] = useState(5); // 0 (dense) .. 10 (space/phrasing)
  const [motifStrength, setMotifStrength] = useState(5); // 0 (free) .. 10 (more motif/repetition)
  const [humanize, setHumanize] = useState(5); // 0 (grid) .. 10 (more human timing/dynamics)
  const [uniqueBass, setUniqueBass] = useState(false);

  const [showAdvanced, setShowAdvanced] = useState(false);
  const [enableFlavor, setEnableFlavor] = useState(false);
  const [enableStyleStrength, setEnableStyleStrength] = useState(false);
  const [enableMelodySpace, setEnableMelodySpace] = useState(false);
  const [enableMotifStrength, setEnableMotifStrength] = useState(false);
  const [enableHumanize, setEnableHumanize] = useState(false);
  const [enableBassline, setEnableBassline] = useState(false);

  const [variants, setVariants] = useState(3); // 1..3
  const [refine, setRefine] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [song, setSong] = useState(null);
  const [outputs, setOutputs] = useState([]); // [{ song, feedback? }]
  const [activeOutput, setActiveOutput] = useState(0);
  const [debugMode, setDebugMode] = useState(false);
  const [showDebugger, setShowDebugger] = useState(false);
  const [debugTab, setDebugTab] = useState("timeline");
  const [lastRequest, setLastRequest] = useState(null);
  const [apiDebug, setApiDebug] = useState(null);

  const [savedGenerations, setSavedGenerations] = useState([]);

  const [userFeedbackText, setUserFeedbackText] = useState("");
  const [reviseLoading, setReviseLoading] = useState(false);

  const [track, setTrack] = useState("melody"); // all | melody | bass | chords

  const [pinnedMidis, setPinnedMidis] = useState([]);
  const [pinnedLabel, setPinnedLabel] = useState("");
  const [pinnedTones, setPinnedTones] = useState([]);

  const songRenderKey = useMemo(() => {
    if (!song) return "no-song";
    const title = String(song?.title || "");
    const tempo = String(song?.tempoBpm || "");
    const ts = String(song?.timeSignature || "");
    const m = Array.isArray(song?.melody) ? song.melody.length : 0;
    const b = Array.isArray(song?.bass) ? song.bass.length : 0;
    const s = Array.isArray(song?.structure) ? song.structure.length : 0;
    return `${title}|${tempo}|${ts}|m${m}|b${b}|s${s}`;
  }, [song]);

  const auditionRef = useRef(null);
  const importFileRef = useRef(null);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(SAVED_STORAGE_KEY);
      const parsed = safeJsonParse(raw);
      const list = Array.isArray(parsed) ? parsed : [];
      const cleaned = list
        .filter((x) => x && typeof x === "object" && x.id && x.snapshot)
        .slice(0, SAVED_MAX_ITEMS);
      setSavedGenerations(cleaned);
    } catch {
      setSavedGenerations([]);
    }
  }, []);

  function persistSavedList(next) {
    try {
      localStorage.setItem(SAVED_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore (quota / privacy mode)
    }
  }

  function addSavedGeneration(snapshot, { source = "auto" } = {}) {
    const normalized = normalizeSnapshot(snapshot || {});
    const summary = snapshotToSummary(normalized);
    const item = {
      id: safeRandomId(),
      createdAt: safeNowIso(),
      source,
      summary,
      snapshot: normalized,
    };

    setSavedGenerations((prev) => {
      const next = [item, ...(Array.isArray(prev) ? prev : [])].slice(0, SAVED_MAX_ITEMS);
      persistSavedList(next);
      return next;
    });
    return item;
  }

  function removeSavedGeneration(id) {
    const key = String(id || "");
    if (!key) return;
    setSavedGenerations((prev) => {
      const next = (Array.isArray(prev) ? prev : []).filter((x) => String(x?.id) !== key);
      persistSavedList(next);
      return next;
    });
  }

  function clearSavedGenerations() {
    setSavedGenerations([]);
    try {
      localStorage.removeItem(SAVED_STORAGE_KEY);
    } catch {
      // ignore
    }
  }

  function loadSavedGeneration(item) {
    const snap = item?.snapshot;
    const normalized = normalizeSnapshot(snap || {});
    const nextOutputs = normalized.outputs;
    const idx = normalized.activeOutput;
    const nextSong = nextOutputs?.[idx]?.song ?? null;

    setOutputs(nextOutputs);
    setActiveOutput(idx);
    setSong(nextSong);
    setLastRequest(normalized.request);
    setApiDebug(null);
    setUserFeedbackText("");
    setTrack("melody");
    setPinnedMidis([]);
    setPinnedLabel("");
    setPinnedTones([]);
  }

  function downloadTrackMidi(kind) {
    if (!song) return;
    const safeTitle = String(song?.title || "song")
      .trim()
      .replace(/[^a-z0-9\- _]+/gi, "")
      .replace(/\s+/g, " ")
      .slice(0, 64) || "song";

    if (kind === "melody") {
      const bytes = buildMidiForMelody(song);
      downloadMidiBytes(bytes, `${safeTitle}-melody.mid`);
    } else if (kind === "bass") {
      const bytes = buildMidiForBass(song);
      downloadMidiBytes(bytes, `${safeTitle}-bass.mid`);
    } else if (kind === "chords") {
      const bytes = buildMidiForChords(song);
      downloadMidiBytes(bytes, `${safeTitle}-chords.mid`);
    } else if (kind === "all") {
      const bytes = buildMidiForAll(song);
      downloadMidiBytes(bytes, `${safeTitle}-all.mid`);
    }
  }

  function exportCurrentAicomp() {
    if (!song) return;
    const snapshot = { outputs, activeOutput, request: lastRequest };
    const file = buildAicompFile({
      snapshot,
      meta: { title: song?.title ?? null, tempoBpm: song?.tempoBpm ?? null, key: song?.key ?? null },
    });
    const base = safeFilenameBase(song?.title || "song");
    downloadJsonObject(file, `${base}.aicomp`);
  }

  function exportSavedAicomp(item) {
    const summary = item?.summary;
    const file = buildAicompFile({ snapshot: item?.snapshot, meta: { savedId: item?.id, createdAt: item?.createdAt } });
    const base = safeFilenameBase(summary?.title || "song");
    downloadJsonObject(file, `${base}.aicomp`);
  }

  async function onImportAicompFile(e) {
    const file = e?.target?.files?.[0];
    if (!file) return;

    try {
      const text = await file.text();
      const obj = safeJsonParse(text);
      if (!obj || typeof obj !== "object") throw new Error("Invalid file.");

      // Accept our exported container format.
      let snap = null;
      if (obj?.format === "aicompose" && Number(obj?.version) === 1 && obj?.data) {
        snap = obj.data;
      } else if (obj?.outputs) {
        // Loose format: allow pasting a raw snapshot.
        snap = obj;
      }
      const normalized = normalizeSnapshot(snap || {});
      if (!Array.isArray(normalized.outputs) || !normalized.outputs.length) {
        throw new Error("File does not contain any outputs.");
      }

      const saved = addSavedGeneration(normalized, { source: "import" });
      loadSavedGeneration(saved);
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      // allow importing same file twice
      if (importFileRef.current) importFileRef.current.value = "";
    }
  }

  const totalBars = useMemo(() => {
    if (!song?.structure?.length) return 0;
    return song.structure.reduce((sum, s) => sum + (Number(s.bars) || 0), 0);
  }, [song]);

  const beatsPerBar = useMemo(() => {
    const raw = String(song?.timeSignature || "4/4");
    const [n] = raw.split("/");
    const beats = Number(n);
    return Number.isFinite(beats) && beats > 0 ? beats : 4;
  }, [song]);

  const sectionsWithOffsets = useMemo(() => {
    const structure = Array.isArray(song?.structure) ? song.structure : [];
    let startBar = 1;
    let startBeat = 0;
    return structure.map((section) => {
      const bars = Number(section?.bars) || 0;
      const out = {
        section,
        startBar,
        endBar: startBar + Math.max(0, bars) - 1,
        startBeat,
        endBeat: startBeat + Math.max(0, bars) * beatsPerBar,
      };
      startBar += Math.max(0, bars);
      startBeat += Math.max(0, bars) * beatsPerBar;
      return out;
    });
  }, [song, beatsPerBar]);

  function groupEventsByTime(events) {
    const cleaned = (Array.isArray(events) ? events : [])
      .map((e) => ({ tBeats: Number(e?.tBeats), midi: Number(e?.midi) }))
      .filter((e) => Number.isFinite(e.tBeats) && Number.isFinite(e.midi))
      .sort((a, b) => a.tBeats - b.tBeats || a.midi - b.midi);

    const groups = [];
    const epsilon = 1e-6;
    for (const e of cleaned) {
      const last = groups[groups.length - 1];
      if (!last || Math.abs(last.tBeats - e.tBeats) > epsilon) {
        groups.push({ tBeats: e.tBeats, midis: [e.midi] });
      } else {
        last.midis.push(e.midi);
      }
    }
    for (const g of groups) {
      g.midis = [...new Set(g.midis)].sort((a, b) => a - b);
    }
    return groups;
  }

  const melodyGroupsBySection = useMemo(() => {
    const events = Array.isArray(song?.melody) ? song.melody : [];
    return sectionsWithOffsets.map(({ startBeat, endBeat }) => {
      const inSection = events.filter((e) => {
        const t = Number(e?.tBeats);
        return Number.isFinite(t) && t >= startBeat && t < endBeat;
      });
      return groupEventsByTime(inSection);
    });
  }, [song, sectionsWithOffsets]);

  const bassGroupsBySection = useMemo(() => {
    const events = Array.isArray(song?.bass) ? song.bass : [];
    return sectionsWithOffsets.map(({ startBeat, endBeat }) => {
      const inSection = events.filter((e) => {
        const t = Number(e?.tBeats);
        return Number.isFinite(t) && t >= startBeat && t < endBeat;
      });
      return groupEventsByTime(inSection);
    });
  }, [song, sectionsWithOffsets]);

  async function onGenerate() {
    setError("");
    setLoading(true);
    try {
      const payload = {
        artist,
        vibe,
        seed,
        variants,
        ...(enableFlavor ? { flavor } : {}),
        // Send 0 when OFF so the server doesn't default to styleStrength=7 just because artist is set.
        styleStrength: enableStyleStrength ? styleStrength : 0,
        ...(enableMelodySpace ? { melodySpace } : {}),
        ...(enableMotifStrength ? { motifStrength } : {}),
        ...(enableHumanize ? { humanize } : {}),
        ...(enableBassline ? { uniqueBass } : {}),
        refine,
        debug: debugMode,
      };
      setLastRequest(payload);
      const res = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      let data = null;
      let rawText = "";
      try {
        data = await res.json();
      } catch {
        rawText = await res.text().catch(() => "");
      }
      if (!res.ok) {
        const msg =
          (data?.error ? String(data.error) : "Request failed") +
          (data?.detail ? `\n${String(data.detail)}` : rawText ? `\n${rawText}` : "") +
          `\n(status ${res.status})`;
        throw new Error(msg);
      }
      const nextOutputs = Array.isArray(data?.songs)
        ? data.songs
        : data?.song
          ? [{ song: data.song, feedback: data?.feedback ?? null }]
          : [];

      const nextSong = nextOutputs?.[0]?.song ?? null;
      setOutputs(nextOutputs);
      setActiveOutput(0);
      setSong(nextSong);
      setApiDebug(data?.debug ?? null);
      if (nextSong) {
        addSavedGeneration({ outputs: nextOutputs, activeOutput: 0, request: payload }, { source: "generate" });
      }
      setUserFeedbackText("");
      setTrack("melody");
      setPinnedMidis([]);
      setPinnedLabel("");
      setPinnedTones([]);

      const nextBeatsPerBar = (() => {
        const raw = String((nextSong || {})?.timeSignature || "4/4");
        const [n] = raw.split("/");
        const beats = Number(n);
        return Number.isFinite(beats) && beats > 0 ? beats : 4;
      })();

      const structure = Array.isArray(nextSong?.structure) ? nextSong.structure : [];
      let startBar = 1;
      let startBeat = 0;
      const metas = structure.map((section) => {
        const bars = Number(section?.bars) || 0;
        const out = {
          section,
          startBar,
          startBeat,
          endBeat: startBeat + Math.max(0, bars) * nextBeatsPerBar,
        };
        startBar += Math.max(0, bars);
        startBeat += Math.max(0, bars) * nextBeatsPerBar;
        return out;
      });

      const melodyEvents = Array.isArray(nextSong?.melody) ? nextSong.melody : [];
      const byTime = (events) => {
        const cleaned = (Array.isArray(events) ? events : [])
          .map((e) => ({ tBeats: Number(e?.tBeats), midi: Number(e?.midi) }))
          .filter((e) => Number.isFinite(e.tBeats) && Number.isFinite(e.midi))
          .sort((a, b) => a.tBeats - b.tBeats || a.midi - b.midi);
        const groups = [];
        const epsilon = 1e-6;
        for (const e of cleaned) {
          const last = groups[groups.length - 1];
          if (!last || Math.abs(last.tBeats - e.tBeats) > epsilon) {
            groups.push({ tBeats: e.tBeats, midis: [e.midi] });
          } else {
            last.midis.push(e.midi);
          }
        }
        for (const g of groups) {
          g.midis = [...new Set(g.midis)].sort((a, b) => a - b);
        }
        return groups;
      };

      let selected = null;
      for (const meta of metas) {
        const inSection = melodyEvents.filter((e) => {
          const t = Number(e?.tBeats);
          return Number.isFinite(t) && t >= meta.startBeat && t < meta.endBeat;
        });
        const groups = byTime(inSection);
        if (groups.length) {
          const g = groups[0];
          const globalBar = Math.max(1, Math.floor(g.tBeats / nextBeatsPerBar) + 1);
          const localBar = Math.max(1, globalBar - meta.startBar + 1);
          const tones = g.midis.map((m) => midiToNoteName(m));
          selected = {
            midis: g.midis,
            tones,
            label: `${meta.section?.name || "Section"} · ${localBar}:${tones.join("+")}`,
          };
          break;
        }
      }

      if (selected) {
        setPinnedMidis(selected.midis);
        setPinnedTones(selected.tones);
        setPinnedLabel(selected.label);
      } else {
        setPinnedMidis([]);
        setPinnedTones([]);
        setPinnedLabel("");
      }
    } catch (e) {
      setError(e?.message || String(e));
    } finally {
      setLoading(false);
    }
  }

  async function onReviseFromFeedback() {
    if (!song || reviseLoading) return;
    const trimmed = String(userFeedbackText || "").trim();
    if (!trimmed) return;

    setError("");
    setReviseLoading(true);
    try {
      const baseSong = outputs?.[activeOutput]?.song ?? song;
      const payload = {
        mode: "revise",
        userFeedback: trimmed,
        baseSong,
        artist,
        vibe,
        seed,
        ...(enableFlavor ? { flavor } : {}),
        styleStrength: enableStyleStrength ? styleStrength : 0,
        ...(enableMelodySpace ? { melodySpace } : {}),
        ...(enableMotifStrength ? { motifStrength } : {}),
        ...(enableHumanize ? { humanize } : {}),
        ...(enableBassline ? { uniqueBass } : {}),
        refine,
        debug: debugMode,
      };

      setLastRequest(payload);
      const res = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      let data = null;
      let rawText = "";
      try {
        data = await res.json();
      } catch {
        rawText = await res.text().catch(() => "");
      }
      if (!res.ok) {
        const msg =
          (data?.error ? String(data.error) : "Request failed") +
          (data?.detail ? `\n${String(data.detail)}` : rawText ? `\n${rawText}` : "") +
          `\n(status ${res.status})`;
        throw new Error(msg);
      }

      const revisedSong = data?.song ?? null;
      if (!revisedSong) throw new Error("No song returned from revise.");

      const nextOutputs = (() => {
        const prev = outputs;
        const list = Array.isArray(prev) && prev.length ? [...prev] : [{ song: baseSong, feedback: null }];
        const idx = Math.max(0, Math.min(activeOutput, list.length - 1));
        list[idx] = { ...(list[idx] || {}), song: revisedSong, feedback: data?.feedback ?? list[idx]?.feedback ?? null };
        return list;
      })();

      setSong(revisedSong);
      setApiDebug(data?.debug ?? null);
      setOutputs(nextOutputs);

      addSavedGeneration({ outputs: nextOutputs, activeOutput, request: payload }, { source: "revise" });

      setPinnedMidis([]);
      setPinnedLabel("");
      setPinnedTones([]);
    } finally {
      setReviseLoading(false);
    }
  }

  function pinChord(sectionName, chord) {
    const tones = Array.isArray(chord?.tones) ? chord.tones : [];
    const midis = tones
      .map((t) => noteNameToMidiSafe(t))
      .filter((m) => Number.isFinite(m));
    setPinnedMidis(midis);
    setPinnedTones(tones);
    setPinnedLabel(`${sectionName} · ${chord?.bar}:${chord?.symbol}`);
    auditionRef.current?.(midis, "chords");
  }

  function pinMidi(sectionName, localBar, midi) {
    const note = midiToNoteName(midi);
    setPinnedMidis([midi]);
    setPinnedTones([note]);
    setPinnedLabel(`${sectionName} · ${localBar}:${note}`);
    auditionRef.current?.([midi], "melody");
  }

  function pinMidiGroup(sectionName, localBar, midis) {
    const sorted = [...new Set((Array.isArray(midis) ? midis : []).filter((m) => Number.isFinite(m)))].sort(
      (a, b) => a - b
    );
    const tones = sorted.map((m) => midiToNoteName(m));
    setPinnedMidis(sorted);
    setPinnedTones(tones);
    setPinnedLabel(`${sectionName} · ${localBar}:${tones.join("+")}`);
    auditionRef.current?.(sorted, track);
  }

  const structureTitle = useMemo(() => {
    if (track === "bass") return "Structure + Bass";
    if (track === "melody") return "Structure + Melody";
    if (track === "all") return "Structure + All";
    return "Structure + Chords";
  }, [track]);

  function pinSingleTone(tone) {
    const midi = noteNameToMidiSafe(tone);
    if (!Number.isFinite(midi)) return;
    setPinnedMidis([midi]);
    setPinnedTones([tone]);
    setPinnedLabel(`Note · ${tone}`);
    auditionRef.current?.([midi], track);
  }

  function applyTrack(nextTrack) {
    setTrack(nextTrack);
    if (!song) return;

    if (nextTrack === "all") {
      setPinnedMidis([]);
      setPinnedTones([]);
      setPinnedLabel("");
      return;
    }

    if (nextTrack === "chords") {
      for (const { section } of sectionsWithOffsets) {
        const chords = Array.isArray(section?.chords) ? section.chords : [];
        if (chords.length) {
          pinChord(section?.name || "Section", chords[0]);
          return;
        }
      }
      setPinnedMidis([]);
      setPinnedTones([]);
      setPinnedLabel("");
      return;
    }

    const groupsBySection = nextTrack === "bass" ? bassGroupsBySection : melodyGroupsBySection;
    for (let idx = 0; idx < sectionsWithOffsets.length; idx += 1) {
      const meta = sectionsWithOffsets[idx];
      const groups = groupsBySection[idx] || [];
      if (!groups.length) continue;
      const first = groups[0];
      const globalBar = Math.max(1, Math.floor(first.tBeats / beatsPerBar) + 1);
      const localBar = Math.max(1, globalBar - meta.startBar + 1);
      pinMidiGroup(meta.section?.name || "Section", localBar, first.midis);
      return;
    }
    setPinnedMidis([]);
    setPinnedTones([]);
    setPinnedLabel("");
  }

  const debugBundle = useMemo(() => {
    if (!song) return null;

    const beats = beatsPerBar;

    const chordTimeline = (() => {
      const sections = Array.isArray(song?.structure) ? song.structure : [];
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
          timeline.push({
            sectionName: section?.name,
            globalBar,
            symbol: c?.symbol,
            tones: Array.isArray(c?.tones) ? c.tones : [],
          });
        }
        barOffset += Number(section?.bars) || 0;
      }

      timeline.sort((a, b) => a.globalBar - b.globalBar);
      return timeline;
    })();

    const chordEvents = (() => {
      if (Array.isArray(song?.chordEvents) && song.chordEvents.length) {
        return song.chordEvents
          .map((e) => {
            const tones = Array.isArray(e?.tones) ? e.tones : [];
            const midis = tones
              .map((t) => noteNameToMidiSafe(t))
              .filter((m) => Number.isFinite(m));
            return {
              tBeats: Number(e?.tBeats) || 0,
              durBeats: Number(e?.durBeats) || beats,
              symbol: e?.symbol,
              tones,
              velocity: Number(e?.velocity),
              midis,
            };
          })
          .sort((a, b) => a.tBeats - b.tBeats);
      }

      return chordTimeline.map((c) => {
        const tBeats = (Math.max(1, Number(c.globalBar) || 1) - 1) * beats;
        const midis = (c.tones || [])
          .map((t) => noteNameToMidiSafe(t))
          .filter((m) => Number.isFinite(m));
        return {
          ...c,
          tBeats,
          durBeats: beats,
          midis,
        };
      });
    })();

    return {
      capturedAt: new Date().toISOString(),
      request: lastRequest,
      activeOutput,
      apiDebugRoot: apiDebug,
      apiDebug: Array.isArray(apiDebug?.variants) ? (apiDebug.variants[activeOutput] ?? null) : apiDebug,
      finalSong: song,
      derived: {
        beatsPerBar: beats,
        totalBars,
        track,
        selection: { midis: pinnedMidis, label: pinnedLabel, tones: pinnedTones },
        sectionsWithOffsets,
        melodyGroupsBySection,
        bassGroupsBySection,
        chordTimeline,
        chordEvents,
      },
    };
  }, [song, apiDebug, activeOutput, lastRequest, beatsPerBar, totalBars, track, pinnedMidis, pinnedLabel, pinnedTones, sectionsWithOffsets, melodyGroupsBySection, bassGroupsBySection]);

  async function copyDebugToClipboard() {
    if (!debugBundle) return;
    const text = JSON.stringify(debugBundle, null, 2);
    await navigator.clipboard.writeText(text);
  }

  function downloadDebugJson() {
    if (!debugBundle) return;
    const text = JSON.stringify(debugBundle, null, 2);
    const blob = new Blob([text], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "aicompose-debug.json";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function downloadTimelineJson() {
    if (!debugBundle) return;
    const root = debugBundle?.apiDebugRoot;
    const variant = debugBundle?.apiDebug;
    const payload = {
      capturedAt: new Date().toISOString(),
      startedAt: root?.startedAt ?? null,
      activeOutput: debugBundle?.activeOutput ?? null,
      request: debugBundle?.request ?? null,
      timeline: root?.timeline ?? null,
      variantTimeline: variant?.timeline ?? null,
    };
    const text = JSON.stringify(payload, null, 2);
    const blob = new Blob([text], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "aicompose-generation-timeline.json";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  const savedPanel = (
    <div className="ui-surface rounded-xl px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-sm font-medium">Saved</div>
          <div className="ui-muted text-[11px]">Stored locally in your browser (this device).</div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              if (!song) return;
              addSavedGeneration({ outputs, activeOutput, request: lastRequest }, { source: "manual" });
            }}
            disabled={!song}
            className="ui-btn ui-btn-secondary px-3 py-2 text-xs"
          >
            Save current
          </button>
          <button
            type="button"
            onClick={exportCurrentAicomp}
            disabled={!song}
            className="ui-btn ui-btn-secondary px-3 py-2 text-xs"
          >
            Export .aicomp
          </button>
          <button
            type="button"
            onClick={() => importFileRef.current?.click()}
            className="ui-btn ui-btn-secondary px-3 py-2 text-xs"
          >
            Import
          </button>
          <button
            type="button"
            onClick={clearSavedGenerations}
            className="ui-btn ui-btn-secondary px-3 py-2 text-xs"
            disabled={!savedGenerations.length}
          >
            Clear
          </button>
          <input
            ref={importFileRef}
            type="file"
            accept=".aicomp,.json,application/json"
            className="hidden"
            onChange={onImportAicompFile}
          />
        </div>
      </div>

      {!savedGenerations.length ? (
        <div className="ui-muted mt-3 text-xs">No saved generations yet.</div>
      ) : (
        <div className="mt-3 space-y-2">
          {savedGenerations.slice(0, SAVED_MAX_ITEMS).map((item) => {
            const s = item?.summary || {};
            return (
              <div
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border px-3 py-2"
                style={{ borderColor: "var(--ui-border)" }}
              >
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium">{s.title || "Untitled"}</div>
                  <div className="ui-muted text-[11px]">
                    {s.key} · {s.tempoBpm} BPM · {s.timeSignature} · {s.totalBars || "?"} bars
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => loadSavedGeneration(item)}
                    className="ui-btn ui-btn-primary px-3 py-2 text-xs"
                  >
                    Open
                  </button>
                  <button
                    type="button"
                    onClick={() => exportSavedAicomp(item)}
                    className="ui-btn ui-btn-secondary px-3 py-2 text-xs"
                  >
                    Export
                  </button>
                  <button
                    type="button"
                    onClick={() => removeSavedGeneration(item.id)}
                    className="ui-btn ui-btn-secondary px-3 py-2 text-xs"
                  >
                    Delete
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );

  return (
    <div className="space-y-6">
      <div className="space-y-5">
        <div>
          <label className="text-sm font-medium">Artist (inspiration)</label>
          <input
            value={artist}
            onChange={(e) => setArtist(e.target.value)}
            placeholder="e.g., Daft Punk"
            className="ui-input mt-2 w-full px-4 py-3 text-sm"
          />
        </div>

        <div>
          <label className="text-sm font-medium">Vibe</label>
          <input
            value={vibe}
            onChange={(e) => setVibe(e.target.value)}
            placeholder="minimal, modern, uplifting"
            className="ui-input mt-2 w-full px-4 py-3 text-sm"
          />
        </div>

        <div>
          <label className="text-sm font-medium">Seed</label>
          <input
            value={seed}
            onChange={(e) => setSeed(e.target.value)}
            placeholder="0"
            className="ui-input mt-2 w-full px-4 py-3 text-sm"
          />
        </div>

        <div className="ui-surface rounded-xl px-4 py-3">
          <div className="flex items-center justify-between">
            <div>
              <div className="text-sm font-medium">Variants</div>
              <div className="ui-muted text-[11px]">
                Generate a few options to pick from
              </div>
            </div>
            <div className="ui-pill rounded-full px-2 py-0.5 text-xs font-medium">
              {variants}
            </div>
          </div>
          <div className="mt-3 flex items-center gap-2">
            {[1, 2, 3].map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => setVariants(n)}
                className={classNames(
                  "ui-btn px-3 py-1 text-xs",
                  variants === n ? "ui-btn-primary" : "ui-btn-secondary"
                )}
              >
                {n}
              </button>
            ))}
          </div>

          <div className="mt-3 flex items-center justify-between">
            <div>
              <div className="text-sm font-medium">Refine</div>
              <div className="ui-muted text-[11px]">
                Extra critique + targeted fix pass (slower)
              </div>
            </div>
            <ToggleSwitch checked={refine} onChange={setRefine} />
          </div>
        </div>

        <div className="ui-surface rounded-xl px-4 py-3">
          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            className="flex w-full items-center justify-between gap-3"
            aria-expanded={showAdvanced}
          >
            <div className="text-left">
              <div className="text-sm font-medium">Advanced Options</div>
              <div className="ui-muted text-[11px]">
                Flavor · Adherence · Melody Space · Motif · Humanize · Bassline
              </div>
            </div>
            <div className="ui-pill rounded-full px-3 py-1 text-xs font-medium">
              {showAdvanced ? "Hide" : "Show"}
            </div>
          </button>

          {showAdvanced ? (
            <div className="mt-3 space-y-3">
              <div
                className={classNames(
                  "ui-surface ui-adv-option rounded-xl px-4 py-3",
                  enableFlavor ? "ui-adv-option-on" : "ui-adv-option-off"
                )}
              >
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-medium">Flavor</div>
                    <div className="ui-muted text-[11px]">
                      0 = safe/pop · 10 = experimental
                    </div>
                  </div>
                  <ToggleSwitch checked={enableFlavor} onChange={setEnableFlavor} />
                </div>
                <div className={classNames("mt-3", enableFlavor ? "" : "opacity-70")}>
                  <div className="flex items-center justify-between">
                    <div className="ui-muted text-[11px]">Value</div>
                    <div className="ui-pill rounded-full px-2 py-0.5 text-xs font-medium">
                      {flavor}/10
                    </div>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={10}
                    step={1}
                    value={flavor}
                    onChange={(e) => setFlavor(Number(e.target.value))}
                    className="ui-range mt-2 w-full"
                    aria-label="Flavor"
                    disabled={!enableFlavor}
                  />
                </div>
              </div>

              <div
                className={classNames(
                  "ui-surface ui-adv-option rounded-xl px-4 py-3",
                  enableStyleStrength ? "ui-adv-option-on" : "ui-adv-option-off"
                )}
              >
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-medium">Artist Adherence</div>
                    <div className="ui-muted text-[11px]">
                      0 = loose inspiration · 10 = stronger style blueprint
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={enableStyleStrength}
                    onChange={setEnableStyleStrength}
                  />
                </div>
                <div className={classNames("mt-3", enableStyleStrength ? "" : "opacity-70")}>
                  <div className="flex items-center justify-between">
                    <div className="ui-muted text-[11px]">Value</div>
                    <div className="ui-pill rounded-full px-2 py-0.5 text-xs font-medium">
                      {styleStrength}/10
                    </div>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={10}
                    step={1}
                    value={styleStrength}
                    onChange={(e) => setStyleStrength(Number(e.target.value))}
                    className="ui-range mt-2 w-full"
                    aria-label="Artist Adherence"
                    disabled={!enableStyleStrength}
                  />
                </div>
              </div>

              <div
                className={classNames(
                  "ui-surface ui-adv-option rounded-xl px-4 py-3",
                  enableMelodySpace ? "ui-adv-option-on" : "ui-adv-option-off"
                )}
              >
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-medium">Melody Space</div>
                    <div className="ui-muted text-[11px]">
                      More phrasing · rests · held notes
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={enableMelodySpace}
                    onChange={setEnableMelodySpace}
                  />
                </div>
                <div className={classNames("mt-3", enableMelodySpace ? "" : "opacity-70")}>
                  <div className="flex items-center justify-between">
                    <div className="ui-muted text-[11px]">Value</div>
                    <div className="ui-pill rounded-full px-2 py-0.5 text-xs font-medium">
                      {melodySpace}/10
                    </div>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={10}
                    step={1}
                    value={melodySpace}
                    onChange={(e) => setMelodySpace(Number(e.target.value))}
                    className="ui-range mt-2 w-full"
                    aria-label="Melody Space"
                    disabled={!enableMelodySpace}
                  />
                </div>
              </div>

              <div
                className={classNames(
                  "ui-surface ui-adv-option rounded-xl px-4 py-3",
                  enableMotifStrength ? "ui-adv-option-on" : "ui-adv-option-off"
                )}
              >
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-medium">Motif</div>
                    <div className="ui-muted text-[11px]">
                      Repeat + variation (more “song-like”)
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={enableMotifStrength}
                    onChange={setEnableMotifStrength}
                  />
                </div>
                <div className={classNames("mt-3", enableMotifStrength ? "" : "opacity-70")}>
                  <div className="flex items-center justify-between">
                    <div className="ui-muted text-[11px]">Value</div>
                    <div className="ui-pill rounded-full px-2 py-0.5 text-xs font-medium">
                      {motifStrength}/10
                    </div>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={10}
                    step={1}
                    value={motifStrength}
                    onChange={(e) => setMotifStrength(Number(e.target.value))}
                    className="ui-range mt-2 w-full"
                    aria-label="Motif"
                    disabled={!enableMotifStrength}
                  />
                </div>
              </div>

              <div
                className={classNames(
                  "ui-surface ui-adv-option rounded-xl px-4 py-3",
                  enableHumanize ? "ui-adv-option-on" : "ui-adv-option-off"
                )}
              >
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-medium">Humanize</div>
                    <div className="ui-muted text-[11px]">
                      Softer timing + dynamics (playback)
                    </div>
                  </div>
                  <ToggleSwitch checked={enableHumanize} onChange={setEnableHumanize} />
                </div>
                <div className={classNames("mt-3", enableHumanize ? "" : "opacity-70")}>
                  <div className="flex items-center justify-between">
                    <div className="ui-muted text-[11px]">Value</div>
                    <div className="ui-pill rounded-full px-2 py-0.5 text-xs font-medium">
                      {humanize}/10
                    </div>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={10}
                    step={1}
                    value={humanize}
                    onChange={(e) => setHumanize(Number(e.target.value))}
                    className="ui-range mt-2 w-full"
                    aria-label="Humanize"
                    disabled={!enableHumanize}
                  />
                </div>
              </div>

              <div
                className={classNames(
                  "ui-surface ui-adv-option rounded-xl px-4 py-3",
                  enableBassline ? "ui-adv-option-on" : "ui-adv-option-off"
                )}
              >
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-medium">Bassline</div>
                    <div className="ui-muted text-[11px]">
                      More movement + fills, still locks to chords
                    </div>
                  </div>
                  <ToggleSwitch checked={enableBassline} onChange={setEnableBassline} />
                </div>
                <div
                  className={classNames(
                    "mt-3 flex items-center justify-between",
                    enableBassline ? "" : "opacity-70"
                  )}
                >
                  <div className="ui-muted text-[11px]">Unique</div>
                  <ToggleSwitch
                    checked={uniqueBass}
                    onChange={setUniqueBass}
                    disabled={!enableBassline}
                  />
                </div>
              </div>
            </div>
          ) : null}
        </div>

        <div>
          <button
            onClick={onGenerate}
            disabled={loading}
            className={classNames(
              "ui-btn w-full px-4 py-3 text-sm",
              loading ? "ui-btn-secondary" : "ui-btn-primary"
            )}
          >
            <span className="inline-flex items-center justify-center gap-2">
              {loading ? <Spinner /> : null}
              {loading ? "Generating…" : "Generate"}
            </span>
          </button>
        </div>

        <div className="flex items-center justify-between">
          <label className="ui-muted inline-flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={debugMode}
              onChange={(e) => setDebugMode(e.target.checked)}
              className="ui-checkbox h-4 w-4 rounded"
            />
            Include API debug data
          </label>

          {song ? (
            <button
              type="button"
              onClick={() => setShowDebugger(true)}
              className="ui-pill rounded-full px-3 py-1 text-xs font-medium"
            >
              Debugger
            </button>
          ) : null}
        </div>
      </div>

      {loading ? <LoadingFun /> : null}

      {error ? (
        <div className="ui-alert-error rounded-xl px-4 py-3 text-sm">
          {error}
        </div>
      ) : null}

      {!song ? (
        <div className="space-y-4">
          <div className="ui-surface rounded-xl p-5 text-sm">
            Generate a song to see chords, melody, bassline, and a piano that highlights the keys to press.
          </div>
          {savedPanel}
        </div>
      ) : (
        <div className="space-y-6">
          {Array.isArray(outputs) && outputs.length > 1 ? (
            <div className="flex flex-wrap items-center gap-2">
              <div className="ui-muted mr-2 text-xs font-medium">Outputs</div>
              {outputs.slice(0, 3).map((_, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => {
                    const next = outputs[idx]?.song ?? null;
                    setActiveOutput(idx);
                    setSong(next);
                    setPinnedMidis([]);
                    setPinnedLabel("");
                    setPinnedTones([]);
                  }}
                  className={classNames(
                    "ui-btn px-3 py-1 text-xs",
                    idx === activeOutput ? "ui-btn-primary" : "ui-btn-secondary"
                  )}
                >
                  Output {idx + 1}
                </button>
              ))}
            </div>
          ) : null}

          {outputs?.[activeOutput]?.feedback?.issues?.length ? (
            <div className="ui-surface rounded-xl px-4 py-3 text-sm">
              <div className="mb-1 text-xs font-medium">Feedback</div>
              <ul className="ui-muted list-disc pl-5 text-xs">
                {outputs[activeOutput].feedback.issues.slice(0, 6).map((t, i) => (
                  <li key={i}>{String(t)}</li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="ui-surface rounded-xl px-4 py-3">
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-sm font-medium">Your feedback</div>
                <div className="ui-muted text-[11px]">
                  Tell the model what to change, then revise this output.
                </div>
              </div>
              <button
                type="button"
                onClick={onReviseFromFeedback}
                disabled={reviseLoading || !String(userFeedbackText || "").trim()}
                className={classNames(
                  "ui-btn px-3 py-2 text-xs",
                  reviseLoading ? "ui-btn-secondary" : "ui-btn-primary"
                )}
              >
                {reviseLoading ? "Revising…" : "Revise"}
              </button>
            </div>
            <textarea
              value={userFeedbackText}
              onChange={(e) => setUserFeedbackText(e.target.value)}
              placeholder='e.g., "Make the chorus melody simpler and more memorable, add more rests, and make the bass less busy."'
              rows={3}
              className="ui-input mt-3 w-full px-4 py-3 text-sm"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="ui-muted mr-2 text-xs font-medium">Download MIDI</div>
            <button
              type="button"
              onClick={() => downloadTrackMidi("all")}
              className="ui-pill rounded-full px-3 py-1 text-xs font-medium"
            >
              All
            </button>
            <button
              type="button"
              onClick={() => downloadTrackMidi("melody")}
              className="ui-pill rounded-full px-3 py-1 text-xs font-medium"
            >
              Melody
            </button>
            <button
              type="button"
              onClick={() => downloadTrackMidi("bass")}
              className="ui-pill rounded-full px-3 py-1 text-xs font-medium"
            >
              Bass
            </button>
            <button
              type="button"
              onClick={() => downloadTrackMidi("chords")}
              className="ui-pill rounded-full px-3 py-1 text-xs font-medium"
            >
              Chords
            </button>
            <div className="ui-muted ml-auto text-[11px]">
              {Number(song?.tempoBpm) || 100} BPM · {song?.timeSignature || "4/4"}
            </div>
          </div>

          {savedPanel}

          {showDebugger && debugBundle ? (
            <div className="ui-modal-backdrop fixed inset-0 z-50 flex items-start justify-center p-4">
              <div className="ui-card w-full max-w-4xl overflow-hidden rounded-2xl shadow-2xl">
                <div className="flex items-center justify-between border-b px-4 py-3" style={{ borderColor: "var(--ui-border)" }}>
                  <div>
                    <div className="text-sm font-semibold">Debug Bundle</div>
                    <div className="ui-muted text-xs">
                      Inspect generation internals (including timeline) and export JSON.
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="mr-2 flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setDebugTab("timeline")}
                        className={classNames(
                          "ui-btn px-3 py-2 text-xs",
                          debugTab === "timeline" ? "ui-btn-primary" : "ui-btn-secondary"
                        )}
                      >
                        Timeline
                      </button>
                      <button
                        type="button"
                        onClick={() => setDebugTab("json")}
                        className={classNames(
                          "ui-btn px-3 py-2 text-xs",
                          debugTab === "json" ? "ui-btn-primary" : "ui-btn-secondary"
                        )}
                      >
                        Full JSON
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={copyDebugToClipboard}
                      className="ui-btn ui-btn-secondary px-3 py-2 text-xs"
                    >
                      Copy JSON
                    </button>
                    <button
                      type="button"
                      onClick={downloadTimelineJson}
                      className="ui-btn ui-btn-secondary px-3 py-2 text-xs"
                    >
                      Download Timeline
                    </button>
                    <button
                      type="button"
                      onClick={downloadDebugJson}
                      className="ui-btn ui-btn-secondary px-3 py-2 text-xs"
                    >
                      Download
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowDebugger(false)}
                      className="ui-btn ui-btn-primary px-3 py-2 text-xs"
                    >
                      Close
                    </button>
                  </div>
                </div>
                <div className="max-h-[75vh] overflow-auto p-4">
                  {debugTab === "timeline" ? (
                    <DebugTimeline timeline={debugBundle?.apiDebugRoot?.timeline || debugBundle?.apiDebug?.timeline || []} />
                  ) : (
                    <pre className="ui-code whitespace-pre-wrap wrap-break-word rounded-xl p-4 text-xs">
                      {JSON.stringify(debugBundle, null, 2)}
                    </pre>
                  )}
                </div>
              </div>
            </div>
          ) : null}

          <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
            <div>
              <h2 className="text-lg font-semibold">{song.title || "Untitled"}</h2>
              <div className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
                {song.key} · {song.tempoBpm} BPM · {song.timeSignature} · {totalBars} bars
              </div>
            </div>
            <div className="flex items-center gap-2">
              <span className="ui-muted text-xs">View</span>
              {[
                { id: "all", label: "All" },
                { id: "melody", label: "Melody" },
                { id: "bass", label: "Bass" },
                { id: "chords", label: "Chords" },
              ].map((t) => (
                <button
                  key={t.id}
                  onClick={() => applyTrack(t.id)}
                  className={classNames(
                    "rounded-full px-3 py-1 text-xs font-medium",
                    track === t.id ? "ui-pill-active" : "ui-pill"
                  )}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          <SongPlayer key={`${track}|${songRenderKey}`} song={song} track={track} selectionMidis={pinnedMidis} humanize={humanize}>
            {({ activeMidis, currentBar, isPlaying, audition }) => (
              <div className="space-y-4">
                {(() => {
                  auditionRef.current = audition;
                  return null;
                })()}
                <Piano
                  startMidi={21}
                  endMidi={108}
                  activeMidis={activeMidis || []}
                  disabled={loading}
                  visibleOctaves={3}
                />

                {track !== "all" && pinnedMidis?.length ? (
                  <div className="ui-surface rounded-xl px-4 py-3 text-sm">
                    <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
                      <div>
                        <span className="font-medium">Selected</span>: {pinnedLabel}
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          applyTrack(track);
                        }}
                        className="ui-muted text-xs hover:opacity-100 opacity-90 transition-opacity"
                      >
                        Reset
                      </button>
                    </div>
                    {pinnedTones?.length ? (
                      <div className="mt-2 flex flex-wrap gap-2">
                        {pinnedTones.map((t) => (
                          <button
                            key={t}
                            type="button"
                            onClick={() => pinSingleTone(t)}
                            className="ui-pill rounded-full px-2 py-1 text-xs"
                          >
                            {t}
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
                  <div className="md:col-span-7">
                    <h3 className="text-sm font-semibold">{structureTitle}</h3>
                    <div className="mt-2 space-y-3">
                      {(song.structure || []).map((section, idx) => (
                        <div
                          key={`${section.name}-${idx}`}
                          className="ui-surface rounded-xl p-4"
                        >
                          <div className="flex items-baseline justify-between gap-4">
                            <div className="text-sm font-medium">
                              {section.name} · {section.bars} bars
                            </div>
                            <div className="ui-muted text-xs">
                              {isPlaying ? `Bar ${currentBar}` : "Ready"}
                            </div>
                          </div>

                          <div className="mt-2 flex flex-wrap gap-2">
                            {track === "chords" || track === "all" ? (
                              (section.chords || []).map((c) => (
                                <button
                                  key={`${section.name}-${c.bar}-${c.symbol}`}
                                  type="button"
                                  onClick={() => pinChord(section.name, c)}
                                  className="ui-pill rounded-full px-2 py-1 text-xs"
                                  title={(c.tones || []).join(", ")}
                                >
                                  {c.bar}:{c.symbol}
                                </button>
                              ))
                            ) : null}

                            {track === "bass" || track === "melody" ? (
                              (() => {
                                const meta = sectionsWithOffsets[idx];
                                const groupsBySection = track === "bass" ? bassGroupsBySection : melodyGroupsBySection;
                                const groups = groupsBySection[idx] || [];
                                if (!groups.length) return <span className="ui-muted text-xs">No notes found</span>;

                                return groups.map((g) => {
                                  const globalBar = Math.max(1, Math.floor(g.tBeats / beatsPerBar) + 1);
                                  const localBar = Math.max(1, globalBar - meta.startBar + 1);
                                  const beatInBar = g.tBeats - (globalBar - 1) * beatsPerBar;
                                  const tones = (g.midis || []).map((m) => midiToNoteName(m));
                                  const label = tones.length <= 3 ? tones.join("+") : `${tones.slice(0, 2).join("+")}+…`;
                                  return (
                                    <button
                                      key={`${track}:${section.name}:${g.tBeats}:${(g.midis || []).join("-")}`}
                                      type="button"
                                      onClick={() => pinMidiGroup(section.name, localBar, g.midis)}
                                      className="ui-pill rounded-full px-2 py-1 text-xs"
                                      title={`Bar ${localBar}, beat ${beatInBar.toFixed(2)} · ${tones.join(", ")}`}
                                    >
                                      {localBar}:{label}
                                    </button>
                                  );
                                });
                              })()
                            ) : null}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="md:col-span-5">
                    <h3 className="text-sm font-semibold">How to Play</h3>
                    <div className="ui-surface mt-2 rounded-xl p-4 text-sm">
                      <ul className="space-y-2">
                        <li>
                          - Press <span className="font-medium">Play</span> to hear the track.
                        </li>
                        <li>
                          - The highlighted keys are what to press right now.
                        </li>
                        <li>
                          - Switch between Melody/Bass/Chords to learn parts.
                        </li>
                        <li>
                          - Use <span className="font-medium">All</span> to hear the full arrangement.
                        </li>
                      </ul>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </SongPlayer>
        </div>
      )}
    </div>
  );
}
