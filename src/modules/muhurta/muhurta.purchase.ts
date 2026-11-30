import crypto from "node:crypto";
import { Schema, Types } from "mongoose";
import { customAlphabet } from "nanoid";
import { defineModel } from "../../shared/mongo.js";
import { badInput, notFound } from "../../shared/errors.js";
import { logger } from "../../config/logger.js";
import { getPaymentProvider } from "../payment/payment.provider.js";
import { MAX_RANGE_DAYS, searchMuhurta, type MuhurtaSearchArgs, type MuhurtaSearchView } from "./muhurta.service.js";
import { muhurtaSettings, priceFor } from "./muhurta.settings.js";

/**
 * Paid muhurat searches. When the admin turns paid mode on, a visitor pays
 * once for one search — the exact occasion, place, dates and birth details
 * they entered — and can reopen that result any time with the purchase number
 * and its access token (kept in their browser / app). The inputs are frozen at
 * purchase, so one payment can't be reused for other searches.
 */
const muhurtaPurchaseSchema = new Schema(
  {
    purchaseNo: { type: String, required: true, unique: true },
    accessToken: { type: String, required: true },
    userId: { type: Schema.Types.ObjectId, ref: "User", default: null, index: true },
    eventKey: { type: String, required: true },
    /** The search exactly as paid for (MuhurtaSearchArgs). */
    input: { type: Schema.Types.Mixed, required: true },
    amount: { type: Number, required: true },
    currency: { type: String, default: "INR" },
    status: { type: String, enum: ["pending_payment", "paid"], default: "pending_payment", index: true },
    payment: {
      provider: { type: String, default: "" },
      providerRef: { type: String, default: "", index: true },
      transactionId: { type: String, default: "" },
      paidAt: { type: Date, default: null },
    },
    paymentClientData: { type: Schema.Types.Mixed, default: null },
  },
  { timestamps: true },
);

export const MuhurtaPurchaseModel = defineModel("MuhurtaPurchase", muhurtaPurchaseSchema);
type PurchaseDoc = InstanceType<typeof MuhurtaPurchaseModel>;

const code = customAlphabet("23456789ABCDEFGHJKLMNPQRSTUVWXYZ", 8);

export type MuhurtaPurchaseView = {
  purchaseNo: string;
  accessToken: string;
  status: "pending_payment" | "paid";
  amount: number;
  currency: string;
  eventKey: string;
  /** Razorpay Checkout data while unpaid; `{}` once paid. */
  clientData: Record<string, unknown>;
  /** The muhurat itself — only once paid. */
  result: MuhurtaSearchView | null;
};

function view(p: PurchaseDoc): MuhurtaPurchaseView {
  const paid = p.status === "paid";
  return {
    purchaseNo: p.purchaseNo,
    accessToken: p.accessToken,
    status: p.status as MuhurtaPurchaseView["status"],
    amount: p.amount,
    currency: p.currency ?? "INR",
    eventKey: p.eventKey,
    clientData: paid ? {} : ((p.paymentClientData as Record<string, unknown> | null) ?? {}),
    // Recomputed on read: same inputs give the same windows (minus any that have since passed).
    result: paid ? searchMuhurta(p.input as MuhurtaSearchArgs) : null,
  };
}

/**
 * Opens a paid search: validates the inputs (so nobody pays for a search that
 * would only fail), fixes the price, and creates the gateway order.
 */
