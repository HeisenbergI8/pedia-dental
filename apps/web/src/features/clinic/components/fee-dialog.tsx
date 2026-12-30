"use client";
import { FormProvider, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { z } from "zod";
import { UpdateProcedureFeeInput, formatPeso, pesos, type Procedure } from "@pedia/shared";
import { FormField } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Peso } from "@/lib/peso-input";
import { useReturnFocus } from "@/lib/use-return-focus";
import { useSetFee } from "../api";

/** Typed in pesos, sent in centavos. */
export const FeeForm = z.object({ fee: Peso.transform(pesos).pipe(UpdateProcedureFeeInput.shape.fee) });

export function FeeDialog({ procedure, onClose }: { procedure: Procedure; onClose: () => void }) {
  const save = useSetFee();
  const returnFocus = useReturnFocus();
  const form = useForm<z.input<typeof FeeForm>, unknown, z.output<typeof FeeForm>>({
    resolver: zodResolver(FeeForm),
    defaultValues: { fee: String(procedure.fee / 100) },
  });
  const submit = form.handleSubmit(({ fee }) =>
    save.mutate(
      { code: procedure.code, fee },
      {
        onSuccess: (saved) => {
          toast.success(`${saved.name} is now ${formatPeso(saved.fee)}`);
          onClose();
        },
      },
    ),
  );

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="confirm" onCloseAutoFocus={returnFocus}>
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">Edit fee for {procedure.name}</DialogTitle>
          <DialogDescription>New treatment plan items start from this fee. Existing plan items, bills and receipts keep theirs.</DialogDescription>
        </DialogHeader>
        <FormProvider {...form}>
          <form onSubmit={submit} noValidate className="space-y-4">
            <FormField name="fee" label={procedure.perTooth ? "Fee per tooth (₱)" : "Fee (₱)"}>
              <Input inputMode="decimal" autoComplete="off" {...form.register("fee")} />
            </FormField>
            {save.error && <p role="alert" className="text-sm text-danger">{save.error.message}</p>}
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" disabled={save.isPending}>
                {save.isPending ? "Saving" : "Save fee"}
              </Button>
            </DialogFooter>
          </form>
        </FormProvider>
      </DialogContent>
    </Dialog>
  );
}
