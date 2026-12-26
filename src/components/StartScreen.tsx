"use client";

import { useState } from "react";
import { useAgentLink } from "./agentLink";
import { importMediaFiles, triggerLoadDemoProject } from "./fileImporter";
import { Icon, type IconName } from "./icons";
import { mayLeave, takeProjectFile } from "./projectStore";

const CHOICE = "group flex flex-col items-center @[620px]:items-start gap-2 @[620px]:gap-3 rounded-xl border border-hairline bg-surface/80 p-2.5 @[620px]:p-4 text-center @[620px]:text-left hover:bg-elevated hover:border-muted/50 focus-within:outline-2 focus-within:outline-red-text cursor-pointer";

function Choice({ icon, colour, name, about }: { icon: IconName; colour: string; name: string; about: string }) {
  return (
    <>
      <span className={`w-9 h-9 shrink-0 rounded-lg inline-flex items-center justify-center text-white transition-transform duration-200 group-hover:-translate-y-0.5 ${colour}`}>
        <Icon name={icon} className="w-[18px] h-[18px]" />
      </span>
      <span className="min-w-0">
        <span className="block text-[11px] @[620px]:text-[13px] font-semibold leading-tight text-ink">{name}</span>
        <span className="hidden @[620px]:block mt-0.5 text-[11px] leading-snug text-muted">{about}</span>
      </span>
    </>
  );
}

/** What stands in the player while there is nothing to play: the three ways to begin */
export function StartScreen() {
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  const add = async (files: FileList | null) => {
    if (!files?.length || takeProjectFile(files)) return;
    setBusy(true);
    setProblem("");
    const { errors } = await importMediaFiles(files, { autoAddToTimeline: true });
    setBusy(false);
    setProblem(errors.join(" "));
  };

  return (
    <div
      className={`start @container absolute inset-0 overflow-y-auto flex transition-shadow ${over ? "ring-2 ring-inset ring-red-brand" : ""}`}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        void add(e.dataTransfer.files);
      }}
    >
      <div className="rise m-auto w-full max-w-[680px] p-4 @[620px]:p-6 space-y-4 @[620px]:space-y-6">
        <div className="text-center space-y-1">
          <p className="font-display text-xl @[620px]:text-[28px] leading-tight font-bold tracking-tight text-ink text-balance">{busy ? "Bringing in your clips..." : "What are we making today?"}</p>
          <p className="text-xs @[620px]:text-[13px] text-muted">Drop clips and a song anywhere here. They stay on your device.</p>
        </div>
        <div className="grid grid-cols-3 gap-2 @[620px]:gap-3">
          <label className={CHOICE}>
            <Choice icon="plus" colour="bg-red-cta" name="Add your clips" about="Videos, photos and a song from your computer" />
            <input
              type="file"
              multiple
              accept="video/*,image/*,audio/*"
              className="sr-only"
              onChange={(e) => {
                void add(e.target.files);
                e.target.value = "";
              }}
            />
          </label>
          <button type="button" className={CHOICE} onClick={() => useAgentLink.setState({ panelOpen: true })}>
            <Choice icon="link" colour="bg-overlay-edge" name="Edit with your own AI" about="Claude, ChatGPT and others work here while you watch" />
          </button>
          <button type="button" className={CHOICE} onClick={() => mayLeave() && triggerLoadDemoProject()}>
            <Choice icon="play" colour="bg-fx-edge" name="Try the demo" about="A short finished edit to click around in" />
          </button>
        </div>
        <p className="text-center text-[11px] text-muted">
          Free, no account.{" "}
          <a className="underline underline-offset-2 hover:text-ink" href="https://www.menopixels.studio/privacy" target="_blank" rel="noopener">Privacy</a>
          {" "}and{" "}
          <a className="underline underline-offset-2 hover:text-ink" href="https://www.menopixels.studio/terms" target="_blank" rel="noopener">terms</a>
        </p>
        {problem && <p role="alert" className="text-center text-xs text-red-text">{problem}</p>}
      </div>
    </div>
  );
}
