// The Map view's wheel / pinch zoom glide (NoteMap.tsx). Pure.

// The drawn zoom eases toward the target zoom of the wheel (or pinch) with this time constant
// (ms): a wheel click (x1.29 at once) becomes a short glide instead of a jump, while touchpad
// steps barely lag.
export const ZOOM_EASE = 50;
// Closer than this (log of the zoom ratio), the glide snaps onto its target.
export const ZOOM_SNAP = 0.005;
// A slow frame advances the glide by at most this much time: it catches up over the next
// frames instead of jumping.
const MAX_STEP_MS = 33;

// The drawn zoom after `dt` ms of gliding from `k` toward `target` (exponential, in log space).
export const easeZoom = (k: number, target: number, dt: number) => {
  const d = Math.log(target / k);
  if (Math.abs(d) < ZOOM_SNAP) return target;
  return k * Math.exp(d * (1 - Math.exp(-Math.min(MAX_STEP_MS, Math.max(0, dt)) / ZOOM_EASE)));
};
