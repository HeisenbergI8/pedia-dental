import { describe, expect, it } from "vitest";
import { ResetStaffPasswordResult } from "../schemas/clinic";
import { TEXT_COLUMN_MAX } from "../schemas/common";
import { OpeningHours } from "../schemas/tenancy";
import {
  DEFAULT_OPENING_HOURS,
  NEVER_LIMITED,
  STAFF_PASSWORD_RESETS_PER_HOUR,
  STAFF_RESET_LIMIT_MESSAGE,
  TIER_LIMITS,
  TIER_SUPPORT,
  type TierLimits,
  accountUsage,
  archiveProblem,
  canAddUnder,
  formatTin,
  holdsRole,
  isActiveStaff,
  limitMessage,
  reportBranchFilter,
  rolesOf,
  transferProblem,
  branchNameProblem,
  canOwn,
  ownerResetProblem,
  ownerResetRecord,
  passwordResetRecord,
  phonesOnFile,
  usableBranches,
  worksAt,
} from "./tenancy";

describe("tier limits", () => {
  it("never limits patient care: the switches are exactly the five scale and service ones", () => {
    const switches = Object.keys(TIER_LIMITS.small).filter((k) => typeof TIER_LIMITS.small[k as keyof TierLimits] === "boolean");
    expect(switches.sort()).toEqual(["appointmentRequests", "crossBranchViews", "customLetterhead", "designIncluded", "financeExport"]);
    expect(NEVER_LIMITED).toContain("the chart");
  });

  it("only ever raises a limit from Starter to Pro (a downgrade is the only way to be over)", () => {
    for (const k of ["branches", "staffLogins", "storageBytes", "textParts"] as const) {
      const [s, m, b] = (["small", "mid", "big"] as const).map((t) => TIER_LIMITS[t][k] ?? Infinity);
      expect(s! <= m! && m! <= b!).toBe(true);
    }
  });

  it("gives every tier a support level (D12)", () => {
    expect((["small", "mid", "big"] as const).map((t) => TIER_SUPPORT[t].channel)).toEqual(["email", "chat", "contact"]);
  });

  it("matches feature 16 (revised): Starter 1 branch and 10 logins, Clinic 3 and 30, Pro unlimited", () => {
    expect([TIER_LIMITS.small, TIER_LIMITS.mid, TIER_LIMITS.big].map((t) => [t.branches, t.staffLogins])).toEqual([
      [1, 10],
      [3, 30],
      [null, null],
    ]);
  });

  it("blocks only the next one, so a downgraded account keeps what it has", () => {
    expect(canAddUnder("small", "branches", 0)).toBe(true);
    expect(canAddUnder("small", "branches", 1)).toBe(false);
    expect(canAddUnder("small", "staffLogins", 12)).toBe(false); // over the limit after a downgrade: no error, no new login
    expect(canAddUnder("big", "staffLogins", 10_000)).toBe(true);
  });

  it("gives cross-branch views to Mid and Big; the heading font is on every plan (billing #8)", () => {
    expect(TIER_LIMITS.small.crossBranchViews).toBe(false);
    expect(TIER_LIMITS.mid.crossBranchViews).toBe(true);
    expect(Object.values(TIER_LIMITS).every((l) => !("headingFont" in l))).toBe(true);
  });
});

describe("opening hours", () => {
  it("accepts the default hours and refuses closing before opening", () => {
    expect(OpeningHours.safeParse(DEFAULT_OPENING_HOURS).success).toBe(true);
    expect(OpeningHours.safeParse({ ...DEFAULT_OPENING_HOURS, closesAt: 7 * 60 }).success).toBe(false);
  });
});

