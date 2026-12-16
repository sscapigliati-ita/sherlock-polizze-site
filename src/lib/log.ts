import { Redis } from '@upstash/redis';

function envVar(name: string): string | undefined {
  return (
    (import.meta.env as Record<string, string | undefined>)[name] ?? process.env[name] ?? undefined
  );
}

function urlRedis(): string | undefined {
  return envVar('UPSTASH_REDIS_REST_URL') ?? envVar('KV_REST_API_URL');
}

function tokenRedis(): string | undefined {
  return envVar('UPSTASH_REDIS_REST_TOKEN') ?? envVar('KV_REST_API_TOKEN');
}

let _kv: Redis | null = null;
function kv(): Redis {
  if (!_kv) {
    const url = urlRedis();
    const token = tokenRedis();
    if (!url || !token) throw new Error('Upstash/KV non configurato');
    _kv = new Redis({ url, token });
  }
  return _kv;
}

export type EventoAPI = {
  ts: string; // ISO timestamp
  tipo: 'analizza' | 'lettera' | 'compara';
  esito: 'ok' | 'errore' | 'bloccato';
  errore?: string;
  requestId: string;
  ip: string;
  ms: number;
  // Codice Pro inviato dall'app (header x-pro-code), solo se esiste nel KV.
  // Serve alla dashboard admin per risalire all'email dell'abbonato.
  // Assente per gli utenti gratuiti.
  codicePro?: string;
};

// Per gli utenti senza codice Pro la dashboard mostra solo una parte dell'IP:
// basta a distinguere richieste diverse senza esporre l'indirizzo completo.
export function mascheraIp(ip: string): string {
  if (!ip || ip === 'unknown') return 'IP sconosciuto';
  if (ip.includes(':')) return ip.split(':').slice(0, 3).join(':') + ':…';
  const p = ip.split('.');
  return p.length === 4 ? `${p[0]}.${p[1]}.x.x` : ip;
}

function kvOn(): boolean {
  return Boolean(urlRedis() && tokenRedis());
}

const fallbackLog: EventoAPI[] = [];

const LOG_KEY = 'log:api';
const LOG_MAX = 500;

