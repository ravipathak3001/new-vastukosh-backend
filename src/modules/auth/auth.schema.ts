import { z } from "zod";
import { builder } from "../../graphql/builder.js";
import { unauthenticated } from "../../shared/errors.js";
import type { Context } from "../../graphql/context.js";
import { UserRef } from "../user/user.schema.js";
import type { IssuedTokens } from "./auth.service.js";
import {
  REFRESH_COOKIE,
  getUserById,
  login,
  loginWithGoogle,
  logout,
  refreshCookieOptions,
  requestPasswordReset,
  resendVerificationEmail,
  verifyEmail,
  resetPassword,
  rotateRefreshToken,
  signup,
} from "./auth.service.js";
import type { UserDoc } from "./auth.model.js";

type AuthResult = { user: UserDoc; tokens: IssuedTokens };

export const AuthPayloadRef = builder.objectRef<AuthResult>("AuthPayload").implement({
  description:
    "Returned by signup/login/refreshToken. Web clients also receive the refresh " +
    "token in an httpOnly cookie; native clients must persist `refreshToken` themselves.",
  fields: (t) => ({
    user: t.field({ type: UserRef, resolve: (r) => r.user }),
    accessToken: t.string({ resolve: (r) => r.tokens.accessToken }),
    refreshToken: t.string({ resolve: (r) => r.tokens.refreshToken }),
    accessTokenExpiresIn: t.int({ resolve: () => 15 * 60 }),
    adminSession: t.boolean({
      description:
        "True only for a session opened through the admin panel's email OTP (`adminVerifyOtp`). Other sign-ins by an admin get customer-level tokens.",
      resolve: (r) => r.tokens.adminSession,
    }),
    refreshTokenExpiresAt: t.field({
      type: "DateTime",
      resolve: (r) => new Date(r.tokens.refreshExpiresAt),
    }),
  }),
});

function sessionMeta(ctx: Context) {
  return {
    userAgent: ctx.req.headers["user-agent"] ?? "",
    ip: ctx.req.ip ?? "",
  };
}

function setRefreshCookie(ctx: Context, token: string) {
  ctx.res.cookie(REFRESH_COOKIE, token, refreshCookieOptions());
}

const SignupInput = builder.inputType("SignupInput", {
  fields: (t) => ({
    name: t.string({ required: true }),
    email: t.string({ required: true }),
    password: t.string({ required: true }),
    phone: t.string({ required: false }),
    referredBy: t.string({ required: false }),
    /** guest cart id to merge on account creation */
    anonId: t.string({ required: false }),
  }),
});

const LoginInput = builder.inputType("LoginInput", {
  fields: (t) => ({
    email: t.string({ required: true }),
    password: t.string({ required: true }),
    anonId: t.string({ required: false }),
  }),
});

const signupSchema = z.object({
  name: z.string().min(1).max(120),
  email: z.string().email(),
  password: z.string().min(8).max(200),
  phone: z
    .string()
    .nullish()
    .refine((v) => !v || /^\+?\d{10,15}$/.test(v.replace(/[\s()-]/g, "")), {
      message: "Enter a valid phone number: 10 digits, or with country code like +91 98765 43210",
    }),
});

export function registerAuthModule() {
  builder.queryFields((t) => ({
    me: t.field({
      type: UserRef,
      nullable: true,
      resolve: (_p, _a, ctx) => (ctx.user ? getUserById(ctx.user.id) : null),
    }),
  }));

  builder.mutationFields((t) => ({
    signup: t.field({
      type: AuthPayloadRef,
      args: { input: t.arg({ type: SignupInput, required: true }) },
      validate: { schema: z.object({ input: signupSchema.passthrough() }) },
      resolve: async (_p, { input }, ctx) => {
        const result = await signup(
          {
            email: input.email,
            password: input.password,
            name: input.name,
            phone: input.phone ?? undefined,
            referredBy: input.referredBy ?? undefined,
            locale: ctx.locale,
          },
          sessionMeta(ctx),
        );
        setRefreshCookie(ctx, result.tokens.refreshToken);
        return result;
      },
    }),

    login: t.field({
      type: AuthPayloadRef,
      args: { input: t.arg({ type: LoginInput, required: true }) },
      resolve: async (_p, { input }, ctx) => {
        const result = await login(
          { email: input.email, password: input.password, anonId: input.anonId ?? undefined },
          sessionMeta(ctx),
        );
        setRefreshCookie(ctx, result.tokens.refreshToken);
        return result;
      },
    }),

    /** Opens the link from the "confirm your email" message. Works without being signed in. */
    verifyEmail: t.boolean({
      args: { token: t.arg.string({ required: true }) },
      resolve: async (_p, { token }) => {
        await verifyEmail(token);
        return true;
      },
    }),

    /** Sends a fresh confirmation link to the signed-in user. False if they're already verified. */
    resendVerificationEmail: t.boolean({
      authScopes: { loggedIn: true },
      resolve: (_p, _a, ctx) => resendVerificationEmail(ctx.user!.id),
    }),

    /**
     * "Continue with Google" — signs in, or creates the account on first use.
     * `idToken` is the credential Google's button/SDK returns.
     */
    loginWithGoogle: t.field({
      type: AuthPayloadRef,
      args: {
        idToken: t.arg.string({ required: true }),
        anonId: t.arg.string({ required: false }),
        referredBy: t.arg.string({ required: false }),
      },
      resolve: async (_p, args, ctx) => {
        const result = await loginWithGoogle(
          { idToken: args.idToken, anonId: args.anonId ?? undefined, referredBy: args.referredBy ?? undefined, locale: ctx.locale },
          sessionMeta(ctx),
        );
        setRefreshCookie(ctx, result.tokens.refreshToken);
        return result;
      },
    }),

    /** Pass `refreshToken` explicitly (native) or omit it to use the cookie (web). */
    refreshToken: t.field({
      type: AuthPayloadRef,
      args: { refreshToken: t.arg.string({ required: false }) },
      resolve: async (_p, args, ctx) => {
        const presented =
          args.refreshToken ?? (ctx.req.cookies?.[REFRESH_COOKIE] as string | undefined);
        if (!presented) throw unauthenticated("No refresh token provided");
        const result = await rotateRefreshToken(presented, sessionMeta(ctx));
        setRefreshCookie(ctx, result.tokens.refreshToken);
        return result;
      },
    }),

    logout: t.boolean({
      args: {
        refreshToken: t.arg.string({ required: false }),
        everywhere: t.arg.boolean({ required: false }),
      },
      resolve: async (_p, args, ctx) => {
        const presented =
          args.refreshToken ?? (ctx.req.cookies?.[REFRESH_COOKIE] as string | undefined);
        await logout(presented, args.everywhere ?? false);
        ctx.res.clearCookie(REFRESH_COOKIE, { path: "/" });
        return true;
      },
    }),

    /** Always returns true, whether or not the email is registered — avoids leaking account existence. */
    requestPasswordReset: t.boolean({
      args: { email: t.arg.string({ required: true }) },
      resolve: async (_p, { email }) => {
        await requestPasswordReset(email);
        return true;
      },
    }),

    resetPassword: t.boolean({
      args: {
        token: t.arg.string({ required: true }),
        newPassword: t.arg.string({ required: true }),
      },
      resolve: async (_p, { token, newPassword }) => {
        await resetPassword(token, newPassword);
        return true;
      },
    }),
  }));
}
