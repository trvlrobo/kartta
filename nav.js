/* Kartta – navigointi
 * Reititys: FOSSGIS OSRM (routing.openstreetmap.de) kävelylle, pyörälle ja autolle; BRouter (brouter.de) maastopyörälle.
 * Ohjeet suomeksi, puheopastus selaimen puhesynteesillä, automaattinen uudelleenreititys.
 */
'use strict';

const NAV_MODES = {
  auto:   { label: 'Auto',        icon: '🚗', engine: 'osrm', profile: 'routed-car',  speakAt: [800, 300, 40] },
  pyora:  { label: 'Pyörä',       icon: '🚲', engine: 'osrm', profile: 'routed-bike', speakAt: [200, 30] },
  maasto: { label: 'Maastopyörä', icon: '🚵', engine: 'brouter', profile: 'mtb',     speakAt: [150, 25] },
  kavely: { label: 'Kävely',      icon: '🚶', engine: 'osrm', profile: 'routed-foot', speakAt: [100, 20] },
};
let myPos = null; // viimeisin GPS-sijainti [lon, lat]
let nav = null;   // käynnissä oleva navigointi

// Pidetään viimeisin sijainti muistissa (GeolocateControl ja nauhoitus päivittävät)
geolocate.on('geolocate', (p) => { myPos = [p.coords.longitude, p.coords.latitude]; });

// Korvaa aiemman Google-linkin: avaa oman navigoinnin
function navLink(lon, lat, name) {
  return el('button', { class: 'btn small primary', onclick: () => { popup?.remove(); askNav(lon, lat, name); } }, '🧭 Navigoi');
}

async function askNav(lon, lat, name) {
  const last = store.get('navMode', 'auto');
  const v = await dialog(`Navigoi: ${name || fmtCoord(lon, lat)}`, [
    { name: 'mode', label: 'Kulkutapa', type: 'select', value: last,
      options: Object.entries(NAV_MODES).map(([k, m]) => [k, `${m.icon} ${m.label}`]) },
  ], 'Aloita');
  if (!v) return;
  store.set('navMode', v.mode);
  startNav([lon, lat], name || 'Määränpää', v.mode);
}

function getPosition() {
  return new Promise((resolve, reject) => navigator.geolocation.getCurrentPosition(
    (p) => resolve([p.coords.longitude, p.coords.latitude]), reject, { enableHighAccuracy: true, timeout: 20000, maximumAge: 10000 }));
}

// ---------- Reitin haku ----------
async function fetchRoute(from, to, mode) {
  const m = NAV_MODES[mode];
  if (m.engine === 'osrm') {
    const url = `https://routing.openstreetmap.de/${m.profile}/route/v1/driving/${from[0]},${from[1]};${to[0]},${to[1]}`
      + '?overview=full&geometries=geojson&steps=true';
    const d = await (await fetch(url)).json();
    if (d.code !== 'Ok' || !d.routes.length) throw new Error('reittiä ei löytynyt');
    const r = d.routes[0];
    const steps = r.legs[0].steps.map((s) => ({ loc: s.maneuver.location, type: s.maneuver.type, mod: s.maneuver.modifier,
      exit: s.maneuver.exit, name: s.name || s.ref || '', dist: s.distance }));
    return { coords: r.geometry.coordinates, distance: r.distance, duration: r.duration, steps };
  }
  // BRouter (maastopyörä): ohjeet voicehints-tiedoista
  const url = `https://brouter.de/brouter?lonlats=${from[0]},${from[1]}|${to[0]},${to[1]}&profile=${m.profile}&alternativeidx=0&format=geojson&timode=2`;
  const res = await fetch(url);
  const txt = await res.text();
  if (!res.ok || !txt.trim().startsWith('{')) throw new Error('reittiä ei löytynyt');
  const f = JSON.parse(txt).features[0];
  const coords = f.geometry.coordinates.map((c) => [c[0], c[1]]);
  // BRouterin voicehint-koodit: 1 C, 2 TL, 3 TSLL, 4 TSHL, 5 TR, 6 TSLR, 7 TSHR, 8 KL, 9 KR, 10 TLU, 11 TU, 12 TRU, 14 RNDB, 15 RNLB
  const BR = { 2: ['turn', 'left'], 3: ['turn', 'slight left'], 4: ['turn', 'sharp left'], 5: ['turn', 'right'],
    6: ['turn', 'slight right'], 7: ['turn', 'sharp right'], 8: ['fork', 'slight left'], 9: ['fork', 'slight right'],
    10: ['turn', 'uturn'], 11: ['turn', 'uturn'], 12: ['turn', 'uturn'], 14: ['roundabout', 'right'], 15: ['roundabout', 'left'] };
  const steps = [{ loc: coords[0], type: 'depart' }];
  for (const h of f.properties.voicehints || []) {
    const [idx, cmd, exit] = h; const t = BR[cmd]; if (!t || !coords[idx]) continue;
    steps.push({ loc: coords[idx], type: t[0], mod: t[1], exit: exit || undefined, name: '' });
  }
  steps.push({ loc: coords[coords.length - 1], type: 'arrive' });
  return { coords, distance: +f.properties['track-length'], duration: +f.properties['total-time'], steps };
}

