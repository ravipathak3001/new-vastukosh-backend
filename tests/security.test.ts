import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { UserModel } from "../src/modules/auth/auth.model.js";
import { EmailOutboxModel } from "../src/modules/email/outbox.model.js";
import { LoginEventModel, AdminOtpChallengeModel } from "../src/modules/security/security.model.js";
import { hashPassword } from "../src/shared/auth/password.js";
import { signAccessToken } from "../src/shared/auth/jwt.js";
import { ALL_PERMISSION_KEYS } from "../src/modules/roles/permission-catalog.js";
import { ensureSuperAdminRole } from "../src/modules/roles/role.service.js";
import { parseUserAgent, geoFromRequest } from "../src/shared/client-info.js";
import { adminSignIn, makeExecutor, resetDb, startTestDb, stopTestDb } from "./helpers.js";

/**
 * Admin two-step sign-in (password + emailed code), the sign-in log, and
 * admin-account management.
 */
const gql = makeExecutor();
const bearer = (t: string) => ({ authorization: `Bearer ${t}` });
const superAuth = bearer(
  signAccessToken({ sub: "000000000000000000000001", roles: ["admin"], permissions: ALL_PERMISSION_KEYS }),
);

const START = `mutation ($e: String!, $p: String!, $f: LoginFingerprintInput) { adminLoginStart(email: $e, password: $p, fingerprint: $f) { challengeId emailHint expiresAt } }`;
const VERIFY = `mutation ($c: String!, $code: String!, $f: LoginFingerprintInput) { adminLoginVerify(challengeId: $c, code: $code, fingerprint: $f) { accessToken refreshToken adminSession user { email } } }`;
const FP = { deviceId: "dev-1", hash: "abc123", timezone: "Asia/Kolkata", language: "en-IN", screen: "1440x900", platform: "MacIntel", cores: 8 };

beforeAll(startTestDb);
afterAll(stopTestDb);
beforeEach(resetDb);

async function makeAdmin(email: string, password = "secret123", extra: Record<string, unknown> = {}) {
  return UserModel.create({
    email,
    passwordHash: await hashPassword(password),
    name: "Test Admin",
    roles: ["admin", "customer"],
    referralCode: `SEEKER-${email}`,
    ...extra,
  });
}
const lastCode = async (email: string, kind = "admin.otp") =>
  /^(\d{6})/.exec((await EmailOutboxModel.findOne({ to: email, kind }).sort({ _id: -1 }))?.subject ?? "")?.[1];

