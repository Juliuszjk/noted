import { describe, it, expect } from 'vitest';
import { summarizeBody, buildNoteMap, attentionLists, defaultMapCentre, FURTHER_GROUP, UNLINKED_GROUP } from './note-map';
import type { BodySummary, MapNoteInput, NoteMapModel } from './note-map';

const DAY = 864e5;
const NOW = 1_800_000_000_000;
const t = (text: string) => ({ type: 'text', text });
const p = (...content: object[]) => ({ type: 'paragraph', content });
const h = (level: number, text: string) => ({ type: 'heading', attrs: { level }, content: [t(text)] });
const link = (noteId: string) => ({ type: 'noteLink', attrs: { noteId } });
const task = (text: string, checked = false, nested?: object) => ({
  type: 'taskItem', attrs: { checked }, content: [p(t(text)), ...(nested ? [nested] : [])],
});
const tasks = (...items: object[]) => ({ type: 'taskList', content: items });
const doc = (...content: object[]) => ({ type: 'doc', content });

describe('summarizeBody', () => {
  it('counts tasks per section, to verify only inside "Sprawdzenie"', () => {
    const s = summarizeBody(doc(
      p(t('First line')),
      h(2, 'Do zrobienia'), tasks(task('a'), task('b', true), task('c', false, tasks(task('c1')))),
      h(2, '✅ Sprawdzenie:'), tasks(task('v1'), task('v2', true)),
      h(3, 'Deeper'), tasks(task('v3 ❌ ❌')),
      h(2, 'Notes'), p(t('format: ❌ means failed')),
    ));
    expect(s.firstLine).toBe('First line');
    expect([s.open, s.done, s.verify, s.fail]).toEqual([5, 2, 2, 2]);
    expect(s.sections).toEqual([
      { name: 'Do zrobienia', open: 3, done: 1, verify: false },
      { name: '✅ Sprawdzenie:', open: 1, done: 1, verify: true },
      { name: 'Deeper', open: 1, done: 0, verify: true },
    ]);
  });

  it('groups each link once under the nearest h1 / h2 above it', () => {
    const s = summarizeBody(doc(
      p(link('x')),
      h(1, 'Top'), p(link('a')),
      h(2, 'Pasek'), h(3, 'Small'), p(link('b'), link('a')),
      h(1, 'Next'), p(link('c'), link('b')),
    ));
    expect(s.linkGroups).toEqual([
      { id: 'x', group: '' }, { id: 'a', group: 'Top' }, { id: 'b', group: 'Pasek' }, { id: 'c', group: 'Next' },
    ]);
  });
});

const note = (id: string, links: string[] = [], extra: Partial<MapNoteInput> = {}): MapNoteInput =>
  ({ id, title: id.toUpperCase(), notebooks: ['nb'], links, updatedAt: NOW, ...extra });
const groupsOf = (m: NoteMapModel) => m.groups.map((g) => [g.kind, g.name, g.ids]);
const PATHS: Record<string, string[]> = { nb: ['Top', 'Nb'], child: ['Top', 'Nb', 'Child'], other: ['Other'], top: ['Top'] };
const SUBTREES: Record<string, string[]> = { top: ['top', 'nb', 'child'], nb: ['nb', 'child'] };
const tree = { subtree: (id: string) => new Set(SUBTREES[id] ?? [id]), notebookPath: (id: string) => PATHS[id] ?? [id] };