// ---------- Ohjeet suomeksi ----------
const DIR = { left: 'vasemmalle', right: 'oikealle', 'slight left': 'loivasti vasemmalle', 'slight right': 'loivasti oikealle',
  'sharp left': 'jyrkästi vasemmalle', 'sharp right': 'jyrkästi oikealle' };
const ARROW = { left: '⬅️', right: '➡️', 'slight left': '↖️', 'slight right': '↗️', 'sharp left': '↩️', 'sharp right': '↪️', uturn: '🔄', straight: '⬆️' };
function instruction(s) {
  const n = s.name ? `: ${s.name}` : '';
  switch (s.type) {
    case 'depart': return { icon: '🏁', text: `Lähde liikkeelle${n}` };
    case 'arrive': return { icon: '📍', text: 'Olet perillä' };
    case 'roundabout': case 'rotary': case 'roundabout turn':
      return { icon: '🔃', text: s.exit ? `Liikenneympyrästä ${s.exit}. liittymä${n}` : `Aja liikenneympyrän läpi${n}` };
    case 'exit roundabout': case 'exit rotary': return { icon: '🔃', text: `Poistu liikenneympyrästä${n}` };
    case 'merge': return { icon: ARROW[s.mod] || '⬆️', text: `Liity liikenteeseen${n}` };
    case 'on ramp': return { icon: ARROW[s.mod] || '↗️', text: `Aja rampille${n}` };
    case 'off ramp': return { icon: ARROW[s.mod] || '↗️', text: `Poistu ${DIR[s.mod] ? DIR[s.mod] + ' ' : ''}rampista${n}` };
    case 'fork': return { icon: ARROW[s.mod] || '⬆️', text: `Pidä ${s.mod && s.mod.includes('left') ? 'vasen' : 'oikea'} haarassa${n}` };
    case 'end of road': return { icon: ARROW[s.mod] || '⬆️', text: `Tien päästä ${DIR[s.mod] || 'eteenpäin'}${n}` };
    default:
      if (s.mod === 'uturn') return { icon: '🔄', text: `Tee U-käännös${n}` };
      if (!s.mod || s.mod === 'straight') return { icon: '⬆️', text: `Jatka suoraan${n}` };
      return { icon: ARROW[s.mod] || '⬆️', text: `Käänny ${DIR[s.mod]}${n}` };
  }
}
const fmtDist = (m) => (m >= 1000 ? `${(m / 1000).toFixed(m >= 10000 ? 0 : 1).replace('.', ',')} km` : `${Math.max(10, Math.round(m / 10) * 10)} m`);

// ---------- Geometria: sijainti reitillä ----------
function prepareRoute(route) {
  const cum = [0];
  for (let i = 1; i < route.coords.length; i++) cum.push(cum[i - 1] + haversine(route.coords[i - 1], route.coords[i]));
  route.cum = cum;
  // Jokaisen ohjeen sijainti matkana reitin alusta
  let from = 0;
  for (const s of route.steps) {
    let best = from, bd = Infinity;
    for (let i = from; i < route.coords.length; i++) {
      const d = haversine(route.coords[i], s.loc); if (d < bd) { bd = d; best = i; }
      if (bd < 1) break;
    }
    s.at = cum[best]; from = best;
  }
  return route;
}
// Lähin kohta reitillä (projektio janoille), palauttaa {along, off}
function snap(route, p) {
  const kx = Math.cos(p[1] * Math.PI / 180) * 111320, ky = 110540;
  let best = { along: 0, off: Infinity };
  for (let i = 1; i < route.coords.length; i++) {
    const a = route.coords[i - 1], b = route.coords[i];
    const ax = (a[0] - p[0]) * kx, ay = (a[1] - p[1]) * ky, bx = (b[0] - p[0]) * kx, by = (b[1] - p[1]) * ky;
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    let t = len2 ? -(ax * dx + ay * dy) / len2 : 0; t = Math.max(0, Math.min(1, t));
    const off = Math.hypot(ax + t * dx, ay + t * dy);
    if (off < best.off) best = { along: route.cum[i - 1] + t * (route.cum[i] - route.cum[i - 1]), off };
  }
  return best;
}

