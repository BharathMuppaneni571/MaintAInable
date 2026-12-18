// Builds media/sample-report.json: a small made-up shop project with a few
// weeks of git history and some uncommitted changes, analyzed by the release
// binary. The dashboard shows it when someone asks for a sample before their
// own project has a report.
//
//   node scripts/sample-report.mjs [path/to/maintainable]

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const binary = resolve(process.argv[2] ?? join(here, "..", "..", "target", "release", "maintainable"));
const out = join(here, "..", "media", "sample-report.json");
const dir = mkdtempSync(join(tmpdir(), "maintainable-sample-"));

const files = {
  "src/cart.ts": `export interface Item { sku: string; price: number; qty: number }

export function addItem(cart: Item[], item: Item): Item[] {
  const found = cart.find((i) => i.sku === item.sku);
  if (found) return cart.map((i) => (i.sku === item.sku ? { ...i, qty: i.qty + item.qty } : i));
  return [...cart, item];
}

export function removeItem(cart: Item[], sku: string): Item[] {
  return cart.filter((i) => i.sku !== sku);
}

export function subtotal(cart: Item[]): number {
  return cart.reduce((sum, i) => sum + i.price * i.qty, 0);
}
`,
  "src/pricing.ts": `import type { Item } from "./cart";

export function discountFor(code: string, total: number, items: Item[], member: boolean): number {
  let discount = 0;
  if (code) {
    if (code.startsWith("SAVE")) {
      const pct = Number(code.slice(4));
      if (!Number.isNaN(pct) && pct > 0 && pct <= 50) {
        discount = (total * pct) / 100;
      }
    } else if (code === "FREESHIP") {
      discount = total > 50 ? 7.5 : 0;
    } else {
      for (const i of items) {
        if (i.sku.startsWith("SALE-")) {
          if (i.qty > 2) {
            discount += i.price * 0.2;
          } else {
            discount += i.price * 0.1;
          }
        }
      }
    }
  }
  if (member && discount < 5) {
    discount = 5;
  }
  return Math.min(discount, total);
}

export function tax(total: number, region: string): number {
  switch (region) {
    case "EU": return total * 0.2;
    case "UK": return total * 0.2;
    case "US": return total * 0.07;
    default: return 0;
  }
}
`,
  "src/checkout.ts": `import { subtotal, type Item } from "./cart";
import { discountFor, tax } from "./pricing";

export function total(cart: Item[], code: string, region: string, member: boolean): number {
  const sub = subtotal(cart);
  const off = discountFor(code, sub, cart, member);
  return sub - off + tax(sub - off, region);
}

export function validateAddress(a: { line1?: string; city?: string; zip?: string; country?: string }): string[] {
  const errors: string[] = [];
  if (!a.line1) errors.push("Street is required");
  if (!a.city) errors.push("City is required");
  if (a.country === "US") {
    if (!a.zip || !/^\\d{5}$/.test(a.zip)) errors.push("ZIP must be 5 digits");
  } else if (a.country === "UK") {
    if (!a.zip) errors.push("Postcode is required");
  }
  return errors;
}
`,
  "src/api/orders.ts": `import { total } from "../checkout";
import type { Item } from "../cart";

export async function placeOrder(cart: Item[], user: { id: string; member: boolean; region: string }, code: string) {
  if (cart.length === 0) throw new Error("Cart is empty");
  const amount = total(cart, code, user.region, user.member);
  return { id: crypto.randomUUID(), user: user.id, amount, status: "placed" };
}

export function orderStatus(order: { status: string; shippedAt?: string; deliveredAt?: string }): string {
  if (order.deliveredAt) return "Delivered";
  if (order.shippedAt) return "On the way";
  return order.status === "placed" ? "Preparing" : "Unknown";
}
`,
  "src/utils/format.ts": `export function money(n: number, currency = "USD"): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(n);
}

export function plural(n: number, one: string, many: string): string {
  return \`\${n} \${n === 1 ? one : many}\`;
}
`,
};

