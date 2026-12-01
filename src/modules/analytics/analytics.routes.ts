import express, { Router, type Request } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { env } from "../../config/env.js";
import { logger } from "../../config/logger.js";
import { geoFromRequest, parseUserAgent } from "../../shared/client-info.js";
import { AnalyticsEventModel, HeatmapClickModel } from "./analytics.model.js";

/**
 * POST /analytics/collect — batched, anonymous website events.
 *
 * The website's own server (`/api/collect`) forwards each batch with the
 * shared SSR key plus the visitor's User-Agent, language and the edge's geo
 * headers as `x-vk-*`. Without the key those forwarded headers are ignored and
 * the request's own are used (no location).
 */
export const analyticsRouter = Router();

const id = z.string().trim().min(6).max(64).regex(/^[\w-]+$/);
const short = (n: number) => z.string().trim().max(n).optional().default("");

const eventSchema = z.discriminatedUnion("t", [
  z.object({
    t: z.literal("pageview"),
    path: z.string().max(300),
    ref: short(200),
    utmSource: short(80),
    utmMedium: short(80),
    utmCampaign: short(120),
    at: z.number().optional(),
  }),
  z.object({
    t: z.literal("leave"),
    path: z.string().max(300),
    dwellMs: z.number().min(0).max(6 * 3_600_000),
    scrollPct: z.number().min(0).max(100),
    at: z.number().optional(),
  }),
  z.object({ t: z.literal("product_view"), path: z.string().max(300), slug: z.string().max(120), at: z.number().optional() }),
  z.object({ t: z.literal("product_click"), path: z.string().max(300), slug: z.string().max(120), at: z.number().optional() }),
  z.object({
    t: z.literal("add_to_cart"),
    path: z.string().max(300),
    slug: z.string().max(120),
    qty: z.number().int().min(1).max(99).optional().default(1),
    at: z.number().optional(),
  }),
  z.object({
    t: z.literal("click"),
    path: z.string().max(300),
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(200_000),
    docH: z.number().min(0).max(200_000),
    vw: z.number().min(0).max(10_000),
    el: short(120),
    at: z.number().optional(),
  }),
]);

const batchSchema = z.object({
  vid: id,
  sid: id,
  newVisitor: z.boolean().optional().default(false),
  screenW: z.number().int().min(0).max(10_000).optional().default(0),
  events: z.array(eventSchema).min(1).max(60),
});

/** `/hi/shop/x?y=1#z` → `{ locale: "hi", path: "/shop/x" }`. */
export function splitPath(raw: string): { locale: string; path: string } {
  const clean = (raw.split(/[?#]/)[0] || "/").replace(/\/+$/, "") || "/";
  const m = /^\/(en|hi)(\/.*)?$/.exec(clean);
  return m ? { locale: m[1]!, path: m[2] || "/" } : { locale: "", path: clean };
}

const trusted = (req: Request) => Boolean(env.SSR_API_KEY) && req.get("x-ssr-key") === env.SSR_API_KEY;

const limiter = rateLimit({
  windowMs: 60_000,
  limit: 120,
  standardHeaders: false,
  legacyHeaders: false,
  skip: trusted,
});

analyticsRouter.post(
  "/analytics/collect",
  limiter,
  // sendBeacon posts text/plain; the website's server posts JSON.
  express.text({ type: ["text/plain", "application/json"], limit: "64kb" }),
  async (req, res) => {
    try {
      const body = batchSchema.safeParse(JSON.parse(typeof req.body === "string" ? req.body : "{}"));
      if (!body.success) return void res.status(400).json({ error: "invalid batch" });
      const isTrusted = trusted(req);
      const ua = (isTrusted && req.get("x-vk-ua")) || req.get("user-agent") || "";
      const agent = parseUserAgent(ua);
      if (agent.bot) return void res.status(204).end();
      const headers = { ...req.headers };
      if (!isTrusted) for (const k of Object.keys(headers)) if (k.startsWith("x-vk-geo")) delete headers[k];
      const geo = geoFromRequest(headers);
      const lang = ((isTrusted && req.get("x-vk-lang")) || req.get("accept-language") || "").split(/[,;]/)[0]!.slice(0, 20);
      const now = Date.now();
      // Client clocks drift; accept event times within the last day, else use now.
      const when = (at?: number) => new Date(at && at < now + 60_000 && at > now - 86_400_000 ? at : now);
      const { vid, sid, newVisitor, screenW } = body.data;
      const common = {
        vid,
        sid,
        device: agent.device,
        browser: agent.browser,
        os: agent.os,
        lang,
        country: geo.country,
        region: geo.region,
        city: geo.city,
        screenW,
      };

      const events = [];
      const clicks = [];
      let first = newVisitor;
      for (const e of body.data.events) {
        const { locale, path } = splitPath(e.path);
        if (e.t === "click") {
          clicks.push({ at: when(e.at), path, device: agent.device, x: e.x, y: Math.round(e.y), docH: Math.round(e.docH), vw: Math.round(e.vw), el: e.el, vid });
          continue;
        }
        events.push({ ...common, ...e, t: e.t, at: when(e.at), path, locale, newVisitor: first && e.t === "pageview" });
        if (e.t === "pageview") first = false;
      }
      if (events.length) await AnalyticsEventModel.insertMany(events, { ordered: false });
      if (clicks.length) await HeatmapClickModel.insertMany(clicks, { ordered: false });
      res.status(204).end();
    } catch (err) {
      logger.warn({ err }, "Dropped an analytics batch");
      if (!res.headersSent) res.status(400).json({ error: "invalid batch" });
    }
  },
);

