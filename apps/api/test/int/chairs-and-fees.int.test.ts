import { DEMO_CLINIC_ID } from "@pedia/seed";
import { Appointment, Branch, Chair, ClinicalNote, DEFAULT_OPENING_HOURS, Invoice, Payment, PlanItem, Procedure, invoiceTotal, pesos } from "@pedia/shared";
import type request from "supertest";
import supertest from "supertest";
import { z } from "zod";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN, FRONT_DESK, NGITI_OWNER, clinicalApp, type Login } from "./clinical-support";
import { inClinic } from "./support/database";

/** The Owner's chairs and procedure fees (feature-chairs-and-fees), on MySQL. The mock's owner-settings.test.ts has the same titles. */
let t: Awaited<ReturnType<typeof clinicalApp>>;
let owner = "";
let admin = "";
const OWNER: Login = [DEMO_CLINIC_ID, "staff_villanueva"];
const DENTIST: Login = [DEMO_CLINIC_ID, "staff_reyes"];
beforeAll(async () => {
  t = await clinicalApp();
  [owner, admin] = [await t.as(OWNER), await t.as(ADMIN)];
}, 60_000);
afterAll(() => t.app.close());

// Weekdays far from the seeded fortnight; hh:mm are Manila times (the process is pinned, E3).
const at = (day: string, hhmm: string) => new Date(`${day}T${hhmm}:00+08:00`).toISOString();
const slot = (patientId: string, chairId: string, startsAt: string, dentistId = "staff_reyes") => ({ patientId, chairId, startsAt, dentistId, durationMin: 30, reason: "Check-up" });
const book = (body: object) => t.call("post", "/appointments", admin, body);
const booked = (body: object) => t.ok(book(body), Appointment, 201);
const cancel = (id: string) => t.ok(t.call("post", `/appointments/${id}/status`, admin, { status: "cancelled", cancelReason: "Test" }), Appointment);
const add = (name: string, branchId = "branch_imus", cookie = owner) => t.call("post", "/chairs", cookie, { branchId, name });
const added = (name: string, branchId?: string) => t.ok(add(name, branchId), Chair, 201);
const rename = (id: string, name: string, cookie = owner) => t.call("put", `/chairs/${id}`, cookie, { name });
const archive = (id: string, cookie = owner) => t.call("post", `/chairs/${id}/archive`, cookie);
const setFee = (code: string, fee: unknown, cookie = owner) => t.call("put", `/procedures/${code}/fee`, cookie, { fee });
const chairs = (cookie = owner) => t.ok(t.call("get", "/chairs", cookie), z.array(Chair));
const feeOf = async (code: string, cookie = owner) => (await t.ok(t.call("get", "/procedures", cookie), z.array(Procedure))).find((p) => p.code === code)!.fee;
const words = async (res: PromiseLike<request.Response>) => { const r = await res; return [r.status, r.text]; };
const issues = async (res: PromiseLike<request.Response>) => { const r = await res; return [r.status, (r.body as { message: string }[]).map((i) => i.message)]; };
/** The clinic's chair and fee entries, oldest first. */
const trail = async () => (await inClinic(DEMO_CLINIC_ID, () => t.prisma.auditEvent.findMany({
  where: { OR: [{ record: { startsWith: "Chair (" } }, { record: { startsWith: "Fee (" } }] }, orderBy: [{ at: "asc" }, { id: "asc" }], select: { action: true, record: true, actorId: true },
}))).map((e) => `${e.actorId} ${e.action} ${e.record}`);
/** What `fn` adds to the trail. */
const audited = async (fn: () => Promise<unknown>) => {
  const before = await trail();
  await fn();
  const after = [...(await trail())];
  for (const e of before) after.splice(after.indexOf(e), 1);
  return after;
};
let branchName = "";
/** A new branch with its one "Chair 1". */
let silang!: Branch;
let first!: Chair;
beforeAll(async () => {
  branchName = (await t.ok(t.call("get", "/branches", owner), z.array(Branch))).find((b) => b.id === "branch_imus")!.name;
  silang = await t.ok(t.call("post", "/branches", owner, { name: "Silang", address: "1 Silang Road, Cavite", phone: "(046) 400 0000", openingHours: DEFAULT_OPENING_HOURS }), Branch, 201);
  first = (await chairs()).find((c) => c.branchId === silang.id)!;
});

