import { describe, it, expect, vi, afterEach } from 'vitest';
import { summarizeBody } from './note-map';
import type { MapNoteInput } from './note-map';
import { allNodes, foldLevel, makeMapVault, sameMapView, shortPath } from './map-tree';
import type { MapTreeNode, MapVaultInput } from './map-tree';
import { layoutMapTrees, mapBoxRect, mapLevelStyle } from './map-layout';
import type { MapBox, MapLayout, MapLayoutOptions, MapRect } from './map-layout';
import { mapTints, mixRgb, parseColor, toHex, turnHue } from './map-tint';
import { createHoverDelay, HOVER_ENTER_MS, HOVER_LEAVE_MS } from './map-hover';

const NOW = 1_800_000_000_000;
const t = (text: string) => ({ type: 'text', text });
const p = (...content: object[]) => ({ type: 'paragraph', content });
const h2 = (text: string) => ({ type: 'heading', attrs: { level: 2 }, content: [t(text)] });
const link = (noteId: string) => ({ type: 'noteLink', attrs: { noteId } });
const doc = (...content: object[]) => ({ type: 'doc', content });

const note = (id: string, notebooks: string[], links: string[] = [], extra: Partial<MapNoteInput> = {}): MapNoteInput =>
  ({ id, title: id, notebooks, links, updatedAt: NOW, ...extra });

// A small vault shaped like the real one: Linux with a hub note, Studia with notes standing for
// their notebooks and an archived-only year, Random without links, one unfiled note.
const vaultInput = (): MapVaultInput => {
  const bodies: Record<string, object> = {
    Hub: doc(h2('Bar'), p(link('p1'), link('p2'), link('s1')), h2('Server'), p(link('s2'), link('s3'))),
  };
  return {
    notebooks: [
      { id: 'linux', name: 'Linux', parent: null },
      { id: 'proj', name: 'Projekty', parent: 'linux' },
      { id: 'sys', name: 'System', parent: 'linux' },
      { id: 'studia', name: 'Studia', parent: null },
      { id: 'rok2', name: 'Rok 2', parent: 'studia' },
      { id: 'rok3', name: 'Rok 3', parent: 'studia' },
      { id: 'sem5', name: 'Semestr 5', parent: 'rok3' },
      { id: 'random', name: 'Random', parent: null },
    ],
    notes: [
      note('Hub', ['linux'], ['p1', 'p2', 's1', 's2', 's3']),
      note('p1', ['proj'], ['p2']), note('p2', ['proj']), note('s1', ['sys']), note('s2', ['sys']), note('s3', ['sys']),
      note('lonely', ['linux']),
      note('Rok 3', ['rok3'], ['Semestr 5']),
      note('Semestr 5', ['sem5'], ['subj1', 'subj2']),
      note('subj1', ['sem5'], ['l1a', 'l1b']), note('subj2', ['sem5'], ['l2a']),
      note('l1a', ['sem5'], ['deep']), note('l1b', ['sem5']), note('l2a', ['sem5']), note('deep', ['sem5']),
      note('old1', ['rok2'], [], { hidden: true, archived: true }), note('old2', ['rok2'], [], { hidden: true, archived: true }),
      note('secret', ['studia'], [], { hidden: true }),
      note('r1', ['random']), note('r2', ['random']),
      note('both', ['random', 'sys']),
      note('stray', []),
    ],
    summaryOf: (id) => (bodies[id] ? summarizeBody(bodies[id]) : null),
    now: NOW,
  };
};

const labels = (n: MapTreeNode): unknown => (n.kids.length ? [n.label, n.kids.map(labels)] : n.label);

