import { Schema, type HydratedDocument, type InferSchemaType } from "mongoose";
import { defineModel } from "../../shared/mongo.js";

/**
 * The browser-side half of a login fingerprint, sent by the admin panel.
 * Everything here is self-reported by the browser, so it identifies a device
 * well enough to spot "new device" sign-ins — it is not proof of identity.
 */
const clientFingerprintSchema = new Schema(
  {
    /** Random id the panel keeps in localStorage (survives across logins). */
    deviceId: { type: String, default: "" },
    /** SHA-256 of stable browser traits (canvas, screen, fonts, hardware…). */
    hash: { type: String, default: "" },
    timezone: { type: String, default: "" },
    language: { type: String, default: "" },
    screen: { type: String, default: "" },
    platform: { type: String, default: "" },
    cores: { type: Number, default: 0 },
    memoryGb: { type: Number, default: 0 },
    touch: { type: Boolean, default: false },
  },
  { _id: false },
);

/**
 * A pending admin sign-in: password checked, waiting for the emailed code.
 * The code is stored hashed; the challenge dies after 10 minutes, 5 wrong
 * codes, or one successful use.
 */
const adminOtpChallengeSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    /** What the code is for: signing in, or confirming a new email address. */
    purpose: { type: String, enum: ["login", "email_change"], default: "login" },
    /** email_change: the address being confirmed. */
    newEmail: { type: String, default: "" },
    codeHash: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    attempts: { type: Number, default: 0 },
    sends: { type: Number, default: 1 },
    lastSentAt: { type: Date, default: () => new Date() },
    usedAt: { type: Date, default: null },
    fingerprint: { type: clientFingerprintSchema, default: () => ({}) },
    ip: { type: String, default: "" },
    userAgent: { type: String, default: "" },
  },
  { timestamps: true },
);
// Keep a day for the security log's sake, then let Mongo clean up.
adminOtpChallengeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 86_400 });

export const AdminOtpChallengeModel = defineModel("AdminOtpChallenge", adminOtpChallengeSchema);
export type AdminOtpChallengeDoc = HydratedDocument<InferSchemaType<typeof adminOtpChallengeSchema>>;

export const LOGIN_EVENTS = [
  "password_failed", // wrong password for an admin-panel sign-in
  "not_admin", // right password, but the account has no admin access
  "blocked", // admin access paused
  "otp_sent",
  "otp_resent",
  "otp_failed",
  "otp_locked", // too many wrong codes — challenge closed
  "success",
] as const;
export type LoginEventKind = (typeof LOGIN_EVENTS)[number];

/** One line in the admin sign-in log — the "digital fingerprint" of each attempt. */
const loginEventSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", default: null, index: true },
    email: { type: String, default: "", lowercase: true, trim: true, index: true },
    event: { type: String, enum: LOGIN_EVENTS, required: true, index: true },
    ip: { type: String, default: "" },
    userAgent: { type: String, default: "" },
    browser: { type: String, default: "" },
    os: { type: String, default: "" },
    device: { type: String, default: "" },
    country: { type: String, default: "" },
    region: { type: String, default: "" },
    city: { type: String, default: "" },
    geoSource: { type: String, default: "" },
    fingerprint: { type: clientFingerprintSchema, default: () => ({}) },
    /** success only: first time this account signed in from this device. */
    newDevice: { type: Boolean, default: false },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
loginEventSchema.index({ userId: 1, createdAt: -1 });
// Two years of history.
loginEventSchema.index({ createdAt: 1 }, { expireAfterSeconds: 2 * 365 * 86_400 });

export const LoginEventModel = defineModel("LoginEvent", loginEventSchema);
export type LoginEventDoc = HydratedDocument<InferSchemaType<typeof loginEventSchema>>;
