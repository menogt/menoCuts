import type { PopLine } from "./types";

/**
 * Solid 3D title letters: any font is extruded with a chiselled bevel and lit like polished
 * metal. Each letter becomes a distance field, and the shader ray-marches the solid built
 * from it, so no font outlines or 3D library are needed.
 */

const GLYPH = 256;
export const GLYPH_FONT = 150;
/** Glyphs are measured at this many times the size, or slanted bevels show stair steps */
const FINE = 3;
/** Side of the glyph texture measured in letter heights */
export const GLYPH_SPAN = GLYPH / GLYPH_FONT;

const VERT = `#version 300 es
uniform vec4 u_rect;
void main() {
  vec2 c = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  gl_Position = vec4(mix(u_rect.xy, u_rect.zw, c) * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;
uniform sampler2D u_sdf;
uniform vec2 u_center;   // where the title's origin is, px from the bottom left
uniform float u_camera;  // camera distance, px
uniform float u_em;      // letter height, px
uniform vec3 u_pos;      // letter position in the scene, px
uniform mat3 u_rot;      // letter -> scene
uniform vec3 u_tint;
uniform float u_glint;
uniform float u_bevel;
uniform bool u_emblem;   // flat coloured faces with a bright rim instead of metal
uniform vec3 u_face;
uniform vec3 u_rim;
out vec4 fragColor;

const float HALF_DEPTH = 0.125;

float shape(vec3 p) {
  vec2 uv = p.xy / ${GLYPH_SPAN.toFixed(6)} + 0.5;
  float flat2d = textureLod(u_sdf, clamp(uv, 0.002, 0.998), 0.0).r - 0.024;
  float z = abs(p.z);
  float chamfer = (flat2d + z - (HALF_DEPTH - u_bevel)) * 0.70711;
  return max(max(flat2d, z - HALF_DEPTH), chamfer);
}

/** A dark studio with a few softboxes; the letters are mostly what they reflect */
vec3 studio(vec3 d) {
  vec3 col = mix(vec3(0.012, 0.03, 0.042), vec3(0.10, 0.20, 0.25), smoothstep(-0.7, 0.9, d.y));
  float top = smoothstep(0.42, 0.62, d.y) * smoothstep(1.0, 0.8, d.y);
  float left = smoothstep(0.16, 0.05, abs(d.x + 0.62 + d.y * 0.25));
  float right = smoothstep(0.12, 0.03, abs(d.x - 0.74 - d.y * 0.2));
  float low = smoothstep(0.10, 0.02, abs(d.y + 0.52));
  col += vec3(0.95, 1.05, 1.08) * top * 1.15;
  col += vec3(0.72, 0.98, 1.05) * left * 0.95;
  col += vec3(1.05, 1.0, 0.95) * right * 1.1;
  col += u_tint * low * 0.75;
  return col;
}

void main() {
  vec2 px = gl_FragCoord.xy - u_center;
  mat3 inv = transpose(u_rot);
  vec3 ro = inv * (vec3(0.0, 0.0, u_camera) - u_pos) / u_em;
  vec3 world = normalize(vec3(px, -u_camera));
  vec3 rd = inv * world;

  vec3 box = vec3(${(GLYPH_SPAN / 2).toFixed(6)}, ${(GLYPH_SPAN / 2).toFixed(6)}, HALF_DEPTH + 0.004);
  vec3 safe = mix(vec3(1e-5), rd, step(1e-5, abs(rd)));
  vec3 a = (-box - ro) / safe;
  vec3 b = (box - ro) / safe;
  vec3 lo = min(a, b);
  vec3 hi = max(a, b);
  float t = max(max(lo.x, lo.y), max(lo.z, 0.0));
  float end = min(hi.x, min(hi.y, hi.z));
  if (t > end) discard;

  bool hit = false;
  for (int i = 0; i < 72; i++) {
    float d = shape(ro + rd * t);
    if (d < 0.0016) { hit = true; break; }
    t += max(d * 0.85, 0.0012);
    if (t > end) break;
  }
  if (!hit) discard;

  vec3 p = ro + rd * t;
  vec2 e = vec2(0.009, 0.0);
  vec3 n = normalize(vec3(
    shape(p + e.xyy) - shape(p - e.xyy),
    shape(p + e.yxy) - shape(p - e.yxy),
    shape(p + e.yyx) - shape(p - e.yyx)));
  vec3 wn = u_rot * n;
  vec3 mirror = reflect(world, wn);
  float facing = max(0.0, dot(-world, wn));
  float fresnel = pow(1.0 - facing, 4.0);
  float face = smoothstep(0.93, 0.99, abs(n.z));
  float wall = 1.0 - smoothstep(0.05, 0.3, abs(n.z));

  float depth = u_camera - (u_rot * p * u_em + u_pos).z;
  gl_FragDepth = clamp(depth / (u_camera * 3.0), 0.0, 1.0);
  if (u_emblem) {
    float up = max(0.0, dot(wn, normalize(vec3(-0.3, 0.8, 0.5))));
    float shine = smoothstep(0.22, 0.0, abs(p.x * 0.8 + p.y * 0.6 - u_glint));
    vec3 flatFace = u_face * (0.86 + 0.3 * (p.y + 0.35)) + u_rim * shine * 0.1;
    vec3 edge = u_rim * (0.72 + 0.5 * up);
    fragColor = vec4(clamp(mix(mix(edge, u_face * 0.3, wall), flatFace, face), 0.0, 1.0), 1.0);
    return;
  }

  vec3 light = studio(mirror);
  // Faces are smoked glass, bevels bright chrome, side walls darker steel
  float sweep = smoothstep(0.16, 0.0, abs(p.x * 0.8 + p.y * 0.6 - u_glint));
  vec3 glass = vec3(0.014, 0.036, 0.050) + light * (0.20 + 0.5 * fresnel) + vec3(0.03, 0.08, 0.10) * (p.y + 0.35);
  glass += vec3(0.5, 0.75, 0.82) * sweep * 0.55;
  float key = max(0.0, dot(wn, normalize(vec3(-0.35, 0.75, 0.55))));
  float fill = max(0.0, dot(wn, normalize(vec3(0.6, -0.55, 0.5))));
  vec3 chrome = light * 0.8 + vec3(0.80, 0.94, 1.0) * (0.16 + 0.75 * key) + u_tint * 0.42 * fill;
  vec3 steel = light * 0.42 + vec3(0.05, 0.10, 0.125) * (0.35 + key);
  vec3 col = mix(mix(chrome, steel, wall), glass, face);
  col = 1.0 - exp(-col * 1.55);
  fragColor = vec4(col, 1.0);
}`;

