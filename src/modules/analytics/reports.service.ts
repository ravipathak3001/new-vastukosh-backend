import type { PipelineStage } from "mongoose";
import { badInput } from "../../shared/errors.js";
import { OrderModel } from "../order/order.model.js";
import { ReturnModel } from "../returns/return.model.js";
import { ProductModel } from "../catalog/product.model.js";
import { ConsultationBookingModel } from "../consultation/consultation.model.js";
import { ExpertPayoutModel } from "../expert/expert.model.js";
import { MuhurtaPurchaseModel } from "../muhurta/muhurta.purchase.js";
import { AnalyticsEventModel, HeatmapClickModel } from "./analytics.model.js";

/**
 * Admin reports. Every report covers a date range in Indian time (both ends
 * inclusive) and most also return the same totals for the previous period of
 * equal length, so the panel can show "vs previous period".
 */

const TZ = "Asia/Kolkata";
const IST_MS = 330 * 60_000;
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DAYS = 732;

export type Range = { from: string; to: string; start: Date; end: Date; days: number };

/** `from`/`to` (yyyy-mm-dd, IST) → UTC instants [start, end). */
export function rangeOf(from: string, to: string): Range {
  if (!ISO.test(from) || !ISO.test(to)) throw badInput("Dates must be yyyy-mm-dd");
  const start = new Date(Date.parse(`${from}T00:00:00Z`) - IST_MS);
  const end = new Date(Date.parse(`${to}T00:00:00Z`) - IST_MS + 86_400_000);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) throw badInput("Invalid date");
  const days = Math.round((end.getTime() - start.getTime()) / 86_400_000);
  if (days < 1) throw badInput("`to` must be on or after `from`");
  if (days > MAX_DAYS) throw badInput("Choose a range of two years or less");
  return { from, to, start, end, days };
}

/** The period of equal length just before `r`. */
export function previousOf(r: Range): Range {
  const end = r.start;
  const start = new Date(end.getTime() - r.days * 86_400_000);
  const day = (d: Date) => new Date(d.getTime() + IST_MS).toISOString().slice(0, 10);
  return { from: day(start), to: day(new Date(end.getTime() - 1)), start, end, days: r.days };
}

/** Every day in the range, so charts have no gaps. */
function allDays(r: Range): string[] {
  const out: string[] = [];
  for (let t = r.start.getTime(); t < r.end.getTime(); t += 86_400_000) {
    out.push(new Date(t + IST_MS).toISOString().slice(0, 10));
  }
  return out;
}
const dayOf = (field: string) => ({ $dateToString: { format: "%Y-%m-%d", date: field, timezone: TZ } });
const round2 = (n: number) => Math.round(n * 100) / 100;
const pct = (a: number, b: number) => (b > 0 ? round2((a / b) * 100) : 0);

type Count = { key: string; count: number; value?: number };
const top = (rows: { _id: unknown; count: number; value?: number }[], n = 50): Count[] =>
  rows
    .map((r) => ({ key: r._id == null || r._id === "" ? "(unknown)" : String(r._id), count: r.count, ...(r.value != null ? { value: round2(r.value) } : {}) }))
    .sort((a, b) => b.count - a.count)
    .slice(0, n);

// ─── Sales ──────────────────────────────────────────────────────────────────

/** Orders that count as sales: paid at some point (refunded ones still count, their refund is subtracted). */
const SOLD = ["paid", "consecration", "packed", "in_transit", "delivered", "refunded"];

async function salesTotals(r: Range) {
  const [t] = await OrderModel.aggregate([
    { $match: { createdAt: { $gte: r.start, $lt: r.end }, status: { $in: SOLD } } },
    {
      $group: {
        _id: null,
        orders: { $sum: 1 },
        gross: { $sum: "$total" },
        subtotal: { $sum: "$subtotal" },
        discount: { $sum: "$discount" },
        shipping: { $sum: "$shippingFee" },
        units: { $sum: { $sum: "$items.qty" } },
        orderRefunds: { $sum: { $ifNull: ["$payment.refundAmount", 0] } },
        customers: { $addToSet: "$email" },
      },
    },
  ]);
  const [ret] = await ReturnModel.aggregate([
    { $match: { createdAt: { $gte: r.start, $lt: r.end }, status: "refunded" } },
    { $group: { _id: null, refunds: { $sum: "$refundAmount" }, count: { $sum: 1 } } },
  ]);
  const gross = t?.gross ?? 0;
  const refunds = (t?.orderRefunds ?? 0) + (ret?.refunds ?? 0);
  const orders = t?.orders ?? 0;
  return {
    orders,
    units: t?.units ?? 0,
    gross: round2(gross),
    subtotal: round2(t?.subtotal ?? 0),
    discount: round2(t?.discount ?? 0),
    shipping: round2(t?.shipping ?? 0),
    refunds: round2(refunds),
    net: round2(gross - refunds),
    aov: orders ? round2(gross / orders) : 0,
    customers: (t?.customers ?? []).length,
    returnsRefunded: ret?.count ?? 0,
  };
}

