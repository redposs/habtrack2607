// Holt Aktivitäten, Schlaf, HRV, Schritte und Stress über Garmins persönliche Schnittstelle.
// Aufruf nur mit angemeldetem Nutzer: { action: "connect", key } | { action: "sync", today } | { action: "disconnect" }
// Der Garmin-Schlüssel steht in health_connections und verlässt den Server nur in Richtung Garmin.
const GARMIN = "https://personal.connectapi.garmin.com";
const DB = Deno.env.get("SUPABASE_URL") + "/rest/v1/";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const FIRST_DAYS = 365; // so weit reicht der erste Abruf bei Tageswerten zurück, Aktivitäten kommen alle
const OVERLAP_DAYS = 14; // Uhren übertragen manchmal verspätet, deshalb die letzten Tage immer neu holen
const PAGE = 100;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

class GarminError extends Error {
  constructor(public status: number) { super("Garmin " + status); }
}
type Row = { kind: string; id: string; day: string; data: Record<string, unknown>; raw: unknown };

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

async function garminToken(key: string): Promise<string> {
  const res = await fetch(GARMIN + "/personalapitoken-service/personal-api/personal-api-key/token", {
    method: "POST",
    headers: { Accept: "*/*", Authorization: "ApiKey " + key },
  });
  const text = (await res.text()).trim();
  if (!res.ok) throw new GarminError(res.status);
  return text;
}

