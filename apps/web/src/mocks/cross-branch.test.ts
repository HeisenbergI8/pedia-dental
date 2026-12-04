import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { addMonths, format, parseISO, subMonths } from "date-fns";
import { setupServer } from "msw/node";
import { z } from "zod";
import {
  Appointment, ClinicalNote, FinanceExport, FinanceSummary, Invoice, Payment, PlanItem, TodaySummary, Visit, IDEMPOTENCY_HEADER, RESTRICTED_NAME,
  exportPeriod, featureMessage, financeExportRecord, financeExportSummary, financeSummary, isMoneyIn, paymentKind, pesos,
} from "@pedia/shared";
import { manilaDay } from "@/features/billing/manila-time";
import { ApiError, api } from "@/lib/api-client";
import { today as clockToday } from "./clock";
import { platform } from "./db";
import { handlers } from "./handlers";
import { DASMA, IMUS } from "@pedia/seed";

const server = setupServer(...handlers);
const signIn = (token: string, branch?: string) =>
  vi.stubGlobal("document", { cookie: [`pd_session=${token}`, branch && `pd_branch=${branch}`].filter(Boolean).join("; ") });
const OWNER = "demo.clinic_demo.staff_villanueva"; // Owner + Dentist, Bulilit (Mid, Imus + Dasmariñas)
const ADMIN = "demo.clinic_demo.staff_delacruz"; // Carmen: Admin + Dentist, Imus only
const NGITI_OWNER = "demo.clinic_ngiti.ngiti_staff_lim"; // Small
const today = format(new Date(), "yyyy-MM-dd");
/** Every POST carries a fresh Idempotency-Key (B8 E2); routes without one ignore it. `key` to send a chosen one. */
const send = (method: string, body: unknown, key: string = crypto.randomUUID()) =>
  ({ method, body: JSON.stringify(body), headers: { [IDEMPOTENCY_HEADER]: key } });
const finance = (branch?: string) => api(`/reports/finance?today=${today}${branch ? `&branch=${branch}` : ""}`, FinanceSummary);
const status = (p: Promise<unknown>) => p.then(() => 200, (e: ApiError) => e.status);

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterAll(() => {
  server.close();
  vi.unstubAllGlobals();
});

describe("cross-branch reports (decision #20)", () => {
  it("gives the Owner each branch and the combined total", async () => {
    // A cash deposit handed over at each branch (the body tenancy.test.ts "deposits across branches" sends), so both
    // branches hold money and took a payment today: Dasmariñas has no seeded billing, and Imus's seeded payments for
    // today only cover visits already over, so there are none just after midnight.
    for (const branch of [DASMA, IMUS]) {
      signIn(OWNER, branch);
      await api("/patients/patient_sibling/deposits", Payment, send("POST", { amount: 50_000, method: "cash", receivedBy: "staff_villanueva" }));
    }
    const [imus, dasma, all] = await Promise.all([finance(IMUS), finance(DASMA), finance("all")]);
    expect(dasma.depositsHeld).toBeGreaterThan(0);
    expect(all.depositsHeld).toBe(imus.depositsHeld + dasma.depositsHeld);
    for (const k of ["today", "week", "month"] as const) expect(all.collected[k]).toBe(imus.collected[k] + dasma.collected[k]);
    const day = await api(`/payments?date=${today}&branch=all`, z.array(Payment));
    expect(new Set(day.map((p) => p.branchId))).toEqual(new Set([IMUS, DASMA]));
    const glance = await api(`/reports/today?today=${today}&branch=all`, TodaySummary);
    const [i, d] = await Promise.all([IMUS, DASMA].map((b) => api(`/reports/today?today=${today}&branch=${b}`, TodaySummary)));
    expect(glance.appointments).toHaveLength(i!.appointments.length + d!.appointments.length);
  });

  it("keeps the device's branch when no branch is asked for", async () => {
    signIn(OWNER, DASMA);
    expect(await finance()).toEqual(await finance(DASMA));
  });

  it("refuses All branches to a non-Owner and another branch to one-branch staff", async () => {
    signIn(ADMIN, IMUS);
    expect(await status(finance("all"))).toBe(403);
    expect(await status(finance(DASMA))).toBe(403);
    expect(await status(finance(IMUS))).toBe(200);
  });

  it("refuses any other branch on Small", async () => {
    signIn(NGITI_OWNER);
    expect(await status(finance("all"))).toBe(403);
    expect(await status(api(`/payments?date=${today}&branch=all`, z.array(Payment)))).toBe(403);
  });
});

