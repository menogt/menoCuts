/**
 * Clean-room WebGL2 (#version 300 es) shader suite.
 *
 * Every transition mode and every effect is assembled into its own small program, so a
 * driver only ever compiles what the timeline actually uses (one program holding every
 * mode took over half a minute to link under ANGLE/D3D11).
 *
 * Source textures sampled by transitions use MIRRORED_REPEAT wrapping (Motion Tile edges)
 * and the motion rig arrives as a ready-made 2x2 matrix + offset. All fetches are textureLod:
 * implicit-derivative fetches force D3D to unroll every blur loop at link time.
 */

export const FULLSCREEN_VERT = `#version 300 es
precision highp float;
out vec2 v_uv;
void main() {
  vec2 pos = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  v_uv = pos;
  gl_Position = vec4(pos * 2.0 - 1.0, 0.0, 1.0);
}
`;

/**
 * One clip with its motion rig and derivative-driven motion blur. Used for normal playback, and
 * for V2 clips on their own layer, whose colours arrive multiplied by their alpha.
 */
export const PLAIN_FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_tex;   // MIRRORED_REPEAT
uniform mat2 u_m;          // motion rig: matrix
uniform vec2 u_b;          // motion rig: offset
uniform vec2 u_anchor;     // focal anchor 0..1
uniform vec4 u_motionVel;  // vx, vy, vScale, vRot
uniform bool u_shutter;    // keyframed camera: blur between u_m/u_b (open) and u_m2/u_b2 (close)
uniform mat2 u_m2;
uniform vec2 u_b2;
uniform vec2 u_bend;       // lens bend at open and close
uniform vec3 u_warp;       // at open: stretch, arc, arc on its side
uniform vec3 u_warp2;      // the same at close
uniform vec2 u_frame;      // px
uniform float u_defocus;   // lens radius, px
uniform bool u_open;       // see-through outside the picture instead of mirrored
uniform vec2 u_luma;       // only what is brighter than this shows, 0 = everything, and how wide the edge is
uniform int u_copies;      // the picture is drawn this often, nearest first
uniform vec2 u_nest;       // point all copies share
uniform vec3 u_copy[12];   // size against the clip's own pose, cosine and sine of the turn

// After Effects Motion Tile Mirror Edges (triangle wave wrap)
vec2 mirrorUV(vec2 uv) {
  vec2 m = mod(uv, 2.0);
  return mix(m, 2.0 - m, step(1.0, m));
}

// How much of a colour the light key lets through
float shown(vec4 c) {
  if (u_luma.x <= 0.0) return 1.0;
  return clamp((dot(c.rgb, vec3(0.2126, 0.7152, 0.0722)) / max(c.a, 1e-4) - u_luma.x * (1.05 + u_luma.y)) / u_luma.y + 1.0, 0.0, 1.0);
}

vec4 pick(vec2 uv, float lod, vec2 px) {
  if (!u_open) {
    vec4 c = textureLod(u_tex, mirrorUV(uv), lod);
    return c * shown(c);
  }
  vec2 wide = vec2(u_frame.x / u_frame.y, 1.0);
  vec4 sum = vec4(0.0);
  // From the front: the nearest copy hides the ones behind it
  for (int i = 0; i < u_copies; i++) {
    vec3 copy = u_copy[i];
    vec2 at = u_nest + (mat2(copy.y, -copy.z, copy.z, copy.y) * ((uv - u_nest) * wide)) / wide / copy.x;
    vec2 size = px / copy.x;
    vec2 cover = clamp((0.5 - abs(at - 0.5)) / size + 0.5, 0.0, 1.0);
    if (cover.x * cover.y > 0.0) {
      vec4 c = textureLod(u_tex, clamp(at, 0.0, 1.0), u_copies > 1 ? max(lod, log2(max(1.0, size.y * u_frame.y))) : lod);
      c *= shown(c);
      sum += c * cover.x * cover.y * (1.0 - sum.a);
      if (sum.a > 0.996) break;
    }
  }
  return sum;
}

// Where the camera looks through a lens that bends, squashes and arcs the picture. c = place from the middle of the frame
vec2 lens(vec2 c, float bend, vec3 warp) {
  float wide = u_frame.x / u_frame.y;
  vec2 h = c * vec2(wide, 1.0);
  vec2 q = c * (1.0 + bend * dot(h, h)) * vec2(1.0 + warp.x, 1.0 / (1.0 + warp.x));
  return 0.5 + q + vec2(warp.z * h.y * h.y / wide, warp.y * h.x * h.x);
}

void main() {
  vec2 uv = vec2(v_uv.x, 1.0 - v_uv.y);
  if (u_shutter) {
    vec2 a = u_m * lens(uv - 0.5, u_bend.x, u_warp) + u_b;
    vec2 b = u_m2 * lens(uv - 0.5, u_bend.y, u_warp2) + u_b2;
    vec2 px = max(fwidth(a), 1e-6);
    float way = length((b - a) * u_frame);
    int taps = int(clamp(ceil(way / 1.25), 1.0, 64.0));
    float jitter = taps > 1 ? fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) : 0.5;
    vec4 sum = vec4(0.0);
    if (u_defocus > 0.6) {
      // Points of a lens disc spread along the move
      taps = max(taps, 72);
      jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
      // Every sample stands for a little more than its share of the blurred area, so no dots show
      float lod = max(0.0, 0.75 + 0.5 * log2((3.14159 * u_defocus + 2.0 * way) * u_defocus / float(taps)));
      for (int i = 0; i < taps; i++) {
        float f = (float(i) + jitter) / float(taps);
        // Two steps that never line up, so the points fill the disc instead of one spiral arm
        float turn = 6.28318 * fract(0.5 + float(i) * 0.7548777);
        vec2 disc = vec2(cos(turn), sin(turn)) * sqrt(fract(0.5 + float(i) * 0.5698403)) * u_defocus / u_frame;
        sum += pick(mix(a, b, f) + disc, lod, px);
      }
    } else {
      float lod = max(0.0, log2(way / float(taps)));
      for (int i = 0; i < taps; i++) sum += pick(mix(a, b, (float(i) + jitter) / float(taps)), lod, px);
    }
    fragColor = sum / float(taps);
    return;
  }
  vec2 ruv = mirrorUV(u_m * uv + u_b);
  vec2 d = uv - u_anchor;
  // Derivative-driven directional / zoom motion blur (Mello / Gio AMV)
  vec2 vel = vec2(
    u_motionVel.x + d.x * u_motionVel.z * 0.52 - d.y * u_motionVel.w * 0.35,
    u_motionVel.y + d.y * u_motionVel.z * 0.52 + d.x * u_motionVel.w * 0.35
  ) * 0.022;
  float vLen = length(vel);
  if (vLen < 0.0012) {
    fragColor = textureLod(u_tex, ruv, 0.0);
    return;
  }
  vel *= min(0.055, vLen) / vLen;
  vec4 acc = vec4(0.0);
  for (int i = 0; i < 14; i++) {
    float t = (float(i) / 13.0) - 0.5;
    acc += textureLod(u_tex, ruv + vel * t, 0.0);
  }
  fragColor = acc / 14.0;
}
`;

const TRANSITION_HEADER = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_fromTex;
uniform sampler2D u_toTex;
uniform float u_progress; // 0..1
uniform float u_time;
uniform mat2 u_fromM;        // outgoing motion rig
uniform vec2 u_fromB;
uniform mat2 u_toM;          // incoming motion rig
uniform vec2 u_toB;
uniform vec2 u_anchor;       // incoming focal anchor 0..1
uniform float u_aspect;      // canvas width / height

// TransitionParams (mask transitions)
uniform vec2 u_center;
uniform float u_angle;       // radians, 0 = left to right, y down
uniform float u_feather;     // 0..1
uniform float u_prism;       // 0..1
uniform vec2 u_path[64];     // flattened closed path, height units around its centroid
uniform int u_pathCount;
uniform vec2 u_pathCenter;   // height units
uniform float u_pathScale;   // scale at which the path covers the frame

const int TAPS = 22;
`;

/** Helpers in dependency order; a program only includes the ones its mode calls */
const TRANSITION_HELPERS: [string, string][] = [
  ["hash11", `float hash11(float p) {
  p = fract(p * 0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}`],
  ["mirrorUV", `// After Effects Motion Tile Mirror Edges (triangle wave wrap)
vec2 mirrorUV(vec2 uv) {
  vec2 m = mod(uv, 2.0);
  return mix(m, 2.0 - m, step(1.0, m));
}`],
  ["sampleFrom", `vec4 sampleFrom(vec2 uv) {
  return textureLod(u_fromTex, u_fromM * uv + u_fromB, 0.0);
}`],
  ["sampleTo", `vec4 sampleTo(vec2 uv) {
  return textureLod(u_toTex, u_toM * uv + u_toB, 0.0);
}`],
  ["dirFrom", `vec3 dirFrom(vec2 uv, vec2 span) {
  vec3 acc = vec3(0.0);
  for (int i = 0; i < TAPS; i++) acc += sampleFrom(uv + span * (float(i) / float(TAPS - 1) - 0.5)).rgb;
  return acc / float(TAPS);
}`],
  ["dirTo", `vec3 dirTo(vec2 uv, vec2 span) {
  vec3 acc = vec3(0.0);
  for (int i = 0; i < TAPS; i++) acc += sampleTo(uv + span * (float(i) / float(TAPS - 1) - 0.5)).rgb;
  return acc / float(TAPS);
}`],
  ["radialFrom", `vec3 radialFrom(vec2 uv, vec2 c, float amt) {
  vec3 acc = vec3(0.0);
  for (int i = 0; i < TAPS; i++) acc += sampleFrom(c + (uv - c) * (1.0 + amt * (float(i) / float(TAPS - 1) - 0.5))).rgb;
  return acc / float(TAPS);
}`],
  ["radialTo", `vec3 radialTo(vec2 uv, vec2 c, float amt) {
  vec3 acc = vec3(0.0);
  for (int i = 0; i < TAPS; i++) acc += sampleTo(c + (uv - c) * (1.0 + amt * (float(i) / float(TAPS - 1) - 0.5))).rgb;
  return acc / float(TAPS);
}`],
  ["matteAt", `// d < 0 is inside the revealed region
float matteAt(float d, float f) {
  return 1.0 - smoothstep(-f, f, d);
}`],
  ["prismMatte", `// Feathered matte with per-channel offset (chromatic prism) and a spectral rim on the edge
vec3 prismMatte(vec3 a, vec3 b, float d, float f, float off, float env) {
  vec3 col = mix(a, b, vec3(matteAt(d - off, f), matteAt(d, f), matteAt(d + off, f)));
  float w = max(f * 0.28 + 0.002, off * 1.1);
  vec3 rim = exp(-pow(vec3(d - off * 0.8, d, d + off * 0.8) / w, vec3(2.0)));
  // Mostly neutral light with a hint of dispersion; full saturation reads as a rainbow ring
  rim = mix(vec3(dot(rim, vec3(0.3333))), rim, 0.45);
  return 1.0 - (1.0 - col) * (1.0 - rim * u_prism * env * 0.72);
}`],
  ["sdPath", `float sdPath(vec2 p) {
  float d = 1e9;
  float s = 1.0;
  int n = u_pathCount;
  for (int i = 0, j = n - 1; i < n; j = i, i++) {
    vec2 e = u_path[j] - u_path[i];
    vec2 w = p - u_path[i];
    vec2 b = w - e * clamp(dot(w, e) / max(dot(e, e), 1e-8), 0.0, 1.0);
    d = min(d, dot(b, b));
    bvec3 c = bvec3(p.y >= u_path[i].y, p.y < u_path[j].y, e.x * w.y > e.y * w.x);
    if (all(c) || all(not(c))) s = -s;
  }
  return s * sqrt(d);
}`],
];

