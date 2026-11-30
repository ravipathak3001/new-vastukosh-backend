import type { LocalizedString } from "../../shared/localized.js";

/**
 * Muhurta rules, one entry per event. This is the file to review with the
 * pandit: every rule the engine applies is in here as plain data.
 *
 * Index conventions (all 1-based, matching `vedic-panchanga`):
 *   nakshatra 1 Ashwini … 27 Revati   (see NAKSHATRA below)
 *   tithi     1–15 Shukla Pratipada … Purnima, 16–30 Krishna Pratipada … Amavasya
 *   vara      1 Sunday … 7 Saturday
 *   yoga      1 Vishkambha … 27 Vaidhriti
 *   rashi     1 Mesha … 12 Meena (used for the lagna and the Moon sign)
 *
 * Sources: Muhurta Chintamani as it is usually applied in North-Indian
 * panchangs. Where traditions differ we took the stricter, more common view.
 */

export const NAKSHATRA = {
  ASHWINI: 1, BHARANI: 2, KRITTIKA: 3, ROHINI: 4, MRIGASHIRA: 5, ARDRA: 6, PUNARVASU: 7,
  PUSHYA: 8, ASHLESHA: 9, MAGHA: 10, PURVA_PHALGUNI: 11, UTTARA_PHALGUNI: 12, HASTA: 13,
  CHITRA: 14, SWATI: 15, VISHAKHA: 16, ANURADHA: 17, JYESHTHA: 18, MOOLA: 19,
  PURVA_ASHADHA: 20, UTTARA_ASHADHA: 21, SHRAVANA: 22, DHANISHTA: 23, SHATABHISHA: 24,
  PURVA_BHADRAPADA: 25, UTTARA_BHADRAPADA: 26, REVATI: 27,
} as const;

export const VARA = { SUN: 1, MON: 2, TUE: 3, WED: 4, THU: 5, FRI: 6, SAT: 7 } as const;

const N = NAKSHATRA;
const V = VARA;

/** Shukla tithi `n` (1–15) and Krishna tithi `n` (1–15 → 16–30). */
const shukla = (...n: number[]) => n;
const krishna = (...n: number[]) => n.map((x) => x + 15);

/** Lagna groups by nature of the sign. */
export const MOVABLE_LAGNAS = [1, 4, 7, 10]; // Mesha, Karka, Tula, Makara (chara)
export const FIXED_LAGNAS = [2, 5, 8, 11]; // Vrishabha, Simha, Vrishchika, Kumbha (sthira)
export const DUAL_LAGNAS = [3, 6, 9, 12]; // Mithuna, Kanya, Dhanu, Meena (dwiswabhava)

/**
 * Applied to every event. Rikta tithis (4, 9, 14 of both pakshas) and
 * Amavasya are avoided; so are Vyatipata and Vaidhriti yoga, the start of the
 * other malefic yogas (YOGA_BAD_START) and Vishti (Bhadra) karana.
 */
/**
 * The other malefic yogas are avoided only at their start, as a fraction of the
 * yoga (a yoga lasts about 60 ghatis): Vishkambha 3 ghatis, Atiganda 6,
 * Shula 5, Ganda 6, Vyaghata 9, Vajra 9, Parigha the first half.
 */
export const YOGA_BAD_START: Record<number, number> = {
  1: 3 / 60,
  6: 6 / 60,
  9: 5 / 60,
  10: 6 / 60,
  13: 9 / 60,
  15: 9 / 60,
  19: 1 / 2,
};

export const COMMON: {
  avoidTithis: readonly number[];
  avoidYogas: readonly number[];
  avoidVishti: boolean;
  avoidKaalas: boolean;
  minWindowMinutes: number;
} = {
  avoidTithis: [4, 9, 14, 19, 24, 29, 30],
  /** Avoided for their whole span: Vyatipata, Vaidhriti. */
  avoidYogas: [17, 27],
  avoidVishti: true,
  /** Rahu Kaal, Yamaganda and Gulika Kaal are cut out of every window. */
  avoidKaalas: true,
  /** Windows shorter than this are dropped. */
  minWindowMinutes: 12,
};