export type Mat3 = [number, number, number, number, number, number, number, number, number];

interface Renderer {
  canvas: HTMLCanvasElement;
  gl: WebGL2RenderingContext;
  /** Looks a uniform up in the shader in use */
  uniform: (name: string) => WebGLUniformLocation | null;
  shaders: Map<string, { program: WebGLProgram; uniform: Renderer["uniform"] }>;
  glyphs: Map<string, WebGLTexture>;
  sum: HTMLCanvasElement;
}

let renderer: Renderer | null = null;

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type)!;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) {
    throw new Error(`3D title shader: ${gl.getShaderInfoLog(shader)}`);
  }
  return shader;
}

/** Switches to a fragment shader, compiled the first time it is asked for */
export function useShader(r: Renderer, name: string, frag: string): void {
  const { gl } = r;
  let shader = r.shaders.get(name);
  if (!shader) {
    const program = gl.createProgram()!;
    gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERT));
    gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, frag));
    gl.linkProgram(program);
    const found = new Map<string, WebGLUniformLocation | null>();
    const uniform = (key: string) => {
      if (!found.has(key)) found.set(key, gl.getUniformLocation(program, key));
      return found.get(key)!;
    };
    shader = { program, uniform };
    r.shaders.set(name, shader);
  }
  gl.useProgram(shader.program);
  r.uniform = shader.uniform;
}

