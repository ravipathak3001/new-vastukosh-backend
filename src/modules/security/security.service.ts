import crypto from "node:crypto";
import { customAlphabet } from "nanoid";
import { Types } from "mongoose";
import { badInput, conflict, forbidden, notFound, unauthenticated } from "../../shared/errors.js";
import { hashPassword, verifyPassword } from "../../shared/auth/password.js";
import { geoFromRequest, parseUserAgent } from "../../shared/client-info.js";
import { logger } from "../../config/logger.js";
import { RefreshTokenModel, UserModel, type UserDoc } from "../auth/auth.model.js";
import { issueTokens, type IssuedTokens } from "../auth/auth.service.js";
import { RoleModel } from "../roles/role.model.js";
import { queueEmail } from "../email/outbox.service.js";
import {
  adminEmailChangeTemplate,
  adminEmailChangedTemplate,
  adminNewDeviceTemplate,
  adminOtpTemplate,
  adminPasswordSetTemplate,
  adminWelcomeTemplate,
  type SignInWhere,
} from "../email/templates/security.js";
import {
  AdminOtpChallengeModel,
  LoginEventModel,
  type AdminOtpChallengeDoc,
  type LoginEventKind,
} from "./security.model.js";

/**
 * Admin-panel sign-in with an emailed one-time code, the sign-in log
 * ("digital fingerprints"), and admin-account management.
 *
 * Flow: `startAdminLogin` (email + password) → code emailed →
 * `verifyAdminOtp` (code) → tokens whose session is marked `adminMfa`, the only
 * kind that carries admin rights (see `issueTokens`).
 */

export const OTP_TTL_MIN = 10;
const OTP_MAX_ATTEMPTS = 5;
const OTP_MAX_SENDS = 5;
const RESEND_GAP_MS = 60_000;
/** Wrong passwords per email in the window before admin sign-in is paused. */
const PASSWORD_FAIL_LIMIT = 10;
const PASSWORD_FAIL_WINDOW_MS = 15 * 60_000;
export const ADMIN_MIN_PASSWORD = 10;

const sixDigits = customAlphabet("0123456789", 6);
const hashCode = (challengeId: string, code: string) =>
  crypto.createHash("sha256").update(`${challengeId}:${code}`).digest("hex");

export type Fingerprint = {
  deviceId?: string | null;
  hash?: string | null;
  timezone?: string | null;
  language?: string | null;
  screen?: string | null;
  platform?: string | null;
  cores?: number | null;
  memoryGb?: number | null;
  touch?: boolean | null;
};

/** What the request itself tells us (filled in by the GraphQL layer). */
export type RequestInfo = {
  ip: string;
  userAgent: string;
  headers: Record<string, string | string[] | undefined>;
};

const clip = (v: unknown, n = 200) => (typeof v === "string" ? v.slice(0, n) : "");
function cleanFingerprint(f: Fingerprint | null | undefined) {
  return {
    deviceId: clip(f?.deviceId, 80),
    hash: clip(f?.hash, 128),
    timezone: clip(f?.timezone, 64),
    language: clip(f?.language, 40),
    screen: clip(f?.screen, 40),
    platform: clip(f?.platform, 60),
    cores: Number.isFinite(f?.cores) ? Math.min(256, Math.max(0, Math.round(f!.cores!))) : 0,
    memoryGb: Number.isFinite(f?.memoryGb) ? Math.min(1024, Math.max(0, f!.memoryGb!)) : 0,
    touch: Boolean(f?.touch),
  };
}

/** Everything recorded about one attempt: request facts + the browser's fingerprint. */
function snapshot(req: RequestInfo, fp: Fingerprint | null | undefined) {
  const fingerprint = cleanFingerprint(fp);
  const agent = parseUserAgent(req.userAgent);
  const geo = geoFromRequest(req.headers, fingerprint.timezone);
  return {
    ip: clip(req.ip, 64),
    userAgent: clip(req.userAgent, 400),
    browser: agent.browser,
    os: agent.os,
    device: agent.device,
    country: geo.country,
    region: geo.region,
    city: geo.city,
    geoSource: geo.source,
    fingerprint,
  };
}