/** Keyed by the u_mode codes of the compositor's TRANSITION_CODE table */
const TRANSITION_MODES: Record<number, string> = {
  // silk-leak: a soft sheet of light swells over the cut from one side of the frame
  37: `
    float p = u_progress;
    float env = sin(3.14159 * p);
    float r = 0.042 * pow(env, 1.5);
    float turn = hash11(dot(gl_FragCoord.xy, vec2(0.754, 0.569))) * 6.2832;
    vec2 cA = (uv - 0.5) / (1.0 + 0.3 * p * p);
    vec2 cB = (uv - 0.5) / (1.0 + 0.3 * (1.0 - p) * (1.0 - p));
    float useTo = smoothstep(0.42, 0.58, p);
    vec3 acc = vec3(0.0);
    for (int i = 0; i < 44; i++) {
      float a = float(i) * 2.39996 + turn;
      vec2 o = vec2(cos(a) / u_aspect, sin(a)) * r * sqrt((float(i) + 0.5) / 44.0);
      if (useTo < 1.0) acc += sampleFrom(mirrorUV(cA + 0.5 + o)).rgb * (1.0 - useTo);
      if (useTo > 0.0) acc += sampleTo(mirrorUV(cB + 0.5 + o)).rgb * useTo;
    }
    vec3 col = acc / 44.0;
    // The light swells in from one edge and drains back out of it; u_angle picks the edge
    float side = cos(u_angle) >= 0.0 ? uv.x : 1.0 - uv.x;
    float x = side + (uv.y - 0.5) * 0.12 + 0.03 * sin(uv.y * 4.0 + p * 5.0) - mix(-0.34, 0.2, env);
    float sheet = 1.0 - smoothstep(0.1, 0.34, abs(x));
    sheet *= 0.86 + 0.14 * sin(uv.x * 19.0 + uv.y * 2.0);
    float halo = exp(-pow(x / 0.34, 2.0));
    float on = smoothstep(0.0, 0.22, env);
    col += halo * on * mix(vec3(0.08, 0.34, 0.31), vec3(0.03, 0.09, 0.75), u_prism);
    col = mix(col, vec3(0.95, 0.985, 0.985), sheet * on * 0.93);
    fragColor = vec4(col, 1.0);
`,
  // light-streaks: uneven comet lines tear the frame open; u_prism 1 = teal wash, 0 = dark
  39: `
    // Iris close: the old shot is left in a soft disc that shrinks fast at first
    vec2 asp = vec2(u_aspect, 1.0);
    float soft = 0.02 + 0.8 * u_feather;
    float r = length(max(u_center, 1.0 - u_center) * asp) * 1.1 / max(0.15, 1.0 - soft) * pow(1.0 - u_progress, 2.2);
    float d = length((uv - u_center) * asp) - r;
    fragColor = vec4(clamp(prismMatte(sampleTo(uv).rgb, sampleFrom(uv).rgb, d, 0.003 + soft * r, u_prism * 0.022, min(1.0, 6.0 * (1.0 - u_progress))), 0.0, 1.0), 1.0);
`,
  38: `
    float p = u_progress;
    float env = sin(3.14159 * p);
    float smear = 0.3 * env * env * env;
    vec2 span = vec2(smear, smear * 0.12);
    vec2 juv = uv + span * (hash11(dot(gl_FragCoord.xy, vec2(0.754, 0.569))) - 0.5) / float(TAPS);
    vec3 col = p < 0.5 ? dirFrom(juv, span) : dirTo(juv, span);
    vec3 teal = mix(vec3(0.09, 0.32, 0.33), vec3(0.25, 0.78, 0.74), smoothstep(-0.1, 1.05, uv.x + (uv.y - 0.5) * 0.25));
    vec3 dark = vec3(0.004, 0.022, 0.024);
    float sweep = (uv.x - 0.5) * 0.16;
    float wash = p < 0.5 ? smoothstep(0.26, 0.42, p + sweep) : 1.0 - smoothstep(mix(0.5, 0.68, u_prism), mix(0.68, 0.88, u_prism), p + sweep);
    col = mix(col, mix(dark, teal, u_prism), wash);
    float light = 0.0;
    float glow = 0.0;
    for (int i = 0; i < 38; i++) {
      float k = float(i);
      float h1 = hash11(k + 1.3);
      float h2 = hash11(k + 41.7);
      float h3 = hash11(k + 87.1);
      // Lines gather in three loose bundles
      float lane = floor(h1 * 3.0) / 3.0 + 0.16 + (h2 - 0.5) * 0.26;
      float slope = tan(u_angle) + (h3 - 0.5) * 0.05;
      float dy = uv.y - lane - (uv.x - 0.5) * slope / 1.0;
      float t = (p - 0.02 - h2 * 0.36) / (0.46 + 0.2 * h1);
      if (t <= 0.0 || t >= 1.0) continue;
      float head = t * 3.0;
      float along = smoothstep(head - 2.0, head - 0.95, uv.x) * (1.0 - smoothstep(head - 0.55, head, uv.x));
      float th = mix(0.0018, 0.025, h3 * h3 * h3) * (0.35 + 0.65 * along);
      light += exp(-pow(dy / th, 2.0)) * along;
      glow += exp(-abs(dy) / (th * 3.0 + 0.007)) * along * (0.16 + th * 9.0);
    }
    col += glow * vec3(0.16, 0.85, 0.76);
    col = mix(col, vec3(0.97, 1.0, 0.995), clamp(light, 0.0, 1.0));
    fragColor = vec4(col, 1.0);
`,
  1: `
    float p = smoothstep(0.0, 1.0, u_progress);
    fragColor = mix(sampleFrom(uv), sampleTo(uv), p);
    return;
`,
  2: `
    float p = smoothstep(0.0, 1.0, u_progress);
    // Whip-pan with 5-tap directional blur
    float blurAmt = sin(p * 3.14159265) * 0.045;
    vec4 acc = vec4(0.0);
    for (int i = -2; i <= 2; i++) {
      float x = uv.x + p + float(i) * blurAmt;
      if (x < 1.0) acc += sampleFrom(vec2(x, uv.y));
      else acc += sampleTo(vec2(x - 1.0, uv.y));
    }
    fragColor = acc / 5.0;
    return;
`,
  3: `
    float p = smoothstep(0.0, 1.0, u_progress);
    // Zoom-burst pull-in
    float peak = sin(p * 3.14159265);
    vec2 c = uv - 0.5;
    vec2 uvFrom = 0.5 + c / (1.0 + p * 0.8);
    vec2 uvTo = 0.5 + c * (1.0 + (1.0 - p) * 0.6);
    vec4 a = sampleFrom(uvFrom);
    vec4 b = sampleTo(uvTo);
    vec4 col = mix(a, b, p);
    col.r = mix(col.r, sampleTo(uvTo + c * peak * 0.035).r, peak * 0.55);
    fragColor = col;
    return;
`,
  4: `
    float p = smoothstep(0.0, 1.0, u_progress);
    // Glitch slice wipe
    float band = floor(uv.y * 22.0);
    float rnd = hash11(band + floor(u_time * 30.0) * 0.17);
    float shift = (rnd - 0.5) * 0.24 * sin(p * 3.14159265);
    vec2 suv = vec2(fract(uv.x + shift), uv.y);
    float mask = step(p + (rnd - 0.5) * 0.25, uv.x);
    fragColor = mix(sampleTo(suv), sampleFrom(suv), mask);
    return;
`,
  5: `
    float p = smoothstep(0.0, 1.0, u_progress);
    // Flash-cut white strobe
    float flash = pow(sin(p * 3.14159265), 1.5);
    vec4 base = p < 0.5 ? sampleFrom(uv) : sampleTo(uv);
    fragColor = vec4(mix(base.rgb, vec3(1.0, 0.98, 0.94), flash * 0.88), 1.0);
    return;
`,
  6: `
    float p = smoothstep(0.0, 1.0, u_progress);
    // Dip to black
    float dip = abs(p - 0.5) * 2.0;
    vec4 base = p < 0.5 ? sampleFrom(uv) : sampleTo(uv);
    fragColor = vec4(base.rgb * dip, 1.0);
    return;
`,
  7: `
    float p = smoothstep(0.0, 1.0, u_progress);
    // Spin blur transition
    float peak = sin(p * 3.14159265);
    float angle = (p < 0.5 ? p : p - 1.0) * 2.4;
    mat2 rot = mat2(cos(angle), -sin(angle), sin(angle), cos(angle));
    vec2 ruv = 0.5 + rot * ((uv - 0.5) * (1.0 - peak * 0.22));
    vec4 base = p < 0.5 ? sampleFrom(ruv) : sampleTo(ruv);
    vec4 blur = p < 0.5 ? sampleFrom(ruv + vec2(0.015 * peak, 0.0)) : sampleTo(ruv - vec2(0.015 * peak, 0.0));
    fragColor = mix(base, blur, 0.45 * peak);
    return;
`,
  8: `
    float p = smoothstep(0.0, 1.0, u_progress);
    // Slide up vertical push
    float y = uv.y + p;
    if (y < 1.0) fragColor = sampleFrom(vec2(uv.x, y));
    else fragColor = sampleTo(vec2(uv.x, y - 1.0));
    return;
`,
  9: `
    float p = smoothstep(0.0, 1.0, u_progress);
    // Mode 9: Iris circle wipe
    vec2 ia = vec2(u_aspect * 0.84375, 1.0);
    float d = length((uv - 0.5) * ia) * 0.901 / length(ia * 0.5);
    float mask = smoothstep(p * 0.95 - 0.04, p * 0.95 + 0.04, d);
    fragColor = mix(sampleTo(uv), sampleFrom(uv), mask);
    return;
`,
  10: `
    // Mode 10: Xenoz Tile Zoom Warp (Mirrored Motion Tile zoom-out -> Optics Compensation barrel-warp landing)
    vec2 c = uv - 0.5;
    if (u_progress < 0.45) {
      float t = u_progress / 0.45;
      float easeIn = pow(t, 2.6);
      float sc = mix(1.0, 2.15, easeIn); // >1 zooms OUT revealing 3x3 mirrored motion tile
      vec2 acc = vec2(0.0);
      vec3 col = vec3(0.0);
      for (int i = 0; i < 7; i++) {
        float fi = float(i) / 6.0;
        vec2 suv = mirrorUV(0.5 + c * mix(sc, sc * 1.18, fi * easeIn));
        col += sampleFrom(suv).rgb;
      }
      col /= 7.0;
      fragColor = vec4(col * (1.0 - 0.25 * easeIn), 1.0);
      return;
    } else {
      float t = (u_progress - 0.45) / 0.55;
      float expo = 1.0 - pow(2.0, -9.0 * t);
      float k = (1.0 - expo) * 1.45; // Optics Compensation reverse barrel warp
      float r2 = dot(c, c);
      vec2 warped = 0.5 + c * (1.0 + k * r2) * mix(0.76, 1.0, expo);
      float ca = (1.0 - expo) * 0.022;
      vec3 col = vec3(0.0);
      for (int i = 0; i < 6; i++) {
        float fi = float(i) / 5.0;
        vec2 blurUv = mix(warped, 0.5 + c * 0.92, fi * (1.0 - expo) * 0.35);
        col.r += sampleTo(mirrorUV(blurUv + c * ca)).r;
        col.g += sampleTo(mirrorUV(blurUv)).g;
        col.b += sampleTo(mirrorUV(blurUv - c * ca)).b;
      }
      col /= 6.0;
      // Subtle impact bloom kick right on frame 0
      col += vec3(0.18, 0.45, 0.58) * (1.0 - expo) * 0.45;
      fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
      return;
    }
`,
  11: `
    // Mode 11: Xenoz Eye Zoom Punch (2.15x eye slam -> easeOutExpo elastic zoom-out + radial blur)
    vec2 c = uv - 0.5;
    if (u_progress < 0.22) {
      float t = u_progress / 0.22;
      float dip = 1.0 - 0.48 * t;
      vec2 zf = mirrorUV(0.5 + c * (1.0 - 0.28 * pow(t, 2.0)));
      fragColor = vec4(sampleFrom(zf).rgb * dip, 1.0);
      return;
    } else {
      float t = (u_progress - 0.22) / 0.78;
      float expo = 1.0 - pow(2.0, -8.5 * t);
      float zoomScale = mix(0.46, 1.0, expo); // 0.46 UV span = 2.17x zoom in
      float blurAmt = (1.0 - expo) * 0.14;
      vec3 acc = vec3(0.0);
      for (int i = 0; i < 8; i++) {
        float fi = float(i) / 7.0;
        vec2 zuv = mirrorUV(0.5 + c * (zoomScale + fi * blurAmt));
        acc += sampleTo(zuv).rgb;
      }
      vec3 col = acc / 8.0;
      float glow = pow(max(0.0, 1.0 - t * 2.4), 1.8);
      col = col * (1.0 + glow * 0.85) + vec3(0.24, 0.34, 0.42) * glow * 0.5;
      fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
      return;
    }
`,
  12: `
    // Mode 12: Xenoz Whip Whiteout Smear (-1.2 EV dip -> horizontal directional white/cyan smear -> expo slide settle)
    float peak = sin(u_progress * 3.14159265);
    float blurSpan = pow(peak, 1.2) * 0.16;
    float slide = u_progress < 0.5 ? pow(u_progress * 2.0, 2.5) * 0.65 : -pow(1.0 - (u_progress - 0.5) * 2.0, 3.0) * 0.65;
    vec3 acc = vec3(0.0);
    for (int i = -4; i <= 4; i++) {
      float off = float(i) / 4.0 * blurSpan;
      vec2 suv = mirrorUV(vec2(uv.x + slide + off, uv.y));
      vec3 s = u_progress < 0.5 ? sampleFrom(suv).rgb : sampleTo(suv).rgb;
      acc += s;
    }
    vec3 col = acc / 9.0;
    // Edge RGB split + white/cyan exposure surge at peak
    float ca = peak * 0.018;
    vec2 baseUv = mirrorUV(vec2(uv.x + slide, uv.y));
    col.r = mix(col.r, (u_progress < 0.5 ? sampleFrom(mirrorUV(baseUv + vec2(ca, 0.0))).r : sampleTo(mirrorUV(baseUv + vec2(ca, 0.0))).r), peak * 0.5);
    col.b = mix(col.b, (u_progress < 0.5 ? sampleFrom(mirrorUV(baseUv - vec2(ca, 0.0))).b : sampleTo(mirrorUV(baseUv - vec2(ca, 0.0))).b), peak * 0.5);
    float preDip = smoothstep(0.0, 0.18, u_progress) * (1.0 - smoothstep(0.18, 0.34, u_progress));
    col *= (1.0 - preDip * 0.42);
    float whiteout = pow(peak, 2.4);
    col = mix(col, vec3(0.92, 0.98, 1.0), whiteout * 0.78);
    fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    return;
`,
  13: `
    // Mode 13: Xenoz Bleach-Bypass Impact Hit (silver-grey desat hold -> explosive defocus bloom + color punch)
    vec2 c = uv - 0.5;
    if (u_progress < 0.38) {
      vec3 col = sampleTo(mirrorUV(0.5 + c * 0.92)).rgb;
      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      vec3 silver = mix(vec3(luma * 1.05), col, 0.14);
      fragColor = vec4(clamp(silver, 0.0, 1.0), 1.0);
      return;
    } else {
      float t = (u_progress - 0.38) / 0.62;
      float expo = 1.0 - pow(2.0, -8.0 * t);
      float burst = 1.0 - expo;
      vec3 acc = vec3(0.0);
      float rad = burst * 0.025;
      for (int x = -1; x <= 1; x++) {
        for (int y = -1; y <= 1; y++) {
          vec2 suv = mirrorUV(0.5 + c * mix(0.76, 1.0, expo) + vec2(float(x), float(y)) * rad);
          acc += sampleTo(suv).rgb;
        }
      }
      vec3 col = acc / 9.0;
      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(luma), col, 1.0 + 0.45 * burst);
      col += col * burst * 0.55;
      fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
      return;
    }
`,
  14: `
    // Mode 14: Xenoz Defocus Blackout Drop (heavy blur -> abrupt #000000 visual silence -> hard cut)
    if (u_progress < 0.36) {
      float t = u_progress / 0.36;
      vec3 acc = vec3(0.0);
      float rad = t * 0.032;
      for (int x = -1; x <= 1; x++) {
        for (int y = -1; y <= 1; y++) {
          acc += sampleFrom(mirrorUV(uv + vec2(float(x), float(y)) * rad)).rgb;
        }
      }
      fragColor = vec4((acc / 9.0) * (1.0 - t), 1.0);
    } else if (u_progress < 0.72) {
      fragColor = vec4(0.0, 0.0, 0.0, 1.0);
    } else {
      float t = (u_progress - 0.72) / 0.28;
      float expo = 1.0 - pow(2.0, -9.0 * t);
      vec2 zuv = mirrorUV(0.5 + (uv - 0.5) * mix(0.84, 1.0, expo));
      fragColor = sampleTo(zuv);
    }
    return;
`,
  15: `
    // Mode 15: Neptun Anamorphic Laser Streak Cut (magenta/amber horizontal flare sweep + exposure peak)
    float peak = sin(u_progress * 3.14159265);
    vec4 base = mix(sampleFrom(uv), sampleTo(uv), smoothstep(0.35, 0.65, u_progress));
    float yBeam1 = exp(-abs(uv.y - 0.52) * 26.0);
    float yBeam2 = exp(-abs(uv.y - 0.36) * 34.0);
    float yBeam3 = exp(-abs(uv.y - 0.68) * 30.0);
    float sweep = exp(-abs(uv.x - u_progress) * 4.2);
    vec3 flare =
      vec3(1.0, 0.18, 0.55) * yBeam1 * 1.15 +
      vec3(1.0, 0.68, 0.32) * yBeam2 * 0.9 +
      vec3(0.35, 0.85, 1.0) * yBeam3 * 0.75 +
      vec3(1.0, 0.96, 1.0) * yBeam1 * sweep * 1.4;
    fragColor = vec4(clamp(base.rgb + flare * pow(peak, 0.9) * 1.1, 0.0, 1.0), 1.0);
    return;
`,
  16: `
    float p = smoothstep(0.0, 1.0, u_progress);
    // Mode 16: Neptun Warm Film-Burn + Soft Defocus Cross-Dissolve
    float peak = sin(u_progress * 3.14159265);
    float rad = peak * 0.018;
    vec3 a = vec3(0.0);
    vec3 b = vec3(0.0);
    for (int x = -1; x <= 1; x++) {
      for (int y = -1; y <= 1; y++) {
        vec2 off = vec2(float(x), float(y)) * rad;
        a += sampleFrom(uv + off).rgb;
        b += sampleTo(uv + off).rgb;
      }
    }
    vec3 col = mix(a, b, p) / 9.0;
    float edgeMask = smoothstep(0.18, 0.85, length(uv - vec2(0.5 + 0.18 * (u_progress - 0.5), 0.5)));
    float burnNoise = 0.65 + 0.35 * sin(uv.x * 11.0 + u_progress * 7.0) * cos(uv.y * 9.0);
    vec3 burnCol = mix(vec3(1.0, 0.25, 0.08), vec3(1.0, 0.72, 0.26), burnNoise);
    fragColor = vec4(clamp(col + burnCol * edgeMask * peak * 0.95, 0.0, 1.0), 1.0);
    return;
`,
  17: `
    // Mode 17: Kakashi/Itachi Center PiP Box-Zoom Reveal
    float expo = 1.0 - pow(2.0, -7.5 * u_progress);
    float boxScale = mix(0.16, 1.0, expo);
    vec2 boxUv = (uv - 0.5) / boxScale + 0.5;
    bool inside = boxUv.x >= 0.0 && boxUv.x <= 1.0 && boxUv.y >= 0.0 && boxUv.y <= 1.0;
    float border =
      max(
        smoothstep(0.025, 0.0, min(abs(boxUv.x), abs(1.0 - boxUv.x))),
        smoothstep(0.025, 0.0, min(abs(boxUv.y), abs(1.0 - boxUv.y)))
      );
    if (inside) {
      vec3 inner = sampleTo(boxUv).rgb;
      inner = mix(inner, vec3(0.95, 0.98, 1.0), border * (1.0 - expo) * 0.85);
      fragColor = vec4(inner, 1.0);
    } else {
      vec3 bg = sampleFrom(uv).rgb * mix(1.0, 0.35, expo);
      fragColor = vec4(bg, 1.0);
    }
    return;
`,
  18: `
    // Mode 18: Marin 3D Mirror Corridor Tunnel Warp -> Ice-White Flash
    vec2 c = uv - 0.5;
    float peak = sin(u_progress * 3.14159265);
    float depth = 1.0 + pow(peak, 1.3) * 1.1;
    float r = length(c);
    vec2 tunnelUv = mirrorUV(0.5 + c * depth * (1.0 + r * peak * 0.6));
    vec3 col = u_progress < 0.5 ? sampleFrom(tunnelUv).rgb : sampleTo(tunnelUv).rgb;
    float flash = pow(peak, 2.2);
    col = mix(col, vec3(0.9, 0.97, 1.0), flash * 0.82);
    fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    return;
`,
  19: `
    float p = smoothstep(0.0, 1.0, u_progress);
    // Mode 19: Silky Double-Exposure Ghost Bleed + Soft Optical Defocus + Smooth Push-In
    vec2 c = uv - 0.5;
    float peak = sin(p * 3.14159265);
    float blurR = peak * 0.011;
    vec2 uvA = mirrorUV(0.5 + c * (1.0 - p * 0.075));
    vec2 uvB = mirrorUV(0.5 + c * (1.075 - p * 0.075));
    vec3 fromCol = vec3(0.0);
    vec3 toCol = vec3(0.0);
    for (int i = 0; i < 8; i++) {
      float ang = float(i) * 0.785398;
      vec2 off = vec2(cos(ang), sin(ang)) * blurR * vec2(1.0 / u_aspect, 1.0);
      fromCol += sampleFrom(mirrorUV(uvA + off)).rgb;
      toCol += sampleTo(mirrorUV(uvB + off)).rgb;
    }
    fromCol /= 8.0;
    toCol /= 8.0;
    vec3 screenBlend = 1.0 - (1.0 - fromCol * (1.0 - p)) * (1.0 - toCol * p);
    vec3 mixed = mix(mix(fromCol, toCol, p), screenBlend, peak * 0.52);
    fragColor = vec4(clamp(mixed, 0.0, 1.0), 1.0);
    return;
`,
  20: `
    float p = smoothstep(0.0, 1.0, u_progress);
    // Mode 20: script 35mm Physical Film-Strip Vertical Scroll Transition
    float scroll = p * 1.14;
    float y = uv.y + scroll;
    float sideMargin = step(0.055, uv.x) * step(uv.x, 0.945);
    // Sprocket holes along left and right film borders
    float sprock = step(0.35, fract(y * 9.0)) * step(0.015, min(uv.x, 1.0 - uv.x)) * step(min(uv.x, 1.0 - uv.x), 0.042);
    float divider = smoothstep(0.96, 1.0, y) * (1.0 - smoothstep(1.10, 1.14, y));
    float peak = sin(p * 3.14159265);
    vec2 fuv = vec2((uv.x - 0.055) / 0.89, y < 1.0 ? y : (y - 1.14));
    vec3 sampleCol = vec3(0.09, 0.10, 0.12);
    if (sideMargin > 0.5 && fuv.y >= 0.0 && fuv.y <= 1.0 && divider < 0.5) {
      vec3 acc = vec3(0.0);
      for (int i = -2; i <= 2; i++) {
        vec2 buv = vec2(fuv.x, fuv.y + float(i) * peak * 0.018);
        acc += (y < 1.0 ? sampleFrom(buv).rgb : sampleTo(buv).rgb);
      }
      sampleCol = acc / 5.0;
    } else if (sprock > 0.5) {
      sampleCol = vec3(0.02, 0.02, 0.03);
    }
    fragColor = vec4(sampleCol, 1.0);
    return;
`,
  21: `
    float p = smoothstep(0.0, 1.0, u_progress);
    // Mode 21: rztrc Smooth Zoom-Out + Optical Bokeh Defocus + Vertical Cobalt-White Light-Leak Pillar (T7)
    float peak = sin(p * 3.14159265);
    vec2 c = uv - 0.5;
    float blurR = pow(peak, 1.15) * 0.018;
    // Continuous radial zoom-out momentum across the cut
    vec2 fuv = mirrorUV(0.5 + c * (1.0 + p * 0.24));
    vec2 tuv = mirrorUV(0.5 + c * (0.84 + p * 0.16));
    vec3 fromAcc = vec3(0.0);
    vec3 toAcc = vec3(0.0);
    for (int i = 0; i < 12; i++) {
      float a = float(i) * 0.523598;
      float ring = i < 6 ? 0.55 : 1.0;
      vec2 off = vec2(cos(a), sin(a)) * blurR * ring * vec2(1.0 / u_aspect, 1.0);
      fromAcc += sampleFrom(mirrorUV(fuv + off)).rgb;
      toAcc += sampleTo(mirrorUV(tuv + off)).rgb;
    }
    vec3 base = mix(fromAcc / 12.0, toAcc / 12.0, smoothstep(0.22, 0.78, p));
    // Vertical cobalt-white luminous bokeh light-leak sweeping smoothly across right half
    float pillarX = mix(0.95, 0.35, p);
    float pillar = exp(-pow((uv.x - pillarX) * 3.4, 2.0));
    float orbD = length((uv - vec2(mix(0.88, 0.28, p), 0.52)) * vec2(1.4, 1.0));
    float orb = smoothstep(0.58, 0.08, orbD);
    vec3 leakCol = mix(vec3(0.18, 0.52, 0.98), vec3(0.88, 0.98, 1.0), orb * 0.75);
    vec3 added = base + leakCol * (pillar * 0.42 + orb * 0.36) * peak;
    fragColor = vec4(added / (1.0 + max(vec3(0.0), added - 0.88) * 1.45), 1.0);
    return;
`,
  22: `
    // Mode 22: Zyper Pinch-Stretch Non-Linear Lens Warp + RGB Split
    vec2 c = uv - 0.5;
    float peak = sin(u_progress * 3.14159265);
    float pinch = 1.0 - peak * 0.65 * exp(-dot(c, c) * 4.5);
    vec2 stretched = vec2(c.x * (1.0 + peak * 0.45), c.y * pinch);
    vec2 wuv = mirrorUV(0.5 + stretched);
    float ca = peak * 0.024;
    vec3 col;
    if (u_progress < 0.5) {
      col = vec3(
        sampleFrom(mirrorUV(wuv + vec2(ca, 0.0))).r,
        sampleFrom(wuv).g,
        sampleFrom(mirrorUV(wuv - vec2(ca, 0.0))).b
      );
    } else {
      col = vec3(
        sampleTo(mirrorUV(wuv + vec2(ca, 0.0))).r,
        sampleTo(wuv).g,
        sampleTo(mirrorUV(wuv - vec2(ca, 0.0))).b
      );
    }
    fragColor = vec4(clamp(col + vec3(0.15, 0.35, 0.45) * pow(peak, 2.0) * 0.4, 0.0, 1.0), 1.0);
    return;
`,
  23: `
    // Mode 23: rztrc Starburst Hyperspace Tunnel Zoom-Through (radial dome ignition -> 3D warp needles -> soft feathered oval face reveal)
    vec2 c = uv - 0.5;
    float r = length(c);
    float ang = atan(c.y, c.x);
    float needle1 = pow(0.5 + 0.5 * sin(ang * 34.0 + u_progress * 10.0), 14.0) * smoothstep(0.06, 0.46, r);
    float needle2 = pow(0.5 + 0.5 * cos(ang * 58.0 - u_progress * 14.0), 18.0) * smoothstep(0.10, 0.58, r);
    float needle3 = pow(0.5 + 0.5 * sin(ang * 21.0 + u_progress * 6.0 + 1.2), 16.0) * smoothstep(0.12, 0.50, r);
    vec3 tunnelBg = vec3(0.004, 0.015, 0.022) * smoothstep(0.02, 0.52, r)
      + vec3(0.18, 0.96, 0.84) * needle1 * 0.95
      + vec3(0.94, 1.0, 0.99) * needle2 * 0.9
      + vec3(0.10, 0.72, 0.68) * needle3 * 0.65;
    if (u_progress < 0.48) {
      float t = smoothstep(0.0, 1.0, u_progress / 0.48);
      // 10-tap radial zoom blur stretching outgoing dome straight into warp streaks!
      vec3 radAcc = vec3(0.0);
      for (int i = 0; i < 10; i++) {
        float fi = float(i) / 9.0;
        vec2 fuv = mirrorUV(0.5 + c * (1.0 - t * 0.52 * (0.4 + 0.6 * fi)));
        radAcc += sampleFrom(fuv).rgb;
      }
      vec3 col = mix(radAcc / 10.0, tunnelBg, pow(t, 1.1));
      fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    } else {
      float t = (u_progress - 0.48) / 0.52;
      float expo = pow(smoothstep(0.0, 1.0, t), 1.85);
      float zoomIn = mix(7.4, 1.0, expo);
      vec2 tuv = 0.5 + c * zoomIn;
      vec3 acc = vec3(0.0);
      float blur = (1.0 - expo) * 0.075;
      for (int i = 0; i < 8; i++) {
        float fi = float(i) / 7.0;
        acc += sampleTo(mix(tuv, 0.5 + c, fi * blur)).rgb;
      }
      acc /= 8.0;
      // Tightly feathered oval alpha vignette dissolving face smoothly into pitch-black center void (zero hard square edge!)
      vec2 oval = (tuv - 0.5) * vec2(1.15, 1.0);
      float ovalMask = mix(smoothstep(0.46, 0.18, length(oval)), 1.0, smoothstep(0.62, 0.96, t));
      float mask = ovalMask * smoothstep(0.0, 0.14, t);
      vec3 col = mix(tunnelBg, acc, mask);
      col += (vec3(0.24, 0.96, 0.86) * needle1 + vec3(0.92, 1.0, 0.98) * needle2) * (1.0 - expo) * 0.82;
      fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    }
    return;
`,
  24: `
    // Mode 24: rztrc Centered Optical Camera Bokeh Defocus + Deep Cobalt Color Bridge (T6 into "retro" 3D Card!)
    // First half (0.0 -> 0.5, BEFORE cut): outgoing courtyard blurs into creamy circular bokeh + dips dark midnight cobalt!
    // Exact cut (0.5): swaps cleanly to incoming 3D card courtyard -> racks back to razor sharpness (0.5 -> 1.0)!
    float peak = sin(u_progress * 3.14159265);
    float blurR = pow(peak, 1.35) * 0.024;
    vec2 c = uv - 0.5;
    vec3 col;
    if (u_progress < 0.5) {
      float t = smoothstep(0.0, 1.0, u_progress * 2.0);
      vec2 uvA = mirrorUV(0.5 + c * (1.0 + t * 0.08));
      vec3 accA = vec3(0.0);
      for (int i = 0; i < 16; i++) {
        float ang = float(i) * 0.392699 + (i >= 8 ? 0.1963 : 0.0);
        float ring = i < 8 ? 0.52 : 1.0;
        vec2 off = vec2(cos(ang), sin(ang)) * blurR * ring * vec2(1.0 / u_aspect, 1.0);
        accA += sampleFrom(mirrorUV(uvA + off)).rgb;
      }
      col = mix(accA / 16.0, vec3(0.025, 0.09, 0.28), pow(t, 1.5) * 0.68);
    } else {
      float t = smoothstep(0.0, 1.0, (u_progress - 0.5) * 2.0);
      vec2 uvB = 0.5 + c * (1.05 - t * 0.05);
      vec3 accB = vec3(0.0);
      for (int i = 0; i < 16; i++) {
        float ang = float(i) * 0.392699 + (i >= 8 ? 0.1963 : 0.0);
        float ring = i < 8 ? 0.52 : 1.0;
        vec2 off = vec2(cos(ang), sin(ang)) * blurR * ring * vec2(1.0 / u_aspect, 1.0);
        accB += sampleTo(mirrorUV(uvB + off)).rgb;
      }
      col = mix(accB / 16.0, vec3(0.025, 0.09, 0.28), pow(1.0 - t, 1.8) * 0.52);
    }
    fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    return;
`,
  25: `
    // Mode 25: rztrc Crisp Horizontal Anime Light-Streak Whip (T3/T4/T5 — centered on cut!)
    // Outgoing whips briskly into crisp white/cyan horizontal anime light streaks (0..0.5),
    // exact beat cut at 0.5 swaps cleanly to incoming shot settling razor-sharp fast (0.5..1.0)!
    float peak = sin(u_progress * 3.14159265);
    vec3 col;
    if (u_progress < 0.5) {
      float t = pow(u_progress * 2.0, 2.2);
      vec2 baseUv = vec2(uv.x + t * 0.34, uv.y);
      float blurSpan = t * 0.075;
      vec3 acc = vec3(0.0);
      for (int i = 0; i < 12; i++) {
        float fi = (float(i) / 11.0) - 0.5;
        acc += sampleFrom(mirrorUV(baseUv + vec2(fi * blurSpan, 0.0))).rgb;
      }
      col = acc / 12.0;
    } else {
      float t = 1.0 - pow(1.0 - (u_progress - 0.5) * 2.0, 3.2);
      float rem = 1.0 - t;
      vec2 baseUv = vec2(uv.x - rem * 0.28, uv.y);
      float blurSpan = rem * 0.06;
      vec3 acc = vec3(0.0);
      for (int i = 0; i < 12; i++) {
        float fi = (float(i) / 11.0) - 0.5;
        acc += sampleTo(mirrorUV(baseUv + vec2(fi * blurSpan, 0.0))).rgb;
      }
      col = acc / 12.0;
    }
    // Crisp high-contrast horizontal anime white/cyan speed-streaks slashing across the beat cut
    float s1 = exp(-abs(uv.y - 0.32) * 52.0);
    float s2 = exp(-abs(uv.y - 0.52) * 40.0);
    float s3 = exp(-abs(uv.y - 0.71) * 56.0);
    float streakMask = (s1 * 0.8 + s2 * 1.1 + s3 * 0.75) * pow(peak, 1.8);
    vec3 flash = vec3(0.82, 1.0, 0.98) * streakMask * 0.62 + vec3(0.24, 0.92, 0.88) * pow(peak, 2.6) * 0.22;
    vec3 outCol = col + flash;
    outCol = outCol / (1.0 + max(vec3(0.0), outCol - 0.92) * 1.35);
    fragColor = vec4(clamp(outCol, 0.0, 1.0), 1.0);
    return;
`,
  26: `
    // Mode 26: Lynt Edits Dual-Null Zoom + Fisheye Suction Bridge (available in Library & Inspector)
    vec2 fc = uv - u_anchor;
    float r2 = dot(fc, fc);
    if (u_progress < 0.5) {
      float t = u_progress * 2.0;
      float easeIn = pow(t, 3.2);
      float outScale = mix(1.0, 0.46, easeIn);
      float bend = easeIn * 1.35;
      vec2 warped = u_anchor + (fc / outScale) * (1.0 - bend * r2 * 0.65);
      vec3 acc = vec3(0.0);
      float blur = easeIn * 0.14;
      for (int i = 0; i < 10; i++) {
        float fi = float(i) / 9.0 - 0.5;
        acc += sampleFrom(mirrorUV(warped + fc * fi * blur)).rgb;
      }
      fragColor = vec4(clamp(acc / 10.0, 0.0, 1.0), 1.0);
    } else {
      float t = (u_progress - 0.5) * 2.0;
      float easeOut = 1.0 - pow(1.0 - t, 3.8);
      float inScale = mix(2.55, 1.0, easeOut);
      float bend = (1.0 - easeOut) * 1.35;
      vec2 warped = u_anchor + (fc / inScale) * (1.0 - bend * r2 * 0.65);
      vec3 acc = vec3(0.0);
      float blur = (1.0 - easeOut) * 0.14;
      for (int i = 0; i < 10; i++) {
        float fi = float(i) / 9.0 - 0.5;
        acc += sampleTo(mirrorUV(warped + fc * fi * blur)).rgb;
      }
      fragColor = vec4(clamp(acc / 10.0, 0.0, 1.0), 1.0);
    }
    return;
`,
  27: `
  // Mode 27: rztrc Smooth Emerald-White Radial Bloom Whip (T1 Hands -> Bust & T2 Bust -> Jinshi!)
  // Outgoing glides cleanly down-left into a soft glowing white-mint radial bloom peaking RIGHT at cut (0.5),
  // incoming glides smoothly up-in from crisp natural scale (zero bunny-ear fisheye pinch, zero muddy smear)!
  float peak = sin(u_progress * 3.14159265);
  vec2 c = uv - 0.5;
  vec3 col;
  if (u_progress < 0.5) {
    float t = pow(u_progress * 2.0, 2.3);
    vec2 baseUv = 0.5 + c * (1.0 - t * 0.12) + vec2(t * 0.16, -t * 0.12);
    float blur = t * 0.045;
    vec3 acc = vec3(0.0);
    for (int i = 0; i < 10; i++) {
      float fi = (float(i) / 9.0) - 0.5;
      acc += sampleFrom(mirrorUV(baseUv + vec2(fi * blur, -fi * blur * 0.75))).rgb;
    }
    col = acc / 10.0;
  } else {
    float t = 1.0 - pow(1.0 - (u_progress - 0.5) * 2.0, 3.4);
    float rem = 1.0 - t;
    vec2 baseUv = 0.5 + c * (1.0 + rem * 0.10) + vec2(-rem * 0.12, rem * 0.10);
    float blur = rem * 0.036;
    vec3 acc = vec3(0.0);
    for (int i = 0; i < 10; i++) {
      float fi = (float(i) / 9.0) - 0.5;
      acc += sampleTo(mirrorUV(baseUv + vec2(fi * blur, -fi * blur * 0.75))).rgb;
    }
    col = acc / 10.0;
  }
  // Luminous white-emerald radial bloom bridge peaking cleanly at the exact cut beat
  float radGlow = exp(-dot(c, c) * 3.8);
  vec3 bloom = mix(vec3(0.18, 0.88, 0.80), vec3(0.92, 1.0, 0.98), radGlow) * pow(peak, 1.75) * 0.62;
  vec3 outCol = col + bloom;
  outCol = outCol / (1.0 + max(vec3(0.0), outCol - 0.93) * 1.35);
  fragColor = vec4(clamp(outCol, 0.0, 1.0), 1.0);
`,
  28: `
    // Mode 28: rztrc V2 Full-Frame -10.5 deg (\\) Down-Right Diagonal Anime Speed-Line Plasma Whip (3.56s & 17.16s)
    // In TRANSITION_FRAG, uv.y=0 is top and uv.y=1 is bottom, so yFan = uv.y - (uv.x - 0.5) * 0.188 slopes \\ down-right!
    float slope = 0.188;
    vec2 dir = normalize(vec2(1.0, slope));
    float env = smoothstep(0.0, 0.34, u_progress) * (1.0 - smoothstep(0.66, 1.0, u_progress));
    float peak = sin(u_progress * 3.14159265);
    vec3 col;
    if (u_progress < 0.5) {
      float t = pow(u_progress * 2.0, 1.8);
      vec2 baseUv = uv + dir * (t * 0.42);
      float blur = 0.04 + t * 0.16;
      vec3 acc = vec3(0.0);
      for (int i = 0; i < 12; i++) {
        float fi = (float(i) / 11.0) - 0.5;
        acc += sampleFrom(mirrorUV(baseUv + dir * (fi * blur))).rgb;
      }
      col = acc / 12.0;
    } else {
      float t = 1.0 - pow(1.0 - (u_progress - 0.5) * 2.0, 2.4);
      float rem = 1.0 - t;
      vec2 baseUv = uv - dir * (rem * 0.42);
      float blur = 0.04 + rem * 0.15;
      vec3 acc = vec3(0.0);
      for (int i = 0; i < 12; i++) {
        float fi = (float(i) / 11.0) - 0.5;
        acc += sampleTo(mirrorUV(baseUv + dir * (fi * blur))).rgb;
      }
      col = acc / 12.0;
    }
    float yFan = uv.y - (uv.x - 0.5) * slope;
    // Rich emerald-teal plasma wash obliterating underlying character across the whip peak (ORIG 03.52s & 17.12s)
    vec3 plasmaWash = mix(vec3(0.09, 0.38, 0.36), vec3(0.26, 0.80, 0.72), clamp(uv.x * 0.65 + (1.0 - uv.y) * 0.35, 0.0, 1.0));
    float b1 = exp(-abs(yFan - 0.10) * 34.0);
    float b2 = exp(-abs(yFan - 0.22) * 44.0);
    float b3 = exp(-abs(yFan - 0.52) * 30.0);
    float b4 = exp(-abs(yFan - 0.66) * 52.0);
    float b5 = exp(-abs(yFan - 0.83) * 38.0);
    float b6 = exp(-abs(yFan - 0.94) * 46.0);
    float beams = b1 * 0.95 + b2 * 1.15 + b3 * 1.25 + b4 * 0.75 + b5 * 1.05 + b6 * 0.85;
    vec3 plasmaFull = plasmaWash + vec3(0.86, 1.0, 0.98) * beams * 0.88;
    float cover = clamp(pow(peak, 0.72) * 0.96 + env * 0.18, 0.0, 0.985);
    vec3 outCol = mix(col, plasmaFull, cover);
    fragColor = vec4(clamp(outCol, 0.0, 1.0), 1.0);
    return;
`,
  29: `
    // Mode 29: rztrc V2 Horizontal White + Peach-Amber + Mint Razor Laser Streak Whip (5.00s & 18.60s, ORIG 04.94s -> 05.02s)
    float peak = sin(u_progress * 3.14159265);
    vec2 dir = normalize(vec2(1.0, 0.03));
    vec3 fromBlur = vec3(0.0);
    vec3 toBlur = vec3(0.0);
    float span = 0.05 + pow(peak, 0.85) * 0.16;
    for (int i = 0; i < 12; i++) {
      float fi = (float(i) / 11.0) - 0.5;
      fromBlur += sampleFrom(mirrorUV(uv + dir * (fi * span + pow(u_progress, 1.6) * 0.22))).rgb;
      toBlur += sampleTo(mirrorUV(uv + dir * (fi * span * 0.8 - pow(1.0 - u_progress, 1.8) * 0.18))).rgb;
    }
    fromBlur /= 12.0;
    toBlur /= 12.0;
    // Pre-cut crushes ambient background dark while glowing incoming Maomao green silhouette through center
    float cutMix = smoothstep(0.24, 0.58, u_progress);
    float preCrush = 1.0 - 0.58 * (1.0 - smoothstep(0.48, 0.78, u_progress)) * smoothstep(0.0, 0.22, u_progress);
    vec3 base = mix(fromBlur * preCrush, toBlur, cutMix);

    // 9 full-width razor horizontal anime laser streaks (white + warm peach-coral + emerald-mint)
    float yf = uv.y - (uv.x - 0.5) * 0.032;
    float w1 = exp(-abs(yf - 0.14) * 58.0) + exp(-abs(yf - 0.23) * 44.0);
    float w2 = exp(-abs(yf - 0.44) * 62.0) + exp(-abs(yf - 0.53) * 74.0);
    float w3 = exp(-abs(yf - 0.73) * 52.0) + exp(-abs(yf - 0.88) * 48.0);
    float warm1 = exp(-abs(yf - 0.34) * 28.0) + exp(-abs(yf - 0.63) * 26.0);
    float mint1 = exp(-abs(yf - 0.49) * 22.0) + exp(-abs(yf - 0.79) * 30.0);
    float laserEnv = pow(peak, 0.68);
    vec3 lasers =
      vec3(1.0, 0.99, 0.98) * (w1 + w2 + w3) * 0.88 +
      vec3(1.0, 0.54, 0.42) * warm1 * 0.46 +
      vec3(0.32, 0.98, 0.84) * mint1 * 0.48;
    vec3 outCol = base + lasers * laserEnv;
    outCol = outCol / (1.0 + max(vec3(0.0), outCol - 0.90) * 1.25);
    fragColor = vec4(clamp(outCol, 0.0, 1.0), 1.0);
    return;
`,
  30: `
    // Mode 30: rztrc V2 Organic 3D Starburst Particle Streaks -> Volumetric Emerald God-Ray Face Emergence (11.63s & 25.23s)
    vec2 center = vec2(0.5, 0.45);
    vec2 c = uv - center;
    vec2 ca = vec2(c.x * u_aspect, c.y);
    float r = length(ca);
    float ang = atan(ca.y, ca.x);

    // Organic segmented 3D radial particle streaks flying outward toward camera (zero solid black vector cone!)
    float spokes = 46.0;
    float spokeIdx = floor((ang + 3.14159265) / 6.2831853 * spokes);
    float spokeLocal = fract((ang + 3.14159265) / 6.2831853 * spokes) - 0.5;
    float seed = hash11(spokeIdx * 17.31 + 3.7);
    float seed2 = hash11(spokeIdx * 41.9 + 9.1);
    float widthSharp = exp(-abs(spokeLocal) * (14.0 + seed2 * 16.0));
    // Radial dash packet flying outward along r as u_progress advances
    float packetPos = fract(seed + u_progress * (1.35 + seed2 * 0.85));
    float packet = exp(-pow((r - packetPos * 0.95) / (0.11 + seed * 0.10), 2.0)) * smoothstep(0.04, 0.18, r);
    // Secondary finer particle layer
    float spokeIdxB = floor((ang + 3.14159265) / 6.2831853 * 78.0);
    float spokeLocalB = fract((ang + 3.14159265) / 6.2831853 * 78.0) - 0.5;
    float seedB = hash11(spokeIdxB * 29.7 + 1.3);
    float packetB = exp(-pow((r - fract(seedB + u_progress * 1.7) * 1.05) / 0.09, 2.0)) * exp(-abs(spokeLocalB) * 20.0) * smoothstep(0.06, 0.22, r);

    vec3 streakCol =
      mix(vec3(0.28, 0.96, 0.86), vec3(0.95, 1.0, 1.0), seed2) * (widthSharp * packet * 1.35) +
      vec3(0.56, 0.95, 1.0) * (packetB * 0.95);

    if (u_progress < 0.50) {
      // Pre-cut (ORIG 11.65s): outgoing starry blue dome stays visible underneath flying 3D particle streaks!
      float t = smoothstep(0.0, 1.0, u_progress / 0.50);
      vec3 radAcc = vec3(0.0);
      for (int i = 0; i < 8; i++) {
        float fi = float(i) / 7.0;
        vec2 fuv = mirrorUV(center + c * (1.0 - t * 0.22 * (0.5 + 0.5 * fi)));
        radAcc += sampleFrom(fuv).rgb;
      }
      vec3 dome = (radAcc / 8.0) * mix(1.0, 0.72, t);
      vec3 emeraldMist = vec3(0.06, 0.34, 0.36) * smoothstep(0.55, 0.05, r) * pow(t, 1.4) * 0.55;
      vec3 outCol = dome + emeraldMist + streakCol * smoothstep(0.05, 0.75, t);
      fragColor = vec4(clamp(outCol, 0.0, 1.0), 1.0);
      return;
    } else {
      // Post-cut (ORIG 25.60s -> 12.10s): Maomao face emerges smoothly (scale 0.42 -> 1.0) inside intense emerald radial god-rays!
      float t = (u_progress - 0.50) / 0.50;
      float ease = smoothstep(0.0, 1.0, t);
      float faceScale = mix(0.42, 1.0, pow(ease, 0.85));
      vec2 tuv = center + c / faceScale;
      vec3 faceCol = sampleTo(tuv).rgb;

      // Soft feathered portrait vignette expanding to full-frame by t=1.0
      vec2 oval = (tuv - vec2(0.5, 0.46)) * vec2(1.25, 1.05);
      float portraitMask = mix(smoothstep(0.48, 0.18, length(oval)), 1.0, smoothstep(0.45, 0.98, t));

      // Volumetric emerald-mint god-ray backdrop behind emerging portrait
      float rayWave = 0.55 + 0.45 * sin(ang * 16.0 - u_progress * 6.0) * cos(ang * 9.0 + 1.4);
      vec3 emeraldBg =
        vec3(0.02, 0.09, 0.10) +
        vec3(0.16, 0.76, 0.68) * exp(-r * 2.1) * (0.75 + 0.45 * rayWave) +
        vec3(0.62, 1.0, 0.94) * exp(-r * 4.5) * 0.55;

      vec3 comp = mix(emeraldBg, faceCol, portraitMask * smoothstep(0.0, 0.16, t));
      float rayFade = 1.0 - smoothstep(0.55, 1.0, t) * 0.78;
      comp += streakCol * rayFade * 1.15;
      comp += vec3(0.28, 0.92, 0.82) * rayWave * exp(-r * 2.4) * (1.0 - ease) * 0.42;
      fragColor = vec4(clamp(comp, 0.0, 1.0), 1.0);
      return;
    }
`,
  31: `
    // Mode 31: rztrc V2 Deep Midnight-Black + Royal-Cobalt Bokeh Defocus Dip (6.03s & 19.63s, ORIG 05.98s)
    float peak = sin(u_progress * 3.14159265);
    float blurR = pow(peak, 1.15) * 0.028;
    vec2 c = uv - 0.5;
    if (u_progress < 0.5) {
      float t = smoothstep(0.0, 1.0, u_progress * 2.0);
      vec3 accA = vec3(0.0);
      for (int i = 0; i < 16; i++) {
        float ang = float(i) * 0.392699;
        float ring = i < 8 ? 0.52 : 1.0;
        vec2 off = vec2(cos(ang), sin(ang)) * blurR * ring * vec2(1.0 / u_aspect, 1.0);
        accA += sampleFrom(mirrorUV(uv + off)).rgb;
      }
      vec3 blurred = accA / 16.0;
      float luma = dot(blurred, vec3(0.2126, 0.7152, 0.0722));
      float crush = smoothstep(0.08, 0.68, t);
      vec3 cobaltBokeh = vec3(0.002, 0.004, 0.014) + vec3(0.04, 0.14, 0.62) * smoothstep(0.24, 0.72, luma) * smoothstep(0.20, 0.96, uv.y);
      vec3 col = mix(blurred * (1.0 - crush * 0.92), cobaltBokeh, crush);
      fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
      return;
    } else {
      float t = smoothstep(0.0, 1.0, (u_progress - 0.5) * 2.0);
      vec3 accB = vec3(0.0);
      float postBlur = blurR * (1.0 - t);
      for (int i = 0; i < 12; i++) {
        float ang = float(i) * 0.523598;
        vec2 off = vec2(cos(ang), sin(ang)) * postBlur * vec2(1.0 / u_aspect, 1.0);
        accB += sampleTo(mirrorUV(uv + off)).rgb;
      }
      vec3 col = (accB / 12.0) * mix(0.35, 1.0, smoothstep(0.0, 0.65, t));
      fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
      return;
    }
`,
  32: `
    float e = smoothstep(0.0, 1.0, u_progress);
    float env = sin(u_progress * 3.14159265);
    vec2 asp = vec2(u_aspect, 1.0);
    float f = 0.004 + u_feather * 0.075;
    float off = u_prism * 0.022;
    vec2 dir = vec2(cos(u_angle), sin(u_angle));
    vec2 duv = dir / asp;
    vec2 q0 = (uv - 0.5) * asp;
    float ext = 0.5 * (u_aspect * abs(dir.x) + abs(dir.y));
    float rmax = length(max(u_center, 1.0 - u_center) * asp);
    vec3 col;

    // Iris dive: camera dives into the focal point while the next shot opens from it
    float r = mix(-f - off - 0.004, rmax + f + off + 0.004, e);
    float d = length((uv - u_center) * asp) - r;
    vec3 a = radialFrom(u_center + (uv - u_center) / (1.0 + 1.3 * e), u_center, 0.2 * env);
    vec3 b = radialTo(u_center + (uv - u_center) * mix(0.68, 1.0, e), u_center, 0.2 * (1.0 - e));
    a *= 1.0 - 0.35 * exp(-max(d, 0.0) * 9.0) * env;
    col = prismMatte(a, b, d, f, off, env);
    fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
`,
  33: `
    float e = smoothstep(0.0, 1.0, u_progress);
    float env = sin(u_progress * 3.14159265);
    vec2 asp = vec2(u_aspect, 1.0);
    float f = 0.004 + u_feather * 0.075;
    float off = u_prism * 0.022;
    vec2 dir = vec2(cos(u_angle), sin(u_angle));
    vec2 duv = dir / asp;
    vec2 q0 = (uv - 0.5) * asp;
    float ext = 0.5 * (u_aspect * abs(dir.x) + abs(dir.y));
    float rmax = length(max(u_center, 1.0 - u_center) * asp);
    vec3 col;

    // Slash wipe: angled blade, both shots travelling with it
    float pos = mix(-ext - f - off - 0.01, ext + f + off + 0.01, e);
    float d = dot(q0, dir) - pos;
    vec3 a = dirFrom(uv - duv * (0.16 * e), duv * (0.085 * env));
    vec3 b = dirTo(0.5 + (uv - 0.5) * mix(0.86, 1.0, e) + duv * (0.2 * (1.0 - e)), duv * (0.085 * env));
    a *= 1.0 - 0.45 * exp(-max(d, 0.0) * 12.0) * env;
    col = prismMatte(a, b, d, f * 0.5, off, env);
    float blade = exp(-abs(d) * 240.0) + 0.5 * exp(-abs(d - 0.055) * 420.0);
    col = 1.0 - (1.0 - col) * (1.0 - vec3(0.92, 0.97, 1.0) * blade * env * 0.85);
    fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
`,
  34: `
    float e = smoothstep(0.0, 1.0, u_progress);
    float env = sin(u_progress * 3.14159265);
    vec2 asp = vec2(u_aspect, 1.0);
    float f = 0.004 + u_feather * 0.075;
    float off = u_prism * 0.022;
    vec2 dir = vec2(cos(u_angle), sin(u_angle));
    vec2 duv = dir / asp;
    vec2 q0 = (uv - 0.5) * asp;
    float ext = 0.5 * (u_aspect * abs(dir.x) + abs(dir.y));
    float rmax = length(max(u_center, 1.0 - u_center) * asp);
    vec3 col;

    // Bezier path reveal: the shape grows and unwinds
    float sc = max(0.001, u_pathScale * pow(e, 1.5));
    float th = (1.0 - e) * -0.5;
    vec2 q = uv * asp - u_pathCenter;
    q = vec2(q.x * cos(th) + q.y * sin(th), -q.x * sin(th) + q.y * cos(th));
    float d = sdPath(q / sc) * sc;
    vec2 c = u_pathCenter / asp;
    vec3 a = radialFrom(c + (uv - c) / (1.0 + 0.22 * e), c, 0.1 * env);
    vec3 b = radialTo(c + (uv - c) * mix(0.74, 1.0, e), c, 0.16 * (1.0 - e));
    a *= 1.0 - 0.45 * exp(-max(d, 0.0) * 14.0) * env;
    col = prismMatte(a, b, d, f, off, env);
    fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
`,
  35: `
    // Luma matte: outgoing highlights ignite, glow and clear to the next shot
    float e = smoothstep(0.0, 1.0, u_progress);
    vec2 asp = vec2(u_aspect, 1.0);
    float rmax = length(max(u_center, 1.0 - u_center) * asp);
    const vec3 W = vec3(0.2126, 0.7152, 0.0722);

    // Frame statistics from a coarse grid: luma range to normalise the threshold, highlight tint for the glow
    float lumaLo = 1.0;
    float lumaHi = 0.0;
    vec3 hiSum = vec3(0.0);
    float hiWeight = 1e-4;
    for (int i = 0; i < 24; i++) {
      vec2 g = (vec2(float(i - (i / 6) * 6), float(i / 6)) + 0.5) / vec2(6.0, 4.0);
      vec3 c = sampleFrom(g).rgb;
      float l = dot(c, W);
      lumaLo = min(lumaLo, l);
      lumaHi = max(lumaHi, l);
      float w = l * l * l * l;
      hiSum += c * w;
      hiWeight += w;
    }
    vec3 hiTint = hiSum / hiWeight;
    hiTint /= max(max(hiTint.r, max(hiTint.g, hiTint.b)), 1e-3);

    vec2 fuv = u_center + (uv - u_center) / (1.0 + 0.22 * e);
    vec3 soft = sampleFrom(fuv).rgb;
    for (int i = 0; i < 16; i++) {
      float an = float(i) * 0.785398;
      soft += sampleFrom(fuv + vec2(cos(an), sin(an)) / asp * (i < 8 ? 0.016 : 0.036)).rgb;
    }
    soft /= 17.0;
    float level = clamp((dot(soft, W) - lumaLo) / max(lumaHi - lumaLo, 0.12), 0.0, 1.0);
    float key = mix(level, 1.0 - length((uv - u_center) * asp) / rmax, 0.3);

    float fl = 0.08 + u_feather * 0.2;
    float lo = u_prism * 0.018;
    float th = mix(1.0 + fl + lo, -fl - lo, smoothstep(0.14, 0.62, u_progress));
    vec3 m = smoothstep(vec3(th - fl), vec3(th + fl), key + vec3(lo, 0.0, -lo));
    m = max(m, vec3(smoothstep(0.48, 0.62, u_progress))); // whatever is left clears evenly

    float glow = smoothstep(0.04, 0.3, u_progress) * (1.0 - smoothstep(0.46, 0.66, u_progress));
    vec3 a = radialFrom(fuv, u_center, 0.12 * glow);
    a = 1.0 - (1.0 - a) * (1.0 - a * smoothstep(0.45, 1.0, level) * glow * 0.7);
    vec3 b = dirTo(u_center + (uv - u_center) * mix(0.86, 1.0, e), vec2(cos(u_angle), sin(u_angle)) / asp * (0.08 * (1.0 - e)));
    vec3 col = mix(a, b, m);

    // Edge glow tinted by the outgoing highlights (local colour where it is bright enough)
    vec3 local = soft / max(max(soft.r, max(soft.g, soft.b)), 1e-3);
    vec3 tint = mix(hiTint, local, smoothstep(0.35, 0.8, dot(soft, W)));
    float burn = exp(-pow((key - th) / (fl * 0.8), 2.0));
    // flat shadows carry no light of their own, so they get no wash
    float emit = smoothstep(0.12, 0.7, level) * smoothstep(0.04, 0.3, dot(soft, W));
    vec3 light = mix(tint, vec3(1.0), 0.25) * emit * (burn * 0.85 + 0.15 * smoothstep(0.5, 1.0, level)) * glow;
    col = 1.0 - (1.0 - col) * (1.0 - clamp(light, 0.0, 1.0));
    fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
`,
  36: `
    // Foreground wipe: one large, close, out-of-focus object crosses the lens and hides the cut
    float e = mix(u_progress, smoothstep(0.0, 1.0, u_progress), 0.4);
    float env = sin(u_progress * 3.14159265);
    vec2 asp = vec2(u_aspect, 1.0);
    vec2 dir = vec2(cos(u_angle), sin(u_angle));
    vec2 nrm = vec2(-dir.y, dir.x);
    vec2 duv = dir / asp;
    vec2 q0 = (uv - 0.5) * asp;
    float s = dot(q0, dir);
    float tc = dot(q0, nrm);
    float ext = 0.5 * (u_aspect * abs(dir.x) + abs(dir.y));
    float pext = 0.5 * (u_aspect * abs(dir.y) + abs(dir.x));

    // Silhouette: a rounded mass big enough to cover the frame, plus a bulge on its leading side
    vec2 radii = vec2(ext * 1.2 + 0.1, pext * 2.3);
    float travel = ext + radii.x * 1.12 + 0.2;
    float x0 = mix(-travel, travel, e);
    vec2 q = vec2(s - x0, tc);
    float f = 0.025 + u_feather * 0.11;
    float off = u_prism * 0.014;
    float smear = 0.15 * env;
    vec3 cov = vec3(0.0);
    for (int i = 0; i < TAPS; i++) {
      vec2 k = q + vec2(smear * (float(i) / float(TAPS - 1) - 0.5), 0.0);
      vec2 n = k / radii;
      float th = atan(n.y, n.x);
      float wob = 1.0 + 0.05 * sin(2.0 * th + 1.0) + 0.035 * sin(3.0 * th + 4.0) + 0.016 * sin(7.0 * th + 2.0);
      float body = (length(n) / wob - 1.0) * min(radii.x, radii.y);
      float head = length(k - vec2(radii.x * 0.86, -pext * 0.42)) - pext * 0.55;
      float h = clamp(0.5 + 0.5 * (body - head) / 0.22, 0.0, 1.0);
      float d = mix(body, head, h) - 0.22 * h * (1.0 - h);
      cov += 1.0 - smoothstep(vec3(-f), vec3(f), vec3(d - off, d, d + off));
    }
    cov /= float(TAPS);

    // The clip drifts the same way far more slowly than the object: parallax
    vec3 a = dirFrom(uv - duv * (0.09 * e), duv * (0.05 * env));
    vec3 b = dirTo(0.5 + (uv - 0.5) * mix(0.9, 1.0, e) + duv * (0.09 * (1.0 - e)), duv * (0.05 * env));
    vec3 behind = mix(a, b, smoothstep(0.04, -0.04, q.x));

    // Defocused surface: scene colour bled into a deep tone, soft form light and motion streaks
    vec3 ambient = vec3(0.0);
    for (int i = 0; i < 6; i++) {
      vec2 g = vec2(0.17 + 0.33 * float(i - (i / 3) * 3), 0.3 + 0.4 * float(i / 3));
      ambient += u_progress < 0.5 ? sampleFrom(g).rgb : sampleTo(g).rgb;
    }
    ambient /= 6.0;
    vec2 n = q / radii;
    vec2 k1 = n - vec2(0.3, -0.18);
    vec2 k2 = n - vec2(-0.5, 0.22);
    float sheen = exp(-dot(k1 * vec2(2.4, 3.2), k1 * vec2(2.4, 3.2))) + 0.7 * exp(-dot(k2 * vec2(3.0, 4.0), k2 * vec2(3.0, 4.0)));
    float streak = sin(tc * 17.0 + 2.0 * sin(n.x * 4.0 + tc * 5.0)) * 0.6 + sin(tc * 41.0 + n.x * 3.0) * 0.4;
    vec3 surface = vec3(0.035, 0.042, 0.064) + ambient * 0.16
      + (ambient * 0.55 + vec3(0.12, 0.145, 0.21)) * sheen
      + (ambient * 0.045 + vec3(0.011)) * streak;
    vec3 col = mix(behind, max(surface, vec3(0.0)), cov);

    // Faint rim light wrapping the edge keeps the shape readable over dark shots
    float rim = cov.g * (1.0 - cov.g) * 4.0;
    vec3 rimColor = mix(vec3(0.55, 0.68, 0.9), vec3(1.0), 0.25) * (0.2 + 0.12 * sin(tc * 3.0 + 1.0));
    col = 1.0 - (1.0 - col) * (1.0 - rimColor * rim * min(1.0, env * 1.6));
    fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
`,
};

