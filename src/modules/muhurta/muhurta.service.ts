import { computePanchanga, NAKSHATRAS, RASHIS, TITHI_ORDINALS, VARAS, YOGAS, type Name } from "vedic-panchanga";
import { badInput } from "../../shared/errors.js";
import type { LocalizedString } from "../../shared/localized.js";
import {
  BLACKOUT_NAMES,
  CHANDRA_GOOD,
  CHANDRA_GOOD_IN_SHUKLA,
  COMMON,
  GURU_BALA,
  MUHURTA_EVENTS,
  SURYA_BALA,
  TARAS,
  type Blackout,
  type MuhurtaEventRule,
  type People,
} from "./muhurta.rules.js";
import { dayContext, isVishti, shiftDate, stateAt, type AngaState, type DayContext, type Place } from "./muhurta.astro.js";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const WALL_TIME = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;
export const MAX_RANGE_DAYS = 92;
const DEFAULT_RANGE_DAYS = 30;

const loc = (n: Name): LocalizedString => ({ en: n.iast, hi: n.devanagari });

const tithiName = (t: number): LocalizedString => {
  if (t === 15) return { en: "Purnima", hi: "पूर्णिमा" };
  if (t === 30) return { en: "Amavasya", hi: "अमावस्या" };
  return loc(TITHI_ORDINALS[(t - 1) % 15]!);
};
const pakshaName = (t: number): LocalizedString =>
  t <= 15 ? { en: "Shukla Paksha", hi: "शुक्ल पक्ष" } : { en: "Krishna Paksha", hi: "कृष्ण पक्ष" };

export type MuhurtaEventView = Pick<MuhurtaEventRule, "key" | "name" | "about" | "daytimeOnly"> & {
  people: People;
  minAgeDays: number | null;
};

const eventView = (e: MuhurtaEventRule): MuhurtaEventView => ({
  key: e.key,
  name: e.name,
  about: e.about,
  daytimeOnly: e.daytimeOnly,
  people: e.people ?? "self",
  minAgeDays: e.minAgeDays ?? null,
});

export function listMuhurtaEvents(): MuhurtaEventView[] {
  return MUHURTA_EVENTS.map(eventView);
}

export type MuhurtaWindowView = {
  start: Date;
  end: Date;
  /** Civil date of the vara (sunrise day) this window belongs to. */
  date: string;
  grade: "BEST" | "GOOD";
  score: number;
  vara: LocalizedString;
  tithi: LocalizedString;
  paksha: LocalizedString;
  nakshatra: LocalizedString;
  yoga: LocalizedString;
  lagna: LocalizedString;
  tara: LocalizedString;
  /** House of the day's Moon sign from the birth Moon sign, 1–12. */
  chandraHouse: number;
  reasons: LocalizedString[];
  /** Not disqualifying, but worth knowing (e.g. weak Guru bala for the bride). */
  cautions: LocalizedString[];
};

export type MuhurtaBlackoutView = { name: LocalizedString; from: string; to: string };

export type MuhurtaSearchView = {
  event: MuhurtaEventView;
  from: string;
  to: string;
  timezone: string;
  birthNakshatra: LocalizedString;
  birthRashi: LocalizedString;
  /** Vivah: the groom's. */
  partnerNakshatra: LocalizedString | null;
  partnerRashi: LocalizedString | null;
  /** Child ceremonies: the first date the child is old enough, when that is inside or after the range. */
  earliestDate: string | null;
  windows: MuhurtaWindowView[];
  /** Seasons in the range when this event is not done at all (Kharmas, Guru Asta…). */
  blackouts: MuhurtaBlackoutView[];
};

export type MuhurtaSearchArgs = {
  eventKey: string;
  from?: string | null;
  days?: number | null;
  latitude: number;
  longitude: number;
  timezone: string;
  birthDate: string;
  birthTime: string;
  birthLatitude: number;
  birthLongitude: number;
  birthTimezone: string;
  /** Vivah: the groom's birth details (the first person is the bride). */
  partnerBirthDate?: string | null;
  partnerBirthTime?: string | null;
  partnerBirthLatitude?: number | null;
  partnerBirthLongitude?: number | null;
  partnerBirthTimezone?: string | null;
};

type Birth = { nakshatra: number; rashi: number };
export type BirthInput = { date: string; time: string; latitude: number; longitude: number; timezone: string };

