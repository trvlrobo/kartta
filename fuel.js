/* Kartta – polttoainehinnat
 * Lähde: Litrahinta.net (käyttäjien ilmoittamat hinnat, asemat © OpenStreetMap-tekijät, ODbL)
 * Haetaan välipalvelimen kautta, koska rajapinta ei salli suoraa hakua selaimesta.
 */
'use strict';

const FUELS = { diesel: { label: 'Diesel', idx: 8, t: 12 }, p95: { label: '95 E10', idx: 6, t: 10 }, p98: { label: '98 E5', idx: 7, t: 11 } };
let fuelType = store.get('fuelType', 'diesel');
let fuelStations = null, fuelLoadedAt = 0;

async function loadFuelData(force) {
  if (fuelStations && !force && Date.now() - fuelLoadedAt < 5 * 60 * 1000) return fuelStations;
  if (!proxyUrl) throw new Error('välipalvelin puuttuu');
  const res = await fetch(`${proxyUrl.replace(/\/$/, '')}/polttoaine`);
  if (!res.ok) throw new Error(res.status === 404 ? 'päivitä välipalvelimen koodi' : 'virhe ' + res.status);
  const d = await res.json();
  fuelStations = d.stations.filter((s) => s[9] === 'FI'); fuelLoadedAt = Date.now();
  return fuelStations;
}
const fmtPrice = (v) => (v / 1000).toFixed(3).replace('.', ',');
function fmtAge(ts) {
  if (!ts) return '';
  const h = (Date.now() / 1000 - ts) / 3600;
  if (h < 1) return 'alle tunti sitten';
  if (h < 24) return `${Math.round(h)} h sitten`;
  const d = Math.round(h / 24);
  return d < 60 ? `${d} pv sitten` : `${Math.round(d / 30)} kk sitten`;
}
const ageDays = (ts) => (ts ? (Date.now() / 1000 - ts) / 86400 : 9999);

function fuelGeoJSON() {
  const f = FUELS[fuelType];
  const list = (fuelStations || []).filter((s) => s[f.idx]);
  // Väri suhteessa näkyvien tuoreiden hintojen vaihteluväliin
  const fresh = list.filter((s) => ageDays(s[f.t]) <= 14).map((s) => s[f.idx]).sort((a, b) => a - b);
  const lo = fresh[Math.floor(fresh.length * 0.05)] || 0, hi = fresh[Math.floor(fresh.length * 0.95)] || 1;
  return { type: 'FeatureCollection', features: list.map((s) => ({
    type: 'Feature', geometry: { type: 'Point', coordinates: [s[5], s[4]] },
    properties: { id: s[0], price: s[f.idx], label: fmtPrice(s[f.idx]), old: ageDays(s[f.t]) > 14,
      rel: Math.max(0, Math.min(1, (s[f.idx] - lo) / Math.max(1, hi - lo))) } })) };
}

let fuelReady = false;
function setupFuelLayer() {
  if (fuelReady || !map.getStyle()) return;
  map.addSource('fuel', { type: 'geojson', data: emptyFC(), attribution: 'Polttoainehinnat: Litrahinta.net' });
  map.addLayer({ id: 'fuel', type: 'circle', source: 'fuel',
    paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 6, 3, 12, 8],
      'circle-color': ['case', ['get', 'old'], '#adb5bd', ['interpolate', ['linear'], ['get', 'rel'], 0, '#2b9348', 0.5, '#f4a261', 1, '#d62828']],
      'circle-stroke-color': '#fff', 'circle-stroke-width': 1.5 } }, map.getLayer('places') ? 'places' : undefined);
  map.addLayer({ id: 'fuel-label', type: 'symbol', source: 'fuel', minzoom: 10.5,
    layout: { 'text-field': ['get', 'label'], 'text-size': 12, 'text-offset': [0, 1.1], 'text-anchor': 'top',
      'text-font': ['Noto Sans Bold'], 'text-allow-overlap': false },
    paint: { 'text-color': ['case', ['get', 'old'], '#868e96', '#1b1b1b'], 'text-halo-color': '#fff', 'text-halo-width': 2 } },
  map.getLayer('places') ? 'places' : undefined);
  map.on('click', 'fuel', (e) => { if (!drawing && !placing) showFuelPopup(e.features[0].properties.id); });
  map.on('mouseenter', 'fuel', () => (map.getCanvas().style.cursor = 'pointer'));
  map.on('mouseleave', 'fuel', () => (map.getCanvas().style.cursor = ''));
  fuelReady = true;
}
async function applyFuelLayer() {
  if (!map.getStyle() || !map.isStyleLoaded()) { map.once('idle', applyFuelLayer); return; }
  setupFuelLayer();
  const on = !!layerState.fuel;
  for (const id of ['fuel', 'fuel-label']) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
  if (!on) return;
  try { await loadFuelData(); map.getSource('fuel').setData(fuelGeoJSON()); }
  catch (e) { toast('Polttoainehinnat: ' + e.message, 5000); }
}
function showFuelPopup(id) {
  const s = (fuelStations || []).find((x) => x[0] === id); if (!s) return;
  const rows = Object.values(FUELS).map((f) => el('tr', {}, el('td', {}, f.label),
    el('td', {}, s[f.idx] ? el('span', {}, el('b', {}, fmtPrice(s[f.idx]) + ' €'), ' ', el('span', { class: 'sub' }, fmtAge(s[f.t]))) : '–')));
  const old = ageDays(s[FUELS[fuelType].t]) > 14;
  openPopup([s[5], s[4]], el('div', { class: 'popup' },
    el('h3', {}, `⛽ ${s[1]}`), el('div', { class: 'sub' }, s[3]),
    el('table', { style: 'margin-top:6px' }, rows),
    old ? el('div', { class: 'sub', style: 'color:#c1121f;margin-top:4px' }, 'Hinta on vanha – voi olla muuttunut.') : null,
    el('div', { class: 'actions', style: 'margin-top:8px' },
      navLink(s[5], s[4], s[1]),
      el('a', { class: 'btn small', href: `https://litrahinta.net/asema/${s[0]}-${s[2]}`, target: '_blank', rel: 'noopener' }, 'Ilmoita hinta ↗')),
    el('div', { class: 'sub' }, 'Lähde: Litrahinta.net, käyttäjien ilmoittamat hinnat')));
}