describe("admin sign-in with an emailed code", () => {
  it("a plain password login never carries admin rights", async () => {
    await makeAdmin("a@test.com");
    const res = await gql(`mutation { login(input: { email: "a@test.com", password: "secret123" }) { accessToken adminSession } }`);
    expect(res.data.login.adminSession).toBe(false);
    const orders = await gql(`{ adminOrders(page: 1, pageSize: 1) { total } }`, undefined, bearer(res.data.login.accessToken));
    expect(orders.errors?.[0]?.extensions?.code).toBe("FORBIDDEN");
  });

  it("emails a code, and the code opens an admin session that survives refresh", async () => {
    await makeAdmin("a@test.com");
    const start = await gql(START, { e: "A@Test.com", p: "secret123", f: FP });
    expect(start.data.adminLoginStart.emailHint).toBe("a••@test.com");
    const mail = await EmailOutboxModel.findOne({ to: "a@test.com", kind: "admin.otp" });
    expect(mail?.html).toContain("IN (from the browser&#39;s time zone)");

    const code = await lastCode("a@test.com");
    const done = await gql(VERIFY, { c: start.data.adminLoginStart.challengeId, code, f: FP });
    expect(done.data.adminLoginVerify).toMatchObject({ adminSession: true, user: { email: "a@test.com" } });
    const orders = await gql(`{ adminOrders(page: 1, pageSize: 1) { total } }`, undefined, bearer(done.data.adminLoginVerify.accessToken));
    expect(orders.errors).toBeUndefined();

    // Rotation keeps the admin session.
    const refreshed = await gql(`mutation ($rt: String) { refreshToken(refreshToken: $rt) { adminSession accessToken } }`, {
      rt: done.data.adminLoginVerify.refreshToken,
    });
    expect(refreshed.data.refreshToken.adminSession).toBe(true);

    // The code works once.
    const again = await gql(VERIFY, { c: start.data.adminLoginStart.challengeId, code });
    expect(again.errors?.[0]?.message).toMatch(/expired/);
  });

  it("closes the code after five wrong tries", async () => {
    await makeAdmin("a@test.com");
    const { challengeId } = (await gql(START, { e: "a@test.com", p: "secret123" })).data.adminLoginStart;
    const code = await lastCode("a@test.com");
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 1; i <= 4; i++) {
      const r = await gql(VERIFY, { c: challengeId, code: wrong });
      expect(r.errors?.[0]?.message).toMatch(`${5 - i} tries left`);
    }
    const fifth = await gql(VERIFY, { c: challengeId, code: wrong });
    expect(fifth.errors?.[0]?.message).toMatch(/Too many wrong codes/);
    const right = await gql(VERIFY, { c: challengeId, code });
    expect(right.errors?.[0]?.message).toMatch(/expired/);
    expect(await LoginEventModel.countDocuments({ event: "otp_failed" })).toBe(4);
    expect(await LoginEventModel.countDocuments({ event: "otp_locked" })).toBe(1);
  });

  it("refuses wrong passwords, non-admins and paused admins — and pauses after 10 failures", async () => {
    await makeAdmin("a@test.com");
    await UserModel.create({ email: "c@test.com", passwordHash: await hashPassword("secret123"), name: "C", referralCode: "S-C" });
    await makeAdmin("p@test.com", "secret123", { adminDisabledAt: new Date() });

    expect((await gql(START, { e: "a@test.com", p: "nope" })).errors?.[0]?.message).toBe("Incorrect email or password");
    expect((await gql(START, { e: "c@test.com", p: "secret123" })).errors?.[0]?.message).toMatch(/does not have admin access/);
    expect((await gql(START, { e: "p@test.com", p: "secret123" })).errors?.[0]?.message).toMatch(/paused/);

    for (let i = 0; i < 9; i++) await gql(START, { e: "a@test.com", p: "nope" });
    const locked = await gql(START, { e: "a@test.com", p: "secret123" });
    expect(locked.errors?.[0]?.message).toMatch(/Too many failed attempts/);
  });

  it("only lets a new code be sent once a minute", async () => {
    await makeAdmin("a@test.com");
    const { challengeId } = (await gql(START, { e: "a@test.com", p: "secret123" })).data.adminLoginStart;
    const r = await gql(`mutation ($c: String!) { adminLoginResend(challengeId: $c) { challengeId } }`, { c: challengeId });
    expect(r.errors?.[0]?.message).toMatch(/wait a minute/);
    await AdminOtpChallengeModel.updateOne({ _id: challengeId }, { $set: { lastSentAt: new Date(Date.now() - 61_000) } });
    const ok = await gql(`mutation ($c: String!) { adminLoginResend(challengeId: $c) { challengeId } }`, { c: challengeId });
    expect(ok.errors).toBeUndefined();
    expect(await EmailOutboxModel.countDocuments({ to: "a@test.com", kind: "admin.otp" })).toBe(2);
  });

  it("logs every attempt with its fingerprint and flags new devices", async () => {
    await makeAdmin("a@test.com");
    const signIn = async (f: typeof FP) => {
      const { challengeId } = (await gql(START, { e: "a@test.com", p: "secret123", f })).data.adminLoginStart;
      return gql(VERIFY, { c: challengeId, code: await lastCode("a@test.com"), f });
    };
    await signIn(FP);
    await signIn(FP);
    await signIn({ ...FP, deviceId: "dev-2", hash: "zzz" });

    const log = await gql(`{ adminLoginEvents(events: ["success"]) { event newDevice deviceId fingerprintHash timezone country geoSource screen ip } }`, undefined, superAuth);
    expect(log.data.adminLoginEvents.map((e: { newDevice: boolean }) => e.newDevice)).toEqual([true, false, true]);
    expect(log.data.adminLoginEvents[0]).toMatchObject({ deviceId: "dev-2", timezone: "Asia/Kolkata", country: "IN", geoSource: "timezone", screen: "1440x900", ip: "127.0.0.1" });
    // First-ever device: no alert. A later new device: alert.
    expect(await EmailOutboxModel.countDocuments({ to: "a@test.com", kind: "admin.new_device" })).toBe(1);

    const viewer = bearer(signAccessToken({ sub: "000000000000000000000002", roles: ["admin"], permissions: ["users.view"] }));
    expect((await gql(`{ adminLoginEvents { id } }`, undefined, viewer)).errors?.[0]?.extensions?.code).toBe("FORBIDDEN");
  });
});