export async function salesReport(r: Range) {
  const match = { createdAt: { $gte: r.start, $lt: r.end }, status: { $in: SOLD } };
  const [totals, previous, daily, byMethod, byStatus, byState, byPromo, byCategory, firstOrders] = await Promise.all([
    salesTotals(r),
    salesTotals(previousOf(r)),
    OrderModel.aggregate([
      { $match: match },
      { $group: { _id: dayOf("$createdAt"), orders: { $sum: 1 }, revenue: { $sum: "$total" } } },
    ]),
    OrderModel.aggregate([{ $match: match }, { $group: { _id: "$payment.method", count: { $sum: 1 }, value: { $sum: "$total" } } }]),
    OrderModel.aggregate([
      { $match: { createdAt: { $gte: r.start, $lt: r.end } } },
      { $group: { _id: "$status", count: { $sum: 1 }, value: { $sum: "$total" } } },
    ]),
    OrderModel.aggregate([{ $match: match }, { $group: { _id: "$shippingAddress.state", count: { $sum: 1 }, value: { $sum: "$total" } } }]),
    OrderModel.aggregate([
      { $match: { ...match, promoCode: { $nin: ["", null] } } },
      { $group: { _id: "$promoCode", count: { $sum: 1 }, value: { $sum: "$discount" } } },
    ]),
    OrderModel.aggregate([
      { $match: match },
      { $unwind: "$items" },
      { $lookup: { from: ProductModel.collection.name, localField: "items.productSlug", foreignField: "slug", as: "p" } },
      { $group: { _id: { $ifNull: [{ $first: "$p.category" }, "(removed)"] }, count: { $sum: "$items.qty" }, value: { $sum: "$items.lineTotal" } } },
    ]),
    // New vs returning: a customer's first-ever sold order falls in the range.
    OrderModel.aggregate([
      { $match: { status: { $in: SOLD } } },
      { $group: { _id: "$email", first: { $min: "$createdAt" } } },
      { $match: { first: { $gte: r.start, $lt: r.end } } },
      { $count: "n" },
    ]),
  ]);
  const byDay = new Map(daily.map((d) => [d._id as string, d]));
  const newCustomers = firstOrders[0]?.n ?? 0;
  return {
    range: { from: r.from, to: r.to },
    totals: { ...totals, newCustomers, returningCustomers: Math.max(0, totals.customers - newCustomers) },
    previous,
    series: allDays(r).map((day) => ({ day, orders: byDay.get(day)?.orders ?? 0, revenue: round2(byDay.get(day)?.revenue ?? 0) })),
    byPaymentMethod: top(byMethod),
    byStatus: top(byStatus),
    byState: top(byState),
    byCategory: top(byCategory),
    promoCodes: top(byPromo),
  };
}

// ─── Products ───────────────────────────────────────────────────────────────

