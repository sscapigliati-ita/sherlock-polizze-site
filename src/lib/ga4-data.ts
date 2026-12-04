// Client per Google Analytics Data API v1 (GA4). Riusa il pattern JWT/access
// token già esportato da play.ts (stessa Service Account).
//
// Setup una tantum in GA4:
//   Admin → Property Access Management → Aggiungi utente → email della SA →
//   Ruolo "Viewer". Va fatto per OGNI property che vuoi leggere.
//
// Env vars su Vercel (aggiungerne una o entrambe):
//   GA4_PROPERTY_ID_ADS       — Property numerico "sherlock polizze web"
//                                (Admin → Property details → Property ID)
//                                es. "123456789"
//   GA4_PROPERTY_ID_FIREBASE  — Property numerico "sherlock-6f88c" (Firebase
//                                Analytics collegato all'app Android)
//   GOOGLE_SERVICE_ACCOUNT_B64 — già presente per Play Reporting API,
//                                riusiamo la stessa SA.
//
// Caching KV: 1 ora — GA4 ha comunque un ritardo di aggiornamento di 4h+
// per real-time / 24h per la maggior parte dei report standard.

import { Redis } from '@upstash/redis';
import { accessToken } from './play';

function envVar(name: string): string | undefined {
  return (
    (import.meta.env as Record<string, string | undefined>)[name] ?? process.env[name] ?? undefined
  );
}

let _kv: Redis | null = null;
function kv(): Redis | null {
  if (_kv) return _kv;
  const url = envVar('UPSTASH_REDIS_REST_URL') ?? envVar('KV_REST_API_URL');
  const token = envVar('UPSTASH_REDIS_REST_TOKEN') ?? envVar('KV_REST_API_TOKEN');
  if (!url || !token) return null;
  _kv = new Redis({ url, token });
  return _kv;
}

async function cached<T>(chiave: string, ttlSec: number, calcola: () => Promise<T>): Promise<T> {
  const r = kv();
  if (!r) return calcola();
  const hit = await r.get<T>(chiave);
  if (hit !== null && hit !== undefined) return hit;
  const valore = await calcola();
  await r.set(chiave, valore, { ex: ttlSec });
  return valore;
}

const SCOPE = 'https://www.googleapis.com/auth/analytics.readonly';

async function runReport(propertyId: string, body: unknown): Promise<any> {
  const token = await accessToken(SCOPE);
  const r = await fetch(
    `https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}:runReport`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    },
  );
  const j = await r.json();
  if (!r.ok) {
    const msg = j?.error?.message ?? `HTTP ${r.status}`;
    throw new Error(`GA4 Data API: ${msg}`);
  }
  return j;
}

export type AnalyticsProperty = {
  propertyId: string;
  giorni: number;
  // Utenti unici sull'intero periodo (non la somma dei giornalieri, che
  // conterebbe più volte chi torna in giorni diversi).
  utentiPeriodo: number;
  utentiOggi: number;
  pageviewsPeriodo: number;
  sessioniPeriodo: number;
  serieUtenti: Array<{ giorno: string; utenti: number; pageviews: number }>;
  topPagine: Array<{ path: string; views: number }>;
};

export type AnalyticsResult = AnalyticsProperty | { errore: string };

/**
 * Legge le metriche principali di una property GA4 (finestra N giorni + oggi).
 * Ritorna un oggetto con `errore` se la property non è configurata o l'API
 * risponde con un errore (permessi mancanti, quota, ID sbagliato).
 */
export async function leggiAnalyticsProperty(
  propertyIdEnv: 'GA4_PROPERTY_ID_ADS' | 'GA4_PROPERTY_ID_FIREBASE',
  giorni = 7,
): Promise<AnalyticsResult> {
  const propertyId = envVar(propertyIdEnv);
  if (!propertyId) {
    return {
      errore: `${propertyIdEnv} non configurata. Aggiungi la env var in Vercel con il Property ID numerico (GA4 → Admin → Property details → Property ID).`,
    };
  }
  if (!envVar('GOOGLE_SERVICE_ACCOUNT_B64')) {
    return { errore: 'GOOGLE_SERVICE_ACCOUNT_B64 non configurata' };
  }

  try {
    return await cached(`ga4:v2:${propertyId}:${giorni}`, 60 * 60, async () => {
      const range = { startDate: `${giorni}daysAgo`, endDate: 'today' };
      const rangeOggi = { startDate: 'today', endDate: 'today' };

      // 1) Serie giornaliera utenti+pageviews (per KPI e mini-chart)
      const serieRes = await runReport(propertyId, {
        dateRanges: [range],
        dimensions: [{ name: 'date' }],
        metrics: [
          { name: 'activeUsers' },
          { name: 'screenPageViews' },
          { name: 'sessions' },
        ],
        orderBys: [{ dimension: { dimensionName: 'date' } }],
        limit: 40,
      });

      // 2) Utenti oggi
      const oggiRes = await runReport(propertyId, {
        dateRanges: [rangeOggi],
        metrics: [{ name: 'activeUsers' }],
      });

      // 3) Top pagine
      const pagineRes = await runReport(propertyId, {
        dateRanges: [range],
        dimensions: [{ name: 'pagePath' }],
        metrics: [{ name: 'screenPageViews' }],
        orderBys: [{ metric: { metricName: 'screenPageViews' }, desc: true }],
        limit: 6,
      });

      // 4) Totali del periodo (utenti unici, sessioni, pageviews)
      const totaliRes = await runReport(propertyId, {
        dateRanges: [range],
        metrics: [{ name: 'activeUsers' }, { name: 'screenPageViews' }, { name: 'sessions' }],
      });

      const serieUtenti = (serieRes.rows ?? []).map((r: any) => {
        const d = r.dimensionValues?.[0]?.value ?? '';
        return {
          giorno: d.length === 8 ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : d,
          utenti: Number(r.metricValues?.[0]?.value ?? 0),
          pageviews: Number(r.metricValues?.[1]?.value ?? 0),
        };
      });

      const tot = totaliRes.rows?.[0]?.metricValues ?? [];
      const utentiPeriodo = Number(tot[0]?.value ?? 0);
      const pageviewsPeriodo = Number(tot[1]?.value ?? 0);
      const sessioniPeriodo = Number(tot[2]?.value ?? 0);

      const utentiOggi = Number(oggiRes.rows?.[0]?.metricValues?.[0]?.value ?? 0);

      const topPagine = (pagineRes.rows ?? []).map((r: any) => ({
        path: r.dimensionValues?.[0]?.value ?? '',
        views: Number(r.metricValues?.[0]?.value ?? 0),
      }));

      return {
        propertyId,
        giorni,
        utentiPeriodo,
        utentiOggi,
        pageviewsPeriodo,
        sessioniPeriodo,
        serieUtenti,
        topPagine,
      } satisfies AnalyticsProperty;
    });
  } catch (e: any) {
    return { errore: String(e?.message ?? e) };
  }
}

