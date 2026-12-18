#include <stddef.h>

// expect total: cyc=6 cog=7 nest=2 sloc=13 params=3
double total(const struct item *items, size_t n, int coupon) {
    double sum = 0;
    for (size_t i = 0; i < n; i++) {
        if (items[i].qty > 0 && items[i].price > 0) {
            sum += items[i].qty * items[i].price;
        } else if (items[i].free) {
            continue;
        } else {
            return -1;
        }
    }
    return coupon ? sum * 0.9 : sum;
}

// expect label: cyc=3 cog=1 nest=1 sloc=7 params=1
const char *label(int status) {
    switch (status) {
    case 1: return "Open";
    case 2: return "Paid";
    default: return "Unknown";
    }
}

// expect fact: cyc=2 cog=2 nest=1 sloc=3 params=1
long fact(int n) {
    return n <= 1 ? 1 : n * fact(n - 1);
}

// expect tick: cyc=1 cog=0 nest=0 sloc=1 params=0
void tick(void) {}
