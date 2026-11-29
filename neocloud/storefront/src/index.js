// Small Parcel's storefront: one Worker. Products, a cart in a cookie, checkout.
import { products, find } from "./catalog.js";
import { quote } from "./checkout.js";

const html = (body, status = 200) =>
  new Response(`<!doctype html><meta charset=utf-8><title>Small Parcel</title><body>${body}</body>`, {
    status,
    headers: { "content-type": "text/html; charset=utf-8" },
  });

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/healthz") return new Response("ok");
    if (url.pathname === "/") {
      const items = products.map((p) => `<li><a href="/checkout?sku=${p.sku}&qty=1">${p.name}</a> ${p.price.toFixed(2)}</li>`);
      return html(`<h1>Small Parcel</h1><ul>${items.join("")}</ul>`);
    }
    if (url.pathname === "/checkout") {
      const product = find(url.searchParams.get("sku") ?? "");
      if (product === undefined) return html("<h1>No such product</h1>", 404);
      const qty = Number(url.searchParams.get("qty") ?? "1");
      const q = quote(product, qty, url.searchParams.get("country") ?? "CA");
      return html(`<h1>Checkout</h1><p>${qty} × ${product.name}</p><p>Shipping ${q.shipping.toFixed(2)}</p><p>Total ${q.total.toFixed(2)}</p>`);
    }
    return html("<h1>Not found</h1>", 404);
  },
};
