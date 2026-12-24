import { spline } from "./spline";
import { getRenderer, GLYPH_FONT, GLYPH_SPAN, glyphTexture, multiply, useShader, type Mat3 } from "./text3d";
import type { PopLine, WallPlace } from "./types";

/**
 * Solid letters standing on a wall in the shot. A letter is given by the four corners of its
 * front on the picture and by where its back edge lies, so it fits any perspective, even a
 * curved wall where every letter faces another way.
 */

const FRAG = `#version 300 es
precision highp float;
uniform sampler2D u_sdf;
uniform float u_height;  // of the canvas, px
uniform mat3 u_flat;     // px -> place on the front, letter heights from the glyph's centre
uniform vec2 u_depth;    // from the front edge to the back edge, px
uniform float u_em;      // px per letter height
uniform vec3 u_face;
uniform vec3 u_dark;     // sides that face away from the light
uniform vec3 u_lit;      // sides that face down, where the floor lights them
uniform vec3 u_edge;
out vec4 fragColor;

const int STEPS = 32;

float shape(vec2 e) {
  return textureLod(u_sdf, clamp(e / ${GLYPH_SPAN.toFixed(6)} + 0.5, 0.002, 0.998), 0.0).r;
}
vec2 place(vec2 px) {
  vec3 p = u_flat * vec3(px, 1.0);
  return p.xy / p.z;
}
vec2 outward(vec2 e) {
  vec2 s = vec2(0.012, 0.0);
  return normalize(vec2(shape(e + s.xy) - shape(e - s.xy), shape(e + s.yx) - shape(e - s.yx)) + 1e-6);
}

void main() {
  vec2 px = vec2(gl_FragCoord.x, u_height - gl_FragCoord.y);
  vec2 at = place(px);
  float front = shape(at) * u_em;
  // The body is the front swept to its back edge; the first outline met gives the side seen here
  float body = front;
  float deep = 0.0;
  vec2 side = at;
  for (int i = 1; i <= STEPS && body > 0.0; i++) {
    float k = float(i) / float(STEPS);
    vec2 e = place(px - u_depth * k);
    float d = shape(e) * u_em;
    if (d < body) { body = d; side = e; deep = k; }
  }
  vec2 n = outward(side);
  float below = smoothstep(-0.15, 0.85, n.x * 0.2 - n.y * 0.95);
  vec3 wall = mix(u_dark, u_lit * (0.85 + 0.6 * dot(u_face, vec3(0.3, 0.6, 0.1))), below) * (1.0 - 0.3 * deep);

  // Level edges catch the light, upright ones hardly
  vec2 m = outward(at);
  float band = smoothstep(-0.014, -0.004, front / u_em);
  float shine = clamp(m.y * m.y * 0.85 + max(m.x, 0.0) * 0.3, 0.0, 1.0);
  vec3 face = mix(u_face * (1.0 + 0.2 * at.y + 0.08 * at.x), u_edge, band * shine);

  float covered = clamp(0.5 - front / 1.2, 0.0, 1.0);
  float solid = max(covered, clamp(0.5 - body / 1.2, 0.0, 1.0));
  float seam = 0.55 * exp(-max(body, 0.0) / (u_em * 0.035));
  fragColor = vec4(clamp(mix(wall, face, covered), 0.0, 1.0) * solid, solid + seam * (1.0 - solid));
}`;

/** The unit square, top left to bottom right, onto four corners [x, y] * 4: top left, top right, bottom right, bottom left */
export function squareToQuad([x0, y0, x1, y1, x2, y2, x3, y3]: number[]): Mat3 {
  const [sx, sy] = [x0 - x1 + x2 - x3, y0 - y1 + y2 - y3];
  const [ax, ay, bx, by] = [x1 - x2, y1 - y2, x3 - x2, y3 - y2];
  const det = ax * by - bx * ay || 1e-9;
  const g = (sx * by - bx * sy) / det;
  const k = (ax * sy - sx * ay) / det;
  return [x1 - x0 + g * x1, x3 - x0 + k * x3, x0, y1 - y0 + g * y1, y3 - y0 + k * y3, y0, g, k, 1];
}

/** Inverse up to a factor, which a perspective map does not notice */
function inverse([a, b, c, d, e, f, g, h, i]: Mat3): Mat3 {
  return [e * i - f * h, c * h - b * i, b * f - c * e, f * g - d * i, a * i - c * g, c * d - a * f, d * h - e * g, b * g - a * h, a * e - b * d];
}

export function mapPoint(m: Mat3, x: number, y: number): [number, number] {
  const z = m[6] * x + m[7] * y + m[8];
  return [(m[0] * x + m[1] * y + m[2]) / z, (m[3] * x + m[4] * y + m[5]) / z];
}

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
const FACE = [{ at: 0, color: "#8ecee1" }];
const SIDES: [string, string, string] = ["#0d2c38", "#2a6a8e", "#e1f0f5"];
/** Half the time the shutter is open, for letters that move across the picture */
const HALF_SHUTTER = 1 / 120;

interface Letter {
  ch: string;
  place: WallPlace;
  /** Glyph plane, letter heights from its centre and y up -> the unit square of its place */
  box: Mat3;
}

