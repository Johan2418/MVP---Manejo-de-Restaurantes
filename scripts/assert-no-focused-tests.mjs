import { readdirSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const testFilePattern = /(?:\.spec|\.test|\.e2e-spec)\.[cm]?[jt]sx?$/;
const testStartPattern = /(?<![.$\w])\b(?:test|it|describe)\b/g;
const legacyFocusPattern = /\b(?:fit|fdescribe)\s*\(/g;

function collectTestFiles(path) {
  const entry = statSync(path);
  if (entry.isFile()) return testFilePattern.test(path) ? [path] : [];

  return readdirSync(path, { withFileTypes: true }).flatMap((child) => {
    if (child.name === "node_modules" || child.name.startsWith(".")) return [];
    return collectTestFiles(resolve(path, child.name));
  });
}

export function findFocusedTests(paths) {
  return paths
    .flatMap((path) => collectTestFiles(resolve(path)))
    .flatMap((path) => {
      const source = readFileSync(path, "utf8");
      const indexes = new Set([
        ...[...source.matchAll(testStartPattern)]
          .filter((match) => hasFocusedPropertyChain(source, match))
          .map((match) => match.index),
        ...[...source.matchAll(legacyFocusPattern)].map((match) => match.index),
      ]);
      return [...indexes].map((index) => ({
        path,
        line: source.slice(0, index).split(/\r?\n/).length,
      }));
    });
}

function hasFocusedPropertyChain(source, match) {
  let cursor = match.index + match[0].length;
  let focused = false;

  while (true) {
    const property = readProperty(source, cursor);
    if (!property) return focused;

    focused ||= property.name === "only";
    cursor = property.cursor;
    if (property.name === "each") cursor = skipEachArguments(source, cursor);
  }
}

function readProperty(source, cursor) {
  cursor = skipWhitespace(source, cursor);
  if (source[cursor] === ".") {
    const identifier = source.slice(cursor + 1).match(/^\s*([A-Za-z_$][\w$]*)/);
    if (!identifier) return null;
    return {
      name: identifier[1],
      cursor: cursor + 1 + identifier[0].length,
    };
  }

  if (source[cursor] !== "[") return null;
  cursor = skipWhitespace(source, cursor + 1);
  const quote = source[cursor];
  if (quote !== '"' && quote !== "'") return null;
  const end = skipQuoted(source, cursor);
  const name = source.slice(cursor + 1, end - 1);
  cursor = skipWhitespace(source, end);
  if (source[cursor] !== "]") return null;
  return { name, cursor: cursor + 1 };
}

function skipEachArguments(source, cursor) {
  cursor = skipWhitespace(source, cursor);
  if (source[cursor] === "(") return skipParenthesized(source, cursor);
  if (source[cursor] === "`") return skipQuoted(source, cursor);
  return cursor;
}

function skipParenthesized(source, cursor) {
  let depth = 0;
  for (; cursor < source.length; cursor += 1) {
    const character = source[cursor];
    if (character === '"' || character === "'" || character === "`") {
      cursor = skipQuoted(source, cursor) - 1;
      continue;
    }
    if (character === "(") depth += 1;
    if (character === ")" && --depth === 0) return cursor + 1;
  }
  return source.length;
}

function skipQuoted(source, cursor) {
  const quote = source[cursor];
  for (cursor += 1; cursor < source.length; cursor += 1) {
    if (source[cursor] === "\\") {
      cursor += 1;
      continue;
    }
    if (source[cursor] === quote) return cursor + 1;
  }
  return source.length;
}

function skipWhitespace(source, cursor) {
  while (/\s/.test(source[cursor] ?? "")) cursor += 1;
  return cursor;
}

export function assertNoFocusedTests(paths) {
  const declarations = findFocusedTests(paths);
  if (declarations.length === 0) return;

  const locations = declarations
    .map(({ path, line }) => `  ${path}:${line}`)
    .join("\n");
  throw new Error(`Focused test declarations are forbidden:\n${locations}`);
}

const isDirectExecution =
  process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];

if (isDirectExecution) {
  try {
    const paths = process.argv.slice(2);
    if (paths.length === 0) {
      throw new Error("Provide at least one path to scan for focused tests.");
    }
    assertNoFocusedTests(paths);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
