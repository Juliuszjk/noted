// What the Map view draws, shared by the desktop (NoteMap.tsx) and the phone
// (apps/mobile/src/MapScreen.tsx): the camera, branch colours, dot sizes, the lines (map units,
// SVG path data) and the card's text. Pure.
import { mapLevelStyle } from './map-layout';
import type { MapBox } from './map-layout';
import { mapTints, mixRgb, parseColor, toHex } from './map-tint';
import { badgesOf } from './note-map';
import type { MapNode } from './note-map';
import type { MapTreeNode, MapVault } from './map-tree';

export interface MapCam { x: number; y: number; k: number }

// The camera after zooming to k around the screen point (px, py).
export const zoomAt = (c: MapCam, k: number, px: number, py: number): MapCam =>
  ({ k, x: px - (px - c.x) * (k / c.k), y: py - (py - c.y) * (k / c.k) });

// Branch tints from the theme's primary, and colours mixed with the background (hex; CSS
// `color-mix` / `var(--primary)` when a colour cannot be read).
export const mapPalette = (primary: string, background: string) => {
  const tints = mapTints(primary);
  const bg = parseColor(background);
  const cache = new Map<string, string>();
  const mix = (c: string, pct: number) => {
    const key = `${c}|${pct}`;
    let out = cache.get(key);
    if (!out) {
      const rgb = parseColor(c);
      out = rgb && bg ? toHex(mixRgb(rgb, bg, pct)) : `color-mix(in srgb, ${c} ${pct}%, var(--bg-base))`;
      cache.set(key, out);
    }
    return out;
  };
  return { tint: (i: number) => tints[((i % tints.length) + tints.length) % tints.length], mix };
};
export type MapPalette = ReturnType<typeof mapPalette>;

// A note's dot: by level, a little bigger with open tasks (status on).
export const mapDotR = (n: MapTreeNode, d: MapNode | undefined, status: boolean) => {
  const cap = [2.5, 2.5, 1.5, 1, 0.8][Math.min(4, n.level)];
  return mapLevelStyle(n.level).r + (status && d ? Math.min(cap, Math.sqrt(d.open) * 0.4) : 0);
};
// Room for a note's status badges before its label is measured.
export const mapBadgeW = (d: MapNode | undefined, status: boolean) => (d ? badgesOf(d, status).length * 32 : 0);

// The line from a box to its parent: the fan-out curve, or the straight line from a hub card up
// to its notebook chip.
export const mapTreePath = (p: MapBox, b: MapBox) => {
  if (b.link === 'top') return `M${p.x} ${p.y - p.h / 2}V${b.y + b.h / 2}`;
  const s = b.side;
  const ax = p.mode === 'root' ? p.x + s * p.w / 2 : p.x + s * (p.w + 2);
  const ex = b.x - s * 2;
  const m = (ax + ex) / 2;
  return `M${ax} ${p.y}C${m} ${p.y} ${m} ${b.y} ${ex} ${b.y}`;
};

// Where a link line leaves a box toward a point: a card or chip from its side; a note from its
// dot, or from its label's end when the line goes that way (never across the label).
const linkEnd = (b: MapBox, toward: { x: number; y: number }) => {
  if (b.side === 0) { const s = toward.x >= b.x ? 1 : -1; return { x: b.x + s * b.w / 2, y: b.y, dir: s }; }
  const cx = b.x + b.side * b.r;
  const dir = Math.sign(toward.x - cx) || -b.side;
  if (dir === b.side) return { x: b.x + b.side * (b.w + 4), y: b.y, dir };
  return { x: cx + dir * (b.r + 2), y: b.y, dir };
};
const arrow = (z: { x: number; y: number; dir: number }) => `M${z.x} ${z.y}L${z.x + z.dir * 6} ${z.y - 3.5}L${z.x + z.dir * 6} ${z.y + 3.5}Z`;

// A link the tree does not draw, from box A to box Z: the curve, the arrow head at Z and the one
// at A (for links both ways).
export const mapLinkPath = (A: MapBox, Z: MapBox) => {
  const a = linkEnd(A, Z), z = linkEnd(Z, A);
  const d = a.dir === z.dir && Math.abs(a.x - z.x) < 80 ? 36 + Math.abs(a.y - z.y) * 0.15 : Math.max(40, Math.abs(a.x - z.x) * 0.4);
  return { line: `M${a.x} ${a.y}C${a.x + a.dir * d} ${a.y} ${z.x + z.dir * d} ${z.y} ${z.x} ${z.y}`, head: arrow(z), tail: arrow(a) };
};

// The nodes that stay lit while a node is hovered or selected: itself, its parent, its children
// and the boxes of the notes it links with (the rest of the map is dimmed).
export const mapFocusSet = (n: MapTreeNode, linked: Iterable<string>, boxesOf: (noteId: string) => string[] | undefined) => new Set([
  n.key, ...(n.parent ? [n.parent.key] : []), ...n.kids.map((k) => k.key), ...[...linked].flatMap((id) => boxesOf(id) ?? []),
]);

// The card of a selected note: its notebook path and the start of its text.
export const mapNoteCard = (vault: MapVault, d: MapNode) => {
  const note = vault.noteById.get(d.id);
  const nbs = note?.notebooks.filter((x) => vault.nbById.has(x)) ?? [];
  return {
    notebook: nbs.length ? vault.notebookPath(nbs[0]).join(' / ') : 'No notebook',
    excerpt: note?.excerpt || (d.firstLine !== d.title ? d.firstLine : ''),
  };
};
