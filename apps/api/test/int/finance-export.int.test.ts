import { DEMO_CLINIC_ID } from "@pedia/seed";
import {
  FinanceExport, IDEMPOTENCY_HEADER, Invoice, RESTRICTED_NAME, exportPeriod, featureMessage, financeExportRecord, financeExportSummary, financeSummary,
  isMoneyIn, paymentKind, pesos,
} from "@pedia/shared";
import { addMonths, format, parseISO, subMonths } from "date-fns";
import request from "supertest";
import { z } from "zod";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { APPOINTMENT_COLUMNS, toAppointment } from "../../src/appointments/appointment.rows";
import { INVOICE_COLUMNS, LINE_COLUMNS, PAYMENT_COLUMNS, PAYMENT_ORDER, toInvoice, toPayment } from "../../src/billing-records/billing.rows";
import { inClinic } from "./support/database";
import { ADMIN, FRONT_DESK, NGITI_OWNER, clinicalApp, type Login } from "./clinical-support";

/**
 * Finance export (decisions 2026-12-04): POST /reports/finance/exports equals the shared rules over the API's own rows.
 * The titles are the mock's (apps/web/src/mocks/cross-branch.test.ts, "money report (finance export)"): the port ledger's twins.
 */
let t: Awaited<ReturnType<typeof clinicalApp>>;
let admin = "";
let owner = "";
let today = "";
const OWNER: Login = [DEMO_CLINIC_ID, "staff_villanueva"];
const [IMUS, DASMA] = ["branch_imus", "branch_dasma"];
beforeAll(async () => {
  t = await clinicalApp();
  [admin, owner] = [await t.as(ADMIN), await t.as(OWNER)];
  today = format(new Date(), "yyyy-MM-dd"); // the process runs in Manila
}, 60_000);
afterAll(() => t.app.close());

/** The API's own rows (finance.int.test.ts), the contract the export is held to. */
async function rows() {
  return inClinic(DEMO_CLINIC_ID, async () => {
    const lines = await t.prisma.invoiceLine.findMany({ select: LINE_COLUMNS });
    const invoices = (await t.prisma.invoice.findMany({ select: INVOICE_COLUMNS })).map((r) => toInvoice(r, lines.filter((l) => l.invoiceId === r.id)));
    const payments = (await t.prisma.payment.findMany({ select: PAYMENT_COLUMNS, orderBy: PAYMENT_ORDER })).map(toPayment);
    const appointments = (await t.prisma.appointment.findMany({ select: APPOINTMENT_COLUMNS })).map(toAppointment);
    const procedures = await t.prisma.procedure.findMany({ select: { code: true, name: true } });
    const branches = await t.prisma.branch.findMany({ select: { id: true, name: true } });
    return { invoices, payments, appointments, procedures, branches };
  });
}
const view = (r: Awaited<ReturnType<typeof rows>>, branchIds: string[]) => ({
  invoices: r.invoices.filter((i) => branchIds.includes(i.branchId)),
  payments: r.payments.filter((p) => branchIds.includes(p.branchId)),
  appointments: r.appointments.filter((a) => branchIds.includes(a.branchId)),
});
const exportOf = (cookie: string, query: string) => t.ok(t.call("post", `/reports/finance/exports${query}`, cookie, {}), FinanceExport);
const words = async (cookie: string, query: string) => { const r = await t.call("post", `/reports/finance/exports${query}`, cookie, {}); return [r.status, r.text]; };
const isCredit = (kind: string) => kind === "credit_on_bill" || kind === "credit_off_deposit";

