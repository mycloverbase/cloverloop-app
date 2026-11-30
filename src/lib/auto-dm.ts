export type AutoDmWaitlistEntry = {
  instagramUsername: string;
  useCase: string | null;
  status: "waiting" | "invited" | "declined";
  createdAt: string;
};

export type AutoDmWorkspace = { isPro: boolean; entry: AutoDmWaitlistEntry | null };

const STATUSES = new Set(["waiting", "invited", "declined"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Instagram usernames: 1–30 letters, numbers, full stops or underscores. A leading @ is allowed. */
export function normaliseInstagramUsername(value: string): string | null {
  const handle = value.trim().replace(/^@/, "").toLowerCase();
  return /^[a-z0-9._]{1,30}$/.test(handle) ? handle : null;
}

export const AUTO_DM_USE_CASE_MAX = 1000;

export function parseAutoDmWorkspace(value: unknown): AutoDmWorkspace {
  if (!isRecord(value)) return { isPro: false, entry: null };
  const entry = isRecord(value.entry) &&
    typeof value.entry.instagram_username === "string" &&
    typeof value.entry.status === "string" && STATUSES.has(value.entry.status) &&
    typeof value.entry.created_at === "string"
    ? {
        instagramUsername: value.entry.instagram_username,
        useCase: typeof value.entry.use_case === "string" ? value.entry.use_case : null,
        status: value.entry.status as AutoDmWaitlistEntry["status"],
        createdAt: value.entry.created_at,
      }
    : null;
  return { isPro: value.is_pro === true, entry };
}
