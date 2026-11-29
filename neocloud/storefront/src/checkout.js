// Shipping is by weight: a flat rate up to 1 kg, then per started kilogram.
const rates = { CA: { base: 7, perKg: 2.5 }, US: { base: 9, perKg: 3 } };

export function shipping(grams, country) {
  const r = rates[country] ?? rates.CA;
  const kg = Math.ceil(grams / 1000);
  return kg <= 1 ? r.base : r.base + (kg - 1) * r.perKg;
}

export function quote(product, qty, country) {
  if (!Number.isInteger(qty) || qty < 1) throw new RangeError("qty must be a whole number of at least 1");
  const subtotal = product.price * qty;
  const ship = shipping(product.grams * qty, country);
  return { subtotal, shipping: ship, total: Math.round((subtotal + ship) * 100) / 100 };
}