const git = (...args) =>
  execFileSync("git", args, {
    cwd: dir,
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Sample", GIT_AUTHOR_EMAIL: "sample@example.com", GIT_COMMITTER_NAME: "Sample", GIT_COMMITTER_EMAIL: "sample@example.com" },
  });
const write = (rel, text) => {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), text);
};
let day = 0;
const commit = (msg, trailer) => {
  day += 3;
  const date = `${1_767_225_600 + day * 86_400} +0000`;
  git("add", "-A");
  execFileSync("git", ["commit", "-q", "-m", msg, ...(trailer ? ["-m", trailer] : [])], { cwd: dir, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Sample", GIT_AUTHOR_EMAIL: "sample@example.com", GIT_COMMITTER_NAME: "Sample", GIT_COMMITTER_EMAIL: "sample@example.com", GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
};

try {
  git("init", "-q", "-b", "main");
  for (const [rel, text] of Object.entries(files)) write(rel, text);
  commit("Start the shop");
  write("test/cart.test.ts", `import { addItem, subtotal } from "../src/cart";\n\ntest("adds", () => expect(subtotal(addItem([], { sku: "A", price: 2, qty: 3 }))).toBe(6));\n`);
  commit("Test the cart");
  // A few weeks of edits, mostly to pricing, so it runs hot.
  for (let i = 1; i <= 6; i++) {
    write("src/pricing.ts", files["src/pricing.ts"].replace("discount = 5;", `discount = ${5 + i};`));
    if (i % 2) write("src/checkout.ts", files["src/checkout.ts"].replace("Street is required", `Street is required (${i})`));
    // Every other commit says an assistant helped, so the AI-marked outcome has something to compare.
    commit(`Tune member discounts (${i})`, i % 2 ? undefined : "Assisted-by: GitHub Copilot");
  }
  // Uncommitted work: a new refund function (needs a refactor), a bigger
  // orderStatus (needs a review), a small formatter (passes) and a shipping
  // call that drops its errors and was never finished.
  write(
    "src/api/orders.ts",
    files["src/api/orders.ts"].replace(
      'return order.status === "placed" ? "Preparing" : "Unknown";',
      `if (order.status === "placed") return "Preparing";
  if (order.status === "cancelled") return "Cancelled";
  if (order.status === "refunded") return "Refunded";
  return "Unknown";`,
    ) +
      `
export function refund(order: { amount: number; items: { sku: string; qty: number; returned: number }[]; status: string }, reason: string): number {
  let amount = 0;
  if (order.status !== "cancelled") {
    for (const item of order.items) {
      if (item.returned > 0) {
        if (item.returned <= item.qty) {
          if (reason === "damaged" || reason === "wrong item") {
            amount += (order.amount / order.items.length) * (item.returned / item.qty);
          } else if (reason === "changed mind") {
            if (item.sku.startsWith("SALE-")) {
              amount += 0;
            } else {
              amount += (order.amount / order.items.length) * (item.returned / item.qty) * 0.9;
            }
          }
        }
      }
    }
  }
  return Math.round(amount * 100) / 100;
}

export async function notifyShipping(orderId: string): Promise<void> {
  try {
    await fetch(\`/api/shipping/\${orderId}\`, { method: "POST" });
  } catch (e) {}
  // ... rest of the shipping logic
}
`,
  );
  write("src/utils/format.ts", files["src/utils/format.ts"] + `
export function percent(n: number): string {
  return \`\${Math.round(n * 100)}%\`;
}
`);
  const json = execFileSync(binary, ["analyze", "--json", "-", "--changes", "--progress", "none", "."], { cwd: dir, maxBuffer: 64 << 20 }).toString();
  const report = JSON.parse(json);
  report.root = "sample-shop";
  report.generatedAt = new Date(Date.UTC(2026, 0, 22)).toISOString();
  writeFileSync(out, JSON.stringify(report) + "\n");
  const c = report.changes.summary;
  console.log(`Wrote ${out}: ${report.files.length} files, health ${report.summary.health}, ${c.refactor} refactor, ${c.review} review, ${c.pass} pass.`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
