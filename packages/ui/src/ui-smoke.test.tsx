// @vitest-environment happy-dom
import { it, expect, vi } from 'vitest';
import { createElement as h, act } from 'react';
import { createRoot } from 'react-dom/client';
import { Editor } from '@tiptap/core';
import * as Y from 'yjs';
import { createSchemaExtensions } from '@noted/editor';
import { NoteList, TabBar, StatusBar, TopToolbar, NavPanel, NoteProperties } from '../index';

// The settings dialog asks the server for the vault and account stats on mount; the tests have no
// server, so these calls fail here (as with no server) instead of reaching the configured address.
vi.mock('@noted/sync', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@noted/sync')>()),
  fetchVault: async () => null,
  fetchAccountStats: async () => { throw new Error('no server in tests'); },
}));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

it('renders the new desktop UI without errors', async () => {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const root = createRoot(el);
  const editor = new Editor({ extensions: createSchemaExtensions({ ydoc: new Y.Doc(), placeholder: '' }) });
  const now = Date.now();
  await act(async () => {
    root.render(h('div', null,
      h(NoteList, { items: [
        { id: 'a', title: 'Pinned one', excerpt: '', pinned: true, updatedAt: now - 1000 },
        { id: 'b', title: 'Recent one', excerpt: 'text', pinned: false, updatedAt: now - 3 * 86400000 },
        { id: 'c', title: 'Old one', excerpt: '', pinned: false, updatedAt: now - 90 * 86400000 },
      ], activeId: 'b', title: 'Notes', sort: 'edited', onSort: () => {}, onOpen: () => {}, onAction: () => {},
        view: { kind: 'notes' }, grouping: 'notebook', onGrouping: () => {}, linksOf: () => [], folds: [], onFolds: () => {} }),
      h(NavPanel, { view: { kind: 'notes' }, onView: () => {}, counts: { notes: 3, favorites: 1, trash: 0, archive: 0 }, notebooks: [{ id: 'n', name: 'Studia', count: 2 }], tags: [], onCreate: () => {}, onRename: () => {}, onDelete: () => {} }),
      h(NoteProperties, {
        flags: { pinned: true, favorite: false, readOnly: false, archived: false, spellcheck: true }, onFlag: () => {}, font: 'sans', onFont: () => {},
        created: now, edited: now, notebooks: [{ id: 'n', name: 'Studia' }], tags: [{ id: 't', name: 'analiza' }], onPick: () => {},
        onRemoveNotebook: () => {}, onRemoveTag: () => {}, links: [], backlinks: [{ id: 'c', title: 'Old one' }], onOpenNote: () => {},
        attachments: [{ kind: 'file', blob: 'x:k', name: 'book.pdf', size: 2048 }], onOpenAttachment: () => {}, onSaveAttachment: () => {}, onShowAttachment: () => {},
        history: [{ id: 'h', startedAt: now - 60000, endedAt: now }], onOpenHistory: () => {}, toolbar: 'top', onToolbar: () => {}, onTrash: () => {}, onClose: () => {},
      }),
      h(TabBar, { tabs: [{ id: 'b', title: 'Recent one' }], activeId: 'b', canGoBack: false, canGoForward: false, onNewNote: () => {}, onBack: () => {}, onForward: () => {}, onSelect: () => {}, onClose: () => {} }),
      h(TopToolbar, { editor, noteFont: 'sans', onNoteFont: () => {} }),
      h(StatusBar, { online: true, syncing: false, synced: true, onSync: () => {}, fullWidth: false, onToggleWidth: () => {}, focusMode: false, onToggleFocus: () => {}, zoom: 1, onZoom: () => {}, stats: { words: 34, characters: 231, paragraphs: 8, spaces: 26 }, created: now }),
    ));
  });
  const text = el.textContent ?? '';
  console.log(text.slice(0, 300));
  expect(text).toContain('Pinned');
  expect(text).toContain('Recent one');
  expect(text).toContain('No notebook');
  expect(text).toContain('34 words');
  expect(text).toContain('Paragraph');
  expect(text).toContain('100%');
  expect(text).toContain('Favorites');
  expect(text).toContain('Linked from (1)');
  expect(text).toContain('analiza');
  expect(text).toContain('book.pdf');
  expect(text).toContain('Note history (1)');
  expect(text).toContain('Sans');
  // Bold through the toolbar.
  editor.commands.setContent('<p>hello</p>');
  editor.commands.selectAll();
  const bold = el.querySelector('button[title="Bold (Ctrl+B)"]')!;
  await act(async () => { bold.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); });
  expect(editor.getHTML()).toContain('<strong>hello</strong>');
  await act(async () => root.unmount());
  editor.destroy();
});