// Paneeli: halvimmat lähellä
async function renderFuelPanel(body) {
  const sel = el('select', { style: 'font-size:15px;padding:6px;border-radius:8px;border:1px solid #e5e7eb' },
    Object.entries(FUELS).map(([k, f]) => el('option', { value: k }, f.label)));
  sel.value = fuelType;
  sel.onchange = () => { fuelType = sel.value; store.set('fuelType', fuelType); if (layerState.fuel && fuelStations) map.getSource('fuel').setData(fuelGeoJSON()); renderFuelPanel(body); };
  const showCb = el('input', { type: 'checkbox' }); showCb.checked = !!layerState.fuel;
  showCb.onchange = () => { setLayer('fuel', showCb.checked); };
  body.innerHTML = '';
  body.append(el('div', { class: 'actions' }, sel, el('label', { class: 'toggle', style: 'border:0;padding:0' }, showCb, 'Näytä kartalla')));
  const list = el('div', {}, el('div', { class: 'empty' }, 'Haetaan hintoja…'));
  body.append(list);
  let stations;
  try { stations = await loadFuelData(); } catch (e) { list.innerHTML = ''; list.append(el('div', { class: 'empty' }, 'Hintoja ei saatu: ' + e.message)); return; }
  const f = FUELS[fuelType];
  const c = myPos || map.getCenter().toArray();
  const near = stations.filter((s) => s[f.idx]).map((s) => ({ s, d: haversine(c, [s[5], s[4]]) })).filter((x) => x.d < 40000);
  const fresh = near.filter((x) => ageDays(x.s[f.t]) <= 14).sort((a, b) => a.s[f.idx] - b.s[f.idx]);
  const oldOnes = near.filter((x) => ageDays(x.s[f.t]) > 14).sort((a, b) => a.s[f.idx] - b.s[f.idx]);
  list.innerHTML = '';
  list.append(el('h4', {}, `Halvimmat ${f.label} ${myPos ? 'sijaintisi' : 'kartan keskikohdan'} lähellä (40 km)`));
  const row = ({ s, d }) => el('div', { class: 'row', onclick: () => { closePanel(); map.flyTo({ center: [s[5], s[4]], zoom: Math.max(map.getZoom(), 13) }); if (!layerState.fuel) setLayer('fuel', true); showFuelPopup(s[0]); } },
    el('div', { style: 'font-weight:700;font-size:16px;min-width:58px' }, fmtPrice(s[f.idx])),
    el('div', { class: 'grow' }, el('div', { class: 'title' }, s[1]), el('div', { class: 'sub' }, `${fmtKm(d)} · ${fmtAge(s[f.t])}`)));
  if (fresh.length) fresh.slice(0, 10).forEach((x) => list.append(row(x)));
  else list.append(el('div', { class: 'empty' }, 'Ei tuoreita (alle 2 vk) hintailmoituksia lähistöllä.'));
  if (oldOnes.length) { list.append(el('h4', {}, 'Vanhemmat ilmoitukset')); oldOnes.slice(0, 5).forEach((x) => list.append(row(x))); }
  list.append(el('div', { class: 'note' }, 'Hinnat ovat tankkaajien Litrahinta.netiin ilmoittamia. Ilmoita näkemäsi hinta aseman kortista, niin tieto paranee kaikille.'));
}
