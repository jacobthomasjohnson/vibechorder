"use client";

// components/ProgressionStatic.jsx
import ChordKeyboard from "./ChordKeyboard";

export default function ProgressionStatic({ idea }) {
  const steps = idea?.progression ?? [];
  return (
    <section className="space-y-4">
      <header className="space-y-1">
        <h3 className="text-lg font-semibold">{idea?.title || "Idea"}</h3>
        <div className="text-sm text-neutral-400">
          Key: {idea?.key || "—"}
          {idea?.tempo_bpm ? ` — ${Math.round(idea.tempo_bpm)} bpm` : ""}
        </div>
      </header>

      <div className="grid gap-4">
        {steps.map((step, i) => (
          <ChordKeyboard key={i} step={step} index={i} />
        ))}
      </div>
    </section>
  );
}
