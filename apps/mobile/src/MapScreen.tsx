import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Animated, BackHandler, FlatList, Keyboard, Modal, PanResponder, PixelRatio, Pressable, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import type { GestureResponderEvent, LayoutChangeEvent } from 'react-native';
import Svg, { G, Path } from 'react-native-svg';
import {
  mdiArchiveOutline, mdiBookOutline, mdiCheck, mdiCheckboxBlankOutline, mdiChevronDown, mdiChevronUp, mdiClose, mdiCloseCircleOutline,
  mdiFormatListChecks, mdiMagnify, mdiTarget,
} from '@mdi/js';
import { attentionLists, badgesOf, foldText, nextStaleDays } from '@noted/ui/src/note-map';
import type { MapNode } from '@noted/ui/src/note-map';
import { allNodes, foldLevel, makeMapVault, sameMapView } from '@noted/ui/src/map-tree';
import type { MapTreeNode, MapVaultInput, MapView } from '@noted/ui/src/map-tree';
import { layoutMapTrees, mapBoxRect, mapChipH, mapLevelStyle, MAP_GAPS } from '@noted/ui/src/map-layout';
import type { MapBox } from '@noted/ui/src/map-layout';
import {
  mapBadgeW, mapDotR, mapFocusSet, mapLinkPairs, mapLinkPath, mapMatches, mapNoteCard, mapPalette, mapTreePath, repeatedLabels, rowParentLabel, zoomAt,
} from '@noted/ui/src/map-draw';
import type { MapCam, MapPalette } from '@noted/ui/src/map-draw';
import { easeZoom } from '@noted/ui/src/map-zoom';
import { T, Icon, themed, useThemeVersion } from './ui';

// The Map view on the phone (desktop: packages/ui NoteMap.tsx; docs/features.md "Map view"): the
// same trees, layout, lines and colours (packages/ui map-*.ts), drawn with native views. One
// finger pans, two fingers pinch (and pan), a tap selects a node and shows its card at the
// bottom (Open / Focus, or Show notes for a notebook), a tap on "+N" unfolds the branch, a
// double tap focuses the node's own map (on empty map: zooms in, gliding). Back: the card, then
// the previous view, then the map closes. Read-only. Like the desktop's side panel: Find above
// the map (dims the rest, the arrow / Enter steps through the hits), "Needs attention" in a
// sheet (with the "N d" switch; a row selects its note) and "Show all links" (header toggle).
// Drawing: the nodes sit in map units in one layer that the camera moves and scales (Android
// draws text and views crisp at any scale). The lines are one SVG the size of the map area plus
// a margin (react-native-svg paints into a bitmap of the view's size): it moves with the nodes
// during a gesture and is drawn again for the new camera when the gesture ends.

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 4;
// The line layer reaches this far past the map area on every side (share of its size): a pan
// shows the lines there before they are drawn again.
const LINE_MARGIN = 0.25;
const TAP_SLOP = 8;
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_SLOP = 30;
// Touch targets are at least this tall on screen (dp).
const MIN_TARGET = 36;

const clampZoom = (k: number) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, k));
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export interface MapScreenProps {
  input: MapVaultInput;
  view: MapView;
  onView: (view: MapView) => void;
  // null = all notes, or a notebook with its sub-notebooks.
  scope: string | null;
  onOpen: (id: string) => void;
  // Shows a notebook's notes in the list.
  onOpenNotebook: (id: string) => void;
  // Back on the first view: leave the map.
  onClose: () => void;
  // Changes when the header's Fit button is tapped.
  fitToken: number;
  // Every link between notes on the map, drawn faintly (header toggle, kept on this phone).
  allLinks: boolean;
  // The "N d" switch in "Needs attention": notes not edited for longer are idle (kept on this phone).
  staleDays: number;
  onStaleDays: (days: number) => void;
}

