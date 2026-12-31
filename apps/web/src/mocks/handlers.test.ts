import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { setupServer } from "msw/node";
import { z } from "zod";
import { addDays, addMonths, format, setHours, setMinutes, startOfDay, startOfMonth, subDays, subYears } from "date-fns";
import {
  Appointment,
  AppointmentRequest,
  ChartEntry,
  ClinicalNote,
  ClinicalPhoto,
  DemoAccounts,
  DuplicateMatch,
  DueItem,
  FinanceSummary,
  GrowthRecord,
  Invoice,
  Message,
  MessageTemplate,
  NoteTemplate,
  PATIENT_SEARCH_LIMIT,
  Patient,
  matchesSearch,
  Payment,
  PatientDocument,
  PatientHeaderSummary,
  PatientPage,
  PatientView,
  PlanItem,
  Procedure,
  Session,
  SessionUser,
  TodaySummary,
  Visit,
  accountSummary,
  deriveChart,
  dueBucket,
  findConflict,
  inStatusGroup,
  habitTimeline,
  invoiceBalance,
  invoiceTotal,
  IDEMPOTENCY_HEADER,
  IDEMPOTENCY_KEY_MISSING,
  IDEMPOTENCY_KEY_REUSED,
  depositBalance,
  isClosedWeekday,
  isMoneyIn,
  pesos,
  permissionScopeFor,
  PARENT_UPLOAD_LIMITS,
  parentUploadRefusal,
  STAFF_PHOTO_KEPT,
  planProgress,
  reminderSendAt,
  surfacesFor,
  type CreatePatientInput,
  type RegisterPatientInput,
} from "@pedia/shared";
import { api, ApiError } from "@/lib/api-client";
import { EARLY_NO_SHOW, PAST_START } from "@/features/appointments/booking";
import { ACCESS_RULES } from "./access";
import { accountById, db } from "./db";
import { handlers } from "./handlers";

/**
 * Exercises the handlers through the real api() client, so every response passes its shared schema.
 * Signed in through the session cookie, as the browser is (mocks/access.ts); admin unless a test says.
 */
const server = setupServer(...handlers);
const ADMIN = "demo.clinic_demo.staff_delacruz";
const signIn = (token: string | null) => vi.stubGlobal("document", { cookie: token ? `pd_session=${token}` : "" });
beforeAll(() => {
  signIn(ADMIN);
  server.listen({ onUnhandledFrame: "error" });
});
afterAll(() => {
  server.close();
  vi.unstubAllGlobals();
});

describe("clinic reference data", () => {
  it("serves the procedure catalog in the shared schema", async () => {
    const procedures = await api("/procedures", z.array(Procedure));
    expect(procedures.map((p) => p.code)).toEqual(expect.arrayContaining(["oral_exam", "extraction", "pulpotomy"]));
  });
});

const newPatient: RegisterPatientInput = {
  firstName: "Bea",
  lastName: "Mendoza",
  birthDate: "2020-07-02",
  sex: "female",
  address: "",
  guardians: [{ id: "g_mother", fullName: "Rosa Mendoza", relationship: "Mother", phone: "09171234567", isPrimary: true }],
  emergencyContact: { name: "", phone: "" },
  allergies: ["Latex"],
  medicalConditions: [],
  medications: [],
  alerts: [],
  dentalHistory: { previousClinic: "", notes: "" },
  privacyConsent: { guardianId: "g_mother", photos: true, reminders: true, confirmed: true },
};
/** Every POST carries a fresh Idempotency-Key (B8 E2); routes without one ignore it. `key` to send a chosen one. */
const send = (method: string, body: unknown, key: string = crypto.randomUUID()) =>
  ({ method, body: JSON.stringify(body), headers: { [IDEMPOTENCY_HEADER]: key } });
/**
 * Moves a test's booking back in time, so its hour has come: a no-show needs that (#7), and a booking can't be made in
 * the past (#6). A clock years ahead would outlive the demo session. Use a 2020 time no other case's booking uses.
 */
const startedAt = (id: string, startsAt: string) => {
  db.appointments.find((a) => a.id === id)!.startsAt = startsAt;
};

describe("patients", () => {
  it("finds a patient by child name, guardian name or guardian phone", async () => {
    const created = await api("/patients", Patient, send("POST", newPatient));
    for (const q of ["bea mend", "Rosa Mendoza", "0917 123 4567", "1234567", "Mendoza Rosa", "Bea R", "0917-123-4567"]) {
      const found = await api(`/patients?q=${encodeURIComponent(q)}`, z.array(Patient));
      expect(found.map((p) => p.id)).toContain(created.id);
    }
    const none = await api(`/patients?q=${encodeURIComponent("Bea Zz")}`, z.array(Patient));
    expect(none.map((p) => p.id)).not.toContain(created.id);
  });

  it("a search answers at most PATIENT_SEARCH_LIMIT children, by name", async () => {
    const every = (await api("/patients", z.array(Patient))).filter((p) => matchesSearch(p, "a", { phones: true })); // the directory isn't capped
    expect(every.length).toBeGreaterThan(PATIENT_SEARCH_LIMIT);
    expect((await api("/patients?q=a", z.array(Patient))).map((p) => p.id)).toEqual(every.slice(0, PATIENT_SEARCH_LIMIT).map((p) => p.id));
  });

  it("creates a patient that can be read back", async () => {
    const created = await api("/patients", Patient, send("POST", newPatient));
    expect(created.consents).toEqual([]);
    expect(await api(`/patients/${created.id}`, Patient)).toEqual(created);
  });

  it("records the medical answers, and refuses an answer that contradicts the lists", async () => {
    await expect(api("/patients", Patient, send("POST", { ...newPatient, noKnownAllergies: true }))).rejects.toMatchObject({ status: 400 });
    const created = await api("/patients", Patient, send("POST", { ...newPatient, noKnownAllergies: false, noKnownConditions: true }));
    expect(created).toMatchObject({ noKnownAllergies: false, noKnownConditions: true });
  });

  it("rejects a patient without exactly one primary guardian", async () => {
    const noPrimary = { ...newPatient, guardians: [{ ...newPatient.guardians[0], isPrimary: false }] };
    await expect(api("/patients", Patient, send("POST", noPrimary))).rejects.toMatchObject({ status: 400 });
  });

  it("updates the profile but keeps consents, and won't drop a guardian who consented", async () => {
    const created = await api("/patients", Patient, send("POST", newPatient));
    const consented = await api(
      `/patients/${created.id}/consents`,
      Patient,
      send("POST", { guardianId: "g_mother", scope: "extraction", date: "2026-10-02" }),
    );
    expect(consented.consents).toHaveLength(1);

    const updated = await api(`/patients/${created.id}`, Patient, send("PUT", { ...newPatient, allergies: [] }));
    expect(updated.allergies).toEqual([]);
    expect(updated.consents).toHaveLength(1);

    const father = { id: "g_father", fullName: "Jun Mendoza", relationship: "Father", phone: "09181234567", isPrimary: true };
    const err = await api(`/patients/${created.id}`, Patient, send("PUT", { ...newPatient, guardians: [father] })).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(409);
  });

  it("rejects a consent from someone who isn't this child's guardian", async () => {
    const created = await api("/patients", Patient, send("POST", newPatient));
    const consent = { guardianId: "g_stranger", scope: "extraction", date: "2026-10-02" };
    await expect(api(`/patients/${created.id}/consents`, Patient, send("POST", consent))).rejects.toMatchObject({
      status: 400,
    });
  });

  it("numbers new patients and tidies all-lower names", async () => {
    const a = await api("/patients", Patient, send("POST", { ...newPatient, firstName: "juan", lastName: "dela cruz" }));
    const b = await api("/patients", Patient, send("POST", newPatient));
    expect(a.firstName).toBe("Juan");
    expect(a.lastName).toBe("Dela Cruz");
    expect(Number(b.patientNo.slice(3))).toBe(Number(a.patientNo.slice(3)) + 1);
    const edited = await api(`/patients/${a.id}`, Patient, send("PUT", { ...newPatient, nickname: "Jun" }));
    expect(edited.patientNo).toBe(a.patientNo); // PUT never renumbers
  });

  it("quick-updates phone, nickname, tags and alerts, and the phone follows the guardian to siblings", async () => {
    const g = { ...newPatient.guardians[0], id: "g_quick" };
    const consent = { ...newPatient.privacyConsent, guardianId: g.id };
    const older = await api("/patients", Patient, send("POST", { ...newPatient, guardians: [g], privacyConsent: consent }));
    const younger = await api("/patients", Patient, send("POST", { ...newPatient, firstName: "Mia", guardians: [g], privacyConsent: consent }));
    const input = { phone: "09998887777", nickname: "Bebe", tags: ["Anxious"], alerts: ["Strong gag reflex"] };
    const updated = await api(`/patients/${older.id}`, Patient, send("PATCH", input));
    expect(updated).toMatchObject({ nickname: "Bebe", tags: ["Anxious"], alerts: ["Strong gag reflex"] });
    expect((await api(`/patients/${younger.id}`, Patient)).guardians[0].phone).toBe("09998887777");
  });

  it("copies a phone or email changed in the full edit (PUT) to siblings, so a resent invite goes to the new number (bot test #2)", async () => {
    const ana = { ...newPatient.guardians[0], id: "g_put_kin", phone: "09171110601", email: "ana@example.com" };
    const consent = { ...newPatient.privacyConsent, guardianId: ana.id };
    const ben = await api("/patients", Patient, send("POST", { ...newPatient, firstName: "Ben", guardians: [ana], privacyConsent: consent }));
    const bea = await api("/patients", Patient, send("POST", { ...newPatient, firstName: "Bea", guardians: [ana], privacyConsent: consent }));
    const { privacyConsent: _c, ...editable } = newPatient;
    await api(`/patients/${ben.id}`, Patient, send("PUT", { ...editable, firstName: "Ben", guardians: [{ ...ana, phone: "09171110611", email: "ana.new@example.com" }] }));
    expect((await api(`/patients/${bea.id}`, Patient)).guardians[0]).toMatchObject({ phone: "09171110611", email: "ana.new@example.com" });
    const found = await api("/patients?q=1110611", z.array(Patient));
    expect(found.map((p) => p.id)).toEqual(expect.arrayContaining([ben.id, bea.id]));
  });

  it("lets a dentist quick-update everything but the phone", async () => {
    const p = await api("/patients", Patient, send("POST", newPatient));
    signIn("demo.clinic_demo.staff_reyes");
    try {
      const ok = await api(`/patients/${p.id}`, PatientView, send("PATCH", { nickname: "Bebe", tags: [], alerts: [] }));
      expect(ok.nickname).toBe("Bebe");
      await expect(api(`/patients/${p.id}`, Patient, send("PATCH", { phone: "09998887777", tags: [], alerts: [] }))).rejects.toMatchObject({ status: 403 });
    } finally {
      signIn(ADMIN);
    }
  });

  it("refuses a computed label or a repeated tag", async () => {
    const p = await api("/patients", Patient, send("POST", newPatient));
    const base = { phone: "09171234567", tags: [], alerts: [] };
    await expect(api(`/patients/${p.id}`, Patient, send("PATCH", { ...base, tags: ["Balance due"] }))).rejects.toMatchObject({ status: 400 });
    await expect(api(`/patients/${p.id}`, Patient, send("PATCH", { ...base, tags: ["HMO", "hmo"] }))).rejects.toMatchObject({ status: 400 });
  });

  it("warns about a child already registered with the same name and birth date", async () => {
    await api("/patients", Patient, send("POST", newPatient));
    const q = new URLSearchParams({ firstName: "BEA", lastName: "mendoza", birthDate: newPatient.birthDate });
    const raw = await (await fetch(`${process.env.NEXT_PUBLIC_API_URL}/patient-duplicates?${q}`)).json();
    expect(raw.length).toBeGreaterThan(0);
    expect(JSON.stringify(raw)).not.toContain("09171234567"); // no phones in the match
    q.set("birthDate", "2019-01-01");
    expect(await api(`/patient-duplicates?${q}`, z.array(DuplicateMatch))).toEqual([]);
  });

  it("summarises number, last visit, balance and credit", async () => {
    const p = await api("/patients", Patient, send("POST", newPatient));
    const empty = await api(`/patients/${p.id}/summary`, PatientHeaderSummary);
    expect(empty).toEqual({ patientId: p.id, patientNo: p.patientNo, balance: 0, credit: 0, siblings: expect.any(Array) });
    const visit = await api(`/patients/${p.id}/visits`, Visit, send("POST", { dentistId: "staff_reyes" }));
    await api(`/visits/${visit.id}/complete`, Visit, { method: "POST" });
    expect((await api(`/patients/${p.id}/summary`, PatientHeaderSummary)).lastVisitOn).toBe(visit.date);
  });

  it("names siblings in the header summary, computed by the server, for a dentist too", async () => {
    const g = { ...newPatient.guardians[0], id: "g_header_sib", phone: "09175550101" };
    const consent = { ...newPatient.privacyConsent, guardianId: g.id };
    const older = await api("/patients", Patient, send("POST", { ...newPatient, firstName: "Ana", guardians: [g], privacyConsent: consent }));
    const younger = await api("/patients", Patient, send("POST", { ...newPatient, firstName: "Lia", guardians: [g], privacyConsent: consent }));
    signIn("demo.clinic_demo.staff_reyes");
    try {
      const s = await api(`/patients/${older.id}/summary`, PatientHeaderSummary);
      expect(s.siblings).toEqual([{ id: younger.id, firstName: "Lia" }]);
    } finally {
      signIn(ADMIN);
    }
  });

  const withContacts = {
    ...newPatient,
    address: "12 Mabini St, Quezon City",
    emergencyContact: { name: "Lola Mendoza", phone: "09180001111" },
    guardians: [{ ...newPatient.guardians[0], email: "rosa@example.com" }],
  };

  it("sends a dentist no guardian phone, email, emergency contact or address, from any patient endpoint", async () => {
    const p = await api("/patients", Patient, send("POST", withContacts));
    signIn("demo.clinic_demo.staff_reyes");
    try {
      const responses = [
        await api(`/patients/${p.id}`, PatientView),
        ...(await api(`/patients?q=${encodeURIComponent("Bea Mendoza")}`, z.array(PatientView))),
        await api(`/patients/${p.id}`, PatientView, send("PATCH", { nickname: "Bebe", tags: [], alerts: [] })),
        await api(`/patients/${p.id}/consents`, PatientView, send("POST", { guardianId: "g_mother", scope: "radiographs", date: "2026-10-04" })),
        await api("/patients", PatientView, send("POST", withContacts)), // even what they just typed
      ];
      expect(JSON.stringify(responses)).not.toMatch(/09171234567|09180001111|Mabini|example\.com|Lola/);
    } finally {
      signIn(ADMIN);
    }
    signIn("demo.clinic_demo.staff_cruz"); // front desk still gets everything, in the strict shape
    try {
      expect(await api(`/patients/${p.id}`, Patient)).toMatchObject({ address: withContacts.address, emergencyContact: withContacts.emergencyContact });
    } finally {
      signIn(ADMIN);
    }
  });

  it("keeps the stored contacts when a dentist saves a profile they were sent without them", async () => {
    const p = await api("/patients", Patient, send("POST", withContacts));
    signIn("demo.clinic_demo.staff_reyes");
    try {
      const seen = await api(`/patients/${p.id}`, PatientView);
      await api(`/patients/${p.id}`, PatientView, send("PUT", { ...seen, allergies: ["Latex", "Penicillin"] }));
      // Contacts sent anyway are stripped, not stored.
      const forged = { ...seen, allergies: ["Latex", "Penicillin"], address: "Elsewhere", guardians: seen.guardians.map((g) => ({ ...g, phone: "09990000000" })) };
      await api(`/patients/${p.id}`, PatientView, send("PUT", forged));
      // A new guardian needs a phone, which only front desk and admin can give.
      const uncle = { id: "g_uncle", fullName: "Tito Mendoza", relationship: "Uncle", isPrimary: false };
      await expect(api(`/patients/${p.id}`, PatientView, send("PUT", { ...seen, guardians: [...seen.guardians, uncle] }))).rejects.toMatchObject({ status: 403 });
    } finally {
      signIn(ADMIN);
    }
    const after = await api(`/patients/${p.id}`, Patient);
    expect(after.allergies).toEqual(["Latex", "Penicillin"]);
    expect(after).toMatchObject({ address: withContacts.address, emergencyContact: withContacts.emergencyContact });
    expect(after.guardians).toEqual([expect.objectContaining({ phone: "09171234567", email: "rosa@example.com" })]);
  });

  it("stores, serves and removes the child's photo", async () => {
    const p = await api("/patients", Patient, send("POST", newPatient));
    const body = new FormData();
    body.set("file", new Blob(["fake-jpeg"], { type: "image/jpeg" }));
    const withPhoto = await api(`/patients/${p.id}/photo`, Patient, { method: "PUT", body });
    expect(withPhoto.photoUpdatedAt).toBeDefined();
    const res = await fetch(`${process.env.NEXT_PUBLIC_API_URL}/patients/${p.id}/photo`);
    expect(res.headers.get("content-disposition")).toContain("mendoza-bea-photo.jpg");
    const removed = await api(`/patients/${p.id}/photo`, Patient, { method: "DELETE" });
    expect(removed.photoUpdatedAt).toBeUndefined();
    expect((await fetch(`${process.env.NEXT_PUBLIC_API_URL}/patients/${p.id}/photo`)).status).toBe(404);
  });
});

