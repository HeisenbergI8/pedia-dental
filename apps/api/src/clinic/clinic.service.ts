import { BadRequestException, ConflictException, Inject, Injectable, PayloadTooLargeException } from "@nestjs/common";
import {
  Branch, Chair, ClinicContext, DUPLICATE_EMAIL_MESSAGE, Procedure, StaffRole, duplicateNameMessage, holdsRole, isActiveStaff, manilaMonth, sameClinicName,
  type ClinicAccount, type ClinicUsage, type Role, type StaffMember, type Tier, type UpdateBrandingInput, type UpdateClinicProfileInput,
} from "@pedia/shared";
import { z } from "zod";
import type { SlotRefs } from "../appointments/appointment.rules";
import type { ClinicIdentity } from "../auth/identity.service";
import { Clock } from "../common/clock";
import { ENV, textsOn, type Env } from "../config/env";
import { OutboxService } from "../outbox/outbox.service";
import { PrismaService } from "../prisma/prisma.service";
import { runInTransaction, type Tx } from "../prisma/transaction";
import { DELETE_FILE } from "../storage/delete-file.handler";
import { StorageService, type StoredFile } from "../storage/storage.service";
import { lockAccount, ownClinicId } from "./account-lock";
import { BRANCH_COLUMNS } from "./branches.service";
import { brandingRefusal, logoUrlOf, toClinicAccount, toStaffMember } from "./clinic.views";
import { usageOf } from "./limits";
import { UsageService } from "../usage/usage.service";
import { cleanLogo, isDemoLogo, type LogoUpload } from "./logo";

