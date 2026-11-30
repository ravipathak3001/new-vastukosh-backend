import {
  ayanamsa,
  computePanchanga,
  dateToJD,
  jdToJDE,
  moonLongitude,
  sunLongitude,
  type Panchanga,
} from "vedic-panchanga";
import { ascendantTropicalLongitude, computeGrahas } from "vedic-kundali";
import { isCombust } from "../kundali/graha-reference.js";
import { YOGA_BAD_START } from "./muhurta.rules.js";

/**
 * The astronomy behind muhurta search: what every anga and the lagna are at
 * any instant, and a day cut into segments wherever one of them changes.
 *
 * The anga formulas are the same ones `vedic-panchanga` uses (same longitude
 * functions, Lahiri ayanamsa), so segment boundaries line up with the
 * panchang page to within the bisection tolerance below.
 */

const NAK_STEP = 360 / 27;
const norm360 = (x: number) => ((x % 360) + 360) % 360;
const idx = (angle: number, step: number, count: number) => Math.min(Math.floor(norm360(angle) / step), count - 1) + 1;

export type AngaState = {
  /** 1–30 */
  tithi: number;
  /** Half-tithi 1–60 — decides the karana. */
  karanaHalf: number;
  /** 1–27 */
  nakshatra: number;
  /** 1–27 */
  yoga: number;
  /** Inside the inauspicious opening part of a malefic yoga (see YOGA_BAD_START). */
  yogaBadStart: boolean;
  /** Rising sign 1–12. */
  lagna: number;
  /** Sidereal sign 1–12. */
  sunSign: number;
  /** Sidereal sign 1–12. */
  moonSign: number;
};

export function stateAt(instant: Date, latitude: number, longitude: number): AngaState {
  const jd = dateToJD(instant);
  const jde = jdToJDE(jd);
  const ay = ayanamsa(jd, "lahiri");
  const sun = sunLongitude(jde);
  const moon = moonLongitude(jde);
  const elongation = norm360(moon - sun);
  const moonSid = norm360(moon - ay);
  // vedic-kundali@0.1.0 returns the Descendant here; +180° gives the Ascendant.
  // Same correction as kundali.service.ts — see the note there before changing it.
  const ascSid = norm360(ascendantTropicalLongitude(jd, latitude, longitude) + 180 - ay);
  const yogaAngle = norm360(sun + moon - 2 * ay);
  const yoga = idx(yogaAngle, NAK_STEP, 27);
  const yogaFraction = (yogaAngle % NAK_STEP) / NAK_STEP;
  return {
    tithi: idx(elongation, 12, 30),
    karanaHalf: idx(elongation, 6, 60),
    nakshatra: idx(moonSid, NAK_STEP, 27),
    yoga,
    yogaBadStart: yogaFraction < (YOGA_BAD_START[yoga] ?? 0),
    lagna: idx(ascSid, 30, 12),
    sunSign: idx(sun - ay, 30, 12),
    moonSign: idx(moonSid, 30, 12),
  };
}

/** Vishti (Bhadra) — the 7th of the repeating karanas, same mapping as vedic-panchanga. */
export function isVishti(karanaHalf: number): boolean {
  if (karanaHalf === 1 || karanaHalf >= 58) return false;
  return (karanaHalf - 2) % 7 === 6;
}

const sameState = (a: AngaState, b: AngaState) =>
  a.tithi === b.tithi &&
  a.karanaHalf === b.karanaHalf &&
  a.nakshatra === b.nakshatra &&
  a.yoga === b.yoga &&
  a.yogaBadStart === b.yogaBadStart &&
  a.lagna === b.lagna &&
  a.sunSign === b.sunSign &&
  a.moonSign === b.moonSign;

export type Segment = { start: Date; end: Date; state: AngaState };

/** Lagnas last 45 min or more below 60° latitude, so a 10-minute scan can't skip one. */
const STEP_MS = 10 * 60_000;
const TOLERANCE_MS = 15_000;

