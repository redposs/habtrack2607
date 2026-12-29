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

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method" }, 405);
  try {
    if (!(await isSignedIn(req))) return json({ error: "auth" }, 401);
    const body = await req.json().catch(() => null);
    const type = body?.type === "tv" ? "tv" : "movie";
    const query = String(body?.query ?? "").trim().slice(0, 100);
    if (!query) return json({ results: [] });
    const key = (Deno.env.get("TMDB_API_KEY") ?? "").trim();
    if (!key) return json({ error: "no_key" });

    const res = await tmdb("/search/" + type, { query, include_adult: "false" }, key);
    if (res.status === 401) return json({ error: "bad_key" });
    if (!res.ok) return json({ error: "tmdb" }, 502);
    const found = ((await res.json()).results ?? []).slice(0, 8);

    // Regie bzw. Serienmacher stehen nur in den Details.
    const results = await Promise.all(found.map(async (r: any) => {
      let by = "";
      try {
        const detail = await tmdb(`/${type}/${r.id}`, type === "movie" ? { append_to_response: "credits" } : {}, key);
        if (detail.ok) {
          const d = await detail.json();
          const people = type === "movie"
            ? (d.credits?.crew ?? []).filter((c: any) => c.job === "Director")
            : (d.created_by ?? []);
          by = people.slice(0, 2).map((p: any) => p.name).join(", ");
        }
      } catch (_) { /* ohne Namen weiter */ }
      return {
        ref: `tmdb:${type}:${r.id}`,
        title: r.title ?? r.name ?? "",
        by,
        year: String(r.release_date ?? r.first_air_date ?? "").slice(0, 4),
        cover: r.poster_path ? "https://image.tmdb.org/t/p/w185" + r.poster_path : null,
      };
    }));
    return json({ results });
  } catch (e) {
    console.error(e);
    return json({ error: "internal" }, 500);
  }
});
