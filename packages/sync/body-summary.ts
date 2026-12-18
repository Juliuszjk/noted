// What a note body holds for the Map view (packages/ui note-map.ts) and the note meta's task
// counts (note-meta.ts `tasks`): one set of rules for both. Pure: the body comes in as
// ProseMirror JSON (doc-json.ts `noteBodyJson`).

type Json = { type?: string; attrs?: Record<string, unknown>; content?: Json[]; text?: string };

// Open tasks under a heading with this name are "to verify"; ❌ only counts there.
export const VERIFY_SECTION = 'Sprawdzenie';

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

// The task counts of a whole note (also kept in the note meta).
export interface TaskCounts {
  open: number;
  done: number;
  // Open tasks inside "Sprawdzenie".
  verify: number;
  // ❌ inside "Sprawdzenie" (elsewhere it is often just a description of the format).
  fail: number;
}

export interface BodySummary extends TaskCounts {
  firstLine: string;
  sections: SectionCount[];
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
