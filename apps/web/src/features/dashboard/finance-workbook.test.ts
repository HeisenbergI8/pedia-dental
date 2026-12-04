import { describe, expect, it } from "vitest";
import { unzipSync, strFromU8 } from "fflate";
import writeExcelFile from "write-excel-file/node";
import { FinanceExport, MONEY_METHODS, RESTRICTED_NAME } from "@pedia/shared";
import { PESO_FORMAT, financeWorkbook, financeWorkbookFileName } from "./finance-workbook";

const row = { receiptNo: "AR-000001", patientName: "Ana Cruz", method: "cash", branchName: "Imus" } as const;
/** One row of each kind; the money rows (not the deposit credit) add up to `collected`, as the server guarantees. */
const report = FinanceExport.parse({
  month: "2026-12", through: "2026-12-04", generatedAt: "2026-12-04T07:05:00Z", clinicName: "Bulilit Dental", branchLabel: "All branches",
  requestedBy: "Carmen Dela Cruz",
  summary: {
    collected: 138_450,
    byMethod: [{ method: "cash", amount: 15_000 }, { method: "gcash", amount: 123_450 }],
    revenueByProcedure: [{ procedureCode: "fluoride", name: "Fluoride varnish", amount: 80_000, count: 1 }],
    discounts: 5_000, outstandingTotal: 70_000, owingPatients: 2, depositsHeld: 10_000,
  },
  payments: [
    { ...row, receivedAt: "2026-11-30T16:30:00Z", kind: "payment", method: "gcash", amount: 123_450, referenceNo: "0012345" },
    { ...row, receiptNo: "AR-000002", receivedAt: "2026-12-02T02:00:00Z", kind: "refund", amount: -10_000, reason: "Paid twice" },
    { ...row, receiptNo: "AR-000003", receivedAt: "2026-12-02T03:00:00Z", kind: "deposit", amount: 30_000, patientName: RESTRICTED_NAME },
    { ...row, receiptNo: "AR-000004", receivedAt: "2026-12-03T03:00:00Z", kind: "deposit_refund", amount: -5_000, reason: "Moving away" },
    { ...row, receiptNo: "CR-000001", receivedAt: "2026-12-03T04:00:00Z", kind: "credit_on_bill", method: "account_credit", amount: 20_000 },
    { ...row, receiptNo: "CR-000001", receivedAt: "2026-12-03T04:00:00Z", kind: "credit_off_deposit", method: "account_credit", amount: -20_000 },
  ],
});
const [summary, payments] = financeWorkbook(report);
type CellObj = { value?: unknown; type?: unknown; format?: string };
const cell = (c: unknown) => c as CellObj;
/** The Summary row whose first cell reads `label`. */
const line = (label: string) => summary!.data.find((r) => r[0] === label || cell(r[0])?.value === label)!;

describe("money report workbook", () => {
  it("puts every summary figure in pesos as numbers", () => {
    const s = report.summary;
    for (const [label, centavos] of [["Collected", s.collected], ["Discounts given", s.discounts], ["Outstanding balances now", s.outstandingTotal], ["Deposits held now", s.depositsHeld]] as const)
      expect(line(label)[1], label).toEqual({ value: centavos / 100, type: Number, format: PESO_FORMAT });
    expect(line("Outstanding balances now")[2]).toBe("2 patients owe, on the day this file was made");
  });

  it("lists every payment method, zeros included, and a total equal to Collected", () => {
    const at = summary!.data.findIndex((r) => cell(r[0])?.value === "Payment methods");
    const methods = summary!.data.slice(at + 1, at + 1 + MONEY_METHODS.length);
    expect(methods.map((r) => r[0])).toEqual(["Cash", "GCash", "Maya", "Card", "Bank transfer"]);
    expect(methods.map((r) => cell(r[1]).value)).toEqual([150, 1234.5, 0, 0, 0]);
    expect(cell(line("Total")[1]).value).toBe(cell(line("Collected")[1]).value);
  });

  it("writes one Payments row per payment with its type, sign and whether it counts", () => {
    expect(payments!.data).toHaveLength(report.payments.length + 1);
    expect(payments!.stickyRowsCount).toBe(1);
    const refund = payments!.data[2]!;
    expect([refund[4], cell(refund[6]).value, refund[7], refund[10]]).toEqual(["Refund", -100, "Yes", "Paid twice"]);
    const credit = payments!.data[5]!;
    expect([credit[4], credit[5], credit[7]]).toEqual(["Deposit used on bill", "From deposit", "No"]);
    expect(payments!.data[3]![3]).toBe(RESTRICTED_NAME);
  });

  it("the money rows marked Yes add up to Collected", () => {
    const yes = payments!.data.slice(1).filter((r) => r[7] === "Yes").reduce((s, r) => s + (cell(r[6]).value as number), 0);
    expect(Math.round(yes * 100)).toBe(report.summary.collected);
  });

  it("keeps receipt and reference numbers as text", () => {
    const first = payments!.data[1]!;
    expect(first[2]).toEqual({ value: "AR-000001", type: String, format: "@" });
    expect(first[9]).toEqual({ value: "0012345", type: String, format: "@" });
    expect(payments!.data[2]![9]).toBeNull();
  });

  it("names the file by month and branches", () => {
    expect(financeWorkbookFileName(report)).toBe("money-report-2026-12-all-branches.xlsx");
    expect(financeWorkbookFileName({ ...report, branchLabel: "Dasmariñas" })).toBe("money-report-2026-12-dasmarinas.xlsx");
  });

  it("writes a real file Excel can open, with both tabs, numbers as numbers and Manila days", async () => {
    const files = unzipSync(new Uint8Array(await writeExcelFile(financeWorkbook(report)).toBuffer()));
    const workbook = strFromU8(files["xl/workbook.xml"]!);
    expect(workbook).toContain('name="Summary"');
    expect(workbook).toContain('name="Payments"');
    const sheet = strFromU8(files["xl/worksheets/sheet2.xml"]!);
    const cells = [...sheet.matchAll(/<c ([^>]*)>(?:<f>[^<]*<\/f>)?<v>([^<]*)<\/v><\/c>/g)].map(([, attrs, v]) => ({ attrs: attrs!, v: v! }));
    // 00:30 on 1 December in Manila is Excel day 46357 (2026-12-01), not 30 November.
    expect(cells.find((c) => /\br="A2"/.test(c.attrs))?.v).toBe("46357");
    const amount = cells.find((c) => /\br="G2"/.test(c.attrs))!;
    expect(amount.v).toBe("1234.5");
    expect(amount.attrs).not.toMatch(/t="(s|inlineStr|str)"/);
  });
});
