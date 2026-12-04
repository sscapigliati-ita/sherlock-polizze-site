// Client per Google Play Developer Reporting API + (in seguito) Cloud Storage
// bucket dei report Play. Usa Service Account JWT — nessuna libreria esterna.
//
// Env vars richieste su Vercel:
//   GOOGLE_SERVICE_ACCOUNT_B64  — base64 del JSON della chiave SA
//   PLAY_APP_PACKAGE_NAME       — es. "it.sherlock.polizze"
//   PLAY_REPORTS_BUCKET         — es. "pubsite_prod_8257021962405195668"
//
// Caching: i dati Play si aggiornano una volta al giorno, quindi cache 6h è
// abbondante e ci tiene lontani da qualsiasi quota.

import { createSign } from 'node:crypto';
import { Redis } from '@upstash/redis';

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

type ServiceAccount = {
  client_email: string;
  private_key: string;
  token_uri?: string;
};

let _sa: ServiceAccount | null = null;
function sa(): ServiceAccount {
  if (_sa) return _sa;
  const b64 = envVar('GOOGLE_SERVICE_ACCOUNT_B64');
  if (!b64) throw new Error('GOOGLE_SERVICE_ACCOUNT_B64 non configurata');
  _sa = JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
  return _sa!;
}

function pkg(): string {
  return envVar('PLAY_APP_PACKAGE_NAME') ?? 'it.sherlock.polizze';
}

function bucket(): string | undefined {
  return envVar('PLAY_REPORTS_BUCKET');
}

// ---- JWT bearer flow → access_token Google ----

function b64url(buf: Buffer | string): string {
  return Buffer.from(buf).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
}

// Token cache in-process per la vita della function instance (Vercel Fluid
// Compute riusa istanze, quindi paga senso); fallback a 1h TTL per sicurezza.
const _tokenCache = new Map<string, { token: string; exp: number }>();

export async function accessToken(scope: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const cached = _tokenCache.get(scope);
  if (cached && cached.exp - now > 60) return cached.token;

  const s = sa();
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64url(JSON.stringify({
    iss: s.client_email,
    scope,
    aud: 'https://oauth2.googleapis.com/token',
    exp: now + 3600,
    iat: now,
  }));
  const signer = createSign('RSA-SHA256');
  signer.update(`${header}.${claim}`);
  const sig = b64url(signer.sign(s.private_key));
  const jwt = `${header}.${claim}.${sig}`;

  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt,
    }),
  });
  const j = (await r.json()) as { access_token?: string; expires_in?: number; error?: string; error_description?: string };
  if (!r.ok || !j.access_token) {
    throw new Error(`Token Google: ${j.error_description ?? j.error ?? r.status}`);
  }
  _tokenCache.set(scope, { token: j.access_token, exp: now + (j.expires_in ?? 3600) });
  return j.access_token;
}

// ---- Cache su KV con TTL ----

async function cached<T>(chiave: string, ttlSec: number, calcola: () => Promise<T>): Promise<T> {
  const r = kv();
  if (!r) return calcola();
  const hit = await r.get<T>(chiave);
  if (hit !== null && hit !== undefined) return hit;
  const valore = await calcola();
  await r.set(chiave, valore, { ex: ttlSec });
  return valore;
}

// ===== Diagnostica raw (usata da /admin/play-diag) =====
// Esporta primitive grezze sul bucket Play + freshness Reporting API per
// capire perché i CSV si fermano (es. SA senza permessi sui nuovi oggetti,
// path cambiati, file non aggiornati da Play).

export type DiagOggetto = { name: string; updated: string; size: string };

export async function listaOggettiInstalls(maxResults = 100): Promise<{ oggetti: DiagOggetto[]; errore?: string }> {
  const b = bucket();
  if (!b) return { oggetti: [], errore: 'PLAY_REPORTS_BUCKET non configurato' };
  try {
    const token = await accessToken('https://www.googleapis.com/auth/devstorage.read_only');
    const url = `https://storage.googleapis.com/storage/v1/b/${b}/o?prefix=stats/installs/&maxResults=${maxResults}`;
    const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    const j = (await r.json()) as { items?: Array<{ name: string; updated: string; size: string }>; error?: { message?: string } };
    if (!r.ok) return { oggetti: [], errore: `GCS ${r.status}: ${j.error?.message ?? 'unknown'}` };
    return { oggetti: (j.items ?? []).map((o) => ({ name: o.name, updated: o.updated, size: o.size })) };
  } catch (e: any) {
    return { oggetti: [], errore: e?.message ?? String(e) };
  }
}

