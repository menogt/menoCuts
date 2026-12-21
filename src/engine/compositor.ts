import { computeColorUniforms } from "./colorMath";
import { COLOR_GRADE_MEGA_FRAG, EFFECT_PASS_FRAG, FULLSCREEN_VERT, TRANSITION_FRAG } from "./shaders";
import type {
  ChromaKeyParams,
  ColorGradeParams,
  ColorWheelsParams,
  EffectInstance,
  EffectKind,
  HslChannelId,
  HslParams,
  LutPreset,
  TransitionKind,
} from "./types";

const HSL_ORDER: HslChannelId[] = [
  "red",
  "orange",
  "yellow",
  "green",
  "cyan",
  "blue",
  "purple",
  "magenta",
];

const TRANSITION_CODE: Record<TransitionKind, number> = {
  none: 0,
  "cross-dissolve": 1,
  "whip-pan": 2,
  "zoom-burst": 3,
  "glitch-wipe": 4,
  "flash-cut": 5,
  "dip-black": 6,
  "spin-blur": 7,
  "slide-up": 8,
  "iris-circle": 9,
  "tile-zoom-warp": 10,
  "eye-zoom-punch": 11,
  "whip-whiteout": 12,
  "bleach-impact": 13,
  "beat-blackout": 14,
  "anamorphic-streak": 15,
  "film-burn": 16,
  "pip-box-zoom": 17,
  "tunnel-warp": 18,
  "double-ghost": 19,
  "film-strip-scroll": 20,
  "bokeh-wipe": 21,
  "pinch-warp": 22,
  "starburst-tunnel": 23,
  "bokeh-defocus": 24,
  "silky-whip": 25,
  "fisheye-suction": 26,
  "bloom-whip": 27,
};

const EFFECT_CODE: Record<EffectKind, number> = {
  "crt-scan": 0,
  "vhs-tape": 1,
  "beat-zoom": 2,
  "halation-bloom": 3,
  "camera-shake": 4,
  "glitch-shift": 5,
  "rgb-prism": 6,
  "lens-blur": 7,
  "pixel-mosaic": 8,
  "flash-strobe": 9,
  "neon-edge": 10,
  "mirror-split": 11,
  "fisheye-lens": 12,
  "old-film": 13,
  "thermal-vision": 14,
  "comic-halftone": 15,
  "water-ripple": 16,
  "radial-blur": 17,
  "deep-glow": 18,
  "optics-warp": 19,
  "s-shake": 20,
  "selective-emissive": 21,
  "ghost-echo": 22,
  "radial-godrays": 23,
  "saber-plasma": 24,
  "mosaic-bass": 25,
  "shattered-glass": 26,
  "curved-letterbox": 27,
  "halftone-glow": 28,
  "rztrc-cards": 29,
  "warp-bend-shake": 30,
  "warp-puddle": 31,
  "circular-shake": 32,
};

export interface RenderFrameInput {
  toSource: TexImageSource;
  fromSource: TexImageSource | null;
  transitionKind: TransitionKind;
  transitionProgress: number; // 0..1
  timeSec: number;
  beatPulse: number; // 0..1
  colorGrade: ColorGradeParams;
  colorWheels: ColorWheelsParams;
  hsl: HslParams;
  chromaKey: ChromaKeyParams;
  activeEffects: EffectInstance[];
  compareSplitX: number; // -1 = disabled, 0..1 = split wipe
  /** Optional GPU Dual-Null Motion Rig transform [dx, dy, scaleMul, rotRad] applied with mirrored Motion Tile */
  rigTransform?: [number, number, number, number];
  /** Focal anchor point [anchorX, anchorY] in 0..1 */
  rigAnchor?: [number, number];
  /** Instantaneous velocity vector [vx, vy, vScale, vRot] driving GPU velocity-linked motion blur */
  motionVel?: [number, number, number, number];
}

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type);
  if (!sh) throw new Error("Failed to allocate WebGL shader.");
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh) || "Unknown shader error";
    gl.deleteShader(sh);
    throw new Error(`Shader compile error: ${log}`);
  }
  return sh;
}

