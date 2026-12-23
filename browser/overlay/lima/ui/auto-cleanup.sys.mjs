/* Automatic cleanup's rules and wording (LimaAutoCleanup, Settings → Data),
 * kept pure for the node tests. */

export const CLEANUP_AUTOMATIC_PREF = "lima.cleanup.automatic";
export const CLEANUP_LAST_PREF = "lima.cleanup.lastRun";
/** Away from the Mac this long before it runs. */
export const CLEANUP_IDLE_SECONDS = 300;
/** At most this often. */
export const CLEANUP_EVERY_MS = 24 * 3600_000;
export const THUMBNAIL_MAX_AGE_MS = 30 * 86_400_000;

/** Whether an idle moment should run it. */
export function storageCleanupDue({ automatic = true, lastRun = 0, now = Date.now() } = {}) {
  return !!automatic && now - (Number(lastRun) || 0) >= CLEANUP_EVERY_MS;
}

/** "12.3 MB", "640 KB", "0 bytes". */
export function storageBytesLabel(bytes) {
  const value = Math.max(0, Number(bytes) || 0);
  if (value < 1024) return `${value} ${value === 1 ? "byte" : "bytes"}`;
  if (value < 1_048_576) return `${Math.round(value / 1024)} KB`;
  if (value < 1_073_741_824) return `${(value / 1_048_576).toFixed(1)} MB`;
  return `${(value / 1_073_741_824).toFixed(2)} GB`;
}

/** Settings' line about the last cleanup and the total so far. */
export function storageCleanupSummary(report, now = Date.now()) {
  if (!report?.at) return "Lima hasn't freed up any space yet.";
  const minutes = Math.max(0, Math.round((now - report.at) / 60_000));
  const when = minutes < 1 ? "just now" : minutes < 60 ? `${minutes} ${minutes === 1 ? "minute" : "minutes"} ago`
    : minutes < 1440 ? `${Math.round(minutes / 60)} ${Math.round(minutes / 60) === 1 ? "hour" : "hours"} ago`
      : `${Math.round(minutes / 1440)} ${Math.round(minutes / 1440) === 1 ? "day" : "days"} ago`;
  return `Last freed up ${when}: ${storageBytesLabel(report.bytes)} reclaimed. ${storageBytesLabel(report.total)} in all.`;
}

/** The parts that removed anything, as short lines. */
export function storageCleanupLines(report) {
  return (report?.parts ?? []).filter(part => part.count > 0 || part.bytes > 0)
    .map(part => `${part.title}: ${part.count > 0 && part.id !== "caches" && part.id !== "store" ? `${part.count}, ` : ""}${storageBytesLabel(part.bytes)}`);
}
