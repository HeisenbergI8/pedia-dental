/**
 * Other names a medicine is recorded under, for the prescription allergy check (`domain/documents.ts`). Data for a
 * dentist to review: add a name only with a source. A name that isn't here still can't pass in silence, because the
 * check asks the dentist about every allergy it doesn't recognise.
 *
 * Sources, read 2026-12-31:
 * - Philippine brands and what is in them: the Philippine FDA's register of drug products, https://verification.fda.gov.ph
 *   (search the brand). A brand sold with different contents is listed under what the register gives for that exact name.
 * - Related medicines: the WHO ATC index, https://atcddd.fhi.no/atc_ddd_index/ (penicillins J01CA, J01CE, J01CF, J01CR;
 *   anti-inflammatories M01AA, M01AB, M01AC, M01AE, M01AG, M01AH; acetylsalicylic acid N02BA).
 * - Aspirin and other NSAIDs count for ibuprofen and mefenamic acid: https://www.nhs.uk/medicines/aspirin/ and the
 *   mefenamic acid label on https://dailymed.nlm.nih.gov (contraindications).
 * - Acetaminophen and amoxycillin as names: https://en.wikipedia.org/wiki/Paracetamol and /Amoxicillin.
 * - Orahex: its pack on https://www.watsons.com.ph (0.12% chlorhexidine gluconate). Bactidol is hexetidine, so it isn't here.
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
  chlorhexidine: ["chlorhexidine", "chlorhexidine digluconate", "Orahex", "Orofresh", "Orowash", "Hyclens"],
  midazolam: ["Dormicum"],
  codeine: ["codeine"],
};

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
    "Aspilets", "Cortal", "Flanax", "Skelan", "Voltaren", "Cataflam", "Toradol", "Mobic", "Celebrex", "Arcoxia",
  ],
};
export type AllergyClass = keyof typeof ALLERGY_CLASSES;
