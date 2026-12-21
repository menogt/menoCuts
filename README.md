<p align="center">
  <img src="public/brand/menocuts-og.png" alt="menoCuts - Browser WebGL2 & AI Video Editor by Meno Pixels Studio" width="100%" />
</p>

<h1 align="center">menoCuts</h1>

<p align="center">
  <strong>Browser-based WebGL2 GPU &amp; AI Video Editor</strong><br />
  Built by <a href="https://menopixels.studio/">Meno Pixels Studio</a>: combining CapCut-class timeline ergonomics, After Effects Dual-Null motion curves, centered GPU transitions, AI subject matting, kinetic Coolvetica typography, and a Shadow-Draft AI Director inside the browser.
</p>

<p align="center">
  <a href="https://menocuts.vercel.app"><strong>Live Editor</strong></a> &nbsp;&middot;&nbsp;
  <a href="https://menocuts.vercel.app/?amv=rztrc"><strong>Try Apothecary Diaries (rztrc) Preset</strong></a> &nbsp;&middot;&nbsp;
  <a href="https://menocuts.vercel.app/?amv=xenoz"><strong>Try Solo Leveling (Xenoz) Preset</strong></a> &nbsp;&middot;&nbsp;
  <a href="https://menocuts.vercel.app/?amv=dmc"><strong>Try DMC 60s AMV Preset</strong></a>
</p>

---

## Why menoCuts Exists

Modern short-form edits and high-impact AMVs rely on techniques that normally require After Effects plugins, desktop GPU rendering, and hours of manual keyframing: symmetrical cut-centered transitions, Dual-Null easing graphs, circular X/Y shakes with velocity-linked motion blur, subject matting behind captions and stickers, and stepped kinetic typography.

**menoCuts** implements these workflows from scratch as a clean-room web application running directly in **WebGL2 (`#version 300 es`)** and **Web Audio API**, with zero native plugins required in the browser.

<p align="center">
  <img src="docs/rztrc-comparison.jpg" alt="Original After Effects rztrc edit vs menoCuts browser WebGL2 remake" width="100%" />
  <br />
  <sub><em>Original After Effects edit vs. menoCuts browser WebGL2 remake (Apothecary Diaries, frame-synced at 30 fps)</em></sub>
</p>

---

## Core Architecture & Features

### 1. WebGL2 Ping-Pong GPU Compositor (`src/engine/compositor.ts`, `src/engine/shaders.ts`)
- **Multi-pass ping-pong framebuffer pipeline** running GLSL 300 es shaders at full preview resolution.
- **33 GPU Effects** including `deep-glow`, `optics-warp`, `s-shake`, `selective-emissive`, `ghost-echo`, `radial-godrays`, `saber-plasma`, `shattered-glass`, `curved-letterbox`, `halftone-glow`, `rztrc-cards` (3D perspective card stack), `warp-bend-shake`, `warp-puddle`, `circular-shake`, `halation-bloom`, `crt-scan`, `vhs-tape`, and `rgb-prism`.
- **27 Symmetrically Centered Transitions** straddling `[cut - dur/2, cut + dur/2]` with live outgoing and incoming frames (no late cuts or frozen pre-cut frames): `bloom-whip` (Emerald Bloom Whip), `silky-whip` (horizontal speed-streak whip pan), `bokeh-defocus`, `starburst-tunnel`, `fisheye-suction`, `tile-zoom-warp`, `eye-zoom-punch`, `whip-whiteout`, `bleach-impact`, `anamorphic-streak`, `film-burn`, `tunnel-warp`, and standard dissolves/wipes.
- **Professional Color Suite (`src/engine/colorMath.ts`)**: 3-way Lift/Gamma/Gain color wheels, 8-channel HSL mixer, 3D LUT presets, chroma key, vignette, fade, and film grain.

