"use client";
import { FormProvider, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { z } from "zod";
import { FOUNDING_PROMO, FoundingPromo } from "@pedia/shared";
import { Loading } from "@/components/brand";
import { ErrorState } from "@/components/error-state";
import { FormField } from "@/components/form-field";
import { SectionCard } from "@/components/section-card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useOperatorFoundingPromo, useSaveFoundingPromo } from "../api";

/** Typed as text; a blank box is refused, never read as 0 (0 is typed on purpose, to turn the promo off). */
const SlotsForm = z.object({ slotsLeft: z.string() }).transform((f, ctx) => {
  if (!f.slotsLeft.trim()) {
    ctx.addIssue({ code: "custom", message: "Enter how many free setup slots are left", path: ["slotsLeft"] });
    return z.NEVER;
  }
  const parsed = FoundingPromo.safeParse({ slotsLeft: Number(f.slotsLeft) });
  if (!parsed.success) for (const i of parsed.error.issues) ctx.addIssue({ code: "custom", message: i.message, path: i.path });
  return parsed.success ? parsed.data : z.NEVER;
});

/** Decision 3: the Founding Clinic Promo's count. Form sign-ups take one each; a rejection gives it back. */
export function FoundingPromoCard() {
  const promo = useOperatorFoundingPromo();
  const save = useSaveFoundingPromo();
  const form = useForm<z.input<typeof SlotsForm>, unknown, FoundingPromo>({
    resolver: zodResolver(SlotsForm),
    values: { slotsLeft: promo.data ? String(promo.data.slotsLeft) : "" },
  });
  if (promo.isLoading) return <Loading compact label="Loading the free setup slots" />;
  if (promo.error) return <ErrorState what="the free setup slots" onRetry={() => void promo.refetch()} />;
  const submit = form.handleSubmit((input) => save.mutate(input, { onSuccess: () => toast.success("Free setup slots saved") }));
  return (
    <SectionCard
      title={FOUNDING_PROMO}
      description="Free setup for the next clinics that sign up through Get started. Each sign-up takes one slot, and rejecting it gives the slot back. 0 turns the promo off. Sign-ups already holding a slot keep it."
    >
      <FormProvider {...form}>
        <form onSubmit={submit} noValidate className="space-y-4">
          <FormField name="slotsLeft" label="Free setup slots left">
            <Input inputMode="numeric" autoComplete="off" className="sm:w-32" {...form.register("slotsLeft")} />
          </FormField>
          {save.error && <p role="alert" className="text-sm text-danger">{save.error.message}</p>}
          <Button type="submit" disabled={save.isPending || !form.formState.isDirty}>{save.isPending ? "Saving" : "Save slots"}</Button>
        </form>
      </FormProvider>
    </SectionCard>
  );
}
