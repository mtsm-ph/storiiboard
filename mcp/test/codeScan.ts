import ts from 'typescript';

// Reading the server's code as code (7.10 round 4), for the boundary scans in boundary.test.ts and server.test.ts:
// TypeScript's own parser, so a comment, a string or a regular expression is never mistaken for code, nor code for one.

const kindOf = (name: string): ts.ScriptKind => (/\.tsx$/.test(name) ? ts.ScriptKind.TSX : /\.ts$/.test(name) ? ts.ScriptKind.TS : ts.ScriptKind.JS);

const parse = (name: string, text: string): ts.SourceFile => ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, kindOf(name));

/** The code with every comment left out, printed again by TypeScript: a dynamic import named only in a comment is gone. */
export function withoutComments(name: string, text: string): string {
  return ts.createPrinter({ removeComments: true }).printFile(parse(name, text));
}

/** In a type, and not a class's `extends` (which is a value: the class it extends). */
function inType(node: ts.Node): boolean {
  for (let at = node.parent; !ts.isSourceFile(at); at = at.parent) {
    if (ts.isHeritageClause(at)) return at.parent.kind === ts.SyntaxKind.InterfaceDeclaration;
    if (ts.isTypeNode(at) && !ts.isExpressionWithTypeArguments(at)) return true;
    if (ts.isInterfaceDeclaration(at) || ts.isTypeAliasDeclaration(at)) return true;
  }
  return false;
}

/**
 * Every place the global `Function` is used as a value (called, constructed, read, passed, extended), each as its line
 * of code: never a TypeScript type (`: Function`), nor some object's own property named so (`x.Function`).
 */
export function functionAsValue(name: string, text: string): string[] {
  const file = parse(name, text);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && node.text === 'Function') {
      const parent = node.parent;
      const ownName =
        (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
        (ts.isPropertyAssignment(parent) && parent.name === node) ||
        (ts.isPropertyDeclaration(parent) && parent.name === node) ||
        (ts.isPropertySignature(parent) && parent.name === node) ||
        (ts.isMethodDeclaration(parent) && parent.name === node);
      if (!ownName && !inType(node)) {
        const { line } = file.getLineAndCharacterOfPosition(node.getStart(file));
        found.push(`${name}:${String(line + 1)}: ${parent.getText(file).slice(0, 120)}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}
