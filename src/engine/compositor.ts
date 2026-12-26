import { DEFAULT_TRANSITION_PRISM } from "./catalog";
import { computeColorUniforms } from "./colorMath";
import {
  COLOR_GRADE_MEGA_FRAG,
  effectFragSource,
  FULLSCREEN_VERT,
  PLAIN_FRAG,
  transitionFragSource,
} from "./shaders";
import {
  US_PER_SEC,
  type ChromaKeyParams,
  type ClipNest,
  type ColorGradeParams,
  type ColorWheelsParams,
  type EffectInstance,
  type EffectKind,
  type HslChannelId,
  type HslParams,
  type LutPreset,
  type TransitionKind,
  type TransitionParams,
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
  "plasma-whip-v2": 28,
  "laser-whip-v2": 29,
  "starburst-v2": 30,
  "indigo-defocus-v2": 31,
  "mask-iris-dive": 32,
  "mask-slash-wipe": 33,
  "mask-path-reveal": 34,
  "mask-luma-matte": 35,
  "mask-foreground-wipe": 36,
  "silk-leak": 37,
  "light-streaks": 38,
  "mask-iris-close": 39,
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
  "rztrc-cards-v2": 33,
  "beat-dip": 34,
  "hit-flash": 35,
  "hit-blur": 36,
  "rush-blur": 37,
  "floor-shade": 38,
  "frame-tear": 39,
  "frame-invert": 40,
  "frame-smear": 41,
  "cold-flash": 42,
  "frame-burst": 43,
  "warp-hit": 44,
  "warp-rush": 45,
  "shard-burst": 46,
  "ink-reveal": 47,
  "ink-close": 48,
  "heat-reveal": 49,
  "line-glow": 50,
  "fade-black": 51,
  "whip-out": 52,
  "blood-rush": 53,
  "channel-slip": 54,
  "edge-blur": 55,
  "row-shred": 56,
  "dot-lattice": 57,
  "tape-bleed": 58,
};

/** The colours of one picture. While one colour table fades into another it also names that one and how far it has come in */
export interface FrameGrade extends ColorGradeParams {
  nextLutId?: string;
  lutMix?: number;
}

export interface RenderFrameInput {
  toSource: TexImageSource;
  fromSource: TexImageSource | null;
  transitionKind: TransitionKind;
  transitionProgress: number; // 0..1
  timeSec: number;
  beatPulse: number; // 0..1
  colorGrade: FrameGrade;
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
  /** Same three for the outgoing clip during a transition (rig* / motionVel drive the incoming one) */
  fromRigTransform?: [number, number, number, number];
  fromRigAnchor?: [number, number];
  fromMotionVel?: [number, number, number, number];
  /** Where the clip's own camera stands when the shutter closes, and the shape of its lens at open and close */
  shutter?: CameraShutter;
  fromShutter?: CameraShutter;
  transitionParams?: TransitionParams;
  /** Grade the picture before its camera, so defocus and motion blur mix finished colours. Not during a transition */
  colorsFirst?: boolean;
  /** Black outside the picture instead of its mirror image */
  open?: boolean;
  fromOpen?: boolean;
  /** The V2 clip with its own camera, blur and colours, over the graded V1 picture and under the effects */
  layer?: FrameLayer;
}

export interface FrameLayer {
  /** Transparent where nothing covers V1 */
  source: TexImageSource;
  transform: [number, number, number, number];
  shutter: CameraShutter;
  mirror: boolean;
  /** Only what is brighter than this shows, 0 = everything */
  luma: number;
  /** How wide the edge between shown and hidden is */
  lumaSoft: number;
  nest?: ClipNest;
  colorGrade: FrameGrade;
}

export type Warp = [stretch: number, bow: number, bowX: number];

export interface CameraShutter {
  transform: [number, number, number, number];
  bend: [number, number];
  /** Stretch, arc and arc on its side at open and close */
  warp?: [Warp, Warp];
  /** Defocus radius as a fraction of the frame height */
  defocus?: number;
}

/** Every copy of a nested picture, nearest first: its size against the clip's own pose and its turn in radians */
export function nestCopies(nest: ClipNest, scale: number): Array<{ size: number; turn: number }> {
  const step = ((nest.turnDeg ?? 0) * Math.PI) / 180;
  if (!nest.depths) return Array.from({ length: Math.max(1, Math.round(nest.copies)) }, (_, i) => ({ size: nest.ratio ** i, turn: i * step }));
  // Twice as far away is half as big. A copy the camera has passed is gone
  return nest.depths.flatMap((depth, i) => (1 + depth * scale > 0.02 ? [{ size: 1 / (1 + depth * scale), turn: i * step }] : []));
}

