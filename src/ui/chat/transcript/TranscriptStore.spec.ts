import { describe, expect, it } from 'vitest';
import { TranscriptStore } from './TranscriptStore';

function store(): TranscriptStore {
  return new TranscriptStore(() => undefined);
}

describe('prose merge isolation by sub-agent origin', () => {
  it('does not fuse chunks from different origins into one bubble', () => {
    const transcripts = store();
    transcripts.ensureSession('parent', 'Claude Code');
    const parentEntry = transcripts.appendAssistantChunk('parent', 'parent says ', undefined);
    expect(parentEntry).not.toBeNull();

    // Child chunk must open its own entry even though the parent bubble is open.
    const childEntry = transcripts.appendAssistantChunk('parent', 'child says ', undefined, 'child-1');
    expect(childEntry).not.toBe(parentEntry);
    expect(childEntry?.origin).toBe('child-1');
    expect(parentEntry?.text).toBe('parent says ');

    // A later parent chunk goes back to its own entry only if it is still the last
    // open one; here the child entry is last, so it opens a new parent bubble
    // instead of merging into the child's text.
    const parentAgain = transcripts.appendAssistantChunk('parent', 'more', undefined);
    expect(parentAgain).not.toBe(childEntry);
    expect(childEntry?.text).toBe('child says ');
    expect(parentAgain?.text).toBe('more');
  });

  it('still merges consecutive chunks from the same origin', () => {
    const transcripts = store();
    transcripts.ensureSession('parent', 'Claude Code');
    const first = transcripts.appendAssistantChunk('parent', 'a', undefined, 'child-1');
    const second = transcripts.appendAssistantChunk('parent', 'b', undefined, 'child-1');
    expect(second).toBe(first);
    expect(first?.text).toBe('ab');
  });

  it('keeps thoughts isolated the same way', () => {
    const transcripts = store();
    transcripts.ensureSession('parent', 'Claude Code');
    const parentThought = transcripts.appendThoughtChunk('parent', 'plan', undefined);
    const childThought = transcripts.appendThoughtChunk('parent', 'explore', undefined, 'child-1');
    expect(childThought).not.toBe(parentThought);
    expect(parentThought?.text).toBe('plan');
    expect(childThought?.origin).toBe('child-1');
  });
});

describe('sub-agent cards and the entry cap', () => {
  // The replay of a long session announces each child, then sweeps every child
  // with state-only updates at the end. If the 500-entry cap evicted a card in
  // between, those sweeps used to recreate it at the bottom of the transcript —
  // a stack of anonymous "Sub-agent · unnamed" cards after reopening a session.
  it('does not resurrect a card evicted by the cap from a state-only update', () => {
    const transcripts = store();
    transcripts.ensureSession('parent', 'Claude Code');
    const announced = transcripts.upsertSubagent('parent', {
      subagentSessionId: 'child-1', title: 'Explore the repo', state: 'running',
    });
    expect(announced?.created).toBe(true);

    for (let i = 0; i < 500; i++) { transcripts.appendNotice('parent', 'info', `message ${i}`); }
    expect(transcripts.snapshot('parent')!.entries.some(e => e.kind === 'subagent')).toBe(false);

    const sweep = transcripts.upsertSubagent('parent', { subagentSessionId: 'child-1', state: 'idle' });
    expect(sweep).toBeNull();
    expect(transcripts.snapshot('parent')!.entries.some(e => e.kind === 'subagent')).toBe(false);
  });

  it('still creates a card for a child that is working, even without labels', () => {
    const transcripts = store();
    transcripts.ensureSession('parent', 'Claude Code');
    const result = transcripts.upsertSubagent('parent', {
      subagentSessionId: 'child-1', state: 'running',
    });
    expect(result?.created).toBe(true);
    expect(result?.entry.state).toBe('running');
  });
});

describe('entry cap keeps the conversation', () => {
  // A long live session (the reported one: 3.5 h, six turns) blew past the cap
  // and the OLD prefix trim removed its very first user message while the reply
  // right after it stayed — the conversation's first question vanished.
  it('evicts old process records before user/assistant messages', () => {
    const transcripts = store();
    transcripts.ensureSession('parent', 'Claude Code');
    const firstQuestion = transcripts.appendUser('parent', '想简化下应用图标');
    const firstReply = transcripts.appendAssistantChunk('parent', '我先确认了现状：', 'm1');
    transcripts.finalizeStreaming('parent', { only: 'assistant' });
    // Flood the session with tool cards, as a long agent run does.
    for (let i = 0; i < 600; i++) { transcripts.appendTool('parent', `tool-${i}`); }

    const entries = transcripts.snapshot('parent')!.entries;
    expect(entries.length).toBe(500);
    expect(entries.some(e => e.id === firstQuestion!.id)).toBe(true);
    expect(entries.some(e => e.id === firstReply!.id)).toBe(true);
    // The oldest tool cards went instead.
    expect(entries.some(e => e.kind === 'tool' && e.toolCallId === 'tool-0')).toBe(false);
    expect(entries.some(e => e.kind === 'tool' && e.toolCallId === 'tool-599')).toBe(true);
  });

  it('falls back to dropping the oldest messages when messages alone exceed the cap', () => {
    const transcripts = store();
    transcripts.ensureSession('parent', 'Claude Code');
    const first = transcripts.appendUser('parent', 'first');
    for (let i = 0; i < 500; i++) { transcripts.appendUser('parent', `message ${i}`); }

    const entries = transcripts.snapshot('parent')!.entries;
    expect(entries.length).toBe(500);
    expect(entries.some(e => e.id === first!.id)).toBe(false);
    expect(entries.some(e => e.kind === 'user' && e.text === 'message 499')).toBe(true);
  });

  it('never evicts a pending permission or form record', () => {
    const transcripts = store();
    transcripts.ensureSession('parent', 'Claude Code');
    const permission = transcripts.appendPermission('parent', {
      promptId: 'p-1', toolCallId: 't-1', title: 'Run rm',
      options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }], status: 'pending',
    });
    const form = transcripts.appendElicitation('parent', {
      promptId: 'f-1', sessionId: 'parent', toolCallId: 't-2', message: 'Pick one',
      fields: [], status: 'pending',
    });
    for (let i = 0; i < 600; i++) { transcripts.appendNotice('parent', 'info', `message ${i}`); }

    const entries = transcripts.snapshot('parent')!.entries;
    expect(entries.some(e => e.id === permission!.id)).toBe(true);
    expect(entries.some(e => e.id === form!.id)).toBe(true);
    expect(entries.length).toBe(500);
    expect(entries.filter(e => e.kind === 'notice').length).toBe(498);

    transcripts.appendPermission('parent', {
      ...permission!.permission, status: 'selected', selectedOptionId: 'allow',
    });
    for (let i = 0; i < 10; i++) { transcripts.appendNotice('parent', 'info', `more ${i}`); }
    expect(transcripts.snapshot('parent')!.entries.some(e => e.id === permission!.id)).toBe(false);
  });
});