/** Every letter with the place it stands in: its own, or its share of the word's */
function lettersOf(ctx: CanvasRenderingContext2D, line: PopLine, font: (px: number) => string): Letter[] {
  const chars = [...line.text];
  ctx.save();
  ctx.font = font(GLYPH_FONT);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const ink = chars.map((ch) => ctx.measureText(ch));
  ctx.restore();
  const seen = chars.flatMap((ch, i) => (ch === " " ? [] : [i]));
  if (!seen.length) return [];
  const box = (left: number, right: number, top: number, bottom: number, center: number): Mat3 => {
    const [w, h] = [Math.max(1, right - left) / GLYPH_FONT, Math.max(1, top - bottom) / GLYPH_FONT];
    return [1 / w, 0, (center - left) / GLYPH_FONT / w, 0, -1 / h, top / GLYPH_FONT / h, 0, 0, 1];
  };
  const places = line.places ?? [];
  if (places.length > 1 || (places.length && seen.length === 1)) {
    return seen.flatMap((i, n) => {
      const m = ink[i];
      return places[n] ? [{ ch: chars[i], place: places[n], box: box(-m.actualBoundingBoxLeft, m.actualBoundingBoxRight, m.actualBoundingBoxAscent, -m.actualBoundingBoxDescent, 0) }] : [];
    });
  }
  let x = 0;
  const centers = ink.map((m) => (x += m.width * 1.06) - (m.width * 1.06) / 2);
  const [first, last] = [seen[0], seen[seen.length - 1]];
  const left = centers[first] - ink[first].actualBoundingBoxLeft;
  const right = centers[last] + ink[last].actualBoundingBoxRight;
  const top = Math.max(...seen.map((i) => ink[i].actualBoundingBoxAscent));
  const bottom = Math.min(...seen.map((i) => -ink[i].actualBoundingBoxDescent));
  const high = (line.size / 7.2) * ((top - bottom) / GLYPH_FONT);
  const wide = high * ((right - left) / (top - bottom)) * (ctx.canvas.height / ctx.canvas.width);
  const flat = [0, line.x - wide / 2, line.y - high / 2, line.x + wide / 2, line.y - high / 2, line.x + wide / 2, line.y + high / 2, line.x - wide / 2, line.y + high / 2];
  const place = places[0] ?? { corners: [flat] };
  return seen.map((i) => ({ ch: chars[i], place, box: box(left, right, top, bottom, centers[i]) }));
}

export function drawWallText(ctx: CanvasRenderingContext2D, line: PopLine, font: (px: number) => string, age: number): void {
  const r = getRenderer();
  if (!r) return;
  const { gl, canvas, sum } = r;
  const { width: w, height: h } = ctx.canvas;
  const letters = lettersOf(ctx, line, font);
  const corners = (p: WallPlace, at: number) => spline(p.corners, at).map((v, i) => (v / 100) * (i % 2 ? h : w));
  const moved = Math.max(0, ...letters.map(({ place }) => {
    const [a, b] = [corners(place, age - HALF_SHUTTER), corners(place, age + HALF_SHUTTER)];
    return Math.max(...a.map((v, i) => Math.abs(v - b[i])));
  }));
  const steps = Math.min(16, Math.max(1, Math.ceil(moved / 1.5)));

  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = sum.width = w;
    canvas.height = sum.height = h;
  }
  const g = sum.getContext("2d")!;
  g.clearRect(0, 0, w, h);
  useShader(r, "wall", FRAG);
  gl.disable(gl.DEPTH_TEST);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.viewport(0, 0, w, h);
  gl.activeTexture(gl.TEXTURE0);
  gl.uniform1i(r.uniform("u_sdf"), 0);
  gl.uniform1f(r.uniform("u_height"), h);
  const [dark, lit, edge] = (line.sides ?? SIDES).map(rgb);
  gl.uniform3fv(r.uniform("u_dark"), dark);
  gl.uniform3fv(r.uniform("u_lit"), lit);
  gl.uniform3fv(r.uniform("u_edge"), edge);
  for (let k = 0; k < steps; k++) {
    const at = steps > 1 ? age + ((k + 0.5) / steps - 0.5) * 2 * HALF_SHUTTER : age;
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    for (const { ch, place, box } of letters) {
      const toScreen = multiply(squareToQuad(corners(place, at)), box);
      const [cx, cy] = mapPoint(toScreen, 0, 0);
      const [ax, ay] = mapPoint(toScreen, 0.1, 0);
      const [bx, by] = mapPoint(toScreen, 0, 0.1);
      const em = Math.sqrt(Math.abs((ax - cx) * (by - cy) - (ay - cy) * (bx - cx))) * 10;
      const depth = [((place.depth?.[0] ?? 0) / 100) * w, ((place.depth?.[1] ?? 0) / 100) * h];
      // Around the front and the back, with room for the seam on the wall
      const reach = GLYPH_SPAN / 2;
      const area = [[-reach, -reach], [reach, -reach], [reach, reach], [-reach, reach]].map(([x, y]) => mapPoint(toScreen, x, y));
      const xs = area.flatMap(([x]) => [x, x + depth[0]]);
      const ys = area.flatMap(([, y]) => [y, y + depth[1]]);
      gl.bindTexture(gl.TEXTURE_2D, glyphTexture(r, ch, font));
      gl.uniform4f(r.uniform("u_rect"), Math.min(...xs) / w, 1 - Math.max(...ys) / h, Math.max(...xs) / w, 1 - Math.min(...ys) / h);
      gl.uniformMatrix3fv(r.uniform("u_flat"), true, inverse(toScreen));
      gl.uniform2f(r.uniform("u_depth"), depth[0], depth[1]);
      gl.uniform1f(r.uniform("u_em"), em);
      gl.uniform3fv(r.uniform("u_face"), spline((place.face?.length ? place.face : FACE).map((key) => [key.at, ...rgb(key.color)]), at));
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    g.globalCompositeOperation = "lighter";
    g.globalAlpha = 1 / steps;
    g.drawImage(canvas, 0, 0);
  }
  gl.disable(gl.BLEND);
  gl.enable(gl.DEPTH_TEST);

  ctx.save();
  if (line.soft) ctx.filter = `blur(${((line.soft * h) / 720).toFixed(2)}px)`;
  ctx.drawImage(sum, 0, 0);
  ctx.restore();
}
