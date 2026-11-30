import { builder } from "../../graphql/builder.js";
import { LocalizedStringRef } from "../../graphql/common.js";
import { badInput } from "../../shared/errors.js";
import { disabledMuhurtaEvents, setMuhurtaEventEnabled } from "./muhurta.settings.js";
import {
  listMuhurtaEvents,
  MAX_RANGE_DAYS,
  searchMuhurta,
  type MuhurtaBlackoutView,
  type MuhurtaEventView,
  type MuhurtaSearchView,
  type MuhurtaWindowView,
} from "./muhurta.service.js";

const MuhurtaPeopleEnum = builder.enumType("MuhurtaPeople", {
  description: "Whose birth details the search needs: the person (SELF), a child (CHILD) or bride and groom (COUPLE).",
  values: { SELF: { value: "self" }, CHILD: { value: "child" }, COUPLE: { value: "couple" } } as const,
});

const MuhurtaEventRef = builder.objectRef<MuhurtaEventView>("MuhurtaEvent").implement({
  description: "Something people pick a muhurta for: Griha Pravesh, a new vehicle, a business opening…",
  fields: (t) => ({
    key: t.exposeString("key", { description: "Stable id, e.g. `griha-pravesh`, `vehicle`." }),
    name: t.field({ type: LocalizedStringRef, resolve: (e) => e.name }),
    about: t.field({ type: LocalizedStringRef, resolve: (e) => e.about }),
    daytimeOnly: t.exposeBoolean("daytimeOnly", { description: "Windows are only between sunrise and sunset." }),
    people: t.field({ type: MuhurtaPeopleEnum, resolve: (e) => e.people }),
    minAgeDays: t.exposeInt("minAgeDays", { nullable: true, description: "Child ceremonies: earliest age in days." }),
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

type AdminEvent = MuhurtaEventView & { enabled: boolean };
const MuhurtaAdminEventRef = builder.objectRef<AdminEvent>("MuhurtaAdminEvent").implement({
  description: "A muhurta occasion with its on/off switch, for the admin panel.",
  fields: (t) => ({
    key: t.exposeString("key"),
    name: t.field({ type: LocalizedStringRef, resolve: (e) => e.name }),
    about: t.field({ type: LocalizedStringRef, resolve: (e) => e.about }),
    people: t.field({ type: MuhurtaPeopleEnum, resolve: (e) => e.people }),
    enabled: t.exposeBoolean("enabled", { description: "Shown to visitors on the website and app." }),
  }),
});

async function adminEvents(): Promise<AdminEvent[]> {
  const disabled = await disabledMuhurtaEvents();
  return listMuhurtaEvents().map((e) => ({ ...e, enabled: !disabled.has(e.key) }));
}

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

export function registerMuhurtaModule() {
  builder.queryFields((t) => ({
    muhurtaEvents: t.field({
      type: [MuhurtaEventRef],
      description: "Events a muhurta can be searched for. Occasions switched off in the admin are left out.",
      resolve: async () => {
        const disabled = await disabledMuhurtaEvents();
        return listMuhurtaEvents().filter((e) => !disabled.has(e.key));
      },
    }),
    muhurtaSearch: t.field({
      type: MuhurtaSearchRef,
      description:
        "Auspicious windows for an event at a place over a date range, personalised by birth nakshatra (Tara bala) and Moon sign (Chandra bala) — the person's, the child's, or both bride's and groom's for Vivah.",
      args: { input: t.arg({ type: MuhurtaSearchInput, required: true }) },
      resolve: async (_parent, { input }) => {
        if ((await disabledMuhurtaEvents()).has(input.event)) throw badInput("This occasion is not available right now");
        return searchMuhurta({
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