export type DiagCsv = { obj: string; status: 'ok' | '404' | 'errore'; righe?: number; primoGiorno?: string; ultimoGiorno?: string; updated?: string; size?: string; errore?: string };

export async function ispezionaCsvMese(ym: string): Promise<DiagCsv> {
  const b = bucket();
  const p = pkg();
  const obj = `stats/installs/installs_${p}_${ym}_overview.csv`;
  if (!b) return { obj, status: 'errore', errore: 'PLAY_REPORTS_BUCKET non configurato' };
  try {
    const token = await accessToken('https://www.googleapis.com/auth/devstorage.read_only');
    // Metadata
    const mUrl = `https://storage.googleapis.com/storage/v1/b/${b}/o/${encodeURIComponent(obj)}`;
    const mr = await fetch(mUrl, { headers: { Authorization: `Bearer ${token}` } });
    if (mr.status === 404) return { obj, status: '404' };
    if (!mr.ok) return { obj, status: 'errore', errore: `metadata ${mr.status}` };
    const meta = (await mr.json()) as { updated?: string; size?: string };
    // Content
    const cUrl = `${mUrl}?alt=media`;
    const cr = await fetch(cUrl, { headers: { Authorization: `Bearer ${token}` } });
    const buf = Buffer.from(await cr.arrayBuffer());
    const txt = (buf[0] === 0xff && buf[1] === 0xfe) ? buf.subarray(2).toString('utf16le') : buf.toString('utf8');
    const righe = txt.split(/\r?\n/).filter((l) => l.trim());
    const dati = righe.slice(1);
    const primoGiorno = dati[0]?.split(',')[0]?.trim();
    const ultimoGiorno = dati.at(-1)?.split(',')[0]?.trim();
    return { obj, status: 'ok', righe: dati.length, primoGiorno, ultimoGiorno, updated: meta.updated, size: meta.size };
  } catch (e: any) {
    return { obj, status: 'errore', errore: e?.message ?? String(e) };
  }
}

export type DiagFreshness = { metricSet: string; status: number; freshness?: Freshness | null; errore?: string };

