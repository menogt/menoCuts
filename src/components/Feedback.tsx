"use client";

import { useState } from "react";
import { create } from "zustand";
import { MCP_URL } from "./agentLink";
import { Icon } from "./icons";
import { currentProjectFile } from "./projectStore";
import { countingOn, deviceName, setCounting, visitNumber } from "./usage";
import { useEditorStore } from "@/store/useEditorStore";

const useFeedback = create<{ open: boolean }>(() => ({ open: false }));
export const askForFeedback = () => useFeedback.setState({ open: true });

const MOODS = [["good", "Good"], ["ok", "So-so"], ["bad", "Bad"]] as const;
const FIELD = "w-full px-2.5 py-2 rounded border border-hairline bg-field text-xs text-ink placeholder:text-muted";
const LARGEST = 1_500_000;

/** The timeline without anything that was recorded or added: only the edit itself */
async function editOnly(): Promise<string | undefined> {
  const project = await currentProjectFile();
  const text = JSON.stringify({ ...project, media: project.media.map(({ data: _, path: __, ...m }) => m), luts: project.luts.map(({ data: _, path: __, ...l }) => l) });
  return text.length <= LARGEST ? text : undefined;
}

export function FeedbackDialog() {
  const open = useFeedback((s) => s.open);
  return open ? <FeedbackForm close={() => useFeedback.setState({ open: false })} /> : null;
}

function FeedbackForm({ close }: { close: () => void }) {
  const [mood, setMood] = useState("");
  const [message, setMessage] = useState("");
  const [link, setLink] = useState("");
  const [contact, setContact] = useState("");
  const [withProject, setWithProject] = useState(false);
  const [state, setState] = useState<"writing" | "sending" | "sent" | "failed" | "large">("writing");
  const [counted, setCounted] = useState(countingOn);
  const hasEdit = useEditorStore((s) => s.draft.videoSegments.length > 0);

  const submit = async () => {
    setState("sending");
    try {
      const project = withProject && hasEdit ? await editOnly() : undefined;
      if (withProject && hasEdit && !project) return setState("large");
      const url = link.trim() && !/^https?:\/\//i.test(link.trim()) ? `https://${link.trim()}` : link.trim();
      const res = await fetch(`${MCP_URL}/feedback`, { method: "POST", credentials: "omit", body: JSON.stringify({ visit: visitNumber(), device: deviceName(), mood, message, link: url, contact, project }) });
      setState(res.ok ? "sent" : "failed");
    } catch {
      setState("failed");
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="feedback-title"
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 p-4"
      // The editor's shortcuts must not cut the timeline while somebody writes
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") close();
      }}
    >
      <div className="pop w-full max-w-sm max-h-full overflow-y-auto rounded-xl border border-hairline bg-surface shadow-2xl p-5 space-y-3 text-xs text-muted">
        <div className="flex items-center justify-between">
          <h2 id="feedback-title" className="text-sm font-semibold text-ink">{state === "sent" ? "Thank you" : "How is menoCuts for you?"}</h2>
          <button type="button" aria-label="Close" onClick={close} className="w-7 h-7 inline-flex items-center justify-center rounded hover:text-ink hover:bg-elevated">
            <Icon name="close" />
          </button>
        </div>
        {state === "sent" ? (
          <p>We read every message.{contact ? " We will answer if we have a question." : ""}</p>
        ) : (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <div className="grid grid-cols-3 gap-2" role="group" aria-label="How was it?">
              {MOODS.map(([id, name]) => (
                <button key={id} type="button" aria-pressed={mood === id} onClick={() => setMood(mood === id ? "" : id)} className={`py-2 rounded border text-xs ${mood === id ? "border-red-brand bg-elevated text-ink" : "border-hairline bg-field hover:text-ink"}`}>
                  {name}
                </button>
              ))}
            </div>
            <textarea autoFocus aria-label="Your message" rows={4} maxLength={3000} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="What got in your way? What is missing?" className={FIELD} />
            <input aria-label="Link to your video" value={link} maxLength={290} onChange={(e) => setLink(e.target.value)} placeholder="Link to the video you made (optional)" className={FIELD} />
            <input aria-label="How to reach you" value={contact} maxLength={160} onChange={(e) => setContact(e.target.value)} placeholder="Email or @name, if you want an answer (optional)" className={FIELD} />
            {hasEdit && (
              <label className="flex items-start gap-2">
                <input type="checkbox" checked={withProject} onChange={(e) => setWithProject(e.target.checked)} className="mt-0.5 accent-red-brand" />
                <span>Send my project too, so you can see the problem. It holds the timeline, texts, spoken words and file names, never the clips or songs.</span>
              </label>
            )}
            {state === "failed" && <p role="alert" className="text-amber-300">That did not work. Try again in a minute, or write to hello@menopixels.studio.</p>}
            {state === "large" && <p role="alert" className="text-amber-300">This project is too large to send. Untick it and send the message alone.</p>}
            <button type="submit" disabled={state === "sending" || (!mood && !message.trim())} className="w-full px-4 py-2 rounded bg-red-cta text-white text-xs font-semibold hover:bg-red-brand disabled:opacity-45">
              {state === "sending" ? "Sending..." : "Send"}
            </button>
          </form>
        )}
        <label className="flex items-start gap-2 pt-3 border-t border-hairline text-[11px]">
          <input
            type="checkbox"
            checked={counted}
            onChange={(e) => {
              setCounting(e.target.checked);
              setCounted(e.target.checked);
            }}
            className="mt-0.5 accent-red-brand"
          />
          <span>Count my visit. We count steps such as &quot;added a clip&quot; or &quot;export failed&quot;, without cookies, names or anything you make.</span>
        </label>
      </div>
    </div>
  );
}