export type PassoFunnel = { evento: string; utenti: number; eventi: number };
export type FunnelResult = { giorni: number; passi: PassoFunnel[]; dettaglioErrori: Array<{ evento: string; motivo: string; eventi: number }> } | { errore: string };

/**
 * Imbuto di conversione: utenti ed eventi per ciascun nome evento richiesto,
 * più il dettaglio dei parametri `reason` per gli errori di pagamento Play.
 */
export async function leggiFunnel(eventi: string[], giorni = 90): Promise<FunnelResult> {
  const propertyId = envVar('GA4_PROPERTY_ID_ADS');
  if (!propertyId) return { errore: 'GA4_PROPERTY_ID_ADS non configurata' };
  try {
    return await cached(`ga4:v2:funnel:${propertyId}:${giorni}:${eventi.join(',')}`, 60 * 60, async () => {
      const range = { startDate: `${giorni}daysAgo`, endDate: 'today' };
      const res = await runReport(propertyId, {
        dateRanges: [range],
        dimensions: [{ name: 'eventName' }],
        metrics: [{ name: 'totalUsers' }, { name: 'eventCount' }],
        dimensionFilter: { filter: { fieldName: 'eventName', inListFilter: { values: eventi } } },
        limit: 100,
      });
      const mappa = new Map<string, PassoFunnel>();
      for (const r of res.rows ?? []) {
        const evento = r.dimensionValues?.[0]?.value ?? '';
        mappa.set(evento, { evento, utenti: Number(r.metricValues?.[0]?.value ?? 0), eventi: Number(r.metricValues?.[1]?.value ?? 0) });
      }
      const passi = eventi.map((e) => mappa.get(e) ?? { evento: e, utenti: 0, eventi: 0 });

      // Il parametro "reason" richiede una custom dimension registrata: se non
      // c'è, l'API risponde errore e semplicemente non mostriamo il dettaglio.
      let dettaglioErrori: Array<{ evento: string; motivo: string; eventi: number }> = [];
      try {
        const det = await runReport(propertyId, {
          dateRanges: [range],
          dimensions: [{ name: 'eventName' }, { name: 'customEvent:reason' }],
          metrics: [{ name: 'eventCount' }],
          dimensionFilter: { filter: { fieldName: 'eventName', inListFilter: { values: ['play_billing_error_ui', 'play_billing_unavailable', 'analysis_failed'] } } },
          limit: 50,
        });
        dettaglioErrori = (det.rows ?? []).map((r: any) => ({
          evento: r.dimensionValues?.[0]?.value ?? '',
          motivo: r.dimensionValues?.[1]?.value ?? '',
          eventi: Number(r.metricValues?.[0]?.value ?? 0),
        }));
      } catch {
        dettaglioErrori = [];
      }
      return { giorni, passi, dettaglioErrori };
    });
  } catch (e: any) {
    return { errore: String(e?.message ?? e) };
  }
}

/**
 * Invalida le cache GA4 (chiamata da /admin?refresh=ga4).
 */
export async function invalidaCacheGa4(): Promise<void> {
  const r = kv();
  if (!r) return;
  // @upstash/redis non espone scanIterator: uso scan cursor-based.
  // Ritorna [nextCursor, keys[]] per pagina; termino quando cursor === '0'.
  const chiavi: string[] = [];
  for (const prefix of ['ga4:v1:*', 'ga4:v2:*', 'ga4:ads:v1:*', 'ga4:seo:v1:*']) {
    let cursor = '0';
    do {
      const [next, keys] = (await r.scan(cursor, { match: prefix, count: 100 })) as [
        string,
        string[],
      ];
      chiavi.push(...keys);
      cursor = next;
    } while (cursor !== '0');
  }
  if (chiavi.length) await r.del(...chiavi);
}
