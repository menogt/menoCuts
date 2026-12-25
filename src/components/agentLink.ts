"use client";

import { create } from "zustand";
import type { ToolSpec } from "../../mcp/tools";

/**
 * The connection between this tab and the hosted MCP server, a relay without memory.
 * This browser keeps a secret key. The link the person gives to an AI holds only a fingerprint of it,
 * so the link can send edits here but nobody can use it to pose as this editor.
 */
export const MCP_URL = process.env.NEXT_PUBLIC_MCP_URL || "https://mcp.menopixels.studio";
const KEY = "menocuts-agent-key";
const ON = "menocuts-agent-on";
/** Larger answers are cut up: a relay takes messages of up to 1 MB */
const PART = 400_000;

type Status = "off" | "connecting" | "on" | "elsewhere" | "problem";
export const useAgentLink = create<{ status: Status; link: string; doing: string; used: boolean; panelOpen: boolean }>(() => ({ status: "off", link: "", doing: "", used: false, panelOpen: false }));

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

function secret(fresh = false): string {
  const kept = fresh ? null : localStorage.getItem(KEY);
  if (kept) return kept;
  const made = base64url(crypto.getRandomValues(new Uint8Array(32)));
  localStorage.setItem(KEY, made);
  return made;
}

async function linkFor(key: string): Promise<string> {
  const print = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)));
  return `${MCP_URL}/c/${base64url(print).slice(0, 32)}`;
}

let socket: WebSocket | null = null;
let run: ((name: string, args: unknown) => ReturnType<ToolSpec["run"]>) | null = null;
let retry: ReturnType<typeof setTimeout> | undefined;
let beat: ReturnType<typeof setInterval> | undefined;
let wait = 1000;

async function open(key: string) {
  clearTimeout(retry);
  useAgentLink.setState({ status: "connecting", link: await linkFor(key) });
  // The tools are a large file and only loaded by those who use them
  run ??= (await import("./remoteAgent")).remoteRunner();
  if (localStorage.getItem(ON) !== "1" || localStorage.getItem(KEY) !== key) return;
  const ws = new WebSocket(`${MCP_URL.replace(/^http/, "ws")}/editor`, ["menocuts", key]);
  const before = socket;
  socket = ws;
  before?.close();
  ws.onopen = () => {
    wait = 1000;
    useAgentLink.setState({ status: "on" });
    clearInterval(beat);
    beat = setInterval(() => ws.readyState === WebSocket.OPEN && ws.send("ping"), 30_000);
  };
  ws.onmessage = async ({ data }) => {
    if (data === "pong") return;
    const { id, name, args } = JSON.parse(data) as { id: string; name: string; args: unknown };
    useAgentLink.setState({ doing: name.replaceAll("_", " "), used: true });
    const answer = JSON.stringify(await run!(name, args).catch((e: Error) => ({ content: [{ type: "text", text: e.message }], isError: true })));
    useAgentLink.setState({ doing: "" });
    if (ws.readyState !== WebSocket.OPEN) return;
    const of = Math.max(1, Math.ceil(answer.length / PART));
    for (let part = 0; part < of; part++) ws.send(JSON.stringify({ id, part, of, data: answer.slice(part * PART, (part + 1) * PART) }));
  };
  ws.onclose = ({ code }) => {
    if (socket !== ws) return;
    socket = null;
    clearInterval(beat);
    if (code === 4001) return useAgentLink.setState({ status: "elsewhere", doing: "" });
    if (localStorage.getItem(ON) !== "1") return;
    useAgentLink.setState({ status: "problem", doing: "" });
    retry = setTimeout(() => void open(secret()), wait);
    wait = Math.min(wait * 2, 60_000);
  };
}

export function connectAgent(): void {
  localStorage.setItem(ON, "1");
  wait = 1000;
  void open(secret());
}

export function disconnectAgent(): void {
  localStorage.removeItem(ON);
  clearTimeout(retry);
  const ws = socket;
  socket = null;
  clearInterval(beat);
  ws?.close();
  useAgentLink.setState({ status: "off", doing: "" });
}

/** The old link stops working at once */
export function newAgentLink(): void {
  localStorage.setItem(ON, "1");
  void open(secret(true));
}

/** Connects again after a reload when it was on */
export function resumeAgentLink(): void {
  if (socket === null && useAgentLink.getState().status === "off" && localStorage.getItem(ON) === "1") void open(secret());
}
