/* Kartta – oma karttaäppi (vaihe 1)
 * Taustakartta: OpenFreeMap (© OpenStreetMap-tekijät)
 * Data: Fintraffic Digitraffic (CC BY 4.0), Traficom (CC BY 4.0), OpenSeaMap
 */
'use strict';

// ---------- Asetukset ----------
const DT_USER = 'kartta-pwa/trvlrobo';
const MODES = {
  kavely:   { label: 'Kävely',        icon: '🚶', color: '#2a9d8f' },
  pyora:    { label: 'Pyörä',         icon: '🚲', color: '#457b9d' },
  maasto:   { label: 'Maastopyörä',   icon: '🚵', color: '#8d5524' },
  kelkka:   { label: 'Moottorikelkka', icon: '🛷', color: '#7b2cbf' },
  auto:     { label: 'Auto',          icon: '🚗', color: '#e63946' },
};
const PLACE_ICONS = ['📍', '🏠', '⛺', '🎣', '⛽', '🍴', '⚓', '⛷️', '🅿️', '⭐'];
const STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';
// Traficomin syvyystasot: palvelun tasonimet ovat vaihdelleet, joten kokeillaan vaihtoehdot järjestyksessä
const DEPTH_CANDIDATES = [
  ['rajoitettu', 'DepthArea_A,DepthContour_L,Sounding_P'],
  ['rajoitettu', 'Syvyysalue_a,Syvyyskayra_v,Syvyyspiste_p'],
  ['avoin', 'DepthArea_A,DepthContour_L,Sounding_P'],
  ['avoin', 'Syvyysalue_a,Syvyyskayra_v,Syvyyspiste_p'],
].map(([svc, layers]) => `https://julkinen.traficom.fi/inspirepalvelu/${svc}/wms?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap`
  + `&LAYERS=${layers}&STYLES=&CRS=EPSG:3857&BBOX={bbox-epsg-3857}&WIDTH=256&HEIGHT=256&FORMAT=image/png&TRANSPARENT=true`);
const SEAMARK_TILES = 'https://tiles.openseamap.org/seamark/{z}/{x}/{y}.png';

// ---------- Tallennus (puhelimen muisti) ----------
const store = {
  get(key, def) { try { const v = localStorage.getItem('kartta.' + key); return v ? JSON.parse(v) : def; } catch { return def; } },
  set(key, val) { try { localStorage.setItem('kartta.' + key, JSON.stringify(val)); } catch (e) { toast('Tallennus epäonnistui: ' + e.message); } },
};
let places = store.get('places', []);
let routes = store.get('routes', []);
let layerState = store.get('layers', { cams: false, ships: false, flights: false, depth: false, seamarks: false, kelkka: false, fuel: false, ladut: false, luistelu: false });
// Oletusvälipalvelin: toimii kaikilla ilman erillistä asetusta (asetuksista voi vaihtaa)
const DEFAULT_PROXY = 'https://kartta.velupekka.workers.dev';
let proxyUrl = store.get('proxy', '') || DEFAULT_PROXY;
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

