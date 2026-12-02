import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { JSONContent } from '@tiptap/core';
import { base64ToBytes, seal, unseal } from '@noted/crypto';
import { listNotebookTree, notebookSubtree, noteBodyJson, refreshServerInfo, setAuthEpoch } from '@noted/sync';
import { createNotes, isProtectedName } from './notes';
import { configureServer, DATA_DIR, openStore, readKey } from './store';

// noted-digest: what changed in the work notes (the "Linux" notebook) since the last session,
// for Claude Code hooks, without Claude reading the notes.
//   noted-digest start   SessionStart hook: hook JSON on stdout (nothing when nothing changed)
//   noted-digest save    SessionEnd hook: saves the current tasks as the new snapshot
//   noted-digest show    like start, as plain text (manual testing)
// The snapshot is sealed with the vault key (DATA_DIR/digest-state, 0600).

export interface Task {
  text: string;
  checked: boolean;
  // Headings above the task.
  headings: string[];
}
export interface NoteTasks {
  title: string;
  tasks: { text: string; checked: boolean }[];
}
export interface State {
  at: number;
  notes: Record<string, NoteTasks>;
}

const textOf = (node: JSONContent): string => node.text ?? (node.content ?? []).map(textOf).join('');

// Task items (in document order) and every text line of a note body.
export const readBody = (body: JSONContent): { tasks: Task[]; lines: string[] } => {
  const tasks: Task[] = [];
  const lines: string[] = [];
  const headings: { level: number; text: string }[] = [];
  const walk = (node: JSONContent) => {
    if (node.type === 'heading') {
      const level = Number(node.attrs?.level) || 1;
      while (headings.length && headings[headings.length - 1].level >= level) headings.pop();
      headings.push({ level, text: textOf(node).trim() });
    }
    if (node.type === 'taskItem') {
      const text = (node.content ?? []).filter((c) => c.type === 'paragraph').map(textOf).join(' ').trim();
      const checked = node.attrs?.checked === true || node.attrs?.checked === 'true';
      if (text) tasks.push({ text, checked, headings: headings.map((h) => h.text) });
    }
    if (node.type === 'paragraph' || node.type === 'heading' || node.type === 'codeBlock') {
      lines.push(...textOf(node).split('\n'));
      return;
    }
    for (const child of node.content ?? []) walk(child);
  };
  walk(body);
  return { tasks, lines };
};

export interface TaskDiff {
  ticked: string[];
  unticked: string[];
  added: string[];
  removed: number;
}

// Tasks are matched by text (the same text twice in a note counts twice).
export const diffTasks = (before: { text: string; checked: boolean }[], after: { text: string; checked: boolean }[]): TaskDiff => {
  const out: TaskDiff = { ticked: [], unticked: [], added: [], removed: 0 };
  const count = (list: { text: string; checked: boolean }[]) => {
    const map = new Map<string, { on: number; off: number }>();
    for (const t of list) {
      const c = map.get(t.text) ?? { on: 0, off: 0 };
      if (t.checked) c.on++; else c.off++;
      map.set(t.text, c);
    }
    return map;
  };
  const b = count(before);
  const a = count(after);
  for (const text of new Set([...a.keys(), ...b.keys()])) {
    const x = b.get(text) ?? { on: 0, off: 0 };
    const y = a.get(text) ?? { on: 0, off: 0 };
    const same = Math.min(x.on, y.on) + Math.min(x.off, y.off);
    const restOn = x.on - Math.min(x.on, y.on), restOff = x.off - Math.min(x.off, y.off);
    const newOn = y.on - Math.min(x.on, y.on), newOff = y.off - Math.min(x.off, y.off);
    const ticked = Math.min(restOff, newOn);
    const unticked = Math.min(restOn, newOff);
    for (let i = 0; i < ticked; i++) out.ticked.push(text);
    for (let i = 0; i < unticked; i++) out.unticked.push(text);
    for (let i = 0; i < newOn + newOff - ticked - unticked; i++) out.added.push(text);
    out.removed += x.on + x.off - same - ticked - unticked;
  }
  return out;
};

const cut = (text: string, max = 70) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

