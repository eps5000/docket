import { describe, expect, it } from 'vitest';
import { classifyPair } from '../../src/domain/overlap-policy.js';
import { matchChangedFiles, targetsOverlap } from '../../src/domain/knock-on-matching.js';
import {
  AGENT_KEY,
  AGENT_PATH,
  BUDGET_KEY,
  DOC_PATH,
  policyChange,
} from '../fixtures/knock-on-files.js';

describe('DKT-309 typed collision policy', () => {
  it('sequences one global agent-file identity across projects', () => {
    expect(
      classifyPair(
        'DKT-1',
        [policyChange(AGENT_KEY)],
        'GF-1',
        [policyChange(AGENT_KEY)],
        'agents_resolve',
      ),
    ).toMatchObject({ outcome: 'sequence', parts: [AGENT_KEY] });
  });

  it('sequences one global budget identity across projects', () => {
    expect(
      classifyPair(
        'DKT-1',
        [policyChange(BUDGET_KEY)],
        'GF-1',
        [policyChange(BUDGET_KEY)],
        'agents_resolve',
      ),
    ).toMatchObject({ outcome: 'sequence', parts: [BUDGET_KEY] });
  });

  it('sequences a stored broad file alias with the typed agent target', () => {
    expect(
      classifyPair(
        'DKT-1',
        [policyChange(`file:${AGENT_PATH}`, { paths: [AGENT_PATH] })],
        'GF-1',
        [policyChange(AGENT_KEY, { paths: [AGENT_PATH] })],
        'agents_resolve',
      ),
    ).toMatchObject({ outcome: 'sequence' });
  });

  it('keeps distinct document sections and tools parallel even in the same source file', () => {
    const docA = policyChange('doc:global/docs/BUILD_SPEC.md#5.21', { paths: [DOC_PATH] });
    const docB = policyChange('doc:global/docs/BUILD_SPEC.md#14', { paths: [DOC_PATH] });
    const toolA = policyChange('tool:declare_shared_changes', {
      paths: ['shared/src/mcp-copy.ts'],
    });
    const toolB = policyChange('tool:list_shared_parts', { paths: ['shared/src/mcp-copy.ts'] });
    expect(classifyPair('DKT-1', [docA], 'DKT-2', [docB], 'agents_resolve')).toBeNull();
    expect(classifyPair('DKT-1', [toolA], 'DKT-2', [toolB], 'agents_resolve')).toBeNull();
    expect(
      classifyPair(
        'DKT-1',
        [toolA, policyChange(BUDGET_KEY)],
        'DKT-2',
        [toolB, policyChange(BUDGET_KEY)],
        'agents_resolve',
      ),
    ).toMatchObject({ outcome: 'sequence' });
  });

  it('preserves a dispute and the owner setting over alias matching', () => {
    const file = policyChange(`file:${AGENT_PATH}`, { paths: [AGENT_PATH] });
    const typed = policyChange(AGENT_KEY, { paths: [AGENT_PATH], disputed: true });
    expect(classifyPair('DKT-1', [file], 'DKT-2', [typed], 'agents_resolve')).toMatchObject({
      outcome: 'owner',
      reason: 'disputed',
    });
    expect(
      classifyPair('DKT-1', [file], 'DKT-2', [{ ...typed, disputed: false }], 'ask_every'),
    ).toMatchObject({ outcome: 'owner', reason: 'setting' });
  });
});

describe('DKT-309 review path evidence', () => {
  const parts = [
    { key: `file:${AGENT_PATH}`, kind: 'file' as const, paths: [AGENT_PATH], project: 'DKT' },
    { key: AGENT_KEY, kind: 'agent_file' as const, paths: [AGENT_PATH], project: 'DKT' },
    {
      key: 'tool:declare_shared_changes',
      kind: 'tool' as const,
      paths: ['shared/src/mcp-copy.ts'],
      project: 'DKT',
    },
    {
      key: 'tool:list_shared_parts',
      kind: 'tool' as const,
      paths: ['shared/src/mcp-copy.ts'],
      project: 'DKT',
    },
  ];

  it('a broad stored file declaration covers the typed target without rewriting it', () => {
    const declaration = [`file:${AGENT_PATH}`];
    expect(targetsOverlap(parts[0]!, parts[1]!)).toBe(true);
    expect(matchChangedFiles([AGENT_PATH], parts, declaration).parts).toEqual([]);
    expect(declaration).toEqual([`file:${AGENT_PATH}`]);
  });

  it('a declared tool covers its shared source file without accusing a sibling', () => {
    expect(
      matchChangedFiles(['shared/src/mcp-copy.ts'], parts, ['tool:declare_shared_changes']),
    ).toMatchObject({ parts: [], files: [], ambiguous: [] });
  });

  it('an undeclared registered file is flagged and an ambiguous file is not guessed', () => {
    expect(
      matchChangedFiles([AGENT_PATH, 'shared/src/mcp-copy.ts', 'unregistered.txt'], parts, []),
    ).toMatchObject({
      parts: [`file:${AGENT_PATH}`],
      files: [AGENT_PATH],
      ambiguous: ['shared/src/mcp-copy.ts'],
      unmatched: ['unregistered.txt'],
    });
  });
});