// ---------- Apurit ----------
const $ = (s) => document.querySelector(s);
function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = v;
    else if (v !== undefined && v !== null && v !== false) e.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined) e.append(kid.nodeType ? kid : String(kid));
  return e;
}
function toast(msg, ms = 2600) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), ms);
}
function haversine(a, b) {
  const R = 6371000, r = Math.PI / 180;
  const dLat = (b[1] - a[1]) * r, dLon = (b[0] - a[0]) * r;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
function lineLength(coords) { let d = 0; for (let i = 1; i < coords.length; i++) d += haversine(coords[i - 1], coords[i]); return d; }
const fmtKm = (m) => (m / 1000).toFixed(2).replace('.', ',') + ' km';
function fmtDur(s) {
  s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : `${m}:${String(ss).padStart(2, '0')}`;
}
const fmtDate = (t) => new Date(t).toLocaleDateString('fi-FI', { day: 'numeric', month: 'numeric', year: 'numeric' });
const fmtCoord = (lon, lat) => `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
function download(filename, text, mime) {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = el('a', { href: url, download: filename }); document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
// Lisää puuttuva https:// (esim. 'www.ouka.fi/...'), hylkää muut kuin http(s)-osoitteet
function safeUrl(u) {
  u = String(u || '').trim(); if (!u || u === 'null') return null;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(u)) u = 'https://' + u.replace(/^\/+/, '');
  return /^https?:\/\//i.test(u) ? u : null;
}
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));

// Dialogi, palauttaa lomakkeen arvot tai null
function dialog(title, fields, okText = 'Tallenna') {
  const dlg = $('#dlg'); $('#dlg-title').textContent = title; $('#dlg-ok').textContent = okText;
  const body = $('#dlg-body'); body.innerHTML = '';
  for (const f of fields) {
    body.append(el('label', { for: 'f-' + f.name }, f.label));
    let input;
    if (f.type === 'select') {
      input = el('select', { id: 'f-' + f.name, name: f.name }, f.options.map(([v, t]) => el('option', { value: v }, t)));
      input.value = f.value ?? f.options[0][0];
    } else if (f.type === 'textarea') {
      input = el('textarea', { id: 'f-' + f.name, name: f.name, rows: 3 }); input.value = f.value ?? '';
    } else {
      input = el('input', { id: 'f-' + f.name, name: f.name, type: 'text' }); input.value = f.value ?? '';
    }
    body.append(input);
  }
  return new Promise((resolve) => {
    dlg.onclose = () => {
      if (dlg.returnValue !== 'ok') return resolve(null);
      const out = {}; for (const f of fields) out[f.name] = $('#f-' + f.name).value.trim(); resolve(out);
    };
    dlg.returnValue = ''; dlg.showModal();
    setTimeout(() => body.querySelector('input,select,textarea')?.focus(), 50);
  });
}

// ---------- Kartta ----------
const saved = store.get('view', { center: [24.94, 60.17], zoom: 10 });
const map = new maplibregl.Map({
  container: 'map', style: STYLE_URL, center: saved.center, zoom: saved.zoom,
  attributionControl: { compact: true, customAttribution: 'Digitraffic / Fintraffic, Traficom, OpenSeaMap' },
});
map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
const geolocate = new maplibregl.GeolocateControl({
  positionOptions: { enableHighAccuracy: true }, trackUserLocation: true, showAccuracyCircle: true,
});
map.addControl(geolocate, 'top-right');
map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');
map.on('moveend', () => store.set('view', { center: map.getCenter().toArray(), zoom: map.getZoom() }));

const emptyFC = () => ({ type: 'FeatureCollection', features: [] });

map.on('load', () => {
  // Rasteritasot (syvyys ja merimerkit) alimmaksi omista tasoista
  map.addSource('seamarks', { type: 'raster', tiles: [SEAMARK_TILES], tileSize: 256, minzoom: 9, maxzoom: 18,
    attribution: '© OpenSeaMap' });
  map.addLayer({ id: 'seamarks', type: 'raster', source: 'seamarks', minzoom: 9 });

  // Moottorikelkkareitit ja -urat (LIPAS)
  map.addSource('kelkka', { type: 'geojson', data: emptyFC(), attribution: 'Kelkkareitit: LIPAS, Jyväskylän yliopisto (CC BY 4.0)' });
  map.addLayer({ id: 'kelkka-casing', type: 'line', source: 'kelkka', layout: { 'line-join': 'round' },
    paint: { 'line-color': '#fff', 'line-width': ['interpolate', ['linear'], ['zoom'], 7, 3, 13, 7], 'line-opacity': 0.8 } });
  map.addLayer({ id: 'kelkka', type: 'line', source: 'kelkka', layout: { 'line-join': 'round' },
    paint: { 'line-color': ['match', ['get', 'tyyppikoodi'], 4421, '#7b2cbf', '#c77dff'],
      'line-width': ['interpolate', ['linear'], ['zoom'], 7, 1.5, 13, 4] } });
  map.addLayer({ id: 'kelkka-ura', type: 'line', source: 'kelkka', filter: ['==', ['get', 'tyyppikoodi'], 4422],
    paint: { 'line-color': '#fff', 'line-width': ['interpolate', ['linear'], ['zoom'], 7, 0.8, 13, 2], 'line-dasharray': [2, 3] } });

  // Reitit
  map.addSource('routes', { type: 'geojson', data: emptyFC() });
  map.addLayer({ id: 'routes-casing', type: 'line', source: 'routes',
    layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#fff', 'line-width': 7 } });
  map.addLayer({ id: 'routes', type: 'line', source: 'routes',
    layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': 4 } });

  // Nauhoitus / piirto
  map.addSource('track', { type: 'geojson', data: emptyFC() });
  map.addLayer({ id: 'track', type: 'line', source: 'track', filter: ['==', '$type', 'LineString'],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#e76f51', 'line-width': 5, 'line-dasharray': [1, 1.5] } });
  map.addLayer({ id: 'track-pts', type: 'circle', source: 'track', filter: ['==', '$type', 'Point'],
    paint: { 'circle-radius': 5, 'circle-color': '#fff', 'circle-stroke-color': '#e76f51', 'circle-stroke-width': 2 } });

  // Kelikamerat
  map.addSource('cams', { type: 'geojson', data: emptyFC() });
  map.addLayer({ id: 'cams', type: 'circle', source: 'cams',
    paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, 3, 12, 7], 'circle-color': '#0077b6',
      'circle-stroke-color': '#fff', 'circle-stroke-width': 1.5 } });

  // Laivat
  addShipIcons();
  map.addSource('ships', { type: 'geojson', data: emptyFC() });
  map.addLayer({ id: 'ships', type: 'symbol', source: 'ships',
    layout: { 'icon-image': ['case', ['>', ['get', 'sog'], 0.5], 'ship-moving', 'ship-still'],
      'icon-rotate': ['get', 'dir'], 'icon-rotation-alignment': 'map', 'icon-allow-overlap': true,
      'icon-size': ['interpolate', ['linear'], ['zoom'], 6, 0.5, 12, 0.9] } });

  // Lentokoneet
  addPlaneIcons();
  map.addSource('flights', { type: 'geojson', data: emptyFC() });
  map.addLayer({ id: 'flights', type: 'symbol', source: 'flights',
    layout: { 'icon-image': ['case', ['get', 'ground'], 'plane-ground', 'plane'],
      'icon-rotate': ['get', 'track'], 'icon-rotation-alignment': 'map', 'icon-allow-overlap': true,
      'icon-size': ['interpolate', ['linear'], ['zoom'], 5, 0.55, 10, 0.9],
      'text-field': ['step', ['zoom'], '', 8, ['get', 'flight']], 'text-size': 11, 'text-offset': [0, 1.3],
      'text-anchor': 'top', 'text-optional': true, 'text-font': ['Noto Sans Regular'] },
    paint: { 'text-color': '#003049', 'text-halo-color': '#fff', 'text-halo-width': 1.5 } });

  // Omat paikat päällimmäisenä
  map.addSource('places', { type: 'geojson', data: emptyFC() });
  addPlaceIcons();
  map.addLayer({ id: 'places', type: 'symbol', source: 'places',
    layout: { 'icon-image': ['concat', 'pi-', ['get', 'icon']], 'icon-allow-overlap': true, 'icon-anchor': 'bottom',
      'text-field': ['get', 'name'], 'text-size': 13, 'text-anchor': 'top', 'text-offset': [0, 0.2],
      'text-optional': true, 'text-font': ['Noto Sans Regular'] },
    paint: { 'text-color': '#1d3557', 'text-halo-color': '#fff', 'text-halo-width': 2 } });

  refreshPlaces(); refreshRoutes(); applyLayers();
  restoreRecording();

  // Klikkaukset
  map.on('click', 'places', (e) => { if (!drawing && !placing) showPlacePopup(places.find((p) => p.id === e.features[0].properties.id)); });
  map.on('click', 'cams', (e) => { if (!drawing && !placing) showCamPopup(e.features[0]); });
  map.on('click', 'ships', (e) => { if (!drawing && !placing) showShipPopup(e.features[0]); });
  map.on('click', 'flights', (e) => { if (!drawing && !placing) showFlightPopup(e.features[0]); });
  map.on('click', 'kelkka', (e) => {
    if (drawing || placing || map.queryRenderedFeatures(e.point, { layers: ['places', 'cams', 'ships', 'flights'] }).length) return;
    showKelkkaPopup(e.features[0], e.lngLat);
  });
  map.on('click', 'routes', (e) => {
    if (drawing || placing) return;
    const r = routes.find((x) => x.id === e.features[0].properties.id); if (r) showRoutePopup(r, e.lngLat);
  });
  for (const id of ['places', 'cams', 'ships', 'flights', 'routes', 'kelkka']) {
    map.on('mouseenter', id, () => (map.getCanvas().style.cursor = 'pointer'));
    map.on('mouseleave', id, () => (map.getCanvas().style.cursor = ''));
  }
  // Pitkä painallus = uusi paikka
  map.on('contextmenu', (e) => { if (!drawing) addPlaceAt(e.lngLat.lng, e.lngLat.lat); });
});

function addPlaceIcons() {
  // Emojit piirretään kuviksi, koska karttatekstin fontissa ei ole emojeita
  const s = 64;
  for (const icon of PLACE_ICONS) {
    const c = document.createElement('canvas'); c.width = c.height = s; const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.strokeStyle = '#1d3557'; g.lineWidth = 3;
    g.beginPath(); g.arc(s / 2, s / 2 - 4, 24, 0, Math.PI * 2); g.fill(); g.stroke();
    g.font = '30px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(icon, s / 2, s / 2 - 2);
    map.addImage('pi-' + icon, g.getImageData(0, 0, s, s), { pixelRatio: 2 });
  }
}
function addPlaneIcons() {
  const make = (color) => {
    const s = 40, c = document.createElement('canvas'); c.width = c.height = s; const g = c.getContext('2d');
    g.translate(s / 2, s / 2); g.fillStyle = color; g.strokeStyle = '#fff'; g.lineWidth = 1.5; g.beginPath();
    // Lentokoneen siluetti nokka ylöspäin
    const p = [[0, -17], [2.5, -12], [2.5, -4], [16, 4], [16, 7], [2.5, 3], [2, 12], [6, 15], [6, 17], [0, 15.5],
      [-6, 17], [-6, 15], [-2, 12], [-2.5, 3], [-16, 7], [-16, 4], [-2.5, -4], [-2.5, -12]];
    p.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); g.fill(); g.stroke();
    return g.getImageData(0, 0, s, s);
  };
  map.addImage('plane', make('#f4a261'), { pixelRatio: 1 });
  map.addImage('plane-ground', make('#8d99ae'), { pixelRatio: 1 });
}
function addShipIcons() {
  const make = (color, moving) => {
    const s = 32, c = document.createElement('canvas'); c.width = c.height = s; const g = c.getContext('2d');
    g.fillStyle = color; g.strokeStyle = '#fff'; g.lineWidth = 2; g.beginPath();
    if (moving) { g.moveTo(16, 2); g.lineTo(26, 28); g.lineTo(16, 22); g.lineTo(6, 28); g.closePath(); }
    else { g.arc(16, 16, 7, 0, Math.PI * 2); }
    g.fill(); g.stroke();
    return g.getImageData(0, 0, s, s);
  };
  map.addImage('ship-moving', make('#d62828', true), { pixelRatio: 1 });
  map.addImage('ship-still', make('#6c757d', false), { pixelRatio: 1 });
}

// ---------- Omat paikat ----------
function refreshPlaces() {
  map.getSource('places')?.setData({ type: 'FeatureCollection', features: places.map((p) => ({
    type: 'Feature', geometry: { type: 'Point', coordinates: [p.lon, p.lat] },
    properties: { id: p.id, name: p.name, icon: p.icon || '📍' } })) });
}
function savePlaces() { store.set('places', places); refreshPlaces(); }

async function addPlaceAt(lon, lat) {
  const v = await dialog('Uusi paikka', [
    { name: 'name', label: 'Nimi', value: '' },
    { name: 'icon', label: 'Kuvake', type: 'select', options: PLACE_ICONS.map((i) => [i, i]) },
    { name: 'note', label: 'Muistiinpano', type: 'textarea' },
  ]);
  if (!v) return;
  places.push({ id: uid(), name: v.name || 'Nimetön paikka', icon: v.icon, note: v.note, lon, lat, created: Date.now() });
  savePlaces(); toast('Paikka tallennettu');
  if (currentPanel === 'places') openPanel('places');
}
async function editPlace(p) {
  const v = await dialog('Muokkaa paikkaa', [
    { name: 'name', label: 'Nimi', value: p.name },
    { name: 'icon', label: 'Kuvake', type: 'select', options: PLACE_ICONS.map((i) => [i, i]), value: p.icon },
    { name: 'note', label: 'Muistiinpano', type: 'textarea', value: p.note },
  ]);
  if (!v) return;
  Object.assign(p, { name: v.name || p.name, icon: v.icon, note: v.note });
  savePlaces(); if (currentPanel === 'places') openPanel('places');
}
function deletePlace(p) {
  places = places.filter((x) => x !== p); savePlaces(); toast('Paikka poistettu');
  if (currentPanel === 'places') openPanel('places');
}
let popup = null;
function openPopup(lngLat, node) {
  popup?.remove();
  popup = new maplibregl.Popup({ maxWidth: '320px' }).setLngLat(lngLat).setDOMContent(node).addTo(map);
}
function navLink(lon, lat) {
  return el('a', { class: 'btn small', href: `https://www.google.com/maps/dir/?api=1&destination=${lat},${lon}`, target: '_blank', rel: 'noopener' }, 'Reittiohjeet ↗');
}
function showPlacePopup(p) {
  if (!p) return;
  openPopup([p.lon, p.lat], el('div', { class: 'popup' },
    el('h3', {}, `${p.icon || '📍'} ${p.name}`),
    p.note ? el('div', {}, p.note) : null,
    el('div', { class: 'sub' }, fmtCoord(p.lon, p.lat)),
    el('div', { class: 'actions', style: 'margin-top:8px' },
      navLink(p.lon, p.lat),
      el('button', { class: 'btn small', onclick: () => { popup.remove(); editPlace(p); } }, 'Muokkaa'),
      el('button', { class: 'btn small', onclick: () => { popup.remove(); deletePlace(p); } }, 'Poista'),
    )));
}

