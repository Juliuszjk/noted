import { describe, it, expect } from 'vitest';
import { mapFocusSet, mapLinkPairs, mapLinkPath, mapMatches, mapNoteCard, mapPalette, mapTreePath, repeatedLabels, rowParentLabel, zoomAt } from './map-draw';
import type { MapBox } from './map-layout';
import { makeMapVault } from './map-tree';
import type { MapTreeNode } from './map-tree';
import type { MapNode } from './note-map';

const node = (key: string, extra: Partial<MapTreeNode> = {}): MapTreeNode =>
  ({ key, kind: 'note', id: key, label: key, level: 1, kids: [], count: 0, tint: 0, ...extra });
const box = (key: string, extra: Partial<MapBox>): MapBox => ({
  key, node: node(key), x: 0, y: 0, side: 1, mode: 'leaf', r: 3, w: 100, h: 30, folded: 0, from: null, link: 'fan', cluster: 0, ...extra,
});

describe('map drawing helpers', () => {
  it('zooms around a screen point: the map point under it stays put', () => {
    const c = { x: 40, y: -20, k: 0.5 };
    const next = zoomAt(c, 2, 200, 100);
    // Map point under (200, 100) before and after.
    expect((200 - c.x) / c.k).toBeCloseTo((200 - next.x) / next.k);
    expect((100 - c.y) / c.k).toBeCloseTo((100 - next.y) / next.k);
    expect(next.k).toBe(2);
  });

  it('draws the fan-out curve from the parent edge to the child, and the hub card line up', () => {
    const root = box('r', { side: 0, mode: 'root', w: 120, h: 46 });
    const right = box('a', { x: 100, y: 50, side: 1, from: 'r' });
    expect(mapTreePath(root, right)).toBe('M60 0C79 0 79 50 98 50');
    const left = box('b', { x: -100, y: -50, side: -1, from: 'r' });
    expect(mapTreePath(root, left)).toBe('M-60 0C-79 0 -79 -50 -98 -50');
    const top = box('t', { y: -60, side: 0, h: 30, link: 'top', from: 'r' });
    expect(mapTreePath(root, top)).toBe('M0 -23V-45');
  });

  it('leaves a note from its label end toward its label side, else from its dot', () => {
    const a = box('a', { x: 0, y: 0, side: 1, w: 100 });
    const z = box('z', { x: 300, y: 40, side: 1, w: 80 });
    const p = mapLinkPath(a, z);
    // a -> right: from the label end (x + w + 4); into z from the left, beside its dot (centre 303, r 3).
    expect(p.line.startsWith('M104 0C')).toBe(true);
    expect(p.line.endsWith(' 298 40')).toBe(true);
    expect(p.head).toBe('M298 40L292 36.5L292 43.5Z');
  });

  it('lights the node, its parent, its children and its linked notes', () => {
    const parent = node('p');
    const kid = node('k');
    const n = node('n', { parent, kids: [kid] });
    const set = mapFocusSet(n, ['x', 'y'], (id) => (id === 'x' ? ['x', 'x~2'] : undefined));
    expect([...set].sort()).toEqual(['k', 'n', 'p', 'x', 'x~2']);
  });

  it('gives the card the first notebook path and the excerpt, or the first line', () => {
    const vault = makeMapVault({
      notebooks: [{ id: 'a', name: 'A', parent: null }, { id: 'b', name: 'B', parent: 'a' }],
      notes: [
        { id: 'n1', title: 'One', notebooks: ['gone', 'b'], links: [], updatedAt: 0, excerpt: 'Hello there' },
        { id: 'n2', title: 'Two', notebooks: [], links: [], updatedAt: 0 },
      ],
      summaryOf: () => null,
      now: 0,
    });
    const d = (id: string, firstLine: string) => ({ id, title: vault.title(id), firstLine } as MapNode);
    expect(mapNoteCard(vault, d('n1', 'x'))).toEqual({ notebook: 'A / B', excerpt: 'Hello there' });
    expect(mapNoteCard(vault, d('n2', 'Two'))).toEqual({ notebook: 'No notebook', excerpt: '' });
    expect(mapNoteCard(vault, d('n2', 'Body'))).toEqual({ notebook: 'No notebook', excerpt: 'Body' });
  });

  it('pairs every link the tree does not draw once, both ways marked', () => {
    const data: Record<string, Partial<MapNode>> = { a: { out: ['b', 'c', 'a'] }, b: { out: ['a'] }, c: { out: [] } };
    const nd = (id: string) => (data[id] ? { id, ...data[id] } as MapNode : undefined);
    const boxes = new Map([['a', ['n:a']], ['b', ['n:b', 'n:b~2']], ['c', ['n:c']]]);
    // a -> c is a tree line.
    const pairs = mapLinkPairs(boxes, nd, (x, y) => [x, y].sort().join() === 'n:a,n:c');
    expect(pairs).toEqual([
      { from: 'n:a', to: 'n:b', both: true },
      { from: 'n:a', to: 'n:b~2', both: true },
    ]);
  });

  it('finds nodes by label, first line and section names, and marks repeated titles', () => {
    const group = node('g', { kind: 'group', label: 'Server' });
    const a = node('a', { label: 'Lab1', parent: group });
    group.parent = node('root', { label: 'Subject' });
    const b = node('b', { label: 'Łódź notes' });
    const c = node('c', { label: 'Lab1', parent: node('p', { label: 'Other' }) });
    const nd = (id: string | null) => (id === 'a' ? { firstLine: 'Install Docker', sections: [{ name: 'Sprawdzenie', open: 1, done: 0, verify: true }] } as MapNode
      : id ? { firstLine: '', sections: [] } as unknown as MapNode : undefined);
    const keys = (q: string) => mapMatches([a, b, c, group], q, nd).map((n) => n.key);
    expect(keys('docker')).toEqual(['a']);
    expect(keys('sprawdz')).toEqual(['a']);
    expect(keys('lodz')).toEqual(['b']);
    expect(keys('server')).toEqual(['g']);
    expect(keys('')).toEqual([]);
    expect([...repeatedLabels([a, b, c])]).toEqual(['Lab1']);
    expect(rowParentLabel(a)).toBe('Subject');
    expect(rowParentLabel(c)).toBe('Other');
  });

  it('mixes tints with the background as hex', () => {
    const p = mapPalette('#ff0000', '#000000');
    expect(p.mix('#ffffff', 50)).toBe('#808080');
    expect(p.tint(0)).toMatch(/^#[0-9a-f]{6}$/);
    expect(p.tint(-1)).toBe(p.tint(7));
  });
});
