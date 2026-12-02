// The Map view's layout (NoteMap.tsx): one two-sided fan-out per tree, clusters packed on the
// canvas. Map units = CSS px at zoom 1. Pure.
//  - The root (card or notebook chip) in the middle; its branches split left / right so both sides
//    are about as tall; labels always point outward.
//  - Every node with children fans them out with smooth curves into the next column, one column
//    per level, further out on its side (never an indented list under the parent). A column
//    starts after the widest parent in the column before it, so nothing overlaps.
//  - Deeper levels are smaller and dimmer (mapLevelStyle); branches below the fold level are
//    folded into a "+N" chip.
import type { MapTreeNode } from './map-tree';

export const MAP_GAPS = {
  rootGap: 28, // root edge -> first column of chips / groups
  fanGap: 56, // fan parent's outer edge -> a column with notes
  chipGap: 36, // ... -> a column of chips only
  labelGap: 8, // dot -> label
  blockGap: 14, // between sibling blocks with children
  topGap: 14, // notebook chip above a card
  clusterGap: 110,
  aspect: 1.35, // packing aims at this width / height
};

// Size and emphasis by level (0 = root): deeper = smaller, dimmer.
export const mapLevelStyle = (level: number) => {
  const l = Math.max(0, Math.min(level, 4));
  return {
    font: [14, 13, 12, 11.5, 11][l],
    r: [4, 3.5, 3, 2.6, 2.3][l],
    opacity: [1, 1, 0.92, 0.78, 0.66][l],
    row: [34, 30, 26, 22, 20][l],
    muted: l >= 2,
  };
};
export const mapChipH = (n: MapTreeNode) => (n.level <= 1 || n.kind === 'group' ? 24 : 21);
const rowOf = (n: MapTreeNode) => (n.kind === 'note' ? mapLevelStyle(n.level).row : mapChipH(n) + 6);

export type MapBoxMode = 'root' | 'fan' | 'leaf';

export interface MapBox {
  key: string;
  node: MapTreeNode;
  // Inner edge (the side facing the root) and vertical middle; the root / top chip: its middle.
  x: number;
  y: number;
  side: number; // 1 right, -1 left, 0 root / top chip
  mode: MapBoxMode;
  r: number; // dot radius (notes)
  w: number; // outer width from the inner edge (whole width for the root and the top chip)
  h: number;
  folded: number; // notes hidden in this branch ("+N"), 0 = none
  from: string | null; // parent box key
  link: 'fan' | 'top' | null;
  cluster: number;
}

export interface MapRect { x: number; y: number; w: number; h: number }
export interface MapLayout {
  boxes: Map<string, MapBox>;
  roots: string[];
  bounds: MapRect;
  clusters: MapRect[];
}

// The rectangle a box covers on the map.
export const mapBoxRect = (b: MapBox): MapRect => ({
  x: b.side > 0 ? b.x : b.side < 0 ? b.x - b.w : b.x - b.w / 2, y: b.y - b.h / 2, w: b.w, h: b.h,
});

// Rough width of UI text before it is measured.
const estW = (s: string, size: number) => [...s].length * size * 0.55;

export interface MapLayoutOptions {
  // Nodes deeper than this fold their children into "+N" (unless in `expanded`).
  foldAt: number;
  expanded: ReadonlySet<string>;
  // Measured widths: `l:<key>` a note's label (with badges and "+N"), `c:<key>` a chip / card.
  widths: ReadonlyMap<string, number>;
  dotR: (n: MapTreeNode) => number;
  badgeW: (n: MapTreeNode) => number;
  // The cluster placed in the middle (the others around it).
  centre?: number;
  aspect?: number;
}