export function transitionFragSource(mode: number): string {
  const body = TRANSITION_MODES[mode];
  if (body === undefined) throw new Error(`No transition shader for mode ${mode}`);
  const used: string[] = [];
  let code = body;
  // walk dependants first so a helper pulls in what it calls
  for (let i = TRANSITION_HELPERS.length - 1; i >= 0; i--) {
    const [name, source] = TRANSITION_HELPERS[i];
    if (new RegExp(`\\b${name}\\(`).test(code)) {
      used.unshift(source);
      code += source;
    }
  }
  return `${TRANSITION_HEADER}
${used.join("\n\n")}

void main() {
  vec2 uv = vec2(v_uv.x, 1.0 - v_uv.y);
${body}
}
`;
}

export const COLOR_GRADE_MEGA_FRAG = `#version 300 es
precision highp float;
precision highp sampler3D;

in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_inputTex;
uniform sampler3D u_lutTex;
uniform sampler3D u_lutNext;
uniform float u_lutMix;

vec3 inTable(sampler3D table, vec3 c) {
  float n = float(textureSize(table, 0).x);
  return textureLod(table, (c * (n - 1.0) + 0.5) / n, 0.0).rgb;
}

uniform vec3 u_wbRowR;
uniform vec3 u_wbRowG;
uniform vec3 u_wbRowB;
uniform float u_brightnessExp;
uniform float u_contrastGain;
uniform float u_saturation;
uniform float u_shadowExp;
uniform float u_highlightExp;
uniform float u_bwSlope;
uniform float u_bwBias;
uniform float u_fade;
uniform float u_vignette;
uniform float u_grain;
uniform float u_lutIntensity;
uniform float u_time;

uniform vec3 u_lift;
uniform vec3 u_gamma;
uniform vec3 u_gain;
uniform float u_lumaMix;

uniform vec3 u_hsl[8];

uniform int u_chromaEnabled;
uniform vec3 u_chromaKeyColor;
uniform float u_chromaSimilarity;
uniform float u_chromaSmoothness;
uniform float u_chromaSpill;

uniform float u_compareSplitX;
uniform bool u_layer; // a see-through layer, colours multiplied by alpha

const vec3 LUMA_W = vec3(0.2126, 0.7152, 0.0722);

vec3 rgb2hsl(vec3 c) {
  float cmax = max(c.r, max(c.g, c.b));
  float cmin = min(c.r, min(c.g, c.b));
  float d = cmax - cmin;
  float l = 0.5 * (cmax + cmin);
  float s = 0.0;
  float h = 0.0;
  if (d > 1e-5) {
    s = l <= 0.5 ? d / (cmax + cmin) : d / max(1e-5, 2.0 - cmax - cmin);
    if (cmax == c.r) h = 60.0 * mod((c.g - c.b) / d, 6.0);
    else if (cmax == c.g) h = 60.0 * ((c.b - c.r) / d + 2.0);
    else h = 60.0 * ((c.r - c.g) / d + 4.0);
    if (h < 0.0) h += 360.0;
  }
  return vec3(h, s, l);
}

float hue2rgb(float p, float q, float t) {
  if (t < 0.0) t += 1.0;
  if (t > 1.0) t -= 1.0;
  if (t < 1.0 / 6.0) return p + (q - p) * 6.0 * t;
  if (t < 0.5) return q;
  if (t < 2.0 / 3.0) return p + (q - p) * (2.0 / 3.0 - t) * 6.0;
  return p;
}

vec3 hsl2rgb(vec3 hsl) {
  if (hsl.y <= 1e-5) return vec3(hsl.z);
  float q = hsl.z < 0.5 ? hsl.z * (1.0 + hsl.y) : hsl.z + hsl.y - hsl.z * hsl.y;
  float p = 2.0 * hsl.z - q;
  float h = hsl.x / 360.0;
  return vec3(hue2rgb(p, q, h + 1.0 / 3.0), hue2rgb(p, q, h), hue2rgb(p, q, h - 1.0 / 3.0));
}

float hueBandWeight(float h, float center, float halfWidth) {
  float dist = abs(h - center);
  dist = min(dist, 360.0 - dist);
  return 1.0 - smoothstep(halfWidth * 0.45, halfWidth, dist);
}

float wheelCurve(float v, float lift, float gamma, float gain) {
  float lx = lift / (lift - 0.5);
  float gx = 1.0 / max(0.05, gain);
  float mapped = max(0.0, (v - lx) / max(0.001, gx - lx));
  return pow(mapped, 1.0 / max(0.2, gamma));
}

vec3 rgb2yuv(vec3 c) {
  return vec3(
    0.299 * c.r + 0.587 * c.g + 0.114 * c.b,
    -0.14713 * c.r - 0.28886 * c.g + 0.436 * c.b + 0.5,
    0.615 * c.r - 0.51499 * c.g - 0.10001 * c.b + 0.5
  );
}

float hashNoise(vec2 uv, float seed) {
  vec3 p = fract(vec3(uv * 9137.31, seed * 113.7) * 0.1031);
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z) - 0.5;
}

void main() {
  vec4 orig = textureLod(u_inputTex, v_uv, 0.0);

  if (u_compareSplitX >= 0.0 && v_uv.x < u_compareSplitX) {
    fragColor = orig;
    return;
  }

  if (u_layer) {
    if (orig.a < 0.002) discard;
    orig.rgb = min(orig.rgb / orig.a, 1.0);
  }

  vec3 col = orig.rgb;
  col = clamp(vec3(dot(col, u_wbRowR), dot(col, u_wbRowG), dot(col, u_wbRowB)), 0.0, 1.0);
  col = 1.0 - pow(max(vec3(0.0), 1.0 - col), vec3(u_brightnessExp));

  if (u_contrastGain <= 1.0) {
    col = u_contrastGain * (col - 0.435) + 0.435;
  } else {
    float k = 1.0 + (u_contrastGain - 1.0) * 4.5;
    vec3 s = 1.0 / (1.0 + exp(-k * (col - 0.435)));
    float s0 = 1.0 / (1.0 + exp(-k * (0.0 - 0.435)));
    float s1 = 1.0 / (1.0 + exp(-k * (1.0 - 0.435)));
    col = (s - s0) / max(1e-4, s1 - s0);
  }
  col = clamp(col, 0.0, 1.0);

  vec3 inv = 1.0 - col;
  col = clamp(1.0 - pow(max(vec3(0.0), inv), vec3(u_highlightExp)) - (u_highlightExp - 1.0) * (inv * inv - inv * inv * inv), 0.0, 1.0);
  col = clamp(pow(max(vec3(0.0), col), vec3(u_shadowExp)) + (u_shadowExp - 1.0) * (col * col - col * col * col), 0.0, 1.0);
  col = clamp(col * u_bwSlope + u_bwBias, 0.0, 1.0);

  vec3 wCol = vec3(
    wheelCurve(col.r, u_lift.r, u_gamma.r, u_gain.r),
    wheelCurve(col.g, u_lift.g, u_gamma.g, u_gain.g),
    wheelCurve(col.b, u_lift.b, u_gamma.b, u_gain.b)
  );
  float srcY = dot(col, LUMA_W);
  float resY = dot(wCol, LUMA_W);
  col = clamp(wCol + (srcY - resY) * (1.0 - u_lumaMix), 0.0, 1.0);

  float luma = dot(col, LUMA_W);
  col = clamp(mix(vec3(luma), col, 1.0 + u_saturation), 0.0, 1.0);

  const float CENTERS[8] = float[8](0.0, 30.0, 60.0, 125.0, 185.0, 225.0, 275.0, 325.0);
  vec3 hsl = rgb2hsl(col);
  vec3 deltaHsl = vec3(0.0);
  for (int i = 0; i < 8; i++) {
    vec3 p = u_hsl[i];
    if (abs(p.x) + abs(p.y) + abs(p.z) > 0.001) {
      deltaHsl += p * hueBandWeight(hsl.x, CENTERS[i], 32.0);
    }
  }
  if (abs(deltaHsl.x) + abs(deltaHsl.y) + abs(deltaHsl.z) > 0.001) {
    hsl.x = mod(hsl.x + deltaHsl.x + 360.0, 360.0);
    hsl.y = clamp(hsl.y * (1.0 + deltaHsl.y), 0.0, 1.0);
    hsl.z = clamp(hsl.z + deltaHsl.z * 0.35 * hsl.y * min(1.0, hsl.z * 2.0), 0.0, 1.0);
    col = hsl2rgb(hsl);
  }

  if (u_lutIntensity > 0.001) {
    vec3 look = inTable(u_lutTex, col);
    if (u_lutMix > 0.0) look = mix(look, inTable(u_lutNext, col), u_lutMix);
    col = mix(col, look, u_lutIntensity);
  }

  if (u_fade > 0.001) {
    col = mix(col, vec3(0.08, 0.085, 0.095) + col * 0.82, u_fade);
  }

  if (u_vignette > 0.001) {
    float vig = smoothstep(0.85, 0.25, distance(v_uv, vec2(0.5)) * (1.0 + u_vignette * 0.65));
    col *= mix(1.0, vig, u_vignette);
  }

  if (u_grain > 0.001) {
    float n = hashNoise(v_uv, u_time);
    float gl = dot(col, LUMA_W);
    // fades out at the floor so grain never lifts true black
    float midWeight = (1.0 - abs(gl - 0.5) * 1.1) * smoothstep(0.0, 0.08, gl);
    col = clamp(col + n * u_grain * 0.24 * midWeight, 0.0, 1.0);
  }

  if (u_chromaEnabled == 1) {
    vec3 yuv = rgb2yuv(orig.rgb);
    vec3 keyYuv = rgb2yuv(u_chromaKeyColor);
    float distUV = distance(yuv.yz, keyYuv.yz);
    float alpha = smoothstep(u_chromaSimilarity, u_chromaSimilarity + max(0.02, u_chromaSmoothness), distUV);
    float spill = 1.0 - smoothstep(u_chromaSimilarity, u_chromaSimilarity + u_chromaSmoothness * 2.2, distUV);
    col = mix(col, vec3(dot(col, LUMA_W)), spill * u_chromaSpill);
    vec3 checkerBg = vec3(0.07 + 0.03 * mod(floor(v_uv.x * 24.0) + floor(v_uv.y * 14.0), 2.0));
    col = mix(checkerBg, col, alpha);
  }

  fragColor = vec4(clamp(col, 0.0, 1.0) * (u_layer ? orig.a : 1.0), orig.a);
}
`;

