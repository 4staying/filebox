import type { SearchHit } from '../api/client';
import { parentDir } from './parentDir';

/** Target directory when clicking a search hit row. */
export function hitOpenPath(hit: Pick<SearchHit, 'path' | 'is_dir'>): string {
  return hit.is_dir ? hit.path : parentDir(hit.path);
}

/** Case-insensitive substring over path/root/context (client-side only). */
export function hitMatchesFilter(hit: SearchHit, needle: string): boolean {
  const q = needle.trim().toLowerCase();
  if (!q) return true;
  if (hit.path.toLowerCase().includes(q)) return true;
  if (hit.root.toLowerCase().includes(q)) return true;
  for (const line of hit.context ?? []) {
    if (line.text.toLowerCase().includes(q)) return true;
  }
  return false;
}

export const DEFAULT_CONTEXT = 10;
export const MAX_CONTEXT = 20;
/** Default dirs to skip so package / venv trees do not flood hits. */
export const DEFAULT_SEARCH_IGNORE = [
  'renv',
  'packrat',
  'venv',
  '.venv',
  'node_modules',
  '__pycache__',
  'site-packages',
  '.tox',
  '.nox',
  'target',
  '.mypy_cache',
  '.pytest_cache',
  '.ruff_cache',
  '.cache',
  'bower_components',
  '.parcel-cache',
  '.turbo',
  '.bundle',
  '.gradle',
  '.pixi',
];
/** Soft UI cap; hub clamps to 256. Empty / 0 = unlimited. */
export const HARD_MAX_DEPTH = 256;
/** Keep in sync with hub `search_proxy` caps. */
const MAX_IGNORE_NAMES = 128;
const MAX_IGNORE_NAME_LEN = 128;
/** Cap raw ignore field / localStorage size before parse. */
export const MAX_IGNORE_RAW_LEN = 8192;
/** Exact-name ignore — reject path/glob/shell/control edge characters. */
const IGNORE_META_RE = /[/*?[\]{}\\"'`<>|\0]/;
const IGNORE_CONTROL_RE = /\p{Cc}/u;

function ignoreStorageKey(agentId: string): string {
  return `filebox.search.ignore.${agentId}`;
}

function depthStorageKey(agentId: string): string {
  return `filebox.search.maxDepth.${agentId}`;
}

export function loadStoredIgnore(agentId: string): string {
  try {
    const specific = localStorage.getItem(ignoreStorageKey(agentId));
    if (specific != null) return specific;
    // Migrate once from the pre-per-agent key.
    const legacy = localStorage.getItem('filebox.search.ignore');
    if (legacy != null) return legacy;
  } catch {
    /* private mode / blocked storage */
  }
  return DEFAULT_SEARCH_IGNORE.join(', ');
}

export function loadStoredMaxDepth(agentId: string): string {
  try {
    const specific = localStorage.getItem(depthStorageKey(agentId));
    if (specific != null) return specific;
    const legacy = localStorage.getItem('filebox.search.maxDepth');
    if (legacy != null) return legacy;
  } catch {
    /* ignore */
  }
  return '';
}

export function isValidIgnoreName(name: string): boolean {
  if (!name || name === '.' || name === '..') return false;
  if (name.length > MAX_IGNORE_NAME_LEN) return false;
  if (IGNORE_META_RE.test(name)) return false;
  if (IGNORE_CONTROL_RE.test(name)) return false;
  return true;
}

/** Parse ignore text into names; invalid tokens are dropped (not sent to hub). */
export function parseIgnoreList(raw: string): {
  names: string[];
  dropped: number;
  truncated: boolean;
} {
  const truncated = raw.length > MAX_IGNORE_RAW_LEN;
  const text = truncated ? raw.slice(0, MAX_IGNORE_RAW_LEN) : raw;
  const out: string[] = [];
  let dropped = 0;
  for (const part of text.split(/[,\s]+/)) {
    const name = part.trim().replace(/^\/+|\/+$/g, '');
    if (!name) continue;
    if (!isValidIgnoreName(name)) {
      dropped += 1;
      continue;
    }
    if (out.some((x) => x.toLowerCase() === name.toLowerCase())) continue;
    if (out.length >= MAX_IGNORE_NAMES) {
      dropped += 1;
      continue;
    }
    out.push(name);
  }
  return { names: out, dropped, truncated };
}

export function parseMaxDepth(raw: string): number | null {
  const t = raw.trim();
  if (!t) return null;
  const n = Number(t);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.min(HARD_MAX_DEPTH, Math.floor(n));
}

/** Normalize folder input; `./` and `.` mean root. */
export function normalizeFolderPath(path: string): string {
  let p = path.trim();
  if (!p || p === '.' || p === './') return '/';
  if (p.startsWith('./')) p = p.slice(1);
  if (!p.startsWith('/')) p = `/${p}`;
  if (p.length > 1 && p.endsWith('/')) p = p.replace(/\/+$/, '');
  return p || '/';
}

export function clampContext(n: number): number {
  if (!Number.isFinite(n)) return DEFAULT_CONTEXT;
  return Math.max(0, Math.min(MAX_CONTEXT, Math.floor(n)));
}

export function saveSearchOptions(agentId: string, ignore: string, maxDepth: string) {
  try {
    localStorage.setItem(ignoreStorageKey(agentId), ignore.slice(0, MAX_IGNORE_RAW_LEN));
    localStorage.setItem(depthStorageKey(agentId), maxDepth);
  } catch {
    // Search is available even when storage is blocked.
  }
}
