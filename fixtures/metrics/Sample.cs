// expect Inventory.Find: cyc=6 cog=8 nest=3 sloc=12 params=2
class Inventory {
    Item Find(string sku, bool strict) {
        foreach (var item in items) {
            if (item.Sku == sku) {
                return item;
            }
            else if (strict) {
                try { Validate(item); }
                catch (Exception) { return null; }
            }
        }
        return fallback ?? null;
    }
}
