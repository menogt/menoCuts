/**
 * A clip on a phone, an app window or a plain card that floats in space: the shot every product video is made of.
 * The picture goes onto a device in 2D first. WebGL then turns it, because Canvas2D has no perspective.
 */
import type { ScreenFrame, ScreenPose } from "./types";

type Picture = { source: CanvasImageSource; width: number; height: number; crop?: { top: number; right: number; bottom: number; left: number } };
type Corner = [x: number, y: number, w: number];

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const EASE = {
  smooth: (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  snap: (t: number) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t)),
  linear: (t: number) => t,
};
const VALUES = ["x", "y", "scale", "turn", "tilt", "roll", "lookX", "lookY"] as const;

/** Where the screen is at a moment, in seconds after the clip starts */
export function screenPoseAt(keys: ScreenPose[], sec: number): ScreenPose {
  const next = keys.findIndex((k) => sec < k.at);
  if (next === 0) return keys[0];
  if (next < 0) return keys[keys.length - 1];
  const [a, b] = [keys[next - 1], keys[next]];
  const t = EASE[b.ease ?? "smooth"](clamp01((sec - a.at) / Math.max(1e-6, b.at - a.at)));
  const pose = { ...b, at: sec };
  for (const v of VALUES) pose[v] = a[v] + (b[v] - a[v]) * t;
  if (a.left !== undefined || b.left !== undefined) pose.left = (a.left ?? 0) + ((b.left ?? 0) - (a.left ?? 0)) * t;
  if (a.right !== undefined || b.right !== undefined) pose.right = (a.right ?? 1) + ((b.right ?? 1) - (a.right ?? 1)) * t;
  return pose;
}

/** Width and height at scale 1: as large as fits into the frame */
export function screenSize(frame: ScreenFrame, picture: { width: number; height: number }, w: number, h: number): [number, number] {
  const ratio = frame.ratio ?? (frame.look === "phone" ? 9 / 19.5 : picture.width / Math.max(1, picture.height));
  return w / h > ratio ? [h * ratio, h] : [w, w / ratio];
}

/** The corners clockwise from the top left. `w` is the distance to the camera, 1 = in the plane of the frame */
export function screenCorners(pose: ScreenPose, size: [number, number], w: number, h: number, grow = 0): Corner[] {
  const rad = Math.PI / 180;
  const [cr, sr, ct, st, cy, sy] = [pose.roll, pose.tilt, pose.turn].flatMap((deg) => [Math.cos(deg * rad), Math.sin(deg * rad)]);
  const camera = 2.1 * Math.max(w, h);
  return ([[0, 0], [1, 0], [1, 1], [0, 1]] as const).map(([u, v]) => {
    const x0 = ((u - pose.lookX) * size[0] + (u - 0.5) * 2 * grow) * pose.scale;
    const y0 = ((v - pose.lookY) * size[1] + (v - 0.5) * 2 * grow) * pose.scale;
    const [x1, y1] = [x0 * cr - y0 * sr, x0 * sr + y0 * cr];
    const [y2, z2] = [y1 * ct, y1 * st];
    const [x3, z3] = [x1 * cy + z2 * sy, z2 * cy - x1 * sy];
    // Nothing may get behind the camera
    const depth = Math.max(0.15, 1 - z3 / camera);
    return [(pose.x / 100) * w + x3 / depth, (pose.y / 100) * h + y2 / depth, depth];
  });
}

const VERTEX = `#version 300 es
in vec4 at; in vec2 uv; out vec2 v;
void main() { gl_Position = at; v = uv; }`;
const FRAGMENT = `#version 300 es
precision highp float;
in vec2 v; uniform sampler2D picture; uniform float share; out vec4 color;
void main() { color = texture(picture, v, -0.6) * share; }`;

interface Warp {
  gl: WebGL2RenderingContext;
  canvas: HTMLCanvasElement;
  buffer: WebGLBuffer;
  share: WebGLUniformLocation | null;
  textures: { device: WebGLTexture; shadow: WebGLTexture };
}
let warp: Warp | null | undefined;

function openWarp(): Warp | null {
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl2", { premultipliedAlpha: true, antialias: true, alpha: true });
  if (!gl) return null;
  const program = gl.createProgram()!;
  for (const [type, code] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, code);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  const buffer = gl.createBuffer()!;
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  for (const [name, count, offset] of [["at", 4, 0], ["uv", 2, 16]] as const) {
    const place = gl.getAttribLocation(program, name);
    gl.enableVertexAttribArray(place);
    gl.vertexAttribPointer(place, count, gl.FLOAT, false, 24, offset);
  }
  const sharp = gl.getExtension("EXT_texture_filter_anisotropic");
  const texture = () => {
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    if (sharp) gl.texParameterf(gl.TEXTURE_2D, sharp.TEXTURE_MAX_ANISOTROPY_EXT, 8);
    return t;
  };
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.enable(gl.BLEND);
  canvas.addEventListener("webglcontextlost", () => (warp = undefined));
  return { gl, canvas, buffer, share: gl.getUniformLocation(program, "share"), textures: { device: texture(), shadow: texture() } };
}

