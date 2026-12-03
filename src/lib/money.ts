export function formatRupeesCeilingFromPaise(paise: number | bigint): string {
  const paisePerRupee = BigInt(100);
  const rupees = typeof paise === "bigint"
    ? paise >= BigInt(0) ? (paise + paisePerRupee - BigInt(1)) / paisePerRupee : paise / paisePerRupee
    : Math.ceil(paise / 100);
  return `₹${new Intl.NumberFormat("en-IN").format(rupees)}`;
}
