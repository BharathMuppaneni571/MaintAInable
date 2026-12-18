import Foundation

struct Cart {
    let items: [Item]

    // expect Cart.total: cyc=6 cog=7 nest=2 sloc=13 params=1
    func total(coupon: Bool) throws -> Double {
        var sum = 0.0
        for item in items {
            if item.qty > 0 && item.price > 0 {
                sum += Double(item.qty) * item.price
            } else if item.free {
                continue
            } else {
                throw CartError.badItem
            }
        }
        return coupon ? sum * 0.9 : sum
    }

    // expect Cart.label: cyc=3 cog=1 nest=1 sloc=7 params=1
    func label(_ status: String) -> String {
        switch status {
        case "open": return "Open"
        case "paid": return "Paid"
        default: return "Unknown"
        }
    }
}

// expect fact: cyc=2 cog=2 nest=1 sloc=4 params=1
func fact(_ n: Int) -> Int {
    guard n > 1 else { return 1 }
    return n * fact(n - 1)
}