it('shows a history version next to the current note with the changes marked', async () => {
  const { HistoryPreview } = await import('../index');
  const { setTitle } = await import('@noted/sync');
  // Old version: "one two three"; the current note changes "two" to "2".
  const make = (text: string) => {
    const ydoc = new Y.Doc();
    setTitle(ydoc, 'Plan');
    const ed = new Editor({ extensions: createSchemaExtensions({ ydoc, placeholder: '' }) });
    return new Promise<Y.Doc>((resolve) => setTimeout(() => { ed.commands.setContent(`<p>${text}</p>`); ed.destroy(); resolve(ydoc); }, 20));
  };
  const old = await make('one two three');
  const current = await make('one 2 three');
  const el = document.createElement('div');
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => {
    root.render(h(HistoryPreview, {
      state: Y.encodeStateAsUpdate(old), current, startedAt: 1, endedAt: 2, edited: 3, titles: {},
      onRestore: () => {}, onSaveCopy: () => {}, onClose: () => {},
    }));
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 120)); });
  const diff = el.querySelector('.ProseMirror.history-diff')!;
  console.log('diff:', diff?.innerHTML);
  expect(diff.querySelector('del')?.textContent).toBe('two');
  expect(diff.querySelector('ins')?.textContent).toBe('2');
  expect(el.textContent).toContain('Restore this version');
  await act(async () => root.unmount());
});

it('renders every settings section', async () => {
  const { SettingsDialog } = await import('../index');
  const div = document.createElement('div');
  document.body.appendChild(div);
  const root = createRoot(div);
  const host = {
    masterKey: new Uint8Array(32), deriveKey: async () => new Uint8Array(32), onLogout: () => {}, onEpochChanged: () => {},
    saveFile: async () => true, openTextFile: async () => null, serverUrl: 'http://127.0.0.1:1', online: true, onSyncNow: () => {},
    themeMode: 'auto' as const, onThemeMode: () => {}, zoom: 1, onZoom: () => {},
    createBackup: async () => ({ name: 'b', text: '' }), restoreBackup: async () => ({ added: 0, merged: 0, blobs: 0 }),
    autoBackup: { interval: 'off' as const, attachments: false, last: null, folder: '~/Documents/Noted backups' },
    onAutoBackup: () => {}, onOpenBackupFolder: () => {}, exportAll: async () => ({ name: 'x.zip', zip: new Uint8Array(), count: 0 }),
    syncing: false, lastSyncAt: null, compareBackup: async () => [], restoreBackupNote: async () => {}, listBackups: async () => [], noteTitles: {},
    toolbarPlatform: 'desktop' as const, toolbarConfig: null, onToolbarConfig: () => {},
    pickImportFiles: async () => null, runImport: async () => ({ notes: 0, errors: [] }), onFileDrop: () => () => {},
    vault: { exists: false, open: false, onCreate: () => {}, onLock: () => {}, onChangePassword: async () => null },
  };
  await act(async () => { root.render(h(SettingsDialog, { host, onClose: () => {} })); });
  const texts: string[] = [];
  for (const label of ['Account', 'Sync', 'Appearance', 'Backup & export', 'Toolbar', 'Importer', 'Vault']) {
    const button = [...div.querySelectorAll('nav button')].find((b) => b.textContent?.trim() === label) as HTMLButtonElement;
    await act(async () => { button.click(); });
    texts.push(div.querySelector('main')!.textContent ?? '');
  }
  expect(texts[0]).toContain('Save data recovery key');
  expect(texts[0]).toContain('Log out from all other devices');
  expect(texts[2]).toContain('Zoom factor');
  expect(texts[3]).toContain('Export all notes');
  expect(texts[4]).toContain('opens this row (group 1)');
  expect(texts[4]).toContain('Not in the toolbar');
  expect(texts[5]).toContain('Drag & drop files here');
  expect(texts[6]).toContain('Lock (vault)');
  act(() => root.unmount());
});