/**
 * Seasons when an event is not done at all. Each is checked per segment, so a
 * blackout that starts mid-day cuts the day there.
 *  - guruAsta / shukraAsta: Jupiter / Venus combust (too close to the Sun)
 *  - kharmas: Sun in Dhanu or Meena (sidereal)
 *  - adhikaMasa: an intercalary lunar month
 *  - chaturmas: Devshayani Ekadashi (Ashadha Shukla 11) to Devutthani Ekadashi (Kartika Shukla 11)
 *  - holashtak: Phalguna Shukla 8 to Purnima
 *  - pitruPaksha: Bhadrapada Krishna Pratipada to Amavasya (amanta), i.e. Ashwina Krishna (purnimanta)
 *  - panchaka: Moon in Kumbha or Meena (Dhanishta second half to Revati)
 *  - dakshinayana: Sun in Karka … Dhanu (sidereal); Upanayana is done in Uttarayana
 */
export type Blackout =
  | "guruAsta"
  | "shukraAsta"
  | "kharmas"
  | "adhikaMasa"
  | "chaturmas"
  | "holashtak"
  | "pitruPaksha"
  | "panchaka"
  | "dakshinayana";

/**
 * Whose birth details the search needs:
 *  - self: the person doing it
 *  - child: the child (samskaras) — `minAgeDays` keeps dates before the traditional age out
 *  - couple: bride (first) and groom (second) — both must pass Tara and Chandra bala,
 *    and Guru bala (bride) / Surya bala (groom) are checked
 */
export type People = "self" | "child" | "couple";

export type MuhurtaEventRule = {
  key: string;
  /** Default "self". */
  people?: People;
  /** Child ceremonies: earliest age, in days from birth. */
  minAgeDays?: number;
  name: LocalizedString;
  about: LocalizedString;
  /** Nakshatras the Moon must be in. */
  nakshatras: number[];
  /** Of `nakshatras`, the ones counted as best for this event. */
  bestNakshatras?: number[];
  /** Tithis allowed (after COMMON.avoidTithis is removed). */
  tithis: number[];
  varas: number[];
  /** Lagnas allowed. */
  lagnas: number[];
  /** Of `lagnas`, the ones counted as best. */
  bestLagnas?: number[];
  /** Amanta months counted as best. Other months are still allowed. */
  bestMasas?: string[];
  blackouts: Blackout[];
  /** Only between sunrise and sunset (shops, offices, registrars are open). */
  daytimeOnly: boolean;
};

const PURCHASE_TITHIS = [...shukla(1, 2, 3, 5, 6, 7, 10, 11, 12, 13, 15), ...krishna(1, 2, 3, 5, 6, 7)];