// YYYY-MM-DD nel fuso Europe/Rome — allineato con la dashboard, che usa
// timeZone: 'Europe/Rome' per stampare i timestamp degli eventi. Usare UTC
// qui creerebbe disallineamenti per eventi tra mezzanotte e le 02:00 italiane.
function dateKey(d: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Rome',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

export async function loggaEvento(ev: EventoAPI): Promise<void> {
  if (!kvOn()) {
    fallbackLog.unshift(ev);
    if (fallbackLog.length > LOG_MAX) fallbackLog.length = LOG_MAX;
    return;
  }

  // Tutto in una sola pipeline atomica (1 round-trip HTTP a Upstash). Importante
  // per evitare scritture parziali quando l'invocazione serverless viene sospesa
  // dopo la response — pattern già osservato come 'eventi nel log ma counter
  // non incrementato'.
  const r = kv();
  const g = dateKey(new Date(ev.ts));
  const p = r.pipeline();
  p.lpush(LOG_KEY, JSON.stringify(ev));
  p.ltrim(LOG_KEY, 0, LOG_MAX - 1);
  p.incr(`count:${ev.tipo}:${g}`);
  p.incr(`count:${ev.tipo}:total`);
  if (ev.esito === 'errore') {
    // Counter aggregato (storico, mantenuto per back-compat con vecchie letture).
    p.incr(`count:errore:${g}`);
    p.incr(`count:errore:total`);
    // Counter per-tipo: introdotti per separare errori analizza vs lettera
    // nella dashboard. Pre-esistenti partono da 0; la differenza vs aggregato
    // rappresenta gli errori prima dello split.
    p.incr(`count:errore:${ev.tipo}:${g}`);
    p.incr(`count:errore:${ev.tipo}:total`);
  }
  if (ev.esito === 'bloccato') {
    p.incr(`count:bloccato:${g}`);
    p.incr(`count:bloccato:total`);
    p.incr(`count:bloccato:${ev.tipo}:${g}`);
    p.incr(`count:bloccato:${ev.tipo}:total`);
  }
  await p.exec();
}

export async function leggiUltimiEventi(limit = 50): Promise<EventoAPI[]> {
  if (!kvOn()) return fallbackLog.slice(0, limit);
  const righe = await kv().lrange<string>(LOG_KEY, 0, limit - 1);
  return righe
    .map((r) => {
      try {
        return typeof r === 'string' ? (JSON.parse(r) as EventoAPI) : (r as unknown as EventoAPI);
      } catch {
        return null;
      }
    })
    .filter((x): x is EventoAPI => x !== null);
}

export type StatsAPI = {
  analisiTotali: number;
  analisiOggi: number;
  lettereTotali: number;
  lettereOggi: number;
  comparaTotali: number;
  comparaOggi: number;
  // Aggregato storico (analizza + lettera + compara) — mantenuto per back-compat.
  erroriTotali: number;
  bloccatiTotali: number;
  // Per-tipo (disponibili dal deploy che ha introdotto lo split: pre-esistenti
  // contati solo come aggregato).
  erroriAnalizzaTotali: number;
  erroriLetteraTotali: number;
  erroriComparaTotali: number;
  bloccatiAnalizzaTotali: number;
  bloccatiLetteraTotali: number;
  bloccatiComparaTotali: number;
  perGiorno: Array<{ giorno: string; analisi: number; lettere: number; errori: number }>;
};

export async function leggiStats(giorniSerie = 7): Promise<StatsAPI> {
  const oggi = dateKey(new Date());

  if (!kvOn()) {
    const tot = (tipo: 'analizza' | 'lettera' | 'compara') => fallbackLog.filter((e) => e.tipo === tipo).length;
    const totOggi = (tipo: 'analizza' | 'lettera' | 'compara') =>
      fallbackLog.filter((e) => e.tipo === tipo && dateKey(new Date(e.ts)) === oggi).length;
    const errs = fallbackLog.filter((e) => e.esito === 'errore').length;
    const blocs = fallbackLog.filter((e) => e.esito === 'bloccato').length;
    const errsTipo = (tipo: 'analizza' | 'lettera' | 'compara') =>
      fallbackLog.filter((e) => e.esito === 'errore' && e.tipo === tipo).length;
    const blocsTipo = (tipo: 'analizza' | 'lettera' | 'compara') =>
      fallbackLog.filter((e) => e.esito === 'bloccato' && e.tipo === tipo).length;
    return {
      analisiTotali: tot('analizza'),
      analisiOggi: totOggi('analizza'),
      lettereTotali: tot('lettera'),
      lettereOggi: totOggi('lettera'),
      comparaTotali: tot('compara'),
      comparaOggi: totOggi('compara'),
      erroriTotali: errs,
      bloccatiTotali: blocs,
      erroriAnalizzaTotali: errsTipo('analizza'),
      erroriLetteraTotali: errsTipo('lettera'),
      erroriComparaTotali: errsTipo('compara'),
      bloccatiAnalizzaTotali: blocsTipo('analizza'),
      bloccatiLetteraTotali: blocsTipo('lettera'),
      bloccatiComparaTotali: blocsTipo('compara'),
      perGiorno: serieGiorni(fallbackLog, giorniSerie),
    };
  }

  const r = kv();
  const [
    analisiT, analisiO, lettereT, lettereO,
    erroriT, bloccatiT,
    erroriAnalizzaT, erroriLetteraT,
    bloccatiAnalizzaT, bloccatiLetteraT,
    comparaT, comparaO,
    erroriComparaT, bloccatiComparaT,
  ] = await Promise.all([
    r.get<number>('count:analizza:total'),
    r.get<number>(`count:analizza:${oggi}`),
    r.get<number>('count:lettera:total'),
    r.get<number>(`count:lettera:${oggi}`),
    r.get<number>('count:errore:total'),
    r.get<number>('count:bloccato:total'),
    r.get<number>('count:errore:analizza:total'),
    r.get<number>('count:errore:lettera:total'),
    r.get<number>('count:bloccato:analizza:total'),
    r.get<number>('count:bloccato:lettera:total'),
    r.get<number>('count:compara:total'),
    r.get<number>(`count:compara:${oggi}`),
    r.get<number>('count:errore:compara:total'),
    r.get<number>('count:bloccato:compara:total'),
  ]);

  const giorni = ultimiGiorni(oggi, giorniSerie);
  // Una sola MGET per tutta la serie (3 counter x N giorni) invece di 2N GET.
  const chiavi = giorni.flatMap((g) => [`count:analizza:${g}`, `count:lettera:${g}`, `count:errore:${g}`]);
  const valori = await r.mget<(number | null)[]>(...chiavi);
  const perGiornoRaw = giorni.map((g, i) => ({
    giorno: g,
    analisi: Number(valori[i * 3] ?? 0),
    lettere: Number(valori[i * 3 + 1] ?? 0),
    errori: Number(valori[i * 3 + 2] ?? 0),
  }));

  return {
    analisiTotali: analisiT ?? 0,
    analisiOggi: analisiO ?? 0,
    lettereTotali: lettereT ?? 0,
    lettereOggi: lettereO ?? 0,
    comparaTotali: comparaT ?? 0,
    comparaOggi: comparaO ?? 0,
    erroriTotali: erroriT ?? 0,
    bloccatiTotali: bloccatiT ?? 0,
    erroriAnalizzaTotali: erroriAnalizzaT ?? 0,
    erroriLetteraTotali: erroriLetteraT ?? 0,
    erroriComparaTotali: erroriComparaT ?? 0,
    bloccatiAnalizzaTotali: bloccatiAnalizzaT ?? 0,
    bloccatiLetteraTotali: bloccatiLetteraT ?? 0,
    bloccatiComparaTotali: bloccatiComparaT ?? 0,
    perGiorno: perGiornoRaw,
  };
}

// Ancoro a mezzogiorno UTC per evitare scivolamenti di giorno dovuti al DST
// o all'offset Europe/Rome quando l'invocazione cade vicino a mezzanotte.
function ultimiGiorni(oggi: string, n: number): string[] {
  const ancora = new Date(`${oggi}T12:00:00Z`);
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(ancora);
    d.setUTCDate(d.getUTCDate() - i);
    out.push(dateKey(d));
  }
  return out;
}

function serieGiorni(eventi: EventoAPI[], n: number): StatsAPI['perGiorno'] {
  return ultimiGiorni(dateKey(new Date()), n).map((g) => {
    const giorno = eventi.filter((e) => dateKey(new Date(e.ts)) === g);
    return {
      giorno: g,
      analisi: giorno.filter((e) => e.tipo === 'analizza').length,
      lettere: giorno.filter((e) => e.tipo === 'lettera').length,
      errori: giorno.filter((e) => e.esito === 'errore').length,
    };
  });
}

export function nuovoRequestId(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

export function estraiIp(request: Request): string {
  const h = request.headers;
  return (
    h.get('x-real-ip') ??
    h.get('x-vercel-forwarded-for') ??
    (h.get('x-forwarded-for') ?? '').split(',')[0].trim() ??
    'unknown'
  );
}