let placing = false;
function startPlacing() {
  closePanel(); placing = true; $('#crosshair').hidden = false; $('#placebar').hidden = false;
}
function stopPlacing() { placing = false; $('#crosshair').hidden = true; $('#placebar').hidden = true; }
$('#place-here').onclick = () => { const c = map.getCenter(); stopPlacing(); addPlaceAt(c.lng, c.lat); };
$('#place-cancel').onclick = stopPlacing;

async function addPlaceFromGps() {
  toast('Haetaan sijaintia…');
  navigator.geolocation.getCurrentPosition(
    (pos) => { map.flyTo({ center: [pos.coords.longitude, pos.coords.latitude], zoom: Math.max(map.getZoom(), 15) });
      addPlaceAt(pos.coords.longitude, pos.coords.latitude); },
    (err) => toast('Sijaintia ei saatu: ' + err.message),
    { enableHighAccuracy: true, timeout: 15000 });
}

// ---------- Reitit ----------
function refreshRoutes() {
  map.getSource('routes')?.setData({ type: 'FeatureCollection', features: routes.filter((r) => r.visible !== false).map((r) => ({
    type: 'Feature', geometry: { type: 'LineString', coordinates: r.coords.map((c) => [c[0], c[1]]) },
    properties: { id: r.id, color: (MODES[r.mode] || MODES.kavely).color } })) });
}
function saveRoutes() { store.set('routes', routes); refreshRoutes(); }
function fitCoords(coords) {
  if (!coords.length) return;
  const b = coords.reduce((bb, c) => bb.extend([c[0], c[1]]), new maplibregl.LngLatBounds([coords[0][0], coords[0][1]], [coords[0][0], coords[0][1]]));
  map.fitBounds(b, { padding: 60, maxZoom: 16 });
}
function routeSub(r) {
  const m = MODES[r.mode] || MODES.kavely;
  return `${m.icon} ${m.label} · ${fmtKm(r.distance)}${r.duration ? ' · ' + fmtDur(r.duration) : ''} · ${fmtDate(r.created)}`;
}
function showRoutePopup(r, lngLat) {
  openPopup(lngLat, el('div', { class: 'popup' },
    el('h3', {}, r.name), el('div', { class: 'sub' }, routeSub(r)),
    el('div', { class: 'actions', style: 'margin-top:8px' },
      el('button', { class: 'btn small', onclick: () => exportGpx([r]) }, 'GPX'),
      el('button', { class: 'btn small', onclick: () => { popup.remove(); editRoute(r); } }, 'Muokkaa'),
    )));
}
async function editRoute(r) {
  const v = await dialog('Muokkaa reittiä', [
    { name: 'name', label: 'Nimi', value: r.name },
    { name: 'mode', label: 'Kulkutapa', type: 'select', options: Object.entries(MODES).map(([k, m]) => [k, `${m.icon} ${m.label}`]), value: r.mode },
  ]);
  if (!v) return; r.name = v.name || r.name; r.mode = v.mode; saveRoutes();
  if (currentPanel === 'routes') openPanel('routes');
}
async function finishRoute(coords, source, mode, duration) {
  if (coords.length < 2) { toast('Reitissä on liian vähän pisteitä'); return false; }
  const v = await dialog('Tallenna reitti', [
    { name: 'name', label: 'Nimi', value: `${MODES[mode].label} ${fmtDate(Date.now())}` },
    { name: 'mode', label: 'Kulkutapa', type: 'select', options: Object.entries(MODES).map(([k, m]) => [k, `${m.icon} ${m.label}`]), value: mode },
  ]);
  if (!v) return false;
  routes.unshift({ id: uid(), name: v.name, mode: v.mode, coords, distance: lineLength(coords), duration: duration || 0,
    source, created: Date.now(), visible: true });
  saveRoutes(); toast('Reitti tallennettu'); return true;
}