describe("branch-level changes by id (#10)", () => {
  const confirm = { method: "POST", body: JSON.stringify({ status: "confirmed" }) };
  /** A fluoride bill for patient_sibling, made by the Owner on a Dasmariñas device: the bill is Dasmariñas's. */
  async function dasmaBill() {
    signIn(OWNER, DASMA);
    await api("/patients/patient_sibling/plan", PlanItem, send("POST", { procedureCode: "fluoride", fee: pesos(800) }));
    const visit = await api("/patients/patient_sibling/visits", Visit, send("POST", { dentistId: "staff_reyes" }));
    const note = await api("/patients/patient_sibling/notes", ClinicalNote, send("POST", { visitId: visit.id, templateId: "tpl_fluoride", values: { agent: "5% NaF varnish", teeth: [] }, behavior: [] }));
    await api(`/notes/${note.id}/sign`, ClinicalNote, { method: "POST" });
    await api(`/visits/${visit.id}/complete`, Visit, { method: "POST" });
    const item = (await api("/patients/patient_sibling/plan", z.array(PlanItem))).find((i) => i.completedNoteId === note.id)!;
    const bill = await api("/patients/patient_sibling/invoices", Invoice, send("POST", { planItemIds: [item.id] }));
    expect(bill.branchId).toBe(DASMA);
    return bill;
  }

  it("answers another branch's appointment as missing to staff who don't work there, and lets the Owner change it", async () => {
    signIn(OWNER, DASMA);
    const there = (await api("/appointments", z.array(Appointment))).find((a) => a.status === "booked")!;
    expect(there.branchId).toBe(DASMA);
    signIn(ADMIN, IMUS); // Carmen works at Imus only
    const move = { dentistId: there.dentistId, chairId: there.chairId, startsAt: there.startsAt, durationMin: there.durationMin, reason: there.reason };
    for (const res of [api(`/appointments/${there.id}`, Appointment, { method: "PUT", body: JSON.stringify(move) }), api(`/appointments/${there.id}/status`, Appointment, confirm)]) {
      await expect(res).rejects.toMatchObject({ status: 404, message: "Appointment not found" });
    }
    signIn(OWNER, IMUS); // branches.all, from any device
    expect((await api(`/appointments/${there.id}/status`, Appointment, confirm)).status).toBe("confirmed");
  });

  it("answers another branch's bill as missing to staff who don't work there, but lets them take a payment on it", async () => {
    const bill = await dasmaBill();
    signIn(ADMIN, IMUS);
    await expect(api(`/invoices/${bill.id}/void`, Invoice, send("POST", { reason: "Wrong child" }))).rejects.toMatchObject({ status: 404, message: "Invoice not found" });
    // Paying stays open across branches: a payment goes to its bill's branch wherever it's paid.
    expect((await api(`/invoices/${bill.id}/payments`, Payment, send("POST", { amount: pesos(100), method: "cash", receivedBy: "staff_cruz" }))).branchId).toBe(DASMA);
  });

  it("lets the Owner void another branch's bill from any device", async () => {
    const bill = await dasmaBill();
    signIn(OWNER, IMUS);
    expect((await api(`/invoices/${bill.id}/void`, Invoice, send("POST", { reason: "Wrong child" }))).voided?.reason).toBe("Wrong child");
  });
});

