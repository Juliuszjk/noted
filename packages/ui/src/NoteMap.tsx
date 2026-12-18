import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { createPortal, flushSync } from 'react-dom';
import {
  mdiArchiveOutline, mdiArrowLeft, mdiArrowRight, mdiBookOutline, mdiCheck, mdiCheckboxBlankOutline, mdiCheckboxMarkedOutline,
  mdiChevronUp, mdiClose, mdiCloseCircleOutline, mdiFitToScreenOutline, mdiHomeOutline, mdiLinkVariant, mdiMagnify, mdiTabPlus, mdiTarget,
} from '@mdi/js';
import { Icon } from './Icon';
import { IconBtn, popoverStyle } from './menu-parts';
import { Select } from './Select';
import { attentionLists, badgesOf, foldText, nextStaleDays, STALE_DAYS, VERIFY_SECTION } from './note-map';
import type { MapBadge, MapNode } from './note-map';
import { allNodes, foldLevel, makeMapVault, sameMapView } from './map-tree';
import type { MapTreeNode, MapVaultInput, MapView } from './map-tree';
import { layoutMapTrees, mapChipH, MAP_GAPS, mapLevelStyle } from './map-layout';
import type { MapBox } from './map-layout';
import {
  mapBadgeW, mapDotR, mapFocusSet, mapLinkPairs, mapLinkPath, mapMatches, mapNoteCard, mapPalette, mapTreePath, repeatedLabels, rowParentLabel, zoomAt,
} from './map-draw';
import { createHoverDelay } from './map-hover';
import { easeZoom } from './map-zoom';
import { PINCH_EVENT } from '@noted/editor/image-viewer';

// The Map view (docs/features.md "Map view", design.md "Galaxy / Map"): an overview of every
// cluster (one per top-level notebook), double-click = focus on one node's own map. Every level
// fans out into its own column, deeper levels smaller and dimmer, very deep branches folded into
// "+N". Click selects (the side panel shows it, with Open), Enter opens, Ctrl / middle click opens
// in a new tab. Read-only: it never writes a note. Looks like the rest of the app: its font,
// surfaces, section headers, rows, chips and icon buttons.
// Drawn in screen space: no CSS scale on a layer at rest (WebKitGTK composited such a layer as a
// bitmap and stretched it: blurry text when zoomed in, stale tiles). Each node sits at cam + x * k
// and lays its content out at zoom k (CSS `zoom`, real font sizes, crisp); the lines are SVG under
// one `transform` attribute (vector). Label widths come from a hidden layer at zoom 1, so zooming
// never changes the layout. Only WHILE the wheel turns, the drawn map is moved and scaled as one
// GPU layer (cheap: no text layout per frame); GESTURE_END ms after the last wheel event the
// camera takes the final zoom and everything is drawn crisp again.

// Width of the side panel (the note list's default width: the map takes the list's place).
const PANEL_W = 290;
// Width of the card beside a clicked node while the side panel is hidden.
const CARD_W = 280;
// Views the back / forward buttons remember.
const HISTORY = 30;
// Wheel zoom range (text stays crisp at any zoom: it is laid out at its real size).
const MIN_ZOOM = 0.2;
const MAX_ZOOM = 4;
// Dimming fades instead of blinking.
const FADE = 'opacity 150ms ease';
// Lines fade by their stroke / fill opacity: an `opacity` on an SVG element or group makes WebKit
// paint it into an offscreen layer of its own first.
const LINE_FADE = 'stroke-opacity 150ms ease, fill-opacity 150ms ease';
// A wheel gesture ends this long after its last event (a touchpad's momentum keeps it going).
const GESTURE_END = 150;


export interface NoteMapProps {
  // Notebooks and notes (outside the trash) with a body summary per note (asked only for the
  // notes the map needs; cache it by the stored state).
  input: MapVaultInput;
  // What the map shows: the overview, or the focus on a note / a notebook.
  view: MapView;
  onView: (view: MapView) => void;
  onOpen: (id: string, newTab: boolean) => void;
  // Shows a notebook's notes in the list.
  onOpenNotebook: (id: string) => void;
  // Scope: null = all notes, or a notebook with its sub-notebooks (names are full paths).
  scope?: string | null;
  scopes?: { id: string; name: string }[];
  onScope?: (id: string | null) => void;
  // Every link between notes on the map, drawn faintly (per device).
  allLinks: boolean;
  onAllLinks: (on: boolean) => void;
  // The "N d" switch above "Needs attention": notes not edited for longer are idle (per device).
  staleDays?: number;
  onStaleDays?: (days: number) => void;
  // false = the side panel is hidden (the app's focus mode): the map takes the whole width.
  panel?: boolean;
}

const ago = (days: number) => (days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

// The note list's section header (NoteList `sectionTitle`).
const sectionTitle: CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 4, padding: '10px 12px 4px', fontSize: 11, fontWeight: 700, letterSpacing: '0.04em',
  color: 'var(--primary)', textTransform: 'uppercase', borderBottom: '1px solid var(--border)', userSelect: 'none',
};
const ellipsis: CSSProperties = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
// The "N d" switch in the "Needs attention" header: a small chip in the header's own text.
const staleSwitch: CSSProperties = {
  border: 'none', borderRadius: 6, padding: '1px 6px', margin: '-1px 2px', background: 'var(--bg-surface-high)', color: 'var(--text-muted)',
  font: 'inherit', fontWeight: 500, letterSpacing: 'inherit', textTransform: 'none', cursor: 'pointer', boxShadow: 'none',
};
// AppDialog's primary button, a size smaller.
const primaryButton: CSSProperties = {
  padding: '5px 16px', borderRadius: 999, border: '1px solid transparent', backgroundColor: 'var(--primary)', color: 'var(--primary-fg)',
  fontSize: 13, fontWeight: 600, cursor: 'pointer', boxShadow: 'none',
};
// The tab bar's chip (App.tsx): group / notebook chips and "+N".
const chip: CSSProperties = {
  display: 'inline-flex', alignItems: 'center', gap: 6, borderRadius: 8, fontSize: 12, whiteSpace: 'nowrap',
  backgroundColor: 'var(--bg-surface-high)', color: 'var(--text-main)',
};

const cssVar = (name: string) => (typeof document === 'undefined' ? '' : getComputedStyle(document.documentElement).getPropertyValue(name).trim());

const clampZoom = (k: number) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, k));
// One wheel step: the new zoom.
const zoomStep = (k: number, deltaY: number) => clampZoom(k * Math.exp(-deltaY * 0.0012));

// A wheel event's vertical move in pixels (WebKitGTK and Chromium give pixels; line and page steps
// come from other engines: a line = a third of a 100 px wheel click).
const wheelPixels = (e: { deltaY: number; deltaMode: number }, pageHeight: number) =>
  e.deltaY * (e.deltaMode === 1 ? 100 / 3 : e.deltaMode === 2 ? pageHeight : 1);
// The hidden layer's label and chip widths ([data-w]) merged into `widths`; null = no change.
const measureWidths = (el: HTMLElement, widths: ReadonlyMap<string, number>) => {
  let changed = false;
  const next = new Map(widths);
  el.querySelectorAll<HTMLElement>('[data-w]').forEach((e) => {
    const key = e.dataset.w!;
    const w = e.offsetWidth;
    if (Math.abs((next.get(key) ?? -1) - w) > 0.5) { next.set(key, w); changed = true; }
  });
  return changed ? next : null;
};