export async function freshnessReporting(metricSet: 'crashRateMetricSet' | 'anrRateMetricSet' | 'errorCountMetricSet'): Promise<DiagFreshness> {
  try {
    const token = await accessToken('https://www.googleapis.com/auth/playdeveloperreporting');
    const r = await fetch(`https://playdeveloperreporting.googleapis.com/v1beta1/apps/${pkg()}/${metricSet}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!r.ok) return { metricSet, status: r.status, errore: await r.text().then((t) => t.slice(0, 200)).catch(() => '') };
    const j = (await r.json()) as { freshnessInfo?: { freshnesses?: Array<{ aggregationPeriod?: string; latestEndTime?: Freshness }> } };
    const daily = j.freshnessInfo?.freshnesses?.find((f) => f.aggregationPeriod === 'DAILY');
    return { metricSet, status: r.status, freshness: daily?.latestEndTime ?? null };
  } catch (e: any) {
    return { metricSet, status: 0, errore: e?.message ?? String(e) };
  }
}

// Invalida la cache delle stats Play — utile per forzare il refresh dopo
// che la freshness Reporting API è avanzata o che il bucket è stato sbloccato.
export async function invalidaCachePlay(): Promise<void> {
  const r = kv();
  if (!r) return;
  await r.del('play:stabilita', 'play:uso');
}

// ===== Play Developer Reporting API =====

type ReportingRow = {
  startTime?: { year?: number; month?: number; day?: number };
  metrics?: Array<{ metric: string; decimalValue?: { value: string }; integerValue?: { value: string } }>;
};

type Freshness = { year: number; month: number; day: number };

async function getFreshnessDaily(metricSet: string, token: string): Promise<Freshness | null> {
  const r = await fetch(`https://playdeveloperreporting.googleapis.com/v1beta1/apps/${pkg()}/${metricSet}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!r.ok) return null;
  const j = (await r.json()) as { freshnessInfo?: { freshnesses?: Array<{ aggregationPeriod?: string; latestEndTime?: Freshness }> } };
  const daily = j.freshnessInfo?.freshnesses?.find((f) => f.aggregationPeriod === 'DAILY');
  return daily?.latestEndTime ?? null;
}

function shiftDays(f: Freshness, deltaDays: number): Freshness {
  const d = new Date(Date.UTC(f.year, f.month - 1, f.day));
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

async function queryMetricSet(metricSet: 'crashRateMetricSet' | 'anrRateMetricSet' | 'errorCountMetricSet', metrics: string[], days = 28): Promise<ReportingRow[]> {
  const token = await accessToken('https://www.googleapis.com/auth/playdeveloperreporting');
  // La Reporting API ha un ritardo (anche 2-3 giorni): leggo la massima
  // data disponibile dalla MetricSet stessa invece di assumere 'ieri'.
  const fresh = await getFreshnessDaily(metricSet, token);
  const today = new Date();
  const fallbackEnd: Freshness = (() => {
    const d = new Date(today); d.setUTCDate(today.getUTCDate() - 3);
    return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
  })();
  const end = fresh ?? fallbackEnd;
  const start = shiftDays(end, -(days - 1));
  const body = {
    timelineSpec: {
      aggregationPeriod: 'DAILY',
      startTime: { ...start, timeZone: { id: 'America/Los_Angeles' } },
      endTime: { ...end, timeZone: { id: 'America/Los_Angeles' } },
    },
    metrics,
    pageSize: days + 5,
  };
  const r = await fetch(`https://playdeveloperreporting.googleapis.com/v1beta1/apps/${pkg()}/${metricSet}:query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const j = (await r.json()) as { rows?: ReportingRow[]; error?: { message?: string } };
  if (!r.ok) throw new Error(`Reporting API ${metricSet}: ${j.error?.message ?? r.status}`);
  return j.rows ?? [];
}

export type StabilitaApp = {
  crashRate28gg: number | null;     // media percentuale (0-100)
  anrRate28gg: number | null;       // media percentuale (0-100)
  crashRateOggi: number | null;
  anrRateOggi: number | null;
  serieCrash: Array<{ giorno: string; valore: number }>;
  serieAnr: Array<{ giorno: string; valore: number }>;
};

function rowsAdSerie(rows: ReportingRow[], metric: string): Array<{ giorno: string; valore: number }> {
  return rows
    .map((r) => {
      const t = r.startTime;
      const m = r.metrics?.find((x) => x.metric === metric);
      const val = m?.decimalValue?.value ?? m?.integerValue?.value;
      if (!t?.year || !t?.month || !t?.day || val === undefined) return null;
      const giorno = `${t.year}-${String(t.month).padStart(2, '0')}-${String(t.day).padStart(2, '0')}`;
      return { giorno, valore: Number(val) * 100 }; // proporzione → percentuale
    })
    .filter((x): x is { giorno: string; valore: number } => x !== null);
}

function media(arr: number[]): number | null {
  if (!arr.length) return null;
  return arr.reduce((s, v) => s + v, 0) / arr.length;
}

export async function leggiStabilitaApp(): Promise<StabilitaApp> {
  return cached('play:stabilita', 6 * 3600, async () => {
    const [crashRows, anrRows] = await Promise.all([
      queryMetricSet('crashRateMetricSet', ['userPerceivedCrashRate'], 28),
      queryMetricSet('anrRateMetricSet', ['userPerceivedAnrRate'], 28),
    ]);
    const serieCrash = rowsAdSerie(crashRows, 'userPerceivedCrashRate');
    const serieAnr = rowsAdSerie(anrRows, 'userPerceivedAnrRate');
    return {
      crashRate28gg: media(serieCrash.map((r) => r.valore)),
      anrRate28gg: media(serieAnr.map((r) => r.valore)),
      crashRateOggi: serieCrash.at(-1)?.valore ?? null,
      anrRateOggi: serieAnr.at(-1)?.valore ?? null,
      serieCrash,
      serieAnr,
    };
  });
}

// ===== Cloud Storage bucket Play (CSV installs / acquisitions) =====
// Path tipici:
//   stats/installs/installs_<package>_<YYYYMM>_overview.csv
//   stats/store_performance/store_performance_<package>_<YYYYMM>_country.csv
//   stats/retained_installers/retained_installers_<package>_<YYYYMM>_overview.csv

export type UsoApp = {
  installazioniPerGiorno: Array<{ giorno: string; nuove: number; cumulative: number; disinstall: number }>;
  mau: number | null;             // utenti attivi mensili (ultimo dato disponibile)
  acquisizioni28gg: number;       // installazioni nette ultimi 28 giorni
  primeAperture28gg: number | null;
  // Ultimo giorno (YYYY-MM-DD) per cui Play ha pubblicato dati nel CSV.
  // Serve a mostrare la finestra effettiva nella dashboard e a segnalare
  // staleness se Play non aggiorna da troppi giorni.
  ultimoGiorno: string | null;
  // Giorni di ritardo del dato più recente rispetto a oggi (UTC).
  giorniRitardo: number | null;
  errore?: string;                // se il bucket non è ancora accessibile
};

function ymToString(d: Date): string {
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

async function fetchCsv(objectName: string): Promise<string | null> {
  const b = bucket();
  if (!b) throw new Error('PLAY_REPORTS_BUCKET non configurato');
  const token = await accessToken('https://www.googleapis.com/auth/devstorage.read_only');
  // Storage media download — gli oggetti Play sono salvati in UTF-16 LE con BOM,
  // quindi prendo come ArrayBuffer e decodifico esplicitamente.
  const url = `https://storage.googleapis.com/storage/v1/b/${b}/o/${encodeURIComponent(objectName)}?alt=media`;
  const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (r.status === 404) return null;
  if (!r.ok) {
    const err = await r.text();
    throw new Error(`GCS ${r.status}: ${err.slice(0, 200)}`);
  }
  const buf = Buffer.from(await r.arrayBuffer());
  // I CSV Play sono UTF-16 LE con BOM FF FE
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return buf.subarray(2).toString('utf16le');
  }
  return buf.toString('utf8');
}

function parseCsv(testo: string): Array<Record<string, string>> {
  const righe = testo.split(/\r?\n/).filter((r) => r.trim().length);
  if (!righe.length) return [];
  const header = righe[0].split(',').map((h) => h.trim());
  return righe.slice(1).map((r) => {
    const cols = r.split(',');
    return Object.fromEntries(header.map((h, i) => [h, (cols[i] ?? '').trim()]));
  });
}

export async function leggiUsoApp(): Promise<UsoApp> {
  return cached('play:uso', 6 * 3600, async () => {
    try {
      const oggi = new Date();
      const meseScorso = new Date(oggi); meseScorso.setUTCMonth(oggi.getUTCMonth() - 1);
      const p = pkg();

      // overview installs degli ultimi due mesi (corrente + precedente per coprire 28gg a cavallo)
      const [csvCurr, csvPrev] = await Promise.all([
        fetchCsv(`stats/installs/installs_${p}_${ymToString(oggi)}_overview.csv`),
        fetchCsv(`stats/installs/installs_${p}_${ymToString(meseScorso)}_overview.csv`),
      ]);

      type Riga = { giorno: string; nuove: number; cumulative: number; disinstall: number };
      const righe: Riga[] = [];
      const ingest = (csv: string | null) => {
        if (!csv) return;
        for (const r of parseCsv(csv)) {
          const giorno = r['Date'] ?? r['Data'];
          const cumulative = Number(r['Cumulative User Installers'] ?? r['Cumulative Device Installs'] ?? 0);
          const nuove = Number(r['Daily User Installers'] ?? r['Daily Device Installs'] ?? 0);
          const disinstall = Number(r['Daily User Uninstalls'] ?? r['Daily Device Uninstalls'] ?? 0);
          if (giorno) righe.push({ giorno, nuove, cumulative, disinstall });
        }
      };
      ingest(csvPrev);
      ingest(csvCurr);
      righe.sort((a, b) => a.giorno.localeCompare(b.giorno));

      // ultimi 28 giorni
      const ultimi28 = righe.slice(-28);
      const acquisizioni28gg = ultimi28.reduce((s, r) => s + (r.nuove - r.disinstall), 0);
      const ultimoGiorno = ultimi28.at(-1)?.giorno ?? null;
      const giorniRitardo = ultimoGiorno
        ? Math.floor(
            (Date.UTC(
              new Date().getUTCFullYear(),
              new Date().getUTCMonth(),
              new Date().getUTCDate(),
            ) -
              Date.UTC(
                Number(ultimoGiorno.slice(0, 4)),
                Number(ultimoGiorno.slice(5, 7)) - 1,
                Number(ultimoGiorno.slice(8, 10)),
              )) /
              86_400_000,
          )
        : null;

      return {
        installazioniPerGiorno: ultimi28,
        mau: null, // TODO: leggere da retained_installers CSV o equivalente
        acquisizioni28gg,
        primeAperture28gg: null, // TODO: store_performance CSV
        ultimoGiorno,
        giorniRitardo,
      };
    } catch (e: any) {
      return {
        installazioniPerGiorno: [],
        mau: null,
        acquisizioni28gg: 0,
        primeAperture28gg: null,
        ultimoGiorno: null,
        giorniRitardo: null,
        errore: e?.message ?? String(e),
      };
    }
  });
}

// ===== Analisi installazioni per dimensione (usata da /admin/play-diag) =====

// Parser CSV con supporto ai campi tra virgolette (nomi dispositivo e testi
// delle recensioni possono contenere virgole e a capo).
function parseCsvQuoted(testo: string): Array<Record<string, string>> {
  const righe: string[][] = [];
  let campo = '';
  let riga: string[] = [];
  let inQuote = false;
  for (let i = 0; i < testo.length; i++) {
    const c = testo[i];
    if (inQuote) {
      if (c === '"' && testo[i + 1] === '"') { campo += '"'; i++; }
      else if (c === '"') inQuote = false;
      else campo += c;
    } else if (c === '"') inQuote = true;
    else if (c === ',') { riga.push(campo); campo = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && testo[i + 1] === '\n') i++;
      riga.push(campo); campo = '';
      if (riga.some((x) => x.trim())) righe.push(riga);
      riga = [];
    } else campo += c;
  }
  riga.push(campo);
  if (riga.some((x) => x.trim())) righe.push(riga);
  if (!righe.length) return [];
  const header = righe[0].map((h) => h.trim());
  return righe.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, (r[i] ?? '').trim()])));
}

