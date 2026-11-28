/* Kartta – haku
 * Hakee yhdellä kentällä: omat paikat ja reitit, koordinaatit, lentokentät (OurAirports),
 * lennot (näkyvät koneet + välipalvelin), laivat (Digitraffic) sekä paikat ja yritykset (Photon / OpenStreetMap).
 */
'use strict';

// Lentoyhtiöiden IATA-koodi → ICAO-kutsutunnus (lennon numero AY123 → kutsutunnus FIN123)
const AIRLINE_ICAO = {
  AY: 'FIN', SK: 'SAS', DY: 'NOZ', D8: 'IBK', BT: 'BTI', N7: 'FCM', LH: 'DLH', LX: 'SWR', OS: 'AUA', SN: 'BEL',
  BA: 'BAW', KL: 'KLM', AF: 'AFR', IB: 'IBE', VY: 'VLG', TP: 'TAP', AZ: 'ITY', EI: 'EIN', FR: 'RYR', U2: 'EZY',
  EC: 'EJU', DS: 'EZS', W6: 'WZZ', W4: 'WMT', LO: 'LOT', OK: 'CSA', RO: 'ROT', TK: 'THY', PC: 'PGT', A3: 'AEE',
  OA: 'OAL', FI: 'ICE', OG: 'FPY', EW: 'EWG', DE: 'CFG', X3: 'TUI', BY: 'TOM', TB: 'JAF', OR: 'TFL', HV: 'TRA',
  WF: 'WIF', DX: 'DTR', '6B': 'BLX', HP: 'APF', QS: 'TVS', JU: 'ASL', LG: 'LGL', EK: 'UAE', QR: 'QTR', EY: 'ETD',
  SQ: 'SIA', CX: 'CPA', JL: 'JAL', NH: 'ANA', KE: 'KAL', AA: 'AAL', DL: 'DAL', UA: 'UAL', AC: 'ACA', LY: 'ELY',
  MS: 'MSR', ET: 'ETH', HY: 'UZB', PS: 'AUI', J2: 'AHY', KC: 'KZR', '5X': 'UPS', FX: 'FDX', '3V': 'TAY', D0: 'DHK',
  QY: 'BCS', ES: 'DHX', NO: 'NOS', NP: 'NJE', '2N': 'XMS',
};

let airports = null, vessels = null, searchMarker = null;
const qEl = $('#q'), resEl = $('#results'), clearEl = $('#q-clear');
const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

async function getAirports() {
  if (!airports) airports = await (await fetch('data/airports.json?v=1')).json();
  return airports;
}
async function getVessels() {
  if (!vessels) {
    const res = await fetch('https://meri.digitraffic.fi/api/ais/v1/vessels', { headers: { 'Digitraffic-User': DT_USER } });
    vessels = await res.json();
  }
  return vessels;
}