describe("patient list", () => {
  const today = format(new Date(), "yyyy-MM-dd");
  const page = (qs = "") => api(`/patient-summaries?today=${today}${qs}`, PatientPage);
  const everyRow = async (qs = "") => {
    const first = await page(`${qs}&pageSize=100`);
    return first.rows;
  };

  it("pages with a total, and clamps a page past the end", async () => {
    const p1 = await page("&pageSize=20");
    expect(p1.rows).toHaveLength(20);
    expect(p1.total).toBe(db.patients.length); // admin sees everyone; earlier tests added a few Beas
    const last = await page("&pageSize=20&page=99");
    expect(last.page).toBe(Math.ceil(p1.total / 20));
    expect(last.rows.length).toBeGreaterThan(0);
  });

  it("counts every filter, and each filter returns exactly its count", async () => {
    const { counts } = await page();
    for (const filter of ["needs_attention", "recent_visit", "balance_due", "recall_due"] as const) {
      expect((await page(`&filter=${filter}&pageSize=100`)).total, filter).toBe(counts[filter]);
      expect(counts[filter], filter).toBeGreaterThan(0);
      expect(counts[filter], filter).toBeLessThan(counts.all); // no label flags everyone
    }
  });

  it("balances agree with the financial dashboard: same patients, same total", async () => {
    const report = await api(`/reports/finance?today=${today}`, FinanceSummary);
    const owing = (await everyRow("&filter=balance_due")).map((r) => [r.id, r.balance] as const);
    expect(new Map(owing)).toEqual(new Map(report.outstanding.map((o) => [o.patientId, o.balance])));
  });

  it("recall due matches the /recall overdue and this-week items", async () => {
    const due = (await api("/due-items", z.array(DueItem))).filter((i) => ["overdue", "this_week"].includes(dueBucket(i.dueOn, today) ?? ""));
    const flagged = (await everyRow("&filter=recall_due")).map((r) => r.id).sort();
    expect(flagged).toEqual([...new Set(due.map((i) => i.patientId))].sort());
  });

  it("sorts by balance and by last visit, stable across pages", async () => {
    const byBalance = await everyRow("&sort=balance");
    expect(byBalance.map((r) => r.balance ?? 0)).toEqual([...byBalance.map((r) => r.balance ?? 0)].sort((a, b) => b - a));
    const p1 = await page("&sort=last_visit&pageSize=10");
    const p2 = await page("&sort=last_visit&pageSize=10&page=2");
    expect(new Set([...p1.rows, ...p2.rows].map((r) => r.id)).size).toBe(20); // no row on two pages
  });

  it("shows guardian phones to front desk, not to a dentist, and phone search only to front desk", async () => {
    const phone = db.patients[0].guardians[0].phone;
    signIn("demo.clinic_demo.staff_cruz");
    expect((await page()).rows.every((r) => r.guardianPhone)).toBe(true);
    expect((await page(`&q=${phone}`)).total).toBeGreaterThan(0);
    signIn("demo.clinic_demo.staff_reyes");
    expect((await page()).rows.some((r) => r.guardianPhone)).toBe(false);
    expect((await page(`&q=${phone}`)).total).toBe(0);
    signIn(ADMIN);
  });
});

