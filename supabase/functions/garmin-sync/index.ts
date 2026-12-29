// Holt Aktivitäten über Garmins persönliche Schnittstelle. Schritte, Schlaf und Puls kommen aus withings-sync.
// Aufruf nur mit angemeldetem Nutzer: { action: "connect", key } | { action: "sync", today } | { action: "disconnect" }
// Der Garmin-Schlüssel steht in health_connections und verlässt den Server nur in Richtung Garmin.
const GARMIN = "https://personal.connectapi.garmin.com";
const DB = Deno.env.get("SUPABASE_URL") + "/rest/v1/";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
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

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method" }, 405);
  try {
    const user = await userId(req);
    if (!user) return json({ error: "auth" }, 401);
    const body = await req.json().catch(() => null);
    const mine = "health_connections?source=eq.garmin&user_id=eq." + user;

    if (body?.action === "disconnect") {
      await db("DELETE", mine);
      await db("DELETE", "health_data?kind=eq.activity&user_id=eq." + user);
      return json({ ok: true });
    }

    if (body?.action === "connect") {
      const key = String(body.key ?? "").trim();
      if (!key || key.length > 4000 || /[^\x21-\x7e]/.test(key)) return json({ error: "key" });
      try { await garminToken(key); }
      catch (e) {
        if (!(e instanceof GarminError)) throw e;
        console.warn("Schlüssel prüfen: Garmin " + e.status);
        return json({ error: e.status === 429 ? "limit" : e.status === 401 || e.status === 400 ? "key" : "source", status: e.status });
      }
      await db("POST", "health_connections?on_conflict=user_id,source", { user_id: user, source: "garmin", secrets: { key }, key_error: false, connected_at: new Date().toISOString() }, "resolution=merge-duplicates,return=minimal");
      return json({ ok: true });
    }

    if (body?.action !== "sync") return json({ error: "action" }, 400);
    const today = String(body.today ?? "");
    // Das Datum kommt vom Gerät, weil der Server die Zeitzone nicht kennt. Mehr als einen Tag darf es nicht abweichen.
    if (!/^\d{4}-\d\d-\d\d$/.test(today) || Math.abs(Date.parse(today) - Date.now()) > 2 * 864e5) return json({ error: "date" }, 400);
    const [connection] = await db("GET", mine + "&select=secrets,synced_to");
    if (!connection) return json({ error: "none" });

    let token: string;
    try { token = await garminToken(connection.secrets.key); }
    catch (e) {
      if (!(e instanceof GarminError)) throw e;
      console.warn("Anmelden: Garmin " + e.status);
      if (e.status !== 401) return json({ error: e.status === 429 ? "limit" : "source", status: e.status });
      await db("PATCH", mine, { key_error: true });
      return json({ error: "key" });
    }

    try {
      await syncActivities(user, token, connection.synced_to ? plusDays(connection.synced_to, -OVERLAP_DAYS) : null);
    } catch (e) {
      console.error("Aktivitäten fehlgeschlagen: " + (e instanceof Error ? e.message : e));
      return json({ error: e instanceof GarminError && e.status === 429 ? "limit" : "source" });
    }
    await db("PATCH", mine, { synced_to: today, synced_at: new Date().toISOString(), key_error: false });
    return json({ ok: true });
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    return json({ error: "server" }, 500);
  }
});