function ultimiMesi(n: number): string[] {
  const out: string[] = [];
  const d = new Date();
  d.setUTCDate(1);
  for (let i = 0; i < n; i++) {
    out.unshift(ymToString(d));
    d.setUTCMonth(d.getUTCMonth() - 1);
  }
  return out;
}

const num = (v: string | undefined) => (v ? Number(v) || 0 : 0);

export type RigaDimensione = { valore: string; installazioni: number; disinstallazioni: number };
export type AnalisiDimensione = { dimensione: string; righe: RigaDimensione[]; colonna?: string; errore?: string };

export async function installsPerDimensione(
  dimensione: 'app_version' | 'device' | 'country' | 'os_version' | 'language' | 'carrier',
  mesi = 2,
): Promise<AnalisiDimensione> {
  try {
    const p = pkg();
    const csvs = await Promise.all(
      ultimiMesi(mesi).map((ym) => fetchCsv(`stats/installs/installs_${p}_${ym}_${dimensione}.csv`)),
    );
    const mappa = new Map<string, RigaDimensione>();
    let colonna: string | undefined;
    for (const csv of csvs) {
      if (!csv) continue;
      const righe = parseCsvQuoted(csv);
      if (!righe.length) continue;
      // La colonna della dimensione è quella dopo "Date" e "Package Name".
      colonna = Object.keys(righe[0])[2];
      for (const r of righe) {
        const chiave = r[colonna!] || '(n/d)';
        const acc = mappa.get(chiave) ?? { valore: chiave, installazioni: 0, disinstallazioni: 0 };
        acc.installazioni += num(r['Daily User Installs'] ?? r['Daily Device Installs']);
        acc.disinstallazioni += num(r['Daily User Uninstalls'] ?? r['Daily Device Uninstalls']);
        mappa.set(chiave, acc);
      }
    }
    const righe = [...mappa.values()]
      .filter((r) => r.installazioni || r.disinstallazioni)
      .sort((a, b) => b.disinstallazioni + b.installazioni - (a.disinstallazioni + a.installazioni));
    return { dimensione, colonna, righe };
  } catch (e: any) {
    return { dimensione, righe: [], errore: e?.message ?? String(e) };
  }
}