### 2. Dual-Null Motion Rig & Velocity-Linked Blur (`src/engine/motionRig.ts`)
- Inspired by After Effects / Alight Motion AMV graph workflows:
  - **Null 1 (Incoming)** and **Null 2 (Outgoing)** with independent cubic Bezier Value/Speed graphs and custom focal anchor points.
  - **Null 3 (Circular X/Y Shake + Flow Swing + Secondary Scale)** staggering X and Y phase midpoints so motion traces smooth elliptical paths instead of rigid diagonal bounces.
  - **GPU Motion Tile** (`mirrorUV`) preventing black border leaks during rapid zooms and shakes.
  - **8-Tap Velocity-Linked Directional Motion Blur** driven by centered finite-difference derivatives of the rig transform, with a live `MB` toggle in the player toolbar so curves can be inspected raw before turning blur back on.

### 3. Subject Masking & Layered Compositing (`src/engine/masking.ts`)
- Supports **AI Alpha Matte** (`isnet-anime` matte playback), **Dark-Void Keying** (zero-hole smooth luma keying for dark studio shots), **Ellipse**, and **Rounded Rectangle** masks.
- Continuous procedural backdrops (`emerald-studio`, `feet-stage`, `starfield-indigo`, `dim-bg`), feathered rim glow, and behind-subject sticker/text occlusion.

### 4. Coolvetica Kinetic Typography Engine (`src/engine/captions.ts`)
- Ships bundled Coolvetica OpenType webfonts (`public/fonts/`).
- Supports stepped rounded-box pop-ins, per-character `#64A1FA` color chase, width-matched multi-line stacking, constellation scatter, arc lyrics, and classic creator styles (`rztrc-pop`, `rztrc-box`, `rztrc-constellation`, `rztrc-arc`, `punch-yellow`, `crimson-cinema`, `neon-box`, `editorial-serif`).

### 5. CapCut-Class Multi-Track Timeline & Web Audio Engine (`src/components/TimelinePanel.tsx`, `src/engine/audioEngine.ts`)
- Microsecond-precision timeline IR (`src/engine/types.ts`, `src/store/useEditorStore.ts`) with separated Materials registry, `V2` (Overlay PIP), `V1` (Main), `FX`, `Stickers`, `Text`, and `Audio` tracks.
- Magnetic snapping to playhead, clip edges, markers, and detected audio downbeats; ripple delete, blade splitting (`B` / `S`), Q/W head-tail trims, freeze frames, speed curves (`xenoz-twixtor`, `hero`, `montage`, `bullet`, `slam-coast`), track mute/hide/lock, and full Undo/Redo history.
- **Web Audio Graph**: 3-band EQ, dynamics compressor/limiter, beat detection & beat-reactive shader pulses, volume fades, and offline 48 kHz WAV rendering via `OfflineAudioContext`.

### 6. Shadow-Draft AI Director (`src/engine/aiDirector.ts`, `src/app/api/ai-director/route.ts`)
- Non-destructive **Shadow Draft** workflow: describe an edit brief in natural language, preview the proposed `EditOp[]` timeline diff side-by-side with your original draft, then **Commit** or **Discard** in one click.
- Works offline with a zero-latency deterministic compiler and automatically upgrades to Gemini (`gemini-2.5-flash`) when `GEMINI_API_KEY` is configured.

### 7. Dual Export Pipeline
- **Quick Live WebM (Cloud & Browser)**: 100% client-side `canvas.captureStream` + Web Audio `MediaRecorder` export with instant browser download.
- **Master HD MP4 (Local FFmpeg)**: Deterministic frame-by-frame offline renderer (`/api/offline-export`) outputting locked 30/60 fps H.264 + 48 kHz AAC MP4 with zero dropped frames.

---

## Built-In AMV Study Presets

Load any preset directly from the top toolbar or URL query parameter:

| Preset | Query URL | Highlights |
| :--- | :--- | :--- |
| **Apothecary Diaries (`rztrc` style)** | `/?amv=rztrc` | Centered `bloom-whip` & `silky-whip` cuts, `bokeh-defocus` into 3D `"retro"` cards, dark-void emerald masking, Coolvetica stepped pop captions, Dual-Null circular shakes |
| **Solo Leveling (`Xenoz` style)** | `/?amv=xenoz` | Beat-synced Twixtor speed curves, eye-zoom punches, behind-subject occluded typography, deep glow & halation bloom |
| **Devil May Cry (60s AMV)** | `/?amv=dmc` | Multi-clip 60-second beat-locked montage with full audio track, color grading, and reactive GPU FX |
| **Demo Project** | `/` (click **Demo**) | Procedural multi-scene canvas testbench for experimenting without importing files |

