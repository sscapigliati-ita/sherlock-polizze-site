// Dashboard-only helpers. Records and observed analytics are not provider settlement.
type CommercialRecord = {
  commercialStatus?: string;
  fonte?: string;
  paypalOrderId?: string;
  dataEmissione: string;
  dataScadenza: string;
  piano: string;
  usato?: boolean;
};
type Channel = 'play' | 'paypal' | 'unknown';
type ChannelSummary = { records: number; last30Days: number; usableByRecord: number };
export function commercialChannels(records: CommercialRecord[] | null, nowMs = Date.now()) {
  if (records === null) return null;
  const empty = (): ChannelSummary => ({ records: 0, last30Days: 0, usableByRecord: 0 });
  const result: Record<Channel, ChannelSummary> = { play: empty(), paypal: empty(), unknown: empty() };
  const lower = nowMs - 30 * 86400000;
  for (const r of records) {
    if (r.commercialStatus !== 'reale') continue;
    const channel: Channel = r.fonte === 'play' ? 'play' :
      r.fonte === 'paypal' || Boolean(r.paypalOrderId) ? 'paypal' : 'unknown';
    const target = result[channel];
    target.records++;
    const issued = Date.parse(r.dataEmissione);
    if (issued >= lower && issued <= nowMs) target.last30Days++;
    if (Date.parse(r.dataScadenza) > nowMs && !(r.piano === 'singolo' && r.usato === true)) target.usableByRecord++;
  }
  return result;
}
type ObservedEvent = { evento: string; utenti: number; eventi: number };
export function observedEvent(passi: ObservedEvent[] | null, name: string) {
  const x = passi?.find(p => p.evento === name);
  return x && Number.isFinite(x.eventi) && x.eventi > 0 ? { users: x.utenti, events: x.eventi } : null;
}
export function summarizePlay(rows: Array<{ giorno: string; nuove: number; disinstall: number }>, unavailable: boolean) {
  if (unavailable || !rows.length || rows.some(r => !Number.isFinite(r.nuove) || !Number.isFinite(r.disinstall) || r.nuove < 0 || r.disinstall < 0)) return null;
  const installs = rows.reduce((sum,r) => sum + r.nuove, 0);
  const removals = rows.reduce((sum,r) => sum + r.disinstall, 0);
  return { installs, removals, difference: installs - removals, firstDay: rows[0].giorno, lastDay: rows.at(-1)!.giorno, daysReported: rows.length };
}
