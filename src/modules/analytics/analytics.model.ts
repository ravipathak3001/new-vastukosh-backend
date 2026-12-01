import { Schema, type HydratedDocument, type InferSchemaType } from "mongoose";
import { defineModel } from "../../shared/mongo.js";

/**
 * First-party, anonymous website analytics. A visitor is a random id the
 * website keeps in localStorage — no cookies, no names, no IP addresses (the
 * IP is only used in flight by the hosting edge to name a country/state/city).
 */

export const EVENT_TYPES = [
  "pageview",
  "leave", // end of a page: time on page + how far they scrolled
  "product_view",
  "product_click",
  "add_to_cart",
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

const analyticsEventSchema = new Schema(
  {
    t: { type: String, enum: EVENT_TYPES, required: true },
    at: { type: Date, required: true },
    /** Visitor id (random, per browser) and session id (per tab session). */
    vid: { type: String, required: true },
    sid: { type: String, required: true },
    /** First event ever from this browser. */
    newVisitor: { type: Boolean, default: false },
    path: { type: String, default: "" },
    locale: { type: String, default: "" },
    /** Product slug for product_* / add_to_cart. */
    slug: { type: String, default: "" },
    qty: { type: Number, default: 0 },
    /** Referrer host (other sites only), and campaign tags. */
    ref: { type: String, default: "" },
    utmSource: { type: String, default: "" },
    utmMedium: { type: String, default: "" },
    utmCampaign: { type: String, default: "" },
    /** leave: ms on the page and deepest scroll, 0–100. */
    dwellMs: { type: Number, default: 0 },
    scrollPct: { type: Number, default: 0 },
    device: { type: String, default: "" },
    browser: { type: String, default: "" },
    os: { type: String, default: "" },
    lang: { type: String, default: "" },
    country: { type: String, default: "" },
    region: { type: String, default: "" },
    city: { type: String, default: "" },
    screenW: { type: Number, default: 0 },
  },
  { versionKey: false },
);
analyticsEventSchema.index({ at: 1 }, { expireAfterSeconds: 400 * 86_400 });
analyticsEventSchema.index({ t: 1, at: 1 });
analyticsEventSchema.index({ t: 1, slug: 1, at: 1 });

export const AnalyticsEventModel = defineModel("AnalyticsEvent", analyticsEventSchema);
export type AnalyticsEventDoc = HydratedDocument<InferSchemaType<typeof analyticsEventSchema>>;

/**
 * One click, for heatmaps. `x` is the fraction of the page width (0–1) and
 * `y` pixels from the top of the document, as laid out at that viewport width
 * — so heatmaps are drawn per device class.
 */
const heatmapClickSchema = new Schema(
  {
    at: { type: Date, required: true },
    path: { type: String, required: true },
    device: { type: String, required: true },
    x: { type: Number, required: true },
    y: { type: Number, required: true },
    /** Page height and viewport width when clicked. */
    docH: { type: Number, default: 0 },
    vw: { type: Number, default: 0 },
    /** Short description of what was clicked, e.g. `a "Add to Cart"`. */
    el: { type: String, default: "" },
    vid: { type: String, default: "" },
  },
  { versionKey: false },
);
heatmapClickSchema.index({ at: 1 }, { expireAfterSeconds: 90 * 86_400 });
heatmapClickSchema.index({ path: 1, device: 1, at: 1 });

export const HeatmapClickModel = defineModel("HeatmapClick", heatmapClickSchema);
