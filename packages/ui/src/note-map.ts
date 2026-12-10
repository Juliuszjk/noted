// The Map view's note model (NoteMap.tsx; trees in map-tree.ts, layout in map-layout.ts): any
// note in the centre; ring 1 = the notes it links to (grouped under its h1 / h2 headings, or by
// notebook) and the notes linking to it; ring 2 = their links; the rest of the scope in loose
// groups. Each note is placed once. Pure: bodies come in as ProseMirror JSON.

type Json = { type?: string; attrs?: Record<string, unknown>; content?: Json[]; text?: string };

// Open tasks under a heading with this name are "to verify"; ❌ only counts there.
export const VERIFY_SECTION = 'Sprawdzenie';
export const STALE_DAYS = 30;
const DAY = 24 * 60 * 60 * 1000;

export const foldText = (s: string) =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/ł/g, 'l');
// "Sprawdzenie", "✅ Sprawdzenie:" and so on.
const isVerifyHeading = (text: string) =>
  foldText(text).replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '') === foldText(VERIFY_SECTION);

export interface SectionCount {
  // The nearest heading above the tasks ('' = before the first heading).
  name: string;
  open: number;
  done: number;
  // Inside a "Sprawdzenie" section.
  verify: boolean;
}

export interface BodySummary {
  firstLine: string;
  sections: SectionCount[];
  open: number;
  done: number;
  // Open tasks inside "Sprawdzenie".
  verify: number;
  // ❌ inside "Sprawdzenie" (elsewhere it is often just a description of the format).
  fail: number;
  // Each linked note once, with the nearest h1 / h2 above its first link ('' = none).
  linkGroups: { id: string; group: string }[];
}

const textOf = (node: Json): string => node.text ?? (node.content ?? []).map(textOf).join('');

export const summarizeBody = (body: Json | null | undefined): BodySummary => {
  const out: BodySummary = { firstLine: '', sections: [], open: 0, done: 0, verify: 0, fail: 0, linkGroups: [] };
  const headings: { level: number; text: string }[] = [];
  let group = '';
  const seen = new Set<string>();
  const sectionOf = (name: string, verify: boolean) => {
    let s = out.sections.find((x) => x.name === name && x.verify === verify);
    if (!s) { s = { name, open: 0, done: 0, verify }; out.sections.push(s); }
    return s;
  };
  const inVerify = () => headings.some((h) => isVerifyHeading(h.text));
  const walk = (node: Json) => {
    if (node.type === 'text') {
      if (inVerify()) out.fail += (node.text ?? '').split('❌').length - 1;
      return;
    }
    if (node.type === 'heading') {
      const level = Number(node.attrs?.level) || 1;
      const text = textOf(node).trim();
      while (headings.length && headings[headings.length - 1].level >= level) headings.pop();
      headings.push({ level, text });
      if (level <= 2) group = text;
    }
    if (node.type === 'noteLink') {
      const id = node.attrs?.noteId;
      if (typeof id === 'string' && id && !seen.has(id)) { seen.add(id); out.linkGroups.push({ id, group }); }
    }
    if (node.type === 'taskItem') {
      const checked = node.attrs?.checked === true || node.attrs?.checked === 'true';
      const verify = inVerify();
      const s = sectionOf(headings.length ? headings[headings.length - 1].text : '', verify);
      if (checked) { s.done++; out.done++; } else { s.open++; out.open++; if (verify) out.verify++; }
    }
    if (!out.firstLine && (node.type === 'paragraph' || node.type === 'heading')) {
      out.firstLine = textOf(node).trim().slice(0, 200);
    }
    for (const child of node.content ?? []) walk(child);
  };
  if (body) walk(body);
  return out;
};

export interface MapNoteInput {
  id: string;
  title: string;
  notebooks: string[];
  links: string[];
  updatedAt: number;
  // Archived, trashed or locked: never placed (only shown when it is the centre itself).
  hidden?: boolean;
  // Archived (the map counts them per notebook: "Rok 2 · 94 archived").
  archived?: boolean;
  // Start of the body as plain text (the note's meta; empty for locked notes): the map's card.
  excerpt?: string;
}

// thread = ring 1 (linked from or to the centre), satellite = ring 2 (linked from or to a
// thread), loose = the rest of the scope ("Further away" / "Not linked").
export type MapRole = 'centre' | 'thread' | 'satellite' | 'loose';

export interface MapNode {
  id: string;
  title: string;
  role: MapRole;
  // Index into NoteMapModel.groups (-1 = the centre).
  group: number;
  // Satellite: its thread. Thread: its satellites.
  parent: string | null;
  kids: string[];
  updatedAt: number;
  firstLine: string;
  sections: SectionCount[];
  open: number;
  done: number;
  verify: number;
  // Open tasks outside "Sprawdzenie".
  work: number;
  fail: number;
  ageDays: number;
  stale: boolean;
  // Links between notes on the map (either direction).
  out: string[];
  inn: string[];
}

