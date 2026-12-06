const RETIRED_CONTROL_FIELDS = ["evren_flash_model", "flash_model", "disable_p0", "disable_p1"] as const;

/** Reject stale browser requests; these settings must never be silently ignored. */
export function getObsoleteEvrenControlError(body: unknown): string | null {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return null;
  if (RETIRED_CONTROL_FIELDS.some((field) => Object.prototype.hasOwnProperty.call(body, field))) {
    return "Evren model and routing switches are no longer supported. Refresh this page before running again.";
  }
  return null;
}