const EFFECT_HEADER = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_inputTex;
uniform float u_intensity;
uniform float u_speed;
uniform float u_time;
uniform float u_beatPulse;
uniform int u_beatReactive;
uniform float u_fxPhase; // 0..1 through the effect instance
uniform vec2 u_resolution;
`;

const EFFECT_HELPERS: [string, string][] = [
  ["hash12", `float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}`],
  ["fibre", `float fibre(vec2 p) {
  // Smooth noise, -1..1
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return 2.0 * mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), f.x), mix(hash12(i + vec2(0.0, 1.0)), hash12(i + 1.0), f.x), f.y) - 1.0;
}`],
  ["mirrorUVFx", `vec2 mirrorUVFx(vec2 uv) {
  vec2 m = mod(uv, 2.0);
  return mix(m, 2.0 - m, step(1.0, m));
}`],
  ["edgeAt", `float edgeAt(vec2 q, float px) {
  vec2 o = vec2(px / (u_resolution.y * 1.7778), px / u_resolution.y);
  vec3 gx = textureLod(u_inputTex, mirrorUVFx(q + vec2(o.x, 0.0)), 0.0).rgb - textureLod(u_inputTex, mirrorUVFx(q - vec2(o.x, 0.0)), 0.0).rgb;
  vec3 gy = textureLod(u_inputTex, mirrorUVFx(q + vec2(0.0, o.y)), 0.0).rgb - textureLod(u_inputTex, mirrorUVFx(q - vec2(0.0, o.y)), 0.0).rgb;
  return length(gx) + length(gy);
}`],
  ["warpField", `vec2 warpField(vec2 q, float t) {
  // Smooth wandering noise, two sizes: the turbulent part of the warp
  vec2 sum = vec2(0.0);
  float gain = 1.0;
  for (int o = 0; o < 2; o++) {
    vec2 i = floor(q);
    vec2 f = fract(q);
    f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    for (int k = 0; k < 4; k++) {
      vec2 g = vec2(float(k & 1), float(k >> 1));
      vec2 w = mix(1.0 - f, f, g);
      float turn = hash12(i + g + float(o) * 17.0) * 6.28318 + t;
      sum += vec2(cos(turn), sin(turn)) * w.x * w.y * gain;
    }
    q = q * 2.1 + 5.3;
    gain *= 0.45;
  }
  return sum;
}`],
  ["warpPicture", `vec3 warpPicture(vec2 uv, float k) {
  // Lens bulge, rings running outwards and turbulence, all strongest away from the middle
  vec2 asp = vec2(u_resolution.x / max(1.0, u_resolution.y), 1.0);
  vec2 c = (uv - 0.5) * asp;
  float r = length(c);
  float away = smoothstep(0.02, 0.75, r);
  vec2 dir = c / max(r, 0.001);
  float seed = floor(u_time * 1.3) * 3.7;
  vec2 push = warpField(c * 2.6 + seed, u_time * 5.0) * 0.17 * away
    + dir * sin(r * 19.0 - u_time * 26.0) * 0.045 * away
    - c * r * r * 0.55;
  vec2 fringe = dir * 0.012 * k * away / asp;
  float shift = hash12(gl_FragCoord.xy);
  vec3 acc = vec3(0.0);
  for (int i = 0; i < 14; i++) {
    // Smears along its own push, so strong warps look fast rather than wobbly
    vec2 q = uv + push / asp * k * (1.0 - 0.32 * k * (float(i) + shift) / 14.0);
    acc.r += textureLod(u_inputTex, mirrorUVFx(q + fringe), 0.0).r;
    acc.g += textureLod(u_inputTex, mirrorUVFx(q), 0.0).g;
    acc.b += textureLod(u_inputTex, mirrorUVFx(q - fringe), 0.0).b;
  }
  return acc / 14.0;
}`],
  ["drained", `vec3 drained(vec3 c) {
  // Grey version that keeps strongly coloured darks visible
  return vec3(mix(max(c.r, max(c.g, c.b)), dot(c, vec3(0.3, 0.55, 0.15)), 0.45) * 0.86 + 0.035);
}`],
  ["fringed", `vec3 fringed(vec3 c, float k) {
  // Warm colours turn magenta where the colour is only arriving
  return mix(c, vec3(c.r * 0.86, c.g * 0.42, max(c.b, c.r * 0.52 + c.g * 0.2)), k);
}`],
  ["inkPicture", `vec3 inkPicture(vec2 uv, float reach) {
  // Colour inside a torn blob of radius \`reach\` (frame heights), grey outside
  vec2 asp = vec2(u_resolution.x / max(1.0, u_resolution.y), 1.0);
  vec2 c = (uv - 0.5) * asp;
  vec3 src = textureLod(u_inputTex, uv, 0.0).rgb;
  float light = dot(src, vec3(0.4, 0.45, 0.15));
  vec2 big = warpField(c * 3.4 + 11.0, u_time * 1.6);
  vec2 fine = warpField(c * vec2(9.0, 15.0) + 3.0, u_time * 2.4);
  float d = length(c * vec2(0.9, 1.0) + big * 0.05) + big.y * 0.05 + fine.x * 0.075 - (light - 0.2) * 0.2;
  float inside = 1.0 - smoothstep(reach - 0.03, reach + 0.012, d);
  float fringe = smoothstep(reach - 0.07, reach, d);
  float rim = exp(-pow((d - reach + 0.01) / 0.012, 2.0));
  // A small blob burns brighter than the picture it opens up to
  float hot = 1.0 - smoothstep(0.34, 0.6, reach);
  vec3 ink = fringed(src * (1.0 + 0.7 * hot) + vec3(0.2, 0.0, 0.0) * hot, fringe * 0.8);
  return mix(drained(src), ink, inside) * (1.0 - 0.4 * rim);
}`],
];

/** Modular ping-pong visual effects, keyed by the compositor's EFFECT_CODE table */
const EFFECT_BODIES: Record<number, string> = {
  0: `
    // 0: CRT TV Scan
    vec2 cc = uv - 0.5;
    vec2 warped = 0.5 + cc * (1.0 + dot(cc, cc) * 0.18 * amt);
    if (warped.x < 0.0 || warped.x > 1.0 || warped.y < 0.0 || warped.y > 1.0) {
      fragColor = vec4(0.02, 0.02, 0.03, 1.0);
      return;
    }
    float ca = 0.0045 * amt;
    vec3 col = vec3(
      textureLod(u_inputTex, clamp(warped + vec2(ca, 0.0), 0.0, 1.0), 0.0).r,
      textureLod(u_inputTex, warped, 0.0).g,
      textureLod(u_inputTex, clamp(warped - vec2(ca, 0.0), 0.0, 1.0), 0.0).b
    );
    float scan = 0.5 + 0.5 * sin(warped.y * u_resolution.y * 1.1 + u_time * u_speed * 8.0);
    col *= 1.0 - (0.22 * amt * scan);
    float bar = smoothstep(0.06, 0.0, abs(fract(warped.y - u_time * 0.22 * u_speed) - 0.5));
    fragColor = vec4(clamp(col + bar * 0.08 * amt, 0.0, 1.0), 1.0);
    return;