function createProgram(gl: WebGL2RenderingContext, vertSrc: string, fragSrc: string): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vertSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
  const prog = gl.createProgram();
  if (!prog) throw new Error("Failed to create WebGL program.");
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog) || "Unknown link error";
    gl.deleteProgram(prog);
    throw new Error(`Program link error: ${log}`);
  }
  return prog;
}

function create2DTexture(gl: WebGL2RenderingContext): WebGLTexture {
  const tex = gl.createTexture();
  if (!tex) throw new Error("Failed to allocate 2D texture.");
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return tex;
}

/**
 * Lumi-style WebGL2 Ping-Pong Framebuffer Compositor.
 * Reuses 2 pooled FBO render targets across arbitrary chains of effects
 * without per-frame GPU texture allocations.
 */
export class PingPongCompositor {
  private gl: WebGL2RenderingContext;
  private vao: WebGLVertexArrayObject | null;
  private progTransition: WebGLProgram;
  private progColorGrade: WebGLProgram;
  private progEffect: WebGLProgram;

  private texFrom: WebGLTexture;
  private texTo: WebGLTexture;
  private fbos: [WebGLFramebuffer, WebGLFramebuffer];
  private fboTex: [WebGLTexture, WebGLTexture];
  private fboWidth = 0;
  private fboHeight = 0;

  private lutTextures = new Map<string, WebGLTexture>();
  private disposed = false;

