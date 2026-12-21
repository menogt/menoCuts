/**
 * Procedural 3-scene demo footage renderer (Canvas2D -> WebGL2 texture).
 * Provides rich shadows, skin-like warm midtones, vivid highlights, and green-screen
 * test patches so users can immediately test LUTs, Color Wheels, HSL, Transitions,
 * Beat-Sync FX, and Chroma Key before uploading their own clips.
 */

export function renderDemoScene(
  ctx: CanvasRenderingContext2D,
  sceneIndex: number,
  timeSec: number,
  width: number,
  height: number
): void {
  ctx.save();
  ctx.clearRect(0, 0, width, height);

  if (sceneIndex === 0) {
    // Scene 0: Dusk Coastal Horizon & Light Trails (great for Teal & Ember, Contrast, Halation)
    const sky = ctx.createLinearGradient(0, 0, 0, height);
    sky.addColorStop(0, "#0b1528");
    sky.addColorStop(0.48, "#1f3559");
    sky.addColorStop(0.72, "#c85a32");
    sky.addColorStop(0.84, "#f4a353");
    sky.addColorStop(1, "#0a0d14");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, width, height);

    // Sun glow disc
    const sunX = width * (0.64 + Math.sin(timeSec * 0.35) * 0.04);
    const sunY = height * 0.62;
    const sunGrad = ctx.createRadialGradient(sunX, sunY, 8, sunX, sunY, width * 0.24);
    sunGrad.addColorStop(0, "#fff6df");
    sunGrad.addColorStop(0.25, "rgba(255, 178, 92, 0.85)");
    sunGrad.addColorStop(1, "rgba(255, 110, 50, 0)");
    ctx.fillStyle = sunGrad;
    ctx.fillRect(0, 0, width, height);

    // Parallax mountain silhouettes
    ctx.fillStyle = "#101826";
    ctx.beginPath();
    ctx.moveTo(0, height * 0.78);
    for (let i = 0; i <= 10; i++) {
      const px = (i / 10) * width;
      const py = height * (0.68 + Math.sin(i * 1.3 + timeSec * 0.15) * 0.055);
      ctx.lineTo(px, py);
    }
    ctx.lineTo(width, height);
    ctx.lineTo(0, height);
    ctx.closePath();
    ctx.fill();

    // Animated ocean reflection & highway light streaks
    ctx.fillStyle = "#080c14";
    ctx.fillRect(0, height * 0.78, width, height * 0.22);

    for (let i = 0; i < 14; i++) {
      const prog = ((timeSec * (0.45 + (i % 4) * 0.18) + i * 0.21) % 1.4) - 0.2;
      const y = height * (0.81 + (i % 5) * 0.036);
      const len = width * (0.12 + (i % 3) * 0.06);
      const x = i % 2 === 0 ? prog * width : width - prog * width;
      ctx.strokeStyle = i % 2 === 0 ? "rgba(255, 76, 62, 0.85)" : "rgba(255, 226, 168, 0.8)";
      ctx.lineWidth = 2.5 + (i % 3);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + (i % 2 === 0 ? len : -len), y);
      ctx.stroke();
    }
  } else if (sceneIndex === 1) {
    // Scene 1: Studio Portrait Key-Light & Warm Skin-Tone Silhouette (great for HSL, Wheels, Grain)
    const bg = ctx.createLinearGradient(0, 0, width, height);
    bg.addColorStop(0, "#0b0e16");
    bg.addColorStop(0.55, "#192030");
    bg.addColorStop(1, "#2a1216");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    // Dual studio rim lights (warm tungsten + cool cyan)
    const keyX = width * (0.34 + Math.cos(timeSec * 0.7) * 0.06);
    const keyY = height * 0.42;
    const keyG = ctx.createRadialGradient(keyX, keyY, 12, keyX, keyY, width * 0.45);
    keyG.addColorStop(0, "rgba(255, 196, 145, 0.92)");
    keyG.addColorStop(0.45, "rgba(235, 118, 72, 0.35)");
    keyG.addColorStop(1, "rgba(0, 0, 0, 0)");
    ctx.fillStyle = keyG;
    ctx.fillRect(0, 0, width, height);

    const rimX = width * (0.74 - Math.sin(timeSec * 0.6) * 0.05);
    const rimY = height * 0.38;
    const rimG = ctx.createRadialGradient(rimX, rimY, 10, rimX, rimY, width * 0.38);
    rimG.addColorStop(0, "rgba(68, 214, 232, 0.75)");
    rimG.addColorStop(0.5, "rgba(38, 118, 175, 0.22)");
    rimG.addColorStop(1, "rgba(0, 0, 0, 0)");
    ctx.fillStyle = rimG;
    ctx.fillRect(0, 0, width, height);

    // Stylized sculptural subject sphere + ring (tests skin tone, shadow roll-off, speculars)
    const cx = width * 0.5;
    const cy = height * 0.5;
    const r = Math.min(width, height) * 0.24;

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(timeSec * 0.45);
    ctx.strokeStyle = "rgba(245, 246, 248, 0.22)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(0, 0, r * 1.75, r * 0.55, 0.35, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    const sphereGrad = ctx.createRadialGradient(
      cx - r * 0.36,
      cy - r * 0.34,
      r * 0.08,
      cx,
      cy,
      r
    );
    sphereGrad.addColorStop(0, "#ffe4c9");
    sphereGrad.addColorStop(0.38, "#d9926c");
    sphereGrad.addColorStop(0.75, "#5e2c26");
    sphereGrad.addColorStop(1, "#121622");
    ctx.fillStyle = sphereGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();

    // Subtle specular accent bars
    const barCount = 5;
    for (let i = 0; i < barCount; i++) {
      const bx = width * (0.14 + i * 0.18);
      const bh = height * (0.14 + 0.08 * Math.sin(timeSec * 2.4 + i));
      ctx.fillStyle = i === 2 ? "rgba(254, 31, 32, 0.78)" : "rgba(245, 246, 248, 0.14)";
      ctx.fillRect(bx, height * 0.88 - bh, width * 0.025, bh);
    }
  } else {
    // Scene 2: Architectural Kinetic Panels & Color Checker Strip (great for HSL, CRT, Glitch, Chroma)
    ctx.fillStyle = "#0a0d14";
    ctx.fillRect(0, 0, width, height);

    const pan = (timeSec * 55) % (width * 0.4);
    const cols = 7;
    const colW = width / cols;
    const palette = ["#182436", "#d91618", "#e8983e", "#1e8f5a", "#1f7ea8", "#473578", "#202736"];

    for (let i = -1; i <= cols + 1; i++) {
      const x = i * colW - pan;
      const idx = ((i % palette.length) + palette.length) % palette.length;
      const h = height * (0.58 + 0.16 * Math.sin(timeSec * 1.8 + i * 0.9));
      const y = (height - h) * 0.5;
      ctx.fillStyle = palette[idx];
      ctx.fillRect(x + 8, y, colW - 16, h);

      // Highlight edge
      ctx.fillStyle = "rgba(255,255,255,0.16)";
      ctx.fillRect(x + 8, y, colW - 16, 4);
    }

    // Center bold studio frame
    ctx.strokeStyle = "rgba(245, 246, 248, 0.65)";
    ctx.lineWidth = 2;
    const boxW = width * 0.46;
    const boxH = height * 0.34;
    ctx.strokeRect((width - boxW) * 0.5, (height - boxH) * 0.5, boxW, boxH);

    ctx.fillStyle = "#f5f6f8";
    ctx.font = `600 ${Math.round(height * 0.08)}px Georgia, serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("MENO CUT", width * 0.5, height * 0.47);
    ctx.fillStyle = "#b0b7c6";
    ctx.font = `500 ${Math.round(height * 0.028)}px monospace`;
    ctx.fillText("WEBGL2 PING-PONG ENGINE", width * 0.5, height * 0.56);
  }

  ctx.restore();
}