describe("roles and usable branches", () => {
  const b = (id: string, archived = false) => ({ clinicId: "c", id, name: id, address: "a", phone: "p", openingHours: DEFAULT_OPENING_HOURS, archived });
  const all = [b("imus"), b("dasma"), b("old", true)];
  it("gives the Owner every open branch, staff their assignments, and nobody an archived one", () => {
    expect(usableBranches(["owner", "dentist"], ["imus"], all).map((x) => x.id)).toEqual(["imus", "dasma"]);
    expect(usableBranches(["admin"], ["imus"], all).map((x) => x.id)).toEqual(["imus"]);
    expect(usableBranches(["dentist"], ["imus", "old"], all).map((x) => x.id)).toEqual(["imus"]);
  });
  it("lists every role held, highest first, for an Owner and for any staff role with a second one", () => {
    expect(rolesOf({ role: "dentist", isOwner: true })).toEqual(["owner", "dentist"]);
    expect(rolesOf({ role: "admin", alsoRoles: ["dentist"] })).toEqual(["admin", "dentist"]);
    expect(rolesOf({ role: "front_desk", alsoRoles: ["admin"] })).toEqual(["admin", "front_desk"]);
    expect(holdsRole({ role: "admin", alsoRoles: ["dentist"] }, "dentist")).toBe(true);
    expect(holdsRole({ role: "front_desk" }, "dentist")).toBe(false);
  });
  it("says who works at a branch: their assignment, or every branch for the Owner", () => {
    expect(worksAt({ role: "dentist", branchIds: ["imus"] }, b("dasma"))).toBe(false);
    expect(worksAt({ role: "dentist", branchIds: ["imus"], isOwner: true }, b("dasma"))).toBe(true);
    expect(worksAt({ role: "front_desk", branchIds: ["dasma"] }, b("dasma"))).toBe(true);
    expect(worksAt({ role: "front_desk", branchIds: ["dasma"], deactivatedAt: "2026-10-01T00:00:00.000Z" }, b("dasma"))).toBe(false);
  });
});

describe("limits in use (decisions #8, #10, #37)", () => {
  const s = (fullName: string, branchIds: string[], extra: Partial<{ isOwner: boolean; deactivatedAt: string }> = {}) => ({ fullName, branchIds, ...extra });
  it("counts open branches and active logins, the Owner included", () => {
    const usage = accountUsage({
      branches: [{ archived: false }, { archived: true }],
      staff: [s("Owner", ["a"], { isOwner: true }), s("Gone", ["a"], { deactivatedAt: "2026-10-01T00:00:00.000Z" }), s("Here", ["a"])],
    });
    expect(usage).toEqual({ branches: 1, staffLogins: 2 });
    expect(isActiveStaff({ deactivatedAt: undefined })).toBe(true);
  });

  it("says the limit and how to lift it, the same words everywhere", () => {
    expect(limitMessage("small", "branches")).toBe("Your Starter plan includes 1 branch. Contact Primolar to upgrade.");
    expect(limitMessage("small", "staffLogins")).toBe("Your Starter plan includes 10 staff logins. Contact Primolar to upgrade.");
    expect(limitMessage("mid", "branches")).toBe("Your Clinic plan includes 3 branches. Contact Primolar to upgrade.");
  });

  it("never archives the last open branch, strands a login, or drops a booking (decision #22)", () => {
    const branches = [{ id: "imus", archived: false }, { id: "dasma", archived: false }, { id: "old", archived: true }];
    const imus = { id: "imus", name: "Imus" };
    const staff = [s("Owner", ["imus"], { isOwner: true }), s("Liza Cruz", ["imus"]), s("Ana Reyes", ["imus", "dasma"])];
    expect(archiveProblem(imus, { branches: branches.filter((b) => b.id !== "dasma"), staff: [], upcoming: 0 })).toMatch(/always keeps one open branch/);
    expect(archiveProblem(imus, { branches, staff, upcoming: 0 })).toBe("Liza Cruz works only at Imus. Deactivate them first.");
    const free = staff.filter((x) => x.fullName !== "Liza Cruz");
    expect(archiveProblem(imus, { branches, staff: free, upcoming: 2 })).toBe("Imus has 2 upcoming appointments. Move or cancel them first.");
    expect(archiveProblem(imus, { branches, staff: free, upcoming: 0 })).toBeUndefined();
    // A deactivated login doesn't hold a branch open.
    expect(archiveProblem(imus, { branches, staff: [...free, s("Gone", ["imus"], { deactivatedAt: "2026-10-01T00:00:00.000Z" })], upcoming: 0 })).toBeUndefined();
  });

  it("formats a TIN as typed (decision #42)", () => {
    expect(formatTin("123456789")).toBe("123-456-789");
    expect(formatTin("123 456 789 0001")).toBe("123-456-789-0001");
    expect(formatTin("12345")).toBe("123-45");
  });
});

