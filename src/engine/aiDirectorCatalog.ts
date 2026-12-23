import type { EffectKind } from "./types";

/** GPU effect catalog. Re-exported from aiDirector.ts, which is what the UI imports. */
export const EFFECT_CATALOG: Array<{
  kind: EffectKind;
  name: string;
  category: "AMV" | "Trending" | "Retro" | "Lens" | "Nightclub" | "Glitch" | "Distortion";
  description: string;
  defaultIntensity: number;
  defaultSpeed: number;
  defaultBeatReactive: boolean;
}> = [
  { kind: "deep-glow", name: "Deep Glow + Ink Sharpen", category: "AMV", description: "Pre-glow anime ink unsharp mask + high-threshold exponential cyan bloom.", defaultIntensity: 0.72, defaultSpeed: 1.0, defaultBeatReactive: true },
  { kind: "optics-warp", name: "Optics Warp + Chroma", category: "AMV", description: "AE Optics Compensation barrel lens warp + mirrored tile + edge RGB split.", defaultIntensity: 0.65, defaultSpeed: 1.0, defaultBeatReactive: true },
  { kind: "s-shake", name: "S_Shake Drift + Hit", category: "AMV", description: "Continuous smooth camera drift + damped beat impulse shake with mirrored edges.", defaultIntensity: 0.52, defaultSpeed: 1.0, defaultBeatReactive: true },
  { kind: "selective-emissive", name: "Selective Emissive Glow", category: "AMV", description: "Molob/Neptun dark ambient crush isolating blazing eyes & cursed energy.", defaultIntensity: 0.75, defaultSpeed: 1.0, defaultBeatReactive: true },
  { kind: "ghost-echo", name: "Ghost Scale Echo", category: "AMV", description: "Xenoz Montagem / Molob translucent cyan-magenta clone trail on beats.", defaultIntensity: 0.62, defaultSpeed: 1.0, defaultBeatReactive: true },
  { kind: "radial-godrays", name: "Radial God-Rays", category: "AMV", description: "12-tap volumetric light-scattering bursts from bright cores and domains.", defaultIntensity: 0.68, defaultSpeed: 1.0, defaultBeatReactive: true },
  { kind: "saber-plasma", name: "Saber Plasma Border", category: "AMV", description: "Neptun animated electric neon plasma border pulsing along top & bottom edges.", defaultIntensity: 0.78, defaultSpeed: 1.0, defaultBeatReactive: true },
  { kind: "mosaic-bass", name: "Mosaic Bass Glitch", category: "AMV", description: "Xenoz Montagem macroblock mosaic + horizontal smear triggered on kick hits.", defaultIntensity: 0.65, defaultSpeed: 1.0, defaultBeatReactive: true },
  { kind: "shattered-glass", name: "Shattered Glass", category: "AMV", description: "script spiderweb Voronoi fracture refraction with specular seams and RGB glint.", defaultIntensity: 0.72, defaultSpeed: 1.0, defaultBeatReactive: true },
  { kind: "curved-letterbox", name: "Curved Barrel Matte", category: "AMV", description: "script/Zyper curved anamorphic barrel letterbox bars with lens vignette.", defaultIntensity: 0.85, defaultSpeed: 0.5, defaultBeatReactive: false },
  { kind: "halftone-glow", name: "Pop Halftone Glow", category: "AMV", description: "rztrc bioluminescent mint bloom with luminance-masked comic halftone dots.", defaultIntensity: 0.72, defaultSpeed: 1.0, defaultBeatReactive: true },
  { kind: "rztrc-cards", name: "3D Starfield Cards", category: "AMV", description: "rztrc stacked 3D perspective panoramic cards with cyan/magenta borders over starry void.", defaultIntensity: 0.85, defaultSpeed: 1.0, defaultBeatReactive: true },
  { kind: "circular-shake", name: "Circular X/Y + Swing", category: "AMV", description: "Gio/Wizzy/Rztrc 2D elliptical X/Y shake + damped rotation swing + velocity blur.", defaultIntensity: 0.55, defaultSpeed: 1.0, defaultBeatReactive: true },
  { kind: "warp-bend-shake", name: "Warp Bend Shake", category: "AMV", description: "Gio AMV alternating +15/-5 warp bend bounce with automatic 110% edge crop.", defaultIntensity: 0.58, defaultSpeed: 1.0, defaultBeatReactive: true },
  { kind: "warp-puddle", name: "S_WarpPuddle Shake", category: "AMV", description: "Koki liquid sine-wave puddle warp (Freq 1.0) decaying smoothly on beat impact.", defaultIntensity: 0.55, defaultSpeed: 1.0, defaultBeatReactive: true },
  { kind: "beat-zoom", name: "Beat Zoom Punch", category: "Trending", description: "Rhythmic lens punch-in with radial chromatic split synced to beats.", defaultIntensity: 0.72, defaultSpeed: 1.0, defaultBeatReactive: true },
  { kind: "radial-blur", name: "Action Zoom Blur", category: "Trending", description: "8-tap radial speed blur pulling toward the center.", defaultIntensity: 0.6, defaultSpeed: 1.0, defaultBeatReactive: true },
  { kind: "camera-shake", name: "Handheld Shake", category: "Trending", description: "Organic layered sine camera trauma with subtle roll.", defaultIntensity: 0.45, defaultSpeed: 1.0, defaultBeatReactive: true },
  { kind: "halation-bloom", name: "35mm Halation Glow", category: "Lens", description: "Warm cinema highlight halation bloom around bright edges.", defaultIntensity: 0.58, defaultSpeed: 0.5, defaultBeatReactive: false },
  { kind: "lens-blur", name: "Dreamy Soft Blur", category: "Lens", description: "Gaussian optical soft-focus blur for dreamy openers.", defaultIntensity: 0.55, defaultSpeed: 0.5, defaultBeatReactive: false },
  { kind: "rgb-prism", name: "RGB Lens Prism", category: "Lens", description: "Optical chromatic edge dispersion radiating from center.", defaultIntensity: 0.55, defaultSpeed: 0.8, defaultBeatReactive: false },
  { kind: "fisheye-lens", name: "Fisheye Wide", category: "Lens", description: "Skate/music-video spherical wide-angle lens warp.", defaultIntensity: 0.65, defaultSpeed: 0.5, defaultBeatReactive: false },
  { kind: "crt-scan", name: "CRT TV Scan", category: "Retro", description: "Barrel curvature, scanlines, and rolling sync bar.", defaultIntensity: 0.62, defaultSpeed: 0.9, defaultBeatReactive: false },
  { kind: "vhs-tape", name: "90s VHS Tape", category: "Retro", description: "Tracking snow band, tape jitter, and chroma bleed.", defaultIntensity: 0.68, defaultSpeed: 1.0, defaultBeatReactive: false },
  { kind: "old-film", name: "Old Film Projector", category: "Retro", description: "Sepia gate flicker, vertical scratches, and film dust.", defaultIntensity: 0.7, defaultSpeed: 1.0, defaultBeatReactive: false },
  { kind: "flash-strobe", name: "Club Flash Strobe", category: "Nightclub", description: "High-energy exposure flash pulsed on every beat.", defaultIntensity: 0.65, defaultSpeed: 1.1, defaultBeatReactive: true },
  { kind: "neon-edge", name: "Neon Edge Outline", category: "Nightclub", description: "Sobel glowing crimson-cyan outline around subject silhouettes.", defaultIntensity: 0.75, defaultSpeed: 1.0, defaultBeatReactive: true },
  { kind: "glitch-shift", name: "Glitch Slice Shift", category: "Glitch", description: "Quantized horizontal scan-slice displacement and RGB tear.", defaultIntensity: 0.65, defaultSpeed: 1.1, defaultBeatReactive: true },
  { kind: "pixel-mosaic", name: "Retro Pixelate", category: "Glitch", description: "Blocky 8-bit mosaic quantization across the frame.", defaultIntensity: 0.55, defaultSpeed: 0.8, defaultBeatReactive: false },
  { kind: "thermal-vision", name: "Thermal Infrared", category: "Glitch", description: "False-color heat-vision infrared spectrum.", defaultIntensity: 0.85, defaultSpeed: 0.8, defaultBeatReactive: false },
  { kind: "mirror-split", name: "4-Way Mirror", category: "Distortion", description: "Symmetric 4-quadrant kaleidoscope reflection.", defaultIntensity: 0.9, defaultSpeed: 0.8, defaultBeatReactive: false },
  { kind: "water-ripple", name: "Dreamy Wave Ripple", category: "Distortion", description: "Animated fluid sine-wave surface distortion.", defaultIntensity: 0.55, defaultSpeed: 1.0, defaultBeatReactive: false },
  { kind: "comic-halftone", name: "Comic Halftone", category: "Distortion", description: "Posterized pop-art halftone dot screen.", defaultIntensity: 0.75, defaultSpeed: 0.6, defaultBeatReactive: false },
  { kind: "rztrc-cards-v2", name: "3D Starfield Cards V2", category: "AMV", description: "Second-generation rztrc perspective card stack over a starry void.", defaultIntensity: 0.85, defaultSpeed: 1.0, defaultBeatReactive: true },
  { kind: "beat-dip", name: "Beat Dip Blackout", category: "AMV", description: "Short rhythmic blackout that lands on the beat.", defaultIntensity: 1.0, defaultSpeed: 1.0, defaultBeatReactive: false },
  { kind: "hit-flash", name: "Hit Flash", category: "AMV", description: "Blown-out exposure flash that starts at full and fades over the effect's length. Start it on a cut or beat, 0.1 to 0.3 s long.", defaultIntensity: 0.8, defaultSpeed: 1.0, defaultBeatReactive: false },
  { kind: "hit-blur", name: "Hit Blur", category: "AMV", description: "Strong defocus that snaps into focus over the effect's length. Start it on a cut or beat, 0.1 to 0.3 s long.", defaultIntensity: 0.7, defaultSpeed: 1.0, defaultBeatReactive: false },
  { kind: "rush-blur", name: "Rush Blur", category: "AMV", description: "Zoom blur from the centre that builds up over the effect's length. End it on a cut, 0.1 to 0.2 s long.", defaultIntensity: 0.7, defaultSpeed: 1.0, defaultBeatReactive: false },
  { kind: "floor-shade", name: "Floor Shade", category: "Lens", description: "Darkens smoothly towards the bottom of the frame, flashes included. Usually over the whole edit.", defaultIntensity: 0.6, defaultSpeed: 1.0, defaultBeatReactive: false },
  { kind: "frame-tear", name: "Frame Tear", category: "Glitch", description: "One-frame glitch: rows torn sideways and edges burning white-blue. Use it for 1 or 2 frames (0.03 to 0.07 s) just before or on a cut.", defaultIntensity: 0.8, defaultSpeed: 1.0, defaultBeatReactive: false },
  { kind: "frame-invert", name: "Frame Invert", category: "Glitch", description: "One-frame glitch: cold white negative of the picture. Use it for a single frame (0.03 s), often right after a frame-tear.", defaultIntensity: 0.9, defaultSpeed: 1.0, defaultBeatReactive: false },
  { kind: "frame-burst", name: "Frame Burst", category: "Glitch", description: "One-frame glitch: a black frame where only the picture's bright edges fly out of the centre. Use it for a single frame (0.03 s) as the last beat of a glitch run.", defaultIntensity: 0.9, defaultSpeed: 1.0, defaultBeatReactive: false },
  { kind: "frame-smear", name: "Frame Smear", category: "Glitch", description: "One-frame glitch: slanted smear with purple and green fringes that clears over the effect. Start it on the first or second frame of a new shot, 0.07 to 0.13 s long.", defaultIntensity: 0.8, defaultSpeed: 1.0, defaultBeatReactive: false },
  { kind: "warp-hit", name: "Warp Hit", category: "AMV", description: "The new shot lands bent, rippling and turbulent, then settles (turbulent displace plus optics compensation). Start it on a cut, 0.1 to 0.3 s long. Best with clip mirror_edges, motion_blur and a rotation keyframe that swings back to 0.", defaultIntensity: 0.7, defaultSpeed: 1.0, defaultBeatReactive: false },
  { kind: "warp-rush", name: "Warp Rush", category: "AMV", description: "The same warp building up. End it on a cut, 0.07 to 0.15 s long, and start a warp-hit there.", defaultIntensity: 0.7, defaultSpeed: 1.0, defaultBeatReactive: false },
  { kind: "shard-burst", name: "Shard Burst", category: "AMV", description: "White slivers with a violet glow thrown in from the right, thinning out over the effect. For power hits, 0.15 to 0.4 s long.", defaultIntensity: 0.8, defaultSpeed: 1.0, defaultBeatReactive: false },
  { kind: "cold-flash", name: "Cold Flash", category: "Glitch", description: "Highlights turn icy cyan. Put it over the last frame before a cut and the first after it, usually with hit-blur.", defaultIntensity: 0.8, defaultSpeed: 1.0, defaultBeatReactive: false },
];
