<p align="center">
  <img src="public/brand/menocuts-og.png" alt="menoCuts - Browser WebGL2 & AI Video Editor by Meno Pixels Studio" width="100%" />
</p>

<h1 align="center">menoCuts</h1>

<p align="center">
  <strong>Browser-based WebGL2 GPU &amp; AI Video Editor</strong><br />
  Built by <a href="https://www.menopixels.studio/">Meno Pixels Studio</a>: combining CapCut-class timeline ergonomics, After Effects Dual-Null motion curves, centered GPU transitions, client-side AI subject matting, kinetic display typography, and a Shadow-Draft AI Director inside the browser.
</p>

<p align="center">
  <a href="https://app.menopixels.studio"><strong>Live Editor</strong></a> &nbsp;&middot;&nbsp;
  <a href="https://app.menopixels.studio/?pack=emerald"><strong>Try Emerald Glow Pop Pack</strong></a> &nbsp;&middot;&nbsp;
  <a href="https://app.menopixels.studio/?pack=obsidian"><strong>Try Obsidian Velocity Pack</strong></a>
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
  - **8-Tap Velocity-Linked Directional Motion Blur** driven by centered finite-difference derivatives of the rig transform, with a live `Blur` toggle in the player toolbar so curves can be inspected raw before turning blur back on.

### 3. Subject Masking & Layered Compositing (`src/engine/masking.ts`, `src/engine/clientMatting.ts`)
- **In-Browser AI Matting (User Uploads)**: Runs quantized **IS-Net (`isnet-general-use-q8` / `isnet_quint8`)** directly in the browser via **ONNX Runtime Web** (`webgpu` with `wasm` fallback), cached locally with Cache API after first download (~44 MB, zero GPU server bill). People whose face was found are cut out with **MODNet** (Apache 2.0, 13 MB), which also manages a messy room.
- **Preset Pre-Rendered Mattes**: Clearly labeled in the Inspector when a study preset references a pre-rendered matte video.
- **Instant GPU/Canvas Modes**: **Dark-Void Keying**, **Ellipse**, and **Rounded Rectangle** masks run instantaneously with zero model download.
- Continuous procedural backdrops (`emerald-studio`, `feet-stage`, `starfield-indigo`, `dim-bg`), feathered rim glow, and behind-subject sticker/text occlusion.

### 4. Kinetic Display Typography Engine (`src/engine/captions.ts`)
- Uses SIL OFL **Inter Tight** (loaded cleanly via `next/font/google`, zero proprietary embedded fonts).
- Supports stepped rounded-box pop-ins, per-character `#64A1FA` color chase, width-matched multi-line stacking, constellation scatter, arc lyrics, and creator styles (`rztrc-pop`, `rztrc-box`, `rztrc-constellation`, `rztrc-arc`, `punch-yellow`, `crimson-cinema`, `neon-box`, `editorial-serif`).

### 5. CapCut-Class Multi-Track Timeline & Web Audio Engine (`src/components/TimelinePanel.tsx`, `src/engine/audioEngine.ts`)
- Microsecond-precision timeline IR (`src/engine/types.ts`, `src/store/useEditorStore.ts`) with separated Materials registry, `V2` (Overlay PIP), `V1` (Main), `FX`, `Stickers`, `Text`, and `Audio` tracks.
- Magnetic snapping to playhead, clip edges, markers, and detected audio downbeats; ripple delete, blade splitting (`B` / `S`), Q/W head-tail trims, freeze frames, speed curves (`xenoz-twixtor`, `hero`, `montage`, `bullet`, `slam-coast`), track mute/hide/lock, and full Undo/Redo history.
- **Web Audio Graph**: 3-band EQ, dynamics compressor/limiter, beat-reactive shader pulses, volume fades, and offline 48 kHz stereo `AudioBuffer` / WAV rendering via `OfflineAudioContext`.

### 6. Shadow-Draft AI Director (`src/engine/aiDirector.ts`, `src/app/api/ai-director/route.ts`)
- Non-destructive **Shadow Draft** workflow: describe an edit brief in natural language, preview the proposed `EditOp[]` timeline diff side-by-side with your original draft, then **Commit** or **Discard** in one click.
- Works offline with a zero-latency deterministic compiler and automatically upgrades to **Gemini (`gemini-3.5-flash-lite`)** (configurable via `GEMINI_MODEL`) when `GEMINI_API_KEY` is configured.

