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
    const docB = policyChange('doc:global/docs/BUILD_SPEC.md#5.52', { paths: [DOC_PATH] });
    const decisions = policyChange('doc:global/docs/decisions/README.md#decision-records', {
      paths: ['docs/decisions/*.md'],
    });
    const toolA = policyChange('tool:declare_shared_changes', {
      paths: ['shared/src/mcp-copy.ts'],
    });
    const toolB = policyChange('tool:list_shared_parts', { paths: ['shared/src/mcp-copy.ts'] });
    expect(classifyPair('DKT-1', [docA], 'DKT-2', [docB], 'agents_resolve')).toBeNull();
    expect(classifyPair('DKT-1', [docA], 'DKT-2', [decisions], 'agents_resolve')).toBeNull();
    expect(
      classifyPair('DKT-1', [decisions], 'DKT-2', [decisions], 'agents_resolve'),
    ).toMatchObject({
      outcome: 'parallel',
      reason: 'file_only',
    });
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

  it('prefers exact registered file keys over long unrelated paths in a grouped part', () => {
    const compact = 'shared/src/compact.ts';
    const ci = '.github/workflows/ci.yml';
    const snapshot = 'server/tests/contract/__snapshots__/tool-results.json';
    const registry = [
      { key: `file:${compact}`, kind: 'file' as const, paths: [compact], project: 'DKT' },
      { key: `file:${ci}`, kind: 'file' as const, paths: [ci], project: 'DKT' },
      {
        key: 'file:dkt292-s2-16',
        kind: 'file' as const,
        paths: [compact, snapshot, 'server/tests/integration/an-unrelated-very-long-name.test.ts'],
        project: 'DKT',
      },
      {
        key: 'file:dkt-owner-grants-contract-compat',
        kind: 'file' as const,
        paths: [snapshot],
        project: 'DKT',
      },
      { key: 'file:dkt-smoke-ci', kind: 'file' as const, paths: [ci], project: 'DKT' },
    ];
    const found = matchChangedFiles([compact, ci, snapshot], registry, []);
    expect(found.parts).toEqual(
      [
        `file:${ci}`,
        'file:dkt-owner-grants-contract-compat',
        'file:dkt292-s2-16',
        `file:${compact}`,
      ].sort(),
    );
    expect(found.files).toEqual([compact, ci, snapshot]);
    expect(found.ambiguous).toEqual([]);
  });

  it('keeps a legacy file alias in another project separate from a global document section', () => {
    expect(
      targetsOverlap(
        {
          key: 'file:docs/BUILD_SPEC.md',
          kind: 'file',
          paths: ['docs/BUILD_SPEC.md'],
          project: 'ALT',
        },
        {
          key: 'doc:global/docs/BUILD_SPEC.md#5.21',
          kind: 'doc',
          paths: ['docs/BUILD_SPEC.md'],
          project: 'DKT',
        },
      ),
    ).toBe(false);
  });
});

describe('DKT-752 file path overlaps', () => {
  const file = (key: string, paths: string[], project = 'DKT') => ({
    key,
    kind: 'file' as const,
    paths,
    project,
  });

  it('matches different keys for the same literal file', () => {
    expect(
      targetsOverlap(
        file('file:docket-deliver', ['tools/docket-deliver/docket-deliver.mjs']),
        file('file:tools/docket-deliver/docket-deliver.mjs', [
          'tools/docket-deliver/docket-deliver.mjs',
        ]),
      ),
    ).toBe(true);
  });

  it('matches one file inside a multi-path part and a folder prefix', () => {
    const exact = file('file:server/src/domain/shared-changes.ts', [
      'server/src/domain/shared-changes.ts',
    ]);
    expect(
      targetsOverlap(
        file('file:shared-domain', [
          'server/src/domain/other.ts',
          'server/src/domain/shared-changes.ts',
        ]),
        exact,
      ),
    ).toBe(true);
    expect(targetsOverlap(file('file:server/src/domain', ['server/src/domain']), exact)).toBe(true);
  });

  it('keeps disjoint paths and another project separate', () => {
    const exact = file('file:app.ts', ['src/app.ts']);
    expect(targetsOverlap(exact, file('file:other.ts', ['src/other.ts']))).toBe(false);
    expect(targetsOverlap(exact, file('file:app-alias', ['src/app.ts'], 'GF'))).toBe(false);
  });
});