export const MUHURTA_EVENTS: MuhurtaEventRule[] = [
  {
    key: "griha-pravesh",
    name: { en: "Griha Pravesh (new home)", hi: "गृह प्रवेश" },
    about: {
      en: "Moving into a newly built or newly bought home for the first time.",
      hi: "नए बने या खरीदे गए घर में पहली बार प्रवेश।",
    },
    nakshatras: [N.ROHINI, N.MRIGASHIRA, N.UTTARA_PHALGUNI, N.CHITRA, N.ANURADHA, N.UTTARA_ASHADHA, N.UTTARA_BHADRAPADA, N.REVATI],
    bestNakshatras: [N.ROHINI, N.UTTARA_PHALGUNI, N.UTTARA_ASHADHA, N.UTTARA_BHADRAPADA],
    tithis: [...shukla(2, 3, 5, 7, 10, 11, 12, 13), ...krishna(2, 3, 5)],
    varas: [V.MON, V.WED, V.THU, V.FRI, V.SAT],
    lagnas: [...FIXED_LAGNAS, ...DUAL_LAGNAS],
    bestLagnas: FIXED_LAGNAS,
    bestMasas: ["Magha", "Phalguna", "Vaishakha", "Jyeshtha"],
    blackouts: ["guruAsta", "shukraAsta", "kharmas", "adhikaMasa", "chaturmas", "holashtak", "pitruPaksha", "panchaka"],
    daytimeOnly: false,
  },
  {
    key: "bhoomi-pujan",
    name: { en: "Bhoomi Pujan / construction start", hi: "भूमि पूजन / निर्माण आरंभ" },
    about: {
      en: "Breaking ground or laying the foundation of a house, shop or factory.",
      hi: "घर, दुकान या कारखाने की नींव रखना या भूमि पूजन।",
    },
    nakshatras: [N.ROHINI, N.MRIGASHIRA, N.PUSHYA, N.UTTARA_PHALGUNI, N.HASTA, N.CHITRA, N.SWATI, N.ANURADHA, N.UTTARA_ASHADHA, N.SHRAVANA, N.DHANISHTA, N.SHATABHISHA, N.UTTARA_BHADRAPADA, N.REVATI],
    bestNakshatras: [N.ROHINI, N.UTTARA_PHALGUNI, N.UTTARA_ASHADHA, N.UTTARA_BHADRAPADA],
    tithis: [...shukla(2, 3, 5, 6, 7, 10, 11, 12, 13, 15), ...krishna(2, 3, 5)],
    varas: [V.MON, V.WED, V.THU, V.FRI, V.SAT],
    lagnas: [...FIXED_LAGNAS, ...DUAL_LAGNAS],
    bestLagnas: FIXED_LAGNAS,
    bestMasas: ["Vaishakha", "Shravana", "Kartika", "Margashirsha", "Phalguna"],
    blackouts: ["guruAsta", "shukraAsta", "kharmas", "adhikaMasa", "pitruPaksha", "panchaka"],
    daytimeOnly: true,
  },
  {
    key: "vehicle",
    name: { en: "New car / vehicle", hi: "नया वाहन / गाड़ी" },
    about: {
      en: "Buying or taking delivery of a car, bike or any vehicle.",
      hi: "कार, बाइक या कोई भी वाहन खरीदना या उसकी डिलीवरी लेना।",
    },
    nakshatras: [N.ASHWINI, N.ROHINI, N.MRIGASHIRA, N.PUNARVASU, N.PUSHYA, N.UTTARA_PHALGUNI, N.HASTA, N.CHITRA, N.SWATI, N.ANURADHA, N.UTTARA_ASHADHA, N.SHRAVANA, N.DHANISHTA, N.SHATABHISHA, N.UTTARA_BHADRAPADA, N.REVATI],
    bestNakshatras: [N.ASHWINI, N.PUSHYA, N.HASTA, N.REVATI],
    tithis: PURCHASE_TITHIS,
    varas: [V.SUN, V.MON, V.WED, V.THU, V.FRI],
    lagnas: [...MOVABLE_LAGNAS, ...FIXED_LAGNAS, ...DUAL_LAGNAS],
    bestLagnas: [2, 3, 6, 7, 9, 12],
    blackouts: ["pitruPaksha"],
    daytimeOnly: true,
  },
  {
    key: "machinery",
    name: { en: "New machine / equipment", hi: "नई मशीन / उपकरण" },
    about: {
      en: "Buying or installing a machine, tools, computers or shop equipment.",
      hi: "मशीन, औज़ार, कंप्यूटर या दुकान के उपकरण खरीदना या लगाना।",
    },
    nakshatras: [N.ASHWINI, N.ROHINI, N.MRIGASHIRA, N.PUNARVASU, N.PUSHYA, N.UTTARA_PHALGUNI, N.HASTA, N.CHITRA, N.SWATI, N.ANURADHA, N.UTTARA_ASHADHA, N.SHRAVANA, N.DHANISHTA, N.SHATABHISHA, N.UTTARA_BHADRAPADA, N.REVATI],
    bestNakshatras: [N.ASHWINI, N.PUSHYA, N.HASTA, N.CHITRA],
    tithis: PURCHASE_TITHIS,
    varas: [V.SUN, V.MON, V.WED, V.THU, V.FRI, V.SAT],
    lagnas: [...MOVABLE_LAGNAS, ...FIXED_LAGNAS, ...DUAL_LAGNAS],
    bestLagnas: [...FIXED_LAGNAS, ...DUAL_LAGNAS],
    blackouts: ["pitruPaksha"],
    daytimeOnly: true,
  },
  {
    key: "heavy-machinery",
    name: { en: "Heavy machinery (crane, JCB, tractor, plant)", hi: "भारी मशीनरी (क्रेन, जेसीबी, ट्रैक्टर, प्लांट)" },
    about: {
      en: "Buying, installing or first starting heavy machines, a production line or a plant.",
      hi: "भारी मशीन, उत्पादन लाइन या प्लांट खरीदना, लगाना या पहली बार चालू करना।",
    },
    nakshatras: [N.ASHWINI, N.ROHINI, N.PUSHYA, N.UTTARA_PHALGUNI, N.HASTA, N.CHITRA, N.ANURADHA, N.UTTARA_ASHADHA, N.SHRAVANA, N.DHANISHTA, N.SHATABHISHA, N.UTTARA_BHADRAPADA, N.REVATI],
    bestNakshatras: [N.ROHINI, N.PUSHYA, N.UTTARA_PHALGUNI, N.UTTARA_ASHADHA, N.UTTARA_BHADRAPADA],
    tithis: PURCHASE_TITHIS,
    varas: [V.MON, V.WED, V.THU, V.FRI, V.SAT],
    // Fixed signs only: a heavy installation should stay put and run steadily.
    lagnas: FIXED_LAGNAS,
    bestLagnas: FIXED_LAGNAS,
    blackouts: ["guruAsta", "shukraAsta", "pitruPaksha"],
    daytimeOnly: true,
  },
  {
    key: "business",
    name: { en: "New business / startup / shop opening", hi: "नया व्यापार / स्टार्टअप / दुकान उद्घाटन" },
    about: {
      en: "Launching a company, opening a shop or office, or signing the first deal.",
      hi: "कंपनी शुरू करना, दुकान या ऑफिस खोलना, या पहला सौदा करना।",
    },
    nakshatras: [N.ASHWINI, N.ROHINI, N.MRIGASHIRA, N.PUNARVASU, N.PUSHYA, N.UTTARA_PHALGUNI, N.HASTA, N.CHITRA, N.ANURADHA, N.UTTARA_ASHADHA, N.SHRAVANA, N.DHANISHTA, N.SHATABHISHA, N.UTTARA_BHADRAPADA, N.REVATI],
    bestNakshatras: [N.ROHINI, N.PUSHYA, N.HASTA, N.UTTARA_PHALGUNI, N.REVATI],
    tithis: [...shukla(2, 3, 5, 6, 7, 10, 11, 12, 13, 15), ...krishna(1, 2, 3, 5)],
    varas: [V.MON, V.WED, V.THU, V.FRI],
    lagnas: [...FIXED_LAGNAS, ...DUAL_LAGNAS],
    bestLagnas: FIXED_LAGNAS,
    blackouts: ["guruAsta", "shukraAsta", "kharmas", "adhikaMasa", "holashtak", "pitruPaksha"],
    daytimeOnly: true,
  },
  {
    key: "property-purchase",
    name: { en: "Land / property purchase", hi: "भूमि / संपत्ति खरीद" },
    about: {
      en: "Signing, registering or paying for land, a flat or any property.",
      hi: "भूमि, फ्लैट या किसी संपत्ति का सौदा, रजिस्ट्री या भुगतान।",
    },
    nakshatras: [N.MRIGASHIRA, N.PUNARVASU, N.ASHLESHA, N.MAGHA, N.PURVA_PHALGUNI, N.VISHAKHA, N.ANURADHA, N.MOOLA, N.PURVA_ASHADHA, N.PURVA_BHADRAPADA, N.REVATI],
    bestNakshatras: [N.MRIGASHIRA, N.PUNARVASU, N.ANURADHA, N.REVATI],
    tithis: [...shukla(1, 5, 6, 10, 11, 13, 15), ...krishna(1, 5, 6, 10, 11)],
    varas: [V.MON, V.WED, V.THU, V.FRI],
    lagnas: [...FIXED_LAGNAS, ...DUAL_LAGNAS],
    bestLagnas: FIXED_LAGNAS,
    blackouts: ["adhikaMasa", "pitruPaksha"],
    daytimeOnly: true,
  },
  {
    key: "property-sale",
    name: { en: "Land / property sale", hi: "भूमि / संपत्ति बिक्री" },
    about: {
      en: "Selling land, a home or other property, or signing the sale deed.",
      hi: "भूमि, मकान या अन्य संपत्ति बेचना या बिक्री पत्र पर हस्ताक्षर।",
    },
    // Muhurta Chintamani's vikraya (selling) nakshatras.
    nakshatras: [N.BHARANI, N.KRITTIKA, N.ASHLESHA, N.PURVA_PHALGUNI, N.VISHAKHA, N.PURVA_ASHADHA, N.PURVA_BHADRAPADA],
    tithis: [...shukla(1, 2, 3, 5, 6, 7, 10, 11, 12, 13, 15), ...krishna(1, 2, 3, 5, 6, 7, 10, 11)],
    varas: [V.MON, V.WED, V.THU, V.FRI, V.SAT],
    lagnas: [...MOVABLE_LAGNAS, ...FIXED_LAGNAS, ...DUAL_LAGNAS],
    bestLagnas: MOVABLE_LAGNAS,
    blackouts: ["pitruPaksha"],
    daytimeOnly: true,
  },
  {
    key: "gold-jewellery",
    name: { en: "Gold / jewellery purchase", hi: "सोना / आभूषण खरीद" },
    about: {
      en: "Buying gold, silver, jewellery or gemstones.",
      hi: "सोना, चांदी, आभूषण या रत्न खरीदना।",
    },
    nakshatras: [N.ASHWINI, N.ROHINI, N.MRIGASHIRA, N.PUNARVASU, N.PUSHYA, N.UTTARA_PHALGUNI, N.HASTA, N.CHITRA, N.SWATI, N.ANURADHA, N.UTTARA_ASHADHA, N.SHRAVANA, N.DHANISHTA, N.UTTARA_BHADRAPADA, N.REVATI],
    bestNakshatras: [N.PUSHYA, N.ROHINI, N.HASTA, N.REVATI],
    tithis: PURCHASE_TITHIS,
    varas: [V.SUN, V.MON, V.WED, V.THU, V.FRI],
    lagnas: [...MOVABLE_LAGNAS, ...FIXED_LAGNAS, ...DUAL_LAGNAS],
    bestLagnas: FIXED_LAGNAS,
    blackouts: ["pitruPaksha"],
    daytimeOnly: true,
  },
  {
    key: "vivah",
    people: "couple",
    name: { en: "Vivah (marriage)", hi: "विवाह" },
    about: {
      en: "Wedding ceremony (phere). Needs both the bride's and the groom's birth details.",
      hi: "विवाह संस्कार (फेरे)। वधू और वर दोनों का जन्म विवरण आवश्यक है।",
    },
    // The eleven classical vivah nakshatras.
    nakshatras: [N.ROHINI, N.MRIGASHIRA, N.MAGHA, N.UTTARA_PHALGUNI, N.HASTA, N.SWATI, N.ANURADHA, N.MOOLA, N.UTTARA_ASHADHA, N.UTTARA_BHADRAPADA, N.REVATI],
    bestNakshatras: [N.ROHINI, N.UTTARA_PHALGUNI, N.UTTARA_ASHADHA, N.UTTARA_BHADRAPADA, N.REVATI],
    tithis: [...shukla(2, 3, 5, 7, 10, 11, 12, 13, 15), ...krishna(1, 2, 3, 5, 7, 10)],
    varas: [V.MON, V.WED, V.THU, V.FRI],
    lagnas: [2, 3, 4, 5, 6, 7, 9, 12],
    bestLagnas: [3, 6, 7],
    bestMasas: ["Margashirsha", "Magha", "Phalguna", "Vaishakha", "Jyeshtha"],
    blackouts: ["guruAsta", "shukraAsta", "kharmas", "adhikaMasa", "chaturmas", "holashtak", "pitruPaksha"],
    daytimeOnly: false,
  },
  {
    key: "naamkaran",
    people: "child",
    minAgeDays: 10,
    name: { en: "Naamkaran (naming ceremony)", hi: "नामकरण संस्कार" },
    about: {
      en: "Giving the baby its name — traditionally from the 11th day after birth.",
      hi: "शिशु का नाम रखना — परंपरा से जन्म के 11वें दिन से।",
    },
    nakshatras: [N.ASHWINI, N.ROHINI, N.MRIGASHIRA, N.PUNARVASU, N.PUSHYA, N.UTTARA_PHALGUNI, N.HASTA, N.CHITRA, N.SWATI, N.ANURADHA, N.UTTARA_ASHADHA, N.SHRAVANA, N.DHANISHTA, N.SHATABHISHA, N.UTTARA_BHADRAPADA, N.REVATI],
    bestNakshatras: [N.ROHINI, N.PUSHYA, N.HASTA, N.SHRAVANA],
    tithis: [...shukla(1, 2, 3, 5, 6, 7, 10, 11, 12, 13, 15), ...krishna(1, 2, 3, 5, 6, 7, 10, 11, 12)],
    varas: [V.SUN, V.MON, V.WED, V.THU, V.FRI],
    lagnas: [...MOVABLE_LAGNAS, ...FIXED_LAGNAS, ...DUAL_LAGNAS],
    bestLagnas: FIXED_LAGNAS,
    blackouts: [],
    daytimeOnly: true,
  },
  {
    key: "annaprashan",
    people: "child",
    minAgeDays: 150,
    name: { en: "Annaprashan (first solid food)", hi: "अन्नप्राशन संस्कार" },
    about: {
      en: "The baby's first rice — usually in the 6th or 8th month for boys and the 5th or 7th for girls.",
      hi: "शिशु को पहली बार अन्न — प्रायः बालक को 6ठे या 8वें और बालिका को 5वें या 7वें महीने में।",
    },
    nakshatras: [N.ASHWINI, N.ROHINI, N.MRIGASHIRA, N.PUNARVASU, N.PUSHYA, N.UTTARA_PHALGUNI, N.HASTA, N.CHITRA, N.SWATI, N.ANURADHA, N.UTTARA_ASHADHA, N.SHRAVANA, N.DHANISHTA, N.SHATABHISHA, N.UTTARA_BHADRAPADA, N.REVATI],
    bestNakshatras: [N.ROHINI, N.PUSHYA, N.HASTA, N.REVATI],
    tithis: [...shukla(2, 3, 5, 7, 10, 13, 15), ...krishna(2, 3, 5, 7)],
    varas: [V.MON, V.WED, V.THU, V.FRI],
    lagnas: [...MOVABLE_LAGNAS, ...FIXED_LAGNAS, ...DUAL_LAGNAS],
    bestLagnas: [2, 3, 6, 7],
    blackouts: ["guruAsta", "shukraAsta", "kharmas", "pitruPaksha"],
    daytimeOnly: true,
  },
  {
    key: "mundan",
    people: "child",
    minAgeDays: 330,
    name: { en: "Mundan (first haircut)", hi: "मुंडन संस्कार" },
    about: {
      en: "Shaving the child's birth hair — usually at the end of the 1st year or in the 3rd or 5th year.",
      hi: "शिशु के जन्म के बाल उतारना — प्रायः पहले वर्ष के अंत में या तीसरे या पाँचवें वर्ष में।",
    },
    nakshatras: [N.ASHWINI, N.MRIGASHIRA, N.PUNARVASU, N.PUSHYA, N.HASTA, N.CHITRA, N.SWATI, N.JYESHTHA, N.SHRAVANA, N.DHANISHTA, N.SHATABHISHA, N.REVATI],
    bestNakshatras: [N.PUSHYA, N.HASTA, N.SHRAVANA, N.REVATI],
    tithis: [...shukla(2, 3, 5, 7, 10, 11, 13), ...krishna(2, 3, 5, 7)],
    varas: [V.MON, V.WED, V.THU, V.FRI],
    lagnas: [...MOVABLE_LAGNAS, ...FIXED_LAGNAS, ...DUAL_LAGNAS],
    bestLagnas: [2, 3, 6, 9, 12],
    blackouts: ["guruAsta", "shukraAsta", "kharmas", "adhikaMasa", "chaturmas", "pitruPaksha"],
    daytimeOnly: true,
  },
  {
    key: "karnavedha",
    people: "child",
    minAgeDays: 10,
    name: { en: "Karnavedha (ear piercing)", hi: "कर्णवेध संस्कार" },
    about: {
      en: "Piercing the child's ears.",
      hi: "शिशु के कान छिदवाना।",
    },
    nakshatras: [N.ASHWINI, N.MRIGASHIRA, N.PUNARVASU, N.PUSHYA, N.HASTA, N.CHITRA, N.ANURADHA, N.SHRAVANA, N.DHANISHTA, N.REVATI],
    bestNakshatras: [N.PUSHYA, N.HASTA, N.SHRAVANA],
    tithis: [...shukla(1, 2, 3, 5, 6, 7, 10, 11, 12, 13, 15), ...krishna(1, 2, 3, 5, 6, 7)],
    varas: [V.MON, V.WED, V.THU, V.FRI],
    lagnas: [...MOVABLE_LAGNAS, ...FIXED_LAGNAS, ...DUAL_LAGNAS],
    bestLagnas: [2, 3, 6, 7, 9, 12],
    blackouts: ["guruAsta", "shukraAsta", "kharmas", "chaturmas", "pitruPaksha"],
    daytimeOnly: true,
  },
  {
    key: "vidyarambh",
    people: "child",
    minAgeDays: 730,
    name: { en: "Vidyarambh (start of learning)", hi: "विद्यारंभ संस्कार" },
    about: {
      en: "The child's first letters — or starting school.",
      hi: "बच्चे को अक्षर ज्ञान का आरंभ — या स्कूल की शुरुआत।",
    },
    nakshatras: [N.ASHWINI, N.MRIGASHIRA, N.ARDRA, N.PUNARVASU, N.PUSHYA, N.HASTA, N.CHITRA, N.SWATI, N.ANURADHA, N.SHRAVANA, N.DHANISHTA, N.SHATABHISHA, N.REVATI],
    bestNakshatras: [N.PUSHYA, N.HASTA, N.SHRAVANA, N.PUNARVASU],
    tithis: [...shukla(2, 3, 5, 6, 10, 11, 12, 13), ...krishna(2, 3, 5)],
    varas: [V.SUN, V.MON, V.WED, V.THU, V.FRI],
    lagnas: [...MOVABLE_LAGNAS, ...FIXED_LAGNAS, ...DUAL_LAGNAS],
    bestLagnas: [3, 6, 9, 12],
    blackouts: ["guruAsta", "shukraAsta", "kharmas", "pitruPaksha"],
    daytimeOnly: true,
  },
  {
    key: "upanayana",
    people: "child",
    minAgeDays: 1825,
    name: { en: "Upanayana / Janeu (sacred thread)", hi: "उपनयन / जनेऊ संस्कार" },
    about: {
      en: "The sacred-thread ceremony — done in Uttarayana, usually between ages 5 and 16.",
      hi: "यज्ञोपवीत संस्कार — उत्तरायण में, प्रायः 5 से 16 वर्ष की आयु में।",
    },
    nakshatras: [N.ASHWINI, N.ROHINI, N.MRIGASHIRA, N.PUNARVASU, N.PUSHYA, N.UTTARA_PHALGUNI, N.HASTA, N.CHITRA, N.SWATI, N.UTTARA_ASHADHA, N.SHRAVANA, N.DHANISHTA, N.SHATABHISHA, N.UTTARA_BHADRAPADA, N.REVATI],
    bestNakshatras: [N.PUSHYA, N.HASTA, N.SHRAVANA, N.REVATI],
    tithis: [...shukla(2, 3, 5, 10, 11, 12, 13)],
    varas: [V.SUN, V.MON, V.WED, V.THU, V.FRI],
    lagnas: [...MOVABLE_LAGNAS, ...FIXED_LAGNAS, ...DUAL_LAGNAS],
    bestLagnas: [2, 3, 6, 9, 12],
    bestMasas: ["Magha", "Phalguna", "Chaitra", "Vaishakha", "Jyeshtha"],
    blackouts: ["guruAsta", "shukraAsta", "kharmas", "adhikaMasa", "dakshinayana", "pitruPaksha"],
    daytimeOnly: true,
  },
];

