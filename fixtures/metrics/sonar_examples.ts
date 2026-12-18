// Fixture: expected metrics are written as `expect` lines and checked by
// crates/maintainable-core/tests/fixtures.rs. Format:
// expect <qualifiedName>: cyc=N cog=N nest=N sloc=N params=N

// From G. Ann Campbell's cognitive complexity white paper.
// expect sumOfPrimes: cyc=4 cog=7 nest=3 sloc=12 params=1
function sumOfPrimes(max: number): number {
  let total = 0;
  OUT: for (let i = 1; i <= max; ++i) {
    for (let j = 2; j < i; ++j) {
      if (i % j === 0) {
        continue OUT;
      }
    }
    total += i;
  }
  return total;
}

// expect getWords: cyc=4 cog=1 nest=1 sloc=8 params=1
function getWords(n: number): string {
  switch (n) {
    case 1: return "one";
    case 2: return "a couple";
    case 3: return "a few";
    default: return "lots";
  }
}

// expect mixedLogic: cyc=5 cog=3 nest=1 sloc=5 params=4
function mixedLogic(a: boolean, b: boolean, c: boolean, d: boolean) {
  if (a && b && c || d) {
    return 1;
  }
}

// expect fact: cyc=2 cog=2 nest=1 sloc=4 params=1
function fact(n: number): number {
  if (n <= 1) return 1;
  return n * fact(n - 1);
}

// Nested named functions are scored on their own.
// expect outer: cyc=2 cog=1 nest=1 sloc=3 params=1
// expect outer.inner: cyc=2 cog=1 nest=1 sloc=1 params=1
function outer(a: number) {
  function inner(b: number) { if (b) { return 1; } return 0; }
  return inner(a) ? 1 : 0;
}

// Anonymous callbacks count toward the enclosing function and add nesting.
// expect process: cyc=2 cog=2 nest=2 sloc=7 params=1
function process(items: Item[]) {
  items.forEach((item) => {
    if (item.ok) {
      log(item);
    }
  });
}

// expect Cart.total: cyc=5 cog=6 nest=2 sloc=13 params=0
// expect Cart.discount: cyc=1 cog=0 nest=0 sloc=1 params=1
class Cart {
  total() {
    let sum = 0;
    for (const line of this.lines) {
      if (line.qty > 0) {
        sum += line.price;
      } else if (line.qty < 0) {
        sum -= line.price;
      } else {
        sum += 0;
      }
    }
    return sum > 100 ? sum * 0.9 : sum;
  }
  discount = (rate: number) => this.total() * rate;
}

// expect api.get: cyc=4 cog=4 nest=2 sloc=7 params=1
const api = {
  get(key: string) {
    try {
      return cache[key] ?? load(key);
    } catch (e) {
      if (retry) { return null; }
    }
  },
};

class Queue {
  // expect Queue.count: cyc=1 cog=0 nest=0 sloc=3 params=0
  count() {
    return this.items.count();
  }
  // expect Queue.drain: cyc=2 cog=2 nest=1 sloc=5 params=0
  drain() {
    if (this.items.length === 0) return;
    this.items.pop();
    this.drain();
  }
}
