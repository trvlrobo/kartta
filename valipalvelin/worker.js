/**
 * Kartta-välipalvelin (Cloudflare Worker)
 *
 * Lentodatan palvelut eivät salli hakua suoraan selaimesta (CORS),
 * joten tämä pieni palvelin hakee datan ja välittää sen Kartta-äpille.
 *
 * GET /lennot?lat=60.3&lon=24.9&dist=100   (dist merimaileina, max 250)
 */

// Vain oma äppi saa käyttää palvelinta: GitHub Pages ja Cloudflare Pages (vellunkartta.pages.dev ja sen esikatselut)
const ALLOWED_ORIGINS = ['https://trvlrobo.github.io', 'https://vellukartta.velupekka.workers.dev'];
const ALLOWED_PATTERN = /^https:\/\/([a-z0-9-]+\.)?vellun?kartta\.pages\.dev$/;
const isAllowed = (o) => ALLOWED_ORIGINS.includes(o) || ALLOWED_PATTERN.test(o);

// Avoimet ADS-B-lähteet, kokeillaan järjestyksessä (kaikki readsb-yhteensopivia)
const FLIGHT_SOURCES = [
  (lat, lon, d) => `https://api.airplanes.live/v2/point/${lat}/${lon}/${d}`,
  (lat, lon, d) => `https://opendata.adsb.fi/api/v3/lat/${lat}/lon/${lon}/dist/${d}`,
  (lat, lon, d) => `https://api.adsb.lol/v2/lat/${lat}/lon/${lon}/dist/${d}`,
];

function cors(origin) {
  const allow = isAllowed(origin) ? origin : ALLOWED_ORIGINS[0];
  return { 'Access-Control-Allow-Origin': allow, 'Access-Control-Allow-Methods': 'GET', 'Vary': 'Origin' };
}
const json = (data, status, origin, extra = {}) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...cors(origin), ...extra },
});

async function flights(url, origin, ctx) {
  const lat = Number(url.searchParams.get('lat')), lon = Number(url.searchParams.get('lon'));
  const dist = Math.min(250, Math.max(5, Math.round(Number(url.searchParams.get('dist')) || 100)));
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return json({ error: 'lat ja lon puuttuvat' }, 400, origin);

  // Pyöristys ja 10 s välimuisti säästävät lähdepalveluita
  const rl = lat.toFixed(1), rn = lon.toFixed(1);
  const cacheKey = new Request(`https://kartta-cache/lennot/${rl}/${rn}/${dist}`);
  const cache = caches.default;
  const hit = await cache.match(cacheKey);
  if (hit) { const body = await hit.text(); return new Response(body, { headers: { 'Content-Type': 'application/json', ...cors(origin) } }); }

  const errors = [];
  for (const src of FLIGHT_SOURCES) {
    const target = src(rl, rn, dist);
    try {
      const res = await fetch(target, { headers: { 'User-Agent': 'kartta-pwa (oma kaytto)' }, cf: { cacheTtl: 0 } });
      if (!res.ok) { errors.push(`${new URL(target).host}: ${res.status}`); continue; }
      const data = await res.json();
      const list = data.ac || data.aircraft || [];
      const ac = list.filter((a) => Number.isFinite(a.lat) && Number.isFinite(a.lon)).map((a) => ({
        hex: a.hex, flight: (a.flight || '').trim(), reg: a.r || '', type: a.t || '', desc: a.desc || '',
        lat: a.lat, lon: a.lon, alt: a.alt_baro === 'ground' ? 0 : (a.alt_baro ?? a.alt_geom ?? null),
        ground: a.alt_baro === 'ground', gs: a.gs ?? null, track: a.track ?? a.true_heading ?? null,
        vs: a.baro_rate ?? a.geom_rate ?? null, squawk: a.squawk || '', cat: a.category || '',
      }));
      const body = JSON.stringify({ source: new URL(target).host, time: Date.now(), ac });
      ctx.waitUntil(cache.put(cacheKey, new Response(body, { headers: { 'Cache-Control': 'max-age=10' } })));
      return new Response(body, { headers: { 'Content-Type': 'application/json', ...cors(origin) } });
    } catch (e) {
      errors.push(`${new URL(target).host}: ${e.message}`);
    }
  }
  return json({ error: 'Lentodataa ei saatu', details: errors }, 502, origin);
}

