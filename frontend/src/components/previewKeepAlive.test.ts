import { describe, expect, it } from 'vitest';
import {
  MAX_DOM_PARKED,
  keepAliveParkStyle,
  keepAliveStrategyForExt,
  keepAliveStrategyForPath,
  needsDomPark,
  selectDomParkTabIds,
} from './previewKeepAlive';

describe('keepAliveStrategy', () => {
  it('parks HTML / ipynb / PDF / Office in the DOM (expensive or sessionful)', () => {
    expect(keepAliveStrategyForExt('html')).toBe('dom-park');
    expect(keepAliveStrategyForExt('htm')).toBe('dom-park');
    expect(keepAliveStrategyForExt('ipynb')).toBe('dom-park');
    expect(keepAliveStrategyForExt('pdf')).toBe('dom-park');
    expect(keepAliveStrategyForExt('docx')).toBe('dom-park');
    expect(keepAliveStrategyForExt('xlsx')).toBe('dom-park');
    expect(keepAliveStrategyForExt('pptx')).toBe('dom-park');
    expect(needsDomPark('/docs/report.pdf')).toBe(true);
    expect(needsDomPark('/site/index.html')).toBe(true);
    expect(needsDomPark('/nb/analysis.ipynb')).toBe(true);
  });

  it('uses state restore for light viewers (image / code / md / csv)', () => {
    expect(keepAliveStrategyForExt('png')).toBe('state');
    expect(keepAliveStrategyForExt('jpg')).toBe('state');
    expect(keepAliveStrategyForExt('ts')).toBe('state');
    expect(keepAliveStrategyForExt('py')).toBe('state');
    expect(keepAliveStrategyForExt('qmd')).toBe('state');
    expect(keepAliveStrategyForExt('rmd')).toBe('state');
    expect(keepAliveStrategyForExt('md')).toBe('state');
    expect(keepAliveStrategyForExt('csv')).toBe('state');
    expect(keepAliveStrategyForExt('tsv')).toBe('state');
    expect(keepAliveStrategyForPath('/img/photo.png')).toBe('state');
    expect(needsDomPark('/notes/readme.md')).toBe(false);
  });
});

describe('keepAliveParkStyle', () => {
  it('is offscreen + opacity 0 and never display:none or visibility:hidden', () => {
    expect(keepAliveParkStyle.opacity).toBe(0);
    expect(keepAliveParkStyle.pointerEvents).toBe('none');
    expect(keepAliveParkStyle.display).not.toBe('none');
    expect(keepAliveParkStyle.position).toBe('absolute');
    expect(keepAliveParkStyle.left).toBe(-10000);
    expect(keepAliveParkStyle.visibility).toBeUndefined();
  });
});

describe('selectDomParkTabIds', () => {
  const tabs = [
    { id: 'a', path: '/a.pdf' },
    { id: 'b', path: '/b.md' },
    { id: 'c', path: '/c.html' },
    { id: 'd', path: '/d.docx' },
    { id: 'e', path: '/e.pdf' },
    { id: 'f', path: '/f.pdf' },
  ];

  it('keeps recent PDF and Office viewers without opening background files', () => {
    const ids = selectDomParkTabIds(tabs, ['a'], ['a', 'd', 'e', 'b']);
    expect(ids).toEqual(['d', 'e']);
  });

  it('prefers the sandbox even when it is oldest, then keeps the most recent viewers', () => {
    const ids = selectDomParkTabIds(tabs, [], ['c', 'a', 'd', 'e']);
    expect(ids).toHaveLength(MAX_DOM_PARKED);
    expect(ids).toEqual(['c', 'e', 'd']);
  });

  it('evicts the oldest document regardless of strip order and does not resurrect it', () => {
    const ids = selectDomParkTabIds(tabs, [], ['d', 'e', 'f', 'a']);
    expect(ids).toEqual(['a', 'f', 'e']);
    expect(selectDomParkTabIds(tabs, ['a', 'e'], ids)).toEqual(['f']);
    expect(selectDomParkTabIds(tabs, [], ['e', 'a', 'd'], 1)).toEqual(['d']);
  });

  it('respects both visible selections, the narrow budget and never opens a lazy frame', () => {
    const frames = [
      { id: 'live', path: '/live.ipynb' },
      { id: 'lazy', path: '/lazy.html' },
    ];
    const all = [...tabs, ...frames];
    expect(selectDomParkTabIds(all, ['a', 'c'], ['live', 'a', 'c', 'd'], 1)).toEqual(['live']);
    expect(selectDomParkTabIds(all, ['a', 'c'], ['live', 'a', 'c', 'd'], 0)).toEqual([]);
  });

  it('retains all existing viewers when under the cap', () => {
    expect(selectDomParkTabIds(tabs, [], ['a', 'c'])).toEqual(['a', 'c']);
  });
});
