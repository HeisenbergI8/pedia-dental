import { describe, expect, it } from "vitest";
import { GenerateDocumentInput } from "../schemas/document";
import { FORMULARY, allergiesChecked, allergyAnswer, allergyConflicts, allergyRefusal, uncheckedAllergies } from "./documents";

const rx = (drugId: string, sig = "Give 5 mL by mouth every 8 hours for 7 days.") => ({
  type: "prescription",
  issuedBy: "staff_reyes",
  items: [{ drugId, sig, quantity: "1 bottle" }],
});
const messages = (input: unknown) => {
  const r = GenerateDocumentInput.safeParse(input);
  return r.success ? [] : r.error.issues.map((i) => i.message);
};

describe("documents", () => {
  it("never prescribes a controlled (S2) drug", () => {
    for (const drug of FORMULARY.filter((d) => d.controlled)) {
      expect(messages(rx(drug.id)).join()).toContain("controlled (S2)");
    }
    expect(messages(rx("not_a_drug"))).toEqual(["That medicine isn't in the clinic's formulary"]);
  });

  it("prescribes a formulary drug once the dentist writes the dose", () => {
    expect(messages(rx("amoxicillin_250_susp", FORMULARY[0]!.defaultSig))).toEqual(["Write the dose where it says ___"]);
    expect(messages(rx("amoxicillin_250_susp"))).toEqual([]);
    expect(messages({ type: "prescription", issuedBy: "staff_reyes", items: [] })).toEqual(["Add at least one medicine"]);
  });

  it("asks only for what isn't in the record", () => {
    expect(messages({ type: "referral_letter", issuedBy: "staff_reyes" })).toHaveLength(2);
    expect(messages({ type: "referral_letter", issuedBy: "staff_reyes", details: { referredTo: "Dr. Lim, orthodontist", reason: "Crossbite" } })).toEqual([]);
    expect(messages({ type: "dental_certificate", issuedBy: "staff_reyes" })).toEqual(["Pick the visit the certificate is for"]);
    expect(messages({ type: "patient_summary", issuedBy: "staff_cruz" })).toEqual([]);
    expect(messages({ type: "dental_clearance", issuedBy: "staff_reyes" })).toEqual([
      "Pick the exam visit the clearance is based on",
      "Say what the child is cleared for, e.g. school enrolment or surgery",
    ]);
    expect(messages({ type: "dental_clearance", issuedBy: "staff_reyes", sourceId: "v1", details: { purpose: "School enrolment" } })).toEqual([]);
  });

  it("flags a recorded allergy against the prescribed drug", () => {
    expect(allergyConflicts(["Penicillin"], [{ drugId: "amoxicillin_250_susp" }]).map((d) => d.name)).toEqual(["Amoxicillin"]);
    expect(allergyConflicts(["NSAIDs"], [{ drugId: "ibuprofen_100_susp" }, { drugId: "paracetamol_120_syr" }]).map((d) => d.name)).toEqual(["Ibuprofen"]);
    expect(allergyConflicts([], [{ drugId: "amoxicillin_250_susp" }])).toEqual([]);
  });
});

const AMOX = "amoxicillin_250_susp";
const PARA = "paracetamol_120_syr";
const IBU = "ibuprofen_100_susp";
const MEF = "mefenamic_50_susp";
const CHX = "chlorhexidine_012_rinse";
const clash = (allergy: string, ...drugIds: string[]) => allergyConflicts([allergy], drugIds.map((drugId) => ({ drugId }))).map((d) => d.id);