const stamp = (at: number) => {
  const d = new Date(at);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

// The change lines (at most `max` task lines, then "+N more"); empty when nothing changed.
export const formatChanges = (before: State, now: Record<string, NoteTasks>, max = 12): string[] => {
  const groups: { title: string; lines: string[] }[] = [];
  for (const id of new Set([...Object.keys(now), ...Object.keys(before.notes)])) {
    const d = diffTasks(before.notes[id]?.tasks ?? [], now[id]?.tasks ?? []);
    const lines = [
      ...d.ticked.map((t) => `ticked: "${cut(t)}"`),
      ...d.unticked.map((t) => `unticked: "${cut(t)}"`),
      ...d.added.map((t) => `added: "${cut(t)}"`),
      ...(d.removed ? [`removed: ${d.removed}`] : []),
    ];
    if (lines.length) groups.push({ title: (now[id] ?? before.notes[id]).title || 'Untitled', lines });
  }
  if (!groups.length) return [];
  const out = [`Noted changes since ${stamp(before.at)}:`];
  let shown = 0, hidden = 0;
  for (const g of groups) {
    const room = Math.max(0, max - shown);
    if (room) out.push(`${g.title}:`, ...g.lines.slice(0, room).map((l) => `  ${l}`));
    shown += Math.min(room, g.lines.length);
    hidden += g.lines.length - Math.min(room, g.lines.length);
  }
  if (hidden) out.push(`+${hidden} more`);
  return out;
};

const PATH_LINE = /^\s*(?:Katalogi|Path):(.*)$/i;

// The paths a note names on its "Katalogi:" / "Path:" lines (~ expanded, no trailing slash).
export const notePaths = (lines: string[], home = homedir()): string[] => lines.flatMap((line) => {
  const m = PATH_LINE.exec(line);
  if (!m) return [];
  return m[1].split(/[\s,;`'"()]+/)
    .map((s) => s.replace(/[.:]+$/, ''))
    .filter((s) => s.startsWith('/') || s.startsWith('~/') || s === '~')
    .map((s) => (s.startsWith('~') ? home + s.slice(1) : s).replace(/\/+$/, '') || '/');
});

// The note whose path is the longest prefix of cwd.
export const matchThread = <T extends { lines: string[] }>(notes: T[], cwd: string, home = homedir()): T | null => {
  let best: T | null = null, bestLength = -1;
  const dir = cwd.replace(/\/+$/, '') || '/';
  for (const n of notes) {
    for (const p of notePaths(n.lines, home)) {
      const hit = dir === p || dir.startsWith(p === '/' ? '/' : `${p}/`);
      if (hit && p.length > bestLength) { best = n; bestLength = p.length; }
    }
  }
  return best;
};

export const threadLine = (title: string, id: string, tasks: Task[]): string => {
  const open = tasks.filter((t) => !t.checked);
  const check = open.filter((t) => t.headings.some((h) => /sprawdzenie/i.test(h))).length;
  return `Current thread: ${title} (id ${id}): ${open.length - check} open tasks${check ? `, ${check} to check` : ''}`;
};

const STATE_FILE = join(DATA_DIR, 'digest-state');

const readState = (key: Uint8Array): State | null => {
  try {
    return JSON.parse(new TextDecoder().decode(unseal(key, readFileSync(STATE_FILE, 'utf8').trim()))) as State;
  } catch {
    return null;
  }
};

const writeState = (key: Uint8Array, state: State) => {
  mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  writeFileSync(STATE_FILE, seal(key, new TextEncoder().encode(JSON.stringify(state))), { mode: 0o600 });
  chmodSync(STATE_FILE, 0o600);
};

const readStdin = async (): Promise<string> => {
  if (process.stdin.isTTY) return '';
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
};

// The notes in scope, with their tasks and lines; `offline` when the sync did not finish in time.
const collect = async () => {
  const stored = readKey();
  if (!stored) throw new Error('no Noted key (run "noted-mcp setup")');
  configureServer();
  refreshServerInfo();
  setAuthEpoch(stored.epoch);
  const key = base64ToBytes(stored.key);
  const notes = createNotes(key, openStore());
  const result = await Promise.race([notes.sync(true), new Promise<string>((resolve) => setTimeout(() => resolve('timeout'), 3_000).unref())]);
  const offline = result !== null;

  const name = process.env.NOTED_DIGEST_NOTEBOOK || 'Linux';
  const fold = (s: string) => s.trim().toLowerCase();
  const tree = listNotebookTree(await notes.catalog());
  const root = tree.filter((e) => fold(e.name) === fold(name) && !isProtectedName(e.name)).sort((a, b) => a.depth - b.depth)[0];
  const scope = root ? notebookSubtree(tree, root.id) : new Set<string>();

  const found: { id: string; title: string; tasks: Task[]; lines: string[] }[] = [];
  for (const n of await notes.list()) {
    if (n.meta.trashedAt || n.meta.archived || !n.meta.notebooks.some((id) => scope.has(id))) continue;
    try {
      const { doc, meta } = await notes.open(n.id);
      found.push({ id: n.id, title: meta.title.trim() || 'Untitled', ...readBody(noteBodyJson(doc)) });
    } catch {
      // Hidden after all: skipped.
    }
  }
  const current: Record<string, NoteTasks> = Object.fromEntries(found.map((n) => [n.id, {
    title: n.title, tasks: n.tasks.map((t) => ({ text: t.text, checked: t.checked })),
  }]));
  return { key, offline, found, current };
};

const main = async (mode: string) => {
  if (mode !== 'start' && mode !== 'save' && mode !== 'show') throw new Error('usage: noted-digest start | save | show');
  const input = mode === 'start' ? await readStdin() : '';
  const { key, offline, found, current } = await collect();
  const before = readState(key);
  if (mode === 'save' || !before) {
    writeState(key, { at: Date.now(), notes: current });
    if (mode === 'save') return;
  }
  let lines: string[];
  if (!before) {
    lines = ['Noted digest: first run, snapshot saved.'];
  } else {
    let cwd = process.cwd();
    try { cwd = (JSON.parse(input) as { cwd?: string }).cwd || cwd; } catch { /* no hook input */ }
    const thread = matchThread(found, cwd);
    lines = [...formatChanges(before, current), ...(thread ? [threadLine(thread.title, thread.id, thread.tasks)] : [])];
  }
  if (!lines.length) return;
  if (offline) lines[0] += ' (offline copy)';
  const text = lines.join('\n');
  process.stdout.write(mode === 'show' ? `${text}\n` : `${JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: text } })}\n`);
};

if (process.argv[1]?.endsWith('noted-digest.mjs')) {
  // stdout is the hook's answer: shared code logs to stderr.
  console.log = console.info = (...args: unknown[]) => console.error(...args);
  main(process.argv[2] ?? '').catch((e) => {
    process.stderr.write(`noted-digest: ${e instanceof Error ? e.message : String(e)}\n`);
  }).finally(() => process.exit(0));
}