// GPS-nauhoitus
let rec = null; // { mode, coords, start, watchId, wake, timer }
async function startRecording(mode, resume) {
  if (!('geolocation' in navigator)) return toast('Laite ei tue paikannusta');
  closePanel();
  rec = resume || { mode, coords: [], start: Date.now() };
  rec.watchId = navigator.geolocation.watchPosition(onRecPos, (err) => toast('GPS: ' + err.message),
    { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });
  await keepAwake();
  $('#recbar').hidden = false; updateRecBar();
  rec.timer = setInterval(updateRecBar, 1000);
  try { if (geolocate._watchState !== 'ACTIVE_LOCK') geolocate.trigger(); } catch { /* ei kriittinen */ }
  toast(`Nauhoitus alkoi (${MODES[rec.mode].label}). Pidä näyttö päällä.`, 4000);
}
function onRecPos(pos) {
  const { longitude: lon, latitude: lat, accuracy, altitude } = pos.coords;
  if (accuracy > 50) return; // epätarkat pisteet pois
  const pt = [+lon.toFixed(6), +lat.toFixed(6), altitude != null ? Math.round(altitude) : null, pos.timestamp];
  const last = rec.coords[rec.coords.length - 1];
  if (last && haversine(last, pt) < 5) return;
  rec.coords.push(pt);
  store.set('rec', { mode: rec.mode, coords: rec.coords, start: rec.start });
  drawTrack(rec.coords, false); updateRecBar();
}
function updateRecBar() {
  if (!rec) return;
  $('#rec-info').textContent = `${MODES[rec.mode].icon} ${fmtKm(lineLength(rec.coords))} · ${fmtDur((Date.now() - rec.start) / 1000)}`;
}
async function stopRecording() {
  if (!rec) return;
  navigator.geolocation.clearWatch(rec.watchId); clearInterval(rec.timer); releaseWake();
  const r = rec; rec = null; $('#recbar').hidden = true;
  const ok = await finishRoute(r.coords, 'gps', r.mode, (Date.now() - r.start) / 1000);
  if (ok || confirmDiscard()) { store.set('rec', null); drawTrack([], false); }
  else { rec = r; startRecording(r.mode, r); }
}
function confirmDiscard() { return window.confirm ? window.confirm('Hylätäänkö nauhoitettu reitti?') : true; }
$('#rec-stop').onclick = stopRecording;
function restoreRecording() {
  const r = store.get('rec', null);
  if (r && r.coords) {
    toast('Keskeneräinen nauhoitus jatkuu', 4000);
    drawTrack(r.coords, false); startRecording(r.mode, { mode: r.mode, coords: r.coords, start: r.start });
  }
}
let wakeLock = null;
async function keepAwake() { try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* ei tukea */ } }
function releaseWake() { try { wakeLock?.release(); } catch { } wakeLock = null; }
document.addEventListener('visibilitychange', () => { if (rec && document.visibilityState === 'visible') keepAwake(); });

function drawTrack(coords, withPoints) {
  const feats = [];
  if (coords.length > 1) feats.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: coords.map((c) => [c[0], c[1]]) } });
  if (withPoints) for (const c of coords) feats.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [c[0], c[1]] } });
  map.getSource('track')?.setData({ type: 'FeatureCollection', features: feats });
}

// Piirto käsin
let drawing = null; // { mode, coords }
function startDrawing(mode) {
  closePanel(); drawing = { mode, coords: [] }; $('#drawbar').hidden = false; updateDrawBar();
  map.getCanvas().style.cursor = 'crosshair';
}
function updateDrawBar() {
  $('#draw-info').textContent = `${MODES[drawing.mode].icon} ${drawing.coords.length} pistettä · ${fmtKm(lineLength(drawing.coords))}`;
  drawTrack(drawing.coords, true);
}
map.on('click', (e) => {
  if (!drawing) return;
  drawing.coords.push([+e.lngLat.lng.toFixed(6), +e.lngLat.lat.toFixed(6)]); updateDrawBar();
});
$('#draw-undo').onclick = () => { drawing?.coords.pop(); if (drawing) updateDrawBar(); };
$('#draw-cancel').onclick = endDrawing;
$('#draw-done').onclick = async () => { const d = drawing; if (await finishRoute(d.coords, 'piirretty', d.mode)) endDrawing(); };
function endDrawing() { drawing = null; $('#drawbar').hidden = true; drawTrack([], false); map.getCanvas().style.cursor = ''; }

