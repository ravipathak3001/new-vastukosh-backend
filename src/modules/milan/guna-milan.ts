import { NAKSHATRAS } from "vedic-panchanga";
import type { LocalizedString } from "../../shared/localized.js";
import { naturalRelation, rashiLord } from "../kundali/graha-reference.js";

/**
 * Ashtakoota Guna Milan (36 points) — the North-Indian marriage-matching
 * system. Pure tables + scoring; the file to review with the pandit.
 *
 * Indices: nakshatra 1 Ashwini … 27 Revati; rashi 1 Mesha … 12 Meena.
 * Tables follow the common North-Indian (Muhurta Chintamani / popular
 * software) convention. Vashya and Gana tables vary slightly by tradition.
 */

export type MilanPerson = {
  /** Moon nakshatra 1–27 */
  nakshatra: number;
  /** Nakshatra pada 1–4 */
  pada: number;
  /** Moon sign 1–12 */
  rashi: number;
  /** Moon's degree within its sign, 0–30 (Vashya splits Dhanu and Makara in half). */
  moonDegree: number;
};

export type KootaKey = "varna" | "vashya" | "tara" | "yoni" | "grahaMaitri" | "gana" | "bhakoot" | "nadi";

export type KootaResult = {
  key: KootaKey;
  name: LocalizedString;
  about: LocalizedString;
  max: number;
  score: number;
  bride: LocalizedString;
  groom: LocalizedString;
};

const countFrom = (from: number, to: number, n: number) => ((to - from + n) % n) + 1;

// ─── 1. Varna (1) ────────────────────────────────────────────────────────────
const VARNA_NAMES: LocalizedString[] = [
  { en: "Shudra", hi: "शूद्र" },
  { en: "Vaishya", hi: "वैश्य" },
  { en: "Kshatriya", hi: "क्षत्रिय" },
  { en: "Brahmin", hi: "ब्राह्मण" },
];
/** By rashi: 0 Shudra … 3 Brahmin. Water signs Brahmin, fire Kshatriya, earth Vaishya, air Shudra. */
const VARNA_OF_RASHI = [0, 2, 1, 0, 3, 2, 1, 0, 3, 2, 1, 0, 3];

// ─── 2. Vashya (2) ───────────────────────────────────────────────────────────
type Vashya = 0 | 1 | 2 | 3 | 4; // Chatushpada, Manava, Jalachara, Vanachara, Keeta
const VASHYA_NAMES: LocalizedString[] = [
  { en: "Chatushpada (quadruped)", hi: "चतुष्पद" },
  { en: "Manava (human)", hi: "मानव" },
  { en: "Jalachara (water)", hi: "जलचर" },
  { en: "Vanachara (wild)", hi: "वनचर" },
  { en: "Keeta (insect)", hi: "कीट" },
];
function vashyaOf(rashi: number, degree: number): Vashya {
  switch (rashi) {
    case 1:
    case 2:
      return 0;
    case 3:
    case 6:
    case 7:
    case 11:
      return 1;
    case 4:
    case 12:
      return 2;
    case 5:
      return 3;
    case 8:
      return 4;
    case 9:
      return degree < 15 ? 1 : 0; // Dhanu: human half, then horse half
    case 10:
      return degree < 15 ? 0 : 2; // Makara: goat half, then crocodile half
    default:
      throw new Error(`bad rashi ${rashi}`);
  }
}
/** [groom][bride] */
const VASHYA_POINTS: number[][] = [
  [2, 1, 1, 0.5, 1],
  [1, 2, 0.5, 0, 1],
  [1, 0.5, 2, 1, 1],
  [0.5, 0, 1, 2, 0],
  [1, 1, 1, 0, 2],
];

// ─── 3. Tara (3) ─────────────────────────────────────────────────────────────
/** Counting from one birth star to the other, remainders 3, 5 and 7 (mod 9) are inauspicious. */
const taraGood = (from: number, to: number) => ![3, 5, 7].includes(countFrom(from, to, 27) % 9);

