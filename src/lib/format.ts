export const fmtPrice = (n: number | null | undefined) => (n === null || n === undefined ? '—' : String(Number(n.toFixed(6))));
export const fmtRR = (n: number | null | undefined) => (n ? `1:${n.toFixed(2)}` : '—');
export const fmtPct = (n: number | null | undefined) => (n === null || n === undefined ? '—' : `${Math.round(n)}%`);
export function fmtTime(iso: string | null | undefined) {
  if (!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}
export function relTime(iso: string | null | undefined) {
  if (!iso) return '—';
  const s = Math.round((Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
export const directionClass = (d: string) => (d === 'BUY' ? 'buy' : d === 'SELL' ? 'sell' : 'none');
export const directionLabel = (d: string) => (d === 'NO_TRADE' ? 'NO TRADE' : d);