describe("the Owner's chairs", () => {
  it("adds a chair at a branch, last in its list, and it can be booked at once", async () => {
    let chair!: Chair;
    expect(await audited(async () => { chair = await added(" Chair 9 "); })).toEqual([`staff_villanueva create Chair (Chair 9, ${branchName})`]);
    expect(chair).toMatchObject({ clinicId: DEMO_CLINIC_ID, branchId: "branch_imus", name: "Chair 9", archived: false });
    expect((await chairs()).filter((c) => c.branchId === "branch_imus").at(-1)).toEqual(chair);
    await booked(slot(await t.register(), chair.id, at("2030-05-06", "09:00")));
  });

  it("renames a chair, keeping its bookings", async () => {
    const chair = await added("Rename me");
    const id = await t.register();
    const appointment = await booked(slot(id, chair.id, at("2030-05-06", "10:00")));
    expect(await audited(async () => {
      expect(await t.ok(rename(chair.id, "Surgery room"), Chair)).toEqual({ ...chair, name: "Surgery room" });
      await t.ok(rename(chair.id, "Surgery room"), Chair); // the same name again writes nothing
    })).toEqual([`staff_villanueva update Chair (renamed: Rename me to Surgery room, ${branchName})`]);
    expect((await t.ok(t.call("get", `/patients/${id}/appointments`, admin), z.array(Appointment)))[0]).toMatchObject({ id: appointment.id, chairId: chair.id });
  });

  it("archives a chair with only past bookings, and still lists it, marked archived", async () => {
    const chair = await added("Old chair");
    const id = await t.register();
    const appointment = await booked(slot(id, chair.id, at("2030-05-06", "11:00")));
    await inClinic(DEMO_CLINIC_ID, () => t.prisma.appointment.update({ where: { id: appointment.id }, data: { startsAt: new Date(at("2020-05-06", "11:00")) } }));
    expect(await audited(async () => {
      expect(await t.ok(archive(chair.id), Chair)).toEqual({ ...chair, archived: true });
      await t.ok(archive(chair.id), Chair); // again: as is, nothing written
    })).toEqual([`staff_villanueva update Chair (archived: Old chair, ${branchName})`]);
    expect((await chairs()).find((c) => c.id === chair.id)).toEqual({ ...chair, archived: true });
    expect((await t.ok(t.call("get", `/patients/${id}/appointments`, admin), z.array(Appointment)))[0]?.chairId).toBe(chair.id);
  });

  it("won't archive a branch's last open chair", async () => {
    expect(await audited(async () => {
      expect(await words(archive(first.id))).toEqual([409, "Chair 1 is the only open chair at Silang. Add another chair before archiving it."]);
    })).toEqual([]);
    expect((await chairs()).find((c) => c.id === first.id)?.archived).toBe(false);
  });

  it("won't archive a chair with upcoming bookings, and will once they're cancelled", async () => {
    const chair = await added("Busy chair");
    const first = await booked(slot(await t.register(), chair.id, at("2030-05-07", "09:00")));
    const second = await booked(slot(await t.register(), chair.id, at("2030-05-07", "10:00")));
    expect(await audited(async () => {
      expect(await words(archive(chair.id))).toEqual([409, "Busy chair has 2 upcoming appointments. Move or cancel them first."]);
      await cancel(first.id);
      expect(await words(archive(chair.id))).toEqual([409, "Busy chair has 1 upcoming appointment. Move or cancel it first."]);
    })).toEqual([]);
    await cancel(second.id);
    expect((await t.ok(archive(chair.id), Chair)).archived).toBe(true);
  });

  it("refuses a blank, too long or already used chair name, and lets an archived one's be used again", async () => {
    const chair = await added("Twin");
    const other = await added("Other");
    expect(await audited(async () => {
      expect(await issues(add("  "))).toEqual([400, ["Enter a chair name"]]);
      expect(await issues(rename(other.id, "a".repeat(41)))).toEqual([400, ["Keep the chair name to 40 characters or fewer"]]);
      const taken = [409, `${branchName} already has a chair called Twin. Choose another name.`];
      expect(await words(add("tw in"))).toEqual(taken);
      expect(await words(rename(other.id, "TWIN"))).toEqual(taken);
    })).toEqual([]);
    expect((await t.ok(rename(chair.id, "TWIN"), Chair)).name).toBe("TWIN"); // its own name in another case
    await t.ok(archive(chair.id), Chair);
    expect((await added("Twin")).id).not.toBe(chair.id);
  });

  it("won't rename an archived chair, or change chairs at an archived branch", async () => {
    const chair = await added("Closing");
    await t.ok(archive(chair.id), Chair);
    await t.ok(t.call("post", `/branches/${silang.id}/archive`, owner), Branch);
    expect(await audited(async () => {
      expect(await words(rename(chair.id, "Reopened"))).toEqual([409, "Closing is archived, so it can't be renamed."]);
      for (const send of [() => add("Chair 2", silang.id), () => rename(first.id, "New"), () => archive(first.id)]) expect(await words(send())).toEqual([409, "Silang is archived. Reopen it first."]);
    })).toEqual([]);
    await t.ok(t.call("post", `/branches/${silang.id}/reopen`, owner), Branch);
  });

  it("won't book or move into an archived chair", async () => {
    const chair = await added("Gone");
    await t.ok(archive(chair.id), Chair);
    const id = await t.register();
    const refusal = [400, "Gone is archived. Choose another chair."];
    expect(await words(book(slot(id, chair.id, at("2030-05-08", "09:00"))))).toEqual(refusal);
    const appointment = await booked(slot(id, "chair_1", at("2030-05-08", "09:00")));
    const { patientId: _, ...move } = slot(id, chair.id, at("2030-05-08", "10:00"));
    expect(await words(t.call("put", `/appointments/${appointment.id}`, admin, move))).toEqual(refusal);
    expect((await t.ok(t.call("get", `/patients/${id}/appointments`, admin), z.array(Appointment))).map((a) => a.chairId)).toEqual(["chair_1"]);
  });

  it("books two dentists at the same time in different chairs", async () => {
    const chair = await added("Second dentist");
    const when = at("2030-05-09", "09:00");
    await booked(slot(await t.register(), "chair_1", when, "staff_reyes"));
    await booked(slot(await t.register(), chair.id, when, "staff_santos"));
  });

  it("still refuses the same chair or the same dentist at one time", async () => {
    const chair = await added("Clash");
    const when = at("2030-05-10", "09:00");
    await booked(slot(await t.register(), chair.id, when, "staff_reyes"));
    const id = await t.register();
    expect(await words(book(slot(id, chair.id, when, "staff_santos")))).toEqual([409, "Clash is already booked at 9:00 AM"]);
    expect(await words(book(slot(id, "chair_2", when, "staff_reyes")))).toEqual([409, "Dr. Ana Reyes is already booked at 9:00 AM"]);
  });
});

