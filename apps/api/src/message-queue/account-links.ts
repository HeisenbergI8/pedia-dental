import { Injectable } from "@nestjs/common";
import type { Tx } from "../prisma/transaction";

/**
 * Makes the link or code an account text carries, in the sender's transaction; undefined when it can't be used any more.
 * `byCode`: the text has a place for a code, so it is never given a link.
 */
export type LinkMinter = (tx: Tx, linkId: string, byCode: boolean) => Promise<string | undefined>;

/**
 * B11 E5: an account text's link or code is made when it is sent, never stored readable. The portal registers the one
 * minter in onModuleInit (as RecordOwners and OutboxHandlers), so this module stays a leaf: it never imports the portal.
 */
@Injectable()
export class AccountLinks {
  private minter?: LinkMinter;
  register(minter: LinkMinter): void {
    if (this.minter) throw new Error("An account-link minter is already registered.");
    this.minter = minter;
  }
  mint(tx: Tx, linkId: string, byCode: boolean): Promise<string | undefined> {
    if (!this.minter) throw new Error("No account-link minter is registered (PortalModule registers it).");
    return this.minter(tx, linkId, byCode);
  }
}
