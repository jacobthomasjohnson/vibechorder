// app/api/progressions/route.js
import OpenAI from "openai";
import {
  pcIndex,
  normalizePC,
  voiceChordWithRootBottom,
  generateChordVariations,
  midiToName,
} from "@/lib/music";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

// --- Heuristic: infer clamp & anchor automatically ---
function deriveVoicingProfile({ prompt, tempo, avgDensity }) {
  const p = (prompt || "").toLowerCase();

  // Buckets inferred from keywords
  const isPad =
    /\b(pad|ambient|cinematic|lush|drone|wash|shoegaze|atmos|strings?)\b/.test(
      p
    );
  const isPluck =
    /\b(pluck|arp|mallet|bell|kalimba|marimba|glock|xylophone)\b/.test(p);
  const isPiano = /\b(piano|keys|rhodes|ep)\b/.test(p);
  const isBassHeavy =
    /\b(bass|808|sub|low|moody|dark|brooding)\b/.test(p) && !isPluck;

  // Tempo guard
  const bpm = Number.isFinite(tempo) ? tempo : 100;

  // Density guard (how many notes per chord)
  const density = Number.isFinite(avgDensity) ? avgDensity : 4;

  // Start with a musical general-purpose default
  let clamp = { min: 40, max: 88 }; // E2..E6
  let anchor = 60; // C4

  // Pads tend to like wider, lower registers; thin plucks like mid/high
  if (isPad) {
    clamp = { min: 36, max: 91 }; // C2..G6
    anchor = 55; // G3-ish center
  } else if (isPluck) {
    clamp = { min: 48, max: 84 }; // C3..C6
    anchor = 64; // E4-ish center
  } else if (isPiano) {
    clamp = { min: 36, max: 96 }; // C2..C7, piano can span
    anchor = 60;
  }

  // Bass-leaning vibes: allow deeper roots, but avoid sludge if dense
  if (isBassHeavy) {
    clamp.min = Math.min(clamp.min, 36); // allow C2
    anchor = Math.min(anchor, 57); // a bit lower center
  }

  // Tempo shaping: faster -> raise the floor; slower -> permit lower bass
  if (bpm >= 130) clamp.min = Math.max(clamp.min, 45); // A2
  else if (bpm <= 80) clamp.min = Math.min(clamp.min, 36); // C2

  // Density shaping: thicker voicings push floor up a touch to avoid mud
  if (density >= 5) clamp.min = Math.max(clamp.min, 43); // G2
  if (density >= 6) clamp.min = Math.max(clamp.min, 45); // A2

  // Keep the top practical for most synth/piano UIs
  clamp.max = Math.min(Math.max(clamp.max, 72), 96);

  // Safety: min < max
  if (clamp.min >= clamp.max) clamp = { min: 40, max: 88 };

  return { clamp, anchor };
}