async function logEvent(
  event: LoginEventKind,
  email: string,
  userId: unknown,
  snap: ReturnType<typeof snapshot>,
  extra: { newDevice?: boolean } = {},
) {
  try {
    await LoginEventModel.create({ event, email, userId: userId ?? null, ...snap, ...extra });
  } catch (err) {
    logger.error({ err, event }, "Couldn't record admin sign-in event");
  }
}

function where(snap: ReturnType<typeof snapshot>): SignInWhere {
  const location = [snap.city, snap.region, snap.country].filter(Boolean).join(", ");
  return {
    when: new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }) + " IST",
    device: `${snap.browser} on ${snap.os} (${snap.device})`,
    location: location ? `${location}${snap.geoSource === "timezone" ? " (from the browser's time zone)" : ""}` : "",
    ip: snap.ip,
  };
}

function maskEmail(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  const shown = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
  return `${shown}${"•".repeat(Math.max(2, Math.min(6, local.length - shown.length)))}@${domain}`;
}

async function sendCode(
  challenge: AdminOtpChallengeDoc,
  user: UserDoc,
  code: string,
  snap: ReturnType<typeof snapshot>,
) {
  const tpl =
    challenge.purpose === "email_change"
      ? adminEmailChangeTemplate(user.name, code, OTP_TTL_MIN)
      : adminOtpTemplate(user.name, code, OTP_TTL_MIN, where(snap));
  await queueEmail({
    to: challenge.purpose === "email_change" ? challenge.newEmail : user.email,
    kind: challenge.purpose === "email_change" ? "admin.email_change_code" : "admin.otp",
    ref: String(user._id),
    ...tpl,
  });
}

export type AdminChallenge = { challengeId: string; emailHint: string; expiresAt: Date };

// ─── Sign-in ────────────────────────────────────────────────────────────────

/** Step 1: email + password. On success emails a 6-digit code. */
export async function startAdminLogin(
  input: { email: string; password: string; fingerprint?: Fingerprint | null },
  req: RequestInfo,
): Promise<AdminChallenge> {
  const email = input.email.toLowerCase().trim();
  const snap = snapshot(req, input.fingerprint);

  const recentFails = await LoginEventModel.countDocuments({
    email,
    event: "password_failed",
    createdAt: { $gt: new Date(Date.now() - PASSWORD_FAIL_WINDOW_MS) },
  });
  if (recentFails >= PASSWORD_FAIL_LIMIT) {
    throw unauthenticated("Too many failed attempts. Please wait 15 minutes and try again.");
  }

  const user = await UserModel.findOne({ email });
  if (!user || !user.passwordHash || !(await verifyPassword(input.password, user.passwordHash))) {
    await logEvent("password_failed", email, user?._id, snap);
    throw unauthenticated("Incorrect email or password");
  }
  if (!user.roles.includes("admin")) {
    await logEvent("not_admin", email, user._id, snap);
    throw forbidden("This account does not have admin access");
  }
  if (user.adminDisabledAt) {
    await logEvent("blocked", email, user._id, snap);
    throw forbidden("Admin access for this account is paused. Ask a super admin to restore it.");
  }

  // One live challenge per user: close older ones.
  await AdminOtpChallengeModel.updateMany(
    { userId: user._id, purpose: "login", usedAt: null },
    { $set: { usedAt: new Date() } },
  );
  const challenge = new AdminOtpChallengeModel({
    userId: user._id,
    purpose: "login",
    codeHash: "pending",
    expiresAt: new Date(Date.now() + OTP_TTL_MIN * 60_000),
    ...snap,
  });
  const code = sixDigits();
  challenge.codeHash = hashCode(String(challenge._id), code);
  await challenge.save();
  await sendCode(challenge, user, code, snap);
  await logEvent("otp_sent", email, user._id, snap);
  return { challengeId: String(challenge._id), emailHint: maskEmail(user.email), expiresAt: challenge.expiresAt };
}

