#include <vector>

namespace shop {

class Cart {
 public:
  // expect shop.Cart.total: cyc=6 cog=7 nest=2 sloc=13 params=1
  double total(bool coupon) const {
    double sum = 0;
    for (const auto& item : items_) {
      if (item.qty > 0 && item.price > 0) {
        sum += item.qty * item.price;
      } else if (item.free) {
        continue;
      } else {
        throw std::invalid_argument("bad item");
      }
    }
    return coupon ? sum * 0.9 : sum;
  }

  long fact(int n) const;

 private:
  std::vector<Item> items_;
};

// expect shop.Cart.fact: cyc=2 cog=2 nest=1 sloc=3 params=1
long Cart::fact(int n) const {
  return n <= 1 ? 1 : n * Cart::fact(n - 1);
}

// expect shop.byPrice: cyc=2 cog=1 nest=0 sloc=3 params=2
auto byPrice = [](const Item& a, const Item& b) {
  return a.price < b.price || a.qty < b.qty;
};

}  // namespace shop