export const BLACKOUT_NAMES: Record<Blackout, LocalizedString> = {
  guruAsta: { en: "Jupiter combust (Guru Asta)", hi: "गुरु अस्त" },
  shukraAsta: { en: "Venus combust (Shukra Asta)", hi: "शुक्र अस्त" },
  kharmas: { en: "Kharmas", hi: "खरमास" },
  adhikaMasa: { en: "Adhika Masa (leap month)", hi: "अधिक मास" },
  chaturmas: { en: "Chaturmas", hi: "चातुर्मास" },
  holashtak: { en: "Holashtak", hi: "होलाष्टक" },
  pitruPaksha: { en: "Pitru Paksha", hi: "पितृ पक्ष" },
  panchaka: { en: "Panchaka", hi: "पंचक" },
  dakshinayana: { en: "Dakshinayana", hi: "दक्षिणायन" },
};

/**
 * Tara bala: count from the birth nakshatra to the day's nakshatra, 1–9.
 * 3 Vipat, 5 Pratyari and 7 Vadha are avoided; 1 Janma is avoided for new starts.
 */
export const TARAS: { name: LocalizedString; good: boolean }[] = [
  { name: { en: "Janma", hi: "जन्म" }, good: false },
  { name: { en: "Sampat", hi: "संपत" }, good: true },
  { name: { en: "Vipat", hi: "विपत" }, good: false },
  { name: { en: "Kshema", hi: "क्षेम" }, good: true },
  { name: { en: "Pratyari", hi: "प्रत्यरि" }, good: false },
  { name: { en: "Sadhaka", hi: "साधक" }, good: true },
  { name: { en: "Vadha", hi: "वध" }, good: false },
  { name: { en: "Mitra", hi: "मित्र" }, good: true },
  { name: { en: "Parama Mitra", hi: "परम मित्र" }, good: true },
];

/**
 * Chandra bala: the house the day's Moon sign is in, counted from the birth
 * Moon sign. 1, 3, 6, 7, 10, 11 are good; 2, 5, 9 only in Shukla paksha;
 * 4 and 12 are weak; 8 (Chandrashtama) is always avoided.
 */
export const CHANDRA_GOOD = [1, 3, 6, 7, 10, 11];
export const CHANDRA_GOOD_IN_SHUKLA = [2, 5, 9];

/**
 * Vivah only. Guru bala (bride): house of transiting Jupiter from her Moon sign.
 * Surya bala (groom): house of the Sun from his Moon sign. Weak placements are
 * not ruled out — families usually do a Guru / Surya puja — but they are flagged.
 */
export const GURU_BALA = { good: [2, 5, 7, 9, 11], weak: [4, 8, 12] };
export const SURYA_BALA = { good: [3, 6, 10, 11], weak: [4, 8, 12] };
