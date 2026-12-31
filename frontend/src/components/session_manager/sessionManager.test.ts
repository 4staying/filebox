// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); Filebox-specific sanity tests.
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { describe, expect, it } from 'vitest';
import { translate } from './i18n';
import { groupSessionsByProject } from './utils';
import { applyTranscriptChunk, EMPTY_TRANSCRIPT } from './query/sessions';
import type { SessionMeta } from './types';

describe('session_manager filebox port sanity', () => {
  it('resolves English UI strings and defaultValue fallback', () => {
    const label = translate('sessionManager.groupByProject');
    expect(label).toBeTruthy();
    expect(/[\u3400-\u9fff]/.test(label)).toBe(false);
    expect(translate('missing.key.example', { defaultValue: 'Fallback text' })).toBe('Fallback text');
  });

  it('groups sessions across providers by projectDir', () => {
    const items: SessionMeta[] = [
      { providerId: 'codex', sessionId: '1', projectDir: '/work/proj', lastActiveAt: 20 },
      { providerId: 'claude', sessionId: '2', projectDir: '/work/proj', lastActiveAt: 10 },
      { providerId: 'dsh', sessionId: '3', projectDir: '/work/other', lastActiveAt: 5 },
    ];
    const groups = groupSessionsByProject(items, 'Unknown project', 'Chats');
    const proj = groups.find((g) => g.projectDir === '/work/proj');
    expect(proj).toBeDefined();
    expect(proj!.sessions).toHaveLength(2);
  });

  it('merges streamed transcript chunks in order', () => {
    let state = EMPTY_TRANSCRIPT;
    state = applyTranscriptChunk(state, { type: 'header', total: 1, turns: [], cached: false, parseMs: 1 });
    state = applyTranscriptChunk(state, { type: 'messages', start: 0, messages: [{ role: 'user', content: 'hi' }] });
    state = applyTranscriptChunk(state, { type: 'done', payloadBytes: 10 });
    expect(state.done).toBe(true);
    expect(state.messages).toHaveLength(1);
    expect(state.header?.total).toBe(1);
  });
});
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