// ─── 4. Yoni (4) ─────────────────────────────────────────────────────────────
export const YONI_NAMES: LocalizedString[] = [
  { en: "Horse", hi: "अश्व" },
  { en: "Elephant", hi: "गज" },
  { en: "Goat", hi: "मेष" },
  { en: "Serpent", hi: "सर्प" },
  { en: "Dog", hi: "श्वान" },
  { en: "Cat", hi: "मार्जार" },
  { en: "Rat", hi: "मूषक" },
  { en: "Cow", hi: "गौ" },
  { en: "Buffalo", hi: "महिष" },
  { en: "Tiger", hi: "व्याघ्र" },
  { en: "Deer", hi: "मृग" },
  { en: "Monkey", hi: "वानर" },
  { en: "Mongoose", hi: "नकुल" },
  { en: "Lion", hi: "सिंह" },
];
/** Animal (index into YONI_NAMES) for nakshatra 1–27. */
const YONI_OF_NAKSHATRA = [-1, 0, 1, 2, 3, 3, 4, 5, 2, 5, 6, 6, 7, 8, 9, 8, 9, 10, 10, 4, 11, 12, 11, 13, 0, 13, 7, 1];
/** Symmetric; 4 same, 3 friendly, 2 neutral, 1 unfriendly, 0 sworn enemies. */
export const YONI_POINTS: number[][] = [
  [4, 2, 2, 3, 2, 2, 2, 1, 0, 1, 3, 3, 2, 1],
  [2, 4, 3, 3, 2, 2, 2, 2, 3, 1, 2, 3, 2, 0],
  [2, 3, 4, 2, 1, 2, 1, 3, 3, 1, 2, 0, 3, 1],
  [3, 3, 2, 4, 2, 1, 1, 1, 1, 2, 2, 2, 0, 2],
  [2, 2, 1, 2, 4, 2, 1, 2, 2, 1, 0, 2, 1, 1],
  [2, 2, 2, 1, 2, 4, 0, 2, 2, 1, 3, 3, 2, 1],
  [2, 2, 1, 1, 1, 0, 4, 2, 2, 2, 2, 2, 1, 2],
  [1, 2, 3, 1, 2, 2, 2, 4, 3, 0, 3, 2, 2, 1],
  [0, 3, 3, 1, 2, 2, 2, 3, 4, 1, 2, 2, 2, 1],
  [1, 1, 1, 2, 1, 1, 2, 0, 1, 4, 1, 1, 2, 1],
  [3, 2, 2, 2, 0, 3, 2, 3, 2, 1, 4, 2, 2, 1],
  [3, 3, 0, 2, 2, 3, 2, 2, 2, 1, 2, 4, 3, 2],
  [2, 2, 3, 0, 1, 2, 1, 2, 2, 2, 2, 3, 4, 2],
  [1, 0, 1, 2, 1, 1, 2, 1, 1, 1, 1, 2, 2, 4],
];

// ─── 5. Graha Maitri (5) ─────────────────────────────────────────────────────
const GRAHA_HI: Record<string, string> = {
  Sun: "सूर्य", Moon: "चंद्र", Mars: "मंगल", Mercury: "बुध", Jupiter: "गुरु", Venus: "शुक्र", Saturn: "शनि",
};

// ─── 6. Gana (6) ─────────────────────────────────────────────────────────────
const GANA_NAMES: LocalizedString[] = [
  { en: "Deva", hi: "देव" },
  { en: "Manushya", hi: "मनुष्य" },
  { en: "Rakshasa", hi: "राक्षस" },
];
/** 0 Deva, 1 Manushya, 2 Rakshasa for nakshatra 1–27. */
const GANA_OF_NAKSHATRA = [-1, 0, 1, 2, 1, 0, 1, 0, 0, 2, 2, 1, 1, 0, 2, 0, 2, 0, 2, 2, 1, 1, 0, 2, 2, 1, 1, 0];
/** [groom][bride] */
const GANA_POINTS: number[][] = [
  [6, 5, 1],
  [6, 6, 0],
  [0, 0, 6],
];