// heading = one of the centre's h1 / h2 headings with links; notebook = threads the centre links
// outside a heading or that link to it, by notebook; further / unlinked = the loose notes,
// folded until opened (a whole vault stays readable).
export type MapGroupKind = 'heading' | 'notebook' | 'further' | 'unlinked';

export interface MapGroup {
  // Stable across rebuilds (folding state).
  key: string;
  name: string;
  kind: MapGroupKind;
  ids: string[];
  work: number;
  verify: number;
}

export interface NoteMapModel {
  centre: MapNode;
  groups: MapGroup[];
  nodes: Map<string, MapNode>;
}

export const FURTHER_GROUP = 'Further away';
export const UNLINKED_GROUP = 'Not linked';
export const NO_NOTEBOOK = 'No notebook';
export const isLooseGroup = (g: MapGroup) => g.kind === 'further' || g.kind === 'unlinked';

// The notes a scope holds: every note (null) or the notes in a notebook and its sub-notebooks.
export const inMapScope = (notebooks: string[], pool: ReadonlySet<string> | null) => !pool || notebooks.some((nb) => pool.has(nb));

// `summaryOf` is only asked for the notes that end up on the map. `scope`: a notebook (with its
// sub-notebooks, from `subtree`) or null for every note; the centre is always on the map.
// `notebookPath` gives a notebook's names from the top level (group names of notebook groups,
// relative to the scope).
export const buildNoteMap = (
  centreId: string,
  notes: MapNoteInput[],
  summaryOf: (id: string) => BodySummary | null,
  options: {
    now: number;
    scope?: string | null;
    subtree?: (notebookId: string) => ReadonlySet<string>;
    notebookPath?: (notebookId: string) => string[];
    staleDays?: number;
  },
): NoteMapModel | null => {
  const byId = new Map(notes.map((n) => [n.id, n]));
  const centreNote = byId.get(centreId);
  if (!centreNote) return null;
  const staleDays = options.staleDays ?? STALE_DAYS;
  const scope = options.scope ?? null;
  const pool = scope ? options.subtree?.(scope) ?? new Set([scope]) : null;
  const visible = (id: string) => {
    const n = byId.get(id);
    return !!n && (id === centreId || (!n.hidden && inMapScope(n.notebooks, pool)));
  };
  // Who links to whom, among the notes that may be on the map.
  const inbound = new Map<string, string[]>();
  for (const n of notes) {
    if (!visible(n.id)) continue;
    for (const id of new Set(n.links)) if (id !== n.id) inbound.set(id, [...(inbound.get(id) ?? []), n.id]);
  }
  const byTitle = (ids: string[]) => [...ids].sort((a, b) => byId.get(a)!.title.localeCompare(byId.get(b)!.title, undefined, { numeric: true }));
  const neighbours = (id: string) => [...byId.get(id)!.links, ...byTitle(inbound.get(id) ?? [])];

  const summaries = new Map<string, BodySummary>();
  const summary = (id: string) => {
    let s = summaries.get(id);
    if (!s) { s = summaryOf(id) ?? summarizeBody(null); summaries.set(id, s); }
    return s;
  };
  const nodes = new Map<string, MapNode>();
  const groups: MapGroup[] = [];
  const free = (id: string) => visible(id) && !nodes.has(id);
  const add = (note: MapNoteInput, role: MapRole, group: number, parent: string | null) => {
    const s = summary(note.id);
    const ageDays = Math.max(0, Math.floor((options.now - note.updatedAt) / DAY));
    const node: MapNode = {
      id: note.id, title: note.title, role, group, parent, kids: [], updatedAt: note.updatedAt,
      firstLine: s.firstLine, sections: s.sections, open: s.open, done: s.done, verify: s.verify,
      work: s.open - s.verify, fail: s.fail, ageDays, stale: ageDays > staleDays, out: [], inn: [],
    };
    nodes.set(note.id, node);
    if (group >= 0) groups[group].ids.push(note.id);
    return node;
  };
  const groupIndex = (kind: MapGroupKind, name: string) => {
    const key = `${kind}:${name}`;
    let i = groups.findIndex((g) => g.key === key);
    if (i < 0) { i = groups.length; groups.push({ key, name, kind, ids: [], work: 0, verify: 0 }); }
    return i;
  };
  const scopePath = scope ? options.notebookPath?.(scope) ?? [scope] : [];
  const notebookOf = (note: MapNoteInput) => {
    const nb = note.notebooks.find((id) => !pool || pool.has(id));
    if (!nb) return NO_NOTEBOOK;
    const path = options.notebookPath?.(nb) ?? [nb];
    if (!scope) return path.join(' / ');
    const inside = scopePath.every((name, i) => path[i] === name);
    const rest = inside ? path.slice(scopePath.length) : path;
    return rest.length ? rest.join(' / ') : scopePath[scopePath.length - 1] ?? nb;
  };

  const centre = add(centreNote, 'centre', -1, null);
  // Ring 1: the centre's links (under its headings, or by notebook outside a heading), then the
  // notes linking to it (by notebook).
  const decoded = summary(centreId).linkGroups;
  const outLinks = decoded.length ? decoded : centreNote.links.map((id) => ({ id, group: '' }));
  const ring: { id: string; kind: MapGroupKind; name: string }[] = [];
  const seen = new Set<string>();
  for (const { id, group } of [...outLinks, ...byTitle(inbound.get(centreId) ?? []).map((id) => ({ id, group: '' }))]) {
    if (seen.has(id) || !free(id)) continue;
    seen.add(id);
    ring.push(group ? { id, kind: 'heading', name: group } : { id, kind: 'notebook', name: notebookOf(byId.get(id)!) });
  }
  for (const r of ring) if (r.kind === 'heading') groupIndex('heading', r.name);
  for (const name of [...new Set(ring.filter((r) => r.kind === 'notebook').map((r) => r.name))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))) groupIndex('notebook', name);
  for (const r of ring) add(byId.get(r.id)!, 'thread', groupIndex(r.kind, r.name), null);
  // Ring 2: linked from or to a thread (the first thread wins).
  for (const [gi, g] of groups.entries()) {
    for (const threadId of [...g.ids]) {
      const thread = nodes.get(threadId)!;
      for (const id of neighbours(threadId)) {
        if (free(id)) thread.kids.push(add(byId.get(id)!, 'satellite', gi, threadId).id);
      }
    }
  }
  // The rest of the scope: linked to something (further away) or to nothing.
  const rest = byTitle(notes.filter((n) => free(n.id)).map((n) => n.id));
  const linked = (id: string) => byId.get(id)!.links.some((l) => l !== id && visible(l)) || (inbound.get(id) ?? []).length > 0;
  for (const kind of ['further', 'unlinked'] as const) {
    const ids = rest.filter((id) => linked(id) === (kind === 'further'));
    if (!ids.length) continue;
    const gi = groupIndex(kind, kind === 'further' ? FURTHER_GROUP : UNLINKED_GROUP);
    for (const id of ids) add(byId.get(id)!, 'loose', gi, null);
  }

  for (const node of nodes.values()) {
    for (const id of byId.get(node.id)!.links) {
      const target = nodes.get(id);
      if (!target || target === node || node.out.includes(id)) continue;
      node.out.push(id);
      target.inn.push(node.id);
    }
    if (node.group >= 0) { groups[node.group].work += node.work; groups[node.group].verify += node.verify; }
  }
  return { centre, groups, nodes };
};

