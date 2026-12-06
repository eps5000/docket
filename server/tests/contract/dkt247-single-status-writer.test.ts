import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import ts from 'typescript';
import { loadSampleSeed } from '../../src/db/seed/loader.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { manualStatusMove } from '../../src/domain/workflow/transitions.js';
import { outsideStatusUpdate } from '../fixtures/status-write-probe.js';
import { createTestServer } from '../integration/harness.js';
import { createTestDb } from '../helpers.js';

const repo = resolve(import.meta.dirname, '../../..');
const generatedDirectories = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'coverage',
  '.next',
  'playwright-report',
  'test-results',
]);
const updateSql = /\bUPDATE\s+["`]?items["`]?\s+SET\b[\s\S]*?\b["`]?status["`]?\s*=/i;

/** The postmortem handlers must leave workflow status decisions to the engine. */
function postmortemStatusGates(itemsText: string, postmortemText: string): string[] {
  const gate =
    /\b[\w$]+\.status\s*(?:===|!==|==|!=)\s*(['"`])[^'"`]+\1|\b[\w$]+\.has\(\s*[\w$]+\.status\s*\)/g;
  const itemsLines = itemsText.split('\n');
  const windows = itemsLines.flatMap((line, index) =>
    line.includes('setPostmortem(') ? [itemsLines.slice(index - 4, index + 16).join('\n')] : [],
  );
  const start = postmortemText.indexOf('export function setPostmortem(');
  const end = postmortemText.indexOf('const input = parseInput(raw)', start);
  if (start >= 0 && end > start) windows.push(postmortemText.slice(start, end));
  return windows.flatMap((window) => [...window.matchAll(gate)].map((match) => match[0]));
}

/** Owner PATCH must delegate its pin decision to the workflow domain. */
function ownerPatchPinWrites(itemsText: string): string[] {
  const start = itemsText.indexOf('    ownerPatch(w, input) {');
  const end = itemsText.indexOf('    clearStatusPin(w, input) {', start);
  const body = start >= 0 && end > start ? itemsText.slice(start, end) : itemsText;
  return [
    ...body.matchAll(/\bset\.status_pin\s*=|\bbefore\.status_pin\s*!==\s*input\.status/g),
  ].map((match) => match[0]);
}

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory()
      ? generatedDirectories.has(entry.name)
        ? []
        : sources(path)
      : /\.(?:[cm]?tsx?|[cm]?js|sql|ps1|sh|py)$/.test(entry.name) &&
          !/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(entry.name)
        ? [path]
        : [];
  });
}

/** Reports item status updates in production code and test support code. Test
 * cases deliberately seed arbitrary historical states and are not service
 * writers; their helpers are scanned. Item creation assigns an initial value. */