/** Straight lines between the points, held before the first and after the last */
export function strengthAt(points: Array<{ atUs: number; value: number }>, us: number): number {
  const next = points.findIndex((p) => p.atUs >= us);
  if (next <= 0) return (next ? points[points.length - 1] : points[0])?.value ?? 1;
  const [a, b] = [points[next - 1], points[next]];
  return a.value + ((b.value - a.value) * (us - a.atUs)) / Math.max(1, b.atUs - a.atUs);
}

const PATH_POINTS = 64;

/** Per-kind defaults for the parts of TransitionParams a caller leaves out */
const TRANSITION_ANGLE: Partial<Record<TransitionKind, number>> = {
  "mask-slash-wipe": 22,
  "mask-foreground-wipe": 8,
};

interface FlatPath {
  /** xy pairs in height units around the centroid */
  points: Float32Array;
  count: number;
  center: [number, number];
  coverScale: number;
}

/**
 * Flatten a closed cubic-bezier path to a polyline for the signed-distance shader, and work
 * out the scale at which it covers the whole frame.
 */
function flattenTransitionPath(params: TransitionParams | undefined, aspect: number): FlatPath {
  const path = params?.path;
  const pts: [number, number][] = [];
  if (path && path.length >= 3) {
    const n = Math.min(16, path.length);
    const steps = Math.floor(PATH_POINTS / n);
    for (let i = 0; i < n; i++) {
      const a = path[i];
      const b = path[(i + 1) % n];
      for (let s = 0; s < steps; s++) {
        const t = s / steps;
        const m = 1 - t;
        const bez = (p0: number, o: number, i1: number, p1: number) =>
          m * m * m * p0 + 3 * m * m * t * (p0 + o) + 3 * m * t * t * (p1 + i1) + t * t * t * p1;
        pts.push([
          bez(a.x, a.outX ?? 0, b.inX ?? 0, b.x) * aspect,
          bez(a.y, a.outY ?? 0, b.inY ?? 0, b.y),
        ]);
      }
    }
  } else {
    // Default: softened hexagonal aperture
    for (let i = 0; i < PATH_POINTS; i++) {
      const th = (i / PATH_POINTS) * Math.PI * 2;
      const hex = Math.cos(Math.PI / 6) / Math.cos((th % (Math.PI / 3)) - Math.PI / 6);
      const r = 0.26 * (0.25 + 0.75 * hex);
      pts.push([0.5 * aspect + r * Math.cos(th), 0.5 + r * Math.sin(th)]);
    }
  }

  const mx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
  const my = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  const center: [number, number] = [
    params?.centerX !== undefined ? params.centerX * aspect : mx,
    params?.centerY !== undefined ? params.centerY : my,
  ];

  const points = new Float32Array(PATH_POINTS * 2);
  let inner = Infinity;
  let inside = false;
  pts.forEach((p, i) => {
    const ax = p[0] - mx;
    const ay = p[1] - my;
    points[i * 2] = ax;
    points[i * 2 + 1] = ay;
    const q = pts[(i + 1) % pts.length];
    const bx = q[0] - mx;
    const by = q[1] - my;
    const ex = bx - ax;
    const ey = by - ay;
    const t = Math.max(0, Math.min(1, -(ax * ex + ay * ey) / Math.max(1e-9, ex * ex + ey * ey)));
    inner = Math.min(inner, Math.hypot(ax + ex * t, ay + ey * t));
    if (ay > 0 !== by > 0 && ax - (ay * ex) / ey > 0) inside = !inside;
  });
  const far = Math.hypot(
    Math.max(center[0], aspect - center[0]),
    Math.max(center[1], 1 - center[1])
  );
  // A concave shape whose centroid falls outside it has no covering disc; just grow it hard
  const coverScale = inside ? Math.min(40, (far + 0.1) / Math.max(0.02, inner)) : 40;
  return { points, count: pts.length, center, coverScale };
}

export interface RenderOptions {
  /**
   * Block until every program this frame needs is linked. Exports must set this; without it
   * a frame may show the plain clip or skip an effect while its program is still compiling.
   */
  waitForPrograms?: boolean;
}

interface ProgramEntry {
  prog: WebGLProgram;
  shaders: WebGLShader[];
  state: "linking" | "ready" | "failed";
  error?: string;
  locations: Map<string, WebGLUniformLocation | null>;
}

