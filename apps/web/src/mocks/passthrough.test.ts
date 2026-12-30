import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { env } from "@/lib/env";
import { ACCESS_RULES, OPERATOR_RULES, PUBLIC_RULES } from "./access";
import { handlers } from "./handlers";
import { API_ROUTES, apiPassthrough, servedBy } from "./passthrough";

/** B12: every operator route, the five public sign-up routes and the Owner's three bill routes (swept below). */
const B12_ROUTES = 25 + 5 + 3;
/** B13c2a: the copy of records and the audit-log reader. */
const B13C2A_ROUTES = 2;
/** B13c2b: the privacy request register (list, log, close). */
const B13C2B_ROUTES = 3;
/** Feature 16 (revised): GET /clinic/support, GET and PUT /operator/support, GET and PUT /operator/accounts/:id/support-contact. */
const TIERS_ROUTES = 5 + 2 + 5; // + the letterhead (D11): GET/PUT, and the image GET/PUT/DELETE // + GET /clinic/text-topups, POST /clinic/text-topups/receipts
/** Founding Clinic Promo (2026-12-04): GET /signups/founding-promo, GET and PUT /operator/founding-promo. */
const PROMO_ROUTES = 3;
/** Free trial (2026-12-10): POST /operator/accounts/:id/trial/extend and /trial/end. */
const TRIAL_ROUTES = 2;
const RESET_ROUTES = 3; // feature-password-pin-reset: /auth/pin, and the console's owner-reset (read, reset)

const routes = [{ method: "GET", path: "/branches" }, { method: "POST", path: "/staff/:id/deactivate" }];

