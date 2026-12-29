// Holt Schritte, Schlaf und Puls über die Withings-Schnittstelle.
// POST nur mit angemeldetem Nutzer: { action: "start", id, secret, back } | { action: "sync", today } | { action: "disconnect" }
// GET ist die Rückkehr von der Anmeldung bei Withings, zugeordnet über den einmaligen Wert state.
// Zugangsdaten stehen in health_connections und verlassen den Server nur in Richtung Withings.
const WITHINGS = "https://wbsapi.withings.net";
const DB = Deno.env.get("SUPABASE_URL") + "/rest/v1/";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const CALLBACK = Deno.env.get("SUPABASE_URL") + "/functions/v1/withings-sync"; // muss genau so bei Withings eingetragen sein
const FIRST_DAYS = 365; // so weit reicht der erste Abruf zurück
const OVERLAP_DAYS = 14; // Geräte übertragen manchmal verspätet, deshalb die letzten Tage immer neu holen
const SPAN = 90; // Tage je Abruf
const PAUSE_MS = 10 * 60e3; // häufiger soll laut Withings nicht abgefragt werden
const STATE_MS = 30 * 60e3; // so lange gilt eine begonnene Anmeldung

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

class WithingsError extends Error {
  constructor(public status: number, public http = 200) { super("Withings " + (http === 200 ? "Status " + status : "HTTP " + http)); }
}
type Row = { kind: string; id: string; day: string; data: Record<string, unknown>; raw: unknown };
type Secrets = { id: string; secret: string; back: string; state?: string | null; stateAt?: number; access?: string; accessUntil?: number; refresh?: string };

async function userId(req: Request): Promise<string | null> {
  const authorization = req.headers.get("Authorization");
  if (!authorization) return null;
  const res = await fetch(Deno.env.get("SUPABASE_URL") + "/auth/v1/user", {
    headers: { Authorization: authorization, apikey: Deno.env.get("SUPABASE_ANON_KEY") ?? "" },
  });
  const user = await res.json().catch(() => null);
  return res.ok && user?.id ? user.id : null;
}