export async function POST(req) {
  try {
    const body = await req.json().catch(() => ({}));

    const prompt = body.prompt ?? "";
    const count = Number.isFinite(body.count) ? body.count : 1;
    const maxSteps = Number.isFinite(body.maxSteps) ? body.maxSteps : 4;

    // Optional internal override (keep hidden from UI)
    const overrideAnchor = Number.isFinite(body.anchor) ? body.anchor : null;
    const overrideClampMin = Number.isFinite(body.clampMin)
      ? body.clampMin
      : null;
    const overrideClampMax = Number.isFinite(body.clampMax)
      ? body.clampMax
      : null;

    // ---- JSON Schema ----
    const progressionItem = {
      type: "object",
      properties: {
        chord: { type: "string" },
        notes: { type: "array", items: { type: "string" } },
        duration_bars: { type: "number", minimum: 0.25 },
      },
      required: ["chord", "notes", "duration_bars"],
      additionalProperties: false,
    };

    const idea = {
      type: "object",
      properties: {
        title: { type: "string" },
        key: { type: "string" },
        tempo_bpm: { type: "number" },
        comments: { type: "string" },
        progression: {
          type: "array",
          items: progressionItem,
          minItems: 1,
          maxItems: maxSteps,
        },
      },
      required: ["title", "key", "tempo_bpm", "comments", "progression"],
      additionalProperties: false,
    };

    const schema = {
      type: "object",
      properties: { ideas: { type: "array", items: idea, minItems: 1 } },
      required: ["ideas"],
      additionalProperties: false,
    };

    // ---- Prompts ----
    const sys =
      "You are a meticulous, creative, and artistically gifted chord-writer. " +
      "ALWAYS include the individual notes for every chord. " +
      "Choose voicing density automatically from the vibe you are given. " +
      "lush pads (4–6), extended/altered chords when stylistically appropriate. " +
      "Avoid muddy low clusters; use good voice leading. Output must match the JSON schema exactly.";

    const user =
      `Vibe: ${prompt}\n` +
      `Return exactly ${count} distinct ideas.\n` +
      `For each idea, output AT MOST ${maxSteps} chords in 'progression'.\n` +
      "If you want longer musical time, prefer increasing duration_bars over adding more chords.\n" +
      "List chord notes as pitch classes (e.g., C#, Eb). Avoid duplicates in 'notes' for a chord.";

    // // ---- OpenAI call ----
    // const res = await client.chat.completions.create({
    //   model: "gpt-4o-mini",
    //   messages: [
    //     { role: "system", content: sys },
    //     { role: "user", content: user },
    //   ],
    //   response_format: {
    //     type: "json_schema",
    //     json_schema: { name: "ChordIdeas", schema, strict: true },
    //   },
    // });

    // Ensure your OpenAI SDK is current (e.g., >= 4.63.0)
    const res = await client.responses.create({
      model: "o4-mini",
      input: [
        { role: "system", content: sys },
        { role: "user", content: user },
      ],
      text: {
        format: {
          type: "json_schema",
          name: "ChordIdeas",
          schema, // your JSON Schema object exactly as defined above
          strict: true, // recommended
        },
      },
      // NOTE: no temperature/top_p for this endpoint/model
    });

    // Robust extraction: prefer the piece of content explicitly marked as text.
    function extractText(r) {
      // Some SDK builds expose a structured array on `output`
      const piece =
        r?.output?.[0]?.content?.find?.((c) => c?.type === "output_text") ??
        r?.output?.[0]?.content?.[0];

      if (piece?.type === "output_text" && typeof piece.text === "string") {
        return piece.text;
      }
      // Fallback the convenience field if present
      if (typeof r?.output_text === "string") return r.output_text;

      // Last resort: attempt to stringify the first content block if it's JSON
      if (piece?.type === "json" && piece?.json) {
        return JSON.stringify(piece.json);
      }
      return null;
    }

    let text = extractText(res);
    if (typeof text !== "string") {
      throw new Error("Model returned no text content");
    }

    // Defensive cleanup in case a non-strict model/version adds fencing
    const cleaned = text
      .trim()
      .replace(/^```json\s*/i, "")
      .replace(/```$/i, "");

    let json;
    try {
      json = JSON.parse(cleaned);
    } catch (e) {
      // One retry with a stricter reminder; still using the same schema
      const retry = await client.responses.create({
        model: "o4-mini",
        input: [
          {
            role: "system",
            content:
              sys +
              " Only produce JSON that exactly matches the provided schema. No prose.",
          },
          { role: "user", content: user },
        ],
        text: {
          format: {
            type: "json_schema",
            name: "ChordIdeas",
            schema,
            strict: true,
          },
        },
      });

      text = extractText(retry);
      if (!text) throw new Error("Model returned non-JSON content (empty).");
      const cleaned2 = text
        .trim()
        .replace(/^```json\s*/i, "")
        .replace(/```$/i, "");
      try {
        json = JSON.parse(cleaned2);
      } catch {
        // Surface the offending payload to logs for diagnosis
        console.error("Non-JSON payload:", cleaned2);
        throw new Error("Model returned non-JSON content");
      }
    }

    console.log(
      "Raw model response (pre-processing):",
      JSON.stringify(json, null, 2)
    );
    // ... proceed with your existing post-processing

    // ---- Helpers ----
    function parseRootPC(chordText, notesPCs) {
      if (typeof chordText === "string") {
        const m = /^([A-Ga-g])([#x𝄪♯]{1,2}|[b𝄫♭]{1,2})?/.exec(chordText.trim());
        if (m) {
          const letter = m[1];
          const acc = (m[2] || "")
            .replace(/x|𝄪/g, "##")
            .replace(/♯/g, "#")
            .replace(/𝄫|♭/g, (ch) => (ch === "𝄫" ? "bb" : "b"));
          const pcName = (letter + acc).toUpperCase();
          return pcIndex(pcName);
        }
      }
      const first =
        Array.isArray(notesPCs) && notesPCs[0] ? String(notesPCs[0]) : "C";
      return pcIndex(first);
    }

    // ---- Post-process each idea ----
    json.ideas = (json.ideas || []).map((idea) => {
      // Average density across steps (helps the heuristic)
      const densities = (idea.progression || []).map((s) =>
        Array.isArray(s.notes) ? s.notes.length : 0
      );
      const avgDensity = densities.length
        ? densities.reduce((a, b) => a + b, 0) / densities.length
        : 4;

      // Derive clamp/anchor automatically from vibe, tempo, density
      const prof = deriveVoicingProfile({
        prompt,
        tempo: idea.tempo_bpm,
        avgDensity,
      });

      console.log(`\n=== Voicing Profile for idea "${idea?.title}" ===`);
      console.log("Clamp:", prof.clamp);
      console.log("Anchor:", prof.anchor);
      console.log("Avg Density:", avgDensity);
      console.log("Prompt:", prompt);

      // Force clamp into C2 (36) to C7 (96)
      prof.clamp.min = Math.max(36, Math.min(prof.clamp.min, 96));
      prof.clamp.max = Math.min(96, Math.max(prof.clamp.max, 36));

      if (prof.clamp.min >= prof.clamp.max) {
        prof.clamp = { min: 36, max: 96 };
      }

      // Optional override (kept internal)
      if (overrideClampMin != null) prof.clamp.min = overrideClampMin;
      if (overrideClampMax != null) prof.clamp.max = overrideClampMax;
      if (overrideAnchor != null) prof.anchor = overrideAnchor;

      let prevMidis = null;

      const progression = (idea.progression || [])
        .slice(0, maxSteps)
        .map((step, i) => {
          console.log(`\n--- Step ${i + 1} ---`);
          console.log("Original chord name:", step.chord);
          console.log("Original notes from model:", step.notes);

          const seenPCs = new Set();
          const pcs = Array.isArray(step.notes)
            ? step.notes
                .map((n) => normalizePC(String(n).trim()))
                .filter((pc) => {
                  const idx = pcIndex(pc);
                  if (seenPCs.has(idx)) return false;
                  seenPCs.add(idx);
                  return true;
                })
            : [];

          console.log("Normalized pitch classes:", pcs);

          const rootPC = parseRootPC(step.chord, pcs);
          console.log("Parsed root pitch class index:", rootPC);

          const pcsIdx = pcs.map(pcIndex);
          const variations = generateChordVariations(pcsIdx, rootPC, 1);
          const voicedMidis = variations[0] ?? [];

          console.log("Voiced MIDI notes:", voicedMidis);
          console.log("Named notes:", voicedMidis.map(midiToName));

          prevMidis = voicedMidis;

          return {
            ...step,
            notes: voicedMidis
              .slice()
              .sort((a, b) => a - b)
              .map(midiToName),
          };
        });

      return { ...idea, progression };
    });

    return new Response(JSON.stringify(json), {
      headers: { "Content-Type": "application/json" },
    });
  } catch (err) {
    console.error("OpenAI error:", err?.message, err);
    const status = Number.isInteger(err?.status) ? err.status : 500;
    return new Response(
      JSON.stringify({
        error: err?.message || "Failed to generate progressions.",
      }),
      { status }
    );
  }
}
