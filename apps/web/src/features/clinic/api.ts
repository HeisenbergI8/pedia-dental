"use client";
import { useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import {
  AddStaffResult,
  Branch,
  Chair,
  ClinicAccount,
  ClinicContext,
  ClinicSupportView,
  ClinicUsage,
  LetterheadSettings,
  PrivacyNoticeView,
  Procedure,
  ResetStaffPasswordResult,
  StaffMember,
  SubscriptionView,
  TextTopUpsView,
  worksAt,
  type AddChairInput,
  type AddStaffInput,
  type BranchInput,
  type ReceiptUploadInput,
  type SavePrivacyNoticeInput,
  type TextTopUpInput,
  type UpdateLetterheadInput,
  type UpdateBrandingInput,
  type UpdateClinicProfileInput,
} from "@pedia/shared";
import { imageFormData } from "@/features/payments/form-data";
import { api } from "@/lib/api-client";
import { env } from "@/lib/env";
import { useSessionStore } from "@/stores/session-store";

/** Reference data that rarely changes is cached for the whole session. Chairs and fees aren't: the Owner edits them. */
const forever = { staleTime: Infinity } as const;

export const clinicKeys = {
  context: ["clinic"] as const,
  usage: ["clinic", "usage"] as const,
  subscription: ["clinic", "subscription"] as const,
  textTopUps: ["clinic", "text-topups"] as const,
  support: ["clinic", "support"] as const,
  letterhead: ["clinic", "letterhead"] as const,
  privacyNotice: ["clinic", "privacy-notice"] as const,
  branches: ["branches"] as const,
  staff: ["staff"] as const,
};

/**
 * The signed-in clinic account, the branches this user may work at, and the one this device is on. Replaces the
 * CLINIC_NAME / CLINIC_HOURS constants: the name and hours on every screen come from here.
 */
export function useClinic() {
  return useQuery({ queryKey: clinicKeys.context, queryFn: () => api("/clinic", ClinicContext), ...forever });
}

/** The branch this device is on (its hours drive the calendar and booking). Undefined while loading. */
export function useActiveBranch() {
  const { data } = useClinic();
  return data?.branches.find((b) => b.id === data.activeBranchId);
}

/** Every branch, archived ones too: an old receipt still names the branch it was paid at (decision #22). */
export function useBranches() {
  return useQuery({ queryKey: clinicKeys.branches, queryFn: () => api("/branches", z.array(Branch)), ...forever });
}

export function useStaff() {
  return useQuery({ queryKey: clinicKeys.staff, queryFn: () => api("/staff", z.array(StaffMember)), ...forever });
}

/** The staff who work at the active branch (the Owner works at all): who can be booked here or take money here. */
export function useBranchStaff(): StaffMember[] {
  const staff = useStaff().data;
  const branch = useActiveBranch();
  return useMemo(() => (branch ? (staff ?? []).filter((s) => worksAt(s, branch)) : []), [staff, branch]);
}

export function useChairs() {
  return useQuery({ queryKey: ["chairs"], queryFn: () => api("/chairs", z.array(Chair)) });
}

/**
 * The open chairs at the active branch: what the calendar and booking offer. `useChairs` stays account-wide and keeps
 * archived ones, so a chair name in a child's history still resolves whichever branch the device is on.
 */
export function useBranchChairs() {
  const chairs = useChairs();
  const branchId = useActiveBranch()?.id;
  const data = useMemo(() => (branchId ? chairs.data?.filter((c) => c.branchId === branchId && !c.archived) : undefined), [chairs.data, branchId]);
  return { data, isLoading: chairs.isLoading || !branchId, error: chairs.error };
}

export function useProcedures() {
  return useQuery({ queryKey: ["procedures"], queryFn: () => api("/procedures", z.array(Procedure)) });
}

/**
 * Moves this device to another of the user's branches. Every query refetches, so the calendar, today and
 * collections all show the new branch. Account-wide data (patients, charts) refetches too: simple, and only
 * on a deliberate switch.
 */
export function useSwitchBranch() {
  const qc = useQueryClient();
  const setBranch = useSessionStore((s) => s.setBranch);
  return (branchId: string) => {
    setBranch(branchId); // cookie first, so the refetches carry it
    void qc.invalidateQueries();
  };
}

/** Seats and open branches against the tier. Owner only. Not cached forever: it changes with every add or archive. */
export function useClinicUsage(enabled = true) {
  return useQuery({ queryKey: clinicKeys.usage, queryFn: () => api("/clinic/usage", ClinicUsage), enabled });
}

/**
 * Billing #31, S8: the Owner's Primolar bill. Pass `enabled: false` for anyone else, so the app never even asks
 * (the gate would answer 403). Refetched on focus, so a payment the operator records shows without a reload.
 */
export function useSubscription(enabled = true) {
  return useQuery({ queryKey: clinicKeys.subscription, queryFn: () => api("/clinic/subscription", SubscriptionView), enabled });
}

/** B12 decisions 6, 21: the Owner's receipt for the first unpaid month. The answer is the refreshed subscription. */
export function useUploadReceipt() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ input, file }: { input: ReceiptUploadInput; file: File }) =>
      api("/clinic/subscription/receipts", SubscriptionView, { method: "POST", body: imageFormData(input, file) }),
    onSuccess: (view) => qc.setQueryData(clinicKeys.subscription, view),
  });
}
/** Feature 16 (revised): the Owner's text top-ups (GET /clinic/text-topups). */
export function useTextTopUps(enabled = true) {
  return useQuery({ queryKey: clinicKeys.textTopUps, queryFn: () => api("/clinic/text-topups", TextTopUpsView), enabled });
}