`,
  1: `
    // 1: 90s VHS Camcorder Tape
    float t = u_time * u_speed;
    float jitter = (hash12(vec2(floor(uv.y * 120.0), floor(t * 24.0))) - 0.5) * 0.008 * amt;
    float trackBand = smoothstep(0.05, 0.0, abs(fract(uv.y + t * 0.14) - 0.85));
    float tear = trackBand * (hash12(vec2(uv.y * 60.0, t)) - 0.5) * 0.06 * amt;
    vec2 vuv = vec2(clamp(uv.x + jitter + tear, 0.0, 1.0), uv.y);
    float bleed = 0.007 * amt;
    float r = textureLod(u_inputTex, clamp(vuv + vec2(bleed, 0.0), 0.0, 1.0), 0.0).r;
    float g = textureLod(u_inputTex, vuv, 0.0).g;
    float b = textureLod(u_inputTex, clamp(vuv - vec2(bleed, 0.0), 0.0, 1.0), 0.0).b;
    vec3 col = vec3(r, g, b);
    float staticSnow = (hash12(uv * 500.0 + t * 17.0) - 0.5) * (0.14 + 0.35 * trackBand) * amt;
    col = mix(col, vec3(dot(col, vec3(0.299, 0.587, 0.114))), 0.18 * amt);
    fragColor = vec4(clamp(col + staticSnow, 0.0, 1.0), 1.0);
    return;
`,
  2: `
    // 2: Beat Zoom Punch
    float zoom = 1.0 + (0.04 + 0.18 * u_beatPulse) * amt;
    vec2 c = (uv - 0.5) / zoom;
    vec2 zuv = 0.5 + c;
    float split = (0.002 + 0.015 * u_beatPulse) * amt;
    fragColor = vec4(
      textureLod(u_inputTex, clamp(zuv + c * split * 3.0, 0.0, 1.0), 0.0).r,
      textureLod(u_inputTex, clamp(zuv, 0.0, 1.0), 0.0).g,
      textureLod(u_inputTex, clamp(zuv - c * split * 3.0, 0.0, 1.0), 0.0).b,
      1.0
    );
    return;
`,
  3: `
    // 3: 35mm Halation Bloom
    vec3 base = textureLod(u_inputTex, uv, 0.0).rgb;
    vec3 glow = vec3(0.0);
    vec2 stepPx = px * (3.5 + 4.5 * amt);
    for (int x = -1; x <= 1; x++) {
      for (int y = -1; y <= 1; y++) {
        vec3 s = textureLod(u_inputTex, clamp(uv + vec2(float(x), float(y)) * stepPx, 0.0, 1.0), 0.0).rgb;
        glow += s * smoothstep(0.56, 0.96, dot(s, vec3(0.299, 0.587, 0.114)));
      }
    }
    fragColor = vec4(clamp(base + (glow / 9.0) * vec3(1.18, 0.84, 0.72) * 0.95 * amt, 0.0, 1.0), 1.0);
    return;
`,
  4: `
    // 4: Handheld Camera Shake
    float t = u_time * (6.0 + u_speed * 8.0);
    float dx = (sin(t * 1.7) + 0.5 * cos(t * 3.1)) * 0.014 * amt;
    float dy = (cos(t * 1.3) + 0.5 * sin(t * 2.7)) * 0.014 * amt;
    float ang = sin(t * 1.1) * 0.028 * amt;
    mat2 rot = mat2(cos(ang), -sin(ang), sin(ang), cos(ang));
    vec2 suv = 0.5 + rot * ((uv - 0.5) * (1.0 - 0.06 * amt)) + vec2(dx, dy);
    fragColor = textureLod(u_inputTex, clamp(suv, 0.0, 1.0), 0.0);
    return;
`,
  5: `
    // 5: Glitch Slice Shift
    float stepT = floor(u_time * (8.0 + u_speed * 14.0));
    float row = floor(uv.y * 18.0);
    float trigger = step(0.68 - 0.25 * u_beatPulse, hash12(vec2(row, stepT)));
    float offset = (hash12(vec2(row + 7.1, stepT)) - 0.5) * 0.16 * amt * trigger;
    vec2 guv = vec2(fract(uv.x + offset), uv.y);
    fragColor = vec4(
      textureLod(u_inputTex, vec2(fract(guv.x + 0.014 * amt * trigger), guv.y), 0.0).r,
      textureLod(u_inputTex, guv, 0.0).g,
      textureLod(u_inputTex, vec2(fract(guv.x - 0.014 * amt * trigger), guv.y), 0.0).b,
      1.0
    );
    return;
`,
  6: `
    // 6: RGB Lens Prism
    vec2 d = uv - 0.5;
    vec2 off = d * length(d) * 0.095 * amt;
    fragColor = vec4(
      textureLod(u_inputTex, clamp(uv + off, 0.0, 1.0), 0.0).r,
      textureLod(u_inputTex, uv, 0.0).g,
      textureLod(u_inputTex, clamp(uv - off, 0.0, 1.0), 0.0).b,
      1.0
    );
    return;
`,
  7: `
    // 7: Soft Lens Blur (CapCut Diamond/Halo Blur)
    float radius = 2.0 + 10.0 * amt;
    vec3 acc = vec3(0.0);
    float wSum = 0.0;
    for (int x = -2; x <= 2; x++) {
      for (int y = -2; y <= 2; y++) {
        float w = exp(-float(x * x + y * y) * 0.22);
        acc += textureLod(u_inputTex, clamp(uv + vec2(float(x), float(y)) * px * radius, 0.0, 1.0), 0.0).rgb * w;
        wSum += w;
      }
    }
    fragColor = vec4(acc / wSum, 1.0);
    return;
`,
  8: `
    // 8: Retro Pixel Mosaic
    float cells = mix(220.0, 26.0, clamp(amt * 0.8, 0.0, 1.0));
    vec2 aspect = vec2(cells, cells * (u_resolution.y / max(1.0, u_resolution.x)));
    vec2 puv = (floor(uv * aspect) + 0.5) / aspect;
    fragColor = textureLod(u_inputTex, clamp(puv, 0.0, 1.0), 0.0);
    return;
`,
  9: `
    // 9: Nightclub Strobe Flash
    vec3 col = textureLod(u_inputTex, uv, 0.0).rgb;
    float pulse = max(u_beatPulse, pow(0.5 + 0.5 * sin(u_time * (6.0 + u_speed * 10.0)), 6.0));
    col = col * (1.0 + pulse * 0.9 * amt) + vec3(0.25, 0.23, 0.28) * pulse * amt;
    fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    return;
`,
  10: `
    // 10: Neon Outline / Sobel Edge Glow
    vec2 s = px * 1.8;
    float tl = dot(textureLod(u_inputTex, clamp(uv + vec2(-s.x, -s.y), 0.0, 1.0), 0.0).rgb, vec3(0.299, 0.587, 0.114));
    float tr = dot(textureLod(u_inputTex, clamp(uv + vec2( s.x, -s.y), 0.0, 1.0), 0.0).rgb, vec3(0.299, 0.587, 0.114));
    float bl = dot(textureLod(u_inputTex, clamp(uv + vec2(-s.x,  s.y), 0.0, 1.0), 0.0).rgb, vec3(0.299, 0.587, 0.114));
    float br = dot(textureLod(u_inputTex, clamp(uv + vec2( s.x,  s.y), 0.0, 1.0), 0.0).rgb, vec3(0.299, 0.587, 0.114));
    float gx = -tl + tr - bl + br;
    float gy = -tl - tr + bl + br;
    float edge = clamp(length(vec2(gx, gy)) * 3.2, 0.0, 1.0);
    vec3 neon = mix(vec3(1.0, 0.12, 0.22), vec3(0.15, 0.92, 1.0), 0.5 + 0.5 * sin(u_time * u_speed * 2.5 + uv.x * 4.0));
    vec3 base = textureLod(u_inputTex, uv, 0.0).rgb;
    fragColor = vec4(clamp(mix(base, base * 0.25 + neon * edge * 1.6, clamp(amt, 0.0, 1.0)), 0.0, 1.0), 1.0);
    return;