describe('map trees', () => {
  const vault = makeMapVault(vaultInput());
  const overview = vault.overview(null);

  it('makes one cluster per top-level notebook, plus Unfiled', () => {
    expect(overview.map((r) => r.top?.label ?? r.label)).toEqual(['Linux', 'Random', 'Studia', 'Unfiled']);
    expect(overview[3].kids.map((k) => k.label)).toEqual(['stray']);
  });

  it('roots a notebook with a hub note at that note: its map inside the notebook, the rest in "Not in <hub>"', () => {
    const linux = overview[0];
    expect(linux).toMatchObject({ card: true, label: 'Hub', kind: 'note', sub: '5 linked notes' });
    expect(linux.top).toMatchObject({ kind: 'notebook', id: 'linux', label: 'Linux' });
    expect(labels(linux)).toEqual(['Hub', [['Bar', ['p1', 'p2', 's1']], ['Server', ['s2', 's3']], ['Not in Hub', ['both', 'lonely']]]]);
    // Group chips count the notes of their whole branch.
    expect(linux.kids.map((k) => k.count)).toEqual([3, 2, 2]);
    expect(linux.top!.count).toBe(8);
  });

  it('branches a notebook without a hub by sub-notebooks and links; a note titled like its notebook stands for it', () => {
    const studia = overview[2];
    expect(studia).toMatchObject({ kind: 'notebook', label: 'Studia', level: 0 });
    expect(labels(studia)).toEqual(['Studia', ['Rok 2', ['Rok 3', [['Semestr 5', [['subj1', [['l1a', ['deep']], 'l1b']], ['subj2', ['l2a']]]]]]]]);
    const rok3 = studia.kids[1];
    expect(rok3).toMatchObject({ kind: 'note', stands: 'rok3', level: 1, count: 7 });
    expect(rok3.kids[0]).toMatchObject({ kind: 'note', stands: 'sem5', level: 2 });
    // A notebook whose notes are all archived: a muted chip without branches (locked notes do not count).
    expect(studia.kids[0]).toMatchObject({ kind: 'archived', label: 'Rok 2', count: 2, kids: [] });
    expect(studia.count).toBe(8);
    // Random has too few notes for a hub.
    expect(overview[1]).toMatchObject({ kind: 'notebook', label: 'Random' });
  });

  it('gives every node a unique key (a note in two top-level notebooks sits in both clusters)', () => {
    const keys = overview.flatMap(allNodes).map((n) => n.key);
    expect(new Set(keys).size).toBe(keys.length);
    const both = overview.flatMap(allNodes).filter((n) => n.id === 'both');
    expect(both.map((n) => n.key)).toEqual(['n:both', 'n:both~2']);
  });

  it('keeps archived and locked notes off the map', () => {
    const ids = new Set(overview.flatMap(allNodes).map((n) => n.id));
    for (const id of ['old1', 'old2', 'secret']) expect(ids.has(id)).toBe(false);
  });

  it('limits the overview to one notebook\'s cluster when scoped', () => {
    const scoped = vault.overview('studia');
    expect(scoped.map((r) => r.label)).toEqual(['Studia']);
    expect(vault.roots({ kind: 'notebook', id: 'random' }, null).roots.map((r) => r.label)).toEqual(['Random']);
  });

  it('focuses a note: ring 1 by heading / notebook, then every further hop one level deeper', () => {
    const { roots, model } = vault.roots({ kind: 'note', id: 'Semestr 5' }, null);
    expect(model?.centre.id).toBe('Semestr 5');
    const [root] = roots;
    expect(root).toMatchObject({ card: true, label: 'Semestr 5' });
    const levels = new Map(allNodes(root).filter((n) => n.kind === 'note').map((n) => [n.id, n.level]));
    expect(levels.get('subj1')).toBe(1);
    expect(levels.get('l1a')).toBe(2);
    expect(levels.get('deep')).toBe(3);
    expect(levels.get('Rok 3')).toBe(1);
    // Every note once.
    const ids = allNodes(root).filter((n) => n.kind === 'note').map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(vault.roots({ kind: 'note', id: 'missing' }, null).roots).toEqual([]);
  });

  it('folds the overview below level 3, a focus below 4 unless it gets too big', () => {
    expect(foldLevel(overview, false)).toBe(3);
    expect(foldLevel(vault.roots({ kind: 'note', id: 'Hub' }, null).roots, true)).toBe(4);
    const wide: MapTreeNode = { key: 'r', kind: 'note', id: 'r', label: 'r', level: 0, count: 0, tint: 0, kids: [] };
    let at = wide;
    for (let lv = 1; lv <= 4; lv++) {
      const kids = Array.from({ length: lv === 4 ? 200 : 1 }, (_, i): MapTreeNode => ({ key: `${lv}-${i}`, kind: 'note', id: null, label: '', level: lv, count: 0, tint: 0, kids: [] }));
      at.kids = kids;
      at = kids[0];
    }
    expect(foldLevel([wide], true)).toBe(3);
  });

  it('gives the base model every visible note, with status', () => {
    const base = vault.base()!;
    expect(base.centre.id).toBe('Hub');
    expect(base.nodes.has('deep')).toBe(true);
    expect(base.nodes.has('old1')).toBe(false);
  });

  it('limits a scoped base model to the scope, and summarises only its notes', () => {
    const asked: string[] = [];
    const input = vaultInput();
    const scoped = makeMapVault({ ...input, summaryOf: (id) => { asked.push(id); return input.summaryOf(id); } });
    const base = scoped.base('studia')!;
    expect(base.centre.id).toBe('Semestr 5');
    expect([...base.nodes.keys()].sort()).toEqual(['Rok 3', 'Semestr 5', 'deep', 'l1a', 'l1b', 'l2a', 'subj1', 'subj2']);
    expect(asked.sort()).toEqual(['Rok 3', 'Semestr 5', 'deep', 'l1a', 'l1b', 'l2a', 'subj1', 'subj2']);
    // Asked again: the same model, nothing summarised twice.
    expect(scoped.base('studia')).toBe(base);
    expect(asked.length).toBe(8);
  });

  it('compares views and shortens long notebook paths', () => {
    expect(sameMapView({ kind: 'overview' }, { kind: 'overview' })).toBe(true);
    expect(sameMapView({ kind: 'note', id: 'a' }, { kind: 'note', id: 'a' })).toBe(true);
    expect(sameMapView({ kind: 'note', id: 'a' }, { kind: 'notebook', id: 'a' })).toBe(false);
    expect(shortPath('Studia / Rok 3 / Semestr 5 / Informatyka medyczna')).toBe('… / Informatyka medyczna');
    expect(shortPath('Linux / System')).toBe('Linux / System');
  });
});

