import { describe, expect, it } from "vitest";
import { nextSku, skuCandidate, skuStem } from "@/domain/sku";

/**
 * Item codes only have to be short, readable and unique. They are derived from
 * the item name so the same name always produces the same code on the client
 * preview and inside the API.
 */
describe("item code generation", () => {
  it("derives a readable stem from the first word with letters in it", () => {
    expect(skuStem("Mineral water 1L bottle")).toBe("MINERAL");
    expect(skuStem("  sparkling WATER  ")).toBe("SPARKLING");
    // Hyphens separate words just like spaces, so the first word wins.
    expect(skuStem("Coca-Cola 330ml can")).toBe("COCA");
    expect(skuStem("300ml Red Bull")).toBe("300ML");
    // A leading number keeps it usable when there is no word at all.
    expect(skuStem("🍜 500ml")).toBe("500ML");
    expect(skuStem("🍜")).toBe("ITEM");
    expect(skuStem("")).toBe("ITEM");
    // Long words are truncated so codes stay scannable in the table.
    expect(skuStem("Extraordinarily long product name")).toBe("EXTRAORDINAR");
  });

  it("pads the sequence so codes sort predictably", () => {
    expect(skuCandidate("Mineral water", 1)).toBe("MINERAL-001");
    expect(skuCandidate("Mineral water", 42)).toBe("MINERAL-042");
  });

  it("returns the first free code, case and whitespace insensitively", () => {
    expect(nextSku("Mineral water", [])).toBe("MINERAL-001");
    expect(nextSku("Mineral water", ["MINERAL-001"])).toBe("MINERAL-002");
    // The database compares upper(trim(sku)), so the generator must too.
    expect(nextSku("Mineral water", [" mineral-001 ", "Mineral-002"])).toBe("MINERAL-003");
    // Codes for other names never block this one.
    expect(nextSku("Mineral water", ["SOFTDRINK-001"])).toBe("MINERAL-001");
  });

  it("is deterministic, so the screen preview matches what the API stores", () => {
    const taken = ["ITEM-001", "ITEM-002"];
    expect(nextSku("🍜", taken)).toBe(nextSku("🍜", taken));
    expect(nextSku("🍜", taken)).toBe("ITEM-003");
  });
});