### 7. Browser-Native MP4 Export Pipeline (`src/engine/browserMp4Export.ts`)
- **Master HD MP4 (Browser WebCodecs + `mediabunny`)**: Default on both cloud and local builds. Encodes deterministic locked 30/60 fps H.264 MP4 + 48 kHz stereo AAC/Opus directly on the user's browser GPU with zero server compute and zero FFmpeg install.
- **Quick Live WebM (Fallback)**: Client-side `canvas.captureStream` + Web Audio `MediaRecorder` fallback for browsers lacking WebCodecs `VideoEncoder`.
- **Local FFmpeg (Optional Dev Mode)**: Appears only on `localhost` via `/api/offline-export`.
- **Counting and feedback** (`src/components/usage.ts`, `Feedback.tsx`): steps such as "added a clip" or "export failed", without cookies, names or content, and only until somebody switches it off. A project is sent only with a ticked box. The numbers are kept by the relay (menopixels-mcp).
- **Finishing**: the AI measures loudness, voice against music and the colours of every shot, and repairs them (`src/engine/soundCheck.ts`, `colorCheck.ts`). Music can dip by itself while somebody speaks (`voiceDuck.ts`).
- Every mode mixes the song, voice and SFX with the clips' own sound, following each clip's trim, speed, volume and mutes (`src/engine/clipSound.ts`).

### 8. Projects (`src/engine/projectFile.ts`, `src/components/projectStore.ts`)
- **Autosave**: every change is saved in the browser (IndexedDB) within a second, media files, colour tables and cutouts included. The last project opens again after a reload. The project menu lists all projects and earlier versions; a second tab cannot overwrite an open project.
- **Project file**: one JSON for people and AI agents (`Save file` / `Open file`, MCP `save_project` / `open_project`). Media files stay outside and are recognised by their content, so renamed or moved files are found again. Colour tables, recordings and freeze frames made in the app are inside (up to 32 MB each); AI cutouts are made again.
- Test: `npm run project:test -- --out qc-out/project` with the app running.

---

### 9. The Music Drives the Edit (`src/engine/musicMap.ts`, `src/engine/musicSync.ts`)
- **Music map**: exact tempo that follows the song, kick, snare and hats, bars, sections and drops. The same song always gives the same map, and beats can be corrected by hand (`src/engine/beatEdit.ts`).
- **Ads and app demos**: put a clip on a floating 3D phone, app window or card (Inspector > Screen), and add typed prompts, to-do lists that tick off, a clean timeline, chat messages, counting numbers, headlines and pointers. AI agents get the same tools and a recipe for a good ad.
- **Sync to music**: cuts, speed ramps and hit moves from one button or one `sync_to_audio` call. It shows the plan first, and the same version number gives the same edit. Cuts and hits lie within half a frame of the map.
- **Hit moves** (`src/engine/hitMoves.ts`): punch, shake, flash, colour split and one-frame glitch, written as normal keyframes and effects.
- **Known weakness**: against beats marked by eye in six of our songs, 224 of 229 (97.8 %) are within 30 ms. Two songs miss the goal of 95 % per song: one cut into pieces (93.7 %) and one with almost no beat (6 of 7). So `scripts/qc/music-test.ts marks` reports two failures. Wrong beats can be corrected by hand or with `fix_beats`.
- **Ramps that land** (`src/engine/landing.ts`): the speed curve is solved so that a chosen moment of the footage is on screen on a beat.
- **Follow the music** (`src/engine/musicFollow.ts`): zoom, shake, turn, glow, text size and more move with a drum, the beat or the loudness, the same in preview and export.

### 10. Talking Videos (`src/engine/speech.ts`, `src/engine/faces.ts`, `mcp/talk.ts`)
- **Words**: Whisper writes down what is said, word by word, in the browser. Nothing is uploaded.
- **Cuts**: pauses and sentences come out with their captions, and everything that lies over them moves along.
- **Captions** in three looks follow the words, the cuts and the face, and make room for whatever stands in their place.
- **Moments**: an AI says "crayon on *black hole*" and gets normal, editable clips, stickers and sounds beside the face (YuNet, MIT, `public/models`).

