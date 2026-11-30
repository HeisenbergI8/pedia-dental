"use client";
import { CheckIcon } from "lucide-react";
import { Controller, useFormContext, useWatch } from "react-hook-form";
import { clock, openingHoursSummary, type OpeningHours } from "@pedia/shared";
import { FormField } from "@/components/form-field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";

export const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
/** Every quarter-hour of the day. A stored time off the quarter-hour is added to the list, so it still shows. */
const QUARTER_HOURS = Array.from({ length: 96 }, (_, i) => i * 15);

/**
 * A branch's opening hours (an `OpeningHours` at `name` in the surrounding form): the days it opens, as buttons to
 * tap, and one time range, read back as a sentence. The branch dialog and the sign-up forms share it. The form stores
 * the days it is closed (`closedWeekdays`); people are asked the days it is open. The refines report on
 * `${name}.closesAt` (closes before it opens) and `${name}.closedWeekdays` (no day open).
 */
export function OpeningHoursFields({ name }: { name: "openingHours" | "branch.openingHours" }) {
  const { control } = useFormContext();
  const hours = useWatch({ control, name }) as OpeningHours;
  const summary = openingHoursSummary(hours);
  return (
    <fieldset className="min-w-0 space-y-4 rounded-xl bg-ground p-4">
      <legend className="float-left mb-1 w-full text-sm font-semibold">Opening hours</legend>
      <Controller
        control={control}
        name={`${name}.closedWeekdays`}
        render={({ field, fieldState }) => {
          const closed = field.value as number[];
          const error = fieldState.error?.message;
          return (
            <div className="space-y-2">
              <p id={`${name}-days`} className="text-sm text-ink-muted">Open on</p>
              <div
                role="group"
                aria-labelledby={`${name}-days`}
                aria-describedby={error ? `${name}-days-error` : undefined}
                className="flex flex-wrap gap-1.5"
              >
                {WEEKDAYS.map((label, day) => {
                  const open = !closed.includes(day);
                  return (
                    <button
                      key={label}
                      ref={day === 1 ? field.ref : undefined} // focused when no day is open (the refine on closedWeekdays)
                      type="button"
                      aria-pressed={open}
                      aria-label={WEEKDAY_NAMES[day]}
                      onClick={() => field.onChange(open ? [...closed, day].sort() : closed.filter((d) => d !== day))}
                      className={cn(
                        "inline-flex h-11 min-w-13 items-center justify-center gap-1 rounded-full border px-3 text-sm font-semibold",
                        "transition-colors duration-(--duration-fast) focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                        open ? "border-brand bg-brand text-brand-ink" : "border-control-border bg-surface text-ink-muted line-through hover:border-line-strong",
                      )}
                    >
                      {open && <CheckIcon aria-hidden className="size-3.5" />}
                      {label}
                    </button>
                  );
                })}
              </div>
              {error && (
                <p id={`${name}-days-error`} className="text-sm text-danger">
                  {error}
                </p>
              )}
            </div>
          );
        }}
      />
      <div className="grid grid-cols-[minmax(0,11rem)_auto_minmax(0,11rem)] items-start justify-start gap-x-2.5">
        {(["opensAt", "closesAt"] as const).map((key, i) => (
          <div key={key} className={cn("min-w-0", i === 1 && "col-start-3")}>
            <FormField name={`${name}.${key}`} label={key === "opensAt" ? "Opens" : "Closes"}>
              {(props) => (
                <Controller
                  control={control}
                  name={`${name}.${key}`}
                  render={({ field }) => {
                    const value = field.value as number;
                    const options = QUARTER_HOURS.includes(value) ? QUARTER_HOURS : [...QUARTER_HOURS, value].sort((a, b) => a - b);
                    return (
                      <Select value={String(value)} onValueChange={(v) => field.onChange(Number(v))}>
                        <SelectTrigger {...props} ref={field.ref} className="w-full px-4">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent position="popper" className="max-h-72">
                          {options.map((m) => (
                            <SelectItem key={m} value={String(m)}>
                              {clock(m)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    );
                  }}
                />
              )}
            </FormField>
          </div>
        ))}
        {/* Level with the boxes, below the labels (text-sm leading-none + gap-1.5), whatever errors wrap beneath them. */}
        <span aria-hidden className="col-start-2 row-start-1 mt-5 flex h-(--control-h) items-center text-sm text-ink-muted">
          to
        </span>
      </div>
      <p aria-live="polite" className="rounded-lg border border-line bg-surface px-3 py-2.5 text-sm">
        {summary ?? "Closed every day. Tap the days the branch is open."}
      </p>
    </fieldset>
  );
}