/** Whose Tara/Chandra bala a reason line is about. Empty for "self". */
type Role = "self" | "child" | "bride" | "groom";
const ROLE_PREFIX: Record<Role, LocalizedString> = {
  self: { en: "", hi: "" },
  child: { en: "Child's ", hi: "बच्चे का " },
  bride: { en: "Bride's ", hi: "वधू का " },
  groom: { en: "Groom's ", hi: "वर का " },
};
type Person = Birth & { role: Role };

function checkCoords(lat: number, lng: number, what: string) {
  if (!Number.isFinite(lat) || lat < -60 || lat > 60) throw badInput(`${what} latitude must be between -60 and 60`);
  if (!Number.isFinite(lng) || lng < -180 || lng > 180) throw badInput(`${what} longitude must be between -180 and 180`);
}

function validTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function birthOf(b: BirthInput, prefix: string): Birth {
  const instant = birthInstant(b, prefix);
  const s = stateAt(instant, b.latitude, b.longitude);
  return { nakshatra: s.nakshatra, rashi: s.moonSign };
}

/** Validates birth details and turns the wall-clock birth time into an instant. Shared with Guna Milan. */
export function birthInstant(b: BirthInput, prefix: string): Date {
  if (!ISO_DATE.test(b.date)) throw badInput(`${prefix}birthDate must be yyyy-mm-dd`);
  if (!WALL_TIME.test(b.time)) throw badInput(`${prefix}birthTime must be HH:MM (24-hour)`);
  checkCoords(b.latitude, b.longitude, "Birth place");
  if (!validTimezone(b.timezone)) throw badInput(`${prefix}birthTimezone is not a valid timezone`);
  let instant: Date;
  try {
    // Only used to turn the birth wall-clock time into an instant in the birth timezone.
    instant = computePanchanga({
      date: new Date(`${b.date}T12:00:00Z`),
      time: b.time,
      latitude: b.latitude,
      longitude: b.longitude,
      timezone: b.timezone,
    }).reference.instant;
  } catch (err) {
    throw badInput(err instanceof Error ? err.message : "Could not read the birth details");
  }
  return instant;
}

function peopleOf(rule: MuhurtaEventRule, args: MuhurtaSearchArgs): Person[] {
  const people = rule.people ?? "self";
  const first = birthOf(
    { date: args.birthDate, time: args.birthTime, latitude: args.birthLatitude, longitude: args.birthLongitude, timezone: args.birthTimezone },
    "",
  );
  if (people !== "couple") return [{ ...first, role: people }];
  const { partnerBirthDate: date, partnerBirthTime: time, partnerBirthLatitude: lat, partnerBirthLongitude: lng, partnerBirthTimezone: tz } = args;
  if (!date || !time || lat == null || lng == null || !tz) throw badInput("Vivah needs the groom's birth details as well");
  const second = birthOf({ date, time, latitude: lat, longitude: lng, timezone: tz }, "partner");
  return [
    { ...first, role: "bride" },
    { ...second, role: "groom" },
  ];
}

/** Count from `from` to `to` inclusive on a cycle of `n` (both 1-based). */
const countFrom = (from: number, to: number, n: number) => ((to - from + n) % n) + 1;

export const taraOf = (birthNak: number, dayNak: number) => ((countFrom(birthNak, dayNak, 27) - 1) % 9) + 1;
export const chandraHouseOf = (birthRashi: number, moonSign: number) => countFrom(birthRashi, moonSign, 12);

/** Blackouts active in a segment. `masa`/`adhika` are for the lunar month the segment falls in. */
function activeBlackouts(s: AngaState, day: DayContext, masa: string, adhika: boolean): Set<Blackout> {
  const out = new Set<Blackout>();
  if (day.guruAsta) out.add("guruAsta");
  if (day.shukraAsta) out.add("shukraAsta");
  if (s.sunSign === 9 || s.sunSign === 12) out.add("kharmas");
  if (adhika) out.add("adhikaMasa");
  if (s.moonSign === 11 || s.moonSign === 12) out.add("panchaka");
  const t = s.tithi;
  if (
    (masa === "Ashadha" && t >= 11) ||
    masa === "Shravana" ||
    masa === "Bhadrapada" ||
    masa === "Ashwina" ||
    (masa === "Kartika" && t <= 11)
  ) {
    out.add("chaturmas");
  }
  if (masa === "Phalguna" && t >= 8 && t <= 15) out.add("holashtak");
  if (masa === "Bhadrapada" && t >= 15) out.add("pitruPaksha");
  if (s.sunSign >= 4 && s.sunSign <= 9) out.add("dakshinayana");
  return out;
}

