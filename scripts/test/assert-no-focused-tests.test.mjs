import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

const script = fileURLToPath(
  new URL("../assert-no-focused-tests.mjs", import.meta.url),
);

test("focused-test guard rejects Jest and Playwright .only declarations", () => {
  const fixtureDirectory = mkdtempSync(join(tmpdir(), "focused-test-guard-"));
  const fixture = join(fixtureDirectory, "fixture.e2e-spec.ts");
  writeFileSync(fixture, "test.only('must not run alone', () => {});\n");

  try {
    const result = spawnSync(process.execPath, [script, fixtureDirectory], {
      encoding: "utf8",
    });

    assert.equal(result.status, 1);
    assert.match(result.stderr, /Focused test declarations are forbidden/);
    assert.match(result.stderr, /fixture\.e2e-spec\.ts/);
  } finally {
    rmSync(fixtureDirectory, { recursive: true, force: true });
  }
});

test("focused-test guard rejects bracketed, whitespace, and each-focused declarations", () => {
  const fixtureDirectory = mkdtempSync(join(tmpdir(), "focused-test-guard-"));
  const fixture = join(fixtureDirectory, "focused.e2e-spec.ts");
  writeFileSync(
    fixture,
    [
      "test ['only'] ('bracketed', () => {});",
      "it\n  . only ('whitespace', () => {});",
      "describe.each([['case']]) .only('each', () => {});",
    ].join("\n"),
  );

  try {
    const result = spawnSync(process.execPath, [script, fixtureDirectory], {
      encoding: "utf8",
    });

    assert.equal(result.status, 1);
    assert.match(result.stderr, /focused\.e2e-spec\.ts:1/);
    assert.match(result.stderr, /focused\.e2e-spec\.ts:2/);
    assert.match(result.stderr, /focused\.e2e-spec\.ts:4/);
  } finally {
    rmSync(fixtureDirectory, { recursive: true, force: true });
  }
});

test("focused-test guard rejects Playwright describe and Jest concurrent focus chains", () => {
  const fixtureDirectory = mkdtempSync(join(tmpdir(), "focused-test-guard-"));
  const fixture = join(fixtureDirectory, "chained-focus.e2e-spec.ts");
  writeFileSync(
    fixture,
    [
      "test.describe.only('playwright', () => {});",
      "test ['concurrent'] ['only'] ('jest test', () => {});",
      "it\n  . concurrent\n  . only ('jest it', () => {});",
      "test ['describe'] ['only'] ('bracketed playwright', () => {});",
    ].join("\n"),
  );

  try {
    const result = spawnSync(process.execPath, [script, fixtureDirectory], {
      encoding: "utf8",
    });

    assert.equal(result.status, 1);
    assert.match(result.stderr, /chained-focus\.e2e-spec\.ts:1/);
    assert.match(result.stderr, /chained-focus\.e2e-spec\.ts:2/);
    assert.match(result.stderr, /chained-focus\.e2e-spec\.ts:3/);
    assert.match(result.stderr, /chained-focus\.e2e-spec\.ts:6/);
  } finally {
    rmSync(fixtureDirectory, { recursive: true, force: true });
  }
});

test("focused-test guard does not treat a later string as an each focus chain", () => {
  const fixtureDirectory = mkdtempSync(join(tmpdir(), "focused-test-guard-"));
  const fixture = join(fixtureDirectory, "ordinary.e2e-spec.ts");
  writeFileSync(
    fixture,
    [
      "test.each([['case']])('runs every case', () => {});",
      "const message = 'this prose mentions .only but is not a focused test';",
    ].join("\n"),
  );

  try {
    const result = spawnSync(process.execPath, [script, fixtureDirectory], {
      encoding: "utf8",
    });

    assert.equal(result.status, 0);
  } finally {
    rmSync(fixtureDirectory, { recursive: true, force: true });
  }
});
