import { builder } from "../../graphql/builder.js";
import { LocalizedStringRef } from "../../graphql/common.js";
import { badInput } from "../../shared/errors.js";
import {
  muhurtaSettings,
  priceFor,
  setMuhurtaAccess,
  setMuhurtaEventEnabled,
  setMuhurtaEventPrice,
} from "./muhurta.settings.js";
import {
  getMuhurtaPurchase,
  listMuhurtaPurchases,
  startMuhurtaPurchase,
  verifyMuhurtaPurchase,
  type MuhurtaPurchaseView,
} from "./muhurta.purchase.js";
import {
  listMuhurtaEvents,
  MAX_RANGE_DAYS,
  searchMuhurta,
  type MuhurtaBlackoutView,
  type MuhurtaEventView,
  type MuhurtaSearchArgs,
  type MuhurtaSearchView,
  type MuhurtaWindowView,
} from "./muhurta.service.js";

const MuhurtaPeopleEnum = builder.enumType("MuhurtaPeople", {
  description: "Whose birth details the search needs: the person (SELF), a child (CHILD) or bride and groom (COUPLE).",
  values: { SELF: { value: "self" }, CHILD: { value: "child" }, COUPLE: { value: "couple" } } as const,
});

type PricedEvent = MuhurtaEventView & { price?: number };
const MuhurtaEventRef = builder.objectRef<PricedEvent>("MuhurtaEvent").implement({
  description: "Something people pick a muhurta for: Griha Pravesh, a new vehicle, a business opening…",
  fields: (t) => ({
    key: t.exposeString("key", { description: "Stable id, e.g. `griha-pravesh`, `vehicle`." }),
    name: t.field({ type: LocalizedStringRef, resolve: (e) => e.name }),
    about: t.field({ type: LocalizedStringRef, resolve: (e) => e.about }),
    daytimeOnly: t.exposeBoolean("daytimeOnly", { description: "Windows are only between sunrise and sunset." }),
    people: t.field({ type: MuhurtaPeopleEnum, resolve: (e) => e.people }),
    minAgeDays: t.exposeInt("minAgeDays", { nullable: true, description: "Child ceremonies: earliest age in days." }),
    price: t.int({
      resolve: (e) => e.price ?? 0,
      description: "Rupees for one search. 0 = free: call `muhurtaSearch`. Above 0: `startMuhurtaPurchase`, pay, then read `muhurtaPurchase`.",
    }),
  }),
});

const MuhurtaGradeEnum = builder.enumType("MuhurtaGrade", { values: ["BEST", "GOOD"] as const });

const MuhurtaWindowRef = builder.objectRef<MuhurtaWindowView>("MuhurtaWindow").implement({
  description: "One auspicious window. Rahu Kaal, Yamaganda and Gulika are already cut out.",
  fields: (t) => ({
    start: t.field({ type: "DateTime", resolve: (w) => w.start }),
    end: t.field({ type: "DateTime", resolve: (w) => w.end }),
    date: t.exposeString("date", {
      description: "The day (sunrise to next sunrise) the window belongs to, yyyy-mm-dd. A window after midnight still belongs to the previous date.",
    }),
    grade: t.field({ type: MuhurtaGradeEnum, resolve: (w) => w.grade }),
    score: t.exposeInt("score", { description: "50–100; higher is better. Use for sorting." }),
    vara: t.field({ type: LocalizedStringRef, resolve: (w) => w.vara }),
    tithi: t.field({ type: LocalizedStringRef, resolve: (w) => w.tithi }),
    paksha: t.field({ type: LocalizedStringRef, resolve: (w) => w.paksha }),
    nakshatra: t.field({ type: LocalizedStringRef, resolve: (w) => w.nakshatra }),
    yoga: t.field({ type: LocalizedStringRef, resolve: (w) => w.yoga }),
    lagna: t.field({ type: LocalizedStringRef, resolve: (w) => w.lagna }),
    tara: t.field({ type: LocalizedStringRef, resolve: (w) => w.tara, description: "Tara bala from the birth nakshatra." }),
    chandraHouse: t.exposeInt("chandraHouse", { description: "House of the Moon from the birth Moon sign, 1–12." }),
    reasons: t.field({ type: [LocalizedStringRef], resolve: (w) => w.reasons, description: "Why this window is good, one line each." }),
    cautions: t.field({
      type: [LocalizedStringRef],
      resolve: (w) => w.cautions,
      description: "Not disqualifying but worth knowing, e.g. weak Guru bala for the bride. A window with cautions is never BEST.",
    }),
  }),
});