`,
  11: `
    // 11: Mirror Split (4-Way Kaleidoscope)
    vec2 muv = abs(uv * 2.0 - 1.0);
    vec2 blended = mix(uv, muv, clamp(amt, 0.0, 1.0));
    fragColor = textureLod(u_inputTex, clamp(blended, 0.0, 1.0), 0.0);
    return;
`,
  12: `
    // 12: Fisheye Wide Angle
    vec2 d = uv - 0.5;
    float r = length(d);
    float power = 1.0 + 1.35 * amt;
    float nr = pow(min(1.0, r * 1.414), power) / 1.414;
    vec2 fuv = r > 1e-4 ? 0.5 + (d / r) * nr : uv;
    fragColor = textureLod(u_inputTex, clamp(fuv, 0.0, 1.0), 0.0);
    return;
`,
  13: `
    // 13: Old Film Projector (sepia gate + flicker + vertical scratches)
    float t = u_time * u_speed;
    float flicker = 1.0 + (hash12(vec2(floor(t * 16.0), 3.1)) - 0.5) * 0.22 * amt;
    vec3 base = textureLod(u_inputTex, uv, 0.0).rgb;
    float lum = dot(base, vec3(0.299, 0.587, 0.114));
    vec3 sepia = vec3(lum * 1.12, lum * 0.96, lum * 0.72);
    vec3 col = mix(base, sepia, clamp(amt * 0.85, 0.0, 1.0)) * flicker;
    float scratchX = hash12(vec2(floor(t * 9.0), 1.7));
    float scratch = smoothstep(0.0025, 0.0, abs(uv.x - scratchX)) * step(0.45, hash12(vec2(floor(t * 9.0), 9.2)));
    float dust = step(0.996, hash12(uv * 400.0 + floor(t * 14.0))) * 0.35;
    col = col + vec3(0.35, 0.3, 0.22) * (scratch + dust) * amt;
    float vig = smoothstep(0.95, 0.35, length(uv - 0.5));
    fragColor = vec4(clamp(col * mix(1.0, vig, 0.55 * amt), 0.0, 1.0), 1.0);
    return;
`,
  14: `
    // 14: Thermal Infrared Vision
    vec3 base = textureLod(u_inputTex, uv, 0.0).rgb;
    float l = dot(base, vec3(0.299, 0.587, 0.114));
    vec3 therm =
      l < 0.33
        ? mix(vec3(0.05, 0.04, 0.28), vec3(0.75, 0.08, 0.55), l * 3.0)
        : l < 0.66
          ? mix(vec3(0.75, 0.08, 0.55), vec3(1.0, 0.55, 0.05), (l - 0.33) * 3.0)
          : mix(vec3(1.0, 0.55, 0.05), vec3(1.0, 0.98, 0.82), (l - 0.66) * 3.0);
    fragColor = vec4(mix(base, therm, clamp(amt, 0.0, 1.0)), 1.0);
    return;
`,
  15: `
    // 15: Comic Halftone Dot Screen
    vec3 base = textureLod(u_inputTex, uv, 0.0).rgb;
    float lum = dot(base, vec3(0.299, 0.587, 0.114));
    vec2 grid = uv * u_resolution / (5.0 + 6.0 * amt);
    vec2 cell = fract(grid) - 0.5;
    float dotMask = smoothstep(0.45 * sqrt(lum), 0.45 * sqrt(lum) - 0.08, length(cell));
    vec3 poster = floor(base * 5.0 + 0.5) / 5.0;
    vec3 comic = mix(poster * 0.25, poster * 1.15, dotMask);
    fragColor = vec4(clamp(mix(base, comic, clamp(amt, 0.0, 1.0)), 0.0, 1.0), 1.0);
    return;
`,
  16: `
    // 16: Dreamy Water Ripple
    float t = u_time * (2.5 + u_speed * 3.5);
    vec2 ruv = uv + vec2(
      sin(uv.y * 24.0 + t) * 0.012 * amt,
      cos(uv.x * 18.0 + t * 0.85) * 0.012 * amt
    );
    fragColor = textureLod(u_inputTex, clamp(ruv, 0.0, 1.0), 0.0);
    return;
`,
  17: `
    // 17: Radial Action Zoom Blur
    vec2 dir = (uv - 0.5) * 0.025 * amt;
    vec3 acc = vec3(0.0);
    for (int i = 0; i < 8; i++) {
      float f = float(i) / 7.0;
      acc += textureLod(u_inputTex, clamp(uv - dir * f, 0.0, 1.0), 0.0).rgb;
    }
    fragColor = vec4(acc / 8.0, 1.0);
    return;
`,
  18: `
    // 18: Deep Glow + anime ink sharpen (soft-knee highlight bloom on a jittered spiral disc)
    vec3 c0 = textureLod(u_inputTex, uv, 0.0).rgb;
    vec3 n1 = textureLod(u_inputTex, mirrorUVFx(uv + vec2(px.x, 0.0)), 0.0).rgb;
    vec3 n2 = textureLod(u_inputTex, mirrorUVFx(uv - vec2(px.x, 0.0)), 0.0).rgb;
    vec3 n3 = textureLod(u_inputTex, mirrorUVFx(uv + vec2(0.0, px.y)), 0.0).rgb;
    vec3 n4 = textureLod(u_inputTex, mirrorUVFx(uv - vec2(0.0, px.y)), 0.0).rgb;
    vec3 sharp = clamp(c0 * 1.42 - (n1 + n2 + n3 + n4) * 0.105, 0.0, 1.0);
    vec3 base = mix(c0, sharp, clamp(0.45 * amt, 0.0, 0.85));

    const int N = 64;
    const float THRESH = 0.82;
    const float KNEE = 0.1;
    float radius = u_resolution.y * (0.032 + 0.028 * amt);
    // per-pixel rotation turns ghost copies of small highlights into fine dither
    float jit = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    vec3 glow = vec3(0.0);
    float wSum = 0.0;
    for (int i = 0; i < N; i++) {
      float k = (float(i) + jit) / float(N);
      float an = float(i) * 2.399963 + jit * 6.2831853;
      vec2 off = vec2(cos(an), sin(an)) * sqrt(k) * radius * px;
      vec3 s = textureLod(u_inputTex, mirrorUVFx(uv + off), 0.0).rgb;
      float l = dot(s, vec3(0.2126, 0.7152, 0.0722));
      float soft = clamp(l - THRESH + KNEE, 0.0, 2.0 * KNEE);
      float contrib = max(soft * soft / (4.0 * KNEE), l - THRESH) / max(l, 1e-4);
      float w = exp(-k * 2.2);
      glow += s * contrib * w * mix(vec3(1.0), vec3(0.78, 0.98, 1.16), k);
      wSum += w;
    }
    glow = clamp(glow / wSum * amt * (3.6 + 2.0 * u_beatPulse), 0.0, 1.0);
    // screen blend: whites stay white, nothing clips past 1
    fragColor = vec4(1.0 - (1.0 - base) * (1.0 - glow), 1.0);
    return;
`,
  19: `
    // 19: Xenoz Optics Compensation Warp + Edge Chromatic Aberration (Mirrored Motion Tile)
    vec2 c = uv - 0.5;
    float r2 = dot(c, c);
    float k = (0.22 + 0.95 * u_beatPulse) * amt;
    vec2 warped = 0.5 + c * (1.0 + k * r2) / (1.0 + k * 0.25);
    float ca = (0.004 + 0.018 * u_beatPulse) * amt;
    vec3 col = vec3(
      textureLod(u_inputTex, mirrorUVFx(warped + c * ca), 0.0).r,
      textureLod(u_inputTex, mirrorUVFx(warped), 0.0).g,
      textureLod(u_inputTex, mirrorUVFx(warped - c * ca), 0.0).b
    );
    fragColor = vec4(col, 1.0);
    return;
`,
  20: `
    // 20: Xenoz S_Shake (smooth camera drift + damped beat punch, mirrored edges)
    float k = clamp(u_intensity, 0.0, 1.85);
    float t = u_time * min(1.4 + u_speed * 1.1, 8.0);
    // Envelope of the decaying beat pulse: eases in (~70ms), then damps to rest
    float bp = max(0.0, (u_beatPulse - 0.015) / 0.985);
    float hit = 2.3 * pow(bp, 0.6) * (1.0 - pow(bp, 1.5));
    float driftX = sin(t * 1.3) * 0.007 * k;
    float driftY = cos(t * 0.95) * 0.006 * k;
    float driftAng = sin(t * 0.8) * 0.011 * k;
    // all components stay under 2.2 Hz (13.8 rad/s)
    float hitX = sin(u_time * 13.2) * 0.02 * hit * k;
    float hitY = cos(u_time * 11.0) * 0.016 * hit * k;
    float hitAng = sin(u_time * 8.8) * 0.026 * hit * k;
    float ang = driftAng + hitAng;
    mat2 rot = mat2(cos(ang), -sin(ang), sin(ang), cos(ang));
    float aspect = u_resolution.x / max(1.0, u_resolution.y);
    float microZoom = 1.03 + 0.02 * sin(t * 0.5) + 0.05 * hit * k;
    vec2 c = (uv - 0.5) / microZoom * vec2(aspect, 1.0);
    vec2 suv = 0.5 + rot * c / vec2(aspect, 1.0) + vec2(driftX + hitX, driftY + hitY);
    fragColor = textureLod(u_inputTex, mirrorUVFx(suv), 0.0);
    return;
`,
  21: `
    // 21: Molob / Neptun Selective Emissive Glow (darkens ambient, makes high-chroma eyes & energy blaze)
    vec3 base = textureLod(u_inputTex, uv, 0.0).rgb;
    float maxC = max(base.r, max(base.g, base.b));
    float minC = min(base.r, min(base.g, base.b));
    float sat = maxC > 0.001 ? (maxC - minC) / maxC : 0.0;
    float luma = dot(base, vec3(0.2126, 0.7152, 0.0722));
    float mask = smoothstep(0.35, 0.75, sat) * smoothstep(0.25, 0.7, maxC) + smoothstep(0.84, 0.98, luma);
    vec3 glow = vec3(0.0);
    vec2 stepPx = px * (8.0 + 10.0 * amt);
    for (int x = -1; x <= 1; x++) {
      for (int y = -1; y <= 1; y++) {
        vec3 s = textureLod(u_inputTex, clamp(uv + vec2(float(x), float(y)) * stepPx, 0.0, 1.0), 0.0).rgb;
        float sMax = max(s.r, max(s.g, s.b));
        float sSat = sMax > 0.001 ? (sMax - min(s.r, min(s.g, s.b))) / sMax : 0.0;
        float sw = smoothstep(0.38, 0.75, sSat) * smoothstep(0.28, 0.75, sMax);
        glow += s * sw;
      }
    }
    vec3 darkened = mix(base * (1.0 - 0.52 * clamp(amt, 0.0, 1.0)), base * 1.15, clamp(mask, 0.0, 1.0));
    float vig = smoothstep(0.95, 0.25, length(uv - 0.5));
    darkened *= mix(1.0, vig, 0.45 * clamp(amt, 0.0, 1.0));
    fragColor = vec4(clamp(darkened + (glow / 9.0) * 1.35 * amt, 0.0, 1.0), 1.0);
    return;
`,
  22: `
    // 22: Xenoz Montagem / Molob Scale-Echo Ghost Trail
    vec3 base = textureLod(u_inputTex, uv, 0.0).rgb;
    float sc = 1.12 + 0.14 * amt + 0.12 * u_beatPulse;
    vec2 c = uv - 0.5;
    vec2 g1 = mirrorUVFx(0.5 + c / sc + vec2(0.03 * amt, -0.015 * amt));
    vec2 g2 = mirrorUVFx(0.5 + c / (sc * 1.12) - vec2(0.03 * amt, 0.015 * amt));
    vec3 echo1 = textureLod(u_inputTex, g1, 0.0).rgb * vec3(0.45, 0.88, 1.25);
    vec3 echo2 = textureLod(u_inputTex, g2, 0.0).rgb * vec3(1.15, 0.35, 0.75);
    float alpha = clamp(0.28 * amt + 0.22 * u_beatPulse, 0.0, 0.55);
    vec3 blended = 1.0 - (1.0 - base) * (1.0 - (echo1 + echo2) * 0.5 * alpha);
    fragColor = vec4(clamp(blended, 0.0, 1.0), 1.0);
    return;
`,
  23: `
    // 23: Molob / Blubz Volumetric Radial God-Rays
    vec3 base = textureLod(u_inputTex, uv, 0.0).rgb;
    vec2 delta = (uv - vec2(0.5, 0.48)) * (0.045 * amt);
    vec2 cur = uv;
    vec3 rays = vec3(0.0);
    float decay = 1.0;
    for (int i = 0; i < 12; i++) {
      cur -= delta;
      vec3 s = textureLod(u_inputTex, clamp(cur, 0.0, 1.0), 0.0).rgb;
      float w = smoothstep(0.58, 0.95, dot(s, vec3(0.2126, 0.7152, 0.0722)));
      rays += s * w * decay;
      decay *= 0.88;
    }
    fragColor = vec4(clamp(base + (rays / 8.0) * 0.95 * amt, 0.0, 1.0), 1.0);
    return;
`,
  24: `
    // 24: Neptun Saber Plasma Neon Top/Bottom Energy Border
    vec3 base = textureLod(u_inputTex, uv, 0.0).rgb;
    float t = u_time * (2.5 + u_speed * 2.5);
    float waveTop = 0.025 + 0.014 * sin(uv.x * 22.0 + t * 1.8) + 0.008 * cos(uv.x * 47.0 - t * 2.9);
    float waveBot = 0.975 - 0.014 * sin(uv.x * 20.0 - t * 1.6) - 0.008 * cos(uv.x * 41.0 + t * 2.4);
    float dTop = abs(uv.y - waveTop);
    float dBot = abs(uv.y - waveBot);
    float d = min(dTop, dBot);
    float core = exp(-d * 180.0);
    float halo = exp(-d * 28.0);
    vec3 plasma = vec3(0.85, 0.98, 1.0) * core * 1.6 + vec3(0.16, 0.56, 1.0) * halo * 1.1;
    fragColor = vec4(clamp(base + plasma * amt * (0.8 + 0.4 * u_beatPulse), 0.0, 1.0), 1.0);
    return;
`,
  25: `
    // 25: Xenoz Montagem Mosaic Bass-Kick Glitch Blur
    float kick = clamp(0.25 * amt + 0.95 * u_beatPulse * amt, 0.0, 1.0);
    float cells = mix(360.0, 34.0, kick);
    vec2 aspect = vec2(cells, cells * (u_resolution.y / max(1.0, u_resolution.x)));
    vec2 muv = (floor(uv * aspect) + 0.5) / aspect;
    vec2 buv = mix(uv, muv, kick * 0.85);
    float smear = kick * 0.018;
    vec3 col = vec3(
      textureLod(u_inputTex, mirrorUVFx(buv + vec2(smear, 0.0)), 0.0).r,
      textureLod(u_inputTex, mirrorUVFx(buv), 0.0).g,
      textureLod(u_inputTex, mirrorUVFx(buv - vec2(smear, 0.0)), 0.0).b
    );
    fragColor = vec4(col, 1.0);
    return;
`,
  26: `
    // 26: script Shattered Glass Spiderweb Refraction (procedural Voronoi-like radial shards + specular seams)
    vec2 c = uv - 0.5;
    float ang = atan(c.y, c.x);
    float rad = length(c);
    float spokeId = floor((ang + 3.14159265) / 6.2831853 * 14.0);
    float ringId = floor(pow(rad * 2.2, 0.85) * 5.0);
    vec2 shardId = vec2(spokeId, ringId);
    vec2 shardOffset = vec2(hash12(shardId) - 0.5, hash12(shardId + 19.3) - 0.5) * 0.045 * amt;
    float spokeEdge = abs(fract((ang + 3.14159265) / 6.2831853 * 14.0) - 0.5);
    float ringEdge = abs(fract(pow(rad * 2.2, 0.85) * 5.0) - 0.5);
    float crack = smoothstep(0.45, 0.495, max(spokeEdge, ringEdge)) * smoothstep(0.05, 0.14, rad);
    vec2 ruv = mirrorUVFx(uv + shardOffset * smoothstep(0.04, 0.25, rad));
    float ca = 0.008 * amt;
    vec3 col = vec3(
      textureLod(u_inputTex, mirrorUVFx(ruv + vec2(ca, 0.0)), 0.0).r,
      textureLod(u_inputTex, ruv, 0.0).g,
      textureLod(u_inputTex, mirrorUVFx(ruv - vec2(ca, 0.0)), 0.0).b
    );
    // Dark fracture core + crisp white glass glint
    col = mix(col, vec3(0.04, 0.06, 0.09), crack * 0.72 * clamp(amt, 0.0, 1.0));
    col += vec3(0.82, 0.96, 1.0) * pow(crack, 3.0) * 0.75 * amt;
    fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    return;
`,
  27: `
    // 27: script / Zyper Dynamic Curved Barrel-Arc Cinema Letterbox Matte
    vec2 c = uv - 0.5;
    float curve = 0.075 * amt * (c.x * c.x * 4.0);
    float barH = 0.095 * clamp(amt, 0.0, 1.35) + curve;
    float inside = smoothstep(barH, barH + 0.006, uv.y) * smoothstep(barH, barH + 0.006, 1.0 - uv.y);
    vec2 bUv = 0.5 + c * (1.0 + 0.08 * amt * dot(c, c));
    vec3 col = textureLod(u_inputTex, clamp(bUv, 0.0, 1.0), 0.0).rgb;
    float vig = smoothstep(0.95, 0.35, length(c));
    col *= mix(1.0, vig, 0.25 * clamp(amt, 0.0, 1.0));
    fragColor = vec4(col * inside, 1.0);
    return;
`,
  28: `
    // 28: rztrc Pop-Editorial Luminance-Masked Halftone Glow (strict 0.78+ specular threshold to preserve skin tone)
    vec3 base = textureLod(u_inputTex, uv, 0.0).rgb;
    vec3 glow = vec3(0.0);
    vec2 stepPx = px * (8.0 + 8.0 * amt);
    for (int x = -1; x <= 1; x++) {
      for (int y = -1; y <= 1; y++) {
        vec3 s = textureLod(u_inputTex, clamp(uv + vec2(float(x), float(y)) * stepPx, 0.0, 1.0), 0.0).rgb;
        glow += s * smoothstep(0.78, 0.98, dot(s, vec3(0.2126, 0.7152, 0.0722)));
      }
    }
    glow /= 9.0;
    float glowLuma = dot(glow, vec3(0.2126, 0.7152, 0.0722));
    vec2 dotGrid = fract(uv * u_resolution / 6.5) - 0.5;
    float dotMask = smoothstep(0.36, 0.22, length(dotGrid));
    vec3 mintHalo = glow * vec3(0.32, 0.82, 0.74) * (0.65 + 0.40 * dotMask * smoothstep(0.06, 0.36, glowLuma));
    vec3 outCol = base + mintHalo * amt * (0.70 + 0.35 * u_beatPulse);
    outCol = outCol / (1.0 + max(vec3(0.0), outCol - 0.90) * 1.35);
    fragColor = vec4(clamp(outCol, 0.0, 1.0), 1.0);
    return;
