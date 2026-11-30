import { computeGrahas } from "vedic-kundali";
import { dateToJD, NAKSHATRAS, RASHIS } from "vedic-panchanga";
import type { LocalizedString } from "../../shared/localized.js";
import { stateAt } from "../muhurta/muhurta.astro.js";
import { birthInstant, type BirthInput } from "../muhurta/muhurta.service.js";
import { ashtakoota, MANGLIK_HOUSES, type AshtakootaResult, type MilanPerson } from "./guna-milan.js";

/**
 * Guna Milan for a couple from their birth details: the 36-point Ashtakoota
 * score, its doshas, and Manglik dosha for each partner.
 */

const countFrom = (from: number, to: number, n: number) => ((to - from + n) % n) + 1;
const rashiName = (r: number): LocalizedString => {
  const n = RASHIS[r - 1]!;
  return { en: n.english ? `${n.iast} (${n.english})` : n.iast, hi: n.devanagari };
};

export type ManglikLevel = "NONE" | "PARTIAL" | "FULL";

export type MilanPersonView = {
  nakshatra: LocalizedString;
  pada: number;
  rashi: LocalizedString;
  lagna: LocalizedString;
  manglik: {
    level: ManglikLevel;
    /** Mars's house from the lagna and from the Moon, 1–12. */
    houseFromLagna: number;
    houseFromMoon: number;
    /** Mars in its own sign (Mesha, Vrishchika) or exalted (Makara) softens the dosha. */
    mitigated: boolean;
  };
};

export type MilanView = AshtakootaResult & {
  maxTotal: number;
  bride: MilanPersonView;
  groom: MilanPersonView;
  /** False when only one partner is Manglik (and it isn't mitigated). */
  manglikCompatible: boolean;
  manglikNote: LocalizedString;
};

function chartOf(b: BirthInput, prefix: string): { person: MilanPerson; view: MilanPersonView } {
  const instant = birthInstant(b, prefix);
  const g = computeGrahas(dateToJD(instant), "lahiri");
  const lagna = stateAt(instant, b.latitude, b.longitude).lagna;
  const moon = g.Moon;
  const houseFromLagna = countFrom(lagna, g.Mars.rashi, 12);
  const houseFromMoon = countFrom(moon.rashi, g.Mars.rashi, 12);
  const fromLagna = MANGLIK_HOUSES.includes(houseFromLagna);
  const fromMoon = MANGLIK_HOUSES.includes(houseFromMoon);
  return {
    person: { nakshatra: moon.nakshatra.index, pada: moon.nakshatra.pada, rashi: moon.rashi, moonDegree: moon.degreeInRashi },
    view: {
      nakshatra: { en: NAKSHATRAS[moon.nakshatra.index - 1]!.iast, hi: NAKSHATRAS[moon.nakshatra.index - 1]!.devanagari },
      pada: moon.nakshatra.pada,
      rashi: rashiName(moon.rashi),
      lagna: rashiName(lagna),
      manglik: {
        level: fromLagna ? "FULL" : fromMoon ? "PARTIAL" : "NONE",
        houseFromLagna,
        houseFromMoon,
        mitigated: [1, 8, 10].includes(g.Mars.rashi),
      },
    },
  };
}

export function gunaMilan(bride: BirthInput, groom: BirthInput): MilanView {
  const b = chartOf(bride, "bride ");
  const g = chartOf(groom, "groom ");
  const result = ashtakoota(b.person, g.person);

  const bm = b.view.manglik;
  const gm = g.view.manglik;
  // A full, unmitigated Manglik needs a Manglik partner; partial or mitigated doshas are treated as mild.
  const strong = (m: MilanPersonView["manglik"]) => m.level === "FULL" && !m.mitigated;
  const any = (m: MilanPersonView["manglik"]) => m.level !== "NONE";
  const manglikCompatible = !((strong(bm) && !any(gm)) || (strong(gm) && !any(bm)));
  const manglikNote: LocalizedString =
    !any(bm) && !any(gm)
      ? { en: "Neither partner is Manglik.", hi: "दोनों में से कोई मांगलिक नहीं है।" }
      : any(bm) && any(gm)
        ? { en: "Both partners are Manglik, so the dosha balances out.", hi: "दोनों मांगलिक हैं, इसलिए दोष संतुलित हो जाता है।" }
        : manglikCompatible
          ? { en: "One partner has a mild Manglik dosha (from the Moon only, or Mars in its own or exalted sign).", hi: "एक साथी में हल्का मांगलिक दोष है (केवल चंद्र से, या मंगल स्वराशि/उच्च में)।" }
          : { en: "Only one partner is Manglik. Traditionally this needs remedies — consult a pandit.", hi: "केवल एक साथी मांगलिक है। परंपरा से उपाय आवश्यक — पंडित जी से परामर्श करें।" };

  return { ...result, maxTotal: 36, bride: b.view, groom: g.view, manglikCompatible, manglikNote };
}
