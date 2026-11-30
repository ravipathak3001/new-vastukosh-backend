import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { signAccessToken } from "../src/shared/auth/jwt.js";
import { computePanchanga } from "vedic-panchanga";
import { makeExecutor, resetDb, startTestDb, stopTestDb } from "./helpers.js";
import { dayContext, isVishti, stateAt } from "../src/modules/muhurta/muhurta.astro.js";
import { CHANDRA_GOOD, CHANDRA_GOOD_IN_SHUKLA, COMMON, MUHURTA_EVENTS, TARAS } from "../src/modules/muhurta/muhurta.rules.js";
import { chandraHouseOf, searchMuhurta, taraOf } from "../src/modules/muhurta/muhurta.service.js";

/**
 * The muhurta engine re-derives the angas itself (to cut a day into segments
 * quickly), so these tests pin it to vedic-panchanga, and check every window
 * it returns really passes the rules in muhurta.rules.ts.
 */
const gql = makeExecutor();
const token = (permissions: string[]) =>
  `Bearer ${signAccessToken({ sub: "000000000000000000000001", roles: ["admin"], permissions })}`;

beforeAll(async () => {
  await startTestDb();
  await resetDb();
});
afterAll(stopTestDb);

const DELHI = { latitude: 28.61, longitude: 77.21, timezone: "Asia/Kolkata" };
const BIRTH = {
  birthDate: "1990-05-15",
  birthTime: "10:30",
  birthLatitude: 26.85,
  birthLongitude: 80.95,
  birthTimezone: "Asia/Kolkata",
};
// Ignored except by Vivah, where BIRTH is the bride and this the groom.
const PARTNER = {
  partnerBirthDate: "1987-09-21",
  partnerBirthTime: "19:30",
  partnerBirthLatitude: 28.61,
  partnerBirthLongitude: 77.21,
  partnerBirthTimezone: "Asia/Kolkata",
};
// Far enough ahead that "past windows are dropped" never empties a result.
const FROM = "2030-11-01";

describe("muhurta astronomy", () => {
  it("puts the lagna at sunrise in the Sun's sign (guards the vedic-kundali 180° ascendant fix)", () => {
    for (const date of ["2030-01-10", "2030-04-20", "2030-07-15", "2030-10-05"]) {
      for (const place of [DELHI, { latitude: 13.08, longitude: 80.27, timezone: "Asia/Kolkata" }]) {
        const day = dayContext(date, place);
        // A minute after sunrise: the Sun has just risen, so it sits in the rising sign.
        const s = stateAt(new Date(day.sunrise.getTime() + 60_000), place.latitude, place.longitude);
        expect(s.lagna).toBe(s.sunSign);
      }
    }
  });

  it("cuts the day where vedic-panchanga says the tithi and nakshatra end", () => {
    for (const date of ["2030-03-02", "2030-08-19", "2030-12-24"]) {
      const day = dayContext(date, DELHI);
      const lib = computePanchanga({ date: new Date(`${date}T12:00:00Z`), ...DELHI });
      for (const end of [lib.tithi.end, lib.nakshatra.end]) {
        if (end >= day.nextSunrise) continue;
        const nearest = Math.min(...day.segments.map((s) => Math.abs(s.end.getTime() - end.getTime())));
        expect(nearest).toBeLessThan(60_000);
      }
      expect(day.segments[0]!.state.tithi).toBe(lib.tithi.index);
      expect(day.segments[0]!.state.nakshatra).toBe(lib.nakshatra.index);
      expect(isVishti(day.segments[0]!.state.karanaHalf)).toBe(lib.karana.name.iast === "Vishti");
    }
  });

  it("counts tara and chandra bala inclusively", () => {
    expect(taraOf(1, 1)).toBe(1); // Janma
    expect(taraOf(1, 2)).toBe(2); // Sampat
    expect(taraOf(1, 10)).toBe(1); // 10th is Janma again
    expect(taraOf(27, 8)).toBe(9); // wraps: Revati → Pushya is 9th
    expect(chandraHouseOf(1, 8)).toBe(8);
    expect(chandraHouseOf(12, 7)).toBe(8);
  });
});