export function getRenderer(): Renderer | null {
  if (renderer && !renderer.gl.isContextLost()) return renderer;
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, preserveDrawingBuffer: true, antialias: false });
  if (!gl) return null;
  gl.bindVertexArray(gl.createVertexArray());
  gl.enable(gl.DEPTH_TEST);
  renderer = {
    canvas,
    gl,
    uniform: () => null,
    shaders: new Map(),
    glyphs: new Map(),
    sum: document.createElement("canvas"),
  };
  return renderer;
}

const FAR = 1e20;

/** Squared distance to the nearest zero along one row or column (Felzenszwalb) */
function distanceLine(grid: Float64Array, offset: number, stride: number, n: number, f: Float64Array, v: Uint16Array, z: Float64Array): void {
  v[0] = 0;
  z[0] = -FAR;
  z[1] = FAR;
  f[0] = grid[offset];
  for (let q = 1, k = 0, s = 0; q < n; q++) {
    f[q] = grid[offset + q * stride];
    do {
      const r = v[k];
      s = (f[q] - f[r] + q * q - r * r) / (q - r) / 2;
    } while (s <= z[k] && --k > -1);
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = FAR;
  }
  for (let q = 0, k = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const r = v[k];
    grid[offset + q * stride] = f[r] + (q - r) * (q - r);
  }
}

function distanceField(alpha: Uint8ClampedArray, small: number): Float32Array {
  const n = small * FINE;
  const outside = new Float64Array(n * n);
  const inside = new Float64Array(n * n);
  for (let i = 0; i < n * n; i++) {
    const a = alpha[i * 4 + 3] / 255;
    outside[i] = a >= 1 ? 0 : a <= 0 ? FAR : Math.max(0, 0.5 - a) ** 2;
    inside[i] = a >= 1 ? FAR : a <= 0 ? 0 : Math.max(0, a - 0.5) ** 2;
  }
  const f = new Float64Array(n);
  const v = new Uint16Array(n);
  const z = new Float64Array(n + 1);
  for (const grid of [outside, inside]) {
    for (let x = 0; x < n; x++) distanceLine(grid, x, n, n, f, v, z);
    for (let y = 0; y < n; y++) distanceLine(grid, y * n, 1, n, f, v, z);
  }
  const signed = (x: number, y: number) => {
    const i = Math.min(n - 1, Math.max(0, y)) * n + Math.min(n - 1, Math.max(0, x));
    return Math.sqrt(outside[i]) - Math.sqrt(inside[i]);
  };
  const out = new Float32Array(small * small);
  const reach = FINE + 1;
  for (let y = 0; y < small; y++) {
    for (let x = 0; x < small; x++) {
      let sum = 0;
      let weights = 0;
      for (let dy = -reach; dy <= reach; dy++) {
        for (let dx = -reach; dx <= reach; dx++) {
          const w = (reach + 1 - Math.abs(dx)) * (reach + 1 - Math.abs(dy));
          sum += signed(x * FINE + (FINE >> 1) + dx, y * FINE + (FINE >> 1) + dy) * w;
          weights += w;
        }
      }
      out[y * small + x] = sum / weights / (GLYPH_FONT * FINE);
    }
  }
  return out;
}

export function glyphTexture(r: Renderer, ch: string, font: (px: number) => string): WebGLTexture {
  const key = `${font(GLYPH_FONT)}|${ch}`;
  const known = r.glyphs.get(key);
  if (known) return known;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = GLYPH * FINE;
  const g = canvas.getContext("2d", { willReadFrequently: true })!;
  g.font = font(GLYPH_FONT * FINE);
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(ch, (GLYPH * FINE) / 2, (GLYPH * FINE) / 2);
  const field = distanceField(g.getImageData(0, 0, GLYPH * FINE, GLYPH * FINE).data, GLYPH);
  const { gl } = r;
  const texture = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, GLYPH, GLYPH, 0, gl.RED, gl.FLOAT, field);
  for (const [name, value] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) {
    gl.texParameteri(gl.TEXTURE_2D, name, value);
  }
  if (r.glyphs.size > 200) {
    for (const old of r.glyphs.values()) gl.deleteTexture(old);
    r.glyphs.clear();
  }
  r.glyphs.set(key, texture);
  return texture;
}

