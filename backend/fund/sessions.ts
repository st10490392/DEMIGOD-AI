// DEMIGOD Fund — session windows (pure, deterministic).
//
// The owner defines execution windows in SAST (UTC+2, no daylight saving).
// Everything else in the system runs in UTC, so this module is the single
// place that converts between the two.
//
// ASSUMPTION TO CONFIRM: the NYSE window is fixed at 16:30–18:00 SAST all year.
// The US switches to daylight saving in March–November, which moves the real
// NYSE open to 15:30 SAST. Until the owner says otherwise the windows are NOT
// shifted for US daylight saving.

export const SAST_OFFSET_MIN = 120;
export const MS_MIN = 60_000;
export const MS_DAY = 86_400_000;

export type WindowId = 'LONDON_KZ' | 'NYSE_OPEN';

export interface ExecutionWindow {
  id: WindowId;
  label: string;
  /** Minutes since SAST midnight, inclusive. */
  startSast: number;
  /** Minutes since SAST midnight, exclusive. */
  endSast: number;
}

const hm = (h: number, m = 0): number => h * 60 + m;

export const EXECUTION_WINDOWS: readonly ExecutionWindow[] = [
  { id: 'LONDON_KZ', label: 'London Kill Zone', startSast: hm(9, 45), endSast: hm(12) },
  { id: 'NYSE_OPEN', label: 'NYSE Opening Range Window', startSast: hm(16, 30), endSast: hm(18) },
];

/** No new entries between these times (SAST). */
export const DEAD_ZONE = { startSast: hm(12), endSast: hm(16, 25) } as const;

/**
 * Liquidity-pool session ranges, in SAST minutes.
 * ASSUMPTION TO CONFIRM: the owner named these pools but not their clock times.
 */
export const POOL_SESSIONS = {
  ASIA: { startSast: hm(2), endSast: hm(9) },
  LONDON: { startSast: hm(9), endSast: hm(16, 30) },
  /** First 15 minutes of the NYSE window. */
  NYSE_OR: { startSast: hm(16, 30), endSast: hm(16, 45) },
} as const;

export function sastMinuteOfDay(d: Date): number {
  return (((d.getUTCHours() * 60 + d.getUTCMinutes() + SAST_OFFSET_MIN) % 1440) + 1440) % 1440;
}

/** Minute-of-day in UTC for a SAST minute-of-day. */
export function sastToUtcMinute(m: number): number {
  return (((m - SAST_OFFSET_MIN) % 1440) + 1440) % 1440;
}

/** YYYY-MM-DD of the SAST calendar day containing `d`. */
export function sastDateKey(d: Date): string {
  return new Date(d.getTime() + SAST_OFFSET_MIN * MS_MIN).toISOString().slice(0, 10);
}

export function utcDateKey(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** The execution window that `d` falls inside, or null. */
export function activeWindow(d: Date): ExecutionWindow | null {
  const m = sastMinuteOfDay(d);
  return EXECUTION_WINDOWS.find((w) => m >= w.startSast && m < w.endSast) ?? null;
}

export function inDeadZone(d: Date): boolean {
  const m = sastMinuteOfDay(d);
  return m >= DEAD_ZONE.startSast && m < DEAD_ZONE.endSast;
}

/** The UTC instant at which `w` ends on the SAST day containing `d`. */
export function windowEndTime(d: Date, w: ExecutionWindow): Date {
  const sastMs = d.getTime() + SAST_OFFSET_MIN * MS_MIN;
  const sastDayStartUtcMs = Math.floor(sastMs / MS_DAY) * MS_DAY - SAST_OFFSET_MIN * MS_MIN;
  return new Date(sastDayStartUtcMs + w.endSast * MS_MIN);
}

/** Key identifying one occurrence of a window (e.g. "2026-12-07|LONDON_KZ"). */
export function windowInstanceKey(d: Date, w: ExecutionWindow): string {
  return `${sastDateKey(d)}|${w.id}`;
}