// ---------- Hakulähteet ----------
function searchLocal(q) {
  const n = norm(q), out = [];
  for (const p of places) if (norm(p.name).includes(n) || norm(p.note).includes(n))
    out.push({ grp: 'Omat', ico: p.icon || '📍', t: p.name, s: p.note || fmtCoord(p.lon, p.lat),
      go: () => { map.flyTo({ center: [p.lon, p.lat], zoom: Math.max(map.getZoom(), 14) }); showPlacePopup(p); } });
  for (const r of routes) if (norm(r.name).includes(n))
    out.push({ grp: 'Omat', ico: (MODES[r.mode] || MODES.kavely).icon, t: r.name, s: routeSub(r),
      go: () => { r.visible = true; saveRoutes(); fitCoords(r.coords); } });
  return out.slice(0, 6);
}
function searchCoords(q) {
  const m = q.match(/^\s*(-?\d{1,2}(?:[.,]\d+)?)\s*[,; ]\s*(-?\d{1,3}(?:[.,]\d+)?)\s*$/);
  if (!m) return [];
  const lat = +m[1].replace(',', '.'), lon = +m[2].replace(',', '.');
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return [];
  return [{ grp: 'Koordinaatit', ico: '🎯', t: fmtCoord(lon, lat), s: 'Siirry koordinaatteihin',
    go: () => showSearchPin(lon, lat, 'Koordinaatit', fmtCoord(lon, lat), 14) }];
}
async function searchAirports(q) {
  const list = await getAirports(), Q = q.trim().toUpperCase(), n = norm(q.trim());
  if (n.length < 2) return [];
  const scored = [];
  for (const a of list) {
    const [iata, icao, name, city, cc] = a; let s = 0;
    if (Q === iata) s = 100; else if (Q === icao) s = 95;
    else if (n.length >= 3 && norm(city).startsWith(n)) s = 60;
    else if (n.length >= 3 && norm(name).includes(n)) s = 50;
    else if (n.length >= 4 && norm(city).includes(n)) s = 40;
    if (s) scored.push([s + a[7] * 3 + (cc === 'FI' ? 2 : 0), a]);
  }
  return scored.sort((x, y) => y[0] - x[0]).slice(0, 5).map(([, a]) => {
    const [iata, icao, name, city, cc, lat, lon] = a;
    return { grp: 'Lentokentät', ico: '🛫', t: `${name}`, s: [[iata, icao].filter(Boolean).join(' / '), city, cc].filter(Boolean).join(' · '),
      go: () => showAirport(a) };
  });
}
function callsignVariants(q) {
  const c = q.replace(/\s+/g, '').toUpperCase();
  const out = new Set([c]);
  const m = c.match(/^([A-Z0-9]{2})(\d{1,4}[A-Z]{0,2})$/);
  if (m && AIRLINE_ICAO[m[1]]) { out.add(AIRLINE_ICAO[m[1]] + m[2]); out.add(AIRLINE_ICAO[m[1]] + m[2].replace(/^0+/, '')); }
  return [...out];
}
const looksLikeFlight = (q) => /^[A-Z0-9]{2,3}\s?\d{1,4}[A-Z]{0,2}$/i.test(q.trim()) || /^[A-Z]{1,2}-[A-Z0-9]{3,5}$/i.test(q.trim());
async function searchFlights(q) {
  if (!looksLikeFlight(q)) return [];
  const variants = callsignVariants(q), reg = q.includes("-") ? q.trim().toUpperCase() : "";
  const found = new Map();
  for (const a of lastFlights) if (variants.includes(a.flight) || a.reg === reg) found.set(a.hex, { ...a, src: lastFlightSource });
  if (proxyUrl) {
    try {
      const res = await fetch(`${proxyUrl.replace(/\/$/, '')}/lento?q=${encodeURIComponent(variants.join(','))}&reg=${encodeURIComponent(reg)}`);
      if (res.ok) { const d = await res.json(); for (const a of d.ac || []) found.set(a.hex, { ...a, src: d.source }); }
    } catch { /* välipalvelin ei vastannut */ }
  }
  if (!found.size && !proxyUrl) return [{ grp: 'Lennot', ico: 'ℹ️', t: 'Lennon haku', s: 'Vaatii välipalvelimen (Lisää → Välipalvelin)', go: () => openPanel('more') }];
  return [...found.values()].map((a) => ({ grp: 'Lennot', ico: '✈️', t: a.flight || a.reg || a.hex,
    s: [a.reg, a.type, a.ground ? 'maassa' : a.alt != null ? `${Math.round(a.alt * 0.3048)} m` : ''].filter(Boolean).join(' · '),
    go: () => showFoundFlight(a) }));
}
async function searchShips(q) {
  const t = q.trim();
  if (t.length < 4 || looksLikeFlight(t) && !/^\d{9}$/.test(t)) return [];
  let list;
  try { list = await getVessels(); } catch { return []; }
  const n = norm(t), out = [];
  for (const v of list) {
    if (String(v.mmsi) === t || String(v.imo) === t || norm(v.name).includes(n)) out.push(v);
    if (out.length >= 5) break;
  }
  return out.map((v) => ({ grp: 'Laivat', ico: '🚢', t: v.name || `MMSI ${v.mmsi}`,
    s: [v.destination && `→ ${v.destination}`, v.callSign, `MMSI ${v.mmsi}`].filter(Boolean).join(' · '),
    go: () => showFoundShip(v) }));
}
let photonAbort = null;
async function searchPhoton(q) {
  if (q.trim().length < 3 || searchCoords(q).length) return [];
  photonAbort?.abort(); photonAbort = new AbortController();
  const c = map.getCenter();
  const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&lat=${c.lat.toFixed(3)}&lon=${c.lng.toFixed(3)}&limit=8&zoom=${Math.max(6, Math.round(map.getZoom()))}&location_bias_scale=0.3`;
  const fc = await (await fetch(url, { signal: photonAbort.signal })).json();
  return fc.features.map((f) => {
    const p = f.properties, [lon, lat] = f.geometry.coordinates;
    const street = [p.street, p.housenumber].filter(Boolean).join(' ');
    const where = [street, p.district !== p.city ? p.district : null, p.city || p.county, p.country !== 'Suomi' && p.country !== 'Finland' ? p.country : null]
      .filter(Boolean).join(', ');
    const name = p.name || street || p.city || 'Paikka';
    const ico = { shop: '🛒', amenity: '📌', tourism: '🏨', place: '🏘️', highway: '🛣️', natural: '🌲', leisure: '🏞️',
      railway: '🚆', aeroway: '🛫', building: '🏢', office: '🏢', waterway: '🌊', boundary: '🗺️' }[p.osm_key] || '📍';
    return { grp: 'Paikat ja yritykset', ico, t: name, s: where || p.osm_value, go: () => showSearchPin(lon, lat, name, where, 16, p) };
  });
}

// ---------- Tulosten näyttäminen ----------
function showSearchPin(lon, lat, title, sub, zoom, extra) {
  searchMarker?.remove();
  searchMarker = new maplibregl.Marker({ element: el('div', { class: 'search-pin' }, '📍'), anchor: 'bottom' }).setLngLat([lon, lat]).addTo(map);
  map.flyTo({ center: [lon, lat], zoom: Math.max(map.getZoom(), zoom) });
  const links = el('div', { class: 'actions', style: 'margin-top:8px' },
    navLink(lon, lat),
    el('button', { class: 'btn small', onclick: () => { popup.remove(); searchMarker?.remove(); addPlaceAt(lon, lat); } }, '＋ Omiin paikkoihin'));
  const rows = [];
  if (extra?.phone) rows.push(el('div', {}, '📞 ', el('a', { href: 'tel:' + extra.phone }, extra.phone)));
  if (safeUrl(extra?.website)) rows.push(el('div', {}, el('a', { href: safeUrl(extra.website), target: '_blank', rel: 'noopener' }, 'Kotisivu ↗')));
  openPopup([lon, lat], el('div', { class: 'popup' }, el('h3', {}, title), sub ? el('div', {}, sub) : null, ...rows,
    el('div', { class: 'sub' }, fmtCoord(lon, lat)), links));
}
function showAirport(a) {
  const [iata, icao, name, city, cc, lat, lon] = a;
  searchMarker?.remove();
  map.flyTo({ center: [lon, lat], zoom: Math.max(map.getZoom(), 11) });
  const code = (iata || icao).toLowerCase();
  openPopup([lon, lat], el('div', { class: 'popup' },
    el('h3', {}, `🛫 ${name}`),
    el('table', {}, [['IATA', iata || '–'], ['ICAO', icao || '–'], ['Kaupunki', city || '–'], ['Maa', cc]]
      .map(([k, v]) => el('tr', {}, el('td', {}, k), el('td', {}, v)))),
    el('div', { class: 'actions', style: 'margin-top:8px' },
      iata ? el('a', { class: 'btn small', href: `https://www.flightradar24.com/airport/${code}`, target: '_blank', rel: 'noopener' }, 'Lähtevät & saapuvat ↗') : null,
      el('button', { class: 'btn small', onclick: () => { popup.remove(); setLayer('flights', true); } }, '✈️ Näytä koneet'),
      navLink(lon, lat)),
    el('div', { class: 'sub', style: 'margin-top:6px' }, 'Kenttätiedot: OurAirports')));
}
function showFoundFlight(a) {
  if (!layerState.flights) setLayer('flights', true);
  map.flyTo({ center: [a.lon, a.lat], zoom: Math.max(map.getZoom(), 8) });
  showFlightPopup({ geometry: { coordinates: [a.lon, a.lat] }, properties: { ...a, track: a.track ?? 0, ground: !!a.ground, src: a.src || '' } });
}
async function showFoundShip(v) {
  try {
    const res = await fetch(`https://meri.digitraffic.fi/api/ais/v1/locations?mmsi=${v.mmsi}`, { headers: { 'Digitraffic-User': DT_USER } });
    const f = (await res.json()).features[0];
    if (!f) return toast('Laivan sijaintia ei ole tiedossa');
    if (!layerState.ships) setLayer('ships', true);
    map.flyTo({ center: f.geometry.coordinates, zoom: Math.max(map.getZoom(), 11) });
    showShipPopup(f);
    const ageH = (Date.now() - f.properties.timestampExternal) / 3600000;
    if (ageH > 2) toast(`Sijainti on ${Math.round(ageH)} h vanha (alus voi olla Digitrafficin kattavuuden ulkopuolella)`, 5000);
  } catch { toast('Laivan sijainnin haku epäonnistui'); }
}