export function MapScreen({ input, view, onView, scope, onOpen, onOpenNotebook, onClose, fitToken, allLinks, staleDays, onStaleDays }: MapScreenProps) {
  const themeVersion = useThemeVersion();
  // The first open summarises the notes (decrypts them): the text shows first.
  const [ready, setReady] = useState(false);
  useEffect(() => { const t = setTimeout(() => setReady(true), 50); return () => clearTimeout(t); }, []);
  const [history, setHistory] = useState<{ views: MapView[]; at: number }>(() => ({ views: [view], at: 0 }));
  const [selected, setSelected] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [widths, setWidths] = useState<ReadonlyMap<string, number>>(() => new Map());
  const [size, setSize] = useState({ w: 0, h: 0 });
  // The camera the lines are drawn for (the nodes follow `live`, below).
  const [cam, setCam] = useState<MapCam>({ x: 0, y: 0, k: 1 });

  const vault = useMemo(() => makeMapVault({ ...input, staleDays }), [input, staleDays]);
  // Status and links of the notes on an overview / notebook view, from the scope's notes only (a
  // note's map has its own model).
  const baseScope = view.kind === 'note' ? undefined : view.kind === 'notebook' ? view.id : scope;
  const base = useMemo(() => (!ready || baseScope === undefined ? null : vault.base(baseScope)), [ready, vault, baseScope]);
  const built = useMemo(() => (ready ? vault.roots(view, scope) : { roots: [], model: null }), [ready, vault, view, scope]);
  const { roots } = built;
  const foldAt = useMemo(() => foldLevel(roots, view.kind !== 'overview'), [roots, view.kind]);
  const nodes = useMemo(() => new Map(roots.flatMap(allNodes).map((n) => [n.key, n])), [roots]);
  const nd = (id: string | null): MapNode | undefined => (id ? built.model?.nodes.get(id) ?? base?.nodes.get(id) : undefined);
  const dataOf = (b: MapBox) => (b.node.kind === 'note' || (b.mode === 'root' && b.node.card) ? nd(b.node.id) : undefined);

  // Branch colours from the theme (made again when the theme's colours change).
  const palette = useMemo(() => mapPalette(T.primary, T.background), [T.primary, T.background]);
  const centre = useMemo(() => roots.findIndex((r) => !!base && allNodes(r).some((n) => n.kind === 'note' && n.id === base.centre.id)), [roots, base]);
  const aspect = size.w && size.h ? Math.round((size.w / size.h) * 10) / 10 : undefined;
  const layout = useMemo(
    () => layoutMapTrees(roots, {
      foldAt, expanded, widths, centre, aspect,
      dotR: (n) => mapDotR(n, nd(n.id), true),
      badgeW: (n) => mapBadgeW(n.kind === 'note' ? nd(n.id) : undefined, true),
    }),
    // nd reads the models the trees were made from.
    [roots, foldAt, expanded, widths, built.model, base, centre, aspect],
  );
  const B = layout.boxes;
  const boxesOfNote = useMemo(() => {
    const out = new Map<string, string[]>();
    for (const b of B.values()) if (b.node.kind === 'note' && b.node.id) out.set(b.node.id, [...(out.get(b.node.id) ?? []), b.key]);
    return out;
  }, [B]);
  const isOpen = (b: MapBox) => expanded.has(b.node.key) && b.node.kids.length > 0 && b.node.level >= foldAt;
  const sel = selected && nodes.has(selected) ? selected : null;

  // ---- Find, "Needs attention", "Show all links" (as in the desktop's side panel) ----
  const [query, setQuery] = useState('');
  const [jump, setJump] = useState(-1);
  const [attentionOpen, setAttentionOpen] = useState(false);
  const q = foldText(query.trim());
  const matches = useMemo(() => mapMatches(nodes.values(), q, nd), [nodes, q, built.model, base]);
  const matchKeys = useMemo(() => new Set(matches.map((n) => n.key)), [matches]);
  // Notes on this view (folded ones included): the attention lists and their totals.
  const viewNotes = useMemo(() => [...nodes.values()].filter((n) => n.kind === 'note' && nd(n.id)).map((n) => ({ t: n, d: nd(n.id)! })),
    [nodes, built.model, base]);
  const lists = useMemo(() => attentionLists(viewNotes, (x) => x.d), [viewNotes]);
  const allPairs = useMemo(() => (allLinks ? mapLinkPairs(boxesOfNote, nd, (a, b) => B.get(a)?.from === b || B.get(b)?.from === a) : []),
    [allLinks, B, boxesOfNote, built.model, base]);

  // ---- camera: `live` moves the nodes at once (also mid-gesture); `cam` follows when it ends ----
  const live = useRef<MapCam>(cam);
  const anim = useRef({ x: new Animated.Value(0), y: new Animated.Value(0), k: new Animated.Value(1) }).current;
  const setLive = (c: MapCam) => { live.current = c; anim.x.setValue(c.x); anim.y.setValue(c.y); anim.k.setValue(c.k); };
  const place = (c: MapCam) => { setLive(c); setCam(c); };
  const userMoved = useRef(false);
  const fitPending = useRef(true);
  // An unfolded "+N" stays where it was on screen while the map re-packs around it.
  const anchor = useRef<{ key: string; sx: number; sy: number } | null>(null);
  const glide = useRef({ frame: 0, target: 1, x: 0, y: 0, at: 0 });
  const stopGlide = () => {
    const g = glide.current;
    if (!g.frame) return;
    cancelAnimationFrame(g.frame);
    g.frame = 0;
    setCam(live.current);
  };
  useEffect(() => () => cancelAnimationFrame(glide.current.frame), []);
  // A double tap on empty map: zoom in twice as close around the tap, gliding (map-zoom.ts).
  const zoomGlide = (target: number, x: number, y: number) => {
    const g = glide.current;
    Object.assign(g, { target: clampZoom(target), x, y, at: 0 });
    userMoved.current = true;
    anchor.current = null;
    const step = (now: number) => {
      g.frame = 0;
      const c = live.current;
      const k = easeZoom(c.k, g.target, g.at ? now - g.at : 16);
      g.at = now;
      setLive(zoomAt(c, k, g.x, g.y));
      if (k !== g.target) g.frame = requestAnimationFrame(step);
      else setCam(live.current);
    };
    if (!g.frame) g.frame = requestAnimationFrame(step);
  };

  // Never larger than 1 (the text stays at the app's own size); a map too big even at the
  // smallest zoom starts at its top.
  const fit = () => {
    if (!size.w) return;
    stopGlide();
    const b = layout.bounds;
    const pad = 24;
    const k = clampZoom(Math.min(1, (size.w - pad * 2) / b.w, (size.h - pad * 2) / b.h));
    const x = size.w / 2 - (b.x + b.w / 2) * k;
    const y = b.h * k > size.h - pad * 2 ? pad - b.y * k : size.h / 2 - (b.y + b.h / 2) * k;
    place({ k, x, y });
    userMoved.current = false;
    anchor.current = null;
  };
  const fitRef = useRef(fit);
  fitRef.current = fit;
  useEffect(() => { if (fitToken) fitRef.current(); }, [fitToken]);

  // Bring a node into view once the layout has it (it may sit in a branch being unfolded): to the
  // middle (Find), or only when it is off screen.
  const [reveal, setReveal] = useState<{ key: string; centre: boolean } | null>(null);
  useLayoutEffect(() => {
    if (!reveal) return;
    const b = B.get(reveal.key);
    if (!b) return;
    setReveal(null);
    const p = { x: b.side === 0 ? b.x : b.x + b.side * Math.min(b.w, 120) / 2, y: b.y };
    const c = live.current;
    const sx = c.x + p.x * c.k, sy = c.y + p.y * c.k;
    const margin = 60;
    if (!reveal.centre && sx > margin && sx < size.w - margin && sy > margin && sy < size.h - margin) return;
    stopGlide();
    place({ ...c, x: size.w / 2 - p.x * c.k, y: size.h / 2 - p.y * c.k });
    userMoved.current = true;
    anchor.current = null;
  }, [reveal, layout]);
  // Selects a node, unfolding every fold on the way to it, and brings it into view.
  const showNode = (key: string, centre: boolean) => {
    const chain: string[] = [];
    for (let p = nodes.get(key)?.parent; p; p = p.parent) chain.push(p.key);
    if (chain.some((k) => !expanded.has(k))) { anchor.current = null; setExpanded((x) => new Set([...x, ...chain])); }
    setSelected(key);
    setReveal({ key, centre });
  };
  const nextMatch = () => {
    if (!matches.length) return;
    const next = (jump + 1) % matches.length;
    setJump(next);
    showNode(matches[next].key, true);
  };

  // A new view (or scope) clears the selection and the folds and fits again once measured;
  // edits and syncs rebuild the trees but leave the camera alone.
  const viewKey = `${view.kind}:${view.kind === 'overview' ? '' : view.id}:${scope ?? ''}`;
  useEffect(() => {
    userMoved.current = false;
    fitPending.current = true;
    anchor.current = null;
    setExpanded(new Set());
    setSelected(null);
    setJump(-1);
  }, [viewKey]);
  // A view chosen elsewhere (the header's Home, the drawer) joins the history.
  useEffect(() => {
    setHistory((h) => (sameMapView(h.views[h.at], view) ? h : { views: [...h.views.slice(0, h.at + 1), view].slice(-30), at: Math.min(h.at + 1, 29) }));
  }, [viewKey]);
  useEffect(() => { if (!userMoved.current && !fitPending.current) fitRef.current(); }, [size.w, size.h]);
  useLayoutEffect(() => {
    const a = anchor.current;
    const b = a && B.get(a.key);
    if (!a || !b) return;
    const c = live.current;
    place({ ...c, x: a.sx - b.x * c.k, y: a.sy - b.y * c.k });
  }, [layout]);

  // ---- widths: labels and chips measured in a hidden layer (they place the columns) ----
  const measured = useRef(new Map<string, number>());
  const flushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onMeasure = (key: string, w: number) => {
    measured.current.set(key, w);
    if (flushTimer.current) return;
    flushTimer.current = setTimeout(() => {
      flushTimer.current = null;
      setWidths((old) => {
        let changed = false;
        for (const [k, v] of measured.current) if (Math.abs((old.get(k) ?? -1) - v) > 0.5) { changed = true; break; }
        return changed ? new Map(measured.current) : old;
      });
    }, 0);
  };
  useEffect(() => () => { if (flushTimer.current) clearTimeout(flushTimer.current); }, []);
  const widthKey = (b: MapBox) => (b.node.kind === 'note' && !(b.mode === 'root' && b.node.card) ? `l:${b.key}` : `c:${b.key}`);
  const drawable = [...B.values()].filter((b) => b.node.kind !== 'note' || dataOf(b));
  const allMeasured = drawable.every((b) => widths.has(widthKey(b)));
  useEffect(() => {
    if (allMeasured && fitPending.current && size.w && roots.length) { fitPending.current = false; fit(); }
  }, [allMeasured, layout, size.w]);
  const measureLayer = useMemo(() => drawable.map((b) => (
    <View key={b.key} style={styles.measureItem}>
      <NodeBody b={b} d={dataOf(b)} look={palette} open={isOpen(b)} onMeasure={onMeasure} />
    </View>
  )),
  // dataOf reads the models the layout was made from.
  [layout, palette, expanded, foldAt, themeVersion]);

  // ---- what a tap hits ----
  const hitTest = (x: number, y: number): { key: string; more: boolean } | null => {
    const c = live.current;
    const mx = (x - c.x) / c.k, my = (y - c.y) / c.k;
    const slopX = 8 / c.k;
    let best: { b: MapBox; score: number } | null = null;
    for (const b of drawable) {
      const r = mapBoxRect(b);
      const slopY = Math.max(4, (MIN_TARGET - r.h * c.k) / 2) / c.k;
      const dx = Math.max(r.x - mx, 0, mx - (r.x + r.w)), dy = Math.max(r.y - my, 0, my - (r.y + r.h));
      if (dx > slopX || dy > slopY) continue;
      const score = Math.hypot(dx, dy) + 0.01 * Math.abs(my - b.y);
      if (!best || score < best.score) best = { b, score };
    }
    if (!best) return null;
    const b = best.b;
    const mw = widths.get(`m:${b.key}`);
    if (mw && (b.folded || isOpen(b))) {
      // "+N" ends the label (beside the dot on the left side) or the chip.
      const r = mapBoxRect(b);
      const end = b.node.kind !== 'note' ? r.x + r.w - 8 : b.side > 0 ? b.x + b.w - 12 : b.x - 2 * b.r - MAP_GAPS.labelGap;
      const pad = 10 / c.k;
      if (mx >= end - mw - pad && mx <= end + pad) return { key: b.key, more: true };
    }
    return { key: b.key, more: false };
  };
  const focusView = (n: MapTreeNode): MapView | null => {
    if (!n.id) return null;
    const v: MapView | null = n.kind === 'note' ? { kind: 'note', id: n.id } : n.kind === 'notebook' ? { kind: 'notebook', id: n.id } : null;
    return v && !sameMapView(v, view) ? v : null;
  };
  const toggleMore = (key: string) => {
    const b = B.get(key);
    const c = live.current;
    anchor.current = b ? { key, sx: c.x + b.x * c.k, sy: c.y + b.y * c.k } : null;
    userMoved.current = true;
    setExpanded((x) => { const n = new Set(x); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  };

  // ---- gestures (the handlers read the latest render through `api`) ----
  const lastTap = useRef<{ t: number; x: number; y: number } | null>(null);
  const onTap = (x: number, y: number) => {
    const now = Date.now();
    const hit = hitTest(x, y);
    const prev = lastTap.current;
    const double = !!prev && now - prev.t < DOUBLE_TAP_MS && Math.hypot(x - prev.x, y - prev.y) < DOUBLE_TAP_SLOP;
    lastTap.current = double ? null : { t: now, x, y };
    if (double) {
      if (!hit) { zoomGlide(live.current.k * 2, x, y); return; }
      // The first tap already unfolded "+N" (it stays under the finger): no second toggle.
      if (hit.more) return;
      const n = nodes.get(hit.key);
      const v = n && !hit.more ? focusView(n) : null;
      if (v) { onView(v); return; }
    }
    if (hit?.more) toggleMore(hit.key);
    else setSelected(hit?.key ?? null);
  };
  const api = useRef({ onTap, stopGlide });
  api.current = { onTap, stopGlide };
  const pan = useMemo(() => {
    let origin = { x: 0, y: 0 };
    let base = { cam: live.current, pts: [] as { x: number; y: number }[] };
    let moved = false;
    let multi = false;
    let downAt = 0;
    const points = (e: GestureResponderEvent) => e.nativeEvent.touches.slice(0, 2).map((t) => ({ x: t.pageX - origin.x, y: t.pageY - origin.y }));
    const dist = (p: { x: number; y: number }[]) => Math.max(1, Math.hypot(p[1].x - p[0].x, p[1].y - p[0].y));
    const mid = (p: { x: number; y: number }[]) => ({ x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2 });
    const end = (tap: boolean) => {
      if (tap) api.current.onTap(base.pts[0].x, base.pts[0].y);
      else if (moved) { setCam(live.current); userMoved.current = true; anchor.current = null; }
      moved = false;
      multi = false;
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (e) => {
        // A touch on the map puts the keyboard away (Find).
        Keyboard.dismiss();
        // Touches in the area's own coordinates (the nodes take no touches: the area is the target).
        origin = { x: e.nativeEvent.pageX - e.nativeEvent.locationX, y: e.nativeEvent.pageY - e.nativeEvent.locationY };
        api.current.stopGlide();
        base = { cam: live.current, pts: points(e) };
        if (!base.pts.length) base.pts = [{ x: e.nativeEvent.locationX, y: e.nativeEvent.locationY }];
        moved = false;
        multi = base.pts.length > 1;
        downAt = Date.now();
      },
      onPanResponderMove: (e) => {
        const p = points(e);
        if (!p.length) return;
        // A finger more or less: the gesture goes on from here.
        if (p.length !== base.pts.length) { base = { cam: live.current, pts: p }; if (p.length > 1) multi = true; return; }
        const c = base.cam;
        if (p.length > 1) {
          moved = true;
          const k = clampZoom(c.k * (dist(p) / dist(base.pts)));
          const m0 = mid(base.pts), m = mid(p);
          setLive({ k, x: m.x - (m0.x - c.x) * (k / c.k), y: m.y - (m0.y - c.y) * (k / c.k) });
          return;
        }
        const dx = p[0].x - base.pts[0].x, dy = p[0].y - base.pts[0].y;
        if (!moved && Math.hypot(dx, dy) < TAP_SLOP) return;
        moved = true;
        setLive({ k: c.k, x: c.x + dx, y: c.y + dy });
      },
      onPanResponderRelease: () => end(!moved && !multi && Date.now() - downAt < 600),
      onPanResponderTerminate: () => end(false),
    });
  }, []);

  // ---- Back: the card, then the previous view, then the map closes. Registered once, so a note
  // opened over the map (or the drawer) gets Back first. ----
  const back = useRef(() => {});
  back.current = () => {
    if (sel) { setSelected(null); return; }
    const v = history.views[history.at - 1];
    if (v) { setHistory((h) => ({ ...h, at: h.at - 1 })); onView(v); return; }
    onClose();
  };
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { back.current(); return true; });
    return () => sub.remove();
  }, []);

  // ---- drawing ----
  const selNode = sel ? nodes.get(sel) ?? null : null;
  const selData = selNode?.kind === 'note' ? nd(selNode.id) : undefined;
  const linkedIds = useMemo(() => new Set([...(selData?.out ?? []), ...(selData?.inn ?? [])]), [selData]);
  const focusSet = useMemo(() => (selNode ? mapFocusSet(selNode, linkedIds, (id) => boxesOfNote.get(id)) : null), [selNode, linkedIds, boxesOfNote]);
  const isTree = (a: string, b: string) => B.get(a)?.from === b || B.get(b)?.from === a;

  const { tint, mix } = palette;
  // Line widths: thinner when zoomed in, never invisible far out (map units).
  const stroke = (w: number) => (w * Math.max(0.6, Math.min(1.5, cam.k))) / cam.k;
  const lines = useMemo(() => {
    const out: React.ReactNode[] = [];
    for (const b of B.values()) {
      const p = b.from ? B.get(b.from) : undefined;
      if (!p) continue;
      if (b.link === 'top') { out.push(<Path key={`t${b.key}`} d={mapTreePath(p, b)} stroke={mix(tint(0), 45)} strokeWidth={stroke(1.25)} fill="none" />); continue; }
      const st = mapLevelStyle(b.node.level);
      const hot = !focusSet || (focusSet.has(b.key) && focusSet.has(p.key));
      out.push(
        <Path key={`f${b.key}`} d={mapTreePath(p, b)} fill="none" stroke={mix(tint(b.node.tint), b.node.level <= 1 ? 45 : 35)}
          strokeWidth={stroke(b.node.level <= 1 ? 1.25 : 1)} strokeOpacity={(hot ? 1 : 0.35) * Math.min(1, st.opacity + 0.1)} />,
      );
    }
    // The selected note's other links: out solid with an arrow, in dashed.
    const link = (from: string, to: string, dashed: boolean) => {
      const A = B.get(from), Z = B.get(to);
      if (!A || !Z) return;
      const path = mapLinkPath(A, Z);
      const opacity = dashed ? 0.45 : 0.6;
      out.push(
        <Path key={`h${from}>${to}`} d={path.line} fill="none" stroke={T.primary} strokeWidth={stroke(1.25)} strokeOpacity={opacity} strokeDasharray={dashed ? [4, 3] : undefined} />,
        <Path key={`a${from}>${to}`} d={path.head} fill={T.primary} fillOpacity={opacity} />,
      );
    };
    const from = selNode?.kind === 'note' && selData && B.has(selNode.key) ? selNode.key : null;
    // "Show all links": the rest faintly (the selected note's own links are drawn below, stronger).
    for (const x of allPairs) {
      if (x.from === from || x.to === from) continue;
      const A = B.get(x.from), Z = B.get(x.to);
      if (!A || !Z) continue;
      const path = mapLinkPath(A, Z);
      const opacity = selNode ? 0.1 : 0.2;
      out.push(
        <Path key={`l${x.from}>${x.to}`} d={path.line} fill="none" stroke={T.primary} strokeWidth={stroke(1)} strokeOpacity={opacity} />,
        <Path key={`m${x.from}>${x.to}`} d={path.head} fill={T.primary} fillOpacity={opacity} />,
      );
      if (x.both) out.push(<Path key={`n${x.from}>${x.to}`} d={path.tail} fill={T.primary} fillOpacity={opacity} />);
    }
    if (from && selData) {
      for (const id of selData.out) for (const k of boxesOfNote.get(id) ?? []) if (k !== from && !isTree(from, k)) link(from, k, false);
      for (const id of selData.inn) {
        if (selData.out.includes(id)) continue;
        for (const k of boxesOfNote.get(id) ?? []) if (k !== from && !isTree(from, k)) link(k, from, true);
      }
    }
    return out;
  }, [B, focusSet, selNode, selData, boxesOfNote, allPairs, palette, cam.k, themeVersion]);

  const nodeEls = useMemo(() => drawable.map((b) => {
    const n = b.node;
    const d = dataOf(b);
    const card = b.mode === 'root' && !!n.card;
    const dim = (!!focusSet && !focusSet.has(n.key)) || (!!q && !matchKeys.has(n.key));
    const st = mapLevelStyle(n.level);
    const rootChip = b.mode === 'root' || b.link === 'top';
    const opacity = card ? (dim && !(n.id && linkedIds.has(n.id)) ? 0.5 : 1)
      : n.kind === 'note' ? (dim ? 0.3 : 1) * st.opacity
        : (dim ? 0.3 : 1) * (rootChip ? 1 : n.kind === 'archived' ? 0.8 : st.opacity);
    // A note's row is 6 narrower than its box (the label's padding past its end).
    const w = (n.kind === 'note' && !card ? b.w - 6 : b.w) + 1;
    const left = b.side > 0 ? b.x : b.side < 0 ? b.x - w : b.x - w / 2;
    return (
      <View key={n.key} style={{
        position: 'absolute', left, top: b.y - b.h / 2, width: w, height: b.h, opacity,
        flexDirection: b.side < 0 ? 'row-reverse' : 'row', alignItems: 'center', justifyContent: b.side === 0 ? 'center' : 'flex-start',
      }}>
        <NodeBody b={b} d={d} look={palette} open={isOpen(b)} sel={n.key === sel} />
      </View>
    );
  }),
  // dataOf reads the models the layout was made from.
  [layout, palette, expanded, foldAt, sel, focusSet, linkedIds, q, matchKeys, themeVersion]);

  // The lines: the map area plus a margin, scaled back to screen size inside the moving layer.
  const margin = { x: PixelRatio.roundToNearestPixel(size.w * LINE_MARGIN), y: PixelRatio.roundToNearestPixel(size.h * LINE_MARGIN) };
  const lineLayer = size.w > 0 && (
    <Svg
      width={size.w + margin.x * 2}
      height={size.h + margin.y * 2}
      style={{
        position: 'absolute', left: (-margin.x - cam.x) / cam.k, top: (-margin.y - cam.y) / cam.k,
        transform: [{ scale: 1 / cam.k }], transformOrigin: 'left top',
      }}
    >
      <G transform={`translate(${cam.x + margin.x} ${cam.y + margin.y}) scale(${cam.k})`}>{lines}</G>
    </Svg>
  );

  let body: React.ReactNode;
  if (!ready) body = <Text style={styles.empty}>Preparing the map…</Text>;
  else if (!roots.length) {
    body = <Text style={styles.empty}>{view.kind !== 'overview' ? 'This is not available for the map.' : scope ? 'No notes in this notebook to show on the map.' : 'Nothing to show on the map.'}</Text>;
  } else {
    body = (
      <>
        <View pointerEvents="none" style={styles.measureLayer}>{measureLayer}</View>
        <Animated.View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, { opacity: allMeasured ? 1 : 0, transformOrigin: 'left top', transform: [{ translateX: anim.x }, { translateY: anim.y }, { scale: anim.k }] }]}
        >
          {lineLayer}
          {nodeEls}
        </Animated.View>
      </>
    );
  }

  // ---- the card of the selected note or notebook: at the bottom, or at the top while the node
  // sits in the lower half (it never covers the node it was opened for) ----
  let card: React.ReactNode = null;
  const selBox = sel ? B.get(sel) : undefined;
  const cardStyle = [styles.card, selBox && cam.y + selBox.y * cam.k > size.h * 0.5 ? { top: 12 } : { bottom: 16 }];
  const cardNotebook = selNode && (selNode.kind === 'notebook' || selNode.kind === 'archived') ? selNode.id : null;
  if (selNode && selData) {
    const text = mapNoteCard(vault, selData);
    const v = focusView(selNode);
    card = (
      <View style={cardStyle} onStartShouldSetResponder={() => true}>
        <Text style={styles.cardTitle} numberOfLines={2}>{selNode.label}</Text>
        <Text style={styles.cardMuted} numberOfLines={1}>{text.notebook}</Text>
        {badgesOf(selData, true).length > 0 ? <View style={{ flexDirection: 'row', marginTop: 2 }}><Badges d={selData} look={palette} /></View> : null}
        {text.excerpt ? <Text style={styles.cardText} numberOfLines={3}>{text.excerpt}</Text> : null}
        <View style={styles.cardButtons}>
          <TouchableOpacity style={styles.primaryBtn} onPress={() => onOpen(selData.id)} accessibilityLabel="Open the note">
            <Text style={styles.primaryText}>Open</Text>
          </TouchableOpacity>
          {v ? <FocusButton onPress={() => onView(v)} /> : null}
        </View>
      </View>
    );
  } else if (selNode && cardNotebook) {
    const v = focusView(selNode);
    card = (
      <View style={cardStyle} onStartShouldSetResponder={() => true}>
        <Text style={styles.cardTitle} numberOfLines={2}>{selNode.label}</Text>
        <Text style={styles.cardMuted}>
          {vault.notebookPath(cardNotebook).join(' / ')}
          {selNode.kind === 'archived' ? ` · ${plural(selNode.count, 'archived note')}, not on the map` : ` · ${plural(selNode.count, 'note')}`}
        </Text>
        <View style={styles.cardButtons}>
          <TouchableOpacity style={styles.primaryBtn} onPress={() => onOpenNotebook(cardNotebook)} accessibilityLabel="Show this notebook's notes">
            <Text style={styles.primaryText}>Show notes</Text>
          </TouchableOpacity>
          {v ? <FocusButton onPress={() => onView(v)} /> : null}
        </View>
      </View>
    );
  }

  const findBar = (
    <View style={styles.findRow}>
      <View style={styles.find}>
        <Icon path={mdiMagnify} size={20} color={T.on_surface_variant} />
        <TextInput
          value={query}
          onChangeText={(text) => { setQuery(text); setJump(-1); }}
          placeholder="Find on the map"
          placeholderTextColor={T.on_surface_variant}
          returnKeyType="search"
          submitBehavior="submit"
          onSubmitEditing={nextMatch}
          style={styles.findInput}
        />
        {q ? <Text style={styles.findCount}>{matches.length === 0 ? 'none' : jump >= 0 ? `${jump + 1} / ${matches.length}` : matches.length}</Text> : null}
        {matches.length ? (
          <TouchableOpacity onPress={nextMatch} hitSlop={8} accessibilityLabel="Next match">
            <Icon path={mdiChevronDown} size={22} color={T.on_surface_variant} />
          </TouchableOpacity>
        ) : null}
        {query ? (
          <TouchableOpacity onPress={() => { setQuery(''); setJump(-1); }} hitSlop={10} accessibilityLabel="Clear search">
            <Icon path={mdiClose} size={20} color={T.on_surface_variant} />
          </TouchableOpacity>
        ) : null}
      </View>
      <TouchableOpacity style={styles.attentionBtn} onPress={() => { Keyboard.dismiss(); setAttentionOpen(true); }} accessibilityLabel="Needs attention">
        <Icon path={mdiFormatListChecks} size={20} color={T.on_surface_variant} />
        <Text style={styles.attentionBtnText}>{lists.attention.length}</Text>
      </TouchableOpacity>
    </View>
  );

  return (
    <View style={styles.root}>
      {findBar}
      <View
        style={styles.area}
        onLayout={(e: LayoutChangeEvent) => setSize({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}
        {...pan.panHandlers}
      >
        {body}
      </View>
      {card}
      {attentionOpen ? (
        <AttentionSheet
          lists={lists}
          total={viewNotes.length}
          repeated={repeatedLabels(viewNotes.map((x) => x.t))}
          look={palette}
          staleDays={staleDays}
          onStaleDays={onStaleDays}
          onPick={(key) => { setAttentionOpen(false); showNode(key, false); }}
          onClose={() => setAttentionOpen(false)}
        />
      ) : null}
    </View>
  );
}

type ViewNote = { t: MapTreeNode; d: MapNode };

// "Needs attention" and "Nothing open" (the desktop panel's lists) in a bottom sheet like Sheet.tsx:
// the totals, the "N d" switch, rows with their status badges; a tap selects the note on the map.
function AttentionSheet({ lists, total, repeated, look, staleDays, onStaleDays, onPick, onClose }: {
  lists: { attention: ViewNote[]; quiet: ViewNote[] }; total: number; repeated: ReadonlySet<string>; look: MapPalette;
  staleDays: number; onStaleDays: (days: number) => void; onPick: (key: string) => void; onClose: () => void;
}) {
  const totals = [...lists.attention, ...lists.quiet].reduce((t, { d }) => ({ work: t.work + d.work, verify: t.verify + d.verify, fail: t.fail + d.fail }), { work: 0, verify: 0, fail: 0 });
  type Row = { kind: 'head'; key: string; title: string; count: number } | { kind: 'note'; key: string; x: ViewNote; quiet: boolean } | { kind: 'none'; key: string };
  const rows: Row[] = [
    ...lists.attention.map((x): Row => ({ kind: 'note', key: `a:${x.t.key}`, x, quiet: false })),
    ...(lists.attention.length ? [] : [{ kind: 'none', key: 'none' } as Row]),
    ...(lists.quiet.length ? [{ kind: 'head', key: 'quiet', title: 'Nothing open', count: lists.quiet.length } as Row] : []),
    ...lists.quiet.map((x): Row => ({ kind: 'note', key: `q:${x.t.key}`, x, quiet: true })),
  ];
  return (
    <Modal transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose} />
      <View style={styles.sheet}>
        <View style={styles.handle} />
        <View style={styles.sheetTitleRow}>
          <Text style={styles.sheetTitle} numberOfLines={1}>Needs attention</Text>
          <TouchableOpacity style={styles.staleSwitch} onPress={() => onStaleDays(nextStaleDays(staleDays))}
            accessibilityLabel={`Notes not edited for over ${staleDays} days are dimmed and show their age. Tap for ${nextStaleDays(staleDays)} days`}>
            <Text style={styles.staleSwitchText}>{staleDays} d</Text>
          </TouchableOpacity>
          <Text style={styles.sheetCount}>{lists.attention.length}</Text>
        </View>
        <Text style={styles.sheetTotals}>
          {plural(total, 'note')} · {totals.work} open · {totals.verify} to verify{totals.fail > 0 ? ` · ${totals.fail} failed` : ''}
        </Text>
        <FlatList
          style={{ maxHeight: 460 }}
          data={rows}
          keyExtractor={(r) => r.key}
          renderItem={({ item: r }) => {
            if (r.kind === 'none') return <Text style={styles.sheetEmpty}>Nothing open here</Text>;
            if (r.kind === 'head') {
              return (
                <View style={styles.sectionRow}>
                  <Text style={styles.sectionText} numberOfLines={1}>{r.title}</Text>
                  <Text style={styles.sectionCount}>{r.count}</Text>
                </View>
              );
            }
            const { t, d } = r.x;
            const muted = r.quiet || d.stale;
            return (
              <TouchableOpacity style={styles.sheetRow} onPress={() => onPick(t.key)}>
                <Text style={[styles.sheetRowTitle, muted && { color: T.on_surface_variant }]} numberOfLines={1}>
                  {d.title || 'Untitled'}
                  {repeated.has(t.label) && t.parent ? <Text style={styles.sheetRowParent}> · {rowParentLabel(t)}</Text> : null}
                </Text>
                <Badges d={d} look={look} />
              </TouchableOpacity>
            );
          }}
        />
      </View>
    </Modal>
  );
}