// ─── 7. Bhakoot (7) ──────────────────────────────────────────────────────────
/** Moon signs 2/12, 5/9 or 6/8 apart give Bhakoot dosha. */
const BHAKOOT_BAD = [2, 12, 5, 9, 6, 8];

// ─── 8. Nadi (8) ─────────────────────────────────────────────────────────────
const NADI_NAMES: LocalizedString[] = [
  { en: "Adi (Vata)", hi: "आदि" },
  { en: "Madhya (Pitta)", hi: "मध्य" },
  { en: "Antya (Kapha)", hi: "अन्त्य" },
];
/** Nadi runs 0,1,2,2,1,0 … across the nakshatras. */
const nadiOf = (nak: number) => [0, 1, 2, 2, 1, 0][(nak - 1) % 6]!;

const RASHI_NAMES: LocalizedString[] = [
  { en: "", hi: "" },
  { en: "Mesha", hi: "मेष" }, { en: "Vrishabha", hi: "वृषभ" }, { en: "Mithuna", hi: "मिथुन" },
  { en: "Karka", hi: "कर्क" }, { en: "Simha", hi: "सिंह" }, { en: "Kanya", hi: "कन्या" },
  { en: "Tula", hi: "तुला" }, { en: "Vrishchika", hi: "वृश्चिक" }, { en: "Dhanu", hi: "धनु" },
  { en: "Makara", hi: "मकर" }, { en: "Kumbha", hi: "कुंभ" }, { en: "Meena", hi: "मीन" },
];

export type Dosha = {
  key: "nadi" | "bhakoot" | "gana";
  name: LocalizedString;
  present: boolean;
  /** Present but cancelled by a classical exception. */
  cancelled: boolean;
  note: LocalizedString;
};

export type Verdict = "EXCELLENT" | "GOOD" | "AVERAGE" | "NOT_RECOMMENDED";

export type AshtakootaResult = {
  kootas: KootaResult[];
  total: number;
  verdict: Verdict;
  doshas: Dosha[];
};

const lordName = (r: number): LocalizedString => {
  const g = rashiLord(r);
  return { en: g, hi: GRAHA_HI[g] ?? g };
};

