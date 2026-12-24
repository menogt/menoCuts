import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import { onlyOnThisComputer } from "../thisComputer";

export async function POST(request: Request) {
  const refused = onlyOnThisComputer(request);
  if (refused) return refused;
  try {
    const url = new URL(request.url);
    const rawName = url.searchParams.get("name") || "meno-cut-export";
    const safeName = rawName.replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 64) || "meno-cut-export";
    const bytes = Buffer.from(await request.arrayBuffer());
    if (bytes.length === 0) {
      return NextResponse.json({ error: "Empty export payload" }, { status: 400 });
    }

    const exportsDir = path.join(process.cwd(), "exports");
    await mkdir(exportsDir, { recursive: true });
    const filePath = path.join(exportsDir, `${safeName}.webm`);
    await writeFile(filePath, bytes);

    return NextResponse.json({
      ok: true,
      filePath,
      sizeBytes: bytes.length,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to save export" },
      { status: 500 }
    );
  }
}
