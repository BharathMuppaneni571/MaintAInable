package sample

class Cart(private val items: List<Item>) {
    // expect Cart.total: cyc=6 cog=8 nest=2 sloc=13 params=1
    fun total(coupon: Boolean): Double {
        var sum = 0.0
        for (item in items) {
            if (item.qty > 0 && item.price > 0) {
                sum += item.qty * item.price
            } else if (item.free) {
                continue
            } else {
                throw IllegalArgumentException("bad item")
            }
        }
        return if (coupon) sum * 0.9 else sum
    }

    // expect Cart.label: cyc=3 cog=1 nest=1 sloc=7 params=1
    fun label(status: String): String {
        return when (status) {
            "open" -> "Open"
            "paid" -> "Paid"
            else -> "Unknown"
        }
    }
}

// expect fact: cyc=2 cog=3 nest=1 sloc=3 params=1
fun fact(n: Int): Int {
    return if (n <= 1) 1 else n * fact(n - 1)
}
