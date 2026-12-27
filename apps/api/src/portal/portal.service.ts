import { randomBytes } from "node:crypto";
import { BadRequestException, ConflictException, GoneException, HttpException, HttpStatus, Inject, Injectable, Logger, NotFoundException, type OnModuleInit } from "@nestjs/common";
import { DEMO_CLINIC_ID, IPIN_ID, NGITI_ID } from "@pedia/seed";
import {
  ACCOUNT_TEXT_LIMITS, LOGIN_PASSWORD_MESSAGE, RESET_LIMIT_MESSAGE, TEXTS_OFF_INVITE, TRIAL_INVITE_NO_TEXT, PORTAL_LINK_LIFETIME_MS, FORGOT_PASSWORD_PATH, RESET_CODE, RESET_CODE_LIMIT, RESET_CODE_WRONG, RESET_TEXTS_PER_HOUR, accountText, passwordIsLogin, inviteLimitMessage, inviteLimitReached, inviteTextsUsedUpMessage, linkPath, manilaMonth, maskedNumber, numberChangedText, resetHeld, resetNeedsActive, rolesCan, smsNumber, smsSegments, uncountedKinds,
  type DemoTexts, type InviteDelivery, type PasswordLink, type PasswordLinkInput, type PasswordResetInput, type PortalAccess, type PortalInvite, type PortalLinkPurpose, type PortalResetLink, type ResetCodeInput, type ResetCodeResult, type Session, type SetPasswordInput,
} from "@pedia/shared";
import { AuditService } from "../audit/audit.service";
import { AuthService } from "../auth/auth.service";
import { Hasher } from "../auth/hashing";
import { IdentityService, type ClinicIdentity } from "../auth/identity.service";
import { RATE_LIMITS, RateLimitService, bucketOf, hashedBucketOf } from "../auth/rate-limit";
import { SessionService, hashToken } from "../auth/session.service";
import { lockAccount, ownClinicId } from "../clinic/account-lock";
import { Clock } from "../common/clock";
import { requestContext } from "../common/request-context";
import { ENV, textsOn, type Env } from "../config/env";
import { AccountLinks } from "../message-queue/account-links";
import { MessageQueueService } from "../message-queue/message-queue.service";
import { allowanceIn, partsIn } from "../message-queue/message-send.handler";
import { outgoingText } from "../message-queue/sms-provider";
import { FamilyService, type FamilyGuardian } from "../patients/family.service";
import { lockPatient } from "../patients/patient-lock";
import type { Viewer } from "../patients/patient.views";
import { PrismaService } from "../prisma/prisma.service";
import { clinicData } from "../prisma/tenant-scope";
import { runInTransaction, type Tx } from "../prisma/transaction";
import { RESET_ANSWER_MS, atLeast } from "./at-least";
import { codeHash, codeKey, newCode, sameHash } from "./reset-code";

/** Audit #23: the seeded demo clinics, the only ones whose texted links a demo deployment lists. */
const DEMO_CLINIC_IDS: readonly string[] = [DEMO_CLINIC_ID, NGITI_ID, IPIN_ID];

const GONE = "This link has expired or was already used.";
/** ChangePasswordInput's words (BotF-6e): a reset link doesn't take back the password it replaces. */
const SAME_PASSWORD = "Choose a new password, not the one you use now";
/** B13c2a: an expired link is kept this long for support questions, then pruned (decisions.md E9: not a legal threshold). */
export const KEEP_LINK_DAYS = 30;
const parentId = (guardianId: string) => `guardian.${guardianId}`;
const clashText = (g: Pick<FamilyGuardian, "phone">, holder: Pick<FamilyGuardian, "fullName">) =>
  `${maskedNumber(g.phone)} is already used for the portal by ${holder.fullName}. Each parent needs their own mobile number.`;
/** The state a link's purpose needs: an invite opens an invited account, a reset an active one. */
const NEEDS = { invite: "invited", reset: "active" } as const satisfies Record<PortalLinkPurpose, string>;

type LinkRow = { id: string; clinicId: string; guardianId: string; purpose: PortalLinkPurpose; expiresAt: Date; usedAt: Date | null; cancelledAt: Date | null; codeTries: number | null };

/**
 * B11: parents' portal accounts (features/portal/mocks.ts). Owns PortalAccount and PortalLink; a parent's Credential is
 * IdentityService's, their texts MessageQueueService's. Every write takes the clinic's lock first (E8), then the
 * patient's; texts are withdrawn before their links are cancelled (E9: Message, then PortalLink, as the sender holds them).
 */
@Injectable()
export class PortalService implements OnModuleInit {
  private readonly log = new Logger(PortalService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly family: FamilyService,
    private readonly identity: IdentityService,
    private readonly auth: AuthService,
    private readonly sessions: SessionService,
    private readonly hasher: Hasher,
    private readonly limits: RateLimitService,
    private readonly queue: MessageQueueService,
    private readonly links: AccountLinks,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    @Inject(ENV) private readonly env: Env,
  ) {}

