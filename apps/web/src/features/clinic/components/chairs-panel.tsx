"use client";
import { useRef, useState } from "react";
import { FormProvider, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { PlusIcon } from "lucide-react";
import { toast } from "sonner";
import { RenameChairInput, type Branch, type Chair } from "@pedia/shared";
import { FormField } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useReturnFocus } from "@/lib/use-return-focus";
import { useArchiveChair, useSaveChair } from "../api";

/** A branch's "Add chair" button: where the keyboard goes once an archived chair's own buttons are gone. */
const addChairId = (branchId: string) => `add-chair-${branchId}`;

type Target = { branch: Branch; chair?: Chair };

/** The Owner's chairs, one card per open branch: add, rename and archive. Archived chairs stay named, but have no buttons. */
export function ChairsPanel({ branches, chairs }: { branches: Branch[]; chairs: Chair[] }) {
  const [editing, setEditing] = useState<Target>();
  const [archiving, setArchiving] = useState<Required<Target>>();

  return (
    <>
      <div className="grid items-start gap-4 lg:grid-cols-2">
        {branches.filter((b) => !b.archived).map((branch) => {
          const here = chairs.filter((c) => c.branchId === branch.id);
          const archived = here.filter((c) => c.archived);
          return (
            <div key={branch.id} className="min-w-0 rounded-xl border border-line bg-surface px-4 py-3">
              <div className="flex items-center justify-between gap-3 pb-2">
                <h3 className="min-w-0 text-sm font-semibold wrap-anywhere">{branch.name}</h3>
                <Button id={addChairId(branch.id)} size="sm" variant="outline" className="max-md:min-h-11" aria-label={`Add chair at ${branch.name}`} onClick={() => setEditing({ branch })}>
                  <PlusIcon aria-hidden /> Add chair
                </Button>
              </div>
              <ul aria-label={`Chairs at ${branch.name}`} className="divide-y divide-line border-t border-line">
                {here.filter((c) => !c.archived).map((chair) => (
                  <li key={chair.id} className="flex items-center justify-between gap-3 py-1.5 text-sm">
                    <span className="min-w-0 wrap-anywhere">{chair.name}</span>
                    <span className="flex shrink-0 gap-1">
                      <Button size="sm" variant="ghost" className="max-md:min-h-11" aria-label={`Rename ${chair.name} at ${branch.name}`} onClick={() => setEditing({ branch, chair })}>
                        Rename
                      </Button>
                      <Button size="sm" variant="ghost" className="max-md:min-h-11" aria-label={`Archive ${chair.name} at ${branch.name}`} onClick={() => setArchiving({ branch, chair })}>
                        Archive
                      </Button>
                    </span>
                  </li>
                ))}
              </ul>
              {archived.length > 0 && <p className="border-t border-line pt-3 text-sm text-ink-muted wrap-anywhere">Archived: {archived.map((c) => c.name).join(", ")}</p>}
            </div>
          );
        })}
      </div>
      {editing && <ChairDialog {...editing} onClose={() => setEditing(undefined)} />}
      {archiving && <ArchiveChairDialog {...archiving} onClose={() => setArchiving(undefined)} />}
    </>
  );
}

function ChairDialog({ branch, chair, onClose }: Target & { onClose: () => void }) {
  const save = useSaveChair();
  const returnFocus = useReturnFocus();
  const form = useForm<RenameChairInput>({ resolver: zodResolver(RenameChairInput), defaultValues: { name: chair?.name ?? "" } });
  const submit = form.handleSubmit(({ name }) =>
    save.mutate(
      { id: chair?.id, branchId: branch.id, name },
      {
        onSuccess: (saved) => {
          toast.success(chair ? `${chair.name} is now ${saved.name}` : `${saved.name} added at ${branch.name}`);
          onClose();
        },
      },
    ),
  );

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="confirm" onCloseAutoFocus={returnFocus}>
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">{chair ? `Rename ${chair.name}` : `Add a chair at ${branch.name}`}</DialogTitle>
          <DialogDescription>{chair ? "The new name also shows on its past appointments." : "It can be booked as soon as you add it."}</DialogDescription>
        </DialogHeader>
        <FormProvider {...form}>
          <form onSubmit={submit} noValidate className="space-y-4">
            <FormField name="name" label="Chair name">
              <Input autoComplete="off" {...form.register("name")} />
            </FormField>
            {save.error && <p role="alert" className="text-sm text-danger wrap-anywhere">{save.error.message}</p>}
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" disabled={save.isPending}>
                {save.isPending ? "Saving" : chair ? "Save name" : "Add chair"}
              </Button>
            </DialogFooter>
          </form>
        </FormProvider>
      </DialogContent>
    </Dialog>
  );
}

/** Archive, never delete. The server says why not when it can't (chairArchiveProblem). */
function ArchiveChairDialog({ branch, chair, onClose }: Required<Target> & { onClose: () => void }) {
  const archive = useArchiveChair();
  const returnFocus = useReturnFocus();
  const archived = useRef(false);
  const onCloseAutoFocus = (e: Event) => {
    returnFocus(e);
    if (archived.current) document.getElementById(addChairId(branch.id))?.focus();
  };
  const onSuccess = () => {
    archived.current = true;
    toast.success(`${chair.name} archived`);
    onClose();
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="confirm" onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">
            Archive {chair.name} at {branch.name}?
          </DialogTitle>
          <DialogDescription>It leaves the calendar and booking. Its past appointments keep the chair&apos;s name. An archived chair can&apos;t be reopened.</DialogDescription>
        </DialogHeader>
        {archive.error && <p role="alert" className="text-sm text-danger wrap-anywhere">{archive.error.message}</p>}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="strong"
            className="h-auto min-h-(--control-h) max-w-full shrink whitespace-normal wrap-anywhere"
            disabled={archive.isPending}
            onClick={() => archive.mutate(chair.id, { onSuccess })}
          >
            Archive {chair.name}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
