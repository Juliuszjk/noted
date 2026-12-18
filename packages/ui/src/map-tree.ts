// The trees the Map view draws (NoteMap.tsx, docs/features.md "Map view"). Pure; note maps come
// from the model in note-map.ts.
//
// Overview: one cluster per top-level notebook (plus "Unfiled" for notes without one).
//  - The cluster's root is the notebook (a chip).
//  - If the notebook has a hub note (a note whose links, grouped under at least two of its
//    headings, reach most of the notebook's notes), the cluster is that note's map limited to the
//    notebook (card in the middle, the notebook chip above it, the rest in "Not in <hub>").
//  - Otherwise it branches by sub-notebooks, and inside a notebook by the note links (like the
//    note list's tree: a note is the parent of the notes it links to, each note once). A note
//    titled like its notebook stands for the notebook (no chip + note twice).
//  - A notebook whose notes are all archived stays as a muted chip without branches.
// Focus on a note: its map (ring 1 by heading / notebook, ring 2, then every further hop).
// Focus on a notebook: its cluster alone.
import { buildNoteMap, defaultMapCentre, foldText, isLooseGroup } from './note-map';
import type { BodySummary, MapNoteInput, NoteMapModel } from './note-map';

export type MapTreeKind = 'note' | 'notebook' | 'group' | 'archived';

export interface MapTreeNode {
  // Unique on the map (a note in two top-level notebooks gets a suffix the second time).
  key: string;
  kind: MapTreeKind;
  // Note id, notebook id (null: Unfiled), model group key.
  id: string | null;
  label: string;
  // 0 = root; groups share their parent's level (link hops in a note map).
  level: number;
  kids: MapTreeNode[];
  // Notes in the branch (archived chip: its archived notes).
  count: number;
  // Branch tint (index into the hue list).
  tint: number;
  // Root drawn as the centre card (a note), with an optional notebook chip above it.
  card?: boolean;
  top?: MapTreeNode;
  sub?: string;
  // A note that stands for its notebook (titled like it).
  stands?: string;
  parent?: MapTreeNode;
}

export type MapView = { kind: 'overview' } | { kind: 'note'; id: string } | { kind: 'notebook'; id: string };
export const sameMapView = (a: MapView, b: MapView) => a.kind === b.kind && (a.kind === 'overview' || (a as { id: string }).id === (b as { id: string }).id);

export interface MapVaultInput {
  notebooks: { id: string; name: string; parent: string | null }[];
  // Every note outside the trash (archived and locked ones with `hidden`).
  notes: MapNoteInput[];
  summaryOf: (id: string) => BodySummary | null;
  now: number;
  // Notes not edited for longer are idle ("N d" badge, dimmed); default STALE_DAYS.
  staleDays?: number;
}

const num = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

// ---- far notes of a note map: hops 3, 4, ... through the ring-2 notes (breadth first, first wins) ----
export interface FarInfo { parent: Map<string, string>; kids: Map<string, string[]>; depth: Map<string, number> }
export const farInfo = (model: NoteMapModel): FarInfo => {
  const parent = new Map<string, string>();
  const kids = new Map<string, string[]>();
  const depth = new Map<string, number>();
  const far = new Set<string>();
  for (const g of model.groups) if (g.kind === 'further') g.ids.forEach((id) => far.add(id));
  const near = (id: string) => [...model.nodes.get(id)!.out, ...model.nodes.get(id)!.inn];
  const ring = model.groups.filter((g) => !isLooseGroup(g)).flatMap((g) => g.ids);
  let frontier = [...ring.filter((id) => model.nodes.get(id)!.role === 'satellite'), ...ring.filter((id) => model.nodes.get(id)!.role === 'thread')];
  for (let d = 3; frontier.length; d++) {
    const next: string[] = [];
    for (const id of frontier) {
      for (const f of near(id)) {
        if (!far.has(f) || parent.has(f)) continue;
        parent.set(f, id);
        depth.set(f, d);
        kids.set(id, [...(kids.get(id) ?? []), f]);
        next.push(f);
      }
    }
    frontier = next;
  }
  return { parent, kids, depth };
};