  onModuleInit() {
    this.links.register((tx, linkId, byCode) => this.mint(tx, linkId, byCode));
  }

  /**
   * E5: the token is drawn when the text is sent, inside the sender's claim. Only its SHA-256 is kept (and, on a demo
   * deployment, the token itself for GET /auth/demo-texts). A resent text draws a new one, so only the last text works.
   * A texted reset (codeTries set) draws a 6-digit code instead and keeps only its HMAC (reset-code.ts).
   */
  private async mint(tx: Tx, linkId: string, byCode = false): Promise<string | undefined> {
    const [link] = await tx.$queryRaw<LinkRow[]>`
      SELECT id, clinicId, guardianId, purpose, expiresAt, usedAt, cancelledAt, codeTries FROM PortalLink WHERE id = ${linkId} AND clinicId = ${ownClinicId()} FOR UPDATE`;
    if (!link || !this.live(link)) return undefined;
    // The code was already exchanged: a retry (its first try may have arrived) must not replace the token the parent is using.
    if (byCode && link.codeTries === null) return undefined;
    if (link.codeTries !== null) {
      const code = newCode();
      // The 10 minutes start when the text goes, so a retried text still says the truth. codeTries is kept.
      await tx.portalLink.update({
        where: { id: linkId },
        data: { tokenHash: codeHash(codeKey(this.env), linkId, code), demoToken: this.env.DEMO_LOGINS ? code : null, expiresAt: new Date(this.clock.now().getTime() + RESET_CODE.lifetimeMs) },
        select: { id: true },
      });
      return code;
    }
    const token = randomBytes(24).toString("base64url");
    await tx.portalLink.update({ where: { id: linkId }, data: { tokenHash: hashToken(token), demoToken: this.env.DEMO_LOGINS ? token : null }, select: { id: true } });
    return `${this.env.WEB_URL}${linkPath(token)}`;
  }

  private live(l: Pick<LinkRow, "usedAt" | "cancelledAt" | "expiresAt">): boolean {
    return !l.usedAt && !l.cancelledAt && l.expiresAt > this.clock.now();
  }

  // ── Staff (portal.manage) ─────────────────────────────────────────────────────────────────────────────────────

  /** GET /patients/:id/portal-access: each guardian's status, in the record's order (decision 17). */
  async access(patientId: string): Promise<PortalAccess[]> {
    const family = await this.family.familyOf(this.prisma, patientId);
    if (!family) throw new NotFoundException("Patient not found");
    await this.audit.record("view", "Portal access", patientId);
    return Promise.all(family.guardians.map((g) => this.accessOf(this.prisma, g)));
  }

  private async accessOf(tx: Tx, g: FamilyGuardian): Promise<PortalAccess> {
    const clinicId = ownClinicId();
    const [a, invite] = await Promise.all([
      tx.portalAccount.findUnique({ where: { clinicId_guardianId: { clinicId, guardianId: g.guardianId } } }),
      tx.portalLink.findFirst({ where: { clinicId, guardianId: g.guardianId, purpose: "invite", cancelledAt: null }, orderBy: { createdAt: "desc" }, select: { expiresAt: true } }),
    ]);
    const iso = (d: Date | null | undefined) => d?.toISOString();
    return {
      guardianId: g.guardianId,
      state: a?.state ?? "not_invited",
      ...(a?.invitedAt && { invitedAt: iso(a.invitedAt) }),
      ...(a?.state === "invited" && invite && { inviteExpiresAt: iso(invite.expiresAt) }),
      ...(a?.state === "active" && a.activatedAt && { activatedAt: iso(a.activatedAt) }),
      ...(a?.state === "off" && a.turnedOffAt && { turnedOffAt: iso(a.turnedOffAt) }),
      ...(a?.state !== "active" && { blocked: await this.blocked(tx, g) }),
    };
  }

  /** Why this guardian can't be invited now (decisions 1, 14), in the words the Overview shows. */
  private async blocked(tx: Tx, g: FamilyGuardian): Promise<string | undefined> {
    const n = smsNumber(g.phone);
    if (!n) return `Add a mobile number for ${g.fullName} to invite them`;
    const holder = await this.numberHolder(tx, n, g.guardianId);
    return holder && clashText(g, holder);
  }