const MuhurtaBlackoutRef = builder.objectRef<MuhurtaBlackoutView>("MuhurtaBlackout").implement({
  description: "A season in the range when the event is not done at all, e.g. Kharmas or Guru Asta.",
  fields: (t) => ({
    name: t.field({ type: LocalizedStringRef, resolve: (b) => b.name }),
    from: t.exposeString("from", { description: "yyyy-mm-dd" }),
    to: t.exposeString("to", { description: "yyyy-mm-dd, inclusive" }),
  }),
});

const MuhurtaSearchRef = builder.objectRef<MuhurtaSearchView>("MuhurtaSearch").implement({
  fields: (t) => ({
    event: t.field({ type: MuhurtaEventRef, resolve: (r) => r.event }),
    from: t.exposeString("from"),
    to: t.exposeString("to"),
    timezone: t.exposeString("timezone"),
    birthNakshatra: t.field({ type: LocalizedStringRef, resolve: (r) => r.birthNakshatra }),
    birthRashi: t.field({ type: LocalizedStringRef, resolve: (r) => r.birthRashi, description: "Birth Moon sign." }),
    partnerNakshatra: t.field({ type: LocalizedStringRef, nullable: true, resolve: (r) => r.partnerNakshatra, description: "Vivah: the groom's." }),
    partnerRashi: t.field({ type: LocalizedStringRef, nullable: true, resolve: (r) => r.partnerRashi, description: "Vivah: the groom's Moon sign." }),
    earliestDate: t.exposeString("earliestDate", {
      nullable: true,
      description: "Child ceremonies: the first date the child reaches the traditional age, when that is after `from`.",
    }),
    windows: t.field({ type: [MuhurtaWindowRef], resolve: (r) => r.windows, description: "In time order. Past windows are left out." }),
    blackouts: t.field({ type: [MuhurtaBlackoutRef], resolve: (r) => r.blackouts }),
  }),
});

type AdminEvent = MuhurtaEventView & { enabled: boolean; priceOverride: number | null; price: number };
const MuhurtaAdminEventRef = builder.objectRef<AdminEvent>("MuhurtaAdminEvent").implement({
  description: "A muhurta occasion with its on/off switch, for the admin panel.",
  fields: (t) => ({
    key: t.exposeString("key"),
    name: t.field({ type: LocalizedStringRef, resolve: (e) => e.name }),
    about: t.field({ type: LocalizedStringRef, resolve: (e) => e.about }),
    people: t.field({ type: MuhurtaPeopleEnum, resolve: (e) => e.people }),
    enabled: t.exposeBoolean("enabled", { description: "Shown to visitors on the website and app." }),
    priceOverride: t.exposeInt("priceOverride", { nullable: true, description: "This occasion's own price in rupees; null = default price." }),
    price: t.exposeInt("price", { description: "What a visitor pays now (0 while paid mode is off)." }),
  }),
});

async function adminEvents(): Promise<AdminEvent[]> {
  const s = await muhurtaSettings();
  return listMuhurtaEvents().map((e) => ({
    ...e,
    enabled: !s.disabled.has(e.key),
    priceOverride: s.prices.get(e.key) ?? null,
    price: priceFor(s, e.key),
  }));
}

type AccessView = { paid: boolean; defaultPrice: number };
const MuhurtaAccessRef = builder.objectRef<AccessView>("MuhurtaAccess").implement({
  description: "Whether muhurat searches are free or paid.",
  fields: (t) => ({
    paid: t.exposeBoolean("paid", { description: "On: each search is paid for first. Off: free for everyone." }),
    defaultPrice: t.exposeInt("defaultPrice", { description: "Rupees, for occasions without their own price." }),
  }),
});

const MuhurtaPurchaseRef = builder.objectRef<MuhurtaPurchaseView>("MuhurtaPurchase").implement({
  description: "One paid muhurat search. Keep `purchaseNo` + `accessToken` to reopen it.",
  fields: (t) => ({
    purchaseNo: t.exposeString("purchaseNo"),
    accessToken: t.exposeString("accessToken"),
    status: t.exposeString("status", { description: "`pending_payment` or `paid`." }),
    amount: t.exposeInt("amount", { description: "Rupees." }),
    currency: t.exposeString("currency"),
    eventKey: t.exposeString("eventKey"),
    clientData: t.field({ type: "JSON", resolve: (p) => p.clientData, description: "Razorpay Checkout data while unpaid." }),
    result: t.field({ type: MuhurtaSearchRef, nullable: true, resolve: (p) => p.result, description: "The muhurat, once paid." }),
  }),
});

