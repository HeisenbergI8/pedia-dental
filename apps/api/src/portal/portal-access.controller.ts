import { Body, ConflictException, Controller, Get, HttpCode, Param, Post, Req } from "@nestjs/common";
import { INVITE_QR_ONLY, PortalInviteInput, type PortalAccess, type PortalInvite, type PortalResetLink } from "@pedia/shared";
import type { Request } from "express";
import { identityOf } from "../auth/access.guard";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { viewerOf } from "../patients/patient.views";
import { PortalService } from "./portal.service";

/** features/portal/mocks.ts, staff routes. Rules: access-rules.ts (portal.manage: front desk, the Owner, admins). */
@Controller("patients/:id")
export class PortalAccessController {
  constructor(private readonly portal: PortalService) {}

  @Get("portal-access")
  access(@Param("id") id: string): Promise<PortalAccess[]> {
    return this.portal.access(id);
  }

  @Post("guardians/:guardianId/portal-invite")
  @HttpCode(200)
  invite(
    @Req() req: Request,
    @Param("id") id: string,
    @Param("guardianId") guardianId: string,
    @Body(new ZodValidationPipe(PortalInviteInput)) input: PortalInviteInput,
  ): Promise<PortalInvite> {
    // Before any read or write: the older link keeps working, no daily limit is used, nothing is audited.
    if (input.delivery !== "qr") throw new ConflictException(INVITE_QR_ONLY);
    return this.portal.invite(viewerOf(identityOf(req)!), id, guardianId);
  }

  @Post("guardians/:guardianId/portal-off")
  @HttpCode(200)
  turnOff(@Param("id") id: string, @Param("guardianId") guardianId: string): Promise<PortalAccess> {
    return this.portal.turnOff(id, guardianId);
  }

  /** Texts off (2026-12-21): a reset link for an active parent, shown once at the desk as a QR code. */
  @Post("guardians/:guardianId/portal-reset")
  @HttpCode(200)
  reset(@Param("id") id: string, @Param("guardianId") guardianId: string): Promise<PortalResetLink> {
    return this.portal.resetLink(id, guardianId);
  }
}
