"use client";

import { useState, useSyncExternalStore } from "react";
import { addedFonts, addFont, onFontsChanged } from "@/engine/fonts";

const NONE: string[] = [];
const useFonts = () => useSyncExternalStore(onFontsChanged, addedFonts, () => NONE);

/** Adds font files to this browser */
export function FontControls() {
  const fonts = useFonts();
  const [error, setError] = useState("");
  const add = async (files: File[]) => {
    setError("");
    for (const file of files) {
      try {
        await addFont(file);
      } catch (err) {
        setError(err instanceof Error ? err.message : "The font could not be added.");
      }
    }
  };
  return (
    <div className="space-y-1.5 p-2 rounded bg-field border border-hairline">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-ink">My fonts</p>
        <label className="px-2.5 py-1 rounded border border-hairline text-[11px] text-ink hover:border-red-brand cursor-pointer focus-within:border-red-brand">
          + Add font
          <input
            type="file"
            multiple
            accept=".otf,.ttf,.woff,.woff2"
            className="sr-only"
            onChange={(e) => {
              void add([...(e.target.files ?? [])]);
              e.target.value = "";
            }}
          />
        </label>
      </div>
      <p className="text-[10px] text-muted">{fonts.length ? fonts.join(", ") : "Use your own font files in 3D Metal and pop-letter titles. They stay in this browser."}</p>
      {error && <p role="alert" className="text-[10px] text-red-text">{error}</p>}
    </div>
  );
}

export function FontPicker({ value, onChange }: { value?: string; onChange: (font: string | undefined) => void }) {
  const fonts = useFonts();
  return (
    <div className="space-y-1.5">
      <label htmlFor="sel-cap-font" className="text-xs text-muted">Font</label>
      <select id="sel-cap-font" value={value ?? ""} onChange={(e) => onChange(e.target.value || undefined)} className="w-full px-2.5 py-1.5 rounded bg-field border border-hairline text-xs text-ink">
        <option value="">Standard</option>
        {[...new Set([...(value ? [value] : []), ...fonts])].map((f) => (
          <option key={f} value={f}>{f}</option>
        ))}
      </select>
      <p className="text-[10px] text-muted">Add your own fonts in the Text tab.</p>
    </div>
  );
}