export const multiply = (a: Mat3, b: Mat3): Mat3 => {
  const out = [] as number[];
  for (let row = 0; row < 3; row++) for (let col = 0; col < 3; col++) out.push(a[row * 3] * b[col] + a[row * 3 + 1] * b[col + 3] + a[row * 3 + 2] * b[col + 6]);
  return out as Mat3;
};
/** Row-major pitch, yaw, roll in degrees */
function turn(pitch: number, yaw: number, roll: number): Mat3 {
  const [p, y, r] = [pitch, yaw, roll].map((d) => (d * Math.PI) / 180);
  const X: Mat3 = [1, 0, 0, 0, Math.cos(p), -Math.sin(p), 0, Math.sin(p), Math.cos(p)];
  const Y: Mat3 = [Math.cos(y), 0, Math.sin(y), 0, 1, 0, -Math.sin(y), 0, Math.cos(y)];
  const Z: Mat3 = [Math.cos(r), -Math.sin(r), 0, Math.sin(r), Math.cos(r), 0, 0, 0, 1];
  return multiply(Z, multiply(X, Y));
}

const hash = (n: number) => {
  const x = Math.sin(n * 91.7 + 4.3) * 43758.5453;
  return x - Math.floor(x);
};
const clamp01 = (t: number) => Math.max(0, Math.min(1, t));
const TINTS: Record<string, [number, number, number]> = {
  w: [0.24, 0.86, 0.95], g: [0.1, 0.95, 0.6], t: [0.24, 0.95, 0.86], p: [0.95, 0.4, 1], b: [0.2, 0.42, 1], s: [0.45, 0.75, 1], r: [1, 0.2, 0.12],
};

export interface Title3D {
  line: PopLine;
  font: (px: number) => string;
  /** Letter height in px of the output, and the title's centre */
  size: number;
  x: number;
  y: number;
  /** Seconds since the line started, seconds left, and its whole life */
  age: number;
  left: number;
  life: number;
}

/** How the title and each letter are turned `age` seconds in */
function pose(t: Title3D, age: number, left: number, i: number, count: number) {
  const swing = t.line.swing ?? 1;
  const l = clamp01(age / 0.4);
  const landed = l < 0.5 ? 8 * l ** 4 : 1 - (2 - 2 * l) ** 4 / 2;
  const u = clamp01(age / Math.max(0.01, t.life));
  const group = turn(-70 * swing * (1 - landed) + 8 * swing, (26 * (1 - landed) - 13 + 22 * u) * swing, -(t.line.tilt ?? 0) + 15 * swing * (1 - landed));
  const zoom = (1 + 0.95 * swing * (1 - landed)) * (1 + ((t.line.grow ?? 1.05) - 1) * u);
  // Letters settle one after another, then keep turning a little, each its own way
  const own = clamp01((age - i * (t.line.stagger ?? 0.03)) / 0.46);
  const settle = (1 - own) ** 3;
  const side = hash(i + count) > 0.5 ? 1 : -1;
  const leave = clamp01(1 - (left - hash(i * 5 + 2) * 0.06) / 0.17) ** 2;
  // One letter does a full turn late in the title's life
  const whirl = count > 1 && i === Math.floor(count * 0.3) ? clamp01((u - 0.5) / 0.38) : 0;
  const yaw = side * (48 * settle + 85 * leave) * swing + Math.sin(age * (3.4 + hash(i)) + i * 1.9) * 21 * swing * own + 360 * whirl * whirl * (3 - 2 * whirl) * swing;
  const pitch = (hash(i + 9) - 0.5) * 30 * settle * swing + Math.sin(age * 2.3 + i * 2.6) * 6 * swing;
  const roll = (hash(i * 3 + 1) - 0.5) * 11 * (t.line.wobble ?? 0.5);
  return { group, zoom, letter: turn(pitch, yaw, roll), show: clamp01(own * 9) * (1 - leave), lift: (hash(i * 7 + 3) - 0.5) * 0.12 * (t.line.wobble ?? 0.5) };
}

