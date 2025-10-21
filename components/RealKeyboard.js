"use client";
import clsx from "clsx";

const WHITE_KEYS = ["C", "D", "E", "F", "G", "A", "B"];
const BLACK_KEYS = { C: "C#", D: "D#", F: "F#", G: "G#", A: "A#" };

export default function RealKeyboard({ activePCs = new Set(), rootPC }) {
  const whiteWidth = 40;
  const whiteHeight = 160;
  const blackWidth = 24;
  const blackHeight = 100;

  return (
    <div className="relative flex">
      {WHITE_KEYS.map((w, i) => {
        const pc = w;
        const active = activePCs.has(pc);
        const isRoot = rootPC === pc;
        return (
          <div
            key={pc}
            className={clsx(
              "relative border border-black",
              "bg-white",
              active &&
                "bg-emerald-300 shadow-[0_0_12px_4px_rgba(16,185,129,0.6)]",
              isRoot &&
                "bg-cyan-300 shadow-[0_0_14px_6px_rgba(34,211,238,0.65)]"
            )}
            style={{ width: whiteWidth, height: whiteHeight }}
          >
            {/* Black key overlay if this white has one after it */}
            {BLACK_KEYS[w] && (
              <div
                className={clsx(
                  "absolute -right-3 z-10 border border-black",
                  "bg-black",
                  activePCs.has(BLACK_KEYS[w]) &&
                    "bg-emerald-600 shadow-[0_0_12px_4px_rgba(16,185,129,0.6)]",
                  rootPC === BLACK_KEYS[w] &&
                    "bg-cyan-600 shadow-[0_0_14px_6px_rgba(34,211,238,0.65)]"
                )}
                style={{
                  top: 0,
                  width: blackWidth,
                  height: blackHeight,
                }}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
