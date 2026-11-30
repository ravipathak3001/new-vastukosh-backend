import { Schema } from "mongoose";
import { defineModel } from "../../shared/mongo.js";
import { badInput, notFound } from "../../shared/errors.js";
import { MUHURTA_EVENTS } from "./muhurta.rules.js";

/**
 * Admin settings for the muhurat finder. The rules themselves stay in code
 * (muhurta.rules.ts); the admin only decides which occasions visitors can pick
 * and whether a search is free or paid.
 *
 *  - Per occasion (`MuhurtaEventSetting`): on/off, and an optional price that
 *    overrides the default. No document means enabled, default price.
 *  - Site-wide (`MuhurtaAccess`, a single document): the free/paid switch and
 *    the default price in rupees.
 */
const muhurtaEventSettingSchema = new Schema(
  {
    key: { type: String, required: true, unique: true, trim: true },
    enabled: { type: Boolean, required: true, default: true },
    /** Rupees. `null` = use the default price. Only charged while paid mode is on. */
    price: { type: Number, default: null, min: 0 },
  },
  { timestamps: true },
);

export const MuhurtaEventSettingModel = defineModel("MuhurtaEventSetting", muhurtaEventSettingSchema);

const muhurtaAccessSchema = new Schema(
  {
    key: { type: String, required: true, unique: true, default: "default" },
    /** Off = everyone searches free. On = each search is paid for first. */
    paid: { type: Boolean, required: true, default: false },
    /** Rupees, for occasions without their own price. */
    price: { type: Number, required: true, default: 0, min: 0 },
  },
  { timestamps: true },
);

export const MuhurtaAccessModel = defineModel("MuhurtaAccess", muhurtaAccessSchema);

export type MuhurtaSettings = {
  paid: boolean;
  defaultPrice: number;
  disabled: Set<string>;
  /** Per-occasion price overrides, rupees. */
  prices: Map<string, number>;
};

// Read on every events list / search, changed rarely — keep a short cache.
const TTL_MS = 60_000;
let cache: { at: number; settings: MuhurtaSettings } | null = null;

export async function muhurtaSettings(): Promise<MuhurtaSettings> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.settings;
  const [events, access] = await Promise.all([
    MuhurtaEventSettingModel.find({}, { key: 1, enabled: 1, price: 1 }).lean(),
    MuhurtaAccessModel.findOne({ key: "default" }).lean(),
  ]);
  const settings: MuhurtaSettings = {
    paid: Boolean(access?.paid),
    defaultPrice: access?.price ?? 0,
    disabled: new Set(events.filter((e) => e.enabled === false).map((e) => e.key)),
    prices: new Map(events.filter((e) => e.price != null).map((e) => [e.key, e.price as number])),
  };
  cache = { at: Date.now(), settings };
  return settings;
}

export async function disabledMuhurtaEvents(): Promise<Set<string>> {
  return (await muhurtaSettings()).disabled;
}

/** What a visitor pays for one search of this occasion, in rupees. 0 = free. */
export function priceFor(settings: MuhurtaSettings, eventKey: string): number {
  if (!settings.paid) return 0;
  return settings.prices.get(eventKey) ?? settings.defaultPrice;
}

function assertKnown(key: string) {
  if (!MUHURTA_EVENTS.some((e) => e.key === key)) throw notFound("Muhurta event");
}

function assertPrice(price: number) {
  if (!Number.isFinite(price) || price < 0 || price > 100_000) throw badInput("Price must be between ₹0 and ₹1,00,000");
  if (!Number.isInteger(price)) throw badInput("Price must be a whole number of rupees");
}

export async function setMuhurtaEventEnabled(key: string, enabled: boolean): Promise<void> {
  assertKnown(key);
  await MuhurtaEventSettingModel.updateOne({ key }, { $set: { enabled } }, { upsert: true });
  cache = null;
}

/** `null` clears the override, so the occasion uses the default price again. */
export async function setMuhurtaEventPrice(key: string, price: number | null): Promise<void> {
  assertKnown(key);
  if (price != null) assertPrice(price);
  await MuhurtaEventSettingModel.updateOne({ key }, { $set: { price } }, { upsert: true });
  cache = null;
}

export async function setMuhurtaAccess(paid: boolean, price: number): Promise<void> {
  assertPrice(price);
  await MuhurtaAccessModel.updateOne({ key: "default" }, { $set: { paid, price } }, { upsert: true });
  cache = null;
}

/** Tests only. */
export function clearMuhurtaSettingsCache() {
  cache = null;
}
