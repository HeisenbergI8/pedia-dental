"use client";
import { useState, type ReactNode } from "react";
import { rulesFor, formatPeso, type FollowUpRule, type Procedure } from "@pedia/shared";
import { DataList } from "@/components/data-list";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { useCan } from "@/features/auth/access";
import { useBranches, useChairs, useProcedures, useStaff } from "../api";
import { Loading } from "@/components/brand";
import { ErrorState } from "@/components/error-state";
import { ChairsPanel } from "./chairs-panel";
import { FeeDialog } from "./fee-dialog";

const ROLE_LABEL = { admin: "Admin", dentist: "Dentist", front_desk: "Front desk" } as const;

function describeRule(rule: FollowUpRule | undefined) {
  if (!rule) return "No follow-up";
  const { days, months } = rule.interval;
  const after = months ? `${months} months` : `${days} days`;
  return rule.kind === "recall" ? `Recall in ${after}` : `Follow-up in ${after}`;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <h2 className="text-base font-semibold">{title}</h2>
      {children}
    </section>
  );
}

/**
 * The clinic's reference data. Everyone but the Owner sees it read-only, as Settings; the Owner sees it as a tab of
 * theirs (`embedded`: no page header), and manages the chairs and fees there.
 */
export function ClinicSettings({ embedded = false }: { embedded?: boolean }) {
  const procedures = useProcedures();
  const staff = useStaff();
  const chairs = useChairs();
  const branches = useBranches(); // each branch has its own "Chair 1": say whose
  const [pricing, setPricing] = useState<Procedure>();
  // An API older than chair archiving doesn't send `archived` and has no edit routes: show the read-only view.
  const canEdit = useCan()("clinic.manage") && !!chairs.data?.some((c) => c.archived !== undefined);

  if (procedures.isLoading || staff.isLoading || chairs.isLoading || (canEdit && branches.isLoading)) {
    return <Loading label="Loading settings" />;
  }
  // The Owner's chairs are listed by branch, so without the branches there is nothing to manage. Other roles only lose the names.
  if (procedures.error || staff.error || chairs.error || (canEdit && !branches.data)) {
    return <ErrorState what="the settings" onRetry={() => [procedures, staff, chairs, branches].forEach((q) => q.refetch())} />;
  }

  return (
    <div className="space-y-6">
      {!embedded && <PageHeader title="Settings" description="The clinic's procedures, staff and chairs. Only the Owner can change these." />}

      {canEdit && (
        <Section title="Chairs">
          <p className="text-sm text-ink-muted">Each chair is a column in the calendar. Two dentists can work at the same time in different chairs.</p>
          <ChairsPanel branches={branches.data ?? []} chairs={chairs.data ?? []} />
        </Section>
      )}

      <Section title="Procedure catalog">
        <DataList
          caption="Procedure catalog"
          rows={procedures.data ?? []}
          rowKey={(p) => p.code}
          columns={[
            {
              key: "name",
              header: "Procedure",
              mobile: "title",
              cell: (p) => (
                <>
                  {p.name}
                  <span className="block font-mono text-xs font-normal text-ink-muted">{p.code}</span>
                </>
              ),
            },
            {
              key: "fee",
              header: "Fee",
              mobile: "trailing",
              numeric: true,
              cell: (p) => (
                <>
                  {formatPeso(p.fee)}
                  {p.perTooth && <span className="block text-xs text-ink-muted">per tooth</span>}
                </>
              ),
            },
            { key: "duration", header: "Duration", mobile: "meta", numeric: true, cell: (p) => `${p.defaultDurationMin} min` },
            {
              key: "followUp",
              header: "Follow-up",
              mobile: "meta",
              // Every rule for the code, conditional ones first: "Recall in 3 months at high caries risk; Recall in 6 months".
              cell: (p) => rulesFor(p.code).map((r) => `${describeRule(r)}${r.when ? ` at ${r.when.label}` : ""}`).join("; ") || describeRule(undefined),
            },
          ]}
          actions={
            canEdit
              ? (p) => (
                  <Button size="sm" variant="ghost" className="max-md:-ml-3 max-md:min-h-11" aria-label={`Edit fee for ${p.name}`} onClick={() => setPricing(p)}>
                    Edit fee
                  </Button>
                )
              : undefined
          }
        />
      </Section>

      <div className={canEdit ? undefined : "grid gap-8 lg:grid-cols-[2fr_1fr]"}>
        <Section title="Dentists and staff">
          <DataList
            caption="Dentists and staff"
            rows={staff.data ?? []}
            rowKey={(s) => s.id}
            columns={[
              { key: "name", header: "Name", mobile: "title", cell: (s) => s.fullName },
              { key: "role", header: "Role", mobile: "meta", cell: (s) => ROLE_LABEL[s.role] },
              { key: "license", header: "PRC license", mobile: "meta", cell: (s) => (s.licenseNo ? `PRC ${s.licenseNo}` : "No license on file") },
            ]}
          />
        </Section>

        {!canEdit && (
          <Section title="Chairs">
            <DataList
              caption="Chairs"
              rows={(chairs.data ?? []).filter((c) => !c.archived && !branches.data?.find((b) => b.id === c.branchId)?.archived)}
              rowKey={(c) => c.id}
              columns={[
                { key: "name", header: "Name", mobile: "title", cell: (c) => c.name },
                { key: "branch", header: "Branch", mobile: "meta", cell: (c) => <span className="break-words">{branches.data?.find((b) => b.id === c.branchId)?.name ?? ""}</span> },
              ]}
            />
          </Section>
        )}
      </div>
      {pricing && <FeeDialog procedure={pricing} onClose={() => setPricing(undefined)} />}
    </div>
  );
}
