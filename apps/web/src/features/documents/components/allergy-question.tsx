"use client";
import { countedAllergies, type Role } from "@pedia/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

/** The words that change with the number of allergies. */
const wording = (unchecked: string[]) => (countedAllergies(unchecked) > 1 ? { these: "these allergies", them: "them", clash: "they clash" } : { these: "this allergy", them: "it", clash: "it clashes" });

/** The line in the prescription's allergies box: who has to check what Primolar can't. Nothing when it recognises them all. */
export function AllergyWarning({ unchecked, roles }: { unchecked: string[]; roles: readonly Role[] }) {
  if (!unchecked.length) return null;
  const { these, them } = wording(unchecked);
  return (
    <span className="mt-1 block">
      Primolar can&apos;t fully check {these} against the medicines: {unchecked.join(", ")}.{" "}
      {roles.includes("dentist") ? `Check ${them} yourself before downloading.` : `A dentist must sign in and check ${them} before this prescription can be downloaded.`}
    </span>
  );
}

/**
 * Asked before a prescription for a child with allergies the check can't recognise. Only a signed-in dentist can
 * confirm (John, 2026-12-31); anyone else is told a dentist must sign in. The server refuses regardless (`allergyRefusal`).
 */
export function AllergyQuestion({ open, unchecked, roles, medicines, onClose, onConfirm }: {
  open: boolean;
  unchecked: string[];
  roles: readonly Role[];
  medicines: string[];
  onClose: () => void;
  onConfirm: () => void;
}) {
  const { these, them, clash } = wording(unchecked);
  const names = unchecked.join(", ");
  const dentist = roles.includes("dentist");
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{dentist ? `Check ${these} first: ${names}` : `A dentist must sign in to check ${these}: ${names}`}</DialogTitle>
          <DialogDescription>
            Primolar can&apos;t fully check {these}, so it can&apos;t tell if {clash} with this prescription.{" "}
            {dentist ? `Check ${them} yourself against:` : "Only a dentist can confirm this and download the prescription, from their own login. The medicines:"}
          </DialogDescription>
        </DialogHeader>
        <ul className="list-disc space-y-1 pl-5 text-sm">
          {medicines.map((name, i) => <li key={i}>{name}</li>)}
        </ul>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>{dentist ? "Go back" : "Close"}</Button>
          {dentist && <Button onClick={onConfirm}>I checked {them}, download</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
