import type { AccountOverview, AccountStatus } from "@pedia/shared";
import { Badge } from "@/components/ui/badge";

/**
 * "Paused" is the word parents see on a suspended clinic (PausedNotice); the warning tokens, with the word, never colour
 * alone. A free trial says so in the info tokens, with its days left or that it hasn't started; a locked one is "Paused" like any other.
 */
export function StatusBadge({ status, trial }: { status: AccountStatus; trial?: AccountOverview["trial"] }) {
  if (status !== "active")
    return (
      <Badge variant="outline" className="border-warning-line bg-warning-bg text-warning">
        Paused
      </Badge>
    );
  if (trial)
    return (
      <Badge variant="outline" className="border-info-line bg-info-bg text-info">
        {trial.waiting ? "Trial not started" : `Free trial · ${trial.daysLeft === 1 ? "last day" : `${trial.daysLeft} days left`}`}
      </Badge>
    );
  return <Badge variant="secondary">Active</Badge>;
}