  /**
   * Decision 14: the other guardian of this clinic who signs in with this mobile (a login) or was invited on it.
   * `invitedToo: false` asks about logins only (accepting an invite: an older invite on the number may lose the race).
   */
  async numberHolder(tx: Tx, n: string, exceptGuardianId: string, invitedToo = true): Promise<FamilyGuardian | undefined> {
    const active = await this.identity.phoneHolder(tx, ownClinicId(), n, exceptGuardianId);
    const invited = invitedToo
      ? (await tx.portalAccount.findMany({ where: { state: "invited", guardianId: { not: exceptGuardianId } }, select: { guardianId: true } })).map((a) => a.guardianId)
      : [];
    const candidates = await this.family.guardians(tx, [...(active ? [active] : []), ...invited]);
    return candidates.find((c) => c.guardianId === active || smsNumber(c.phone) === n);
  }

  /** The guardian a staff route names, under the patient's lock: 404s in the mock's words. */
  private async guardianOn(tx: Tx, patientId: string, guardianId: string): Promise<{ g: FamilyGuardian; firstName: string }> {
    await lockPatient(tx, patientId);
    const family = await this.family.familyOf(tx, patientId);
    const g = family?.guardians.find((x) => x.guardianId === guardianId);
    if (!family || !g) throw new NotFoundException(`This guardian isn't on ${family?.firstName ?? "this child"}'s record`);
    return { g, firstName: family.firstName };
  }

  /** Withdraws the waiting texts of this guardian's live links, then cancels the links (E9's order). */
  private async cancelLinks(tx: Tx, guardianId: string, purpose?: PortalLinkPurpose): Promise<void> {
    const now = this.clock.now();
    const where = { clinicId: ownClinicId(), guardianId, ...(purpose && { purpose }), usedAt: null, cancelledAt: null, expiresAt: { gt: now } };
    const live = await tx.portalLink.findMany({ where, select: { id: true } });
    await this.queue.withdrawLinks(tx, live.map((l) => l.id));
    if (live.length) await tx.portalLink.updateMany({ where: { id: { in: live.map((l) => l.id) } }, data: { cancelledAt: now } });
  }

  /** Links of this purpose made for this clinic (one guardian's, if given) in the last day, or the last `windowMs`. */
  private async linksSince(tx: Tx, purpose: PortalLinkPurpose, guardianId?: string, windowMs: number = ACCOUNT_TEXT_LIMITS.windowMs): Promise<number> {
    const since = new Date(this.clock.now().getTime() - windowMs);
    return tx.portalLink.count({ where: { clinicId: ownClinicId(), purpose, ...(guardianId && { guardianId }), createdAt: { gt: since } } });
  }

  /** A new link of this purpose for this guardian, without its token yet (E5: minted when it is handed over). `byCode`: a texted reset, minted a 6-digit code. */
  private async newLink(tx: Tx, purpose: PortalLinkPurpose, guardianId: string, byCode = false): Promise<string> {
    const now = this.clock.now();
    const link = await tx.portalLink.create({
      data: { clinicId: ownClinicId(), guardianId, purpose, createdAt: now, expiresAt: new Date(now.getTime() + (byCode ? RESET_CODE.lifetimeMs : PORTAL_LINK_LIFETIME_MS[purpose])), codeTries: byCode ? 0 : null },
      select: { id: true },
    });
    return link.id;
  }

  /** A new invite link or reset code, and its text in the log with [link] or [code] (E4); sent now, at any hour (decisions 3, 12, 20). */
  private async sendLink(tx: Tx, purpose: PortalLinkPurpose, g: FamilyGuardian, patientId: string, childName?: string): Promise<void> {
    const clinicId = ownClinicId();
    const link = { id: await this.newLink(tx, purpose, g.guardianId, purpose === "reset") };
    const { name: clinicName } = await tx.clinicAccount.findUniqueOrThrow({ where: { id: clinicId }, select: { name: true } });
    await this.queue.queueAccountText(tx, {
      kind: purpose === "invite" ? "portal_invite" : "password_reset",
      patientId,
      guardian: g,
      linkId: link.id,
      body: accountText(purpose, { clinicName, childName }),
    });
  }

  /**
   * Text-abuse limits: an invite counts toward the clinic's month (staff send it), so one the month can't carry is
   * refused here, before the older link is cancelled. The sender checks again (the authoritative count), as for any
   * text; this only gives staff the reason at once. The link's length is a real token's (24 bytes, base64url).
   * Invites still waiting to be sent count too, at this invite's size (two invites back to back can't both pass), except
   * this guardian's own, which this invite withdraws. Before INVITES_COUNT_FROM, invites don't count at all.
   */
  private async refuseIfNoTexts(tx: Tx, clinicId: string, guardianId: string, childName: string): Promise<void> {
    // Texts off (2026-12-21): no texted invites; the QR code works.
    if (!textsOn(this.env)) throw new ConflictException(TEXTS_OFF_INVITE);
    // Free trial (decision 18): no texted invites until the clinic pays; the QR code works.
    if ((await tx.subscription.findUnique({ where: { clinicId }, select: { trialEndsOn: true } }))?.trialEndsOn) throw new ConflictException(TRIAL_INVITE_NO_TEXT);
    const month = manilaMonth(this.clock.today());
    if (uncountedKinds(month).includes("portal_invite")) return;
    const { name: clinicName, tier } = await tx.clinicAccount.findUniqueOrThrow({ where: { id: clinicId }, select: { name: true, tier: true } });
    const parts = smsSegments(outgoingText(accountText("invite", { clinicName, childName }, `${this.env.WEB_URL}${linkPath("x".repeat(32))}`), this.env.SMS_SENDER_NAME));
    const own = (await tx.portalLink.findMany({ where: { clinicId, guardianId, purpose: "invite" }, select: { id: true } })).map((l) => l.id);
    const waiting = await tx.message.count({ where: { kind: "portal_invite", status: "queued", dispatchedAt: null, NOT: { linkId: { in: own } } } });
    if ((await partsIn(tx, month)) + (waiting + 1) * parts > (await allowanceIn(tx, clinicId, tier, month))) throw new ConflictException(inviteTextsUsedUpMessage(month));
  }

