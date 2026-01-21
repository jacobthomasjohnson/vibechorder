"use client";

let ctx;

export function getAudioContext() {
  if (typeof window === "undefined") return null;
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
  }
  return ctx;
}

export function playTone({ ctx, frequency, durationMs, gain, type, startTime }) {
  if (!ctx) return;

  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = type || "sine";
  osc.frequency.value = frequency;

  const now = ctx.currentTime;
  const t0 = typeof startTime === "number" ? startTime : now;
  const durSec = Math.max(0.03, (durationMs || 150) / 1000);

  const peak = Math.max(0.0001, gain || 0.1);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(peak, t0 + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + durSec);

  osc.connect(g);
  g.connect(ctx.destination);

  osc.start(t0);
  osc.stop(t0 + durSec + 0.02);
}

function normalizeInstrument(instrument) {
  const k = String(instrument || "").toLowerCase();
  if (k === "chords" || k === "melody" || k === "bass") return k;
  return "melody";
}

function scheduleGainEnvelope(gainNode, t0, durSec, peak, shape) {
  const g = gainNode.gain;
  const safePeak = Math.max(0.0001, peak || 0.1);

  // Default: fast attack, exponential decay to near-zero.
  const attack = Math.max(0.001, Number(shape?.attackSec) || 0.005);
  const release = Math.max(0.02, Number(shape?.releaseSec) || 0.08);

  // IMPORTANT: don't read g.value for scheduling; it's not the value-at-time.
  // Using it can cause discontinuities (audible pops) when the note releases.
  g.cancelScheduledValues(t0);

  const end = t0 + Math.max(0.03, durSec);
  const attackEnd = t0 + attack;
  const releaseStart = Math.max(attackEnd, end - release);

  // Click-safe envelope: ramp up, hold, then ramp fully to 0.
  g.setValueAtTime(0, t0);
  g.linearRampToValueAtTime(safePeak, attackEnd);
  if (releaseStart > attackEnd) {
    g.setValueAtTime(safePeak, releaseStart);
  }
  g.linearRampToValueAtTime(0, end);
}

function connectToDestination(ctx, node) {
  node.connect(ctx.destination);
}

export function playInstrumentTone({
  ctx,
  instrument,
  frequency,
  durationMs,
  gain,
  startTime,
}) {
  if (!ctx) return;

  const inst = normalizeInstrument(instrument);
  const now = ctx.currentTime;
  const t0 = typeof startTime === "number" ? startTime : now;
  const durSec = Math.max(0.03, (durationMs || 150) / 1000);
  const peak = Math.max(0.0001, gain || 0.1);

  if (inst === "melody") {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = frequency;
    scheduleGainEnvelope(g, t0, durSec, peak, { attackSec: 0.006, releaseSec: 0.09 });
    osc.connect(g);
    connectToDestination(ctx, g);
    osc.start(t0);
    osc.stop(t0 + durSec + 0.03);
    return;
  }

  if (inst === "bass") {
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const g = ctx.createGain();

    osc.type = "sawtooth";
    osc.frequency.value = frequency;

    filter.type = "lowpass";
    filter.Q.value = 2.2;

    // Filter envelope: bright attack -> darker sustain.
    const f0 = Math.max(60, frequency);
    const cutoffAttack = Math.min(1200, f0 * 10);
    const cutoffSustain = Math.min(260, f0 * 3.2);
    filter.frequency.setValueAtTime(cutoffAttack, t0);
    filter.frequency.exponentialRampToValueAtTime(cutoffSustain, t0 + 0.08);
    filter.frequency.exponentialRampToValueAtTime(Math.max(80, cutoffSustain * 0.9), t0 + durSec);

    scheduleGainEnvelope(g, t0, durSec, peak, { attackSec: 0.01, releaseSec: 0.12 });

    osc.connect(filter);
    filter.connect(g);
    connectToDestination(ctx, g);

    osc.start(t0);
    osc.stop(t0 + durSec + 0.05);
    return;
  }

  // chords: "piano-ish" pluck using a few harmonics + lowpass + fast decay
  {
    const mix = ctx.createGain();
    const filter = ctx.createBiquadFilter();
    const g = ctx.createGain();

    filter.type = "lowpass";
    filter.Q.value = 0.8;
    filter.frequency.setValueAtTime(5200, t0);
    filter.frequency.exponentialRampToValueAtTime(2200, t0 + Math.min(0.25, durSec));

    // Fundamental + soft upper partials; tiny detune for a wider tone.
    const o1 = ctx.createOscillator();
    const o2 = ctx.createOscillator();
    const o3 = ctx.createOscillator();

    o1.type = "triangle";
    o1.frequency.value = frequency;
    o1.detune.value = -6;

    o2.type = "sine";
    o2.frequency.value = frequency * 2;
    o2.detune.value = 4;

    o3.type = "sine";
    o3.frequency.value = frequency * 3;
    o3.detune.value = 0;

    const g1 = ctx.createGain();
    const g2 = ctx.createGain();
    const g3 = ctx.createGain();
    g1.gain.value = 1.0;
    g2.gain.value = 0.22;
    g3.gain.value = 0.12;

    o1.connect(g1);
    o2.connect(g2);
    o3.connect(g3);
    g1.connect(mix);
    g2.connect(mix);
    g3.connect(mix);

    // Piano-like: very fast attack, faster decay.
    scheduleGainEnvelope(g, t0, durSec, peak, { attackSec: 0.003, releaseSec: 0.18 });

    mix.connect(filter);
    filter.connect(g);
    connectToDestination(ctx, g);

    o1.start(t0);
    o2.start(t0);
    o3.start(t0);
    const stopAt = t0 + durSec + 0.06;
    o1.stop(stopAt);
    o2.stop(stopAt);
    o3.stop(stopAt);
  }
}
