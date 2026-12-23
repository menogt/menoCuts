/**
 * Fonts a person or an agent adds from a file. They stay in this browser (IndexedDB) and are
 * never uploaded or bundled, because most free fonts may not be passed on.
 */

const DB = "menocuts-fonts";
const loaded = new Set<string>();
const listeners = new Set<() => void>();
let snapshot: string[] = [];

export const isFontFile = (name: string) => /\.(otf|ttf|woff2?)$/i.test(name);
export const fontNameOf = (file: string) => file.replace(/\.[^.]+$/, "").replace(/[^\w \-]+/g, "").trim() || "Font";

function store<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((ok, fail) => {
    const open = indexedDB.open(DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore("fonts");
    open.onerror = () => fail(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const request = run(db.transaction("fonts", mode).objectStore("fonts"));
      request.onsuccess = () => ok(request.result);
      request.onerror = () => fail(request.error);
      request.transaction!.oncomplete = () => db.close();
    };
  });
}

async function register(name: string, data: ArrayBuffer): Promise<void> {
  // The whole weight range, so the browser never fakes a bolder version
  const face = new FontFace(name, data, { weight: "1 1000" });
  await face.load();
  for (const old of [...document.fonts]) if (old.family.replace(/["']/g, "") === name) document.fonts.delete(old);
  document.fonts.add(face);
  loaded.add(name);
  snapshot = [...loaded].sort((a, b) => a.localeCompare(b));
  listeners.forEach((fn) => fn());
}

/** Returns the name to use for the font */
export async function addFont(file: File): Promise<string> {
  const name = fontNameOf(file.name);
  const data = await file.arrayBuffer();
  try {
    await register(name, data);
  } catch {
    throw new Error(`${file.name} is not a font this browser can read.`);
  }
  await store("readwrite", (s) => s.put(data, name)).catch(() => {});
  return name;
}

export async function restoreFonts(): Promise<void> {
  try {
    const names = (await store("readonly", (s) => s.getAllKeys())) as string[];
    for (const name of names) {
      if (loaded.has(name)) continue;
      const data = (await store("readonly", (s) => s.get(name))) as ArrayBuffer | undefined;
      if (data) await register(name, data).catch(() => {});
    }
  } catch {
    // Private windows can refuse storage; added fonts then last until the tab closes
  }
}

export const addedFonts = (): string[] => snapshot;
export function onFontsChanged(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
