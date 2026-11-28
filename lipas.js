/* Kartta – liikuntapaikat LIPAS-rajapinnasta (Jyväskylän yliopisto, CC BY 4.0)
 * Hiihtoladut ja luistelupaikat (tekojäät, luistelukentät, kaukalot, luistelureitit) koko Suomesta.
 * Haetaan vain näkyvältä alueelta 0,5°×0,5° ruuduittain; haettu ruutu muistetaan.
 */
'use strict';

const LIPAS_WFS = 'https://lipas.fi/geoserver/ows?service=WFS&version=1.0.0&request=GetFeature&outputFormat=application/json&srsName=EPSG:4326';
const SKATE_TYPES = {
  1510: { label: 'Tekojää', color: '#0353a4' }, 1520: { label: 'Luistelukenttä', color: '#4cc9f0' },
  1530: { label: 'Kaukalo', color: '#4895ef' }, 1550: { label: 'Luistelureitti', color: '#7209b7' },
};
const LIPAS_LAYERS = {
  ladut: {
    types: ['lipas:lipas_4402_latu'], minzoom: 9, cell: 0.5,
    props: 'nimi_fi,www,lisatieto_fi,reitin_pituus_km,valaistua_km_reitti,latu_vapaa,latu_perinteinen,kunta_nimi_fi,yllapitaja,tyyppikoodi,the_geom',
  },
  luistelu: {
    types: Object.keys(SKATE_TYPES).map((t) => `lipas:lipas_${t}_${{ 1510: 'tekojaakentta', 1520: 'luistelukentta', 1530: 'kaukalo', 1550: 'luistelureitti' }[t]}`),
    minzoom: 8, cell: 0.5, props: null,
  },
};
const lipasData = {}; // key → { features: Map, cells: Set, busy }
for (const k of Object.keys(LIPAS_LAYERS)) lipasData[k] = { features: new Map(), cells: new Set(), busy: false };

