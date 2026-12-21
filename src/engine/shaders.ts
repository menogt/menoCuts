/**
 * Clean-room WebGL2 (#version 300 es) shader suite.
 *
 * Pass 0: 10-Mode Transition Compositor
 * Pass 1: Unified Color Grade + Native sampler3D LUT + Primary Wheels + 8-Band HSL + ChromaKey + Vignette + Film Grain
 * Pass 2+: 18 Modular CapCut-Class Ping-Pong GPU Visual Effects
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

export const TRANSITION_FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_fromTex;
uniform sampler2D u_toTex;
uniform float u_progress; // 0..1
// 0=none, 1=dissolve, 2=whip-pan, 3=zoom-burst, 4=glitch-wipe, 5=flash-cut,
// 6=dip-black, 7=spin-blur, 8=slide-up, 9=iris-circle,
// 10=tile-zoom-warp, 11=eye-zoom-punch, 12=whip-whiteout, 13=bleach-impact, 14=beat-blackout
uniform int u_mode;
uniform float u_time;
uniform vec4 u_rigTransform; // dx, dy, scaleMul, rotRad
uniform vec2 u_anchor;       // focal anchor 0..1
uniform vec4 u_motionVel;    // vx, vy, vScale, vRot (derivative velocity blur)

float hash11(float p) {
  p = fract(p * 0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}

// After Effects Motion Tile Mirror Edges (triangle wave wrap)
vec2 mirrorUV(vec2 uv) {
  vec2 m = mod(uv, 2.0);
  return mix(m, 2.0 - m, step(1.0, m));
}

// Apply Dual-Null Motion Rig around focal anchor with mirrored Motion Tile protection
vec2 applyRigUV(vec2 baseUv) {
  vec2 d = baseUv - u_anchor - u_rigTransform.xy;
  float sc = max(0.22, u_rigTransform.z);
  d /= sc;
  float ca = cos(-u_rigTransform.w);
  float sa = sin(-u_rigTransform.w);
  // Aspect-correct rotation (16:9 canvas)
  vec2 r = vec2(d.x * 1.7778 * ca - d.y * sa, d.x * 1.7778 * sa + d.y * ca);
  r.x /= 1.7778;
  return mirrorUV(u_anchor + r);
}

// Derivative-driven Velocity-Linked Directional + Zoom Motion Blur (Mello / Gio AMV)
vec4 sampleWithVelocityBlur(sampler2D tex, vec2 baseUv) {
  vec2 ruv = applyRigUV(baseUv);
  vec2 d = baseUv - u_anchor;
  vec2 vel = vec2(
    u_motionVel.x + d.x * u_motionVel.z * 0.52 - d.y * u_motionVel.w * 0.35,
    u_motionVel.y + d.y * u_motionVel.z * 0.52 + d.x * u_motionVel.w * 0.35
  ) * 0.022;
  float vLen = length(vel);
  if (vLen < 0.0012) {
    return texture(tex, ruv);
  }
  vel *= min(0.055, vLen) / vLen;
  vec4 acc = vec4(0.0);
  for (int i = 0; i < 8; i++) {
    float t = (float(i) / 7.0) - 0.5;
    acc += texture(tex, mirrorUV(ruv + vel * t));
  }
  return acc / 8.0;
}

void main() {
  vec2 uv = vec2(v_uv.x, 1.0 - v_uv.y);
  if (u_mode == 0 || u_progress >= 0.999) {
    fragColor = sampleWithVelocityBlur(u_toTex, uv);
    return;
  }
  if (u_progress <= 0.001) {
    fragColor = texture(u_fromTex, uv);
    return;
  }

  float p = smoothstep(0.0, 1.0, u_progress);

  if (u_mode == 1) {
    fragColor = mix(texture(u_fromTex, uv), texture(u_toTex, uv), p);
    return;
  }

  if (u_mode == 2) {
    // Whip-pan with 5-tap directional blur
    float blurAmt = sin(p * 3.14159265) * 0.045;
    vec4 acc = vec4(0.0);
    for (int i = -2; i <= 2; i++) {
      float x = uv.x + p + float(i) * blurAmt;
      if (x < 1.0) acc += texture(u_fromTex, vec2(clamp(x, 0.0, 1.0), uv.y));
      else acc += texture(u_toTex, vec2(clamp(x - 1.0, 0.0, 1.0), uv.y));
    }
    fragColor = acc / 5.0;
    return;
  }

  if (u_mode == 3) {
    // Zoom-burst pull-in
    float peak = sin(p * 3.14159265);
    vec2 c = uv - 0.5;
    vec2 uvFrom = 0.5 + c / (1.0 + p * 0.8);
    vec2 uvTo = 0.5 + c * (1.0 + (1.0 - p) * 0.6);
    vec4 a = texture(u_fromTex, clamp(uvFrom, 0.0, 1.0));
    vec4 b = texture(u_toTex, clamp(uvTo, 0.0, 1.0));
    vec4 col = mix(a, b, p);
    col.r = mix(col.r, texture(u_toTex, clamp(uvTo + c * peak * 0.035, 0.0, 1.0)).r, peak * 0.55);
    fragColor = col;
    return;
  }

  if (u_mode == 4) {
    // Glitch slice wipe
    float band = floor(uv.y * 22.0);
    float rnd = hash11(band + floor(u_time * 30.0) * 0.17);
    float shift = (rnd - 0.5) * 0.24 * sin(p * 3.14159265);
    vec2 suv = vec2(fract(uv.x + shift), uv.y);
    float mask = step(p + (rnd - 0.5) * 0.25, uv.x);
    fragColor = mix(texture(u_toTex, suv), texture(u_fromTex, suv), mask);
    return;
  }

  if (u_mode == 5) {
    // Flash-cut white strobe
    float flash = pow(sin(p * 3.14159265), 1.5);
    vec4 base = p < 0.5 ? texture(u_fromTex, uv) : texture(u_toTex, uv);
    fragColor = vec4(mix(base.rgb, vec3(1.0, 0.98, 0.94), flash * 0.88), 1.0);
    return;
  }

  if (u_mode == 6) {
    // Dip to black
    float dip = abs(p - 0.5) * 2.0;
    vec4 base = p < 0.5 ? texture(u_fromTex, uv) : texture(u_toTex, uv);
    fragColor = vec4(base.rgb * dip, 1.0);
    return;
  }

  if (u_mode == 7) {
    // Spin blur transition
    float peak = sin(p * 3.14159265);
    float angle = (p < 0.5 ? p : p - 1.0) * 2.4;
    mat2 rot = mat2(cos(angle), -sin(angle), sin(angle), cos(angle));
    vec2 ruv = 0.5 + rot * ((uv - 0.5) * (1.0 - peak * 0.22));
    vec4 base = p < 0.5 ? texture(u_fromTex, clamp(ruv, 0.0, 1.0)) : texture(u_toTex, clamp(ruv, 0.0, 1.0));
    vec4 blur = p < 0.5 ? texture(u_fromTex, clamp(ruv + vec2(0.015 * peak, 0.0), 0.0, 1.0)) : texture(u_toTex, clamp(ruv - vec2(0.015 * peak, 0.0), 0.0, 1.0));
    fragColor = mix(base, blur, 0.45 * peak);
    return;
  }

  if (u_mode == 8) {
    // Slide up vertical push
    float y = uv.y + p;
    if (y < 1.0) fragColor = texture(u_fromTex, vec2(uv.x, clamp(y, 0.0, 1.0)));
    else fragColor = texture(u_toTex, vec2(uv.x, clamp(y - 1.0, 0.0, 1.0)));
    return;
  }

  if (u_mode == 9) {
    // Mode 9: Iris circle wipe
    float d = length((uv - 0.5) * vec2(1.5, 1.0));
    float mask = smoothstep(p * 0.95 - 0.04, p * 0.95 + 0.04, d);
    fragColor = mix(texture(u_toTex, uv), texture(u_fromTex, uv), mask);
    return;
  }

  if (u_mode == 10) {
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
        col += texture(u_fromTex, suv).rgb;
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
        col.r += texture(u_toTex, mirrorUV(blurUv + c * ca)).r;
        col.g += texture(u_toTex, mirrorUV(blurUv)).g;
        col.b += texture(u_toTex, mirrorUV(blurUv - c * ca)).b;
      }
      col /= 6.0;
      // Subtle impact bloom kick right on frame 0
      col += vec3(0.18, 0.45, 0.58) * (1.0 - expo) * 0.45;
      fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
      return;
    }
  }

  if (u_mode == 11) {
    // Mode 11: Xenoz Eye Zoom Punch (2.15x eye slam -> easeOutExpo elastic zoom-out + radial blur)
    vec2 c = uv - 0.5;
    if (u_progress < 0.22) {
      float t = u_progress / 0.22;
      float dip = 1.0 - 0.48 * t;
      vec2 zf = mirrorUV(0.5 + c * (1.0 - 0.28 * pow(t, 2.0)));
      fragColor = vec4(texture(u_fromTex, zf).rgb * dip, 1.0);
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
        acc += texture(u_toTex, zuv).rgb;
      }
      vec3 col = acc / 8.0;
      float glow = pow(max(0.0, 1.0 - t * 2.4), 1.8);
      col = col * (1.0 + glow * 0.85) + vec3(0.24, 0.34, 0.42) * glow * 0.5;
      fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
      return;
    }
  }

  if (u_mode == 12) {
    // Mode 12: Xenoz Whip Whiteout Smear (-1.2 EV dip -> horizontal directional white/cyan smear -> expo slide settle)
    float peak = sin(u_progress * 3.14159265);
    float blurSpan = pow(peak, 1.2) * 0.16;
    float slide = u_progress < 0.5 ? pow(u_progress * 2.0, 2.5) * 0.65 : -pow(1.0 - (u_progress - 0.5) * 2.0, 3.0) * 0.65;
    vec3 acc = vec3(0.0);
    for (int i = -4; i <= 4; i++) {
      float off = float(i) / 4.0 * blurSpan;
      vec2 suv = mirrorUV(vec2(uv.x + slide + off, uv.y));
      vec3 s = u_progress < 0.5 ? texture(u_fromTex, suv).rgb : texture(u_toTex, suv).rgb;
      acc += s;
    }
    vec3 col = acc / 9.0;
    // Edge RGB split + white/cyan exposure surge at peak
    float ca = peak * 0.018;
    vec2 baseUv = mirrorUV(vec2(uv.x + slide, uv.y));
    col.r = mix(col.r, (u_progress < 0.5 ? texture(u_fromTex, mirrorUV(baseUv + vec2(ca, 0.0))).r : texture(u_toTex, mirrorUV(baseUv + vec2(ca, 0.0))).r), peak * 0.5);
    col.b = mix(col.b, (u_progress < 0.5 ? texture(u_fromTex, mirrorUV(baseUv - vec2(ca, 0.0))).b : texture(u_toTex, mirrorUV(baseUv - vec2(ca, 0.0))).b), peak * 0.5);
    float preDip = smoothstep(0.0, 0.18, u_progress) * (1.0 - smoothstep(0.18, 0.34, u_progress));
    col *= (1.0 - preDip * 0.42);
    float whiteout = pow(peak, 2.4);
    col = mix(col, vec3(0.92, 0.98, 1.0), whiteout * 0.78);
    fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    return;
  }

  if (u_mode == 13) {
    // Mode 13: Xenoz Bleach-Bypass Impact Hit (silver-grey desat hold -> explosive defocus bloom + color punch)
    vec2 c = uv - 0.5;
    if (u_progress < 0.38) {
      vec3 col = texture(u_toTex, mirrorUV(0.5 + c * 0.92)).rgb;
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
          acc += texture(u_toTex, suv).rgb;
        }
      }
      vec3 col = acc / 9.0;
      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(luma), col, 1.0 + 0.45 * burst);
      col += col * burst * 0.55;
      fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
      return;
    }
  }

  if (u_mode == 14) {
    // Mode 14: Xenoz Defocus Blackout Drop (heavy blur -> abrupt #000000 visual silence -> hard cut)
    if (u_progress < 0.36) {
      float t = u_progress / 0.36;
      vec3 acc = vec3(0.0);
      float rad = t * 0.032;
      for (int x = -1; x <= 1; x++) {
        for (int y = -1; y <= 1; y++) {
          acc += texture(u_fromTex, mirrorUV(uv + vec2(float(x), float(y)) * rad)).rgb;
        }
      }
      fragColor = vec4((acc / 9.0) * (1.0 - t), 1.0);
    } else if (u_progress < 0.72) {
      fragColor = vec4(0.0, 0.0, 0.0, 1.0);
    } else {
      float t = (u_progress - 0.72) / 0.28;
      float expo = 1.0 - pow(2.0, -9.0 * t);
      vec2 zuv = mirrorUV(0.5 + (uv - 0.5) * mix(0.84, 1.0, expo));
      fragColor = texture(u_toTex, zuv);
    }
    return;
  }

  if (u_mode == 15) {
    // Mode 15: Neptun Anamorphic Laser Streak Cut (magenta/amber horizontal flare sweep + exposure peak)
    float peak = sin(u_progress * 3.14159265);
    vec4 base = mix(texture(u_fromTex, uv), texture(u_toTex, uv), smoothstep(0.35, 0.65, u_progress));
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
  }

  if (u_mode == 16) {
    // Mode 16: Neptun Warm Film-Burn + Soft Defocus Cross-Dissolve
    float peak = sin(u_progress * 3.14159265);
    float rad = peak * 0.018;
    vec3 a = vec3(0.0);
    vec3 b = vec3(0.0);
    for (int x = -1; x <= 1; x++) {
      for (int y = -1; y <= 1; y++) {
        vec2 off = vec2(float(x), float(y)) * rad;
        a += texture(u_fromTex, clamp(uv + off, 0.0, 1.0)).rgb;
        b += texture(u_toTex, clamp(uv + off, 0.0, 1.0)).rgb;
      }
    }
    vec3 col = mix(a, b, p) / 9.0;
    float edgeMask = smoothstep(0.18, 0.85, length(uv - vec2(0.5 + 0.18 * (u_progress - 0.5), 0.5)));
    float burnNoise = 0.65 + 0.35 * sin(uv.x * 11.0 + u_progress * 7.0) * cos(uv.y * 9.0);
    vec3 burnCol = mix(vec3(1.0, 0.25, 0.08), vec3(1.0, 0.72, 0.26), burnNoise);
    fragColor = vec4(clamp(col + burnCol * edgeMask * peak * 0.95, 0.0, 1.0), 1.0);
    return;
  }

  if (u_mode == 17) {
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
      vec3 inner = texture(u_toTex, clamp(boxUv, 0.0, 1.0)).rgb;
      inner = mix(inner, vec3(0.95, 0.98, 1.0), border * (1.0 - expo) * 0.85);
      fragColor = vec4(inner, 1.0);
    } else {
      vec3 bg = texture(u_fromTex, uv).rgb * mix(1.0, 0.35, expo);
      fragColor = vec4(bg, 1.0);
    }
    return;
  }

  if (u_mode == 18) {
    // Mode 18: Marin 3D Mirror Corridor Tunnel Warp -> Ice-White Flash
    vec2 c = uv - 0.5;
    float peak = sin(u_progress * 3.14159265);
    float depth = 1.0 + pow(peak, 1.3) * 3.2;
    float r = length(c);
    vec2 tunnelUv = mirrorUV(0.5 + c * depth * (1.0 + r * peak * 1.4));
    vec3 col = u_progress < 0.5 ? texture(u_fromTex, tunnelUv).rgb : texture(u_toTex, tunnelUv).rgb;
    float flash = pow(peak, 2.2);
    col = mix(col, vec3(0.9, 0.97, 1.0), flash * 0.82);
    fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    return;
  }

  if (u_mode == 19) {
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
      vec2 off = vec2(cos(ang), sin(ang)) * blurR * vec2(0.5625, 1.0);
      fromCol += texture(u_fromTex, mirrorUV(uvA + off)).rgb;
      toCol += texture(u_toTex, mirrorUV(uvB + off)).rgb;
    }
    fromCol /= 8.0;
    toCol /= 8.0;
    vec3 screenBlend = 1.0 - (1.0 - fromCol * (1.0 - p)) * (1.0 - toCol * p);
    vec3 mixed = mix(mix(fromCol, toCol, p), screenBlend, peak * 0.52);
    fragColor = vec4(clamp(mixed, 0.0, 1.0), 1.0);
    return;
  }

  if (u_mode == 20) {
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
        vec2 buv = vec2(fuv.x, clamp(fuv.y + float(i) * peak * 0.018, 0.0, 1.0));
        acc += (y < 1.0 ? texture(u_fromTex, buv).rgb : texture(u_toTex, buv).rgb);
      }
      sampleCol = acc / 5.0;
    } else if (sprock > 0.5) {
      sampleCol = vec3(0.02, 0.02, 0.03);
    }
    fragColor = vec4(sampleCol, 1.0);
    return;
  }

  if (u_mode == 21) {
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
      vec2 off = vec2(cos(a), sin(a)) * blurR * ring * vec2(0.5625, 1.0);
      fromAcc += texture(u_fromTex, mirrorUV(fuv + off)).rgb;
      toAcc += texture(u_toTex, mirrorUV(tuv + off)).rgb;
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
  }

  if (u_mode == 22) {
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
        texture(u_fromTex, mirrorUV(wuv + vec2(ca, 0.0))).r,
        texture(u_fromTex, wuv).g,
        texture(u_fromTex, mirrorUV(wuv - vec2(ca, 0.0))).b
      );
    } else {
      col = vec3(
        texture(u_toTex, mirrorUV(wuv + vec2(ca, 0.0))).r,
        texture(u_toTex, wuv).g,
        texture(u_toTex, mirrorUV(wuv - vec2(ca, 0.0))).b
      );
    }
    fragColor = vec4(clamp(col + vec3(0.15, 0.35, 0.45) * pow(peak, 2.0) * 0.4, 0.0, 1.0), 1.0);
    return;
  }

  if (u_mode == 23) {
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
        radAcc += texture(u_fromTex, fuv).rgb;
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
        acc += texture(u_toTex, clamp(mix(tuv, 0.5 + c, fi * blur), 0.0, 1.0)).rgb;
      }
      acc /= 8.0;
      // Tightly feathered oval alpha vignette dissolving face smoothly into pitch-black center void (zero hard square edge!)
      vec2 oval = (tuv - 0.5) * vec2(1.15, 1.0);
      float ovalMask = mix(smoothstep(0.46, 0.18, length(oval)), 1.0, smoothstep(0.62, 0.96, t));
      float rectIn = step(0.0, tuv.x) * step(tuv.x, 1.0) * step(0.0, tuv.y) * step(tuv.y, 1.0);
      float mask = rectIn * ovalMask * smoothstep(0.0, 0.14, t);
      vec3 col = mix(tunnelBg, acc, mask);
      col += (vec3(0.24, 0.96, 0.86) * needle1 + vec3(0.92, 1.0, 0.98) * needle2) * (1.0 - expo) * 0.82;
      fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    }
    return;
  }

  if (u_mode == 24) {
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
        vec2 off = vec2(cos(ang), sin(ang)) * blurR * ring * vec2(0.5625, 1.0);
        accA += texture(u_fromTex, mirrorUV(uvA + off)).rgb;
      }
      col = mix(accA / 16.0, vec3(0.025, 0.09, 0.28), pow(t, 1.5) * 0.68);
    } else {
      float t = smoothstep(0.0, 1.0, (u_progress - 0.5) * 2.0);
      vec2 uvB = applyRigUV(0.5 + c * (1.05 - t * 0.05));
      vec3 accB = vec3(0.0);
      for (int i = 0; i < 16; i++) {
        float ang = float(i) * 0.392699 + (i >= 8 ? 0.1963 : 0.0);
        float ring = i < 8 ? 0.52 : 1.0;
        vec2 off = vec2(cos(ang), sin(ang)) * blurR * ring * vec2(0.5625, 1.0);
        accB += texture(u_toTex, mirrorUV(uvB + off)).rgb;
      }
      col = mix(accB / 16.0, vec3(0.025, 0.09, 0.28), pow(1.0 - t, 1.8) * 0.52);
    }
    fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    return;
  }

  if (u_mode == 25) {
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
        acc += texture(u_fromTex, mirrorUV(baseUv + vec2(fi * blurSpan, 0.0))).rgb;
      }
      col = acc / 12.0;
    } else {
      float t = 1.0 - pow(1.0 - (u_progress - 0.5) * 2.0, 3.2);
      float rem = 1.0 - t;
      vec2 baseUv = applyRigUV(vec2(uv.x - rem * 0.28, uv.y));
      float blurSpan = rem * 0.06;
      vec3 acc = vec3(0.0);
      for (int i = 0; i < 12; i++) {
        float fi = (float(i) / 11.0) - 0.5;
        acc += texture(u_toTex, mirrorUV(baseUv + vec2(fi * blurSpan, 0.0))).rgb;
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
  }

  if (u_mode == 26) {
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
        acc += texture(u_fromTex, mirrorUV(warped + fc * fi * blur)).rgb;
      }
      fragColor = vec4(clamp(acc / 10.0, 0.0, 1.0), 1.0);
    } else {
      float t = (u_progress - 0.5) * 2.0;
      float easeOut = 1.0 - pow(1.0 - t, 3.8);
      float inScale = mix(2.55, 1.0, easeOut);
      float bend = (1.0 - easeOut) * 1.35;
      vec2 warped = applyRigUV(u_anchor + (fc / inScale) * (1.0 - bend * r2 * 0.65));
      vec3 acc = vec3(0.0);
      float blur = (1.0 - easeOut) * 0.14;
      for (int i = 0; i < 10; i++) {
        float fi = float(i) / 9.0 - 0.5;
        acc += texture(u_toTex, mirrorUV(warped + fc * fi * blur)).rgb;
      }
      fragColor = vec4(clamp(acc / 10.0, 0.0, 1.0), 1.0);
    }
    return;
  }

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
      acc += texture(u_fromTex, mirrorUV(baseUv + vec2(fi * blur, -fi * blur * 0.75))).rgb;
    }
    col = acc / 10.0;
  } else {
    float t = 1.0 - pow(1.0 - (u_progress - 0.5) * 2.0, 3.4);
    float rem = 1.0 - t;
    vec2 baseUv = applyRigUV(0.5 + c * (1.0 + rem * 0.10) + vec2(-rem * 0.12, rem * 0.10));
    float blur = rem * 0.036;
    vec3 acc = vec3(0.0);
    for (int i = 0; i < 10; i++) {
      float fi = (float(i) / 9.0) - 0.5;
      acc += texture(u_toTex, mirrorUV(baseUv + vec2(fi * blur, -fi * blur * 0.75))).rgb;
    }
    col = acc / 10.0;
  }
  // Luminous white-emerald radial bloom bridge peaking cleanly at the exact cut beat
  float radGlow = exp(-dot(c, c) * 3.8);
  vec3 bloom = mix(vec3(0.18, 0.88, 0.80), vec3(0.92, 1.0, 0.98), radGlow) * pow(peak, 1.75) * 0.62;
  vec3 outCol = col + bloom;
  outCol = outCol / (1.0 + max(vec3(0.0), outCol - 0.93) * 1.35);
  fragColor = vec4(clamp(outCol, 0.0, 1.0), 1.0);
}
`;

export const COLOR_GRADE_MEGA_FRAG = `#version 300 es
precision highp float;
precision highp sampler3D;

in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_inputTex;
uniform sampler3D u_lutTex;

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
  vec4 orig = texture(u_inputTex, v_uv);

  if (u_compareSplitX >= 0.0 && v_uv.x < u_compareSplitX) {
    fragColor = orig;
    return;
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
    vec3 lutCoord = (col * 16.0 + 0.5) / 17.0;
    col = mix(col, texture(u_lutTex, lutCoord).rgb, u_lutIntensity);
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
    float midWeight = 1.0 - abs(dot(col, LUMA_W) - 0.5) * 1.1;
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

  fragColor = vec4(clamp(col, 0.0, 1.0), orig.a);
}
`;

/** 18 Real-Time CapCut-Class Modular Ping-Pong Visual Effect Shaders */
export const EFFECT_PASS_FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_inputTex;
// 0=crt-scan, 1=vhs-tape, 2=beat-zoom, 3=halation-bloom, 4=camera-shake, 5=glitch-shift,
// 6=rgb-prism, 7=lens-blur, 8=pixel-mosaic, 9=flash-strobe, 10=neon-edge, 11=mirror-split,
// 12=fisheye-lens, 13=old-film, 14=thermal-vision, 15=comic-halftone, 16=water-ripple, 17=radial-blur,
// 18=deep-glow, 19=optics-warp, 20=s-shake
uniform int u_effectKind;
uniform float u_intensity;
uniform float u_speed;
uniform float u_time;
uniform float u_beatPulse;
uniform vec2 u_resolution;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec2 mirrorUVFx(vec2 uv) {
  vec2 m = mod(uv, 2.0);
  return mix(m, 2.0 - m, step(1.0, m));
}

