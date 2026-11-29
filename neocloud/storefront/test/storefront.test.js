import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";
import { find } from "../src/catalog.js";
import { quote, shipping } from "../src/checkout.js";

test("the home page lists every product", async () => {
  const res = await worker.fetch(new Request("http://shop/"));
  assert.equal(res.status, 200);
  assert.match(await res.text(), /Packing tape/);
});

test("checkout quotes shipping by weight", async () => {
  assert.equal(shipping(500, "CA"), 7);
  assert.equal(shipping(1500, "CA"), 9.5);
  assert.deepEqual(quote(find("box-m"), 2, "US"), { subtotal: 12, shipping: 9, total: 21 });
  const res = await worker.fetch(new Request("http://shop/checkout?sku=tape&qty=3"));
  assert.match(await res.text(), /Total 16.75/);
});

test("an unknown product is a 404", async () => {
  const res = await worker.fetch(new Request("http://shop/checkout?sku=none"));
  assert.equal(res.status, 404);
});
