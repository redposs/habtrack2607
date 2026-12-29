// Nimmt Schritte, Schlaf und Puls aus Apple Health an, die ein Kurzbefehl auf dem iPhone schickt.
// Kurzbefehl: POST ?key=... mit JSON-Feldern Schritte, Schritte Start, Schlaf, Schlaf Start, Schlaf Ende, Puls, Puls Start.
//   Jedes Feld enthält eine Liste, ein Eintrag je Zeile. Zusammengehörige Listen sind gleich lang.
// App, nur mit angemeldetem Nutzer: { action: "start" } liefert die Adresse für den Kurzbefehl, { action: "disconnect" } löscht alles.
// Mit dem Schlüssel in der Adresse kann man nur Werte schicken, nichts lesen.
const URL_BASE = Deno.env.get("SUPABASE_URL") ?? "";
const DB = URL_BASE + "/rest/v1/";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const MAX_BYTES = 5e6;
const NIGHT_GAP = 2 * 36e5; // ab so viel Pause beginnt ein neuer Schlaf, etwa ein Mittagsschlaf

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
const text = (body: string, status = 200) => new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });

class InputError extends Error {}

async function userId(req: Request): Promise<string | null> {
  const authorization = req.headers.get("Authorization");
  if (!authorization) return null;
  const res = await fetch(URL_BASE + "/auth/v1/user", {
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
  const answer = await res.text();
  return answer ? JSON.parse(answer) : null;
}

const MONTHS: Record<string, number> = { jan: 1, feb: 2, "mär": 3, mrz: 3, mar: 3, apr: 4, mai: 5, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, okt: 10, oct: 10, nov: 11, dez: 12, dec: 12 };

// Liest Zeiten so, wie das iPhone sie schreibt, und behält die Ortszeit bei: als wären sie UTC.
// 2026-12-29T07:10:00+01:00 | 29.12.2026, 07:10 | 29. Dez. 2026 um 07:10 | 29 Dec 2026 at 07:10 | Dec 29, 2026 at 7:10 AM
function time(value: string): number | null {
  const s = value.normalize("NFC").replace(/[\u00a0\u202f]/g, " ").trim().toLowerCase();
  let y = 0, m = 0, d = 0, rest = "", hit: RegExpMatchArray | null;
  if ((hit = s.match(/^(\d{4})-(\d\d)-(\d\d)(.*)$/))) [y, m, d, rest] = [+hit[1], +hit[2], +hit[3], hit[4]];
  else if ((hit = s.match(/^(?:[a-zäö]+\.?,? )?(\d{1,2})\.(\d{1,2})\.(\d{4}|\d\d)(?!\d)(.*)$/))) [d, m, y, rest] = [+hit[1], +hit[2], +hit[3], hit[4]];
  else if ((hit = s.match(/^(?:[a-zäö]+\.?,? )?(\d{1,2})\.? ?([a-zä]{3})[a-zä]*\.?,? (\d{4})(.*)$/))) [d, m, y, rest] = [+hit[1], MONTHS[hit[2]] ?? 0, +hit[3], hit[4]];
  else if ((hit = s.match(/^([a-z]{3})[a-z]*\.? (\d{1,2}), (\d{4})(.*)$/))) [m, d, y, rest] = [MONTHS[hit[1]] ?? 0, +hit[2], +hit[3], hit[4]];
  else if ((hit = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4}|\d\d)(?!\d)(.*)$/))) {
    // Mit AM oder PM steht der Monat vorn (USA), sonst der Tag.
    [d, m, y, rest] = [+hit[1], +hit[2], +hit[3], hit[4]];
    if (/[ap]m/.test(rest) || m > 12) [d, m] = [m, d];
  }
  const clock = rest.match(/(\d{1,2}):(\d\d)(?::(\d\d))?(?:\.\d+)?\s*(am|pm)?/);
  if (!m || m > 12 || !d || d > 31 || !clock) return null;
  let h = +clock[1];
  if (clock[4]) h = h % 12 + (clock[4] === "pm" ? 12 : 0);
  return Date.UTC(y < 100 ? 2000 + y : y, m - 1, d, h, +clock[2], +(clock[3] ?? 0));
}

