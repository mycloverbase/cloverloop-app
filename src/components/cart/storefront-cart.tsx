"use client";

import Link from "next/link";
import { AlertCircle, ArrowLeft, BadgePercent, LoaderCircle, ShoppingBag, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { CheckoutFlow, type CheckoutCartProblem } from "@/components/storefront/paid-product-checkout";
import {
  bundleOfferLabel,
  cartTotalsWithBundle,
  normalizeBundleOfferTiers,
  type BundleOfferTier,
  type CartTotalsWithBundle,
} from "@/lib/cart/bundle-offers";
import {
  discountPercent,
  formatInr,
  reconcileCart,
  type CartChange,
  type CartItem,
  type CartProductSnapshot,
} from "@/lib/cart/cart";
import { clearCart, onCartDrawerOpen, removeFromCart, setCartItems, useCart } from "@/lib/cart/store";
import "./cart.css";

type CheckoutAvailability = { enabled: boolean; creatorPaymentNotConfigured: boolean };

type ValidationState =
  | { status: "idle" | "loading" }
  | { status: "ready"; checkout: CheckoutAvailability }
  | { status: "error"; message: string };

type CheckoutSession = {
  key: string;
  storefrontUsername: string;
  storefrontName: string;
  items: CartItem[];
  /** Bundle tiers as last confirmed by the server when checkout started. */
  bundleOffers: BundleOfferTier[];
};

function parseBundleOffers(value: unknown): BundleOfferTier[] | null {
  if (!Array.isArray(value)) return null;
  return normalizeBundleOfferTiers(
    value.flatMap((tier) => {
      if (!tier || typeof tier !== "object") return [];
      const record = tier as Record<string, unknown>;
      return typeof record.minQuantity === "number" && typeof record.discountPercent === "number"
        ? [{ minQuantity: record.minQuantity, discountPercent: record.discountPercent }]
        : [];
    }),
  );
}

function plural(count: number, word: string) {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/** "Add 1 more product to get 20% off your cart." / "20% bundle discount applied." */
function bundleHint(totals: CartTotalsWithBundle): string | null {
  const applied = totals.bundleOffer ? `${totals.bundleOffer.discountPercent}% bundle discount applied.` : null;
  const next = totals.nextOffer
    ? `Add ${plural(totals.nextOffer.minQuantity - totals.itemCount, "more product")} to get ${totals.nextOffer.discountPercent}% off your cart.`
    : null;
  return [applied, next].filter(Boolean).join(" ") || null;
}

function BundleSummaryLine({ totals }: { totals: CartTotalsWithBundle }) {
  if (!totals.bundleOffer || totals.bundleDiscountPaise <= 0) return null;
  return (
    <div className="is-bundle">
      <dt>Bundle offer ({bundleOfferLabel(totals.bundleOffer)})</dt>
      <dd>−{formatInr(totals.bundleDiscountPaise)}</dd>
    </div>
  );
}

function changeMessage(change: CartChange): string {
  return change.type === "removed"
    ? `${change.name} is no longer available and was removed from your cart.`
    : `${change.name} changed price from ${formatInr(change.previousPaise)} to ${formatInr(change.currentPaise)}.`;
}

function isSnapshot(value: unknown): value is CartProductSnapshot {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item.productId === "string" &&
    typeof item.name === "string" &&
    typeof item.pricePaise === "number" &&
    (item.compareAtPricePaise === null || typeof item.compareAtPricePaise === "number") &&
    (item.coverImageUrl === null || typeof item.coverImageUrl === "string")
  );
}

/**
 * Floating cart button and slide-over cart for public storefront pages. The cart is stored in the
 * browser and limited to one creator; prices are re-checked with the server before checkout and the
 * order total is always calculated server-side.
 */
export function StorefrontCart({
  supportEmail,
  showWhenEmpty = true,
  bundleOffers,
}: {
  supportEmail: string | null;
  showWhenEmpty?: boolean;
  /** Tiers from the page; replaced by the cart validation response once it arrives. */
  bundleOffers?: BundleOfferTier[];
}) {
  const cart = useCart();
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const [validation, setValidation] = useState<ValidationState>({ status: "idle" });
  const [notices, setNotices] = useState<string[]>([]);
  const [session, setSession] = useState<CheckoutSession | null>(null);
  const [completed, setCompleted] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  const launcherRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const requestRef = useRef(0);
  const [serverBundleOffers, setServerBundleOffers] = useState<BundleOfferTier[] | null>(null);
  const serverBundleOffersRef = useRef<BundleOfferTier[] | null>(null);

  const items = cart?.items ?? [];
  const count = items.length;
  const tiers = serverBundleOffers ?? bundleOffers ?? [];
  const totals = cartTotalsWithBundle(items, tiers);
  const hint = tiers.length ? bundleHint(totals) : null;
  const productKey = cart ? `${cart.storefrontUsername}:${items.map((item) => item.productId).join(",")}` : "";

  const validate = useCallback(async (): Promise<CheckoutAvailability | null> => {
    const current = cart;
    if (!current || !current.items.length) {
      setValidation({ status: "idle" });
      return null;
    }
    const request = ++requestRef.current;
    setValidation({ status: "loading" });
    try {
      const response = await fetch("/api/cart/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          storefrontUsername: current.storefrontUsername,
          productIds: current.items.map((item) => item.productId),
        }),
      });
      const result: unknown = await response.json().catch(() => null);
      if (request !== requestRef.current) return null;
      const body = (result && typeof result === "object" ? result : {}) as Record<string, unknown>;
      if (!response.ok && response.status !== 404) {
        setValidation({
          status: "error",
          message: typeof body.error === "string" ? body.error : "We couldn't check your cart. Please try again.",
        });
        return null;
      }
      const serverItems = Array.isArray(body.items) ? body.items.filter(isSnapshot) : [];
      const { items: next, changes } = reconcileCart(current.items, serverItems);
      if (changes.length) {
        setCartItems(next);
        setNotices((previous) => [...previous, ...changes.map(changeMessage)]);
      }
      if (response.status === 404) {
        setNotices((previous) => [...previous, "This store is no longer available."]);
      }
      const checkout = body.checkout && typeof body.checkout === "object"
        ? body.checkout as Record<string, unknown>
        : {};
      const availability = {
        enabled: checkout.enabled === true,
        creatorPaymentNotConfigured: checkout.creatorPaymentNotConfigured === true,
      };
      const confirmedTiers = parseBundleOffers(body.bundleOffers);
      if (confirmedTiers) {
        serverBundleOffersRef.current = confirmedTiers;
        setServerBundleOffers(confirmedTiers);
      }
      setValidation({ status: "ready", checkout: availability });
      return changes.length ? null : availability;
    } catch {
      if (request === requestRef.current) {
        setValidation({ status: "error", message: "We couldn't reach CloverLoop. Check your connection and try again." });
      }
      return null;
    }
  }, [cart]);

  // Re-check prices and availability whenever the cart is opened or its products change.
  useEffect(() => {
    if (!open || session) return;
    // Validation runs against the server; results are applied asynchronously.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void validate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, productKey, session]);

  useEffect(() => onCartDrawerOpen(() => setOpen(true)), []);

  const close = useCallback(() => {
    setOpen(false);
    if (completed) {
      setSession(null);
      setCompleted(false);
    }
    setNotices([]);
    launcherRef.current?.focus();
  }, [completed]);

  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    const { overflow } = document.body.style;
    document.body.style.overflow = "hidden";
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
      if (event.key !== "Tab" || !panelRef.current) return;
      const focusable = panelRef.current.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = overflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [open, close]);

  async function proceedToCheckout() {
    if (!cart) return;
    setNotices([]);
    const availability = await validate();
    if (!availability?.enabled) return;
    setSession({
      key: `${productKey}:${Date.now()}`,
      storefrontUsername: cart.storefrontUsername,
      storefrontName: cart.storefrontName,
      items: cart.items,
      bundleOffers: serverBundleOffersRef.current ?? bundleOffers ?? [],
    });
  }

  function handleCartProblem(problem: CheckoutCartProblem) {
    if (problem.unavailableProductIds.length && cart) {
      setCartItems(cart.items.filter((item) => !problem.unavailableProductIds.includes(item.productId)));
    }
    setSession(null);
    setNotices([problem.message]);
  }

  const checkout = validation.status === "ready" ? validation.checkout : null;
  const storeUrl = cart ? `/${encodeURIComponent(cart.storefrontUsername)}` : "";
  const showLauncher = count > 0 || showWhenEmpty;

  return (
    <>
      {showLauncher ? (
        <button
          ref={launcherRef}
          type="button"
          className={`storefront-cart-launcher${count ? " has-items" : ""}`}
          onClick={() => setOpen(true)}
          aria-haspopup="dialog"
          aria-label={count ? `Open cart, ${count} ${count === 1 ? "product" : "products"}` : "Open cart"}
        >
          <ShoppingBag size={20} aria-hidden="true" />
          <span className="storefront-cart-launcher-label">Cart</span>
          {count ? <span className="storefront-cart-count" aria-hidden="true">{count}</span> : null}
        </button>
      ) : null}

      {open ? (
        <div className="storefront-cart-overlay" onClick={close}>
          <div
            ref={panelRef}
            className="storefront-cart-panel"
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            onClick={(event) => event.stopPropagation()}
          >
            <header className="storefront-cart-header">
              {session && !completed ? (
                <button type="button" className="storefront-cart-icon-button" onClick={() => setSession(null)} aria-label="Back to cart">
                  <ArrowLeft size={18} aria-hidden="true" />
                </button>
              ) : null}
              <div>
                <h2 id={titleId}>{session ? (completed ? "Order complete" : "Checkout") : "Your cart"}</h2>
                {cart || session ? (
                  <p>{session?.storefrontName ?? cart?.storefrontName}</p>
                ) : null}
              </div>
              <button ref={closeRef} type="button" className="storefront-cart-icon-button" onClick={close} aria-label="Close cart">
                <X size={18} aria-hidden="true" />
              </button>
            </header>

            <div className="storefront-cart-body">
              {notices.length ? (
                <div className="storefront-cart-notices" role="status">
                  {notices.map((notice, index) => (
                    <p key={`${index}-${notice}`}><AlertCircle size={15} aria-hidden="true" /> {notice}</p>
                  ))}
                </div>
              ) : null}

              {session ? (
                <CheckoutStep
                  session={session}
                  supportEmail={supportEmail}
                  onCartProblem={handleCartProblem}
                  onPaid={() => {
                    clearCart();
                    setCompleted(true);
                  }}
                />
              ) : !count ? (
                <div className="storefront-cart-empty">
                  <ShoppingBag size={28} strokeWidth={1.5} aria-hidden="true" />
                  <p>Your cart is empty.</p>
                  <button type="button" className="storefront-cart-secondary" onClick={close}>
                    Continue shopping
                  </button>
                </div>
              ) : (
                <>
                  <ul className="storefront-cart-items">
                    {items.map((item) => (
                      <CartLine key={item.productId} item={item} storefrontUsername={cart?.storefrontUsername ?? ""} />
                    ))}
                  </ul>
                </>
              )}
            </div>

            {!session && count ? (
              <footer className="storefront-cart-footer">
                {hint ? (
                  <p className={`storefront-cart-bundle-hint${totals.bundleOffer ? " is-applied" : ""}`} role="status">
                    <BadgePercent size={16} aria-hidden="true" /> {hint}
                  </p>
                ) : null}
                <dl className="storefront-cart-summary">
                  <div>
                    <dt>Subtotal ({count} {count === 1 ? "product" : "products"})</dt>
                    <dd>{formatInr(totals.subtotalPaise)}</dd>
                  </div>
                  <BundleSummaryLine totals={totals} />
                  {totals.savingsPaise > 0 ? (
                    <div className="is-savings">
                      <dt>You save</dt>
                      <dd>{formatInr(totals.savingsPaise)}</dd>
                    </div>
                  ) : null}
                  <div className="is-total">
                    <dt>Total</dt>
                    <dd>{formatInr(totals.totalPaise)}</dd>
                  </div>
                </dl>
                {validation.status === "error" ? (
                  <p className="storefront-cart-warning" role="alert">{validation.message}</p>
                ) : checkout && !checkout.enabled ? (
                  <p className="storefront-cart-warning" role="status">
                    {checkout.creatorPaymentNotConfigured
                      ? "This creator hasn't set up payments yet. Contact the creator to buy these products."
                      : "Checkout is temporarily unavailable. Please try again later."}
                  </p>
                ) : null}
                <button
                  type="button"
                  className="storefront-cart-primary"
                  onClick={() => void proceedToCheckout()}
                  disabled={validation.status === "loading" || Boolean(checkout && !checkout.enabled)}
                >
                  {validation.status === "loading" ? (
                    <><LoaderCircle className="spin" size={17} aria-hidden="true" /> Checking cart…</>
                  ) : (
                    "Proceed to checkout"
                  )}
                </button>
                <Link className="storefront-cart-continue" href={storeUrl} onClick={close}>
                  Continue shopping
                </Link>
                <p className="storefront-cart-fineprint">
                  One secure payment to {cart?.storefrontName}. Prices are confirmed at checkout.
                </p>
              </footer>
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  );
}

function CartLine({ item, storefrontUsername }: { item: CartItem; storefrontUsername: string }) {
  const discount = discountPercent(item.pricePaise, item.compareAtPricePaise);
  return (
    <li className="storefront-cart-item">
      <Link
        className="storefront-cart-thumb"
        href={`/${encodeURIComponent(storefrontUsername)}/product/${item.productId}`}
        tabIndex={-1}
        aria-hidden="true"
      >
        {item.coverImageUrl ? (
          // Product covers are already-optimised public storefront assets.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={item.coverImageUrl} alt="" loading="lazy" />
        ) : (
          <span>{item.name.slice(0, 1).toUpperCase()}</span>
        )}
      </Link>
      <div className="storefront-cart-item-copy">
        <Link href={`/${encodeURIComponent(storefrontUsername)}/product/${item.productId}`}>{item.name}</Link>
        <div className="storefront-cart-item-price">
          <strong>{formatInr(item.pricePaise)}</strong>
          {discount ? (
            <>
              <s aria-label={`Original price ${formatInr(item.compareAtPricePaise ?? 0)}`}>
                {formatInr(item.compareAtPricePaise ?? 0)}
              </s>
              <span>{discount}% OFF</span>
            </>
          ) : null}
        </div>
      </div>
      <button
        type="button"
        className="storefront-cart-icon-button is-remove"
        onClick={() => removeFromCart(item.productId)}
        aria-label={`Remove ${item.name} from cart`}
      >
        <Trash2 size={16} aria-hidden="true" />
      </button>
    </li>
  );
}

function CheckoutStep({
  session,
  supportEmail,
  onCartProblem,
  onPaid,
}: {
  session: CheckoutSession;
  supportEmail: string | null;
  onCartProblem: (problem: CheckoutCartProblem) => void;
  onPaid: () => void;
}) {
  const totals = cartTotalsWithBundle(session.items, session.bundleOffers);
  const count = session.items.length;
  return (
    <div className="storefront-cart-checkout">
      <ul className="storefront-cart-review" aria-label="Order summary">
        {session.items.map((item) => (
          <li key={item.productId}>
            <span>{item.name}</span>
            <span>
              {item.compareAtPricePaise && item.compareAtPricePaise > item.pricePaise ? (
                <s>{formatInr(item.compareAtPricePaise)}</s>
              ) : null}
              <strong>{formatInr(item.pricePaise)}</strong>
            </span>
          </li>
        ))}
        {totals.bundleOffer && totals.bundleDiscountPaise > 0 ? (
          <li className="is-bundle">
            <span>Bundle offer ({bundleOfferLabel(totals.bundleOffer)})</span>
            <strong>−{formatInr(totals.bundleDiscountPaise)}</strong>
          </li>
        ) : null}
        <li className="is-total">
          <span>Total</span>
          <strong>{formatInr(totals.totalPaise)}</strong>
        </li>
      </ul>
      <CheckoutFlow
        key={session.key}
        idPrefix="cart"
        productIds={session.items.map((item) => item.productId)}
        storefrontUsername={session.storefrontUsername}
        storefrontName={session.storefrontName}
        storefrontUrl={`/${encodeURIComponent(session.storefrontUsername)}`}
        summaryName={count === 1 ? session.items[0].name : `${count} products`}
        description={session.items.map((item) => item.name).join(", ")}
        supportEmail={supportEmail}
        totalPaise={totals.totalPaise}
        enabled
        creatorPaymentNotConfigured={false}
        onCartProblem={onCartProblem}
        onPaid={onPaid}
      />
    </div>
  );
}
