import type { Role } from "../schemas/common";
import type { DocumentType } from "../schemas/document";
import { ALLERGY_CLASSES, MIXED_BRANDS, OTHER_NAMES, type AllergyClass } from "./medicine-names";

export const DOCUMENT_TYPE_LABEL: Record<DocumentType, string> = {
  dental_certificate: "Dental certificate",
  treatment_plan: "Treatment plan",
  consent_form: "Consent form",
  referral_letter: "Referral letter",
  clearance: "Medical clearance request",
  dental_clearance: "Dental clearance",
  post_op_instructions: "Post-operative instructions",
  prescription: "Prescription",
  receipt: "Acknowledgment receipt",
  patient_summary: "Patient summary",
  notes_report: "Clinical notes report",
  privacy_consent: "Privacy consent form",
};

/** Issued and signed by a dentist. A receipt or a summary can come from anyone on staff. */
export const DENTIST_SIGNED: DocumentType[] = [
  "dental_certificate",
  "treatment_plan",
  "consent_form",
  "referral_letter",
  "clearance",
  "dental_clearance",
  "post_op_instructions",
  "prescription",
];

/** Documents generated from one record: which kind, and the words when it's missing. */
export const DOCUMENT_SOURCE: Partial<Record<DocumentType, { kind: "visit" | "payment" | "note"; missing: string }>> = {
  dental_certificate: { kind: "visit", missing: "Pick the visit the certificate is for" },
  dental_clearance: { kind: "visit", missing: "Pick the exam visit the clearance is based on" },
  receipt: { kind: "payment", missing: "Pick the payment" },
  post_op_instructions: { kind: "note", missing: "Pick the signed treatment note" },
};

/** What staff add that isn't in the record, and the words when it's missing. Everything else fills from data. */
export const REQUIRED_DETAILS: Partial<Record<DocumentType, Record<string, string>>> = {
  consent_form: { scope: "Pick what the consent is for" },
  referral_letter: { referredTo: "Say who you're referring the child to", reason: "Give the reason for the referral" },
  clearance: { procedure: "Pick the planned treatment" },
  dental_clearance: { purpose: "Say what the child is cleared for, e.g. school enrolment or surgery" },
};

export type Drug = {
  id: string;
  name: string;
  strength: string;
  form: string;
  /** `___` marks the dose, which the dentist must write (doses are weight-based). */
  defaultSig: string;
  defaultQuantity: string;
  /** S2 / dangerous drug: never prescribed from this app. */
  controlled: boolean;
  /** Brands, spellings and mixtures it is recorded under (`medicine-names.ts`, with the sources). */
  otherNames: string[];
  /** An allergy to any medicine of this class stops this one. */
  allergyClass?: AllergyClass;
};

/** The clinic's formulary, as data for the clinic to review (plan Q6). */
export const FORMULARY: Drug[] = [
  { id: "amoxicillin_250_susp", name: "Amoxicillin", strength: "250 mg/5 mL", form: "oral suspension, 60 mL", defaultSig: "Give ___ mL by mouth every 8 hours for 7 days.", defaultQuantity: "1 bottle", otherNames: OTHER_NAMES.amoxicillin, controlled: false, allergyClass: "penicillin" },
  { id: "paracetamol_120_syr", name: "Paracetamol", strength: "120 mg/5 mL", form: "syrup, 60 mL", defaultSig: "Give ___ mL by mouth every 4 to 6 hours as needed for pain or fever.", defaultQuantity: "1 bottle", otherNames: OTHER_NAMES.paracetamol, controlled: false },
  { id: "ibuprofen_100_susp", name: "Ibuprofen", strength: "100 mg/5 mL", form: "oral suspension, 60 mL", defaultSig: "Give ___ mL by mouth every 6 to 8 hours after meals as needed for pain.", defaultQuantity: "1 bottle", otherNames: OTHER_NAMES.ibuprofen, controlled: false, allergyClass: "nsaid" },
  { id: "mefenamic_50_susp", name: "Mefenamic acid", strength: "50 mg/5 mL", form: "oral suspension, 60 mL", defaultSig: "Give ___ mL by mouth every 8 hours after meals as needed for pain.", defaultQuantity: "1 bottle", otherNames: OTHER_NAMES.mefenamicAcid, controlled: false, allergyClass: "nsaid" },
  { id: "chlorhexidine_012_rinse", name: "Chlorhexidine gluconate", strength: "0.12%", form: "oral rinse, 250 mL", defaultSig: "Rinse with ___ mL for 30 seconds twice a day, then spit out. Do not swallow.", defaultQuantity: "1 bottle", otherNames: OTHER_NAMES.chlorhexidine, controlled: false },
  { id: "midazolam_2_syr", name: "Midazolam", strength: "2 mg/mL", form: "oral syrup", defaultSig: "", defaultQuantity: "", otherNames: OTHER_NAMES.midazolam, controlled: true },
  { id: "codeine_paracetamol_tab", name: "Paracetamol + codeine", strength: "300 mg/10 mg", form: "tablet", defaultSig: "", defaultQuantity: "", otherNames: OTHER_NAMES.codeine, controlled: true },
];

export const findDrug = (id: string) => FORMULARY.find((d) => d.id === id);