describe("allergyConflicts: brands, spellings and related medicines", () => {
  it.each([
    ["Biogesic", PARA], ["Tempra", PARA], ["Calpol", PARA], ["Acetaminophen", PARA], ["Neozep Forte", PARA], ["Alaxan FR", PARA],
    ["Amoxil", AMOX], ["Augmentin", AMOX], ["Co-Amoxiclav", AMOX], ["Amoxycillin", AMOX], ["Cloxacillin", AMOX],
    ["Advil", IBU], ["Medicol Advance", IBU], ["Alaxan", IBU], ["Aspirin", IBU], ["Naproxen", IBU], ["Ponstan", IBU],
    ["Ponstan SF", MEF], ["Dolfenal", MEF], ["Mefenamic", MEF], ["Aspirin", MEF], ["Advil", MEF],
    ["Chlorhexidine", CHX],
  ])("%s blocks %s", (allergy, drugId) => {
    expect(clash(allergy, drugId)).toEqual([drugId]);
  });

  it("still blocks everything it blocked before", () => {
    for (const a of ["Penicillins", "benzylpenicillin", "PENICILLIN (hives)", "amoxicillin 250"]) expect(clash(a, AMOX), a).toEqual([AMOX]);
    for (const a of ["NSAIDs", "nsaid"]) expect(clash(a, IBU, MEF), a).toEqual([IBU, MEF]);
  });

  it("finds the name in any case, with accents, punctuation and words around it", () => {
    for (const a of ["BIOGESIC", "allergic to biogesic - rash", "Biogesic/Tempra", "Biogésic", "  biogesic  "]) expect(clash(a, PARA), a).toEqual([PARA]);
  });

  it("never blocks an unrelated medicine, a food, or a word that only contains a brand", () => {
    expect(clash("Biogesic", AMOX, IBU, MEF, CHX)).toEqual([]);
    expect(clash("Amoxil", PARA, IBU, MEF, CHX)).toEqual([]);
    expect(clash("Advil", PARA, AMOX, CHX)).toEqual([]);
    for (const a of ["Peanuts", "Latex", "Shrimp", "Eggs", "Temperature changes", "Dolantin", "Penicillamine", "Cefalexin", ""]) {
      expect(clash(a, AMOX, PARA, IBU, MEF, CHX), a).toEqual([]);
    }
  });

  it("matches every name in the list to its own medicine, and never leaves one unrecognised", () => {
    for (const d of FORMULARY) {
      for (const n of d.otherNames) {
        expect(clash(n, d.id), n).toEqual([d.id]);
        expect(uncheckedAllergies([n]), n).toEqual([]);
      }
    }
  });
});

describe("uncheckedAllergies: what the check can't recognise", () => {
  it("names each one as it was recorded", () => {
    expect(uncheckedAllergies(["Penicillin", "Latex", "Peanuts", "Amoxicilin"])).toEqual(["Latex", "Peanuts", "Amoxicilin"]);
  });
  it("is quiet for a recognised allergy, whatever words are around it", () => {
    expect(uncheckedAllergies(["Penicillins", "Biogesic (rash)", "Allergic to Advil and Ponstan", "benzylpenicillin", "Co-amoxiclav"])).toEqual([]);
    expect(uncheckedAllergies([])).toEqual([]);
  });
  it("doesn't let a recognised name hide another beside it", () => {
    for (const a of ["Penicillin, sulfa", "Biogesic and cefalexin", "Rash"]) expect(uncheckedAllergies([a]), a).toEqual([a]);
  });
});

describe("allergyRefusal", () => {
  const bea = (...allergies: string[]) => ({ firstName: "Bea", allergies });
  const input = (drugId: string, details?: Record<string, string>) => ({ items: [{ drugId }], details });

  it("blocks a recognised clash, confirmed or not", () => {
    const words = "Bea is allergic to Paracetamol (recorded: Biogesic, Latex)";
    expect(allergyRefusal(bea("Biogesic", "Latex"), input(PARA))).toBe(words);
    expect(allergyRefusal(bea("Biogesic", "Latex"), input(PARA, allergiesChecked(["Biogesic", "Latex"])))).toBe(words);
  });
  it("holds an unrecognised allergy until someone confirms that same allergy was checked", () => {
    expect(allergyRefusal(bea("Latex"), input(PARA))).toContain("Latex");
    expect(allergyRefusal(bea("Latex"), input(PARA, { allergiesChecked: "" }))).toContain("Latex");
    expect(allergyRefusal(bea("Latex"), input(PARA, allergiesChecked(["Latex"])))).toBeUndefined();
    expect(allergyRefusal(bea("Latex", "Sulfa"), input(PARA, allergiesChecked(["Latex"])))).toContain("Sulfa"); // recorded since
  });
  it("lets a recognised, unrelated allergy and a child with none through, and ignores documents with no medicines", () => {
    expect(allergyRefusal(bea("Penicillin"), input(PARA))).toBeUndefined();
    expect(allergyRefusal(bea(), input(AMOX))).toBeUndefined();
    expect(allergyRefusal(bea("Latex"), {})).toBeUndefined();
  });
});

describe("allergyAnswer", () => {
  it("tells none known from never asked", () => {
    expect(allergyAnswer({ allergies: ["Latex", "Biogesic"] })).toBe("Latex, Biogesic");
    expect(allergyAnswer({ allergies: [], noKnownAllergies: true })).toBe("None known");
    expect(allergyAnswer({ allergies: [] })).toBe("Not asked yet");
  });
});
