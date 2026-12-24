import { NextResponse } from "next/server";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Whether the request comes from a page of this app on the same computer */
function isLocal(request: Request): boolean {
  const host = request.headers.get("host");
  if (!host) return false;
  try {
    if (!LOCAL_HOSTS.has(new URL(`http://${host}`).hostname)) return false;
    const origin = request.headers.get("origin");
    return !origin || new URL(origin).host === host;
  } catch {
    return false;
  }
}

/**
 * For routes that need FFmpeg or a disk: hosted copies (Cloudflare, Vercel) have neither. Returns the
 * refusal, or null when the route may go on. Every page can export in the browser itself.
 */
export function onlyOnThisComputer(request: Request): NextResponse | null {
  if (isLocal(request)) return null;
  return NextResponse.json({ error: "This only works when menoCuts runs on your own computer. Use the browser MP4 export instead." }, { status: 403 });
}