/** Sends a top-up receipt. The texts are added only once Primolar confirms it, so only the top-ups refresh here. */
export function useBuyTextTopUp() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ input, file }: { input: TextTopUpInput; file: File }) =>
      api("/clinic/text-topups/receipts", TextTopUpsView, { method: "POST", body: imageFormData(input, file) }),
    onSuccess: (view) => qc.setQueryData(clinicKeys.textTopUps, view),
  });
}

/** D11: the clinic's letterhead. Every staff member reads it: documents are made at the front desk and the chair. */
export function useLetterhead() {
  return useQuery({ queryKey: clinicKeys.letterhead, queryFn: () => api("/clinic/letterhead", LetterheadSettings) });
}
/** The uploaded letterhead image; the date keeps a replaced image from coming out of the cache. */
export const letterheadImageUrl = (updatedAt: string) => `${env.apiUrl}/clinic/letterhead/image?v=${encodeURIComponent(updatedAt)}`;

function useLetterheadMutation<I>(fn: (input: I) => Promise<LetterheadSettings>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: (l) => { qc.setQueryData(clinicKeys.letterhead, l); void qc.invalidateQueries({ queryKey: clinicKeys.usage }); } });
}
export const useSaveLetterhead = () =>
  useLetterheadMutation((input: UpdateLetterheadInput) => api("/clinic/letterhead", LetterheadSettings, json("PUT", input)));
export const useUploadLetterheadImage = () =>
  useLetterheadMutation((file: File) => {
    const body = new FormData();
    body.set("file", file);
    return api("/clinic/letterhead/image", LetterheadSettings, { method: "PUT", body });
  });
export const useRemoveLetterheadImage = () => useLetterheadMutation(() => api("/clinic/letterhead/image", LetterheadSettings, { method: "DELETE" }));

/** D12: what "Contact support" shows for this clinic's plan. Asked for only when the dialog opens. */
export function useClinicSupport(enabled: boolean) {
  return useQuery({ queryKey: clinicKeys.support, queryFn: () => api("/clinic/support", ClinicSupportView), enabled });
}