async function liveChallenge(challengeId: string, purpose: "login" | "email_change") {
  if (!Types.ObjectId.isValid(challengeId)) throw badInput("This code has expired. Please start again.");
  const c = await AdminOtpChallengeModel.findById(challengeId);
  if (!c || c.purpose !== purpose || c.usedAt || c.expiresAt.getTime() < Date.now()) {
    throw badInput("This code has expired. Please start again.");
  }
  return c;
}

/** Step 2: the emailed code. Returns admin-session tokens. */
export async function verifyAdminOtp(
  input: { challengeId: string; code: string; fingerprint?: Fingerprint | null },
  req: RequestInfo,
): Promise<{ user: UserDoc; tokens: IssuedTokens }> {
  const c = await liveChallenge(input.challengeId, "login");
  const user = await UserModel.findById(c.userId);
  const snap = snapshot(req, input.fingerprint ?? c.fingerprint);
  if (!user) throw badInput("This code has expired. Please start again.");

  const code = input.code.replace(/\D/g, "");
  const ok =
    code.length === 6 &&
    crypto.timingSafeEqual(Buffer.from(hashCode(String(c._id), code)), Buffer.from(c.codeHash));
  if (!ok) {
    c.attempts += 1;
    if (c.attempts >= OTP_MAX_ATTEMPTS) c.usedAt = new Date();
    await c.save();
    await logEvent(c.usedAt ? "otp_locked" : "otp_failed", user.email, user._id, snap);
    throw badInput(
      c.usedAt
        ? "Too many wrong codes. Please sign in again to get a new one."
        : `That code isn't right. ${OTP_MAX_ATTEMPTS - c.attempts} tries left.`,
    );
  }
  // Single use, even if two requests race.
  const claimed = await AdminOtpChallengeModel.updateOne({ _id: c._id, usedAt: null }, { $set: { usedAt: new Date() } });
  if (claimed.modifiedCount !== 1) throw badInput("This code has expired. Please start again.");
  if (!user.roles.includes("admin") || user.adminDisabledAt) throw forbidden("This account does not have admin access");

  const fp = snap.fingerprint;
  const seenBefore =
    (fp.deviceId || fp.hash) &&
    (await LoginEventModel.exists({
      userId: user._id,
      event: "success",
      $or: [
        ...(fp.deviceId ? [{ "fingerprint.deviceId": fp.deviceId }] : []),
        ...(fp.hash ? [{ "fingerprint.hash": fp.hash }] : []),
      ],
    }));
  const hadAnySuccess = await LoginEventModel.exists({ userId: user._id, event: "success" });
  const newDevice = !seenBefore;
  await logEvent("success", user.email, user._id, snap, { newDevice });
  // Tell them about a new device — but not on their very first sign-in.
  if (newDevice && hadAnySuccess) {
    await queueEmail({
      to: user.email,
      kind: "admin.new_device",
      ref: String(user._id),
      ...adminNewDeviceTemplate(user.name, where(snap)),
    });
  }

  const tokens = await issueTokens(user, crypto.randomUUID(), { userAgent: snap.userAgent, ip: snap.ip }, true);
  return { user, tokens };
}

/** "Send a new code": once a minute, at most five times per sign-in. */
export async function resendAdminOtp(challengeId: string, req: RequestInfo): Promise<AdminChallenge> {
  const c = await liveChallenge(challengeId, "login");
  return resend(c, req, "otp_resent");
}