type Piece = { start: number; end: number; state: AngaState };

/** `[start, end)` minus each of `cuts`. */
function subtract(start: number, end: number, cuts: { start: Date; end: Date }[]): [number, number][] {
  let parts: [number, number][] = [[start, end]];
  for (const c of cuts) {
    const cs = c.start.getTime();
    const ce = c.end.getTime();
    parts = parts.flatMap(([a, b]) => {
      if (ce <= a || cs >= b) return [[a, b] as [number, number]];
      const keep: [number, number][] = [];
      if (cs > a) keep.push([a, cs]);
      if (ce < b) keep.push([ce, b]);
      return keep;
    });
  }
  return parts;
}

function evaluateDay(
  rule: MuhurtaEventRule,
  day: DayContext,
  next: DayContext,
  people: Person[],
): { windows: MuhurtaWindowView[]; blackouts: Set<Blackout> } {
  const pieces: Piece[] = [];
  const dayBlackouts = new Set<Blackout>();
  const varaOk = rule.varas.includes(day.vara);
  const limitEnd = rule.daytimeOnly ? day.sunset.getTime() : day.nextSunrise.getTime();

  day.segments.forEach((seg, i) => {
    const s = seg.state;
    // A tithi lower than the sunrise tithi means the new lunar month began after Amavasya ended today.
    const newMonth = s.tithi < day.sunriseTithi;
    const masa = newMonth ? next.masa : day.masa;
    const adhika = newMonth ? next.adhika : day.adhika;
    const blackouts = activeBlackouts(s, day, masa, adhika);
    const relevant = rule.blackouts.filter((b) => blackouts.has(b));
    if (i === 0) relevant.forEach((b) => dayBlackouts.add(b));

    if (!varaOk || relevant.length > 0) return;
    if (COMMON.avoidTithis.includes(s.tithi) || !rule.tithis.includes(s.tithi)) return;
    if (!rule.nakshatras.includes(s.nakshatra)) return;
    if (COMMON.avoidYogas.includes(s.yoga) || s.yogaBadStart) return;
    if (COMMON.avoidVishti && isVishti(s.karanaHalf)) return;
    if (!rule.lagnas.includes(s.lagna)) return;
    const shukla = s.tithi <= 15;
    for (const birth of people) {
      if (!TARAS[taraOf(birth.nakshatra, s.nakshatra) - 1]!.good) return;
      const ch = chandraHouseOf(birth.rashi, s.moonSign);
      if (!CHANDRA_GOOD.includes(ch) && !(shukla && CHANDRA_GOOD_IN_SHUKLA.includes(ch))) return;
      // A lagna 8th from the birth Moon sign is avoided.
      if (chandraHouseOf(birth.rashi, s.lagna) === 8) return;
    }

    const start = seg.start.getTime();
    const end = Math.min(seg.end.getTime(), limitEnd);
    if (end <= start) return;
    const cuts = COMMON.avoidKaalas ? day.kaalas : [];
    for (const [a, b] of subtract(start, end, cuts)) pieces.push({ start: a, end: b, state: s });
  });

  // Join touching pieces that only differ in karana/yoga — same tithi, nakshatra and lagna read as one window.
  const merged: Piece[] = [];
  for (const p of pieces) {
    const last = merged[merged.length - 1];
    if (
      last &&
      last.end === p.start &&
      last.state.tithi === p.state.tithi &&
      last.state.nakshatra === p.state.nakshatra &&
      last.state.lagna === p.state.lagna
    ) {
      last.end = p.end;
    } else {
      merged.push({ ...p });
    }
  }

  const minMs = COMMON.minWindowMinutes * 60_000;
  const windows = merged
    .filter((p) => p.end - p.start >= minMs)
    .map((p) => toWindow(rule, day, people, p));
  return { windows, blackouts: dayBlackouts };
}

const LAGNA_NATURE: Record<number, LocalizedString> = {
  0: { en: "movable", hi: "चर" },
  1: { en: "fixed", hi: "स्थिर" },
  2: { en: "dual", hi: "द्विस्वभाव" },
};