  /**
   * POST …/portal-invite: invite, or resend (decision 5: the older link and its text are withdrawn). `text` queues the
   * text; `qr` sends none and hands the link back for staff to show, so it needs no text left in the month.
   */
  async invite(viewer: Viewer, patientId: string, guardianId: string, delivery: InviteDelivery = "text"): Promise<PortalInvite> {
    return runInTransaction(this.prisma, async (tx) => {
      const clinicId = await lockAccount(tx);
      const { g, firstName } = await this.guardianOn(tx, patientId, guardianId);
      const a = await tx.portalAccount.findUnique({ where: { clinicId_guardianId: { clinicId, guardianId } }, select: { state: true } });
      if (a?.state === "active") throw new ConflictException(`${g.fullName} already uses the portal`);
      const blocked = await this.blocked(tx, g);
      if (blocked) throw new ConflictException(blocked);
      // Audit #4: invites are account texts (never refused for the plan, never counted), so they have their own limits:
      // per guardian and per clinic in the last day, counted under the clinic's lock.
      const over = inviteLimitReached(await this.linksSince(tx, "invite", guardianId), await this.linksSince(tx, "invite"));
      if (over) throw new HttpException(inviteLimitMessage(over, g.fullName), HttpStatus.TOO_MANY_REQUESTS);
      if (delivery === "text") await this.refuseIfNoTexts(tx, clinicId, guardianId, firstName);
      await this.cancelLinks(tx, guardianId);
      const now = this.clock.now();
      const invited = { state: "invited" as const, invitedAt: now, invitedBy: viewer.name, turnedOffAt: null };
      await tx.portalAccount.upsert({
        where: { clinicId_guardianId: { clinicId, guardianId } },
        create: { ...clinicData(), guardianId, ...invited },
        update: invited,
        select: { guardianId: true },
      });
      let link: string | undefined;
      if (delivery === "text") await this.sendLink(tx, "invite", g, patientId, firstName);
      else link = await this.mint(tx, await this.newLink(tx, "invite", guardianId));
      await this.audit.record("create", "Portal invitation", patientId, tx);
      return { ...(await this.accessOf(tx, g)), ...(link && { link }) };
    });
  }

  /**
   * POST …/portal-reset (texts off, 2026-12-21): a reset link for an active parent at the desk, handed back once like a
   * QR invite. No text, so it works whether texts are on or off. Older live reset links and their waiting texts stop.
   * Held by the clinic's daily reset ceiling, not by the number-change hold (that one guards texted resets).
   */
  async resetLink(patientId: string, guardianId: string): Promise<PortalResetLink> {
    return runInTransaction(this.prisma, async (tx) => {
      const clinicId = await lockAccount(tx);
      const { g } = await this.guardianOn(tx, patientId, guardianId);
      const a = await tx.portalAccount.findUnique({ where: { clinicId_guardianId: { clinicId, guardianId } }, select: { state: true } });
      if (a?.state !== "active") throw new ConflictException(resetNeedsActive(g.fullName));
      if ((await this.linksSince(tx, "reset")) >= ACCOUNT_TEXT_LIMITS.resetsPerClinic) throw new HttpException(RESET_LIMIT_MESSAGE, HttpStatus.TOO_MANY_REQUESTS);
      await this.cancelLinks(tx, guardianId, "reset");
      const id = await this.newLink(tx, "reset", guardianId);
      const link = await this.mint(tx, id);
      if (!link) throw new GoneException(GONE); // just made: can't happen
      const { expiresAt } = await tx.portalLink.findUniqueOrThrow({ where: { id }, select: { expiresAt: true } });
      await this.audit.record("create", "Password reset (QR at the desk)", patientId, tx);
      return { link, expiresAt: expiresAt.toISOString() };
    });
  }