describe("reportBranchFilter (decision #20)", () => {
  const branch = (id: string) => ({ clinicId: "c", id, name: id, address: "a", phone: "p", openingHours: DEFAULT_OPENING_HOURS, archived: false });
  const two = [branch("branch_a"), branch("branch_b")];
  it("is not offered on Small", () => expect(reportBranchFilter("small", ["owner", "dentist"], two)).toBeUndefined());
  it("is not offered at a single branch", () => expect(reportBranchFilter("mid", ["owner"], [two[0]!])).toBeUndefined());
  it("gives the Owner every branch and All branches", () =>
    expect(reportBranchFilter("mid", ["owner", "dentist"], two)).toEqual({ branches: two, all: true }));
  it("gives staff at two branches those two, without All branches", () =>
    expect(reportBranchFilter("big", ["admin"], two)).toEqual({ branches: two, all: false }));
});

describe("transferProblem (decision #13)", () => {
  const staff = [
    { id: "s_owner", fullName: "Dr. Owner", isOwner: true, role: "dentist" as const },
    { id: "s_admin", fullName: "Ana Admin", role: "admin" as const },
    { id: "s_gone", fullName: "Gil Gone", role: "admin" as const, deactivatedAt: "2026-10-01T00:00:00.000Z" },
    { id: "s_desk", fullName: "Fe Desk", role: "front_desk" as const },
    { id: "s_desk_dentist", fullName: "Dr. Desk", role: "front_desk" as const, alsoRoles: ["dentist" as const] },
  ];
  it("allows an active admin login", () => expect(transferProblem(staff, "s_admin")).toBeUndefined());
  it("refuses front desk (the Owner is an admin or a dentist, as at sign-up)", () =>
    expect(transferProblem(staff, "s_desk")).toBe("The Owner must be an admin or a dentist. Fe Desk works at the front desk."));
  it("allows front desk who is also a dentist", () => expect(transferProblem(staff, "s_desk_dentist")).toBeUndefined());
  it("refuses a deactivated login", () => expect(transferProblem(staff, "s_gone")).toMatch(/deactivated/));
  it("refuses the current Owner", () => expect(transferProblem(staff, "s_owner")).toMatch(/already the Owner/));
  it("refuses someone outside the account", () => expect(transferProblem(staff, "staff_elsewhere")).toMatch(/Choose/));
});

describe("canOwn", () => {
  it("is admins and dentists, as a job or a second role, never front desk only", () => {
    expect([canOwn({ role: "admin" }), canOwn({ role: "dentist" }), canOwn({ role: "front_desk" }), canOwn({ role: "front_desk", alsoRoles: ["admin"] })]).toEqual([
      true, true, false, true,
    ]);
  });
});

describe("branchNameProblem (open branch names are unique)", () => {
  const branches = [
    { id: "b1", name: "Imus Branch", archived: false },
    { id: "b2", name: "Old Site", archived: true },
  ];
  it("refuses an open branch's name, ignoring case and spaces", () => {
    expect(branchNameProblem("  imus  BRANCH ", branches)).toBe("There is already an open branch called Imus Branch. Choose another name.");
    expect(branchNameProblem("ImusBranch", branches)).toMatch(/already an open branch/);
  });
  it("allows a new name, an archived branch's name, and a branch keeping its own name", () => {
    expect(branchNameProblem("Bacoor", branches)).toBeUndefined();
    expect(branchNameProblem("Old Site", branches)).toBeUndefined();
    expect(branchNameProblem("imus branch", branches, "b1")).toBeUndefined();
  });
});