type AdminPurchase = { purchaseNo: string; eventKey: string; amount: number; paidAt: Date | null; transactionId: string };
const MuhurtaAdminPurchaseRef = builder.objectRef<AdminPurchase>("MuhurtaAdminPurchase").implement({
  fields: (t) => ({
    purchaseNo: t.exposeString("purchaseNo"),
    eventKey: t.exposeString("eventKey"),
    amount: t.exposeInt("amount"),
    paidAt: t.field({ type: "DateTime", nullable: true, resolve: (p) => p.paidAt }),
    transactionId: t.exposeString("transactionId"),
  }),
});

const MuhurtaSearchInput = builder.inputType("MuhurtaSearchInput", {
  fields: (t) => ({
    event: t.string({ required: true, description: "A `MuhurtaEvent.key`." }),
    from: t.string({ required: false, description: "First day, yyyy-mm-dd. Default today in `timezone`." }),
    days: t.int({ required: false, description: `How many days to search, 1–${MAX_RANGE_DAYS}. Default 30.` }),
    latitude: t.float({ required: true, description: "Where the event happens." }),
    longitude: t.float({ required: true }),
    timezone: t.string({ required: true, description: "IANA timezone of the event place." }),
    birthDate: t.string({ required: true, description: "yyyy-mm-dd" }),
    birthTime: t.string({ required: true, description: "HH:MM, 24-hour, in `birthTimezone`." }),
    birthLatitude: t.float({ required: true }),
    birthLongitude: t.float({ required: true }),
    birthTimezone: t.string({ required: true }),
    partnerBirthDate: t.string({ required: false, description: "Vivah only (required there): the groom. The birth* fields are the bride." }),
    partnerBirthTime: t.string({ required: false }),
    partnerBirthLatitude: t.float({ required: false }),
    partnerBirthLongitude: t.float({ required: false }),
    partnerBirthTimezone: t.string({ required: false }),
  }),
});

type SearchInput = typeof MuhurtaSearchInput.$inferInput;
const toArgs = (input: SearchInput): MuhurtaSearchArgs => ({
  eventKey: input.event,
  from: input.from,
  days: input.days,
  latitude: input.latitude,
  longitude: input.longitude,
  timezone: input.timezone,
  birthDate: input.birthDate,
  birthTime: input.birthTime,
  birthLatitude: input.birthLatitude,
  birthLongitude: input.birthLongitude,
  birthTimezone: input.birthTimezone,
  partnerBirthDate: input.partnerBirthDate,
  partnerBirthTime: input.partnerBirthTime,
  partnerBirthLatitude: input.partnerBirthLatitude,
  partnerBirthLongitude: input.partnerBirthLongitude,
  partnerBirthTimezone: input.partnerBirthTimezone,
});

