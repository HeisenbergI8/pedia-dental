/**
 * Other names a medicine is recorded under, for the prescription allergy check (`domain/documents.ts`). Add a name only
 * with a source. A name that isn't here still can't pass in silence, because the check asks a dentist about every
 * allergy it doesn't recognise.
 *
 * Every name, what is in it and its source: `.claude/plans/allergy-medicine-names/implementation-log.md` (checked 2026-12-31).
 * Brands are on the Philippine FDA's register, https://verification.fda.gov.ph; generic names on the WHO ATC index,
 * https://atcddd.fhi.no/atc_ddd_index/. No dentist has reviewed the list yet.
 */
export const OTHER_NAMES = {
  amoxicillin: ["amoxycillin", "co-amoxiclav", "Amoxil", "Himox", "Pediamox", "Globapen", "Augmentin", "Amoclav", "Natravox"],
  paracetamol: [
    "acetaminophen", "Biogesic", "Tempra", "Calpol", "Tylenol", "Naprex", "Aeknil", "Alvedon", "Rexidol", "Saridon",
    // Mixtures with paracetamol in them.
    "Neozep", "Bioflu", "Decolgen", "Tuseran", "Sinutab", "Nafarin-A", "Symdex-D", "Cortal Flu", "Alaxan", "Restolax", "Dolcet", "Norgesic",
  ],
  ibuprofen: [
    "Advil", "Medicol", "Midol", "Dolan FP", "Dolan", "Faspic", "Fevral",
    // Mixtures with ibuprofen in them.
    "Alaxan", "Restolax", "Bioflu Non-Drowsy", "Decolgen Sinus", "Decolgen Max",
  ],
  mefenamicAcid: ["mefenamic", "Ponstan", "Dolfenal", "Gardan", "Ponser", "Analmin"],
  chlorhexidine: ["chlorhexidine", "chlorhexidine digluconate", "Orofresh", "Orowash", "Hyclens"],
  midazolam: ["Dormicum"],
  codeine: ["codeine"],
};

/**
 * Brands sold under one name with different ingredients, where another product of the name could clash: the list above
 * gives what the named product surely holds, and a dentist is always asked about the rest. A parent may say only "Bioflu".
 */
export const MIXED_BRANDS = [
  "Bioflu", "Bioflu Non-Drowsy", // paracetamol; ibuprofen
  "Decolgen", "Decolgen Sinus", "Decolgen Max", // paracetamol; ibuprofen; ibuprofen
  "Saridon", "Saridon Max", // paracetamol; naproxen
  "Cortal", "Cortal Flu", // aspirin; paracetamol
  "Neozep", // paracetamol; Neozep Cold Tablet also has salicylamide, an aspirin relative
  "Norgesic", // paracetamol here, aspirin in the US
  "Midol", // ibuprofen here, paracetamol in the US
];

/** Every medicine of a class: an allergy to one of them stops the others. */
export const ALLERGY_CLASSES = {
  penicillin: [
    "penicillin", "ampicillin", "pivampicillin", "carbenicillin", "bacampicillin", "azlocillin", "mezlocillin", "mecillinam", "pivmecillinam",
    "piperacillin", "ticarcillin", "talampicillin", "temocillin", "sultamicillin", "benzylpenicillin", "phenoxymethylpenicillin", "pheneticillin",
    "cloxacillin", "dicloxacillin", "flucloxacillin", "oxacillin", "meticillin", "nafcillin",
    "Unasyn", "Sumapen",
  ],
  nsaid: [
    "nsaid", "non-steroidal anti-inflammatory", "aspirin", "acetylsalicylic acid", "naproxen", "ketoprofen", "dexketoprofen", "dexibuprofen", "loxoprofen",
    "fenoprofen", "flurbiprofen", "oxaprozin", "tiaprofenic acid", "diclofenac", "aceclofenac", "etodolac", "indometacin", "sulindac", "tolmetin", "ketorolac",
    "piroxicam", "tenoxicam", "lornoxicam", "meloxicam", "tolfenamic acid", "flufenamic acid", "meclofenamic acid", "phenylbutazone",
    "celecoxib", "etoricoxib", "parecoxib",
    "Aspilets", "Cortal", "Saridon Max", "Flanax", "Skelan", "Voltaren", "Cataflam", "Toradol", "Mobic", "Celebrex", "Arcoxia",
  ],
};
export type AllergyClass = keyof typeof ALLERGY_CLASSES;
