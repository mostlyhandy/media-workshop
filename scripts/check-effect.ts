import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import ts from 'typescript';

const errors: string[] = [];
const runnerNames = /^(runPromise|runSync|runFork|runCallback)(Exit|With|ExitWith)?$/;
let runtimeCount = 0;
let entryCount = 0;

const config = ts.getParsedCommandLineOfConfigFile('tsconfig.json', {}, {
  ...ts.sys,
  onUnRecoverableConfigFileDiagnostic: (diagnostic) => { throw new Error(String(diagnostic.messageText)); },
});
if (!config) throw new Error('Could not load tsconfig.json.');
// AOT bundles the compiler, but the standard library declarations stay in node_modules.
const host = ts.createCompilerHost(config.options);
host.getDefaultLibLocation = () => resolve('node_modules/typescript/lib');
host.getDefaultLibFileName = (options) => resolve('node_modules/typescript/lib', ts.getDefaultLibFileName(options));
const program = ts.createProgram(config.fileNames, config.options, host);
if (!program.getSourceFiles().some((file) => file.fileName.endsWith('/lib.es5.d.ts')))
  throw new Error('Could not load the TypeScript standard library.');
const checker = program.getTypeChecker();

function effectMember(node: ts.Node): string | undefined {
  if (!ts.isIdentifier(node) && !ts.isStringLiteral(node)) return;
  if (node.text !== 'make' && node.text !== 'forkDetach' && !runnerNames.test(node.text)) return;
  const access = ts.isElementAccessExpression(node.parent) ? node.parent : node;
  let decl: ts.Node | undefined = checker.getTypeAtLocation(access).getCallSignatures()[0]?.declaration;
  if (!decl) return;
  const module = /\/effect\/dist\/(Effect|ManagedRuntime)\.d\.ts$/.exec(decl.getSourceFile().fileName)?.[1];
  if (!module) return;
  while (decl && !ts.isPropertySignature(decl) && !ts.isVariableDeclaration(decl) && !ts.isFunctionDeclaration(decl))
    decl = decl.parent;
  if (decl?.name && ts.isIdentifier(decl.name)) return module + '.' + decl.name.text;
}

function checkSource(path: string, file: ts.SourceFile): void {
  const isTest = path.endsWith('.test.ts') || path.endsWith('.test.tsx');
  const report = (node: ts.Node, message: string) => {
    const { line } = file.getLineAndCharacterOfPosition(node.getStart(file));
    errors.push(`${path}:${line + 1} ${message}`);
  };
  const visit = (node: ts.Node) => {
    if (node.kind === ts.SyntaxKind.AnyKeyword) report(node, 'Use an explicit type or unknown.');
    if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) {
      let inner = node.expression;
      while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
      if ((ts.isAsExpression(inner) || ts.isTypeAssertionExpression(inner)) &&
          inner.type.kind === ts.SyntaxKind.UnknownKeyword)
        report(node, 'Decode unknown input instead of casting it twice.');
    }
    if (!isTest) {
      const call = effectMember(node);
      if (call === 'ManagedRuntime.make') {
        if (path !== 'src/main/index.ts' || !ts.isPropertyAccessExpression(node.parent) ||
            !ts.isCallExpression(node.parent.parent))
          report(node, 'Create the managed runtime in Electron main.');
        runtimeCount++;
      } else if (call && runnerNames.test(call.split('.')[1] ?? '')) {
        let owner: ts.Node | undefined = node;
        while (owner && !ts.isFunctionLike(owner)) owner = owner.parent;
        if (path === 'src/main/index.ts' && node.parent.getText(file) === 'runtime.runPromise' &&
            ts.isCallExpression(node.parent.parent) &&
            owner && ts.isFunctionDeclaration(owner) && owner.name?.text === 'runEntry') entryCount++;
        else report(node, 'Run Effects through the declared Electron entry point.');
      } else if (call === 'Effect.forkDetach') report(node, 'Attach the fiber to an owning scope.');
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
}

for (const file of program.getSourceFiles()) {
  const path = relative(process.cwd(), file.fileName).replaceAll('\\', '/');
  if (path.startsWith('src/') && !file.isDeclarationFile) checkSource(path, file);
}
if (runtimeCount !== 1 || entryCount !== 1)
  errors.push(`Expected one managed runtime and one runner. Found ${runtimeCount} and ${entryCount}.`);

const olderShell = 'ta' + 'uri';
const olderUi = 'sve' + 'lte';
const olderBuild = 'car' + 'go';
const contentPattern = [
  olderShell, olderUi, olderBuild,
  'webkit2' + 'gtk', 'w' + 'ry',
].join('|');
const tracked = spawnSync('git', ['ls-files', '-z'], { encoding: 'utf8' });
if (tracked.status !== 0) errors.push(tracked.stderr.toString().trim());
const filenamePattern = new RegExp(`${olderShell}|${olderUi}|${olderBuild}|\\.rs$`, 'i');
for (const path of tracked.stdout.toString().split('\0'))
  if (path !== 'native/apple/main.rs' && filenamePattern.test(path)) errors.push(`Legacy file ${path}`);

// Third-party authors and license texts name the language used by librsvg.
// Accept only the exact reviewed text here, including in a public checkout.
const attribution = 'packaging/notices/librsvg-components.txt';
if (createHash('sha256').update(readFileSync(attribution)).digest('hex') !==
    'b9781cf1117966b098ce6e57acf1b6c08d0e71976ee10df96ac4a50f93db4f01')
  errors.push('Review the librsvg notices before changing the pinned inventory.');
const matches = spawnSync('git', ['grep', '-niE', contentPattern, '--', ':!bun.lock', ':!' + attribution], { encoding: 'utf8' });
if (matches.status === 0) errors.push(matches.stdout.toString().trim());
else if (matches.status !== 1) errors.push(matches.stderr.toString().trim());

const language = spawnSync('git', ['grep', '-niE', '(^|[^[:alnum:]_])' + 'ru' + 'st' + '([^[:alnum:]_]|$)',
  '--', ':!bun.lock', ':!' + attribution, ':!native/apple/main.rs', ':!native/apple/adapter.m', ':!scripts/build-apple.ts'], { encoding: 'utf8' });
if (language.status === 0) errors.push(language.stdout.toString().trim());
else if (language.status !== 1) errors.push(language.stderr.toString().trim());

if (errors.length) {
  for (const error of errors) console.error(error);
  process.exitCode = 1;
} else {
  console.log('Effect entry point, TypeScript types, and tracked files passed.');
}
