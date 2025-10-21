"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import Link from "next/link";
import ProgressionStatic from "@/components/ProgressionStatic";

function toInt(v, { min, max, fallback }) {
  const n = Number.parseInt(v, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export default function Page() {
  const [prompt, setPrompt] = useState("");
  const [count, setCount] = useState(1);
  const [maxSteps, setMaxSteps] = useState(4);
  const [anchor, setAnchor] = useState(60); // C4
  const [clampMin, setClampMin] = useState(36); // C2
  const [clampMax, setClampMax] = useState(96); // C7
  const [use7th, setUse7th] = useState(false);
  const [use9th, setUse9th] = useState(false);

  const [ideas, setIdeas] = useState([]);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");

  const abortRef = useRef(null);
  const reqSeqRef = useRef(0);

  const canSubmit = useMemo(() => {
    if (!prompt.trim()) return false;
    if (clampMin >= clampMax) return false;
    return true;
  }, [prompt, clampMin, clampMax]);

  const onSubmit = useCallback(
    async (e) => {
      e?.preventDefault?.();
      if (!canSubmit) return;

      // cancel any in-flight request
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      const reqId = ++reqSeqRef.current;
      setLoading(true);
      setErrorMsg("");

      const payload = {
        prompt: prompt.trim(),
        count: toInt(count, { min: 1, max: 8, fallback: 1 }),
        maxSteps: toInt(maxSteps, { min: 1, max: 6, fallback: 4 }),
        anchor: toInt(anchor, { min: 0, max: 127, fallback: 60 }),
        clampMin: toInt(clampMin, { min: 0, max: 127, fallback: 36 }),
        clampMax: toInt(clampMax, { min: 0, max: 127, fallback: 96 }),
      };

      try {
        const r = await fetch("/api/progressions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });

        const data = await r.json().catch(() => ({}));
        if (!r.ok)
          throw new Error(data?.error || "Failed to generate progressions.");

        // ignore late responses from older requests
        if (reqId === reqSeqRef.current)
          setIdeas(Array.isArray(data?.ideas) ? data.ideas : []);
      } catch (err) {
        if (err.name === "AbortError") return;
        setErrorMsg(err.message || "Failed to generate");
      } finally {
        if (reqId === reqSeqRef.current) setLoading(false);
      }
    },
    [prompt, count, maxSteps, anchor, clampMin, clampMax, canSubmit]
  );

  return (
    <main className="mx-auto w-full max-w-6xl p-6 rubik-bold">
      <div className="py-6">
        <h1 className="text-2xl"><Link href="/">VibeChorder</Link></h1>
        <p className="opacity-60 text-lg">AI-driven music composition helper app</p>
      </div>
      <form onSubmit={onSubmit} className="w-full flex flex-col gap-3">
        <label className="grid gap-1 grow">
          <input
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            className="rounded p-5 border text-xl border-[#444444] border-dashed text-neutral-200 outline-0 focus:border-[#777777]"
            placeholder="Describe the sound you're looking for"
          />
        </label>
        {/* 
        <label className="grid gap-1 hidden">
          <span className="text-xs uppercase text-neutral-400">
            # of Progressions
          </span>
          <input
            type="number"
            min={1}
            max={8}
            step={1}
            value={count}
            onChange={(e) =>
              setCount(toInt(e.target.value, { min: 1, max: 8, fallback: 1 }))
            }
            className="rounded border border-neutral-600 bg-neutral-900 px-4 py-3"
          />
        </label> */}

        {/* <label className="grid gap-1">
          <span className="text-xs uppercase text-neutral-400">Max Chords</span>
          <input
            type="number"
            min={1}
            max={6}
            step={1}
            value={maxSteps}
            onChange={(e) =>
              setMaxSteps(
                toInt(e.target.value, { min: 1, max: 6, fallback: 4 })
              )
            }
            className="rounded border border-neutral-600 bg-neutral-900 px-4 py-3"
          />
        </label> */}

        <button
          type="submit"
          disabled={loading || !canSubmit}
          className="rounded bg-white/10 hover:bg-white/20 p-3 col-span-1 xl:col-span-6 disabled:cursor-not-allowed disabled:opacity-60"
          aria-busy={loading ? "true" : "false"}
        >
          {loading ? "Generating..." : "Generate"}
        </button>
      </form>

      {clampMin >= clampMax ? (
        <p className="mt-2 text-amber-400">
          Clamp Min must be less than Clamp Max.
        </p>
      ) : null}

      {errorMsg ? <p className="mt-4 text-red-400">{errorMsg}</p> : null}

      <section className="mt-8 grid gap-8">
        {ideas.map((idea, i) => (
          <ProgressionStatic
            key={i}
            idea={idea}
            use7th={use7th}
            use9th={use9th}
          />
        ))}
      </section>
    </main>
  );
}