  /** POST …/portal-off (decision 18): links and texts withdrawn, the login removed, then its sessions ended. */
  async turnOff(patientId: string, guardianId: string): Promise<PortalAccess> {
    const clinicId = ownClinicId();
    const status = await runInTransaction(this.prisma, async (tx) => {
      await lockAccount(tx);
      const { g } = await this.guardianOn(tx, patientId, guardianId);
      const a = await tx.portalAccount.findUnique({ where: { clinicId_guardianId: { clinicId, guardianId } }, select: { state: true } });
      if (!a || a.state === "off") throw new ConflictException(`${g.fullName} doesn't have portal access`);
      await this.cancelLinks(tx, guardianId);
      await tx.portalAccount.update({ where: { clinicId_guardianId: { clinicId, guardianId } }, data: { state: "off", turnedOffAt: this.clock.now() }, select: { guardianId: true } });
      await this.identity.removeParentLogin(tx, clinicId, guardianId);
      await this.audit.record("update", "Portal access (turned off)", patientId, tx);
      return this.accessOf(tx, g);
    });
    await this.sessions.closeAllFor(clinicId, parentId(guardianId)); // after the commit, as changePassword (E10)
    return status;
  }

  /**
   * Decision 15, from a guardian edit (PatientWritesService, in its transaction, after its locks): the mobile sign-in
   * follows the new number, and links already texted to the old one stop working. 409 when another parent signs in
   * with it or was invited on it (decision 14) and this guardian has portal access. Returns the login whose sessions
   * the caller ends after its commit.
   *
   * Audit #21: when an active parent's sign-in moves, the old number gets an account text saying so (no link), and
   * reset texts for that login are held for a day (`numberChangedAt`), so a number changed at the desk by someone else
   * can't be followed at once by a reset to the new phone.
   */
  async numberChanged(tx: Tx, g: FamilyGuardian, change: { oldPhone: string; patientId: string }): Promise<string | undefined> {
    const clinicId = ownClinicId();
    const a = await tx.portalAccount.findUnique({ where: { clinicId_guardianId: { clinicId, guardianId: g.guardianId } }, select: { state: true } });
    if (!a) return undefined;
    const n = smsNumber(g.phone);
    if (a.state === "off") {
      // Turned off first, then the number changed, then re-invited (verification bypass B): the old number still hears.
      await tx.portalAccount.update({ where: { clinicId_guardianId: { clinicId, guardianId: g.guardianId } }, data: { numberChangedAt: this.clock.now() }, select: { guardianId: true } });
      await this.warnOldNumber(tx, g, change);
      return undefined;
    }
    const holder = n ? await this.numberHolder(tx, n, g.guardianId) : undefined;
    if (holder) throw new ConflictException(clashText(g, holder));
    // A link already texted went to the old number (a lost phone, a typo): it stops working. Staff resend an invite.
    await this.cancelLinks(tx, g.guardianId);
    if (a.state !== "active") return undefined; // an invite reads the number when it is accepted
    const moved = await this.identity.followPhone(tx, clinicId, g.guardianId, n ?? null, clashText(g, { fullName: "another parent" }));
    await tx.portalAccount.update({ where: { clinicId_guardianId: { clinicId, guardianId: g.guardianId } }, data: { numberChangedAt: this.clock.now() }, select: { guardianId: true } });
    await this.warnOldNumber(tx, g, change);
    return moved ? parentId(g.guardianId) : undefined;
  }

  /**
   * The "your sign-in number changed" text to the old number. At most one per guardian a day and 20 per clinic a day
   * (verification of #4: repeated number edits must not become free texts to any number).
   */
  private async warnOldNumber(tx: Tx, g: FamilyGuardian, change: { oldPhone: string; patientId: string }): Promise<void> {
    if (!smsNumber(change.oldPhone)) return;
    const since = new Date(this.clock.now().getTime() - 24 * 60 * 60_000);
    const recent = await tx.message.findMany({ where: { kind: "sign_in_changed", createdAt: { gte: since } }, select: { to: true, recipientName: true, patientId: true } });
    if (recent.length >= 20 || recent.some((m) => m.patientId === change.patientId && m.recipientName === g.fullName)) return;
    const { name: clinicName } = await tx.clinicAccount.findUniqueOrThrow({ where: { id: ownClinicId() }, select: { name: true } });
    await this.queue.queueAccountText(tx, {
      kind: "sign_in_changed",
      patientId: change.patientId,
      guardian: { fullName: g.fullName, phone: change.oldPhone },
      body: numberChangedText(clinicName),
    });
  }

  // ── Signed out (/auth/*) ───────────────────────────────────────────────────────────────────────────────────────