it('renders the backup comparison', async () => {
  const { BackupCompare } = await import('./BackupCompare');
  const Yjs = await import('yjs');
  const state = (text: string) => {
    const d = new Yjs.Doc();
    const p = new Yjs.XmlElement('paragraph');
    p.insert(0, [new Yjs.XmlText(text)]);
    d.getXmlFragment('default').push([p]);
    d.getText('title').insert(0, 'Plan');
    return Yjs.encodeStateAsUpdate(d);
  };
  const div = document.createElement('div');
  document.body.appendChild(div);
  const root = createRoot(div);
  const diffs = [{ id: 'n1', status: 'changed' as const, title: 'Plan', backup: state('old text'), current: state('new text'), backupTitle: 'Plan', currentTitle: 'Plan', updatedAt: Date.now() }];
  await act(async () => {
    root.render(h(BackupCompare, { name: 'b.nbackup', createdAt: Date.now() - 86400000, load: async () => diffs, titles: {}, onRestoreNote: async () => {}, onRestoreAll: async () => '', onClose: () => {} }));
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 80)); });
  expect(div.textContent).toContain('1 note differs from now');
  expect(div.textContent).toContain('Changed since');
  expect(div.textContent).toContain('Merge both');
  act(() => root.unmount());
});

it('applies a history restore once, never in an editor opened later', async () => {
  const { NoteEditor } = await import('../index');
  const { noteBodyJson } = await import('@noted/sync');
  const make = (text: string) => {
    const d = new Y.Doc();
    const p = new Y.XmlElement('paragraph');
    p.insert(0, [new Y.XmlText(text)]);
    d.getXmlFragment('default').push([p]);
    return d;
  };
  const other = make('other note');
  const restore = { id: 1, content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'restored' }] }] }, title: 'R' };
  const div = document.createElement('div');
  document.body.appendChild(div);
  const root = createRoot(div);
  await act(async () => { root.render(h(NoteEditor as any, { key: 'x', noteId: 'x', ydoc: other, onUpdate: () => {}, restore })); });
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
  expect(JSON.stringify(noteBodyJson(other))).toContain('other note');
  await act(async () => { root.render(h(NoteEditor as any, { key: 'x', noteId: 'x', ydoc: other, onUpdate: () => {}, restore: { ...restore, id: 2 } })); });
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
  expect(JSON.stringify(noteBodyJson(other))).toContain('restored');
  act(() => root.unmount());
});

it('opens a note link on the press ProseMirror takes as a click, once', async () => {
  const { NoteEditor } = await import('../index');
  const { setNoteBodyJson } = await import('@noted/sync');
  const doc = new Y.Doc();
  setNoteBodyJson(doc, { type: 'doc', content: [{ type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'noteLink', attrs: { noteId: 'lab1' } }] }] }] }] });
  const opened: string[] = [];
  let editor: Editor | null = null;
  const div = document.createElement('div');
  document.body.appendChild(div);
  const root = createRoot(div);
  const notes = [{ id: 'lab1', title: 'Lab1', links: [] }];
  await act(async () => {
    root.render(h(NoteEditor as any, { noteId: 'x', ydoc: doc, onUpdate: () => {}, notes, onOpenNote: (id: string) => opened.push(id), onEditor: (e: Editor | null) => { editor = e; } }));
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
  const view = editor!.view;
  let at = -1;
  view.state.doc.descendants((node, pos) => { if (node.type.name === 'noteLink') at = pos; });
  const link = view.state.doc.nodeAt(at)!;
  const dom = view.dom.querySelector('[data-note-link]') as HTMLElement;
  // WebKitGTK sends no DOM click when the link's DOM changed while the button was down:
  // ProseMirror's mouseup (handleClickOn) alone opens the note.
  const handled = view.someProp('handleClickOn', (f) => f(view, at, link, at, new MouseEvent('mouseup', { button: 0 }), true));
  expect(handled).toBe(true);
  expect(opened).toEqual(['lab1']);
  // The DOM click that follows the same press does not open it again.
  dom.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
  expect(opened).toEqual(['lab1']);
  // A click ProseMirror did not take as one (the mouse moved a little) still opens it.
  dom.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
  dom.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
  expect(opened).toEqual(['lab1', 'lab1']);
  // Other buttons do not open it.
  expect(view.someProp('handleClickOn', (f) => f(view, at, link, at, new MouseEvent('mouseup', { button: 2 }), true))).toBeFalsy();
  act(() => root.unmount());
});