/** The clinic account's reads (features/clinic/mocks.ts). Tenant reads are scoped by the extension; ClinicAccount by the identity's clinic. */
@Injectable()
export class ClinicService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly outbox: OutboxService,
    private readonly clock: Clock,
    private readonly usageCounts: UsageService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** GET /clinic: the account, the branches this login may use, the device's branch (validated by the guard) and the logo. */
  async context(who: ClinicIdentity, activeBranchId: string): Promise<ClinicContext> {
    const account = toClinicAccount(await this.prisma.clinicAccount.findUniqueOrThrow({ where: { id: who.clinicId } }));
    return ClinicContext.parse({ account, branches: who.branches, activeBranchId, logoUrl: logoUrlOf(account.logoRef), textsOn: textsOn(this.env) });
  }

  /** GET /branches: every branch, archived ones too (decision #22); /clinic lists only the usable ones. */
  async branches(): Promise<Branch[]> {
    return (await this.prisma.branch.findMany({ orderBy: [{ position: "asc" }, { id: "asc" }] })).map((b) => Branch.parse(b));
  }

  /** GET /staff: deactivated ones too, so their names stay on what they recorded (decision #23). */
  async staff(viewer: readonly Role[]): Promise<StaffMember[]> {
    return (await this.prisma.staff.findMany({ orderBy: [{ position: "asc" }, { id: "asc" }] })).map((s) => toStaffMember(s, viewer));
  }
  /** The reference data slotRefusal needs, read in the booking's transaction (after lockAccount): small tables. */
  async scheduleRefs(tx: Tx = this.prisma): Promise<Pick<SlotRefs, "staff" | "branches" | "chairs"> & { chairOrder: Map<string, number> }> {
    const staff = await tx.staff.findMany({ select: { id: true, fullName: true, role: true, alsoRoles: true, isOwner: true, branchIds: true, deactivatedAt: true } });
    const branches = await tx.branch.findMany({ select: BRANCH_COLUMNS });
    const chairs = await tx.chair.findMany({ select: { id: true, branchId: true, name: true }, orderBy: [{ position: "asc" }, { id: "asc" }] });
    return {
      staff: staff.map((s) => ({
        ...s, alsoRoles: StaffRole.array().parse(s.alsoRoles), branchIds: z.array(z.string()).parse(s.branchIds), deactivatedAt: s.deactivatedAt?.toISOString(),
      })),
      branches: branches.map((b) => Branch.parse(b)), chairs, chairOrder: new Map(chairs.map((c, i) => [c.id, i])),
    };
  }

  /** The names Today shows (todaySummary's `staff`): deactivated ones too, as their appointments keep them. */
  async staffNames(): Promise<{ id: string; fullName: string }[]> {
    return this.prisma.staff.findMany({ select: { id: true, fullName: true }, orderBy: [{ position: "asc" }, { id: "asc" }] });
  }

  /** The signed-in clinic's name, for a copy of records' heading (B13c2a). */
  async name(): Promise<string> {
    const { name } = await this.prisma.clinicAccount.findUniqueOrThrow({ where: { id: ownClinicId() }, select: { name: true } });
    return name;
  }

  /** The account's tier (the reports' cross-branch rule). */
  async tier(): Promise<Tier> {
    return (await this.prisma.clinicAccount.findUniqueOrThrow({ where: { id: ownClinicId() }, select: { tier: true } })).tier;
  }

  /** Any staff row of this clinic, deactivated included (the mock's db.staff: a document names who issued it then). */
  async staffRoles(id: string): Promise<Pick<StaffMember, "role" | "alsoRoles"> | undefined> {
    const s = await this.prisma.staff.findUnique({ where: { id }, select: { role: true, alsoRoles: true } });
    return s ? { role: s.role, alsoRoles: StaffRole.array().parse(s.alsoRoles) } : undefined; // another clinic's id reads as missing
  }

  /** New money is received by someone who works here now (decision #23): an active staff row of this clinic. */
  async isActiveStaff(id: string): Promise<boolean> {
    return (await this.prisma.staff.count({ where: { id, deactivatedAt: null } })) > 0;
  }

  /** Is `id` an active login of this clinic holding the dentist role (visits/mocks.ts)? In the caller's transaction. */
  async isActiveDentist(id: string, tx: Tx = this.prisma): Promise<boolean> {
    const s = await tx.staff.findUnique({ where: { id }, select: { role: true, alsoRoles: true, deactivatedAt: true } });
    if (!s) return false; // another clinic's id reads as missing (tenant extension)
    const alsoRoles = StaffRole.array().parse(s.alsoRoles);
    return holdsRole({ role: s.role, alsoRoles }, "dentist") && isActiveStaff({ deactivatedAt: s.deactivatedAt?.toISOString() });
  }
  /** One procedure by code (plan/mocks.ts), in the caller's transaction. undefined when this clinic has none. */
  async procedure(code: string, tx: Tx = this.prisma): Promise<Pick<Procedure, "code" | "name" | "perTooth"> | undefined> {
    const row = await tx.procedure.findFirst({ where: { code }, select: { code: true, name: true, perTooth: true } });
    return row ?? undefined;
  }


  /** GET /chairs: every branch's, archived branches' too, so a chair in a child's history still resolves (useChairs). */
  async chairs(): Promise<Chair[]> {
    const rows = await this.prisma.chair.findMany({ select: { id: true, clinicId: true, branchId: true, name: true }, orderBy: [{ position: "asc" }, { id: "asc" }] });
    return rows.map((c) => Chair.parse(c));
  }

  /** GET /procedures: the catalog in the clinic's order. Fees are centavos. */
  async procedures(): Promise<Procedure[]> {
    const rows = await this.prisma.procedure.findMany({
      select: { clinicId: true, code: true, name: true, defaultDurationMin: true, fee: true, perTooth: true },
      orderBy: [{ position: "asc" }, { code: "asc" }],
    });
    return rows.map((p) => Procedure.parse(p));
  }

  /**
   * GET /clinic/usage (Owner only): open branches, active logins, storage and this Manila month's texts against the tier
   * (B12 decision 17), counted as the console counts them (UsageService). No lock: the write it informs checks again under it.
   */
  async usage(): Promise<ClinicUsage> {
    const month = manilaMonth(this.clock.today());
    const c = await this.usageCounts.forClinic(ownClinicId(), month);
    const sub = await this.prisma.subscription.findUnique({ where: { clinicId: ownClinicId() }, select: { downgradeTier: true, trialEndsOn: true } });
    return usageOf(
      await this.tier(),
      { branches: c.branches, staffLogins: c.staffLogins },
      { storageBytes: c.storageBytes, textParts: c.textParts, textTopUp: c.textTopUp, month, trial: !!sub?.trialEndsOn },
      sub?.downgradeTier ? { tier: sub.downgradeTier } : null, // B12 E13: the limit assertRoomFor applies
    );
  }

  /**
   * PUT /clinic: name, contact email and TIN (decision #18). Tier and status are the operator's (B12). Sign-up's duplicate
   * rule (billing #10): another clinic's or a waiting sign-up's name or contact email is refused, checked under the
   * platform lock as sign-up checks it, so a sign-up and a rename can't both take one.
   */
  async updateProfile(input: UpdateClinicProfileInput): Promise<ClinicAccount> {
    return runInTransaction(this.prisma, async (tx) => {
      // Audit #26, bot report #40: a new name or contact email another clinic (or a waiting sign-up) already has is
      // refused in sign-up's words. Read under Primolar's platform lock (lockPlatform's row, taken first as B12 E6 orders
      // it), so a sign-up or another rename can't take the same one at once. Read-only reads (Signup stays SignupsService's).
      await tx.$queryRaw`SELECT id FROM PlatformSettings WHERE id = ${"primolar"} FOR UPDATE`;
      const id = ownClinicId();
      const others = await tx.clinicAccount.findMany({ where: { id: { not: id } }, select: { name: true, contactEmail: true } });
      const waiting = await tx.signup.findMany({ where: { status: "waiting" }, select: { name: true, contactEmail: true } });
      const taken = [...others, ...waiting];
      if (taken.some((a) => sameClinicName(a.name, input.name))) throw new ConflictException(duplicateNameMessage(input.name));
      const email = input.contactEmail.trim().toLowerCase();
      if (taken.some((a) => a.contactEmail.toLowerCase() === email)) throw new ConflictException(DUPLICATE_EMAIL_MESSAGE);
      return toClinicAccount(await tx.clinicAccount.update({ where: { id }, data: input }));
    });
  }

  /** PUT /clinic/branding: any real colour (a light one is darkened for buttons when shown); `headingFont: null` unsets it. */
  async updateBranding({ brandColor, headingFont }: UpdateBrandingInput): Promise<ClinicAccount> {
    const refused = brandingRefusal(brandColor);
    if (refused) throw new BadRequestException(refused);
    return toClinicAccount(await this.prisma.clinicAccount.update({ where: { id: ownClinicId() }, data: { brandColor, headingFont } }));
  }

  /** GET /clinic/logo: the uploaded file. Undefined for no logo or a seeded one (a static file the web serves). */
  async logoFile(): Promise<StoredFile | undefined> {
    const { logoRef } = await this.prisma.clinicAccount.findUniqueOrThrow({ where: { id: ownClinicId() }, select: { logoRef: true } });
    return logoRef && !isDemoLogo(logoRef) ? this.storage.get(logoRef) : undefined;
  }

  /** PUT /clinic/logo (multipart `file`): checked and sanitised (cleanLogo), stored, then swapped in. */
  async uploadLogo(file: LogoUpload | undefined): Promise<ClinicAccount> {
    if (!file) throw new BadRequestException("Attach the logo file");
    const clean = cleanLogo(file);
    if ("problem" in clean) throw clean.status === 413 ? new PayloadTooLargeException(clean.problem) : new BadRequestException(clean.problem);
    // Stored before the transaction: runInTransaction reruns its callback on a deadlock (CONVENTIONS → Traps).
    return this.swapLogo(await this.storage.put("branding", clean.ext, clean.body));
  }

  /** DELETE /clinic/logo: back to the name in the heading font (decision #31). A seeded logo is just unlinked. */
  removeLogo(): Promise<ClinicAccount> {
    return this.swapLogo(null);
  }

  /** Points the account at `key`, and queues the old uploaded file's deletion in the same transaction (Decision 9). */
  private swapLogo(key: string | null): Promise<ClinicAccount> {
    return runInTransaction(this.prisma, async (tx) => {
      const id = await lockAccount(tx);
      const { logoRef: old } = await tx.clinicAccount.findUniqueOrThrow({ where: { id }, select: { logoRef: true } });
      const row = await tx.clinicAccount.update({ where: { id }, data: { logoRef: key } });
      if (old && old !== key && !isDemoLogo(old)) await this.outbox.enqueue(tx, { kind: DELETE_FILE, payload: { key: old } });
      return toClinicAccount(row);
    });
  }
}