describe("muhurtaSearch", () => {
  it("only returns windows that pass every rule", () => {
    for (const rule of MUHURTA_EVENTS) {
      const res = searchMuhurta({ eventKey: rule.key, from: FROM, days: 60, ...DELHI, ...BIRTH, ...PARTNER });
      const moonAt = (date: string, time: string, lat: number, lng: number) =>
        stateAt(computePanchanga({ date: new Date(`${date}T12:00:00Z`), time, latitude: lat, longitude: lng }).reference.instant, lat, lng);
      const births = [moonAt(BIRTH.birthDate, BIRTH.birthTime, 26.85, 80.95)];
      if (rule.people === "couple") births.push(moonAt(PARTNER.partnerBirthDate, PARTNER.partnerBirthTime, 28.61, 77.21));
      for (const w of res.windows) {
        expect(w.end.getTime() - w.start.getTime()).toBeGreaterThanOrEqual(COMMON.minWindowMinutes * 60_000);
        const day = dayContext(w.date, DELHI);
        expect(rule.varas).toContain(day.vara);
        expect(w.start >= day.sunrise && w.end <= day.nextSunrise).toBe(true);
        if (rule.daytimeOnly) expect(w.end <= day.sunset).toBe(true);
        for (const k of day.kaalas) expect(w.end <= k.start || w.start >= k.end).toBe(true);

        for (const at of [w.start.getTime() + 30_000, (w.start.getTime() + w.end.getTime()) / 2, w.end.getTime() - 30_000]) {
          const s = stateAt(new Date(at), DELHI.latitude, DELHI.longitude);
          expect(rule.nakshatras).toContain(s.nakshatra);
          expect(rule.tithis).toContain(s.tithi);
          expect(COMMON.avoidTithis).not.toContain(s.tithi);
          expect(rule.lagnas).toContain(s.lagna);
          expect(COMMON.avoidYogas).not.toContain(s.yoga);
          expect(s.yogaBadStart).toBe(false);
          expect(isVishti(s.karanaHalf)).toBe(false);
          for (const birth of births) {
            expect(TARAS[taraOf(birth.nakshatra, s.nakshatra) - 1]!.good).toBe(true);
            const ch = chandraHouseOf(birth.moonSign, s.moonSign);
            expect(CHANDRA_GOOD.includes(ch) || (s.tithi <= 15 && CHANDRA_GOOD_IN_SHUKLA.includes(ch))).toBe(true);
            expect(chandraHouseOf(birth.moonSign, s.lagna)).not.toBe(8);
          }
          if (rule.blackouts.includes("dakshinayana")) expect(s.sunSign < 4 || s.sunSign > 9).toBe(true);
          if (rule.blackouts.includes("kharmas")) expect([9, 12]).not.toContain(s.sunSign);
          if (rule.blackouts.includes("panchaka")) expect([11, 12]).not.toContain(s.moonSign);
        }
      }
    }
  });

  it("needs the groom for Vivah and never grades a window with cautions BEST", async () => {
    expect(() => searchMuhurta({ eventKey: "vivah", from: FROM, days: 10, ...DELHI, ...BIRTH })).toThrow(/groom/);
    let windows: ReturnType<typeof searchMuhurta>["windows"] = [];
    for (const from of ["2030-11-01", "2031-02-01", "2031-05-01"]) {
      const res = searchMuhurta({ eventKey: "vivah", from, days: 90, ...DELHI, ...BIRTH, ...PARTNER });
      expect(res.partnerRashi).not.toBeNull();
      windows = windows.concat(res.windows);
    }
    expect(windows.length).toBeGreaterThan(0);
    for (const w of windows) if (w.cautions.length) expect(w.grade).toBe("GOOD");
    expect(windows.some((w) => w.reasons.some((r) => r.en.startsWith("Groom's Tara bala")))).toBe(true);
  });

  it("keeps child ceremonies after the traditional age", () => {
    const baby = { ...BIRTH, birthDate: "2030-10-01" };
    const res = searchMuhurta({ eventKey: "annaprashan", from: "2030-11-01", days: 92, ...DELHI, ...baby });
    expect(res.earliestDate).toBe("2031-02-28");
    for (const w of res.windows) expect(w.date >= "2031-02-28").toBe(true);
    const naam = searchMuhurta({ eventKey: "naamkaran", from: "2030-10-01", days: 30, ...DELHI, ...baby });
    for (const w of naam.windows) expect(w.date >= "2030-10-11").toBe(true);
  });

  it("finds vehicle windows and reports Kharmas as a blackout for Griha Pravesh", () => {
    const vehicle = searchMuhurta({ eventKey: "vehicle", from: FROM, days: 92, ...DELHI, ...BIRTH });
    expect(vehicle.windows.length).toBeGreaterThan(5);
    const gp = searchMuhurta({ eventKey: "griha-pravesh", from: FROM, days: 92, ...DELHI, ...BIRTH });
    expect(gp.blackouts.some((b) => b.name.en === "Kharmas")).toBe(true);
    // Windows are in time order.
    const starts = vehicle.windows.map((w) => w.start.getTime());
    expect([...starts].sort((a, b) => a - b)).toEqual(starts);
  });

  it("serves the events list and a search over GraphQL", async () => {
    const events = await gql(`{ muhurtaEvents { key name { en hi } about { en } daytimeOnly people minAgeDays } }`);
    expect(events.errors).toBeUndefined();
    const byKey = Object.fromEntries(events.data.muhurtaEvents.map((e: { key: string }) => [e.key, e]));
    expect(byKey["griha-pravesh"].people).toBe("SELF");
    expect(byKey.vivah.people).toBe("COUPLE");
    expect(byKey.mundan.people).toBe("CHILD");

    const res = await gql(
      `query ($input: MuhurtaSearchInput!) {
        muhurtaSearch(input: $input) {
          event { key } from to birthNakshatra { en } birthRashi { en hi }
          windows { start end date grade score vara { en } tithi { en hi } nakshatra { en } lagna { en } tara { en } chandraHouse reasons { en hi } }
          blackouts { name { en } from to }
        }
      }`,
      { input: { event: "gold-jewellery", from: FROM, days: 31, ...DELHI, ...BIRTH } },
    );
    expect(res.errors).toBeUndefined();
    expect(res.data.muhurtaSearch.from).toBe(FROM);
    expect(res.data.muhurtaSearch.to).toBe("2030-12-01");
    expect(res.data.muhurtaSearch.birthNakshatra.en).toBeTruthy();
  });

  it("rejects an unknown event and an over-long range", async () => {
    const input = { event: "nope", from: FROM, days: 10, ...DELHI, ...BIRTH };
    const bad = await gql(`query ($input: MuhurtaSearchInput!) { muhurtaSearch(input: $input) { from } }`, { input });
    expect(bad.errors?.[0]?.message).toMatch(/Unknown muhurta event/);
    const long = await gql(`query ($input: MuhurtaSearchInput!) { muhurtaSearch(input: $input) { from } }`, {
      input: { ...input, event: "vehicle", days: 400 },
    });
    expect(long.errors?.[0]?.message).toMatch(/days must be/);
  });
});