describe("admin accounts", () => {
  const CREATE = `mutation ($i: CreateAdminUserInput!) { createAdminUser(input: $i) { id email phone roles adminDisabled customRoles { name } } }`;

  it("creates an admin with roles, who can then sign in with a code", async () => {
    const role = await ensureSuperAdminRole();
    const res = await gql(
      CREATE,
      { i: { name: "Priya", email: "Priya@Test.com", phone: "+91 98765 43210", password: "strongpass1", roleIds: [String(role._id)] } },
      superAuth,
    );
    expect(res.errors).toBeUndefined();
    expect(res.data.createAdminUser).toMatchObject({
      email: "priya@test.com",
      phone: "+919876543210",
      roles: ["customer", "admin"],
      adminDisabled: false,
      customRoles: [{ name: "Super Admin" }],
    });
    expect(await EmailOutboxModel.countDocuments({ to: "priya@test.com", kind: "admin.welcome" })).toBe(1);
    expect(await adminSignIn(gql, "priya@test.com", "strongpass1")).toBeTruthy();

    const list = await gql(`{ adminAccounts { email lastAdminLoginAt } }`, undefined, superAuth);
    expect(list.data.adminAccounts[0].lastAdminLoginAt).toBeTruthy();
  });

  it("checks the password, phone, roles and duplicates", async () => {
    const role = await ensureSuperAdminRole();
    const base = { name: "X", email: "x@test.com", password: "strongpass1", roleIds: [String(role._id)] };
    const err = async (i: Record<string, unknown>) => (await gql(CREATE, { i: { ...base, ...i } }, superAuth)).errors?.[0]?.message;
    expect(await err({ password: "short1" })).toMatch(/at least 10/);
    expect(await err({ password: "onlyletterslong" })).toMatch(/letters and numbers/);
    expect(await err({ phone: "123" })).toMatch(/valid phone/);
    expect(await err({ roleIds: [] })).toMatch(/at least one role/);
    await makeAdmin("taken@test.com");
    expect(await err({ email: "taken@test.com" })).toMatch(/already exists/);
    const viewer = bearer(signAccessToken({ sub: "000000000000000000000002", roles: ["admin"], permissions: ["users.view"] }));
    expect((await gql(CREATE, { i: base }, viewer)).errors?.[0]?.extensions?.code).toBe("FORBIDDEN");
  });

  it("pauses and restores access, resets passwords, and won't lock out the last admin", async () => {
    const a = await makeAdmin("a@test.com");
    const b = await makeAdmin("b@test.com");
    const token = await adminSignIn(gql, "b@test.com", "secret123");
    const PAUSE = `mutation ($u: ID!, $d: Boolean!) { setAdminUserDisabled(userId: $u, disabled: $d) { adminDisabled } }`;

    expect((await gql(PAUSE, { u: String(b._id), d: true }, superAuth)).data.setAdminUserDisabled.adminDisabled).toBe(true);
    await expect(adminSignIn(gql, "b@test.com", "secret123")).rejects.toThrow(/paused/);
    // Their sessions ended.
    expect(token).toBeTruthy();
    const { RefreshTokenModel } = await import("../src/modules/auth/auth.model.js");
    expect(await RefreshTokenModel.countDocuments({ userId: b._id, revokedAt: null })).toBe(0);
    // a is now the only active admin.
    expect((await gql(PAUSE, { u: String(a._id), d: true }, superAuth)).errors?.[0]?.message).toMatch(/only active admin/);
    await gql(PAUSE, { u: String(b._id), d: false }, superAuth);

    const SET = `mutation ($u: ID!, $p: String!) { setAdminUserPassword(userId: $u, password: $p) { id } }`;
    expect((await gql(SET, { u: String(b._id), p: "newpassword9" }, superAuth)).errors).toBeUndefined();
    await expect(adminSignIn(gql, "b@test.com", "secret123")).rejects.toThrow(/Incorrect/);
    expect(await adminSignIn(gql, "b@test.com", "newpassword9")).toBeTruthy();
  });
});