describe("visits", () => {
  it("starts one visit at a time, lists it first, and completes it", async () => {
    const patient = await api("/patients", Patient, send("POST", newPatient));
    const visits = `/patients/${patient.id}/visits`;

    const visit = await api(visits, Visit, send("POST", { dentistId: "staff_reyes" }));
    expect(visit.status).toBe("in_progress");
    await expect(api(visits, Visit, send("POST", { dentistId: "staff_santos" }))).rejects.toMatchObject({ status: 409 });

    const done = await api(`/visits/${visit.id}/complete`, Visit, { method: "POST" });
    expect(done.status).toBe("completed");
    expect(done.completedAt).toBeDefined();

    const next = await api(visits, Visit, send("POST", { dentistId: "staff_santos" }));
    const listed = await api(visits, z.array(Visit));
    expect(listed.map((v) => v.id)).toEqual([next.id, visit.id]);
  });

  it("only lets a dentist run a visit", async () => {
    const patient = await api("/patients", Patient, send("POST", newPatient));
    await expect(
      api(`/patients/${patient.id}/visits`, Visit, send("POST", { dentistId: "staff_cruz" })),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("seeds only completed visits", async () => {
    const [first] = await api("/patients?q=", z.array(Patient));
    const seeded = await api(`/patients/${first.id}/visits`, z.array(Visit));
    expect(seeded.every((v) => v.status === "completed")).toBe(true);
  });
});

describe("chart", () => {
  it("records one finding on several teeth as one entry each, or none at all", async () => {
    const patient = await api("/patients", Patient, send("POST", newPatient));
    const chart = `/patients/${patient.id}/chart`;
    const visit = await api(`/patients/${patient.id}/visits`, Visit, send("POST", { dentistId: "staff_reyes" }));

    const rows = await api(`${chart}/batch`, z.array(ChartEntry), send("POST", { visitId: visit.id, teeth: [74, 84, 75], surfaces: ["O"], condition: "caries" }));
    expect(rows.map((e) => e.tooth)).toEqual([74, 84, 75]);
    const derived = deriveChart(await api(chart, z.array(ChartEntry)));
    expect([74, 84, 75].map((t) => derived.get(t)?.surfaces.O)).toEqual(["caries", "caries", "caries"]);

    // 85 is extracted: the whole batch is refused and 54 gets nothing.
    await api(chart, ChartEntry, send("POST", { visitId: visit.id, tooth: 85, surfaces: [], condition: "extracted" }));
    const before = (await api(chart, z.array(ChartEntry))).length;
    await expect(api(`${chart}/batch`, z.array(ChartEntry), send("POST", { visitId: visit.id, teeth: [54, 85], surfaces: [], condition: "sealant" }))).rejects.toMatchObject({ status: 409 });
    expect(await api(chart, z.array(ChartEntry))).toHaveLength(before);

    // 51 (front) has no occlusal surface, so O on 51 + 74 is refused.
    await expect(api(`${chart}/batch`, z.array(ChartEntry), send("POST", { visitId: visit.id, teeth: [51, 74], surfaces: ["O"], condition: "caries" }))).rejects.toMatchObject({ status: 400 });
  });

  it("serves seeded entries in the shared schema, on surfaces the tooth has", async () => {
    const patients = await api("/patients?q=", z.array(Patient));
    const charts = await Promise.all(patients.map((p) => api(`/patients/${p.id}/chart`, z.array(ChartEntry))));
    const entries = charts.flat();
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.every((e) => e.surfaces.every((s) => surfacesFor(e.tooth).includes(s)))).toBe(true);
  });

  it("records caries on 74-O, restores it in a later visit, and keeps both in history", async () => {
    const patient = await api("/patients", Patient, send("POST", newPatient));
    const chart = `/patients/${patient.id}/chart`;
    const visits = `/patients/${patient.id}/visits`;

    const first = await api(visits, Visit, send("POST", { dentistId: "staff_reyes" }));
    await api(chart, ChartEntry, send("POST", { visitId: first.id, tooth: 74, surfaces: ["O"], condition: "caries" }));
    await api(`/visits/${first.id}/complete`, Visit, { method: "POST" });
    const late = { visitId: first.id, tooth: 74, surfaces: ["O"], condition: "restored" };
    await expect(api(chart, ChartEntry, send("POST", late))).rejects.toMatchObject({ status: 409 });

    const second = await api(visits, Visit, send("POST", { dentistId: "staff_santos" }));
    const restored = await api(chart, ChartEntry, send("POST", { ...late, visitId: second.id }));
    expect(restored.recordedBy).toBe("staff_santos");

    const tooth = deriveChart(await api(chart, z.array(ChartEntry))).get(74);
    expect(tooth?.surfaces.O).toBe("restored");
    expect(tooth?.history.map((e) => [e.visitId, e.condition])).toEqual([
      [first.id, "caries"],
      [second.id, "restored"],
    ]);
  });

  it("corrects an entry once, never in place, and rejects impossible findings", async () => {
    const patient = await api("/patients", Patient, send("POST", newPatient));
    const chart = `/patients/${patient.id}/chart`;
    const visit = await api(`/patients/${patient.id}/visits`, Visit, send("POST", { dentistId: "staff_reyes" }));
    const wrong = await api(chart, ChartEntry, send("POST", { visitId: visit.id, tooth: 51, surfaces: ["M"], condition: "caries" }));

    const fix = { visitId: visit.id, tooth: 51, surfaces: ["M"], condition: "sound", supersedes: wrong.id };
    await api(chart, ChartEntry, send("POST", fix));
    await expect(api(chart, ChartEntry, send("POST", fix))).rejects.toMatchObject({ status: 409 });
    await expect(api(chart, ChartEntry, send("POST", { ...fix, tooth: 52 }))).rejects.toMatchObject({ status: 400 });

    const entries = await api(chart, z.array(ChartEntry));
    expect(entries.find((e) => e.id === wrong.id)?.condition).toBe("caries"); // the original is untouched
    expect(deriveChart(entries).get(51)?.surfaces.M).toBe("sound");

    const extraction = { visitId: visit.id, tooth: 85, surfaces: [], condition: "extracted" };
    const extracted = await api(chart, ChartEntry, send("POST", extraction));
    const onGone = { visitId: visit.id, tooth: 85, surfaces: ["O"], condition: "caries" };
    const goneErr = await api(chart, ChartEntry, send("POST", onGone)).catch((e: ApiError) => e);
    expect(goneErr).toMatchObject({ status: 409 });
    expect((goneErr as ApiError).message).toMatch(/extracted or missing/);
    await api(chart, ChartEntry, send("POST", { ...extraction, condition: "sound", supersedes: extracted.id }));
    await api(chart, ChartEntry, send("POST", onGone)); // once the extraction is corrected, the tooth is charted again

    const noSuchSurface = { visitId: visit.id, tooth: 51, surfaces: ["O"], condition: "caries" };
    await expect(api(chart, ChartEntry, send("POST", noSuchSurface))).rejects.toMatchObject({ status: 400 });
    const extractedSurface = { visitId: visit.id, tooth: 51, surfaces: ["M"], condition: "extracted" };
    await expect(api(chart, ChartEntry, send("POST", extractedSurface))).rejects.toMatchObject({ status: 400 });
  });
});

describe("notes", () => {
  it("has exactly one template per catalog procedure, so every plan item can be completed", async () => {
    const templates = await api("/note-templates", z.array(NoteTemplate));
    const codes = (await api("/procedures", z.array(Procedure))).map((p) => p.code);
    expect(templates.map((t) => t.procedure).sort()).toEqual([...codes].sort());
  });

  it("signs a pulpotomy note, after which it is read-only", async () => {
    const patient = await api("/patients", Patient, send("POST", newPatient));
    const visit = await api(`/patients/${patient.id}/visits`, Visit, send("POST", { dentistId: "staff_reyes" }));
    const draft = {
      visitId: visit.id,
      templateId: "tpl_pulpotomy",
      values: { teeth: [84], medicament: "MTA", hemostasis: true },
      behavior: ["anxious", "needs_parent"],
    };
    const note = await api(`/patients/${patient.id}/notes`, ClinicalNote, send("POST", draft));
    expect(note.authorId).toBe("staff_reyes");
    expect(note.signedAt).toBeUndefined();

    const edited = { values: { ...draft.values, medicament: "Biodentine" }, behavior: ["cooperative"] };
    expect((await api(`/notes/${note.id}`, ClinicalNote, send("PUT", edited))).values.medicament).toBe("Biodentine");

    const signed = await api(`/notes/${note.id}/sign`, ClinicalNote, { method: "POST" });
    expect(signed.signedAt).toBeDefined();
    await expect(api(`/notes/${note.id}`, ClinicalNote, send("PUT", edited))).rejects.toMatchObject({ status: 409 });
    await expect(api(`/notes/${note.id}/sign`, ClinicalNote, { method: "POST" })).rejects.toMatchObject({ status: 409 });
  });

  it("explains a rejected note in words, not raw JSON", async () => {
    const patient = await api("/patients", Patient, send("POST", newPatient));
    const visit = await api(`/patients/${patient.id}/visits`, Visit, send("POST", { dentistId: "staff_reyes" }));
    const bad = { visitId: visit.id, templateId: "tpl_pulpotomy", values: { teeth: [] }, behavior: [] };
    const err = await api(`/patients/${patient.id}/notes`, ClinicalNote, send("POST", bad)).catch((e: ApiError) => e);
    expect((err as ApiError).message).toBe("Pick at least one tooth. Choose medicament");
  });

  it("rejects values that don't fit the template", async () => {
    const patient = await api("/patients", Patient, send("POST", newPatient));
    const visit = await api(`/patients/${patient.id}/visits`, Visit, send("POST", { dentistId: "staff_reyes" }));
    const bad = { visitId: visit.id, templateId: "tpl_pulpotomy", values: { teeth: [], medicament: "MTA" }, behavior: [] };
    await expect(api(`/patients/${patient.id}/notes`, ClinicalNote, send("POST", bad))).rejects.toMatchObject({ status: 400 });
  });
});

describe("growth", () => {
  it("shows a habit recorded at one visit and stopped at a later one", async () => {
    const patient = await api("/patients", Patient, send("POST", newPatient));
    const visits = `/patients/${patient.id}/visits`;
    const first = await api(visits, Visit, send("POST", { dentistId: "staff_reyes" }));
    const thumb = { habit: "thumb_sucking", startedOn: "2023-06-01" };
    await api(`/visits/${first.id}/growth`, GrowthRecord, send("PUT", { habits: [thumb, { habit: "pacifier" }] }));
    // Re-saving the same visit replaces its record
    await api(`/visits/${first.id}/growth`, GrowthRecord, send("PUT", { habits: [thumb] }));
    await api(`/visits/${first.id}/complete`, Visit, { method: "POST" });
    await expect(api(`/visits/${first.id}/growth`, GrowthRecord, send("PUT", { habits: [] }))).rejects.toMatchObject({ status: 409 });

    const second = await api(visits, Visit, send("POST", { dentistId: "staff_reyes" }));
    await api(`/visits/${second.id}/growth`, GrowthRecord, send("PUT", { habits: [{ ...thumb, stoppedOn: "2026-09-20" }], speech: "Lisps on /s/" }));

    const records = await api(`/patients/${patient.id}/growth`, z.array(GrowthRecord));
    expect(records.map((r) => r.visitId)).toEqual([first.id, second.id]);
    expect(habitTimeline(records)).toEqual([
      { habit: "thumb_sucking", startedOn: "2023-06-01", stoppedOn: "2026-09-20", visitIds: [first.id, second.id] },
    ]);
  });

  it("rejects a habit that stopped before it started", async () => {
    const patient = await api("/patients", Patient, send("POST", newPatient));
    const visit = await api(`/patients/${patient.id}/visits`, Visit, send("POST", { dentistId: "staff_reyes" }));
    const bad = { habits: [{ habit: "bruxism", startedOn: "2026-05-01", stoppedOn: "2026-01-01" }] };
    await expect(api(`/visits/${visit.id}/growth`, GrowthRecord, send("PUT", bad))).rejects.toMatchObject({ status: 400 });
  });
});

describe("treatment plan", () => {
  it("seeds the spec's example plan at 3 of 6 done", async () => {
    const patients = await api("/patients?q=", z.array(Patient));
    const plans = await Promise.all(patients.map((p) => api(`/patients/${p.id}/plan`, z.array(PlanItem))));
    const example = plans.find((items) => items.length === 6)!;
    expect(example.map((i) => [i.procedureCode, i.tooth])).toEqual([
      ["prophylaxis", undefined],
      ["fluoride", undefined],
      ["restoration", 51],
      ["restoration", 74],
      ["restoration", 84],
      ["follow_up", undefined],
    ]);
    expect(planProgress(example)).toEqual({ done: 3, total: 6 });
    expect(example.filter((i) => i.status === "done").every((i) => i.completedNoteId)).toBe(true);
  });

  it("completes the matching items when a note is signed, and only then", async () => {
    const patient = await api("/patients", Patient, send("POST", newPatient));
    const plan = `/patients/${patient.id}/plan`;
    const add = (procedureCode: string, tooth?: number) => api(plan, PlanItem, send("POST", { procedureCode, tooth, fee: 200000 }));
    const [r74, r84, pulp] = [await add("restoration", 74), await add("restoration", 84), await add("pulpotomy", 75)];
    await expect(add("restoration")).rejects.toMatchObject({ status: 400 }); // per-tooth procedure needs a tooth

    await expect(api(`/plan-items/${r74.id}`, PlanItem, send("PATCH", { status: "done" }))).rejects.toMatchObject({ status: 400 });
    expect((await api(`/plan-items/${r84.id}`, PlanItem, send("PATCH", { status: "in_progress" }))).status).toBe("in_progress");

    const visit = await api(`/patients/${patient.id}/visits`, Visit, send("POST", { dentistId: "staff_reyes" }));
    const values = { teeth: [74, 84], material: "Composite" };
    const note = await api(`/patients/${patient.id}/notes`, ClinicalNote, send("POST", { visitId: visit.id, templateId: "tpl_restoration", values, behavior: [] }));
    expect((await api(plan, z.array(PlanItem))).every((i) => i.status !== "done")).toBe(true); // a draft completes nothing

    await api(`/notes/${note.id}/sign`, ClinicalNote, { method: "POST" });
    const items = await api(plan, z.array(PlanItem));
    const byId = (id: string) => items.find((i) => i.id === id)!;
    expect(byId(r74.id)).toMatchObject({ status: "done", completedVisitId: visit.id, completedNoteId: note.id });
    expect(byId(r84.id).status).toBe("done");
    expect(byId(pulp.id).status).toBe("planned");
    await expect(api(`/plan-items/${r74.id}`, PlanItem, send("PATCH", { status: "planned" }))).rejects.toMatchObject({ status: 409 });
  });

  it("plans a chart finding for its own child and tooth, once per procedure (#28)", async () => {
    const patient = await api("/patients", Patient, send("POST", newPatient));
    const visit = await api(`/patients/${patient.id}/visits`, Visit, send("POST", { dentistId: "staff_reyes" }));
    const finding = await api(`/patients/${patient.id}/chart`, ChartEntry, send("POST", { visitId: visit.id, tooth: 74, surfaces: ["O"], condition: "caries" }));
    const add = (patientId: string, over: object = {}) =>
      api(`/patients/${patientId}/plan`, PlanItem, send("POST", { procedureCode: "restoration", tooth: 74, fee: 1, sourceChartEntryId: finding.id, ...over }));
    const first = await add(patient.id);
    await expect(add(patient.id)).rejects.toMatchObject({ status: 409, message: "Restoration for this finding is already on the plan" });
    await add(patient.id, { procedureCode: "pulpotomy" }); // another procedure for the same finding
    await expect(add(patient.id, { tooth: 75 })).rejects.toMatchObject({ status: 400, message: "This finding is on tooth 74" });
    await expect(add(patient.id, { sourceChartEntryId: "entry_x" })).rejects.toMatchObject({ status: 400, message: "Unknown chart finding" });
    const other = await api("/patients", Patient, send("POST", newPatient));
    await expect(add(other.id)).rejects.toMatchObject({ status: 400, message: "Unknown chart finding" });
    await api(`/plan-items/${first.id}`, PlanItem, send("PATCH", { status: "declined" }));
    await add(patient.id); // a declined item can be planned again
  });

  it("plans no work on a tooth the chart records as extracted (#28)", async () => {
    const patient = await api("/patients", Patient, send("POST", newPatient));
    const visit = await api(`/patients/${patient.id}/visits`, Visit, send("POST", { dentistId: "staff_reyes" }));
    await api(`/patients/${patient.id}/chart`, ChartEntry, send("POST", { visitId: visit.id, tooth: 74, surfaces: [], condition: "extracted" }));
    const add = (body: object) => api(`/patients/${patient.id}/plan`, PlanItem, send("POST", { fee: 1, ...body }));
    await expect(add({ procedureCode: "restoration", tooth: 74 })).rejects.toMatchObject({ status: 409, message: "Tooth 74 is recorded as extracted or missing" });
    await add({ procedureCode: "restoration", tooth: 75 });
    await add({ procedureCode: "fluoride" }); // whole-mouth work is unaffected
  });

  it("completes a follow-up item with a signed follow-up note", async () => {
    const patient = await api("/patients", Patient, send("POST", newPatient));
    const item = await api(`/patients/${patient.id}/plan`, PlanItem, send("POST", { procedureCode: "follow_up", fee: 50000 }));
    const visit = await api(`/patients/${patient.id}/visits`, Visit, send("POST", { dentistId: "staff_reyes" }));
    const body = { visitId: visit.id, templateId: "tpl_follow_up", values: { healing: "Satisfactory" }, behavior: [] };
    const note = await api(`/patients/${patient.id}/notes`, ClinicalNote, send("POST", body));
    await api(`/notes/${note.id}/sign`, ClinicalNote, { method: "POST" });
    const [done] = await api(`/patients/${patient.id}/plan`, z.array(PlanItem));
    expect(done).toMatchObject({ id: item.id, status: "done", completedNoteId: note.id });
  });
});

describe("appointments", () => {
  // Far from the seeded fortnight around today, so only this test's bookings can clash.
  const slot = { dentistId: "staff_reyes", chairId: "chair_3", startsAt: "2030-01-07T01:00:00.000Z", durationMin: 30, reason: "Check-up" };
  const status = (id: string, body: unknown) => api(`/appointments/${id}/status`, Appointment, send("POST", body));

  it("refuses a booking outside clinic hours or on a closed day, and a move there", async () => {
    const patient = await api("/patients", Patient, send("POST", newPatient));
    const early = { ...slot, patientId: patient.id, startsAt: "2030-01-14T23:15:00.000Z" }; // Tue 07:15 Manila
    await expect(api("/appointments", Appointment, send("POST", early))).rejects.toMatchObject({ status: 400 });
    const sunday = { ...slot, patientId: patient.id, startsAt: "2030-01-13T01:00:00.000Z" }; // Sun 9:00
    await expect(api("/appointments", Appointment, send("POST", sunday))).rejects.toMatchObject({ status: 400 });
    const late = { ...slot, patientId: patient.id, startsAt: "2030-01-15T09:45:00.000Z", durationMin: 30 }; // 17:45–18:15
    await expect(api("/appointments", Appointment, send("POST", late))).rejects.toMatchObject({ status: 400 });

    const booked = await api("/appointments", Appointment, send("POST", { ...slot, patientId: patient.id, startsAt: "2030-01-15T01:00:00.000Z" }));
    await expect(api(`/appointments/${booked.id}`, Appointment, send("PUT", { ...slot, startsAt: "2030-01-13T01:00:00.000Z" }))).rejects.toMatchObject({ status: 400 });
  });

  it("books, refuses a double-booking, moves, checks in, and finishes through the visit", async () => {
    const patient = await api("/patients", Patient, send("POST", newPatient));
    const booked = await api("/appointments", Appointment, send("POST", { ...slot, patientId: patient.id }));
    expect(booked.status).toBe("booked");

    const clash = { ...slot, patientId: patient.id, chairId: "chair_1", startsAt: "2030-01-07T01:15:00.000Z" };
    await expect(api("/appointments", Appointment, send("POST", clash))).rejects.toMatchObject({ status: 409 });

    const moved = await api(`/appointments/${booked.id}`, Appointment, send("PUT", { ...slot, startsAt: "2030-01-07T02:00:00.000Z" }));
    expect(moved.startsAt).toBe("2030-01-07T02:00:00.000Z");
    await api("/appointments", Appointment, send("POST", clash)); // the old slot is free now

    await status(booked.id, { status: "confirmed" });
    await status(booked.id, { status: "arrived" });
    const visit = await api(`/patients/${patient.id}/visits`, Visit, send("POST", { dentistId: "staff_reyes", appointmentId: booked.id }));
    const seated = await api(`/patients/${patient.id}/appointments`, z.array(Appointment));
    expect(seated.find((a) => a.id === booked.id)?.status).toBe("in_chair");

    await api(`/visits/${visit.id}/complete`, Visit, { method: "POST" });
    const finished = await api(`/patients/${patient.id}/appointments`, z.array(Appointment));
    expect(finished.find((a) => a.id === booked.id)?.status).toBe("done");
  });

  it("records a no-show, needs a reason to cancel, and frees both slots", async () => {
    const patient = await api("/patients", Patient, send("POST", newPatient));
    const first = await api("/appointments", Appointment, send("POST", { ...slot, patientId: patient.id, startsAt: "2030-02-04T01:00:00.000Z" }));
    await expect(status(first.id, { status: "no_show" })).rejects.toMatchObject({ status: 409, message: EARLY_NO_SHOW }); // #7
    startedAt(first.id, "2020-02-04T01:00:00.000Z");
    expect((await status(first.id, { status: "no_show" })).status).toBe("no_show");
    await expect(status(first.id, { status: "arrived" })).rejects.toMatchObject({ status: 409 });

    const second = await api("/appointments", Appointment, send("POST", { ...slot, patientId: patient.id, startsAt: "2030-02-04T01:00:00.000Z" }));
    await expect(status(second.id, { status: "cancelled" })).rejects.toMatchObject({ status: 400 });
    expect((await status(second.id, { status: "cancelled", cancelReason: "Fever" })).cancelReason).toBe("Fever");
  });

  it("won't start a visit from an appointment that hasn't checked in", async () => {
    const patient = await api("/patients", Patient, send("POST", newPatient));
    const booked = await api("/appointments", Appointment, send("POST", { ...slot, patientId: patient.id, startsAt: "2030-03-04T01:00:00.000Z" }));
    await expect(
      api(`/patients/${patient.id}/visits`, Visit, send("POST", { dentistId: "staff_reyes", appointmentId: booked.id })),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("books from now to five years ahead, and checks only a new time on a move (#6)", async () => {
    const patient = await api("/patients", Patient, send("POST", newPatient));
    for (const startsAt of ["2020-01-07T01:00:00.000Z", "9999-01-04T01:00:00.000Z"]) {
      await expect(api("/appointments", Appointment, send("POST", { ...slot, patientId: patient.id, startsAt }))).rejects.toMatchObject({ status: 400 });
    }
    const booked = await api("/appointments", Appointment, send("POST", { ...slot, patientId: patient.id, startsAt: "2030-03-05T01:00:00.000Z" }));
    await expect(api(`/appointments/${booked.id}`, Appointment, send("PUT", { ...slot, startsAt: "2020-01-07T01:00:00.000Z" }))).rejects.toMatchObject({ status: 400, message: PAST_START });
    // Its hour has come: a new chair at the same time is still a change the desk can make.
    startedAt(booked.id, "2020-03-05T01:00:00.000Z");
    expect((await api(`/appointments/${booked.id}`, Appointment, send("PUT", { ...slot, chairId: "chair_2", startsAt: "2020-03-05T01:00:00.000Z" }))).chairId).toBe("chair_2");
  });

  it("needs a known procedure and follow-up rule (#28)", async () => {
    const patient = await api("/patients", Patient, send("POST", newPatient));
    const at = { ...slot, patientId: patient.id, startsAt: "2030-03-06T01:00:00.000Z" };
    await expect(api("/appointments", Appointment, send("POST", { ...at, procedureCode: "nope" }))).rejects.toMatchObject({ status: 400, message: "Unknown procedure" });
    await expect(api("/appointments", Appointment, send("POST", { ...at, sourceRuleId: "nope" }))).rejects.toMatchObject({ status: 400, message: "Unknown follow-up rule" });
    await api("/appointments", Appointment, send("POST", { ...at, procedureCode: "extraction", sourceRuleId: "extraction" }));
  });

  it("seeds a schedule with no double-bookings", async () => {
    const all = await api("/appointments", z.array(Appointment));
    const seeded = all.filter((a) => !/^20[23]0/.test(a.startsAt)); // not the cases' own (2030, or moved back to 2020)
    expect(seeded.length).toBeGreaterThan(50);
    expect(seeded.filter((a) => findConflict(a, seeded))).toEqual([]);
  });
});

describe("photos", () => {
  const upload = (patientId: string, meta: unknown, file: Blob = new Blob(["fake-jpeg"], { type: "image/jpeg" })) => {
    const body = new FormData();
    body.set("file", file);
    body.set("meta", JSON.stringify(meta));
    return api(`/patients/${patientId}/photos`, ClinicalPhoto, { method: "POST", body });
  };
  const meta = { type: "intraoral", tooth: 74, takenOn: "2026-10-02", caption: "" };

  it("stores before and after photos of a tooth and serves the files back", async () => {
    const patient = await api("/patients", Patient, send("POST", newPatient));
    const before = await upload(patient.id, { ...meta, stage: "before" });
    const after = await upload(patient.id, { ...meta, stage: "after", takenOn: "2026-10-09" });

    const listed = await api(`/patients/${patient.id}/photos`, z.array(ClinicalPhoto));
    expect(listed.map((p) => p.id)).toEqual([after.id, before.id]);

    const res = await fetch(`${process.env.NEXT_PUBLIC_API_URL}/photos/${before.id}/file`);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(await res.text()).toBe("fake-jpeg");
  });

  it("rejects non-images, invalid teeth and another patient's visit", async () => {
    const patient = await api("/patients", Patient, send("POST", newPatient));
    const other = await api("/patients", Patient, send("POST", newPatient));
    const otherVisit = await api(`/patients/${other.id}/visits`, Visit, send("POST", { dentistId: "staff_reyes" }));

    await expect(upload(patient.id, meta, new Blob(["x"], { type: "text/plain" }))).rejects.toMatchObject({ status: 400 });
    await expect(upload(patient.id, { ...meta, tooth: 19 })).rejects.toMatchObject({ status: 400 });
    await expect(upload(patient.id, { ...meta, visitId: otherVisit.id })).rejects.toMatchObject({ status: 400 });
  });

  it("serves the seeded photo record with real files", async () => {
    const seeded = db.photos.filter((p) => p.id.startsWith("photo_seed_"));
    expect(seeded).toHaveLength(4);
    const res = await fetch(`${process.env.NEXT_PUBLIC_API_URL}/photos/photo_seed_1/file`);
    expect([res.status, res.headers.get("content-type")]).toEqual([200, "image/png"]);
    expect(new Uint8Array(await res.arrayBuffer()).slice(0, 4)).toEqual(new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
    const listed = await api(`/patients/${seeded[0]!.patientId}/photos`, z.array(ClinicalPhoto));
    expect(listed.map((p) => p.id)).toEqual(expect.arrayContaining(seeded.map((p) => p.id)));
  });

  it("takes a PDF for a medical document and serves it as a .pdf, but not as a clinical photo", async () => {
    const patient = await api("/patients", Patient, send("POST", newPatient));
    const pdf = new Blob(["%PDF-1.4"], { type: "application/pdf" });
    const doc = await upload(patient.id, { type: "document", takenOn: "2026-10-02", caption: "Lab result" }, pdf);
    expect(doc.contentType).toBe("application/pdf");
    const res = await fetch(`${process.env.NEXT_PUBLIC_API_URL}/photos/${doc.id}/file`);
    expect(res.headers.get("content-disposition")).toMatch(/^inline; filename=".+\.pdf"$/);
    const saved = await fetch(`${process.env.NEXT_PUBLIC_API_URL}/photos/${doc.id}/file?download=1`);
    expect(saved.headers.get("content-disposition")).toMatch(/^attachment; filename=".+\.pdf"$/);
    await expect(upload(patient.id, meta, pdf)).rejects.toMatchObject({ status: 400 });
  });
});

describe("follow-ups and recalls", () => {
  const day = (offset: number) => format(addDays(new Date(), offset), "yyyy-MM-dd"); // local, like visits/mocks.ts

  it("makes an extraction signed today due in 7 days, and booking it takes it off the list", async () => {
    const patient = await api("/patients", Patient, send("POST", newPatient));
    const visit = await api(`/patients/${patient.id}/visits`, Visit, send("POST", { dentistId: "staff_reyes" }));
    const body = { visitId: visit.id, templateId: "tpl_extraction", values: { teeth: [75], reason: "Abscess" }, behavior: [] };
    const note = await api(`/patients/${patient.id}/notes`, ClinicalNote, send("POST", body));
    const listed = async () => (await api("/due-items", z.array(DueItem))).filter((i) => i.patientId === patient.id);
    expect(await listed()).toEqual([]); // a draft makes nothing due

    await api(`/notes/${note.id}/sign`, ClinicalNote, { method: "POST" });
    const [due] = await listed();
    expect(due).toMatchObject({ ruleId: "extraction", kind: "follow_up", dueOn: day(7), sourceNoteId: note.id, dentistId: "staff_reyes" });
    expect(dueBucket(due.dueOn, day(0))).toBe("this_week");

    // Far from the seeded fortnight around today, so nothing else can clash.
    const booking = { patientId: patient.id, dentistId: "staff_reyes", chairId: "chair_3", startsAt: "2030-02-04T01:00:00.000Z", durationMin: 15, reason: "Follow-up after extraction", sourceRuleId: "extraction" };
    const booked = await api("/appointments", Appointment, send("POST", booking));
    expect(await listed()).toEqual([]);

    await api(`/appointments/${booked.id}/status`, Appointment, send("POST", { status: "cancelled", cancelReason: "Parent asked to move it" }));
    expect((await listed()).map((i) => i.id)).toEqual([due.id]); // a cancelled booking puts it back
  });

  it("seeds one routine recall per patient, from their latest signed exam, 3-monthly at high caries risk", async () => {
    const items = (await api("/due-items", z.array(DueItem))).filter((i) => i.id.startsWith("due_"));
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((i) => ["routine", "routine_high_risk"].includes(i.ruleId) && i.kind === "recall")).toBe(true);
    expect(new Set(items.map((i) => i.patientId)).size).toBe(items.length);
  });

  it("makes a high-risk exam due in 3 months and replaces the open 6-month recall", async () => {
    const patient = await api("/patients", Patient, send("POST", newPatient));
    const exam = async (caries_risk: string) => {
      const visit = await api(`/patients/${patient.id}/visits`, Visit, send("POST", { dentistId: "staff_reyes" }));
      const values = { oral_hygiene: "Good", plaque: "Mild", caries_risk, facial_asymmetry: false, lymph: false, trismus: false };
      const note = await api(`/patients/${patient.id}/notes`, ClinicalNote, send("POST", { visitId: visit.id, templateId: "tpl_oral_exam", values, behavior: [] }));
      await api(`/notes/${note.id}/sign`, ClinicalNote, { method: "POST" });
      await api(`/visits/${visit.id}/complete`, Visit, { method: "POST" });
    };
    const open = async () => (await api("/due-items", z.array(DueItem))).filter((i) => i.patientId === patient.id);
    await exam("Low");
    expect((await open()).map((i) => i.ruleId)).toEqual(["routine"]);
    await exam("High");
    const [item, ...rest] = await open();
    expect(rest).toEqual([]);
    expect(item).toMatchObject({ ruleId: "routine_high_risk", dueOn: format(addMonths(new Date(), 3), "yyyy-MM-dd") });
  });
});

describe("parent messages", () => {
  const booking = { dentistId: "staff_reyes", chairId: "chair_3", startsAt: "2030-04-01T01:00:00.000Z", durationMin: 30, reason: "Check-up" };
  const messagesFor = (patientId: string) => api(`/messages?patientId=${patientId}`, z.array(Message));
  const byKind = (rows: Message[], kind: Message["kind"]) => rows.filter((m) => m.kind === kind);

  it("queues a confirmation and a reminder with the child's name filled in when an appointment is booked", async () => {
    const patient = await api("/patients", Patient, send("POST", newPatient));
    const appt = await api("/appointments", Appointment, send("POST", { ...booking, patientId: patient.id }));
    const rows = await messagesFor(patient.id);

    const [confirmation] = byKind(rows, "appointment_confirmation");
    const [reminder] = byKind(rows, "appointment_reminder");
    for (const m of [confirmation, reminder]) {
      expect(m).toMatchObject({ status: "queued", appointmentId: appt.id, to: "09171234567", recipientName: "Rosa Mendoza" });
      expect(m!.body).toContain("Bea");
      expect(m!.body).not.toMatch(/\{\w+\}/); // every placeholder filled
    }
    expect(reminder!.sendAt).toBe(reminderSendAt(appt.startsAt)); // 9 AM the day before
    expect(byKind(rows, "pre_treatment")).toEqual([]); // a checkup needs no preparation
  });

  it("queues pre-treatment instructions when an extraction is booked, and withdraws them on cancel", async () => {
    const patient = await api("/patients", Patient, send("POST", newPatient));
    const appt = await api("/appointments", Appointment, send("POST", { ...booking, patientId: patient.id, procedureCode: "extraction", startsAt: "2030-04-04T01:00:00.000Z" }));
    const pre = async () => byKind(await messagesFor(patient.id), "pre_treatment").find((m) => m.appointmentId === appt.id);
    expect(await pre()).toMatchObject({ status: "queued", sendAt: reminderSendAt(appt.startsAt) });
    await api(`/appointments/${appt.id}/status`, Appointment, send("POST", { status: "cancelled", cancelReason: "Moved abroad" }));
    expect((await pre())?.status).toBe("cancelled");
  });

  it("re-queues pre-treatment instructions when an extraction is moved, and withdraws them on a no-show", async () => {
    const patient = await api("/patients", Patient, send("POST", newPatient));
    const extraction = { ...booking, patientId: patient.id, procedureCode: "extraction", startsAt: "2030-04-05T01:00:00.000Z" };
    const appt = await api("/appointments", Appointment, send("POST", extraction));
    const pre = async () => byKind(await messagesFor(patient.id), "pre_treatment");
    const moved = await api(`/appointments/${appt.id}`, Appointment, send("PUT", { ...extraction, startsAt: "2030-04-08T01:00:00.000Z" }));
    const afterMove = await pre();
    expect(afterMove.map((m) => m.status).sort()).toEqual(["cancelled", "queued"]);
    expect(afterMove.find((m) => m.status === "queued")?.sendAt).toBe(reminderSendAt(moved.startsAt));

    startedAt(appt.id, "2020-04-08T01:00:00.000Z");
    await api(`/appointments/${appt.id}/status`, Appointment, send("POST", { status: "no_show" }));
    expect((await pre()).every((m) => m.status === "cancelled")).toBe(true);
  });

  it("withdraws the old reminder on a reschedule, and on a no-show queues a missed-appointment message", async () => {
    const patient = await api("/patients", Patient, send("POST", newPatient));
    const appt = await api("/appointments", Appointment, send("POST", { ...booking, patientId: patient.id, startsAt: "2030-04-02T01:00:00.000Z" }));
    await api(`/appointments/${appt.id}`, Appointment, send("PUT", { ...booking, startsAt: "2030-04-02T03:00:00.000Z" }));
    let reminders = byKind(await messagesFor(patient.id), "appointment_reminder");
    expect(reminders.map((m) => m.status).sort()).toEqual(["cancelled", "queued"]);

    startedAt(appt.id, "2020-04-02T03:00:00.000Z");
    await api(`/appointments/${appt.id}/status`, Appointment, send("POST", { status: "no_show" }));
    const rows = await messagesFor(patient.id);
    reminders = byKind(rows, "appointment_reminder");
    expect(reminders.every((m) => m.status === "cancelled")).toBe(true);
    expect(byKind(rows, "missed_appointment")).toHaveLength(1);
  });

  it("queues post-extraction instructions when the note is signed, and a recall message from the due list once", async () => {
    const patient = await api("/patients", Patient, send("POST", newPatient));
    const visit = await api(`/patients/${patient.id}/visits`, Visit, send("POST", { dentistId: "staff_reyes" }));
    const body = { visitId: visit.id, templateId: "tpl_extraction", values: { teeth: [75], reason: "Abscess" }, behavior: [] };
    const note = await api(`/patients/${patient.id}/notes`, ClinicalNote, send("POST", body));
    expect(byKind(await messagesFor(patient.id), "post_extraction")).toEqual([]); // a draft sends nothing

    await api(`/notes/${note.id}/sign`, ClinicalNote, { method: "POST" });
    const [instructions] = byKind(await messagesFor(patient.id), "post_extraction");
    expect(instructions).toMatchObject({ noteId: note.id, status: "queued" });
    expect(instructions!.body).toContain("Bea");

    const [due] = (await api("/due-items", z.array(DueItem))).filter((i) => i.patientId === patient.id);
    const reminder = await api(`/due-items/${due!.id}/message`, Message, { method: "POST" });
    expect(reminder).toMatchObject({ kind: "follow_up_reminder", dueItemId: due!.id });
    await expect(api(`/due-items/${due!.id}/message`, Message, { method: "POST" })).rejects.toMatchObject({ status: 409 });
  });

  it("greets a child on their birthday once", async () => {
    const birthDate = format(subYears(new Date(), 5), "yyyy-MM-dd");
    const patient = await api("/patients", Patient, send("POST", { ...newPatient, birthDate }));
    await messagesFor(patient.id); // opening the log runs the daily job
    expect(byKind(await messagesFor(patient.id), "birthday")).toHaveLength(1);
  });

  it("refuses an unknown placeholder, and later messages use the edited template", async () => {
    const path = "/message-templates/appointment_confirmation";
    const original = (await api("/message-templates", z.array(MessageTemplate))).find((t) => t.kind === "appointment_confirmation")!;
    await expect(api(path, MessageTemplate, send("PUT", { body: "See you, {child_nmae}!" }))).rejects.toMatchObject({ status: 400 });
    await api(path, MessageTemplate, send("PUT", { body: "See you {date}, {child_first_name}!" }));

    const patient = await api("/patients", Patient, send("POST", newPatient));
    await api("/appointments", Appointment, send("POST", { ...booking, patientId: patient.id, startsAt: "2030-04-03T01:00:00.000Z" }));
    const [confirmation] = byKind(await messagesFor(patient.id), "appointment_confirmation");
    expect(confirmation!.body).toMatch(/^See you .+, Bea!$/);
    await api(path, MessageTemplate, send("PUT", { body: original.body })); // leave the default for later tests
  });

  it("holds a text booked at 9 PM until 8 AM the next morning", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const ninePm = new Date();
    ninePm.setHours(21, 0, 0, 0); // today: a clock years ahead would outlive the demo session
    vi.setSystemTime(ninePm);
    try {
      const patient = await api("/patients", Patient, send("POST", newPatient));
      await api("/appointments", Appointment, send("POST", { ...booking, patientId: patient.id, startsAt: "2030-04-09T01:00:00.000Z" }));
      const [confirmation] = byKind(await messagesFor(patient.id), "appointment_confirmation");
      const eightAm = new Date(ninePm);
      eightAm.setDate(eightAm.getDate() + 1);
      eightAm.setHours(8);
      expect(confirmation!.sendAt).toBe(eightAm.toISOString());
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends care instructions right away when the note is signed at 9 PM", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const ninePm = new Date();
    ninePm.setHours(21, 0, 0, 0);
    vi.setSystemTime(ninePm);
    try {
      const patient = await api("/patients", Patient, send("POST", newPatient));
      const visit = await api(`/patients/${patient.id}/visits`, Visit, send("POST", { dentistId: "staff_reyes" }));
      const body = { visitId: visit.id, templateId: "tpl_extraction", values: { teeth: [75], reason: "Abscess" }, behavior: [] };
      const note = await api(`/patients/${patient.id}/notes`, ClinicalNote, send("POST", body));
      await api(`/notes/${note.id}/sign`, ClinicalNote, { method: "POST" });
      const [care] = byKind(await messagesFor(patient.id), "post_extraction");
      expect(care).toMatchObject({ status: "queued", sendAt: ninePm.toISOString() });
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails a text at once when the guardian's phone isn't a mobile", async () => {
    const landline = { ...newPatient, guardians: [{ ...newPatient.guardians[0]!, phone: "0281234567" }] };
    const patient = await api("/patients", Patient, send("POST", landline));
    await api("/appointments", Appointment, send("POST", { ...booking, patientId: patient.id, startsAt: "2030-04-08T01:00:00.000Z" }));
    for (const m of await messagesFor(patient.id)) expect(m).toMatchObject({ status: "failed", failureReason: "No phone number" });
  });

  it("pages the log newest first, a limit at a time after the last one shown (BotC-9)", async () => {
    const all = await api("/messages", z.array(Message));
    const first = await api("/messages?limit=3", z.array(Message));
    expect(first).toEqual(all.slice(0, 3));
    expect(await api(`/messages?limit=3&before=${first[2]!.id}`, z.array(Message))).toEqual(all.slice(3, 6));
    const failed = (await api("/messages?status=failed", z.array(Message))).slice(0, 2);
    expect(await api("/messages?status=failed&limit=2", z.array(Message))).toEqual(failed);
    expect(await api("/messages?limit=3&before=msg_unknown", z.array(Message))).toEqual([]);
    expect(await api("/messages?limit=0", z.array(Message))).toHaveLength(all.length); // a bad limit: the whole list
  });

  it("seeds a log whose messages are all filled in", async () => {
    const rows = await api("/messages", z.array(Message));
    const seeded = rows.filter((m) => m.id.startsWith("msg_"));
    expect(seeded.length).toBeGreaterThan(0);
    expect(seeded.every((m) => !/\{\w+\}/.test(m.body))).toBe(true);
  });
});

describe("today at a glance", () => {
  const today = format(new Date(), "yyyy-MM-dd");
  const summary = () => api(`/reports/today?today=${today}`, TodaySummary);

  it("counts agree with the calendar for today, group by group", async () => {
    const from = startOfDay(new Date()).toISOString();
    const to = addDays(startOfDay(new Date()), 1).toISOString();
    const appts = await api(`/appointments?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`, z.array(Appointment));
    const s = await summary();
    expect(s.counts.total).toBe(appts.length);
    expect(s.counts.waiting).toBe(appts.filter((a) => inStatusGroup("waiting", a.status)).length);
    expect(s.counts.done).toBe(appts.filter((a) => inStatusGroup("done", a.status)).length);
    expect(s.counts.missed).toBe(appts.filter((a) => inStatusGroup("missed", a.status)).length);
    expect(s.appointments.map((a) => a.id).sort()).toEqual(appts.map((a) => a.id).sort());
  });

  it("counts the same pending requests the requests card lists", async () => {
    const pending = await api("/appointment-requests?status=pending", z.array(AppointmentRequest));
    expect((await summary()).counts.requests).toBe(pending.length);
    expect(pending.length).toBeGreaterThan(0); // the roster seeds two
  });

  it("is the same on a second load", async () => {
    expect(await summary()).toEqual(await summary());
  });

  it("sends a birthday greeting once, and the daily job doesn't send another", async () => {
    const birthDate = format(subYears(new Date(), 7), "yyyy-MM-dd");
    const patient = await api("/patients", Patient, send("POST", { ...newPatient, birthDate }));
    const listed = async () => (await summary()).birthdays.find((b) => b.patientId === patient.id);
    const before = await listed();
    expect(before?.turning).toBe(7);
    expect(before?.greeting).toBeUndefined(); // not greeted yet: JSON drops the key, so the button shows

    const sent = await api(`/patients/${patient.id}/birthday-greeting`, Message, { method: "POST" });
    expect(sent).toMatchObject({ kind: "birthday", status: "queued", to: "09171234567" });
    expect((await listed())?.greeting).toBe("queued");
    await expect(api(`/patients/${patient.id}/birthday-greeting`, Message, { method: "POST" })).rejects.toMatchObject({ status: 409 });

    const log = await api(`/messages?patientId=${patient.id}`, z.array(Message)); // runs the daily job
    expect(log.filter((m) => m.kind === "birthday")).toHaveLength(1);
  });

  it("refuses a greeting on any other day", async () => {
    const patient = await api("/patients", Patient, send("POST", newPatient)); // born 2020-07-02
    if (format(new Date(), "MM-dd") === "07-02") return;
    await expect(api(`/patients/${patient.id}/birthday-greeting`, Message, { method: "POST" })).rejects.toMatchObject({ status: 409 });
  });

  it("never greets a child born this year, by hand or by the daily job (BotC-10)", async () => {
    const baby = await api("/patients", Patient, send("POST", { ...newPatient, birthDate: format(new Date(), "yyyy-MM-dd") }));
    await expect(api(`/patients/${baby.id}/birthday-greeting`, Message, { method: "POST" })).rejects.toMatchObject({ status: 409 });
    const log = await api(`/messages?patientId=${baby.id}`, z.array(Message)); // runs the daily job
    expect(log.filter((m) => m.kind === "birthday")).toEqual([]);
  });
});

describe("financial dashboard", () => {
  // Runs before describe("billing"), so every payment in the db is still a seeded one.
  const today = format(new Date(), "yyyy-MM-dd");
  const day = (iso: string) => format(new Date(iso), "yyyy-MM-dd");
  const total = (rows: { amount: number }[]) => rows.reduce((s, r) => s + r.amount, 0);
  const report = () => api(`/reports/finance?today=${today}`, FinanceSummary);

  it("refuses far-off days with the range they must be in (bot report #24)", async () => {
    for (const path of ["/reports/finance", "/reports/today"]) {
      for (const day of ["0001-01-01", "1900-01-01", "9999-12-31"]) {
        await expect(api(`${path}?today=${day}`, z.unknown())).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/^today must be a day from 2000-01-01 to \d{4}-12-31$/) });
      }
      await expect(api(`${path}?today=2026-02-30`, z.unknown())).rejects.toMatchObject({ status: 400, message: "today must be YYYY-MM-DD" });
    }
  });

  it("totals match the sum of seeded payments", async () => {
    expect(db.payments.length).toBeGreaterThan(0);
    expect(db.payments.every((p) => p.id.startsWith("pay_seed_"))).toBe(true); // nothing but the seed yet
    const s = await report();
    const since = (from: string) => total(db.payments.filter((p) => day(p.receivedAt) >= from && day(p.receivedAt) <= today));

    expect(total(s.byMonth)).toBe(total(db.payments)); // every seeded payment is within the last 6 months
    expect(s.collected.today).toBe(since(today));
    expect(s.collected.month).toBe(since(format(startOfMonth(new Date()), "yyyy-MM-dd")));
    expect(total(s.byDay)).toBe(since(format(subDays(new Date(), 13), "yyyy-MM-dd")));
    expect(total(s.byMethod)).toBe(s.collected.month);

    const balances = [...new Set(db.invoices.map((i) => i.patientId))].map((id) =>
      accountSummary(db.invoices.filter((i) => i.patientId === id), db.payments).balance,
    );
    expect(s.outstandingTotal).toBe(balances.filter((b) => b > 0).reduce((a, b) => a + b, 0));
    expect(s.outstandingTotal).toBeGreaterThan(0); // every fifth seeded invoice is half-paid
  });

  it("lists an appointment as unpaid until its invoice is paid", async () => {
    const patient = await api("/patients", Patient, send("POST", newPatient));
    // The last open day before today, after the seeded day: in clinic hours, in the past, inside the 30-day window.
    let day = subDays(startOfDay(new Date()), 1);
    const imus = db.branches.find((b) => b.id === "branch_imus")!.openingHours;
    while (isClosedWeekday(day, imus)) day = subDays(day, 1);
    const startsAt = setMinutes(setHours(day, 17), 30).toISOString();
    // A booking can't be made in the past (#6): book a free future slot, then move it back to that day.
    const appt = await api("/appointments", Appointment, send("POST", { patientId: patient.id, dentistId: "staff_reyes", chairId: "chair_3", startsAt: "2030-05-06T09:30:00.000Z", durationMin: 15, reason: "Fluoride application" }));
    startedAt(appt.id, startsAt);
    await api(`/appointments/${appt.id}/status`, Appointment, send("POST", { status: "confirmed" }));
    await api(`/appointments/${appt.id}/status`, Appointment, send("POST", { status: "arrived" }));
    await api(`/patients/${patient.id}/plan`, PlanItem, send("POST", { procedureCode: "fluoride", fee: pesos(800) }));
    const visit = await api(`/patients/${patient.id}/visits`, Visit, send("POST", { dentistId: "staff_reyes", appointmentId: appt.id }));
    const note = await api(`/patients/${patient.id}/notes`, ClinicalNote, send("POST", { visitId: visit.id, templateId: "tpl_fluoride", values: { agent: "5% NaF varnish", teeth: [] }, behavior: [] }));
    await api(`/notes/${note.id}/sign`, ClinicalNote, { method: "POST" });
    await api(`/visits/${visit.id}/complete`, Visit, { method: "POST" });

    const unpaid = async () => (await report()).unpaidAppointments.find((a) => a.appointmentId === appt.id);
    expect(await unpaid()).toMatchObject({ appointmentId: appt.id }); // done, not billed
    expect((await unpaid())?.invoiceId).toBeUndefined();

    const [item] = await api(`/patients/${patient.id}/plan`, z.array(PlanItem));
    const invoice = await api(`/patients/${patient.id}/invoices`, Invoice, send("POST", { planItemIds: [item.id] }));
    expect(invoice.appointmentId).toBe(appt.id); // derived from the visit, not sent by the client
    expect(await unpaid()).toMatchObject({ invoiceId: invoice.id, balance: pesos(800) });

    // Voided, it no longer bills the appointment or counts in revenue (B8 decision 2); billed again, it does.
    const fluoride = async () => (await report()).revenueByProcedure.find((r) => r.procedureCode === "fluoride")?.count ?? 0;
    const before = await fluoride();
    await api(`/invoices/${invoice.id}/void`, Invoice, send("POST", { reason: "Billed the wrong discount" }));
    expect((await unpaid())?.invoiceId).toBeUndefined();
    expect(await fluoride()).toBe(before - 1);
    const rebilled = await api(`/patients/${patient.id}/invoices`, Invoice, send("POST", { planItemIds: [item.id] }));
    expect(await unpaid()).toMatchObject({ invoiceId: rebilled.id, balance: pesos(800) });

    await api(`/invoices/${rebilled.id}/payments`, Payment, send("POST", { amount: pesos(800), method: "cash", receivedBy: "staff_cruz" }));
    expect(await unpaid()).toBeUndefined();
  });
});

describe("billing", () => {
  /** A patient whose plan items are all done, completed by signing notes in one visit. */
  async function patientWithDoneItems(plan: [string, number?][], notes: [string, Record<string, unknown>][]) {
    const fee = Object.fromEntries((await api("/procedures", z.array(Procedure))).map((p) => [p.code, p.fee]));
    const patient = await api("/patients", Patient, send("POST", newPatient));
    for (const [procedureCode, tooth] of plan) {
      await api(`/patients/${patient.id}/plan`, PlanItem, send("POST", { procedureCode, tooth, fee: fee[procedureCode] }));
    }
    const visit = await api(`/patients/${patient.id}/visits`, Visit, send("POST", { dentistId: "staff_reyes" }));
    for (const [templateId, values] of notes) {
      const note = await api(`/patients/${patient.id}/notes`, ClinicalNote, send("POST", { visitId: visit.id, templateId, values, behavior: [] }));
      await api(`/notes/${note.id}/sign`, ClinicalNote, { method: "POST" });
    }
    const items = await api(`/patients/${patient.id}/plan`, z.array(PlanItem));
    expect(items.every((i) => i.status === "done")).toBe(true);
    return { patient, items };
  }

  it("reproduces the spec's ₱8,500 total, ₱5,000 paid, ₱3,500 balance with invoiceBalance", async () => {
    const { patient, items } = await patientWithDoneItems(
      [["prophylaxis"], ["fluoride"], ["restoration", 51], ["restoration", 74], ["restoration", 84], ["follow_up"]],
      [
        ["tpl_prophylaxis", { method: "Rubber cup and paste" }],
        ["tpl_fluoride", { agent: "5% NaF varnish", teeth: [] }],
        ["tpl_restoration", { teeth: [51, 74, 84], material: "Composite" }],
        ["tpl_follow_up", { healing: "Satisfactory" }],
      ],
    );
    const invoices = `/patients/${patient.id}/invoices`;
    const invoice = await api(invoices, Invoice, send("POST", { planItemIds: items.map((i) => i.id) }));
    expect(invoiceTotal(invoice)).toBe(pesos(8500));
    expect(invoice.lines.map((l) => l.planItemId)).toEqual(items.map((i) => i.id));
    await expect(api(invoices, Invoice, send("POST", { planItemIds: [items[0].id] }))).rejects.toMatchObject({ status: 409 }); // billed once

    const pay = (body: object) => api(`/invoices/${invoice.id}/payments`, Payment, send("POST", { receivedBy: "staff_cruz", ...body }));
    await expect(pay({ amount: pesos(9000), method: "cash" })).rejects.toMatchObject({ status: 409 }); // more than the balance
    await expect(pay({ amount: pesos(2000), method: "gcash" })).rejects.toMatchObject({ status: 400 }); // no reference number
    await pay({ amount: pesos(3000), method: "cash" });
    const second = await pay({ amount: pesos(2000), method: "gcash", referenceNo: "1012 345 678" });
    expect(second.receiptNo).toMatch(/^AR-\d{6}$/);

    const payments = await api(`/patients/${patient.id}/payments`, z.array(Payment));
    expect(invoiceBalance(invoice, payments)).toBe(pesos(3500));
    expect(accountSummary([invoice], payments)).toEqual({ total: pesos(8500), paid: pesos(5000), balance: pesos(3500) });
  });

  it("applies a discount, records a refund as a negative payment, and lists the day's collections", async () => {
    const { patient, items } = await patientWithDoneItems([["fluoride"]], [["tpl_fluoride", { agent: "5% NaF varnish", teeth: [] }]]);
    const invoices = `/patients/${patient.id}/invoices`;
    await expect(api(invoices, Invoice, send("POST", { planItemIds: [items[0].id], discount: pesos(900) }))).rejects.toMatchObject({ status: 400 });
    const invoice = await api(invoices, Invoice, send("POST", { planItemIds: [items[0].id], discount: pesos(100) }));
    expect(invoiceTotal(invoice)).toBe(pesos(700));

    const pay = (body: object) => api(`/invoices/${invoice.id}/payments`, Payment, send("POST", { receivedBy: "staff_cruz", method: "cash", ...body }));
    await pay({ amount: pesos(700) });
    await expect(pay({ amount: -pesos(200) })).rejects.toMatchObject({ status: 400 }); // a refund needs a reason
    const refund = await pay({ amount: -pesos(200), note: "Parent overpaid at the counter" });
    await expect(pay({ amount: -pesos(600) })).rejects.toMatchObject({ status: 400 }); // still no reason
    await expect(pay({ amount: -pesos(600), note: "Too much" })).rejects.toMatchObject({ status: 409 }); // only ₱500 left paid

    const payments = await api(`/patients/${patient.id}/payments`, z.array(Payment));
    expect(invoiceBalance(invoice, payments)).toBe(pesos(200));
    const today = await api(`/payments?date=${format(new Date(), "yyyy-MM-dd")}`, z.array(Payment));
    expect(today.map((p) => p.id)).toContain(refund.id);
  });

  it("holds a deposit, applies part of it to an invoice as a transfer, and moves it back", async () => {
    const patient = await api("/patients", Patient, send("POST", newPatient));
    const deposit = (body: object) => api(`/patients/${patient.id}/deposits`, Payment, send("POST", { method: "cash", receivedBy: "staff_cruz", ...body }));
    const held = async () => depositBalance(await api(`/patients/${patient.id}/payments`, z.array(Payment)), patient.id);

    const paid = await deposit({ amount: pesos(1000) });
    expect(paid.invoiceId).toBeUndefined();
    expect(paid.receiptNo).toMatch(/^AR-\d{6}$/);
    await expect(deposit({ amount: -pesos(1500), note: "Too much" })).rejects.toMatchObject({ status: 409 });
    await deposit({ amount: -pesos(200), note: "Parent changed plans" });
    expect(await held()).toBe(pesos(800));

    // A ₱800 invoice from a signed fluoride note.
    await api(`/patients/${patient.id}/plan`, PlanItem, send("POST", { procedureCode: "fluoride", fee: pesos(800) }));
    const visit = await api(`/patients/${patient.id}/visits`, Visit, send("POST", { dentistId: "staff_reyes" }));
    const note = await api(`/patients/${patient.id}/notes`, ClinicalNote, send("POST", { visitId: visit.id, templateId: "tpl_fluoride", values: { agent: "5% NaF varnish", teeth: [] }, behavior: [] }));
    await api(`/notes/${note.id}/sign`, ClinicalNote, { method: "POST" });
    const [item] = await api(`/patients/${patient.id}/plan`, z.array(PlanItem));
    const invoice = await api(`/patients/${patient.id}/invoices`, Invoice, send("POST", { planItemIds: [item.id] }));
    const apply = (amount: number) => api(`/invoices/${invoice.id}/apply-credit`, Payment, send("POST", { amount, receivedBy: "staff_cruz" }));
    const balance = async () => invoiceBalance(invoice, await api(`/patients/${patient.id}/payments`, z.array(Payment)));

    await expect(apply(pesos(900))).rejects.toMatchObject({ status: 409 }); // more than the ₱800 held
    const applied = await apply(pesos(600));
    expect(applied).toMatchObject({ method: "account_credit", invoiceId: invoice.id, receiptNo: expect.stringMatching(/^CR-/) });
    expect(await balance()).toBe(pesos(200));
    expect(await held()).toBe(pesos(200));
    await expect(apply(pesos(300))).rejects.toMatchObject({ status: 409 }); // only ₱200 held
    await apply(-pesos(600));
    expect(await balance()).toBe(pesos(800));
    expect(await held()).toBe(pesos(800));

    // The day's collections count the real money (₱1,000 in, ₱200 out), never the transfers.
    const day = await api(`/payments?date=${format(new Date(), "yyyy-MM-dd")}`, z.array(Payment));
    const mine = day.filter((p) => p.patientId === patient.id);
    expect(mine.filter(isMoneyIn).reduce((s, p) => s + p.amount, 0)).toBe(pesos(800));

    // With ₱1,300 held, ₱900 is still refused: it is more than the ₱800 invoice balance.
    await deposit({ amount: pesos(500) });
    await expect(apply(pesos(900))).rejects.toMatchObject({ status: 409 });
    expect(await balance()).toBe(pesos(800));
  });

  /** A ₱800 bill from a signed fluoride note, for a new patient. */
  async function fluorideBill() {
    const { patient, items } = await patientWithDoneItems([["fluoride"]], [["tpl_fluoride", { agent: "5% NaF varnish", teeth: [] }]]);
    const invoice = await api(`/patients/${patient.id}/invoices`, Invoice, send("POST", { planItemIds: [items[0].id] }));
    return { patient, items, invoice };
  }
  /** Runs `fn` as the front desk, then signs the admin back in. */
  async function asFrontDesk<T>(fn: () => Promise<T>): Promise<T> {
    signIn("demo.clinic_demo.staff_cruz");
    try { return await fn(); } finally { signIn(ADMIN); }
  }
  const words = (res: Promise<unknown>) => res.then(() => undefined, (e: ApiError) => [e.status, e.message]);

  it("lets only the Owner or an admin refund; front desk still takes payments, deposits and moves credit (B8 decision 3)", async () => {
    const { patient, invoice } = await fluorideBill();
    const pay = (body: object) => api(`/invoices/${invoice.id}/payments`, Payment, send("POST", { receivedBy: "staff_cruz", method: "cash", ...body }));
    const deposit = (body: object) => api(`/patients/${patient.id}/deposits`, Payment, send("POST", { receivedBy: "staff_cruz", method: "cash", ...body }));
    const refused = [403, "Only the Owner or an admin can record a refund"];
    await asFrontDesk(async () => {
      await pay({ amount: pesos(700) });
      expect(await words(pay({ amount: -pesos(200), note: "Overpaid" }))).toEqual(refused);
      await deposit({ amount: pesos(500) });
      expect(await words(deposit({ amount: -pesos(100), note: "Changed plans" }))).toEqual(refused);
    });
    await pay({ amount: -pesos(200), note: "Overpaid" });
    await deposit({ amount: -pesos(100), note: "Changed plans" });
    // Moving deposit credit isn't a refund: front desk applies and returns it.
    const apply = (amount: number) => api(`/invoices/${invoice.id}/apply-credit`, Payment, send("POST", { amount, receivedBy: "staff_cruz" }));
    await asFrontDesk(async () => {
      await apply(pesos(200));
      await apply(-pesos(200));
    });
  });

  it("voids a bill made by mistake, with a reason, and bills its treatments again (B8 decision 2)", async () => {
    const { patient, items, invoice } = await fluorideBill();
    const voidIt = (body: object, id = invoice.id) => api(`/invoices/${id}/void`, Invoice, send("POST", body));
    expect(await asFrontDesk(() => words(voidIt({ reason: "Wrong child" })))).toEqual([403, "You don't have access to this"]);
    expect((await words(voidIt({ reason: " " })))?.[0]).toBe(400);
    expect(await words(voidIt({ reason: "Wrong child" }, "nope"))).toEqual([404, "Invoice not found"]);
    const voided = await voidIt({ reason: "Wrong child" });
    expect(voided.voided).toMatchObject({ by: "staff_delacruz", reason: "Wrong child" });
    expect(await words(voidIt({ reason: "Again" }))).toEqual([409, "This bill is already voided"]);
    const pay = api(`/invoices/${invoice.id}/payments`, Payment, send("POST", { receivedBy: "staff_cruz", method: "cash", amount: pesos(100) }));
    expect(await words(pay)).toEqual([409, "This bill was voided"]);
    expect(await words(api(`/invoices/${invoice.id}/apply-credit`, Payment, send("POST", { amount: pesos(100), receivedBy: "staff_cruz" })))).toEqual([409, "This bill was voided"]);
    expect((await api(`/patients/${patient.id}/invoices`, z.array(Invoice))).map((i) => i.id)).toContain(invoice.id); // still on record
    const again = await api(`/patients/${patient.id}/invoices`, Invoice, send("POST", { planItemIds: [items[0].id] }));
    const payments = await api(`/patients/${patient.id}/payments`, z.array(Payment));
    expect(accountSummary(await api(`/patients/${patient.id}/invoices`, z.array(Invoice)), payments).balance).toBe(invoiceTotal(again));
  });

  it("voids a bill once everything paid or applied on it was given back, and keeps every payment (2026-12-31)", async () => {
    const { patient, items, invoice } = await fluorideBill();
    const total = invoiceTotal(invoice);
    const pay = (amount: number, note?: string) => api(`/invoices/${invoice.id}/payments`, Payment, send("POST", { receivedBy: "staff_cruz", method: "cash", amount, note }));
    const credit = (amount: number) => api(`/invoices/${invoice.id}/apply-credit`, Payment, send("POST", { amount, receivedBy: "staff_cruz" }));
    const voidIt = () => words(api(`/invoices/${invoice.id}/void`, Invoice, send("POST", { reason: "Treatment not done" })));
    const refused = [409, "Give back everything paid or applied on this bill before voiding it"];
    const rows = () => api(`/patients/${patient.id}/payments`, z.array(Payment));
    const standing = async () => {
      const f = await api("/reports/finance", FinanceSummary);
      return { owes: f.outstanding.some((o) => o.patientId === patient.id), collected: f.collected.today, billed: f.revenueByProcedure.find((r) => r.procedureCode === "fluoride")?.amount ?? 0 };
    };
    await api(`/patients/${patient.id}/deposits`, Payment, send("POST", { receivedBy: "staff_cruz", method: "cash", amount: pesos(200) }));
    await credit(pesos(200));
    await pay(total - pesos(200));
    expect(await voidIt()).toEqual(refused); // paid in full
    await pay(-pesos(100), "Part of it back");
    expect(await voidIt()).toEqual(refused); // part refund
    await pay(-(total - pesos(300)), "The rest back");
    expect(await voidIt()).toEqual(refused); // the deposit is still applied
    await credit(-pesos(200));
    const [before, history] = [await standing(), await rows()];
    expect(before.owes).toBe(true);
    expect(await asFrontDesk(voidIt)).toEqual([403, "You don't have access to this"]);
    expect(await voidIt()).toBeUndefined();
    expect(await rows()).toEqual(history); // append-only: every payment, refund and deposit move stays
    expect(await standing()).toEqual({ owes: false, collected: before.collected, billed: before.billed - total });
    expect(depositBalance(history, patient.id)).toBe(pesos(200)); // the family still holds its deposit
    const again = await api(`/patients/${patient.id}/invoices`, Invoice, send("POST", { planItemIds: [items[0].id] }));
    expect(invoiceBalance(again, history)).toBe(total);
  });

  it("voids nothing while the clinic is paused: its staff are signed out (2026-12-31)", async () => {
    const { invoice } = await fluorideBill();
    const voidIt = () => api(`/invoices/${invoice.id}/void`, Invoice, send("POST", { reason: "Not done" }));
    const account = accountById("clinic_demo")!;
    account.status = "suspended";
    try {
      expect((await words(voidIt()))?.[0]).toBe(401);
    } finally {
      account.status = "active";
    }
    expect((await voidIt()).voided?.reason).toBe("Not done"); // open again, it can
  });

  it("records a request once per Idempotency-Key, and refuses the key for a different request (B8 E2)", async () => {
    const { patient, invoice } = await fluorideBill();
    const path = `${process.env.NEXT_PUBLIC_API_URL}/invoices/${invoice.id}/payments`;
    const body = { receivedBy: "staff_cruz", method: "cash", amount: pesos(100) };
    const noKey = await fetch(path, { method: "POST", body: JSON.stringify(body) });
    expect([noKey.status, await noKey.text()]).toEqual([400, IDEMPOTENCY_KEY_MISSING]);
    const key = crypto.randomUUID();
    const first = await fetch(path, send("POST", body, key));
    const second = await fetch(path, send("POST", body, key));
    expect([first.status, second.status, second.headers.get("Idempotent-Replayed")]).toEqual([201, 201, "true"]);
    expect((await second.json()).receiptNo).toBe((await first.json()).receiptNo);
    expect((await api(`/patients/${patient.id}/payments`, z.array(Payment))).filter((p) => p.invoiceId === invoice.id)).toHaveLength(1);
    const reused = await fetch(path, send("POST", { ...body, amount: pesos(200) }, key));
    expect([reused.status, await reused.text()]).toEqual([422, IDEMPOTENCY_KEY_REUSED]);
    // A refusal isn't kept: the key is still free for a valid request.
    const other = crypto.randomUUID();
    expect((await fetch(path, send("POST", { ...body, amount: pesos(9000) }, other))).status).toBe(409);
    expect((await fetch(path, send("POST", body, other))).status).toBe(201);
  });

  it("hides a voided bill from the family, not from staff (B8 question 3)", async () => {
    const guardianId = db.patients.find((p) => p.id === "patient_sibling")!.guardians[0]!.id;
    await api("/patients/patient_sibling/plan", PlanItem, send("POST", { procedureCode: "fluoride", fee: pesos(800) }));
    const visit = await api("/patients/patient_sibling/visits", Visit, send("POST", { dentistId: "staff_reyes" }));
    const note = await api("/patients/patient_sibling/notes", ClinicalNote, send("POST", { visitId: visit.id, templateId: "tpl_fluoride", values: { agent: "5% NaF varnish", teeth: [] }, behavior: [] }));
    await api(`/notes/${note.id}/sign`, ClinicalNote, { method: "POST" });
    await api(`/visits/${visit.id}/complete`, Visit, { method: "POST" });
    const item = (await api("/patients/patient_sibling/plan", z.array(PlanItem))).find((i) => i.completedNoteId === note.id)!;
    const bill = await api("/patients/patient_sibling/invoices", Invoice, send("POST", { planItemIds: [item.id] }));
    await api(`/invoices/${bill.id}/void`, Invoice, send("POST", { reason: "Wrong child" }));
    expect((await api("/patients/patient_sibling/invoices", z.array(Invoice))).map((i) => i.id)).toContain(bill.id);
    signIn(`demo.clinic_demo.guardian.${guardianId}`);
    try {
      expect((await api("/patients/patient_sibling/invoices", z.array(Invoice))).map((i) => i.id)).not.toContain(bill.id);
    } finally {
      signIn(ADMIN);
    }
  });

  it("numbers deposit credit receipts without a gap, one number per application", async () => {
    const { patient, invoice } = await fluorideBill();
    await api(`/patients/${patient.id}/deposits`, Payment, send("POST", { receivedBy: "staff_cruz", method: "cash", amount: pesos(500) }));
    const apply = (amount: number) => api(`/invoices/${invoice.id}/apply-credit`, Payment, send("POST", { amount, receivedBy: "staff_cruz" }));
    const [a, b] = [await apply(pesos(100)), await apply(pesos(100))];
    const n = (no: string) => Number(no.slice(3));
    expect(n(b.receiptNo)).toBe(n(a.receiptNo) + 1);
    const rows = (await api(`/patients/${patient.id}/payments`, z.array(Payment))).filter((p) => p.receiptNo === a.receiptNo);
    expect(rows.length).toBeGreaterThan(1); // the bill side and the deposit side share it
  });

  it("answers 404 for another clinic's patient's bills and payments, and audits nothing", async () => {
    for (const path of ["/patients/nope/invoices", "/patients/nope/payments"]) {
      await expect(api(path, z.array(z.unknown()))).rejects.toMatchObject({ status: 404, message: "Patient not found" });
    }
  });

  it("refuses a bill whose total is over ₱10,000,000 (bot report #23)", async () => {
    const patient = await api("/patients", Patient, send("POST", newPatient));
    for (const tooth of [51, 74]) await api(`/patients/${patient.id}/plan`, PlanItem, send("POST", { procedureCode: "restoration", tooth, fee: pesos(6_000_000) }));
    const visit = await api(`/patients/${patient.id}/visits`, Visit, send("POST", { dentistId: "staff_reyes" }));
    const note = await api(`/patients/${patient.id}/notes`, ClinicalNote, send("POST", { visitId: visit.id, templateId: "tpl_restoration", values: { teeth: [51, 74], material: "Composite" }, behavior: [] }));
    await api(`/notes/${note.id}/sign`, ClinicalNote, { method: "POST" });
    const ids = (await api(`/patients/${patient.id}/plan`, z.array(PlanItem))).map((i) => i.id);
    await expect(api(`/patients/${patient.id}/invoices`, Invoice, send("POST", { planItemIds: ids }))).rejects.toMatchObject({
      status: 400,
      message: "A bill can total at most ₱10,000,000.00. Bill these treatments on two bills.",
    });
    expect(await api(`/patients/${patient.id}/invoices`, z.array(Invoice))).toEqual([]);
    await api(`/patients/${patient.id}/invoices`, Invoice, send("POST", { planItemIds: ids, discount: pesos(2_000_000) })); // within the cap after the discount
  });
});

describe("documents", () => {
  it("logs a notes report issued by front desk (not a dentist-signed document)", async () => {
    const patient = await api("/patients", Patient, send("POST", newPatient));
    const doc = await api(`/patients/${patient.id}/documents`, PatientDocument, send("POST", { type: "notes_report", issuedBy: "staff_cruz" }));
    expect(doc.title).toBe("Clinical notes report · Bea Mendoza");
    const log = await api(`/patients/${patient.id}/documents`, z.array(PatientDocument));
    expect(log[0].id).toBe(doc.id);
  });

  /** A child with a completed visit (a signed fluoride note) and a paid ₱800 invoice. */
  async function treatedAndPaid(extra: Partial<CreatePatientInput> = {}) {
    const patient = await api("/patients", Patient, send("POST", { ...newPatient, ...extra }));
    await api(`/patients/${patient.id}/plan`, PlanItem, send("POST", { procedureCode: "fluoride", fee: pesos(800) }));
    const visit = await api(`/patients/${patient.id}/visits`, Visit, send("POST", { dentistId: "staff_reyes" }));
    const body = { visitId: visit.id, templateId: "tpl_fluoride", values: { agent: "5% NaF varnish", teeth: [] }, behavior: [] };
    const note = await api(`/patients/${patient.id}/notes`, ClinicalNote, send("POST", body));
    await api(`/notes/${note.id}/sign`, ClinicalNote, { method: "POST" });
    await api(`/visits/${visit.id}/complete`, Visit, { method: "POST" });
    const [item] = await api(`/patients/${patient.id}/plan`, z.array(PlanItem));
    const invoice = await api(`/patients/${patient.id}/invoices`, Invoice, send("POST", { planItemIds: [item.id] }));
    const payment = await api(`/invoices/${invoice.id}/payments`, Payment, send("POST", { amount: pesos(800), method: "cash", receivedBy: "staff_cruz" }));
    return { patient, visit, note, payment };
  }
  const generate = (patientId: string, body: object) => api(`/patients/${patientId}/documents`, PatientDocument, send("POST", body));

  it("logs a dental certificate and a receipt on the patient record", async () => {
    const { patient, visit, payment } = await treatedAndPaid();
    const certificate = await generate(patient.id, { type: "dental_certificate", sourceId: visit.id, issuedBy: "staff_reyes" });
    const receipt = await generate(patient.id, { type: "receipt", sourceId: payment.id, issuedBy: "staff_cruz" });
    expect(certificate.title).toBe("Dental certificate · Bea Mendoza");

    const logged = await api(`/patients/${patient.id}/documents`, z.array(PatientDocument));
    expect(logged.map((d) => d.id).sort()).toEqual([certificate.id, receipt.id].sort());
    expect((await api("/documents", z.array(PatientDocument))).map((d) => d.id)).toContain(receipt.id);
  });

  it("refuses a front-desk certificate, another child's payment and an unsigned or wrong source", async () => {
    const a = await treatedAndPaid();
    const b = await treatedAndPaid();
    await expect(generate(a.patient.id, { type: "dental_certificate", sourceId: a.visit.id, issuedBy: "staff_cruz" })).rejects.toMatchObject({ status: 400 });
    await expect(generate(a.patient.id, { type: "receipt", sourceId: b.payment.id, issuedBy: "staff_cruz" })).rejects.toMatchObject({ status: 400 });
    await expect(generate(a.patient.id, { type: "post_op_instructions", sourceId: a.visit.id, issuedBy: "staff_reyes" })).rejects.toMatchObject({ status: 400 });
    expect(await generate(a.patient.id, { type: "post_op_instructions", sourceId: a.note.id, issuedBy: "staff_reyes" })).toMatchObject({ sourceId: a.note.id });
  });

  it("issues a dental clearance only through a dentist, from a visit of this child", async () => {
    const a = await treatedAndPaid();
    const b = await treatedAndPaid();
    const clearance = (visitId: string, issuedBy: string) => generate(a.patient.id, { type: "dental_clearance", sourceId: visitId, issuedBy, details: { purpose: "School enrolment" } });
    await expect(clearance(a.visit.id, "staff_cruz")).rejects.toMatchObject({ status: 400 });
    await expect(clearance(b.visit.id, "staff_reyes")).rejects.toMatchObject({ status: 400 });
    expect(await clearance(a.visit.id, "staff_reyes")).toMatchObject({ type: "dental_clearance", title: "Dental clearance · Bea Mendoza" });
  });

  it("never prescribes an S2 drug, and stops a prescription that clashes with a recorded allergy", async () => {
    const { patient } = await treatedAndPaid({ allergies: ["Penicillin"] });
    const rx = (drugId: string) => ({ type: "prescription", issuedBy: "staff_reyes", items: [{ drugId, sig: "Give 5 mL by mouth every 8 hours for 7 days.", quantity: "1 bottle" }] });
    await expect(generate(patient.id, rx("midazolam_2_syr"))).rejects.toMatchObject({ status: 400 });
    await expect(generate(patient.id, rx("amoxicillin_250_susp"))).rejects.toMatchObject({ status: 409 });
    const ok = await generate(patient.id, rx("paracetamol_120_syr"));
    expect(ok.items?.[0].drugId).toBe("paracetamol_120_syr");
  });

  it("blocks a brand name, and holds an allergy it can't recognise until it is confirmed, keeping the confirmation", async () => {
    const rx = (details?: Record<string, string>) => ({ type: "prescription", issuedBy: "staff_reyes", details, items: [{ drugId: "paracetamol_120_syr", sig: "Give 5 mL.", quantity: "1 bottle" }] });
    const brand = await treatedAndPaid({ allergies: ["Biogesic"] });
    await expect(generate(brand.patient.id, rx({ allergiesChecked: "Biogesic" }))).rejects.toMatchObject({ status: 409 });
    const { patient } = await treatedAndPaid({ allergies: ["Latex"] });
    await expect(generate(patient.id, rx())).rejects.toMatchObject({ status: 409, message: expect.stringContaining("Latex") });
    expect((await generate(patient.id, rx({ allergiesChecked: "Latex" }))).details).toEqual({ allergiesChecked: "Latex" });
  });

  it("takes a confirmation only from a signed-in dentist, and still lets front desk issue when every allergy is recognised", async () => {
    const rx = (details?: Record<string, string>) => ({ type: "prescription", issuedBy: "staff_reyes", details, items: [{ drugId: "paracetamol_120_syr", sig: "Give 5 mL.", quantity: "1 bottle" }] });
    const latex = (await treatedAndPaid({ allergies: ["Latex"] })).patient.id;
    const penicillin = (await treatedAndPaid({ allergies: ["Penicillin"] })).patient.id;
    const biogesic = (await treatedAndPaid({ allergies: ["Biogesic"] })).patient.id;
    const member = (id: string) => db.staff.find((s) => s.id === id)!;
    const [carmen, paolo] = [member("staff_delacruz"), member("staff_villanueva")];
    const before = [{ ...carmen }, { ...paolo }];
    const as = (id: string) => signIn(`demo.clinic_demo.${id}`);
    try {
      for (const id of ["staff_delacruz", "staff_villanueva", "staff_reyes"]) { // Admin + Dentist, Owner + dentist, dentist
        as(id);
        expect((await generate(latex, rx({ allergiesChecked: "Latex" }))).details, id).toEqual({ allergiesChecked: "Latex" });
      }
      carmen.alsoRoles = []; // an admin only
      Object.assign(paolo, { role: "admin", alsoRoles: [] }); // an Owner who isn't a dentist
      for (const id of ["staff_cruz", "staff_delacruz", "staff_villanueva"]) {
        as(id);
        for (const details of [undefined, { allergiesChecked: "Latex" }]) {
          await expect(generate(latex, rx(details)), id).rejects.toMatchObject({ status: 409, message: expect.stringContaining("A dentist must sign in") });
        }
        await expect(generate(biogesic, rx({ allergiesChecked: "Biogesic" })), id).rejects.toMatchObject({ status: 409, message: expect.stringContaining("is allergic to Paracetamol") });
        expect((await generate(penicillin, rx())).type, id).toBe("prescription");
        expect((await generate(penicillin, rx({ allergiesChecked: "Latex" }))).details, id).toBeUndefined(); // nothing was checked
      }
    } finally {
      Object.assign(carmen, before[0]);
      Object.assign(paolo, before[1]);
      signIn(ADMIN);
    }
  });
});

describe("staff switch", () => {
  afterAll(() => signIn(ADMIN));
  const DESK = "demo.clinic_demo.staff_cruz";
  const pinOf = (staffId: string) => db.staffPins.find((p) => p.staffId === staffId)!.pin;
  const switchTo = (accountId: string, pin: string) => api("/auth/switch", Session, send("POST", { accountId, pin }));

  it("gives every staff member their own PIN, shows it on the demo login, and gives parents none", async () => {
    expect(db.staffPins.map((p) => p.staffId).sort()).toEqual(db.staff.map((s) => s.id).sort());
    const pins = db.staffPins.map((p) => p.pin);
    expect(new Set(pins).size).toBe(pins.length);
    const { accounts } = await api("/auth/demo-accounts", DemoAccounts);
    for (const a of accounts) expect(Boolean(a.pin), a.name).toBe(a.role !== "parent");
  });

  it("switches to another staff member with their own PIN, and logs who left and who arrived", async () => {
    signIn(DESK);
    const before = db.auditEvents.length;
    const session = await switchTo("staff_reyes", pinOf("staff_reyes"));
    expect(session.user).toMatchObject({ id: "staff_reyes", role: "dentist" });
    expect(db.auditEvents.slice(before).map((e) => [e.actorId, e.action, e.record])).toEqual([
      ["staff_cruz", "sign_out", "Session (switched user)"],
      ["staff_reyes", "sign_in", "Session (PIN switch)"],
    ]);
    signIn(session.token);
    expect(await api("/auth/me", SessionUser)).toMatchObject({ id: "staff_reyes" });
  });

  it("refuses a wrong PIN with the tries left, then locks that person after five, even with the right PIN", async () => {
    signIn(DESK);
    const wrong = () => switchTo("staff_santos", "0000");
    for (const left of ["4 tries", "3 tries", "2 tries", "1 try"]) {
      await expect(wrong()).rejects.toMatchObject({ status: 401, message: expect.stringContaining(`${left} left`) });
    }
    // Security review #9: the fifth wrong PIN on one session signs that session out, and the person stays locked.
    await expect(wrong()).rejects.toMatchObject({ status: 401, message: "Too many wrong PINs on this device. Sign in again with your password." });
    expect(db.auditEvents.at(-1)).toMatchObject({ actorId: "staff_cruz", action: "sign_out", record: "Session (too many wrong PINs)" });
    signIn(DESK); // signed in again with the password
    await expect(switchTo("staff_santos", pinOf("staff_santos"))).rejects.toMatchObject({ status: 429 });
    const pinEvents = db.auditEvents.filter((e) => e.actorId === "staff_santos" && e.record === "Session (PIN switch)");
    expect(pinEvents.map((e) => e.action)).toEqual([...Array(5).fill("sign_in_failed"), "denied"]);
    // Someone else's PIN still works: the lock is per person, not per device.
    expect((await switchTo("staff_delacruz", pinOf("staff_delacruz"))).user.role).toBe("admin");
  });

  it("signs a session out after five wrong PINs across different people (security review #9)", async () => {
    signIn(DESK);
    const others = ["staff_reyes", "staff_delacruz", "staff_villanueva", "staff_reyes"];
    for (const id of others) await expect(switchTo(id, "0000")).rejects.toMatchObject({ status: 401, message: expect.stringContaining("isn't right") });
    await expect(switchTo("staff_delacruz", "0000")).rejects.toMatchObject({ status: 401, message: expect.stringContaining("Sign in again") });
    signIn(DESK); // a fresh session counts from zero
    expect((await switchTo("staff_delacruz", pinOf("staff_delacruz"))).user.role).toBe("admin");
    for (const id of ["staff_reyes", "staff_delacruz", "staff_villanueva"]) db.staffPins.find((p) => p.staffId === id)!.failedAt = [];
  });

  it("never switches to a parent, never from a parent, and never without a session", async () => {
    signIn(DESK);
    const { accounts } = await api("/auth/demo-accounts", DemoAccounts);
    const parent = accounts.find((a) => a.role === "parent")!;
    await expect(switchTo(parent.id, "1234")).rejects.toMatchObject({ status: 400 });
    signIn(`demo.clinic_demo.${parent.id}`);
    await expect(switchTo("staff_cruz", pinOf("staff_cruz"))).rejects.toMatchObject({ status: 403 });
    signIn(null);
    await expect(switchTo("staff_cruz", pinOf("staff_cruz"))).rejects.toMatchObject({ status: 401 });
  });
});

describe("access control", () => {
  afterAll(() => signIn(ADMIN));

  it("lets front desk take a deposit and refuses a parent", async () => {
    signIn(`demo.clinic_demo.guardian.${db.patients.find((x) => x.id === "patient_sibling")!.guardians[0].id}`);
    const body = { amount: pesos(500), method: "cash", receivedBy: "staff_cruz" };
    await expect(api("/patients/patient_sibling/deposits", Payment, send("POST", body))).rejects.toMatchObject({ status: 403 });
    signIn("demo.clinic_demo.staff_cruz");
    expect((await api("/patients/patient_sibling/deposits", Payment, send("POST", body))).amount).toBe(pesos(500));
    signIn(ADMIN);
  });

  it("gives a front desk who is also a dentist both roles' access (decision #39)", async () => {
    const p = await api("/patients", Patient, send("POST", { ...newPatient, firstName: "Dual" }));
    const cruz = db.staff.find((x) => x.id === "staff_cruz")!;
    cruz.alsoRoles = ["dentist"];
    try {
      signIn("demo.clinic_demo.staff_cruz");
      const visit = await api(`/patients/${p.id}/visits`, Visit, send("POST", { dentistId: "staff_reyes" }));
      const entry = await api(`/patients/${p.id}/chart`, ChartEntry, send("POST", { visitId: visit.id, tooth: 74, surfaces: ["O"], condition: "caries" }));
      expect(entry.tooth).toBe(74); // the dentist's clinical.write
      const deposit = await api(`/patients/${p.id}/deposits`, Payment, send("POST", { amount: pesos(300), method: "cash", receivedBy: "staff_cruz" }));
      expect(deposit.amount).toBe(pesos(300)); // the front desk's billing.collect
    } finally {
      delete cruz.alsoRoles;
      signIn(ADMIN);
    }
  });

  it("lets front desk quick-update a child, and refuses a parent the quick update and the duplicate check", async () => {
    const p = db.patients.find((x) => x.id === "patient_sibling")!;
    signIn("demo.clinic_demo.staff_cruz");
    expect((await api(`/patients/${p.id}`, Patient, send("PATCH", { nickname: "Miks", tags: [], alerts: p.alerts }))).nickname).toBe("Miks");
    signIn(`demo.clinic_demo.guardian.${p.guardians[0].id}`);
    await expect(api(`/patients/${p.id}`, Patient, send("PATCH", { nickname: "X", tags: [], alerts: [] }))).rejects.toMatchObject({ status: 403 });
    await expect(api(`/patient-duplicates?firstName=a&lastName=b&birthDate=2020-01-01`, z.array(DuplicateMatch))).rejects.toMatchObject({ status: 403 });
    signIn(ADMIN);
  });

  it("shows today at a glance to every staff role but not to parents; only front desk and admin greet", async () => {
    const bday = db.patients.find((p) => p.id.startsWith("patient_roster_"))!.id; // any patient: the 403 comes first
    for (const token of ["demo.clinic_demo.staff_reyes", "demo.clinic_demo.staff_cruz"]) {
      signIn(token);
      expect((await api("/reports/today", TodaySummary)).counts.total).toBeGreaterThanOrEqual(0);
    }
    signIn("demo.clinic_demo.staff_reyes");
    await expect(api(`/patients/${bday}/birthday-greeting`, Message, { method: "POST" })).rejects.toMatchObject({ status: 403 });
    // Token format as signInAsFamily(): demo.<clinic id>.<account id>, and a parent's account id is guardian.<guardian id>.
    const guardianId = db.patients.find((p) => p.id === "patient_sibling")!.guardians[0].id;
    signIn(`demo.clinic_demo.guardian.${guardianId}`);
    await expect(api("/reports/today", TodaySummary)).rejects.toMatchObject({ status: 403 });
    const mine = await api("/patient-summaries?pageSize=100", PatientPage);
    expect(mine.rows.map((r) => r.id).sort()).toEqual(db.patients.filter((p) => p.guardians.some((g) => g.id === guardianId)).map((p) => p.id).sort());
    expect(mine.rows.every((r) => r.guardianPhone)).toBe(true); // patients.contact at "own" scope: their own family's phones
    signIn(ADMIN);
  });

  it("refuses the API without a session, but serves the login endpoints", async () => {
    signIn(null);
    await expect(api("/patients", z.array(Patient))).rejects.toMatchObject({ status: 401 });
    const { accounts } = await api("/auth/demo-accounts", DemoAccounts);
    expect(new Set(accounts.map((a) => a.role))).toEqual(new Set(["owner", "admin", "dentist", "front_desk", "parent"]));
    expect(accounts.filter((a) => a.role === "parent")).toHaveLength(3);
  });

  it("signs in with the demo password, and only with it", async () => {
    signIn(null);
    const { accounts, password } = await api("/auth/demo-accounts", DemoAccounts);
    const dentist = accounts.find((a) => a.role === "dentist")!;
    const login = (pw: string) => api("/auth/login", Session, send("POST", { email: dentist.email.toUpperCase(), password: pw, clinicId: "clinic_demo" }));
    await expect(login("wrong")).rejects.toMatchObject({ status: 401 });
    const session = await login(password);
    signIn(session.token);
    expect(await api("/auth/me", SessionUser)).toMatchObject({ role: "dentist", staffId: dentist.id });
  });

  it("lists one login per role, each signing in as that role with pass123", async () => {
    signIn(null);
    const { logins, password } = await api("/auth/demo-accounts", DemoAccounts);
    expect(password).toBe("pass123");
    expect(logins.map(({ role, email }) => [role, email])).toEqual([
      ["owner", "owner@gmail.com"],
      ["admin", "admin@gmail.com"],
      ["dentist", "dentist@gmail.com"],
      ["front_desk", "frontdesk@gmail.com"],
      ["parent", "parent@gmail.com"],
      ["owner", "owner@ngiti.demo"],
    ]);
    expect(logins.find((l) => l.email === "dentist@gmail.com")!.clinics).toEqual(["Bulilit Smiles Pediatric Dental", "Ngiti Kids Dental"]);
    for (const { role, email } of logins) {
      // dentist@gmail.com is in both clinics: pick the demo clinic, as the chooser would.
      const clinicId = email === "owner@ngiti.demo" ? "clinic_ngiti" : "clinic_demo";
      const session = await api("/auth/login", Session, send("POST", { email, password, clinicId }));
      signIn(session.token);
      expect((await api("/auth/me", SessionUser)).role, email).toBe(role);
      // The parent login is the two-children family.
      if (role === "parent") expect((await api("/patients", z.array(Patient))).map((p) => p.id)).toContain("patient_sibling");
    }
  });

  it("keeps the finance dashboard admin-only", async () => {
    for (const token of ["demo.clinic_demo.staff_cruz", "demo.clinic_demo.staff_reyes"]) {
      signIn(token);
      await expect(api("/reports/finance", FinanceSummary), token).rejects.toMatchObject({ status: 403 });
    }
    signIn(ADMIN);
    expect(await api("/reports/finance", FinanceSummary)).toBeDefined();
  });

  it("lets front desk read a chart and a plan, but not write either", async () => {
    signIn("demo.clinic_demo.staff_cruz");
    const id = db.patients[0].id;
    expect(await api(`/patients/${id}/chart`, z.array(ChartEntry))).toBeDefined();
    await expect(api(`/patients/${id}/chart`, ChartEntry, send("POST", {}))).rejects.toMatchObject({ status: 403 });
    await expect(api(`/patients/${id}/plan`, PlanItem, send("POST", {}))).rejects.toMatchObject({ status: 403 });
    await expect(api(`/patients/${id}/visits`, Visit, send("POST", { dentistId: "staff_reyes" }))).rejects.toMatchObject({ status: 403 });
  });

  it("lets dentist and front desk load everything the patient record and documents tab read", async () => {
    const id = db.patients[0].id;
    const paths = [
      ...["", "/visits", "/notes", "/chart", "/growth", "/plan", "/photos", "/appointments", "/invoices", "/payments", "/documents"].map((p) => `/patients/${id}${p}`),
      "/staff", "/procedures", "/chairs", "/note-templates", "/message-templates",
    ];
    for (const token of ["demo.clinic_demo.staff_reyes", "demo.clinic_demo.staff_cruz"]) {
      signIn(token);
      for (const path of paths) expect(await api(path, z.unknown()), `${token} ${path}`).toBeDefined();
    }
  });
});

describe("parent portal", () => {
  afterAll(() => signIn(ADMIN));

  /** The "Two children, one mid-treatment" demo parent, and the ids of their children. */
  async function signInAsFamily() {
    signIn(null);
    const { accounts } = await api("/auth/demo-accounts", DemoAccounts);
    const family = accounts.find((a) => a.summary.startsWith("Two children"))!;
    signIn(`demo.clinic_demo.${family.id}`);
    const mine = await api("/patients", z.array(Patient));
    const other = db.patients.find((p) => !mine.some((m) => m.id === p.id))!;
    return { family, mine, other };
  }

  it("sends a parent their own family's contacts and nobody else's", async () => {
    const { mine, other } = await signInAsFamily(); // parsed with the strict Patient: phones present
    expect(mine.every((p) => p.guardians.every((g) => g.phone))).toBe(true);
    await expect(api(`/patients/${other.id}`, PatientView)).rejects.toMatchObject({ status: 403 }); // not theirs at all
  });

  it("shows a parent only their own children, and 403 for another child's (Chunk 17 done-when)", async () => {
    const { mine, other } = await signInAsFamily();
    expect(mine.map((p) => p.id)).toContain("patient_sibling");
    expect(mine).toHaveLength(2);
    for (const path of ["", "/plan", "/appointments", "/invoices", "/payments", "/photos", "/appointment-requests"]) {
      expect(await api(`/patients/${mine[0].id}${path}`, z.unknown()), path).toBeDefined();
      await expect(api(`/patients/${other.id}${path}`, z.unknown()), path).rejects.toMatchObject({ status: 403 });
    }
    expect(await api(`/messages?patientId=${mine[0].id}`, z.array(Message))).toBeDefined();
    for (const path of [`/messages?patientId=${other.id}`, "/messages", "/appointments", `/patients/${mine[0].id}/chart`, `/patients/${mine[0].id}/notes`, "/reports/finance"]) {
      await expect(api(path, z.unknown()), path).rejects.toMatchObject({ status: 403 });
    }
  });

  it("lets a parent confirm their child's appointment, but not cancel it or touch another child's", async () => {
    const { other } = await signInAsFamily();
    const status = (id: string, body: object) => api(`/appointments/${id}/status`, Appointment, send("POST", body));
    await expect(status("appointment_sibling", { status: "cancelled", cancelReason: "Busy" })).rejects.toMatchObject({ status: 403 });
    expect((await status("appointment_sibling", { status: "confirmed" })).status).toBe("confirmed");
    const theirs = db.appointments.find((a) => a.patientId === other.id)!;
    await expect(status(theirs.id, { status: "confirmed" })).rejects.toMatchObject({ status: 403 });
  });

  it("takes one appointment request per child and puts it in the front desk's inbox", async () => {
    const { family, other } = await signInAsFamily();
    // Issue 13: every seeded branch is closed on Sundays, so the request is for a day that isn't one.
    const inThree = addDays(new Date(), 3);
    const preferred = inThree.getDay() === 0 ? addDays(inThree, 1) : inThree;
    const ask = (patientId: string, on = preferred) =>
      api(`/patients/${patientId}/appointment-requests`, AppointmentRequest, send("POST", {
        preferredDate: format(on, "yyyy-MM-dd"),
        timeOfDay: "morning",
        reason: "Check-up",
      }));
    const sunday = addDays(new Date(), 7 - new Date().getDay());
    await expect(ask("patient_sibling", sunday)).rejects.toMatchObject({ status: 400, message: "The clinic is closed on Sundays. Pick another day." });
    const request = await ask("patient_sibling");
    expect(request).toMatchObject({ status: "pending", guardianId: family.id.replace(/^guardian\./, "") });
    await expect(ask("patient_sibling")).rejects.toMatchObject({ status: 409 });
    await expect(ask(other.id)).rejects.toMatchObject({ status: 403 });

    signIn("demo.clinic_demo.staff_cruz");
    const inbox = await api("/appointment-requests?status=pending", z.array(AppointmentRequest));
    expect(inbox.map((r) => r.id)).toContain(request.id);
    expect((await api(`/appointment-requests/${request.id}/handled`, AppointmentRequest, { method: "POST" })).status).toBe("handled");
  });

  it("offers a 'to confirm' parent whose child's next visit is still booked", async () => {
    signIn(null);
    const { accounts } = await api("/auth/demo-accounts", DemoAccounts);
    const parent = accounts.find((a) => a.summary === "Has an appointment to confirm")!;
    signIn(`demo.clinic_demo.${parent.id}`);
    const [child] = await api("/patients", z.array(Patient));
    const today = startOfDay(new Date()).toISOString();
    const next = (await api(`/patients/${child.id}/appointments`, z.array(Appointment)))
      .filter((a) => ["booked", "confirmed", "arrived", "in_chair"].includes(a.status) && a.startsAt >= today)
      .sort((a, b) => a.startsAt.localeCompare(b.startsAt))[0];
    expect(next?.status).toBe("booked");
  });

  it("shows a parent their uploads but not the clinic's photos, and keeps X-rays for the clinic", async () => {
    const upload = (meta: object) => {
      const body = new FormData();
      body.set("file", new Blob(["fake-jpeg"], { type: "image/jpeg" }));
      body.set("meta", JSON.stringify(meta));
      return api("/patients/patient_sibling/photos", ClinicalPhoto, { method: "POST", body });
    };
    signIn(ADMIN);
    const clinical = await upload({ type: "xray", takenOn: "2026-10-02", caption: "Bitewing" });
    await signInAsFamily();
    await expect(upload({ type: "xray", takenOn: "2026-10-02", caption: "" })).rejects.toMatchObject({ status: 400 });
    const mine = await upload({ type: "document", takenOn: "2026-10-02", caption: "Medical clearance" });
    expect(mine.uploadedBy).toBe("parent");
    const listed = await api("/patients/patient_sibling/photos", z.array(ClinicalPhoto));
    expect(listed.map((p) => p.id)).toEqual([mine.id]);
    expect((await fetch(`${process.env.NEXT_PUBLIC_API_URL}/photos/${clinical.id}/file`)).status).toBe(404);
    signIn(ADMIN);
    const all = await api("/patients/patient_sibling/photos", z.array(ClinicalPhoto));
    expect(all.map((p) => p.id).sort()).toEqual([clinical.id, mine.id].sort());
  });

  it("lets a parent upload a lab result as a PDF", async () => {
    await signInAsFamily();
    const body = new FormData();
    body.set("file", new Blob(["%PDF-1.4"], { type: "application/pdf" }));
    body.set("meta", JSON.stringify({ type: "document", takenOn: "2026-10-02", caption: "Lab result" }));
    const pdf = await api("/patients/patient_sibling/photos", ClinicalPhoto, { method: "POST", body });
    expect(pdf).toMatchObject({ contentType: "application/pdf", uploadedBy: "parent" });
    signIn(ADMIN);
  });

  it("limits a parent's uploads per child each month and in all (audit #5)", async () => {
    const send = () => {
      const body = new FormData();
      body.set("file", new Blob(["fake-jpeg"], { type: "image/jpeg" }));
      body.set("meta", JSON.stringify({ type: "extraoral", takenOn: "2026-10-02", caption: "" }));
      return api("/patients/patient_sibling/photos", ClinicalPhoto, { method: "POST", body });
    };
    await signInAsFamily();
    const firstName = db.patients.find((p) => p.id === "patient_sibling")!.firstName;
    const sentThisMonth = () => db.photos.filter((p) => p.patientId === "patient_sibling" && p.uploadedBy === "parent").length;
    const filler = (i: number, createdAt: string) => ({ ...db.photos.find((p) => p.patientId === "patient_sibling" && p.uploadedBy === "parent")!, id: `filler_${i}`, createdAt });
    const now = new Date().toISOString();
    const fillers = Array.from({ length: PARENT_UPLOAD_LIMITS.perMonth - sentThisMonth() }, (_, i) => filler(i, now));
    db.photos.push(...fillers);
    await expect(send()).rejects.toMatchObject({ status: 409, message: parentUploadRefusal(firstName, { thisMonth: PARENT_UPLOAD_LIMITS.perMonth, storedBytes: 0 }, 0) });
    db.photos = db.photos.filter((p) => !p.id.startsWith("filler_"));
    // Last year's upload still counts toward the total.
    db.photos.push(filler(99, "2025-01-15T02:00:00.000Z"));
    db.storedFiles.push({ key: "filler_99", area: "photos", bytes: PARENT_UPLOAD_LIMITS.totalBytes });
    await expect(send()).rejects.toMatchObject({ status: 409, message: expect.stringContaining("uploads from the portal are full") });
    db.photos = db.photos.filter((p) => p.id !== "filler_99");
    db.storedFiles = db.storedFiles.filter((f) => f.key !== "filler_99");
    expect((await send()).uploadedBy).toBe("parent");
    signIn(ADMIN);
  });

  it("lets staff remove a parent's upload, never the clinic's own photo (audit #5)", async () => {
    const theirs = db.photos.find((p) => p.patientId === "patient_sibling" && p.uploadedBy === "parent")!;
    const clinics = db.photos.find((p) => p.uploadedBy === "staff")!;
    for (const token of ["demo.clinic_demo.staff_cruz", `demo.clinic_demo.guardian.${db.patients.find((p) => p.id === "patient_sibling")!.guardians[0]!.id}`]) {
      signIn(token); // front desk and the parent: no clinical.write
      await expect(api(`/photos/${theirs.id}`, z.object({}), { method: "DELETE" })).rejects.toMatchObject({ status: 403 });
    }
    signIn("demo.clinic_demo.staff_reyes"); // a dentist
    await expect(api(`/photos/${clinics.id}`, z.object({}), { method: "DELETE" })).rejects.toMatchObject({ status: 409, message: STAFF_PHOTO_KEPT });
    expect(await api(`/photos/${theirs.id}`, z.object({}), { method: "DELETE" })).toEqual({});
    expect((await api("/patients/patient_sibling/photos", z.array(ClinicalPhoto))).map((p) => p.id)).not.toContain(theirs.id);
    expect(db.storedFiles.some((f) => f.key === theirs.id)).toBe(false);
    await expect(api(`/photos/${theirs.id}`, z.object({}), { method: "DELETE" })).rejects.toMatchObject({ status: 404 });
    signIn(ADMIN);
  });

  it("keeps a removed upload in the month's count of files sent (BotF-8)", async () => {
    const send = () => {
      const body = new FormData();
      body.set("file", new Blob(["fake-jpeg"], { type: "image/jpeg" }));
      body.set("meta", JSON.stringify({ type: "extraoral", takenOn: "2026-10-02", caption: "" }));
      return api(`/patients/${child.id}/photos`, ClinicalPhoto, { method: "POST", body });
    };
    // The family's other child (nothing removed for them yet), with earlier uploads moved to last year: an exact count.
    const child = (await signInAsFamily()).mine.find((p) => p.id !== "patient_sibling")!;
    for (const p of db.photos) if (p.patientId === child.id && p.uploadedBy === "parent") p.createdAt = "2025-01-15T02:00:00.000Z";
    const firstName = child.firstName;
    const template = { ...db.photos.find((p) => p.uploadedBy === "parent")!, patientId: child.id };
    const now = new Date().toISOString();
    db.photos.push(...Array.from({ length: PARENT_UPLOAD_LIMITS.perMonth - 1 }, (_, i) => ({ ...template, id: `sent_${i}`, createdAt: now })));
    const last = await send(); // the 20th
    signIn("demo.clinic_demo.staff_reyes"); // a dentist removes it
    expect(await api(`/photos/${last.id}`, z.object({}), { method: "DELETE" })).toEqual({});
    await signInAsFamily();
    await expect(send()).rejects.toMatchObject({ status: 409, message: parentUploadRefusal(firstName, { thisMonth: PARENT_UPLOAD_LIMITS.perMonth, storedBytes: 0 }, 0) });
    db.photos = db.photos.filter((p) => !p.id.startsWith("sent_"));
    signIn(ADMIN);
  });

  it("refuses another family's child on every route a parent can pass, swept from RULES (B11 E12)", async () => {
    const { mine, other } = await signInAsFamily();
    const ours = new Set(mine.map((p) => p.id));
    const parentRoutes = ACCESS_RULES.filter((r) => [r.permission].flat().some((p) => permissionScopeFor(["parent"], p) === "own"));
    // A route with no owner is staff-only for a parent (the whole calendar): refused outright, whoever it names.
    for (const r of parentRoutes.filter((x) => !x.owner)) {
      await expect(api(r.path, z.unknown(), r.method === "GET" ? undefined : send(r.method, {})), `${r.method} ${r.path}`).rejects.toMatchObject({
        status: 403,
        message: "You don't have access to this",
      });
    }
    // A record route needs another family's record; a new one without a fixture here fails the test, not passes it.
    const recordOf: Record<string, string | undefined> = {
      "/appointments/:id/status": db.appointments.find((a) => !ours.has(a.patientId))?.id,
      "/photos/:id/file": db.photos.find((p) => !ours.has(p.patientId))?.id,
    };
    for (const r of parentRoutes.filter((x) => x.owner && x.owner !== "filtered")) {
      const id = r.path.startsWith("/patients/:id") ? other.id : r.path === "/messages" ? "" : recordOf[r.path];
      expect(id, `${r.method} ${r.path}: add a fixture`).toBeDefined();
      const path = r.path === "/messages" ? `/messages?patientId=${other.id}` : r.path.replace(":id", id!);
      await expect(api(path, z.unknown(), r.method === "GET" ? undefined : send(r.method, {})), `${r.method} ${r.path}`).rejects.toMatchObject({
        status: 403,
        message: "This isn't one of your children's records",
      });
    }
  });

  it("drops a guardian taken off their only child from the logins at once (B11 decision 10)", async () => {
    signIn(ADMIN);
    const kid = await api("/patients", Patient, send("POST", { ...newPatient, firstName: "Lone", guardians: [{ ...newPatient.guardians[0]!, id: "g_lone", phone: "09170000021" }], privacyConsent: { ...newPatient.privacyConsent, guardianId: "g_lone" } }));
    db.portalAccounts.push({ clinicId: "clinic_demo", guardianId: "g_lone", state: "active", links: [] });
    signIn("demo.clinic_demo.guardian.g_lone");
    expect((await api("/patients", z.array(Patient))).map((p) => p.id)).toEqual([kid.id]);
    db.patients.find((p) => p.id === kid.id)!.guardians[0]!.id = "g_someone_else"; // what a PUT replacing the guardian leaves
    await expect(api("/patients", z.array(Patient))).rejects.toMatchObject({ status: 401 });
  });

  it("refuses a contact edit onto a number another parent signs in with (B11 decision 14)", async () => {
    signIn(ADMIN);
    const sibling = db.patients.find((p) => p.id === "patient_sibling")!;
    const kid = await api("/patients", Patient, send("POST", { ...newPatient, firstName: "Clash", guardians: [{ ...newPatient.guardians[0]!, id: "g_clash", phone: "09170000022" }], privacyConsent: { ...newPatient.privacyConsent, guardianId: "g_clash" } }));
    db.portalAccounts.push({ clinicId: "clinic_demo", guardianId: "g_clash", state: "active", links: [] });
    await expect(api(`/patients/${kid.id}`, Patient, send("PATCH", { phone: sibling.guardians[0]!.phone, nickname: "", tags: [], alerts: [] }))).rejects.toMatchObject({ status: 409 });
  });
});
