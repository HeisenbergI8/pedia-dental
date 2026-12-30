import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import {
  AddChairInput, Branch, Chair, Procedure, RenameChairInput, UpdateProcedureFeeInput, branchArchivedMessage, chairAddedRecord, chairArchiveProblem,
  chairArchivedMessage, chairArchivedRecord, chairNameProblem, chairRenamedRecord, feeChangedRecord,
} from "@pedia/shared";
import { AppointmentRecordsService } from "../appointments/appointment-records.service";
import { AuditService } from "../audit/audit.service";
import { Clock } from "../common/clock";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { PrismaService } from "../prisma/prisma.service";
import { clinicData } from "../prisma/tenant-scope";
import { type Tx, runInTransaction } from "../prisma/transaction";
import { lockAccount } from "./account-lock";
import { BRANCH_COLUMNS } from "./branches.service";

/** The contract's columns: never `position`. */
export const CHAIR_COLUMNS = { id: true, clinicId: true, branchId: true, name: true, archived: true } as const;
export const PROCEDURE_COLUMNS = { clinicId: true, code: true, name: true, defaultDurationMin: true, fee: true, perTooth: true } as const;

/**
 * The Owner's chairs and procedure fees (feature-chairs-and-fees). Every write takes the clinic's lock first, the one
 * booking and moving take, so a booking can't slip into a chair being archived. Each records what changed in its own
 * transaction. A chair is archived, never deleted: its past bookings keep its name.
 */
@Injectable()
export class CatalogService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly appointments: AppointmentRecordsService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  /** POST /chairs: last in its branch's list. */
  addChair(body: unknown): Promise<Chair> {
    return runInTransaction(this.prisma, async (tx) => {
      await lockAccount(tx);
      const { branchId, name } = new ZodValidationPipe(AddChairInput).transform(body);
      const branch = await this.openBranch(tx, branchId);
      await this.assertNameFree(tx, name, branch);
      const last = await tx.chair.findFirst({ where: { branchId }, orderBy: { position: "desc" }, select: { position: true } });
      const row = await tx.chair.create({ data: { ...clinicData(), branchId, name, position: (last?.position ?? -1) + 1 }, select: CHAIR_COLUMNS });
      await this.audit.record("create", chairAddedRecord(name, branch.name), undefined, tx);
      return Chair.parse(row);
    });
  }

  /** PUT /chairs/:id: the name only. */
  renameChair(id: string, body: unknown): Promise<Chair> {
    return runInTransaction(this.prisma, async (tx) => {
      await lockAccount(tx);
      const chair = await this.findChair(tx, id);
      const { name } = new ZodValidationPipe(RenameChairInput).transform(body);
      const branch = await this.openBranch(tx, chair.branchId);
      if (chair.archived) throw new ConflictException(chairArchivedMessage(chair.name));
      if (name === chair.name) return chair;
      await this.assertNameFree(tx, name, branch, id);
      await tx.chair.updateMany({ where: { id }, data: { name } });
      await this.audit.record("update", chairRenamedRecord(chair.name, name, branch.name), undefined, tx);
      return { ...chair, name };
    });
  }

  /** POST /chairs/:id/archive: never a branch's last open chair, nor one with bookings still to come. */
  archiveChair(id: string): Promise<Chair> {
    return runInTransaction(this.prisma, async (tx) => {
      await lockAccount(tx);
      const chair = await this.findChair(tx, id);
      if (chair.archived) return chair;
      const branch = await this.openBranch(tx, chair.branchId);
      const chairs = await tx.chair.findMany({ where: { branchId: branch.id }, select: CHAIR_COLUMNS });
      const upcoming = await this.appointments.upcomingInChair(tx, id, this.clock.now());
      const problem = chairArchiveProblem(chair, branch.name, { chairs, upcoming });
      if (problem) throw new ConflictException(problem);
      await tx.chair.updateMany({ where: { id }, data: { archived: true } });
      await this.audit.record("update", chairArchivedRecord(chair.name, branch.name), undefined, tx);
      return { ...chair, archived: true };
    });
  }

  /** PUT /procedures/:code/fee. Plan items, bills and receipts hold their own amounts, so none of them change. */
  setFee(code: string, body: unknown): Promise<Procedure> {
    return runInTransaction(this.prisma, async (tx) => {
      await lockAccount(tx);
      const row = await tx.procedure.findFirst({ where: { code }, select: PROCEDURE_COLUMNS });
      if (!row) throw new NotFoundException("Procedure not found");
      const procedure = Procedure.parse(row);
      const { fee } = new ZodValidationPipe(UpdateProcedureFeeInput).transform(body);
      if (fee === procedure.fee) return procedure;
      await tx.procedure.updateMany({ where: { code }, data: { fee } });
      await this.audit.record("update", feeChangedRecord(procedure, fee), undefined, tx);
      return { ...procedure, fee };
    });
  }

  /** The tenant extension scopes these reads: another clinic's id reads as missing. */
  private async findChair(tx: Tx, id: string): Promise<Chair> {
    const row = await tx.chair.findFirst({ where: { id }, select: CHAIR_COLUMNS });
    if (!row) throw new NotFoundException("Chair not found");
    return Chair.parse(row);
  }

  private async openBranch(tx: Tx, id: string): Promise<Branch> {
    const row = await tx.branch.findFirst({ where: { id }, select: BRANCH_COLUMNS });
    if (!row) throw new NotFoundException("Branch not found");
    if (row.archived) throw new ConflictException(branchArchivedMessage(row.name));
    return Branch.parse(row);
  }

  private async assertNameFree(tx: Tx, name: string, branch: Branch, selfId?: string): Promise<void> {
    const problem = chairNameProblem(name, branch.name, await tx.chair.findMany({ where: { branchId: branch.id }, select: CHAIR_COLUMNS }), selfId);
    if (problem) throw new ConflictException(problem);
  }
}
