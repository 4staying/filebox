import { expect, it } from 'vitest';
import { entryFromBasename } from './fileListShared';
import { buildExplorerIndex, planFolds, directoryChain, appendExplorerEntries, childPath, compareExplorerEntries, displayPath, isSameOrDescendant, mergeSortedEntries, nodeKey, normalizePinPath, parentPath, sortedExplorerEntries, splitNodeKey, totalCachedEntries, trimCollapsedCache } from './explorerTree';

const entry = (name: string, directory = false, modified: string | null = null) => ({ ...entryFromBasename(name), entry_type: directory ? 'directory' as const : 'file' as const, modified });
it('joins and splits root-relative paths without confusing root names', () => {
  expect(splitNodeKey(nodeKey('a:b', '/目录'))).toEqual({ root: 'a:b', path: '/目录' });
  expect(childPath('/', 'a')).toBe('/a');
  expect(childPath('/a', 'b')).toBe('/a/b');
  expect(parentPath('/a/b')).toBe('/a');
  expect(parentPath('/')).toBe('/');
  expect(displayPath('/', '/')).toBe('/');
  expect(displayPath('/home/u///', '/a')).toBe('/home/u/a');
  expect(normalizePinPath('a///')).toBe('/a');
  expect(normalizePinPath('')).toBe('/');
});
it.each([['r', '/a', true], ['r', '/a/b', true], ['r', '/ab', false], ['other', '/a/b', false]])('checks descendant %s:%s by path component', (root, path, expected) => {
  expect(isSameOrDescendant(nodeKey(root, path), 'r', '/a')).toBe(expected);
});
it('recognizes all descendants of the same root only', () => {
  expect(isSameOrDescendant(nodeKey('r', '/x'), 'r', '/')).toBe(true);
  expect(isSameOrDescendant(nodeKey('s', '/x'), 'r', '/')).toBe(false);
});
it.each([true, false])('keeps directories first and missing dates last (ascending=%s)', asc => {
  const dir = entry('z', true);
  const valid = entry('valid', false, '2024-01-01');
  const missing = entry('missing');
  const bad = entry('bad', false, 'invalid');
  expect(compareExplorerEntries(dir, valid, 'name', asc)).toBeLessThan(0);
  expect(compareExplorerEntries(valid, missing, 'modified', asc)).toBeLessThan(0);
  expect(compareExplorerEntries(valid, bad, 'modified', asc)).toBeLessThan(0);
});
it('sorts numeric names stably without mutating pages and merges appended pages', () => {
  const left = [entry('file10'), entry('file2'), entry('folder', true)];
  const right = [entry('file1'), entry('FILE2')];
  const before = structuredClone([left, right]);
  const combined = appendExplorerEntries(left, right);
  expect(sortedExplorerEntries(combined, 'name', true).map(e => e.name)).toEqual(['folder', 'file1', 'file2', 'FILE2', 'file10']);
  expect(sortedExplorerEntries(combined, 'name', false).map(e => e.name)).toEqual(['folder', 'file10', 'file2', 'FILE2', 'file1']);
  const sortedLeft = sortedExplorerEntries(left, 'name', true);
  const sortedRight = sortedExplorerEntries(right, 'name', true);
  expect(mergeSortedEntries(sortedLeft, sortedRight, 'name', true)).toEqual(sortedExplorerEntries(combined, 'name', true));
  expect(mergeSortedEntries([], sortedRight, 'name', true)).toEqual(sortedRight);
  expect([left, right]).toEqual(before);
});
const directory = (count: number, lastUsed: number) => ({
  items: Array.from({ length: count }, (_, i) => entry(String(i))), lastUsed,
  nextCursor: null, loading: false, loadPhase: null, loadMode: null, loaded: true,
  error: null, errorRetryable: false, errorAppend: false,
});
it('evicts least-recent collapsed directories, never expanded directories', () => {
  const nodes = new Map(Array.from({ length: 65 }, (_, i) => [String(i), directory(1, i)] as const));
  trimCollapsedCache(nodes, new Set(['0']));
  expect(nodes.size).toBe(64);
  expect(nodes.has('0')).toBe(true);
  expect(nodes.has('1')).toBe(false);
  expect(totalCachedEntries(nodes)).toBe(64);
});
it('enforces entry budget independently and terminates when every directory is expanded', () => {
  const nodes = new Map([['a', directory(10000, 0)], ['b', directory(10000, 1)]]);
  expect(trimCollapsedCache(nodes, new Set()).size).toBe(2);
  nodes.set('c', directory(1, 2));
  trimCollapsedCache(nodes, new Set(['a']));
  expect([...nodes.keys()]).toEqual(['a', 'c']);
  const expanded = new Map([['a', directory(20001, 0)]]);
  expect(trimCollapsedCache(expanded, new Set(['a'])).size).toBe(1);
  expect(trimCollapsedCache(new Map(), new Set()).size).toBe(0);
});

