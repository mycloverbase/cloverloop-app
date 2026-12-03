"use client";

import { useId, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Plus, Trash2 } from "lucide-react";
import { saveBundleOffersAction } from "@/app/dashboard/products/bundle-offer-actions";
import { AsyncActionButton } from "@/components/pending-action-button";
import {
  BUNDLE_OFFER_MAX_PERCENT,
  BUNDLE_OFFER_MAX_QUANTITY,
  BUNDLE_OFFER_MAX_TIERS,
  bundleDiscountPaise,
  validateBundleOfferTiers,
  type BundleOfferTier,
} from "@/lib/cart/bundle-offers";
import { formatInr } from "@/lib/cart/cart";
import "./bundle-offers.css";

type Row = { key: string; minQuantity: string; discountPercent: string };

const EXAMPLE_PRICE_PAISE = 49900;

function wholeNumber(value: string): number {
  return /^\d{1,3}$/.test(value.trim()) ? Number(value.trim()) : Number.NaN;
}

function rowsFrom(tiers: BundleOfferTier[]): Row[] {
  return tiers.map((tier, index) => ({
    key: `tier-${index}-${tier.minQuantity}`,
    minQuantity: String(tier.minQuantity),
    discountPercent: String(tier.discountPercent),
  }));
}

export function BundleOfferManager({
  initialTiers,
  initialEnabled,
  activePaidProductCount,
  available,
}: {
  initialTiers: BundleOfferTier[];
  initialEnabled: boolean;
  activePaidProductCount: number;
  /** False when there's no storefront yet, or it is scheduled for deletion. */
  available: boolean;
}) {
  const router = useRouter();
  const id = useId();
  const [rows, setRows] = useState<Row[]>(() => rowsFrom(initialTiers));
  const [enabled, setEnabled] = useState(initialEnabled);
  const [showErrors, setShowErrors] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [savedSnapshot, setSavedSnapshot] = useState(() => JSON.stringify([rowsFrom(initialTiers).map((r) => [r.minQuantity, r.discountPercent]), initialEnabled]));
  const [pending, startTransition] = useTransition();

  const parsed = useMemo(
    () => rows.map((row) => ({ minQuantity: wholeNumber(row.minQuantity), discountPercent: wholeNumber(row.discountPercent) })),
    [rows],
  );
  const validation = useMemo(() => validateBundleOfferTiers(parsed), [parsed]);
  const dirty = JSON.stringify([rows.map((r) => [r.minQuantity, r.discountPercent]), enabled]) !== savedSnapshot;
  const disabled = !available || pending;

  function update(key: string, field: "minQuantity" | "discountPercent", value: string) {
    setRows((current) => current.map((row) => (row.key === key ? { ...row, [field]: value } : row)));
    setResult(null);
  }

  function addOffer() {
    if (rows.length >= BUNDLE_OFFER_MAX_TIERS) return;
    const last = parsed.reduce<BundleOfferTier | null>((best, tier) => {
      if (!Number.isFinite(tier.minQuantity) || !Number.isFinite(tier.discountPercent)) return best;
      return !best || tier.minQuantity > best.minQuantity ? tier : best;
    }, null);
    const minQuantity = last ? Math.min(last.minQuantity + 1, BUNDLE_OFFER_MAX_QUANTITY) : 2;
    const discountPercent = last ? Math.min(last.discountPercent + 5, BUNDLE_OFFER_MAX_PERCENT) : 10;
    setRows((current) => [...current, { key: `new-${Date.now()}-${current.length}`, minQuantity: String(minQuantity), discountPercent: String(discountPercent) }]);
    setResult(null);
  }

  function save() {
    if (pending) return;
    setShowErrors(true);
    if (!validation.valid) {
      setResult({ ok: false, message: validation.form ?? "Fix the highlighted offers before saving." });
      return;
    }
    const tiers = [...parsed].sort((a, b) => a.minQuantity - b.minQuantity);
    startTransition(async () => {
      const outcome = await saveBundleOffersAction(tiers, enabled);
      setResult(outcome);
      if (outcome.ok) {
        const sortedRows = rowsFrom(tiers);
        setRows(sortedRows);
        setSavedSnapshot(JSON.stringify([sortedRows.map((r) => [r.minQuantity, r.discountPercent]), enabled]));
        setShowErrors(false);
        router.refresh();
      }
    });
  }

  return (
    <section className="dashboard-card bundle-offer-manager" aria-labelledby={`${id}-title`}>
      <div className="bundle-offer-heading">
        <span className="dashboard-card-label">Bundle offers</span>
        <h2 id={`${id}-title`}>Buy more, save more</h2>
        <p>Give buyers a discount when they add several paid products to one cart. It applies automatically at checkout.</p>
      </div>

      {!available ? (
        <p className="bundle-offer-note">Create your storefront to add bundle offers.</p>
      ) : null}

      {rows.length ? (
        <ol className="bundle-offer-list">
          {rows.map((row, index) => {
            const errors = showErrors ? validation.rows[index] ?? {} : {};
            const tier = parsed[index];
            const valid = Number.isFinite(tier.minQuantity) && Number.isFinite(tier.discountPercent)
              && !validation.rows[index]?.minQuantity && !validation.rows[index]?.discountPercent;
            const exampleOriginal = valid ? tier.minQuantity * EXAMPLE_PRICE_PAISE : 0;
            const exampleTotal = valid ? exampleOriginal - bundleDiscountPaise(exampleOriginal, tier.discountPercent) : 0;
            const unreachable = valid && tier.minQuantity > activePaidProductCount;
            return (
              <li key={row.key} className="bundle-offer-row">
                <div className="bundle-offer-sentence">
                  <span>Buy</span>
                  <input
                    aria-label={`Offer ${index + 1}: minimum number of products`}
                    inputMode="numeric"
                    value={row.minQuantity}
                    maxLength={2}
                    disabled={disabled}
                    aria-invalid={Boolean(errors.minQuantity)}
                    onChange={(event) => update(row.key, "minQuantity", event.target.value.replace(/\D/g, ""))}
                  />
                  <span>or more products, get</span>
                  <input
                    aria-label={`Offer ${index + 1}: discount percent`}
                    inputMode="numeric"
                    value={row.discountPercent}
                    maxLength={2}
                    disabled={disabled}
                    aria-invalid={Boolean(errors.discountPercent)}
                    onChange={(event) => update(row.key, "discountPercent", event.target.value.replace(/\D/g, ""))}
                  />
                  <span>% off</span>
                  <button
                    type="button"
                    className="dashboard-icon-button bundle-offer-remove"
                    aria-label={`Remove offer ${index + 1}`}
                    disabled={disabled}
                    onClick={() => {
                      setRows((current) => current.filter((item) => item.key !== row.key));
                      setResult(null);
                    }}
                  >
                    <Trash2 size={16} aria-hidden="true" />
                  </button>
                </div>
                {errors.minQuantity ? <p className="bundle-offer-error" role="alert">{errors.minQuantity}</p> : null}
                {errors.discountPercent ? <p className="bundle-offer-error" role="alert">{errors.discountPercent}</p> : null}
                {valid ? (
                  <p className="bundle-offer-example">
                    Example: {tier.minQuantity} products at {formatInr(EXAMPLE_PRICE_PAISE)} each{" "}
                    <s>{formatInr(exampleOriginal)}</s> <strong>{formatInr(exampleTotal)}</strong>
                  </p>
                ) : null}
                {unreachable ? (
                  <p className="bundle-offer-warning">
                    You have {activePaidProductCount} active paid {activePaidProductCount === 1 ? "product" : "products"}, so buyers can&apos;t reach this offer yet.
                  </p>
                ) : null}
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="bundle-offer-empty">No bundle offers yet. Add one to reward buyers who take more than one product.</p>
      )}

      <div className="bundle-offer-tools">
        <button
          type="button"
          className="dashboard-small-button"
          onClick={addOffer}
          disabled={disabled || rows.length >= BUNDLE_OFFER_MAX_TIERS}
        >
          <Plus size={16} aria-hidden="true" /> Add offer
        </button>
        {rows.length >= BUNDLE_OFFER_MAX_TIERS ? <span className="bundle-offer-limit">Up to {BUNDLE_OFFER_MAX_TIERS} offers.</span> : null}
      </div>

      <div className="bundle-offer-footer">
        <label className="bundle-offer-toggle">
          <input type="checkbox" checked={enabled} disabled={disabled} onChange={(event) => { setEnabled(event.target.checked); setResult(null); }} />
          <span>Show offers on my storefront</span>
        </label>
        <AsyncActionButton
          type="button"
          className="button"
          onClick={save}
          disabled={disabled || !dirty}
          pending={pending}
          pendingLabel="Saving offers..."
        >
          Save offers
        </AsyncActionButton>
      </div>
      {result ? (
        <p className={`dashboard-message ${result.ok ? "dashboard-message-success" : "dashboard-message-error"}`} role={result.ok ? "status" : "alert"}>
          {result.message}
        </p>
      ) : null}

      <p className="bundle-offer-fineprint">
        Only the single best offer a cart qualifies for applies, taken off the cart subtotal. Totals never drop below ₹1.
        Your CloverLoop fee is calculated on the discounted total.
      </p>
    </section>
  );
}