function toWindow(rule: MuhurtaEventRule, day: DayContext, people: Person[], p: Piece): MuhurtaWindowView {
  const s = p.state;
  const reasons: LocalizedString[] = [];
  const cautions: LocalizedString[] = [];
  let score = 50;

  const nak = loc(NAKSHATRAS[s.nakshatra - 1]!);
  const rashi = RASHIS[s.lagna - 1]!;
  const lagna: LocalizedString = { en: rashi.english ? `${rashi.iast} (${rashi.english})` : rashi.iast, hi: rashi.devanagari };
  if (rule.bestNakshatras?.includes(s.nakshatra)) {
    score += 15;
    reasons.push({ en: `${nak.en} is one of the best nakshatras for this`, hi: `${nak.hi} इस कार्य के लिए श्रेष्ठ नक्षत्र है` });
  } else {
    reasons.push({ en: `${nak.en} nakshatra is favourable for this`, hi: `${nak.hi} नक्षत्र इस कार्य के लिए शुभ है` });
  }

  const nature = LAGNA_NATURE[(s.lagna - 1) % 3]!;
  if (rule.bestLagnas?.includes(s.lagna)) {
    score += 10;
    reasons.push({ en: `${lagna.en} lagna (${nature.en} sign) is ideal`, hi: `${lagna.hi} लग्न (${nature.hi} राशि) उत्तम है` });
  }

  // With two people the bonus is averaged so a couple can still reach BEST.
  let personBonus = 0;
  for (const birth of people) {
    const pre = ROLE_PREFIX[birth.role];
    const ti = taraOf(birth.nakshatra, s.nakshatra);
    const tr = TARAS[ti - 1]!;
    personBonus += ti >= 6 ? 10 : 5;
    reasons.push({ en: `${pre.en}Tara bala: ${tr.name.en}`, hi: `${pre.hi}तारा बल: ${tr.name.hi}` });
    const ch = chandraHouseOf(birth.rashi, s.moonSign);
    if (CHANDRA_GOOD.includes(ch)) personBonus += 5;
    reasons.push({
      en: `${pre.en}Chandra bala: Moon in house ${ch} from ${birth.role === "self" ? "your" : "their"} Moon sign`,
      hi: `${pre.hi}चंद्र बल: ${birth.role === "self" ? "आपकी " : ""}राशि से ${ch}वें भाव में चंद्रमा`,
    });
  }
  score += Math.round(personBonus / people.length);

  if (rule.people === "couple") {
    const bride = people.find((x) => x.role === "bride")!;
    const groom = people.find((x) => x.role === "groom")!;
    const guru = chandraHouseOf(bride.rashi, day.jupiterSign);
    if (GURU_BALA.weak.includes(guru)) {
      score -= 15;
      cautions.push({
        en: `Guru bala is weak for the bride (Jupiter in house ${guru}); a Guru puja is usually done`,
        hi: `वधू के लिए गुरु बल कमज़ोर (गुरु ${guru}वें भाव में); प्रायः गुरु पूजा की जाती है`,
      });
    } else if (GURU_BALA.good.includes(guru)) {
      score += 5;
      reasons.push({ en: `Guru bala strong for the bride (Jupiter in house ${guru})`, hi: `वधू के लिए गुरु बल शुभ (गुरु ${guru}वें भाव में)` });
    }
    const surya = chandraHouseOf(groom.rashi, s.sunSign);
    if (SURYA_BALA.weak.includes(surya)) {
      score -= 15;
      cautions.push({
        en: `Surya bala is weak for the groom (Sun in house ${surya}); a Surya puja is usually done`,
        hi: `वर के लिए सूर्य बल कमज़ोर (सूर्य ${surya}वें भाव में); प्रायः सूर्य पूजा की जाती है`,
      });
    } else if (SURYA_BALA.good.includes(surya)) {
      score += 5;
      reasons.push({ en: `Surya bala strong for the groom (Sun in house ${surya})`, hi: `वर के लिए सूर्य बल शुभ (सूर्य ${surya}वें भाव में)` });
    }
  }

  const first = people[0]!;
  const tara = TARAS[taraOf(first.nakshatra, s.nakshatra) - 1]!;
  const chandraHouse = chandraHouseOf(first.rashi, s.moonSign);

  if (rule.bestMasas?.includes(day.masa)) {
    score += 5;
    reasons.push({ en: `${day.masa} is a preferred month`, hi: `${day.masaHi} श्रेष्ठ मास है` });
  }

  // Abhijit is not counted on Wednesday.
  if (day.abhijit && day.vara !== 4 && p.start < day.abhijit.end.getTime() && p.end > day.abhijit.start.getTime()) {
    score += 10;
    reasons.push({ en: "Includes Abhijit Muhurta", hi: "अभिजीत मुहूर्त सम्मिलित" });
  }

  if (s.nakshatra === 8 && (day.vara === 5 || day.vara === 1)) {
    score += 15;
    reasons.push(
      day.vara === 5
        ? { en: "Guru Pushya Yoga", hi: "गुरु पुष्य योग" }
        : { en: "Ravi Pushya Yoga", hi: "रवि पुष्य योग" },
    );
  }

  score = Math.max(0, Math.min(score, 100));
  return {
    start: new Date(p.start),
    end: new Date(p.end),
    date: day.date,
    grade: score >= 80 && cautions.length === 0 ? "BEST" : "GOOD",
    score,
    vara: loc(VARAS[day.vara - 1]!),
    tithi: tithiName(s.tithi),
    paksha: pakshaName(s.tithi),
    nakshatra: nak,
    yoga: loc(YOGAS[s.yoga - 1]!),
    lagna,
    tara: tara.name,
    chandraHouse,
    reasons,
    cautions,
  };
}