function FocusButton({ onPress }: { onPress: () => void }) {
  return (
    <TouchableOpacity style={styles.textBtn} onPress={onPress} accessibilityLabel="Show only this on the map">
      <Icon path={mdiTarget} size={18} color={T.on_surface} />
      <Text style={styles.textBtnLabel}>Focus</Text>
    </TouchableOpacity>
  );
}

function Badges({ d, look }: { d: MapNode; look: MapPalette }) {
  const list = badgesOf(d, true);
  if (!list.length) return null;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      {list.map((b) => {
        if (b.kind === 'work') return <View key={b.kind} style={styles.badge}><Icon path={mdiCheckboxBlankOutline} size={12} color={T.on_surface_variant} /><Text style={styles.badgeText}>{b.text}</Text></View>;
        if (b.kind === 'verify') return <View key={b.kind} style={[styles.badge, styles.badgeChip, { backgroundColor: T.primary_container }]}><Icon path={mdiCheck} size={12} color={T.on_primary_container} /><Text style={[styles.badgeText, { color: T.on_primary_container }]}>{b.text}</Text></View>;
        if (b.kind === 'fail') return <View key={b.kind} style={[styles.badge, styles.badgeChip, { backgroundColor: look.mix(T.error, 16) }]}><Icon path={mdiCloseCircleOutline} size={12} color={T.error} /><Text style={[styles.badgeText, { color: T.error }]}>{b.text}</Text></View>;
        return <Text key={b.kind} style={[styles.badgeText, { fontWeight: '400' }]}>{b.text}</Text>;
      })}
    </View>
  );
}

