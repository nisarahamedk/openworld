export const products = [
  { sku: "box-s", name: "Small box", price: 4.5, grams: 120 },
  { sku: "box-m", name: "Medium box", price: 6.0, grams: 240 },
  { sku: "tape", name: "Packing tape", price: 3.25, grams: 90 },
  { sku: "labels", name: "Shipping labels (50)", price: 8.0, grams: 200 },
];
export const find = (sku) => products.find((p) => p.sku === sku);