// ---- layout ----

const opts = (extra: Partial<MapLayoutOptions> = {}): MapLayoutOptions => ({
  foldAt: 3, expanded: new Set(), widths: new Map(), dotR: (n) => mapLevelStyle(n.level).r, badgeW: () => 0, ...extra,
});
const hits = (a: MapRect, b: MapRect) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 0.5 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 0.5;
const expectNoOverlap = (layout: MapLayout) => {
  const boxes = [...layout.boxes.values()];
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    if (hits(mapBoxRect(boxes[i]), mapBoxRect(boxes[j]))) throw new Error(`overlap: ${boxes[i].node.label} x ${boxes[j].node.label}`);
  }
  for (let i = 0; i < layout.clusters.length; i++) for (let j = i + 1; j < layout.clusters.length; j++) expect(hits(layout.clusters[i], layout.clusters[j])).toBe(false);
  // Everything sits inside the bounds (the camera fits them).
  const b = layout.bounds;
  for (const x of boxes.map(mapBoxRect)) expect(x.x >= b.x - 0.01 && x.y >= b.y - 0.01 && x.x + x.w <= b.x + b.w + 0.01 && x.y + x.h <= b.y + b.h + 0.01).toBe(true);
};
// Depth of a box below its cluster's root (the top chip counts as the root).
const depthOf = (layout: MapLayout, b: MapBox) => { let d = 0; for (let x = b; x.from && x.link === 'fan'; x = layout.boxes.get(x.from)!) d++; return d; };

// A tree with wide, deep branches: chains of fan-outs on both sides.
const deepTree = (): MapTreeNode => {
  let n = 0;
  const make = (level: number, depth: number, fan: number): MapTreeNode => ({
    key: `k${n++}`, kind: 'note', id: `id${n}`, label: `A note with a longer title ${n}`, level, count: 0, tint: 0,
    kids: depth ? Array.from({ length: fan }, () => make(level + 1, depth - 1, fan)) : [],
  });
  return {
    key: 'root', kind: 'note', id: 'root', label: 'Root', level: 0, count: 0, tint: 0, card: true,
    kids: Array.from({ length: 4 }, (_, g) => ({ key: `g${g}`, kind: 'group' as const, id: `g${g}`, label: `Group ${g}`, level: 0, count: 0, tint: g, kids: [make(1, 3, 3), make(1, 1, 4 + g)] })),
  };
};

