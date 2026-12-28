"use client";

import type { DraftDocument } from "@/engine/types";
import { useEditorStore } from "@/store/useEditorStore";
import { MCP_URL, useAgentLink } from "./agentLink";

/**
 * Counts how far people get, so we know what to repair. No cookie, no name, no file name and nothing they made: a visit
 * is a random number that is gone when the page closes. Who switched it off, or told the browser so, is not counted.
 */

export type Step = "open" | "template" | "clip" | "song" | "edit" | "pilot" | "ai-on" | "ai-tool" | "export" | "exported" | "canceled" | "export-failed" | "error" | "leave";

const OFF = "menocuts-no-count";
/** So many changes are no longer trying around */
const REALLY_EDITING = 5;
const HOMES = ["app.menopixels.studio", "menocuts.vercel.app"];

const once = new Set<Step>();
let visit = "";
let errors = 0;
let edits = 0;
let started = false;
/** Everything sent so far has arrived, or failed */
let known: Promise<unknown> = Promise.resolve();

export function countingOn(): boolean {
  try {
    return localStorage.getItem(OFF) !== "1";
  } catch {
    return false;
  }
}
export function setCounting(on: boolean): void {
  try {
    if (on) localStorage.removeItem(OFF);
    else localStorage.setItem(OFF, "1");
  } catch {}
}

function mayCount(): boolean {
  const w = window as unknown as Record<string, unknown>;
  const nav = navigator as Navigator & { globalPrivacyControl?: boolean };
  const testing = /^https?:\/\/(localhost|127\.0\.0\.1)/.test(MCP_URL);
  if (w.__MENOCUTS_AGENT__ === true || !countingOn() || nav.globalPrivacyControl || nav.doNotTrack === "1") return false;
  return testing || (HOMES.includes(location.hostname) && !nav.webdriver);
}

export const deviceName = () =>
  /iPhone|iPod/.test(navigator.userAgent) ? "iphone" : /iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1) ? "ipad"
    : /Android/.test(navigator.userAgent) ? "android" : /Windows/.test(navigator.userAgent) ? "windows" : /Macintosh/.test(navigator.userAgent) ? "mac" : "other computer";
const browserName = () => {
  const ua = navigator.userAgent;
  // Links in these apps open in the app's own small browser, where much does not work
  return /Instagram/.test(ua) ? "inside instagram" : /FBAN|FBAV/.test(ua) ? "inside facebook" : /TikTok|musical_ly|BytedanceWebview/i.test(ua) ? "inside tiktok"
    : /Edg\//.test(ua) ? "edge" : /OPR\//.test(ua) ? "opera" : /SamsungBrowser/.test(ua) ? "samsung" : /Firefox|FxiOS/.test(ua) ? "firefox" : /Chrome|CriOS/.test(ua) ? "chrome" : /Safari/.test(ua) ? "safari" : "other";
};

/** ?from=reddit in the link, else the website the person clicked on */
function cameFrom(): string {
  const params = new URLSearchParams(location.search);
  const named = params.get("from") ?? params.get("utm_source");
  if (named) return named;
  try {
    const host = new URL(document.referrer).hostname.replace(/^www\./, "");
    return HOMES.includes(host) ? "direct" : host === "menopixels.studio" ? "our website" : host;
  } catch {
    return "direct";
  }
}