export function NoteMap({
  input, view, onView, onOpen, onOpenNotebook, scope = null, scopes, onScope, allLinks, onAllLinks, staleDays = STALE_DAYS, onStaleDays, panel = true,
}: NoteMapProps) {
  const [status, setStatus] = useState(true);
  const [history, setHistory] = useState<{ views: MapView[]; at: number }>(() => ({ views: [view], at: 0 }));
  // `hover` (delayed, see map-hover.ts) dims the map and draws the links; `under` (immediate) is
  // the node or row under the pointer, shown as its background.
  const [hover, setHover] = useState<string | null>(null);
  const hoverDelay = useMemo(() => createHoverDelay(setHover), []);
  useEffect(() => () => hoverDelay.dispose(), [hoverDelay]);
  const [under, setUnder] = useState<string | null>(null);
  const point = (key: string | null) => { setUnder(key); hoverDelay.point(key); };
  const [selected, setSelected] = useState<string | null>(null);
  // The node whose card shows beside it while the side panel is hidden (a click on the map sets
  // it; a pan, Esc or a click on empty map puts the card away).
  const [cardKey, setCardKey] = useState<string | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const [tip, setTip] = useState<{ key: string; x: number; y: number } | null>(null);
  const [query, setQuery] = useState('');
  const [jump, setJump] = useState(-1);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [widths, setWidths] = useState<ReadonlyMap<string, number>>(() => new Map());
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [cam, setCam] = useState({ x: 0, y: 0, k: 1 });
  const [grabbing, setGrabbing] = useState(false);
  const area = useRef<HTMLDivElement>(null);
  // Holds the lines and the nodes: moved and scaled as one layer during a wheel gesture.
  const stage = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const moved = useRef(false);
  const drag = useRef<{ x: number; y: number; sx: number; sy: number } | null>(null);
  const userMoved = useRef(false);
  // A new view fits once its labels are measured.
  const fitPending = useRef(true);
  // An unfolded "+N" chip stays where it was on screen while the map re-packs around it.
  const anchor = useRef<{ key: string; sx: number; sy: number } | null>(null);
  // A node to bring into view once the layout has it (it may sit in a branch being unfolded).
  const [reveal, setReveal] = useState<{ key: string; centre: boolean } | null>(null);

  // Rebuilt when the notes change (live updates); bodies are summarised only when needed.
  const vault = useMemo(() => makeMapVault({ ...input, staleDays }), [input, staleDays]);
  // Status and links of the notes on an overview / notebook view (a note's map has its own model):
  // only the scope's notes, so a scoped view never summarises the rest of the vault.
  const baseScope = view.kind === 'note' ? undefined : view.kind === 'notebook' ? view.id : scope;
  const base = useMemo(() => (baseScope === undefined ? null : vault.base(baseScope)), [vault, baseScope]);
  const built = useMemo(() => vault.roots(view, scope), [vault, view, scope]);
  const { roots } = built;
  const foldAt = useMemo(() => foldLevel(roots, view.kind !== 'overview'), [roots, view.kind]);
  const nodes = useMemo(() => new Map(roots.flatMap(allNodes).map((n) => [n.key, n])), [roots]);
  const nd = (id: string | null): MapNode | undefined => (id ? built.model?.nodes.get(id) ?? base?.nodes.get(id) : undefined);
  // The note behind a box (notes and the centre card).
  const dataOf = (b: MapBox) => (b.node.kind === 'note' || (b.mode === 'root' && b.node.card) ? nd(b.node.id) : undefined);

  // Branch tints from the theme's primary (computed here: WebKitGTK has no CSS relative colours).
  const primary = cssVar('--primary');
  const bgBase = cssVar('--bg-base');
  const palette = useMemo(() => mapPalette(primary, bgBase), [primary, bgBase]);
  const { tint, mix } = palette;

  const dotR = (n: MapTreeNode) => mapDotR(n, nd(n.id), status);
  const badgeW = (n: MapTreeNode) => mapBadgeW(n.kind === 'note' ? nd(n.id) : undefined, status);
  // The cluster holding the most-linked note sits in the middle of the overview.
  const centre = useMemo(() => roots.findIndex((r) => !!base && allNodes(r).some((n) => n.kind === 'note' && n.id === base.centre.id)), [roots, base]);
  const aspect = size.w && size.h ? Math.round((size.w / size.h) * 10) / 10 : undefined;
  const layout = useMemo(
    () => layoutMapTrees(roots, { foldAt, expanded, widths, dotR, badgeW, centre, aspect }),
    // dotR / badgeW read the models and the status toggle.
    [roots, foldAt, expanded, widths, status, built.model, base, centre, aspect],
  );
  const B = layout.boxes;
  // The boxes of each note (a note in two top-level notebooks has two).
  const boxesOfNote = useMemo(() => {
    const out = new Map<string, string[]>();
    for (const b of B.values()) if (b.node.kind === 'note' && b.node.id) out.set(b.node.id, [...(out.get(b.node.id) ?? []), b.key]);
    return out;
  }, [B]);
  const isTree = (a: string, b: string) => B.get(a)?.from === b || B.get(b)?.from === a;
  // "Show all links": every link between two notes on the map that the tree does not draw,
  // once per pair (`both` = they link each other).
  const allPairs = useMemo(() => (allLinks ? mapLinkPairs(boxesOfNote, nd, isTree) : []), [allLinks, B, boxesOfNote, built.model, base]);

  // Notes on this view (folded ones included): panel lists, totals, Find.
  const viewNotes = useMemo(() => [...nodes.values()].filter((n) => n.kind === 'note' && nd(n.id)).map((n) => ({ t: n, d: nd(n.id)! })),
    [nodes, built.model, base]);
  const lists = useMemo(() => attentionLists(viewNotes, (x) => x.d), [viewNotes]);
  // Titles that repeat on this view (Lab1 in every subject): rows show the parent after them.
  const repeated = useMemo(() => repeatedLabels(viewNotes.map((x) => x.t)), [viewNotes]);
  const q = foldText(query.trim());
  const matches = useMemo(() => mapMatches(nodes.values(), q, nd), [nodes, q, built.model, base]);
  const matchKeys = useMemo(() => new Set(matches.map((n) => n.key)), [matches]);
  const sel = selected && nodes.has(selected) ? selected : null;
  const focusKey = hover ?? sel ?? (jump >= 0 ? matches[jump]?.key ?? null : null);

  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [roots.length > 0]);

  // Labels and chips are measured in a hidden layer at zoom 1 (their widths place the columns and
  // the clusters; the camera never changes them); one or two extra renders settle it, then a new
  // view fits.
  const isOpen = (b: MapBox) => expanded.has(b.node.key) && b.node.kids.length > 0 && b.node.level >= foldAt;
  const measureLayer = useMemo(() => [...B.values()].map((b) => (
    <div key={b.key} style={{ position: 'absolute', left: 0, top: 0, width: 'max-content', whiteSpace: 'nowrap' }}>
      <NodeBody b={b} d={dataOf(b)} look={palette} status={status} open={isOpen(b)} measure />
    </div>
  )),
  // dataOf reads the models the layout was made from.
  [layout, palette, status, expanded, foldAt]);
  useLayoutEffect(() => {
    const el = measureRef.current;
    if (!el) return;
    const next = measureWidths(el, widths);
    if (next) setWidths(next);
    else if (fitPending.current && size.w) { fitPending.current = false; fit(); }
  }, [measureLayer, size.w]);

  // Never larger than 1 (the text stays at the app's own size); a big map starts at its top.
  const fit = () => {
    if (!size.w) return;
    gesture.current.cancel();
    const b = layout.bounds;
    const pad = 40;
    const k = Math.max(0.3, Math.min(1, (size.w - pad * 2) / b.w, (size.h - pad * 2) / b.h));
    const cx = size.w / 2 - (b.x + b.w / 2) * k;
    const cy = b.h * k > size.h - pad * 2 ? pad - b.y * k : size.h / 2 - (b.y + b.h / 2) * k;
    setCam({ k, x: cx, y: cy });
    userMoved.current = false;
    anchor.current = null;
  };
  // A new view (or scope) clears the selection and the folds and fits again; edits and syncs
  // rebuild the trees but leave the camera alone. A resize refits until the user moves the map.
  const viewKey = `${view.kind}:${view.kind === 'overview' ? '' : view.id}:${scope ?? ''}`;
  // (The new `expanded` set re-renders the measured layer, which then fits.)
  useEffect(() => {
    userMoved.current = false;
    fitPending.current = true;
    anchor.current = null;
    setExpanded(new Set());
    setSelected(null); setCardKey(null); hoverDelay.clear(); setUnder(null); setTip(null); setJump(-1);
  }, [viewKey]);
  useEffect(() => { if (!userMoved.current && !fitPending.current) fit(); }, [size.w, size.h]);
  // A view chosen elsewhere ("Show as map", Esc, the panel) joins the history.
  useEffect(() => {
    setHistory((h) => (sameMapView(h.views[h.at], view) ? h : { views: [...h.views.slice(0, h.at + 1), view].slice(-HISTORY), at: Math.min(h.at + 1, HISTORY - 1) }));
  }, [viewKey]);
  // Unfolding re-packs the clusters: keep the chip that was clicked where it was on screen.
  useLayoutEffect(() => {
    const a = anchor.current;
    const b = a && B.get(a.key);
    if (!a || !b) return;
    gesture.current.cancel();
    setCam((c) => ({ ...c, x: a.sx - b.x * c.k, y: a.sy - b.y * c.k }));
  }, [layout]);

  // Wheel zoom at the pointer (a native listener: React's wheel listener is passive). During a
  // gesture the camera lives in `live` and only the stage's transform follows it (one GPU layer,
  // no React render, no text layout). The wheel (or a touchpad pinch) sets a target zoom and
  // the drawn zoom glides toward it, one step per animation frame (map-zoom.ts): a wheel click
  // never jumps x1.29 in one frame. GESTURE_END ms after the last event, once the glide has
  // landed, the camera takes `live` (one crisp render at the final zoom) and the transform goes.
  // Nothing else writes the camera during a gesture: fit, reveal and the unfold anchor cancel it
  // first, a click or drag ends it where it is.
  const camRef = useRef(cam);
  camRef.current = cam;
  const gesture = useRef({ active: false, cancel: () => {}, end: () => {} });
  // The last pointer position over the map (client coordinates): a pinch zooms around it.
  const pointerAt = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    type Cam = { x: number; y: number; k: number };
    const g = { live: null as Cam | null, target: 1, pinchFrom: 1, x: 0, y: 0, at: 0, frame: 0, timer: 0, ending: false };
    const clearStage = () => {
      const st = stage.current;
      if (st) { st.style.transform = ''; st.style.willChange = ''; }
      if (cardRef.current) cardRef.current.style.visibility = '';
    };
    const stop = () => {
      if (g.frame) cancelAnimationFrame(g.frame);
      if (g.timer) clearTimeout(g.timer);
      g.frame = 0; g.timer = 0; g.ending = false;
      g.live = null;
      gesture.current.active = false;
    };
    const cancel = () => { if (g.live) { stop(); clearStage(); } };
    // The camera takes the zoom drawn now (a glide under way stops where it is).
    const end = () => {
      const next = g.live;
      stop();
      if (!next) return;
      camRef.current = next;
      // The crisp render and the transform's removal land in the same frame.
      flushSync(() => setCam(next));
      clearStage();
    };
    // GESTURE_END ms after the last event; a glide still under way ends when it lands.
    const settle = () => { g.timer = 0; if (g.frame) g.ending = true; else end(); };
    const frame = (now: number) => {
      g.frame = 0;
      const live = g.live;
      if (!live) return;
      // The first frame after a pause moves one frame's worth.
      const k = easeZoom(live.k, g.target, g.at ? now - g.at : 16);
      g.at = now;
      const next = k === live.k ? live : zoomAt(live, k, g.x, g.y);
      g.live = next;
      // The drawn camera c moved onto `next`: screen = s * (c + p * c.k) + t.
      const c = camRef.current;
      const s = next.k / c.k;
      const st = stage.current;
      if (st) st.style.transform = `translate(${next.x - s * c.x}px, ${next.y - s * c.y}px) scale(${s})`;
      if (k !== g.target) g.frame = requestAnimationFrame(frame);
      else if (g.ending) end();
    };
    // A new target zoom (from the current one) around the map point (x, y) on screen.
    const zoomTo = (target: (k: number) => number, x: number, y: number) => {
      if (!g.live) {
        const c = camRef.current;
        if (target(c.k) === c.k) return;
        // A new gesture: the hover stays as it is while the map moves under the pointer (no
        // fades to repaint mid-gesture); the tooltip goes.
        gesture.current.active = true;
        setTip(null);
        userMoved.current = true;
        anchor.current = null;
        g.live = c;
        g.target = c.k;
        const st = stage.current;
        if (st) st.style.willChange = 'transform';
        // The card is not part of the drawn map: it waits for the crisp render at the new zoom.
        if (cardRef.current) cardRef.current.style.visibility = 'hidden';
      }
      g.target = target(g.target);
      g.x = x;
      g.y = y;
      g.ending = false;
      if (!g.frame) { g.at = 0; g.frame = requestAnimationFrame(frame); }
      if (g.timer) clearTimeout(g.timer);
      g.timer = window.setTimeout(settle, GESTURE_END);
    };
    const onWheel = (e: WheelEvent) => {
      // Ctrl+wheel zooms the map as well (the app's own Ctrl+wheel zoom skips a used wheel).
      e.preventDefault();
      // Not while dragging (the drag owns the camera).
      if (drag.current) return;
      const r = el.getBoundingClientRect();
      const dy = wheelPixels(e, r.height);
      zoomTo((k) => zoomStep(k, dy), e.clientX - r.left, e.clientY - r.top);
    };
    // A touchpad pinch (desktop: lib.rs sends it, App.tsx hands it out) zooms the map, not the
    // note under it: its scale counts from the start of the pinch.
    const onPinch = (e: Event) => {
      const { phase, scale } = (e as CustomEvent<{ phase?: string; scale?: number }>).detail ?? {};
      if (e.defaultPrevented) return;
      e.preventDefault();
      if (phase === 'begin') { g.pinchFrom = g.live ? g.target : camRef.current.k; return; }
      if (drag.current || phase !== 'change' || !scale) return;
      const r = el.getBoundingClientRect();
      const p = pointerAt.current;
      const x = p ? Math.min(r.width, Math.max(0, p.x - r.left)) : r.width / 2;
      const y = p ? Math.min(r.height, Math.max(0, p.y - r.top)) : r.height / 2;
      const from = g.pinchFrom;
      zoomTo(() => clampZoom(from * scale), x, y);
    };
    gesture.current.cancel = cancel;
    gesture.current.end = end;
    el.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener(PINCH_EVENT, onPinch);
    return () => { el.removeEventListener('wheel', onWheel); window.removeEventListener(PINCH_EVENT, onPinch); cancel(); };
  }, [roots.length > 0]);

  // Bring a node into view: always to the middle (Find), or only when it is off screen.
  useEffect(() => {
    if (!reveal) return;
    const b = B.get(reveal.key);
    if (!b) return;
    setReveal(null);
    const c = { x: b.side === 0 ? b.x : b.x + b.side * Math.min(b.w, 120) / 2, y: b.y };
    const sx = cam.x + c.x * cam.k, sy = cam.y + c.y * cam.k;
    const margin = 60;
    if (!reveal.centre && sx > margin && sx < size.w - margin && sy > margin && sy < size.h - margin) return;
    gesture.current.cancel();
    setCam((v) => ({ ...v, x: size.w / 2 - c.x * v.k, y: size.h / 2 - c.y * v.k }));
    userMoved.current = true;
    anchor.current = null;
  }, [reveal, layout]);

  const goHistory = (step: number) => {
    const at = history.at + step;
    const v = history.views[at];
    if (!v) return;
    setHistory((h) => ({ ...h, at }));
    onView(v);
  };
  // Double-click: the node's own map (a note's map in the scope, a notebook's cluster alone).
  const focusView = (n: MapTreeNode): MapView | null => {
    if (!n.id) return null;
    const v: MapView | null = n.kind === 'note' ? { kind: 'note', id: n.id } : n.kind === 'notebook' ? { kind: 'notebook', id: n.id } : null;
    return v && !sameMapView(v, view) ? v : null;
  };
  const focusOn = (key: string) => {
    const n = nodes.get(key);
    const v = n ? focusView(n) : null;
    if (v) onView(v);
  };

  // Enter opens the selected note (Ctrl+Enter: in a new tab) or shows the notebook's notes; Esc
  // clears the selection, then goes back to the overview.
  const keys = useRef({ sel, view, nodes, onView, onOpen, onOpenNotebook, allLinks, onAllLinks });
  keys.current = { sel, view, nodes, onView, onOpen, onOpenNotebook, allLinks, onAllLinks };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
      // Only keys meant for the map: nothing focused, or focus inside it (not a dialog above it).
      if (target instanceof Node && target !== document.body && !rootRef.current?.contains(target)) return;
      const k = keys.current;
      const n = k.sel ? k.nodes.get(k.sel) : undefined;
      if (e.key === 'Enter' && n?.id) {
        e.preventDefault();
        if (n.kind === 'note') k.onOpen(n.id, e.ctrlKey || e.metaKey);
        else if (n.kind === 'notebook' || n.kind === 'archived') k.onOpenNotebook(n.id);
      }
      if (e.key === 'Escape') {
        if (n) setSelected(null);
        else if (k.view.kind !== 'overview') k.onView({ kind: 'overview' });
      }
      if ((e.key === 'l' || e.key === 'L') && !e.ctrlKey && !e.metaKey && !e.altKey) k.onAllLinks(!k.allLinks);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const attrAt = (target: EventTarget | null, name: string) => ((target as Element | null)?.closest?.(`[${name}]`) as Element | null)?.getAttribute(name) ?? null;
  const toggleMore = (key: string) => {
    const b = B.get(key);
    anchor.current = b ? { key, sx: cam.x + b.x * cam.k, sy: cam.y + b.y * cam.k } : null;
    userMoved.current = true;
    setExpanded((x) => { const n = new Set(x); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  };
  // Unfold every fold on the way to a node, then bring it into view.
  const show = (key: string, toMiddle: boolean) => {
    const chain: string[] = [];
    for (let p = nodes.get(key)?.parent; p; p = p.parent) chain.push(p.key);
    if (chain.some((k) => !expanded.has(k))) { anchor.current = null; setExpanded((s) => new Set([...s, ...chain])); }
    setReveal({ key, centre: toMiddle });
  };
  const select = (key: string | null) => { setSelected(key); if (key) show(key, false); };

  const rootNode = roots[0];
  const headerTitle = view.kind === 'overview' ? (scope ? scopes?.find((s) => s.id === scope)?.name ?? 'Notebook' : 'All notes')
    : view.kind === 'note' ? vault.title(view.id) : vault.nbById.get(view.id)?.name ?? 'Notebook';

  const header = (
    <>
      <div style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '8px 8px 0 12px' }}>
        <span style={{ ...ellipsis, flex: 1, minWidth: 0, fontSize: 15, fontWeight: 700 }}>
          Map<span style={{ fontSize: 13, fontWeight: 400, color: 'var(--text-muted)' }}> · {headerTitle}</span>
        </span>
        <IconBtn icon={mdiArrowLeft} title="Back" disabled={history.at <= 0} onClick={() => goHistory(-1)} />
        <IconBtn icon={mdiArrowRight} title="Forward" disabled={history.at >= history.views.length - 1} onClick={() => goHistory(1)} />
        <IconBtn icon={mdiHomeOutline} title="Back to the overview of every cluster (Esc)" disabled={view.kind === 'overview'} onClick={() => onView({ kind: 'overview' })} />
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '8px 8px 0' }}>
        {scopes && onScope ? (
          <Select<string>
            compact
            width={PANEL_W - 16 - 3 * 34}
            value={scope ?? ''}
            options={[['', 'All notes'], ...scopes.map((s) => [s.id, s.name] as [string, string])]}
            onChange={(v) => onScope(v || null)}
          />
        ) : null}
        <span style={{ flex: 1 }} />
        <IconBtn icon={mdiCheckboxMarkedOutline} title={status ? 'Hide task status on the map' : 'Show task status on the map'} active={status} onClick={() => setStatus((v) => !v)} />
        <IconBtn icon={mdiLinkVariant} title={allLinks ? 'Hide the extra links (L)' : 'Show all links (L)'} active={allLinks} onClick={() => onAllLinks(!allLinks)} />
        <IconBtn icon={mdiFitToScreenOutline} title="Fit to view" onClick={fit} />
      </div>
    </>
  );

  if (!rootNode) {
    return (
      <div ref={rootRef} style={rootStyle}>
        {panel && <aside style={asideStyle}>{header}</aside>}
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12, fontSize: 13, color: 'var(--text-muted)' }}>
          <div>{view.kind !== 'overview' ? 'This is not available for the map.' : scope ? 'No notes in this notebook to show on the map.' : 'Nothing to show on the map.'}</div>
          <div style={{ display: 'flex', gap: 8 }}>
            {view.kind !== 'overview' && <IconBtn title="Back to the overview" label="Overview" onClick={() => onView({ kind: 'overview' })} style={{ border: '1px solid var(--border)' }} />}
            {scope && onScope && <IconBtn title="Show every note" label="All notes" onClick={() => onScope(null)} style={{ border: '1px solid var(--border)' }} />}
          </div>
        </div>
      </div>
    );
  }

  const focusNode = focusKey ? nodes.get(focusKey) ?? null : null;
  const focusData = focusNode?.kind === 'note' ? nd(focusNode.id) : undefined;
  const linkedIds = new Set([...(focusData?.out ?? []), ...(focusData?.inn ?? [])]);
  const focusSet = focusNode ? mapFocusSet(focusNode, linkedIds, (id) => boxesOfNote.get(id)) : null;
  const dimmed = (key: string) => (!!focusSet && !focusSet.has(key)) || (!!q && !matchKeys.has(key));
  const where = (n: MapTreeNode) => {
    if (n.kind !== 'note') return n.id ? vault.notebookPath(n.id).join(' / ') : 'Notes without a notebook';
    const nbs = (n.id ? vault.noteById.get(n.id)?.notebooks : undefined)?.filter((x) => vault.nbById.has(x)) ?? [];
    const path = nbs.length ? vault.notebookPath(nbs[0]).join(' / ') : 'No notebook';
    if (view.kind === 'note' && rootNode.card) {
      if (n === rootNode) return path;
      let grp = n.parent;
      while (grp && grp.kind !== 'group') grp = grp.parent;
      if (n.level === 1) return grp ? `${grp.label}, linked with ${rootNode.label}` : path;
      return `${n.level} links from ${rootNode.label}, through ${n.parent?.label ?? ''}`;
    }
    return n.stands ? `${path} · stands for this notebook` : path;
  };

  // ---- lines under the nodes (map units; one SVG transform places them): the fan-out curves,
  // the notebook chip above a hub card ----
  const lines: ReactNode[] = [];
  for (const b of B.values()) {
    if (!b.from) continue;
    const p = B.get(b.from);
    if (!p) continue;
    if (b.link === 'top') {
      lines.push(<path key={`t${b.key}`} d={mapTreePath(p, b)} stroke={mix(tint(0), 45)} strokeWidth={1.25} fill="none" />);
      continue;
    }
    const st = mapLevelStyle(b.node.level);
    const hot = !focusSet || (focusSet.has(b.key) && focusSet.has(p.key));
    lines.push(
      <path key={`f${b.key}`} d={mapTreePath(p, b)} fill="none"
        stroke={mix(tint(b.node.tint), b.node.level <= 1 ? 45 : 35)} strokeWidth={b.node.level <= 1 ? 1.25 : 1}
        style={{ strokeOpacity: (hot ? 1 : 0.35) * Math.min(1, st.opacity + 0.1), transition: LINE_FADE }} />,
    );
  }

  // Links the tree does not draw: the hovered / selected note's (out solid with an arrow, in
  // dashed), and with "Show all links" every other one, fainter.
  const linkLine = (from: string, to: string, look: { dashed?: boolean; faint?: boolean; both?: boolean }) => {
    const A = B.get(from), Z = B.get(to);
    if (!A || !Z) return null;
    const path = mapLinkPath(A, Z);
    const opacity = look.faint ? (focusNode ? 0.1 : 0.2) : look.dashed ? 0.45 : 0.6;
    const arrowStyle = { fillOpacity: opacity, transition: LINE_FADE };
    return (
      <g key={`${look.faint ? 'a' : 'h'}${from}>${to}`}>
        <path d={path.line} fill="none" stroke="var(--primary)" strokeWidth={look.faint ? 1 : 1.25} strokeDasharray={look.dashed ? '4 3' : undefined} style={{ strokeOpacity: opacity, transition: LINE_FADE }} />
        <path d={path.head} fill="var(--primary)" style={arrowStyle} />
        {look.both && <path d={path.tail} fill="var(--primary)" style={arrowStyle} />}
      </g>
    );
  };
  const extra: ReactNode[] = [];
  const focusBox = focusNode?.kind === 'note' && focusData && B.has(focusNode.key) ? focusNode.key : null;
  if (focusBox && focusData) {
    for (const id of focusData.out) for (const k of boxesOfNote.get(id) ?? []) if (k !== focusBox && !isTree(focusBox, k)) extra.push(linkLine(focusBox, k, {}));
    for (const id of focusData.inn) {
      if (focusData.out.includes(id)) continue;
      for (const k of boxesOfNote.get(id) ?? []) if (k !== focusBox && !isTree(focusBox, k)) extra.push(linkLine(k, focusBox, { dashed: true }));
    }
  }
  // The focused note's own links are drawn above, stronger.
  const faint = allPairs.filter((x) => x.from !== focusBox && x.to !== focusBox).map((x) => linkLine(x.from, x.to, { faint: true, both: x.both }));

  const chipTitle = (n: MapTreeNode) => (n.kind === 'group'
    ? `${n.label}: ${plural(n.count, 'note')} on this branch, ${n.id?.startsWith('heading:') ? 'under this heading of the centre' : n.id?.startsWith('rest:') ? `not reached from ${rootNode.label}` : 'in this notebook, linked with the centre'}`
    : n.kind === 'archived'
      ? `${n.label}: every note in it is archived (${n.count}), and archived notes stay off the map. Enter shows the notebook.`
      : `Notebook ${n.id ? vault.notebookPath(n.id).join(' / ') : 'Unfiled'}: ${plural(n.count, 'note')}.${n.id ? ' Double-click to show only this notebook.' : ''}`);

  // ---- the nodes, in screen space: positions follow the camera, the content (memoised) is laid
  // out at zoom k ----
  const nodeEls = [...B.values()].map((b) => {
    const n = b.node;
    const card = b.mode === 'root' && !!n.card;
    const d = dataOf(b);
    if (n.kind === 'note' && !d) return null;
    const dim = dimmed(n.key);
    const st = mapLevelStyle(n.level);
    const rootChip = b.mode === 'root' || b.link === 'top';
    const opacity = card ? (dim && !(n.id && linkedIds.has(n.id)) ? 0.5 : 1)
      : n.kind === 'note' ? (dim ? 0.3 : 1) * st.opacity
        : (dim ? 0.3 : 1) * (rootChip ? 1 : n.kind === 'archived' ? 0.8 : st.opacity);
    const translate = card || (n.kind !== 'note' && b.side === 0) ? 'translate(-50%, -50%)' : b.side > 0 ? 'translate(0, -50%)' : 'translate(-100%, -50%)';
    // Below zoom 1 the content is scaled, not zoomed: WebKit keeps text zoomed below its minimum
    // font size at that minimum (wide, overlapping labels at rest, and a jump when a wheel gesture
    // ends). A scale is painted as vectors at rest, so the text stays crisp and in proportion.
    const small = cam.k < 1;
    return (
      <div key={n.key} data-k={n.key} title={card || n.kind === 'note' ? undefined : chipTitle(n)} style={{
        position: 'absolute', left: cam.x + b.x * cam.k, top: cam.y + b.y * cam.k, width: 'max-content', whiteSpace: 'nowrap',
        transform: small ? `scale(${cam.k}) ${translate}` : translate, transformOrigin: '0 0', opacity, transition: FADE, cursor: 'pointer',
      }}>
        <div style={small ? undefined : { zoom: cam.k }}>
          <NodeBody b={b} d={d} look={palette} status={status} open={isOpen(b)} sel={n.key === sel} lit={n.key === under} hit={!!q && matchKeys.has(n.key)} />
        </div>
      </div>
    );
  });

  const selNode = sel ? nodes.get(sel) ?? null : null;
  const selData = selNode?.kind === 'note' ? nd(selNode.id) : undefined;
  const totals = viewNotes.reduce((t, { d }) => ({ work: t.work + d.work, verify: t.verify + d.verify, fail: t.fail + d.fail }), { work: 0, verify: 0, fail: 0 });
  const tipNode = tip ? nodes.get(tip.key) : undefined;
  const tipData = tipNode?.kind === 'note' ? nd(tipNode.id) : undefined;
  const canFocus = (n: MapTreeNode) => !!focusView(n);

  // ---- with the side panel hidden (focus mode), a click shows a card beside the node: what the
  // panel's selection block would show, shorter ----
  let card: ReactNode = null;
  const cardBox = !panel && selNode && cardKey === sel ? B.get(selNode.key) : undefined;
  const cardNotebook = selNode && (selNode.kind === 'notebook' || selNode.kind === 'archived') ? selNode.id : null;
  if (cardBox && selNode && (selData || cardNotebook)) {
    const sx = cam.x + cardBox.x * cam.k, sy = cam.y + cardBox.y * cam.k;
    // Only while its node is on screen.
    if (sx >= 0 && sx <= size.w && sy >= 0 && sy <= size.h) {
      const gap = (cardBox.h / 2) * cam.k + 8;
      // Under the node (above it in the lower part of the map), starting where its label starts.
      const left = Math.max(8, Math.min(size.w - CARD_W - 8, cardBox.side > 0 ? sx - 6 : cardBox.side < 0 ? sx - CARD_W + 6 : sx - CARD_W / 2));
      const place: CSSProperties = sy > size.h * 0.6 ? { top: 'auto', bottom: size.h - sy + gap } : { top: sy + gap };
      const text = selData ? mapNoteCard(vault, selData) : null;
      card = (
        <div
          ref={cardRef}
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          style={{ ...popoverStyle, left, ...place, width: CARD_W, minWidth: 0, padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 4, cursor: 'default' }}
        >
          <div style={{ fontSize: 14, fontWeight: 600, lineHeight: 1.35, overflowWrap: 'anywhere' }}>{selNode.label}</div>
          {selData ? (
            <>
              <div style={{ ...ellipsis, fontSize: 12, color: 'var(--text-muted)' }}>{text?.notebook}</div>
              {text?.excerpt && (
                <div style={{ fontSize: 12, lineHeight: 1.45, color: 'var(--text-muted)', overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflowWrap: 'anywhere' } as CSSProperties}>{text.excerpt}</div>
              )}
              <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 6 }}>
                <button type="button" title="Open the note (Enter)" style={primaryButton} onClick={() => onOpen(selData.id, false)}>Open</button>
                <IconBtn icon={mdiTabPlus} title="Open in a new tab (Ctrl+Enter, Ctrl+click or middle click)" onClick={() => onOpen(selData.id, true)} />
              </div>
            </>
          ) : cardNotebook && (
            <>
              <div style={{ fontSize: 12, color: 'var(--text-muted)', overflowWrap: 'anywhere' }}>
                {vault.notebookPath(cardNotebook).join(' / ')}
                {selNode.kind === 'archived' ? ` · ${plural(selNode.count, 'archived note')}, not on the map` : ` · ${plural(selNode.count, 'note')}`}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 6 }}>
                <button type="button" title="Show this notebook's notes in the list (Enter)" style={primaryButton} onClick={() => onOpenNotebook(cardNotebook)}>Show notes</button>
              </div>
            </>
          )}
        </div>
      );
    }
  }

  const row = ({ t, d }: { t: MapTreeNode; d: MapNode }, quiet: boolean) => (
    <div
      key={t.key}
      role="button"
      title={canFocus(t) ? 'Click to select, double-click for its own map' : 'Click to select'}
      onMouseEnter={() => point(t.key)}
      onMouseLeave={() => point(null)}
      onClick={(e) => { if (e.ctrlKey || e.metaKey) onOpen(d.id, true); else select(t.key); }}
      onDoubleClick={() => focusOn(t.key)}
      onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); }}
      onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); onOpen(d.id, true); } }}
      style={{
        display: 'flex', alignItems: 'center', gap: 6, padding: '6px 12px', cursor: 'pointer', fontSize: 13,
        backgroundColor: t.key === sel ? 'var(--secondary-container)' : under === t.key ? 'var(--bg-surface-high)' : 'transparent',
        color: t.key === sel ? 'var(--on-secondary-container)' : quiet || d.stale ? 'var(--text-muted)' : 'var(--text-main)',
      }}
    >
      <span style={{ ...ellipsis, flex: 1, minWidth: 0 }}>
        {d.title || 'Untitled'}
        {repeated.has(t.label) && t.parent && <span style={{ color: 'var(--text-muted)', fontSize: 12 }}> · {rowParentLabel(t)}</span>}
      </span>
      <Badges n={d} status />
    </div>
  );

  return (
    <div ref={rootRef} style={rootStyle}>
      {panel && <aside style={asideStyle}>
        {header}
        <div style={{ padding: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '0 8px', height: 32, borderRadius: 8, backgroundColor: 'var(--bg-surface-high)', color: 'var(--text-muted)' }}>
            <Icon path={mdiMagnify} size={16} />
            <input
              value={query}
              placeholder="Find on the map"
              spellCheck={false}
              onChange={(e) => { setQuery(e.target.value); setJump(-1); }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') { setQuery(''); setJump(-1); }
                if (e.key === 'Enter' && matches.length) {
                  const next = (jump + (e.shiftKey ? -1 : 1) + matches.length) % matches.length;
                  setJump(next);
                  show(matches[next].key, true);
                }
              }}
              style={{ flex: 1, minWidth: 0, border: 'none', outline: 'none', background: 'transparent', color: 'var(--text-main)', fontSize: 13, padding: 0 }}
            />
            {q && (
              <span title="Enter: next, Shift+Enter: previous" style={{ fontSize: 11, whiteSpace: 'nowrap' }}>
                {matches.length === 0 ? 'none' : jump >= 0 ? `${jump + 1} / ${matches.length}` : matches.length}
              </span>
            )}
            {query && (
              <button type="button" title="Clear search" onClick={() => { setQuery(''); setJump(-1); }} style={{ border: 'none', background: 'transparent', color: 'inherit', padding: 0, cursor: 'pointer', display: 'flex', boxShadow: 'none' }}>
                <Icon path={mdiClose} size={14} />
              </button>
            )}
          </div>
        </div>
        {selNode ? (
          <div style={{ padding: '4px 12px 12px', borderBottom: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 6 }}>
              <div style={{ flex: 1, minWidth: 0, fontSize: 14, fontWeight: 600, lineHeight: 1.35, overflowWrap: 'anywhere' }}>{selNode.label}</div>
              <IconBtn icon={mdiClose} size={16} title="Clear the selection (Esc)" onClick={() => setSelected(null)} style={{ minWidth: 24, height: 24 }} />
            </div>
            {selData ? (
              <>
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{where(selNode)} · edited {ago(selData.ageDays)}</div>
                {badgesOf(selData, true).length > 0 && <div style={{ display: 'flex' }}><Badges n={selData} status /></div>}
                {selData.firstLine && selData.firstLine !== selData.title && (
                  <div style={{ fontSize: 12, color: 'var(--text-muted)', overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' } as CSSProperties}>{selData.firstLine}</div>
                )}
                <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 6 }}>
                  <button type="button" title="Open the note (Enter)" style={primaryButton} onClick={() => onOpen(selData.id, false)}>Open</button>
                  <IconBtn icon={mdiTabPlus} title="Open in a new tab (Ctrl+Enter, Ctrl+click or middle click)" onClick={() => onOpen(selData.id, true)} />
                  {canFocus(selNode) && <IconBtn icon={mdiTarget} label="Focus" title="Show only this note's map (double-click)" onClick={() => focusOn(selNode.key)} />}
                </div>
              </>
            ) : (
              <>
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  {selNode.kind === 'group' ? (selNode.id?.startsWith('heading:') ? `Heading in ${rootNode.label}` : 'Group') : `Notebook · ${where(selNode)}`}
                  {selNode.kind === 'archived' ? ` · ${plural(selNode.count, 'archived note')}, not on the map` : ` · ${plural(selNode.count, 'note')}`}
                </div>
                {selNode.kind !== 'group' && selNode.id && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 6 }}>
                    <button type="button" title="Show this notebook's notes in the list (Enter)" style={primaryButton} onClick={() => onOpenNotebook(selNode.id!)}>Show notes</button>
                    {canFocus(selNode) && <IconBtn icon={mdiTarget} label="Focus" title="Show only this notebook on the map (double-click)" onClick={() => focusOn(selNode.key)} />}
                  </div>
                )}
              </>
            )}
          </div>
        ) : (
          <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '4px 12px', padding: '0 12px 8px', fontSize: 12, color: 'var(--text-muted)' }}>
            <span>{plural(viewNotes.length, 'note')}{view.kind === 'overview' && roots.length > 1 ? ` in ${roots.length} clusters` : ''}</span>
            <Badge kind="work" text={String(totals.work)} label="open" />
            <Badge kind="verify" text={String(totals.verify)} label="to verify" />
            {totals.fail > 0 && <Badge kind="fail" text={String(totals.fail)} label="failed" />}
          </div>
        )}
        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
          <div style={sectionTitle}>
            <span style={{ ...ellipsis, flex: 1 }}>Needs attention</span>
            {onStaleDays && (
              <button
                type="button"
                title={`Notes not edited for over ${staleDays} days are dimmed and show their age. Click for ${nextStaleDays(staleDays)} days`}
                onClick={() => onStaleDays(nextStaleDays(staleDays))}
                style={staleSwitch}
              >{staleDays} d</button>
            )}
            <span style={{ fontWeight: 500, color: 'var(--text-muted)' }}>{lists.attention.length}</span>
          </div>
          {lists.attention.length === 0 && <div style={{ padding: '8px 12px', fontSize: 13, color: 'var(--text-muted)' }}>Nothing open here</div>}
          {lists.attention.map((x) => row(x, false))}
          {lists.quiet.length > 0 && (
            <>
              <div style={sectionTitle}>
                <span style={{ ...ellipsis, flex: 1 }}>Nothing open</span>
                <span style={{ fontWeight: 500, color: 'var(--text-muted)' }}>{lists.quiet.length}</span>
              </div>
              {lists.quiet.map((x) => row(x, true))}
            </>
          )}
        </div>
      </aside>}
      <div
        ref={area}
        style={{ flex: 1, minWidth: 0, position: 'relative', overflow: 'hidden', backgroundColor: 'var(--bg-base)', cursor: grabbing ? 'grabbing' : 'default', touchAction: 'none', userSelect: 'none' }}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          // A click or drag during a wheel gesture: the gesture ends where it is.
          gesture.current.end();
          // The camera as the gesture left it (`cam` of this render is the one before it).
          const c = camRef.current;
          drag.current = { x: e.clientX, y: e.clientY, sx: c.x, sy: c.y };
          moved.current = false;
          (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
        }}
        onPointerMove={(e) => {
          pointerAt.current = { x: e.clientX, y: e.clientY };
          const d = drag.current;
          if (d) {
            if (!moved.current && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 3) { moved.current = true; setGrabbing(true); setTip(null); setCardKey(null); }
            if (moved.current) { setCam((c) => ({ ...c, x: d.sx + e.clientX - d.x, y: d.sy + e.clientY - d.y })); userMoved.current = true; anchor.current = null; }
            return;
          }
          // The map moving under a still pointer is no hover.
          if (gesture.current.active) return;
          const key = attrAt(e.target, 'data-k');
          point(key);
          setTip(key && attrAt(e.target, 'data-more') === null && nodes.get(key)?.kind === 'note' ? { key, x: e.clientX, y: e.clientY } : null);
        }}
        onPointerUp={(e) => {
          const d = drag.current;
          drag.current = null;
          setGrabbing(false);
          if (d && !moved.current) {
            // The pointer capture makes the area the event target: find the node under the pointer.
            const under = document.elementFromPoint(e.clientX, e.clientY);
            const moreKey = attrAt(under, 'data-more');
            const key = attrAt(under, 'data-k');
            const n = key ? nodes.get(key) : undefined;
            if (moreKey) toggleMore(moreKey);
            else if (n?.kind === 'note' && n.id && (e.ctrlKey || e.metaKey)) onOpen(n.id, true);
            else { setSelected(key); setCardKey(key); }
          }
          moved.current = false;
        }}
        // The pointer capture makes the area the target of dblclick too.
        onDoubleClick={(e) => {
          const under = document.elementFromPoint(e.clientX, e.clientY) ?? e.target;
          if (attrAt(under, 'data-more')) return;
          const key = attrAt(under, 'data-k');
          if (key) focusOn(key);
        }}
        onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); }}
        onAuxClick={(e) => {
          const key = attrAt(e.target, 'data-k');
          const n = key ? nodes.get(key) : undefined;
          if (e.button === 1 && n?.kind === 'note' && n.id) { e.preventDefault(); onOpen(n.id, true); }
        }}
        onPointerLeave={() => { if (!drag.current) { point(null); setTip(null); } }}
      >
        <div ref={measureRef} aria-hidden style={{ position: 'absolute', left: 0, top: 0, visibility: 'hidden', pointerEvents: 'none' }}>{measureLayer}</div>
        <div ref={stage} style={{ position: 'absolute', inset: 0, transformOrigin: '0 0' }}>
          <svg style={{ position: 'absolute', left: 0, top: 0, width: '100%', height: '100%', overflow: 'visible', pointerEvents: 'none' }}>
            <g transform={`translate(${cam.x} ${cam.y}) scale(${cam.k})`}>
              {lines}
              {faint}
              {extra}
            </g>
          </svg>
          {nodeEls}
        </div>
        {card}
      </div>
      {tipNode && tipData && tip && !(card && tip.key === sel) && createPortal(<Tooltip n={tipData} x={tip.x} y={tip.y} where={where(tipNode)} canFocus={canFocus(tipNode)} />, document.body)}
    </div>
  );
}

