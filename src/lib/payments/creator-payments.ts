import "server-only";
import { razorpayApiRequest, type RazorpayCheckoutConnection } from "@/lib/razorpay/checkout";

/**
 * Razorpay orders and payment verification on a creator's connected account, shared by
 * non-product payments (gifts, event bookings). Product checkout keeps its own flow.
 */

type ProviderOrder = { id: string; amount: number; currency: string; receipt?: string; account_id?: string };
type ProviderPayment = {
  id: string;
  order_id: string;
  amount: number;
  currency: string;
  status: string;
  captured: boolean;
  account_id?: string;
};

export async function createCreatorRazorpayOrder(
  connection: RazorpayCheckoutConnection,
  order: { amountPaise: number; currency: string; receipt: string; notes: Record<string, string> },
): Promise<string> {
  const created = await razorpayApiRequest<ProviderOrder>(connection.accessToken, "/v1/orders", {
    method: "POST",
    body: JSON.stringify({
      amount: order.amountPaise,
      currency: order.currency,
      receipt: order.receipt,
      notes: order.notes,
    }),
  });
  if (
    typeof created.id !== "string" ||
    !/^order_[A-Za-z0-9]+$/.test(created.id) ||
    created.amount !== order.amountPaise ||
    created.currency !== order.currency ||
    created.receipt !== order.receipt
  ) {
    throw new Error("unexpected_razorpay_order");
  }
  return created.id;
}

export type CreatorPaymentCheck = "captured" | "pending" | "mismatch";

/**
 * Fetches the order and payment from Razorpay with the creator's token and checks they belong to
 * the internal record (amount, currency, receipt, account). Never trusts browser-supplied values.
 */
export async function verifyCreatorPayment(
  connection: RazorpayCheckoutConnection,
  expected: {
    razorpayOrderId: string;
    paymentId: string;
    amountPaise: number;
    currency: string;
    receipt: string;
    accountId: string;
  },
): Promise<CreatorPaymentCheck> {
  if (!/^pay_[A-Za-z0-9]+$/.test(expected.paymentId) || !/^order_[A-Za-z0-9]+$/.test(expected.razorpayOrderId)) {
    return "mismatch";
  }
  const [order, payment] = await Promise.all([
    razorpayApiRequest<ProviderOrder>(connection.accessToken, `/v1/orders/${encodeURIComponent(expected.razorpayOrderId)}`, {}, 5_000),
    razorpayApiRequest<ProviderPayment>(connection.accessToken, `/v1/payments/${encodeURIComponent(expected.paymentId)}`, {}, 5_000),
  ]);
  if (
    connection.accountId !== expected.accountId ||
    order.id !== expected.razorpayOrderId ||
    order.amount !== expected.amountPaise ||
    order.currency !== expected.currency ||
    order.receipt !== expected.receipt ||
    (order.account_id && order.account_id !== expected.accountId) ||
    payment.id !== expected.paymentId ||
    payment.order_id !== expected.razorpayOrderId ||
    payment.amount !== expected.amountPaise ||
    payment.currency !== expected.currency ||
    (payment.account_id && payment.account_id !== expected.accountId)
  ) {
    return "mismatch";
  }
  return payment.status === "captured" && payment.captured === true ? "captured" : "pending";
}
