/**
 * Prepare Next.js standalone output for startup — without symlinks.
 *
 * Replaces the old `ln -s .next/server/chunks chunks` workaround. That hack
 * broke in three ways:
 *   1. A relative symlink target resolves from the link's directory, not the
 *      shell's cwd, so it pointed at the wrong place once
 *      standalone/server.js changed cwd to its own directory.
 *   2. `ln -s` without `-f` fails on re-run ("File exists"), so restarts and
 *      redeploys broke.
 *   3. Symlinks don't survive zip/tar deploys (Amplify, Render) or Windows
 *      checkouts, and can dangle when the target doesn't exist yet.
 *
 * Next.js standalone already bundles server chunks under
 * `.next/standalone/.next/server/chunks` and resolves them relative to
 * server.js, so the only assets that must be staged are `.next/static` and
 * the runtime-loaded SQL schemas. They are copied (never linked).
 *
 * Two entry points:
 *   - `prepareStandalone(root)` — build-time staging. Strict: cleans runtime
 *     data/secrets, removes stale copies, then copies static assets and
 *     schemas. Runs from `postbuild`, where the filesystem is writable.
 *   - `ensureStandalone(root)` — startup. If everything is already staged, it
 *     does no writes at all (Amplify/Lambda-style read-only filesystems).
 *     Otherwise it falls back to a build-time prepare and fails with an
 *     actionable message if the filesystem is read-only.
 *
 * The standalone entry must stay CommonJS. Next.js writes
 * `.next/standalone/server.js` as an ES module whenever the project's
 * package.json declares `"type": "module"`, and AWS Amplify's compute entry
 * loads that file with `require()`. `assertCommonJsEntry` turns the resulting
 * runtime 502 into a build failure.
 *
 * Never `ln -s` anything here: startup code that writes into `.next` crashes
 * on read-only deploy filesystems.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCHEMA_FILES = ["schema.sql", "control-schema.sql"];

function standaloneDir(root) {
  return path.join(root, ".next", "standalone");
}

function staticAssetsPresent(standalone) {
  const staticDir = path.join(standalone, ".next", "static");
  try {
    if (!fs.statSync(staticDir).isDirectory()) return false;
    // A staged build ships real content (at minimum the asset manifests); an
    // empty or half-copied tree must not pass as "ready".
    const stack = [staticDir];
    while (stack.length) {
      const current = stack.pop();
      for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
        if (entry.isDirectory()) stack.push(path.join(current, entry.name));
        else return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

/** True when server.js, staged static assets and both schemas are present. */
export function isStaged(root) {
  const standalone = standaloneDir(root);
  if (!fs.existsSync(path.join(standalone, "server.js"))) return false;
  if (!staticAssetsPresent(standalone)) return false;
  return SCHEMA_FILES.every((name) => fs.existsSync(path.join(standalone, "src", "db", name)));
}

/**
 * Fail the build when the standalone entry is an ES module.
 *
 * Next.js emits `.next/standalone/server.js` as ESM whenever the project's
 * package.json declares `"type": "module"`, and copies that package.json into
 * the standalone root. AWS Amplify's compute entry then loads the file with
 * `require()` (CommonJS) and Node refuses:
 *
 *   Failed to load server entry "./server.js" (cjs):
 *   require() of ES Module /var/task/server.js from /var/task/proxy-entrypoint.mjs not supported
 *
 * The deployment reports success and every request returns 502, so catch it
 * here: the build fails with the fix instead of shipping a dead artifact.
 */
export function assertCommonJsEntry(root) {
  const standalone = standaloneDir(root);
  const server = path.join(standalone, "server.js");
  if (!fs.existsSync(server)) return; // prepareStandalone reports the missing build.
  let type;
  const manifest = path.join(standalone, "package.json");
  if (fs.existsSync(manifest)) {
    try {
      type = JSON.parse(fs.readFileSync(manifest, "utf8")).type;
    } catch {
      // Not a package.json this build wrote; the source check below still applies.
    }
  }
  // Next's ESM preamble sits at the top of the file and the inlined config that
  // follows is one long line, so only the head is scanned for import syntax.
  const head = fs.readFileSync(server, "utf8").split("\n", 16).join("\n");
  const esmSyntax = /^\s*import\s/m.test(head) || /\bimport\.meta\b/.test(head);
  if (type !== "module" && !esmSyntax) return;
  throw new Error(
    "The standalone server entry is an ES module, but AWS Amplify's compute entry loads " +
      ".next/standalone/server.js with require() (CommonJS) and Node refuses — the deploy " +
      "would succeed and then answer every request with 502. Remove \"type\": \"module\" from " +
      "package.json so Next.js emits the CommonJS entry, then rebuild.",
  );
}

