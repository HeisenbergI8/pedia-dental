"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { PatientDocument, branchLine, deriveBrandPalette, letterheadLines, type Branch, type GenerateDocumentInput, type LetterheadSettings } from "@pedia/shared";
import { api } from "@/lib/api-client";
import { useInvoices, usePayments } from "@/features/billing/api";
import { useChartEntries } from "@/features/chart/api";
import { letterheadImageUrl, useActiveBranch, useBranches, useClinic, useLetterhead, useProcedures, useStaff } from "@/features/clinic/api";
import { useMessageTemplates } from "@/features/messages/api";
import { useNoteTemplates, useNotes } from "@/features/notes/api";
import { patientKeys, usePatient } from "@/features/patients/api";
import { usePlan } from "@/features/plan/api";
import { useVisits } from "@/features/visits/api";
import type { CustomLetterhead, DocSources } from "./content";

/** D11: the custom part of the letterhead, or undefined for the standard one (every clinic that never customised). */
function customLetterhead(l: LetterheadSettings, branches: Branch[]): CustomLetterhead | undefined {
  if (l.mode === "image") return l.imageUpdatedAt ? { imageUrl: letterheadImageUrl(l.imageUpdatedAt) } : undefined;
  if (l.mode === "text") return letterheadLines(l, branches.filter((b) => !b.archived).map(branchLine));
  return undefined;
}

export const documentKeys = {
  all: ["documents"] as const,
  forPatient: (patientId: string) => [...documentKeys.all, "patient", patientId] as const,
};

/** Newest first. */
export function usePatientDocuments(patientId: string) {
  return useQuery({ queryKey: documentKeys.forPatient(patientId), queryFn: () => api(`/patients/${patientId}/documents`, z.array(PatientDocument)) });
}

/** Every document issued across the clinic, newest first. */
export function useDocumentLog() {
  return useQuery({ queryKey: documentKeys.all, queryFn: () => api("/documents", z.array(PatientDocument)) });
}

export function useGenerateDocument(patientId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: GenerateDocumentInput) => api(`/patients/${patientId}/documents`, PatientDocument, { method: "POST", body: JSON.stringify(input) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: documentKeys.all }),
    // Refused, perhaps for an allergy recorded since this page loaded: read the child again, so the next try asks about it.
    onError: () => qc.invalidateQueries({ queryKey: patientKeys.detail(patientId) }),
  });
}

/** One patient's record for documents, from the same (cached) queries the other tabs use. */
export function useDocumentSources(patientId: string): {
  data?: DocSources;
  isLoading: boolean;
  error: Error | null;
  /** Retries only the queries that failed. */
  refetch: () => void;
  isRefetching: boolean;
} {
  const clinic = useClinic();
  const active = useActiveBranch();
  const branches = useBranches();
  const patient = usePatient(patientId);
  const staff = useStaff();
  const procedures = useProcedures();
  const visits = useVisits(patientId);
  const notes = useNotes(patientId);
  const noteTemplates = useNoteTemplates();
  const chart = useChartEntries(patientId);
  const plan = usePlan(patientId);
  const invoices = useInvoices(patientId);
  const payments = usePayments(patientId);
  const messageTemplates = useMessageTemplates();
  const letterhead = useLetterhead();
  const all = [clinic, letterhead, branches, patient, staff, procedures, visits, notes, noteTemplates, chart, plan, invoices, payments, messageTemplates];
  const error = all.find((q) => q.error)?.error ?? null;
  const refetch = () => all.filter((q) => q.error).forEach((q) => void q.refetch());
  const isRefetching = all.some((q) => q.isRefetching);
  if (!clinic.data || !letterhead.data || !active || !branches.data || !patient.data || !staff.data || !procedures.data || !visits.data || !notes.data || !noteTemplates.data || !chart.data || !plan.data || !invoices.data || !payments.data || !messageTemplates.data) {
    return { isLoading: !error, error, refetch, isRefetching };
  }
  return {
    data: {
      clinicName: clinic.data.account.name,
      letterhead: {
        clinicName: clinic.data.account.name,
        branchLine: branchLine(active),
        logoUrl: clinic.data.logoUrl,
        ring: deriveBrandPalette(clinic.data.account.brandColor).light["brand-ring"],
        custom: customLetterhead(letterhead.data, branches.data),
      },
      branches: branches.data,
      patient: patient.data,
      staff: staff.data,
      procedures: procedures.data,
      visits: visits.data,
      notes: notes.data,
      noteTemplates: noteTemplates.data,
      chart: chart.data,
      plan: plan.data,
      invoices: invoices.data,
      payments: payments.data,
      messageTemplates: messageTemplates.data,
    },
    isLoading: false,
    error: null,
    refetch,
    isRefetching,
  };
}