// What a node shows (positioned by MapScreen). `onMeasure`: the copy in the hidden layer whose
// widths place the layout (`l:` a note's label, `c:` a chip or card, `m:` its "+N").
function NodeBody({ b, d, look, open, sel = false, onMeasure }: {
  b: MapBox; d?: MapNode; look: MapPalette; open: boolean; sel?: boolean; onMeasure?: (key: string, w: number) => void;
}) {
  const n = b.node;
  const { tint, mix } = look;
  const measure = (prefix: string) => (onMeasure ? (e: LayoutChangeEvent) => onMeasure(`${prefix}:${n.key}`, e.nativeEvent.layout.width) : undefined);
  const more = b.folded || open ? (
    <View onLayout={measure('m')} style={[styles.more, open && { paddingLeft: 3, backgroundColor: T.secondary_container }]}>
      {open ? <Icon path={mdiChevronUp} size={13} color={T.on_secondary_container} /> : null}
      <Text style={[styles.moreText, open && { color: T.on_secondary_container }]}>{open ? n.count : `+${b.folded}`}</Text>
    </View>
  ) : null;
  const ring = sel ? <View style={styles.selRing} /> : null;

  if (b.mode === 'root' && n.card) {
    return (
      <View onLayout={measure('c')} style={[styles.rootCard, { height: b.h }]}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: 268 }}>
          <Text style={styles.rootCardTitle} numberOfLines={1}>{n.label}</Text>
          {d ? <Badges d={d} look={look} /> : null}
        </View>
        <Text style={styles.rootCardSub} numberOfLines={1}>{n.sub}</Text>
        {ring}
      </View>
    );
  }

  if (n.kind === 'note') {
    if (!d) return null;
    const st = mapLevelStyle(n.level);
    const muted = st.muted || d.stale;
    const label = (
      <View onLayout={measure('l')} style={[styles.label, sel && { backgroundColor: T.surface_container_high }]}>
        <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: st.font, color: muted && !sel ? T.on_surface_variant : T.on_surface }}>{n.label}</Text>
        <Badges d={d} look={look} />
        {more}
      </View>
    );
    if (onMeasure) return label;
    const t = tint(n.tint);
    const colour = n.level <= 1 ? (d.stale ? mix(t, 55) : t) : mix(t, n.level === 2 ? 75 : 60);
    return (
      <View style={{ flexDirection: b.side < 0 ? 'row-reverse' : 'row', alignItems: 'center', gap: MAP_GAPS.labelGap }}>
        <View style={{ width: b.r * 2, height: b.r * 2, borderRadius: b.r, backgroundColor: colour }}>
          {sel ? <View style={[styles.dotRing, { left: -3.5, top: -3.5, width: b.r * 2 + 7, height: b.r * 2 + 7, borderRadius: b.r + 3.5 }]} /> : null}
        </View>
        {label}
      </View>
    );
  }

  const root = b.mode === 'root' || b.link === 'top';
  const icon = n.kind === 'archived' ? mdiArchiveOutline : n.kind === 'notebook' ? mdiBookOutline : null;
  return (
    <View onLayout={measure('c')} style={[styles.chip, {
      height: root ? 30 : mapChipH(n),
      paddingLeft: root ? 10 : n.kind === 'group' ? 8 : 7, paddingRight: root ? 12 : n.kind === 'group' ? 10 : 8,
      backgroundColor: root ? T.secondary_container : T.surface_container_high,
    }]}>
      {icon ? <Icon path={icon} size={root ? 15 : 13} color={root ? T.on_secondary_container : n.kind === 'archived' ? T.on_surface_variant : tint(n.tint)} />
        : <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: tint(n.tint) }} />}
      <Text numberOfLines={1} style={{
        maxWidth: 240, fontSize: root ? 13 : n.level <= 1 || n.kind === 'group' ? 12 : 11.5, fontWeight: root ? '600' : '400',
        color: root ? T.on_secondary_container : n.kind === 'archived' ? T.on_surface_variant : T.on_surface,
      }}>{n.label}</Text>
      <Text style={{ fontSize: root ? 13 : n.level <= 1 || n.kind === 'group' ? 12 : 11.5, color: root ? T.on_secondary_container : T.on_surface_variant, opacity: root ? 0.75 : 1 }}>
        {n.kind === 'archived' ? `${n.count} archived` : String(n.count)}
      </Text>
      {more}
      {ring}
    </View>
  );
}