void main() {
  float amt = clamp(u_intensity * (1.0 + u_beatPulse * 0.85), 0.0, 1.85);
  vec2 uv = v_uv;
  vec2 px = 1.0 / max(u_resolution, vec2(1.0));

  if (u_effectKind == 0) {
    // 0: CRT TV Scan
    vec2 cc = uv - 0.5;
    vec2 warped = 0.5 + cc * (1.0 + dot(cc, cc) * 0.18 * amt);
    if (warped.x < 0.0 || warped.x > 1.0 || warped.y < 0.0 || warped.y > 1.0) {
      fragColor = vec4(0.02, 0.02, 0.03, 1.0);
      return;
    }
    float ca = 0.0045 * amt;
    vec3 col = vec3(
      texture(u_inputTex, clamp(warped + vec2(ca, 0.0), 0.0, 1.0)).r,
      texture(u_inputTex, warped).g,
      texture(u_inputTex, clamp(warped - vec2(ca, 0.0), 0.0, 1.0)).b
    );
    float scan = 0.5 + 0.5 * sin(warped.y * u_resolution.y * 1.1 + u_time * u_speed * 8.0);
    col *= 1.0 - (0.22 * amt * scan);
    float bar = smoothstep(0.06, 0.0, abs(fract(warped.y - u_time * 0.22 * u_speed) - 0.5));
    fragColor = vec4(clamp(col + bar * 0.08 * amt, 0.0, 1.0), 1.0);
    return;
  }

  if (u_effectKind == 1) {
    // 1: 90s VHS Camcorder Tape
    float t = u_time * u_speed;
    float jitter = (hash12(vec2(floor(uv.y * 120.0), floor(t * 24.0))) - 0.5) * 0.008 * amt;
    float trackBand = smoothstep(0.05, 0.0, abs(fract(uv.y + t * 0.14) - 0.85));
    float tear = trackBand * (hash12(vec2(uv.y * 60.0, t)) - 0.5) * 0.06 * amt;
    vec2 vuv = vec2(clamp(uv.x + jitter + tear, 0.0, 1.0), uv.y);
    float bleed = 0.007 * amt;
    float r = texture(u_inputTex, clamp(vuv + vec2(bleed, 0.0), 0.0, 1.0)).r;
    float g = texture(u_inputTex, vuv).g;
    float b = texture(u_inputTex, clamp(vuv - vec2(bleed, 0.0), 0.0, 1.0)).b;
    vec3 col = vec3(r, g, b);
    float staticSnow = (hash12(uv * 500.0 + t * 17.0) - 0.5) * (0.14 + 0.35 * trackBand) * amt;
    col = mix(col, vec3(dot(col, vec3(0.299, 0.587, 0.114))), 0.18 * amt);
    fragColor = vec4(clamp(col + staticSnow, 0.0, 1.0), 1.0);
    return;
  }

  if (u_effectKind == 2) {
    // 2: Beat Zoom Punch
    float zoom = 1.0 + (0.04 + 0.18 * u_beatPulse) * amt;
    vec2 c = (uv - 0.5) / zoom;
    vec2 zuv = 0.5 + c;
    float split = (0.002 + 0.015 * u_beatPulse) * amt;
    fragColor = vec4(
      texture(u_inputTex, clamp(zuv + c * split * 3.0, 0.0, 1.0)).r,
      texture(u_inputTex, clamp(zuv, 0.0, 1.0)).g,
      texture(u_inputTex, clamp(zuv - c * split * 3.0, 0.0, 1.0)).b,
      1.0
    );
    return;
  }

  if (u_effectKind == 3) {
    // 3: 35mm Halation Bloom
    vec3 base = texture(u_inputTex, uv).rgb;
    vec3 glow = vec3(0.0);
    vec2 stepPx = px * (3.5 + 4.5 * amt);
    for (int x = -1; x <= 1; x++) {
      for (int y = -1; y <= 1; y++) {
        vec3 s = texture(u_inputTex, clamp(uv + vec2(float(x), float(y)) * stepPx, 0.0, 1.0)).rgb;
        glow += s * smoothstep(0.56, 0.96, dot(s, vec3(0.299, 0.587, 0.114)));
      }
    }
    fragColor = vec4(clamp(base + (glow / 9.0) * vec3(1.18, 0.84, 0.72) * 0.95 * amt, 0.0, 1.0), 1.0);
    return;
  }

  if (u_effectKind == 4) {
    // 4: Handheld Camera Shake
    float t = u_time * (6.0 + u_speed * 8.0);
    float dx = (sin(t * 1.7) + 0.5 * cos(t * 3.1)) * 0.014 * amt;
    float dy = (cos(t * 1.3) + 0.5 * sin(t * 2.7)) * 0.014 * amt;
    float ang = sin(t * 1.1) * 0.028 * amt;
    mat2 rot = mat2(cos(ang), -sin(ang), sin(ang), cos(ang));
    vec2 suv = 0.5 + rot * ((uv - 0.5) * (1.0 - 0.06 * amt)) + vec2(dx, dy);
    fragColor = texture(u_inputTex, clamp(suv, 0.0, 1.0));
    return;
  }

  if (u_effectKind == 5) {
    // 5: Glitch Slice Shift
    float stepT = floor(u_time * (8.0 + u_speed * 14.0));
    float row = floor(uv.y * 18.0);
    float trigger = step(0.68 - 0.25 * u_beatPulse, hash12(vec2(row, stepT)));
    float offset = (hash12(vec2(row + 7.1, stepT)) - 0.5) * 0.16 * amt * trigger;
    vec2 guv = vec2(fract(uv.x + offset), uv.y);
    fragColor = vec4(
      texture(u_inputTex, vec2(fract(guv.x + 0.014 * amt * trigger), guv.y)).r,
      texture(u_inputTex, guv).g,
      texture(u_inputTex, vec2(fract(guv.x - 0.014 * amt * trigger), guv.y)).b,
      1.0
    );
    return;
  }

  if (u_effectKind == 6) {
    // 6: RGB Lens Prism
    vec2 d = uv - 0.5;
    vec2 off = d * length(d) * 0.095 * amt;
    fragColor = vec4(
      texture(u_inputTex, clamp(uv + off, 0.0, 1.0)).r,
      texture(u_inputTex, uv).g,
      texture(u_inputTex, clamp(uv - off, 0.0, 1.0)).b,
      1.0
    );
    return;
  }

  if (u_effectKind == 7) {
    // 7: Soft Lens Blur (CapCut Diamond/Halo Blur)
    float radius = 2.0 + 10.0 * amt;
    vec3 acc = vec3(0.0);
    float wSum = 0.0;
    for (int x = -2; x <= 2; x++) {
      for (int y = -2; y <= 2; y++) {
        float w = exp(-float(x * x + y * y) * 0.22);
        acc += texture(u_inputTex, clamp(uv + vec2(float(x), float(y)) * px * radius, 0.0, 1.0)).rgb * w;
        wSum += w;
      }
    }
    fragColor = vec4(acc / wSum, 1.0);
    return;
  }

  if (u_effectKind == 8) {
    // 8: Retro Pixel Mosaic
    float cells = mix(220.0, 26.0, clamp(amt * 0.8, 0.0, 1.0));
    vec2 aspect = vec2(cells, cells * (u_resolution.y / max(1.0, u_resolution.x)));
    vec2 puv = (floor(uv * aspect) + 0.5) / aspect;
    fragColor = texture(u_inputTex, clamp(puv, 0.0, 1.0));
    return;
  }

  if (u_effectKind == 9) {
    // 9: Nightclub Strobe Flash
    vec3 col = texture(u_inputTex, uv).rgb;
    float pulse = max(u_beatPulse, pow(0.5 + 0.5 * sin(u_time * (6.0 + u_speed * 10.0)), 6.0));
    col = col * (1.0 + pulse * 0.9 * amt) + vec3(0.25, 0.23, 0.28) * pulse * amt;
    fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    return;
  }

  if (u_effectKind == 10) {
    // 10: Neon Outline / Sobel Edge Glow
    vec2 s = px * 1.8;
    float tl = dot(texture(u_inputTex, clamp(uv + vec2(-s.x, -s.y), 0.0, 1.0)).rgb, vec3(0.299, 0.587, 0.114));
    float tr = dot(texture(u_inputTex, clamp(uv + vec2( s.x, -s.y), 0.0, 1.0)).rgb, vec3(0.299, 0.587, 0.114));
    float bl = dot(texture(u_inputTex, clamp(uv + vec2(-s.x,  s.y), 0.0, 1.0)).rgb, vec3(0.299, 0.587, 0.114));
    float br = dot(texture(u_inputTex, clamp(uv + vec2( s.x,  s.y), 0.0, 1.0)).rgb, vec3(0.299, 0.587, 0.114));
    float gx = -tl + tr - bl + br;
    float gy = -tl - tr + bl + br;
    float edge = clamp(length(vec2(gx, gy)) * 3.2, 0.0, 1.0);
    vec3 neon = mix(vec3(1.0, 0.12, 0.22), vec3(0.15, 0.92, 1.0), 0.5 + 0.5 * sin(u_time * u_speed * 2.5 + uv.x * 4.0));
    vec3 base = texture(u_inputTex, uv).rgb;
    fragColor = vec4(clamp(mix(base, base * 0.25 + neon * edge * 1.6, clamp(amt, 0.0, 1.0)), 0.0, 1.0), 1.0);
    return;
  }

  if (u_effectKind == 11) {
    // 11: Mirror Split (4-Way Kaleidoscope)
    vec2 muv = abs(uv * 2.0 - 1.0);
    vec2 blended = mix(uv, muv, clamp(amt, 0.0, 1.0));
    fragColor = texture(u_inputTex, clamp(blended, 0.0, 1.0));
    return;
  }

  if (u_effectKind == 12) {
    // 12: Fisheye Wide Angle
    vec2 d = uv - 0.5;
    float r = length(d);
    float power = 1.0 + 1.35 * amt;
    float nr = pow(min(1.0, r * 1.414), power) / 1.414;
    vec2 fuv = r > 1e-4 ? 0.5 + (d / r) * nr : uv;
    fragColor = texture(u_inputTex, clamp(fuv, 0.0, 1.0));
    return;
  }

  if (u_effectKind == 13) {
    // 13: Old Film Projector (sepia gate + flicker + vertical scratches)
    float t = u_time * u_speed;
    float flicker = 1.0 + (hash12(vec2(floor(t * 16.0), 3.1)) - 0.5) * 0.22 * amt;
    vec3 base = texture(u_inputTex, uv).rgb;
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
  }

  if (u_effectKind == 14) {
    // 14: Thermal Infrared Vision
    vec3 base = texture(u_inputTex, uv).rgb;
    float l = dot(base, vec3(0.299, 0.587, 0.114));
    vec3 therm =
      l < 0.33
        ? mix(vec3(0.05, 0.04, 0.28), vec3(0.75, 0.08, 0.55), l * 3.0)
        : l < 0.66
          ? mix(vec3(0.75, 0.08, 0.55), vec3(1.0, 0.55, 0.05), (l - 0.33) * 3.0)
          : mix(vec3(1.0, 0.55, 0.05), vec3(1.0, 0.98, 0.82), (l - 0.66) * 3.0);
    fragColor = vec4(mix(base, therm, clamp(amt, 0.0, 1.0)), 1.0);
    return;
  }

  if (u_effectKind == 15) {
    // 15: Comic Halftone Dot Screen
    vec3 base = texture(u_inputTex, uv).rgb;
    float lum = dot(base, vec3(0.299, 0.587, 0.114));
    vec2 grid = uv * u_resolution / (5.0 + 6.0 * amt);
    vec2 cell = fract(grid) - 0.5;
    float dotMask = smoothstep(0.45 * sqrt(lum), 0.45 * sqrt(lum) - 0.08, length(cell));
    vec3 poster = floor(base * 5.0 + 0.5) / 5.0;
    vec3 comic = mix(poster * 0.25, poster * 1.15, dotMask);
    fragColor = vec4(clamp(mix(base, comic, clamp(amt, 0.0, 1.0)), 0.0, 1.0), 1.0);
    return;
  }

  if (u_effectKind == 16) {
    // 16: Dreamy Water Ripple
    float t = u_time * (2.5 + u_speed * 3.5);
    vec2 ruv = uv + vec2(
      sin(uv.y * 24.0 + t) * 0.012 * amt,
      cos(uv.x * 18.0 + t * 0.85) * 0.012 * amt
    );
    fragColor = texture(u_inputTex, clamp(ruv, 0.0, 1.0));
    return;
  }

  if (u_effectKind == 17) {
    // 17: Radial Action Zoom Blur
    vec2 dir = (uv - 0.5) * 0.025 * amt;
    vec3 acc = vec3(0.0);
    for (int i = 0; i < 8; i++) {
      float f = float(i) / 7.0;
      acc += texture(u_inputTex, clamp(uv - dir * f, 0.0, 1.0)).rgb;
    }
    fragColor = vec4(acc / 8.0, 1.0);
    return;
  }

  if (u_effectKind == 18) {
    // 18: Xenoz Deep Glow + Crisp Anime Ink Sharpen (Unsharp Mask + 2-Stage High-Threshold Exponential Bloom)
    vec3 c0 = texture(u_inputTex, uv).rgb;
    vec3 n1 = texture(u_inputTex, clamp(uv + vec2(px.x, 0.0), 0.0, 1.0)).rgb;
    vec3 n2 = texture(u_inputTex, clamp(uv - vec2(px.x, 0.0), 0.0, 1.0)).rgb;
    vec3 n3 = texture(u_inputTex, clamp(uv + vec2(0.0, px.y), 0.0, 1.0)).rgb;
    vec3 n4 = texture(u_inputTex, clamp(uv - vec2(0.0, px.y), 0.0, 1.0)).rgb;
    vec3 sharp = clamp(c0 * 1.42 - (n1 + n2 + n3 + n4) * 0.105, 0.0, 1.0);
    vec3 base = mix(c0, sharp, clamp(0.45 * amt, 0.0, 0.85));

    // Tight hot core bloom (radius ~8px) + wide atmospheric spill (radius ~36px) strictly above threshold 0.80 so porcelain skin never clips
    vec3 tightGlow = vec3(0.0);
    vec3 wideGlow = vec3(0.0);
    vec2 rTight = px * (4.5 + 3.5 * amt);
    vec2 rWide = px * (16.0 + 16.0 * amt);
    for (int x = -1; x <= 1; x++) {
      for (int y = -1; y <= 1; y++) {
        vec2 off = vec2(float(x), float(y));
        vec3 sT = texture(u_inputTex, clamp(uv + off * rTight, 0.0, 1.0)).rgb;
        vec3 sW = texture(u_inputTex, clamp(uv + off * rWide, 0.0, 1.0)).rgb;
        float wT = smoothstep(0.80, 0.98, dot(sT, vec3(0.2126, 0.7152, 0.0722)));
        float wW = smoothstep(0.78, 0.98, dot(sW, vec3(0.2126, 0.7152, 0.0722)));
        tightGlow += sT * wT;
        wideGlow += sW * wW;
      }
    }
    vec3 glowCol = (tightGlow / 9.0) * 0.48 + (wideGlow / 9.0) * vec3(0.75, 0.98, 1.18) * 0.36;
    vec3 outCol = base + glowCol * amt * (0.65 + 0.40 * u_beatPulse);
    outCol = outCol / (1.0 + max(vec3(0.0), outCol - 0.88) * 1.45);
    fragColor = vec4(clamp(outCol, 0.0, 1.0), 1.0);
    return;
  }

  if (u_effectKind == 19) {
    // 19: Xenoz Optics Compensation Warp + Edge Chromatic Aberration (Mirrored Motion Tile)
    vec2 c = uv - 0.5;
    float r2 = dot(c, c);
    float k = (0.22 + 0.95 * u_beatPulse) * amt;
    vec2 warped = 0.5 + c * (1.0 + k * r2) / (1.0 + k * 0.25);
    float ca = (0.004 + 0.018 * u_beatPulse) * amt;
    vec3 col = vec3(
      texture(u_inputTex, mirrorUVFx(warped + c * ca)).r,
      texture(u_inputTex, mirrorUVFx(warped)).g,
      texture(u_inputTex, mirrorUVFx(warped - c * ca)).b
    );
    fragColor = vec4(col, 1.0);
    return;
  }

  if (u_effectKind == 20) {
    // 20: Xenoz S_Shake (Continuous Smooth Camera Drift + Punchy Beat Impulse with Mirrored Edges)
    float t = u_time * (1.4 + u_speed * 1.1);
    float driftX = sin(t * 1.3) * 0.007 * amt;
    float driftY = cos(t * 0.95) * 0.006 * amt;
    float driftAng = sin(t * 0.8) * 0.011 * amt;
    float hitX = sin(u_time * 38.0) * 0.022 * u_beatPulse * amt;
    float hitY = cos(u_time * 31.0) * 0.018 * u_beatPulse * amt;
    float hitAng = sin(u_time * 24.0) * 0.032 * u_beatPulse * amt;
    float ang = driftAng + hitAng;
    mat2 rot = mat2(cos(ang), -sin(ang), sin(ang), cos(ang));
    float microZoom = 1.03 + 0.04 * sin(t * 0.5) + 0.06 * u_beatPulse * amt;
    vec2 suv = 0.5 + rot * ((uv - 0.5) / microZoom) + vec2(driftX + hitX, driftY + hitY);
    fragColor = texture(u_inputTex, mirrorUVFx(suv));
    return;
  }

  if (u_effectKind == 21) {
    // 21: Molob / Neptun Selective Emissive Glow (darkens ambient, makes high-chroma eyes & energy blaze)
    vec3 base = texture(u_inputTex, uv).rgb;
    float maxC = max(base.r, max(base.g, base.b));
    float minC = min(base.r, min(base.g, base.b));
    float sat = maxC > 0.001 ? (maxC - minC) / maxC : 0.0;
    float luma = dot(base, vec3(0.2126, 0.7152, 0.0722));
    float mask = smoothstep(0.35, 0.75, sat) * smoothstep(0.25, 0.7, maxC) + smoothstep(0.84, 0.98, luma);
    vec3 glow = vec3(0.0);
    vec2 stepPx = px * (8.0 + 10.0 * amt);
    for (int x = -1; x <= 1; x++) {
      for (int y = -1; y <= 1; y++) {
        vec3 s = texture(u_inputTex, clamp(uv + vec2(float(x), float(y)) * stepPx, 0.0, 1.0)).rgb;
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
  }

  if (u_effectKind == 22) {
    // 22: Xenoz Montagem / Molob Scale-Echo Ghost Trail
    vec3 base = texture(u_inputTex, uv).rgb;
    float sc = 1.12 + 0.14 * amt + 0.12 * u_beatPulse;
    vec2 c = uv - 0.5;
    vec2 g1 = mirrorUVFx(0.5 + c / sc + vec2(0.03 * amt, -0.015 * amt));
    vec2 g2 = mirrorUVFx(0.5 + c / (sc * 1.12) - vec2(0.03 * amt, 0.015 * amt));
    vec3 echo1 = texture(u_inputTex, g1).rgb * vec3(0.45, 0.88, 1.25);
    vec3 echo2 = texture(u_inputTex, g2).rgb * vec3(1.15, 0.35, 0.75);
    float alpha = clamp(0.28 * amt + 0.22 * u_beatPulse, 0.0, 0.55);
    vec3 blended = 1.0 - (1.0 - base) * (1.0 - (echo1 + echo2) * 0.5 * alpha);
    fragColor = vec4(clamp(blended, 0.0, 1.0), 1.0);
    return;
  }

  if (u_effectKind == 23) {
    // 23: Molob / Blubz Volumetric Radial God-Rays
    vec3 base = texture(u_inputTex, uv).rgb;
    vec2 delta = (uv - vec2(0.5, 0.48)) * (0.045 * amt);
    vec2 cur = uv;
    vec3 rays = vec3(0.0);
    float decay = 1.0;
    for (int i = 0; i < 12; i++) {
      cur -= delta;
      vec3 s = texture(u_inputTex, clamp(cur, 0.0, 1.0)).rgb;
      float w = smoothstep(0.58, 0.95, dot(s, vec3(0.2126, 0.7152, 0.0722)));
      rays += s * w * decay;
      decay *= 0.88;
    }
    fragColor = vec4(clamp(base + (rays / 8.0) * 0.95 * amt, 0.0, 1.0), 1.0);
    return;
  }

  if (u_effectKind == 24) {
    // 24: Neptun Saber Plasma Neon Top/Bottom Energy Border
    vec3 base = texture(u_inputTex, uv).rgb;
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
  }

  if (u_effectKind == 25) {
    // 25: Xenoz Montagem Mosaic Bass-Kick Glitch Blur
    float kick = clamp(0.25 * amt + 0.95 * u_beatPulse * amt, 0.0, 1.0);
    float cells = mix(360.0, 34.0, kick);
    vec2 aspect = vec2(cells, cells * (u_resolution.y / max(1.0, u_resolution.x)));
    vec2 muv = (floor(uv * aspect) + 0.5) / aspect;
    vec2 buv = mix(uv, muv, kick * 0.85);
    float smear = kick * 0.018;
    vec3 col = vec3(
      texture(u_inputTex, mirrorUVFx(buv + vec2(smear, 0.0))).r,
      texture(u_inputTex, mirrorUVFx(buv)).g,
      texture(u_inputTex, mirrorUVFx(buv - vec2(smear, 0.0))).b
    );
    fragColor = vec4(col, 1.0);
    return;
  }

  if (u_effectKind == 26) {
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
      texture(u_inputTex, mirrorUVFx(ruv + vec2(ca, 0.0))).r,
      texture(u_inputTex, ruv).g,
      texture(u_inputTex, mirrorUVFx(ruv - vec2(ca, 0.0))).b
    );
    // Dark fracture core + crisp white glass glint
    col = mix(col, vec3(0.04, 0.06, 0.09), crack * 0.72 * clamp(amt, 0.0, 1.0));
    col += vec3(0.82, 0.96, 1.0) * pow(crack, 3.0) * 0.75 * amt;
    fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    return;
  }

  if (u_effectKind == 27) {
    // 27: script / Zyper Dynamic Curved Barrel-Arc Cinema Letterbox Matte
    vec2 c = uv - 0.5;
    float curve = 0.075 * amt * (c.x * c.x * 4.0);
    float barH = 0.095 * clamp(amt, 0.0, 1.35) + curve;
    float inside = smoothstep(barH, barH + 0.006, uv.y) * smoothstep(barH, barH + 0.006, 1.0 - uv.y);
    vec2 bUv = 0.5 + c * (1.0 + 0.08 * amt * dot(c, c));
    vec3 col = texture(u_inputTex, clamp(bUv, 0.0, 1.0)).rgb;
    float vig = smoothstep(0.95, 0.35, length(c));
    col *= mix(1.0, vig, 0.25 * clamp(amt, 0.0, 1.0));
    fragColor = vec4(col * inside, 1.0);
    return;
  }

  if (u_effectKind == 28) {
    // 28: rztrc Pop-Editorial Luminance-Masked Halftone Glow (strict 0.78+ specular threshold to preserve skin tone)
    vec3 base = texture(u_inputTex, uv).rgb;
    vec3 glow = vec3(0.0);
    vec2 stepPx = px * (8.0 + 8.0 * amt);
    for (int x = -1; x <= 1; x++) {
      for (int y = -1; y <= 1; y++) {
        vec3 s = texture(u_inputTex, clamp(uv + vec2(float(x), float(y)) * stepPx, 0.0, 1.0)).rgb;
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
  }

  if (u_effectKind == 29) {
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
          texture(u_inputTex, clamp(sampleUv + vec2(ca, 0.0), 0.0, 1.0)).r,
          texture(u_inputTex, clamp(sampleUv, 0.0, 1.0)).g,
          texture(u_inputTex, clamp(sampleUv - vec2(ca, 0.0), 0.0, 1.0)).b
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
            texture(u_inputTex, clamp(sampleUv + vec2(ca, 0.0), 0.0, 1.0)).r,
            texture(u_inputTex, clamp(sampleUv, 0.0, 1.0)).g,
            texture(u_inputTex, clamp(sampleUv - vec2(ca, 0.0), 0.0, 1.0)).b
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
  }

  if (u_effectKind == 30) {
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
    fragColor = vec4(texture(u_inputTex, wuv).rgb, 1.0);
    return;
  }

  if (u_effectKind == 31) {
    // 31: Koki S_WarpPuddle Shake (Frequency = 1.0, decaying Amplitude -> 0 on beats, randomized Phase Start)
    float phaseSeed = floor(u_time * 1.5) * 2.17;
    float amp = (0.012 + 0.036 * u_beatPulse) * amt;
    vec2 c = uv - 0.5;
    float r = length(c);
    // Frequency = 1.0 single smooth liquid wave across frame
    float wave = sin(r * 6.28318 - u_time * (3.5 + u_speed * 2.5) + phaseSeed);
    vec2 dir = r > 1e-4 ? c / r : vec2(1.0, 0.0);
    vec2 puv = mirrorUVFx(uv + dir * wave * amp * smoothstep(0.0, 0.35, r));
    fragColor = vec4(texture(u_inputTex, puv).rgb, 1.0);
    return;
  }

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
    acc += texture(u_inputTex, mirrorUVFx(baseUv + vel * f)).rgb;
  }
  fragColor = vec4(acc / 6.0, 1.0);
}
`;
