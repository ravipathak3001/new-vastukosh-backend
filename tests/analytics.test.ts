import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import type { Express } from "express";
import { createApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { signAccessToken } from "../src/shared/auth/jwt.js";
import { OrderModel } from "../src/modules/order/order.model.js";
import { ProductModel } from "../src/modules/catalog/product.model.js";
import { ConsultationBookingModel } from "../src/modules/consultation/consultation.model.js";
import { MuhurtaPurchaseModel } from "../src/modules/muhurta/muhurta.purchase.js";
import { AnalyticsEventModel, HeatmapClickModel } from "../src/modules/analytics/analytics.model.js";
import { previousOf, rangeOf } from "../src/modules/analytics/reports.service.js";
import { splitPath } from "../src/modules/analytics/analytics.routes.js";
import { makeExecutor, resetDb, startTestDb, stopTestDb } from "./helpers.js";

const gql = makeExecutor();
const reporter = { authorization: `Bearer ${signAccessToken({ sub: "000000000000000000000001", roles: ["admin"], permissions: ["reports.view"] })}` };
const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
let app: Express;

const CHROME_MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
const SAFARI_IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

beforeAll(async () => {
  await startTestDb();
  await resetDb();
  ({ app } = (await createApp()) as unknown as { app: Express });
  env.SSR_API_KEY = "test-ssr-key";
});
afterAll(async () => {
  env.SSR_API_KEY = undefined;
  await stopTestDb();
});

const send = (body: unknown, headers: Record<string, string> = {}) => {
  const r = request(app).post("/analytics/collect").set("content-type", "text/plain");
  for (const [k, v] of Object.entries(headers)) r.set(k, v);
  return r.send(JSON.stringify(body));
};
const report = async (name: string, extra = "") =>
  (await gql(`{ ${name}(from: "${today}", to: "${today}"${extra}) }`, undefined, reporter)).data[name];

describe("ranges", () => {
  it("covers whole Indian days and finds the previous period", () => {
    const r = rangeOf("2026-11-01", "2026-11-30");
    expect(r.start.toISOString()).toBe("2026-10-31T18:30:00.000Z");
    expect(r.days).toBe(30);
    expect(previousOf(r)).toMatchObject({ from: "2026-10-02", to: "2026-10-31", days: 30 });
    expect(() => rangeOf("2026-12-01", "2026-11-01")).toThrow(/on or after/);
    expect(splitPath("/hi/shop/rudraksha?x=1#a")).toEqual({ locale: "hi", path: "/shop/rudraksha" });
    expect(splitPath("/en")).toEqual({ locale: "en", path: "/" });
  });
});

describe("collecting visitor events", () => {
  it("stores events anonymously with device and trusted location", async () => {
    const trusted = { "x-ssr-key": "test-ssr-key", "x-vk-ua": SAFARI_IPHONE, "x-vk-lang": "hi-IN,hi;q=0.9", "x-vk-geo-country": "IN", "x-vk-geo-region": "MH", "x-vk-geo-city": "Pune" };
    let res = await send(
      {
        vid: "visitor-aaa",
        sid: "session-aa1",
        newVisitor: true,
        screenW: 390,
        events: [
          { t: "pageview", path: "/hi/shop/rudraksha-mala", ref: "google.com", utmSource: "instagram" },
          { t: "product_view", path: "/hi/shop/rudraksha-mala", slug: "rudraksha-mala" },
          { t: "add_to_cart", path: "/hi/shop/rudraksha-mala", slug: "rudraksha-mala", qty: 2 },
          { t: "click", path: "/hi/shop/rudraksha-mala", x: 0.5, y: 812, docH: 3000, vw: 390, el: 'button "Add to Cart"' },
          { t: "leave", path: "/hi/shop/rudraksha-mala", dwellMs: 40_000, scrollPct: 75 },
        ],
      },
      trusted,
    );
    expect(res.status).toBe(204);

    // Untrusted: forwarded geo headers are ignored, the request's own UA is used.
    res = await send(
      {
        vid: "visitor-bbb",
        sid: "session-bb1",
        newVisitor: true,
        events: [
          { t: "pageview", path: "/en" },
          { t: "pageview", path: "/en/shop" },
          { t: "product_click", path: "/en/shop", slug: "rudraksha-mala" },
          { t: "click", path: "/en/shop", x: 0.2, y: 400, docH: 2000, vw: 1440, el: 'a "Rudraksha"' },
        ],
      },
      { "user-agent": CHROME_MAC, "x-vk-geo-country": "US" },
    );
    expect(res.status).toBe(204);

    // Bots and junk are dropped.
    expect((await send({ vid: "visitor-ccc", sid: "session-cc1", events: [{ t: "pageview", path: "/" }] }, { "user-agent": "Googlebot/2.1" })).status).toBe(204);
    expect((await send({ vid: "x", sid: "y", events: [] })).status).toBe(400);

    const a = await AnalyticsEventModel.findOne({ vid: "visitor-aaa", t: "pageview" }).lean();
    expect(a).toMatchObject({ path: "/shop/rudraksha-mala", locale: "hi", device: "mobile", browser: "Safari", os: "iOS", lang: "hi-IN", country: "IN", region: "MH", city: "Pune", newVisitor: true, ref: "google.com", utmSource: "instagram", screenW: 390 });
    expect(a).not.toHaveProperty("ip");
    const b = await AnalyticsEventModel.find({ vid: "visitor-bbb", t: "pageview" }).sort({ at: 1 }).lean();
    expect(b.map((e) => [e.path, e.country, e.device, e.newVisitor])).toEqual([["/", "", "desktop", true], ["/shop", "", "desktop", false]]);
    expect(await AnalyticsEventModel.countDocuments({ vid: "visitor-ccc" })).toBe(0);
    expect(await HeatmapClickModel.countDocuments()).toBe(2);
  });
});

describe("reports", () => {
  beforeAll(async () => {
    await ProductModel.collection.insertMany([
      { slug: "rudraksha-mala", name: { en: "Rudraksha Mala", hi: "रुद्राक्ष माला" }, category: "malas", price: 500, stockQty: 3, status: "active" },
      { slug: "ganesha", name: { en: "Ganesha", hi: "गणेश" }, category: "idols", price: 1000, stockQty: 0, status: "active" },
    ]);
    const order = (n: number, status: string, items: { slug: string; qty: number; price: number }[], extra: Record<string, unknown> = {}) => ({
      orderNo: `VK-${n}`,
      email: `c${n}@test.com`,
      items: items.map((i) => ({ productSlug: i.slug, name: { en: i.slug, hi: i.slug }, unitPrice: i.price, qty: i.qty, lineTotal: i.price * i.qty })),
      subtotal: items.reduce((a, i) => a + i.price * i.qty, 0),
      shippingFee: 50,
      total: items.reduce((a, i) => a + i.price * i.qty, 0) + 50,
      shippingAddress: { firstName: "A", line1: "1 Road", city: "Pune", state: "Maharashtra", pincode: "411001" },
      payment: { provider: "mock", method: "upi", status: "captured" },
      status,
      timeline: [{ status: "paid", at: new Date(Date.now() - 4 * 86_400_000) }],
      ...extra,
    });
    await OrderModel.create([
      order(1, "delivered", [{ slug: "rudraksha-mala", qty: 2, price: 500 }], {
        timeline: [
          { status: "paid", at: new Date(Date.now() - 3 * 86_400_000) },
          { status: "in_transit", at: new Date(Date.now() - 2 * 86_400_000) },
          { status: "delivered", at: new Date(Date.now() - 1 * 86_400_000) },
        ],
        shipment: { provider: "shiprocket", courierName: "Delhivery", rawStatus: "DELIVERED" },
      }),
      order(2, "paid", [{ slug: "ganesha", qty: 1, price: 1000 }]),
      order(3, "refunded", [{ slug: "ganesha", qty: 1, price: 1000 }], { payment: { provider: "mock", method: "card", status: "captured", refundAmount: 1050 } }),
      order(4, "pending_payment", [{ slug: "ganesha", qty: 5, price: 1000 }]),
    ]);
    await ConsultationBookingModel.collection.insertMany([
      { kind: "consultation", amount: 1100, status: "completed", payment: { status: "captured" }, expertId: null, createdAt: new Date() },
      { kind: "pooja", amount: 2100, status: "confirmed", payment: { status: "captured" }, expertId: OrderModel.base.Types.ObjectId.createFromTime(1), platformFee: 420, expertEarning: 1680, createdAt: new Date() },
      { kind: "consultation", amount: 500, status: "refunded", payment: { status: "captured" }, expertId: null, createdAt: new Date() },
    ]);
    await MuhurtaPurchaseModel.create({ purchaseNo: "MH-1", accessToken: "t", eventKey: "vehicle", input: {}, amount: 101, status: "paid", payment: { paidAt: new Date() } });
  });

  it("needs reports.view", async () => {
    const res = await gql(`{ salesReport(from: "${today}", to: "${today}") }`);
    expect(res.errors?.[0]?.extensions?.code).toBe("UNAUTHENTICATED");
  });

  it("sales: counts paid orders, subtracts refunds, splits new customers", async () => {
    const s = await report("salesReport");
    expect(s.totals).toMatchObject({ orders: 3, units: 4, gross: 3150, shipping: 150, refunds: 1050, net: 2100, aov: 1050, newCustomers: 3 });
    expect(s.series).toHaveLength(1);
    expect(s.series[0]).toMatchObject({ day: today, orders: 3, revenue: 3150 });
    expect(s.byPaymentMethod).toContainEqual({ key: "upi", count: 2, value: 2100 });
    expect(s.byStatus).toContainEqual({ key: "pending_payment", count: 1, value: 5050 });
    expect(s.byState[0]).toMatchObject({ key: "Maharashtra", count: 3 });
    expect(s.byCategory).toContainEqual({ key: "idols", count: 2, value: 2000 });
    expect(s.previous.orders).toBe(0);
  });

  it("products: joins sales with views, clicks and stock", async () => {
    const p = await report("productReport");
    const mala = p.products.find((x: { slug: string }) => x.slug === "rudraksha-mala");
    expect(mala).toMatchObject({ name: "Rudraksha Mala", units: 2, revenue: 1000, orders: 1, views: 1, viewers: 1, clicks: 1, addToCart: 1, stock: 3, conversion: 100 });
    expect(p.totals).toMatchObject({ products: 2, lowStock: 1, outOfStock: 1, units: 4 });
  });

  it("shipping: fulfilment speed, couriers and delays", async () => {
    const s = await report("shippingReport");
    expect(s.totals).toMatchObject({ orders: 3, delivered: 1, awaiting: 1, delayed: 1, shippingCollected: 150, avgDaysToShip: 1, avgDaysToDeliver: 1 });
    expect(s.byCourier).toContainEqual({ key: "Delhivery", count: 1, value: 1050 });
    expect(s.delayedOrders[0].orderNo).toBe("VK-2");
  });

  it("earnings: shop net + platform share of bookings + muhurat", async () => {
    const e = await report("earningsReport");
    expect(e.totals).toMatchObject({
      shopNet: 2100,
      bookings: 3,
      bookingsGross: 3700,
      bookingsRefunded: 500,
      bookingsPlatform: 1520, // team booking 1100 + expert fee 420
      expertEarnings: 1680,
      muhurat: 101,
      platformEarnings: 3721,
    });
    expect(e.series[0]).toMatchObject({ day: today, shop: 2100, bookings: 1520, muhurat: 101 });
  });

  it("visitors: totals, bounce and breakdowns", async () => {
    const v = await report("visitorReport");
    expect(v.totals).toMatchObject({ pageviews: 3, visitors: 2, sessions: 2, newVisitors: 2, bounceRate: 50, avgTimeOnPageSec: 40, avgScrollPct: 75 });
    expect(v.countries).toContainEqual({ key: "IN", count: 1, value: 1 });
    expect(v.cities[0]).toMatchObject({ key: "Pune, MH, IN", count: 1 });
    expect(v.devices.map((d: { key: string }) => d.key).sort()).toEqual(["desktop", "mobile"]);
    expect(v.referrers).toEqual([{ key: "google.com", count: 1, value: 1 }]);
    expect(v.campaigns[0].key).toBe("instagram");
    expect(v.pages[0]).toMatchObject({ key: "/shop/rudraksha-mala" });
    expect(v.byHour).toHaveLength(24);
  });

  it("engagement and heatmaps", async () => {
    const e = await report("engagementReport");
    expect(e.mostViewed[0]).toMatchObject({ slug: "rudraksha-mala", name: "Rudraksha Mala", count: 1, visitors: 1 });
    expect(e.mostClicked[0].slug).toBe("rudraksha-mala");
    expect(e.mostAddedToCart[0].slug).toBe("rudraksha-mala");
    expect(e.pages[0]).toMatchObject({ path: "/shop/rudraksha-mala", avgTimeSec: 40, avgScrollPct: 75 });

    const pages = await report("heatmapPages");
    expect(pages).toContainEqual({ path: "/shop/rudraksha-mala", device: "mobile", clicks: 1 });
    const h = await report("heatmap", `, path: "/shop/rudraksha-mala", device: "mobile"`);
    expect(h).toMatchObject({ clicks: 1, pageHeight: 3000, viewportWidth: 390, points: [{ x: 0.5, y: 810, n: 1 }] });
    expect(h.topElements[0]).toEqual({ key: 'button "Add to Cart"', count: 1 });
    expect(h.scrollReach.find((r: { depth: number }) => r.depth === 70).pct).toBe(100);
    expect(h.scrollReach.find((r: { depth: number }) => r.depth === 80).pct).toBe(0);
  });
});