// The default centre of a scope: the note with the most links (archived / locked notes left out).
export const defaultMapCentre = (notes: MapNoteInput[], pool: ReadonlySet<string> | null): string | null => {
  let best: MapNoteInput | null = null;
  for (const n of notes) if (!n.hidden && inMapScope(n.notebooks, pool) && (!best || n.links.length > best.links.length)) best = n;
  return best?.id ?? null;
};

// Left panel: notes with something open (most to verify + open first), then the rest.
export const attentionLists = <T>(items: T[], data: (item: T) => MapNode): { attention: T[]; quiet: T[] } => {
  const attention = items.filter((x) => data(x).open > 0 || data(x).fail > 0).sort((x, y) => {
    const a = data(x), b = data(y);
    return (b.verify + b.open) - (a.verify + a.open) || b.fail - a.fail || a.title.localeCompare(b.title);
  });
  const inAttention = new Set(attention);
  return { attention, quiet: items.filter((x) => !inAttention.has(x)) };
};

// Status counts shown on a card (and in the panel), in this order.
export interface MapBadge { text: string; kind: 'work' | 'verify' | 'fail' | 'stale' }
export const badgesOf = (n: MapNode, status: boolean): MapBadge[] => {
  if (!status) return [];
  const b: MapBadge[] = [];
  if (n.work > 0) b.push({ text: String(n.work), kind: 'work' });
  if (n.verify > 0) b.push({ text: String(n.verify), kind: 'verify' });
  if (n.fail > 0) b.push({ text: String(n.fail), kind: 'fail' });
  if (n.stale) b.push({ text: `${n.ageDays} d`, kind: 'stale' });
  return b;
};
