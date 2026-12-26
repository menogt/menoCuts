"use client";

import { useEffect, useRef, useState } from "react";
import { connectAgent, disconnectAgent, newAgentLink, resumeAgentLink, useAgentLink } from "./agentLink";

const DOT = { off: "bg-muted/50", connecting: "bg-amber-400 animate-pulse", on: "bg-emerald-400", elsewhere: "bg-muted/50", problem: "bg-red-brand" };
const BUTTON = "px-2 py-1.5 rounded border border-hairline bg-field text-[11px] text-ink hover:border-muted/70";
const PROMPT = "Use menoCuts. Look at the footage and the song in my project, offer me a few directions for an edit, then show me a rough cut.";

/** Lets the person's own AI edit in this tab, through mcp.menopixels.studio */
export function ConnectAi() {
  const { status, link, doing, used, panelOpen: open } = useAgentLink();
  const setOpen = (panelOpen: boolean) => useAgentLink.setState({ panelOpen });
  const [copied, setCopied] = useState("");
  const box = useRef<HTMLDivElement>(null);

  useEffect(resumeAgentLink, []);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !box.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", close);
    };
  }, [open]);

  const copy = (what: string, value: string) =>
    void navigator.clipboard.writeText(value).then(() => {
      setCopied(what);
      setTimeout(() => setCopied(""), 1500);
    });

  const state = {
    off: "",
    connecting: "Connecting...",
    on: doing ? `Your AI is working: ${doing}` : used ? "Your AI is connected" : "Ready. Waiting for your AI",
    elsewhere: "Your AI now edits in another tab where you opened menoCuts.",
    problem: "No connection. Trying again...",
  }[status];

  return (
    <div ref={box} className="relative">
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        title="Connect AI: use your own Claude or ChatGPT"
        onClick={() => setOpen(!open)}
        className="flex items-center gap-1.5 h-8 lg:h-7 px-2.5 rounded border border-hairline bg-field text-xs text-ink hover:border-muted/70 whitespace-nowrap"
      >
        <span aria-hidden="true" className={`w-1.5 h-1.5 rounded-full ${doing ? "bg-emerald-400 animate-pulse" : DOT[status]}`} />
        Connect AI
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Connect your AI"
          className="pop fixed sm:absolute left-2 right-2 sm:left-auto sm:right-0 top-12 sm:top-10 z-50 sm:w-[340px] rounded-xl border border-hairline bg-surface shadow-2xl p-3 space-y-3 text-[11px] text-muted"
        >
          {status === "off" ? (
            <>
              <p className="text-xs font-medium text-ink">Connect AI: use your own Claude or ChatGPT</p>
              <p>Let Claude, ChatGPT or another AI edit in this tab. You see every change and can undo it. Your videos stay on this computer. The AI gets the project details and small pictures of the frames it looks at.</p>
              <button type="button" onClick={connectAgent} className="w-full px-3 py-1.5 rounded bg-red-cta text-white text-xs font-semibold hover:bg-red-brand">
                Turn on
              </button>
            </>
          ) : (
            <>
              <p className="text-[11px] text-muted">Connect AI: use your own Claude or ChatGPT</p>
              <p role="status" className="text-xs text-ink">{state}</p>
              {status === "elsewhere" ? (
                <button type="button" className={BUTTON} onClick={connectAgent}>Use this tab</button>
              ) : (
                <>
                  <div className="space-y-1">
                    <p>
                      1. Copy your link. In your AI, add it as a custom connector (MCP server) without a login.{" "}
                      <a href="https://mcp.menopixels.studio/#connect" target="_blank" rel="noopener" className="text-ink underline underline-offset-2">Show me where</a>
                    </p>
                    <div className="flex gap-1.5">
                      <input readOnly aria-label="Your link" value={link} onFocus={(e) => e.target.select()} className="min-w-0 flex-1 px-2 py-1.5 rounded border border-hairline bg-field text-[11px] text-ink" />
                      <button type="button" className={BUTTON} onClick={() => copy("link", link)}>{copied === "link" ? "Copied" : "Copy"}</button>
                    </div>
                  </div>
                  <p>2. Drop your clips and a song into the editor.</p>
                  <div className="space-y-1">
                    <p>3. Tell your AI what you want, or start with this:</p>
                    <button type="button" onClick={() => copy("prompt", PROMPT)} className={`${BUTTON} w-full text-left`}>{copied === "prompt" ? "Copied" : PROMPT}</button>
                  </div>
                  <p>Keep this tab open while the AI works. The link is private. Anyone who has it can edit here.</p>
                </>
              )}
              <div className="flex gap-1.5">
                <button type="button" className={BUTTON} onClick={disconnectAgent}>Turn off</button>
                <button type="button" className={BUTTON} onClick={newAgentLink} title="The old link stops working">New link</button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