describe("my account", () => {
  it("changes the password (needs the current one) and the email (code to the new inbox)", async () => {
    await makeAdmin("me@test.com", "oldpassword1");
    const auth = bearer(await adminSignIn(gql, "me@test.com", "oldpassword1"));

    const CHANGE = `mutation ($c: String!, $n: String!) { changeMyPassword(currentPassword: $c, newPassword: $n) { id } }`;
    expect((await gql(CHANGE, { c: "wrong", n: "newpassword2" }, auth)).errors?.[0]?.message).toMatch(/current password/);
    expect((await gql(CHANGE, { c: "oldpassword1", n: "short" }, auth)).errors?.[0]?.message).toMatch(/at least 10/);
    expect((await gql(CHANGE, { c: "oldpassword1", n: "newpassword2" }, auth)).errors).toBeUndefined();

    const profile = await gql(`mutation { updateMyAdminProfile(name: "Me Again", phone: "9876543210") { name phone } }`, undefined, auth);
    expect(profile.data.updateMyAdminProfile).toEqual({ name: "Me Again", phone: "9876543210" });

    const req = await gql(
      `mutation { requestMyEmailChange(newEmail: "new@test.com", password: "newpassword2") { challengeId emailHint } }`,
      undefined,
      auth,
    );
    expect(req.data.requestMyEmailChange.emailHint).toBe("ne••@test.com");
    const code = await lastCode("new@test.com", "admin.email_change_code");
    const ok = await gql(
      `mutation ($c: String!, $code: String!) { confirmMyEmailChange(challengeId: $c, code: $code) { email } }`,
      { c: req.data.requestMyEmailChange.challengeId, code },
      auth,
    );
    expect(ok.data.confirmMyEmailChange.email).toBe("new@test.com");
    expect(await EmailOutboxModel.countDocuments({ to: "me@test.com", kind: "admin.email_changed" })).toBe(1);
    expect(await adminSignIn(gql, "new@test.com", "newpassword2")).toBeTruthy();
  });
});

describe("client info", () => {
  it("reads browser, OS, device and location", () => {
    expect(parseUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1")).toEqual({ browser: "Safari", os: "iOS", device: "mobile", bot: false });
    expect(parseUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36 Edg/130.0")).toMatchObject({ browser: "Edge", os: "Windows", device: "desktop" });
    expect(parseUserAgent("Googlebot/2.1").bot).toBe(true);
    expect(geoFromRequest({ "x-vercel-ip-country": "IN", "x-vercel-ip-country-region": "MH", "x-vercel-ip-city": "Navi%20Mumbai" })).toEqual({ country: "IN", region: "MH", city: "Navi Mumbai", source: "edge" });
    expect(geoFromRequest({}, "Europe/London")).toMatchObject({ country: "GB", source: "timezone" });
  });
});
