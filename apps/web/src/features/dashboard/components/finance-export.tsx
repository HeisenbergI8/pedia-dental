"use client";
import { useState, type FormEvent } from "react";
import { DownloadIcon, LoaderCircleIcon } from "lucide-react";
import { toast } from "sonner";
import { format, parseISO, subMonths } from "date-fns";
import { ALL_BRANCHES, TIER_LIMITS, exportMonthLabel } from "@pedia/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useClinic } from "@/features/clinic/api";
import { cn } from "@/lib/utils";
import { useFinanceExport } from "../api";

/** The months offered: this Manila month first, then the 23 before it (the server takes any from 2000-01). */
const MONTHS = 24;
const recentMonths = (today: string) => Array.from({ length: MONTHS }, (_, i) => format(subMonths(parseISO(today), i), "yyyy-MM"));

/**
 * Finance export (decisions 2026-12-04): Pro only. Starter and Clinic don't see it (the server refuses them with the
 * plan's words too). Rendered inside FinanceDashboard, so only dashboard.view holders get here.
 */
export function FinanceExportButton({ today, branch }: { today: string; branch?: string }) {
  const { data } = useClinic();
  const [open, setOpen] = useState(false);
  if (!data || !TIER_LIMITS[data.account.tier].financeExport) return null;
  const shown = branch ?? data.activeBranchId;
  const label = shown === ALL_BRANCHES ? "All branches" : (data.branches.find((b) => b.id === shown)?.name ?? "this branch");
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        <DownloadIcon aria-hidden />
        Download
      </Button>
      {open && <FinanceExportDialog today={today} branch={branch} branchLabel={label} onClose={() => setOpen(false)} />}
    </>
  );
}

function FinanceExportDialog({ today, branch, branchLabel, onClose }: { today: string; branch?: string; branchLabel: string; onClose: () => void }) {
  const months = recentMonths(today);
  const [month, setMonth] = useState(months[0]!);
  const [error, setError] = useState<string>();
  const download = useFinanceExport();

  function submit(e: FormEvent) {
    e.preventDefault();
    setError(undefined);
    download.mutate(
      { month, branch },
      {
        onSuccess: () => {
          toast.success("Money report downloaded");
          onClose();
        },
        onError: (err) => setError(err.message),
      },
    );
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Download money report</DialogTitle>
          <DialogDescription>
            An Excel file with a Summary tab and every payment in the month, for {branchLabel === "All branches" ? "all branches" : branchLabel}. Each download is recorded in the audit log.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} noValidate className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="finance-export-month">Month</Label>
            <Select value={month} onValueChange={setMonth}>
              <SelectTrigger id="finance-export-month" className="w-full" aria-describedby={error ? "finance-export-error" : undefined}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {months.map((m) => <SelectItem key={m} value={m}>{exportMonthLabel(m)}</SelectItem>)}
              </SelectContent>
            </Select>
            {error && <p id="finance-export-error" role="alert" className="text-sm text-danger">{error}</p>}
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={download.isPending} aria-busy={download.isPending}>
              {download.isPending ? <LoaderCircleIcon aria-hidden className={cn("motion-safe:animate-spin")} /> : <DownloadIcon aria-hidden />}
              Download
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