export type GiornoOverview = { giorno: string; installazioni: number; disinstallazioni: number; aggiornamenti: number; attivi: number };

export async function overviewGiornaliera(mesi = 2): Promise<{ giorni: GiornoOverview[]; colonne: string[]; errore?: string }> {
  try {
    const p = pkg();
    const csvs = await Promise.all(
      ultimiMesi(mesi).map((ym) => fetchCsv(`stats/installs/installs_${p}_${ym}_overview.csv`)),
    );
    const giorni: GiornoOverview[] = [];
    let colonne: string[] = [];
    for (const csv of csvs) {
      if (!csv) continue;
      const righe = parseCsvQuoted(csv);
      if (righe.length) colonne = Object.keys(righe[0]);
      for (const r of righe) {
        giorni.push({
          giorno: r['Date'] ?? '',
          installazioni: num(r['Daily User Installs'] ?? r['Daily Device Installs']),
          disinstallazioni: num(r['Daily User Uninstalls'] ?? r['Daily Device Uninstalls']),
          aggiornamenti: num(r['Daily Device Upgrades'] ?? r['Update events']),
          attivi: num(r['Active Device Installs'] ?? r['Total User Installs']),
        });
      }
    }
    return { giorni: giorni.sort((a, b) => a.giorno.localeCompare(b.giorno)), colonne };
  } catch (e: any) {
    return { giorni: [], colonne: [], errore: e?.message ?? String(e) };
  }
}