`,
  29: `
    // 29: rztrc 3D Floating Starfield Cards (u_intensity < 0.78 = 1 crisp panoramic card below "Retro"; >= 0.78 = 2 full-height dual-source stacked cards)
    float t = u_time * (0.75 + u_speed * 0.45);
    vec3 bg = mix(vec3(0.012, 0.028, 0.095), vec3(0.032, 0.075, 0.19), 1.0 - length(uv - 0.5));
    vec2 starCell = floor(uv * vec2(76.0, 44.0));
    vec2 starLocal = fract(uv * vec2(76.0, 44.0)) - 0.5;
    float starSeed = hash12(starCell);
    if (starSeed > 0.952) {
      float twinkle = 0.55 + 0.45 * sin(u_time * 4.5 + starSeed * 90.0);
      float starD = length(starLocal);
      bg += vec3(0.78, 0.94, 1.0) * smoothstep(0.20, 0.02, starD) * twinkle;
    }

    vec2 c = uv - 0.5;
    float tilt = sin(t * 0.8) * 0.028;
    float persp = 1.0 + c.x * (0.08 * sin(t * 0.6) + 0.05);
    vec2 puv = 0.5 + vec2(c.x, c.y * persp + c.x * tilt) + vec2(0.0, sin(t * 1.0) * 0.008);

    vec3 outCol = bg;
    if (u_intensity < 0.78) {
      float xMin = 0.08;
      float xMax = 0.92;
      float yMin = 0.10;
      float yMax = 0.56;
      vec2 boxUv = vec2((puv.x - xMin) / (xMax - xMin), (puv.y - yMin) / (yMax - yMin));
      float dEdge = max(max(-boxUv.x, boxUv.x - 1.0), max(-boxUv.y, boxUv.y - 1.0));
      if (dEdge <= 0.0) {
        vec2 sampleUv = vec2(boxUv.x, 0.14 + boxUv.y * 0.72);
        float ca = 0.002 + 0.003 * u_beatPulse;
        vec3 cardCol = vec3(
          textureLod(u_inputTex, clamp(sampleUv + vec2(ca, 0.0), 0.0, 1.0), 0.0).r,
          textureLod(u_inputTex, clamp(sampleUv, 0.0, 1.0), 0.0).g,
          textureLod(u_inputTex, clamp(sampleUv - vec2(ca, 0.0), 0.0, 1.0), 0.0).b
        );
        float border = smoothstep(-0.012, 0.0, dEdge);
        vec3 borderCol = mix(vec3(0.86, 0.98, 1.0), vec3(0.42, 0.96, 0.92), boxUv.x);
        outCol = mix(cardCol, borderCol, border * 0.9);
      } else if (dEdge < 0.035) {
        float halo = exp(-dEdge * 85.0);
        outCol += vec3(0.32, 0.86, 1.0) * halo * 0.55;
      }
    } else {
      for (int panel = 0; panel < 2; panel++) {
        float yMin = panel == 0 ? 0.07 : 0.52;
        float yMax = panel == 0 ? 0.46 : 0.92;
        float xMin = panel == 0 ? 0.09 : 0.07;
        float xMax = panel == 0 ? 0.93 : 0.91;
        vec2 boxUv = vec2((puv.x - xMin) / (xMax - xMin), (puv.y - yMin) / (yMax - yMin));
        float dEdge = max(max(-boxUv.x, boxUv.x - 1.0), max(-boxUv.y, boxUv.y - 1.0));
        if (dEdge <= 0.0) {
          vec2 sampleUv = panel == 1
            ? vec2(boxUv.x, 0.505 + boxUv.y * 0.49)
            : vec2(boxUv.x, 0.005 + boxUv.y * 0.49);
          float ca = 0.002 + 0.004 * u_beatPulse;
          vec3 cardCol = vec3(
            textureLod(u_inputTex, clamp(sampleUv + vec2(ca, 0.0), 0.0, 1.0), 0.0).r,
            textureLod(u_inputTex, clamp(sampleUv, 0.0, 1.0), 0.0).g,
            textureLod(u_inputTex, clamp(sampleUv - vec2(ca, 0.0), 0.0, 1.0), 0.0).b
          );
          float border = smoothstep(-0.014, 0.0, dEdge);
          vec3 borderGlow = mix(vec3(0.82, 0.98, 1.0), vec3(1.0, 0.52, 0.82), boxUv.x);
          outCol = mix(cardCol, borderGlow, border * 0.85);
        } else if (dEdge < 0.036) {
          float halo = exp(-dEdge * 80.0);
          vec3 haloCol = mix(vec3(0.28, 0.86, 1.0), vec3(0.98, 0.42, 0.78), clamp(boxUv.x, 0.0, 1.0));
          outCol += haloCol * halo * (0.45 + 0.25 * u_beatPulse);
        }
      }
    }
    fragColor = vec4(clamp(outCol, 0.0, 1.0), 1.0);
    return;
`,
  30: `
    // 30: Gio AMV Alternating Warp Bend Shake (+15 -> -5 -> +5 -> -3 eased on troughs) + 110% Edge-Crop Transform
    float t = u_time * (2.6 + u_speed * 2.4);
    float rawWave = sin(t * 3.14159);
    // Ease only negative keyframes at beat midpoints (Gio AMV alternating bounce rule)
    float easedWave = rawWave < 0.0 ? -pow(-rawWave, 1.35) * 0.65 : rawWave;
    float bend = (easedWave * 0.14 + u_beatPulse * 0.24) * amt;
    // Post-warp Transform Scale = 110% (1 / 1.10 = 0.909) crops pinched black edges cleanly!
    vec2 c = (uv - 0.5) * 0.909;
    float bendOffset = bend * (1.0 - 4.0 * c.y * c.y) * c.x + bend * 0.45 * (c.x * c.x - 0.25);
    vec2 wuv = mirrorUVFx(0.5 + c + vec2(bendOffset, bend * 0.35 * c.x * c.y));
    fragColor = vec4(textureLod(u_inputTex, wuv, 0.0).rgb, 1.0);
    return;
`,
  31: `
    // 31: Koki S_WarpPuddle Shake (Frequency = 1.0, decaying Amplitude -> 0 on beats, randomized Phase Start)
    float phaseSeed = floor(u_time * 1.5) * 2.17;
    float amp = (0.012 + 0.036 * u_beatPulse) * amt;
    vec2 c = uv - 0.5;
    float r = length(c);
    // Frequency = 1.0 single smooth liquid wave across frame
    float wave = sin(r * 6.28318 - u_time * (3.5 + u_speed * 2.5) + phaseSeed);
    vec2 dir = r > 1e-4 ? c / r : vec2(1.0, 0.0);
    vec2 puv = mirrorUVFx(uv + dir * wave * amp * smoothstep(0.0, 0.35, r));
    fragColor = vec4(textureLod(u_inputTex, puv, 0.0).rgb, 1.0);
    return;
`,
  32: `
  // 32: Gio AMV / Wizzy AE / Ryzen DFM 2D Adjustment-Layer Circular X/Y Shake + Damped Swing + Secondary Scale + Velocity Blur
  // Strictly 2D space (never 3D on shake adjustment layers!) with mirrored Motion Tile edges
  float omega = (2.1 + u_speed * 1.9) * 3.14159;
  float t = u_time;
  float amp = (0.010 + 0.022 * u_beatPulse) * amt;
  // Separate X & Y in 90-degree phase quadrature (Y peaks at X/beat midpoint -> silky circular/elliptical orbit!)
  vec2 offset = vec2(sin(t * omega), -cos(t * omega) * 0.72) * amp;
  vec2 vel = vec2(cos(t * omega), sin(t * omega) * 0.72) * amp * 0.55;
  // Alternating damped rotation swing (+deg -> -deg) + secondary scale breath (1.05 -> 1.00)
  float swingRaw = sin(t * omega * 0.5 + 0.4);
  float swing = (swingRaw < 0.0 ? -pow(-swingRaw, 1.25) : swingRaw) * (0.028 + 0.032 * u_beatPulse) * amt;
  float secScale = 1.0 + (0.035 + 0.055 * u_beatPulse) * amt;
  vec2 c = (uv - 0.5 - offset) / secScale;
  float ca = cos(swing);
  float sa = sin(swing);
  vec2 rc = vec2(c.x * 1.7778 * ca - c.y * sa, c.x * 1.7778 * sa + c.y * ca);
  rc.x /= 1.7778;
  vec2 baseUv = mirrorUVFx(0.5 + rc);
  vec3 acc = vec3(0.0);
  for (int i = 0; i < 6; i++) {
    float f = (float(i) / 5.0) - 0.5;
    acc += textureLod(u_inputTex, mirrorUVFx(baseUv + vel * f), 0.0).rgb;
  }
  fragColor = vec4(acc / 6.0, 1.0);
`,
  33: `
    // 33: rztrc V2 Pitch-Dark Starfield Bokeh Void + True 3D Trapezoid Single Card (< 0.78) & Hinged Zooming Dual Split-Cards (>= 0.78)
    // Note: in EFFECT_PASS_FRAG, uv.y = 0 is BOTTOM of screen and uv.y = 1 is TOP of screen!
    vec3 bg = mix(vec3(0.010, 0.014, 0.026), vec3(0.020, 0.028, 0.048), smoothstep(0.0, 0.9, 1.0 - length(uv - 0.5)));

    // Multi-scale soft circular out-of-focus bokeh stars matching ORIG 06.40s & 07.15s
    for (int layer = 0; layer < 2; layer++) {
      vec2 grid = layer == 0 ? vec2(30.0, 17.0) : vec2(58.0, 33.0);
      vec2 cell = floor(uv * grid);
      vec2 local = fract(uv * grid) - 0.5;
      float seed = hash12(cell + float(layer) * 37.0);
      float thresh = layer == 0 ? 0.90 : 0.945;
      if (seed > thresh) {
        vec2 jit = (vec2(hash12(cell + 4.1), hash12(cell + 9.7)) - 0.5) * 0.52;
        float d = length(local - jit);
        float rad = layer == 0 ? (0.14 + 0.10 * fract(seed * 31.0)) : 0.11;
        float twk = 0.55 + 0.45 * sin(u_time * 3.2 + seed * 80.0);
        bg += vec3(0.82, 0.90, 1.0) * smoothstep(rad, rad * 0.12, d) * twk * (layer == 0 ? 0.52 : 0.72);
      }
    }

    vec3 outCol = bg;
    if (u_intensity < 0.78) {
      // Single panoramic 3D card below "Retro" (ORIG 06.40s & 20.05s):
      // Backward-tilted trapezoid: bottom (uv.y=0.12) wider (halfW=0.415), top (uv.y=0.485) narrower (halfW=0.352)
      float yMin = 0.12;
      float yMax = 0.485;
      float boxY = (uv.y - yMin) / (yMax - yMin);
      float halfW = mix(0.415, 0.352, clamp(boxY, -0.2, 1.2));
      float boxX = (uv.x - 0.5) / (halfW * 2.0) + 0.5;
      float dEdge = max(max(-boxX, boxX - 1.0), max(-boxY, boxY - 1.0));
      if (dEdge <= 0.0) {
        vec2 sampleUv = vec2(boxX, 0.13 + boxY * 0.74);
        vec3 cardCol = textureLod(u_inputTex, clamp(sampleUv, 0.0, 1.0), 0.0).rgb;
        float border = max(
          smoothstep(0.013, 0.0, min(boxX, 1.0 - boxX)),
          smoothstep(0.022, 0.0, min(boxY, 1.0 - boxY))
        );
        vec3 borderCol = vec3(0.92, 0.99, 1.0);
        outCol = mix(cardCol, borderCol, border * 0.95);
      } else if (dEdge < 0.032) {
        float halo = exp(-dEdge * 95.0);
        outCol += vec3(0.52, 0.88, 1.0) * halo * 0.48;
      }
    } else {
      // Dual split-cards (ORIG 07.15s -> 07.52s & 20.80s):
      // Deterministic smooth zoom across [6.90s..7.62s] in both Pass 1 & Pass 2 + subtle -1.5 deg tilt + inward-hinged 3D trapezoid!
      float passTime = mod(u_time, 13.6);
      float cardProg = clamp((passTime - 6.90) / 0.72, 0.0, 1.0);
      float zoomGrow = mix(0.94, 1.08, smoothstep(0.0, 1.0, cardProg));
      vec2 c = (uv - 0.5) / zoomGrow;
      float ang = -0.024; // subtle -1.4 deg tilt matching ORIG 07.15s
      float ca = cos(ang);
      float sa = sin(ang);
      vec2 rc = vec2(c.x * 1.7778 * ca - c.y * sa, c.x * 1.7778 * sa + c.y * ca);
      rc.x /= 1.7778;
      vec2 puv = 0.5 + rc;

      for (int panel = 0; panel < 2; panel++) {
        // panel 0 = bottom card (courtyard), panel 1 = top card (Maomao singing lips)
        float yMin = panel == 0 ? 0.065 : 0.505;
        float yMax = panel == 0 ? 0.462 : 0.945;
        float boxY = (puv.y - yMin) / (yMax - yMin);
        // Top card tapers inward toward seam (top 0.395 -> bottom 0.362); bottom card flares outward from seam (bottom 0.388 <- top 0.362)
        float halfW = panel == 1
          ? mix(0.362, 0.395, clamp(boxY, -0.2, 1.2))
          : mix(0.388, 0.362, clamp(boxY, -0.2, 1.2));
        float boxX = (puv.x - 0.5) / (halfW * 2.0) + 0.5;
        float dEdge = max(max(-boxX, boxX - 1.0), max(-boxY, boxY - 1.0));
        if (dEdge <= 0.0) {
          vec2 sampleUv = panel == 1
            ? vec2(boxX, 0.505 + boxY * 0.49)
            : vec2(boxX, 0.005 + boxY * 0.49);
          vec3 cardCol = textureLod(u_inputTex, clamp(sampleUv, 0.0, 1.0), 0.0).rgb;
          float border = max(
            smoothstep(0.015, 0.0, min(boxX, 1.0 - boxX)),
            smoothstep(0.024, 0.0, min(boxY, 1.0 - boxY))
          );
          vec3 borderGlow = mix(vec3(0.86, 1.0, 0.96), vec3(0.96, 1.0, 1.0), boxY);
          outCol = mix(cardCol, borderGlow, border * 0.96);
        } else if (dEdge < 0.032) {
          float halo = exp(-dEdge * 90.0);
          outCol += vec3(0.45, 0.96, 0.88) * halo * 0.46;
        }
      }
    }
    fragColor = vec4(clamp(outCol, 0.0, 1.0), 1.0);
    return;
`,
  34: `
    // 34: Beat Dip (rhythmic drop to true black, or one smooth dip across the effect)
    float dip = u_beatReactive == 1
      ? smoothstep(0.12, 0.5, u_beatPulse)
      : smoothstep(0.0, 0.45, u_fxPhase) * (1.0 - smoothstep(0.55, 1.0, u_fxPhase));
    float keep = 1.0 - dip * clamp(u_intensity * 1.25, 0.0, 1.0);
    fragColor = vec4(textureLod(u_inputTex, uv, 0.0).rgb * keep, 1.0);
    return;
`,
  35: `
    // 35: Hit Flash (exposure burst that decays over the effect)
    float left = 1.0 - u_fxPhase;
    float k = u_intensity * left * left;
    vec3 col = textureLod(u_inputTex, uv, 0.0).rgb;
    fragColor = vec4(clamp(col * (1.0 + 4.5 * k) + 0.09 * k, 0.0, 1.0), 1.0);
    return;
`,
  36: `
    // 36: Hit Blur (defocus that resolves over the effect), golden-angle disc
    float left = 1.0 - u_fxPhase;
    float radius = u_intensity * left * left * 0.11;
    if (radius < 0.0008) {
      fragColor = textureLod(u_inputTex, uv, 0.0);
      return;
    }
    vec2 toUv = vec2(u_resolution.y / max(1.0, u_resolution.x), 1.0) * radius;
    float turn = hash12(gl_FragCoord.xy) * 6.28318;
    vec3 acc = vec3(0.0);
    float wSum = 0.0;
    for (int i = 0; i < 72; i++) {
      float f = (float(i) + 0.5) / 72.0;
      float a = float(i) * 2.39996 + turn;
      float w = exp(-2.2 * f);
      acc += textureLod(u_inputTex, mirrorUVFx(uv + vec2(cos(a), sin(a)) * sqrt(f) * toUv), 0.0).rgb * w;
      wSum += w;
    }
    fragColor = vec4(acc / wSum, 1.0);
    return;
`,
  37: `
    // 37: Rush Blur (zoom blur that builds into a cut)
    float reach = u_intensity * u_fxPhase * u_fxPhase * 0.6;
    float shift = hash12(gl_FragCoord.xy);
    vec3 acc = vec3(0.0);
    for (int i = 0; i < 40; i++) {
      float f = (float(i) + shift) / 40.0;
      acc += textureLod(u_inputTex, 0.5 + (uv - 0.5) * (1.0 - reach * f), 0.0).rgb;
    }
    fragColor = vec4(acc / 40.0, 1.0);
    return;
`,
  38: `
    // 38: Floor Shade (v_uv.y is 1 at the top)
    float down = smoothstep(0.3, 1.08, 1.0 - uv.y);
    fragColor = vec4(textureLod(u_inputTex, uv, 0.0).rgb * (1.0 - 0.45 * u_intensity * down), 1.0);
    return;
`,
  39: `
    // 39: Frame Tear (rows torn sideways, edges burning white-blue)
    float seed = floor(u_time * 30.0 + 0.5);
    float jag = (hash12(vec2(floor(uv.y * 240.0), seed)) - 0.5) * 0.026 * u_intensity;
    vec2 tuv = vec2(uv.x + jag, uv.y);
    vec3 col = textureLod(u_inputTex, mirrorUVFx(tuv), 0.0).rgb;
    float burn = 0.0;
    float halo = 0.0;
    for (int i = -10; i <= 10; i++) {
      float f = float(i) / 10.0;
      burn += edgeAt(tuv + vec2(f * 0.016, 0.0), 2.0) * (1.0 - 0.8 * abs(f));
      halo += edgeAt(uv + vec2(f * 0.03, sin(f * 9.0) * 0.03), 6.0);
    }
    burn = smoothstep(0.6, 5.0, burn);
    halo = smoothstep(2.0, 14.0, halo);
    col = col * (1.0 - 0.3 * u_intensity) + (vec3(0.86, 0.90, 1.12) * burn * 1.2 + vec3(0.34, 0.38, 0.85) * halo * 0.55) * u_intensity;
    fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    return;
`,
  40: `
    // 40: Frame Invert (cold white negative: soft greys, dark where the picture has edges)
    float seed = floor(u_time * 30.0 + 0.5);
    float jag = (hash12(vec2(floor(uv.y * 240.0), seed)) - 0.5) * 0.03 * u_intensity;
    vec2 tuv = vec2(uv.x + jag, uv.y);
    vec3 src = textureLod(u_inputTex, mirrorUVFx(tuv), 0.0).rgb;
    float burn = 0.0;
    for (int i = -8; i <= 8; i++) {
      float f = float(i) / 8.0;
      burn += edgeAt(tuv + vec2(f * 0.018, 0.0), 2.5) * (1.0 - 0.7 * abs(f));
    }
    burn = smoothstep(0.5, 4.6, burn);
    float tone = 1.0 - 0.26 * smoothstep(0.1, 0.9, dot(src, vec3(0.3, 0.55, 0.15)));
    vec3 cold = mix(vec3(0.80, 0.82, 0.89), vec3(1.0), smoothstep(0.72, 1.0, tone)) - burn * vec3(0.87, 0.86, 0.80);
    fragColor = vec4(mix(src, clamp(cold, 0.02, 1.0), clamp(u_intensity * 1.15, 0.0, 1.0)), 1.0);
    return;
`,
  41: `
    // 41: Frame Smear (slanted smear with colour fringes, clearing over the effect)
    float left = 1.0 - u_fxPhase;
    float reach = u_intensity * left * 0.34;
    vec2 dir = normalize(vec2(1.0, 0.62)) * vec2(u_resolution.y / max(1.0, u_resolution.x), 1.0) * reach;
    float shift = hash12(gl_FragCoord.xy);
    vec3 acc = vec3(0.0);
    for (int i = 0; i < 40; i++) {
      float f = (float(i) + shift) / 40.0 - 0.5;
      vec2 q = uv + dir * f;
      acc.r += textureLod(u_inputTex, mirrorUVFx(q - dir * 0.09), 0.0).r;
      acc.g += textureLod(u_inputTex, mirrorUVFx(q + dir * 0.09), 0.0).g;
      acc.b += textureLod(u_inputTex, mirrorUVFx(q - dir * 0.13), 0.0).b;
    }
    fragColor = vec4(acc / 40.0, 1.0);
    return;
`,
  42: `
    // 42: Cold Flash (highlights turn icy cyan)
    vec3 src = textureLod(u_inputTex, uv, 0.0).rgb;
    vec3 ice = src * vec3(0.56, 0.95, 1.05) + vec3(0.0, 0.03, 0.05) * src.r;
    fragColor = vec4(clamp(mix(src, ice, clamp(u_intensity, 0.0, 1.0)), 0.0, 1.0), 1.0);
    return;