// A long notebook path keeps its last parts: "… / Semestr 5 / Informatyka medyczna".
export const shortPath = (name: string, max = 26) => {
  if (name.length <= max) return name;
  const parts = name.split(' / ');
  let out = parts.pop()!;
  while (parts.length && `… / ${parts[parts.length - 1]} / ${out}`.length <= max) out = `${parts.pop()} / ${out}`;
  return parts.length ? `… / ${out}` : out;
};

const branchCount = (n: MapTreeNode) => n.kids.reduce((a, k) => a + (k.kind === 'note' ? 1 : 0) + (k.kind === 'archived' ? 0 : k.count), 0);

// Parents, notes per branch, tints: each of the root's branches with children gets a hue (groups
// keep the model's order); notes hanging straight off the root share hue 0.
const finish = (root: MapTreeNode) => {
  const walk = (n: MapTreeNode, tint: number) => {
    n.tint = tint;
    for (const k of n.kids) { k.parent = n; walk(k, tint); }
    if (n.kind !== 'archived') n.count = branchCount(n);
  };
  let hue = 0;
  for (const k of root.kids) { k.parent = root; walk(k, k.kids.length || k.kind === 'group' ? hue++ : 0); }
  root.tint = 0;
  root.count = branchCount(root);
  if (root.top) { root.top.parent = undefined; root.top.count = root.count + 1; }
  return root;
};

const relevel = (n: MapTreeNode, level: number): MapTreeNode => { n.level = level; n.kids.forEach((k) => relevel(k, level + 1)); return n; };

// ---- note map tree (focus on a note, or a notebook's hub) ----
export const noteTree = (model: NoteMapModel, far: FarInfo, title: (id: string) => string): MapTreeNode => {
  const node = (id: string, level: number): MapTreeNode => {
    const n = model.nodes.get(id)!;
    const kids = n.role === 'thread' ? n.kids : far.kids.get(id) ?? [];
    return { key: `n:${id}`, kind: 'note', id, label: title(id), level, kids: kids.map((k) => node(k, level + 1)), count: 0, tint: 0 };
  };
  const rings = model.groups.filter((g) => !isLooseGroup(g));
  const threads = (ids: string[]) => ids.filter((id) => model.nodes.get(id)!.role === 'thread');
  const ringCount = rings.reduce((a, g) => a + threads(g.ids).length, 0);
  return {
    key: `n:${model.centre.id}`, kind: 'note', id: model.centre.id, label: title(model.centre.id), level: 0, card: true, count: 0, tint: 0,
    sub: `${ringCount} linked note${ringCount === 1 ? '' : 's'}`,
    kids: rings.map((g) => ({
      key: `g:${g.key}`, kind: 'group' as const, id: g.key, label: g.kind === 'notebook' ? shortPath(g.name) : g.name, level: 0, count: 0, tint: 0,
      kids: threads(g.ids).map((id) => node(id, 1)),
    })),
  };
};

// Every node of a tree (the top chip and the root first, depth-first).
export const allNodes = (root: MapTreeNode): MapTreeNode[] => {
  const out: MapTreeNode[] = [];
  const walk = (n: MapTreeNode) => { out.push(n); n.kids.forEach(walk); };
  if (root.top) out.push(root.top);
  walk(root);
  return out;
};

// A note in two top-level notebooks sits in both clusters: the second copy gets its own key.
const uniqueKeys = (roots: MapTreeNode[]) => {
  const seen = new Map<string, number>();
  for (const n of roots.flatMap(allNodes)) {
    const c = (seen.get(n.key) ?? 0) + 1;
    seen.set(n.key, c);
    if (c > 1) n.key = `${n.key}~${c}`;
  }
  return roots;
};