  constructor(canvas: HTMLCanvasElement, initialLuts: LutPreset[]) {
    const gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      preserveDrawingBuffer: true,
      powerPreference: "high-performance",
    });
    if (!gl) {
      throw new Error("WebGL2 is unavailable in this browser.");
    }
    this.gl = gl;
    this.vao = gl.createVertexArray();

    this.progTransition = createProgram(gl, FULLSCREEN_VERT, TRANSITION_FRAG);
    this.progColorGrade = createProgram(gl, FULLSCREEN_VERT, COLOR_GRADE_MEGA_FRAG);
    this.progEffect = createProgram(gl, FULLSCREEN_VERT, EFFECT_PASS_FRAG);

    this.texFrom = create2DTexture(gl);
    this.texTo = create2DTexture(gl);

    const fbo0 = gl.createFramebuffer();
    const fbo1 = gl.createFramebuffer();
    if (!fbo0 || !fbo1) throw new Error("Failed to allocate ping-pong FBOs.");
    this.fbos = [fbo0, fbo1];
    this.fboTex = [create2DTexture(gl), create2DTexture(gl)];

    for (const lut of initialLuts) {
      this.registerLut(lut);
    }

    this.ensureSize(canvas.width || 1280, canvas.height || 720);
  }

  public registerLut(lut: LutPreset): void {
    if (!lut.data || this.disposed) return;
    const gl = this.gl;
    const existing = this.lutTextures.get(lut.id);
    if (existing) gl.deleteTexture(existing);

    const tex = gl.createTexture();
    if (!tex) return;
    gl.bindTexture(gl.TEXTURE_3D, tex);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
    gl.texImage3D(
      gl.TEXTURE_3D,
      0,
      gl.RGBA8,
      lut.size,
      lut.size,
      lut.size,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      lut.data
    );
    this.lutTextures.set(lut.id, tex);
  }

  public ensureSize(width: number, height: number): void {
    if (this.disposed) return;
    const w = Math.max(2, Math.floor(width));
    const h = Math.max(2, Math.floor(height));
    if (w === this.fboWidth && h === this.fboHeight) return;

    const gl = this.gl;
    this.fboWidth = w;
    this.fboHeight = h;

    for (let i = 0; i < 2; i++) {
      gl.bindTexture(gl.TEXTURE_2D, this.fboTex[i]);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbos[i]);
      gl.framebufferTexture2D(
        gl.FRAMEBUFFER,
        gl.COLOR_ATTACHMENT0,
        gl.TEXTURE_2D,
        this.fboTex[i],
        0
      );
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  public render(input: RenderFrameInput): void {
    if (this.disposed) return;
    const gl = this.gl;
    const w = gl.canvas.width;
    const h = gl.canvas.height;
    this.ensureSize(w, h);

    gl.bindVertexArray(this.vao);
    gl.viewport(0, 0, w, h);

    // Upload current video/demo frame to texTo
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texTo);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, input.toSource);

    if (input.fromSource && input.transitionKind !== "none" && input.transitionProgress < 0.999) {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.texFrom);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, input.fromSource);
    }

    // PASS 0: Transition/Source blit -> FBO 0 (flips Y once so all subsequent passes are right-side-up)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbos[0]);
    gl.useProgram(this.progTransition);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texFrom);
    gl.uniform1i(gl.getUniformLocation(this.progTransition, "u_fromTex"), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.texTo);
    gl.uniform1i(gl.getUniformLocation(this.progTransition, "u_toTex"), 1);
    gl.uniform1f(gl.getUniformLocation(this.progTransition, "u_progress"), input.transitionProgress);
    gl.uniform1i(
      gl.getUniformLocation(this.progTransition, "u_mode"),
      input.fromSource ? TRANSITION_CODE[input.transitionKind] : 0
    );
    gl.uniform1f(gl.getUniformLocation(this.progTransition, "u_time"), input.timeSec);
    const rt = input.rigTransform ?? [0, 0, 1, 0];
    const ra = input.rigAnchor ?? [0.5, 0.5];
    const mv = input.motionVel ?? [0, 0, 0, 0];
    gl.uniform4f(gl.getUniformLocation(this.progTransition, "u_rigTransform"), rt[0], rt[1], rt[2], rt[3]);
    gl.uniform2f(gl.getUniformLocation(this.progTransition, "u_anchor"), ra[0], ra[1]);
    gl.uniform4f(gl.getUniformLocation(this.progTransition, "u_motionVel"), mv[0], mv[1], mv[2], mv[3]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    const enabledFx = input.activeEffects
      .filter((fx) => fx.enabled && fx.intensity > 0.001)
      .sort((a, b) => a.zOrder - b.zOrder);

    // PASS 1: Unified Color Grade + 3D LUT + Wheels + 8-Band HSL + Grain + ChromaKey
    const writeGradeToScreen = enabledFx.length === 0;
    gl.bindFramebuffer(gl.FRAMEBUFFER, writeGradeToScreen ? null : this.fbos[1]);
    gl.useProgram(this.progColorGrade);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.fboTex[0]);
    gl.uniform1i(gl.getUniformLocation(this.progColorGrade, "u_inputTex"), 0);

    const lutTex =
      this.lutTextures.get(input.colorGrade.lutId) ?? this.lutTextures.get("none") ?? null;
    if (lutTex) {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_3D, lutTex);
      gl.uniform1i(gl.getUniformLocation(this.progColorGrade, "u_lutTex"), 1);
    }

    const c = computeColorUniforms(input.colorGrade);
    gl.uniform3fv(gl.getUniformLocation(this.progColorGrade, "u_wbRowR"), c.wbRowR);
    gl.uniform3fv(gl.getUniformLocation(this.progColorGrade, "u_wbRowG"), c.wbRowG);
    gl.uniform3fv(gl.getUniformLocation(this.progColorGrade, "u_wbRowB"), c.wbRowB);
    gl.uniform1f(gl.getUniformLocation(this.progColorGrade, "u_brightnessExp"), c.brightnessExp);
    gl.uniform1f(gl.getUniformLocation(this.progColorGrade, "u_contrastGain"), c.contrastGain);
    gl.uniform1f(gl.getUniformLocation(this.progColorGrade, "u_saturation"), input.colorGrade.saturation);
    gl.uniform1f(gl.getUniformLocation(this.progColorGrade, "u_shadowExp"), c.shadowExp);
    gl.uniform1f(gl.getUniformLocation(this.progColorGrade, "u_highlightExp"), c.highlightExp);
    gl.uniform1f(gl.getUniformLocation(this.progColorGrade, "u_bwSlope"), c.bwSlope);
    gl.uniform1f(gl.getUniformLocation(this.progColorGrade, "u_bwBias"), c.bwBias);
    gl.uniform1f(gl.getUniformLocation(this.progColorGrade, "u_fade"), input.colorGrade.fade);
    gl.uniform1f(gl.getUniformLocation(this.progColorGrade, "u_vignette"), input.colorGrade.vignette);
    gl.uniform1f(gl.getUniformLocation(this.progColorGrade, "u_grain"), input.colorGrade.grain);
    gl.uniform1f(
      gl.getUniformLocation(this.progColorGrade, "u_lutIntensity"),
      input.colorGrade.lutId === "none" ? 0 : input.colorGrade.lutIntensity
    );
    gl.uniform1f(gl.getUniformLocation(this.progColorGrade, "u_time"), input.timeSec);

    gl.uniform3fv(gl.getUniformLocation(this.progColorGrade, "u_lift"), input.colorWheels.lift);
    gl.uniform3fv(gl.getUniformLocation(this.progColorGrade, "u_gamma"), input.colorWheels.gamma);
    gl.uniform3fv(gl.getUniformLocation(this.progColorGrade, "u_gain"), input.colorWheels.gain);
    gl.uniform1f(gl.getUniformLocation(this.progColorGrade, "u_lumaMix"), input.colorWheels.lumaMix);

    const hslFlat = new Float32Array(24);
    for (let i = 0; i < 8; i++) {
      const band = input.hsl[HSL_ORDER[i]];
      hslFlat[i * 3] = band.hue;
      hslFlat[i * 3 + 1] = band.saturation;
      hslFlat[i * 3 + 2] = band.luminance;
    }
    gl.uniform3fv(gl.getUniformLocation(this.progColorGrade, "u_hsl[0]"), hslFlat);

    gl.uniform1i(
      gl.getUniformLocation(this.progColorGrade, "u_chromaEnabled"),
      input.chromaKey.enabled ? 1 : 0
    );
    gl.uniform3fv(
      gl.getUniformLocation(this.progColorGrade, "u_chromaKeyColor"),
      input.chromaKey.keyColor
    );
    gl.uniform1f(
      gl.getUniformLocation(this.progColorGrade, "u_chromaSimilarity"),
      input.chromaKey.similarity
    );
    gl.uniform1f(
      gl.getUniformLocation(this.progColorGrade, "u_chromaSmoothness"),
      input.chromaKey.smoothness
    );
    gl.uniform1f(
      gl.getUniformLocation(this.progColorGrade, "u_chromaSpill"),
      input.chromaKey.spillSuppression
    );
    gl.uniform1f(
      gl.getUniformLocation(this.progColorGrade, "u_compareSplitX"),
      input.compareSplitX
    );

    gl.drawArrays(gl.TRIANGLES, 0, 3);

    if (writeGradeToScreen) return;

    // PASS 2..N: Ping-Pong EffectPackage Chain
    let readIdx = 1;
    gl.useProgram(this.progEffect);
    for (let i = 0; i < enabledFx.length; i++) {
      const fx = enabledFx[i];
      const isLast = i === enabledFx.length - 1;
      const writeIdx = 1 - readIdx;

      gl.bindFramebuffer(gl.FRAMEBUFFER, isLast ? null : this.fbos[writeIdx]);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.fboTex[readIdx]);
      gl.uniform1i(gl.getUniformLocation(this.progEffect, "u_inputTex"), 0);
      gl.uniform1i(gl.getUniformLocation(this.progEffect, "u_effectKind"), EFFECT_CODE[fx.kind]);
      gl.uniform1f(gl.getUniformLocation(this.progEffect, "u_intensity"), fx.intensity);
      gl.uniform1f(gl.getUniformLocation(this.progEffect, "u_speed"), fx.speed);
      gl.uniform1f(gl.getUniformLocation(this.progEffect, "u_time"), input.timeSec);
      gl.uniform1f(
        gl.getUniformLocation(this.progEffect, "u_beatPulse"),
        fx.beatReactive ? input.beatPulse : 0
      );
      gl.uniform2f(gl.getUniformLocation(this.progEffect, "u_resolution"), w, h);

      gl.drawArrays(gl.TRIANGLES, 0, 3);
      readIdx = writeIdx;
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const gl = this.gl;
    gl.deleteProgram(this.progTransition);
    gl.deleteProgram(this.progColorGrade);
    gl.deleteProgram(this.progEffect);
    gl.deleteTexture(this.texFrom);
    gl.deleteTexture(this.texTo);
    this.fboTex.forEach((t) => gl.deleteTexture(t));
    this.fbos.forEach((f) => gl.deleteFramebuffer(f));
    this.lutTextures.forEach((t) => gl.deleteTexture(t));
    if (this.vao) gl.deleteVertexArray(this.vao);
  }
}
