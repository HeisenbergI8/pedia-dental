import { format, parseISO } from "date-fns";
import { MONEY_METHODS, PAYMENT_KIND_LABEL, exportMonthLabel, isMoneyIn, type FinanceExport } from "@pedia/shared";
import type { Cell, SheetData } from "write-excel-file/browser";
import { METHOD_LABEL } from "@/features/billing/api";
import { manilaDay, manilaTime } from "@/features/billing/manila-time";
import { saveFile } from "@/lib/save-file";

/** One tab, in write-excel-file 4.x's multi-sheet shape. `import type` only: the library itself loads on first download. */
export type Sheet = { sheet: string; data: SheetData; columns: { width: number }[]; stickyRowsCount?: number };

/** Pesos as numbers, so Excel and Google Sheets sum them (decision 8); negatives with a minus, as formatPeso does. */
export const PESO_FORMAT = '"₱"#,##0.00;-"₱"#,##0.00';
const peso = (centavos: number): Cell => ({ value: centavos / 100, type: Number, format: PESO_FORMAT });
const bold = (value: string): Cell => ({ value, fontWeight: "bold" });
/** Text Excel won't turn into a number or a date: receipt and reference numbers. */
const text = (value: string | undefined): Cell => (value ? { value, type: String, format: "@" } : null);
/** The payment's Manila day as an Excel date: that day at 00:00 UTC (the "real file" test pins the serial written). */
const excelDay = (iso: string): Cell => ({ value: new Date(`${manilaDay(iso)}T00:00:00Z`), type: Date, format: "d mmm yyyy" });
const dayLabel = (ymd: string) => format(parseISO(ymd), "d MMM yyyy");

function summarySheet(x: FinanceExport): Sheet {
  const s = x.summary;
  const owe = s.owingPatients === 1 ? "1 patient owes" : `${s.owingPatients} patients owe`;
  const methodRows = MONEY_METHODS.map((m): Cell[] => [METHOD_LABEL[m], peso(s.byMethod.find((b) => b.method === m)?.amount ?? 0)]);
  const revenueRows = s.revenueByProcedure.length
    ? s.revenueByProcedure.map((r): Cell[] => [r.name, r.count, peso(r.amount)])
    : [["Nothing billed this month.", null, null]];
  return {
    sheet: "Summary",
    columns: [{ width: 34 }, { width: 18 }, { width: 46 }],
    data: [
      [bold(x.clinicName)],
      [bold(`Money report: ${exportMonthLabel(x.month)}`)],
      ["Branches", x.branchLabel],
      ["Covers", `${dayLabel(`${x.month}-01`)} to ${dayLabel(x.through)}`],
      ["Made", `${dayLabel(manilaDay(x.generatedAt))}, ${manilaTime(x.generatedAt)} by ${x.requestedBy}`],
      [],
      ["Collected", peso(s.collected), "Net of refunds, deposits included"],
      ["Discounts given", peso(s.discounts), "On bills issued this month"],
      ["Outstanding balances now", peso(s.outstandingTotal), `${owe}, on the day this file was made`],
      ["Deposits held now", peso(s.depositsHeld), "Paid in advance, not yet applied"],
      [],
      [bold("Payment methods"), bold("Amount")],
      ...methodRows,
      [bold("Total"), peso(s.collected)],
      [],
      [bold("Revenue by procedure"), bold("Count"), bold("Amount (before discounts)")],
      ...revenueRows,
      [],
      ["Notes"],
      ["Voided bills are left out of every figure."],
      ["Receipt numbers are acknowledgment receipts (AR-, CR-), not BIR official receipts."],
      ["\"Deposit used\" rows on the Payments tab move money already collected, so they are not in Collected."],
    ],
  };
}

const PAYMENT_HEAD = ["Date", "Time", "Receipt no.", "Patient", "Type", "Method", "Amount", "In collected", "Branch", "Reference no.", "Refund reason"];

function paymentsSheet(x: FinanceExport): Sheet {
  return {
    sheet: "Payments",
    stickyRowsCount: 1,
    columns: [12, 10, 13, 28, 26, 14, 14, 12, 18, 18, 36].map((width) => ({ width })),
    data: [
      PAYMENT_HEAD.map(bold),
      ...x.payments.map((p): Cell[] => [
        excelDay(p.receivedAt), manilaTime(p.receivedAt), text(p.receiptNo), p.patientName, PAYMENT_KIND_LABEL[p.kind],
        METHOD_LABEL[p.method], peso(p.amount), isMoneyIn(p) ? "Yes" : "No", p.branchName, text(p.referenceNo), p.reason ?? null,
      ]),
    ],
  };
}

/** The money report's two tabs (decision 5). Pure: tests read the cells without writing a file. */
export const financeWorkbook = (x: FinanceExport): Sheet[] => [summarySheet(x), paymentsSheet(x)];

/** "money-report-2026-12-all-branches.xlsx"; accents dropped ("Dasmariñas" → "dasmarinas"). */
export const financeWorkbookFileName = (x: FinanceExport) =>
  `money-report-${x.month}-${x.branchLabel.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}.xlsx`;

/** Builds the .xlsx in the browser and saves it. write-excel-file loads on the first download, not with the page. */
export async function downloadFinanceWorkbook(x: FinanceExport): Promise<void> {
  const { default: writeExcelFile } = await import("write-excel-file/browser");
  saveFile(await writeExcelFile(financeWorkbook(x)).toBlob(), financeWorkbookFileName(x));
}
