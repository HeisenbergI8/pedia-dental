import { describe, expect, it } from "vitest";
import { FeeForm } from "@/features/clinic/components/fee-dialog";

const read = (fee: string) => {
  const r = FeeForm.safeParse({ fee });
  return r.success ? r.data.fee : r.error.issues[0]!.message;
};

describe("a typed fee, in pesos", () => {
  it("becomes centavos, a typed 0 included", () => {
    expect(["2300", "2300.50", " 0 ", "0.29", "10000000"].map(read)).toEqual([230_000, 230_050, 0, 29, 1_000_000_000]);
  });
  it("is refused when blank, not a number, negative, too precise or too big", () => {
    expect(["", "abc", "-1", "1.005", "10000000.01"].map(read)).toEqual([
      "Enter an amount in pesos", "Enter an amount in pesos", "Can't be below zero", "Up to two decimal places", "Amounts can be at most ₱10,000,000",
    ]);
  });
});
