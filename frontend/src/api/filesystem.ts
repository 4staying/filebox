import { fsList, fsStat, type FileStat, type FsEntry } from './client';
import { throwIfAgentError } from './retry';

// The Hub relays Agent errors inside successful HTTP responses. Only this
// adapter interprets the wire format. Consumers see a snapshot or a rejection.
export async function listDirectory(...args: Parameters<typeof fsList>): Promise<{
  items: FsEntry[];
  next_cursor: string | null;
  watermark?: unknown;
}> {
  const result = throwIfAgentError(await fsList(...args));
  return { items: result.items, next_cursor: result.next_cursor ?? null, watermark: result.watermark };
}

// Older Agents predate structured error codes. Match only known missing-path
// responses, never an arbitrary "not found" substring in a path or root error.
function missingPath(error: string) {
  return /^(?:path_not_found|file_not_found|not_found|Path not found)(?::|$)/.test(error)
    || error === 'Path not found or outside root'
    || /^Failed to stat file: (?:No such file or directory\b|.*\(os error 2\)$)/i.test(error);
}

// Denials are definitive metadata for a collection row but must still
// reject for navigation (a denied directory is not a missing directory).
export function isAccessDenied(error: unknown) {
  const code = (error as { error?: unknown })?.error;
  return typeof code === 'string' && /^(?:permission_denied|denied|Access denied)(?::|$)/i.test(code);
}

/** null denotes absence. Inaccessible roots, overload and other errors reject. */
export async function statPath(...args: Parameters<typeof fsStat>): Promise<FileStat | null> {
  const result = await fsStat(...args);
  if (result.error && missingPath(result.error)) return null;
  throwIfAgentError(result);
  if (result.stat === undefined) throw new Error('Missing stat in Agent response');
  return result.stat;
}