  /** A link's row by its token, in its clinic, if it can still be used for its purpose. Read inside that clinic. */
  /** The password a working reset link would replace; none for an invite or a link that doesn't work. */
  private async currentHash(token: string): Promise<string | undefined> {
    const hit = await this.usable(token);
    if (hit?.link.purpose !== "reset") return undefined;
    const cred = await this.prisma.credential.findFirst({ where: { clinicId: hit.link.clinicId, guardianId: hit.g.guardianId }, select: { passwordHash: true } });
    return cred?.passwordHash ?? undefined;
  }

  private async usable(token: string, tx: Tx = this.prisma): Promise<{ link: LinkRow; g: FamilyGuardian & { firstChildId: string } } | undefined> {
    const link = await tx.portalLink.findUnique({
      where: { tokenHash: hashToken(token) },
      select: { id: true, clinicId: true, guardianId: true, purpose: true, expiresAt: true, usedAt: true, cancelledAt: true, codeTries: true },
    });
    if (!link || !this.live(link) || link.clinicId !== ownClinicId()) return undefined;
    const a = await tx.portalAccount.findUnique({ where: { clinicId_guardianId: { clinicId: link.clinicId, guardianId: link.guardianId } }, select: { state: true } });
    const [g] = await this.family.guardians(tx, [link.guardianId]); // none: taken off every child (decision 10)
    return a?.state === NEEDS[link.purpose] && g ? { link, g } : undefined;
  }

  /** The clinic a token names, so the rest runs in that clinic's context. Undefined for any token that names none. */
  private async clinicOf(token: string): Promise<string | undefined> {
    return (await this.prisma.portalLink.findUnique({ where: { tokenHash: hashToken(token) }, select: { clinicId: true } }))?.clinicId;
  }

  /** POST /auth/password-link: what a working link is for (E1). One 410 for unknown, used, cancelled and expired. */
  async check({ token }: PasswordLinkInput): Promise<PasswordLink> {
    const clinicId = await this.clinicOf(token);
    if (!clinicId) throw new GoneException(GONE);
    return requestContext.within({ clinicId }, async () => {
      const hit = await this.usable(token);
      if (!hit) throw new GoneException(GONE);
      const { name: clinicName } = await this.prisma.clinicAccount.findUniqueOrThrow({ where: { id: clinicId }, select: { name: true } });
      return { purpose: hit.link.purpose, name: hit.g.fullName, clinicName, login: maskedNumber(hit.g.phone) };
    });
  }

  /**
   * POST /auth/password-link/accept: sets the password and signs in (decisions 5, 6, 8, 22). Single use: the link is
   * locked, checked again and marked used in one transaction. A reset ends the parent's other sessions.
   */
  async accept({ token, password }: SetPasswordInput): Promise<{ token: string; session: Session }> {
    const clinicId = await this.clinicOf(token);
    if (!clinicId) throw new GoneException(GONE);
    const passwordHash = await this.hasher.hash(password); // slow work before the transaction (CONVENTIONS)
    // BotF-6e: a reset asks for a new password, as ChangePasswordInput does. Compared before the transaction (slow work).
    const current = await requestContext.within({ clinicId }, () => this.currentHash(token));
    if (current && (await this.hasher.matches(current, password))) throw new BadRequestException(SAME_PASSWORD);
    const { accountId, purpose } = await requestContext.within({ clinicId }, () =>
      runInTransaction(this.prisma, async (tx) => {
        await lockAccount(tx);
        await tx.$queryRaw`SELECT id FROM PortalLink WHERE tokenHash = ${hashToken(token)} AND clinicId = ${clinicId} FOR UPDATE`;
        const hit = await this.usable(token, tx);
        if (!hit) throw new GoneException(GONE);
        const { link, g } = hit;
        // Security review #7: never the parent's own mobile or email as the password.
        if (passwordIsLogin(password, [g.phone, g.email])) throw new BadRequestException(LOGIN_PASSWORD_MESSAGE);
        const now = this.clock.now();
        const accountId = parentId(g.guardianId);
        if (link.purpose === "invite") {
          const n = smsNumber(g.phone);
          if (!n) throw new ConflictException("Your clinic needs your mobile number first. Ask them to add it and send a new invite.");
          const holder = await this.numberHolder(tx, n, g.guardianId, false);
          if (holder) throw new ConflictException(clashText(g, holder));
          const email = g.email?.trim().toLowerCase() || null;
          // Decision 14: a shared email isn't refused; this parent then signs in with their number only.
          const free = email && !(await this.identity.emailTaken(tx, clinicId, email)) ? email : null;
          await this.identity.createParentLogin(tx, { clinicId, guardianId: g.guardianId, name: g.fullName, phone: n, email: free, passwordHash }, clashText(g, { fullName: "another parent" }));
          await tx.portalAccount.update({ where: { clinicId_guardianId: { clinicId, guardianId: g.guardianId } }, data: { state: "active", activatedAt: now }, select: { guardianId: true } });
        } else if (!(await this.identity.setParentPassword(tx, clinicId, g.guardianId, passwordHash))) {
          throw new GoneException(GONE);
        }
        await tx.portalLink.update({ where: { id: link.id }, data: { usedAt: now }, select: { id: true } });
        const actor = { id: accountId, name: g.fullName, role: "parent" as const, roles: ["parent" as const] };
        await requestContext.within({ user: actor }, () => this.audit.record("update", link.purpose === "invite" ? "Portal access (activated)" : "Password (reset)", undefined, tx));
        return { accountId, purpose: link.purpose };
      }),
    );
    if (purpose === "reset") await this.sessions.closeAllFor(clinicId, accountId); // every device on the old password
    return this.auth.open(clinicId, accountId);
  }