const rootStyle: CSSProperties = {
  height: '100%', width: '100%', display: 'flex', background: 'var(--bg-base)', color: 'var(--text-main)', overflow: 'hidden',
};
const asideStyle: CSSProperties = { width: PANEL_W, flex: '0 0 auto', display: 'flex', flexDirection: 'column', minHeight: 0, backgroundColor: 'var(--bg-surface-low)', borderRight: '1px solid var(--border)' };

const BADGE_TITLE: Record<MapBadge['kind'], (text: string) => string> = {
  work: (t) => `${t} open task${t === '1' ? '' : 's'}`,
  verify: (t) => `${t} to verify (open tasks under “${VERIFY_SECTION}”)`,
  fail: (t) => `${t} ❌ under “${VERIFY_SECTION}”`,
  stale: (t) => `Not edited for ${t.replace(' d', ' days')}`,
};

function Badge({ kind, text, label }: { kind: MapBadge['kind']; text: string; label?: string }) {
  const base: CSSProperties = { display: 'inline-flex', alignItems: 'center', gap: 3, flex: 'none', fontSize: 11, lineHeight: '16px', fontWeight: 500, whiteSpace: 'nowrap' };
  const c: CSSProperties = { ...base, height: 18, padding: '0 6px 0 4px', borderRadius: 6 };
  const words = label ? <span>{text} {label}</span> : text;
  if (kind === 'work') return <span title={BADGE_TITLE.work(text)} style={{ ...base, color: 'var(--text-muted)' }}><Icon path={mdiCheckboxBlankOutline} size={12} />{words}</span>;
  if (kind === 'verify') return <span title={BADGE_TITLE.verify(text)} style={{ ...c, backgroundColor: 'var(--primary-container)', color: 'var(--on-primary-container)' }}><Icon path={mdiCheck} size={12} />{words}</span>;
  if (kind === 'fail') return <span title={BADGE_TITLE.fail(text)} style={{ ...c, backgroundColor: 'color-mix(in srgb, var(--error) 16%, transparent)', color: 'var(--error)' }}><Icon path={mdiCloseCircleOutline} size={12} />{words}</span>;
  return <span title={BADGE_TITLE.stale(text)} style={{ ...base, fontWeight: 400, color: 'var(--text-muted)' }}>{words}</span>;
}