function todayIn(timezone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

export function searchMuhurta(args: MuhurtaSearchArgs): MuhurtaSearchView {
  const rule = MUHURTA_EVENTS.find((e) => e.key === args.eventKey);
  if (!rule) throw badInput("Unknown muhurta event");
  checkCoords(args.latitude, args.longitude, "Event place");
  if (!validTimezone(args.timezone)) throw badInput("timezone is not a valid timezone");

  const days = args.days ?? DEFAULT_RANGE_DAYS;
  if (!Number.isInteger(days) || days < 1 || days > MAX_RANGE_DAYS) throw badInput(`days must be 1–${MAX_RANGE_DAYS}`);
  const from = args.from ?? todayIn(args.timezone);
  if (!ISO_DATE.test(from) || Number.isNaN(new Date(`${from}T12:00:00Z`).getTime())) throw badInput("from must be yyyy-mm-dd");
  const year = Number(from.slice(0, 4));
  if (year < 1950 || year > 2100) throw badInput("from must be between 1950 and 2100");

  const people = peopleOf(rule, args);
  // Child ceremonies: nothing before the traditional age.
  const earliest = rule.minAgeDays != null ? shiftDate(args.birthDate, rule.minAgeDays) : null;
  // ~1 km precision: lagna times move by seconds, and the day caches are shared by more visitors.
  const round = (v: number) => Math.round(v * 100) / 100;
  const place: Place = { latitude: round(args.latitude), longitude: round(args.longitude), timezone: args.timezone };

  const windows: MuhurtaWindowView[] = [];
  const blackoutDays = new Map<Blackout, string[]>();
  const now = Date.now();
  let day: DayContext;
  try {
    day = dayContext(from, place);
    for (let i = 0; i < days; i++) {
      const next = dayContext(shiftDate(from, i + 1), place);
      if (earliest && day.date < earliest) {
        day = next;
        continue;
      }
      const res = evaluateDay(rule, day, next, people);
      windows.push(...res.windows.filter((w) => w.end.getTime() > now));
      for (const b of res.blackouts) {
        const list = blackoutDays.get(b) ?? [];
        list.push(day.date);
        blackoutDays.set(b, list);
      }
      day = next;
    }
  } catch (err) {
    throw badInput(err instanceof Error ? err.message : "Could not compute muhurta");
  }

  return {
    event: eventView(rule),
    from,
    to: shiftDate(from, days - 1),
    timezone: args.timezone,
    birthNakshatra: loc(NAKSHATRAS[people[0]!.nakshatra - 1]!),
    birthRashi: loc(RASHIS[people[0]!.rashi - 1]!),
    partnerNakshatra: people[1] ? loc(NAKSHATRAS[people[1].nakshatra - 1]!) : null,
    partnerRashi: people[1] ? loc(RASHIS[people[1].rashi - 1]!) : null,
    earliestDate: earliest && earliest > from ? earliest : null,
    windows,
    blackouts: groupRanges(blackoutDays),
  };
}

/** Consecutive days → `{ from, to }` ranges, in date order. */
function groupRanges(byBlackout: Map<Blackout, string[]>): MuhurtaBlackoutView[] {
  const out: MuhurtaBlackoutView[] = [];
  for (const [b, dates] of byBlackout) {
    let start = dates[0]!;
    let prev = start;
    for (const d of dates.slice(1)) {
      if (d !== shiftDate(prev, 1)) {
        out.push({ name: BLACKOUT_NAMES[b], from: start, to: prev });
        start = d;
      }
      prev = d;
    }
    out.push({ name: BLACKOUT_NAMES[b], from: start, to: prev });
  }
  return out.sort((a, b) => a.from.localeCompare(b.from));
}
