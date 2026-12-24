export interface SheetCell {
  label: string;
  /** Second of the timeline */
  timeSec?: number;
  /** base64 JPEG */
  image?: string | null;
  reference?: string | null;
}

export interface Sheet {
  /** base64 JPEG */
  image: string;
  /** 0 = same picture, 100 = opposite; only with a reference */
  differences: Array<number | null>;
}

type StepWindow = Window & {
  __menoCutsStepFrame: (us: number) => Promise<unknown>;
  __menoCutsReleaseStep: () => void;
};

/** Contact sheet of finished frames. Runs in the page and is sent there as text, so it may not use anything from outside itself */
export async function contactSheet({ cells, columns }: { cells: SheetCell[]; columns: number }): Promise<Sheet> {
  const w = window as unknown as StepWindow;
  const load = (b64: string) =>
    new Promise<HTMLImageElement>((ok, fail) => {
      const img = new Image();
      img.onload = () => ok(img);
      img.onerror = () => fail(new Error("A frame could not be decoded"));
      img.src = `data:image/jpeg;base64,${b64}`;
    });
  const canvasOf = (width: number, height: number) => {
    const c = document.createElement("canvas");
    c.width = width;
    c.height = height;
    return { c, g: c.getContext("2d", { willReadFrequently: true })! };
  };
  const preview = document.querySelector<HTMLCanvasElement>('canvas[aria-label="Live video preview canvas"]');
  const shots: Array<{ label: string; main: CanvasImageSource | null; ref: CanvasImageSource | null; ratio: number }> = [];
  const differences: Array<number | null> = [];
  try {
    for (const cell of cells) {
      let main: CanvasImageSource | null = null;
      let ratio = 16 / 9;
      if (cell.timeSec !== undefined) {
        if (!preview) throw new Error("The preview is not available");
        await w.__menoCutsStepFrame(Math.round(cell.timeSec * 1e6));
        const { c, g } = canvasOf(preview.width, preview.height);
        g.drawImage(preview, 0, 0);
        const text = preview.nextElementSibling;
        if (text instanceof HTMLCanvasElement) g.drawImage(text, 0, 0, c.width, c.height);
        main = c;
        ratio = c.width / c.height;
      } else if (cell.image) {
        const img = await load(cell.image);
        main = img;
        ratio = img.width / img.height;
      }
      const ref = cell.reference ? await load(cell.reference) : null;
      let diff: number | null = null;
      if (main && ref) {
        const sample = (src: CanvasImageSource) => {
          const { g } = canvasOf(64, 36);
          g.imageSmoothingQuality = "high";
          g.drawImage(src, 0, 0, 64, 36);
          return g.getImageData(0, 0, 64, 36).data;
        };
        const a = sample(main);
        const b = sample(ref);
        let sum = 0;
        for (let i = 0; i < a.length; i++) if (i % 4 !== 3) sum += Math.abs(a[i] - b[i]);
        diff = Math.round((sum / (64 * 36 * 3 * 255)) * 1000) / 10;
      }
      differences.push(diff);
      shots.push({ label: diff === null ? cell.label : `${cell.label}  diff ${diff}`, main, ref, ratio });
    }
  } finally {
    w.__menoCutsReleaseStep();
  }
  const paired = shots.some((s) => s.ref);
  const perRow = columns * (paired ? 2 : 1);
  const cw = Math.min(720, Math.floor(1600 / perRow));
  const ch = Math.round(cw / (shots[0]?.ratio ?? 16 / 9));
  const bar = 22;
  const { c, g } = canvasOf(cw * perRow, Math.ceil(shots.length / columns) * (ch + bar));
  g.fillStyle = "#101418";
  g.fillRect(0, 0, c.width, c.height);
  g.font = "14px monospace";
  shots.forEach((s, i) => {
    const x = (i % columns) * cw * (paired ? 2 : 1);
    const y = Math.floor(i / columns) * (ch + bar);
    g.fillStyle = "#ffffff";
    g.fillText(s.label, x + 6, y + 16);
    if (paired) g.fillText("reference", x + cw + 6, y + 16);
    if (s.main) g.drawImage(s.main, x, y + bar, cw - 2, ch);
    if (s.ref) g.drawImage(s.ref, x + cw, y + bar, cw - 2, ch);
  });
  return { image: c.toDataURL("image/jpeg", 0.85).split(",")[1], differences };
}
