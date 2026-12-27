import { describe, expect, it } from 'vitest';
import { ReadingStore, compactReading, type ViewerState } from './reading';

const at = (page: number): ViewerState => ({ kind: 'pdf', page, fraction: 0.25, left: 0.1, zoom: 1.25 });

describe('reading positions', () => {
  it('copies an immutable initial position and rejects stale writes after eviction and close', () => {
    const store = new ReadingStore();
    const first = { capture: () => at(5) };
    const detach = store.attach('left', 'main', first);
    store.restore('right', store.snapshot('left'));
    expect(store.snapshot('right')?.main).toEqual(at(5));
    const second = {};
    store.attach('right', 'main', second);
    store.save('right', 'main', second, at(37));
    const newer = {};
    store.attach('left', 'main', newer);
    store.save('left', 'main', newer, at(9));
    detach();
    store.save('left', 'main', first, at(1));
    expect(store.snapshot('left')?.main).toEqual(at(9));
    expect(store.snapshot('right')?.main).toEqual(at(37));
    store.remove('right');
    store.save('right', 'main', second, at(11));
    expect(store.snapshot('right')).toBeUndefined();
    store.clear();
    store.save('left', 'main', newer, at(11));
    expect(store.snapshot('left')).toBeUndefined();
  });

  it('isolates Office outputs and preserves anchors without sheet labels', () => {
    const store = new ReadingStore();
    store.attach('a', 'main', { capture: () => ({ kind: 'office', sheet: 2, label: 'secret' }) });
    store.attach('a', 'output:1', { capture: () => at(7) })();
    store.attach('a', 'output:2', { capture: () => at(20) })();
    expect(compactReading(store.snapshot('a'))).toEqual({
      main: { kind: 'office', sheet: 2 },
      'output:1': at(7), 'output:2': at(20),
    });
  });

  it('remaps output positions by worksheet name when a refreshed conversion changes order', () => {
    const store = new ReadingStore();
    const mount = {};
    store.attach('workbook', 'main', mount);
    store.save('workbook', 'main', mount, { kind: 'office', sheet: 0, labels: ['One', 'Two'] });
    store.attach('workbook', 'output:0', { capture: () => at(3) })();
    store.attach('workbook', 'output:1', { capture: () => at(17) })();
    store.save('workbook', 'main', mount, { kind: 'office', sheet: 2, labels: ['Two', 'New', 'One'] });
    expect(compactReading(store.snapshot('workbook'))).toEqual({
      main: { kind: 'office', sheet: 2 }, 'output:0': at(17), 'output:2': at(3),
    });
  });

  it('whitelists numeric positions and strips editor internals and HTML sessions', () => {
    const main = { kind: 'monaco', line: 8, wrap: true };
    expect(compactReading({
      main: { ...main, version: 38, viewState: { cursor: 'private' } },
      'output:1': at(8),
    })).toEqual({ main });
    expect(compactReading({ main: { kind: 'html', opened: true } })).toBeUndefined();
    for (const bad of [
      null, [], { main: at(0) }, { main: at(Infinity) },
      { main: { ...at(1), fraction: NaN } }, { main: { ...at(37), zoom: 10 } },
      { main: { kind: 'csv', outer: { top: 0, left: 0 }, view: 'invalid' } },
      { main: { kind: 'office', sheet: '../' } },
    ]) expect(compactReading(bad)).toBeUndefined();
  });
});
