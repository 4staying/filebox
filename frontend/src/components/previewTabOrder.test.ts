import { describe, expect, it } from 'vitest';
import { projectTab } from './previewTabOrder';

describe('preview tab drag geometry', () => {
  const slots = [
    { left: 0, right: 200 }, { left: 200, right: 320 },
    { left: 320, right: 500 }, { left: 500, right: 620 },
  ];

  it('keeps the grab offset constant between slot changes and clamps at both ends', () => {
    for (const start of [201, 258, 319]) {
      expect(projectTab(slots, 1, start, start + 5)).toEqual({ index: 1, dx: 5 });
      expect(projectTab(slots, 1, start, start + 50)).toEqual({ index: 2, dx: 50 });
      expect(projectTab(slots, 1, start, start + 300)).toEqual({ index: 3, dx: 300 });
      expect(projectTab(slots, 1, start, 900)).toEqual({ index: 3, dx: 300 });
      expect(projectTab(slots, 1, start, -20)).toEqual({ index: 0, dx: -200 });
    }
  });

  it('accepts a short pull in either direction but does not alternate while settling', () => {
    // A compact title leaves just the close button on the right. The
    // distance from its text centre to 63% of the tab is about 30px.
    expect(projectTab(slots, 0, 88, 118).index).toBe(1);
    expect(projectTab(slots, 0, 82, 125).index).toBe(1);
    expect(projectTab(slots, 0, 82, 111, 1).index).toBe(1);
    expect(projectTab(slots, 0, 82, 83, 1).index).toBe(0);
    expect(projectTab(slots, 2, 412, 369).index).toBe(1);
    expect(projectTab(slots, 2, 412, 412, 1).index).toBe(2);
  });

  it('uses the moving edge at the next midpoint and tolerates a small reversal', () => {
    // Grab the first tab 150px from the left. Moving its right edge to
    // 410px reaches the centre of the third tab before the pointer does.
    expect(projectTab(slots, 0, 150, 359).index).toBe(1);
    expect(projectTab(slots, 0, 150, 361).index).toBe(2);
    expect(projectTab(slots, 0, 150, 359, 2).index).toBe(2);
    expect(projectTab(slots, 0, 150, 350, 2).index).toBe(1);
  });

  it('holds a lone tab still without introducing a second slot', () => {
    expect(projectTab(slots.slice(0, 1), 0, 80, 480)).toEqual({ index: 0, dx: 0 });
  });
});
