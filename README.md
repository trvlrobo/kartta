# Kartta

Oma karttaäppi omaan käyttöön (PWA, toimii Androidin kotinäytöltä).

## Vaihe 1 – mukana
- **Omat paikat**: lisäys nykyisestä sijainnista, kartalta tai pitkällä painalluksella; kuvake ja muistiinpano
- **Reitit**: GPS-nauhoitus tai piirto käsin, kulkutavat kävely, pyörä, maastopyörä, moottorikelkka, auto; GPX-vienti ja -tuonti
- **Kelikamerat** (Fintraffic Digitraffic)
- **Laivaliikenne AIS** (Fintraffic Digitraffic, Itämeri)
- **Syvyysalueet ja -käyrät** (Traficom WMS)
- **Merimerkit** (OpenSeaMap)
- **Moottorikelkkareitit ja -urat** (LIPAS, CC BY 4.0)
- **Hiihtoladut sekä tekojäät ja luistelupaikat** (LIPAS, CC BY 4.0)
- **Haku**: paikat ja yritykset (Photon/OSM), lentokentät (OurAirports), lennot, laivat, omat paikat, koordinaatit
- **Lentoliikenne** ADS-B (vaatii välipalvelimen, ks. `valipalvelin/`)
- Varmuuskopio JSON-tiedostona

## Tulossa
- Polttoaineen hinnat (Litrahinta.net, välipalvelimen kautta)

- Navigointi: auto, pyörä, kävely (OSRM), maastopyörä (BRouter), puheopastus suomeksi

## Tekniikka
Pelkkää HTML/CSS/JS:ää, ei käännösvaihetta. MapLibre GL + OpenFreeMap-taustakartta.
Paikat ja reitit tallentuvat vain puhelimen selaimen muistiin (localStorage).

## Lähteet ja lisenssit
- Kartta: [OpenFreeMap](https://openfreemap.org), © OpenStreetMap-tekijät
- Kelikamerat ja AIS: Fintraffic / digitraffic.fi, CC BY 4.0
- Syvyystiedot: Traficom, CC BY 4.0. *Ei navigointikäyttöön. Ei täytä virallisen merikartan vaatimuksia.*
- Merimerkit: OpenSeaMap
