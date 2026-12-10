import { describe, it, expect } from 'vitest';
import { easeZoom, ZOOM_SNAP } from './map-zoom';

describe('map zoom glide', () => {
  it('spreads a wheel click over several frames instead of one jump', () => {
    const target = 1.29;
    let k = 1;
    const ratios: number[] = [];
    for (let i = 0; i < 40 && k !== target; i++) {
      const next = easeZoom(k, target, 16);
      ratios.push(next / k);
      k = next;
    }
    expect(k).toBe(target);
    expect(Math.max(...ratios)).toBeLessThan(1.08);
    expect(ratios.length).toBeGreaterThan(5);
    expect(ratios.length).toBeLessThan(20);
  });

  it('never overshoots, zooming in or out', () => {
    for (const target of [0.3, 3]) {
      let k = 1;
      for (let i = 0; i < 60; i++) {
        const next = easeZoom(k, target, 16);
        expect(Math.abs(Math.log(target / next))).toBeLessThanOrEqual(Math.abs(Math.log(target / k)));
        k = next;
      }
      expect(k).toBe(target);
    }
  });

  it('lets a slow frame move only as far as a 33 ms one, and snaps when close', () => {
    expect(easeZoom(1, 2, 500)).toBeCloseTo(easeZoom(1, 2, 33), 10);
    expect(easeZoom(1, 2, -5)).toBe(1);
    expect(easeZoom(1, Math.exp(ZOOM_SNAP / 2), 16)).toBe(Math.exp(ZOOM_SNAP / 2));
  });
});