async function garmin(token: string, path: string) {
  const res = await fetch(GARMIN + path, { headers: { Accept: "application/json", Authorization: "Bearer " + token } });
  const text = await res.text();
  if (!res.ok) throw new GarminError(res.status);
  return text ? JSON.parse(text) : null;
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

// Garmin verpackt Tageslisten unterschiedlich, gesucht ist immer die Liste mit calendarDate.
function dayList(v: any): any[] {
  if (Array.isArray(v)) return v.some((x) => x?.calendarDate) ? v.filter((x) => x?.calendarDate) : v.flatMap(dayList);
  return v && typeof v === "object" ? Object.values(v).flatMap(dayList) : [];
}

function sportOf(type: string): string {
  if (/(^|_)run(ning)?($|_)/.test(type)) return "run";
  if (/(cycling|biking|_ride$|bmx|cyclocross)/.test(type) && !/motor/.test(type)) return "ride";
  return "other";
}

function activityRow(a: any): Row | null {
  const day = String(a?.startTimeLocal ?? "").slice(0, 10);
  if (!a?.activityId || !/^\d{4}-\d\d-\d\d$/.test(day)) return null;
  const type = String(a.activityType?.typeKey ?? "other");
  return {
    kind: "activity", id: String(a.activityId), day, raw: a,
    data: {
      sport: sportOf(type), type, name: String(a.activityName ?? ""), start: String(a.startTimeLocal).slice(11, 16),
      meters: num(a, "distance"), seconds: num(a, "movingDuration", "duration"), heartRate: num(a, "averageHR"),
      climb: num(a, "elevationGain"),
    },
  };
}

// Tageswerte: Pfad, größter erlaubter Zeitraum je Abruf und die Felder für die App. null heißt kein Wert an dem Tag.
const DAILY: Record<string, { span: number; path: (a: string, b: string) => string; data: (d: any) => Record<string, unknown> | null }> = {
  sleep: {
    span: 28,
    path: (a, b) => `/sleep-service/sleep/dailySleepSummariesByDate?startDate=${a}&endDate=${b}`,
    data: (d) => {
      const seconds = num(d, "sleepTimeSeconds", "totalSleepSeconds", "values.sleepTimeSeconds", "values.totalSleepSeconds");
      return seconds ? {
        seconds, deep: num(d, "deepSleepSeconds", "values.deepSleepSeconds", "values.deepTime"), light: num(d, "lightSleepSeconds", "values.lightSleepSeconds", "values.lightTime"),
        rem: num(d, "remSleepSeconds", "values.remSleepSeconds", "values.remTime"), awake: num(d, "awakeSleepSeconds", "values.awakeSleepSeconds", "values.awakeTime"),
        score: num(d, "sleepScores.overall.value", "values.sleepScore"),
      } : null;
    },
  },
  hrv: {
    span: 28,
    path: (a, b) => `/hrv-service/hrv/daily/${a}/${b}`,
    data: (d) => { const value = num(d, "lastNightAvg"); return value ? { value } : null; },
  },
  steps: {
    span: 28,
    path: (a, b) => `/usersummary-service/stats/steps/daily/${a}/${b}`,
    data: (d) => { const value = num(d, "totalSteps", "steps", "values.totalSteps"); return value ? { value } : null; },
  },
  stress: {
    span: 28,
    path: (a, b) => `/usersummary-service/stats/stress/daily/${a}/${b}`,
    // Garmin meldet negative Werte, wenn an dem Tag nicht gemessen wurde.
    data: (d) => { const value = num(d, "values.overallStressLevel", "overallStressLevel", "avgStressLevel", "averageStressLevel"); return value && value > 0 ? { value } : null; },
  },
};

async function save(user: string, rows: Row[]) {
  // Doppelte Schlüssel in einem Schwung lehnt die Datenbank ab.
  const unique = [...new Map(rows.map((r) => [r.kind + r.id, { user_id: user, ...r }])).values()];
  for (let i = 0; i < unique.length; i += 500) {
    await db("POST", "health_data?on_conflict=user_id,kind,id", unique.slice(i, i + 500), "resolution=merge-duplicates,return=minimal");
  }
}

async function syncActivities(user: string, token: string, from: string | null) {
  const ids: string[] = [];
  for (let start = 0; ; start += PAGE) {
    const list = await garmin(token, `/activitylist-service/activities/search/activities?start=${start}&limit=${PAGE}` + (from ? `&startDate=${from}` : ""));
    if (!Array.isArray(list)) throw new Error("Aktivitäten: unerwartete Antwort");
    const rows = list.map(activityRow).filter((r): r is Row => r !== null);
    if (list.length && !rows.length) throw new Error("Aktivitäten: unbekannte Felder " + Object.keys(list[0]).slice(0, 40).join(","));
    await save(user, rows);
    ids.push(...rows.map((r) => r.id));
    if (list.length < PAGE) break;
  }
  // In Garmin gelöschte Aktivitäten auch hier entfernen.
  const known = await db("GET", `health_data?select=id&user_id=eq.${user}&kind=eq.activity` + (from ? `&day=gte.${from}` : "") + "&limit=1000");
  const gone = (known ?? []).map((r: any) => r.id).filter((id: string) => /^\d+$/.test(id) && !ids.includes(id));
  if (ids.length) for (let i = 0; i < gone.length; i += 100) {
    await db("DELETE", `health_data?user_id=eq.${user}&kind=eq.activity&id=in.(${gone.slice(i, i + 100).join(",")})`);
  }
}

async function syncDaily(user: string, token: string, kind: string, from: string, today: string) {
  const { span, path, data } = DAILY[kind];
  let days = 0, used = 0, fields = "";
  for (let end = today; end >= from; end = plusDays(end, -span)) {
    const start = plusDays(end, 1 - span) > from ? plusDays(end, 1 - span) : from;
    const list = dayList(await garmin(token, path(start, end)));
    const rows: Row[] = [];
    for (const d of list) {
      const day = String(d.calendarDate).slice(0, 10), values = data(d);
      if (values) rows.push({ kind, id: day, day, data: values, raw: d });
    }
    days += list.length; used += rows.length;
    if (list.length && !fields) fields = Object.keys(list[0]).join(",");
    await save(user, rows);
  }
  // Nur Feldnamen ins Protokoll, keine Messwerte.
  if (days && !used) console.warn(kind + ": keine Werte erkannt, Felder: " + fields);
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method" }, 405);
  try {
    const user = await userId(req);
    if (!user) return json({ error: "auth" }, 401);
    const body = await req.json().catch(() => null);
    const mine = "health_connections?user_id=eq." + user;

    if (body?.action === "disconnect") {
      await db("DELETE", mine);
      await db("DELETE", "health_data?user_id=eq." + user);
      return json({ ok: true });
    }

    if (body?.action === "connect") {
      const key = String(body.key ?? "").trim();
      if (!key || key.length > 4000 || /[^\x21-\x7e]/.test(key)) return json({ error: "key" });
      try { await garminToken(key); }
      catch (e) {
        if (!(e instanceof GarminError)) throw e;
        console.warn("Schlüssel prüfen: Garmin " + e.status);
        return json({ error: e.status === 429 ? "limit" : e.status === 401 || e.status === 400 ? "key" : "garmin", status: e.status });
      }
      await db("POST", "health_connections?on_conflict=user_id", { user_id: user, api_key: key, key_error: false, connected_at: new Date().toISOString() }, "resolution=merge-duplicates,return=minimal");
      return json({ ok: true });
    }

    if (body?.action !== "sync") return json({ error: "action" }, 400);
    const today = String(body.today ?? "");
    // Das Datum kommt vom Gerät, weil der Server die Zeitzone nicht kennt. Mehr als einen Tag darf es nicht abweichen.
    if (!/^\d{4}-\d\d-\d\d$/.test(today) || Math.abs(Date.parse(today) - Date.now()) > 2 * 864e5) return json({ error: "date" }, 400);
    const [connection] = await db("GET", mine + "&select=api_key,synced");
    if (!connection) return json({ error: "none" });

    let token: string;
    try { token = await garminToken(connection.api_key); }
    catch (e) {
      if (!(e instanceof GarminError)) throw e;
      console.warn("Anmelden: Garmin " + e.status);
      if (e.status !== 401) return json({ error: e.status === 429 ? "limit" : "garmin", status: e.status });
      await db("PATCH", mine, { key_error: true });
      return json({ error: "key" });
    }

    const synced: Record<string, string> = { ...connection.synced }, failed: string[] = [];
    let limited = false;
    for (const kind of ["activity", ...Object.keys(DAILY)]) {
      const from = synced[kind] ? plusDays(synced[kind], -OVERLAP_DAYS) : null;
      try {
        if (kind === "activity") await syncActivities(user, token, from);
        else await syncDaily(user, token, kind, from ?? plusDays(today, 1 - FIRST_DAYS), today);
        synced[kind] = today;
        await db("PATCH", mine, { synced });
      } catch (e) {
        console.error(kind + " fehlgeschlagen: " + (e instanceof Error ? e.message : e));
        failed.push(kind);
        if (e instanceof GarminError && e.status === 429) { limited = true; break; }
      }
    }
    if (limited) return json({ error: "limit", failed });
    if (failed.length === 1 + Object.keys(DAILY).length) return json({ error: "garmin", failed });
    await db("PATCH", mine, { synced_at: new Date().toISOString(), key_error: false });
    return json({ ok: true, failed });
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    return json({ error: "server" }, 500);
  }
});