  /**
   * POST /auth/password-reset (decisions 6, 19): 202 whether or not an account exists. Counted first, per number or
   * email, so a 429 says nothing either. Parents only: staff ask their Owner.
   *
   * Audit #3, #21: a clinic's reset texts have a daily ceiling (ACCOUNT_TEXT_LIMITS.resetsPerClinic), and a login whose
   * number just changed gets none for a day; past either, still 202, nothing sent, and a log line (ids only).
   * Audit #20: the answer takes at least RESET_ANSWER_MS whichever path ran (atLeast).
   */
  async requestReset({ login }: PasswordResetInput): Promise<Record<string, never>> {
    return atLeast(RESET_ANSWER_MS, async () => {
      const { allowed } = await this.limits.hitRolling(hashedBucketOf("reset", login), RATE_LIMITS.reset);
      if (!allowed) throw new HttpException("Too many reset texts for this number. Try again later.", HttpStatus.TOO_MANY_REQUESTS);
      // Texts off (2026-12-21): nothing is texted, same answer and timing. The forgot page points to the desk's QR code.
      if (!textsOn(this.env)) return {};
      for (const m of await this.identity.loginsBy(login)) {
        if (m.isStaff) continue;
        const guardianId = m.accountId.slice("guardian.".length);
        await requestContext.within({ clinicId: m.clinicId, user: m.actor }, () =>
          runInTransaction(this.prisma, async (tx) => {
            const clinicId = await lockAccount(tx);
            const a = await tx.portalAccount.findUnique({ where: { clinicId_guardianId: { clinicId, guardianId } }, select: { state: true, numberChangedAt: true } });
            const [g] = await this.family.guardians(tx, [guardianId]);
            if (a?.state !== "active" || !g || !smsNumber(g.phone)) return;
            const held = resetHeld(await this.linksSince(tx, "reset"), a.numberChangedAt ?? undefined, this.clock.now());
            if (held) {
              this.log.warn(`Password reset not sent (${held === "clinic_ceiling" ? "the clinic's daily reset ceiling" : "sign-in number changed in the last day"}): clinic ${clinicId}, guardian ${guardianId}`);
              return;
            }
            // At most RESET_TEXTS_PER_HOUR resets an hour per parent too: a number and an email are two sign-in values.
            // Desk QR resets count here as well.
            if ((await this.linksSince(tx, "reset", guardianId, 60 * 60_000)) >= RESET_TEXTS_PER_HOUR) return;
            // A reset made under a minute ago, still live, its text waiting or sent: asking again texts nothing. After
            // that a new code replaces it. A dead code or a failed text holds nothing back.
            const now = this.clock.now().getTime();
            const live = (await tx.portalLink.findMany({
              where: { clinicId, guardianId, purpose: "reset", usedAt: null, cancelledAt: null, expiresAt: { gt: new Date(now) }, createdAt: { gt: new Date(now - RESET_CODE.resendMs) } },
              select: { id: true },
            })).map((l) => l.id);
            if (live.length && (await tx.message.count({ where: { linkId: { in: live }, status: { in: ["queued", "sent"] } } }))) return;
            await this.cancelLinks(tx, guardianId, "reset"); // only the newest reset works, and its tries start from zero
            await this.sendLink(tx, "reset", g, g.firstChildId);
            await this.audit.record("create", "Password reset (requested)", undefined, tx);
          }),
        );
      }
      return {};
    });
  }

  /**
   * POST /auth/password-code: a texted code for the long token the set-password page takes. Wrong, expired, dead and
   * unknown get one answer, never sooner than RESET_ANSWER_MS (atLeast). The address is counted first, so a blocked one
   * can't use up a parent's tries. A number at several clinics: the code is tried at each and opens the one that sent it.
   */
  async checkCode({ login, code }: ResetCodeInput, ip: string): Promise<ResetCodeResult> {
    return atLeast(RESET_ANSWER_MS, async () => {
      const tooMany = () => new HttpException(RESET_CODE_LIMIT, HttpStatus.TOO_MANY_REQUESTS);
      if (!(await this.limits.hitRolling(bucketOf("resetCodeAddress", ip), RATE_LIMITS.resetCodeAddress)).allowed) throw tooMany();
      if (!(await this.limits.hitRolling(hashedBucketOf("resetCode", login), RATE_LIMITS.resetCode)).allowed) throw tooMany();
      for (const m of await this.identity.loginsBy(login)) {
        if (m.isStaff) continue;
        const guardianId = m.accountId.slice("guardian.".length);
        const token = await requestContext.within({ clinicId: m.clinicId, user: m.actor }, () => this.tryCode(guardianId, code));
        if (token) return { token };
      }
      throw new BadRequestException(RESET_CODE_WRONG);
    });
  }