## Royalty-Free Style Packs

Load any clean, royalty-free procedural style pack directly from the **Templates** menu in the top bar:

| Style Pack | Query URL | Highlights |
| :--- | :--- | :--- |
| **Emerald Glow Pop** | `/?pack=emerald` | Centered `bloom-whip` & `silky-whip` cuts, `bokeh-defocus` into 3D starfield card, Dual-Null circular shakes, bokeh orbs, stepped `Inter Tight` captions |
| **Obsidian Velocity** | `/?pack=obsidian` | Beat-synced Twixtor speed curves, `tile-zoom-warp`, `eye-zoom-punch`, `fisheye-suction`, `deep-glow`, `optics-warp`, and `s-shake` |
| **Demo Project** | `/` (**Templates**, then **Demo project**) | Procedural multi-scene canvas testbench for experimenting without importing files |

> Archived non-commercial technical study presets remain reachable via query URL (`/?amv=rztrc`, `/?amv=xenoz`) strictly for personal architecture reference and are not featured on the public toolbar.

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
GEMINI_MODEL=gemini-3.5-flash-lite # optional override
```

> **Note:** Default **Master HD MP4** export runs 100% in the browser via WebCodecs + `mediabunny` with zero local FFmpeg install required. Optional **Local FFmpeg** export appears only when running on `localhost`.

---

## Project Structure

```text
src/
  app/
    api/
      ai-director/        # Optional Gemini 3.5 Flash-Lite EditOp[] compiler
      offline-export/     # Optional local FFmpeg Master MP4 pipeline
      save-export/        # Local export persistence helper
    layout.tsx            # Metadata, Inter Tight font, menoCuts branding & OpenGraph
    page.tsx              # Studio entrypoint
  components/
    StudioShell.tsx       # Top bar, royalty-free Style Packs, Export & Shortcuts dialogs
    PreviewCanvas.tsx     # WebGL2 + 2D overlay loop, centered transitions & exact frame stepper
    TimelinePanel.tsx     # Multi-track CapCut-style timeline, snapping, drag/trim/split
    InspectorPanel.tsx    # Basic, Dual-Null Motion Rig, Mask (+ client ONNX), Color, Wheels, HSL, Key, FX, Audio
    LeftLibraryPanel.tsx  # Media import, Effects, Transitions, Captions, Stickers, Audio library
    AiPilotDrawer.tsx     # Shadow-Draft AI Director UI
    fileImporter.ts       # Media ingestion + Style Packs & archived study presets
    projectStore.ts       # Autosave, project list, opening and relinking media
    ProjectMenu.tsx       # Project name, save state, project list, missing media
  engine/
    compositor.ts         # WebGL2 ping-pong shader orchestrator
    shaders.ts            # GLSL 300 es fragment shaders (33 FX, 27 transitions, motion blur)
    browserMp4Export.ts   # WebCodecs + mediabunny H.264 MP4 exporter
    clipSound.ts          # The clips' own sound at any speed, for the export mix
    projectFile.ts        # The project file: write, read, repair, find media again
    clientMatting.ts      # In-browser ONNX Runtime Web + quantized IS-Net matting
    motionRig.ts          # 3-Null animation rig + circular shake + velocity math
    masking.ts            # AI matte, dark-void key, shape masks & procedural backdrops
    captions.ts           # SIL OFL Inter Tight kinetic caption renderer
    overlays.ts           # Procedural motion stickers & HUD elements
    musicMap.ts           # Tempo, beats, drums, sections and drops of a song
    musicSync.ts          # Plans cuts, ramps and hits for a song
    audioEngine.ts        # Sound effects, live playback & OfflineAudioContext WAV mix
    colorMath.ts          # Color wheels, HSL & LUT presets
    aiDirector.ts         # Local deterministic EditOp compiler
    types.ts              # Microsecond Timeline IR schema
```

---

<p align="center">
  Built with precision by <strong>Meno Pixels Studio</strong>
</p>