// ---------- GPX / varmuuskopio ----------
function exportGpx(list, wpts = []) {
  const t = (ms) => (ms ? `<time>${new Date(ms).toISOString()}</time>` : '');
  const pt = (tag, c) => `<${tag} lat="${c[1]}" lon="${c[0]}">${c[2] != null ? `<ele>${c[2]}</ele>` : ''}${t(c[3])}</${tag}>`;
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Kartta" xmlns="http://www.topografix.com/GPX/1/1">
${wpts.map((p) => `<wpt lat="${p.lat}" lon="${p.lon}"><name>${esc(p.name)}</name>${p.note ? `<desc>${esc(p.note)}</desc>` : ''}</wpt>`).join('\n')}
${list.map((r) => `<trk><name>${esc(r.name)}</name><type>${esc(r.mode)}</type><trkseg>
${r.coords.map((c) => pt('trkpt', c)).join('\n')}
</trkseg></trk>`).join('\n')}
</gpx>`;
  const name = list.length === 1 && !wpts.length ? list[0].name : 'kartta';
  download(name.replace(/[^\wåäöÅÄÖ\- ]+/g, '_') + '.gpx', xml, 'application/gpx+xml');
}
function importGpx(text, filename) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('GPX-tiedostoa ei voitu lukea');
  const num = (n, sel) => { const v = n.querySelector(sel)?.textContent; return v != null && v !== '' ? +v : null; };
  let nR = 0, nP = 0;
  const addLine = (name, pts, type) => {
    const coords = [...pts].map((p) => [+(+p.getAttribute('lon')).toFixed(6), +(+p.getAttribute('lat')).toFixed(6),
      num(p, 'ele'), p.querySelector('time') ? Date.parse(p.querySelector('time').textContent) : null]);
    if (coords.length < 2) return;
    const times = coords.map((c) => c[3]).filter(Boolean);
    routes.unshift({ id: uid(), name: name || filename, mode: MODES[type] ? type : 'kavely', coords,
      distance: lineLength(coords), duration: times.length > 1 ? (times[times.length - 1] - times[0]) / 1000 : 0,
      source: 'tuotu', created: Date.now(), visible: true });
    nR++;
  };
  doc.querySelectorAll('trk').forEach((trk) => addLine(trk.querySelector('name')?.textContent, trk.querySelectorAll('trkpt'), trk.querySelector('type')?.textContent));
  doc.querySelectorAll('rte').forEach((rte) => addLine(rte.querySelector('name')?.textContent, rte.querySelectorAll('rtept'), rte.querySelector('type')?.textContent));
  doc.querySelectorAll('wpt').forEach((w) => {
    places.push({ id: uid(), name: w.querySelector('name')?.textContent || 'Reittipiste', note: w.querySelector('desc')?.textContent || '',
      icon: '📍', lon: +w.getAttribute('lon'), lat: +w.getAttribute('lat'), created: Date.now() }); nP++;
  });
  saveRoutes(); savePlaces();
  toast(`Tuotu: ${nR} reittiä, ${nP} paikkaa`);
  if (routes[0] && nR) fitCoords(routes[0].coords);
}
function exportBackup() {
  download(`kartta-varmuuskopio-${new Date().toISOString().slice(0, 10)}.json`,
    JSON.stringify({ app: 'kartta', version: 1, exported: new Date().toISOString(), places, routes }), 'application/json');
}
function importBackup(text) {
  const d = JSON.parse(text);
  if (d.app !== 'kartta') throw new Error('Ei Kartta-varmuuskopio');
  const ids = new Set([...places, ...routes].map((x) => x.id));
  const np = (d.places || []).filter((p) => !ids.has(p.id)), nr = (d.routes || []).filter((r) => !ids.has(r.id));
  places.push(...np); routes.push(...nr); savePlaces(); saveRoutes();
  toast(`Palautettu: ${np.length} paikkaa, ${nr.length} reittiä`);
}
$('#file-input').onchange = async (e) => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    const text = await f.text();
    if (/\.gpx$/i.test(f.name) || text.trimStart().startsWith('<')) importGpx(text, f.name.replace(/\.gpx$/i, ''));
    else importBackup(text);
    if (currentPanel) openPanel(currentPanel);
  } catch (err) { toast('Tuonti epäonnistui: ' + err.message, 4000); }
};

// ---------- Kelikamerat (Digitraffic) ----------
let camsLoaded = false;
async function loadCams() {
  if (camsLoaded) return;
  try {
    const res = await fetch('https://tie.digitraffic.fi/api/weathercam/v1/stations', { headers: { 'Digitraffic-User': DT_USER } });
    const fc = await res.json();
    fc.features = fc.features.filter((f) => f.properties.collectionStatus !== 'REMOVED_PERMANENTLY')
      .map((f) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: f.geometry.coordinates.slice(0, 2) },
        properties: { id: f.properties.id, name: f.properties.name,
          presets: JSON.stringify((f.properties.presets || []).filter((p) => p.inCollection !== false).map((p) => p.id)) } }));
    map.getSource('cams').setData(fc); camsLoaded = true;
    toast(`${fc.features.length} kelikameraa`);
  } catch (e) { toast('Kelikameroiden haku epäonnistui'); }
}
function showCamPopup(f) {
  const presets = JSON.parse(f.properties.presets || '[]');
  const t = Date.now();
  openPopup(f.geometry.coordinates, el('div', { class: 'popup' },
    el('h3', {}, f.properties.name.replace(/_/g, ' ')),
    el('div', { class: 'sub' }, presets.length > 1 ? `${presets.length} kuvaa – pyyhkäise sivulle` : ''),
    el('div', { class: 'cams' }, presets.map((id) => el('img', { src: `https://weathercam.digitraffic.fi/${id}.jpg?t=${t}`, alt: id, loading: 'lazy' }))),
    el('div', { class: 'sub' }, 'Lähde: Fintraffic / digitraffic.fi, CC BY 4.0')));
}

// ---------- Laivat (Digitraffic AIS) ----------
let shipTimer = null, shipAbort = null;
const NAVSTAT = ['Konevoimalla', 'Ankkurissa', 'Ei ohjattavissa', 'Rajoitettu ohjailukyky', 'Syväyksen rajoittama', 'Kiinnitetty',
  'Karilla', 'Kalastaa', 'Purjehtii', '', '', 'Hinaa', 'Työntää', '', 'AIS-SART', 'Ei tietoa'];
async function loadShips() {
  if (!layerState.ships) return;
  if (map.getZoom() < 6) { map.getSource('ships').setData(emptyFC()); return; }
  const b = map.getBounds(), c = b.getCenter();
  const radiusKm = Math.min(300, Math.ceil(haversine([c.lng, c.lat], [b.getEast(), b.getNorth()]) / 1000));
  shipAbort?.abort(); shipAbort = new AbortController();
  try {
    const url = `https://meri.digitraffic.fi/api/ais/v1/locations?latitude=${c.lat.toFixed(4)}&longitude=${c.lng.toFixed(4)}&radius=${radiusKm}`
      + `&from=${Date.now() - 30 * 60 * 1000}`;
    const res = await fetch(url, { headers: { 'Digitraffic-User': DT_USER }, signal: shipAbort.signal });
    const fc = await res.json();
    fc.features.forEach((f) => {
      const p = f.properties; const hdg = p.heading >= 0 && p.heading < 360 ? p.heading : p.cog;
      p.dir = hdg >= 0 && hdg < 360 ? hdg : 0;
    });
    map.getSource('ships').setData(fc);
  } catch (e) { if (e.name !== 'AbortError') toast('Laivojen haku epäonnistui'); }
}
async function showShipPopup(f) {
  const p = f.properties;
  const body = el('div', { class: 'popup' }, el('h3', {}, `MMSI ${p.mmsi}`), el('div', { class: 'sub' }, 'Haetaan tietoja…'));
  openPopup(f.geometry.coordinates, body);
  const rows = [
    ['Nopeus', `${(+p.sog).toFixed(1)} solmua`], ['Kurssi', `${Math.round(p.cog)}°`],
    ['Tila', NAVSTAT[p.navStat] || '–'], ['Päivitetty', new Date(+p.timestampExternal).toLocaleTimeString('fi-FI')],
  ];
  try {
    const res = await fetch(`https://meri.digitraffic.fi/api/ais/v1/vessels/${p.mmsi}`, { headers: { 'Digitraffic-User': DT_USER } });
    if (res.ok) {
      const v = await res.json();
      body.querySelector('h3').textContent = v.name || `MMSI ${p.mmsi}`;
      if (v.destination) rows.unshift(['Määränpää', v.destination]);
      if (v.callSign) rows.push(['Kutsutunnus', v.callSign]);
      if (v.imo) rows.push(['IMO', v.imo]);
      if (v.draught) rows.push(['Syväys', `${(v.draught / 10).toFixed(1)} m`]);
    }
  } catch { /* näytetään perustiedot */ }
  body.querySelector('.sub').textContent = '';
  body.append(el('table', {}, rows.map(([k, v]) => el('tr', {}, el('td', {}, k), el('td', {}, v)))),
    el('div', { class: 'sub', style: 'margin-top:6px' }, 'Lähde: Fintraffic / digitraffic.fi, CC BY 4.0'));
}
let shipMoveT = null;
map.on('moveend', () => { if (layerState.ships) { clearTimeout(shipMoveT); shipMoveT = setTimeout(loadShips, 600); } });

