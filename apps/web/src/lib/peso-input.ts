import { z } from "zod";

/** Pesos as typed: whole or to the centavo, never negative. Blank is refused, never read as ₱0 (a free plan is a typed 0). */
export const Peso = z.coerce
  .string()
  .trim()
  .min(1, "Enter an amount in pesos")
  .pipe(z.coerce.number<string>({ message: "Enter an amount in pesos" }).min(0, "Can't be below zero").multipleOf(0.01, "Up to two decimal places"));