/** `[from, to)` cut wherever any anga, the lagna, or the Sun/Moon sign changes. */
export function segmentSpan(from: Date, to: Date, latitude: number, longitude: number): Segment[] {
  const out: Segment[] = [];
  let segStart = from.getTime();
  let state = stateAt(from, latitude, longitude);
  let t = segStart;
  const end = to.getTime();

  while (t < end) {
    const next = Math.min(t + STEP_MS, end);
    const nextState = stateAt(new Date(next), latitude, longitude);
    if (sameState(state, nextState)) {
      t = next;
      continue;
    }
    let lo = t;
    let hi = next;
    while (hi - lo > TOLERANCE_MS) {
      const mid = Math.floor((lo + hi) / 2);
      if (sameState(state, stateAt(new Date(mid), latitude, longitude))) lo = mid;
      else hi = mid;
    }
    out.push({ start: new Date(segStart), end: new Date(hi), state });
    segStart = hi;
    state = stateAt(new Date(hi), latitude, longitude);
    t = hi;
  }
  out.push({ start: new Date(segStart), end: to, state });
  return out;
}

export type DayContext = {
  date: string;
  sunrise: Date;
  sunset: Date;
  nextSunrise: Date;
  /** 1 Sunday … 7 Saturday */
  vara: number;
  /** Amanta month at sunrise (IAST, e.g. "Kartika"). */
  masa: string;
  masaHi: string;
  /** Tithi at sunrise. */
  sunriseTithi: number;
  adhika: boolean;
  guruAsta: boolean;
  shukraAsta: boolean;
  /** Jupiter's sidereal sign at sunrise, 1–12 (Guru bala). */
  jupiterSign: number;
  /** Rahu Kaal, Yamaganda, Gulika. */
  kaalas: { start: Date; end: Date }[];
  abhijit: { start: Date; end: Date } | null;
  segments: Segment[];
};

export type Place = { latitude: number; longitude: number; timezone: string };

const DAY_MS = 86_400_000;
const MAX_ENTRIES = 4000;
const cache = new Map<string, DayContext>();
const panchangCache = new Map<string, Panchanga>();

function bounded<V>(map: Map<string, V>, key: string, value: V): V {
  map.set(key, value);
  while (map.size > MAX_ENTRIES) map.delete(map.keys().next().value as string);
  return value;
}

function sunrisePanchang(date: string, place: Place): Panchanga {
  const key = `${date}|${place.latitude}|${place.longitude}|${place.timezone}`;
  const hit = panchangCache.get(key);
  if (hit) return hit;
  const p = computePanchanga({
    date: new Date(`${date}T12:00:00Z`),
    latitude: place.latitude,
    longitude: place.longitude,
    timezone: place.timezone,
    monthSystem: "amanta",
  });
  return bounded(panchangCache, key, p);
}

export function shiftDate(iso: string, days: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Adhika (leap) month: the same amanta masa is still running half a month
 * into the next one. Same test as the festival rules in observances.ts.
 */
function isAdhika(date: string, p: Panchanga, place: Place): boolean {
  const later = sunrisePanchang(shiftDate(date, 45 - p.tithi.index), place);
  return later.masaAmanta.iast === p.masaAmanta.iast;
}

/** Everything about one vara (sunrise to next sunrise) that muhurta rules read. Deterministic → cached. */
export function dayContext(date: string, place: Place): DayContext {
  const key = `${date}|${place.latitude}|${place.longitude}|${place.timezone}`;
  const hit = cache.get(key);
  if (hit) return hit;

  const p = sunrisePanchang(date, place);
  const jd = dateToJD(p.sunrise);
  const grahas = computeGrahas(jd, "lahiri");
  const sunLon = grahas.Sun.longitude;
  const abhijit = p.auspiciousPeriods.find((k) => k.name.iast.startsWith("Abhijit"));

  const ctx: DayContext = {
    date,
    sunrise: p.sunrise,
    sunset: p.sunset,
    nextSunrise: p.nextSunrise,
    vara: p.vara.index,
    masa: p.masaAmanta.iast,
    masaHi: p.masaAmanta.devanagari,
    sunriseTithi: p.tithi.index,
    adhika: isAdhika(date, p, place),
    guruAsta: isCombust(grahas.Jupiter.longitude, sunLon, "Jupiter"),
    shukraAsta: isCombust(grahas.Venus.longitude, sunLon, "Venus"),
    jupiterSign: grahas.Jupiter.rashi,
    kaalas: p.inauspiciousPeriods.map((k) => ({ start: k.start, end: k.end })),
    abhijit: abhijit ? { start: abhijit.start, end: abhijit.end } : null,
    segments: segmentSpan(p.sunrise, p.nextSunrise, place.latitude, place.longitude),
  };
  return bounded(cache, key, ctx);
}

export { DAY_MS };