describe("admin on/off switch", () => {
  const SEARCH = `query ($input: MuhurtaSearchInput!) { muhurtaSearch(input: $input) { from } }`;
  const SET = `mutation ($key: String!, $enabled: Boolean!) { setMuhurtaEventEnabled(key: $key, enabled: $enabled) { key enabled } }`;
  const keys = async () =>
    (await gql(`{ muhurtaEvents { key } }`)).data.muhurtaEvents.map((e: { key: string }) => e.key);

  it("hides a switched-off occasion from visitors and refuses to search it", async () => {
    const manager = { authorization: token(["muhurta.manage", "muhurta.view"]) };
    let res = await gql(SET, { key: "property-sale", enabled: false }, manager);
    expect(res.data.setMuhurtaEventEnabled).toEqual({ key: "property-sale", enabled: false });
    expect(await keys()).not.toContain("property-sale");

    res = await gql(SEARCH, { input: { event: "property-sale", from: FROM, days: 5, ...DELHI, ...BIRTH } });
    expect(res.errors?.[0]?.message).toMatch(/not available/);

    const admin = await gql(`{ adminMuhurtaEvents { key enabled } }`, {}, manager);
    expect(admin.data.adminMuhurtaEvents).toContainEqual({ key: "property-sale", enabled: false });
    expect(admin.data.adminMuhurtaEvents).toContainEqual({ key: "vehicle", enabled: true });

    await gql(SET, { key: "property-sale", enabled: true }, manager);
    expect(await keys()).toContain("property-sale");
  });

  it("needs the muhurta permissions and a known occasion", async () => {
    const viewer = { authorization: token(["muhurta.view"]) };
    let res = await gql(SET, { key: "vehicle", enabled: false }, viewer);
    expect(res.errors?.[0]?.extensions?.code).toBe("FORBIDDEN");
    res = await gql(`{ adminMuhurtaEvents { key } }`);
    expect(res.errors).toBeDefined();
    res = await gql(SET, { key: "nope", enabled: false }, { authorization: token(["muhurta.manage"]) });
    expect(res.errors?.[0]?.extensions?.code).toBe("NOT_FOUND");
  });
});