it('renders the Map view: overview, status, attention list, links on hover, select / open / focus', async () => {
  const { NoteMap, summarizeBody } = await import('../index');
  const now = Date.now();
  const t = (text: string) => ({ type: 'text', text });
  const bodies: Record<string, object> = {
    a: { type: 'doc', content: [
      { type: 'heading', attrs: { level: 2 }, content: [t('Sprawdzenie')] },
      { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: false }, content: [{ type: 'paragraph', content: [t('check ❌')] }] }] },
    ] },
  };
  const input = {
    notebooks: [{ id: 'nb', name: 'Work', parent: null }, { id: 'old', name: 'Old', parent: 'nb' }],
    notes: [
      { id: 'hub', title: 'Hub', notebooks: ['nb'], links: ['a', 'b'], updatedAt: now },
      { id: 'a', title: 'Thread A', notebooks: ['nb'], links: ['b'], updatedAt: now },
      { id: 'b', title: 'Thread B', notebooks: ['nb'], links: [], updatedAt: now - 40 * 864e5 },
      { id: 'c', title: 'Loose C', notebooks: ['nb'], links: [], updatedAt: now },
      { id: 'x', title: 'Archived X', notebooks: ['old'], links: [], updatedAt: now, hidden: true, archived: true },
    ],
    summaryOf: (id: string) => (bodies[id] ? summarizeBody(bodies[id]) : null),
    now,
  };
  const el = document.createElement('div');
  el.style.width = '1200px';
  el.style.height = '800px';
  document.body.appendChild(el);
  const root = createRoot(el);
  const opened: [string, boolean][] = [];
  const views: unknown[] = [];
  const shown: string[] = [];
  const linksAsked: boolean[] = [];
  let allLinks = false;
  let staleDays = 30;
  const staleAsked: number[] = [];
  const render = (view: unknown) => root.render(h(NoteMap, {
    input, view, onView: (v: unknown) => views.push(v), onOpen: (id: string, newTab: boolean) => opened.push([id, newTab]), onOpenNotebook: (id: string) => shown.push(id),
    allLinks, onAllLinks: (on: boolean) => linksAsked.push(on), staleDays, onStaleDays: (d: number) => staleAsked.push(d),
  }));
  const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
  await act(async () => { render({ kind: 'overview' }); });
  const text = el.textContent ?? '';
  expect(text).toContain('Map · All notes');
  expect(text).toContain('Needs attention');
  // The notebook chip, its notes as a link tree, the archived sub-notebook as a chip.
  expect(el.querySelector('[data-k="b:nb"]')?.textContent).toContain('Work');
  expect(el.querySelector('[data-k="a:old"]')?.textContent).toContain('1 archived');
  expect(el.querySelector('[data-k="n:a"]')).not.toBeNull();
  expect(el.querySelector('[data-k="n:x"]')).toBeNull();
  expect(el.querySelector('[title^="1 to verify"]')).not.toBeNull();
  expect(el.querySelector('[title^="1 ❌"]')).not.toBeNull();
  expect(text).toContain('40 d');
  // The "N d" switch above "Needs attention": 30 -> 60, and at 60 days Thread B is not idle.
  const staleButton = [...el.querySelectorAll('button')].find((b) => b.textContent === '30 d')!;
  await act(async () => { staleButton.click(); });
  expect(staleAsked).toEqual([60]);
  staleDays = 60;
  await act(async () => { render({ kind: 'overview' }); });
  expect(el.textContent).toContain('60 d');
  expect(el.textContent).not.toContain('40 d');
  staleDays = 30;
  await act(async () => { render({ kind: 'overview' }); });
  // Hovering a note draws its links the tree does not show (Hub -> Thread B, under Thread A in
  // the tree) as a line with an arrow, once the pointer has rested on it (map-hover.ts).
  const before = el.querySelectorAll('svg path').length;
  const hubRow = [...el.querySelectorAll('[role="button"]')].find((r) => r.textContent?.includes('Hub'))!;
  await act(async () => { hubRow.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); });
  expect(el.querySelectorAll('svg path').length).toBe(before);
  await wait(130);
  expect(el.querySelectorAll('svg path').length).toBe(before + 2);
  await act(async () => { hubRow.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })); });
  await wait(250);
  expect(el.querySelectorAll('svg path').length).toBe(before);
  // "Show all links" (L) draws that link without a hover too.
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'l' })); });
  expect(linksAsked).toEqual([true]);
  allLinks = true;
  await act(async () => { render({ kind: 'overview' }); });
  expect(el.querySelectorAll('svg path').length).toBe(before + 2);
  allLinks = false;
  await act(async () => { render({ kind: 'overview' }); });
  const row = [...el.querySelectorAll('[role="button"]')].find((r) => r.textContent?.includes('Thread A'))!;
  // A click selects (the panel shows the note with Open); Open / Enter open it, Ctrl+click opens a new tab.
  await act(async () => { (row as HTMLElement).click(); });
  expect(opened).toEqual([]);
  const open = [...el.querySelectorAll('button')].find((b) => b.textContent === 'Open')!;
  await act(async () => { open.click(); });
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })); });
  await act(async () => { row.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true })); });
  expect(opened).toEqual([['a', false], ['a', false], ['a', true]]);
  // Double-click focuses on the note's own map; Esc clears the selection first.
  await act(async () => { row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
  expect(views).toEqual([{ kind: 'note', id: 'a' }]);
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
  expect(el.textContent).not.toContain('Open');
  // The focus view: the note as the card, header, Esc back to the overview, back in the history.
  await act(async () => { render({ kind: 'note', id: 'a' }); });
  expect(el.textContent).toContain('Map · Thread A');
  expect(el.querySelector('[data-k="n:a"]')?.textContent).toContain('linked note');
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
  expect(views.at(-1)).toEqual({ kind: 'overview' });
  await act(async () => { (el.querySelector('button[title="Back"]') as HTMLButtonElement).click(); });
  expect(views.at(-1)).toEqual({ kind: 'overview' });
  await act(async () => root.unmount());
  el.remove();
});