const key = (path: string) => nodeKey('r', path);
const roots = [{ name: 'r', path_display: '/work', enabled: true, pinned_folders: [] }];
it('indexes sorted sibling runs, nested children and status rows in both directions', () => {
  const nodes = new Map([
    [key('/'), { ...directory(0, 0), items: [entry('Z', true), entry('a', true), entry('f')], nextCursor: 'p' }],
    [key('/a'), { ...directory(0, 1), items: [entry('b', true), entry('y')] }],
    [key('/a/b'), { ...directory(1, 2), error: 'failure', errorRetryable: true }],
    [key('/Z'), { ...directory(0, 3), loading: true, loadMode: 'replace' as const }],
  ]);
  const open = new Set([...nodes.keys()].reverse());
  const rows = buildExplorerIndex(roots, open, nodes, 'name', true);
  expect(Array.from({ length: rows.length }, (_, i) => {
    const row = rows.at(i)!;
    if (row.kind !== 'node') return row.kind;
    expect(rows.find(row.id)?.index).toBe(i);
    return row.path;
  })).toEqual(['/', '/a', '/a/b', '/a/b/0', 'message', '/a/y', '/Z', 'loading', '/f', 'load-more']);
  expect(rows.adjacent(3, 1)?.index).toBe(5);
  expect(rows.adjacent(8, -1)?.index).toBe(6);
  expect(rows.adjacent(8, 1)).toBeUndefined();
  open.delete(key('/a'));
  const folded = buildExplorerIndex(roots, open, nodes, 'name', false);
  expect(folded.find(key('/a/b'))).toBeUndefined();
  expect(folded.find(key('/Z'))?.index).toBe(1);
});
it('only reads visible entries when rebuilding a warm 20,000-file listing', () => {
  const state = directory(20000, 0);
  const nodes = new Map([[key('/'), state]]);
  const open = new Set(nodes.keys());
  const first = buildExplorerIndex(roots, open, nodes, 'name', true);
  expect(first.find(key('/19999'))?.index).toBe(20000);
  let reads = 0;
  Object.defineProperty(state.items[9999], 'name', { get() { reads++; return '9999'; } });
  const warm = buildExplorerIndex(roots, open, nodes, 'name', true);
  expect(warm.length).toBe(20001);
  expect(warm.at(20000)?.id).toBe(key('/19999'));
  expect(reads).toBe(0);
  expect(warm.at(10000)?.id).toBe(key('/9999'));
  expect(reads).toBeGreaterThan(0);
});
it('folds offscreen leaves by recency while retaining parents and the incoming path', () => {
  const nodes = new Map(Array.from({ length: 61 }, (_, i) => [key('/x' + i), directory(1, i + 1)] as const));
  nodes.set(key('/'), directory(1, 0));
  nodes.set(key('/x1/child'), directory(1, 80));
  nodes.set(key('/next'), directory(1, 0));
  const open = new Set(nodes.keys());
  expect(planFolds(open, nodes, key('/next'), new Set(), 20000)).toEqual([]);
  open.add(key('/next/new'));
  expect(planFolds(open, nodes, key('/next/new'), new Set([key('/x0')]), 20000)).toEqual([key('/x2')]);
  expect(open.size).toBe(65);
});
it('reclaims collapsed cache before touching branches and refuses to fold its own ancestors', () => {
  const nodes = new Map([[key('/'), directory(20, 1)], [key('/old'), directory(80, 2)]]);
  const open = new Set([key('/'), key('/new')]);
  expect(planFolds(open, nodes, key('/new'), new Set(), 90)).toEqual([]);
  expect(planFolds(new Set([...open, key('/old')]), nodes, key('/new'), new Set(), 90)).toEqual([key('/old')]);
  trimCollapsedCache(nodes, open, 90);
  expect(nodes.has(key('/old'))).toBe(false);
  const deep = directoryChain('/a'.repeat(64)).map(key);
  expect(planFolds(new Set(deep), nodes, deep.at(-1)!, new Set(), 20000)).toBeNull();
});