function statusWritesIn(path: string, text: string): string[] {
  const found: string[] = [];
  if (/\.(?:sql|ps1|sh|py)$/.test(path)) return updateSql.test(text) ? [`${path}:1`] : [];
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const label = (node: ts.Node) =>
    `${path}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`;
  const itemSets = new Set<string>();
  const strings = new Map<string, string>();
  const staticString = (node: ts.Node | undefined): string | undefined => {
    if (!node) return undefined;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
    if (ts.isIdentifier(node)) return strings.get(node.text);
    if (ts.isParenthesizedExpression(node)) return staticString(node.expression);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const left = staticString(node.left);
      const right = staticString(node.right);
      return left === undefined || right === undefined ? undefined : left + right;
    }
    if (ts.isTemplateExpression(node)) {
      let value = node.head.text;
      for (const span of node.templateSpans) {
        const part = staticString(span.expression);
        if (part === undefined) return undefined;
        value += part + span.literal.text;
      }
      return value;
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const { expression, name } = node.expression;
      if (name.text === 'join' && ts.isArrayLiteralExpression(expression)) {
        const parts = expression.elements.map(staticString);
        const separator = node.arguments.length ? staticString(node.arguments[0]) : ',';
        return parts.every((part): part is string => part !== undefined) && separator !== undefined
          ? parts.join(separator)
          : undefined;
      }
      if (name.text === 'concat') {
        const base = staticString(expression);
        const parts = node.arguments.map(staticString);
        return base !== undefined && parts.every((part): part is string => part !== undefined)
          ? base + parts.join('')
          : undefined;
      }
    }
    return undefined;
  };
  const hasStatus = (node: ts.Node): boolean =>
    ts.isObjectLiteralExpression(node) &&
    node.properties.some(
      (property) =>
        (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) &&
        (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) &&
        property.name.text === 'status',
    );
  const collectSets = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const value = staticString(node.initializer);
      if (value !== undefined) strings.set(node.name.text, value);
    }
    if (
      ts.isCallExpression(node) &&
      node.expression.getText(source).endsWith('.update') &&
      /^['"]items['"]$/.test(node.arguments[0]?.getText(source) ?? '') &&
      node.arguments[2] &&
      ts.isIdentifier(node.arguments[2])
    )
      itemSets.add(node.arguments[2].text);
    ts.forEachChild(node, collectSets);
  };
  collectSets(source);
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const name = node.expression.getText(source);
      if (
        /\.(?:prepare|exec|run)$/.test(name) &&
        updateSql.test(staticString(node.arguments[0]) ?? '')
      )
        found.push(label(node));
      if (
        name.endsWith('.update') &&
        /^['"]items['"]$/.test(node.arguments[0]?.getText(source) ?? '')
      ) {
        const set = node.arguments[2];
        if (set && hasStatus(set)) found.push(label(node));
      }
      if (/\.set$/.test(name) && hasStatus(node.arguments[0]!) && /\.update\(items\)/.test(name))
        found.push(label(node));
      if (
        name === 'Object.assign' &&
        node.arguments[0] &&
        ts.isIdentifier(node.arguments[0]) &&
        itemSets.has(node.arguments[0].text) &&
        node.arguments.slice(1).some(hasStatus)
      )
        found.push(label(node));
    }
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      itemSets.has(node.name.text) &&
      node.initializer &&
      hasStatus(node.initializer)
    )
      found.push(label(node));
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(node.left) &&
      node.left.name.text === 'status' &&
      ts.isIdentifier(node.left.expression) &&
      itemSets.has(node.left.expression.text)
    )
      found.push(label(node));
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateExpression(node)
    ) {
      if (updateSql.test(node.getText(source))) found.push(label(node));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return [...new Set(found)];
}

function outsideStatusWrites(sourceRoot = repo): string[] {
  const found: string[] = [];
  const workflow = resolve(sourceRoot, 'server/src/domain/workflow');
  for (const path of sources(sourceRoot)) {
    if (path.startsWith(workflow + '\\') || path.startsWith(workflow + '/')) continue;
    found.push(
      ...statusWritesIn(
        relative(sourceRoot, path).replaceAll('\\', '/'),
        readFileSync(path, 'utf8'),
      ),
    );
  }
  return [...new Set(found)].sort();
}

