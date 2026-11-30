import { Schema } from "mongoose";
import { defineModel } from "../../shared/mongo.js";
import { notFound } from "../../shared/errors.js";
import { MUHURTA_EVENTS } from "./muhurta.rules.js";

/**
 * Admin on/off switch per muhurta event. The rules themselves stay in code
 * (muhurta.rules.ts); this only decides which events visitors can pick.
 * No document for an event means it is enabled.
 */
const muhurtaEventSettingSchema = new Schema(
  {
    key: { type: String, required: true, unique: true, trim: true },
    enabled: { type: Boolean, required: true, default: true },
  },
  { timestamps: true },
);

export const MuhurtaEventSettingModel = defineModel("MuhurtaEventSetting", muhurtaEventSettingSchema);

// Read on every events list / search, changed rarely — keep a short cache.
const TTL_MS = 60_000;
let cache: { at: number; disabled: Set<string> } | null = null;

export async function disabledMuhurtaEvents(): Promise<Set<string>> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.disabled;
  const docs = await MuhurtaEventSettingModel.find({ enabled: false }, { key: 1 }).lean();
  cache = { at: Date.now(), disabled: new Set(docs.map((d) => d.key)) };
  return cache.disabled;
}

export async function setMuhurtaEventEnabled(key: string, enabled: boolean): Promise<void> {
  if (!MUHURTA_EVENTS.some((e) => e.key === key)) throw notFound("Muhurta event");
  await MuhurtaEventSettingModel.updateOne({ key }, { $set: { enabled } }, { upsert: true });
  cache = null;
}