describe("money report (finance export)", () => {
  it("refuses the money report on the Starter and Clinic plans with the plan's words", async () => {
    expect(await words(owner, "")).toEqual([409, featureMessage("mid", "financeExport")]);
    expect(await words(await t.as(NGITI_OWNER), "")).toEqual([409, featureMessage("small", "financeExport")]);
    expect(await words(owner, "?month=2026-13")).toEqual([409, featureMessage("mid", "financeExport")]); // 409 before 400
  });

  describe("on Pro", () => {
    // The operator's change (B12), made directly, as owner-settings.int.test.ts does.
    beforeAll(() => t.prisma.clinicAccount.update({ where: { id: DEMO_CLINIC_ID }, data: { tier: "big" } }));
    afterAll(() => t.prisma.clinicAccount.update({ where: { id: DEMO_CLINIC_ID }, data: { tier: "mid" } }));

    it("gives a Pro clinic's Owner the month's summary and payments for each branch and all branches", async () => {
      const month = today.slice(0, 7);
      const r = await rows();
      const name = (id: string) => r.branches.find((b) => b.id === id)!.name;
      const choices: [string, string[], string][] = [
        ["", [IMUS], name(IMUS)],
        [`&branch=${DASMA}`, [DASMA], name(DASMA)],
        ["&branch=all", r.branches.map((b) => b.id), "All branches"],
      ];
      const { first, next, through } = exportPeriod(month, today);
      for (const [query, ids, label] of choices) {
        const got = await exportOf(owner, `?month=${month}${query}`);
        const v = view(r, ids);
        expect(got.summary, label).toEqual(financeExportSummary(financeSummary(v, through), r.procedures));
        const mine = v.payments.filter((p) => { const d = format(new Date(p.receivedAt), "yyyy-MM-dd"); return d >= first && d < next; });
        expect(got.payments.map((p) => `${p.receiptNo} ${p.amount}`).sort(), label).toEqual(mine.map((p) => `${p.receiptNo} ${p.amount}`).sort());
        expect(got.payments.filter((p) => !isCredit(p.kind)).reduce((s, p) => s + p.amount, 0), label).toBe(got.summary.collected);
        expect(got.branchLabel).toBe(label);
        expect(got.clinicName).toBe(t.platform.accounts.find((a) => a.id === DEMO_CLINIC_ID)!.name);
      }
    });

    it("defaults to this Manila month and reads a past month to its last day", async () => {
      const now = await exportOf(owner, "");
      expect([now.month, now.through]).toEqual([today.slice(0, 7), today]);
      const last = format(subMonths(parseISO(today), 1), "yyyy-MM");
      const past = await exportOf(owner, `?month=${last}`);
      const { first, next, through } = exportPeriod(last, today);
      expect(past.through).toBe(through);
      expect(past.through.slice(0, 7)).toBe(last);
      // A past month's contents, not only its dates (the summary reads to month end, the rows close before today).
      const r = await rows();
      const v = view(r, [IMUS]);
      expect(past.summary).toEqual(financeExportSummary(financeSummary(v, through), r.procedures));
      const mine = v.payments.filter((p) => { const d = format(new Date(p.receivedAt), "yyyy-MM-dd"); return d >= first && d < next; });
      expect(past.payments.map((p) => `${p.receiptNo} ${p.amount}`).sort()).toEqual(mine.map((p) => `${p.receiptNo} ${p.amount}`).sort());
      expect(past.payments.filter((p) => !isCredit(p.kind)).reduce((s, p) => s + p.amount, 0)).toBe(past.summary.collected);
    });

    it("refuses a bad month, a future month, and branches the caller can't see", async () => {
      expect(await words(owner, "?month=2026-13")).toEqual([400, "month must be YYYY-MM"]);
      const ahead = format(addMonths(parseISO(today), 1), "yyyy-MM");
      expect(await words(owner, `?month=${ahead}`)).toEqual([400, `month must be from 2000-01 to ${today.slice(0, 7)}`]);
      expect(await words(admin, "?branch=all")).toEqual([403, "Reports across branches need two open branches you work at"]);
      expect(await words(admin, "?month=2026-13&branch=all")).toEqual([400, "month must be YYYY-MM"]); // 400 before 403
      expect((await t.call("post", "/reports/finance/exports", await t.as(FRONT_DESK), {})).status).toBe(403);
    });

    it("records one export in the audit log, and none for a refusal", async () => {
      const record = financeExportRecord(today.slice(0, 7), "All branches");
      const count = () => inClinic(DEMO_CLINIC_ID, () => t.prisma.auditEvent.count({ where: { record, action: "export" } }));
      const before = await count();
      await exportOf(owner, "?branch=all");
      expect(await count()).toBe(before + 1);
      await words(owner, "?branch=all&month=1999-12"); // 400
      expect(await count()).toBe(before + 1);
    });

    it("marks refunds and deposit moves, and withholds a restricted child's name", async () => {
      const post = (path: string, body: object) =>
        t.ok(request(t.app.getHttpServer()).post(`/api${path}`).set("Cookie", admin).set(IDEMPOTENCY_HEADER, crypto.randomUUID()).send(body), z.unknown(), 201);
      // A child with a done fluoride visit and its bill (finance.int.test.ts's doneFluoride).
      const child = await t.register();
      await t.call("post", `/patients/${child}/plan`, admin, { procedureCode: "fluoride", fee: pesos(800) });
      const visit = await t.start(child, admin);
      const note = (await t.call("post", `/patients/${child}/notes`, admin, { visitId: visit.id, templateId: "tpl_fluoride", values: { agent: "5% NaF varnish", teeth: [] }, behavior: [] })).body as { id: string };
      await t.call("post", `/notes/${note.id}/sign`, admin);
      await t.complete(visit.id, admin);
      const [item] = (await t.call("get", `/patients/${child}/plan`, admin)).body as { id: string }[];
      const bill = Invoice.parse(await post(`/patients/${child}/invoices`, { planItemIds: [item!.id] }));
      const cash = (amount: number, extra: object = {}) => ({ amount, method: "cash", receivedBy: "staff_cruz", ...extra });
      await post(`/invoices/${bill.id}/payments`, cash(pesos(500), { referenceNo: "REF-1" }));
      await post(`/invoices/${bill.id}/payments`, cash(-pesos(100), { note: "Paid twice" }));
      await post(`/patients/${child}/deposits`, cash(pesos(300)));
      await post(`/invoices/${bill.id}/apply-credit`, { amount: pesos(200), receivedBy: "staff_cruz" });
      await inClinic(DEMO_CLINIC_ID, () => t.prisma.patient.update({ where: { id: child }, data: { restrictedAt: new Date() } }));
      try {
        const got = await exportOf(owner, "?branch=all");
        const source = (await rows()).payments;
        for (const p of got.payments) {
          const s = source.find((x) => x.receiptNo === p.receiptNo && x.amount === p.amount)!;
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
        await inClinic(DEMO_CLINIC_ID, () => t.prisma.patient.update({ where: { id: child }, data: { restrictedAt: null } }));
      }
    });
  });
});
