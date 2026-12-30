import ts from 'typescript';

// Whole files only: durable reconstruction paths.
const files: Record<string, string | undefined> = {
  'server/restore-drill.ts': 'export/restore/migration: reconstructs household-readable exports',
  'server/seed.ts': 'export/restore/migration: reconciles seeded identities',
};

const disposition = /^(?:filtered by helper|already filters guests|returns no other person's name|Keeper-only route|export\/restore\/migration): \S.*$/;

function queryCall(node: ts.Node): node is ts.CallExpression & { expression: ts.PropertyAccessExpression } {
  return ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
    && ['query', 'prepare', 'run'].includes(node.expression.name.text);
}

function parseSource(path: string, bytes: Uint8Array) {
  const source = new TextDecoder().decode(bytes);
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const anchors: number[] = [];
  function visit(node: ts.Node) {
    if (queryCall(node)) anchors.push(node.expression.name.getStart(file) - 1);
    ts.forEachChild(node, visit);
  }
  visit(file);
  return { source, file, anchors };
}

function nodeAt(node: ts.Node, offset: number, file: ts.SourceFile): ts.Node {
  let found = node;
  ts.forEachChild(node, child => {
    if (child.getStart(file) <= offset && offset < child.end) found = nodeAt(child, offset, file);
  });
  return found;
}

const SQL_WORDS = new Set(['where', 'on', 'join', 'left', 'inner', 'cross', 'order', 'group', 'limit', 'set', 'values', 'using', 'natural', 'union', 'having', 'window', 'returning']);

/**
 * Does this users hit put a person's display name into the outer select list?
 * `u.name`, `u.*`, a bare `*`, or (for an unaliased `FROM users`) a bare `name`.
 * The select list is read from the nearest SELECT before the hit to its FROM,
 * so an ORDER BY name or a WHERE on name is not a name a client receives.
 */
export function selectsUserName(sql: string, hitInSql: number, hitLength: number): boolean {
  // Parenthesis depth at every offset, so the SELECT that owns this FROM/JOIN
  // is the nearest one at the hit's own depth (not a subquery's), and its list
  // ends at the first FROM back at that depth.
  const depth: number[] = [];
  let level = 0;
  for (let i = 0; i < sql.length; i++) {
    if (sql[i] === ')') level--;
    depth.push(level);
    if (sql[i] === '(') level++;
  }
  const at = depth[hitInSql] ?? 0;
  const select = [...sql.slice(0, hitInSql).matchAll(/\bSELECT\b/gi)].filter((m) => depth[m.index!] === at).at(-1);
  if (!select) return false;
  const start = select.index! + select[0].length;
  const from = [...sql.slice(start).matchAll(/\bFROM\b/gi)].find((m) => depth[start + m.index!] === at);
  const list = sql.slice(start, from ? start + from.index! : sql.length);
  const word = sql.slice(hitInSql + hitLength).match(/^\s+(?:AS\s+)?([A-Za-z_]\w*)/i)?.[1];
  const alias = word && !SQL_WORDS.has(word.toLowerCase()) ? word : null;
  if (/(?:^|[\s,])\*(?=\s|,|$)/.test(list)) return true;
  if (alias && new RegExp(`\\b${alias}\\.(?:name\\b|\\*)`).test(list)) return true;
  if (/\busers\.(?:name\b|\*)/i.test(list)) return true;
  return !alias && /(?:^|[^.\w$])name\b(?!\s*\()/i.test(list);
}

/** Every users site, with whether its select list hands out a display name. */
export function guestNameSites(path: string, bytes: Uint8Array) {
  return scanSites(path, bytes);
}

export function guestSites(path: string, bytes: Uint8Array) {
  return scanSites(path, bytes).map(({ selectsName: _, ...site }) => site);
}

function scanSites(path: string, bytes: Uint8Array) {
  const { source, file, anchors } = parseSource(path, bytes);
  const lines = source.split('\n');
  const sites: { path: string; line: number; text: string; reason: string | null; selectsName: boolean }[] = [];
  // AST string ownership excludes TypeScript arrays and comments. Identifier
  // boundaries exclude users_archive; the quoted form includes escaped TS quotes.
  const joins = /(?:\b(?:JOIN|FROM)\s+|,\s*)(?:users(?![\w$])|\\?"users\\?")(?![\w$])/gi;
  for (const hit of source.matchAll(joins)) {
    const offset = hit.index!;
    const leaf = nodeAt(file, offset, file);
    let sql: ts.Node | undefined = leaf;
    while (sql && !ts.isStringLiteral(sql) && !ts.isNoSubstitutionTemplateLiteral(sql) && !ts.isTemplateExpression(sql)) sql = sql.parent;
    if (!sql) continue;
    if (hit[0].startsWith(',') && !/\bFROM\b/i.test(source.slice(sql.getStart(file), offset))) continue;

    let statement: ts.Node | undefined = leaf;
    let ownAnchor: number | undefined;
    // Stop at the nearest statement. For a condition or loop header this is
    // the control statement itself; queries in its body are after the hit.
    while (statement && (!ts.isStatement(statement) || ts.isBlock(statement))) {
      if (ownAnchor === undefined && queryCall(statement)) ownAnchor = statement.expression.name.getStart(file) - 1;
      statement = statement.parent;
    }
    const start = statement?.getStart(file) ?? sql.getStart(file);
    const line = file.getLineAndCharacterOfPosition(offset).line;
    const commentAbove = (atLine: number): string | undefined => {
      for (let candidate = Math.max(0, atLine - 3); candidate < atLine; candidate++) {
        const reason = lines[candidate]!.match(/^\s*\/\/ guests:\s*(\S.*)$/)?.[1];
        if (!reason || !disposition.test(reason)) continue;
        const commentStart = file.getPositionOfLineAndCharacter(candidate, 0);
        const commentEnd = commentStart + lines[candidate]!.length;
        // Above the statement, only whitespace may separate the comment and
        // its owner. Inside it, another query anchor is a hard boundary.
        if (commentStart < start && source.slice(commentEnd, start).trim()) continue;
        if (anchors.some(anchor => commentEnd < anchor && anchor < offset && anchor !== ownAnchor)) continue;
        return reason;
      }
    };
    const reason = files[path]
      ?? (path.startsWith('server/migrations/') ? 'export/restore/migration: schema migration' : undefined)
      ?? commentAbove(line)
      ?? commentAbove(file.getLineAndCharacterOfPosition(ownAnchor ?? start).line)
      ?? commentAbove(file.getLineAndCharacterOfPosition(start).line);
    const sqlStart = sql.getStart(file);
    const selectsName = selectsUserName(source.slice(sqlStart, sql.end), offset - sqlStart, hit[0].length);
    sites.push({ path, line: line + 1, text: lines[line]!.trim(), reason: reason && disposition.test(reason) ? reason : null, selectsName });
  }
  return sites;
}
