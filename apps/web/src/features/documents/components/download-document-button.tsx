"use client";
import { useState } from "react";
import { DownloadIcon } from "lucide-react";
import { toast } from "sonner";
import { allergiesChecked, allergyConflicts, findDrug, uncheckedAllergies, type GenerateDocumentInput } from "@pedia/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useDocumentSources, useGenerateDocument } from "../api";
import { buildDocument } from "../content";
import { downloadPdf } from "../download";

/**
 * Logs the document first (the server checks the issuer, the source record, S2 drugs and allergies), then
 * builds and saves the PDF. A refused document never becomes a file. A prescription for a child with an allergy the
 * check can't recognise asks first, on every download, and the answer is logged with the document.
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
        <Dialog open={confirming} onOpenChange={setConfirming}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Check this allergy first: {unchecked.join(", ")}</DialogTitle>
              <DialogDescription>
                Primolar doesn&apos;t recognise it as a medicine, so it can&apos;t tell if it clashes with this prescription.{" "}
                {sources.data?.staff.find((s) => s.id === choice.issuedBy)?.fullName ?? "The dentist"} signs it and must check it against:
              </DialogDescription>
            </DialogHeader>
            <ul className="list-disc space-y-1 pl-5 text-sm">
              {items.map((item, i) => <li key={i}>{findDrug(item.drugId)?.name ?? item.drugId}</li>)}
            </ul>
            <DialogFooter>
              <Button variant="outline" onClick={() => setConfirming(false)}>Go back</Button>
              <Button onClick={() => run({ ...choice, details: { ...choice.details, ...allergiesChecked(unchecked) } })}>The dentist checked it, download</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