describe('map layout', () => {
  it('fans every level out into its own column, further out on its side, without overlaps', () => {
    const layout = layoutMapTrees([deepTree()], opts({ foldAt: 9 }));
    expectNoOverlap(layout);
    const boxes = [...layout.boxes.values()];
    expect(boxes.some((b) => b.side > 0) && boxes.some((b) => b.side < 0)).toBe(true);
    for (const b of boxes) {
      if (!b.from || b.link !== 'fan') continue;
      const parent = layout.boxes.get(b.from)!;
      // Never an indented list: a child starts beyond its parent's outer edge.
      if (parent.side === 0) expect(b.side * b.x).toBeGreaterThan(parent.w / 2);
      else if (b.side > 0) expect(b.x).toBeGreaterThan(parent.x + parent.w);
      else expect(b.x).toBeLessThan(parent.x - parent.w);
    }
    // One column per level and side: every box at the same depth on a side shares its x.
    const cols = new Map<string, Set<number>>();
    for (const b of boxes) if (b.side) { const k = `${b.side}:${depthOf(layout, b)}`; cols.set(k, (cols.get(k) ?? new Set()).add(Math.round(b.x))); }
    for (const xs of cols.values()) expect(xs.size).toBe(1);
    // Deeper levels sit on smaller rows.
    const h = (d: number) => boxes.find((b) => b.node.kind === 'note' && b.node.level === d)!.h;
    expect(h(1)).toBeGreaterThan(h(2));
    expect(h(2)).toBeGreaterThan(h(3));
    expect(h(3)).toBeGreaterThan(h(4));
  });

  it('keeps clear of measured widths too', () => {
    const tree = deepTree();
    const widths = new Map(allNodes(tree).map((n) => [n.kind === 'note' && !n.card ? `l:${n.key}` : `c:${n.key}`, 120 + (n.key.length * 37) % 200]));
    expectNoOverlap(layoutMapTrees([tree], opts({ foldAt: 9, widths })));
  });

  it('folds branches below the fold level into "+N" and unfolds them in place', () => {
    const tree = deepTree();
    const folded = layoutMapTrees([tree], opts({ foldAt: 2 }));
    const chain = tree.kids[0].kids[0];
    const level2 = chain.kids[0];
    expect(folded.boxes.get(level2.key)!.folded).toBe(3 + 9);
    expect(folded.boxes.has(level2.kids[0].key)).toBe(false);
    // Groups and shallower notes never fold.
    expect(folded.boxes.get(chain.key)!.folded).toBe(0);
    const open = layoutMapTrees([tree], opts({ foldAt: 2, expanded: new Set([level2.key]) }));
    expect(open.boxes.get(level2.key)!.folded).toBe(0);
    expect(level2.kids.every((k) => open.boxes.has(k.key))).toBe(true);
    expect(open.boxes.get(level2.kids[0].key)!.folded).toBe(3);
    expectNoOverlap(open);
  });

  it('packs the clusters of the overview around the centre one without overlaps', () => {
    const vault = makeMapVault(vaultInput());
    const roots = vault.overview(null);
    const layout = layoutMapTrees(roots, opts({ centre: 0 }));
    expectNoOverlap(layout);
    expect(layout.clusters.length).toBe(4);
    // The centre cluster (Linux, the hub) is in the middle: the others around it.
    const c = layout.clusters[0];
    const mid = (r: MapRect) => [r.x + r.w / 2, r.y + r.h / 2];
    const others = layout.clusters.slice(1).map(mid);
    const [cx, cy] = mid(c);
    expect(others.some(([x]) => x < cx) && others.some(([x]) => x > cx)).toBe(true);
    expect(others.some(([, y]) => y < cy)).toBe(true);
    // The hub's notebook chip sits above its card.
    const top = layout.boxes.get('b:linux')!;
    const card = layout.boxes.get('n:Hub')!;
    expect(top.link).toBe('top');
    expect(top.y).toBeLessThan(card.y - card.h / 2);
    // The archived year is a leaf chip.
    expect(layout.boxes.get('a:rok2')).toMatchObject({ mode: 'leaf', folded: 0 });
  });

  it('lays out an empty map', () => {
    expect(layoutMapTrees([], opts()).boxes.size).toBe(0);
  });
});