// ---------- Lentoliikenne (välipalvelimen kautta) ----------
let flightTimer = null, flightAbort = null, flightWarned = false, lastFlights = [], lastFlightSource = '';
async function loadFlights() {
  if (!layerState.flights) return;
  if (!proxyUrl) {
    if (!flightWarned) { toast('Lentoliikenne tarvitsee välipalvelimen osoitteen: Lisää → Välipalvelin', 6000); flightWarned = true; }
    return;
  }
  if (map.getZoom() < 5) { map.getSource('flights').setData(emptyFC()); return; }
  const b = map.getBounds(), c = b.getCenter();
  const nm = Math.min(250, Math.ceil(haversine([c.lng, c.lat], [b.getEast(), b.getNorth()]) / 1852));
  flightAbort?.abort(); flightAbort = new AbortController();
  try {
    const res = await fetch(`${proxyUrl.replace(/\/$/, '')}/lennot?lat=${c.lat.toFixed(2)}&lon=${c.lng.toFixed(2)}&dist=${nm}`, { signal: flightAbort.signal });
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || res.status);
    lastFlights = d.ac; lastFlightSource = d.source;
    map.getSource('flights').setData({ type: 'FeatureCollection', features: d.ac.map((a) => ({
      type: 'Feature', geometry: { type: 'Point', coordinates: [a.lon, a.lat] },
      properties: { ...a, track: a.track ?? 0, ground: !!a.ground, src: d.source } })) });
  } catch (e) { if (e.name !== 'AbortError') toast('Lentojen haku epäonnistui: ' + e.message); }
}
function showFlightPopup(f) {
  const a = f.properties;
  const ft = a.alt === null || a.alt === undefined || a.alt === 'null' ? null : +a.alt;
  const rows = [
    ['Tunnus', a.flight || '–'], ['Rekisteri', a.reg || '–'], ['Konetyyppi', [a.type, a.desc].filter(Boolean).join(' · ') || '–'],
    ['Korkeus', a.ground === true || a.ground === 'true' ? 'maassa' : ft !== null ? `${Math.round(ft * 0.3048).toLocaleString('fi-FI')} m (${ft.toLocaleString('fi-FI')} ft)` : '–'],
    ['Nopeus', a.gs && a.gs !== 'null' ? `${Math.round(a.gs * 1.852)} km/h (${Math.round(a.gs)} kn)` : '–'],
    ['Suunta', `${Math.round(a.track)}°`],
  ];
  if (a.vs && a.vs !== 'null' && Math.abs(a.vs) > 200) rows.push(['Pystynopeus', `${a.vs > 0 ? '↑' : '↓'} ${Math.abs(Math.round(a.vs * 0.00508 * 10) / 10)} m/s`]);
  if (a.squawk) rows.push(['Squawk', a.squawk]);
  const links = el('div', { class: 'actions', style: 'margin-top:8px' });
  if (a.flight) links.append(el('a', { class: 'btn small', href: `https://www.flightradar24.com/${encodeURIComponent(a.flight)}`, target: '_blank', rel: 'noopener' }, 'Flightradar24 ↗'));
  if (a.hex) links.append(el('a', { class: 'btn small', href: `https://globe.airplanes.live/?icao=${a.hex}`, target: '_blank', rel: 'noopener' }, 'Reitti & historia ↗'));
  const title = el('h3', {}, `✈️ ${a.flight || a.reg || a.hex}`);
  const table = el('table', {}, rows.map(([k, v]) => el('tr', {}, el('td', {}, k), el('td', {}, v))));
  const srcNote = el('div', { class: 'sub' }, `Lähde: ${a.src} (ADS-B, vapaaehtoisten vastaanottimet)`);
  openPopup(f.geometry.coordinates, el('div', { class: 'popup' }, title, table, links, srcNote));
  if (a.flight) addFlightRoute(a.flight, title, table, srcNote);
}

// Lentoyhtiö, reitti ja lennon numero kutsutunnuksesta (adsbdb.com, avoin reittitietokanta)
const routeCache = new Map();
async function addFlightRoute(callsign, title, table, srcNote) {
  let r = routeCache.get(callsign);
  if (r === undefined) {
    try {
      const res = await fetch(`https://api.adsbdb.com/v0/callsign/${encodeURIComponent(callsign)}`);
      r = res.ok ? (await res.json()).response?.flightroute || null : null;
    } catch { r = null; }
    routeCache.set(callsign, r);
  }
  if (!table.isConnected) return;
  if (!r) { table.append(el('tr', {}, el('td', {}, 'Reitti'), el('td', {}, 'ei tiedossa'))); return; }
  const ap = (x) => x ? `${x.municipality || x.name} (${x.iata_code || x.icao_code})` : '?';
  const add = (k, v, first) => { const tr = el('tr', {}, el('td', {}, k), el('td', {}, v)); first ? table.prepend(tr) : table.append(tr); };
  // Numeerisesta tunnuksesta saadaan lennon numero (FIN535 → AY535); kirjaimellisista (FIN9PE) ei
  const icaoAl = r.airline?.icao, iataAl = r.airline?.iata;
  const m = icaoAl && callsign.startsWith(icaoAl) ? callsign.slice(icaoAl.length).match(/^0*(\d{1,4})$/) : null;
  const flightNo = m && iataAl ? iataAl + m[1] : null;
  if (r.origin || r.destination) add('Reitti', `${ap(r.origin)} → ${ap(r.destination)}`, true);
  if (flightNo) { add('Lento', flightNo, true); title.textContent = `✈️ ${flightNo}`; }
  if (r.airline?.name) add('Lentoyhtiö', r.airline.name, true);
  srcNote.textContent += ' · Reitti: adsbdb.com';
}
let flightMoveT = null;
map.on('moveend', () => { if (layerState.flights) { clearTimeout(flightMoveT); flightMoveT = setTimeout(loadFlights, 600); } });

