"use client";
import { useState } from "react";
import { DownloadIcon } from "lucide-react";
import { toast } from "sonner";
import { allergiesChecked, allergyConflicts, findDrug, uncheckedAllergies, type GenerateDocumentInput } from "@pedia/shared";
import { Button } from "@/components/ui/button";
import { useSession } from "@/features/auth/access";
import { useDocumentSources, useGenerateDocument } from "../api";
import { buildDocument } from "../content";
import { downloadPdf } from "../download";
import { AllergyQuestion } from "./allergy-question";

/**
 * Logs the document first (the server checks the issuer, the source record, S2 drugs and allergies), then
 * builds and saves the PDF. A refused document never becomes a file. A prescription for a child with an allergy the
 * check can't recognise asks first, on every download; only a dentist can answer, and the answer is logged with it.
 */
export function DownloadDocumentButton({ patientId, choice, label = "Download PDF", ariaLabel, variant = "default", onInvalid }: {
  patientId: string;
  choice: GenerateDocumentInput | undefined; // undefined: the form isn't valid yet
  label?: string;
  /** Starts with `label` (WCAG 2.5.3); tells repeated buttons apart, e.g. in the issued list. */
  ariaLabel?: string;
  variant?: "default" | "outline";
  onInvalid?: () => void;
}) {
  const sources = useDocumentSources(patientId);
  const generate = useGenerateDocument(patientId);
  const [busy, setBusy] = useState(false);

  const roles = useSession()?.user.roles ?? [];
  const [confirming, setConfirming] = useState(false);
  const allergies = sources.data?.patient.allergies ?? [];
  const items = choice?.items ?? [];
  // A recognised clash needs no question: the server refuses it, with the reason.
  const unchecked = items.length && !allergyConflicts(allergies, items).length ? uncheckedAllergies(allergies) : [];

  function start() {
    if (!choice) return onInvalid?.();
    if (unchecked.length) return setConfirming(true);
    void run(choice);
  }

  async function run(input: GenerateDocumentInput) {
    if (!sources.data) return;
    setConfirming(false);
    setBusy(true);
    try {
      const content = buildDocument(input, sources.data); // throws before logging if the source is gone
      await generate.mutateAsync(input);
      await downloadPdf(content);
      toast.success(`${content.title} downloaded and logged on the record`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't create the document");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button variant={variant} disabled={busy || sources.isLoading} onClick={start} aria-label={ariaLabel}>
        <DownloadIcon aria-hidden /> {busy ? "Preparing" : label}
      </Button>
      {choice && (
        <AllergyQuestion
          open={confirming}
          unchecked={unchecked}
          roles={roles}
          medicines={items.map((i) => findDrug(i.drugId)?.name ?? i.drugId)}
          onClose={() => setConfirming(false)}
          onConfirm={() => run({ ...choice, details: { ...choice.details, ...allergiesChecked(unchecked) } })}
        />
      )}
    </>
  );
}
