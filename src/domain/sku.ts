/**
 * Item-code (SKU) generation.
 *
 * A stock item needs a code before it can be created. Typing one for every
 * bottle of water is busywork — the code only has to be short, readable and
 * unique — so the Add Item dialog offers a generated code and the server
 * generates one when the client sends an empty value.
 *
 * The format is `<NAME>-<NNN>`: the first alphanumeric word of the item name,
 * uppercased, followed by the smallest number that is still free.
 *
 *   Mineral water 1L bottle -> MINERAL-001
 *   Coca-Cola 330ml         -> COCACOLA-001   (the "-" inside a word is dropped)
 *   330ml can               -> ITEM-001       (nothing alphabetic to use)
 */

/** Longest stem kept from the item name; keeps codes scannable and column-sized. */
const MAX_STEM = 12;

/**
 * Reduce an item name to a code stem: the first word with letters in it,
 * stripped to A–Z/0–9. Everything is derived from the name so a code is never
 * random and can be regenerated identically from the same input.
 */
export function skuStem(name: string): string {
  const words = String(name ?? "")
    .toUpperCase()
    // Punctuation and currency marks never belong in a scanned code.
    .replace(/[^A-Z0-9\s]+/g, " ")
    .split(/\s+/);
  const word = words.find((part) => /[A-Z]/.test(part)) ?? "";
  const stem = word.slice(0, MAX_STEM);
  return stem || "ITEM";
}

/**
 * Build a candidate code for `index` (1-based) so the caller can walk upward
 * until it finds one that is free. Codes are zero-padded to keep sorting sane
 * in the item list.
 */
export function skuCandidate(name: string, index: number): string {
  const stem = skuStem(name);
  return `${stem}-${String(index).padStart(3, "0")}`;
}

/**
 * First free code for `name`.
 *
 * `taken` is compared case-insensitively without surrounding whitespace, which
 * matches the uniqueness rule enforced by the database triggers
 * (`upper(trim(sku))`), so a generated code can never collide with a stored one.
 */
export function nextSku(name: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map((code) => code.trim().toUpperCase()));
  for (let index = 1; index <= 999; index += 1) {
    const candidate = skuCandidate(name, index);
    if (!used.has(candidate)) return candidate;
  }
  // Only reachable after 999 items with the same leading word — fall back to the
  // bare stem and let the caller's uniqueness check push it further.
  return skuStem(name);
}

/**
 * Client-side guess for a not-yet-saved item: prefers the code the server
 * would build from the same name, but avoids the codes already on screen.
 */
export function previewSku(name: string, taken: Iterable<string>): string {
  return nextSku(name, taken);
}
