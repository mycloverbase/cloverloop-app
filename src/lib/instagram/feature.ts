/**
 * Auto DM (Instagram automation) is not released yet. While this is false no Instagram API
 * call is started: the connect flow and the automation worker are switched off, and the
 * dashboard shows the Auto DM waitlist instead.
 */
export function isAutoDmLive(): boolean {
  return process.env.AUTO_DM_LIVE === "true";
}
