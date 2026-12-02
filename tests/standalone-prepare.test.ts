import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const temporaryRoots: string[] = [];

/** Import the .mjs helper without tripping tsc's allowJs:false checks. */
async function importPrepare() {
  const url = pathToFileURL(path.join(repoRoot, "scripts", "prepare-standalone.mjs")).href;
  return (await import(/* @vite-ignore */ url)) as {
    prepareStandalone: (root: string) => string;
    ensureStandalone: (root: string) => { standalone: string; reused: boolean };
    isStaged: (root: string) => boolean;
    cleanStandalone: (root: string) => void;
    removeLegacySymlinks: (root: string) => void;
    assertCommonJsEntry: (root: string) => void;
  };
}

function chmodTree(root: string, mode: number): void {
  const stack = [root];
  while (stack.length) {
    const current = stack.pop()!;
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) if (entry.isDirectory()) stack.push(path.join(current, entry.name));
    fs.chmodSync(current, mode);
  }
}

function makeRoot(withStandalone = true) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rms-standalone-"));
  temporaryRoots.push(root);
  if (withStandalone) {
    fs.mkdirSync(path.join(root, ".next", "standalone"), { recursive: true });
    fs.writeFileSync(path.join(root, ".next", "standalone", "server.js"), "// standalone server\n");
  }
  fs.mkdirSync(path.join(root, ".next", "static", "assets"), { recursive: true });
  fs.writeFileSync(path.join(root, ".next", "static", "assets", "app.css"), "body{}\n");
  fs.mkdirSync(path.join(root, "src", "db"), { recursive: true });
  fs.writeFileSync(path.join(root, "src", "db", "schema.sql"), "CREATE TABLE t(id INTEGER);\n");
  fs.writeFileSync(path.join(root, "src", "db", "control-schema.sql"), "CREATE TABLE c(id INTEGER);\n");
  return root;
}

