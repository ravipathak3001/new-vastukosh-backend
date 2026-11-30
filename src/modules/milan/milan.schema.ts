import { builder } from "../../graphql/builder.js";
import { LocalizedStringRef } from "../../graphql/common.js";
import type { Dosha, KootaResult } from "./guna-milan.js";
import { gunaMilan, type MilanPersonView, type MilanView } from "./milan.service.js";

const KootaRef = builder.objectRef<KootaResult>("GunaMilanKoota").implement({
  description: "One of the eight kootas of Ashtakoota matching.",
  fields: (t) => ({
    key: t.exposeString("key", { description: "varna, vashya, tara, yoni, grahaMaitri, gana, bhakoot or nadi." }),
    name: t.field({ type: LocalizedStringRef, resolve: (k) => k.name }),
    about: t.field({ type: LocalizedStringRef, resolve: (k) => k.about }),
    max: t.exposeFloat("max"),
    score: t.exposeFloat("score"),
    bride: t.field({ type: LocalizedStringRef, resolve: (k) => k.bride, description: "The bride's attribute for this koota." }),
    groom: t.field({ type: LocalizedStringRef, resolve: (k) => k.groom }),
  }),
});

const DoshaRef = builder.objectRef<Dosha>("GunaMilanDosha").implement({
  fields: (t) => ({
    key: t.exposeString("key", { description: "nadi, bhakoot or gana." }),
    name: t.field({ type: LocalizedStringRef, resolve: (d) => d.name }),
    present: t.exposeBoolean("present"),
    cancelled: t.exposeBoolean("cancelled", { description: "Present but cancelled by a classical exception." }),
    note: t.field({ type: LocalizedStringRef, resolve: (d) => d.note }),
  }),
});

const ManglikLevelEnum = builder.enumType("ManglikLevel", {
  values: ["NONE", "PARTIAL", "FULL"] as const,
  description: "FULL: Mars in house 1, 2, 4, 7, 8 or 12 from the lagna. PARTIAL: only from the Moon.",
});

const ManglikRef = builder.objectRef<MilanPersonView["manglik"]>("ManglikStatus").implement({
  fields: (t) => ({
    level: t.field({ type: ManglikLevelEnum, resolve: (m) => m.level }),
    houseFromLagna: t.exposeInt("houseFromLagna"),
    houseFromMoon: t.exposeInt("houseFromMoon"),
    mitigated: t.exposeBoolean("mitigated", { description: "Mars in its own or exalted sign softens the dosha." }),
  }),
});

const PersonRef = builder.objectRef<MilanPersonView>("GunaMilanPerson").implement({
  fields: (t) => ({
    nakshatra: t.field({ type: LocalizedStringRef, resolve: (p) => p.nakshatra }),
    pada: t.exposeInt("pada"),
    rashi: t.field({ type: LocalizedStringRef, resolve: (p) => p.rashi, description: "Moon sign." }),
    lagna: t.field({ type: LocalizedStringRef, resolve: (p) => p.lagna }),
    manglik: t.field({ type: ManglikRef, resolve: (p) => p.manglik }),
  }),
});

const VerdictEnum = builder.enumType("GunaMilanVerdict", {
  values: ["EXCELLENT", "GOOD", "AVERAGE", "NOT_RECOMMENDED"] as const,
  description: "33+ excellent, 25–32 good, 18–24 average, below 18 not recommended.",
});

const MilanRef = builder.objectRef<MilanView>("GunaMilan").implement({
  description: "Ashtakoota Guna Milan for a bride and groom, with doshas and Manglik status.",
  fields: (t) => ({
    total: t.exposeFloat("total"),
    maxTotal: t.exposeFloat("maxTotal"),
    verdict: t.field({ type: VerdictEnum, resolve: (m) => m.verdict }),
    kootas: t.field({ type: [KootaRef], resolve: (m) => m.kootas }),
    doshas: t.field({ type: [DoshaRef], resolve: (m) => m.doshas }),
    bride: t.field({ type: PersonRef, resolve: (m) => m.bride }),
    groom: t.field({ type: PersonRef, resolve: (m) => m.groom }),
    manglikCompatible: t.exposeBoolean("manglikCompatible"),
    manglikNote: t.field({ type: LocalizedStringRef, resolve: (m) => m.manglikNote }),
  }),
});

const BirthInput = builder.inputType("MilanBirthInput", {
  fields: (t) => ({
    date: t.string({ required: true, description: "yyyy-mm-dd" }),
    time: t.string({ required: true, description: "HH:MM, 24-hour, in `timezone`." }),
    latitude: t.float({ required: true }),
    longitude: t.float({ required: true }),
    timezone: t.string({ required: true }),
  }),
});

export function registerMilanModule() {
  builder.queryFields((t) => ({
    gunaMilan: t.field({
      type: MilanRef,
      description: "Kundali matching (Ashtakoota Guna Milan, out of 36) for a bride and groom from their birth details.",
      args: {
        bride: t.arg({ type: BirthInput, required: true }),
        groom: t.arg({ type: BirthInput, required: true }),
      },
      resolve: (_parent, { bride, groom }) => gunaMilan(bride, groom),
    }),
  }));
}
