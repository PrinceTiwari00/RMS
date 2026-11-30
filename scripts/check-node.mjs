#!/usr/bin/env node
/**
 * Build preflight: fail with one readable line when the current Node cannot
 * run RMS, instead of a cryptic `ERR_UNKNOWN_BUILTIN_MODULE: node:sqlite`
 * deep inside `next build` ("Collecting page data").
 *
 * Wired as the `prebuild` npm hook, so every `npm run build` — local, Docker,
 * Render, AWS Amplify — is checked before Next.js starts.
 *
 * Why this matters on AWS Amplify Hosting: the build image IGNORES
 * `.node-version`, `.nvmrc` and package.json `engines`. The only thing that
 * selects the Node version there is the `nvm install` / `nvm use` pin in
 * amplify.yml (and the SSR compute runtime follows the build's Node major).
 * Without the pin, Amplify builds on its default Node and dies here.
 *
 * RMS uses the built-in `node:sqlite` module (src/db/client.ts), which only
 * works without a flag from Node 22.13.0 (22.x line) / 23.4.0 (23.x line)
 * onwards; it does not exist at all before 22.5.0. The project's pinned
 * version lives in `.node-version`.
 */

const PIN = "22.22.3"; // keep in sync with .node-version

function tuple(version) {
  return version.split(".").map((part) => Number.parseInt(part, 10));
}

function sqliteStatus() {
  return import("node:sqlite").then(
    (mod) => (typeof mod.DatabaseSync === "function" ? "ok" : "no-database-sync"),
    () => "missing",
  );
}

const node = process.versions.node;
const status = await sqliteStatus();

if (status === "ok") {
  console.log(`check-node: Node ${node} provides node:sqlite — building.`);
  process.exit(0);
}

const detail =
  status === "missing"
    ? "the built-in node:sqlite module cannot be loaded (it exists only from Node 22.5.0, and without --experimental-sqlite only from 22.13.0)"
    : "node:sqlite loaded but exports no DatabaseSync class, which src/db/client.ts imports";

console.error(
  [
    "",
    `RMS cannot build on Node ${node} (${process.execPath}): ${detail}.`,
    "",
    "  Fix — use the project's pinned Node:",
    `    nvm install ${PIN} && nvm use ${PIN}      # or: nvm install && nvm use  (.node-version)`,
    "",
    "  AWS Amplify Hosting: keep the `nvm install` / `nvm use` lines at the top of",
    "  amplify.yml. Amplify ignores .node-version, .nvmrc and package.json engines,",
    "  so those lines are the only thing that selects Node for the build (and the",
    "  SSR runtime follows whichever Node major built the app).",
    "",
  ].join("\n"),
);
process.exit(1);
