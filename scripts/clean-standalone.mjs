/** Remove runtime data/secrets that Next may copy into standalone output. */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cleanStandalone } from "./prepare-standalone.mjs";

// Resolve from this script's location, not cwd, so the cleanup can't
// silently no-op (or clean the wrong tree) when run from elsewhere.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
cleanStandalone(root);
console.log("Removed runtime data and environment files from standalone output.");