/** Remove runtime data/secrets Next may copy into standalone output. */
export function cleanStandalone(root) {
  const standalone = standaloneDir(root);
  if (!fs.existsSync(standalone)) return;
  for (const name of ["data", "data-demo", "backups"]) {
    fs.rmSync(path.join(standalone, name), { recursive: true, force: true });
  }
  for (const name of fs.readdirSync(standalone)) {
    if (/^\.env(?:\.|$)/.test(name)) fs.rmSync(path.join(standalone, name), { recursive: true, force: true });
  }
}

/**
 * Remove legacy symlink artifacts (e.g. a `chunks` link left by an old
 * `ln -s .next/server/chunks chunks` step). Only symlinks are removed —
 * real files and directories are never touched. Best effort: on a read-only
 * filesystem the link stays, which is harmless because nothing reads it.
 */
export function removeLegacySymlinks(root) {
  const standalone = standaloneDir(root);
  for (const dir of [root, standalone]) {
    for (const name of ["chunks", "static"]) {
      const target = path.join(dir, name);
      try {
        if (fs.lstatSync(target).isSymbolicLink()) {
          fs.rmSync(target, { force: true });
          console.warn(`Removed stale symlink ${target} left by an older deploy script.`);
        }
      } catch (error) {
        if (error && error.code !== "ENOENT" && error.code !== "EROFS" && error.code !== "EPERM") throw error;
      }
    }
  }
}

/** Build-time staging: strict, always rewrites, fails loudly. */
export function prepareStandalone(root) {
  const standalone = standaloneDir(root);
  const server = path.join(standalone, "server.js");
  if (!fs.existsSync(server)) {
    throw new Error("Missing .next/standalone/server.js. Run npm run build first.");
  }
  assertCommonJsEntry(root);
  cleanStandalone(root);
  removeLegacySymlinks(root);

  const staticSource = path.join(root, ".next", "static");
  if (!fs.existsSync(staticSource)) {
    throw new Error("Missing .next/static. Run npm run build first.");
  }
  const staticDest = path.join(standalone, ".next", "static");
  // Idempotent: drop stale output first so rebuilds can't leave orphans.
  fs.rmSync(staticDest, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(staticDest), { recursive: true });
  fs.cpSync(staticSource, staticDest, { recursive: true });

  fs.mkdirSync(path.join(standalone, "src", "db"), { recursive: true });
  for (const name of SCHEMA_FILES) {
    fs.copyFileSync(path.join(root, "src", "db", name), path.join(standalone, "src", "db", name));
  }
  return standalone;
}

/**
 * Startup entry: no writes when the artifact is already staged (safe on
 * read-only deploy filesystems such as AWS Amplify Hosting compute). Falls
 * back to a full prepare and, if the filesystem is read-only, throws an
 * error that says what to do instead of an opaque EROFS.
 */
export function ensureStandalone(root) {
  if (isStaged(root)) return { standalone: standaloneDir(root), reused: true };
  try {
    return { standalone: prepareStandalone(root), reused: false };
  } catch (error) {
    const code = error && error.code;
    const detail = error && error.message ? error.message : String(error);
    if (code === "EROFS" || code === "EPERM" || code === "EACCES") {
      throw new Error(
        `Standalone assets are not staged and the filesystem is read-only (${detail}). ` +
          "Stage them at build time: run `npm run build` (the postbuild step copies .next/static and the SQL schemas into .next/standalone).",
      );
    }
    throw error;
  }
}

// CLI entry: `node scripts/prepare-standalone.mjs`
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  try {
    const { reused } = ensureStandalone(root);
    // Also runs when the output was already staged, so a redeploy cannot ship
    // an ES module entry just because nothing needed staging.
    assertCommonJsEntry(root);
    console.log(
      reused
        ? "Standalone output is already staged; nothing to do."
        : "Prepared standalone output (static assets + schemas staged, no symlinks).",
    );
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