/** Empty edge of the shadow picture, as a share of its size */
const SHADOW_EDGE = 0.25;
let device: HTMLCanvasElement | undefined;
let shadow: HTMLCanvasElement | undefined;

/** Bezel and corner radius as shares of the device's width */
const BODY = { phone: { bezel: 0.034, radius: 0.15 }, window: { bezel: 0, radius: 0.014 }, card: { bezel: 0, radius: 0.045 } };

function paintDevice(frame: ScreenFrame, picture: Picture, dw: number, dh: number, left = 0, right = 1): HTMLCanvasElement {
  device ??= document.createElement("canvas");
  if (device.width !== dw || device.height !== dh) {
    device.width = dw;
    device.height = dh;
  }
  const ctx = device.getContext("2d")!;
  const { bezel, radius } = BODY[frame.look];
  const short = Math.min(dw, dh);
  const [b, r] = [bezel * short, (frame.look === "phone" ? radius : radius * 1.6) * short];
  ctx.clearRect(0, 0, dw, dh);
  if (right <= left) return device;
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(1, 1, dw - 2, dh - 2, r);
  ctx.fillStyle = "#07080b";
  ctx.fill();
  ctx.beginPath();
  ctx.roundRect(b + 1, b + 1, dw - 2 * b - 2, dh - 2 * b - 2, Math.max(1, r - b));
  ctx.clip();
  const cut = picture.crop ?? { top: 0, right: 0, bottom: 0, left: 0 };
  const [sw, sh] = [picture.width * (1 - cut.left - cut.right), picture.height * (1 - cut.top - cut.bottom)];
  const [iw, ih] = [dw - 2 * b, dh - 2 * b];
  const fill = Math.max(iw / sw, ih / sh);
  const [cw, ch] = [iw / fill, ih / fill];
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(picture.source, picture.width * cut.left + (sw - cw) / 2, picture.height * cut.top + (sh - ch) / 2, cw, ch, b, b, iw, ih);
  ctx.restore();
  if (frame.look === "phone") {
    const edge = ctx.createLinearGradient(0, 0, dw, dh);
    for (const [at, color] of [[0, "#8d94a3"], [0.3, "#353a45"], [0.6, "#a9b0be"], [1, "#2a2e37"]] as const) edge.addColorStop(at, color);
    ctx.strokeStyle = edge;
    ctx.lineWidth = short * 0.011;
    ctx.beginPath();
    ctx.roundRect(ctx.lineWidth / 2 + 1, ctx.lineWidth / 2 + 1, dw - ctx.lineWidth - 2, dh - ctx.lineWidth - 2, r);
    ctx.stroke();
    ctx.fillStyle = "#000";
    ctx.beginPath();
    ctx.roundRect(dw / 2 - short * 0.15, b + short * 0.035, short * 0.3, short * 0.085, short * 0.05);
    ctx.fill();
  } else {
    ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
    ctx.lineWidth = Math.max(1, short * 0.0022);
    ctx.beginPath();
    ctx.roundRect(1, 1, dw - 2, dh - 2, r);
    ctx.stroke();
  }
  if (left > 0) ctx.clearRect(0, 0, dw * left, dh);
  if (right < 1) ctx.clearRect(dw * right, 0, dw, dh);
  if (frame.edge)
    for (const [at, inward] of [[left, 1], [right, -1]] as const) {
      if (at <= 0.001 || at >= 0.999) continue;
      const x = dw * at;
      const glow = ctx.createLinearGradient(x, 0, x + inward * dw * 0.1, 0);
      glow.addColorStop(0, `${frame.edge}cc`);
      glow.addColorStop(1, `${frame.edge}00`);
      ctx.globalCompositeOperation = "source-atop";
      ctx.fillStyle = glow;
      ctx.fillRect(inward > 0 ? x : x - dw * 0.1, 0, dw * 0.1, dh);
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(inward > 0 ? x : x - dw * 0.0045, 0, dw * 0.0045, dh);
      ctx.globalCompositeOperation = "source-over";
    }
  return device;
}

function paintShadow(ratio: number, radius: number): HTMLCanvasElement {
  shadow ??= document.createElement("canvas");
  const [sw, sh] = ratio > 1 ? [256, Math.round(256 / ratio)] : [Math.round(256 * ratio), 256];
  const inner = 1 - 2 * SHADOW_EDGE;
  shadow.width = Math.round(sw / inner);
  shadow.height = Math.round(sh / inner);
  const ctx = shadow.getContext("2d")!;
  ctx.filter = "blur(18px)";
  ctx.fillStyle = "#000";
  ctx.beginPath();
  ctx.roundRect(shadow.width * SHADOW_EDGE, shadow.height * SHADOW_EDGE, sw, sh, radius * Math.min(sw, sh));
  ctx.fill();
  return shadow;
}