// ---- the vault: notebook trees, clusters, focus ----
export const makeMapVault = (v: MapVaultInput) => {
  const nbById = new Map(v.notebooks.map((b) => [b.id, b]));
  const kidsOf = new Map<string | null, string[]>();
  for (const b of v.notebooks) {
    const parent = b.parent && nbById.has(b.parent) ? b.parent : null;
    kidsOf.set(parent, [...(kidsOf.get(parent) ?? []), b.id]);
  }
  const subtrees = new Map<string, Set<string>>();
  const subtree = (id: string): ReadonlySet<string> => {
    let out = subtrees.get(id);
    if (!out) {
      out = new Set<string>([id]);
      for (const x of out) for (const k of kidsOf.get(x) ?? []) out.add(k);
      subtrees.set(id, out);
    }
    return out;
  };
  const notebookPath = (id: string): string[] => {
    const out: string[] = [];
    for (let b = nbById.get(id); b && out.length < 50; b = b.parent ? nbById.get(b.parent) : undefined) out.unshift(b.name);
    return out.length ? out : [id];
  };
  const noteById = new Map(v.notes.map((n) => [n.id, n]));
  const live = v.notes.filter((n) => !n.hidden);
  const title = (id: string) => noteById.get(id)?.title || 'Untitled';
  const inSet = (n: MapNoteInput, s: ReadonlySet<string>) => n.notebooks.some((x) => s.has(x));
  const notesIn = (nb: string) => { const s = subtree(nb); return live.filter((n) => inSet(n, s)); };
  const archivedIn = (nb: string) => { const s = subtree(nb); return v.notes.filter((n) => n.archived && inSet(n, s)).length; };
  const build = (centre: string, scope: string | null) =>
    buildNoteMap(centre, v.notes, v.summaryOf, { now: v.now, scope, subtree, notebookPath, staleDays: v.staleDays });

  // Notes of one notebook as link trees (each note once, the note titled like the notebook first).
  const forest = (direct: MapNoteInput[], first: MapNoteInput | undefined, level: number) => {
    const byId = new Map(direct.map((n) => [n.id, n]));
    const linked = new Set<string>();
    for (const n of direct) for (const l of n.links) if (l !== n.id && byId.has(l)) linked.add(l);
    const placed = new Set<string>();
    const make = (n: MapNoteInput, lv: number): MapTreeNode => {
      placed.add(n.id);
      const kids: MapTreeNode[] = [];
      for (const l of new Set(n.links)) if (byId.has(l) && !placed.has(l)) kids.push(make(byId.get(l)!, lv + 1));
      return { key: `n:${n.id}`, kind: 'note', id: n.id, label: n.title || 'Untitled', level: lv, kids, count: 0, tint: 0 };
    };
    const sorted = [...direct].sort((a, b) => num(a.title, b.title));
    const roots: MapTreeNode[] = [];
    if (first) roots.push(make(first, level));
    for (const n of sorted) if (!placed.has(n.id) && !linked.has(n.id)) roots.push(make(n, level));
    for (const n of sorted) if (!placed.has(n.id)) roots.push(make(n, level)); // only in link cycles
    return roots;
  };

  const sortedKids = (nb: string | null) => [...(kidsOf.get(nb) ?? [])].sort((x, y) => num(nbById.get(x)!.name, nbById.get(y)!.name));
  const nbTree = (nb: string, level: number): MapTreeNode | null => {
    const b = nbById.get(nb)!;
    const vis = notesIn(nb);
    if (!vis.length) {
      const arch = archivedIn(nb);
      return arch ? { key: `a:${nb}`, kind: 'archived', id: nb, label: b.name, level, kids: [], count: arch, tint: 0 } : null;
    }
    // A note belongs here when this is its first notebook inside this branch.
    const s = subtree(nb);
    const direct = vis.filter((n) => n.notebooks.find((x) => s.has(x)) === nb);
    const index = direct.find((n) => foldText(n.title.trim()) === foldText(b.name.trim()));
    const subs = sortedKids(nb).map((x) => nbTree(x, level + 1)).filter((x): x is MapTreeNode => !!x);
    const roots = forest(direct, index, index ? level : level + 1);
    if (index) {
      const [own, ...rest] = roots;
      own.stands = nb;
      own.kids.push(...subs, ...rest.map((r) => relevel(r, level + 1)));
      return own;
    }
    return { key: `b:${nb}`, kind: 'notebook', id: nb, label: b.name, level, kids: [...subs, ...roots], count: 0, tint: 0 };
  };

  // A hub: a note with links under 2+ headings that reach most of the notebook's notes.
  const hubOf = (nb: string): NoteMapModel | null => {
    const vis = notesIn(nb);
    if (vis.length < 6) return null;
    const candidates = [...vis].sort((a, b) => b.links.length - a.links.length).slice(0, 3).filter((n) => n.links.length >= 4);
    for (const c of candidates) {
      const m = build(c.id, nb);
      if (!m) continue;
      const heads = m.groups.filter((g) => g.kind === 'heading');
      const covered = heads.reduce((a, g) => a + g.ids.length, 0);
      if (heads.length >= 2 && covered >= 0.6 * (vis.length - 1)) return m;
    }
    return null;
  };

  // A cluster rooted at a notebook (overview, scope, focus on a notebook).
  const cluster = (nb: string): MapTreeNode | null => {
    const b = nbById.get(nb);
    if (!b) return null;
    const hub = hubOf(nb);
    if (hub) {
      const root = noteTree(hub, farInfo(hub), title);
      root.top = { key: `b:${nb}`, kind: 'notebook', id: nb, label: b.name, level: 0, kids: [], count: 0, tint: 0 };
      // Notes of the notebook the hub never reaches: one more group, as link trees.
      const loose = new Set(hub.groups.filter(isLooseGroup).flatMap((g) => g.ids));
      if (loose.size) {
        const ns = live.filter((n) => loose.has(n.id));
        root.kids.push({ key: `g:rest:${nb}`, kind: 'group', id: `rest:${nb}`, label: `Not in ${root.label}`, level: 0, kids: forest(ns, undefined, 1), count: 0, tint: 0 });
      }
      return finish(root);
    }
    const t = nbTree(nb, 0);
    if (!t) return null;
    // A cluster's root is always the notebook chip, even when a note stands for it.
    if (t.kind === 'note') return finish({ key: `b:${nb}`, kind: 'notebook', id: nb, label: b.name, level: 0, kids: [relevel(t, 1)], count: 0, tint: 0 });
    return finish(t);
  };

  const overview = (scope: string | null): MapTreeNode[] => {
    if (scope) { const c = cluster(scope); return c ? [c] : []; }
    const out = sortedKids(null).map(cluster).filter((x): x is MapTreeNode => !!x);
    const unfiled = live.filter((n) => !n.notebooks.some((x) => nbById.has(x)));
    if (unfiled.length) out.push(finish({ key: 'b:unfiled', kind: 'notebook', id: null, label: 'Unfiled', level: 0, kids: forest(unfiled, undefined, 1), count: 0, tint: 0 }));
    return uniqueKeys(out);
  };

  const focusNote = (id: string, scope: string | null) => {
    const model = build(id, scope);
    return model ? { model, tree: finish(noteTree(model, farInfo(model), title)) } : null;
  };

  // Status and links of every note a view of the scope may show (null: every note): a model of
  // the scope's notes. Only these bodies are summarised (decrypted, in the app).
  const baseModels = new Map<string, NoteMapModel | null>();
  const base = (scope: string | null = null) => {
    const key = scope ?? '';
    if (!baseModels.has(key)) {
      const pool = scope ? subtree(scope) : null;
      const centre = defaultMapCentre(v.notes, pool);
      baseModels.set(key, centre ? build(centre, scope) : null);
    }
    return baseModels.get(key) ?? null;
  };

  const roots = (view: MapView, scope: string | null): { roots: MapTreeNode[]; model: NoteMapModel | null } => {
    if (view.kind === 'note') {
      const f = focusNote(view.id, scope);
      return { roots: f ? [f.tree] : [], model: f?.model ?? null };
    }
    if (view.kind === 'notebook') { const c = cluster(view.id); return { roots: c ? [c] : [], model: null }; }
    return { roots: overview(scope), model: null };
  };

  return { overview, cluster, focusNote, roots, base, subtree, notebookPath, nbById, noteById, title };
};
export type MapVault = ReturnType<typeof makeMapVault>;

// Levels shown before branches fold into a "+N" chip: the overview shows 3, a focus 4, fewer when
// that would put too many notes on the map.
export const foldLevel = (roots: MapTreeNode[], focus: boolean) => {
  if (!focus) return 3;
  const upTo = (L: number) => roots.reduce((a, r) => a + allNodes(r).filter((n) => n.level <= L).length, 0);
  if (upTo(4) <= 120) return 4;
  if (upTo(3) <= 160) return 3;
  return 2;
};