it('Map view: zooming scales the drawing in screen space and never changes the layout', async () => {
  const { NoteMap } = await import('../index');
  const now = Date.now();
  const input = {
    notebooks: [{ id: 'nb', name: 'Work', parent: null }],
    notes: [
      { id: 'hub', title: 'Hub with a long title', notebooks: ['nb'], links: ['a', 'b'], updatedAt: now },
      { id: 'a', title: 'Thread A', notebooks: ['nb'], links: ['c'], updatedAt: now },
      { id: 'b', title: 'Thread B', notebooks: ['nb'], links: [], updatedAt: now },
      { id: 'c', title: 'Deeper C', notebooks: ['nb'], links: [], updatedAt: now },
    ],
    summaryOf: () => null,
    now,
  };
  // happy-dom lays nothing out: widths follow the text, its font size and every `zoom` above it,
  // like a browser. Measuring the zoomed nodes would then change the layout on every zoom step.
  const proto = HTMLElement.prototype;
  const saved = Object.getOwnPropertyDescriptor(proto, 'offsetWidth');
  Object.defineProperty(proto, 'offsetWidth', {
    configurable: true,
    get(this: HTMLElement) {
      let zoom = 1;
      let font = 0;
      for (let e: HTMLElement | null = this; e; e = e.parentElement) {
        if (e.style.zoom) zoom *= Number(e.style.zoom);
        if (!font && e.style.fontSize) font = parseFloat(e.style.fontSize);
      }
      return (this.textContent ?? '').length * (font || 13) * 0.6 * zoom;
    },
  });
  const el = document.createElement('div');
  document.body.appendChild(el);
  const root = createRoot(el);
  try {
    await act(async () => {
      root.render(h(NoteMap, { input, view: { kind: 'overview' }, onView: () => {}, onOpen: () => {}, onOpenNotebook: () => {}, allLinks: false, onAllLinks: () => {} }));
    });
    const place = () => new Map([...el.querySelectorAll<HTMLElement>('[data-k]')].map((e) => [e.dataset.k!, { x: parseFloat(e.style.left), y: parseFloat(e.style.top), zoom: Number((e.firstElementChild as HTMLElement).style.zoom) }]));
    const at1 = place();
    expect(at1.size).toBe(5);
    expect([...at1.values()].every((p) => p.zoom === 1)).toBe(true);
    // Three wheel steps at once: target zoom 2 at the pointer (0, 0), reached by a glide.
    const area = [...el.querySelectorAll<HTMLElement>('div')].find((d) => d.style.touchAction === 'none')!;
    const step = -Math.log(2) / 0.0012 / 3;
    await act(async () => {
      for (let i = 0; i < 3; i++) {
        const e = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: step });
        // happy-dom's WheelEvent leaves out the mouse position.
        Object.defineProperties(e, { clientX: { value: 0 }, clientY: { value: 0 } });
        area.dispatchEvent(e);
      }
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    // Mid-gesture: the drawn map is scaled as one layer (no render, no layout), around the
    // pointer, on its way to zoom 2 (never all of it in one frame).
    const stage = el.querySelector('svg g[transform]')!.closest('svg')!.parentElement as HTMLElement;
    const mid = /translate\(0px, 0px\) scale\(([\d.]+)\)/.exec(stage.style.transform);
    expect(Number(mid?.[1])).toBeGreaterThan(1);
    expect(Number(mid?.[1])).toBeLessThan(2);
    expect([...place().values()].every((p) => p.zoom === 1)).toBe(true);
    // The glide lands and the gesture ends: one crisp render at the final zoom, the layer
    // transform gone.
    await act(async () => { await new Promise((r) => setTimeout(r, 450)); });
    const at2 = place();
    for (const [k, p] of at1) {
      const q = at2.get(k)!;
      expect(q.zoom).toBeCloseTo(2, 5);
      expect(q.x).toBeCloseTo(p.x * 2, 3);
      expect(q.y).toBeCloseTo(p.y * 2, 3);
    }
    // At rest no CSS scale anywhere: the lines zoom through one SVG transform.
    expect([...el.querySelectorAll<HTMLElement>('[style]')].some((e) => e.style.transform.includes('scale'))).toBe(false);
    expect(stage.style.willChange).toBe('');
    expect(el.querySelector('svg g[transform]')?.getAttribute('transform')).toContain('scale(2');
    // Line steps (deltaMode 1, other engines) zoom too: 3 lines = one 100 px wheel click.
    await act(async () => {
      const e = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 3, deltaMode: 1 });
      Object.defineProperties(e, { clientX: { value: 0 }, clientY: { value: 0 } });
      area.dispatchEvent(e);
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 400)); });
    expect([...place().values()][0].zoom).toBeCloseTo(2 * Math.exp(-100 * 0.0012), 5);
    // Focus mode hides the side panel; the map keeps its camera.
    expect(el.textContent).toContain('Map · All notes');
    await act(async () => {
      root.render(h(NoteMap, { input, view: { kind: 'overview' }, onView: () => {}, onOpen: () => {}, onOpenNotebook: () => {}, allLinks: false, onAllLinks: () => {}, panel: false }));
    });
    expect(el.textContent).not.toContain('Map · All notes');
    expect(el.querySelector('aside')).toBeNull();
    expect([...place().values()][0].zoom).toBeCloseTo(2 * Math.exp(-100 * 0.0012), 5);
  } finally {
    await act(async () => root.unmount());
    el.remove();
    if (saved) Object.defineProperty(proto, 'offsetWidth', saved);
    else delete (proto as { offsetWidth?: number }).offsetWidth;
  }
});