export async function productReport(r: Range) {
  const [sold, events, products] = await Promise.all([
    OrderModel.aggregate([
      { $match: { createdAt: { $gte: r.start, $lt: r.end }, status: { $in: SOLD } } },
      { $unwind: "$items" },
      {
        $group: {
          _id: "$items.productSlug",
          name: { $first: "$items.name.en" },
          units: { $sum: "$items.qty" },
          revenue: { $sum: "$items.lineTotal" },
          orders: { $sum: 1 },
        },
      },
    ]),
    AnalyticsEventModel.aggregate([
      { $match: { at: { $gte: r.start, $lt: r.end }, t: { $in: ["product_view", "product_click", "add_to_cart"] } } },
      { $group: { _id: { slug: "$slug", t: "$t" }, count: { $sum: 1 }, visitors: { $addToSet: "$vid" } } },
    ]),
    ProductModel.find({}, { slug: 1, name: 1, category: 1, price: 1, stockQty: 1, status: 1 }).lean(),
  ]);

  type Row = {
    slug: string; name: string; category: string; price: number; stock: number; status: string;
    units: number; revenue: number; orders: number;
    views: number; viewers: number; clicks: number; addToCart: number;
    conversion: number;
  };
  const rows = new Map<string, Row>();
  const row = (slug: string): Row => {
    let x = rows.get(slug);
    if (!x) {
      x = { slug, name: slug, category: "", price: 0, stock: 0, status: "removed", units: 0, revenue: 0, orders: 0, views: 0, viewers: 0, clicks: 0, addToCart: 0, conversion: 0 };
      rows.set(slug, x);
    }
    return x;
  };
  for (const p of products) {
    Object.assign(row(p.slug), {
      name: (p.name as { en?: string })?.en ?? p.slug,
      category: p.category,
      price: p.price,
      stock: p.stockQty,
      status: p.status ?? "active",
    });
  }
  for (const s of sold) {
    const known = rows.has(s._id);
    Object.assign(row(s._id), { units: s.units, revenue: round2(s.revenue), orders: s.orders }, known ? {} : { name: s.name });
  }
  for (const e of events) {
    const x = row(e._id.slug);
    if (e._id.t === "product_view") {
      x.views = e.count;
      x.viewers = e.visitors.length;
    } else if (e._id.t === "product_click") x.clicks = e.count;
    else x.addToCart = e.count;
  }
  const list = [...rows.values()].map((x) => ({ ...x, conversion: pct(x.orders, x.viewers) }));
  const sum = (k: keyof Row) => list.reduce((a, x) => a + (x[k] as number), 0);
  return {
    range: { from: r.from, to: r.to },
    totals: {
      products: products.length,
      sold: list.filter((x) => x.units > 0).length,
      units: sum("units"),
      revenue: round2(sum("revenue")),
      views: sum("views"),
      lowStock: list.filter((x) => x.status === "active" && x.stock > 0 && x.stock <= 5).length,
      outOfStock: list.filter((x) => x.status === "active" && x.stock <= 0).length,
    },
    products: list.sort((a, b) => b.revenue - a.revenue || b.views - a.views),
  };
}

// ─── Shipping ───────────────────────────────────────────────────────────────

export async function shippingReport(r: Range) {
  const orders = await OrderModel.find(
    { createdAt: { $gte: r.start, $lt: r.end }, status: { $in: SOLD } },
    { status: 1, createdAt: 1, timeline: 1, shipment: 1, shippingFee: 1, total: 1, "shippingAddress.state": 1, "shippingAddress.city": 1, orderNo: 1 },
  ).lean();
  const now = Date.now();
  const statusAt = (o: (typeof orders)[number], s: string) => o.timeline?.find((t) => t.status === s)?.at;
  const days = (a?: Date | null, b?: Date | null) => (a && b ? (new Date(b).getTime() - new Date(a).getTime()) / 86_400_000 : null);
  const avg = (xs: (number | null)[]) => {
    const v = xs.filter((x): x is number => x != null && x >= 0);
    return v.length ? round2(v.reduce((a, b) => a + b, 0) / v.length) : null;
  };

  const tally = (keyOf: (o: (typeof orders)[number]) => string) => {
    const m = new Map<string, { count: number; value: number }>();
    for (const o of orders) {
      const k = keyOf(o) || "(unknown)";
      const e = m.get(k) ?? { count: 0, value: 0 };
      e.count += 1;
      e.value += o.total ?? 0;
      m.set(k, e);
    }
    return [...m.entries()].map(([key, v]) => ({ key, count: v.count, value: round2(v.value) })).sort((a, b) => b.count - a.count);
  };
  const awaiting = orders.filter((o) => ["paid", "consecration", "packed"].includes(o.status));
  const toShip = orders.map((o) => days(statusAt(o, "paid") ?? o.createdAt, statusAt(o, "in_transit")));
  const toDeliver = orders.map((o) => days(statusAt(o, "in_transit"), statusAt(o, "delivered")));
  const rto = orders.filter((o) => /rto|return to origin/i.test(o.shipment?.rawStatus ?? ""));
  const [returns] = await Promise.all([
    ReturnModel.aggregate([{ $match: { createdAt: { $gte: r.start, $lt: r.end } } }, { $group: { _id: "$status", count: { $sum: 1 } } }]),
  ]);

  return {
    range: { from: r.from, to: r.to },
    totals: {
      orders: orders.length,
      shipped: orders.filter((o) => o.shipment && !o.shipment.cancelledAt).length,
      delivered: orders.filter((o) => o.status === "delivered").length,
      inTransit: orders.filter((o) => o.status === "in_transit").length,
      awaiting: awaiting.length,
      delayed: awaiting.filter((o) => now - new Date(statusAt(o, "paid") ?? o.createdAt).getTime() > 3 * 86_400_000).length,
      rto: rto.length,
      shippingCollected: round2(orders.reduce((a, o) => a + (o.shippingFee ?? 0), 0)),
      avgDaysToShip: avg(toShip),
      avgDaysToDeliver: avg(toDeliver),
      returns: returns.reduce((a: number, x: { count: number }) => a + x.count, 0),
    },
    byStatus: tally((o) => o.status),
    byCourier: tally((o) => o.shipment?.courierName ?? (o.shipment ? "(not assigned)" : "(not shipped)")),
    byCarrierStatus: tally((o) => o.shipment?.rawStatus ?? ""),
    byState: tally((o) => o.shippingAddress?.state ?? ""),
    byCity: tally((o) => [o.shippingAddress?.city, o.shippingAddress?.state].filter(Boolean).join(", ")).slice(0, 50),
    returnsByStatus: top(returns),
    delayedOrders: awaiting
      .filter((o) => now - new Date(statusAt(o, "paid") ?? o.createdAt).getTime() > 3 * 86_400_000)
      .map((o) => ({ orderNo: o.orderNo, status: o.status, since: statusAt(o, "paid") ?? o.createdAt }))
      .slice(0, 50),
  };
}