// ---------- Moottorikelkkareitit (LIPAS WFS) ----------
// Haetaan 1°×1° ruuduittain vain näkyvältä alueelta; kerran haettu ruutu muistetaan.
const kelkkaFeatures = new Map(), kelkkaCells = new Set();
let kelkkaBusy = false;
async function loadKelkka() {
  if (!layerState.kelkka || kelkkaBusy || !map.getSource('kelkka')) return;
  if (map.getZoom() < 7) { toast('Kelkkareitit näkyvät lähempää (zoomaa sisään)'); return; }
  const b = map.getBounds(), cells = [];
  for (let x = Math.floor(b.getWest()); x < Math.ceil(b.getEast()); x++)
    for (let y = Math.floor(b.getSouth()); y < Math.ceil(b.getNorth()); y++)
      if (!kelkkaCells.has(`${x},${y}`) && x >= 19 && x <= 31 && y >= 59 && y <= 70) cells.push([x, y]);
  if (!cells.length) return;
  kelkkaBusy = true;
  const props = 'nimi_fi,www,lisatieto_fi,reitin_pituus_km,kunta_nimi_fi,yllapitaja,tyyppikoodi,the_geom';
  try {
    for (const [x, y] of cells) {
      const url = 'https://lipas.fi/geoserver/ows?service=WFS&version=1.0.0&request=GetFeature'
        + '&typeName=lipas:lipas_4421_moottorikelkkareitti,lipas:lipas_4422_moottorikelkkaura'
        + `&outputFormat=application/json&srsName=EPSG:4326&propertyName=(${props})(${props})&bbox=${x},${y},${x + 1},${y + 1},EPSG:4326`;
      const res = await fetch(url); const fc = await res.json();
      for (const f of fc.features) kelkkaFeatures.set(f.id, f);
      kelkkaCells.add(`${x},${y}`);
    }
    map.getSource('kelkka').setData({ type: 'FeatureCollection', features: [...kelkkaFeatures.values()] });
  } catch (e) { toast('Kelkkareittien haku epäonnistui'); }
  kelkkaBusy = false;
}
function showKelkkaPopup(f, lngLat) {
  const p = f.properties;
  const rows = [['Tyyppi', p.tyyppikoodi === 4421 ? 'Moottorikelkkareitti (virallinen)' : 'Moottorikelkkaura']];
  if (p.reitin_pituus_km && p.reitin_pituus_km !== 'null') rows.push(['Pituus', `${String(p.reitin_pituus_km).replace('.', ',')} km`]);
  if (p.kunta_nimi_fi && p.kunta_nimi_fi !== 'null') rows.push(['Kunta', p.kunta_nimi_fi]);
  if (p.yllapitaja && p.yllapitaja !== 'null') rows.push(['Ylläpitäjä', p.yllapitaja]);
  openPopup(lngLat, el('div', { class: 'popup' },
    el('h3', {}, `🛷 ${p.nimi_fi && p.nimi_fi !== 'null' ? p.nimi_fi : 'Kelkkareitti'}`),
    el('table', {}, rows.map(([k, v]) => el('tr', {}, el('td', {}, k), el('td', {}, v)))),
    p.lisatieto_fi && p.lisatieto_fi !== 'null' ? el('div', { style: 'margin-top:6px;font-size:13px' }, p.lisatieto_fi) : null,
    safeUrl(p.www) ? el('div', { class: 'actions', style: 'margin-top:8px' },
      el('a', { class: 'btn small', href: safeUrl(p.www), target: '_blank', rel: 'noopener' }, 'Reitin sivu ↗')) : null,
    el('div', { class: 'sub', style: 'margin-top:6px' }, 'Lähde: LIPAS, Jyväskylän yliopisto (CC BY 4.0). Tarkista reitin kunto ja auki olo ylläpitäjältä.')));
}
let kelkkaMoveT = null;
map.on('moveend', () => { if (layerState.kelkka) { clearTimeout(kelkkaMoveT); kelkkaMoveT = setTimeout(loadKelkka, 500); } });

// ---------- Syvyystiedot (Traficom) ----------
let depthState = 'none'; // none | testing | ok | failed
async function setupDepth() {
  if (depthState === 'ok' || depthState === 'testing') return;
  depthState = 'testing';
  // Testiruutu Helsingin edustalta (EPSG:3857)
  const bbox = '2770000,8430000,2790000,8450000';
  const errors = [];
  for (const tpl of DEPTH_CANDIDATES) {
    const url = tpl.replace('{bbox-epsg-3857}', bbox);
    try {
      const res = await fetch(url);
      const type = res.headers.get('content-type') || '';
      if (res.ok && type.startsWith('image/')) {
        const before = map.getLayer('seamarks') ? 'seamarks' : undefined;
        map.addSource('depth', { type: 'raster', tiles: [tpl], tileSize: 256, minzoom: 8,
          attribution: 'Lähde: Traficom. Ei navigointikäyttöön. Ei täytä virallisen merikartan vaatimuksia.' });
        map.addLayer({ id: 'depth', type: 'raster', source: 'depth', minzoom: 8, paint: { 'raster-opacity': 0.85 } }, before);
        depthState = 'ok'; applyLayers(); return;
      }
      const txt = (await res.text()).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
      errors.push(`${res.status}: ${txt || type}`);
    } catch (e) {
      errors.push('esto (CORS) tai verkkovirhe');
    }
  }
  depthState = 'failed';
  const msg = errors.every((e) => e.startsWith('esto'))
    ? 'Syvyystiedot: Traficomin palvelu ei salli hakua suoraan selaimesta. Tarvitaan välipalvelin.'
    : 'Syvyystiedot eivät latautuneet: ' + errors[errors.length - 1];
  depthError = msg; toast(msg, 8000);
  if (currentPanel === 'layers') openPanel('layers');
}
let depthError = '';

// ---------- Tasojen näkyvyys ----------
function applyLayers() {
  if (layerState.depth && depthState === 'none') setupDepth();
  const vis = (id, on) => map.getLayer(id) && map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
  vis('cams', layerState.cams); vis('ships', layerState.ships); vis('depth', layerState.depth); vis('seamarks', layerState.seamarks);
  if (layerState.cams) loadCams();
  clearInterval(shipTimer);
  if (layerState.ships) { loadShips(); shipTimer = setInterval(() => document.visibilityState === 'visible' && loadShips(), 30000); }
  vis('flights', layerState.flights);
  for (const id of ['kelkka', 'kelkka-casing', 'kelkka-ura']) vis(id, layerState.kelkka);
  if (layerState.kelkka) loadKelkka();
  if (typeof applyLipasLayers === 'function' && (layerState.ladut || layerState.luistelu || lipasReady)) applyLipasLayers();
  if (typeof applyFuelLayer === 'function' && (layerState.fuel || fuelReady)) applyFuelLayer();
  clearInterval(flightTimer);
  if (layerState.flights) { loadFlights(); flightTimer = setInterval(() => document.visibilityState === 'visible' && loadFlights(), 15000); }
  if (layerState.depth && map.getZoom() < 8) toast('Syvyystiedot näkyvät lähempää (zoomaa sisään)');
}
function setLayer(key, on) { layerState[key] = on; store.set('layers', layerState); applyLayers(); }

// ---------- Paneelit ----------
let currentPanel = null;
function closePanel() {
  $('#panel').hidden = true; currentPanel = null;
  document.querySelectorAll('#toolbar button').forEach((b) => b.classList.remove('active'));
}
function openPanel(name) {
  currentPanel = name;
  document.querySelectorAll('#toolbar button').forEach((b) => b.classList.toggle('active', b.dataset.panel === name));
  const body = $('#panel-body'); body.innerHTML = '';
  const titles = { places: 'Omat paikat', routes: 'Reitit', layers: 'Karttatasot', fuel: 'Polttoaine', more: 'Lisää' };
  $('#panel-title').textContent = titles[name];
  PANELS[name](body);
  $('#panel').hidden = false;
}
$('#panel-close').onclick = closePanel;
document.querySelectorAll('#toolbar button').forEach((b) => (b.onclick = () => (currentPanel === b.dataset.panel ? closePanel() : openPanel(b.dataset.panel))));