// ---------- Navigoinnin käyttöliittymä ----------
const navBar = el('div', { id: 'navbar', hidden: true },
  el('div', { id: 'nav-icon' }, '⬆️'),
  el('div', { class: 'grow' }, el('div', { id: 'nav-dist' }, ''), el('div', { id: 'nav-text' }, '')));
const navFoot = el('div', { id: 'navfoot', hidden: true },
  el('div', { class: 'grow' }, el('div', { id: 'nav-eta' }, ''), el('div', { id: 'nav-rest', class: 'sub' }, '')),
  el('button', { id: 'nav-voice', class: 'btn' }, '🔊'),
  el('button', { id: 'nav-center', class: 'btn' }, '🎯'),
  el('button', { id: 'nav-stop', class: 'btn danger' }, 'Lopeta'));
document.body.append(navBar, navFoot);
$('#nav-stop').onclick = () => stopNav('Navigointi lopetettu');
$('#nav-voice').onclick = () => { const on = !store.get('navVoice', true); store.set('navVoice', on); $('#nav-voice').textContent = on ? '🔊' : '🔇'; };
$('#nav-center').onclick = () => { if (nav) { setFollow(true); if (nav.pos) followCamera(nav.pos, nav.heading); } };
$('#nav-voice').textContent = store.get('navVoice', true) ? '🔊' : '🔇';

function speak(text) {
  if (!store.get('navVoice', true) || !('speechSynthesis' in window)) return;
  try {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text); u.lang = 'fi-FI';
    const v = speechSynthesis.getVoices().find((x) => x.lang && x.lang.startsWith('fi')); if (v) u.voice = v;
    speechSynthesis.speak(u);
  } catch { /* ei puhetta */ }
}