/** Gold letters fall in one by one, stand on a shallow arc and drift with the camera */
function emblemPose(t: Title3D, age: number, i: number, count: number) {
  const swing = t.line.swing ?? 1;
  const landed = 1 - (1 - clamp01(age / 0.5)) ** 3;
  const u = clamp01(age / Math.max(0.01, t.life));
  const own = clamp01((age + 0.06 - (i % 3) * (t.line.stagger ?? 0.02)) / 0.52);
  const settle = (1 - own) ** 3;
  const from = i % 4 === 2 ? -1.3 : 1.5 + hash(i + 2) * 0.9;
  const place = count > 1 ? i / (count - 1) - 0.5 : 0;
  const group = turn((-5 + 4 * u) * swing, (9 - 16 * u) * swing, -(t.line.tilt ?? 0));
  const roll = -place * 17 + (hash(i * 3 + 1) - 0.5) * 9 * (t.line.wobble ?? 0.5);
  const letter = turn((hash(i + 9) - 0.5) * 60 * settle, Math.sin(age * 1.7 + i * 2.1) * 9 * swing + (hash(i) - 0.5) * 70 * settle, roll + (hash(i + 4) - 0.5) * 40 * settle);
  return {
    group, letter, show: 1,
    zoom: (1 + 0.35 * (1 - landed)) * (1 + ((t.line.grow ?? 1.06) - 1) * u),
    lift: from * settle - place * place * 0.55 + (hash(i * 7 + 3) - 0.5) * 0.1 * (t.line.wobble ?? 0.5),
    side: (hash(i * 11 + 5) - 0.5) * 1.6 * settle,
  };
}

/** Light wanders off every letter but one, which ends up fully lit */
function emblemLight(age: number, life: number, i: number, count: number): number {
  const start = [0.96, 0.72, 0.9, 0.62, 0.3][i % 5];
  const u = clamp01(age / Math.max(0.01, life));
  const ease = (x: number) => x * x * (3 - 2 * x);
  if (i === Math.floor(count * 0.3)) return start + (1 - start) * ease(clamp01(u * 1.5));
  return start + (0.1 + 0.32 * hash(i * 2 + count) - start) * ease(clamp01((u - 0.16) / 0.55));
}
const RAMP: Array<[number, number, number, number]> = [[0, 0.05, 0.01, 0.01], [0.25, 0.32, 0.04, 0.03], [0.5, 0.6, 0.38, 0.22], [0.75, 0.93, 0.76, 0.57], [1, 1, 0.93, 0.93]];
function ramp(level: number): [number, number, number] {
  const k = Math.min(RAMP.length - 2, Math.floor(clamp01(level) * (RAMP.length - 1)));
  const f = clamp01((clamp01(level) - RAMP[k][0]) / (RAMP[k + 1][0] - RAMP[k][0]));
  return [1, 2, 3].map((c) => RAMP[k][c] + (RAMP[k + 1][c] - RAMP[k][c]) * f) as [number, number, number];
}