/** File names and addresses can say who somebody is. They stay here */
export const withoutNames = (message: string) =>
  message
    // "reading 'length'" is a word of our own code
    .replace(/(reading )?(["“'`«])[^"”'`»]*["”'`»]/g, (all, code) => (code ? all.replace(/['"]/g, "") : "(name)"))
    .replace(/\b(?:blob:|https?:|file:)\S+/g, "(address)")
    .replace(/^.*\.(?:mp4|mov|m4v|webm|mkv|avi|mp3|wav|m4a|aac|ogg|flac|jpe?g|png|gif|webp|heic|json|cube|ttf|otf|srt)\b/i, "(file)")
    .replace(/\s+/g, " ").trim().slice(0, 150);

function send(step: Step, info: Record<string, unknown> = {}): void {
  // Text, because the browser would first ask the server about JSON, and a closing page has no time for that
  const go = () => fetch(`${MCP_URL}/step`, { method: "POST", keepalive: true, credentials: "omit", referrerPolicy: "no-referrer", body: JSON.stringify({ visit, step, info }) }).catch(() => {});
  // A step is only taken once its visit is known there. A page that closes cannot wait
  if (step === "open") known = go();
  else if (step === "leave") void go();
  else known = known.then(go);
}

/** Does nothing for those who are not counted. `what` must not hold anything a person typed */
export function count(step: Step, what = "", every = false): void {
  if (!visit || !countingOn() || (!every && once.has(step))) return;
  once.add(step);
  send(step, what ? { what: withoutNames(what) } : {});
}
export const visitNumber = () => visit;

/** Which parts of the editor an edit uses, in our words */
function usedIn(d: DraftDocument): string[] {
  const v = d.videoSegments;
  const uses: Array<[string, boolean]> = [
    ["song", d.audioSegments.length > 0], ["text", d.captions.length > 0], ["effects", d.effects.length > 0], ["stickers", d.stickers.length > 0],
    ["transitions", v.some((s) => s.transitionIn.kind !== "none")], ["speed", v.some((s) => s.speed !== 1)], ["keyframes", v.some((s) => s.keyframes.length > 0)],
    ["layers", v.some((s) => s.trackIndex > 0)], ["masks", v.some((s) => Boolean(s.mask))], ["colour of clips", v.some((s) => Boolean(s.gradeOverride))], ["captions of speech", Boolean(d.talk)],
  ];
  return uses.filter(([, yes]) => yes).map(([name]) => name);
}

/** Media the person added. Templates bring their own */
const isOwn = (m: { id: string }) => /-up-\d/.test(m.id);

export function startCounting(): void {
  if (started) return;
  started = true;
  // For ourselves: open this once in a browser and it is never counted
  if (new URLSearchParams(location.search).has("nocount")) setCounting(false);
  if (!mayCount()) return;
  visit = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");
  const began = Date.now();
  let back = false;
  try {
    // The editor's own settings are there from the last time
    back = Object.keys(localStorage).some((k) => k.startsWith("menocuts"));
    localStorage.setItem("menocuts-was-here", "1");
  } catch {}
  send("open", { from: cameFrom(), device: deviceName(), browser: browserName(), back });

  useEditorStore.subscribe((now, before) => {
    if (now.draft === before.draft) return;
    const { materials, videoSegments } = now.draft;
    if (!once.has("clip") && materials.videos.some(isOwn)) count("clip");
    if (!once.has("song") && materials.audios.some(isOwn)) count("song");
    if (!once.has("template") && now.draft.id !== before.draft.id && videoSegments.length > 0 && !materials.videos.some(isOwn)) count("template");
    if (now.draft.id === before.draft.id && now.past !== before.past && now.past.length && ++edits === REALLY_EDITING) count("edit");
  });
  useAgentLink.subscribe((now) => {
    if (now.used) count("ai-tool");
    else if (now.status === "on") count("ai-on");
  });

  const failed = (what: unknown) => {
    const message = what instanceof Error ? (what.name === "Error" ? what.message : `${what.name}: ${what.message}`) : typeof what === "string" ? what : "";
    // Canceled work and the browser's own chatter are no errors
    if (!message || /AbortError|ResizeObserver|NotAllowedError|^Script error/.test(message) || errors++ >= 3) return;
    count("error", message, true);
  };
  window.addEventListener("error", (e) => failed(e.error ?? e.message));
  window.addEventListener("unhandledrejection", (e) => failed(e.reason));
  // Phones close pages without telling them, so this is said each time the page goes out of sight. The last one counts
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "hidden" || !countingOn()) return;
    const { draft } = useEditorStore.getState();
    send("leave", { minutes: Math.round((Date.now() - began) / 60_000), edits, used: edits ? usedIn(draft) : [] });
  });
}