export function registerMuhurtaModule() {
  builder.queryFields((t) => ({
    muhurtaEvents: t.field({
      type: [MuhurtaEventRef],
      description: "Events a muhurta can be searched for. Occasions switched off in the admin are left out.",
      resolve: async () => {
        const s = await muhurtaSettings();
        return listMuhurtaEvents()
          .filter((e) => !s.disabled.has(e.key))
          .map((e) => ({ ...e, price: priceFor(s, e.key) }));
      },
    }),
    muhurtaAccess: t.field({
      type: MuhurtaAccessRef,
      resolve: async () => {
        const s = await muhurtaSettings();
        return { paid: s.paid, defaultPrice: s.defaultPrice };
      },
    }),
    muhurtaPurchase: t.field({
      type: MuhurtaPurchaseRef,
      description: "A paid search and, once paid, its muhurat.",
      args: { purchaseNo: t.arg.string({ required: true }), token: t.arg.string({ required: true }) },
      resolve: (_p, { purchaseNo, token }) => getMuhurtaPurchase(purchaseNo, token),
    }),
    adminMuhurtaAccess: t.field({
      type: MuhurtaAccessRef,
      authScopes: { permission: "muhurta.view" },
      resolve: async () => {
        const s = await muhurtaSettings();
        return { paid: s.paid, defaultPrice: s.defaultPrice };
      },
    }),
    adminMuhurtaPurchases: t.field({
      type: [MuhurtaAdminPurchaseRef],
      authScopes: { permission: "muhurta.view" },
      description: "Paid muhurat searches, newest first.",
      args: { limit: t.arg.int({ required: false }) },
      resolve: async (_p, { limit }) =>
        (await listMuhurtaPurchases(limit ?? 50)).map((p) => ({
          purchaseNo: p.purchaseNo,
          eventKey: p.eventKey,
          amount: p.amount,
          paidAt: p.payment?.paidAt ?? null,
          transactionId: p.payment?.transactionId ?? "",
        })),
    }),
    muhurtaSearch: t.field({
      type: MuhurtaSearchRef,
      description:
        "Auspicious windows for an event at a place over a date range, personalised by birth nakshatra (Tara bala) and Moon sign (Chandra bala) — the person's, the child's, or both bride's and groom's for Vivah.",
      args: { input: t.arg({ type: MuhurtaSearchInput, required: true }) },
      resolve: async (_parent, { input }) => {
        const s = await muhurtaSettings();
        if (s.disabled.has(input.event)) throw badInput("This occasion is not available right now");
        // Paid mode: the free search is closed; results come from a paid `muhurtaPurchase`.
        if (priceFor(s, input.event) > 0) throw badInput("This muhurat needs payment first");
        return searchMuhurta(toArgs(input));
      },
    }),
    adminMuhurtaEvents: t.field({
      type: [MuhurtaAdminEventRef],
      authScopes: { permission: "muhurta.view" },
      description: "Every muhurta occasion with whether visitors can pick it.",
      resolve: () => adminEvents(),
    }),
  }));

  builder.mutationFields((t) => ({
    startMuhurtaPurchase: t.field({
      type: MuhurtaPurchaseRef,
      description:
        "Paid mode: freezes this search and opens a payment. Open Razorpay with `clientData`, then call `verifyMuhurtaPurchase`. The mock provider returns it already paid.",
      args: { input: t.arg({ type: MuhurtaSearchInput, required: true }) },
      resolve: (_p, { input }, ctx) => startMuhurtaPurchase(toArgs(input), ctx.user?.id),
    }),
    verifyMuhurtaPurchase: t.field({
      type: MuhurtaPurchaseRef,
      args: {
        purchaseNo: t.arg.string({ required: true }),
        token: t.arg.string({ required: true }),
        razorpayOrderId: t.arg.string({ required: true }),
        razorpayPaymentId: t.arg.string({ required: true }),
        razorpaySignature: t.arg.string({ required: true }),
      },
      resolve: (_p, a) =>
        verifyMuhurtaPurchase(a.purchaseNo, a.token, a.razorpayOrderId, a.razorpayPaymentId, a.razorpaySignature),
    }),
    setMuhurtaAccess: t.field({
      type: MuhurtaAccessRef,
      authScopes: { permission: "muhurta.manage" },
      description: "Switch muhurat searches between free and paid, and set the default price (rupees).",
      args: { paid: t.arg.boolean({ required: true }), defaultPrice: t.arg.int({ required: true }) },
      resolve: async (_p, { paid, defaultPrice }) => {
        await setMuhurtaAccess(paid, defaultPrice);
        const s = await muhurtaSettings();
        return { paid: s.paid, defaultPrice: s.defaultPrice };
      },
    }),
    setMuhurtaEventPrice: t.field({
      type: MuhurtaAdminEventRef,
      authScopes: { permission: "muhurta.manage" },
      description: "Give an occasion its own price in rupees (0 keeps it free in paid mode), or null for the default.",
      args: { key: t.arg.string({ required: true }), price: t.arg.int({ required: false }) },
      resolve: async (_p, { key, price }) => {
        await setMuhurtaEventPrice(key, price ?? null);
        return (await adminEvents()).find((e) => e.key === key)!;
      },
    }),
    setMuhurtaEventEnabled: t.field({
      type: MuhurtaAdminEventRef,
      authScopes: { permission: "muhurta.manage" },
      description: "Turn a muhurta occasion on or off for visitors. The rules themselves live in code.",
      args: {
        key: t.arg.string({ required: true }),
        enabled: t.arg.boolean({ required: true }),
      },
      resolve: async (_parent, { key, enabled }) => {
        await setMuhurtaEventEnabled(key, enabled);
        return (await adminEvents()).find((e) => e.key === key)!;
      },
    }),
  }));
}
