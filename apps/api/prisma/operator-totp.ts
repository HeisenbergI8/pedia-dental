import "reflect-metadata";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { parseArgs } from "node:util";
import { NestFactory } from "@nestjs/core";
import {
  LOGIN_PASSWORD_MESSAGE,
  NewPassword,
  passwordIsLogin,
} from "@pedia/shared";
import { AppModule } from "../src/app.module";
import { Hasher } from "../src/auth/hashing";
import { newTotpSecret, otpauthUri } from "../src/auth/totp";
import { loadScriptEnv } from "../src/config/env";
import { PrismaService } from "../src/prisma/prisma.service";

/**
 * Security review #8: enrols a Primolar operator in two-step sign-in. Writes a new TOTP secret on their OperatorUser
 * row and prints the otpauth URI once, for an authenticator app (scan it as a QR code, or paste the secret). From then
 * on /operator/auth/login wants the app's 6-digit code. API-only: no route, no MSW handler.
 *
 * Locally: `pnpm --filter api exec node --import @swc-node/register/esm-register prisma/operator-totp.ts <email>`.
 * In production: `node dist/operator-totp.mjs <email>` in a one-off run of the release task
 * (packages/infra/runbooks/first-time-setup.md). `--replace` swaps an existing secret (a lost phone); the old app
 * stops working at once.
 *
 * `--create --name "<full name>"` makes the operator first (a production database has none: the demo seed is refused
 * there). The password is typed twice at a hidden prompt, never an argument, so it stays out of shell history and
 * process lists. It follows the same rule as every chosen password (NewPassword, not the email).
 *
 * `--new-password` sets a new password the same way (a forgotten one: operators have no reset link) and signs that
 * operator out everywhere. Their authenticator stays as it is.
 */
const USAGE =
  'Usage: operator-totp <operator email> [--replace] | operator-totp <operator email> --create --name "<full name>" | operator-totp <operator email> --new-password';
if (existsSync(".env")) process.loadEnvFile(".env"); // real env vars win over the file
const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    replace: { type: "boolean", default: false },
    create: { type: "boolean", default: false },
    name: { type: "string" },
    "new-password": { type: "boolean", default: false },
  },
});
const email = positionals[0]?.trim().toLowerCase();
const name = values.name?.trim();
const newPassword = values["new-password"];
if (
  !email ||
  positionals.length !== 1 ||
  (values.create && (!name || values.replace || newPassword)) ||
  (!values.create && values.name !== undefined) ||
  (newPassword && values.replace)
) {
  console.error(USAGE);
  process.exit(2);
}

/** Reads one line without echoing it. Needs a terminal: a piped password would sit in a file or history. */
async function askHidden(question: string): Promise<string> {
  if (!process.stdin.isTTY) {
    console.error(
      "A password needs a terminal, to type it at a hidden prompt.",
    );
    process.exit(2);
  }
  process.stdout.write(question);
  const silent = new Writable({ write: (_chunk, _encoding, done) => done() });
  const prompt = createInterface({
    input: process.stdin,
    output: silent,
    terminal: true,
  });
  const answer = await new Promise<string>((resolve) =>
    prompt.question("", resolve),
  );
  prompt.close();
  process.stdout.write("\n");
  return answer;
}

function printEnrolment(who: string, secret: string, done: string): void {
  console.log(
    `${done} Add it to an authenticator app now; this is shown once.\n`,
  );
  console.log(`  URI:    ${otpauthUri(secret, who)}`);
  console.log(`  Secret: ${secret}\n`);
  console.log(
    "Scan the URI as a QR code, or type the secret into the app. Then sign in to the console with the app's code.",
  );
}

let password: string | undefined;
if (values.create || newPassword) {
  password = await askHidden(
    `${newPassword ? "New password" : "Password"} for ${email}: `,
  );
  const rule = NewPassword.safeParse(password);
  const problem = rule.success
    ? passwordIsLogin(password, [email])
      ? LOGIN_PASSWORD_MESSAGE
      : undefined
    : rule.error.issues[0]?.message;
  if (problem) {
    console.error(problem);
    process.exit(1);
  }
  if ((await askHidden("Type it again: ")) !== password) {
    console.error("The two passwords don't match. Nothing was changed.");
    process.exit(1);
  }
}
const app = await NestFactory.createApplicationContext(
  AppModule.forRoot(loadScriptEnv(process.env, { storage: false })),
  { logger: false },
);
let code = 0;
try {
  const prisma = app.get(PrismaService);
  const operator = await prisma.operatorUser.findUnique({
    where: { email },
    select: { id: true, totpSecret: true },
  });
  if (password !== undefined && name) {
    if (operator) {
      console.error(
        `An operator already signs in with ${email}. Nothing was changed.`,
      );
      code = 1;
    } else {
      const secret = newTotpSecret();
      const passwordHash = await new Hasher().hash(password);
      await prisma.operatorUser.create({
        data: { name, email, passwordHash, totpSecret: secret },
      });
      printEnrolment(
        email,
        secret,
        `Operator ${email} created, with two-step sign-in.`,
      );
    }
  } else if (password !== undefined) {
    if (!operator) {
      console.error(`No operator signs in with ${email}. Nothing was changed.`);
      code = 1;
    } else {
      const passwordHash = await new Hasher().hash(password);
      const [, ended] = await prisma.$transaction([
        prisma.operatorUser.update({
          where: { id: operator.id },
          data: { passwordHash },
        }),
        prisma.operatorSession.deleteMany({
          where: { operatorId: operator.id },
        }),
      ]);
      console.log(
        `New password set for ${email}. Signed out of ${ended.count} session(s); sign in again with it.`,
      );
    }
  } else if (!operator) {
    console.error(
      `No operator signs in with ${email}. To make one: --create --name "<full name>".`,
    );
    code = 1;
  } else if (operator.totpSecret && !values.replace) {
    console.error(
      `${email} already has two-step sign-in. Pass --replace to set up a new authenticator (the old one stops working).`,
    );
    code = 1;
  } else {
    const secret = newTotpSecret();
    await prisma.operatorUser.update({
      where: { id: operator.id },
      data: { totpSecret: secret, totpLastStep: null },
    });
    printEnrolment(email, secret, `Two-step sign-in set up for ${email}.`);
  }
} catch (error) {
  // A Prisma error's message quotes its arguments (CONVENTIONS → Traps): print it by name only.
  console.error(
    `Failed (${error instanceof Error ? error.name : "Error"}). Nothing was changed.`,
  );
  code = 1;
} finally {
  await app.close();
}
process.exit(code);