/** Column-major mat2 + offset equivalent to rotating/scaling about the anchor in pixel space */
function rigMatrix(
  rig: [number, number, number, number] | undefined,
  anchor: [number, number] | undefined,
  aspect: number,
  smallest = 0.22
): { m: [number, number, number, number]; b: [number, number] } {
  const [dx, dy, scale, rot] = rig ?? [0, 0, 1, 0];
  const [ax, ay] = anchor ?? [0.5, 0.5];
  const s = Math.max(smallest, scale);
  const ca = Math.cos(-rot) / s;
  const sa = Math.sin(-rot) / s;
  const m: [number, number, number, number] = [ca, sa * aspect, -sa / aspect, ca];
  const px = ax + dx;
  const py = ay + dy;
  return { m, b: [ax - (m[0] * px + m[2] * py), ay - (m[1] * px + m[3] * py)] };
}

function create2DTexture(gl: WebGL2RenderingContext, wrap: number): WebGLTexture {
  const tex = gl.createTexture();
  if (!tex) throw new Error("Failed to allocate 2D texture.");
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
  return tex;
}

/**
 * Lumi-style WebGL2 Ping-Pong Framebuffer Compositor.
 * Reuses 2 pooled FBO render targets across arbitrary chains of effects
 * without per-frame GPU texture allocations.
 */
export class PingPongCompositor {
  private gl: WebGL2RenderingContext;
  private vao: WebGLVertexArrayObject | null = null;
  /** KHR_parallel_shader_compile: links run off the main thread and can be polled */
  private parallel: { COMPLETION_STATUS_KHR: number } | null = null;
  private programs = new Map<string, ProgramEntry>();

  private texFrom!: WebGLTexture;
  private texTo!: WebGLTexture;
  private texLayer!: WebGLTexture;
  private fbos!: [WebGLFramebuffer, WebGLFramebuffer];
  private fboTex!: [WebGLTexture, WebGLTexture];
  /** The graded picture before its camera, only made when a clip asks for it */
  private early: { tex: WebGLTexture; fbo: WebGLFramebuffer; w: number; h: number } | null = null;
  private fboWidth = 0;
  private fboHeight = 0;

