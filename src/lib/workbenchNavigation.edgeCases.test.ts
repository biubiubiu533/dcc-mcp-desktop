import { describe, expect, it } from 'vitest';
import type { ChatTurn } from '../types/workbench';
import {
  createNavHistory,
  extractTurnEditedFiles,
  pushNavHistory,
  resolveThreadStatusGlyph,
  stepNavHistory,
} from './workbenchNavigation';

describe('workbench navigation across conversations', () => {
  it('keeps forward navigation to the conversation when home is reselected after Back', () => {
    const home = { railView: 'home', threadId: null } as const;
    const chat = { railView: 'home', threadId: 'review' } as const;
    const history = pushNavHistory(createNavHistory(home), chat);
    const back = stepNavHistory(history, -1);
    expect(back?.entry).toEqual(home);

    const reselected = pushNavHistory(back!.state, home);
    expect(stepNavHistory(reselected, 1)?.entry).toEqual(chat);
    expect(pushNavHistory(history, home)).toEqual({ entries: [home, chat, home], index: 2 });
  });

  it('starts a fresh history when the last conversation has been removed', () => {
    const home = { railView: 'home', threadId: null } as const;
    const restored = pushNavHistory({ entries: [], index: -1 }, home);
    expect(restored).toEqual(createNavHistory(home));
    expect(stepNavHistory(restored, -1)).toBeNull();
  });

  it('distinguishes idle, forked, voice and running conversations before a reply arrives', () => {
    const idle = { isBusy: false, isLiveCall: false };
    const thread = { turns: [], running: false };
    expect(resolveThreadStatusGlyph(thread, idle)).toBe('none');
    expect(resolveThreadStatusGlyph({ ...thread, forkedFrom: 'parent' }, idle)).toBe('branch');
    expect(resolveThreadStatusGlyph({ ...thread, threadKind: 'voice' }, idle)).toBe('voice');
    expect(resolveThreadStatusGlyph({ ...thread, hasVoice: true }, idle)).toBe('voice');
    expect(resolveThreadStatusGlyph({ ...thread, running: true }, { ...idle, isLiveCall: true })).toBe('running');
  });

  it('prioritizes a failed step over a reply or voice badge until a later turn succeeds', () => {
    const failed: ChatTurn = {
      id: 'first', agentId: 'lead', userText: 'Render', replyMarkdown: 'Started',
      steps: [{ id: 'render', status: 'failed', text: 'Renderer disconnected' }],
      thoughtText: '', thoughtDurationSec: '', timestamp: '', streaming: false,
      fileRefs: [], imageRefs: [], dccRefs: [], skillChips: [], steeredNotes: [],
    };
    const retry = { ...failed, id: 'retry', steps: [], replyMarkdown: 'Rendered' };
    const idle = { isBusy: false, isLiveCall: false };
    const thread = { turns: [failed], running: false, hasVoice: true };
    expect(resolveThreadStatusGlyph(thread, idle)).toBe('error');
    expect(resolveThreadStatusGlyph({ ...thread, turns: [failed, retry] }, idle)).toBe('voice');
  });
});

describe('edited files from partial execution receipts', () => {
  it('omits non-file steps and receipts without a file identity', () => {
    expect(extractTurnEditedFiles(undefined)).toEqual([]);
    expect(extractTurnEditedFiles([])).toEqual([]);
    expect(extractTurnEditedFiles([
      { id: 'inspect', status: 'done', text: 'Inspect scene' },
      { id: 'edit', status: 'done', text: 'Write', file: { id: 'f', name: '', path: '', tag: 'M+' } },
    ])).toEqual([]);
  });

  it('uses available paths and names without merging distinct files or adding invalid counts', () => {
    const path = 'src\\panel.ts';
    expect(extractTurnEditedFiles([
      {
        id: 'write', status: 'done', text: 'Write panel',
        file: { id: '', name: '', path, tag: '</>', added: NaN, removed: -4 },
      },
      {
        id: 'patch', status: 'done', text: 'Update panel',
        file: { id: 'second', name: 'panel.ts', path, tag: 'M+', added: 3, removed: 2 },
      },
      {
        id: 'other', status: 'done', text: 'Write standalone panel',
        file: { id: 'f2', name: 'panel.ts', path: '', tag: '</>' },
      },
    ])).toEqual([
      { id: path, name: 'panel.ts', path, added: 3, removed: 2 },
      { id: 'f2', name: 'panel.ts', path: 'panel.ts', added: 0, removed: 0 },
    ]);
  });
});
