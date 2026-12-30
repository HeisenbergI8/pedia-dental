import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import {
  AddStaffInput,
  OWNER_RESET_GAP_SECONDS,
  PRIMOLAR_ACTOR,
  STAFF_RESET_LIMIT_MESSAGE,
  ownerResetProblem,
  ownerResetRecord,
  passwordResetRecord,
  phonesOnFile,
  type AddStaffResult,
  type ResetOwnerPasswordInput,
  type ResetOwnerPasswordResult,
  type ResetStaffPasswordResult,
  type StaffMember,
} from "@pedia/shared";
import { DEMO_PASSWORD } from "@pedia/seed";
import { AuditService } from "../audit/audit.service";
import { passwordBucket } from "../auth/auth.service";
import { IdentityService } from "../auth/identity.service";
import { RATE_LIMITS, RateLimitService, bucketOf } from "../auth/rate-limit";
import { SessionService } from "../auth/session.service";
import { Clock } from "../common/clock";
import { ENV, type Env } from "../config/env";
import { requireContext } from "../common/request-context";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import type { Prisma } from "../generated/prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { clinicData } from "../prisma/tenant-scope";
import { type Tx, runInTransaction } from "../prisma/transaction";
import { lockAccount, ownClinicId } from "./account-lock";
import { toStaffMember } from "./clinic.views";
import { assertRoomFor } from "./limits";
import { SubscriptionRecordsService } from "../subscription-records/subscription-records.service";

const STAFF = {
  id: true,
  clinicId: true,
  fullName: true,
  role: true,
  alsoRoles: true,
  isOwner: true,
  branchIds: true,
  licenseNo: true,
  email: true,
  deactivatedAt: true,
} as const;
type StaffRow = Prisma.StaffGetPayload<{ select: typeof STAFF }>;

/**
 * The Owner's staff logins (features/clinic/mocks.ts, decisions #21, #23, #27). Deactivated, never deleted: names stay
 * on what they recorded. Adds and reactivations take the clinic's lock (B3, Decision 4), so the seat count and the
 * one-email rule hold under concurrent requests. Each change writes the mock's audit entry in its transaction.
 */