export const layoutMapTrees = (roots: MapTreeNode[], opts: MapLayoutOptions): MapLayout => {
  const G = MAP_GAPS;
  const { foldAt, expanded, widths } = opts;
  const all = new Map<string, MapBox>();
  const placed: MapRect[] = [];
  const rootKeys: string[] = [];
  const locals: { boxes: Map<string, MapBox>; b: MapRect; key: string }[] = [];
  const centre = Math.max(0, Math.min(roots.length - 1, opts.centre ?? 0));
  const aspect = opts.aspect ?? G.aspect;

  const hidden = (n: MapTreeNode): number => n.kids.reduce((a, k) => a + (k.kind === 'note' ? 1 : 0) + hidden(k), 0);
  const folded = (n: MapTreeNode) => n.kids.length > 0 && n.level >= foldAt && n.kind !== 'group' && !expanded.has(n.key);
  const vk = (n: MapTreeNode) => (folded(n) ? [] : n.kids);
  // Outer width from the inner edge (measured once rendered).
  const outerW = (n: MapTreeNode) => {
    if (n.kind === 'note') {
      const lw = widths.get(`l:${n.key}`) ?? estW(n.label, mapLevelStyle(n.level).font) + 12 + opts.badgeW(n) + (folded(n) ? 30 : 0);
      return 2 * opts.dotR(n) + G.labelGap + lw - 6;
    }
    return widths.get(`c:${n.key}`) ?? estW(n.label, 12) + 52 + (folded(n) ? 30 : 0);
  };

  roots.forEach((root, ci) => {
    const boxes = new Map<string, MapBox>();
    // Height of a node's block: its own row, or the stack of its children (whichever is taller).
    const H = (n: MapTreeNode): number => (vk(n).length ? Math.max(rowOf(n), stack(vk(n))) : rowOf(n));
    const gapBetween = (a: MapTreeNode, b: MapTreeNode) => (vk(a).length || vk(b).length || a.kind === 'group' || b.kind === 'group' ? G.blockGap : 0);
    const stack = (ks: MapTreeNode[]): number => ks.reduce((t, k, i) => t + H(k) + (i ? gapBetween(ks[i - 1], k) : 0), 0);

    const rootW = widths.get(`c:${root.key}`) ?? estW(root.label, 14) + (root.card ? 60 : 70);
    const rootH = root.card ? 46 : 32;
    const rk = vk(root);
    // Sides: the most even split by height (0 = right).
    const side = new Map<MapTreeNode, number>();
    const wts = rk.map((k) => H(k) + G.blockGap);
    if (rk.length <= 16) {
      let best = { score: Infinity, mask: 0 };
      for (let mask = 0; mask < (1 << rk.length); mask++) {
        const t = [0, 0];
        rk.forEach((_, j) => { t[(mask >> j) & 1] += wts[j]; });
        const score = Math.abs(t[0] - t[1]) + ((mask & 1) ? 0.01 : 0);
        if (score < best.score) best = { score, mask };
      }
      rk.forEach((k, j) => side.set(k, (best.mask >> j) & 1));
    } else {
      const load = [0, 0];
      rk.map((k, j) => [k, wts[j]] as const).sort((a, b) => b[1] - a[1]).forEach(([k, w]) => { const s = load[0] <= load[1] ? 0 : 1; side.set(k, s); load[s] += w; });
    }

    let minX = -rootW / 2, maxX = rootW / 2, minY = -rootH / 2, maxY = rootH / 2;
    const grow = (x0: number, x1: number, y0: number, y1: number) => { minX = Math.min(minX, x0, x1); maxX = Math.max(maxX, x0, x1); minY = Math.min(minY, y0); maxY = Math.max(maxY, y1); };
    boxes.set(root.key, { key: root.key, node: root, x: 0, y: 0, side: 0, mode: 'root', r: 0, w: rootW, h: rootH, folded: 0, from: null, link: null, cluster: ci });
    let topW = 0;
    if (root.top) {
      topW = widths.get(`c:${root.top.key}`) ?? estW(root.top.label, 13) + 60;
      const ty = -rootH / 2 - G.topGap - 15;
      boxes.set(root.top.key, { key: root.top.key, node: root.top, x: 0, y: ty, side: 0, mode: 'leaf', r: 0, w: topW, h: 30, folded: 0, from: root.key, link: 'top', cluster: ci });
      grow(-topW / 2, topW / 2, ty - 15, ty + 15);
    }

    for (const s of [0, 1]) {
      const sgn = s === 0 ? 1 : -1;
      const items = rk.filter((k) => side.get(k) === s);
      if (!items.length) continue;
      // Columns (inner edges) from the root outward: one per level of the fan-out.
      const cols: MapTreeNode[][] = [];
      const collect = (n: MapTreeNode, c: number) => { (cols[c] ??= []).push(n); vk(n).forEach((k) => collect(k, c + 1)); };
      items.forEach((k) => collect(k, 0));
      const gapTo = (c: number) => (cols[c].every((n) => n.kind !== 'note') ? (c === 0 ? G.rootGap : G.chipGap) : G.fanGap);
      const colX: number[] = [Math.max(rootW, topW) / 2 + gapTo(0)];
      for (let c = 1; c < cols.length; c++) {
        const parents = cols[c - 1].filter((n) => vk(n).length);
        colX[c] = colX[c - 1] + Math.max(0, ...parents.map(outerW)) + gapTo(c);
      }
      const put = (n: MapTreeNode, c: number, y: number, from: string) => {
        const w = outerW(n);
        const h = rowOf(n);
        const x = colX[c];
        boxes.set(n.key, {
          key: n.key, node: n, x: sgn * x, y, side: sgn, mode: vk(n).length ? 'fan' : 'leaf', r: n.kind === 'note' ? opts.dotR(n) : 0, w, h,
          folded: folded(n) ? hidden(n) : 0, from, link: 'fan', cluster: ci,
        });
        grow(sgn * x, sgn * (x + w), y - h / 2, y + h / 2);
        return y;
      };
      // Places n's block from `top` down; returns n's own y (the middle of its children).
      const place = (n: MapTreeNode, c: number, top: number, from: string): number => {
        const ks = vk(n);
        if (!ks.length) return put(n, c, top + rowOf(n) / 2, from);
        let t = top + Math.max(0, (rowOf(n) - stack(ks)) / 2);
        const ys: number[] = [];
        ks.forEach((k, i) => { if (i) t += gapBetween(ks[i - 1], k); ys.push(place(k, c + 1, t, n.key)); t += H(k); });
        return put(n, c, (ys[0] + ys[ys.length - 1]) / 2, from);
      };
      let t = -stack(items) / 2;
      items.forEach((k, i) => { if (i) t += gapBetween(items[i - 1], k); place(k, 0, t, root.key); t += H(k); });
    }

    locals.push({ boxes, b: { x: minX, y: minY, w: maxX - minX, h: maxY - minY }, key: root.key });
  });

  // Pack: the centre cluster in the middle; the others, biggest first, in slots around it
  // (top-left, top-right, bottom-left, bottom-right, then top, bottom, left, right, then between
  // them further out), each pushed out along its slot's ray just until it clears the clusters
  // already placed.
  const order = locals.map((_, i) => i).sort((i, j) => (i === centre ? -1 : j === centre ? 1 : locals[j].b.w * locals[j].b.h - locals[i].b.w * locals[i].b.h));
  const SLOTS = [-135, -45, 135, 45, -90, 90, 180, 0, -112, -68, 112, 68, -158, -22, 158, 22];
  order.forEach((ci, n) => {
    const { boxes, b } = locals[ci];
    let dx = -b.x - b.w / 2, dy = -b.y - b.h / 2;
    if (n > 0) {
      const gap = G.clusterGap;
      const hit = (x: number, y: number) => placed.some((p) => x < p.x + p.w + gap && x + b.w > p.x - gap && y < p.y + p.h + gap && y + b.h > p.y - gap);
      const a = (SLOTS[(n - 1) % SLOTS.length] * Math.PI) / 180;
      const ux = Math.cos(a) * aspect, uy = Math.sin(a);
      const len = Math.hypot(ux, uy);
      // Top-left corner of the box whose middle sits at distance t on the ray.
      const at = (t: number) => [(ux / len) * t - b.w / 2, (uy / len) * t - b.h / 2] as const;
      let t = 0;
      while (hit(...at(t))) t += 8;
      const [x, y] = at(t);
      dx = x - b.x; dy = y - b.y;
    }
    placed.push({ x: b.x + dx, y: b.y + dy, w: b.w, h: b.h });
    for (const bx of boxes.values()) all.set(bx.key, { ...bx, x: bx.x + dx, y: bx.y + dy });
    rootKeys.push(locals[ci].key);
  });

  if (!placed.length) return { boxes: all, roots: rootKeys, bounds: { x: -100, y: -50, w: 200, h: 100 }, clusters: [] };
  // Centre the whole on 0,0.
  const x0 = Math.min(...placed.map((p) => p.x)), x1 = Math.max(...placed.map((p) => p.x + p.w));
  const y0 = Math.min(...placed.map((p) => p.y)), y1 = Math.max(...placed.map((p) => p.y + p.h));
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  for (const bx of all.values()) { bx.x -= cx; bx.y -= cy; }
  return {
    boxes: all, roots: rootKeys,
    bounds: { x: x0 - cx, y: y0 - cy, w: x1 - x0, h: y1 - y0 },
    clusters: placed.map((p) => ({ x: p.x - cx, y: p.y - cy, w: p.w, h: p.h })),
  };
};
