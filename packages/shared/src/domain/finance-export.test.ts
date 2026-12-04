import { describe, expect, it } from "vitest";
import type { Invoice, Payment } from "../schemas/billing";
import { financeSummary } from "./finance";
import { exportMonthRefusal, exportPeriod, financeExportRecord, financeExportRow, financeExportSummary, paymentKind } from "./finance-export";
import { pesos } from "./money";

const local = (m: number, d: number, h = 10) => new Date(2026, m - 1, d, h).toISOString();
const base = { clinicId: "c", branchId: "b", patientId: "p1", receiptNo: "AR-000001", receivedBy: "staff_cruz", receivedAt: local(12, 2) };
const row = (p: Partial<Payment>): Payment => ({ ...base, id: "x", amount: pesos(100), method: "cash", ...p });

describe("finance export rules", () => {
  it("takes 2000-01 to the current month and refuses the rest with the range", () => {
    const today = "2026-12-04";
    expect(exportMonthRefusal("2026-12", today)).toBeUndefined();
    expect(exportMonthRefusal("2000-01", today)).toBeUndefined();
    expect(exportMonthRefusal("2027-01", today)).toBe("month must be from 2000-01 to 2026-12");
    expect(exportMonthRefusal("1999-12", today)).toBe("month must be from 2000-01 to 2026-12");
    for (const bad of ["2026-13", "2026-1", ""]) expect(exportMonthRefusal(bad, today)).toBe("month must be YYYY-MM");
  });

  it("reads a past month to its last day and the running month to today", () => {
    expect(exportPeriod("2026-11", "2026-12-04")).toEqual({ first: "2026-11-01", next: "2026-12-01", through: "2026-11-30" });
    expect(exportPeriod("2026-12", "2026-12-04")).toEqual({ first: "2026-12-01", next: "2027-01-01", through: "2026-12-04" });
    expect(exportPeriod("2024-02", "2026-12-04").through).toBe("2024-02-29");
  });

  it("names every kind of payment row", () => {
    expect([
      row({ invoiceId: "A" }),
      row({ invoiceId: "A", amount: -pesos(100) }),
      row({}),
      row({ amount: -pesos(100) }),
      row({ invoiceId: "A", method: "account_credit" }),
      row({ appliedTo: "A", method: "account_credit", amount: -pesos(100) }),
    ].map(paymentKind)).toEqual(["payment", "refund", "deposit", "deposit_refund", "credit_on_bill", "credit_off_deposit"]);
  });

  it("keeps a refund's reason and drops any other row's note", () => {
    const refund = financeExportRow(row({ invoiceId: "A", amount: -pesos(100), note: "Overpaid", referenceNo: "R1" }), "Ana Cruz", "Imus");
    expect(refund).toMatchObject({ kind: "refund", reason: "Overpaid", referenceNo: "R1", patientName: "Ana Cruz", branchName: "Imus" });
    expect(financeExportRow(row({ invoiceId: "A", note: "Paid by tita" }), "Ana Cruz", "Imus")).not.toHaveProperty("reason");
  });

  it("names the month and the branches", () => {
    expect(financeExportRecord("2026-12", "All branches")).toBe("Money report, December 2026 (All branches)");
  });

  it("picks the month's figures and names procedures, falling back to the code", () => {
    const invoices: Invoice[] = [
      { id: "A", clinicId: "c", branchId: "b", patientId: "p1", issuedAt: local(12, 1), discount: pesos(50), lines: [{ procedureCode: "fluoride", description: "Fluoride", amount: pesos(900) }] },
      { id: "B", clinicId: "c", branchId: "b", patientId: "p2", issuedAt: local(12, 2), discount: 0, lines: [{ procedureCode: "gone", description: "Old", amount: pesos(500) }] },
    ];
    const payments = [row({ id: "1", invoiceId: "A", amount: pesos(400) }), row({ id: "2", invoiceId: "B", patientId: "p2", amount: pesos(500), method: "gcash" }), row({ id: "3", amount: pesos(300) })];
    const s = financeSummary({ invoices, payments, appointments: [] }, "2026-12-04");
    const got = financeExportSummary(s, [{ code: "fluoride", name: "Fluoride varnish" }]);
    expect(got.collected).toBe(s.collected.month);
    expect(got.collected).toBe(pesos(1200));
    expect(got.owingPatients).toBe(s.outstanding.length);
    expect(got.revenueByProcedure.map((r) => r.name).sort()).toEqual(["Fluoride varnish", "gone"]);
    expect([got.discounts, got.outstandingTotal, got.depositsHeld]).toEqual([s.discounts, s.outstandingTotal, s.depositsHeld]);
  });
});
