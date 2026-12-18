# expect Cart.total: cyc=5 cog=6 nest=2 sloc=13 params=2
class Cart
  def total(items, coupon = nil)
    sum = 0
    items.each do |item|
      if item.qty > 0 && item.price > 0
        sum += item.qty * item.price
      elsif item.free
        next
      else
        raise ArgumentError, "bad item"
      end
    end
    coupon ? sum * 0.9 : sum
  end

  # expect Cart.label: cyc=3 cog=1 nest=1 sloc=7 params=1
  def label(status)
    case status
    when :open then "Open"
    when :paid then "Paid"
    else "Unknown"
    end
  end

  # expect Cart.fact: cyc=2 cog=2 nest=1 sloc=4 params=1
  def self.fact(n)
    return 1 if n <= 1
    n * fact(n - 1)
  end
end