function drawNavRoute(route) {
  const data = { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'LineString', coordinates: route.coords }, properties: {} }] };
  if (!map.getSource('nav')) {
    map.addSource('nav', { type: 'geojson', data });
    const before = map.getLayer('places') ? 'places' : undefined;
    map.addLayer({ id: 'nav-casing', type: 'line', source: 'nav', layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#0b3d91', 'line-width': 10 } }, before);
    map.addLayer({ id: 'nav-line', type: 'line', source: 'nav', layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#3a86ff', 'line-width': 6 } }, before);
  } else map.getSource('nav').setData(data);
}
function clearNavRoute() { if (map.getSource('nav')) map.getSource('nav').setData(emptyFC()); }

async function startNav(dest, name, mode) {
  if (nav) stopNav();
  closePanel(); popup?.remove();
  toast('Haetaan sijaintia ja reittiä…', 4000);
  let from;
  try { from = await getPosition(); myPos = from; } catch (e) { return toast('Sijaintia ei saatu: ' + e.message, 5000); }
  let route;
  try { route = prepareRoute(await fetchRoute(from, dest, mode)); } catch (e) { return toast('Reitinhaku epäonnistui: ' + e.message, 5000); }
  nav = { dest, name, mode, route, follow: true, spoken: {}, offCount: 0, lastReroute: Date.now(), pos: from, heading: null };
  drawNavRoute(route);
  fitCoords(route.coords);
  navBar.hidden = false; navFoot.hidden = false; $('#searchbox').hidden = true; $('#results').hidden = true;
  updateNav(from);
  const first = route.steps[1] ? instruction(route.steps[1]) : null;
  speak(`Reitti ${name}, ${fmtDist(route.distance)}. ${first ? first.text.replace(':', '') : ''}`);
  nav.watchId = navigator.geolocation.watchPosition(onNavPos, (e) => toast('GPS: ' + e.message),
    { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });
  await keepAwake();
  setTimeout(() => { if (nav) { setFollow(true); followCamera(nav.pos, null); } }, 2500);
}
function stopNav(msg) {
  if (!nav) return;
  navigator.geolocation.clearWatch(nav.watchId);
  nav = null; clearNavRoute();
  navBar.hidden = true; navFoot.hidden = true; $('#searchbox').hidden = false;
  if (!rec) releaseWake();
  map.easeTo({ pitch: 0, bearing: 0 });
  if (msg) toast(msg);
}
// Seuranta keskeytyy vain käyttäjän omasta kosketuksesta (siirto, zoomaus, kierto) ja palaa itsestään 10 s kuluttua
const FOLLOW_RESUME_MS = 10000;
function setFollow(on) {
  if (!nav) return;
  nav.follow = on;
  $('#nav-center').classList.toggle('primary', !on);
}
for (const ev of ['dragstart', 'zoomstart', 'rotatestart', 'pitchstart']) {
  map.on(ev, (e) => { if (nav && e.originalEvent) { nav.userMovedAt = Date.now(); setFollow(false); } });
}
// Palattaessa äppiin (näyttö päälle, toisesta sovelluksesta) kartta keskitetään heti
document.addEventListener('visibilitychange', () => {
  if (nav && document.visibilityState === 'visible') { setFollow(true); if (nav.pos) followCamera(nav.pos, nav.heading); }
});

function followCamera(pos, heading) {
  const car = nav && nav.mode === 'auto';
  map.easeTo({ center: pos, zoom: Math.max(map.getZoom(), car ? 16 : 17), bearing: heading ?? map.getBearing(),
    pitch: car ? 50 : 30, duration: 800, padding: { top: 140, bottom: 160 } });
}

async function onNavPos(p) {
  if (!nav) return;
  const pos = [p.coords.longitude, p.coords.latitude]; myPos = pos; nav.pos = pos;
  const speed = p.coords.speed || 0;
  if (p.coords.heading != null && !isNaN(p.coords.heading) && speed > 1.5) nav.heading = p.coords.heading;
  if (!nav.follow && Date.now() - (nav.userMovedAt || 0) > FOLLOW_RESUME_MS) setFollow(true);
  if (nav.follow) followCamera(pos, nav.heading);
  // Pois reitiltä → uusi reitti
  const s = snap(nav.route, pos);
  const tol = Math.max(40, (p.coords.accuracy || 20) * 1.5);
  nav.offCount = s.off > tol ? nav.offCount + 1 : 0;
  if (nav.offCount >= 3 && Date.now() - nav.lastReroute > 12000) {
    nav.lastReroute = Date.now(); nav.offCount = 0;
    toast('Lasketaan uusi reitti…');
    try {
      nav.route = prepareRoute(await fetchRoute(pos, nav.dest, nav.mode)); nav.spoken = {};
      drawNavRoute(nav.route); speak('Uusi reitti');
    } catch { /* yritetään myöhemmin uudelleen */ }
  }
  updateNav(pos);
}

function updateNav(pos) {
  const r = nav.route, s = snap(r, pos);
  const remaining = Math.max(0, r.distance - s.along);
  // Perillä?
  if (haversine(pos, nav.dest) < 30 || remaining < 20) {
    speak('Olet perillä'); stopNav(`Perillä: ${nav.name} 🎉`); return;
  }
  const next = r.steps.find((st) => st.at > s.along + 8 && st.type !== 'depart') || r.steps[r.steps.length - 1];
  const dist = Math.max(0, next.at - s.along);
  const ins = instruction(next);
  $('#nav-icon').textContent = ins.icon;
  $('#nav-dist').textContent = fmtDist(dist);
  $('#nav-text').textContent = ins.text;
  // Arvioitu saapumisaika reitin keskinopeudella
  const secs = r.duration * (remaining / Math.max(1, r.distance));
  const eta = new Date(Date.now() + secs * 1000).toLocaleTimeString('fi-FI', { hour: '2-digit', minute: '2-digit' });
  $('#nav-eta').textContent = `Perillä ${eta} · ${fmtDur(secs).replace(/:\d\d$/, '') + (secs >= 3600 ? ' h' : ' min')}`;
  $('#nav-rest').textContent = `${fmtKm(remaining)} jäljellä · ${NAV_MODES[nav.mode].icon} ${nav.name}`;
  // Puheohjeet etäisyysrajoilla
  const key = r.steps.indexOf(next);
  for (const lim of NAV_MODES[nav.mode].speakAt) {
    const k = `${key}-${lim}`;
    if (dist <= lim && !nav.spoken[k]) {
      for (const l2 of NAV_MODES[nav.mode].speakAt) if (l2 >= lim) nav.spoken[`${key}-${l2}`] = true;
      speak(lim <= 40 ? ins.text.replace(':', '') : `${fmtDist(dist).replace(' m', ' metrin').replace(' km', ' kilometrin')} päästä ${ins.text.charAt(0).toLowerCase() + ins.text.slice(1).replace(':', '')}`);
      break;
    }
  }
}