const PANELS = {
  fuel(body) { renderFuelPanel(body); },
  places(body) {
    body.append(el('div', { class: 'actions' },
      el('button', { class: 'btn primary', onclick: addPlaceFromGps }, '📍 Nykyinen sijainti'),
      el('button', { class: 'btn', onclick: startPlacing }, '＋ Valitse kartalta')));
    if (!places.length) return body.append(el('div', { class: 'empty' }, 'Ei vielä paikkoja. Vinkki: paina karttaa pitkään lisätäksesi paikan.'));
    const c = map.getCenter().toArray();
    [...places].sort((a, b) => haversine(c, [a.lon, a.lat]) - haversine(c, [b.lon, b.lat])).forEach((p) => body.append(
      el('div', { class: 'row' },
        el('div', { style: 'font-size:22px' }, p.icon || '📍'),
        el('div', { class: 'grow', onclick: () => { closePanel(); map.flyTo({ center: [p.lon, p.lat], zoom: Math.max(map.getZoom(), 14) }); showPlacePopup(p); } },
          el('div', { class: 'title' }, p.name), el('div', { class: 'sub' }, `${fmtKm(haversine(c, [p.lon, p.lat]))} kartan keskeltä${p.note ? ' · ' + p.note : ''}`)),
        el('button', { class: 'btn small', onclick: () => editPlace(p) }, '✎'))));
  },
  routes(body) {
    body.append(el('h4', {}, 'Nauhoita GPS:llä'));
    if (rec) body.append(el('div', { class: 'empty' }, 'Nauhoitus on käynnissä.'));
    else body.append(el('div', { class: 'modes' }, Object.entries(MODES).map(([k, m]) =>
      el('button', { class: 'btn', onclick: () => startRecording(k) }, `${m.icon} ${m.label}`))));
    body.append(el('h4', {}, 'Piirrä kartalle'));
    body.append(el('div', { class: 'modes' }, Object.entries(MODES).map(([k, m]) =>
      el('button', { class: 'btn', onclick: () => startDrawing(k) }, `${m.icon} ${m.label}`))));
    body.append(el('h4', {}, `Tallennetut (${routes.length})`));
    if (!routes.length) body.append(el('div', { class: 'empty' }, 'Ei vielä reittejä.'));
    routes.forEach((r) => {
      const cb = el('input', { type: 'checkbox', title: 'Näytä kartalla' }); cb.checked = r.visible !== false;
      cb.onchange = () => { r.visible = cb.checked; saveRoutes(); };
      body.append(el('div', { class: 'row' }, cb,
        el('div', { class: 'grow', onclick: () => { r.visible = true; saveRoutes(); closePanel(); fitCoords(r.coords); } },
          el('div', { class: 'title' }, r.name), el('div', { class: 'sub' }, routeSub(r))),
        el('button', { class: 'btn small', onclick: () => exportGpx([r]) }, 'GPX'),
        el('button', { class: 'btn small', onclick: () => editRoute(r) }, '✎'),
        el('button', { class: 'btn small', onclick: () => { routes = routes.filter((x) => x !== r); saveRoutes(); openPanel('routes'); toast('Reitti poistettu'); } }, '🗑')));
    });
    body.append(el('div', { class: 'actions', style: 'margin-top:12px' },
      el('button', { class: 'btn', onclick: () => $('#file-input').click() }, '⬆ Tuo GPX')));
  },
  layers(body) {
    const items = [
      ['cams', '📷 Kelikamerat', 'Fintraffic, koko Suomi'],
      ['ships', '🚢 Laivaliikenne (AIS)', 'Fintraffic, Itämeri · päivittyy 30 s välein · zoomaa lähemmäs'],
      ['flights', '✈️ Lentoliikenne (ADS-B)', proxyUrl ? 'Päivittyy 15 s välein · max 460 km säteellä' : 'Vaatii välipalvelimen: Lisää → Välipalvelin'],
      ['depth', '🌊 Syvyysalueet ja -käyrät', 'Traficom · näkyy zoomattuna · ei navigointikäyttöön'],
      ['seamarks', '⚓ Merimerkit ja väylät', 'OpenSeaMap'],
      ['fuel', '⛽ Polttoainehinnat', 'Litrahinta.net · vihreä = halpa, punainen = kallis, harmaa = yli 2 vk vanha'],
      ['ladut', '⛷️ Hiihtoladut', 'LIPAS, koko Suomi · keltainen reunus = valaistu · Oulun seutu: vihreä jälki = hoidettu (tummempi = tuoreempi)'],
      ['luistelu', '⛸️ Tekojäät ja luistelupaikat', 'LIPAS · tummansininen = tekojää, vaalea = luistelukenttä/kaukalo'],
      ['kelkka', '🛷 Moottorikelkkareitit ja -urat', 'LIPAS · tumma = virallinen reitti, vaalea katkoviiva = ura'],
    ];
    for (const [key, label, sub] of items) {
      const cb = el('input', { type: 'checkbox', id: 'l-' + key }); cb.checked = !!layerState[key];
      cb.onchange = () => setLayer(key, cb.checked);
      body.append(el('label', { class: 'toggle', for: 'l-' + key }, cb, el('div', {}, el('div', {}, label), el('div', { class: 'sub' }, sub))));
    }
    if (depthError) body.append(el('div', { class: 'note', style: 'color:#c1121f' }, depthError));
    body.append(el('div', { class: 'note' }, 'Navigointi: avaa paikka, hakutulos tai asema ja paina 🧭 Navigoi.'));
  },
  more(body) {
    const proxyInput = el('input', { type: 'url', placeholder: 'https://kartta.xxx.workers.dev',
      style: 'width:100%;font-size:15px;padding:8px;border:1px solid #e5e7eb;border-radius:8px' });
    proxyInput.value = proxyUrl;
    body.append(el('h4', {}, 'Välipalvelin'),
      el('div', { class: 'note', style: 'margin:0 0 8px' }, 'Lentoliikenne haetaan oman Cloudflare-välipalvelimen kautta.'),
      proxyInput,
      el('div', { class: 'actions', style: 'margin-top:8px' },
        el('button', { class: 'btn primary', onclick: async () => {
          const v = proxyInput.value.trim().replace(/\/$/, '');
          if (v && !/^https:\/\//.test(v)) return toast('Osoitteen pitää alkaa https://');
          proxyUrl = v || DEFAULT_PROXY; store.set('proxy', v); flightWarned = false; proxyInput.value = proxyUrl;
          if (!v) toast('Oletusvälipalvelin käytössä');
          try { const r = await fetch(proxyUrl + '/'); const d = await r.json(); toast(d.ok ? 'Välipalvelin toimii ✓' : 'Vastaus outo'); }
          catch { toast('Välipalvelimeen ei saatu yhteyttä', 5000); }
          applyLayers();
        } }, 'Tallenna ja testaa')));
    body.append(el('h4', {}, 'Varmuuskopio'),
      el('div', { class: 'note', style: 'margin:0 0 8px' }, 'Paikat ja reitit ovat vain tämän puhelimen selaimessa. Ota varmuuskopio silloin tällöin.'),
      el('div', { class: 'actions' },
        el('button', { class: 'btn', onclick: exportBackup }, '⬇ Lataa varmuuskopio'),
        el('button', { class: 'btn', onclick: () => $('#file-input').click() }, '⬆ Palauta / tuo'),
        el('button', { class: 'btn', onclick: () => exportGpx(routes, places) }, '⬇ Kaikki GPX:nä')),
      el('h4', {}, 'Tiedot'),
      el('div', { class: 'sub' }, `${places.length} paikkaa · ${routes.length} reittiä`),
      el('div', { class: 'note' }, 'Kartta: OpenFreeMap, © OpenStreetMap-tekijät. Kelikamerat ja AIS: Fintraffic / digitraffic.fi (CC BY 4.0). '
        + 'Syvyystiedot: Traficom (CC BY 4.0) – ei navigointikäyttöön, ei täytä virallisen merikartan vaatimuksia. Merimerkit: OpenSeaMap.'));
  },
};

// ---------- Offline-kuori ----------
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}
