<?php

// expect Cart.total: cyc=6 cog=7 nest=2 sloc=14 params=2
class Cart
{
    public function total($items, $coupon)
    {
        $sum = 0;
        foreach ($items as $item) {
            if ($item->qty > 0 && $item->price > 0) {
                $sum += $item->qty * $item->price;
            } elseif ($item->free) {
                continue;
            } else {
                throw new InvalidArgumentException("bad item");
            }
        }
        return $coupon ? $sum * 0.9 : $sum;
    }

    // expect Cart.label: cyc=3 cog=1 nest=1 sloc=8 params=1
    public function label($status)
    {
        switch ($status) {
            case "open": return "Open";
            case "paid": return "Paid";
            default: return "Unknown";
        }
    }
}

// expect fact: cyc=2 cog=2 nest=1 sloc=4 params=1
function fact(int $n): int
{
    return $n <= 1 ? 1 : $n * fact($n - 1);
}

// expect $square: cyc=1 cog=0 nest=0 sloc=1 params=1
$square = fn($x) => $x * $x;