describe("limitMessage while a downgrade waits (bot report #19)", () => {
  it("names the smaller plan and its date, so it agrees with a Plan page that still shows the current plan", () => {
    expect(limitMessage("small", "branches", "2026-12-19")).toBe(
      "Your plan moves to Starter on 19 December 2026, and Starter includes 1 branch. Contact Primolar to keep your current plan.",
    );
    expect(limitMessage("small", "branches")).toBe("Your Starter plan includes 1 branch. Contact Primolar to upgrade.");
  });
});

describe("the Owner's staff password reset (decisions.md: feature-staff-password-reset)", () => {
  it("names who was reset in the audit trail, and stays inside the column", () => {
    expect(passwordResetRecord("Nora Ramos")).toBe("Staff login (password reset: Nora Ramos)");
    expect(passwordResetRecord("N".repeat(TEXT_COLUMN_MAX))).toHaveLength(TEXT_COLUMN_MAX);
  });

  it("allows 10 resets per Owner login per hour, and says so plainly past it (decision 9)", () => {
    expect(STAFF_PASSWORD_RESETS_PER_HOUR).toBe(10);
    expect(STAFF_RESET_LIMIT_MESSAGE).toBe("Too many password resets in the last hour. Try again later.");
  });

  it("never carries a PIN in a reset's answer (decision 6)", () => {
    const staff = { id: "s1", clinicId: "c1", fullName: "Nora Ramos", role: "front_desk", branchIds: ["b1"] };
    expect(ResetStaffPasswordResult.parse({ staff, temporaryPassword: "Kp7m-3xQa-9tLz", pin: "1234" })).not.toHaveProperty("pin");
  });
});

describe("Primolar resets the Owner's password (feature-password-pin-reset)", () => {
  const phones = [{ branch: "Imus", phone: "(046) 555 0142" }];
  const owner = { id: "s1", fullName: "Dr. Carla Uno", deactivated: false };
  const asked = { ownerId: "s1", phone: "(046) 555 0142" };

  it("lists each open branch's number once, in order, and none for an archived branch or a blank number", () => {
    expect(phonesOnFile([
      { name: "Imus", phone: "(046) 555 0142", archived: false },
      { name: "Old", phone: "(046) 555 0100", archived: true },
      { name: "Bacoor", phone: "046-555-0142", archived: false }, // the same number, written another way
      { name: "Kawit", phone: " ", archived: false },
      { name: "Silang", phone: "0917 555 0101", archived: false },
    ])).toEqual([{ branch: "Imus", phone: "(046) 555 0142" }, { branch: "Silang", phone: "0917 555 0101" }]);
  });

  it("says why an Owner's password can't be reset, in this order", () => {
    const gone = { ...owner, id: "s2", fullName: "Dr. Ben Dos", deactivated: true };
    expect(ownerResetProblem({ phones: [], justReset: true }, asked)).toBe("This clinic has no Owner on record.");
    expect(ownerResetProblem({ owner: gone, phones: [], justReset: true }, asked)).toBe("Dr. Ben Dos is now the Owner. Close this and start again.");
    expect(ownerResetProblem({ owner: { ...owner, deactivated: true }, phones: [], justReset: true }, asked)).toBe("Dr. Carla Uno's login is deactivated. Transfer ownership to someone else first.");
    expect(ownerResetProblem({ owner, phones: [], justReset: true }, asked)).toBe("That number is no longer on file. Close this and start again.");
    expect(ownerResetProblem({ owner, phones, justReset: true }, asked)).toBe("Dr. Carla Uno's password was reset less than a minute ago. Check with your team, or try again in a minute.");
    expect(ownerResetProblem({ owner, phones, justReset: false }, asked)).toBeUndefined();
  });

  it("names who was reset, cut to the audit column", () => {
    expect(ownerResetRecord("Dr. Carla Uno")).toBe("Owner login (password reset by Primolar: Dr. Carla Uno)");
    expect(ownerResetRecord("N".repeat(TEXT_COLUMN_MAX))).toHaveLength(TEXT_COLUMN_MAX);
  });
});