function Badges({ n, status }: { n: MapNode; status: boolean }) {
  const list = badgesOf(n, status);
  if (!list.length) return null;
  return <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flex: 'none' }}>{list.map((b) => <Badge key={b.kind} kind={b.kind} text={b.text} />)}</span>;
}

// What a node shows (positioned and zoomed by NoteMap). `measure`: the copy in the hidden layer
// at zoom 1 whose widths place the layout (data-w).
interface NodeBodyProps {
  b: MapBox;
  d?: MapNode;
  look: { tint: (i: number) => string; mix: (c: string, pct: number) => string };
  status: boolean;
  open: boolean; // its "+N" is unfolded
  sel?: boolean;
  lit?: boolean; // under the pointer
  hit?: boolean; // a Find match
  measure?: boolean;
}

const NodeBody = memo(function NodeBody({ b, d, look, status, open, sel = false, lit = false, hit = false, measure = false }: NodeBodyProps) {
  const n = b.node;
  const { tint, mix } = look;
  const w = (prefix: string) => (measure ? `${prefix}:${n.key}` : undefined);
  const more = b.folded || open ? (
    <span
      data-more={measure ? undefined : n.key}
      title={measure ? undefined : open ? 'Fold this branch again' : `${plural(b.folded, 'more note')} further down this branch. Click to show them here; double-click the note for its own map.`}
      style={{
        ...chip, height: 18, padding: open ? '0 6px 0 3px' : '0 6px', borderRadius: 6, gap: 2, fontSize: 11, fontWeight: 500, cursor: 'pointer',
        backgroundColor: open ? 'var(--secondary-container)' : 'var(--bg-surface-high)', color: open ? 'var(--on-secondary-container)' : 'var(--text-muted)',
      }}
    >
      {open ? <><Icon path={mdiChevronUp} size={13} />{n.count}</> : `+${b.folded}`}
    </span>
  ) : null;

  if (b.mode === 'root' && n.card) {
    return (
      <div data-w={w('c')} style={{
        height: b.h, maxWidth: 300, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '0 16px', borderRadius: 8,
        whiteSpace: 'nowrap', fontSize: 14, fontWeight: 600, backgroundColor: 'var(--secondary-container)', color: 'var(--on-secondary-container)',
        outline: sel ? '2px solid var(--primary)' : hit ? '1px solid var(--primary)' : undefined, outlineOffset: 1,
      }}>
        <span style={{ ...ellipsis, maxWidth: '100%', display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={ellipsis}>{n.label}</span>
          {d && <Badges n={d} status={status} />}
        </span>
        <span style={{ fontSize: 12, fontWeight: 400, opacity: 0.75 }}>{n.sub}</span>
      </div>
    );
  }

  if (n.kind === 'note') {
    if (!d) return null;
    const st = mapLevelStyle(n.level);
    const muted = st.muted || (status && d.stale);
    const label = (
      <span data-w={w('l')} style={{
        display: 'flex', alignItems: 'center', gap: 6, padding: '2px 6px', margin: '0 -6px', borderRadius: 6, maxWidth: 260,
        fontSize: st.font, color: muted && !sel ? 'var(--text-muted)' : 'var(--text-main)',
        backgroundColor: sel || lit ? 'var(--bg-surface-high)' : undefined,
        outline: hit ? '1px solid var(--primary)' : undefined,
      }}>
        <span style={{ ...ellipsis, minWidth: 0 }}>{n.label}</span>
        <Badges n={d} status={status} />
        {more}
      </span>
    );
    if (measure) return label;
    const t = tint(n.tint);
    const colour = n.level <= 1 ? (status && d.stale ? mix(t, 55) : t) : mix(t, n.level === 2 ? 75 : 60);
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: MAP_GAPS.labelGap, flexDirection: b.side > 0 ? 'row' : 'row-reverse' }}>
        <span style={{
          width: b.r * 2, height: b.r * 2, borderRadius: '50%', flex: 'none', backgroundColor: colour,
          boxShadow: sel ? '0 0 0 2px var(--bg-base), 0 0 0 3.5px var(--primary)' : undefined,
        }} />
        {label}
      </div>
    );
  }

  const root = b.mode === 'root' || b.link === 'top';
  const icon = n.kind === 'archived' ? mdiArchiveOutline : n.kind === 'notebook' ? mdiBookOutline : null;
  const count = n.kind === 'archived' ? `${n.count} archived` : String(n.count);
  return (
    <div data-w={w('c')} style={{
      ...chip, height: root ? 30 : mapChipH(n),
      padding: root ? '0 12px 0 10px' : n.kind === 'group' ? '0 10px 0 8px' : '0 8px 0 7px',
      fontSize: root ? 13 : n.level <= 1 || n.kind === 'group' ? 12 : 11.5, fontWeight: root ? 600 : 400,
      backgroundColor: root ? 'var(--secondary-container)' : 'var(--bg-surface-high)',
      color: root ? 'var(--on-secondary-container)' : n.kind === 'archived' ? 'var(--text-muted)' : 'var(--text-main)',
      outline: sel ? '2px solid var(--primary)' : hit ? '1px solid var(--primary)' : undefined, outlineOffset: 1,
    }}>
      {icon ? <span style={{ display: 'flex', color: root ? 'inherit' : n.kind === 'archived' ? 'var(--text-muted)' : tint(n.tint) }}><Icon path={icon} size={root ? 15 : 13} /></span>
        : <span style={{ width: 8, height: 8, borderRadius: '50%', backgroundColor: tint(n.tint), flex: 'none' }} />}
      <span style={{ ...ellipsis, maxWidth: 240 }}>{n.label}</span>
      <span style={{ color: root ? 'inherit' : 'var(--text-muted)', opacity: root ? 0.75 : 1, fontWeight: 400 }}>{count}</span>
      {more}
    </div>
  );
});