describe("the Owner's fees", () => {
  const bill = async (planItemIds: string[], id: string) => {
    const res = supertest(t.app.getHttpServer()).post(`/api/patients/${id}/invoices`).set("Cookie", admin).set("Idempotency-Key", crypto.randomUUID()).send({ planItemIds });
    return t.ok(res as unknown as Promise<request.Response>, Invoice, 201);
  };

  it("changes a fee, and the catalog serves it", async () => {
    const before = await feeOf("sealant");
    expect(await audited(async () => {
      expect((await t.ok(setFee("sealant", 123_450), Procedure)).fee).toBe(123_450);
      await t.ok(setFee("sealant", 123_450), Procedure); // the same fee again writes nothing
    })).toEqual([expect.stringMatching(/^staff_villanueva update Fee \(.+: ₱[\d,.]+ to ₱1,234\.50\)$/)]);
    expect(await feeOf("sealant", await t.as(FRONT_DESK))).toBe(123_450);
    await t.ok(setFee("sealant", before), Procedure);
  });

  it("leaves existing plan items, bills and receipts at their old amounts", async () => {
    const id = await t.register();
    const old = await feeOf("fluoride");
    const plan = (fee: number) => t.ok(t.call("post", `/patients/${id}/plan`, admin, { procedureCode: "fluoride", fee }), PlanItem, 201);
    const billed = await plan(old);
    const visit = await t.start(id, admin);
    const note = await t.ok(t.call("post", `/patients/${id}/notes`, admin, { visitId: visit.id, templateId: "tpl_fluoride", values: { agent: "5% NaF varnish", teeth: [] }, behavior: [] }), ClinicalNote, 201);
    await t.ok(t.call("post", `/notes/${note.id}/sign`, admin), ClinicalNote);
    const invoice = await bill([billed.id], id);
    const pay = supertest(t.app.getHttpServer()).post(`/api/invoices/${invoice.id}/payments`).set("Cookie", admin).set("Idempotency-Key", crypto.randomUUID()).send({ amount: pesos(100), method: "cash", receivedBy: "staff_cruz" });
    await t.ok(pay as unknown as Promise<request.Response>, Payment, 201);
    const open = await plan(old);
    const read = async () => ({
      plan: await t.ok(t.call("get", `/patients/${id}/plan`, admin), z.array(PlanItem)),
      bills: await t.ok(t.call("get", `/patients/${id}/invoices`, admin), z.array(Invoice)),
      receipts: await t.ok(t.call("get", `/patients/${id}/payments`, admin), z.array(Payment)),
    });
    const before = await read();
    await t.ok(setFee("fluoride", old + 50_000), Procedure);
    expect(await read()).toEqual(before);
    expect([before.plan.find((i) => i.id === open.id)?.fee, invoiceTotal(before.bills[0]!), before.receipts[0]?.amount]).toEqual([old, old, pesos(100)]);
    expect((await plan(await feeOf("fluoride"))).fee).toBe(old + 50_000);
    await t.ok(setFee("fluoride", old), Procedure);
  });

  it("takes a fee from ₱0 to ₱10,000,000 and nothing outside", async () => {
    const before = await feeOf("restoration");
    for (const fee of [0, 1_000_000_000]) expect((await t.ok(setFee("restoration", fee), Procedure)).fee).toBe(fee);
    await t.ok(setFee("restoration", before), Procedure);
    expect(await audited(async () => {
      expect(await issues(setFee("restoration", -1))).toEqual([400, ["The fee can't be below ₱0"]]);
      expect(await issues(setFee("restoration", 1_000_000_001))).toEqual([400, ["Amounts can be at most ₱10,000,000"]]);
      for (const bad of [10.5, "500", null, undefined]) expect((await setFee("restoration", bad)).status).toBe(400);
    })).toEqual([]);
    expect(await feeOf("restoration")).toBe(before);
  });
});