// 8.123 ist eine Zahl mit Tausenderpunkt, 72,5 und 72.5 sind Kommazahlen. Eine Einheit dahinter stört nicht.
function number(value: string): number | null {
  const hit = value.replace(/[\u00a0\u202f]/g, " ").trim().match(/^\d[\d.,]*/);
  if (!hit) return null;
  const n = Number(/^\d{1,3}([.,]\d{3})+$/.test(hit[0]) ? hit[0].replace(/[.,]/g, "") : hit[0].replace(",", "."));
  return isFinite(n) ? n : null;
}

const dayOf = (t: number) => new Date(t).toISOString().slice(0, 10);
const minuteOf = (t: number) => new Date(t).toISOString().slice(0, 16); // Ortszeit, siehe time()
const mean = (list: number[]) => list.reduce((a, x) => a + x, 0) / list.length;

// Holt zusammengehörige Listen und prüft, ob sie zusammenpassen. Leere Felder sind erlaubt, etwa ohne Pulsmessung.
function lists(fields: Record<string, string[]>, name: string, ...others: string[]): string[][] {
  const values = fields[name.toLowerCase()] ?? [];
  if (!values.length) return [];
  const columns = [values];
  for (const other of others) {
    const column = fields[(name + other).toLowerCase()] ?? [];
    if (column.length !== values.length) throw new InputError(`${name}: ${values.length} Werte, aber ${column.length} Einträge bei „${name} ${other}“. Prüfe die Variablen dieser beiden Felder.`);
    if (time(column[0]) === null) throw new InputError(`„${name} ${other}“ enthält kein Datum mit Uhrzeit. Wähle dort bei der Variable ${other === "Ende" ? "Enddatum" : "Startdatum"} aus.`);
    columns.push(column);
  }
  return columns[0].map((_, i) => columns.map((c) => c[i]));
}

// Der erste Tag im Abruf beginnt meist mittendrin. Er würde vollständige Werte mit zu kleinen überschreiben.
function withoutFirstDay<T>(days: Map<string, T>): Map<string, T> {
  if (days.size >= 3) days.delete([...days.keys()].sort()[0]);
  return days;
}

type Sample = { t: number; v: number };
function group(list: Sample[]): Map<string, Sample[]> {
  const days = new Map<string, Sample[]>();
  for (const x of list) {
    const day = dayOf(x.t), known = days.get(day);
    if (known) known.push(x); else days.set(day, [x]);
  }
  return days;
}
// 24 Werte, einer je Stunde, oder null, wo nichts gemessen wurde.
function byHour(list: Sample[], combine: (v: number[]) => number): (number | null)[] {
  const hours: number[][] = Array.from({ length: 24 }, () => []);
  for (const { t, v } of list) hours[new Date(t).getUTCHours()].push(v);
  return hours.map((v) => (v.length ? Math.round(combine(v)) : null));
}

type Night = { start: number; end: number; seconds: number; deep: number; light: number; rem: number };
// Fasst Schlafphasen zu Nächten zusammen. Es zählt der Tag des Aufwachens und je Tag der längste Schlaf.
function nights(rows: string[][]): Map<string, Night> {
  const parts = rows.map(([value, start, end]) => ({ value: value.trim().toLowerCase(), start: time(start), end: time(end) }))
    .filter((p): p is { value: string; start: number; end: number } => p.start !== null && p.end !== null && p.end > p.start && p.end - p.start < 864e5)
    // Wach und „Im Bett“ sind kein Schlaf. Die Zahlen sind Apples Kennungen: 0 im Bett, 2 wach, 3 Kern, 4 tief, 5 REM.
    .filter((p) => !/wach|awake|bett|bed|^0$|^2$/.test(p.value))
    .sort((a, b) => a.start - b.start || b.end - a.end);
  const days = new Map<string, Night>();
  let night: Night | null = null;
  const close = () => {
    if (!night) return;
    const day = dayOf(night.end), known = days.get(day);
    if (!known || night.seconds > known.seconds) days.set(day, night);
  };
  for (const p of parts) {
    if (!night || p.start - night.end > NIGHT_GAP) { close(); night = { start: p.start, end: p.start, seconds: 0, deep: 0, light: 0, rem: 0 }; }
    const seconds = Math.max(0, p.end - Math.max(p.start, night.end)) / 1000; // Überschneidungen nur einmal zählen
    night.seconds += seconds;
    night[/tief|deep|^4$/.test(p.value) ? "deep" : /rem|^5$/.test(p.value) ? "rem" : "light"] += seconds;
    night.end = Math.max(night.end, p.end);
  }
  close();
  return days;
}

