// Hover with hysteresis for the Map view (NoteMap.tsx): a sweep of the mouse across the map
// must not dim and undim everything on every node it crosses.
//  - A hover starts once the pointer has stayed on a node for HOVER_ENTER_MS.
//  - From one hovered node to another (directly or across a gap): at once, the map stays dimmed
//    and only the highlighted node changes.
//  - Leaving clears it after HOVER_LEAVE_MS, unless the pointer reaches a node first.
export const HOVER_ENTER_MS = 40;
export const HOVER_LEAVE_MS = 200;

export interface HoverDelay {
  // The pointer is on this node now (null = on no node). Repeated calls with the same key keep
  // the running timer.
  point: (key: string | null) => void;
  // Clears the hover at once (a new view).
  clear: () => void;
  dispose: () => void;
}

export const createHoverDelay = (apply: (key: string | null) => void): HoverDelay => {
  let active: string | null = null;
  let pending: string | null | undefined;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    pending = undefined;
  };
  const set = (key: string | null) => {
    cancel();
    if (key === active) return;
    active = key;
    apply(key);
  };
  return {
    point: (key) => {
      if (key === active) { cancel(); return; }
      if (key === pending) return;
      cancel();
      if (key === null && active === null) return;
      if (key !== null && active !== null) { set(key); return; }
      pending = key;
      timer = setTimeout(() => set(key), key === null ? HOVER_LEAVE_MS : HOVER_ENTER_MS);
    },
    clear: () => set(null),
    dispose: cancel,
  };
};
