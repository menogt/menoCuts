/**
 * Where apps put their own buttons and texts over an upright video. What has to be read belongs in the part they leave free.
 * TikTok: its overlay for in-feed ads. YouTube: Google's "Universal Video Ad Safe Zones". Instagram prints no numbers; these
 * are the ones commonly given for Reels ads. Without an ad's button there is a bit more room, so these are on the safe side.
 */

/** Shares of the width and height that are covered. `step` is TikTok's column of buttons, wider from there down */
interface SafeZone {
  label: string;
  top: number;
  right: number;
  bottom: number;
  left: number;
  step?: { from: number; right: number };
}

export const SAFE_ZONES = {
  tiktok: { label: "TikTok", top: 160 / 1280, right: 80 / 720, bottom: 440 / 1280, left: 80 / 720, step: { from: 560 / 1280, right: 200 / 720 } },
  reels: { label: "Reels", top: 0.14, right: 0.06, bottom: 0.35, left: 0.06 },
  shorts: { label: "Shorts", top: 288 / 1920, right: 192 / 1080, bottom: 672 / 1920, left: 48 / 1080 },
} satisfies Record<string, SafeZone>;

export type SafeZoneId = keyof typeof SAFE_ZONES;

/** The free part as an SVG path in a 100 x 100 box */
export function safePath(id: SafeZoneId): string {
  const z: SafeZone = SAFE_ZONES[id];
  const at = (x: number, y: number) => `${+(x * 100).toFixed(2)} ${+(y * 100).toFixed(2)}`;
  const end = 1 - z.bottom;
  const side = z.step
    ? [at(1 - z.right, z.step.from), at(1 - z.step.right, z.step.from), at(1 - z.step.right, end)]
    : [at(1 - z.right, end)];
  return `M${[at(z.left, z.top), at(1 - z.right, z.top), ...side, at(z.left, end)].join("L")}Z`;
}