function Tooltip({ n, x, y, where, canFocus }: { n: MapNode; x: number; y: number; where: string; canFocus: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState({ left: x + 14, top: y + 14 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setAt({ left: Math.max(8, Math.min(window.innerWidth - el.offsetWidth - 8, x + 14)), top: Math.max(8, Math.min(window.innerHeight - el.offsetHeight - 8, y + 14)) });
  }, [x, y, n.id]);
  const secs = n.sections.filter((s) => s.open + s.done > 0);
  const line: CSSProperties = { display: 'flex', justifyContent: 'space-between', gap: 16, color: 'var(--text-muted)' };
  return (
    <div ref={ref} style={{
      ...popoverStyle, position: 'fixed', left: at.left, top: at.top, zIndex: 10002, pointerEvents: 'none', minWidth: 0, maxWidth: 320,
      padding: '8px 10px', fontSize: 12, lineHeight: 1.45, color: 'var(--text-main)',
    }}>
      <div style={{ fontSize: 13, fontWeight: 600 }}>{n.title || 'Untitled'}</div>
      {n.firstLine && n.firstLine !== n.title && <div style={{ color: 'var(--text-muted)', margin: '2px 0 4px' }}>{n.firstLine.length > 90 ? `${n.firstLine.slice(0, 89)}…` : n.firstLine}</div>}
      {secs.slice(0, 8).map((s) => (
        <div key={`${s.verify}${s.name}`} style={line}>
          <span style={ellipsis}>{s.name || 'No heading'}</span>
          <span style={{ whiteSpace: 'nowrap', color: s.open ? 'var(--text-main)' : undefined }}>{s.open} open{s.done ? ` · ${s.done} done` : ''}</span>
        </div>
      ))}
      {secs.length > 8 && <div style={line}><span>+{secs.length - 8} more sections</span></div>}
      {n.fail > 0 && <div style={line}><span>❌ under “{VERIFY_SECTION}”</span><span style={{ color: 'var(--error)' }}>{n.fail}</span></div>}
      <div style={{ color: 'var(--text-muted)', marginTop: 4, paddingTop: 4, borderTop: '1px solid var(--border)' }}>
        {where} · edited {ago(n.ageDays)}
        <br />
        {canFocus ? 'Click to select, double-click for its own map' : 'Click to select'}
      </div>
    </div>
  );
}
