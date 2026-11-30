export const CHEER_MIN_PAISE = 5000;
/** ₹1,00,000: within Razorpay's per-payment limits for UPI and cards on a standard account. */
export const CHEER_MAX_PAISE = 10_000_000;
export const CHEER_PRESETS_PAISE = [5000, 10000, 20000] as const;
export const CHEER_MESSAGE_MAX = 500;
export const CHEER_NAME_MAX = 80;

/** Shown exactly as written whenever an amount below ₹50 is entered. */
export const CHEER_MIN_MESSAGE = "Come on, your favourite creator deserves at least ₹50! 😭";
export const CHEER_MAX_MESSAGE = "The largest cheer you can send at once is ₹1,00,000.";
export const CHEER_INVALID_MESSAGE = "Enter an amount in rupees, like 150 or 150.50.";

export type CheerAmountResult =
  | { ok: true; paise: number }
  | { ok: false; reason: "invalid" | "below_minimum" | "above_maximum"; message: string };

/** Parses a rupee amount typed by a visitor: digits with at most two decimal places. */
export function parseCheerAmount(input: string): CheerAmountResult {
  const value = input.trim().replace(/,/g, "");
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(value)) {
    return { ok: false, reason: "invalid", message: CHEER_INVALID_MESSAGE };
  }
  const [rupees, fraction = ""] = value.split(".");
  const paise = Number(rupees) * 100 + Number(fraction.padEnd(2, "0"));
  if (paise <= 0) return { ok: false, reason: "invalid", message: CHEER_INVALID_MESSAGE };
  if (paise < CHEER_MIN_PAISE) return { ok: false, reason: "below_minimum", message: CHEER_MIN_MESSAGE };
  if (paise > CHEER_MAX_PAISE) return { ok: false, reason: "above_maximum", message: CHEER_MAX_MESSAGE };
  return { ok: true, paise };
}

/** Removes control characters (keeping line breaks) and trims. */
export function cleanCheerText(value: unknown, max: number, multiline = false): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value
    .replace(multiline ? /[\u0000-\u0009\u000B-\u001F\u007F]/g : /[\u0000-\u001F\u007F]/g, "")
    .replace(multiline ? /[^\S\n]+/g : /\s+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return cleaned ? cleaned.slice(0, max) : null;
}