/** Two soft lights on a plain colour, drifting slowly so the picture never stands still */
export function drawBackdrop(ctx: CanvasRenderingContext2D, colors: [string, string], sec: number, w: number, h: number): void {
  ctx.fillStyle = colors[1];
  ctx.fillRect(0, 0, w, h);
  const far = Math.max(w, h);
  for (const [i, strength] of [0.95, 0.6].entries()) {
    const x = w * (0.5 + (i ? 0.42 : -0.12) + 0.05 * Math.sin(sec * 0.5 + i * 2));
    const y = h * ((i ? 0.95 : 0.25) + 0.05 * Math.cos(sec * 0.4 + i));
    const light = ctx.createRadialGradient(x, y, 0, x, y, far * (i ? 0.5 : 0.75));
    light.addColorStop(0, colors[0]);
    light.addColorStop(1, `${colors[0]}00`);
    ctx.globalAlpha = strength;
    ctx.fillStyle = light;
    ctx.fillRect(0, 0, w, h);
  }
  ctx.globalAlpha = 1;
}

const HALF_SHUTTER = 1 / 110;

export function drawScreenFrame(ctx: CanvasRenderingContext2D, frame: ScreenFrame, sec: number, picture: Picture, opacity: number, w: number, h: number): void {
  if (warp === undefined) warp = openWarp();
  const size = screenSize(frame, picture, w, h);
  const pose = screenPoseAt(frame.keys, sec);
  const bigger = Math.min(2600 / Math.max(...size), Math.max(0.35, pose.scale * 1.15));
  const [dw, dh] = size.map((v) => Math.max(8, Math.round(v * bigger)));
  const body = paintDevice(frame, picture, dw, dh, pose.left, pose.right);
  if (!warp) {
    // Without WebGL2 there is no editor either, but a frame should never be empty
    ctx.drawImage(body, (pose.x / 100) * w - (size[0] * pose.scale) / 2, (pose.y / 100) * h - (size[1] * pose.scale) / 2, size[0] * pose.scale, size[1] * pose.scale);
    return;
  }
  const { gl, canvas, share, textures } = warp;
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  gl.viewport(0, 0, w, h);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);

  const quad = (corners: Corner[], image: HTMLCanvasElement, texture: WebGLTexture, amount: number, upload: boolean) => {
    gl.bindTexture(gl.TEXTURE_2D, texture);
    if (upload) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
      gl.generateMipmap(gl.TEXTURE_2D);
    }
    const point = ([x, y, d]: Corner, u: number, v: number) => [((x / w) * 2 - 1) * d, (1 - (y / h) * 2) * d, 0, d, u, v];
    const [a, b, c, e] = corners;
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([...point(a, 0, 0), ...point(b, 1, 0), ...point(e, 0, 1), ...point(c, 1, 1)]), gl.STREAM_DRAW);
    gl.uniform1f(share, amount);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  };

  // A part of a screen lies on another one, which casts the shadow
  const dark = pose.left !== undefined || pose.right !== undefined ? 0 : (frame.shadow ?? 0.55);
  if (dark > 0) {
    const cast = paintShadow(size[0] / size[1], BODY[frame.look].radius);
    // The empty edge lies outside the device
    const edge = SHADOW_EDGE / (1 - 2 * SHADOW_EDGE);
    const under = { ...pose, y: pose.y + 5 * pose.scale };
    const wide: [number, number] = [size[0] * (1 + 2 * edge), size[1] * (1 + 2 * edge)];
    const look = { lookX: (pose.lookX + edge) / (1 + 2 * edge), lookY: (pose.lookY + edge) / (1 + 2 * edge) };
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    quad(screenCorners({ ...under, ...look }, wide, w, h), cast, textures.shadow, dark, true);
  }

  // A fast move is smeared along its way, like a camera with an open shutter does it
  const [from, to] = [-HALF_SHUTTER, HALF_SHUTTER].map((d) => screenCorners(screenPoseAt(frame.keys, sec + d), size, w, h));
  const far = Math.max(...from.map((c, i) => Math.hypot(c[0] - to[i][0], c[1] - to[i][1])));
  const steps = Math.max(1, Math.min(14, Math.round((far / h) * 240)));
  if (steps === 1) {
    quad(screenCorners(pose, size, w, h), body, textures.device, 1, true);
  } else {
    ctx.save();
    ctx.globalAlpha = opacity;
    ctx.drawImage(canvas, 0, 0);
    ctx.restore();
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.blendFunc(gl.ONE, gl.ONE);
    for (let i = 0; i < steps; i++) {
      const when = sec + ((2 * (i + 0.5)) / steps - 1) * HALF_SHUTTER;
      quad(screenCorners(screenPoseAt(frame.keys, when), size, w, h), body, textures.device, 1 / steps, i === 0);
    }
  }
  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.drawImage(canvas, 0, 0);
  ctx.restore();
}