async function resend(c: AdminOtpChallengeDoc, req: RequestInfo, event: LoginEventKind | null): Promise<AdminChallenge> {
  if (Date.now() - c.lastSentAt.getTime() < RESEND_GAP_MS) {
    throw badInput("Please wait a minute before asking for another code.");
  }
  if (c.sends >= OTP_MAX_SENDS) throw badInput("Too many codes sent. Please start again.");
  const user = await UserModel.findById(c.userId);
  if (!user) throw badInput("This code has expired. Please start again.");
  const code = sixDigits();
  c.codeHash = hashCode(String(c._id), code);
  c.sends += 1;
  c.attempts = 0;
  c.lastSentAt = new Date();
  c.expiresAt = new Date(Date.now() + OTP_TTL_MIN * 60_000);
  await c.save();
  const snap = snapshot(req, c.fingerprint);
  await sendCode(c, user, code, snap);
  if (event) await logEvent(event, user.email, user._id, snap);
  return {
    challengeId: String(c._id),
    emailHint: maskEmail(c.purpose === "email_change" ? c.newEmail : user.email),
    expiresAt: c.expiresAt,
  };
}

// ─── Sign-in log ────────────────────────────────────────────────────────────

export async function listLoginEvents(filter: {
  userId?: string | null;
  email?: string | null;
  events?: string[] | null;
  limit?: number | null;
  before?: Date | null;
}) {
  const q: Record<string, unknown> = {};
  if (filter.userId) q.userId = filter.userId;
  if (filter.email) q.email = filter.email.toLowerCase().trim();
  if (filter.events?.length) q.event = { $in: filter.events };
  if (filter.before) q.createdAt = { $lt: filter.before };
  return LoginEventModel.find(q)
    .sort({ createdAt: -1 })
    .limit(Math.min(Math.max(filter.limit ?? 50, 1), 500));
}

// ─── Admin accounts ─────────────────────────────────────────────────────────

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^\+?\d{10,15}$/;

function assertAdminPassword(pw: string) {
  if (pw.length < ADMIN_MIN_PASSWORD) throw badInput(`Admin passwords need at least ${ADMIN_MIN_PASSWORD} characters`);
  if (pw.length > 200) throw badInput("That password is too long");
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) throw badInput("Use both letters and numbers in the password");
}
function cleanPhone(phone: string | null | undefined): string {
  const v = (phone ?? "").replace(/[\s()-]/g, "");
  if (v && !PHONE_RE.test(v)) throw badInput("Enter a valid phone number: 10 digits, or with country code like +91 98765 43210");
  return v;
}

async function assertRoles(roleIds: string[]) {
  if (!roleIds.length) throw badInput("Pick at least one role for the new admin");
  if (roleIds.some((id) => !Types.ObjectId.isValid(id))) throw badInput("One or more roles don't exist");
  const roles = await RoleModel.find({ _id: { $in: roleIds } });
  if (roles.length !== new Set(roleIds).size) throw badInput("One or more roles don't exist");
  return roles;
}

const referralSuffix = customAlphabet("ABCDEFGHJKLMNPQRSTUVWXYZ23456789", 6);

/** Roles page → "Add admin user": a brand-new account with admin access. */
export async function createAdminUser(
  actingUserId: string,
  input: { name: string; email: string; phone?: string | null; password: string; roleIds: string[] },
): Promise<UserDoc> {
  const name = input.name.trim();
  const email = input.email.toLowerCase().trim();
  if (!name) throw badInput("Name is required");
  if (!EMAIL_RE.test(email)) throw badInput("Enter a valid email address");
  const phone = cleanPhone(input.phone);
  assertAdminPassword(input.password);
  const roles = await assertRoles(input.roleIds);

  if (await UserModel.exists({ email })) {
    throw conflict("An account with this email already exists. Give it admin access from the Users page instead.");
  }
  const user = await UserModel.create({
    email,
    name,
    phone,
    passwordHash: await hashPassword(input.password),
    roles: ["customer", "admin"],
    roleIds: roles.map((r) => r._id),
    // They'll prove the inbox with their first sign-in code.
    emailVerified: false,
    referralCode: `ADMIN-${referralSuffix()}`,
  });

  const by = await UserModel.findById(actingUserId).select("name");
  await queueEmail({
    to: user.email,
    kind: "admin.welcome",
    ref: String(user._id),
    ...adminWelcomeTemplate(user.name, user.email, by?.name ?? "A super admin", roles.map((r) => r.name)),
  });
  return user;
}