---

## Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Space` | Play / Pause |
| `V` | Select tool |
| `B` | Blade tool (click clip to split) |
| `S` / `Ctrl+B` | Split clip at playhead |
| `Q` / `W` | Trim clip left / right edge to playhead |
| `M` | Add timeline marker at playhead |
| `Delete` / `Backspace` | Delete selected clip, effect, sticker, caption, or audio |
| `Ctrl+D` | Duplicate selected clip or audio |
| `Ctrl+Z` / `Ctrl+Shift+Z` | Undo / Redo |
| `Escape` | Close modal and return to Select tool |

---

## Tech Stack

- **Framework**: Next.js 16 (App Router) + React 19 + TypeScript
- **State**: Zustand 5 (microsecond Timeline IR + Undo/Redo + Shadow-Draft branching)
- **Graphics**: Custom WebGL2 (`#version 300 es`) compositor + HTML5 Canvas 2D typography/masking pipeline
- **Audio**: Web Audio API (`AudioContext`, `OfflineAudioContext`, Biquad EQ, DynamicsCompressor)
- **Styling**: Tailwind CSS v4
- **Hosting**: Vercel (native Next.js 16 Edge CDN + serverless `/api/ai-director`)

---

## Run Locally

```bash
git clone https://github.com/menogt/menoCuts.git
cd menoCuts
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) (or jump straight to [http://localhost:3000/?amv=rztrc](http://localhost:3000/?amv=rztrc)).

### Optional Environment Variables
Create `.env.local` to enable LLM-powered AI Director plans (otherwise the local deterministic compiler is used automatically):

```env
GEMINI_API_KEY=your_gemini_api_key
```

> **Note:** Local **Master HD MP4** export requires `ffmpeg` on your `PATH`. Browser **Quick Live WebM** export works out of the box both locally and on deployed hosts.

---

## Project Structure

```text
src/
  app/
    api/
      ai-director/        # Optional Gemini 2.5 Flash EditOp[] compiler
      offline-export/     # Local deterministic FFmpeg Master MP4 pipeline
      save-export/        # Local export persistence helper
    layout.tsx            # Metadata, fonts, menoCuts branding & OpenGraph
    page.tsx              # Studio entrypoint
  components/
    StudioShell.tsx       # Top bar, preset loaders, Export & Shortcuts dialogs
    PreviewCanvas.tsx     # WebGL2 + 2D overlay loop, centered transitions & exact frame stepper
    TimelinePanel.tsx     # Multi-track CapCut-style timeline, snapping, drag/trim/split
    InspectorPanel.tsx    # Basic, Dual-Null Motion Rig, Mask, Color, Wheels, HSL, Key, FX, Audio
    LeftLibraryPanel.tsx  # Media import, Effects, Transitions, Captions, Stickers, Audio library
    AiPilotDrawer.tsx     # Shadow-Draft AI Director UI
    fileImporter.ts       # Media ingestion + rztrc / Xenoz / DMC preset builders
  engine/
    compositor.ts         # WebGL2 ping-pong shader orchestrator
    shaders.ts            # GLSL 300 es fragment shaders (33 FX, 27 transitions, motion blur)
    motionRig.ts          # 3-Null animation rig + circular shake + velocity math
    masking.ts            # AI matte, dark-void key, shape masks & procedural backdrops
    captions.ts           # Coolvetica kinetic caption renderer
    overlays.ts           # Procedural motion stickers & HUD elements
    audioEngine.ts        # Beat detector, live playback & OfflineAudioContext WAV mix
    colorMath.ts          # Color wheels, HSL & LUT presets
    aiDirector.ts         # Local deterministic EditOp compiler
    types.ts              # Microsecond Timeline IR schema
```

---

<p align="center">
  Built with precision by <strong>Meno Pixels Studio</strong>
</p>