  private lutTextures = new Map<string, WebGLTexture>();
  private luts = new Map<string, LutPreset>();
  private lost = false;
  private disposed = false;
  private canvas: HTMLCanvasElement;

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
    this.canvas = canvas;
    if (gl.isContextLost()) throw new Error("The WebGL2 context is lost.");
    for (const lut of initialLuts) this.luts.set(lut.id, lut);
    this.createResources();
    canvas.addEventListener("webglcontextlost", this.handleLost);
    canvas.addEventListener("webglcontextrestored", this.handleRestored);
  }

  /** Everything that dies with the context. Only the plain and grade programs are started up front. */
  private createResources(): void {
    const gl = this.gl;
    this.vao = gl.createVertexArray();
    this.parallel = gl.getExtension("KHR_parallel_shader_compile");
    this.programs.clear();
    this.lutTextures.clear();

    this.texFrom = create2DTexture(gl, gl.MIRRORED_REPEAT);
    this.texTo = create2DTexture(gl, gl.MIRRORED_REPEAT);
    this.texLayer = create2DTexture(gl, gl.CLAMP_TO_EDGE);

    const fbo0 = gl.createFramebuffer();
    const fbo1 = gl.createFramebuffer();
    if (!fbo0 || !fbo1) throw new Error("Failed to allocate ping-pong FBOs.");
    this.fbos = [fbo0, fbo1];
    this.fboTex = [create2DTexture(gl, gl.CLAMP_TO_EDGE), create2DTexture(gl, gl.CLAMP_TO_EDGE)];
    this.fboWidth = 0;
    this.fboHeight = 0;
    this.early = null;

    for (const lut of this.luts.values()) this.uploadLut(lut);
    this.ensureSize(this.canvas.width || 1280, this.canvas.height || 720);

    this.startProgram("plain", PLAIN_FRAG);
    this.startProgram("grade", COLOR_GRADE_MEGA_FRAG);
    this.resolve("plain", true); // tiny; the grade program finishes linking in the background
  }

  private handleLost = (event: Event): void => {
    event.preventDefault(); // without this the context is never restored
    this.lost = true;
    this.programs.clear();
  };

  private handleRestored = (): void => {
    if (this.disposed) return;
    try {
      this.createResources();
      this.lost = false;
    } catch (err) {
      console.error("Could not rebuild the WebGL2 compositor after a context loss.", err);
    }
  };

  /** Compile and link without querying any status, so the caller is not blocked */
  private startProgram(key: string, fragSrc: string): void {
    const gl = this.gl;
    if (this.programs.has(key) || gl.isContextLost()) return;
    const prog = gl.createProgram();
    if (!prog) return;
    const shaders: WebGLShader[] = [];
    for (const [type, src] of [
      [gl.VERTEX_SHADER, FULLSCREEN_VERT],
      [gl.FRAGMENT_SHADER, fragSrc],
    ] as const) {
      const shader = gl.createShader(type);
      if (!shader) return;
      gl.shaderSource(shader, src);
      gl.compileShader(shader);
      gl.attachShader(prog, shader);
      shaders.push(shader);
    }
    gl.linkProgram(prog);
    this.programs.set(key, { prog, shaders, state: "linking", locations: new Map() });
  }

  /**
   * The program if it is usable now. With `wait` it blocks until linked and throws on failure;
   * otherwise it returns null while compiling (or after a failure, which is logged once).
   */
  private resolve(key: string, wait: boolean): ProgramEntry | null {
    const gl = this.gl;
    const entry = this.programs.get(key);
    if (!entry) {
      if (wait) throw new Error(`WebGL context lost: shader "${key}" could not be created.`);
      return null;
    }
    if (entry.state === "linking") {
      if (!wait && this.parallel && !gl.getProgramParameter(entry.prog, this.parallel.COMPLETION_STATUS_KHR)) {
        return null;
      }
      if (gl.getProgramParameter(entry.prog, gl.LINK_STATUS)) {
        entry.state = "ready";
      } else {
        if (gl.isContextLost()) {
          this.programs.delete(key);
          if (wait) throw new Error(`WebGL context lost while compiling shader "${key}".`);
          return null;
        }
        const logs = [
          ...entry.shaders.map((s) => gl.getShaderInfoLog(s)),
          gl.getProgramInfoLog(entry.prog),
        ].filter(Boolean);
        entry.state = "failed";
        entry.error = `Shader "${key}" failed to link: ${logs.join(" | ") || `no driver log (GL error ${gl.getError()})`}`;
        console.error(entry.error);
      }
      entry.shaders.forEach((s) => gl.deleteShader(s));
    }
    if (entry.state === "failed") {
      if (wait) throw new Error(entry.error);
      return null;
    }
    return entry;
  }

  private transitionProgram(kind: TransitionKind): string {
    const code = TRANSITION_CODE[kind];
    const key = `transition:${kind}`;
    if (!this.programs.has(key)) this.startProgram(key, transitionFragSource(code));
    return key;
  }

  private effectProgram(kind: EffectKind): string {
    const key = `effect:${kind}`;
    if (!this.programs.has(key)) this.startProgram(key, effectFragSource(EFFECT_CODE[kind]));
    return key;
  }

  /** Start compiling the programs a timeline will need, without blocking */
  public prewarm(transitionKinds: Iterable<TransitionKind>, effectKinds: Iterable<EffectKind> = []): void {
    if (this.disposed || this.lost) return;
    for (const kind of transitionKinds) if (kind !== "none") this.transitionProgram(kind);
    for (const kind of effectKinds) this.effectProgram(kind);
  }

  /** Non-blocking where the browser supports parallel compile; starts the compile if needed */
  public isTransitionReady(kind: TransitionKind): boolean {
    if (kind === "none") return true;
    if (this.disposed || this.lost) return false;
    return this.resolve(this.transitionProgram(kind), false) !== null;
  }

  public isEffectReady(kind: EffectKind): boolean {
    if (this.disposed || this.lost) return false;
    return this.resolve(this.effectProgram(kind), false) !== null;
  }

  private loc(entry: ProgramEntry, name: string): WebGLUniformLocation | null {
    let l = entry.locations.get(name);
    if (l === undefined) entry.locations.set(name, (l = this.gl.getUniformLocation(entry.prog, name)));
    return l;
  }

  public registerLut(lut: LutPreset): void {
    if (!lut.data || this.disposed) return;
    this.luts.set(lut.id, lut);
    if (!this.lost) this.uploadLut(lut);
  }

  private uploadLut(lut: LutPreset): void {
    if (!lut.data) return;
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

  /**
   * Draw one frame. Returns false if anything was substituted or skipped because a program
   * was still compiling (never the case with `waitForPrograms`, which throws instead).
   */
  public render(input: RenderFrameInput, options: RenderOptions = {}): boolean {
    const wait = options.waitForPrograms ?? false;
    if (this.disposed) return false;
    const gl = this.gl;
    if (this.lost || gl.isContextLost()) {
      if (wait) throw new Error("WebGL context lost: cannot render this frame.");
      return false;
    }
    const w = gl.canvas.width;
    const h = gl.canvas.height;
    this.ensureSize(w, h);
    let complete = true;

    const nowUs = input.timeSec * US_PER_SEC;
    const enabledFx = input.activeEffects
      .map((fx) => (fx.strength ? { ...fx, intensity: fx.intensity * strengthAt(fx.strength, nowUs - fx.startUs) } : fx))
      .filter((fx) => fx.enabled && fx.intensity > 0.001)
      .sort((a, b) => a.zOrder - b.zOrder);

    // Start everything this frame needs before waiting on any of it
    const progress = input.transitionProgress;
    const inTransition =
      !!input.fromSource && input.transitionKind !== "none" && progress > 0.001 && progress < 0.999;
    const transitionKey = inTransition ? this.transitionProgram(input.transitionKind) : null;
    const fxKeys = enabledFx.map((fx) => this.effectProgram(fx.kind));

    const transition = transitionKey ? this.resolve(transitionKey, wait) : null;
    if (transitionKey && !transition) complete = false;
    const passes: { fx: EffectInstance; program: ProgramEntry }[] = [];
    enabledFx.forEach((fx, i) => {
      const program = this.resolve(fxKeys[i], wait);
      if (program) passes.push({ fx, program });
      else complete = false;
    });
    const plain = this.resolve("plain", true)!;
    const grade = this.resolve("grade", wait);
    if (!grade) {
      complete = false;
      passes.length = 0;
    }

    gl.bindVertexArray(this.vao);
    gl.viewport(0, 0, w, h);

    const hasFrom = !!input.fromSource && input.transitionKind !== "none" && progress < 0.999;
    // Upload current video/demo frame to texTo
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.texTo);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, input.toSource);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texFrom);
    if (hasFrom) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, input.fromSource!);
    }

    const aspect = w / Math.max(1, h);
    // Keyframes may shrink a picture to almost nothing, the ready-made rigs stop earlier
    const to = rigMatrix(input.rigTransform, input.rigAnchor, aspect, input.shutter ? 0.02 : undefined);
    const from = rigMatrix(input.fromRigTransform, input.fromRigAnchor, aspect, input.fromShutter ? 0.02 : undefined);
    const drawPlain = (side: "from" | "to" | "layer") => {
      const layer = side === "layer" ? input.layer : undefined;
      const rig = layer ? rigMatrix(layer.transform, undefined, aspect, 0.02) : side === "from" ? from : to;
      const anchor = (layer ? undefined : side === "from" ? input.fromRigAnchor : input.rigAnchor) ?? [0.5, 0.5];
      const mv = (layer ? undefined : side === "from" ? input.fromMotionVel : input.motionVel) ?? [0, 0, 0, 0];
      gl.useProgram(plain.prog);
      gl.uniform1i(this.loc(plain, "u_tex"), side === "to" ? 1 : 0);
      gl.uniform1i(this.loc(plain, "u_open"), (layer ? !layer.mirror : side === "from" ? input.fromOpen : input.open) ? 1 : 0);
      gl.uniform2f(this.loc(plain, "u_luma"), layer?.luma ?? 0, layer?.lumaSoft ?? 0.55);
      const nest = layer?.nest;
      const copies = nest ? nestCopies(nest, (layer.transform[2] + layer.shutter.transform[2]) / 2) : [{ size: 1, turn: 0 }];
      gl.uniform1i(this.loc(plain, "u_copies"), copies.length);
      gl.uniform2f(this.loc(plain, "u_nest"), nest?.x ?? 0.5, nest?.y ?? 0.5);
      if (copies.length) gl.uniform3fv(this.loc(plain, "u_copy[0]"), copies.flatMap(({ size, turn }) => [size, Math.cos(turn), Math.sin(turn)]));
      gl.uniformMatrix2fv(this.loc(plain, "u_m"), false, rig.m);
      gl.uniform2f(this.loc(plain, "u_b"), rig.b[0], rig.b[1]);
      gl.uniform2f(this.loc(plain, "u_anchor"), anchor[0], anchor[1]);
      gl.uniform4f(this.loc(plain, "u_motionVel"), mv[0], mv[1], mv[2], mv[3]);
      const shutter = layer ? layer.shutter : side === "from" ? input.fromShutter : input.shutter;
      const close = shutter ? rigMatrix(shutter.transform, undefined, aspect, 0.02) : rig;
      gl.uniform1i(this.loc(plain, "u_shutter"), shutter ? 1 : 0);
      gl.uniformMatrix2fv(this.loc(plain, "u_m2"), false, close.m);
      gl.uniform2f(this.loc(plain, "u_b2"), close.b[0], close.b[1]);
      gl.uniform2f(this.loc(plain, "u_bend"), shutter?.bend[0] ?? 0, shutter?.bend[1] ?? 0);
      gl.uniform3f(this.loc(plain, "u_warp"), ...(shutter?.warp?.[0] ?? ([0, 0, 0] as const)));
      gl.uniform3f(this.loc(plain, "u_warp2"), ...(shutter?.warp?.[1] ?? ([0, 0, 0] as const)));
      gl.uniform2f(this.loc(plain, "u_frame"), w, h);
      const soft = (shutter?.defocus ?? 0) * h;
      gl.uniform1f(this.loc(plain, "u_defocus"), soft);
      const way = shutter ? Math.max(...[[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => {
        const at = (r: typeof rig, i: 0 | 1) => r.m[i] * x + r.m[i + 2] * y + r.b[i];
        return Math.hypot((at(close, 0) - at(rig, 0)) * w, (at(close, 1) - at(rig, 1)) * h);
      })) : 0;
      const small = soft > 0.6 || copies.length > 1 || way > 64;
      if (small) {
        // Wide blurs, long streaks and nested copies read a smaller copy of the picture, so few samples still look smooth
        gl.activeTexture(side === "to" ? gl.TEXTURE1 : gl.TEXTURE0);
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      }
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (small) gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    };
    const mixPlain = (side: "from" | "to", alpha: number) => {
      gl.enable(gl.BLEND);
      gl.blendColor(0, 0, 0, alpha);
      gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA);
      drawPlain(side);
      gl.disable(gl.BLEND);
    };

    // Colours first: the camera, its blur and its streaks then work on the finished picture
    const early = Boolean(input.colorsFirst && grade && input.shutter && !hasFrom);
    if (early && grade) {
      const target = this.earlyTarget(w, h);
      gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
      this.drawGrade(grade, input, input.colorGrade, false, this.texTo);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, target.tex);
    }

    // PASS 0: Transition/Source blit -> FBO 0 (flips Y once so all subsequent passes are right-side-up)
    // Until the grade program is linked, show the clip ungraded straight on screen
    gl.bindFramebuffer(gl.FRAMEBUFFER, grade ? this.fbos[0] : null);
    if (!transition) {
      // Outside a transition, at its ends, or while its program is still compiling
      drawPlain(hasFrom && (progress <= 0.001 || (inTransition && progress < 0.5)) ? "from" : "to");
    } else if (input.transitionKind === "cross-dissolve" && (input.shutter || input.fromShutter)) {
      // Both clips keep their own camera, blur and defocus while they fade into each other
      drawPlain("from");
      mixPlain("to", progress * progress * (3 - 2 * progress));
    } else {
      const t = transition;
      gl.useProgram(t.prog);
      gl.uniform1i(this.loc(t, "u_fromTex"), 0);
      gl.uniform1i(this.loc(t, "u_toTex"), 1);
      gl.uniform1f(this.loc(t, "u_progress"), progress);
      gl.uniform1f(this.loc(t, "u_time"), input.timeSec);
      gl.uniformMatrix2fv(this.loc(t, "u_fromM"), false, from.m);
      gl.uniform2f(this.loc(t, "u_fromB"), from.b[0], from.b[1]);
      gl.uniformMatrix2fv(this.loc(t, "u_toM"), false, to.m);
      gl.uniform2f(this.loc(t, "u_toB"), to.b[0], to.b[1]);
      const ra = input.rigAnchor ?? [0.5, 0.5];
      gl.uniform2f(this.loc(t, "u_anchor"), ra[0], ra[1]);
      gl.uniform1f(this.loc(t, "u_aspect"), aspect);

      const tp = input.transitionParams;
      const angle = tp?.angleDeg ?? TRANSITION_ANGLE[input.transitionKind] ?? 0;
      gl.uniform2f(this.loc(t, "u_center"), tp?.centerX ?? 0.5, tp?.centerY ?? 0.5);
      gl.uniform1f(this.loc(t, "u_angle"), (angle * Math.PI) / 180);
      gl.uniform1f(this.loc(t, "u_feather"), tp?.feather ?? 0.35);
      gl.uniform1f(this.loc(t, "u_prism"), tp?.prism ?? DEFAULT_TRANSITION_PRISM);
      if (input.transitionKind === "mask-path-reveal") {
        const path = flattenTransitionPath(tp, aspect);
        gl.uniform2fv(this.loc(t, "u_path[0]"), path.points);
        gl.uniform1i(this.loc(t, "u_pathCount"), path.count);
        gl.uniform2f(this.loc(t, "u_pathCenter"), path.center[0], path.center[1]);
        gl.uniform1f(this.loc(t, "u_pathScale"), path.coverScale);
      }
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // Ease out of / into the plain clips so neither end of a transition can pop
      const ease = (x: number) => x * x * (3 - 2 * x);
      const side = progress < 0.5 ? "from" : "to";
      const edge = Math.min(progress, 1 - progress) / 0.08;
      if (edge < 1) {
        mixPlain(side, 1 - ease(edge));
      }
    }

    if (!grade) return false;

    const runEffect = ({ fx, program }: (typeof passes)[number], from: WebGLTexture | null, into: WebGLFramebuffer | null) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, into);
      gl.useProgram(program.prog);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, from);
      gl.uniform1i(this.loc(program, "u_inputTex"), 0);
      gl.uniform1f(this.loc(program, "u_intensity"), fx.intensity);
      gl.uniform1f(this.loc(program, "u_speed"), fx.speed);
      gl.uniform1f(this.loc(program, "u_time"), input.timeSec);
      gl.uniform1f(this.loc(program, "u_beatPulse"), fx.beatReactive ? input.beatPulse : 0);
      gl.uniform2f(this.loc(program, "u_resolution"), w, h);
      gl.uniform1i(this.loc(program, "u_beatReactive"), fx.beatReactive ? 1 : 0);
      gl.uniform1f(
        this.loc(program, "u_fxPhase"),
        fx.strength && fx.kind === "fade-black" ? 1 : Math.max(0, Math.min(1, (nowUs - fx.startUs) / Math.max(1, fx.durationUs)))
      );
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    // Effects under the colours work on V1's picture first, back and forth between the two buffers
    let at = 0;
    for (const pass of passes.filter((p) => p.fx.underGrade)) {
      runEffect(pass, this.fboTex[at], this.fbos[1 - at]);
      at = 1 - at;
    }
    const over = passes.filter((p) => !p.fx.underGrade);

    // PASS 1: Unified Color Grade + 3D LUT + Wheels + 8-Band HSL + Grain + ChromaKey
    const graded = over.length === 0 ? null : this.fbos[1 - at];
    gl.bindFramebuffer(gl.FRAMEBUFFER, graded);
    if (early) {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.fbos[at]);
      gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, graded);
    } else this.drawGrade(grade, input, input.colorGrade, false, this.fboTex[at]);

    if (input.layer) {
      // PASS 1b: the V2 clip through its own camera, then graded on top of V1
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.texLayer);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, input.layer.source);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbos[at]);
      drawPlain("layer");
      gl.bindFramebuffer(gl.FRAMEBUFFER, graded);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      this.drawGrade(grade, input, input.layer.colorGrade, true, this.fboTex[at]);
      gl.disable(gl.BLEND);
    }

    // PASS 2..N: the other effects, back and forth again, the last one onto the screen
    over.forEach((pass, i) => {
      at = 1 - at;
      runEffect(pass, this.fboTex[at], i === over.length - 1 ? null : this.fbos[1 - at]);
    });

    // never let an export keep a frame drawn on a dead context
    if (wait && gl.isContextLost()) throw new Error("WebGL context lost while rendering this frame.");
    return complete;
  }

  private earlyTarget(w: number, h: number): { tex: WebGLTexture; fbo: WebGLFramebuffer } {
    const gl = this.gl;
    if (!this.early) {
      const fbo = gl.createFramebuffer();
      if (!fbo) throw new Error("Failed to allocate the early grade buffer.");
      this.early = { tex: create2DTexture(gl, gl.MIRRORED_REPEAT), fbo, w: 0, h: 0 };
    }
    const early = this.early;
    if (early.w !== w || early.h !== h) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, early.tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, early.fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, early.tex, 0);
      Object.assign(early, { w, h });
    }
    return early;
  }

  /** Grade the picture in `from` into the bound target; a layer keeps its see-through parts */
  private drawGrade(grade: ProgramEntry, input: RenderFrameInput, colorGrade: FrameGrade, layer: boolean, from: WebGLTexture | null): void {
    const gl = this.gl;
    gl.useProgram(grade.prog);
    gl.uniform1i(this.loc(grade, "u_layer"), layer ? 1 : 0);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, from);
    gl.uniform1i(this.loc(grade, "u_inputTex"), 0);

    const table = (id: string) => this.lutTextures.get(id) ?? this.lutTextures.get("none") ?? null;
    const { lutId, nextLutId = lutId, lutMix = 0 } = colorGrade;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, table(lutId));
    gl.uniform1i(this.loc(grade, "u_lutTex"), 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_3D, table(nextLutId));
    gl.uniform1i(this.loc(grade, "u_lutNext"), 2);
    gl.uniform1f(this.loc(grade, "u_lutMix"), lutMix);

    const c = computeColorUniforms(colorGrade);
    gl.uniform3fv(this.loc(grade, "u_wbRowR"), c.wbRowR);
    gl.uniform3fv(this.loc(grade, "u_wbRowG"), c.wbRowG);
    gl.uniform3fv(this.loc(grade, "u_wbRowB"), c.wbRowB);
    gl.uniform1f(this.loc(grade, "u_brightnessExp"), c.brightnessExp);
    gl.uniform1f(this.loc(grade, "u_contrastGain"), c.contrastGain);
    gl.uniform1f(this.loc(grade, "u_saturation"), colorGrade.saturation);
    gl.uniform1f(this.loc(grade, "u_shadowExp"), c.shadowExp);
    gl.uniform1f(this.loc(grade, "u_highlightExp"), c.highlightExp);
    gl.uniform1f(this.loc(grade, "u_bwSlope"), c.bwSlope);
    gl.uniform1f(this.loc(grade, "u_bwBias"), c.bwBias);
    gl.uniform1f(this.loc(grade, "u_fade"), colorGrade.fade);
    gl.uniform1f(this.loc(grade, "u_vignette"), colorGrade.vignette);
    gl.uniform1f(this.loc(grade, "u_grain"), colorGrade.grain);
    gl.uniform1f(
      this.loc(grade, "u_lutIntensity"),
      lutId === "none" && nextLutId === "none" ? 0 : colorGrade.lutIntensity
    );
    gl.uniform1f(this.loc(grade, "u_time"), input.timeSec);

    gl.uniform3fv(this.loc(grade, "u_lift"), input.colorWheels.lift);
    gl.uniform3fv(this.loc(grade, "u_gamma"), input.colorWheels.gamma);
    gl.uniform3fv(this.loc(grade, "u_gain"), input.colorWheels.gain);
    gl.uniform1f(this.loc(grade, "u_lumaMix"), input.colorWheels.lumaMix);

    const hslFlat = new Float32Array(24);
    for (let i = 0; i < 8; i++) {
      const band = input.hsl[HSL_ORDER[i]];
      hslFlat[i * 3] = band.hue;
      hslFlat[i * 3 + 1] = band.saturation;
      hslFlat[i * 3 + 2] = band.luminance;
    }
    gl.uniform3fv(this.loc(grade, "u_hsl[0]"), hslFlat);

    gl.uniform1i(
      this.loc(grade, "u_chromaEnabled"),
      input.chromaKey.enabled ? 1 : 0
    );
    gl.uniform3fv(
      this.loc(grade, "u_chromaKeyColor"),
      input.chromaKey.keyColor
    );
    gl.uniform1f(
      this.loc(grade, "u_chromaSimilarity"),
      input.chromaKey.similarity
    );
    gl.uniform1f(
      this.loc(grade, "u_chromaSmoothness"),
      input.chromaKey.smoothness
    );
    gl.uniform1f(
      this.loc(grade, "u_chromaSpill"),
      input.chromaKey.spillSuppression
    );
    gl.uniform1f(
      this.loc(grade, "u_compareSplitX"),
      input.compareSplitX
    );

    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.canvas.removeEventListener("webglcontextlost", this.handleLost);
    this.canvas.removeEventListener("webglcontextrestored", this.handleRestored);
    const gl = this.gl;
    this.programs.forEach((entry) => gl.deleteProgram(entry.prog));
    this.programs.clear();
    gl.deleteTexture(this.texFrom);
    gl.deleteTexture(this.texTo);
    gl.deleteTexture(this.texLayer);
    this.fboTex.forEach((t) => gl.deleteTexture(t));
    this.fbos.forEach((f) => gl.deleteFramebuffer(f));
    if (this.early) {
      gl.deleteTexture(this.early.tex);
      gl.deleteFramebuffer(this.early.fbo);
    }
    this.lutTextures.forEach((t) => gl.deleteTexture(t));
    if (this.vao) gl.deleteVertexArray(this.vao);
  }
}