async function loadAdmin(userId: string) {
  if (!Types.ObjectId.isValid(userId)) throw notFound("User");
  const user = await UserModel.findById(userId);
  if (!user || !user.roles.includes("admin")) throw notFound("Admin user");
  return user;
}

async function revokeSessions(userId: unknown, exceptFamily?: string) {
  await RefreshTokenModel.updateMany(
    { userId, revokedAt: null, ...(exceptFamily ? { familyId: { $ne: exceptFamily } } : {}) },
    { $set: { revokedAt: new Date() } },
  );
}

/** Super admin edits another admin's name / phone. (Email changes are the owner's, by code.) */
export async function updateAdminUser(userId: string, input: { name?: string | null; phone?: string | null }) {
  const user = await loadAdmin(userId);
  if (input.name != null) {
    if (!input.name.trim()) throw badInput("Name is required");
    user.name = input.name.trim();
  }
  if (input.phone != null) user.phone = cleanPhone(input.phone);
  await user.save();
  return user;
}

/** Super admin sets a new password for another admin; all their sessions end. */
export async function setAdminPassword(actingUserId: string, userId: string, password: string) {
  if (actingUserId === userId) throw badInput("Change your own password from My account");
  const user = await loadAdmin(userId);
  assertAdminPassword(password);
  user.passwordHash = await hashPassword(password);
  await user.save();
  await revokeSessions(user._id);
  await queueEmail({ to: user.email, kind: "admin.password_set", ref: String(user._id), ...adminPasswordSetTemplate(user.name, true) });
  return user;
}

/** Pause or restore an admin's access without deleting anything. Pausing ends their sessions. */
export async function setAdminDisabled(actingUserId: string, userId: string, disabled: boolean) {
  if (actingUserId === userId && disabled) throw badInput("You can't pause your own access");
  const user = await loadAdmin(userId);
  if (disabled) {
    const otherActive = await UserModel.countDocuments({
      _id: { $ne: user._id },
      roles: "admin",
      adminDisabledAt: null,
    });
    if (otherActive === 0) throw badInput("This is the only active admin — add another before pausing it");
    user.adminDisabledAt = new Date();
    await user.save();
    await revokeSessions(user._id);
  } else {
    user.adminDisabledAt = null;
    await user.save();
  }
  return user;
}

/** Sign an admin out everywhere (e.g. a lost laptop). */
export async function signOutAdminEverywhere(userId: string) {
  const user = await loadAdmin(userId);
  await revokeSessions(user._id);
  return true;
}

// ─── My account (the signed-in admin) ───────────────────────────────────────

export async function updateMyProfile(userId: string, input: { name?: string | null; phone?: string | null }) {
  const user = await UserModel.findById(userId);
  if (!user) throw unauthenticated();
  if (input.name != null) {
    if (!input.name.trim()) throw badInput("Name is required");
    user.name = input.name.trim();
  }
  if (input.phone != null) user.phone = cleanPhone(input.phone);
  await user.save();
  return user;
}