// Twin titles of apps/api/test/int/finance-export.int.test.ts (the port ledger's same-title rule). Last in the file: it
// moves Bulilit to Pro, records money and restricts a child, and puts the tier and the restriction back.
describe("money report (finance export)", () => {
  const FRONT_DESK = "demo.clinic_demo.staff_cruz";
  const demo = () => platform.accounts.find((a) => a.id === "clinic_demo")!;
  const tenant = () => platform.tenants.clinic_demo!;
  const exportOf = (query: string) => api(`/reports/finance/exports${query}`, FinanceExport, { method: "POST", body: "{}" });
  const words = (query: string) => exportOf(query).then(() => [200, ""], (e: ApiError) => [e.status, e.message]);
  const isCredit = (kind: string) => kind === "credit_on_bill" || kind === "credit_off_deposit";
  const mockToday = clockToday; // the handler's day (mocks/clock.ts)

  it("refuses the money report on the Starter and Clinic plans with the plan's words", async () => {
    signIn(OWNER, IMUS);
    expect(await words("")).toEqual([409, featureMessage("mid", "financeExport")]);
    signIn(NGITI_OWNER);
    expect(await words("")).toEqual([409, featureMessage("small", "financeExport")]);
    signIn(OWNER, IMUS);
    expect(await words("?month=2026-13")).toEqual([409, featureMessage("mid", "financeExport")]); // 409 before 400
  });

  describe("on Pro", () => {
    // The operator's change, made directly (owner-settings.test.ts does the same for a downgrade).
    beforeAll(() => { demo().tier = "big"; });
    afterAll(() => { demo().tier = "mid"; });

    it("gives a Pro clinic's Owner the month's summary and payments for each branch and all branches", async () => {
      signIn(OWNER, IMUS);
      const day = mockToday();
      const month = day.slice(0, 7);
      const { first, next, through } = exportPeriod(month, day);
      const t = tenant();
      const name = (id: string) => t.branches.find((b) => b.id === id)!.name;
      const choices: [string, string[], string][] = [["", [IMUS], name(IMUS)], [`&branch=${DASMA}`, [DASMA], name(DASMA)], ["&branch=all", t.branches.map((b) => b.id), "All branches"]];
      for (const [query, ids, label] of choices) {
        const got = await exportOf(`?month=${month}${query}`);
        const v = { ...t, appointments: t.appointments.filter((a) => ids.includes(a.branchId)), invoices: t.invoices.filter((i) => ids.includes(i.branchId)), payments: t.payments.filter((p) => ids.includes(p.branchId)) };
        expect(got.summary, label).toEqual(financeExportSummary(financeSummary(v, through), t.procedures));
        const mine = v.payments.filter((p) => { const d = manilaDay(p.receivedAt); return d >= first && d < next; });
        expect(got.payments.map((p) => `${p.receiptNo} ${p.amount}`).sort(), label).toEqual(mine.map((p) => `${p.receiptNo} ${p.amount}`).sort());
        expect(got.payments.filter((p) => !isCredit(p.kind)).reduce((s, p) => s + p.amount, 0), label).toBe(got.summary.collected);
        expect(got.branchLabel).toBe(label);
        expect(got.clinicName).toBe(demo().name);
      }
    });

    it("defaults to this Manila month and reads a past month to its last day", async () => {
      signIn(OWNER, IMUS);
      const day = mockToday();
      const now = await exportOf("");
      expect([now.month, now.through]).toEqual([day.slice(0, 7), day]);
      const last = format(subMonths(parseISO(day), 1), "yyyy-MM");
      const past = await exportOf(`?month=${last}`);
      const { first, next, through } = exportPeriod(last, day);
      expect(past.through).toBe(through);
      expect(past.through.slice(0, 7)).toBe(last);
      // A past month's contents, not only its dates (the summary reads to month end, the rows close before today).
      const t = tenant();
      const v = { ...t, appointments: t.appointments.filter((a) => a.branchId === IMUS), invoices: t.invoices.filter((i) => i.branchId === IMUS), payments: t.payments.filter((p) => p.branchId === IMUS) };
      expect(past.summary).toEqual(financeExportSummary(financeSummary(v, through), t.procedures));
      const mine = v.payments.filter((p) => { const d = manilaDay(p.receivedAt); return d >= first && d < next; });
      expect(past.payments.map((p) => `${p.receiptNo} ${p.amount}`).sort()).toEqual(mine.map((p) => `${p.receiptNo} ${p.amount}`).sort());
      expect(past.payments.filter((p) => !isCredit(p.kind)).reduce((s, p) => s + p.amount, 0)).toBe(past.summary.collected);
    });

    it("refuses a bad month, a future month, and branches the caller can't see", async () => {
      signIn(OWNER, IMUS);
      const day = mockToday();
      expect(await words("?month=2026-13")).toEqual([400, "month must be YYYY-MM"]);
      const ahead = format(addMonths(parseISO(day), 1), "yyyy-MM");
      expect(await words(`?month=${ahead}`)).toEqual([400, `month must be from 2000-01 to ${day.slice(0, 7)}`]);
      signIn(ADMIN, IMUS);
      expect(await words("?branch=all")).toEqual([403, "Reports across branches need two open branches you work at"]);
      expect(await words("?month=2026-13&branch=all")).toEqual([400, "month must be YYYY-MM"]); // 400 before 403
      signIn(FRONT_DESK, IMUS);
      expect((await words(""))[0]).toBe(403);
    });

    it("records one export in the audit log, and none for a refusal", async () => {
      signIn(OWNER, IMUS);
      const record = financeExportRecord(mockToday().slice(0, 7), "All branches");
      const count = () => tenant().auditEvents.filter((e) => e.record === record && e.action === "export").length;
      const before = count();
      await exportOf("?branch=all");
      expect(count()).toBe(before + 1);
      await words("?branch=all&month=1999-12"); // 400
      expect(count()).toBe(before + 1);
    });

    it("marks refunds and deposit moves, and withholds a restricted child's name", async () => {
      signIn(OWNER, IMUS);
      // A new child with a done fluoride visit and its bill (as dasmaBill above), so only this case's rows are theirs.
      const child = (await api("/patients", z.object({ id: z.string() }), send("POST", {
        firstName: "Bea", lastName: "Report", birthDate: "2020-07-02", sex: "female", address: "",
        guardians: [{ id: "g_mother", fullName: "Rosa Mendoza", relationship: "Mother", phone: "09171234567", isPrimary: true }],
        emergencyContact: { name: "", phone: "" }, allergies: [], noKnownAllergies: true, medicalConditions: [], medications: [], alerts: [],
        dentalHistory: { previousClinic: "", notes: "" },
        privacyConsent: { guardianId: "g_mother", photos: true, reminders: true, confirmed: true },
      }))).id;
      await api(`/patients/${child}/plan`, PlanItem, send("POST", { procedureCode: "fluoride", fee: pesos(800) }));
      const visit = await api(`/patients/${child}/visits`, Visit, send("POST", { dentistId: "staff_reyes" }));
      const note = await api(`/patients/${child}/notes`, ClinicalNote, send("POST", { visitId: visit.id, templateId: "tpl_fluoride", values: { agent: "5% NaF varnish", teeth: [] }, behavior: [] }));
      await api(`/notes/${note.id}/sign`, ClinicalNote, { method: "POST" });
      await api(`/visits/${visit.id}/complete`, Visit, { method: "POST" });
      const item = (await api(`/patients/${child}/plan`, z.array(PlanItem))).find((i) => i.completedNoteId === note.id)!;
      const bill = await api(`/patients/${child}/invoices`, Invoice, send("POST", { planItemIds: [item.id] }));
      const cash = (amount: number, extra: object = {}) => ({ amount, method: "cash", receivedBy: "staff_cruz", ...extra });
      await api(`/invoices/${bill.id}/payments`, Payment, send("POST", cash(pesos(500), { referenceNo: "REF-1" })));
      await api(`/invoices/${bill.id}/payments`, Payment, send("POST", cash(-pesos(100), { note: "Paid twice" })));
      await api(`/patients/${child}/deposits`, Payment, send("POST", cash(pesos(300))));
      await api(`/invoices/${bill.id}/apply-credit`, Payment, send("POST", { amount: pesos(200), receivedBy: "staff_cruz" }));
      const patient = tenant().patients.find((p) => p.id === child)!;
      patient.restrictedAt = new Date().toISOString();
      try {
        const got = await exportOf("?branch=all");
        for (const p of got.payments) {
          const s = tenant().payments.find((x) => x.receiptNo === p.receiptNo && x.amount === p.amount)!;
          expect(p.kind).toBe(paymentKind(s));
          expect(isMoneyIn(p)).toBe(!isCredit(p.kind));
        }
        const theirs = got.payments.filter((p) => p.patientName === RESTRICTED_NAME);
        expect(theirs.map((p) => [p.kind, p.amount]).sort()).toEqual([
          ["credit_off_deposit", -pesos(200)], ["credit_on_bill", pesos(200)], ["deposit", pesos(300)], ["payment", pesos(500)], ["refund", -pesos(100)],
        ].sort());
        expect(theirs.find((p) => p.kind === "refund")!.reason).toBe("Paid twice");
        expect(theirs.find((p) => p.kind === "payment")).toMatchObject({ referenceNo: "REF-1" });
        expect(theirs.find((p) => p.kind === "payment")).not.toHaveProperty("reason");
      } finally {
        delete patient.restrictedAt;
      }
    });
  });
});