// ─── Earnings ───────────────────────────────────────────────────────────────

async function earningsTotals(r: Range) {
  const sales = await salesTotals(r);
  const [b] = await ConsultationBookingModel.aggregate([
    { $match: { createdAt: { $gte: r.start, $lt: r.end }, "payment.status": "captured" } },
    {
      $group: {
        _id: null,
        count: { $sum: 1 },
        gross: { $sum: "$amount" },
        refunded: { $sum: { $cond: [{ $eq: ["$status", "refunded"] }, "$amount", 0] } },
        // An expert's booking earns the platform its fee; a team booking earns all of it.
        platform: {
          $sum: {
            $cond: [
              { $eq: ["$status", "refunded"] },
              0,
              { $cond: [{ $ifNull: ["$expertId", false] }, "$platformFee", "$amount"] },
            ],
          },
        },
        experts: { $sum: { $cond: [{ $eq: ["$status", "refunded"] }, 0, "$expertEarning"] } },
      },
    },
  ]);
  const [m] = await MuhurtaPurchaseModel.aggregate([
    { $match: { "payment.paidAt": { $gte: r.start, $lt: r.end }, status: "paid" } },
    { $group: { _id: null, count: { $sum: 1 }, gross: { $sum: "$amount" } } },
  ]);
  const [p] = await ExpertPayoutModel.aggregate([
    { $match: { processedAt: { $gte: r.start, $lt: r.end }, status: "paid" } },
    { $group: { _id: null, count: { $sum: 1 }, amount: { $sum: "$amount" } } },
  ]);
  const bookingsPlatform = round2(b?.platform ?? 0);
  const muhurat = round2(m?.gross ?? 0);
  return {
    shopGross: sales.gross,
    shopRefunds: sales.refunds,
    shopNet: sales.net,
    bookings: b?.count ?? 0,
    bookingsGross: round2(b?.gross ?? 0),
    bookingsRefunded: round2(b?.refunded ?? 0),
    bookingsPlatform,
    expertEarnings: round2(b?.experts ?? 0),
    muhuratSales: m?.count ?? 0,
    muhurat,
    payoutsPaid: round2(p?.amount ?? 0),
    payouts: p?.count ?? 0,
    /** What the business keeps: shop after refunds + platform share of bookings + muhurat. */
    platformEarnings: round2(sales.net + bookingsPlatform + muhurat),
  };
}