`,
  43: `
    // 43: Frame Burst (black frame, the picture's bright edges flying out of the centre)
    float shift = hash12(gl_FragCoord.xy) * 0.6;
    float acc = 0.0;
    for (int i = 0; i < 36; i++) {
      float f = (float(i) + shift) / 36.0;
      vec2 q = 0.5 + (uv - 0.5) * (1.0 - 0.30 * f) * 0.8;
      acc += smoothstep(0.3, 1.2, edgeAt(q, 3.0)) * (1.0 - 0.6 * f);
    }
    acc = smoothstep(0.05, 0.6, acc / 16.0);
    vec3 star = mix(vec3(0.22, 0.26, 0.75), vec3(0.95, 0.97, 1.0), acc) * acc;
    fragColor = vec4(mix(textureLod(u_inputTex, uv, 0.0).rgb, star, clamp(u_intensity * 1.2, 0.0, 1.0)), 1.0);
    return;
`,
  44: `
    // 44: Warp Hit (the picture lands bent and rippling, then settles)
    float left = 1.0 - u_fxPhase;
    fragColor = vec4(warpPicture(uv, u_intensity * left * left), 1.0);
    return;
`,
  45: `
    // 45: Warp Rush (the same warp building into a cut)
    fragColor = vec4(warpPicture(uv, u_intensity * u_fxPhase * u_fxPhase), 1.0);
    return;
`,
  46: `
    // 46: Shard Burst (bright slivers thrown across the picture from the right)
    vec3 col = textureLod(u_inputTex, uv, 0.0).rgb;
    vec2 asp = vec2(u_resolution.x / max(1.0, u_resolution.y), 1.0);
    float left = 1.0 - u_fxPhase;
    float seed = floor(u_time * 0.7);
    vec3 light = vec3(0.0);
    for (int s = 0; s < 3; s++) {
      float size = 6.0 + float(s) * 4.5;
      vec2 p = uv * asp - vec2(0.55, -0.3) * u_fxPhase * (1.5 - 0.35 * float(s));
      vec2 cell = floor(p * size);
      for (int k = 0; k < 9; k++) {
        vec2 id = cell + vec2(float(k % 3) - 1.0, float(k / 3) - 1.0);
        float n = hash12(id + seed * 7.0 + float(s) * 31.0);
        vec2 at = (id + vec2(hash12(id + 3.1), hash12(id + 8.7))) / size;
        float dense = smoothstep(0.35, 1.0, at.x / asp.x) * (0.25 + 0.75 * left) * left * 1.5;
        if (n > dense) continue;
        float a = (hash12(id + 5.5) - 0.5) * 1.5 + 0.95;
        vec2 d = p - at;
        d = vec2(cos(a) * d.x + sin(a) * d.y, -sin(a) * d.x + cos(a) * d.y) * size;
        float len = 0.14 + 0.32 * hash12(id + 1.7);
        float g = length(vec2(max(abs(d.x) - len, 0.0), d.y));
        float core = smoothstep(0.17 * (1.0 - 0.8 * abs(d.x) / (len + 0.05)), 0.0, abs(d.y)) * step(abs(d.x), len);
        light += vec3(1.0, 1.0, 1.0) * core + vec3(0.42, 0.34, 1.0) * exp(-g * 9.0) * 0.6;
      }
    }
    light += vec3(0.5, 0.42, 1.0) * pow(max(0.0, 1.0 - length((uv - vec2(1.0, 0.55)) * asp) / 1.1), 2.0) * left * left * 2.2;
    fragColor = vec4(1.0 - (1.0 - col) * (1.0 - clamp(light * u_intensity, 0.0, 1.0)), 1.0);
    return;
`,
  47: `
    // 47: Ink Reveal (colour bursts out of a grey picture through a growing torn blob)
    float reach = 0.32 + 0.74 * (1.0 - exp(-6.0 * u_speed * u_fxPhase)) + smoothstep(0.8, 1.0, u_fxPhase) * 0.5;
    fragColor = vec4(mix(textureLod(u_inputTex, uv, 0.0).rgb, inkPicture(uv, reach), min(1.0, u_intensity * 1.12)), 1.0);
    return;
`,
  48: `
    // 48: Ink Close (the blob shrinks back into the middle and leaves grey)
    float reach = 1.22 - 0.85 * pow(u_fxPhase, 2.2 / max(0.1, u_speed));
    fragColor = vec4(mix(textureLod(u_inputTex, uv, 0.0).rgb, inkPicture(uv, reach), min(1.0, u_intensity * 1.12)), 1.0);
    return;
`,
  49: `
    // 49: Heat Reveal (a grey picture takes fire: bright areas get their colour first)
    float gone = 1.0 - pow(1.0 - u_fxPhase, 3.6 * u_speed);
    float left = 1.0 - gone;
    vec2 lag = vec2(-0.085, 0.075) * left * left * u_intensity;
    vec3 src = textureLod(u_inputTex, uv, 0.0).rgb;
    vec3 ghost = textureLod(u_inputTex, mirrorUVFx(uv + lag), 0.0).rgb;
    float heat = 0.0;
    float echo = 0.0;
    for (int i = 0; i < 12; i++) {
      float turn = float(i) * 2.39996;
      vec2 o = vec2(cos(turn) * 0.5625, sin(turn)) * 0.05 * sqrt((float(i) + 0.5) / 12.0);
      heat += dot(textureLod(u_inputTex, mirrorUVFx(uv + o), 0.0).rgb, vec3(0.5, 0.35, 0.15)) / 12.0;
      echo += dot(textureLod(u_inputTex, mirrorUVFx(uv + lag + o), 0.0).rgb, vec3(0.5, 0.35, 0.15)) / 12.0;
    }
    float at = mix(0.46, -0.24, gone) + 0.1 * (length((uv - vec2(0.55, 0.35)) * vec2(1.2, 1.0)) - 0.3) * left;
    float k = smoothstep(at, at + 0.2, heat);
    float kg = smoothstep(at, at + 0.16, echo);
    vec3 col = mix(drained(src), fringed(src, clamp((1.0 - smoothstep(at + 0.1, at + 0.36, heat)) * 0.9 * min(1.0, left * 1.8), 0.0, 1.0)), k);
    col = max(col, fringed(ghost, 0.8) * kg * min(1.0, left * 1.4) * 0.72);
    fragColor = vec4(mix(src, col, min(1.0, u_intensity * 1.12)), 1.0);
    return;
`,
  50: `
    // 50: Line Glow (every contour lights up as thin glowing line art, then fades)
    float on = u_intensity * smoothstep(0.0, 0.1, u_fxPhase) * (1.0 - smoothstep(0.38, 1.0, u_fxPhase));
    float dot1 = u_resolution.y / 1080.0;
    vec3 src = textureLod(u_inputTex, uv, 0.0).rgb;
    float core = smoothstep(0.08, 0.34, edgeAt(uv, 2.0 * dot1));
    float near = 0.0;
    float wide = 0.0;
    for (int i = 0; i < 28; i++) {
      float f = (float(i) + 0.5) / 28.0;
      float turn = float(i) * 2.39996;
      near += smoothstep(0.04, 0.24, edgeAt(uv + vec2(cos(turn), sin(turn)) * f * 22.0 * dot1 / u_resolution, 2.4 * dot1)) * (1.0 - f) / 14.0;
    }
    // The far halo reads one diagonal per step: half the texture reads, no visible difference
    for (int i = 0; i < 88; i++) {
      float f = (float(i) + 0.5) / 88.0;
      float turn = float(i) * 2.39996;
      vec2 q = uv + vec2(cos(turn), sin(turn)) * f * 104.0 * dot1 / u_resolution;
      vec2 o = vec2(3.0, i % 2 == 0 ? 3.0 : -3.0) * dot1 / u_resolution;
      wide += smoothstep(0.04, 0.26, length(textureLod(u_inputTex, mirrorUVFx(q + o), 0.0).rgb - textureLod(u_inputTex, mirrorUVFx(q - o), 0.0).rgb)) * (1.0 - f) / 44.0;
    }
    float bright = max(src.r, max(src.g, src.b));
    vec3 lit = src * vec3(0.66, 0.5, 0.39) + vec3(0.38, 0.05, 0.03) * near + vec3(1.65, 0.06, 0.0) * wide + vec3(0.5) * core * (0.5 + 0.5 * bright);
    fragColor = vec4(clamp(mix(src, lit, clamp(on, 0.0, 1.0)), 0.0, 1.0), 1.0);
    return;
`,
  51: `
    // 51: Fade Black (sinks into black, the bottom first)
    float s = clamp(1.0 - u_fxPhase * (1.0 + 0.45 * (1.0 - uv.y) * (1.0 - u_fxPhase)), 0.0, 1.0);
    fragColor = vec4(textureLod(u_inputTex, uv, 0.0).rgb * mix(1.0, s, min(1.0, u_intensity)), 1.0);
    return;
`,
  52: `
    // 52: Whip Out (everything rushes off sideways in long streaks)
    float rush = u_intensity * u_fxPhase * u_fxPhase;
    float shift = hash12(gl_FragCoord.xy);
    float drift = 0.9 * rush * u_fxPhase;
    vec3 acc = vec3(0.0);
    for (int i = 0; i < 48; i++) {
      float f = (float(i) + shift) / 48.0 - 0.5;
      acc += textureLod(u_inputTex, mirrorUVFx(uv + vec2(drift + f * 1.5 * rush, 0.0)), 0.0).rgb;
    }
    fragColor = vec4(acc / 48.0, 1.0);
    return;
`,
  53: `
    // 53: Blood Rush (red pours through the bright parts from the left edge to the middle, then drains)
    vec3 src = textureLod(u_inputTex, uv, 0.0).rgb;
    float lum = dot(src, vec3(0.3, 0.55, 0.15));
    float go = smoothstep(0.08, 0.34, u_fxPhase);
    float later = smoothstep(0.28, 0.46, u_fxPhase);
    float force = smoothstep(0.02, 0.22, u_fxPhase) * (1.0 - smoothstep(0.36, 0.86, u_fxPhase));
    vec2 c = (uv - vec2(mix(-0.02, 0.36, go), mix(0.75, 0.52, go))) * vec2(1.6, 1.0);
    float near = exp(-dot(c, c) / mix(0.09, 0.34, go));
    float k = clamp(u_intensity * force * near * 1.9 * smoothstep(0.26, 0.5, lum), 0.0, 1.0);
    vec3 red = vec3(lum * 0.7 + 0.42, lum * lum * mix(0.16, 0.6, later), lum * lum * mix(0.03, 0.38, later));
    fragColor = vec4(mix(src, red, k), 1.0);
    return;
`,
  54: `
    // 54: Cut Fringe (the red and blue plates slip against green in five steps, for the frames around a cut)
    float at = floor(u_fxPhase * 5.0 * u_speed + 0.25);
    // Red x, y and blue x, y in px at 1080p, right and down
    vec4 slip = at < 1.0 ? vec4(5.0, -2.0, 8.0, -4.0)
      : at < 2.0 ? vec4(3.0, -1.0, 4.5, -2.0)
      : at < 3.0 ? vec4(0.0)
      : at < 4.0 ? vec4(-7.0, 0.0, 1.5, 0.0)
      : at < 5.0 ? vec4(-3.0, 0.0, -1.5, 0.0) : vec4(0.0);
    // A plate further right is read further left; uv runs upwards
    slip *= vec4(-1.0, 1.0, -1.0, 1.0) * amt * u_resolution.y / 1080.0;
    float red = textureLod(u_inputTex, mirrorUVFx(uv + slip.xy * px), 0.0).r;
    float blue = textureLod(u_inputTex, mirrorUVFx(uv + slip.zw * px), 0.0).b;
    fragColor = vec4(red, textureLod(u_inputTex, uv, 0.0).g, blue, 1.0);
    return;
`,
  55: `
    // 55: Side Defocus (the left and right edge out of focus, the middle untouched)
    float dot1 = min(u_resolution.x, u_resolution.y) / 1080.0;
    float side = min(uv.x, 1.0 - uv.x) * u_resolution.x / dot1;
    float radius = 12.0 * amt * (1.0 - smoothstep(120.0, 220.0, side));
    if (radius < 0.5) {
      fragColor = vec4(textureLod(u_inputTex, uv, 0.0).rgb, 1.0);
      return;
    }
    // Even disc of 16 opposite pairs, so the picture cannot shift; the small turn per pixel hides the pattern
    float jitter = hash12(gl_FragCoord.xy) * 0.4;
    vec3 acc = vec3(0.0);
    for (int i = 0; i < 16; i++) {
      float turn = float(i) * 1.19998 + jitter;
      vec2 o = vec2(cos(turn), sin(turn)) * sqrt((float(i) + 0.5) / 16.0) * radius * dot1 * px;
      acc += textureLod(u_inputTex, mirrorUVFx(uv + o), 0.0).rgb + textureLod(u_inputTex, mirrorUVFx(uv - o), 0.0).rgb;
    }
    fragColor = vec4(acc / 32.0, 1.0);
    return;
`,
  56: `
    // 56: Row Shred (black frame, the light parts left as thin lines torn sideways)
    float dot1 = u_resolution.y / 1080.0;
    vec2 at = vec2(uv.x, 1.0 - uv.y) * u_resolution / dot1;
    float seed = floor(u_time * 30.0 * u_speed + 0.5);
    vec3 torn = vec3(0.0);
    // Two copies one px apart, each torn its own way: white where they meet, thin lines where one flies out alone
    for (int i = 0; i < 2; i++) {
      float y = at.y + float(i);
      float row = floor(y / 2.0);
      vec2 id = vec2(row + float(i) * 613.0, seed);
      float shift = (hash12(id) + hash12(id + 0.37) - 1.0) * 110.0;
      // Read in dashes, so small dust becomes short lines
      float dash = 5.0 + 23.0 * pow(hash12(id + 5.1), 2.0);
      float cell = floor((at.x - shift) / dash);
      vec2 q = vec2((cell + 0.5) * dash, u_resolution.y / dot1 - (row + 0.5) * 2.0);
      vec3 src = textureLod(u_inputTex, mirrorUVFx(q * dot1 * px), 0.0).rgb;
      // Yellow, red and cyan keep their colour (purer than before), skin goes grey
      float chroma = max(src.r, max(src.g, src.b)) - min(src.r, min(src.g, src.b));
      float hue = (src.r - src.g) / max(src.r - src.b, 0.01);
      float keep = smoothstep(0.33, 0.5, chroma) * smoothstep(0.08, 0.16, abs(hue - 0.5));
      vec3 pure = 0.85 * smoothstep(0.15, 0.95, src + vec3(0.0, 0.25, 0.0) * max(0.0, src.b - src.r));
      // Leaning on blue keeps the shaded side of a face dark
      float light = dot(src, vec3(0.25, 0.3, 0.45));
      float n = hash12(vec2(cell, id.x + seed));
      float lit = smoothstep(0.0, 0.06, light + 0.45 * keep - 0.37 - 0.28 * n) * step(0.06, n);
      vec3 line = mix(vec3(0.95, 0.99, 0.98) * mix(light, 1.0, 0.2), pure, keep);
      vec3 dark = vec3(0.04, 0.11, 0.15) * light;
      torn += mix(dark, line, lit) * (0.28 + 0.62 * hash12(id + 2.3)) * (0.67 + 0.33 * sin(3.14159 * y));
    }
    torn *= 0.95 + 0.2 * cos(at.y * 1.0613) + 0.12 * cos(at.y * 1.5747);
    fragColor = vec4(mix(textureLod(u_inputTex, uv, 0.0).rgb, clamp(torn, 0.0, 1.0), min(amt, 1.0)), 1.0);
    return;
`,
  57: `
    // 57: Dot Lattice (small dots in a square lattice over the mid-tones: up quickly, fading over the last third)
    vec3 src = textureLod(u_inputTex, uv, 0.0).rgb;
    float tone = dot(src, vec3(0.299, 0.587, 0.114));
    // Two crossed waves, 10.5 px long at 1080p, y down
    vec2 at = vec2(uv.x, 1.0 - uv.y) * u_resolution * 1080.0 / u_resolution.y;
    // Like cheap print: the red dots sit a little low and the blue ones a little high, except on blue tones
    vec3 y = at.y - vec3(2.3, 0.0, -1.7) * smoothstep(0.4, 0.55, src.r / max(src.b, 0.01));
    vec3 a = cos((at.x * 0.866 - y * 0.5) * 0.5984);
    vec3 b = cos((at.x * 0.5878 + y * 0.809) * 0.5984) * 0.5;
    // Light dots where it is dark, dark dots where it is light
    vec3 s = a + b * (1.0 + a * mix(0.8, -0.4, smoothstep(0.1, 0.4, tone)));
    // Blacks, burnt-out highlights and vivid greens stay clean
    float green = (src.g - max(src.r, src.b)) / max(src.g, 0.01);
    float mid = smoothstep(0.07, 0.16, tone) * (1.0 - smoothstep(0.45, 0.9, tone)) * (1.0 - smoothstep(0.05, 0.2, green));
    float rise = 1.0 - 0.56 * pow(max(0.0, 1.0 - 4.5 * u_speed * u_fxPhase), 2.0);
    float fall = min(1.1 - 0.45 * u_fxPhase, 1.9 * (1.0 - u_fxPhase));
    // The same step in red, green and blue, so colours keep their hue
    fragColor = vec4(clamp(src + tone * s * mid * 0.27 * amt * min(rise, fall), 0.0, 1.0), 1.0);
    return;
`,
  58: `
    // 58: Tape Bleed (blue lags behind along the row, fibres in the light parts, new ones 12 times a second)
    float dot1 = u_resolution.y / 1080.0;
    float step1 = dot1 / u_resolution.x;
    vec2 at = vec2(uv.x, 1.0 - uv.y) * u_resolution / dot1;
    // Thin lines lose their hard edge along the row
    vec3 src = vec3(0.0);
    for (int i = -2; i <= 2; i++) src += textureLod(u_inputTex, mirrorUVFx(uv + vec2(float(i) * 0.9 * step1, 0.0)), 0.0).rgb * (3.0 - abs(float(i)));
    src /= 9.0;
    // What was there a moment ago against what is there now, both softened
    float drift = 0.0;
    float sum = 0.0;
    for (int i = -6; i <= 6; i++) {
      float f = float(i) * 0.4;
      float g = exp(-0.5 * f * f);
      float row = float((i + 6) % 3 - 1) * 5.0 * dot1 * px.y;
      drift += g * (textureLod(u_inputTex, mirrorUVFx(uv + vec2((f * 14.0 - 34.0) * step1, row)), 0.0).b - textureLod(u_inputTex, mirrorUVFx(uv + vec2((f * 13.0 + 2.0) * step1, row)), 0.0).b);
      sum += g;
    }
    float seed = floor(u_time * 12.0 * u_speed) * 31.7;
    float light = dot(src, vec3(0.2126, 0.7152, 0.0722));
    float grain = 0.6 * fibre(at / vec2(22.0, 4.4) + seed) + 0.4 * fibre(at / vec2(9.0, 3.0) + seed + 57.0);
    vec3 col = src + amt * (vec3(0.0, 0.0, 0.38 * drift / sum) + 0.045 * grain * sqrt(light));
    fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    return;
`,
};

export function effectFragSource(code: number): string {
  const body = EFFECT_BODIES[code];
  if (body === undefined) throw new Error(`No effect shader for code ${code}`);
  const calls = (source: string, name: string) => source.includes(`${name}(`);
  // A helper can call another one
  let all = body;
  const helpers: string[] = [];
  for (const [name, source] of [...EFFECT_HELPERS].reverse()) {
    if (!calls(all, name)) continue;
    helpers.unshift(source);
    all += source;
  }
  return `${EFFECT_HEADER}
${helpers.join("\n\n")}

void main() {
  float amt = clamp(u_intensity * (1.0 + u_beatPulse * 0.85), 0.0, 1.85);
  vec2 uv = v_uv;
  vec2 px = 1.0 / max(u_resolution, vec2(1.0));
${body}
}
`;
}
