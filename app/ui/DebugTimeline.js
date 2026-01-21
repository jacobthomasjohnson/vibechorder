"use client";

import { useMemo } from "react";

function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}

function formatMs(ms) {
  const m = Number(ms);
  if (!Number.isFinite(m)) return "";
  if (m < 1000) return `${m.toFixed(0)} ms`;
  return `${(m / 1000).toFixed(2)} s`;
}

function downloadJson(obj, filename) {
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

export default function DebugTimeline({ timeline, filename = "aicompose-generation-timeline.json" }) {
  const rows = useMemo(() => {
    const list = Array.isArray(timeline) ? timeline : [];
    const cleaned = list
      .map((s) => ({
        name: String(s?.name || ""),
        depth: Number(s?.depth) || 0,
        startMs: Number(s?.startMs),
        endMs: Number(s?.endMs),
        durationMs: Number(s?.durationMs),
        meta: s?.meta ?? null,
      }))
      .filter((s) => s.name);

    const maxEnd = cleaned.reduce((m, s) => (Number.isFinite(s.endMs) ? Math.max(m, s.endMs) : m), 0);

    return cleaned.map((s) => {
      const start = Number.isFinite(s.startMs) ? s.startMs : 0;
      const dur = Number.isFinite(s.durationMs)
        ? s.durationMs
        : Number.isFinite(s.endMs)
          ? Math.max(0, s.endMs - start)
          : 0;
      const pct = maxEnd > 0 ? clamp((dur / maxEnd) * 100, 0, 100) : 0;
      return { ...s, start, dur, pct, maxEnd };
    });
  }, [timeline]);

  const totalMs = useMemo(() => {
    if (!rows.length) return null;
    const maxEnd = rows.reduce((m, r) => (Number.isFinite(r.endMs) ? Math.max(m, r.endMs) : m), 0);
    return Number.isFinite(maxEnd) && maxEnd > 0 ? maxEnd : null;
  }, [rows]);

  if (!rows.length) {
    return (
      <div className="ui-surface rounded-xl p-4 text-sm">
        <div className="font-medium">No timeline data</div>
        <div className="ui-muted mt-1 text-xs">
          Enable “Include API debug data”, then Generate again.
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-sm font-semibold">Generation Timeline</div>
          <div className="ui-muted text-xs">Total: {totalMs != null ? formatMs(totalMs) : ""}</div>
        </div>
        <button
          type="button"
          onClick={() => downloadJson({ capturedAt: new Date().toISOString(), timeline: rows }, filename)}
          className="ui-btn ui-btn-secondary px-3 py-2 text-xs"
        >
          Download Timeline JSON
        </button>
      </div>

      <div className="ui-surface overflow-hidden rounded-xl">
        <div className="grid grid-cols-[1fr_110px_1fr] gap-0 border-b px-3 py-2 text-[11px] font-medium" style={{ borderColor: "var(--ui-border)" }}>
          <div>Step</div>
          <div className="text-right">Duration</div>
          <div>Share</div>
        </div>

        <div className="max-h-[60vh] overflow-auto">
          {rows.map((r, idx) => (
            <div
              key={`${r.name}-${idx}`}
              className="grid grid-cols-[1fr_110px_1fr] items-center gap-0 px-3 py-2 text-xs"
              style={{ borderTop: idx === 0 ? "none" : `1px solid var(--ui-border)` }}
            >
              <div className="min-w-0">
                <div className="truncate" style={{ paddingLeft: `${Math.min(24, r.depth * 10)}px` }} title={r.name}>
                  {r.name}
                </div>
                {r.meta ? (
                  <div className="ui-muted mt-0.5 truncate text-[11px]" title={JSON.stringify(r.meta)}>
                    {typeof r.meta === "string" ? r.meta : JSON.stringify(r.meta)}
                  </div>
                ) : null}
              </div>

              <div className="text-right tabular-nums">{formatMs(r.dur)}</div>

              <div className="pl-2">
                <div className="h-2 w-full overflow-hidden rounded-full" style={{ background: "color-mix(in srgb, var(--ui-border) 45%, transparent)" }}>
                  <div
                    className="h-2 rounded-full"
                    style={{ width: `${r.pct}%`, background: "color-mix(in srgb, var(--ui-text) 65%, transparent)" }}
                  />
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