async function db(method: string, path: string, body?: unknown, prefer = "return=minimal") {
  const res = await fetch(DB + path, {
    method,
    headers: { apikey: SERVICE_KEY, Authorization: "Bearer " + SERVICE_KEY, "Content-Type": "application/json", Prefer: prefer },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error("Datenbank " + res.status + " " + (await res.text()));
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

// Withings antwortet auch bei Fehlern mit HTTP 200, entscheidend ist status im Inhalt.
async function withings(path: string, params: Record<string, string>, access?: string) {
  const res = await fetch(WITHINGS + path, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", ...(access ? { Authorization: "Bearer " + access } : {}) },
    body: new URLSearchParams(params).toString(),
  });
  const answer = await res.json().catch(() => null);
  if (!res.ok || !answer) throw new WithingsError(-1, res.ok ? 502 : res.status);
  if (answer.status !== 0) throw new WithingsError(answer.status);
  return answer.body ?? {};
}

// Holt mit Code oder Refresh-Token neue Zugangsdaten. Withings tauscht das Refresh-Token jedes Mal aus.
async function newTokens(s: Secrets, grant: Record<string, string>): Promise<Secrets> {
  const body = await withings("/v2/oauth2", { action: "requesttoken", client_id: s.id, client_secret: s.secret, ...grant });
  if (!body.access_token || !body.refresh_token) throw new Error("Withings: Antwort ohne Zugangsdaten");
  return { ...s, state: null, access: body.access_token, refresh: body.refresh_token, accessUntil: Date.now() + (Number(body.expires_in) || 10800) * 1000 };
}

const plusDays = (day: string, n: number) => {
  const d = new Date(day + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

// Erste Zahl unter mehreren möglichen Feldnamen. "a.b" greift in verschachtelte Objekte.
function num(o: any, ...paths: string[]): number | null {
  for (const path of paths) {
    const v = path.split(".").reduce((x, k) => x?.[k], o);
    if (typeof v === "number" && isFinite(v)) return v;
  }
  return null;
}

async function save(user: string, rows: Row[]) {
  // Doppelte Schlüssel in einem Schwung lehnt die Datenbank ab.
  const unique = [...new Map(rows.map((r) => [r.kind + r.id, { user_id: user, ...r }])).values()];
  for (let i = 0; i < unique.length; i += 500) {
    await db("POST", "health_data?on_conflict=user_id,kind,id", unique.slice(i, i + 500), "resolution=merge-duplicates,return=minimal");
  }
}

// Withings liefert lange Listen seitenweise.
async function pages(path: string, params: Record<string, string>, access: string, list: string): Promise<any[]> {
  const all: any[] = [];
  let offset = "";
  for (let page = 0; page < 50; page++) {
    const body = await withings(path, { ...params, ...(offset ? { offset } : {}) }, access);
    all.push(...(body[list] ?? []));
    if (!body.more || !body.offset || String(body.offset) === offset) break;
    offset = String(body.offset);
  }
  return all;
}

const isDay = (v: unknown) => /^\d{4}-\d\d-\d\d$/.test(String(v));

function dayRow(a: any): Row | null {
  if (!isDay(a?.date)) return null;
  const steps = num(a, "steps"), pulse = num(a, "hr_average");
  return steps || pulse ? { kind: "day", id: a.date, day: a.date, data: { steps: steps || null, pulse: pulse || null }, raw: a } : null;
}

function sleepRow(n: any): Row | null {
  if (!isDay(n?.date)) return null;
  const d = n.data ?? {}, deep = num(d, "deepsleepduration"), light = num(d, "lightsleepduration"), rem = num(d, "remsleepduration");
  const seconds = num(d, "total_sleep_time", "asleepduration") || (deep ?? 0) + (light ?? 0) + (rem ?? 0);
  return seconds ? {
    kind: "sleep", id: n.date, day: n.date, raw: n,
    data: { seconds, deep, light, rem, pulse: num(d, "hr_average") || null, pulseMin: num(d, "hr_min") || null, score: num(d, "sleep_score") },
  } : null;
}

async function syncAll(user: string, access: string, from: string, today: string) {
  for (let end = today; end >= from; end = plusDays(end, -SPAN)) {
    const start = plusDays(end, 1 - SPAN) > from ? plusDays(end, 1 - SPAN) : from;
    const range = { startdateymd: start, enddateymd: end };
    const days = await pages("/v2/measure", { action: "getactivity", ...range, data_fields: "steps,hr_average,hr_min,hr_max" }, access, "activities");
    await save(user, days.map(dayRow).filter((r): r is Row => r !== null));
    const nights = await pages("/v2/sleep", { action: "getsummary", ...range, data_fields: "total_sleep_time,asleepduration,deepsleepduration,lightsleepduration,remsleepduration,hr_average,hr_min,sleep_score" }, access, "series");
    // Kommen für einen Tag mehrere Einträge, etwa ein Mittagsschlaf oder ein zweites Gerät, zählt der längste.
    const best = new Map<string, Row>();
    for (const n of nights) {
      const row = sleepRow(n), known = row && best.get(row.day);
      if (row && (!known || (row.data.seconds as number) > (known.data.seconds as number))) best.set(row.day, row);
    }
    await save(user, [...best.values()]);
  }
}

const redirect = (back: string, result: string) => {
  const url = new URL(back);
  url.searchParams.set("withings", result);
  return new Response(null, { status: 302, headers: { Location: url.toString(), "Cache-Control": "no-store" } });
};

// Der Code von Withings gilt nur 30 Sekunden, deshalb wird er hier sofort eingelöst.
async function finishLogin(url: URL): Promise<Response> {
  const state = url.searchParams.get("state") ?? "", code = url.searchParams.get("code");
  // Withings ruft die Adresse beim Anlegen der Anwendung ohne Werte auf und erwartet eine normale Antwort.
  if (!/^[0-9a-f-]{36}$/.test(state)) return new Response("ok");
  const [row] = await db("GET", "health_connections?source=eq.withings&select=user_id,secrets&secrets->>state=eq." + state);
  if (!row || Date.now() - (row.secrets.stateAt ?? 0) > STATE_MS) return new Response("Diese Anmeldung ist abgelaufen. Bitte starte sie in der App noch einmal.", { status: 400, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const mine = "health_connections?source=eq.withings&user_id=eq." + row.user_id;
  if (!code) return redirect(row.secrets.back, "abgebrochen");
  try {
    const secrets = await newTokens(row.secrets, { grant_type: "authorization_code", code, redirect_uri: CALLBACK });
    await db("PATCH", mine, { secrets, key_error: false, connected_at: new Date().toISOString() });
    return redirect(row.secrets.back, "ok");
  } catch (e) {
    console.error("Anmeldung: " + (e instanceof Error ? e.message : e));
    return redirect(row.secrets.back, "fehler");
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    if (req.method === "HEAD") return new Response(null);
    if (req.method === "GET") return await finishLogin(new URL(req.url));
    if (req.method !== "POST") return json({ error: "method" }, 405);
    const user = await userId(req);
    // Auch ein Testaufruf von Withings per POST soll nicht als Fehler gelten, bekommt aber nichts zu sehen.
    if (!user) return json({ error: "auth" }, req.headers.get("Authorization") ? 401 : 200);
    const body = await req.json().catch(() => null);
    const mine = "health_connections?source=eq.withings&user_id=eq." + user;

    if (body?.action === "disconnect") {
      await db("DELETE", mine);
      await db("DELETE", "health_data?kind=in.(day,sleep)&user_id=eq." + user);
      return json({ ok: true });
    }

    if (body?.action === "start") {
      const [known] = await db("GET", mine + "&select=secrets");
      const id = String(body.id ?? "").trim() || known?.secrets.id, secret = String(body.secret ?? "").trim() || known?.secrets.secret;
      const back = String(body.back ?? "");
      if (!id || !secret || !/^[\x21-\x7e]{8,200}$/.test(id) || !/^[\x21-\x7e]{8,200}$/.test(secret)) return json({ error: "key" });
      if (!/^https:\/\//.test(back)) return json({ error: "back" }, 400);
      const state = crypto.randomUUID();
      const secrets: Secrets = { ...(known?.secrets.id === id ? known.secrets : {}), id, secret, back, state, stateAt: Date.now() };
      await db("POST", "health_connections?on_conflict=user_id,source", { user_id: user, source: "withings", secrets, ...(secrets.refresh ? {} : { connected_at: null }) }, "resolution=merge-duplicates,return=minimal");
      const query = new URLSearchParams({ response_type: "code", client_id: id, scope: "user.activity", redirect_uri: CALLBACK, state });
      return json({ ok: true, url: "https://account.withings.com/oauth2_user/authorize2?" + query });
    }

    if (body?.action !== "sync") return json({ error: "action" }, 400);
    const today = String(body.today ?? "");
    // Das Datum kommt vom Gerät, weil der Server die Zeitzone nicht kennt. Mehr als einen Tag darf es nicht abweichen.
    if (!isDay(today) || Math.abs(Date.parse(today) - Date.now()) > 2 * 864e5) return json({ error: "date" }, 400);
    const [connection] = await db("GET", mine + "&select=secrets,synced_to,synced_at");
    if (!connection?.secrets.refresh) return json({ error: "none" });
    if (connection.synced_at && Date.now() - Date.parse(connection.synced_at) < PAUSE_MS) return json({ ok: true });

    let secrets: Secrets = connection.secrets;
    try {
      if (!secrets.access || (secrets.accessUntil ?? 0) < Date.now() + 5 * 60e3) {
        secrets = await newTokens(secrets, { grant_type: "refresh_token", refresh_token: secrets.refresh! });
        await db("PATCH", mine, { secrets });
      }
    } catch (e) {
      if (!(e instanceof WithingsError)) throw e;
      console.warn("Anmelden: " + e.message);
      if (e.status === 601) return json({ error: "limit" });
      if (e.http !== 200) return json({ error: "source" });
      await db("PATCH", mine, { key_error: true });
      return json({ error: "key" });
    }
    try {
      await syncAll(user, secrets.access!, connection.synced_to ? plusDays(connection.synced_to, -OVERLAP_DAYS) : plusDays(today, 1 - FIRST_DAYS), today);
    } catch (e) {
      if (!(e instanceof WithingsError)) throw e;
      console.error("Abruf: " + e.message);
      if (e.status === 401) { await db("PATCH", mine, { key_error: true }); return json({ error: "key" }); }
      return json({ error: e.status === 601 ? "limit" : "source" });
    }
    await db("PATCH", mine, { synced_to: today, synced_at: new Date().toISOString(), key_error: false });
    return json({ ok: true });
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    return json({ error: "server" }, 500);
  }
});