  /** One try under the clinic's lock, so parallel tries count one by one. Returns on a wrong try, never throws: a throw would undo the count. */
  private async tryCode(guardianId: string, code: string): Promise<string | undefined> {
    return runInTransaction(this.prisma, async (tx) => {
      const clinicId = await lockAccount(tx);
      const now = this.clock.now();
      const row = await tx.portalLink.findFirst({
        where: { clinicId, guardianId, purpose: "reset", codeTries: { not: null }, tokenHash: { not: null }, usedAt: null, cancelledAt: null, expiresAt: { gt: now } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { id: true, tokenHash: true, codeTries: true },
      });
      if (!row) return undefined;
      if (!sameHash(row.tokenHash!, codeHash(codeKey(this.env), row.id, code))) {
        const codeTries = row.codeTries! + 1;
        const dead = codeTries >= RESET_CODE.tries;
        await tx.portalLink.update({ where: { id: row.id }, data: { codeTries, ...(dead && { cancelledAt: now }) }, select: { id: true } });
        if (dead) this.log.warn(`Password reset code stopped after ${codeTries} wrong tries: clinic ${clinicId}, guardian ${guardianId}`);
        return undefined;
      }
      // Now an ordinary reset link: the code's hash is replaced, so the code works once.
      const token = randomBytes(24).toString("base64url");
      await tx.portalLink.update({
        where: { id: row.id },
        data: { tokenHash: hashToken(token), codeTries: null, demoToken: null, expiresAt: new Date(now.getTime() + PORTAL_LINK_LIFETIME_MS.reset) },
        select: { id: true },
      });
      return token;
    });
  }

  /**
   * GET /auth/demo-texts: demo deployments only (E6), else a 404. Audit #23: only to signed-in staff with portal.manage,
   * and only for a seeded demo clinic; anyone else gets the same 404, so the links can't be read signed out.
   */
  async demoTexts(who: ClinicIdentity | undefined): Promise<DemoTexts> {
    // Signed out: the seeded demo clinic's texts only (its families are invented), so the sign-in page's demo help works.
    // Signed in: staff with portal.manage at a seeded demo clinic. A clinic created on a demo deployment never shows.
    const signedIn = !!who && rolesCan(who.user.roles, "portal.manage") && DEMO_CLINIC_IDS.includes(who.clinicId);
    if (!this.env.DEMO_LOGINS || (who && !signedIn)) throw new NotFoundException("Not found");
    const clinicId = who?.clinicId ?? DEMO_CLINIC_ID;
    const rows = await this.prisma.portalLink.findMany({
      where: { clinicId, demoToken: { not: null }, usedAt: null, cancelledAt: null, expiresAt: { gt: this.clock.now() } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 5,
      select: { guardianId: true, purpose: true, demoToken: true, codeTries: true, expiresAt: true },
    });
    const names = new Map(
      (await requestContext.within({ clinicId }, () => this.family.guardians(this.prisma, rows.map((r) => r.guardianId)))).map((g) => [g.guardianId, g.fullName]),
    );
    return {
      texts: rows.map((r) => ({
        name: names.get(r.guardianId) ?? "A parent",
        purpose: r.purpose,
        ...(r.codeTries === null ? { link: linkPath(r.demoToken!) } : { link: FORGOT_PASSWORD_PATH, code: r.demoToken! }),
        expiresAt: r.expiresAt.toISOString(),
      })),
    };
  }

  /**
   * B13c2a: links whose expiry passed more than KEEP_LINK_DAYS ago, every clinic, 1,000 at a time. A used or cancelled
   * link has expired too (its lifetime is fixed at creation). The card reads a missing invite as "Invite expired",
   * which it already was. PortalLink is a platform table (model-scope.ts), so the delete names no clinic on purpose.
   */
  async pruneLinks(now = this.clock.now()): Promise<number> {
    const before = new Date(now.getTime() - KEEP_LINK_DAYS * 24 * 60 * 60_000).toISOString().slice(0, 23).replace("T", " ");
    let total = 0;
    for (;;) {
      const n = await this.prisma.$executeRaw`DELETE FROM PortalLink WHERE expiresAt < ${before} LIMIT 1000`;
      total += n;
      if (n < 1000) return total;
    }
  }
}