describe('map tints', () => {
  it('parses theme colours', () => {
    expect(parseColor('#d0bcff')).toEqual([208, 188, 255]);
    expect(parseColor(' #abc ')).toEqual([170, 187, 204]);
    expect(parseColor('#11223380')).toEqual([17, 34, 51]);
    expect(parseColor('rgb(10, 20, 30)')).toEqual([10, 20, 30]);
    expect(parseColor('rgb(10 20 30 / 50%)')).toEqual([10, 20, 30]);
    expect(parseColor('var(--x)')).toBeNull();
    expect(parseColor('')).toBeNull();
  });

  it('turns the hue and keeps the colour in gamut', () => {
    const c = parseColor('#d0bcff')!;
    expect(toHex(turnHue(c, 0, 1))).toBe('#d0bcff');
    const tints = mapTints('#d0bcff');
    expect(tints).toHaveLength(8);
    expect(new Set(tints).size).toBe(8);
    for (const x of tints) expect(x).toMatch(/^#[0-9a-f]{6}$/);
    // Turning a saturated red never leaves sRGB (no NaN, no clipping to black).
    for (const deg of [60, 150, 230]) expect(toHex(turnHue([255, 0, 0], deg))).toMatch(/^#[0-9a-f]{6}$/);
    expect(mapTints('not a colour')).toEqual(Array(8).fill('var(--primary)'));
  });

  it('mixes like color-mix in srgb', () => {
    expect(toHex(mixRgb([255, 255, 255], [0, 0, 0], 50))).toBe('#808080');
    expect(mixRgb([200, 100, 0], [0, 0, 0], 100)).toEqual([200, 100, 0]);
  });
});

describe('map hover hysteresis', () => {
  afterEach(() => { vi.useRealTimers(); });
  const setup = () => {
    vi.useFakeTimers();
    const seen: (string | null)[] = [];
    return { seen, h: createHoverDelay((k) => seen.push(k)) };
  };

  it('starts only after the pointer rests on a node', () => {
    const { seen, h } = setup();
    h.point('a');
    vi.advanceTimersByTime(HOVER_ENTER_MS - 10);
    // Moving within the same node keeps the timer.
    h.point('a');
    expect(seen).toEqual([]);
    vi.advanceTimersByTime(10);
    expect(seen).toEqual(['a']);
  });

  it('ignores a fast sweep across nodes and gaps', () => {
    const { seen, h } = setup();
    for (const k of ['a', null, 'b', null, 'c', 'd', null]) { h.point(k); vi.advanceTimersByTime(HOVER_ENTER_MS - 10); }
    vi.advanceTimersByTime(1000);
    expect(seen).toEqual([]);
  });

  it('keeps the hover through a short gap and switches at once to the next node', () => {
    const { seen, h } = setup();
    h.point('a');
    vi.advanceTimersByTime(HOVER_ENTER_MS);
    h.point(null);
    vi.advanceTimersByTime(HOVER_LEAVE_MS - 50);
    h.point('a');
    vi.advanceTimersByTime(1000);
    expect(seen).toEqual(['a']);
    // From the hovered node to another, also across a gap: at once.
    h.point('b');
    expect(seen).toEqual(['a', 'b']);
    h.point(null); vi.advanceTimersByTime(50);
    h.point('c');
    expect(seen).toEqual(['a', 'b', 'c']);
  });

  it('clears after the grace period, or at once on clear()', () => {
    const { seen, h } = setup();
    h.point('a');
    vi.advanceTimersByTime(HOVER_ENTER_MS);
    h.point(null);
    vi.advanceTimersByTime(HOVER_LEAVE_MS - 1);
    expect(seen).toEqual(['a']);
    vi.advanceTimersByTime(1);
    expect(seen).toEqual(['a', null]);
    h.point('b');
    vi.advanceTimersByTime(HOVER_ENTER_MS);
    h.point('c');
    h.clear();
    vi.advanceTimersByTime(1000);
    expect(seen).toEqual(['a', null, 'b', 'c', null]);
  });
});
