// Branch tints of the Map view: the theme's primary colour with its hue turned in OKLCH (same
// lightness, a little less chroma), and mixes with the background. Computed here rather than with
// CSS relative colours (`oklch(from ...)`), which WebKitGTK does not support. Pure.

export type Rgb = [number, number, number];

// "#abc", "#aabbcc", "#aabbccdd", "rgb(1, 2, 3)", "rgb(1 2 3 / 50%)" -> 0..255 channels.
export const parseColor = (css: string): Rgb | null => {
  const s = css.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3,8})$/.exec(s)?.[1];
  if (hex) {
    if (hex.length === 3 || hex.length === 4) return [0, 1, 2].map((i) => parseInt(hex[i] + hex[i], 16)) as Rgb;
    if (hex.length === 6 || hex.length === 8) return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
    return null;
  }
  const fn = /^rgba?\(([^)]*)\)$/.exec(s)?.[1];
  if (!fn) return null;
  const parts = fn.split(/[\s,/]+/).filter(Boolean).slice(0, 3);
  if (parts.length < 3) return null;
  const rgb = parts.map((p) => (p.endsWith('%') ? (parseFloat(p) * 255) / 100 : parseFloat(p)));
  return rgb.some((v) => !Number.isFinite(v)) ? null : (rgb.map((v) => Math.max(0, Math.min(255, v))) as Rgb);
};

export const toHex = (c: Rgb) => `#${c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')}`;

// sRGB mix, like `color-mix(in srgb, a pct%, b)`.
export const mixRgb = (a: Rgb, b: Rgb, pct: number): Rgb => a.map((v, i) => v * (pct / 100) + b[i] * (1 - pct / 100)) as Rgb;

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toSrgb = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

const toOklab = ([r8, g8, b8]: Rgb) => {
  const [r, g, b] = [r8, g8, b8].map((v) => toLinear(v / 255));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
};

// Linear sRGB of an OKLab colour (may fall outside 0..1).
const fromOklab = (L: number, a: number, b: number) => {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
};

// The colour with its OKLCH hue turned by `deg` and its chroma scaled; out-of-gamut results lose
// chroma until they fit (lightness and hue kept).
export const turnHue = (c: Rgb, deg: number, chroma = 1): Rgb => {
  const [L, a, b] = toOklab(c);
  const h = Math.atan2(b, a) + (deg * Math.PI) / 180;
  let C = Math.hypot(a, b) * chroma;
  let lin = fromOklab(L, C * Math.cos(h), C * Math.sin(h));
  for (let i = 0; i < 40 && lin.some((v) => v < -1e-4 || v > 1 + 1e-4); i++) {
    C *= 0.94;
    lin = fromOklab(L, C * Math.cos(h), C * Math.sin(h));
  }
  return lin.map((v) => toSrgb(Math.max(0, Math.min(1, v))) * 255) as Rgb;
};

// Hue turns of the branches (index = MapTreeNode.tint).
export const MAP_HUES = [0, 150, 60, 230, 300, 105, 190, 30];

// Branch colours from the theme's primary: hex strings, or `fallback` when it cannot be read.
export const mapTints = (primary: string, fallback = 'var(--primary)'): string[] => {
  const c = parseColor(primary);
  return MAP_HUES.map((deg) => (c ? toHex(turnHue(c, deg, 0.9)) : fallback));
};
