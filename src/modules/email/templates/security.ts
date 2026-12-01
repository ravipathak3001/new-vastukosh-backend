import { adminUrl, details, esc, note, p, renderEmail } from "../layout.js";

/**
 * Admin-panel security emails. The panel is English-only, so these are too.
 */

const codeBlock = (code: string) =>
  `<p style="margin:6px 0 18px;text-align:center"><span style="display:inline-block;padding:14px 22px;border:1px solid #eadfcd;border-radius:10px;background:#fff;font:bold 30px/1 'SFMono-Regular',Menlo,Consolas,monospace;letter-spacing:8px;color:#7a1f1f">${esc(code)}</span></p>`;

export type SignInWhere = {
  when: string;
  device: string;
  location: string;
  ip: string;
};

const whereRows = (w: SignInWhere): [string, string][] => [
  ["When", esc(w.when)],
  ["Device", esc(w.device)],
  ["Location", esc(w.location || "Unknown")],
  ["IP address", esc(w.ip || "Unknown")],
];

export function adminOtpTemplate(name: string, code: string, minutes: number, where: SignInWhere) {
  return renderEmail({
    locale: "en",
    subject: `${code} is your Vastukosh admin sign-in code`,
    preheader: `Your sign-in code is ${code}. It expires in ${minutes} minutes.`,
    heading: "Your admin sign-in code",
    name,
    body:
      p("Enter this code in the admin panel to finish signing in:") +
      codeBlock(code) +
      details(whereRows(where)) +
      note(
        `The code works once and expires in ${minutes} minutes. If this wasn't you, someone knows your password — change it right away and tell the owner of the account.`,
      ),
  });
}

export function adminEmailChangeTemplate(name: string, code: string, minutes: number) {
  return renderEmail({
    locale: "en",
    subject: `${code} — confirm your new Vastukosh admin email`,
    preheader: `Your confirmation code is ${code}.`,
    heading: "Confirm your new email",
    name,
    body:
      p("You asked to use this address for your Vastukosh admin account. Enter this code in the panel to confirm it:") +
      codeBlock(code) +
      note(`The code expires in ${minutes} minutes. If you didn't ask for this, ignore this email.`),
  });
}

export function adminNewDeviceTemplate(name: string, where: SignInWhere) {
  return renderEmail({
    locale: "en",
    subject: "New sign-in to the Vastukosh admin panel",
    preheader: "Your admin account was used on a device we haven't seen before.",
    heading: "New device signed in",
    name,
    body:
      p("Your admin account was just signed in from a device it hasn't used before:") +
      details(whereRows(where)) +
      note("If this was you, there's nothing to do. If not, change your password now and ask a super admin to sign out your sessions."),
    cta: { label: "Open the admin panel", url: adminUrl("/") },
  });
}

export function adminWelcomeTemplate(name: string, email: string, invitedBy: string, roles: string[]) {
  return renderEmail({
    locale: "en",
    subject: "You've been given access to the Vastukosh admin panel",
    preheader: `${invitedBy} created an admin account for you.`,
    heading: "Welcome to the admin panel",
    name,
    body:
      p(`${esc(invitedBy)} created a Vastukosh admin account for you.`) +
      details([
        ["Sign-in email", esc(email)],
        ["Role", esc(roles.join(", ") || "Full access")],
      ]) +
      p(
        "Your password will be shared with you separately. Each time you sign in we'll email a one-time code to this address. Please change your password after your first sign-in (My account → Password).",
      ),
    cta: { label: "Open the admin panel", url: adminUrl("/login") },
  });
}

export function adminPasswordSetTemplate(name: string, byOther: boolean) {
  return renderEmail({
    locale: "en",
    subject: "Your Vastukosh admin password was changed",
    preheader: "Your admin password has been changed.",
    heading: "Password changed",
    name,
    body:
      p(
        byOther
          ? "A super admin set a new password for your admin account, and every signed-in session was signed out. They will share the new password with you."
          : "Your admin password was just changed, and your other signed-in sessions were signed out.",
      ) + note("If you didn't expect this, contact the owner of the admin panel right away."),
  });
}

export function adminEmailChangedTemplate(name: string, oldEmail: string, newEmail: string) {
  return renderEmail({
    locale: "en",
    subject: "Your Vastukosh admin email was changed",
    preheader: "The sign-in email for your admin account was changed.",
    heading: "Sign-in email changed",
    name,
    body:
      p("The sign-in email for your admin account was changed:") +
      details([
        ["From", esc(oldEmail)],
        ["To", esc(newEmail)],
      ]) +
      note("Sign-in codes now go to the new address. If this wasn't you, contact the owner of the admin panel right away."),
  });
}