// Lentohaku kutsutunnuksella tai rekisterillä: /lento?q=FIN123,AY123&reg=OH-LZA
const LOOKUP_SOURCES = [
  (kind, v) => `https://api.airplanes.live/v2/${kind}/${encodeURIComponent(v)}`,
  (kind, v) => `https://api.adsb.lol/v2/${kind}/${encodeURIComponent(v)}`,
];
const slim = (a) => ({
  hex: a.hex, flight: (a.flight || '').trim(), reg: a.r || '', type: a.t || '', desc: a.desc || '',
  lat: a.lat, lon: a.lon, alt: a.alt_baro === 'ground' ? 0 : (a.alt_baro ?? a.alt_geom ?? null),
  ground: a.alt_baro === 'ground', gs: a.gs ?? null, track: a.track ?? a.true_heading ?? null,
  vs: a.baro_rate ?? a.geom_rate ?? null, squawk: a.squawk || '', cat: a.category || '',
});
async function lookup(url, origin) {
  const qs = (url.searchParams.get('q') || '').split(',').map((s) => s.trim().toUpperCase()).filter((s) => /^[A-Z0-9]{3,8}$/.test(s)).slice(0, 4);
  const reg = (url.searchParams.get('reg') || '').trim().toUpperCase();
  const jobs = qs.map((c) => ['callsign', c]);
  if (/^[A-Z0-9]{1,2}-?[A-Z0-9]{2,5}$/.test(reg)) jobs.push(['reg', reg]);
  if (!jobs.length) return json({ ac: [] }, 200, origin);
  const found = new Map(); let source = '';
  for (const [kind, v] of jobs) {
    for (const src of LOOKUP_SOURCES) {
      const target = src(kind, v);
      try {
        const res = await fetch(target, { headers: { 'User-Agent': 'kartta-pwa (oma kaytto)' } });
        if (!res.ok) continue;
        const d = await res.json();
        for (const a of d.ac || d.aircraft || []) if (Number.isFinite(a.lat)) found.set(a.hex, slim(a));
        source = new URL(target).host; break;
      } catch { /* seuraava lähde */ }
    }
  }
  return json({ source, ac: [...found.values()] }, 200, origin);
}

// Polttoainehinnat: Litrahinta.net avoin rajapinta (käyttäjien ilmoittamat hinnat). Mainitse lähde.
async function fuel(origin, ctx) {
  const cacheKey = new Request('https://kartta-cache/polttoaine');
  const cache = caches.default;
  const hit = await cache.match(cacheKey);
  const headers = { 'Content-Type': 'application/json', ...cors(origin) };
  if (hit) return new Response(await hit.text(), { headers });
  const res = await fetch('https://litrahinta.net/api/kartta.json', { headers: { 'User-Agent': 'kartta-pwa (oma kaytto)' } });
  if (!res.ok) return json({ error: 'Hintoja ei saatu', status: res.status }, 502, origin);
  const body = await res.text();
  ctx.waitUntil(cache.put(cacheKey, new Response(body, { headers: { 'Cache-Control': 'max-age=300' } })));
  return new Response(body, { headers });
}

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get('Origin') || '';
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors(origin) });
    if (origin && !isAllowed(origin)) return json({ error: 'Ei sallittu' }, 403, origin);
    const url = new URL(request.url);
    if (url.pathname === '/lennot') return flights(url, origin, ctx);
    if (url.pathname === '/lento') return lookup(url, origin);
    if (url.pathname === '/polttoaine') return fuel(origin, ctx);
    if (url.pathname === '/') return json({ ok: true, palvelu: 'Kartta-välipalvelin', versio: 3, polut: ['/lennot', '/lento', '/polttoaine'] }, 200, origin);
    return json({ error: 'Ei löydy' }, 404, origin);
  },
};