/** Needs the current password; signs out every other session. */
export async function changeMyPassword(
  userId: string,
  currentPassword: string,
  newPassword: string,
  currentRefreshFamily?: string,
) {
  const user = await UserModel.findById(userId);
  if (!user) throw unauthenticated();
  if (!user.passwordHash || !(await verifyPassword(currentPassword, user.passwordHash))) {
    throw badInput("Your current password isn't right");
  }
  if (user.roles.includes("admin")) assertAdminPassword(newPassword);
  else if (newPassword.length < 8) throw badInput("Password must be at least 8 characters");
  if (await verifyPassword(newPassword, user.passwordHash)) throw badInput("Choose a password different from the current one");
  user.passwordHash = await hashPassword(newPassword);
  await user.save();
  await revokeSessions(user._id, currentRefreshFamily);
  await queueEmail({ to: user.email, kind: "admin.password_set", ref: String(user._id), ...adminPasswordSetTemplate(user.name, false) });
  return user;
}

/** Step 1 of an email change: password check, then a code to the NEW address. */
export async function requestMyEmailChange(
  userId: string,
  input: { newEmail: string; password: string },
  req: RequestInfo,
): Promise<AdminChallenge> {
  const user = await UserModel.findById(userId);
  if (!user) throw unauthenticated();
  const newEmail = input.newEmail.toLowerCase().trim();
  if (!EMAIL_RE.test(newEmail)) throw badInput("Enter a valid email address");
  if (newEmail === user.email) throw badInput("That's already your email");
  if (!user.passwordHash || !(await verifyPassword(input.password, user.passwordHash))) {
    throw badInput("Your password isn't right");
  }
  if (await UserModel.exists({ email: newEmail })) throw conflict("Another account already uses this email");

  await AdminOtpChallengeModel.updateMany(
    { userId: user._id, purpose: "email_change", usedAt: null },
    { $set: { usedAt: new Date() } },
  );
  const c = new AdminOtpChallengeModel({
    userId: user._id,
    purpose: "email_change",
    newEmail,
    codeHash: "pending",
    expiresAt: new Date(Date.now() + OTP_TTL_MIN * 60_000),
    ip: clip(req.ip, 64),
    userAgent: clip(req.userAgent, 400),
  });
  const code = sixDigits();
  c.codeHash = hashCode(String(c._id), code);
  await c.save();
  await sendCode(c, user, code, snapshot(req, null));
  return { challengeId: String(c._id), emailHint: maskEmail(newEmail), expiresAt: c.expiresAt };
}

/** Step 2: the code from the new inbox. */
export async function confirmMyEmailChange(userId: string, challengeId: string, code: string) {
  const c = await liveChallenge(challengeId, "email_change");
  if (String(c.userId) !== userId) throw badInput("This code has expired. Please start again.");
  const clean = code.replace(/\D/g, "");
  const ok =
    clean.length === 6 &&
    crypto.timingSafeEqual(Buffer.from(hashCode(String(c._id), clean)), Buffer.from(c.codeHash));
  if (!ok) {
    c.attempts += 1;
    if (c.attempts >= OTP_MAX_ATTEMPTS) c.usedAt = new Date();
    await c.save();
    throw badInput(c.usedAt ? "Too many wrong codes. Please start again." : "That code isn't right.");
  }
  if (await UserModel.exists({ email: c.newEmail, _id: { $ne: c.userId } })) {
    throw conflict("Another account already uses this email");
  }
  c.usedAt = new Date();
  await c.save();
  const user = await UserModel.findById(userId);
  if (!user) throw unauthenticated();
  const old = user.email;
  user.email = c.newEmail;
  user.emailVerified = true;
  await user.save();
  // Let the old inbox know, in case this wasn't them.
  // Let the old inbox know, in case this wasn't them.
  await queueEmail({
    to: old,
    kind: "admin.email_changed",
    ref: String(user._id),
    ...adminEmailChangedTemplate(user.name, old, c.newEmail),
  });
  return user;
}

export async function resendMyEmailChangeCode(userId: string, challengeId: string, req: RequestInfo) {
  const c = await liveChallenge(challengeId, "email_change");
  if (String(c.userId) !== userId) throw badInput("This code has expired. Please start again.");
  return resend(c, req, null);
}