let lipasReady = false;
function setupLipasLayers() {
  if (lipasReady || !map.getStyle()) return;
  const before = map.getLayer('routes-casing') ? 'routes-casing' : undefined;
  const attribution = 'Liikuntapaikat: LIPAS, Jyväskylän yliopisto (CC BY 4.0)';
  // Ladut: sininen viiva, valaistut ladut paksumpana keltaisella reunuksella
  map.addSource('ladut', { type: 'geojson', data: emptyFC(), attribution });
  map.addLayer({ id: 'ladut-lit', type: 'line', source: 'ladut', filter: ['>', ['to-number', ['get', 'valaistua_km_reitti'], 0], 0],
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': '#ffd60a', 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 4, 15, 9], 'line-opacity': 0.8 } }, before);
  map.addLayer({ id: 'ladut', type: 'line', source: 'ladut', layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': '#1d4ed8', 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 1.5, 15, 4], 'line-dasharray': [3, 1] } }, before);
  // Luistelupaikat: pisteet tyypin mukaan väritettyinä
  map.addSource('luistelu', { type: 'geojson', data: emptyFC(), attribution });
  map.addLayer({ id: 'luistelu', type: 'circle', source: 'luistelu',
    paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, ['match', ['get', 'tyyppikoodi'], 1510, 5, 3], 15, ['match', ['get', 'tyyppikoodi'], 1510, 11, 8]],
      'circle-color': ['match', ['get', 'tyyppikoodi'], ...Object.entries(SKATE_TYPES).flatMap(([t, s]) => [+t, s.color]), '#4895ef'],
      'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } });
  map.addLayer({ id: 'luistelu-label', type: 'symbol', source: 'luistelu', minzoom: 13,
    layout: { 'text-field': ['get', 'nimi_fi'], 'text-size': 11, 'text-offset': [0, 1.2], 'text-anchor': 'top', 'text-optional': true, 'text-font': ['Noto Sans Regular'] },
    paint: { 'text-color': '#03045e', 'text-halo-color': '#fff', 'text-halo-width': 1.5 } });

  // Oulun seudun kunnossapito: koneiden ajojäljet viimeiseltä 48 h, väri iän mukaan
  map.addSource('huolto', { type: 'geojson', data: emptyFC(), attribution: 'Kunnossapito: Oulun kaupunki / Fluent Progress (CC BY 4.0)' });
  map.addLayer({ id: 'huolto', type: 'line', source: 'huolto', layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': ['step', ['get', 'ageH'], '#00a83e', 6, '#7cc576', 24, '#f4c430'],
      'line-width': ['interpolate', ['linear'], ['zoom'], 9, 3, 15, 8], 'line-opacity': 0.9 } }, before);
  map.on('click', 'huolto', (e) => {
    if (drawing || placing) return;
    const p = e.features[0].properties;
    openPopup(e.lngLat, el('div', { class: 'popup' },
      el('h3', {}, `🚜 ${p.op}`),
      el('table', {}, [['Tehty', `${fmtAge(p.t / 1000)} (${new Date(+p.t).toLocaleString('fi-FI', { weekday: 'short', hour: '2-digit', minute: '2-digit' })})`], ['Kone', p.unit]]
        .map(([k, v]) => el('tr', {}, el('td', {}, k), el('td', {}, v)))),
      el('div', { class: 'sub', style: 'margin-top:6px' }, 'Lähde: Oulun seudun latujen ja luistelukenttien kunnossapitorajapinta (CC BY 4.0)')));
  });
  map.on('click', 'ladut', (e) => {
    if (drawing || placing || map.queryRenderedFeatures(e.point, { layers: ['places', 'luistelu', 'huolto'] }).length) return;
    showLatuPopup(e.features[0].properties, e.lngLat);
  });
  map.on('click', 'luistelu', (e) => { if (!drawing && !placing) showSkatePopup(e.features[0]); });
  for (const id of ['ladut', 'luistelu', 'huolto']) {
    map.on('mouseenter', id, () => (map.getCanvas().style.cursor = 'pointer'));
    map.on('mouseleave', id, () => (map.getCanvas().style.cursor = ''));
  }
  lipasReady = true;
}

async function loadLipas(key) {
  const cfg = LIPAS_LAYERS[key], st = lipasData[key];
  if (!layerState[key] || st.busy || !map.getSource(key)) return;
  if (map.getZoom() < cfg.minzoom) { toast(`${key === 'ladut' ? 'Ladut' : 'Luistelupaikat'} näkyvät lähempää (zoomaa sisään)`); return; }
  const b = map.getBounds(), c = cfg.cell, cells = [];
  for (let x = Math.floor(b.getWest() / c) * c; x < b.getEast(); x += c)
    for (let y = Math.floor(b.getSouth() / c) * c; y < b.getNorth(); y += c) {
      const id = `${x.toFixed(1)},${y.toFixed(1)}`;
      if (!st.cells.has(id) && x >= 19 && x <= 32 && y >= 59 && y <= 70.5) cells.push([x, y, id]);
    }
  if (!cells.length) return;
  st.busy = true;
  try {
    for (const [x, y, id] of cells) {
      for (const tn of cfg.types) {
        const url = `${LIPAS_WFS}&typeName=${tn}${cfg.props ? `&propertyName=${cfg.props}` : ''}&bbox=${x},${y},${x + c},${y + c},EPSG:4326`;
        const fc = await (await fetch(url)).json();
        for (const f of fc.features) st.features.set(f.id, f);
      }
      st.cells.add(id);
    }
    map.getSource(key).setData({ type: 'FeatureCollection', features: [...st.features.values()] });
  } catch (e) { toast('LIPAS-haku epäonnistui'); }
  st.busy = false;
}

let huoltoTimer = null, huoltoLoaded = 0;
async function loadHuolto() {
  if (!proxyUrl || !map.getSource('huolto')) return;
  if (Date.now() - huoltoLoaded < 4 * 60000) return;
  try {
    const res = await fetch(`${proxyUrl.replace(/\/$/, '')}/latutilanne`);
    if (!res.ok) return;
    const fc = await res.json(); huoltoLoaded = Date.now();
    for (const f of fc.features) f.properties.ageH = (Date.now() - f.properties.t) / 3600000;
    map.getSource('huolto').setData(fc);
  } catch { /* hoitotiedot eivät ole kriittisiä */ }
}
function applyLipasLayers() {
  if (!map.getStyle() || !map.isStyleLoaded()) { map.once('idle', applyLipasLayers); return; }
  setupLipasLayers();
  const vis = (id, on) => map.getLayer(id) && map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
  for (const id of ['ladut', 'ladut-lit']) vis(id, !!layerState.ladut);
  for (const id of ['luistelu', 'luistelu-label']) vis(id, !!layerState.luistelu);
  const huoltoOn = !!(layerState.ladut || layerState.luistelu);
  vis('huolto', huoltoOn);
  clearInterval(huoltoTimer);
  if (huoltoOn) { loadHuolto(); huoltoTimer = setInterval(() => document.visibilityState === 'visible' && loadHuolto(), 5 * 60000); }
  for (const k of Object.keys(LIPAS_LAYERS)) if (layerState[k]) loadLipas(k);
}
let lipasMoveT = null;
map.on('moveend', () => {
  if (!layerState.ladut && !layerState.luistelu) return;
  clearTimeout(lipasMoveT);
  lipasMoveT = setTimeout(() => { for (const k of Object.keys(LIPAS_LAYERS)) if (layerState[k]) loadLipas(k); }, 500);
});

// ---------- Ponnahdusikkunat ----------
const val = (v) => (v === null || v === undefined || v === 'null' || v === '' ? null : v);
const yesNo = (v) => (v === true || v === 'true' ? 'kyllä' : v === false || v === 'false' ? 'ei' : null);
function lipasPopup(lngLat, title, rows, p) {
  const www = safeUrl(p.www);
  openPopup(lngLat, el('div', { class: 'popup' },
    el('h3', {}, title),
    el('table', {}, rows.filter(([, v]) => val(v)).map(([k, v]) => el('tr', {}, el('td', {}, k), el('td', {}, String(v))))),
    val(p.lisatieto_fi) ? el('div', { style: 'margin-top:6px;font-size:13px' }, p.lisatieto_fi) : null,
    el('div', { class: 'actions', style: 'margin-top:8px' },
      navLink(lngLat.lng ?? lngLat[0], lngLat.lat ?? lngLat[1], val(p.nimi_fi) || title),
      www ? el('a', { class: 'btn small', href: www, target: '_blank', rel: 'noopener' }, 'Lisätietoja ↗') : null),
    el('div', { class: 'sub', style: 'margin-top:6px' }, 'Lähde: LIPAS, Jyväskylän yliopisto (CC BY 4.0). Oulun seudulla vihreä/keltainen jälki = koneella hoidettu viim. 48 h.')));
}
function showLatuPopup(p, lngLat) {
  const styles = [yesNo(p.latu_perinteinen) === 'kyllä' ? 'perinteinen' : null, yesNo(p.latu_vapaa) === 'kyllä' ? 'vapaa' : null].filter(Boolean).join(' + ');
  const km = (v) => (val(v) ? `${String(v).replace('.', ',')} km` : null);
  lipasPopup(lngLat, `⛷️ ${val(p.nimi_fi) || 'Hiihtolatu'}`, [
    ['Pituus', km(p.reitin_pituus_km)], ['Valaistu', km(p.valaistua_km_reitti)], ['Hiihtotapa', styles],
    ['Kunta', p.kunta_nimi_fi], ['Ylläpitäjä', p.yllapitaja]], p);
}
function showSkatePopup(f) {
  const p = f.properties, t = SKATE_TYPES[p.tyyppikoodi] || { label: 'Luistelupaikka' };
  const size = val(p.kentan_pituus_m) && val(p.kentan_leveys_m) ? `${p.kentan_pituus_m} × ${p.kentan_leveys_m} m`
    : val(p.radan_pituus_m) ? `${(p.radan_pituus_m / 1000).toFixed(1).replace('.', ',')} km` : null;
  lipasPopup(f.geometry.coordinates, `⛸️ ${val(p.nimi_fi) || t.label}`, [
    ['Tyyppi', t.label], ['Koko', size], ['Valaistus', yesNo(p.valaistus)], ['Pukukopit', yesNo(p.pukukopit)],
    ['WC', yesNo(p.yleiso_wc)], ['Osoite', [val(p.katuosoite), val(p.postitoimipaikka) || val(p.kunta_nimi_fi)].filter(Boolean).join(', ')]], p);
}
