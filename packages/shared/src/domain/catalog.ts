import { TEXT_COLUMN_MAX } from "../schemas/common";
import type { Chair, Procedure } from "../schemas/clinic";
import { formatPeso } from "./money";
import { branchNameKey } from "./tenancy";

/** The Owner's chairs and fees: the refusals and audit words the API, the mock and the screens share. */
type NamedChair = Pick<Chair, "id" | "name" | "archived">;

/** "Chair 2 (archived)" where old bookings still show, since a new chair may reuse the name. */
export const chairLabel = (c: Pick<Chair, "name" | "archived">) => (c.archived ? `${c.name} (archived)` : c.name);

/** Two open chairs at one branch never share a name (ignoring case and spaces, as branches). `chairs`: that branch's. */
export function chairNameProblem(name: string, branchName: string, chairs: NamedChair[], selfId?: string): string | undefined {
  const same = chairs.find((c) => !c.archived && c.id !== selfId && branchNameKey(c.name) === branchNameKey(name));
  return same ? `${branchName} already has a chair called ${same.name}. Choose another name.` : undefined;
}

/** Why this chair can't be archived; undefined when it can. `chairs`: its branch's. `upcoming`: its bookings still to come. */
export function chairArchiveProblem(chair: NamedChair, branchName: string, data: { chairs: NamedChair[]; upcoming: number }): string | undefined {
  if (!data.chairs.some((c) => !c.archived && c.id !== chair.id)) {
    return `${chair.name} is the only open chair at ${branchName}. Add another chair before archiving it.`;
  }
  if (data.upcoming > 0) {
    const one = data.upcoming === 1;
    return `${chair.name} has ${data.upcoming} upcoming appointment${one ? "" : "s"}. Move or cancel ${one ? "it" : "them"} first.`;
  }
  return undefined;
}

export const chairArchivedMessage = (name: string) => `${name} is archived, so it can't be renamed.`;
export const chairNotBookable = (name: string) => `${name} is archived. Choose another chair.`;
export const branchArchivedMessage = (name: string) => `${name} is archived. Reopen it first.`;

/** AuditEvent.record is VARCHAR(191), and a branch name alone may be that long. */
const fit = (record: string) => record.slice(0, TEXT_COLUMN_MAX);
export const chairAddedRecord = (chair: string, branch: string) => fit(`Chair (${chair}, ${branch})`);
export const chairRenamedRecord = (from: string, to: string, branch: string) => fit(`Chair (renamed: ${from} to ${to}, ${branch})`);
export const chairArchivedRecord = (chair: string, branch: string) => fit(`Chair (archived: ${chair}, ${branch})`);
export const feeChangedRecord = (p: Pick<Procedure, "name" | "fee">, fee: number) => fit(`Fee (${p.name}: ${formatPeso(p.fee)} to ${formatPeso(fee)})`);