@Injectable()
export class StaffService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly identity: IdentityService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly subscriptions: SubscriptionRecordsService,
    private readonly limits: RateLimitService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** POST /staff: the login, with its temporary password and PIN returned this once and stored only as hashes. */
  async add(body: unknown): Promise<AddStaffResult> {
    // Hashed before the transaction: argon2 is slow on purpose, and the clinic's lock would be held meanwhile.
    const secrets = await this.identity.newStaffSecrets();
    const viewer = requireContext().user!.roles;
    return runInTransaction(this.prisma, async (tx) => {
      const clinicId = await lockAccount(tx);
      await assertRoomFor(
        tx,
        clinicId,
        "staffLogins",
        await this.subscriptions.waitingDowngrade(tx, clinicId),
      );
      const { email, alsoRoles, licenseNo, ...input } = new ZodValidationPipe(
        AddStaffInput,
      ).transform(body);
      if (await this.emailInUse(tx, clinicId, email))
        throw new ConflictException(
          `${email} already signs in to ${await this.clinicName(tx, clinicId)}`,
        );
      const open = await tx.branch.findMany({
        where: { id: { in: input.branchIds }, archived: false },
        select: { id: true },
      });
      if (open.length !== new Set(input.branchIds).size)
        throw new BadRequestException("Choose branches that are open");
      const last = await tx.staff.findFirst({
        orderBy: { position: "desc" },
        select: { position: true },
      });
      const row = await tx.staff.create({
        data: {
          ...clinicData(),
          fullName: input.fullName,
          role: input.role,
          alsoRoles: alsoRoles?.filter((r) => r !== input.role) ?? [],
          isOwner: false,
          branchIds: input.branchIds,
          licenseNo: licenseNo || null,
          email,
          position: (last?.position ?? -1) + 1,
        },
        select: STAFF,
      });
      await this.identity.createStaffLogin(tx, {
        clinicId,
        staffId: row.id,
        email,
        name: row.fullName,
        passwordHash: secrets.passwordHash,
        pinHash: secrets.pinHash,
      });
      await this.audit.record("create", "Staff login", undefined, tx);
      return {
        staff: toStaffMember(row, viewer),
        temporaryPassword: secrets.temporaryPassword,
        pin: secrets.pin,
      };
    });
  }

  /**
   * POST /staff/:id/deactivate: no sign-in from now on, name kept, a seat freed (decision #23). Never the Owner (#13:
   * only the operator transfers ownership), never yourself. Their sessions end after commit; the guard already refuses
   * a deactivated login on its next request (IdentityService.forSession), so this is tidying, not the safeguard.
   */
  async deactivate(id: string): Promise<StaffMember> {
    const { user } = requireContext();
    const staff = await runInTransaction(this.prisma, async (tx) => {
      const row = await this.find(tx, id);
      if (row.isOwner)
        throw new BadRequestException(
          "The Owner's login can't be deactivated. Contact Primolar to transfer ownership first.",
        );
      if (row.id === user!.id)
        throw new BadRequestException("You can't deactivate your own login");
      if (row.deactivatedAt) return row;
      const deactivatedAt = this.clock.now();
      await tx.staff.updateMany({ where: { id }, data: { deactivatedAt } });
      await this.audit.record(
        "update",
        "Staff login (deactivated)",
        undefined,
        tx,
      );
      return { ...row, deactivatedAt };
    });
    await this.sessions.closeAllFor(ownClinicId(), id);
    return toStaffMember(staff, user!.roles);
  }

  /** POST /staff/:id/reactivate: takes a seat again, so the limit applies; and its email must still be its own. */
  reactivate(id: string): Promise<StaffMember> {
    const viewer = requireContext().user!.roles;
    return runInTransaction(this.prisma, async (tx) => {
      const clinicId = await lockAccount(tx);
      const row = await this.find(tx, id);
      if (!row.deactivatedAt) return toStaffMember(row, viewer);
      if (await this.emailInUse(tx, clinicId, row.email, row.id)) {
        throw new ConflictException(
          `${row.email} is now another login's email. Reactivating would give two logins one email.`,
        );
      }
      await assertRoomFor(
        tx,
        clinicId,
        "staffLogins",
        await this.subscriptions.waitingDowngrade(tx, clinicId),
      );
      await tx.staff.updateMany({
        where: { id },
        data: { deactivatedAt: null },
      });
      await this.audit.record(
        "update",
        "Staff login (reactivated)",
        undefined,
        tx,
      );
      return toStaffMember({ ...row, deactivatedAt: null }, viewer);
    });
  }

  /**
   * POST /staff/:id/reset-password (decisions.md: feature-staff-password-reset): a new temporary password, returned this
   * once and stored only as its hash; the login must choose its own at its next sign-in (mustChange, as a new login) and
   * is signed out everywhere. The PIN is untouched (decision 6). Never your own login (the Owner changes theirs from the
   * account menu), never a deactivated one (reactivate first), never another clinic's (it reads as missing), and on a
   * demo deployment never a seeded login still on the demo password (B2: the demo password can't be changed).
   */
  async resetPassword(id: string): Promise<ResetStaffPasswordResult> {
    const { user } = requireContext();
    const clinicId = ownClinicId();
    const { staff, temporaryPassword } = await this.issueTemporaryPassword(
      clinicId,
      `${clinicId}:${user!.id}`,
      async (tx) => {
        const row = await this.find(tx, id);
        if (row.id === user!.id)
          throw new BadRequestException("You can't reset your own password.");
        if (row.deactivatedAt)
          throw new ConflictException(
            `${row.fullName}'s login is deactivated. Reactivate it first.`,
          );
        return row;
      },
      (tx, row) =>
        this.audit.record(
          "update",
          passwordResetRecord(row.fullName),
          undefined,
          tx,
        ),
    );
    return { staff: toStaffMember(staff, user!.roles), temporaryPassword };
  }

  /**
   * POST /operator/accounts/:id/owner-reset (feature-password-pin-reset): Primolar resets the Owner's password after
   * calling the clinic. Runs in that clinic's context, with no clinic user. Takes the clinic's lock first, as a transfer
   * of ownership does, so it can't reset someone who stopped being the Owner, and two operators can't both succeed.
   */
  async resetOwnerPassword(
    asked: ResetOwnerPasswordInput,
  ): Promise<ResetOwnerPasswordResult> {
    const { operatorId } = requireContext();
    const { staff, temporaryPassword } = await this.issueTemporaryPassword(
      ownClinicId(),
      `operator:${operatorId!}`,
      async (tx) => {
        await lockAccount(tx);
        const owner = await tx.staff.findFirst({
          where: { isOwner: true },
          select: STAFF,
        });
        const phones = phonesOnFile(
          await tx.branch.findMany({
            orderBy: [{ position: "asc" }, { id: "asc" }],
            select: { name: true, phone: true, archived: true },
          }),
        );
        const since = new Date(
          this.clock.now().getTime() - OWNER_RESET_GAP_SECONDS * 1000,
        );
        const recent =
          owner &&
          (await tx.auditEvent.findFirst({
            where: {
              actorId: PRIMOLAR_ACTOR.id,
              record: ownerResetRecord(owner.fullName),
              at: { gt: since },
            },
            select: { id: true },
          }));
        const problem = ownerResetProblem(
          {
            owner: owner
              ? {
                  id: owner.id,
                  fullName: owner.fullName,
                  deactivated: !!owner.deactivatedAt,
                }
              : undefined,
            phones,
            justReset: !!recent,
          },
          asked,
        );
        if (problem) throw new ConflictException(problem);
        return owner!; // ownerResetProblem refused a missing Owner
      },
      (tx, row) =>
        this.audit.recordFor(
          tx,
          PRIMOLAR_ACTOR,
          "update",
          ownerResetRecord(row.fullName),
          this.clock.now(),
        ),
    );
    return {
      owner: {
        staffId: staff.id,
        name: staff.fullName,
        email: staff.email ?? "",
      },
      temporaryPassword,
    };
  }

  /**
   * What both resets share. `choose` finds the login and refuses, in the transaction; `trail` writes the clinic's audit
   * entry there. `who` is whose hourly limit it counts on.
   */
  private async issueTemporaryPassword(
    clinicId: string,
    who: string,
    choose: (tx: Tx) => Promise<StaffRow>,
    trail: (tx: Tx, staff: StaffRow) => Promise<void>,
  ): Promise<{ staff: StaffRow; temporaryPassword: string }> {
    // Decision 9: counted before anything is read, every attempt (as SignupsService.submit), per Owner or operator.
    const { allowed } = await this.limits.hitRolling(
      bucketOf("staffReset", who),
      RATE_LIMITS.staffReset,
    );
    if (!allowed)
      throw new HttpException(
        STAFF_RESET_LIMIT_MESSAGE,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    // Hashed before the transaction: argon2 is slow on purpose.
    const secrets = await this.identity.newTemporaryPassword();
    const staff = await runInTransaction(this.prisma, async (tx) => {
      const row = await choose(tx);
      if (
        this.env.DEMO_LOGINS &&
        (await this.identity.keepsDemoPassword(clinicId, row.id))
      ) {
        throw new ForbiddenException(
          `Demo logins keep the demo password (${DEMO_PASSWORD})`,
        );
      }
      if (
        !(await this.identity.resetStaffPassword(
          tx,
          clinicId,
          row.id,
          secrets.passwordHash,
        ))
      )
        throw new NotFoundException("Staff member not found");
      await trail(tx, row);
      return row;
    });
    // After commit, as deactivate. Decision 4: every device signed in as them ends now. Until then the guard already
    // stops an old session at "Choose your own password to continue" (forSession reads mustChange).
    await this.sessions.closeAllFor(clinicId, staff.id);
    // A forgotten password often follows five wrong tries; the new temporary one must open at once, not after the lock.
    await this.limits.passwordRight(passwordBucket("clinic", staff.email));
    // And the change-password screen's own lock, so "Choose your password" accepts the new temporary one at once.
    await this.limits.passwordRight(
      passwordBucket("account", `${clinicId}:${staff.id}`),
    );
    return { staff, temporaryPassword: secrets.temporaryPassword };
  }

  /** This clinic's staff member, or 404 in the mock's words. Another clinic's id reads as missing. */
  private async find(tx: Tx, id: string) {
    const row = await tx.staff.findFirst({ where: { id }, select: STAFF });
    if (!row) throw new NotFoundException("Staff member not found");
    return row;
  }

  /** The mock's emailTaken: any staff login, deactivated ones too, or a parent of this clinic, has it. */
  private async emailInUse(
    tx: Tx,
    clinicId: string,
    email: string,
    exceptStaffId?: string,
  ): Promise<boolean> {
    const staff = await tx.staff.findFirst({
      where: {
        email,
        ...(exceptStaffId ? { NOT: { id: exceptStaffId } } : {}),
      },
      select: { id: true },
    });
    return !!staff || (await this.identity.parentHasEmail(tx, clinicId, email));
  }

  private async clinicName(tx: Tx, clinicId: string): Promise<string> {
    return (
      await tx.clinicAccount.findUniqueOrThrow({
        where: { id: clinicId },
        select: { name: true },
      })
    ).name;
  }
}