/** For <img> and a "view" link: the browser sends the clinic cookie with it, as with the logo. */
export const clinicReceiptImageUrl = (id: string) => `${env.apiUrl}/clinic/subscription/receipts/${id}/image`;

const json = (method: string, body: unknown) => ({ method, body: JSON.stringify(body) });

/**
 * The Owner's changes. Each refetches the clinic context (name, logo, colour, branches in the switcher), and whatever
 * list it touched. `["clinic"]` is a prefix, so usage refetches with it.
 */
function useOwnerMutation<I, O>(fn: (input: I) => Promise<O>, also: readonly (readonly string[])[] = []) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => [clinicKeys.context, ...also].forEach((queryKey) => qc.invalidateQueries({ queryKey })),
  });
}

export const useUpdateClinicProfile = () => useOwnerMutation((input: UpdateClinicProfileInput) => api("/clinic", ClinicAccount, json("PUT", input)));
export const useUpdateBranding = () => useOwnerMutation((input: UpdateBrandingInput) => api("/clinic/branding", ClinicAccount, json("PUT", input)));
export const useUploadLogo = () =>
  useOwnerMutation((file: File) => {
    const body = new FormData();
    body.set("file", file);
    return api("/clinic/logo", ClinicAccount, { method: "PUT", body });
  });
export const useRemoveLogo = () => useOwnerMutation(() => api("/clinic/logo", ClinicAccount, { method: "DELETE" }));

export const useSaveBranch = () =>
  useOwnerMutation(
    ({ id, ...input }: BranchInput & { id?: string }) => api(id ? `/branches/${id}` : "/branches", Branch, json(id ? "PUT" : "POST", input)),
    [clinicKeys.branches, ["chairs"]], // a new branch comes with its "Chair 1"
  );
export const useBranchArchive = () =>
  useOwnerMutation(({ id, archive }: { id: string; archive: boolean }) => api(`/branches/${id}/${archive ? "archive" : "reopen"}`, Branch, { method: "POST" }), [clinicKeys.branches]);

export const useSaveChair = () =>
  useOwnerMutation(
    ({ id, branchId, name }: AddChairInput & { id?: string }) => api(id ? `/chairs/${id}` : "/chairs", Chair, id ? json("PUT", { name }) : json("POST", { branchId, name })),
    [["chairs"]],
  );
export const useArchiveChair = () => useOwnerMutation((id: string) => api(`/chairs/${id}/archive`, Chair, { method: "POST" }), [["chairs"]]);
export const useSetFee = () =>
  useOwnerMutation(({ code, fee }: { code: string; fee: number }) => api(`/procedures/${code}/fee`, Procedure, json("PUT", { fee })), [["procedures"]]);

export const useAddStaff = () => useOwnerMutation((input: AddStaffInput) => api("/staff", AddStaffResult, json("POST", input)), [clinicKeys.staff]);
export const useStaffActive = () =>
  useOwnerMutation(({ id, active }: { id: string; active: boolean }) => api(`/staff/${id}/${active ? "reactivate" : "deactivate"}`, StaffMember, { method: "POST" }), [clinicKeys.staff]);
/** The Owner's reset: the staff list doesn't change, so nothing beyond the context is refetched. */
export const useResetStaffPassword = () => useOwnerMutation((id: string) => api(`/staff/${id}/reset-password`, ResetStaffPasswordResult, { method: "POST" }));

/** Privacy #19: the clinic's notice in force. Everyone signed in may read it (the consent dialog shows its version). */
export function usePrivacyNotice() {
  return useQuery({ queryKey: clinicKeys.privacyNotice, queryFn: () => api("/clinic/privacy-notice", PrivacyNoticeView) });
}
/** The Owner's save makes a new version. `["clinic"]` is a prefix, so the notice refetches with the context. */
export const useSavePrivacyNotice = () => useOwnerMutation((input: SavePrivacyNoticeInput) => api("/clinic/privacy-notice", PrivacyNoticeView, json("PUT", input)));
