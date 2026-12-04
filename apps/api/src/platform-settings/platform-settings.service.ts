import { BadRequestException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import {
  FoundingPromo, PaymentQrInput, PaymentQrView, PriceChange, PriceList, QR_RULES, clinicSupportView, monthlyFeeOn,
  type ClinicSupportView, type SupportContact, type SupportSettings, type Tier,
} from "@pedia/shared";
import type { Request } from "express";
import { Clock } from "../common/clock";
import { requireContext } from "../common/request-context";
import type { PlatformSettings as SettingsRow, PriceChange as ChangeRow } from "../generated/prisma/client.ts";
import { OutboxService } from "../outbox/outbox.service";
import { PrismaService } from "../prisma/prisma.service";
import { runInTransaction, type Tx } from "../prisma/transaction";
import { deletePlatformFile } from "../storage/delete-file.handler";
import { readImageForm } from "../storage/image-form";
import { PlatformFilesService } from "../storage/platform-files.service";

const ID = "primolar";
type Db = Tx | PrismaService;
type Fees = Pick<SettingsRow, "smallSetupFee" | "smallMonthlyFee" | "midSetupFee" | "midMonthlyFee" | "bigSetupFee" | "bigMonthlyFee" | "designAddOn" | "textPackParts" | "textPackPrice">;

const toList = (r: Fees): PriceList => ({
  plans: {
    small: { setupFee: r.smallSetupFee, monthlyFee: r.smallMonthlyFee },
    mid: { setupFee: r.midSetupFee, monthlyFee: r.midMonthlyFee },
    big: { setupFee: r.bigSetupFee, monthlyFee: r.bigMonthlyFee },
  },
  designAddOn: r.designAddOn,
  textPack: { parts: r.textPackParts, price: r.textPackPrice },
});
const toFees = (l: PriceList): Fees => ({
  smallSetupFee: l.plans.small.setupFee, smallMonthlyFee: l.plans.small.monthlyFee, midSetupFee: l.plans.mid.setupFee,
  midMonthlyFee: l.plans.mid.monthlyFee, bigSetupFee: l.plans.big.setupFee, bigMonthlyFee: l.plans.big.monthlyFee, designAddOn: l.designAddOn,
  textPackParts: l.textPack.parts, textPackPrice: l.textPack.price,
});
const toChange = (r: ChangeRow): PriceChange => PriceChange.parse({ on: r.on.toISOString().slice(0, 10), before: toList(r) });
const sameList = (a: PriceList, b: PriceList) => JSON.stringify(toFees(a)) === JSON.stringify(toFees(b));

export const NO_QR_IMAGE = "Primolar hasn't added payment details yet";
const ACCOUNT_NOT_FOUND = "Clinic account not found"; // the console's words (operator-accounts.service.ts)
const SUPPORT_CONTACT = { supportContactName: true, supportContactPhone: true, supportContactEmail: true } as const;
const toContact = (r: { supportContactName: string | null; supportContactPhone: string | null; supportContactEmail: string | null }): SupportContact | null =>
  r.supportContactName ? { name: r.supportContactName, phone: r.supportContactPhone, email: r.supportContactEmail } : null;

/**
 * The price list and Primolar's payment QR (B12 decisions 5, 11, 23): the only reader and writer of PlatformSettings and
 * PriceChange. The settings row is also the platform lock (E6), the first lock of every transaction that takes it.
 */
@Injectable()
export class PlatformSettingsService {
  private readonly log = new Logger(PlatformSettingsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly files: PlatformFilesService,
    private readonly outbox: OutboxService,
  ) {}

  /** E6: the first statement of a transaction that checks or writes platform-wide rules (prices, duplicate names). */
  async lockPlatform(tx: Tx): Promise<void> {
    await tx.$queryRaw`SELECT id FROM PlatformSettings WHERE id = ${ID} FOR UPDATE`;
  }

  async prices(db: Db = this.prisma): Promise<PriceList> {
    return toList(await db.platformSettings.findUniqueOrThrow({ where: { id: ID } }));
  }

  /** By day, oldest first: `priceOn` takes the first change after a day. One per day (savePrices). */
  async priceChanges(db: Db = this.prisma): Promise<PriceChange[]> {
    return (await db.priceChange.findMany({ orderBy: [{ on: "asc" }, { createdAt: "asc" }] })).map(toChange);
  }

  /** The month starting `periodStart` at the list in force that day (decision 11, the shared rule). */
  async monthlyFee(tier: Tier, periodStart: string, db: Db = this.prisma): Promise<number> {
    return monthlyFeeOn(await this.priceChanges(db), await this.prices(db), tier, periodStart);
  }

  /** PUT /operator/prices: a change keeps the list in force before today (decision 11). Waiting sign-ups keep their quote. */
  async savePrices(list: PriceList): Promise<PriceList> {
    const saved = await runInTransaction(this.prisma, async (tx) => {
      await this.lockPlatform(tx);
      const old = await this.prices(tx);
      if (sameList(old, list)) return old;
      // Only the first change of a day is kept: it already holds the list in force before that day, and every later
      // one the same day would only describe prices no month was billed at (priceOn reads `before` for days < on).
      const on = new Date(`${this.clock.today()}T00:00:00.000Z`);
      if (!(await tx.priceChange.findFirst({ where: { on }, select: { id: true } }))) {
        await tx.priceChange.create({ data: { on, ...toFees(old), createdAt: this.clock.now() }, select: { id: true } });
      }
      await tx.platformSettings.update({ where: { id: ID }, data: toFees(list), select: { id: true } });
      return list;
    });
    this.log.log({ operatorId: requireContext().operatorId }, "Price list saved"); // operator actions: ids only (no clinic trail)
    return saved;
  }

  /** D12: Primolar's support email and chat link (GET /operator/support). */
  async support(): Promise<SupportSettings> {
    const r = await this.prisma.platformSettings.findUniqueOrThrow({ where: { id: ID }, select: { supportEmail: true, supportChatUrl: true } });
    return { email: r.supportEmail, chatUrl: r.supportChatUrl };
  }

  /** PUT /operator/support. */
  async saveSupport(s: SupportSettings): Promise<SupportSettings> {
    await this.prisma.platformSettings.update({ where: { id: ID }, data: { supportEmail: s.email, supportChatUrl: s.chatUrl }, select: { id: true } });
    this.log.log({ operatorId: requireContext().operatorId }, "Support details saved");
    return s;
  }

  /** Founding Clinic Promo (decision 3): GET /signups/founding-promo and GET /operator/founding-promo. */
  async foundingPromo(db: Db = this.prisma): Promise<FoundingPromo> {
    const r = await db.platformSettings.findUniqueOrThrow({ where: { id: ID }, select: { foundingSlotsLeft: true, foundingSlotsTotal: true } });
    return { slotsLeft: r.foundingSlotsLeft, slotsTotal: r.foundingSlotsTotal };
  }

  /**
   * PUT /operator/founding-promo: the operator sets both counts outright (decision 3); the schema keeps left ≤ total. Under the platform lock, so it
   * never interleaves with a sign-up taking a slot. Sign-ups already holding a slot keep their quote (decision 6).
   */
  async saveFoundingPromo(input: FoundingPromo): Promise<FoundingPromo> {
    await runInTransaction(this.prisma, async (tx) => {
      await this.lockPlatform(tx);
      await tx.platformSettings.update({ where: { id: ID }, data: { foundingSlotsLeft: input.slotsLeft, foundingSlotsTotal: input.slotsTotal }, select: { id: true } });
    });
    this.log.log({ operatorId: requireContext().operatorId, slotsLeft: input.slotsLeft, slotsTotal: input.slotsTotal }, "Founding promo slots saved");
    return input;
  }

  /**
   * Decision 5: take one free setup slot if one is left; true when taken. The caller holds the platform lock (E6), and
   * the decrement is conditional as well, so the last slot goes to exactly one sign-up even if a path ever forgot the lock.
   */
  async takeFoundingSlot(tx: Tx): Promise<boolean> {
    const { count } = await tx.platformSettings.updateMany({ where: { id: ID, foundingSlotsLeft: { gt: 0 } }, data: { foundingSlotsLeft: { decrement: 1 } } });
    return count === 1;
  }

  /**
   * Decision 7: a rejected sign-up that held a slot gives it back, never above the total (the operator may have
   * lowered it since). The caller holds the platform lock.
   */
  async returnFoundingSlot(tx: Tx): Promise<void> {
    await tx.platformSettings.updateMany({
      where: { id: ID, foundingSlotsLeft: { lt: tx.platformSettings.fields.foundingSlotsTotal } },
      data: { foundingSlotsLeft: { increment: 1 } },
    });
  }

  /** GET /operator/accounts/:id/support-contact: the clinic's named contact, kept on any plan so an upgrade has it. */
  async supportContact(clinicId: string): Promise<SupportContact | null> {
    const r = await this.prisma.clinicAccount.findUnique({ where: { id: clinicId }, select: SUPPORT_CONTACT });
    if (!r) throw new NotFoundException(ACCOUNT_NOT_FOUND);
    return toContact(r);
  }

  /** PUT /operator/accounts/:id/support-contact. */
  async saveSupportContact(clinicId: string, c: SupportContact): Promise<SupportContact> {
    const { count } = await this.prisma.clinicAccount.updateMany({
      where: { id: clinicId }, data: { supportContactName: c.name, supportContactPhone: c.phone, supportContactEmail: c.email },
    });
    if (!count) throw new NotFoundException(ACCOUNT_NOT_FOUND);
    return c;
  }

  /** GET /clinic/support (D12): what "Contact support" shows this clinic's Owner. */
  async clinicSupport(clinicId: string): Promise<ClinicSupportView> {
    const r = await this.prisma.clinicAccount.findUniqueOrThrow({ where: { id: clinicId }, select: { tier: true, ...SUPPORT_CONTACT } });
    return clinicSupportView(r.tier, await this.support(), toContact(r));
  }

  async qr(db: Db = this.prisma): Promise<PaymentQrView | null> {
    const r = await db.platformSettings.findUniqueOrThrow({ where: { id: ID }, select: { paymentQrKey: true, paymentQrCaption: true, paymentQrUpdatedAt: true } });
    return r.paymentQrKey && r.paymentQrUpdatedAt ? PaymentQrView.parse({ caption: r.paymentQrCaption, updatedAt: r.paymentQrUpdatedAt.toISOString() }) : null;
  }

  /** PUT /operator/payment-qr (decision 5): a new image replaces the old one; a caption-only save keeps it. */
  async saveQr(req: Request): Promise<PaymentQrView> {
    const form = await readImageForm(req, PaymentQrInput, QR_RULES, false);
    try {
      const key = form.file && (await this.files.putFile("payment-qr", form.file.ext, form.file));
      await this.files.keepIf([key], () =>
        runInTransaction(this.prisma, async (tx) => {
          await this.lockPlatform(tx);
          const { paymentQrKey: old } = await tx.platformSettings.findUniqueOrThrow({ where: { id: ID }, select: { paymentQrKey: true } });
          if (!key && !old) throw new BadRequestException("Add the QR image");
          await tx.platformSettings.update({
            where: { id: ID },
            data: { paymentQrKey: key ?? old, paymentQrCaption: form.data.caption, paymentQrUpdatedAt: this.clock.now() },
            select: { id: true },
          });
          if (key && old) await this.outbox.enqueue(tx, deletePlatformFile(old));
        }),
      );
      this.log.log({ operatorId: requireContext().operatorId }, "Payment QR saved");
      return (await this.qr())!;
    } finally {
      await form.dispose();
    }
  }

  /** GET /signups/payment-qr/image: a 5-minute link to the QR, or undefined before there is one. */
  async qrLink(): Promise<string | undefined> {
    const { paymentQrKey } = await this.prisma.platformSettings.findUniqueOrThrow({ where: { id: ID }, select: { paymentQrKey: true } });
    return paymentQrKey ? this.files.link(paymentQrKey, { fileName: "primolar-payment-qr" }) : undefined;
  }
}
