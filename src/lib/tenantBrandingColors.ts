export type HslParts = {
  h: number;
  s: number;
  l: number;
  components: string;
};

const HEX_COLOR = /^#([0-9a-fA-F]{6})$/;

/**
 * Convert a database-validated #RRGGBB tenant colour to the HSL component
 * format used by the Tailwind/shadcn design tokens (for example
 * "210 45% 9%"). Returning the individual channels lets CSS derive the
 * light/dark tints of a tenant palette without hard-coding a clinic.
 */
export function hexToHslParts(value: string): HslParts | null {
  const match = HEX_COLOR.exec(value.trim());
  if (!match) return null;

  const int = Number.parseInt(match[1], 16);
  const r = ((int >> 16) & 255) / 255;
  const g = ((int >> 8) & 255) / 255;
  const b = (int & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const lightness = (max + min) / 2;
  const delta = max - min;

  let hue = 0;
  if (delta !== 0) {
    if (max === r) hue = ((g - b) / delta) % 6;
    else if (max === g) hue = (b - r) / delta + 2;
    else hue = (r - g) / delta + 4;
    hue *= 60;
    if (hue < 0) hue += 360;
  }

  const saturation = delta === 0
    ? 0
    : delta / (1 - Math.abs(2 * lightness - 1));

  const h = Math.round(hue);
  const s = Math.round(saturation * 100);
  const l = Math.round(lightness * 100);
  return { h, s, l, components: `${h} ${s}% ${l}%` };
}
