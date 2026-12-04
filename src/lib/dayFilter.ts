/* One day, or a run of days: the same two dates every admin filter already reads.

   A single day is simply a range whose two ends are the same date, so nothing downstream
   changes: the same { from, to } pair goes to the same query, and a link that says
   from=to still means one day. Ghana is UTC+0 all year, so a Ghana day is the plain
   YYYY-MM-DD these screens already use. */

export type DayMode = "day" | "range";

/** A range whose two ends are the same date is one day. An empty pair is not a day. */
export function isSingleDay(from: string, to: string): boolean {
  return Boolean(from) && from === to;
}

/** Which control a filter should show for the dates it currently holds. */
export function dayMode(from: string, to: string): DayMode {
  return isSingleDay(from, to) ? "day" : "range";
}

/** The mode a screen shows: an explicit choice in the address beats what the dates say,
    so picking "Date range" while both ends are equal doesn't snap back to one day. */
export function resolveDayMode(param: string | null, from: string, to: string): DayMode {
  return param === "day" || param === "range" ? param : dayMode(from, to);
}

/** One day, written as the pair of dates every filter already reads. */
export function singleDay(day: string): { from: string; to: string } {
  return { from: day, to: day };
}

/** Today in Ghana, as the YYYY-MM-DD a fresh filter opens on. */
export function ghanaToday(now = new Date()): string {
  return now.toLocaleDateString("en-CA", { timeZone: "Africa/Accra" });
}
