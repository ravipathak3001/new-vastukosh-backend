import { builder } from "../../graphql/builder.js";
import type { Context } from "../../graphql/context.js";
import { hashRefreshToken } from "../../shared/auth/jwt.js";
import { RefreshTokenModel, UserModel } from "../auth/auth.model.js";
import { AuthPayloadRef } from "../auth/auth.schema.js";
import { UserRef } from "../user/user.schema.js";
import { LoginEventModel, type LoginEventDoc } from "./security.model.js";
import {
  changeMyPassword,
  confirmMyEmailChange,
  createAdminUser,
  listLoginEvents,
  requestMyEmailChange,
  resendAdminOtp,
  resendMyEmailChangeCode,
  setAdminDisabled,
  setAdminPassword,
  signOutAdminEverywhere,
  startAdminLogin,
  updateAdminUser,
  updateMyProfile,
  verifyAdminOtp,
  type AdminChallenge,
  type RequestInfo,
} from "./security.service.js";

const requestInfo = (ctx: Context): RequestInfo => ({
  ip: ctx.req.ip ?? "",
  userAgent: String(ctx.req.headers["user-agent"] ?? ""),
  headers: ctx.req.headers as RequestInfo["headers"],
});

const FingerprintInput = builder.inputType("LoginFingerprintInput", {
  description: "Browser traits the admin panel reports with each sign-in, for the sign-in log and new-device alerts.",
  fields: (t) => ({
    deviceId: t.string({ required: false }),
    hash: t.string({ required: false }),
    timezone: t.string({ required: false }),
    language: t.string({ required: false }),
    screen: t.string({ required: false }),
    platform: t.string({ required: false }),
    cores: t.int({ required: false }),
    memoryGb: t.float({ required: false }),
    touch: t.boolean({ required: false }),
  }),
});

const AdminChallengeRef = builder.objectRef<AdminChallenge>("AdminOtpChallenge").implement({
  description: "A sign-in (or email change) waiting for the emailed 6-digit code.",
  fields: (t) => ({
    challengeId: t.exposeString("challengeId"),
    emailHint: t.exposeString("emailHint", { description: "Where the code went, partly hidden, e.g. ad••••@gmail.com." }),
    expiresAt: t.field({ type: "DateTime", resolve: (c) => c.expiresAt }),
  }),
});

const LoginEventRef = builder.objectRef<LoginEventDoc>("AdminLoginEvent").implement({
  description: "One admin sign-in attempt and the device it came from.",
  fields: (t) => ({
    id: t.field({ type: "ID", resolve: (e) => String(e._id) }),
    at: t.field({ type: "DateTime", resolve: (e) => e.createdAt as Date }),
    event: t.exposeString("event", {
      description: "password_failed · not_admin · blocked · otp_sent · otp_resent · otp_failed · otp_locked · success",
    }),
    email: t.exposeString("email"),
    userId: t.string({ nullable: true, resolve: (e) => (e.userId ? String(e.userId) : null) }),
    ip: t.exposeString("ip"),
    userAgent: t.exposeString("userAgent"),
    browser: t.exposeString("browser"),
    os: t.exposeString("os"),
    device: t.exposeString("device"),
    country: t.exposeString("country"),
    region: t.exposeString("region"),
    city: t.exposeString("city"),
    geoSource: t.exposeString("geoSource", { description: "`edge` (hosting geo headers), `timezone` (browser time zone) or empty." }),
    deviceId: t.string({ resolve: (e) => e.fingerprint?.deviceId ?? "" }),
    fingerprintHash: t.string({ resolve: (e) => e.fingerprint?.hash ?? "" }),
    timezone: t.string({ resolve: (e) => e.fingerprint?.timezone ?? "" }),
    language: t.string({ resolve: (e) => e.fingerprint?.language ?? "" }),
    screen: t.string({ resolve: (e) => e.fingerprint?.screen ?? "" }),
    platform: t.string({ resolve: (e) => e.fingerprint?.platform ?? "" }),
    newDevice: t.exposeBoolean("newDevice"),
  }),
});

