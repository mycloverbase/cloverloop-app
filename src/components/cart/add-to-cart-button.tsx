"use client";

import { Check, ShoppingBag } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CART_MAX_ITEMS, type CartItem } from "@/lib/cart/cart";
import { addToCart, openCartDrawer, replaceCartWith, useCart } from "@/lib/cart/store";

type Storefront = { username: string; name: string };

export function AddToCartButton({
  storefront,
  item,
  variant = "card",
}: {
  storefront: Storefront;
  item: CartItem;
  variant?: "card" | "detail";
}) {
  const cart = useCart();
  const [justAdded, setJustAdded] = useState(false);
  const [notice, setNotice] = useState("");
  const [conflictOpen, setConflictOpen] = useState(false);
  const inCart = Boolean(
    cart &&
    cart.storefrontUsername === storefront.username.toLowerCase() &&
    cart.items.some((existing) => existing.productId === item.productId),
  );

  useEffect(() => {
    if (!justAdded) return;
    const timer = window.setTimeout(() => setJustAdded(false), 2200);
    return () => window.clearTimeout(timer);
  }, [justAdded]);

  function add() {
    setNotice("");
    if (inCart) {
      openCartDrawer();
      return;
    }
    const result = addToCart(storefront, item);
    if (result === "added") {
      setJustAdded(true);
      if (variant === "detail") openCartDrawer();
    } else if (result === "already_in_cart") {
      openCartDrawer();
    } else if (result === "other_creator") {
      setConflictOpen(true);
    } else {
      setNotice(`Your cart can hold up to ${CART_MAX_ITEMS} products. Check out before adding more.`);
    }
  }

  return (
    <div className={`storefront-add-to-cart is-${variant}`}>
      <button
        type="button"
        className={`storefront-add-to-cart-button${inCart ? " is-in-cart" : ""}`}
        onClick={add}
        aria-label={inCart ? `${item.name} is in your cart. View cart` : `Add ${item.name} to cart`}
      >
        {justAdded ? (
          <><Check size={16} aria-hidden="true" /> Added to cart</>
        ) : inCart ? (
          <><Check size={16} aria-hidden="true" /> In cart · View</>
        ) : (
          <><ShoppingBag size={16} aria-hidden="true" /> Add to cart</>
        )}
      </button>
      <span className="storefront-visually-hidden" role="status" aria-live="polite">
        {justAdded ? `${item.name} added to cart.` : ""}
      </span>
      {notice ? <p className="storefront-add-to-cart-notice" role="alert">{notice}</p> : null}
      {conflictOpen && cart ? (
        <CartConflictDialog
          currentStoreName={cart.storefrontName}
          currentCount={cart.items.length}
          newStoreName={storefront.name}
          onKeep={() => setConflictOpen(false)}
          onView={() => {
            setConflictOpen(false);
            openCartDrawer();
          }}
          onReplace={() => {
            replaceCartWith(storefront, item);
            setConflictOpen(false);
            setJustAdded(true);
            openCartDrawer();
          }}
        />
      ) : null}
    </div>
  );
}

function CartConflictDialog({
  currentStoreName,
  currentCount,
  newStoreName,
  onKeep,
  onView,
  onReplace,
}: {
  currentStoreName: string;
  currentCount: number;
  newStoreName: string;
  onKeep: () => void;
  onView: () => void;
  onReplace: () => void;
}) {
  const titleId = useId();
  const keepRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    keepRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onKeep();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      previous?.focus?.();
    };
  }, [onKeep]);

  // Portal out of the product card: its hover transform would otherwise contain fixed elements.
  // The storefront root keeps the theme colour variables.
  const root = document.querySelector("main.storefront-shell") ?? document.body;
  return createPortal(
    <div className="storefront-cart-dialog-backdrop" onClick={onKeep}>
      <div
        className="storefront-cart-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(event) => event.stopPropagation()}
      >
        <h2 id={titleId}>Start a new cart?</h2>
        <p>
          Your cart has {currentCount} {currentCount === 1 ? "product" : "products"} from{" "}
          <strong>{currentStoreName}</strong>. A cart can only hold products from one creator, because each
          creator is paid directly through their own checkout.
        </p>
        <p>Replace your cart with this product from <strong>{newStoreName}</strong>, or keep your current cart.</p>
        <div className="storefront-cart-dialog-actions">
          <button type="button" className="storefront-cart-secondary" ref={keepRef} onClick={onKeep}>
            Keep current cart
          </button>
          <button type="button" className="storefront-cart-secondary" onClick={onView}>
            View current cart
          </button>
          <button type="button" className="storefront-cart-primary" onClick={onReplace}>
            Replace cart
          </button>
        </div>
      </div>
    </div>,
    root,
  );
}