describe("which routes the API serves", () => {
  it("matches method and pattern, segment for segment", () => {
    expect(servedBy(routes, "GET", "/branches")).toBe(true);
    expect(servedBy(routes, "POST", "/staff/s1/deactivate")).toBe(true);
    expect(servedBy(routes, "POST", "/branches")).toBe(false);
    expect(servedBy(routes, "GET", "/branches/b1")).toBe(false);
  });
  it("serves B2's sign-in, B3's clinic setup, B4's patients, B5's chart, B6's clinical record, B7's schedule, B8's billing, B9's messages, B10's photos and documents and B11's portal accounts from the API, and their mocked neighbours from MSW", () => {
    const api = (method: string, path: string) => servedBy(API_ROUTES, method, path);
    for (const path of ["/auth/login", "/auth/logout", "/auth/switch", "/auth/password", "/auth/pin", "/auth/acknowledgement", "/operator/auth/login"]) {
      expect(api("POST", path), path).toBe(true);
    }
    for (const path of ["/auth/demo-accounts", "/auth/me", "/auth/acknowledgement", "/operator/auth/me", "/clinic", "/branches", "/staff"]) {
      expect(api("GET", path), path).toBe(true);
    }
    // B3: every Owner settings write, the usage, the logo and the reference data.
    const b3 = [
      ["PUT", "/clinic"], ["PUT", "/clinic/branding"], ["GET", "/clinic/logo"], ["PUT", "/clinic/logo"], ["DELETE", "/clinic/logo"],
      ["GET", "/clinic/usage"], ["POST", "/branches"], ["PUT", "/branches/b1"], ["POST", "/branches/b1/archive"], ["POST", "/branches/b1/reopen"],
      ["POST", "/staff"], ["POST", "/staff/s1/deactivate"], ["POST", "/staff/s1/reactivate"],
      ["POST", "/staff/s1/reset-password"], // the Owner's reset (feature-staff-password-reset)
      ["POST", "/chairs"], ["PUT", "/chairs/c1"], ["POST", "/chairs/c1/archive"], ["PUT", "/procedures/restoration/fee"], // feature-chairs-and-fees
      ["GET", "/chairs"], ["GET", "/procedures"], ["GET", "/note-templates"], ["GET", "/message-templates"], ["PUT", "/message-templates/recall"],
    ] as const;
    for (const [method, path] of b3) expect(api(method, path), `${method} ${path}`).toBe(true);
    // B4: patients, consents, the photo and the privacy notice, public and the Owner's.
    const b4 = [
      ["GET", "/patients"], ["GET", "/patient-summaries"], ["GET", "/patient-duplicates"], ["POST", "/patients"],
      ["GET", "/patients/p1"], ["PUT", "/patients/p1"], ["PATCH", "/patients/p1"], ["GET", "/patients/p1/summary"],
      ["POST", "/patients/p1/consents"], ["POST", "/patients/p1/privacy-consent"], ["POST", "/patients/p1/privacy-choices"],
      ["PUT", "/patients/p1/photo"], ["GET", "/patients/p1/photo"], ["DELETE", "/patients/p1/photo"],
      ["GET", "/clinic/privacy-notice"], ["PUT", "/clinic/privacy-notice"], ["GET", "/legal/notices/clinic_demo"],
    ] as const;
    for (const [method, path] of b4) expect(api(method, path), `${method} ${path}`).toBe(true);
    // B5: visits and the chart. Their neighbours (growth on a visit, notes, the plan) stay on MSW until B6.
    const b5 = [
      ["GET", "/patients/p1/visits"], ["POST", "/patients/p1/visits"], ["POST", "/visits/v1/complete"],
      ["GET", "/patients/p1/chart"], ["POST", "/patients/p1/chart"], ["POST", "/patients/p1/chart/batch"],
    ] as const;
    for (const [method, path] of b5) expect(api(method, path), `${method} ${path}`).toBe(true);
    // B6: notes, growth and the treatment plan.
    const b6 = [
      ["GET", "/patients/p1/notes"], ["POST", "/patients/p1/notes"], ["PUT", "/notes/n1"], ["POST", "/notes/n1/sign"],
      ["GET", "/patients/p1/growth"], ["PUT", "/visits/v1/growth"],
      ["GET", "/patients/p1/plan"], ["POST", "/patients/p1/plan"], ["PATCH", "/plan-items/i1"],
    ] as const;
    for (const [method, path] of b6) expect(api(method, path), `${method} ${path}`).toBe(true);
    // B7: appointments, requests, the due list and Today.
    const b7 = [
      ["GET", "/appointments"], ["GET", "/patients/p1/appointments"], ["POST", "/appointments"], ["PUT", "/appointments/a1"],
      ["POST", "/appointments/a1/status"], ["GET", "/appointment-requests"], ["GET", "/patients/p1/appointment-requests"],
      ["POST", "/patients/p1/appointment-requests"], ["POST", "/appointment-requests/r1/handled"], ["GET", "/due-items"], ["GET", "/reports/today"],
    ] as const;
    for (const [method, path] of b7) expect(api(method, path), `${method} ${path}`).toBe(true);
    // B8: bills, payments, deposits, credit, voids, the day's collections and the dashboard.
    const b8 = [
      ["GET", "/patients/p1/invoices"], ["POST", "/patients/p1/invoices"], ["POST", "/invoices/i1/void"], ["GET", "/patients/p1/payments"],
      ["GET", "/payments"], ["POST", "/invoices/i1/payments"], ["POST", "/patients/p1/deposits"], ["POST", "/invoices/i1/apply-credit"],
      ["GET", "/reports/finance"],
      ["POST", "/reports/finance/exports"],
    ] as const;
    for (const [method, path] of b8) expect(api(method, path), `${method} ${path}`).toBe(true);
    // B9: the message log, the recall text and the birthday greeting.
    const b9 = [["GET", "/messages"], ["POST", "/due-items/d1/message"], ["POST", "/patients/p1/birthday-greeting"]] as const;
    for (const [method, path] of b9) expect(api(method, path), `${method} ${path}`).toBe(true);
    expect([api("PUT", "/messages"), api("GET", "/due-items/d1/message")]).toEqual([false, false]); // exact method
    // B10: photos, the documents log and the local driver's file links.
    const b10 = [
      ["GET", "/patients/p1/photos"], ["POST", "/patients/p1/photos"], ["GET", "/photos/ph1/file"], ["GET", "/documents"],
      ["GET", "/patients/p1/documents"], ["POST", "/patients/p1/documents"], ["GET", "/files/abc.def"], ["DELETE", "/photos/ph1"], // audit #5
    ] as const;
    for (const [method, path] of b10) expect(api(method, path), `${method} ${path}`).toBe(true);
    expect([api("POST", "/files/x"), api("PUT", "/photos/ph1")]).toEqual([false, false]); // exact method
    // B11: the portal's staff routes, the signed-out link routes and the demo's texts.
    const b11 = [
      ["GET", "/patients/p1/portal-access"], ["POST", "/patients/p1/guardians/g1/portal-invite"], ["POST", "/patients/p1/guardians/g1/portal-off"],
      ["POST", "/patients/p1/guardians/g1/portal-reset"], // texts off (2026-12-21): the desk's reset QR
      ["POST", "/auth/password-link"], ["POST", "/auth/password-link/accept"], ["POST", "/auth/password-reset"], ["POST", "/auth/password-code"], ["GET", "/auth/demo-texts"],
    ] as const;
    for (const [method, path] of b11) expect(api(method, path), `${method} ${path}`).toBe(true);
    expect(API_ROUTES).toHaveLength(14 + b3.length + b4.length + b5.length + b6.length + b7.length + b8.length + b9.length + b10.length + b11.length + B12_ROUTES + B13C2A_ROUTES + B13C2B_ROUTES + TIERS_ROUTES + PROMO_ROUTES + TRIAL_ROUTES + RESET_ROUTES);
    // B13c2a serves the copy; DELETE /notes/:id isn't a route (exact method).
    expect([api("POST", "/patients/p1/exports"), api("DELETE", "/notes/n1")]).toEqual([true, false]);
    expect([api("GET", "/privacy-requests"), api("POST", "/privacy-requests"), api("POST", "/privacy-requests/r1/close")]).toEqual([true, true, true]); // B13c2b
    expect(api("DELETE", "/appointments/a1")).toBe(false);
    expect(api("DELETE", "/branches/b1")).toBe(false); // B12 serves /operator/accounts now (swept below)
  });
});

