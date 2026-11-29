/** Conservative defaults for existing sealed products. Prepared drinks stay in the kitchen. */
export function requiresPreparationByDefault(name: string): boolean {
  return !/\b(bottled? water|mineral water|water bottle|coca[ -]?cola|coke|pepsi|sprite|fanta|7[ -]?up|cold drink|soft drink|canned? (drink|soda|juice)|packaged? (drink|juice)|bottled? (drink|juice|soda))\b/i.test(name);
}