export async function startMuhurtaPurchase(args: MuhurtaSearchArgs, userId?: string | null): Promise<MuhurtaPurchaseView> {
  const settings = await muhurtaSettings();
  if (settings.disabled.has(args.eventKey)) throw badInput("This occasion is not available right now");
  const amount = priceFor(settings, args.eventKey);
  if (amount <= 0) throw badInput("This muhurat is free — search it directly");

  const days = args.days ?? 30;
  if (!Number.isInteger(days) || days < 1 || days > MAX_RANGE_DAYS) throw badInput(`days must be 1–${MAX_RANGE_DAYS}`);
  // A one-day dry run checks place, dates and every birth detail cheaply.
  searchMuhurta({ ...args, days: 1 });

  const purchase = await MuhurtaPurchaseModel.create({
    purchaseNo: `MH-${code()}`,
    accessToken: crypto.randomBytes(18).toString("base64url"),
    userId: userId && Types.ObjectId.isValid(userId) ? userId : null,
    eventKey: args.eventKey,
    input: { ...args, days },
    amount,
  });

  const provider = getPaymentProvider();
  let intent;
  try {
    intent = await provider.createIntent({
      amount,
      currency: "INR",
      receipt: purchase.purchaseNo,
      notes: { purchaseNo: purchase.purchaseNo, kind: "muhurat", event: args.eventKey },
    });
  } catch (err) {
    await MuhurtaPurchaseModel.deleteOne({ _id: purchase._id });
    throw err;
  }
  purchase.set("payment.provider", provider.name);
  purchase.set("payment.providerRef", intent.ref);
  purchase.paymentClientData = { ...intent.clientData, purchaseNo: purchase.purchaseNo };
  await purchase.save();

  if (intent.autoConfirm) {
    return view((await markPaid({ _id: purchase._id }, `mock_pay_${purchase.purchaseNo}`)) ?? purchase);
  }
  return view(purchase);
}

/** Atomic pending → paid; returns null when it was already paid (or isn't ours). */
async function markPaid(filter: Record<string, unknown>, transactionId: string) {
  const updated = await MuhurtaPurchaseModel.findOneAndUpdate(
    { ...filter, status: "pending_payment" },
    { $set: { status: "paid", "payment.transactionId": transactionId, "payment.paidAt": new Date() } },
    { new: true },
  );
  if (updated) logger.info({ purchaseNo: updated.purchaseNo, amount: updated.amount }, "Muhurat purchase paid");
  return updated;
}

async function load(purchaseNo: string, token: string) {
  const p = await MuhurtaPurchaseModel.findOne({ purchaseNo });
  if (!p || !token || p.accessToken !== token) throw notFound("Muhurat purchase");
  return p;
}

/** The client's Checkout success callback, signature-checked. */
export async function verifyMuhurtaPurchase(
  purchaseNo: string,
  token: string,
  razorpayOrderId: string,
  razorpayPaymentId: string,
  razorpaySignature: string,
): Promise<MuhurtaPurchaseView> {
  const p = await load(purchaseNo, token);
  if (p.status === "paid") return view(p);
  if (p.payment?.providerRef !== razorpayOrderId) throw badInput("Payment does not match this muhurat");
  if (!getPaymentProvider().verifyCheckoutSignature(razorpayOrderId, razorpayPaymentId, razorpaySignature)) {
    throw badInput("Payment verification failed");
  }
  return view((await markPaid({ _id: p._id }, razorpayPaymentId)) ?? (await MuhurtaPurchaseModel.findById(p._id))!);
}

/** A purchase and, once paid, its muhurat. */
export async function getMuhurtaPurchase(purchaseNo: string, token: string): Promise<MuhurtaPurchaseView> {
  return view(await load(purchaseNo, token));
}

/** Webhook: returns whether `providerRef` belonged to a muhurat purchase. */
export async function markMuhurtaPurchasePaid(providerRef: string, transactionId = ""): Promise<boolean> {
  if (!providerRef) return false;
  if (await markPaid({ "payment.providerRef": providerRef }, transactionId)) return true;
  return Boolean(await MuhurtaPurchaseModel.exists({ "payment.providerRef": providerRef }));
}

/** Webhook: a declined attempt — nothing to change, the visitor can retry the same order. */
export async function isMuhurtaPurchase(providerRef: string): Promise<boolean> {
  if (!providerRef) return false;
  return Boolean(await MuhurtaPurchaseModel.exists({ "payment.providerRef": providerRef }));
}

/** Admin: recent purchases, newest first. */
export async function listMuhurtaPurchases(limit = 50) {
  return MuhurtaPurchaseModel.find({ status: "paid" }).sort({ "payment.paidAt": -1 }).limit(Math.min(limit, 200)).lean();
}