function render(groups, pending) {
  resEl.innerHTML = '';
  const all = groups.flat();
  const byGrp = new Map();
  for (const r of all) { if (!byGrp.has(r.grp)) byGrp.set(r.grp, []); byGrp.get(r.grp).push(r); }
  for (const [g, items] of byGrp) {
    resEl.append(el('div', { class: 'grp' }, g));
    for (const r of items) resEl.append(el('div', { class: 'res', onclick: () => { closeResults(); qEl.blur(); r.go(); } },
      el('div', { class: 'ico' }, r.ico), el('div', { style: 'min-width:0' }, el('div', { class: 't' }, r.t), el('div', { class: 's' }, r.s || ''))));
  }
  if (pending) resEl.append(el('div', { class: 'msg' }, 'Haetaan…'));
  else if (!all.length) resEl.append(el('div', { class: 'msg' }, 'Ei tuloksia'));
  resEl.hidden = false;
}
function closeResults() { resEl.hidden = true; }

let searchSeq = 0, searchT = null;
async function runSearch(q) {
  const seq = ++searchSeq;
  closePanel();
  // Nopeat (paikalliset) ensin, hitaammat perään
  const fast = [searchLocal(q), searchCoords(q)];
  const slowJobs = [searchAirports(q), searchFlights(q), searchShips(q), searchPhoton(q)].map((p) => p.catch(() => []));
  render(fast, true);
  const done = [];
  slowJobs.forEach((p, i) => p.then((r) => { if (seq !== searchSeq) return; done[i] = r;
    render([...fast, ...done.filter(Boolean)], done.filter(Boolean).length < slowJobs.length); }));
  await Promise.all(slowJobs);
}
qEl.addEventListener('input', () => {
  const q = qEl.value; clearEl.hidden = !q;
  clearTimeout(searchT);
  if (q.trim().length < 2) { searchSeq++; closeResults(); return; }
  searchT = setTimeout(() => runSearch(q), 450);
});
qEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { clearTimeout(searchT); if (qEl.value.trim().length >= 2) runSearch(qEl.value); }
  if (e.key === 'Escape') { closeResults(); qEl.blur(); }
});
qEl.addEventListener('focus', () => { if (resEl.childElementCount && qEl.value.trim().length >= 2) resEl.hidden = false; });
clearEl.onclick = () => { qEl.value = ''; clearEl.hidden = true; searchSeq++; closeResults(); searchMarker?.remove(); qEl.focus(); };
map.on('click', closeResults);
map.on('dragstart', closeResults);