/** Lower case, no accents, and everything but letters and digits as one space: "Co-Amoxiclav" reads "co amoxiclav". */
const plain = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** A drug's own name and its class also match inside a word ("benzylpenicillin"); every other name only as a whole word. */
const insideWord = (d: Drug) => [...d.name.split(" + "), ...(d.allergyClass ? [d.allergyClass] : [])];
const wholeWord = (d: Drug) => [
  ...d.otherNames,
  ...(d.allergyClass ? [...ALLERGY_CLASSES[d.allergyClass], ...FORMULARY.filter((o) => o.allergyClass === d.allergyClass).flatMap((o) => [o.name, ...o.otherNames])] : []),
];
const matcher = (drugs: Drug[]) => {
  // Longest first, so "mefenamic acid" is taken whole and not as "mefenamic".
  const any = (names: string[]) => [...new Set(names.map(plain))].sort((a, b) => b.length - a.length).join("|");
  return new RegExp(`\\b(?:${any(drugs.flatMap(wholeWord))})s?\\b|[a-z]*(?:${any(drugs.flatMap(insideWord))})[a-z]*`, "g");
};
const ANY_MATCH = matcher(FORMULARY);
const DRUG_MATCH = new Map(FORMULARY.map((d) => [d.id, new RegExp(`^(?:${matcher([d]).source})$`)]));
const MIXED = new RegExp(`^(?:${MIXED_BRANDS.map(plain).join("|")})s?$`);
/** The medicine names in an entry, each taken whole: "Bioflu Non-Drowsy" is that product, never "Bioflu". */
const namesIn = (allergy: string): string[] => plain(allergy).match(ANY_MATCH) ?? [];

/** Prescribed drugs that clash with a recorded allergy: by name, brand, spelling or allergy class. */
export function allergyConflicts(allergies: string[], items: { drugId: string }[]): Drug[] {
  const recorded = allergies.flatMap(namesIn);
  return items.flatMap((i) => findDrug(i.drugId) ?? []).filter((d) => recorded.some((name) => DRUG_MATCH.get(d.id)!.test(name)));
}

/** Words that say nothing about which allergy it is. */
const FILLER = /\b(?:allergy|allergies|allergic|to|and|or|the|with|from|drugs?|medicines?|tablets?|syrup|suspension|rash|hives|swelling|reaction|forte|\d+|mg|ml)\b/g;

/**
 * Recorded allergies the check can't recognise in full (a food, a misspelling, a medicine it doesn't know), as recorded.
 * "Penicillin, sulfa" is one of them: the part it knows must not hide the part it doesn't. So is a brand sold with
 * different ingredients (`MIXED_BRANDS`): it blocks what it surely holds, and a dentist answers for the rest.
 */
export const uncheckedAllergies = (allergies: string[]) =>
  allergies.filter((a) => {
    const names = namesIn(a);
    return names.length ? names.some((n) => MIXED.test(n)) || !!plain(a).replace(ANY_MATCH, " ").replace(FILLER, " ").trim() : !!a.trim();
  });

/** How many allergies the entries name, for "this allergy" or "these": one entry can hold several ("Latex, Eggs"). */
export const countedAllergies = (allergies: string[]) =>
  allergies.reduce((n, a) => n + Math.max(1, a.split(/[,;/+&\n]|\band\b/i).filter((part) => plain(part).replace(FILLER, " ").trim()).length), 0);

/** The confirmation that a dentist checked those allergies, kept on the document's `details`. It names them, so one recorded later isn't covered. */
export const allergiesChecked = (unchecked: string[]) => ({ allergiesChecked: unchecked.join(", ") });

/**
 * Why these medicines can't be issued to this child yet, or undefined. The mock and the API both refuse with it (409).
 * `signedInRoles` is the caller's, never the named issuer's: only a dentist may confirm an allergy the check can't
 * recognise (John, 2026-12-31), because front desk can issue in a dentist's name.
 */
export function allergyRefusal(
  patient: { firstName: string; allergies: string[] },
  input: { items?: { drugId: string }[]; details?: Record<string, string> },
  signedInRoles: readonly Role[],
): string | undefined {
  const { firstName, allergies } = patient;
  if (!input.items?.length) return undefined;
  const clash = allergyConflicts(allergies, input.items);
  if (clash.length) return `${firstName} is allergic to ${clash.map((d) => d.name).join(", ")} (recorded: ${allergies.join(", ")})`;
  const unchecked = uncheckedAllergies(allergies);
  if (!unchecked.length) return undefined;
  const [these, them] = countedAllergies(unchecked) > 1 ? ["these allergies", "them"] : ["this allergy", "it"];
  const problem = `Primolar can't fully check ${these} against the medicines: ${unchecked.join(", ")}.`;
  if (!signedInRoles.includes("dentist")) return `${problem} A dentist must sign in and check ${them} before this prescription can be issued.`;
  if (input.details?.allergiesChecked === allergiesChecked(unchecked).allergiesChecked) return undefined;
  return `${problem} Check ${them} yourself, then confirm. If you weren't asked to confirm, reload the page.`;
}

/** The document as it is logged: "allergies checked" stays only on a prescription that had one to check, or it would claim a check nobody made. */
export function keepAllergyNote<T extends { items?: { drugId: string }[]; details?: Record<string, string> }>(allergies: string[], input: T): T {
  if (input.details?.allergiesChecked === undefined || (input.items?.length && uncheckedAllergies(allergies).length)) return input;
  const { allergiesChecked: _, ...details } = input.details;
  const { details: __, ...rest } = input;
  return (Object.keys(details).length ? { ...rest, details } : rest) as T;
}

/** The allergies line: an empty list is "none known" only when someone asked. */
export const allergyAnswer = (p: { allergies: string[]; noKnownAllergies?: boolean }) =>
  p.allergies.join(", ") || (p.noKnownAllergies ? "None known" : "Not asked yet");