export async function earningsReport(r: Range) {
  const [totals, previous, shopDaily, bookingDaily, muhuratDaily, byKind] = await Promise.all([
    earningsTotals(r),
    earningsTotals(previousOf(r)),
    OrderModel.aggregate([
      { $match: { createdAt: { $gte: r.start, $lt: r.end }, status: { $in: SOLD } } },
      { $group: { _id: dayOf("$createdAt"), v: { $sum: { $subtract: ["$total", { $ifNull: ["$payment.refundAmount", 0] }] } } } },
    ]),
    ConsultationBookingModel.aggregate([
      { $match: { createdAt: { $gte: r.start, $lt: r.end }, "payment.status": "captured", status: { $ne: "refunded" } } },
      { $group: { _id: dayOf("$createdAt"), v: { $sum: { $cond: [{ $ifNull: ["$expertId", false] }, "$platformFee", "$amount"] } } } },
    ]),
    MuhurtaPurchaseModel.aggregate([
      { $match: { "payment.paidAt": { $gte: r.start, $lt: r.end }, status: "paid" } },
      { $group: { _id: dayOf("$payment.paidAt"), v: { $sum: "$amount" } } },
    ]),
    ConsultationBookingModel.aggregate([
      { $match: { createdAt: { $gte: r.start, $lt: r.end }, "payment.status": "captured", status: { $ne: "refunded" } } },
      { $group: { _id: "$kind", count: { $sum: 1 }, value: { $sum: "$amount" } } },
    ]),
  ]);
  const m = (rows: { _id: string; v: number }[]) => new Map(rows.map((x) => [x._id, x.v]));
  const [s, b, mu] = [m(shopDaily), m(bookingDaily), m(muhuratDaily)];
  return {
    range: { from: r.from, to: r.to },
    totals,
    previous,
    series: allDays(r).map((day) => ({
      day,
      shop: round2(s.get(day) ?? 0),
      bookings: round2(b.get(day) ?? 0),
      muhurat: round2(mu.get(day) ?? 0),
    })),
    bookingsByKind: top(byKind),
  };
}

// ─── Visitors ───────────────────────────────────────────────────────────────

async function visitorTotals(r: Range) {
  const match = { at: { $gte: r.start, $lt: r.end }, t: "pageview" };
  const [t] = await AnalyticsEventModel.aggregate([
    { $match: match },
    {
      $group: {
        _id: null,
        pageviews: { $sum: 1 },
        visitors: { $addToSet: "$vid" },
        sessions: { $addToSet: "$sid" },
        newVisitors: { $sum: { $cond: ["$newVisitor", 1, 0] } },
      },
    },
    { $project: { pageviews: 1, visitors: { $size: "$visitors" }, sessions: { $size: "$sessions" }, newVisitors: 1 } },
  ]);
  const [bounce] = await AnalyticsEventModel.aggregate([
    { $match: match },
    { $group: { _id: "$sid", n: { $sum: 1 } } },
    { $group: { _id: null, sessions: { $sum: 1 }, single: { $sum: { $cond: [{ $eq: ["$n", 1] }, 1, 0] } } } },
  ]);
  const [leave] = await AnalyticsEventModel.aggregate([
    { $match: { at: { $gte: r.start, $lt: r.end }, t: "leave" } },
    { $group: { _id: null, dwell: { $avg: "$dwellMs" }, scroll: { $avg: "$scrollPct" } } },
  ]);
  const visitors = t?.visitors ?? 0;
  const sessions = t?.sessions ?? 0;
  return {
    pageviews: t?.pageviews ?? 0,
    visitors,
    sessions,
    newVisitors: t?.newVisitors ?? 0,
    returningVisitors: Math.max(0, visitors - (t?.newVisitors ?? 0)),
    pagesPerSession: sessions ? round2((t?.pageviews ?? 0) / sessions) : 0,
    bounceRate: pct(bounce?.single ?? 0, bounce?.sessions ?? 0),
    avgTimeOnPageSec: Math.round((leave?.dwell ?? 0) / 1000),
    avgScrollPct: Math.round(leave?.scroll ?? 0),
  };
}

/** Distinct visitors per value of `field` (pageviews in range). */
function visitorsBy(r: Range, field: string, n = 50, extraMatch: Record<string, unknown> = {}) {
  return AnalyticsEventModel.aggregate([
    { $match: { at: { $gte: r.start, $lt: r.end }, t: "pageview", ...extraMatch } },
    { $group: { _id: { k: `$${field}`, v: "$vid" }, views: { $sum: 1 } } },
    { $group: { _id: "$_id.k", count: { $sum: 1 }, value: { $sum: "$views" } } },
    { $sort: { count: -1 } },
    { $limit: n },
  ] as PipelineStage[]).then((rows) => top(rows, n));
}

