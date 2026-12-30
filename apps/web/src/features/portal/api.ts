"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { z } from "zod";
import { DemoTexts, PasswordLink, PortalAccess, PortalInvite, PortalResetLink, ResetCodeResult, Session, type PasswordResetInput, type ResetCodeInput, type SetPasswordInput } from "@pedia/shared";
import { ROLE_HOME } from "@/features/auth/access";
import { messageKeys } from "@/features/messages/api";
import { api } from "@/lib/api-client";
import { useSessionStore } from "@/stores/session-store";

export const portalKeys = { access: (patientId: string) => ["portal-access", patientId] as const, demoTexts: ["auth", "demo-texts"] as const };

/** Each guardian's portal status on the child's Overview (B11 decision 17). Staff with portal.manage only. */
export function usePortalAccess(patientId: string, enabled: boolean) {
  return useQuery({ queryKey: portalKeys.access(patientId), queryFn: () => api(`/patients/${patientId}/portal-access`, z.array(PortalAccess)), enabled });
}

/** Invite or resend: the link comes back once, for the QR code and Copy link. Any older link stops. */
export function usePortalInvite(patientId: string) {
  const refresh = useRefreshAccess(patientId);
  return useMutation({
    mutationFn: (guardianId: string) =>
      api(`/patients/${patientId}/guardians/${guardianId}/portal-invite`, PortalInvite, { method: "POST", body: JSON.stringify({ delivery: "qr" }) }),
    onSuccess: refresh,
  });
}

/** Turn a guardian's access off. */
export function usePortalOff(patientId: string) {
  const refresh = useRefreshAccess(patientId);
  return useMutation({
    mutationFn: (guardianId: string) => api(`/patients/${patientId}/guardians/${guardianId}/portal-off`, PortalAccess, { method: "POST" }),
    onSuccess: refresh,
  });
}

/** The access card, and the message log: both an invite and a turn-off withdraw a text still waiting. */
function useRefreshAccess(patientId: string) {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: portalKeys.access(patientId) });
    void qc.invalidateQueries({ queryKey: messageKeys.all });
  };
}

/** A reset link shown once at the desk (texts off, 2026-12-21). Not cached: only its hash is kept. */
export function usePortalReset(patientId: string) {
  return useMutation({
    mutationFn: (guardianId: string) => api(`/patients/${patientId}/guardians/${guardianId}/portal-reset`, PortalResetLink, { method: "POST" }),
  });
}

/** What a link is for. Undefined token: the page found none in its address. */
export function usePasswordLink(token: string | undefined) {
  return useQuery({
    queryKey: ["password-link", token],
    queryFn: () => api("/auth/password-link", PasswordLink, { method: "POST", body: JSON.stringify({ token }) }),
    enabled: !!token,
    retry: false,
  });
}

/** Sets the password from a link and signs in, as useSignIn does; the portal then asks for the notice (decision 22). */
export function useSetPassword() {
  const qc = useQueryClient();
  const router = useRouter();
  const signIn = useSessionStore((s) => s.signIn);
  return useMutation({
    mutationFn: (input: SetPasswordInput) => api("/auth/password-link/accept", Session, { method: "POST", body: JSON.stringify(input) }),
    onSuccess: (session) => {
      signIn(session);
      // Every cached answer belonged to the signed-out visitor, except this page's own link check: dropping that one
      // made the still-open page ask again before the redirect, and the used link then read "expired".
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== "password-link" });
      router.replace(ROLE_HOME[session.user.role]);
    },
  });
}

/** Decision 19: the answer never says whether the number has an account. */
export function useRequestReset() {
  return useMutation({
    mutationFn: (input: PasswordResetInput) => api("/auth/password-reset", z.object({}), { method: "POST", body: JSON.stringify(input) }),
  });
}

/** A texted reset code for the token the set-password page takes. */
export function useCheckCode() {
  return useMutation({
    mutationFn: (input: ResetCodeInput) => api("/auth/password-code", ResetCodeResult, { method: "POST", body: JSON.stringify(input) }),
  });
}

/** Demo deployments only (B11 E6): parents' invite links, and the links and codes for new passwords. `enabled` once the backend is known to be a demo. */
export function useDemoTexts(enabled: boolean) {
  return useQuery({ queryKey: portalKeys.demoTexts, queryFn: () => api("/auth/demo-texts", DemoTexts), enabled });
}