describe('buildNoteMap', () => {
  const bodies: Record<string, object> = {
    hub: doc(h(2, 'Bar'), p(link('a'), link('b')), h(2, 'Server'), p(link('c'), link('a')), p(link('arch'))),
    a: doc(h(2, 'Do zrobienia'), tasks(task('1'), task('2')), h(2, 'Sprawdzenie'), tasks(task('3'), task('4 ❌'))),
  };
  const asked: string[] = [];
  const summaryOf = (id: string): BodySummary | null => { asked.push(id); return bodies[id] ? summarizeBody(bodies[id]) : null; };
  const notes = [
    note('hub', ['a', 'b', 'c', 'arch']),
    note('a', ['sat', 'b', 'hub']),
    note('b', ['sat']),
    note('c', [], { updatedAt: NOW - 40 * DAY }),
    note('sat', ['far'], { notebooks: ['other'] }),
    note('far', [], { notebooks: ['other'] }),
    note('arch', [], { hidden: true }),
    note('fan', ['hub'], { notebooks: ['child'] }),
    note('loose', [], { notebooks: ['child'] }),
    note('elsewhere', [], { notebooks: ['other'] }),
  ];
  const model = buildNoteMap('hub', notes, summaryOf, { now: NOW, ...tree })!;

  it('places each note once: threads under headings, backlinks by notebook, satellites, loose notes', () => {
    expect(groupsOf(model)).toEqual([
      ['heading', 'Bar', ['a', 'b', 'sat']],
      ['heading', 'Server', ['c']],
      ['notebook', 'Top / Nb / Child', ['fan']],
      ['further', FURTHER_GROUP, ['far']],
      ['unlinked', UNLINKED_GROUP, ['elsewhere', 'loose']],
    ]);
    expect(model.nodes.get('sat')).toMatchObject({ role: 'satellite', parent: 'a' });
    expect(model.nodes.get('fan')).toMatchObject({ role: 'thread' });
    expect(model.nodes.get('a')!.kids).toEqual(['sat']);
    expect(model.nodes.get('far')).toMatchObject({ role: 'loose' });
    expect(model.nodes.has('arch')).toBe(false);
    expect(new Set(asked)).toEqual(new Set(['a', 'b', 'c', 'hub', 'sat', 'far', 'fan', 'loose', 'elsewhere']));
  });

  it('computes status and links between map notes', () => {
    expect(model.nodes.get('a')).toMatchObject({ open: 4, verify: 2, work: 2, fail: 1, stale: false });
    expect(model.nodes.get('c')).toMatchObject({ stale: true, ageDays: 40 });
    expect(model.groups[0]).toMatchObject({ work: 2, verify: 2 });
    expect(model.nodes.get('a')!.out).toEqual(['sat', 'b', 'hub']);
    expect(model.nodes.get('b')!.inn).toEqual(['hub', 'a']);
    const { attention, quiet } = attentionLists([...model.nodes.values()], (n) => n);
    expect(attention.map((n) => n.id)).toEqual(['a']);
    expect(quiet.length).toBe(8);
  });

  it('takes task counts from the meta and reads a body only when its text is needed', () => {
    const withCounts = notes.map((n) => ({ ...n, tasks: bodies[n.id] ? summarizeBody(bodies[n.id]) : { open: 0, done: 0, verify: 0, fail: 0 } }));
    const read: string[] = [];
    const m = buildNoteMap('hub', withCounts, (id) => { read.push(id); return summaryOf(id); }, { now: NOW, ...tree })!;
    // Only the centre (its links' headings).
    expect(read).toEqual(['hub']);
    expect(m.nodes.get('a')).toMatchObject({ open: 4, verify: 2, work: 2, fail: 1 });
    expect(groupsOf(m)).toEqual(groupsOf(model));
    expect(m.nodes.get('a')!.sections.map((x) => x.name)).toEqual(['Do zrobienia', 'Sprawdzenie']);
    expect(read).toEqual(['hub', 'a']);
    // The meta's counts are used as they are.
    const stale = withCounts.map((n) => (n.id === 'b' ? { ...n, tasks: { open: 5, done: 0, verify: 0, fail: 0 } } : n));
    expect(buildNoteMap('hub', stale, summaryOf, { now: NOW, ...tree })!.nodes.get('b')).toMatchObject({ open: 5, work: 5 });
  });

  it('marks notes stale after the chosen number of days', () => {
    expect(buildNoteMap('hub', notes, summaryOf, { now: NOW, staleDays: 60, ...tree })!.nodes.get('c')).toMatchObject({ stale: false, ageDays: 40 });
    expect(buildNoteMap('hub', notes, summaryOf, { now: NOW, staleDays: 14, ...tree })!.nodes.get('c')).toMatchObject({ stale: true });
  });

  it('centres any note: its links and backlinks by notebook when it has no headed links', () => {
    // b's body cannot be read: its meta links count, outside any heading.
    const m = buildNoteMap('b', notes, () => null, { now: NOW, ...tree })!;
    expect(groupsOf(m)).toEqual([
      ['notebook', 'Other', ['sat', 'far']],
      ['notebook', 'Top / Nb', ['a', 'hub', 'c', 'fan']],
      ['unlinked', UNLINKED_GROUP, ['elsewhere', 'loose']],
    ]);
    // Ring 2: sat's link (far), the hub's links (c) and backlinks (fan).
    expect(m.nodes.get('far')).toMatchObject({ role: 'satellite', parent: 'sat' });
    expect(m.nodes.get('c')).toMatchObject({ role: 'satellite', parent: 'hub' });
    expect(m.nodes.get('fan')).toMatchObject({ role: 'satellite', parent: 'hub' });
    expect(buildNoteMap('missing', notes, () => null, { now: NOW })).toBeNull();
  });

  it('keeps to the scope (with sub-notebooks), names notebook groups relative to it, always shows the centre', () => {
    const m = buildNoteMap('b', notes, () => null, { now: NOW, scope: 'nb', ...tree })!;
    expect(groupsOf(m)).toEqual([
      ['notebook', 'Nb', ['a', 'hub', 'c', 'fan']],
      ['unlinked', UNLINKED_GROUP, ['loose']],
    ]);
    expect(m.nodes.get('fan')).toMatchObject({ role: 'satellite', parent: 'hub' });
    expect(['sat', 'far', 'elsewhere'].some((id) => m.nodes.has(id))).toBe(false);
    // A centre outside the scope is still the centre.
    const outside = buildNoteMap('sat', notes, () => null, { now: NOW, scope: 'nb', ...tree })!;
    expect(outside.centre.id).toBe('sat');
    // Ring 1 = the notes linking to it inside the scope; c and fan are only reachable through a
    // satellite: further away.
    expect(groupsOf(outside)).toEqual([
      ['notebook', 'Nb', ['a', 'b', 'hub']],
      ['further', FURTHER_GROUP, ['c', 'fan']],
      ['unlinked', UNLINKED_GROUP, ['loose']],
    ]);
    expect(outside.nodes.get('hub')).toMatchObject({ role: 'satellite', parent: 'a' });
    expect(buildNoteMap('a', notes, () => null, { now: NOW, scope: 'top', ...tree })!.groups.find((g) => g.kind === 'notebook')!.name).toBe('Nb');
  });

  it('picks the note with the most links as the default centre of a scope', () => {
    expect(defaultMapCentre(notes, null)).toBe('hub');
    expect(defaultMapCentre(notes, new Set(['other']))).toBe('sat');
  });
});