/** Lifecycle and pin gates belong in the workflow domain, not API handlers. */
function apiStatusComparisons(path: string, text: string): string[] {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const found = new Set<string>();
  const field = (node: ts.Node): string | undefined =>
    ts.isPropertyAccessExpression(node) ? node.name.text : undefined;
  const visit = (node: ts.Node) => {
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'status_pin')
      found.add(`${path}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`);
    if (
      ts.isBinaryExpression(node) &&
      [
        ts.SyntaxKind.EqualsEqualsToken,
        ts.SyntaxKind.EqualsEqualsEqualsToken,
        ts.SyntaxKind.ExclamationEqualsToken,
        ts.SyntaxKind.ExclamationEqualsEqualsToken,
      ].includes(node.operatorToken.kind) &&
      (field(node.left) === 'status' || field(node.right) === 'status') &&
      // agent-wait reports transport states, not an item's workflow status.
      !(path === 'server/src/api/agent-wait.ts' && /\bwaited\.status\b/.test(node.getText(source)))
    ) {
      found.add(`${path}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return [...found];
}

function handlerStatusComparisons(sourceRoot = repo): string[] {
  const api = resolve(sourceRoot, 'server/src/api');
  return sources(api)
    .flatMap((path) =>
      apiStatusComparisons(
        relative(sourceRoot, path).replaceAll('\\', '/'),
        readFileSync(path, 'utf8'),
      ),
    )
    .sort();
}

describe('DKT-267 single item status writer', () => {
  it('catches direct lifecycle and pin comparisons in API handlers', () => {
    const source = `
      if (item.status !== 'review') return false;
      if (item.status === expectedStatus) return false;
      if (epic.status_pin) return false;
    `;
    expect(apiStatusComparisons('fault.ts', source)).toEqual([
      'fault.ts:2',
      'fault.ts:3',
      'fault.ts:4',
    ]);
    expect(
      apiStatusComparisons('server/src/api/agent-wait.ts', "if (waited.status === 'changed') {}"),
    ).toEqual([]);
  });

  it('keeps lifecycle eligibility comparisons out of API handlers', () => {
    expect(handlerStatusComparisons()).toEqual([]);
  });

  it('includes shared and browser test support helpers in the repository scan', () => {
    const sample = mkdtempSync(join(tmpdir(), 'dkt267-scan-'));
    try {
      for (const path of ['shared/tests/fixtures.ts', 'web/e2e/support.ts']) {
        const target = join(sample, path);
        mkdirSync(resolve(target, '..'), { recursive: true });
        writeFileSync(
          target,
          "db.prepare('UPDATE items SET status = ? WHERE id = ?').run('done', id)",
        );
      }
      expect(outsideStatusWrites(sample)).toEqual([
        'shared/tests/fixtures.ts:1',
        'web/e2e/support.ts:1',
      ]);
    } finally {
      rmSync(sample, { recursive: true, force: true });
    }
  });
  it('installs the runtime status trigger in every app-backed test DB factory', async () => {
    const factories = [
      { source: 'server/tests/helpers.ts', open: () => createTestDb() },
      { source: 'server/tests/integration/harness.ts', open: () => createTestServer() },
    ];
    const foundFactories = sources(resolve(repo, 'server/tests'))
      .filter((path) => /\b(?:openDb|createRuntime)\(/.test(readFileSync(path, 'utf8')))
      .map((path) => relative(repo, path).replaceAll('\\', '/'))
      .sort();
    expect(foundFactories).toEqual(factories.map((factory) => factory.source).sort());
    for (const factory of factories) {
      const instance = factory.open();
      try {
        const sqlite = 'db' in instance ? instance.db.sqlite : instance.runtime.db.sqlite;
        expect(
          sqlite
            .prepare("SELECT name FROM sqlite_temp_master WHERE type = 'trigger' AND name = ?")
            .get('docket_test_status_writer'),
          factory.source,
        ).toEqual({ name: 'docket_test_status_writer' });
      } finally {
        await instance.cleanup();
      }
    }
  });
  it('has no item status update outside domain/workflow', () => {
    expect(outsideStatusWrites()).toEqual([]);
  }, 30_000);

  it('keeps postmortem authorization and transition status gates out of handlers', () => {
    const items = readFileSync(resolve(repo, 'server/src/domain/items.ts'), 'utf8');
    const postmortem = readFileSync(resolve(repo, 'server/src/domain/postmortem.ts'), 'utf8');
    expect(postmortemStatusGates(items, postmortem)).toEqual([]);
    expect(
      postmortemStatusGates(
        "setPostmortem(w, before, input); const pending = before.status === 'done' || workflow.status === 'done';",
        "export function setPostmortem() { const pending = epic.status === 'done' && CLOSED.has(epic.status); const input = parseInput(raw); }",
      ),
    ).toEqual([
      "before.status === 'done'",
      "workflow.status === 'done'",
      "epic.status === 'done'",
      'CLOSED.has(epic.status)',
    ]);
  });

  it('keeps the owner PATCH pin decision in the workflow domain', () => {
    const items = readFileSync(resolve(repo, 'server/src/domain/items.ts'), 'utf8');
    expect(ownerPatchPinWrites(items)).toEqual([]);
    expect(
      ownerPatchPinWrites(
        'ownerPatch(w, input) { if (input.status === before.status) set.status_pin = input.status; } clearStatusPin(w, input) {',
      ),
    ).toEqual(['set.status_pin =']);
  });

  it('keeps every production item status update in applyTransitions', () => {
    const workflow = resolve(repo, 'server/src/domain/workflow');
    const writers = sources(workflow)
      .filter((path) => !path.endsWith('fixture-status-write.ts'))
      .flatMap((path) =>
        statusWritesIn(relative(repo, path).replaceAll('\\', '/'), readFileSync(path, 'utf8')),
      );
    expect([...new Set(writers.map((writer) => writer.replace(/:\d+$/, '')))]).toEqual([
      'server/src/domain/workflow/transitions.ts',
    ]);
  });

  it('detects raw, ORM and variable-based writes when old code is restored', () => {
    const oldCode = `
      w.update('items', id, { status: 'review' });
      const set = { status: 'done' }; w.update('items', id, set);
      const patch = {}; patch.status = 'ready'; w.update('items', id, patch);
      db.prepare('UPDATE items SET status = ? WHERE id = ?');
      db.update(items).set({ status: 'progress' });
    `;
    expect(statusWritesIn('fault.ts', oldCode)).toHaveLength(5);
  });

  it('detects quoted raw SQL and status properties in SQL files', () => {
    expect(
      statusWritesIn('fault.sql', 'UPDATE "items" SET "status" = ? WHERE id = ?;'),
    ).toHaveLength(1);
    expect(statusWritesIn('fault.ts', 'w.update("items", id, { "status": "done" });')).toHaveLength(
      1,
    );
  });

  it('detects an item status update assembled from SQL fragments', () => {
    const composed = `
      const target = 'UPDATE items SET ';
      const field = 'status = ? WHERE id = ?';
      db.prepare(target + field);
    `;
    expect(statusWritesIn('composed.ts', composed)).toHaveLength(1);
    const joined = `
      const sql = ['UPDATE items SET', 'status = ? WHERE id = ?'].join(' ');
      db.prepare(sql);
    `;
    expect(statusWritesIn('joined.ts', joined)).toHaveLength(1);
  });

  it('rejects assembled SQL from an outside helper at execution time', async () => {
    const server = createTestServer();
    try {
      loadSampleSeed(server.runtime.db, {
        now: server.clock.now(),
        docsDir: server.runtime.config.paths.docs,
      });
      const row = server.runtime.db.sqlite.prepare('SELECT id FROM items LIMIT 1').get() as {
        id: string;
      };
      const assembled = ['UPDATE items SET ', 'status = ? WHERE id = ?'].join('');
      expect(() => outsideStatusUpdate(server.runtime.db.sqlite, assembled, row.id)).toThrow(
        'item status update outside workflow writer',
      );
      server.runtime.write.run(
        { actor: OWNER_ACTOR, operation: 'test workflow writer', args: {} },
        (w) => {
          const inverse = manualStatusMove(w, row.id, 'review');
          w.event({
            type: 'item.status_changed',
            summary: 'Workflow writer test',
            item_id: row.id,
            inverse: [inverse],
          });
        },
      );
      expect(
        server.runtime.db.sqlite.prepare('SELECT status FROM items WHERE id = ?').get(row.id),
      ).toEqual({ status: 'review' });
    } finally {
      await server.cleanup();
    }
  });
});