export async function visitorReport(r: Range) {
  const [totals, previous, daily, country, region, city, device, browser, os, lang, ref, utm, pages, entry, hours] = await Promise.all([
    visitorTotals(r),
    visitorTotals(previousOf(r)),
    AnalyticsEventModel.aggregate([
      { $match: { at: { $gte: r.start, $lt: r.end }, t: "pageview" } },
      { $group: { _id: dayOf("$at"), pageviews: { $sum: 1 }, v: { $addToSet: "$vid" } } },
      { $project: { pageviews: 1, visitors: { $size: "$v" } } },
    ]),
    visitorsBy(r, "country"),
    AnalyticsEventModel.aggregate([
      { $match: { at: { $gte: r.start, $lt: r.end }, t: "pageview", region: { $ne: "" } } },
      { $group: { _id: { k: { $concat: ["$region", ", ", "$country"] }, v: "$vid" } } },
      { $group: { _id: "$_id.k", count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: 50 },
    ]).then((x) => top(x)),
    AnalyticsEventModel.aggregate([
      { $match: { at: { $gte: r.start, $lt: r.end }, t: "pageview", city: { $ne: "" } } },
      { $group: { _id: { k: { $concat: ["$city", ", ", "$region", ", ", "$country"] }, v: "$vid" } } },
      { $group: { _id: "$_id.k", count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: 50 },
    ]).then((x) => top(x)),
    visitorsBy(r, "device"),
    visitorsBy(r, "browser"),
    visitorsBy(r, "os"),
    visitorsBy(r, "lang"),
    visitorsBy(r, "ref", 30, { ref: { $ne: "" } }),
    visitorsBy(r, "utmSource", 30, { utmSource: { $ne: "" } }),
    AnalyticsEventModel.aggregate([
      { $match: { at: { $gte: r.start, $lt: r.end }, t: "pageview" } },
      { $group: { _id: "$path", count: { $sum: 1 }, v: { $addToSet: "$vid" } } },
      { $project: { count: 1, value: { $size: "$v" } } },
      { $sort: { count: -1 } },
      { $limit: 50 },
    ]),
    // Landing pages: each session's first pageview.
    AnalyticsEventModel.aggregate([
      { $match: { at: { $gte: r.start, $lt: r.end }, t: "pageview" } },
      { $sort: { at: 1 } },
      { $group: { _id: "$sid", path: { $first: "$path" } } },
      { $group: { _id: "$path", count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: 30 },
    ]),
    AnalyticsEventModel.aggregate([
      { $match: { at: { $gte: r.start, $lt: r.end }, t: "pageview" } },
      { $group: { _id: { $hour: { date: "$at", timezone: TZ } }, count: { $sum: 1 } } },
    ]),
  ]);
  const byDay = new Map(daily.map((d) => [d._id as string, d]));
  const byHour = new Map(hours.map((h) => [h._id as number, h.count as number]));
  return {
    range: { from: r.from, to: r.to },
    totals,
    previous,
    series: allDays(r).map((day) => ({ day, visitors: byDay.get(day)?.visitors ?? 0, pageviews: byDay.get(day)?.pageviews ?? 0 })),
    byHour: Array.from({ length: 24 }, (_, h) => ({ hour: h, pageviews: byHour.get(h) ?? 0 })),
    countries: country,
    regions: region,
    cities: city,
    devices: device,
    browsers: browser,
    os,
    languages: lang,
    referrers: ref,
    campaigns: utm,
    pages: top(pages),
    landingPages: top(entry),
  };
}

// ─── Engagement (most viewed / clicked) ─────────────────────────────────────

export async function engagementReport(r: Range) {
  const byProduct = (t: string) =>
    AnalyticsEventModel.aggregate([
      { $match: { at: { $gte: r.start, $lt: r.end }, t, slug: { $ne: "" } } },
      { $group: { _id: "$slug", count: { $sum: 1 }, v: { $addToSet: "$vid" } } },
      { $project: { count: 1, value: { $size: "$v" } } },
      { $sort: { count: -1 } },
      { $limit: 30 },
    ]);
  const [views, clicks, carts, pages, products] = await Promise.all([
    byProduct("product_view"),
    byProduct("product_click"),
    byProduct("add_to_cart"),
    AnalyticsEventModel.aggregate([
      { $match: { at: { $gte: r.start, $lt: r.end }, t: "leave" } },
      { $group: { _id: "$path", count: { $sum: 1 }, dwell: { $avg: "$dwellMs" }, scroll: { $avg: "$scrollPct" } } },
      { $sort: { count: -1 } },
      { $limit: 50 },
    ]),
    ProductModel.find({}, { slug: 1, name: 1, image: 1 }).lean(),
  ]);
  const names = new Map(products.map((p) => [p.slug, { name: (p.name as { en?: string })?.en ?? p.slug, image: p.image ?? "" }]));
  const withName = (rows: { _id: string; count: number; value: number }[]) =>
    rows.map((x) => ({ slug: x._id, name: names.get(x._id)?.name ?? x._id, image: names.get(x._id)?.image ?? "", count: x.count, visitors: x.value }));
  return {
    range: { from: r.from, to: r.to },
    mostViewed: withName(views),
    mostClicked: withName(clicks),
    mostAddedToCart: withName(carts),
    pages: pages.map((p) => ({ path: p._id, views: p.count, avgTimeSec: Math.round((p.dwell ?? 0) / 1000), avgScrollPct: Math.round(p.scroll ?? 0) })),
  };
}

// ─── Heatmaps ───────────────────────────────────────────────────────────────

export async function heatmapPages(r: Range) {
  const rows = await HeatmapClickModel.aggregate([
    { $match: { at: { $gte: r.start, $lt: r.end } } },
    { $group: { _id: { path: "$path", device: "$device" }, count: { $sum: 1 } } },
    { $sort: { count: -1 } },
    { $limit: 200 },
  ]);
  return rows.map((x) => ({ path: x._id.path as string, device: x._id.device as string, clicks: x.count as number }));
}

const median = (xs: number[]) => {
  const v = xs.filter((x) => x > 0).sort((a, b) => a - b);
  return v.length ? v[Math.floor(v.length / 2)]! : 0;
};

/**
 * Clicks on one page for one device class, binned (1% of width × 10 px) so
 * the panel can paint them; plus what was clicked most and how far people scroll.
 */
export async function heatmap(r: Range, path: string, device: string) {
  const match = { at: { $gte: r.start, $lt: r.end }, path, device };
  const [bins, sample, elements, total, scroll] = await Promise.all([
    HeatmapClickModel.aggregate([
      { $match: match },
      {
        $group: {
          _id: { x: { $round: [{ $multiply: ["$x", 100] }, 0] }, y: { $multiply: [{ $floor: { $divide: ["$y", 10] } }, 10] } },
          n: { $sum: 1 },
        },
      },
      { $sort: { n: -1 } },
      { $limit: 20_000 },
    ]),
    HeatmapClickModel.find(match, { docH: 1, vw: 1 }).sort({ at: -1 }).limit(500).lean(),
    HeatmapClickModel.aggregate([
      { $match: { ...match, el: { $ne: "" } } },
      { $group: { _id: "$el", count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: 25 },
    ]),
    HeatmapClickModel.countDocuments(match),
    AnalyticsEventModel.aggregate([
      { $match: { at: { $gte: r.start, $lt: r.end }, t: "leave", path, device } },
      { $bucket: { groupBy: "$scrollPct", boundaries: [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 101], default: "other", output: { n: { $sum: 1 } } } },
    ]),
  ]);
  // Share of page-leaves that reached at least each 10% of the page.
  const leaves = scroll.reduce((a: number, b: { n: number }) => a + b.n, 0);
  const reach = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90].map((d) => ({
    depth: d,
    pct: pct(scroll.filter((b: { _id: number | string }) => typeof b._id === "number" && b._id >= d).reduce((a: number, b: { n: number }) => a + b.n, 0), leaves),
  }));
  return {
    range: { from: r.from, to: r.to },
    path,
    device,
    clicks: total,
    pageHeight: median(sample.map((s) => s.docH ?? 0)),
    viewportWidth: median(sample.map((s) => s.vw ?? 0)),
    points: bins.map((b) => ({ x: (b._id.x as number) / 100, y: b._id.y as number, n: b.n as number })),
    topElements: top(elements, 25),
    scrollReach: reach,
    pageLeaves: leaves,
  };
}