/** B13c1: mocks off. Nothing MSW answers is missing from the API, so `disabled` loses no route. */
describe("no route is MSW's alone (B13c1 E2)", () => {
  const prefix = new URL(env.apiUrl, "http://x").pathname; // "/api"
  // Not routes: the access gate's catch-all (http.all) answers 401/403 before any handler.
  const routes = handlers.flatMap((h) =>
    "method" in h.info && typeof h.info.path === "string" && typeof h.info.method === "string" && h.info.method !== "ALL"
      ? [{ method: String(h.info.method), path: new URL(h.info.path, "http://x").pathname.slice(prefix.length) }]
      : [],
  );
  /** Measured 2026-10-18: 133 handlers; B13c2a adds 2. A new handler without its API route fails the sweep below. */
  it("reads every feature handler", () => expect(routes.length).toBeGreaterThanOrEqual(135));

  it("serves every route MSW answers from the API", () => {
    expect(routes.filter((r) => !API_ROUTES.some((a) => a.method === r.method && a.path === r.path)).map((r) => `${r.method} ${r.path}`)).toEqual([]);
  });

  // Since B13c2a every rule is served: nothing is left for MSW alone.
  it("serves every clinic, operator and public rule from the API", () => {
    const rules = [...ACCESS_RULES, ...OPERATOR_RULES, ...PUBLIC_RULES].map((r) => `${r.method} ${r.path}`);
    const served = new Set(API_ROUTES.map((r) => `${r.method} ${r.path}`));
    expect(rules.filter((r) => !served.has(r))).toEqual([]);
  });
});

describe("the passthrough handler", () => {
  // Nothing listens at the test API URL: a passed-through request fails, a mocked one gets the mock's answer.
  const server = setupServer(apiPassthrough(routes), http.all(`${env.apiUrl}/*`, () => HttpResponse.json("mock")));
  beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
  afterAll(() => server.close());

  it("serves B12 from the API: every operator rule, every public sign-up rule, and the Owner's bill (a sweep, so no route is forgotten)", () => {
    const api = (method: string, path: string) => API_ROUTES.some((r) => r.method === method && r.path === path);
    for (const r of [...OPERATOR_RULES, ...PUBLIC_RULES.filter((p) => p.path.startsWith("/signups"))]) expect(api(r.method, r.path), `${r.method} ${r.path}`).toBe(true);
    for (const r of [["GET", "/clinic/subscription"], ["POST", "/clinic/subscription/receipts"], ["GET", "/clinic/subscription/receipts/:id/image"]] as const) {
      expect(api(r[0], r[1]), r[1]).toBe(true);
    }
  });

  it("lets a listed route reach the network and keeps every other one mocked", async () => {
    await expect(fetch(`${env.apiUrl}/branches`)).rejects.toThrow();
    expect(await (await fetch(`${env.apiUrl}/clinic`)).json()).toBe("mock");
  });
});