export type Recensione = { data: string; stelle: number; testo: string; versione: string; dispositivo: string; lingua: string };

// Recensioni dal bucket (reviews/reviews_<pkg>_<YYYYMM>.csv), più recenti prima.
export async function recensioniRecenti(mesi = 6): Promise<{ recensioni: Recensione[]; errore?: string }> {
  try {
    const p = pkg();
    const csvs = await Promise.all(ultimiMesi(mesi).map((ym) => fetchCsv(`reviews/reviews_${p}_${ym}.csv`)));
    const recensioni: Recensione[] = [];
    for (const csv of csvs) {
      if (!csv) continue;
      for (const r of parseCsvQuoted(csv)) {
        recensioni.push({
          data: r['Review Submit Date and Time'] ?? r['Review Last Update Date and Time'] ?? '',
          stelle: num(r['Star Rating']),
          testo: [r['Review Title'], r['Review Text']].filter(Boolean).join(' — '),
          versione: r['App Version Name'] || r['App Version Code'] || '',
          dispositivo: r['Device'] ?? '',
          lingua: r['Reviewer Language'] ?? '',
        });
      }
    }
    return { recensioni: recensioni.sort((a, b) => b.data.localeCompare(a.data)) };
  } catch (e: any) {
    return { recensioni: [], errore: e?.message ?? String(e) };
  }
}

// ===== Diagnostica raw query vitals (usata da /admin/play-diag) =====
// Mostra quante righe restituisce davvero la Reporting API per la finestra
// dei 28 giorni: 0 righe con status 200 = Play non pubblica le metriche
// (tipicamente per pochi utenti), non un errore del nostro codice.
export type DiagQueryVitals = { metricSet: string; righe: number; primo?: string; ultimo?: string; errore?: string };

export async function diagQueryVitals(
  metricSet: 'crashRateMetricSet' | 'anrRateMetricSet',
  metric: string,
): Promise<DiagQueryVitals> {
  try {
    const rows = await queryMetricSet(metricSet, [metric], 28);
    const serie = rowsAdSerie(rows, metric);
    return { metricSet, righe: rows.length, primo: serie[0]?.giorno, ultimo: serie.at(-1)?.giorno };
  } catch (e: any) {
    return { metricSet, righe: 0, errore: e?.message ?? String(e) };
  }
}
