# Kartta-välipalvelin (Cloudflare Worker)

Hakee lentoliikenteen datan avoimista ADS-B-lähteistä (airplanes.live, adsb.fi, adsb.lol)
ja välittää sen Kartta-äpille, koska lähteet eivät salli hakua suoraan selaimesta.
Toimii Cloudflaren ilmaisella tasolla (100 000 pyyntöä/vrk).

## Käyttöönotto
1. Luo ilmainen tili: https://dash.cloudflare.com/sign-up
2. Valitse **Compute (Workers) → Workers & Pages → Create → Start with Hello World**
3. Anna nimeksi `kartta` → **Deploy**
4. **Edit code** → korvaa kaikki koodi tiedoston `worker.js` sisällöllä → **Deploy**
5. Kopioi osoite (esim. `https://kartta.oma-tunnus.workers.dev`)
6. Kartta-äpissä: **Lisää → Välipalvelin** → liitä osoite → **Tallenna ja testaa**
7. **Tasot → Lentoliikenne** päälle

Palvelin vastaa vain osoitteesta `https://trvlrobo.github.io` tuleviin pyyntöihin.
