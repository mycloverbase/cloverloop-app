"use client";

import { useSyncExternalStore } from "react";
import { CART_MAX_ITEMS, parseCart, type Cart, type CartItem } from "@/lib/cart/cart";

const STORAGE_KEY = "cloverloop.cart.v1";
const OPEN_EVENT = "cloverloop:cart-open";

let cached: Cart | null | undefined;
const listeners = new Set<() => void>();

function readStoredCart(): Cart | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return raw ? parseCart(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

function emit() {
  for (const listener of listeners) listener();
}

function writeCart(cart: Cart | null) {
  cached = cart && cart.items.length ? cart : null;
  try {
    if (cached) window.localStorage.setItem(STORAGE_KEY, JSON.stringify(cached));
    else window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage can be unavailable (private mode, quota); the cart still works for this page view.
  }
  emit();
}

function getSnapshot(): Cart | null {
  if (cached === undefined) cached = readStoredCart();
  return cached;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== STORAGE_KEY) return;
    cached = readStoredCart();
    emit();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function useCart(): Cart | null {
  return useSyncExternalStore(subscribe, getSnapshot, () => null);
}

export type AddToCartResult = "added" | "already_in_cart" | "other_creator" | "cart_full";

export function addToCart(
  storefront: { username: string; name: string },
  item: CartItem,
): AddToCartResult {
  const cart = getSnapshot();
  const username = storefront.username.toLowerCase();
  if (cart && cart.storefrontUsername !== username) return "other_creator";
  if (cart?.items.some((existing) => existing.productId === item.productId)) return "already_in_cart";
  if ((cart?.items.length ?? 0) >= CART_MAX_ITEMS) return "cart_full";
  writeCart({
    version: 1,
    storefrontUsername: username,
    storefrontName: storefront.name,
    items: [...(cart?.items ?? []), item],
  });
  return "added";
}

export function replaceCartWith(storefront: { username: string; name: string }, item: CartItem) {
  writeCart({
    version: 1,
    storefrontUsername: storefront.username.toLowerCase(),
    storefrontName: storefront.name,
    items: [item],
  });
}

export function removeFromCart(productId: string) {
  const cart = getSnapshot();
  if (!cart) return;
  writeCart({ ...cart, items: cart.items.filter((item) => item.productId !== productId) });
}

export function setCartItems(items: CartItem[]) {
  const cart = getSnapshot();
  if (!cart) return;
  writeCart({ ...cart, items });
}

export function clearCart() {
  writeCart(null);
}

export function openCartDrawer() {
  window.dispatchEvent(new Event(OPEN_EVENT));
}

export function onCartDrawerOpen(handler: () => void) {
  window.addEventListener(OPEN_EVENT, handler);
  return () => window.removeEventListener(OPEN_EVENT, handler);
}
