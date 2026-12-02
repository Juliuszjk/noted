import { describe, it, expect } from 'vitest';
import { diffTasks, formatChanges, matchThread, readBody, threadLine } from './digest';

const t = (text: string, checked = false) => ({ text, checked });

describe('diffTasks', () => {
  it('finds ticked, unticked, added and removed tasks by text', () => {
    const d = diffTasks([t('a'), t('b', true), t('c'), t('gone')], [t('a', true), t('b'), t('c'), t('new')]);
    expect(d).toEqual({ ticked: ['a'], unticked: ['b'], added: ['new'], removed: 1 });
  });

  it('counts the same text twice as two tasks', () => {
    expect(diffTasks([t('x'), t('x')], [t('x', true), t('x')])).toEqual({ ticked: ['x'], unticked: [], added: [], removed: 0 });
    expect(diffTasks([t('x')], [t('x'), t('x', true)])).toEqual({ ticked: [], unticked: [], added: ['x'], removed: 0 });
  });
});

describe('formatChanges', () => {
  const at = new Date(2026, 11, 1, 9, 5).getTime();

  it('lists the changes per note and nothing when nothing changed', () => {
    const before = { at, notes: { n1: { title: 'TODO linux', tasks: [t('a'), t('b')] } } };
    expect(formatChanges(before, { n1: { title: 'TODO linux', tasks: [t('a'), t('b')] } })).toEqual([]);
    expect(formatChanges(before, { n1: { title: 'TODO linux', tasks: [t('a', true)] } })).toEqual([
      'Noted changes since 2026-12-01 09:05:', 'TODO linux:', '  ticked: "a"', '  removed: 1',
    ]);
  });

  it('cuts long texts and caps the number of lines', () => {
    const many = Array.from({ length: 15 }, (_, i) => t(`task ${i} ${'x'.repeat(80)}`));
    const out = formatChanges({ at, notes: {} }, { n1: { title: 'Big', tasks: many } });
    expect(out).toHaveLength(2 + 12 + 1);
    expect(out[2].length).toBeLessThan(85);
    expect(out[out.length - 1]).toBe('+3 more');
  });
});

describe('readBody and the current thread', () => {
  const body = {
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'Katalogi: ~/Documents/Projects/Daily/noted, /etc/foo' }] },
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Plan' }] },
      { type: 'taskList', content: [
        { type: 'taskItem', attrs: { checked: false }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'build' }] }] },
        { type: 'taskItem', attrs: { checked: true }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'done' }] }] },
      ] },
      { type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text: 'Sprawdzenie' }] },
      { type: 'taskList', content: [
        { type: 'taskItem', attrs: { checked: false }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'try it' }] }] },
      ] },
    ],
  };

  it('reads tasks with their headings and the text lines', () => {
    const { tasks, lines } = readBody(body);
    expect(tasks).toEqual([
      { text: 'build', checked: false, headings: ['Plan'] },
      { text: 'done', checked: true, headings: ['Plan'] },
      { text: 'try it', checked: false, headings: ['Plan', 'Sprawdzenie'] },
    ]);
    expect(lines[0]).toMatch(/^Katalogi:/);
    expect(threadLine('Noted', 'id1', tasks)).toBe('Current thread: Noted (id id1): 1 open tasks, 1 to check');
  });

  it('matches the longest path that is a prefix of cwd', () => {
    const a = { id: 'a', lines: ['Path: ~/Documents/Projects'] };
    const b = { id: 'b', lines: ['Katalogi: `~/Documents/Projects/Daily/noted/`'] };
    const c = { id: 'c', lines: ['Some text ~/Documents/Projects/Daily/noted/apps'] };
    expect(matchThread([a, b, c], '/home/u/Documents/Projects/Daily/noted/apps/mcp', '/home/u')?.id).toBe('b');
    expect(matchThread([a, b], '/home/u/Documents/Projects/Other', '/home/u')?.id).toBe('a');
    expect(matchThread([a, b], '/home/u/Documents/ProjectsX', '/home/u')).toBeNull();
  });
});