export function drawTitle3D(ctx: CanvasRenderingContext2D, t: Title3D): void {
  const r = getRenderer();
  if (!r) return;
  const { gl, canvas, sum } = r;
  const chars = [...t.line.text];
  const emblem = t.line.look === "emblem3d";
  ctx.save();
  ctx.font = t.font(t.size);
  const widths = chars.map((ch) => ctx.measureText(ch).width * 1.06);
  ctx.restore();
  const total = widths.reduce((a, b) => a + b, 0);

  // Drawn at up to twice the size for clean edges
  const spanW = Math.min(ctx.canvas.width * 1.6, total * 2.1 + t.size * 2);
  const spanH = Math.min(ctx.canvas.height * 1.8, t.size * 4.2);
  const ss = Math.min(2, 3200 / spanW, 2000 / spanH);
  const w = Math.ceil(spanW * ss);
  const h = Math.ceil(spanH * ss);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = sum.width = w;
    canvas.height = sum.height = h;
  }
  const g = sum.getContext("2d")!;
  g.clearRect(0, 0, w, h);
  useShader(r, "solid", FRAG);
  gl.viewport(0, 0, w, h);
  gl.activeTexture(gl.TEXTURE0);
  gl.uniform1i(r.uniform("u_sdf"), 0);
  gl.uniform2f(r.uniform("u_center"), w / 2, h / 2);
  const camera = Math.max(t.size * 5, total * 1.7) * ss;
  gl.uniform1f(r.uniform("u_camera"), camera);
  gl.uniform1f(r.uniform("u_em"), t.size * ss);
  gl.uniform1f(r.uniform("u_bevel"), emblem ? 0.026 : 0.052);
  gl.uniform1i(r.uniform("u_emblem"), emblem ? 1 : 0);

  // Motion blur: average a few moments inside the frame while the letters move fast
  const moving = t.age < 0.42 || t.left < 0.2;
  const steps = moving ? 14 : 1;
  for (let k = 0; k < steps; k++) {
    const shift = (k / steps) * 0.018;
    const age = Math.max(0, t.age - shift);
    gl.clearColor(0, 0, 0, 0);
    gl.clearDepth(1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    let x = -total / 2;
    chars.forEach((ch, i) => {
      const center = x + widths[i] / 2;
      x += widths[i];
      if (ch === " ") return;
      const at = emblem ? emblemPose(t, age, i, chars.length) : { ...pose(t, age, t.left + shift, i, chars.length), side: 0 };
      if (at.show <= 0) return;
      const m = multiply(at.group, at.letter);
      const flat = [(center + at.side * t.size) * ss * at.zoom, at.lift * t.size * ss, 0];
      const pos = [0, 1, 2].map((row) => at.group[row * 3] * flat[0] + at.group[row * 3 + 1] * flat[1] + at.group[row * 3 + 2] * flat[2]);
      // Letters grow in and shrink out, since a solid cannot be see-through
      const em = t.size * ss * at.zoom * (0.45 + 0.55 * at.show);
      const near = camera / Math.max(camera * 0.2, camera - pos[2] - em);
      const reach = em * 0.95 * near;
      const [px, py] = [w / 2 + pos[0] * (camera / (camera - pos[2])), h / 2 + pos[1] * (camera / (camera - pos[2]))];
      gl.bindTexture(gl.TEXTURE_2D, glyphTexture(r, ch, t.font));
      gl.uniform4f(r.uniform("u_rect"), (px - reach) / w, (py - reach) / h, (px + reach) / w, (py + reach) / h);
      gl.uniform1f(r.uniform("u_em"), em);
      gl.uniform3f(r.uniform("u_pos"), pos[0], pos[1], pos[2]);
      gl.uniformMatrix3fv(r.uniform("u_rot"), true, m);
      gl.uniform3fv(r.uniform("u_tint"), TINTS[t.line.colors?.[i] ?? "w"] ?? TINTS.w);
      if (emblem) {
        const level = emblemLight(age, t.life, i, chars.length);
        gl.uniform3fv(r.uniform("u_face"), ramp(level));
        gl.uniform3fv(r.uniform("u_rim"), ramp(0.42 + level * 0.6).map((c, k) => c * [1.12, 1, 0.86][k]));
      }
      gl.uniform1f(r.uniform("u_glint"), ((age * 1.5 - i * 0.12) % 1.6) * 1.6 - 0.9);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    });
    g.globalCompositeOperation = "lighter";
    g.globalAlpha = 1 / steps;
    g.drawImage(canvas, 0, 0);
  }

  ctx.save();
  ctx.imageSmoothingQuality = "high";
  ctx.shadowColor = emblem ? "rgba(255, 128, 48, 0.7)" : "rgba(90, 225, 245, 0.55)";
  if (emblem) {
    // Lands out of focus, and rushes past the camera at the end
    const leave = clamp01(1 - t.left / 0.1) ** 2;
    const soft = (1 - clamp01(t.age / 0.24)) ** 2 * 0.16 + leave * 0.12;
    if (soft > 0.004) ctx.filter = `blur(${(soft * t.size).toFixed(1)}px)`;
    ctx.translate(t.x, t.y);
    ctx.scale(1 + 1.9 * leave, 1 + 1.9 * leave);
    ctx.translate(-t.x, -t.y);
    ctx.globalAlpha *= 1 - leave ** 2;
  }
  ctx.shadowBlur = t.size * 0.14;
  ctx.drawImage(sum, t.x - spanW / 2, t.y - spanH / 2, spanW, spanH);
  ctx.restore();
}