// Nennt den Grund, wenn kein Schlaf herauskam. Sonst stünde da nur „0 Nächte“.
function sleepProblem(fields: Record<string, string[]>, rows: string[][]): string {
  if (!fields.schlaf) return "Das Feld „Schlaf“ fehlt im Kurzbefehl";
  if (!rows.length) {
    return fields.schlafstart?.length || fields.schlafende?.length
      ? "Das Feld „Schlaf“ war leer, die Zeiten kamen aber an. Wähle dort bei der Variable Wert aus"
      : "Die Suche nach Schlaf hat im Kurzbefehl nichts gefunden. Prüfe ihre Filter und ob der Kurzbefehl Schlaf lesen darf";
  }
  const timed = rows.filter(([, start, end]) => (time(end) ?? 0) > (time(start) ?? Infinity));
  if (!timed.length) return `${rows.length} Einträge zum Schlaf, aber ohne lesbare Dauer. Prüfe Startdatum und Enddatum`;
  return `${rows.length} Einträge zum Schlaf, aber nur „Im Bett“ oder „Wach“`;
}

type Row = { kind: string; id: string; day: string; data: Record<string, unknown> };
function readBody(body: unknown): { rows: Row[]; note: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new InputError("Der Kurzbefehl hat kein JSON geschickt. Wähle bei „Haupttext anfordern“ JSON aus.");
  // Groß- und Kleinschreibung, Leerzeichen und Striche in den Feldnamen sind egal.
  const fields: Record<string, string[]> = {};
  for (const [name, value] of Object.entries(body)) {
    const items = Array.isArray(value) ? value.map(String) : String(value ?? "").split(/\r?\n/);
    fields[name.toLowerCase().replace(/[^a-z]/g, "")] = items.map((x) => x.trim()).filter(Boolean);
  }
  const samples = (name: string) => {
    const rows = lists(fields, name, "Start"), good = rows.map(([v, t]) => ({ v: number(v), t: time(t) })).filter((x): x is { v: number; t: number } => x.v !== null && x.t !== null);
    if (rows.length && !good.length) throw new InputError(`„${name}“ enthält keine Zahlen. Wähle dort bei der Variable Wert aus.`);
    return good;
  };
  const steps = samples("Schritte"), pulse = samples("Puls").filter((x) => x.v > 20 && x.v < 260);
  const sleepRows = lists(fields, "Schlaf", "Start", "Ende"), sleep = withoutFirstDay(nights(sleepRows));
  const stepDays = withoutFirstDay(group(steps)), pulseDays = withoutFirstDay(group(pulse));
  if (!steps.length && !pulse.length && !sleepRows.length) throw new InputError("Es kam an, aber ohne Werte. Prüfe, ob der Kurzbefehl auf Health zugreifen darf und bei der Quelle Withings steht.");

  const rows: Row[] = [];
  for (const day of new Set([...stepDays.keys(), ...pulseDays.keys()])) {
    const s = stepDays.get(day), p = pulseDays.get(day);
    const beats = p?.map((x) => x.v), sum = (v: number[]) => v.reduce((a, x) => a + x, 0);
    rows.push({ kind: "day", id: day, day, data: {
      steps: s ? Math.round(sum(s.map((x) => x.v))) : null, stepHours: s ? byHour(s, sum) : null,
      pulse: beats ? Math.round(mean(beats) * 10) / 10 : null, low: beats ? Math.round(beats.reduce((a, x) => Math.min(a, x))) : null,
      high: beats ? Math.round(beats.reduce((a, x) => Math.max(a, x))) : null, pulseHours: p ? byHour(p, mean) : null,
    } });
  }
  for (const [day, n] of sleep) {
    const beats = pulse.filter((x) => x.t >= n.start && x.t <= n.end).map((x) => x.v);
    rows.push({ kind: "sleep", id: day, day, data: { start: minuteOf(n.start), end: minuteOf(n.end), seconds: n.seconds, deep: n.deep || null, light: n.light || null, rem: n.rem || null, pulse: beats.length >= 3 ? Math.round(mean(beats) * 10) / 10 : null } });
  }
  const count = (n: number, one: string, many: string) => n + " " + (n === 1 ? one : many);
  return { rows, note: `Angekommen: Schritte für ${count(stepDays.size, "Tag", "Tage")}, Schlaf für ${count(sleep.size, "Nacht", "Nächte")}, Puls für ${count(pulseDays.size, "Tag", "Tage")}${sleep.size ? "" : ". " + sleepProblem(fields, sleepRows)}` };
}