describe("who may change chairs and fees", () => {
  const all = (cookie: string) => [() => add("X", "branch_imus", cookie), () => rename("chair_1", "X", cookie), () => archive("chair_1", cookie), () => setFee("restoration", 1, cookie)];

  it("is the Owner's alone: admin, dentist, front desk and parent get 403 on all four", async () => {
    const parentId = t.platform.tenants[DEMO_CLINIC_ID]!.patients.find((p) => p.id === "patient_sibling")!.guardians[0]!.id;
    const logins: Login[] = [ADMIN, DENTIST, FRONT_DESK, [DEMO_CLINIC_ID, `guardian.${parentId}`]];
    expect(await audited(async () => {
      for (const login of logins) for (const send of all(await t.as(login))) expect((await send()).status).toBe(403);
    })).toEqual([]);
  });

  it("never reaches another clinic's chair, branch or fees", async () => {
    const ngiti = await t.as(NGITI_OWNER);
    const [chairsBefore, fee, theirs] = [await chairs(), await feeOf("restoration"), await feeOf("restoration", ngiti)];
    expect(await words(add("X", "branch_imus", ngiti))).toEqual([404, "Branch not found"]);
    expect(await words(rename("chair_1", "X", ngiti))).toEqual([404, "Chair not found"]);
    expect(await words(archive("chair_1", ngiti))).toEqual([404, "Chair not found"]);
    expect(await words(setFee("no_such_code", 1))).toEqual([404, "Procedure not found"]);
    await t.ok(setFee("restoration", theirs + 100, ngiti), Procedure); // the same code in their own catalog
    expect([await chairs(), await feeOf("restoration")]).toEqual([chairsBefore, fee]);
    expect(await feeOf("restoration", ngiti)).toBe(theirs + 100);
  });
});

describe("under parallel requests (E1)", () => {
  const winners: string[] = [];
  it.each([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])("lets only one of a booking and an archive win (round %i)", async (round) => {
    const chair = await added(`Race ${round}`);
    const id = await t.register();
    const body = slot(id, chair.id, at("2030-06-03", `${String(8 + round).padStart(2, "0")}:00`));
    // Each side goes first in half the rounds, by 0 to 40 ms, so the lock is reached in both orders.
    const send = async (go: () => PromiseLike<request.Response>, first: boolean) => {
      if (!first) await new Promise((r) => setTimeout(r, Math.floor(round / 2) * 10));
      return go();
    };
    const archiveFirst = round % 2 === 1;
    const [archived, bookedRes] = await Promise.all([send(() => archive(chair.id), archiveFirst), send(() => book(body), !archiveFirst)]);
    winners.push(bookedRes.status === 201 ? "booking" : "archive");
    if (bookedRes.status === 201) expect([archived.status, archived.text]).toEqual([409, `Race ${round} has 1 upcoming appointment. Move or cancel it first.`]);
    else expect([archived.status, bookedRes.status, bookedRes.text]).toEqual([200, 400, `Race ${round} is archived. Choose another chair.`]);
    const live = await inClinic(DEMO_CLINIC_ID, () => t.prisma.appointment.count({ where: { chairId: chair.id, status: "booked" } }));
    expect(live).toBe(bookedRes.status === 201 ? 1 : 0);
  });

  it("was won by each side at least once", () => {
    expect([...new Set(winners)].sort()).toEqual(["archive", "booking"]);
  });

  it("never archives both of a branch's last two chairs", async () => {
    const second = await added("Chair 2", silang.id);
    const results = await Promise.all([archive(first.id), archive(second.id)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await chairs()).filter((c) => c.branchId === silang.id && !c.archived)).toHaveLength(1);
  });
});
