// Sucht Filme und Serien bei TMDB, damit der Schlüssel nicht in der App steht.
// Aufruf nur mit angemeldetem Nutzer. Der Schlüssel liegt als Secret TMDB_API_KEY in Supabase.
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

async function isSignedIn(req: Request): Promise<boolean> {
  const authorization = req.headers.get("Authorization");
  if (!authorization) return false;
  const res = await fetch(Deno.env.get("SUPABASE_URL") + "/auth/v1/user", {
    headers: { Authorization: authorization, apikey: Deno.env.get("SUPABASE_ANON_KEY") ?? "" },
  });
  await res.body?.cancel();
  return res.ok;
}

// TMDB vergibt einen kurzen Schlüssel (v3) und ein langes Lesetoken (v4). Beide funktionieren.
function tmdb(path: string, params: Record<string, string>, key: string) {
  const url = new URL("https://api.themoviedb.org/3" + path);
  for (const [k, v] of Object.entries({ language: "de-DE", ...params })) url.searchParams.set(k, v);
  const isToken = key.startsWith("ey");
  if (!isToken) url.searchParams.set("api_key", key);
  return fetch(url, isToken ? { headers: { Authorization: "Bearer " + key } } : {});
}

// Alles, was die App über einen Titel wissen will. Regie bzw. Serienmacher stehen nur in den Details.
async function details(type: string, id: string | number, key: string) {
  const res = await tmdb(`/${type}/${id}`, type === "movie" ? { append_to_response: "credits" } : {}, key);
  if (res.status === 404) { await res.body?.cancel(); return { info: {} }; }
  if (!res.ok) { await res.body?.cancel(); return null; }
  const d = await res.json();
  const people = type === "movie"
    ? (d.credits?.crew ?? []).filter((c: any) => c.job === "Director")
    : (d.created_by ?? []);
  return {
    by: people.slice(0, 2).map((p: any) => p.name).join(", "),
    info: {
      genres: (d.genres ?? []).map((g: any) => g.name),
      minutes: d.runtime || null,
      episodes: d.number_of_episodes || null,
      countries: (type === "movie" ? (d.production_countries ?? []).map((c: any) => c.iso_3166_1) : d.origin_country) ?? [],
      average: (d.vote_count ?? 0) >= 10 ? d.vote_average : null,
    },
  };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method" }, 405);
  try {
    if (!(await isSignedIn(req))) return json({ error: "auth" }, 401);
    const body = await req.json().catch(() => null);
    const key = (Deno.env.get("TMDB_API_KEY") ?? "").trim();
    if (!key) return json({ error: "no_key" });

    // Bereits eingetragene Titel nachschlagen: { refs: ["tmdb:movie:123", ...] }
    if (Array.isArray(body?.refs)) {
      const infos: Record<string, unknown> = {};
      await Promise.all(body.refs.slice(0, 20).map(async (ref: unknown) => {
        const m = /^tmdb:(movie|tv):(\d+)$/.exec(String(ref));
        const d = m && await details(m[1], m[2], key).catch(() => null);
        if (d) infos[String(ref)] = d.info;
      }));
      return json({ infos });
    }

    const type = body?.type === "tv" ? "tv" : "movie";
    const query = String(body?.query ?? "").trim().slice(0, 100);
    if (!query) return json({ results: [] });
    const res = await tmdb("/search/" + type, { query, include_adult: "false" }, key);
    if (res.status === 401) return json({ error: "bad_key" });
    if (!res.ok) return json({ error: "tmdb" }, 502);
    const found = ((await res.json()).results ?? []).slice(0, 8);
    const results = await Promise.all(found.map(async (r: any) => ({
      ref: `tmdb:${type}:${r.id}`,
      title: r.title ?? r.name ?? "",
      by: "",
      year: String(r.release_date ?? r.first_air_date ?? "").slice(0, 4),
      cover: r.poster_path ? "https://image.tmdb.org/t/p/w185" + r.poster_path : null,
      ...(await details(type, r.id, key).catch(() => null)),
    })));
    return json({ results });
  } catch (e) {
    console.error(e);
    return json({ error: "internal" }, 500);
  }
});