// Admin-only facts about an account, for the admin users list.
builder.objectFields(UserRef, (t) => ({
  adminDisabled: t.boolean({
    authScopes: { permission: "users.view" },
    resolve: (u) => Boolean(u.adminDisabledAt),
  }),
  lastAdminLoginAt: t.field({
    type: "DateTime",
    nullable: true,
    authScopes: { permission: "users.view" },
    resolve: async (u) =>
      (await LoginEventModel.findOne({ userId: u._id, event: "success" }).sort({ createdAt: -1 }).select("createdAt"))
        ?.createdAt ?? null,
  }),
}));

const CreateAdminUserInput = builder.inputType("CreateAdminUserInput", {
  fields: (t) => ({
    name: t.string({ required: true }),
    email: t.string({ required: true }),
    phone: t.string({ required: false }),
    password: t.string({ required: true }),
    roleIds: t.idList({ required: true }),
  }),
});

export function registerSecurityModule() {
  builder.queryFields((t) => ({
    adminLoginEvents: t.field({
      type: [LoginEventRef],
      authScopes: { permission: "security.view" },
      description: "The admin sign-in log, newest first. Page with `before` (the last row's `at`).",
      args: {
        userId: t.arg.id({ required: false }),
        email: t.arg.string({ required: false }),
        events: t.arg.stringList({ required: false }),
        limit: t.arg.int({ required: false }),
        before: t.arg({ type: "DateTime", required: false }),
      },
      resolve: (_p, a) =>
        listLoginEvents({
          userId: a.userId ? String(a.userId) : null,
          email: a.email,
          events: a.events,
          limit: a.limit,
          before: a.before ? new Date(a.before as unknown as string) : null,
        }),
    }),

    /** The signed-in admin's own recent sign-ins (My account). */
    myAdminLoginEvents: t.field({
      type: [LoginEventRef],
      authScopes: { admin: true },
      args: { limit: t.arg.int({ required: false }) },
      resolve: (_p, { limit }, ctx) => listLoginEvents({ userId: ctx.user!.id, limit: limit ?? 20 }),
    }),

    /** Admin-panel accounts, for the Roles page. */
    adminAccounts: t.field({
      type: [UserRef],
      authScopes: { permission: "roles.manage" },
      resolve: () => UserModel.find({ roles: "admin" }).sort({ name: 1 }),
    }),
  }));

  builder.mutationFields((t) => ({
    // ── Sign-in (public) ──
    adminLoginStart: t.field({
      type: AdminChallengeRef,
      description: "Admin panel step 1: email + password. Emails a 6-digit code; finish with `adminLoginVerify`.",
      args: {
        email: t.arg.string({ required: true }),
        password: t.arg.string({ required: true }),
        fingerprint: t.arg({ type: FingerprintInput, required: false }),
      },
      resolve: (_p, a, ctx) => startAdminLogin({ email: a.email, password: a.password, fingerprint: a.fingerprint }, requestInfo(ctx)),
    }),
    adminLoginVerify: t.field({
      type: AuthPayloadRef,
      description:
        "Admin panel step 2: the emailed code. Returns tokens whose session carries admin rights. No refresh cookie is set — keep `refreshToken` yourself.",
      args: {
        challengeId: t.arg.string({ required: true }),
        code: t.arg.string({ required: true }),
        fingerprint: t.arg({ type: FingerprintInput, required: false }),
      },
      resolve: (_p, a, ctx) => verifyAdminOtp({ challengeId: a.challengeId, code: a.code, fingerprint: a.fingerprint }, requestInfo(ctx)),
    }),
    adminLoginResend: t.field({
      type: AdminChallengeRef,
      args: { challengeId: t.arg.string({ required: true }) },
      resolve: (_p, { challengeId }, ctx) => resendAdminOtp(challengeId, requestInfo(ctx)),
    }),

    // ── Admin accounts (Roles page) ──
    createAdminUser: t.field({
      type: UserRef,
      authScopes: { permission: "roles.manage" },
      args: { input: t.arg({ type: CreateAdminUserInput, required: true }) },
      resolve: (_p, { input }, ctx) =>
        createAdminUser(ctx.user!.id, { ...input, roleIds: input.roleIds.map(String) }),
    }),
    updateAdminUser: t.field({
      type: UserRef,
      authScopes: { permission: "roles.manage" },
      args: {
        userId: t.arg.id({ required: true }),
        name: t.arg.string({ required: false }),
        phone: t.arg.string({ required: false }),
      },
      resolve: (_p, a) => updateAdminUser(String(a.userId), { name: a.name, phone: a.phone }),
    }),
    setAdminUserPassword: t.field({
      type: UserRef,
      authScopes: { permission: "roles.manage" },
      description: "Sets a new password for another admin and signs them out everywhere.",
      args: { userId: t.arg.id({ required: true }), password: t.arg.string({ required: true }) },
      resolve: (_p, a, ctx) => setAdminPassword(ctx.user!.id, String(a.userId), a.password),
    }),
    setAdminUserDisabled: t.field({
      type: UserRef,
      authScopes: { permission: "roles.manage" },
      description: "Pause (and sign out) or restore an admin's access. Nothing is deleted.",
      args: { userId: t.arg.id({ required: true }), disabled: t.arg.boolean({ required: true }) },
      resolve: (_p, a, ctx) => setAdminDisabled(ctx.user!.id, String(a.userId), a.disabled),
    }),
    signOutAdminUser: t.boolean({
      authScopes: { permission: "roles.manage" },
      args: { userId: t.arg.id({ required: true }) },
      resolve: (_p, a) => signOutAdminEverywhere(String(a.userId)),
    }),

    // ── My account ──
    updateMyAdminProfile: t.field({
      type: UserRef,
      authScopes: { admin: true },
      args: { name: t.arg.string({ required: false }), phone: t.arg.string({ required: false }) },
      resolve: (_p, a, ctx) => updateMyProfile(ctx.user!.id, { name: a.name, phone: a.phone }),
    }),
    changeMyPassword: t.field({
      type: UserRef,
      authScopes: { loggedIn: true },
      description: "Needs the current password. Pass this session's `refreshToken` to stay signed in here; every other session is signed out.",
      args: {
        currentPassword: t.arg.string({ required: true }),
        newPassword: t.arg.string({ required: true }),
        refreshToken: t.arg.string({ required: false }),
      },
      resolve: async (_p, a, ctx) => {
        const current = a.refreshToken
          ? await RefreshTokenModel.findOne({ tokenHash: hashRefreshToken(a.refreshToken), userId: ctx.user!.id })
          : null;
        return changeMyPassword(ctx.user!.id, a.currentPassword, a.newPassword, current?.familyId);
      },
    }),
    requestMyEmailChange: t.field({
      type: AdminChallengeRef,
      authScopes: { admin: true },
      description: "Emails a code to the new address; finish with `confirmMyEmailChange`.",
      args: { newEmail: t.arg.string({ required: true }), password: t.arg.string({ required: true }) },
      resolve: (_p, a, ctx) => requestMyEmailChange(ctx.user!.id, { newEmail: a.newEmail, password: a.password }, requestInfo(ctx)),
    }),
    confirmMyEmailChange: t.field({
      type: UserRef,
      authScopes: { admin: true },
      args: { challengeId: t.arg.string({ required: true }), code: t.arg.string({ required: true }) },
      resolve: (_p, a, ctx) => confirmMyEmailChange(ctx.user!.id, a.challengeId, a.code),
    }),
    resendMyEmailChangeCode: t.field({
      type: AdminChallengeRef,
      authScopes: { admin: true },
      args: { challengeId: t.arg.string({ required: true }) },
      resolve: (_p, a, ctx) => resendMyEmailChangeCode(ctx.user!.id, a.challengeId, requestInfo(ctx)),
    }),
  }));
}
