import { describe, expect, it } from "vitest";
import { makeExecutor } from "./helpers.js";
import { ashtakoota, YONI_POINTS, type MilanPerson } from "../src/modules/milan/guna-milan.js";

/** Pins the Ashtakoota tables and dosha exceptions, and the GraphQL mapping. */
const gql = makeExecutor();

const person = (nakshatra: number, rashi: number, pada = 1, moonDegree = 10): MilanPerson => ({ nakshatra, rashi, pada, moonDegree });
const koota = (r: ReturnType<typeof ashtakoota>, key: string) => r.kootas.find((k) => k.key === key)!;

describe("ashtakoota", () => {
  it("keeps the yoni table symmetric, with the seven sworn-enemy pairs at 0", () => {
    for (let i = 0; i < 14; i++) for (let j = 0; j < 14; j++) expect(YONI_POINTS[i]![j]).toBe(YONI_POINTS[j]![i]);
    // Horse–Buffalo, Elephant–Lion, Goat–Monkey, Serpent–Mongoose, Dog–Deer, Cat–Rat, Cow–Tiger
    for (const [a, b] of [[0, 8], [1, 13], [2, 11], [3, 12], [4, 10], [5, 6], [7, 9]]) expect(YONI_POINTS[a!]![b!]).toBe(0);
    for (let i = 0; i < 14; i++) expect(YONI_POINTS[i]![i]).toBe(4);
  });

  it("scores the same star, sign and pada with an uncancelled Nadi dosha", () => {
    const r = ashtakoota(person(4, 2), person(4, 2)); // Rohini, Vrishabha, both
    expect(koota(r, "nadi").score).toBe(0);
    expect(koota(r, "yoni").score).toBe(4);
    expect(koota(r, "gana").score).toBe(6);
    expect(koota(r, "bhakoot").score).toBe(7);
    expect(koota(r, "grahaMaitri").score).toBe(5);
    const nadi = r.doshas.find((d) => d.key === "nadi")!;
    expect(nadi.present).toBe(true);
    expect(nadi.cancelled).toBe(false);
  });

  it("cancels Nadi dosha when the padas differ, or the signs differ on the same star", () => {
    expect(ashtakoota(person(4, 2, 1), person(4, 2, 3)).doshas[0]!.cancelled).toBe(true);
    // Krittika spans Mesha and Vrishabha.
    expect(ashtakoota(person(3, 1, 1), person(3, 2, 2)).doshas[0]!.cancelled).toBe(true);
  });

  it("applies Varna by the groom's rank and Bhakoot by sign distance", () => {
    // Bride Karka (Brahmin), groom Mithuna (Shudra): 0. Reversed: 1.
    expect(koota(ashtakoota(person(8, 4), person(7, 3)), "varna").score).toBe(0);
    expect(koota(ashtakoota(person(7, 3), person(8, 4)), "varna").score).toBe(1);
    // 6/8: Mesha and Kanya.
    const r = ashtakoota(person(1, 1), person(13, 6));
    expect(koota(r, "bhakoot").score).toBe(0);
    // Mars (Mesha) and Mercury (Kanya) are not mutual friends — not cancelled.
    expect(r.doshas.find((d) => d.key === "bhakoot")!.cancelled).toBe(false);
    // 3/11 is fine.
    expect(koota(ashtakoota(person(1, 1), person(7, 3)), "bhakoot").score).toBe(7);
  });

  it("never exceeds each koota's maximum and gives a matching verdict", () => {
    for (let a = 1; a <= 27; a += 2) {
      for (let b = 1; b <= 27; b += 3) {
        const ra = Math.floor(((a - 1) * 360) / 27 / 30) + 1;
        const rb = Math.floor(((b - 1) * 360) / 27 / 30) + 1;
        const r = ashtakoota(person(a, ra), person(b, rb));
        for (const k of r.kootas) expect(k.score).toBeLessThanOrEqual(k.max);
        expect(r.kootas.reduce((s, k) => s + k.max, 0)).toBe(36);
        const v = r.total >= 33 ? "EXCELLENT" : r.total >= 25 ? "GOOD" : r.total >= 18 ? "AVERAGE" : "NOT_RECOMMENDED";
        expect(r.verdict).toBe(v);
      }
    }
  });
});

describe("gunaMilan query", () => {
  const P = (date: string, time: string) => ({ date, time, latitude: 28.61, longitude: 77.21, timezone: "Asia/Kolkata" });
  const Q = `query ($b: MilanBirthInput!, $g: MilanBirthInput!) {
    gunaMilan(bride: $b, groom: $g) {
      total maxTotal verdict manglikCompatible manglikNote { en hi }
      kootas { key name { en hi } max score bride { en } groom { en } }
      doshas { key present cancelled note { en } }
      bride { nakshatra { en } pada rashi { en } lagna { en } manglik { level houseFromLagna houseFromMoon mitigated } }
      groom { nakshatra { en } rashi { en } manglik { level } }
    }
  }`;

  it("matches a couple end to end", async () => {
    const res = await gql(Q, { b: P("1996-04-10", "08:00"), g: P("1993-09-21", "19:30") });
    expect(res.errors).toBeUndefined();
    const m = res.data.gunaMilan;
    expect(m.maxTotal).toBe(36);
    expect(m.kootas).toHaveLength(8);
    expect(m.total).toBe(m.kootas.reduce((s: number, k: { score: number }) => s + k.score, 0));
    // Regression pin for this couple (checked by hand: Dhanu/Vrishchika 2-12 with friendly lords Jupiter & Mars).
    expect(m.bride.rashi.en).toMatch(/^Dhanu/);
    expect(m.groom.rashi.en).toMatch(/^Vrishchika/);
    expect(m.total).toBe(18.5);
    expect(m.doshas.find((d: { key: string }) => d.key === "bhakoot")).toMatchObject({ present: true, cancelled: true });
    expect(m.groom.manglik.level).toBe("FULL");
  });

  it("rejects a bad birth time", async () => {
    const res = await gql(Q, { b: P("1996-04-10", "8 am"), g: P("1993-09-21", "19:30") });
    expect(res.errors?.[0]?.message).toMatch(/birthTime/);
  });
});
