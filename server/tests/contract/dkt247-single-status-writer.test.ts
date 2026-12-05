import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import ts from 'typescript';

const root = resolve(import.meta.dirname, '../../src');
const workflow = resolve(root, 'domain/workflow');

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory()
      ? sources(path)
      : entry.name.endsWith('.ts') || entry.name.endsWith('.sql')
        ? [path]
        : [];
  });
}

/** Reports item status updates in production source, including a variable set
 * passed to the writer and raw SQL. Item creation is deliberately outside this
 * guard: it assigns the initial value rather than changing a stored status. */
function statusWritesIn(path: string, text: string): string[] {
  const found: string[] = [];
  if (path.endsWith('.sql'))
    return /\bUPDATE\s+["`]?items["`]?\s+SET\b[^;]*?\b["`]?status["`]?\s*=/i.test(text)
      ? [`${path}:1`]
      : [];
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const label = (node: ts.Node) =>
    `${path}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`;
  const itemSets = new Set<string>();
  const hasStatus = (node: ts.Node): boolean =>
    ts.isObjectLiteralExpression(node) &&
    node.properties.some(
      (property) =>
        (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) &&
        (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) &&
        property.name.text === 'status',
    );
  const collectSets = (node: ts.Node) => {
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
      if (
        /\bUPDATE\s+["`]?items["`]?\s+SET\b[\s\S]*?\b["`]?status["`]?\s*=/i.test(
          node.getText(source),
        )
      )
        found.push(label(node));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

function outsideStatusWrites(): string[] {
  const found: string[] = [];
  for (const path of sources(root)) {
    if (path.startsWith(workflow + '\\') || path.startsWith(workflow + '/')) continue;
    found.push(...statusWritesIn(relative(root, path), readFileSync(path, 'utf8')));
  }
  return [...new Set(found)].sort();
}

describe('DKT-267 single item status writer', () => {
  it('has no item status update outside domain/workflow', () => {
    expect(outsideStatusWrites()).toEqual([]);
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
});