afterEach(() => {
  while (temporaryRoots.length) {
    const root = temporaryRoots.pop()!;
    if (path.dirname(root) !== path.resolve(os.tmpdir()) || !path.basename(root).startsWith("rms-standalone-")) {
      throw new Error("Unexpected test directory");
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("standalone preparation (replaces ln -s .next/server/chunks chunks)", () => {
  it("copies static assets and schemas, purges stale/runtime files, and needs no symlinks", async () => {
    const root = makeRoot();
    const standalone = path.join(root, ".next", "standalone");

    // Stale output from a previous build must be dropped, not merged.
    fs.mkdirSync(path.join(standalone, ".next", "static", "stale"), { recursive: true });
    fs.writeFileSync(path.join(standalone, ".next", "static", "stale", "orphan.css"), "stale\n");
    // Runtime secrets/data must never reach the production artifact.
    fs.mkdirSync(path.join(standalone, "data"), { recursive: true });
    fs.writeFileSync(path.join(standalone, "data", "rms.db"), "bytes");
    fs.writeFileSync(path.join(standalone, ".env"), "RMS_SECRET_KEY=leak\n");
    // Legacy artifacts left by an old `ln -s` step.
    try {
      fs.symlinkSync(path.join(".next", "server", "chunks"), path.join(standalone, "chunks"));
      fs.symlinkSync(path.join(".next", "server", "chunks"), path.join(root, "chunks"));
    } catch {
      // Platform without symlink support — the rest of the test still applies.
    }

    const { prepareStandalone } = await importPrepare();
    expect(prepareStandalone(root)).toBe(standalone);

    expect(fs.existsSync(path.join(standalone, ".next", "static", "assets", "app.css"))).toBe(true);
    expect(fs.existsSync(path.join(standalone, ".next", "static", "stale", "orphan.css"))).toBe(false);
    expect(fs.existsSync(path.join(standalone, "src", "db", "schema.sql"))).toBe(true);
    expect(fs.existsSync(path.join(standalone, "src", "db", "control-schema.sql"))).toBe(true);
    expect(fs.existsSync(path.join(standalone, "data"))).toBe(false);
    expect(fs.existsSync(path.join(standalone, ".env"))).toBe(false);
    expect(fs.existsSync(path.join(standalone, "chunks"))).toBe(false);
    expect(fs.existsSync(path.join(root, "chunks"))).toBe(false);
  });

  it("is idempotent across repeated runs and rebuilds", async () => {
    const root = makeRoot();
    const { prepareStandalone } = await importPrepare();

    expect(() => prepareStandalone(root)).not.toThrow();
    expect(() => prepareStandalone(root)).not.toThrow();

    // Simulate a rebuild: the source static tree changed on disk.
    fs.writeFileSync(path.join(root, ".next", "static", "assets", "app.css"), "body{color:red}\n");
    expect(() => prepareStandalone(root)).not.toThrow();
    expect(fs.readFileSync(path.join(root, ".next", "standalone", ".next", "static", "assets", "app.css"), "utf8")).toBe("body{color:red}\n");
  });

  it("fails loudly when the standalone build is missing", async () => {
    const root = makeRoot(false);
    const { prepareStandalone } = await importPrepare();
    expect(() => prepareStandalone(root)).toThrow(/Missing \.next\/standalone\/server\.js/);
  });

  it("ensureStandalone performs no writes when everything is already staged (read-only safe)", async () => {
    const root = makeRoot();
    const standalone = path.join(root, ".next", "standalone");
    const { prepareStandalone, ensureStandalone, isStaged } = await importPrepare();

    expect(isStaged(root)).toBe(false);
    expect(prepareStandalone(root)).toBe(standalone);
    expect(isStaged(root)).toBe(true);

    // Simulate a read-only deploy filesystem: nothing under the standalone
    // tree can be unlinked or recreated once its dirs lose write permission.
    chmodTree(standalone, 0o555);
    try {
      const result = ensureStandalone(root);
      expect(result).toEqual({ standalone, reused: true });
    } finally {
      chmodTree(standalone, 0o755);
    }
  });

  it("ensureStandalone stages automatically when assets are missing but the filesystem is writable", async () => {
    const root = makeRoot();
    const { ensureStandalone, isStaged } = await importPrepare();
    expect(isStaged(root)).toBe(false);
    const result = ensureStandalone(root);
    expect(result.reused).toBe(false);
    expect(isStaged(root)).toBe(true);
  });

  it("ensureStandalone fails with an actionable error when there is no standalone build", async () => {
    const root = makeRoot(false);
    const { ensureStandalone } = await importPrepare();
    expect(() => ensureStandalone(root)).toThrow(/Missing \.next\/standalone\/server\.js/);
  });
});

describe("standalone entry must stay CommonJS (AWS Amplify loads it with require())", () => {
  it("keeps the project free of type: module so Next.js emits the CommonJS entry", () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8")) as { type?: string };
    expect(manifest.type).toBeUndefined();
  });

  it("accepts the CommonJS entry Next.js writes without type: module", async () => {
    const root = makeRoot();
    const standalone = path.join(root, ".next", "standalone");
    fs.writeFileSync(path.join(standalone, "package.json"), JSON.stringify({ name: "rms" }));
    fs.writeFileSync(path.join(standalone, "server.js"), "const path = require('path')\n");
    const { prepareStandalone, assertCommonJsEntry } = await importPrepare();
    expect(() => assertCommonJsEntry(root)).not.toThrow();
    expect(() => prepareStandalone(root)).not.toThrow();
  });

  it("fails the build when the standalone package.json declares type: module", async () => {
    const root = makeRoot();
    const standalone = path.join(root, ".next", "standalone");
    fs.writeFileSync(path.join(standalone, "package.json"), JSON.stringify({ name: "rms", type: "module" }));
    fs.writeFileSync(
      path.join(standalone, "server.js"),
      "import path from 'node:path'\nimport module from 'node:module'\nconst require = module.createRequire(import.meta.url)\n",
    );
    const { prepareStandalone, assertCommonJsEntry } = await importPrepare();
    expect(() => assertCommonJsEntry(root)).toThrow(/ES module/);
    expect(() => prepareStandalone(root)).toThrow(/Remove "type": "module"/);
  });

  it("fails the build when server.js uses ES module syntax even without a package type", async () => {
    const root = makeRoot();
    const standalone = path.join(root, ".next", "standalone");
    fs.writeFileSync(path.join(standalone, "server.js"), "import path from 'node:path'\nconst dir = path.join('.')\n");
    const { prepareStandalone } = await importPrepare();
    expect(() => prepareStandalone(root)).toThrow(/ES module/);
  });
});
