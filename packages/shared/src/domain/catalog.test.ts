import { describe, expect, it } from "vitest";
import {
  branchArchivedMessage, chairAddedRecord, chairArchiveProblem, chairArchivedMessage, chairArchivedRecord, chairLabel, chairNameProblem, chairNotBookable,
  chairRenamedRecord, feeChangedRecord,
} from "./catalog";

const one = { id: "c1", name: "Chair 1", archived: false };
const two = { id: "c2", name: "Chair 2" }; // an older API sends no `archived`: open
const gone = { id: "c3", name: "Chair 3", archived: true };

describe("chairs", () => {
  it("refuses a name another open chair has, ignoring case and spaces", () => {
    expect(chairNameProblem("chair  2", "Imus", [one, two, gone])).toBe("Imus already has a chair called Chair 2. Choose another name.");
    expect(chairNameProblem("Chair 3", "Imus", [one, two, gone])).toBeUndefined(); // an archived chair's name is free
    expect(chairNameProblem("CHAIR 1", "Imus", [one, two], "c1")).toBeUndefined(); // its own, in another case
  });

  it("won't archive the last open chair, whatever else is true", () => {
    const last = "Chair 1 is the only open chair at Imus. Add another chair before archiving it.";
    expect(chairArchiveProblem(one, "Imus", { chairs: [one, gone], upcoming: 0 })).toBe(last);
    expect(chairArchiveProblem(one, "Imus", { chairs: [one, gone], upcoming: 3 })).toBe(last);
  });

  it("won't archive a chair with bookings to come, and will without", () => {
    expect(chairArchiveProblem(two, "Imus", { chairs: [one, two], upcoming: 3 })).toBe("Chair 2 has 3 upcoming appointments. Move or cancel them first.");
    expect(chairArchiveProblem(two, "Imus", { chairs: [one, two], upcoming: 1 })).toBe("Chair 2 has 1 upcoming appointment. Move or cancel it first.");
    expect(chairArchiveProblem(two, "Imus", { chairs: [one, two], upcoming: 0 })).toBeUndefined();
  });

  it("says the rest in plain words", () => {
    expect(chairArchivedMessage("Chair 2")).toBe("Chair 2 is archived, so it can't be renamed.");
    expect(chairNotBookable("Chair 2")).toBe("Chair 2 is archived. Choose another chair.");
    expect(branchArchivedMessage("Imus")).toBe("Imus is archived. Reopen it first.");
    expect([chairLabel(two), chairLabel(gone)]).toEqual(["Chair 2", "Chair 3 (archived)"]);
  });
});

describe("audit records", () => {
  it("name what changed", () => {
    expect(chairAddedRecord("Chair 4", "Imus")).toBe("Chair (Chair 4, Imus)");
    expect(chairRenamedRecord("Chair 2", "Surgery room", "Imus")).toBe("Chair (renamed: Chair 2 to Surgery room, Imus)");
    expect(chairArchivedRecord("Chair 2", "Imus")).toBe("Chair (archived: Chair 2, Imus)");
    expect(feeChangedRecord({ name: "Restoration", fee: 200_000 }, 230_000)).toBe("Fee (Restoration: ₱2,000.00 to ₱2,300.00)");
  });

  it("fit the audit column", () => {
    expect(chairAddedRecord("Chair 4", "a".repeat(191))).toHaveLength(191);
  });
});