async function save(user: string, rows: Row[]) {
  if (!rows.length) return;
  // Fehlt diesmal ein Wert, bleibt der schon gespeicherte stehen.
  const from = rows.map((r) => r.day).sort()[0];
  const known = await db("GET", `health_data?select=kind,id,data&user_id=eq.${user}&kind=in.(day,sleep)&day=gte.${from}&limit=1000`) ?? [];
  const old = new Map(known.map((r: any) => [r.kind + r.id, r.data]));
  const merged = rows.map((r) => ({ user_id: user, ...r, data: { ...(old.get(r.kind + r.id) as object ?? {}), ...Object.fromEntries(Object.entries(r.data).filter(([, v]) => v !== null)) } }));
  await db("POST", "health_data?on_conflict=user_id,kind,id", merged, "resolution=merge-duplicates,return=minimal");
}

async function receive(req: Request, key: string): Promise<Response> {
  const [connection] = /^[0-9a-f]{32}$/.test(key) ? await db("GET", "health_connections?source=eq.apple&select=user_id&secrets->>key=eq." + key) : [];
  if (!connection) return text("Diese Adresse gilt nicht. Kopiere sie in der App noch einmal vollständig.", 401);
  const mine = "health_connections?source=eq.apple&user_id=eq." + connection.user_id, now = new Date().toISOString();
  try {
    const raw = await req.text();
    if (raw.length > MAX_BYTES) throw new InputError("Zu viele Werte auf einmal. Wähle einen kürzeren Zeitraum.");
    let body: unknown = null;
    try { body = JSON.parse(raw); } catch { /* readBody meldet es */ }
    const { rows, note } = readBody(body);
    await save(connection.user_id, rows);
    await db("PATCH", mine, { synced_at: now, connected_at: now, key_error: false, note });
    return text(note);
  } catch (e) {
    if (!(e instanceof InputError)) throw e;
    await db("PATCH", mine, { note: "Fehler: " + e.message });
    return text(e.message, 400);
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return text("Die Adresse stimmt. Stelle im Kurzbefehl die Methode auf POST.", 405);
  try {
    const key = new URL(req.url).searchParams.get("key");
    if (key !== null) return await receive(req, key.trim());

    const user = await userId(req);
    if (!user) return json({ error: "auth" }, 401);
    const body = await req.json().catch(() => null);
    const mine = "health_connections?source=eq.apple&user_id=eq." + user;
    if (body?.action === "disconnect") {
      await db("DELETE", mine);
      await db("DELETE", "health_data?kind=in.(day,sleep)&user_id=eq." + user);
      return json({ ok: true });
    }
    if (body?.action === "start") {
      const fresh = crypto.randomUUID().replaceAll("-", "");
      await db("POST", "health_connections?on_conflict=user_id,source", { user_id: user, source: "apple", secrets: { key: fresh } }, "resolution=ignore-duplicates,return=minimal");
      const [row] = await db("GET", mine + "&select=secrets");
      return json({ ok: true, url: `${URL_BASE}/functions/v1/health-import?key=${row.secrets.key}` });
    }
    return json({ error: "action" }, 400);
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    return key500(req);
  }
});
const key500 = (req: Request) => new URL(req.url).searchParams.has("key") ? text("Auf dem Server ist etwas schiefgegangen. Versuche es später noch einmal.", 500) : json({ error: "server" }, 500);
