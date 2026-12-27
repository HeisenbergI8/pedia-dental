import { describe, expect, it, vi } from "vitest";
import { SemaphoreSmsProvider } from "./semaphore-sms.provider";
import { SmsInDoubt, SmsRejected, SmsUnavailable, outgoingText } from "./sms-provider";

const env = { SEMAPHORE_API_KEY: "key_1", SMS_SENDER_NAME: "CLINICNAME", SEMAPHORE_URL: "https://sms.test/api/v4/messages" };
const text = { messageId: "m1", number: "639171234567", body: "Hi Rosa, Bea's visit is tomorrow." };
const answer = (status: number, body: unknown = []) => vi.fn<typeof fetch>(async () => new Response(JSON.stringify(body), { status }));
const refusal = (cause: string) => vi.fn<typeof fetch>(async () => Promise.reject(Object.assign(new TypeError("fetch failed"), { cause: new Error(cause) })));

describe("outgoingText", () => {
  it("starts every text with the sender name, once, and adds nothing when there is none", () => {
    expect(outgoingText("Hi Rosa", "PRIMOLAR")).toBe("PRIMOLAR: Hi Rosa");
    expect(outgoingText("PRIMOLAR: Hi Rosa", "PRIMOLAR")).toBe("PRIMOLAR: Hi Rosa");
    expect(outgoingText("Hi Rosa", undefined)).toBe("Hi Rosa");
  });

  it("sends no character Semaphore encodes, whoever wrote the words, and leaves a link whole", () => {
    expect(outgoingText("If this wasn't you, don’t worry. We won't mind.", undefined)).toBe("If this was not you, do not worry. We will not mind.");
    expect(outgoingText("If you can't come, he'll wait. We’re open and we've space.", undefined)).toBe("If you cannot come, he will wait. We are open and we have space.");
    expect(outgoingText("We'd love to see Bea. I'm sure she'd smile. It's time, let's book.", undefined)).toBe("We would love to see Bea. I am sure she would smile. It is time, let us book.");
    expect(outgoingText("It's been 6 months. WON'T hurt, CAN'T hurt, DON'T worry.", undefined)).toBe("It has been 6 months. WILL NOT hurt, CANNOT hurt, DO NOT worry.");
    expect(outgoingText("Dr. Van't Hoff of A&B Dental: please 're-book' if fever >38C or age < 2.", undefined)).toBe("Dr. Vant Hoff of A and B Dental: please re-book if fever over 38C or age under 2.");
    expect(outgoingText("Don`t, don´t, donʼt, don′t, don＇t", undefined)).toBe("Do not, do not, do not, do not, do not");
    expect(outgoingText("Hi Niña Peña", undefined)).toBe("Hi Niña Peña");
    expect(outgoingText("Ana O'Neil's visit at \"Smile & Shine\" <today>", undefined)).toBe("Ana ONeils visit at Smile and Shine today");
    expect(outgoingText("Set it: https://app.primolar.ph/set-password#t=aB-_9", undefined)).toBe("Set it: https://app.primolar.ph/set-password#t=aB-_9");
  });
});

describe("SemaphoreSmsProvider", () => {
  it("posts the form and keeps Semaphore's message id", async () => {
    const http = answer(200, [{ message_id: 123 }]);
    expect(await new SemaphoreSmsProvider(env, http).send(text)).toEqual({ providerRef: "semaphore:123", segments: 1 });
    const [url, init] = http.mock.calls[0]!;
    expect(url).toBe(env.SEMAPHORE_URL);
    expect(init?.method).toBe("POST");
    expect(Object.fromEntries(init!.body as URLSearchParams)).toEqual({ apikey: "key_1", number: text.number, message: text.body, sendername: "CLINICNAME" });
  });

  it("sends no sender name until one is chosen (decision 18)", async () => {
    const http = answer(200, [{ message_id: 1 }]);
    await new SemaphoreSmsProvider({ ...env, SMS_SENDER_NAME: undefined }, http).send(text);
    expect((http.mock.calls[0]![1]!.body as URLSearchParams).has("sendername")).toBe(false);
  });

  it.each([
    ["a 2xx with no message id", answer(200, []), SmsInDoubt],
    ["503", answer(503), SmsUnavailable],
    ["429", answer(429), SmsUnavailable],
    ["401", answer(401), SmsUnavailable],
    ["400", answer(400), SmsRejected],
    ["422", answer(422), SmsRejected],
    ["500", answer(500), SmsInDoubt],
    ["a refused connection", refusal("connect ECONNREFUSED"), SmsUnavailable],
    ["a timeout", vi.fn<typeof fetch>(async () => Promise.reject(new DOMException("timed out", "TimeoutError"))), SmsInDoubt],
  ])("reads %s as the right kind of failure, with nothing of the text in it", async (_, http, kind) => {
    const error = await new SemaphoreSmsProvider(env, http).send(text).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(kind);
    for (const secret of [text.number, "Rosa", "key_1"]) expect(String(error)).not.toContain(secret);
  });
});