export function ashtakoota(bride: MilanPerson, groom: MilanPerson): AshtakootaResult {
  const kootas: KootaResult[] = [];

  const vb = VARNA_OF_RASHI[bride.rashi]!;
  const vg = VARNA_OF_RASHI[groom.rashi]!;
  kootas.push({
    key: "varna",
    name: { en: "Varna", hi: "वर्ण" },
    about: { en: "Spiritual compatibility and mutual respect", hi: "आध्यात्मिक अनुकूलता और परस्पर सम्मान" },
    max: 1,
    score: vg >= vb ? 1 : 0,
    bride: VARNA_NAMES[vb]!,
    groom: VARNA_NAMES[vg]!,
  });

  const wb = vashyaOf(bride.rashi, bride.moonDegree);
  const wg = vashyaOf(groom.rashi, groom.moonDegree);
  kootas.push({
    key: "vashya",
    name: { en: "Vashya", hi: "वश्य" },
    about: { en: "Mutual attraction and influence", hi: "परस्पर आकर्षण और प्रभाव" },
    max: 2,
    score: VASHYA_POINTS[wg]![wb]!,
    bride: VASHYA_NAMES[wb]!,
    groom: VASHYA_NAMES[wg]!,
  });

  const nakName = (n: number): LocalizedString => ({ en: NAKSHATRAS[n - 1]!.iast, hi: NAKSHATRAS[n - 1]!.devanagari });
  kootas.push({
    key: "tara",
    name: { en: "Tara", hi: "तारा" },
    about: { en: "Health and fortune through each other's birth stars", hi: "जन्म नक्षत्रों से स्वास्थ्य और भाग्य" },
    max: 3,
    score: (taraGood(bride.nakshatra, groom.nakshatra) ? 1.5 : 0) + (taraGood(groom.nakshatra, bride.nakshatra) ? 1.5 : 0),
    bride: nakName(bride.nakshatra),
    groom: nakName(groom.nakshatra),
  });

  const yb = YONI_OF_NAKSHATRA[bride.nakshatra]!;
  const yg = YONI_OF_NAKSHATRA[groom.nakshatra]!;
  kootas.push({
    key: "yoni",
    name: { en: "Yoni", hi: "योनि" },
    about: { en: "Physical and temperamental compatibility", hi: "शारीरिक और स्वभावगत अनुकूलता" },
    max: 4,
    score: YONI_POINTS[yg]![yb]!,
    bride: YONI_NAMES[yb]!,
    groom: YONI_NAMES[yg]!,
  });

  const lb = rashiLord(bride.rashi);
  const lg = rashiLord(groom.rashi);
  let maitri: number;
  if (lb === lg) maitri = 5;
  else {
    const rel = [naturalRelation(lb, lg), naturalRelation(lg, lb)].sort().join("/");
    maitri = ({ "friend/friend": 5, "friend/neutral": 4, "neutral/neutral": 3, "enemy/friend": 1, "enemy/neutral": 0.5, "enemy/enemy": 0 } as Record<string, number>)[rel]!;
  }
  kootas.push({
    key: "grahaMaitri",
    name: { en: "Graha Maitri", hi: "ग्रह मैत्री" },
    about: { en: "Mental compatibility — friendship of the Moon-sign lords", hi: "मानसिक अनुकूलता — राशि स्वामियों की मित्रता" },
    max: 5,
    score: maitri,
    bride: lordName(bride.rashi),
    groom: lordName(groom.rashi),
  });

  const gb = GANA_OF_NAKSHATRA[bride.nakshatra]!;
  const gg = GANA_OF_NAKSHATRA[groom.nakshatra]!;
  const gana = GANA_POINTS[gg]![gb]!;
  kootas.push({
    key: "gana",
    name: { en: "Gana", hi: "गण" },
    about: { en: "Temperament and nature", hi: "स्वभाव और प्रकृति" },
    max: 6,
    score: gana,
    bride: GANA_NAMES[gb]!,
    groom: GANA_NAMES[gg]!,
  });

  const dist = countFrom(bride.rashi, groom.rashi, 12);
  const bhakootBad = BHAKOOT_BAD.includes(dist);
  kootas.push({
    key: "bhakoot",
    name: { en: "Bhakoot", hi: "भकूट" },
    about: { en: "Family welfare, finances and children", hi: "पारिवारिक सुख, धन और संतान" },
    max: 7,
    score: bhakootBad ? 0 : 7,
    bride: RASHI_NAMES[bride.rashi]!,
    groom: RASHI_NAMES[groom.rashi]!,
  });

  const nb = nadiOf(bride.nakshatra);
  const ng = nadiOf(groom.nakshatra);
  kootas.push({
    key: "nadi",
    name: { en: "Nadi", hi: "नाड़ी" },
    about: { en: "Health and progeny — the most weighted koota", hi: "स्वास्थ्य और संतान — सबसे महत्वपूर्ण कूट" },
    max: 8,
    score: nb === ng ? 0 : 8,
    bride: NADI_NAMES[nb]!,
    groom: NADI_NAMES[ng]!,
  });

  const total = kootas.reduce((s, k) => s + k.score, 0);
  const doshas: Dosha[] = [];

  // Nadi dosha is cancelled when the stars are the same but signs differ, the
  // signs are the same but stars differ, or star and sign match but padas differ.
  const nadiPresent = nb === ng;
  const nadiCancel =
    nadiPresent &&
    ((bride.nakshatra === groom.nakshatra && bride.rashi !== groom.rashi) ||
      (bride.rashi === groom.rashi && bride.nakshatra !== groom.nakshatra) ||
      (bride.nakshatra === groom.nakshatra && bride.rashi === groom.rashi && bride.pada !== groom.pada));
  doshas.push({
    key: "nadi",
    name: { en: "Nadi Dosha", hi: "नाड़ी दोष" },
    present: nadiPresent,
    cancelled: nadiCancel,
    note: !nadiPresent
      ? { en: "Different nadis — no dosha.", hi: "नाड़ी भिन्न — कोई दोष नहीं।" }
      : nadiCancel
        ? { en: "Same nadi, but cancelled: the stars or signs (or padas) differ as the exception requires.", hi: "समान नाड़ी, किंतु अपवाद से दोष निरस्त: नक्षत्र, राशि या चरण भिन्न हैं।" }
        : { en: "Both have the same nadi. Traditionally a serious dosha — consult a pandit about remedies.", hi: "दोनों की नाड़ी समान है। परंपरा से गंभीर दोष — उपाय हेतु पंडित जी से परामर्श करें।" },
  });

  // Bhakoot dosha is cancelled when the sign lords are the same or mutual friends.
  const bhakootCancel =
    bhakootBad && (lb === lg || (naturalRelation(lb, lg) === "friend" && naturalRelation(lg, lb) === "friend"));
  doshas.push({
    key: "bhakoot",
    name: { en: "Bhakoot Dosha", hi: "भकूट दोष" },
    present: bhakootBad,
    cancelled: bhakootCancel,
    note: !bhakootBad
      ? { en: "Moon signs are well placed — no dosha.", hi: "राशियाँ शुभ स्थिति में — कोई दोष नहीं।" }
      : bhakootCancel
        ? { en: "Moon signs are 2/12, 5/9 or 6/8 apart, but the sign lords are the same or friends, which cancels it.", hi: "राशियाँ 2/12, 5/9 या 6/8 हैं, किंतु राशि स्वामी एक या मित्र होने से दोष निरस्त है।" }
        : { en: "Moon signs are 2/12, 5/9 or 6/8 apart. Consult a pandit about remedies.", hi: "राशियाँ 2/12, 5/9 या 6/8 हैं। उपाय हेतु पंडित जी से परामर्श करें।" },
  });

  // Gana dosha: Rakshasa with Deva or Manushya. Commonly set aside when Bhakoot is clean or the lords are friends.
  const ganaPresent = gana <= 1;
  const ganaCancel = ganaPresent && (!bhakootBad || maitri >= 4);
  doshas.push({
    key: "gana",
    name: { en: "Gana Dosha", hi: "गण दोष" },
    present: ganaPresent,
    cancelled: ganaCancel,
    note: !ganaPresent
      ? { en: "Temperaments agree — no dosha.", hi: "स्वभाव अनुकूल — कोई दोष नहीं।" }
      : ganaCancel
        ? { en: "Rakshasa gana with Deva or Manushya, but set aside because Bhakoot is clean or the sign lords are friendly.", hi: "राक्षस गण का देव या मनुष्य गण से मेल, किंतु भकूट शुद्ध या राशि स्वामी मित्र होने से दोष निरस्त।" }
        : { en: "Rakshasa gana with Deva or Manushya — temperaments may clash.", hi: "राक्षस गण का देव या मनुष्य गण से मेल — स्वभाव में टकराव संभव।" },
  });

  const verdict: Verdict = total >= 33 ? "EXCELLENT" : total >= 25 ? "GOOD" : total >= 18 ? "AVERAGE" : "NOT_RECOMMENDED";
  return { kootas, total, verdict, doshas };
}

/** Mars in these houses (from the lagna or the Moon) makes a person Manglik. */
export const MANGLIK_HOUSES = [1, 2, 4, 7, 8, 12];