const styles = themed(() => StyleSheet.create({
  root: { flex: 1 },
  // The list screen's search field (NotesScreen `search`), with the attention button beside it.
  findRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 16, marginVertical: 8 },
  find: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, height: 48, borderRadius: 24, backgroundColor: T.surface_container_high },
  findInput: { flex: 1, color: T.on_surface, fontSize: 16 },
  findCount: { fontSize: 12, color: T.on_surface_variant },
  attentionBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 48, paddingHorizontal: 14, borderRadius: 24, backgroundColor: T.surface_container_high },
  attentionBtnText: { fontSize: 14, fontWeight: '500', color: T.on_surface_variant },
  // Sheet.tsx's look.
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)' },
  sheet: { backgroundColor: T.surface_container_high, borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingBottom: 28, paddingHorizontal: 8 },
  handle: { width: 48, height: 5, borderRadius: 3, backgroundColor: T.outline, opacity: 0.6, alignSelf: 'center', marginTop: 10, marginBottom: 6 },
  sheetTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, paddingTop: 10 },
  sheetTitle: { flex: 1, fontSize: 18, fontWeight: 'bold', color: T.on_surface },
  sheetCount: { fontSize: 14, color: T.on_surface_variant },
  staleSwitch: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8, backgroundColor: T.surface_container_highest },
  staleSwitchText: { fontSize: 13, fontWeight: '500', color: T.on_surface_variant },
  sheetTotals: { fontSize: 13, color: T.on_surface_variant, paddingHorizontal: 16, paddingTop: 2, paddingBottom: 8 },
  sheetEmpty: { fontSize: 14, color: T.on_surface_variant, paddingHorizontal: 16, paddingVertical: 10 },
  sheetRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, minHeight: 48, borderRadius: 12 },
  sheetRowTitle: { flex: 1, fontSize: 16, color: T.on_surface },
  sheetRowParent: { fontSize: 13, color: T.on_surface_variant },
  // The list screen's section headers (NotesScreen `sectionRow`).
  sectionRow: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 16, paddingTop: 16, paddingBottom: 8 },
  sectionText: { flex: 1, color: T.primary, fontSize: 12, fontWeight: 'bold', letterSpacing: 0.6, textTransform: 'uppercase' },
  sectionCount: { color: T.on_surface_variant, fontSize: 12 },
  area: { flex: 1, overflow: 'hidden', backgroundColor: T.background },
  empty: { color: T.on_surface_variant, textAlign: 'center', marginTop: 48, paddingHorizontal: 24 },
  measureLayer: { position: 'absolute', left: 0, top: 0, width: 4000, height: 0, opacity: 0 },
  measureItem: { position: 'absolute', left: 0, top: 0, flexDirection: 'row', alignItems: 'center' },
  label: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 6, paddingVertical: 2, marginHorizontal: -6, borderRadius: 6, maxWidth: 260 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: 8 },
  rootCard: { maxWidth: 300, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16, borderRadius: 8, backgroundColor: T.secondary_container },
  rootCardTitle: { flexShrink: 1, fontSize: 14, fontWeight: '600', color: T.on_secondary_container },
  rootCardSub: { fontSize: 12, color: T.on_secondary_container, opacity: 0.75 },
  selRing: { position: 'absolute', left: -3, top: -3, right: -3, bottom: -3, borderRadius: 10, borderWidth: 2, borderColor: T.primary },
  dotRing: { position: 'absolute', borderWidth: 1.5, borderColor: T.primary },
  more: { flexDirection: 'row', alignItems: 'center', gap: 2, height: 18, paddingHorizontal: 6, borderRadius: 6, backgroundColor: T.surface_container_high },
  moreText: { fontSize: 11, fontWeight: '500', color: T.on_surface_variant },
  badge: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  badgeChip: { height: 18, paddingLeft: 4, paddingRight: 6, borderRadius: 6 },
  badgeText: { fontSize: 11, fontWeight: '500', color: T.on_surface_variant },
  card: {
    position: 'absolute', left: 12, right: 12, padding: 16, gap: 4, borderRadius: 16,
    backgroundColor: T.surface_container_high, elevation: 4,
  },
  cardTitle: { fontSize: 17, fontWeight: 'bold', color: T.on_surface },
  cardMuted: { fontSize: 13, color: T.on_surface_variant },
  cardText: { fontSize: 14, lineHeight: 20, color: T.on_surface_variant, marginTop: 4 },
  cardButtons: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10 },
  primaryBtn: { paddingHorizontal: 20, paddingVertical: 9, borderRadius: 999, backgroundColor: T.primary },
  primaryText: { fontSize: 14, fontWeight: '600', color: T.on_primary },
  textBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 9, borderRadius: 999 },
  textBtnLabel: { fontSize: 14, color: T.on_surface },
}));
