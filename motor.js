/* Serin Nokta TR - Hesap motoru (tarayıcı sürümü)
   app.py, risk.py ve refuge.py ile aynı kuralları uygular; aynı adreslere aynı biçimde yanıt verir.
   Hava verisi Open-Meteo'dan doğrudan bu tarayıcıya gelir. */
window.SerinMotor = (() => {
  "use strict";

  /* ---------- Veri dosyaları: her biri bir kez indirilir ve çözülür ---------- */
  const kept = new Map();
  function once(key, make) {
    if (!kept.has(key)) {
      const p = make();
      p.catch(() => kept.delete(key));
      kept.set(key, p);
    }
    return kept.get(key);
  }
  const load = (path) =>
    once(`data/${path}.json`, async () => {
      const r = await fetch(`data/${path}.json?v=37e19868`);
      if (!r.ok) throw new Error("veri dosyası alınamadı");
      return r.json();
    });

  // build_site.py pack() işleminin tersi
  function unpack(packed) {
    if (!packed) return null;
    const coordinates = packed.map((poly) =>
      poly.map((flat) => {
        const ring = [];
        let x = 0;
        let y = 0;
        for (let i = 0; i < flat.length; i += 2) ring.push([(x += flat[i]) / 1e5, (y += flat[i + 1]) / 1e5]);
        return ring;
      })
    );
    return { type: "MultiPolygon", coordinates };
  }

  // Kutular: [batı, güney, doğu, kuzey]
  function boundsOf(geometry, lat, lon) {
    if (!geometry) return [lon, lat, lon, lat];
    const b = [180, 90, -180, -90];
    for (const [ring] of geometry.coordinates)
      for (const [x, y] of ring) {
        if (x < b[0]) b[0] = x;
        if (y < b[1]) b[1] = y;
        if (x > b[2]) b[2] = x;
        if (y > b[3]) b[3] = y;
      }
    return b;
  }
  const overlaps = (a, b) => a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
  const covers = (b, lon, lat) => b[0] <= lon && b[2] >= lon && b[1] <= lat && b[3] >= lat;

  function contains(geometry, lon, lat) {
    let inside = false;
    for (const poly of geometry.coordinates)
      for (const ring of poly) {
        let [x1, y1] = ring[ring.length - 1];
        for (const [x2, y2] of ring) {
          if (y1 > lat !== y2 > lat && lon < ((x2 - x1) * (lat - y1)) / (y2 - y1) + x1) inside = !inside;
          x1 = x2;
          y1 = y2;
        }
      }
    return inside;
  }

  const index = () =>
    once("dizin", async () => {
      const raw = await load("dizin");
      const provinces = raw.provinces.map(([plate, name, region, lat, lon, elev_m, coastal, box]) => ({
        plate, name, region, lat, lon, elev_m, is_coastal: !!coastal, box,
      }));
      const names = new Map(provinces.map((p) => [p.plate, p.name]));
      const districts = new Map(
        raw.districts.map(([id, plate, name, lat, lon, pop, area_km2, elev_m, ...box]) => [
          id,
          { id, plate, name, province: names.get(plate), lat, lon, pop, area_km2, elev_m, box },
        ])
      );
      return { ...raw, provinces, districts };
    });

  const platesIn = async (box) => (await index()).provinces.filter((p) => overlaps(p.box, box)).map((p) => p.plate);

  // İlin ilçe sınırları: ilçe kimliği -> geometri
  const borders = (plate) =>
    once(`sinir:${plate}`, async () => new Map(Object.entries(await load(`ilce/${plate}`)).map(([id, g]) => [Number(id), unpack(g)])));

  // İlin mahalleleri ve serin mekânları
  const places = (plate) =>
    once(`yer:${plate}`, async () => {
      const raw = await load(`mahalle/${plate}`);
      const city = (await index()).provinces.find((p) => p.plate === plate).name;
      return {
        nb: raw.nb.map(([id, district_id, name, lat, lon, coast_km, coast_dir, elev_m, impervious, g]) => {
          const geometry = unpack(g);
          return { id, district_id, name, lat, lon, coast_km, coast_dir, elev_m, impervious, geometry, box: boundsOf(geometry, lat, lon) };
        }),
        spots: raw.spots.map(([id, name, category, district, lat, lon, cool_bonus_c, ac_available, open_hours, note, osm, phone = "", hours_src = ""]) => ({
          id, name, category, city, district, lat, lon, cool_bonus_c, ac_available, open_hours, note, phone, hours_src, source: osm ? "OSM" : "seed",
        })),
      };
    });

  async function inBox(kind, box) {
    const parts = await Promise.all((await platesIn(box)).map(places));
    const rows = parts.flatMap((p) => p[kind]);
    if (kind === "spots") rows.push(...ownSpots());
    return rows.filter((r) => covers(box, r.lon, r.lat));
  }

  async function districtIdAt(lat, lon) {
    for (const d of (await index()).districts.values()) {
      if (covers(d.box, lon, lat) && contains((await borders(d.plate)).get(d.id), lon, lat)) return d.id;
    }
    return null;
  }

  /* ---------- Bu cihazda eklenen mekânlar ---------- */
  const OWN_KEY = "serinNoktaMekanlar";
  function ownSpots() {
    try {
      return JSON.parse(localStorage.getItem(OWN_KEY)) || [];
    } catch (_) {
      return [];
    }
  }

  async function addSpot(body) {
    if (!body.name) throw new Error("Nokta adı zorunludur.");
    const districtId = await districtIdAt(body.lat, body.lon);
    if (districtId == null) throw new Error("Nokta Türkiye sınırları içinde olmalı.");
    const d = (await index()).districts.get(districtId);
    const spot = { ...body, id: -Date.now(), city: d.province, district: d.name, ac_available: body.ac_available ? 1 : 0, source: "user" };
    localStorage.setItem(OWN_KEY, JSON.stringify([...ownSpots(), spot]));
    return { ok: true, id: spot.id };
  }

  /* ---------- Hava ---------- */
  const WX_URL = "https://api.open-meteo.com/v1/forecast";
  const AQ_URL = "https://air-quality-api.open-meteo.com/v1/air-quality";
  const WX_PARAMS = {
    current: "temperature_2m,relative_humidity_2m,wind_speed_10m,wind_direction_10m",
    daily: "temperature_2m_min",
    forecast_days: 1,
  };
  const WX_KEY = "serinNoktaHava";
  const FRESH_MS = 3 * 3600 * 1000;
  const FIELDS = ["temp_c", "tmin_c", "rh", "wind_kmh", "wind_dir", "pm25", "pm10", "no2", "o3"];
  const CHUNK = 100;
  const MAX_DISTRICTS = 250; // tek görünümde; ücretsiz kota dakikada 600 konumdur

  let weather = null; // { at, provinces: { plaka: hava }, districts: { ilçe kimliği: hava } }
  try {
    const saved = JSON.parse(localStorage.getItem(WX_KEY));
    if (saved && Date.now() - Date.parse(saved.at) < FRESH_MS) weather = saved;
  } catch (_) {}
  function keepWeather() {
    try {
      localStorage.setItem(WX_KEY, JSON.stringify(weather));
    } catch (_) {}
  }

  async function openMeteo(url, rows, params) {
    const query = new URLSearchParams({
      latitude: rows.map((r) => r.lat.toFixed(3)).join(","),
      longitude: rows.map((r) => r.lon.toFixed(3)).join(","),
      timezone: "Europe/Istanbul",
      ...params,
    });
    let res;
    try {
      res = await fetch(`${url}?${query}`, { signal: AbortSignal.timeout(20000) });
    } catch (_) {
      throw new Error("canlı hava alınamadı, internet bağlantınızı denetleyin");
    }
    if (!res.ok) throw new Error(res.status === 429 ? "hava servisi yoğun, birkaç dakika sonra yeniden deneyin" : `hava servisi yanıt vermedi (${res.status})`);
    const data = await res.json();
    return Array.isArray(data) ? data : [data];
  }

  function reading(wx, air, nightDrop, at) {
    const c = wx?.current;
    if (c?.temperature_2m == null) return null;
    return {
      temp_c: c.temperature_2m,
      tmin_c: wx.daily?.temperature_2m_min?.[0] ?? c.temperature_2m - nightDrop,
      rh: c.relative_humidity_2m ?? 55,
      wind_kmh: c.wind_speed_10m ?? null,
      wind_dir: c.wind_direction_10m ?? null,
      pm25: air?.pm2_5 ?? null,
      pm10: air?.pm10 ?? null,
      no2: air?.nitrogen_dioxide ?? null,
      o3: air?.ozone ?? null,
      source: "Open-Meteo (canlı)",
      fetched_at: at,
    };
  }

  let fetching = null;
  function fetchProvinces() {
    fetching ??= (async () => {
      const { provinces } = await index();
      const [wx, aq] = await Promise.all([
        openMeteo(WX_URL, provinces, WX_PARAMS),
        openMeteo(AQ_URL, provinces, { current: "pm2_5,pm10,nitrogen_dioxide,ozone" }).catch(() => []),
      ]);
      const next = { at: new Date().toISOString(), provinces: {}, districts: {} };
      provinces.forEach((p, i) => {
        const r = reading(wx[i], aq[i]?.current, 9, next.at);
        if (r) next.provinces[p.plate] = r;
      });
      if (Object.keys(next.provinces).length < provinces.length) throw new Error("hava servisi eksik yanıt verdi");
      weather = next;
      keepWeather();
    })().finally(() => (fetching = null));
    return fetching;
  }
  const ready = async () => {
    if (!weather) await fetchProvinces();
  };

  // Verilen ilçelerin kendi havasını ister; alınamayan ilçe komşu illerden tahmin edilir
  const asked = new Map(); // ilçe kimliği -> { at, job }
  async function ensureDistricts(list) {
    const now = weather;
    const missing = list.filter((d) => !now.districts[d.id]).slice(0, MAX_DISTRICTS);
    const unasked = missing.filter((d) => asked.get(d.id)?.at !== now.at);
    for (let i = 0; i < unasked.length; i += CHUNK) {
      const part = unasked.slice(i, i + CHUNK);
      const job = openMeteo(WX_URL, part, WX_PARAMS).then(
        (wx) => {
          part.forEach((d, j) => {
            const r = reading(wx[j], null, 8, now.at);
            if (r) now.districts[d.id] = r;
          });
          if (now === weather) keepWeather();
        },
        () => setTimeout(() => part.forEach((d) => asked.delete(d.id)), 60000) // bir dakika sonra yeniden denenebilir
      );
      part.forEach((d) => asked.set(d.id, { at: now.at, job }));
    }
    await Promise.all(missing.map((d) => asked.get(d.id).job));
  }

  const rad = (d) => (d * Math.PI) / 180;
  const LAPSE = 0.0065;

  // En yakın üç ilin uzaklık ağırlıklı, rakıma göre düzeltilmiş değeri
  function interpolate(d, provinces) {
    const kx = Math.cos(rad(d.lat));
    const near = provinces
      .map((p) => ({ p, d2: ((p.lon - d.lon) * kx) ** 2 + (p.lat - d.lat) ** 2 }))
      .sort((a, b) => a.d2 - b.d2)
      .slice(0, 3);
    const out = { source: "komşu illerden tahmin", fetched_at: weather.at };
    for (const k of FIELDS) {
      const pairs = near.map(({ p, d2 }) => [weather.provinces[p.plate][k], 1 / (d2 + 0.01), p.elev_m || 250]).filter(([v]) => v != null);
      if (!pairs.length) out[k] = null;
      else if (k === "wind_dir") out[k] = pairs[0][0]; // açıların ortalaması anlamlı değil
      else {
        const lapse = k === "temp_c" || k === "tmin_c" ? LAPSE : 0;
        out[k] = pairs.reduce((s, [v, g, e]) => s + (v + lapse * (e - d.elev_m)) * g, 0) / pairs.reduce((s, [, g]) => s + g, 0);
      }
    }
    return out;
  }

  // İl ortancası bu sıcaklığa taşınır, iller arası fark yarıya iner (app.py _simulate)
  const SIM_MEDIAN_C = { heat: 35, cold: -8 };
  function simulate(w, sim) {
    if (!(sim in SIM_MEDIAN_C)) return w;
    const temps = Object.values(weather.provinces).map((p) => p.temp_c).sort((a, b) => a - b);
    const shifted = SIM_MEDIAN_C[sim] + (w.temp_c - temps[temps.length >> 1]) * 0.5;
    if (sim === "cold") {
      const temp = Math.min(w.temp_c - 4, shifted);
      return {
        ...w,
        temp_c: temp,
        tmin_c: Math.min(w.tmin_c - 4, temp - 5),
        rh: Math.max(60, Math.min(90, w.rh)),
        wind_kmh: Math.max(20, w.wind_kmh || 0),
        source: w.source + " + soğuk dalgası simülasyonu",
      };
    }
    const temp = Math.max(w.temp_c + 4, shifted);
    return {
      ...w,
      temp_c: temp,
      tmin_c: Math.max(w.tmin_c + 4, temp - 10),
      rh: Math.max(20, Math.min(55, 25 + (w.rh - 40) * 0.5)),
      source: w.source + " + sıcak dalgası simülasyonu",
    };
  }

  function districtWeather(d, provinces, sim) {
    const guess = interpolate(d, provinces);
    const own = weather.districts[d.id];
    // İlçe için yalnızca hava istenir; kirlilik değerleri yakın illerden gelir
    const { pm25, pm10, no2, o3 } = guess;
    return simulate(own ? { ...own, pm25, pm10, no2, o3 } : guess, sim);
  }
  function weatherLookup(provinces, sim) {
    const seen = new Map();
    return (d) => {
      if (!seen.has(d.id)) seen.set(d.id, districtWeather(d, provinces, sim));
      return seen.get(d.id);
    };
  }

  /* ---------- risk.py ---------- */
  function round(v, digits = 0) {
    const k = 10 ** digits;
    return Math.round(v * k) / k;
  }
  const clamp01 = (v) => Math.max(0, Math.min(1, v));
  const nrm = (v, lo, hi) => clamp01((v - lo) / (hi - lo));

  function haversine(lat1, lon1, lat2, lon2) {
    const a = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lon2 - lon1) / 2) ** 2;
    return 2 * 6371.0088 * Math.asin(Math.min(1, Math.sqrt(a)));
  }

  // NOAA Rothfusz ısı indeksi (°C)
  function heatIndex(tc, rh) {
    const f = (tc * 9) / 5 + 32;
    let hi = 0.5 * (f + 61 + (f - 68) * 1.2 + rh * 0.094);
    if ((hi + f) / 2 >= 80) {
      hi =
        -42.379 + 2.04901523 * f + 10.14333127 * rh - 0.22475541 * f * rh - 0.00683783 * f * f - 0.05481717 * rh * rh +
        0.00122874 * f * f * rh + 0.00085282 * f * rh * rh - 0.00000199 * f * f * rh * rh;
      if (rh < 13 && f >= 80 && f <= 112) hi -= ((13 - rh) / 4) * Math.sqrt((17 - Math.abs(f - 95)) / 17);
      else if (rh > 85 && f >= 80 && f <= 87) hi += ((rh - 85) / 10) * ((87 - f) / 5);
    }
    return ((hi - 32) * 5) / 9;
  }

  // Rüzgârla hissedilen soğuk: 10 °C altında ve 4,8 km/sa üstünde geçerli
  function windChill(t, wind) {
    if (wind == null || wind < 4.8 || t > 10) return t;
    const v = wind ** 0.16;
    return Math.min(t, 13.12 + 0.6215 * t - 11.37 * v + 0.3965 * t * v);
  }

  // Hissedilen sıcaklık: soğukta rüzgâr, sıcakta nem belirler; arada havanın kendisi
  function feelsLike(t, rh, wind) {
    if (t <= 10) return windChill(t, wind);
    return t >= 20 ? heatIndex(t, rh) : t;
  }

  // Deniz esintisi ve park gölgesi sıcakta serinletir; 12 °C altında bu etki yoktur
  const summerWeight = (t) => nrm(t, 12, 24);

  // Mikroiklim düzeltmesi öğleden sonra 15.00 için yapılır (risk.py varsayılanı)
  const NIGHT = (Math.cos((2 * Math.PI * (15 - 3)) / 24) + 1) / 2;

  function neighborhoodClimate(n, w, d) {
    const dz = n.elev_m != null ? n.elev_m - d.elev_m : 0;
    const imp = n.impervious || 0.45;
    let onshore = 1;
    if (w.wind_dir != null) {
      if (n.coast_dir != null) {
        const turn = (((w.wind_dir - n.coast_dir + 180) % 360) + 360) % 360;
        onshore = Math.abs(turn - 180) <= 70 ? 1 : 0.45;
      } else onshore = w.wind_dir >= 200 && w.wind_dir <= 340 ? 1 : 0.45;
    }
    const sea = Math.exp(-(n.coast_km ?? 12) / 1.8) * summerWeight(w.temp_c);
    const t = w.temp_c - LAPSE * dz + imp * (1 + 1.8 * NIGHT) - 2.2 * sea * onshore;
    const rh = Math.max(8, Math.min(98, w.rh - 5 * imp + 8 * sea));
    return [round(t, 2), round(rh, 1), round(feelsLike(t, rh, w.wind_kmh), 2)];
  }

  const COLD_BELOW_C = 12; // hissedilen bunun altındaysa soğuk, üstündeyse sıcak riski hesaplanır

  function computeRisk(hi, w, age, factors, cfg) {
    const cold = hi < COLD_BELOW_C;
    let hazard = cold
      ? clamp01(0.75 * nrm(-hi, -2, 33) + 0.25 * nrm(-w.tmin_c, 5, 30))
      : clamp01(0.68 * nrm(hi, 26, 45) + 0.32 * nrm(w.tmin_c, 19, 29));
    if (!cold && hi < 26) hazard *= 0.35;
    const base = 100 * hazard * (0.55 + 0.45 * 0.5);
    let mult = 1 + (cfg.ages[age] || 0);
    for (const f of factors) mult += cfg.factors[f]?.[cold ? "cold" : "mult"] || 0;
    let air = 0;
    if (w.pm25 != null) air += 0.25 * nrm(w.pm25, 10, 45);
    if (w.o3 != null) air += 0.12 * nrm(w.o3, 60, 140);
    if (w.no2 != null) air += 0.08 * nrm(w.no2, 15, 60);
    air = round(Math.min(0.45, air), 3);
    mult += air * (factors.includes("copd") || factors.includes("heart") ? 1.4 : 0.5);
    const score = round(Math.min(100, base * mult), 1);
    const beyond = (coldLimit, heatLimit) => (cold ? hi <= coldLimit : hi >= heatLimit);
    const level = score >= 70 || beyond(-35, 41) ? 3 : score >= 45 || beyond(-20, 35) ? 2 : score >= 22 || beyond(-8, 29) ? 1 : 0;
    return { kind: cold ? "cold" : "heat", score, base_score: round(base, 1), multiplier: round(mult, 2), aq_penalty: air, level, level_info: (cold ? cfg.cold_levels : cfg.levels)[level] };
  }

  function coldRecommendations(risk, has, pm25, near) {
    const out = [];
    if (risk.level === 0) out.push("Soğuk şu an sağlık açısından olağan düzeyde. Dışarı çıkarken kat kat giyinin.");
    else
      out.push(
        "Dışarıda az kalın; kat kat giyinin, baş, boyun, el ve ayaklarınızı kuru ve sıcak tutun.",
        "Evde en az bir odayı 18 °C ve üzerinde tutun; gün içinde sıcak yemek ve içecek alın.",
        "Karbonmonoksit zehirlenmesine dikkat: soba ve şofben bacasını denetletin, odayı havalandırın, kapalı yerde mangal yakmayın."
      );
    if (has("copd")) {
      out.push("KOAH/solunum uyarısı: Soğuk hava solunum yollarını daraltabilir. Dışarıda ağzınızı ve burnunuzu atkıyla örtün, kurtarıcı inhalerinizi yanınızda bulundurun; belirtiler artarsa hekiminize başvurun.");
      if (pm25 != null && pm25 >= 15)
        out.push(`PM2,5 düzeyi yüksek (${pm25.toFixed(1)} µg/m³). Hava kirliyken dışarıda efor harcamayın, evi kirliliğin az olduğu saatlerde kısa süre havalandırın.`);
    }
    if (has("heart") || has("meds"))
      out.push("Soğuk tansiyonu yükseltebilir: kar kürümek gibi ani ve ağır eforlardan kaçının. İlaçlarınızı hekiminize danışmadan bırakmayın veya değiştirmeyin.");
    if (risk.level >= 1 && has("baby")) out.push("Bebeği kat kat giydirin; uyurken yüzünü açık bırakın, yatağına gevşek battaniye koymayın.");
    if (has("alone") || has("mob")) out.push("Gün içinde en az iki kez bir yakınınızla telefonla durum kontrolü yapın.");
    if ((has("noheat") || risk.level >= 2) && near) out.push(`En yakın kapalı mekân: ${near.name} (~${near.distance_km.toFixed(1)} km).`);
    if (has("out")) out.push("Açık hava işini kısa tutun; sık sık kapalı yerde ısınma molası verin, ıslanan giysiyi hemen değiştirin.");
    return out;
  }

  function recommendations(risk, factors, hi, pm25, near) {
    const has = (f) => factors.includes(f);
    if (risk.kind === "cold") return coldRecommendations(risk, has, pm25, near);
    const out = [];
    if (risk.level === 0 && hi < 27) out.push("Sıcaklık sağlık açısından olağan düzeyde. Gün boyu düzenli su içmeyi sürdürün.");
    else
      out.push(
        "11:00–17:00 arasında doğrudan güneşten ve yoğun efordan kaçının.",
        "Susamayı beklemeden düzenli su için; çok şekerli ve alkollü içeceklerden kaçının.",
        "Açık renkli, bol pamuklu giysiler giyin; gündüz perde ve panjurları kapalı tutun."
      );
    if (has("copd")) {
      out.push("KOAH/solunum uyarısı: Sıcak + yüksek nem/ozon solunum yollarını zorlar. Kurtarıcı inhalerinizi yanınızda bulundurun; belirtiler artarsa hekiminize başvurun.");
      if (pm25 != null && pm25 >= 15)
        out.push(`PM2,5 düzeyi yüksek (${pm25.toFixed(1)} µg/m³). Dışarı çıkacaksanız pencereleri kapalı tutup serin ve filtrelenmiş iç mekanları tercih edin.`);
    }
    if (has("heart") || has("meds"))
      out.push("İlaçlarınızı kendi başınıza bırakmayın; tansiyon ve idrar söktürücü ilaçların sıcak havadaki etkisi için hekiminize veya eczacınıza danışın.");
    if (has("alone") || has("mob")) out.push("Gün içinde en az iki kez bir yakınınızla telefonla durum kontrolü yapın.");
    if ((has("nocool") || has("top") || risk.level >= 2) && near)
      out.push(`En yakın serin nokta: ${near.name} (~${near.distance_km.toFixed(1)} km, tahmini ${near.temp_diff >= 0 ? "+" : ""}${near.temp_diff.toFixed(1)} °C daha serin).`);
    if (has("out")) out.push("Açık hava işlerini sabah erken saatlere alın; saatte en az 15 dk gölgede mola verin.");
    return out;
  }

  /* ---------- refuge.py ---------- */
  const DAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
  // Kapalı mekânların olağan saatleri: [ilk saat, son saat, hafta sonu açık mı]
  const USUAL_HOURS = { kutuphane: [9, 17, false], kamu: [9, 17, false], avm: [10, 22, true] };
  const NOT_A_REFUGE = /hal[ıi] ?saha|futbol|basketbol|mezar|otopark|kaykay|skate/i;

  // Türkiye saati (UTC+3); cihazın saat diliminden bağımsızdır
  const turkeyNow = () => clockAt(Date.now() + 3 * 3600 * 1000);
  function clockAt(ms) {
    const t = new Date(ms);
    return { ms, month: t.getUTCMonth() + 1, weekday: (t.getUTCDay() + 6) % 7, minute: t.getUTCHours() * 60 + t.getUTCMinutes() };
  }

  function parseDays(text) {
    const out = new Set();
    for (const part of text.split(/[,\s]+/).filter(Boolean)) {
      if (part === "PH") continue;
      const ends = part.split("-");
      if (ends.length > 2 || ends.some((e) => !DAYS.includes(e))) return null;
      const first = DAYS.indexOf(ends[0]);
      const span = (DAYS.indexOf(ends.at(-1)) - first + 7) % 7;
      for (let i = 0; i <= span; i++) out.add((first + i) % 7);
    }
    return out;
  }

  // OSM çalışma saatinin yaygın biçimlerini yorumlar; emin olunamazsa null
  function isOpen(hours, now) {
    let text = (hours || "").trim();
    if (!text) return null;
    if (text.includes(" | ")) {
      // "kış | yaz": geçiş tarihi belli olmadığından haziran ve eylülde ikisi de açık olmalı
      const [winter, summer] = text.split(" | ").map((part) => isOpen(part, now));
      return [7, 8].includes(now.month) ? summer : [6, 9].includes(now.month) ? winter && summer : winter;
    }
    if (text === "24/7" || text === "24 saat") return true;
    text = text.replace(/\s*-\s*/g, "-").replace(/(\d\d:\d\d|off),\s*(?=[A-Z])/g, "$1;");
    let result = false;
    for (const rule of text.split(";").map((r) => r.trim()).filter(Boolean)) {
      const m = rule.match(/^([A-Za-z,\-\s]*?)\s*((?:\d\d:\d\d-\d\d:\d\d,?\s*)+|off|closed)$/);
      if (!m) return null;
      if (m[1] && /^[PH,\s]+$/.test(m[1])) continue;
      const days = m[1] ? parseDays(m[1]) : new Set(DAYS.keys());
      if (!days) return null;
      const spans = [...m[2].matchAll(/(\d\d):(\d\d)-(\d\d):(\d\d)/g)].map((s) => [s[1] * 60 + +s[2], s[3] * 60 + +s[4]]);
      if (spans.some(([a, b]) => a === b)) return null;
      const on = days.has(now.weekday);
      const eve = days.has((now.weekday + 6) % 7);
      const open = spans.some(([a, b]) => (b > a ? on && now.minute >= a && now.minute < b : (on && now.minute >= a) || (eve && now.minute < b)));
      if (on || open) result = open; // sonraki kural, kapsadığı günler için öncekinin yerine geçer
    }
    return result;
  }

  // Şu an açık mı ve durum 24 saat içinde ne zaman değişiyor (çeyrek saat duyarlığıyla)
  function openStatus(hours, now) {
    const state = isOpen(hours, now);
    const quarter = 15 * 60 * 1000;
    if (state !== null) {
      const start = Math.floor(now.ms / quarter) * quarter;
      for (let i = 1; i <= 96; i++) {
        const ms = start + i * quarter;
        if (isOpen(hours, clockAt(ms)) !== state) return { open_now: state, changes_at: new Date(ms).toISOString().slice(11, 16) };
      }
    }
    return { open_now: state, changes_at: "" };
  }

  function usuallyOpen(category, now) {
    const usual = USUAL_HOURS[category];
    if (!usual) return true;
    const hour = Math.floor(now.minute / 60);
    return usual[0] <= hour && hour < usual[1] && (usual[2] || now.weekday < 5);
  }

  // Soğukta yalnızca kapalı mekânlar uygundur; park ve sahil önerilmez
  const isIndoor = (s) => s.category in USUAL_HOURS;

  function pickRefuge(spots, lat, lon, age, factors, now, kind) {
    let best = null;
    for (const s of spots) {
      if (NOT_A_REFUGE.test(s.name) || (kind === "cold" && !isIndoor(s))) continue;
      const state = isOpen(s.open_hours, now);
      const usable = state ?? usuallyOpen(s.category, now);
      // Aşırı sıcakta kapalı ve serin bir bina, en çok 600 m ek yola değer; rezervasyon isteyen yer 1 km uzak sayılır
      const booking = s.note?.startsWith("Rezervasyon") ? 1 : 0;
      const cost = s.distance_km + (isIndoor(s) ? 0 : 0.6) + booking + (usable ? 0 : 1000);
      if (!best || cost < best.cost) best = { cost, s, usable };
    }
    if (!best) return null;
    const { s, usable } = best;
    const frail = ["0-4", "65-74", "75+"].includes(age) || ["copd", "heart", "mob", "preg"].some((f) => factors.includes(f));
    const car = s.distance_km > (factors.includes("mob") ? 0.4 : kind === "cold" ? 0.8 : 1.2);
    const bearing = (Math.atan2((s.lon - lon) * Math.cos(rad(lat)), s.lat - lat) * 180) / Math.PI;
    return {
      ...s,
      ...openStatus(s.open_hours, now),
      usable,
      bearing: Math.round((bearing + 360) % 360),
      travel: car ? "car" : "walk",
      minutes: Math.max(1, Math.round(((s.distance_km * 1.3) / (car ? 30 : frail ? 3.2 : 4.6)) * 60)),
    };
  }

  /* ---------- Yerel sıcaklık alanı (app.py LocalClimate) ---------- */
  const widthKm = (lat) => 111.32 * Math.cos(rad(lat)); // 1 boylam derecesi
  const boxAround = (lat, lon, km) => [lon - km / widthKm(lat), lat - km / 111, lon + km / widthKm(lat), lat + km / 111];

  async function localClimate(lat, lon, reachKm, sim) {
    const { provinces, districts } = await index();
    const kx = widthKm(lat);
    let near = await inBox("nb", boxAround(lat, lon, reachKm + 4));
    if (near.length < 4) near = await inBox("nb", boxAround(lat, lon, reachKm + 25));
    const dist2 = (n) => ((n.lon - lon) * kx) ** 2 + ((n.lat - lat) * 110.95) ** 2;
    near.sort((a, b) => dist2(a) - dist2(b));
    const green = (await inBox("spots", boxAround(lat, lon, reachKm + 2))).filter((s) => ["park", "orman", "sahil"].includes(s.category)); // klimalı binalar sokağı soğutmaz

    const local = await Promise.all((await platesIn([lon, lat, lon, lat])).map(places));
    const inside = local.flatMap((p) => p.nb).find((n) => n.geometry && covers(n.box, lon, lat) && contains(n.geometry, lon, lat));
    const here = near.find((n) => n === inside) || near[0] || null;
    let districtId = (await districtIdAt(lat, lon)) ?? here?.district_id;
    if (districtId == null) {
      const gap = (d) => (d.lat - lat) ** 2 + (d.lon - lon) ** 2;
      districtId = [...districts.values()].reduce((a, b) => (gap(b) < gap(a) ? b : a)).id;
    }
    const district = districts.get(districtId);
    await ensureDistricts([district]);
    const w = districtWeather(district, provinces, sim);
    const summer = summerWeight(w.temp_c);
    const spots = summer ? green.map((s) => [s.lon, s.lat, Math.min(4.2, s.cool_bonus_c || 2) * summer, s.category === "park" ? 0.35 : 0.55, s.name]) : [];
    const samples = near.slice(0, 300).map((n) => [n.lon, n.lat, ...neighborhoodClimate(n, w, district).slice(0, 2), n.name]);

    // (sıcaklık, nem, hissedilen, yer adı)
    function at(y0, x0) {
      let total = 0;
      let t = 0;
      let rh = 0;
      let best = Infinity;
      let label = "";
      for (const [x, y, st, srh, name] of samples) {
        const d2 = ((x - x0) * kx) ** 2 + ((y - y0) * 110.95) ** 2;
        const g = 1 / (d2 + 0.15) ** 1.5;
        total += g;
        t += g * st;
        rh += g * srh;
        if (d2 < best) {
          best = d2;
          label = name;
        }
      }
      t = total ? t / total : w.temp_c;
      rh = total ? rh / total : w.rh;
      let cool = 0;
      for (const [x, y, bonus, reach, name] of spots) {
        const c = bonus * Math.exp(-(((x - x0) * kx) ** 2 + ((y - y0) * 110.95) ** 2) / (reach * reach));
        if (c > cool) {
          cool = c;
          if (c > 0.6) label = name;
        }
      }
      return [t - cool, rh, feelsLike(t - cool, rh, w.wind_kmh), label];
    }
    return { at, here, district, w };
  }

  async function grid({ lat, lon, cell_m, radius_m, sim }) {
    const cell = Math.max(60, Math.min(1000, cell_m));
    const half = Math.min(12, Math.max(4, Math.round(Math.max(500, Math.min(8000, radius_m)) / cell)));
    const dlat = cell / 110950;
    const dlon = cell / (111320 * Math.cos(rad(lat)));
    const climate = await localClimate(lat, lon, (half * cell) / 1000, sim);
    const out = { t: [], rh: [], hi: [], label: [] };
    for (let iy = half; iy >= -half; iy--)
      for (let ix = -half; ix <= half; ix++) {
        const [t, rh, hi, label] = climate.at(lat + iy * dlat, lon + ix * dlon);
        out.t.push(round(t, 2));
        out.rh.push(round(rh));
        out.hi.push(round(hi, 1));
        out.label.push(label);
      }
    return {
      meta: {
        lat, lon, dlat, dlon, size: 2 * half + 1, cell_m: cell, center_t: out.t[out.t.length >> 1],
        min_t: Math.min(...out.t), max_t: Math.max(...out.t), source: climate.w.source,
      },
      ...out,
    };
  }

  /* ---------- İl / ilçe / mahalle katmanları ---------- */
  function riskProps(t, rh, hi, w, cfg) {
    const r = computeRisk(hi, w, "18-64", ["copd"], cfg);
    return {
      temp_c: round(t, 1), rh: round(rh), hi_c: round(hi, 1),
      risk_kind: r.kind, risk_score: r.score, risk_level: r.level, risk_name: r.level_info.name, risk_color: r.level_info.color,
    };
  }
  const areaProps = (w, cfg) => riskProps(w.temp_c, w.rh, feelsLike(w.temp_c, w.rh, w.wind_kmh), w, cfg);

  async function provinceList({ sim }) {
    const cfg = await index();
    return cfg.provinces.map(({ box, ...p }) => {
      const w = simulate(weather.provinces[p.plate], sim);
      return { ...p, pm25: w.pm25 != null ? round(w.pm25, 1) : null, source: w.source, fetched_at: w.fetched_at, ...areaProps(w, cfg) };
    });
  }

  async function provincesGeo(q) {
    const [list, geo] = await Promise.all([provinceList(q), load("iller")]);
    const byPlate = new Map(list.map((p) => [p.plate, p]));
    const features = geo.features.map((f) => ({ type: "Feature", properties: byPlate.get(f.properties.plate), geometry: f.geometry }));
    return { type: "FeatureCollection", features };
  }

  // Kota sınırına takılırsa görünümün ortasındaki ilçeler öncelikli olsun
  function centerFirst([w, s, e, n]) {
    const gap = (d) => (d.lon - (w + e) / 2) ** 2 + (d.lat - (s + n) / 2) ** 2;
    return (a, b) => gap(a) - gap(b);
  }

  async function districtsGeo({ bbox, sim }) {
    const cfg = await index();
    const list = [...cfg.districts.values()].filter((d) => overlaps(d.box, bbox)).sort(centerFirst(bbox));
    const plates = [...new Set(list.map((d) => d.plate))];
    const [shapes] = await Promise.all([Promise.all(plates.map(borders)), ensureDistricts(list)]);
    const weatherOf = weatherLookup(cfg.provinces, sim);
    const features = list.map((d) => {
      const { box, elev_m, ...rest } = d;
      return { type: "Feature", properties: { ...rest, ...areaProps(weatherOf(d), cfg) }, geometry: shapes[plates.indexOf(d.plate)].get(d.id) };
    });
    return { type: "FeatureCollection", features };
  }

  async function neighborhoods({ bbox, limit, sim }) {
    const cfg = await index();
    const parts = await Promise.all((await platesIn(bbox)).map(places));
    const rows = parts.flatMap((p) => p.nb).filter((n) => overlaps(n.box, bbox)).slice(0, limit);
    await ensureDistricts([...new Set(rows.map((n) => n.district_id))].map((id) => cfg.districts.get(id)).sort(centerFirst(bbox)));
    const weatherOf = weatherLookup(cfg.provinces, sim);
    const features = [];
    const points = [];
    for (const n of rows) {
      const d = cfg.districts.get(n.district_id);
      const w = weatherOf(d);
      const props = {
        id: n.id, name: n.name, district: d.name, province: d.province, lat: n.lat, lon: n.lon,
        coast_km: n.coast_km != null && n.coast_km < 99 ? round(n.coast_km, 1) : null,
        elev_m: n.elev_m != null ? round(n.elev_m) : null,
        ...riskProps(...neighborhoodClimate(n, w, d), w, cfg),
      };
      if (n.geometry) features.push({ type: "Feature", properties: props, geometry: n.geometry });
      else points.push(props);
    }
    return { type: "FeatureCollection", features, points, count: rows.length };
  }

  async function spotsIn({ bbox, limit }) {
    const rows = await inBox("spots", bbox);
    rows.sort((a, b) => (a.source === "OSM") - (b.source === "OSM") || b.cool_bonus_c - a.cool_bonus_c);
    return { items: rows.slice(0, limit) };
  }

  /* ---------- Seçilen nokta ---------- */
  // Yarıçap içindeki uygun mekânlar; hiç yoksa 150 km'ye kadar en yakın üçü. Soğukta yalnızca kapalı mekânlar
  async function findSpots(lat, lon, curT, radius, kind) {
    const cold = kind === "cold";
    for (const reach of [radius, 50, 150]) {
      const found = [];
      for (const s of await inBox("spots", boxAround(lat, lon, reach))) {
        const km = haversine(lat, lon, s.lat, s.lon);
        if (km > reach || (cold && !isIndoor(s))) continue;
        const bonus = s.cool_bonus_c || 2;
        found.push({
          ...s, distance_km: round(km, 2), cool_bonus_c: round(bonus, 1), temp_diff: cold ? null : round(-bonus, 1),
          est_temp_c: cold ? null : round(curT - bonus, 1), ac_available: !!s.ac_available,
        });
      }
      if (found.length && reach > radius) return found.sort((a, b) => a.distance_km - b.distance_km).slice(0, 3);
      // Sıcakta yakınlık ile serinlik dengesi: 1 km ek yol, 1,2 °C serinliğe değer
      const cost = (s) => (cold ? s.distance_km : s.distance_km * 1.2 - s.cool_bonus_c);
      if (found.length) return found.sort((a, b) => cost(a) - cost(b));
    }
    return [];
  }

  // Sıcakta daha serin, soğukta daha ılık mahalleler
  async function betterNeighborhoods(climate, { lat, lon, sim }, curT, curHi, radius, kind) {
    const cold = kind === "cold";
    const cfg = await index();
    const ref = climate.here || {};
    const rows = (await inBox("nb", boxAround(lat, lon, radius)))
      .map((n) => ({ n, km: haversine(lat, lon, n.lat, n.lon) }))
      .filter(({ n, km }) => n.id !== ref.id && km >= 0.25 && km <= radius);
    await ensureDistricts([...new Set(rows.map(({ n }) => n.district_id))].map((id) => cfg.districts.get(id)));
    const weatherOf = weatherLookup(cfg.provinces, sim);
    const found = [];
    for (const { n, km } of rows) {
      const d = cfg.districts.get(n.district_id);
      const [t, , hi] = neighborhoodClimate(n, weatherOf(d), d);
      if ((cold ? t - curT : curT - t) < 0.3) continue;
      const coast = n.coast_km || 99;
      const climb = (n.elev_m || 0) - (ref.elev_m || 0);
      const denser = (n.impervious || 0.5) - (ref.impervious || 0.5);
      const reason = [];
      if (cold) {
        if (climb <= -60) reason.push("daha alçak");
        if (denser > 0.1) reason.push("daha sık yapılaşma");
      } else {
        if (climb >= 60) reason.push("yüksek rakım");
        if (coast < 2 && coast < (ref.coast_km || 99) - 0.8) reason.push("kıyı esintisi");
        if (denser < -0.1) reason.push("daha az betonlaşma");
      }
      found.push({
        id: n.id, name: n.name, district: d.name, lat: n.lat, lon: n.lon, distance_km: round(km, 2),
        elev_m: n.elev_m != null ? round(n.elev_m) : null, coast_km: round(n.coast_km || 0, 1), temp_c: t, hi_c: hi,
        temp_diff: round(t - curT, 2), hi_diff: round(hi - curHi, 2), reason: reason.join(", ") || (cold ? "daha yüksek yerel sıcaklık" : "daha düşük yerel sıcaklık"),
      });
    }
    const cost = (x) => x.distance_km * 0.15 - Math.abs(x.temp_diff);
    return found.sort((a, b) => cost(a) - cost(b));
  }

  async function cooler(q) {
    const { lat, lon, age, factors, limit } = q;
    const radius = Math.max(1, Math.min(60, q.radius_km));
    const cfg = await index();
    const climate = await localClimate(lat, lon, 1, q.sim);
    const { w, here, district } = climate;
    const [curT, curRh, curHi] = climate.at(lat, lon);
    const risk = computeRisk(curHi, w, age, factors, cfg);
    const [allSpots, nbs] = await Promise.all([
      findSpots(lat, lon, curT, radius, risk.kind),
      betterNeighborhoods(climate, q, curT, curHi, radius, risk.kind),
    ]);
    const now = turkeyNow();
    const refuge = risk.level >= 2 ? pickRefuge(allSpots, lat, lon, age, factors, now, risk.kind) : null;
    const spots = allSpots.slice(0, limit);
    if (refuge && spots.every((s) => s.id !== refuge.id)) spots[spots.length - 1] = allSpots.find((s) => s.id === refuge.id);
    const nearest = refuge || spots[0] || (risk.kind === "heat" ? nbs[0] : null); // soğukta mahalle değil, kapalı bir bina gerekir
    return {
      query: q,
      location: {
        name: (here || district).name,
        district: district.name,
        province: district.province,
        elev_m: here?.elev_m != null ? round(here.elev_m) : null,
        coast_km: here ? round(here.coast_km, 1) : null,
        temp_c: round(curT, 1), rh: round(curRh), hi_c: round(curHi, 1),
        pm25: w.pm25 != null ? round(w.pm25, 1) : null,
        o3: w.o3, no2: w.no2, wind_kmh: w.wind_kmh, source: w.source, fetched_at: w.fetched_at,
      },
      risk,
      recommendations: recommendations(risk, factors, curHi, w.pm25, nearest),
      refuge,
      cooling_spots: spots.map((s) => ({ ...s, ...openStatus(s.open_hours, now) })),
      better_neighborhoods: nbs.slice(0, limit),
    };
  }

  /* ---------- forecast.py: erken uyarı ---------- */
  const FORECAST_DAYS = 5;
  const HOURLY = { temp_c: "temperature_2m", rh: "relative_humidity_2m", wind_kmh: "wind_speed_10m", wind_dir: "wind_direction_10m" };
  const AIR_HOURLY = { pm25: "pm2_5", o3: "ozone", no2: "nitrogen_dioxide" };

  function hourlyWeather(wx, air) {
    const { hourly, daily } = wx;
    const airAt = new Map((air.hourly?.time || []).map((t, i) => [t, i]));
    const rows = [];
    hourly.time.forEach((time, i) => {
      const row = { time, source: "" };
      for (const [k, name] of Object.entries(HOURLY)) row[k] = hourly[name][i];
      if (row.temp_c == null) return;
      row.rh ??= 55;
      row.tmin_c = daily.temperature_2m_min[daily.time.indexOf(time.slice(0, 10))] ?? row.temp_c;
      for (const [k, name] of Object.entries(AIR_HOURLY)) row[k] = air.hourly?.[name]?.[airAt.get(time)] ?? null;
      rows.push(row);
    });
    return rows;
  }

  // Her gün için en riskli saat, riskli aralıklar ve hissedilenin en düşük / en yüksek değeri.
  // Risk hesabında geçmiş saatler sayılmaz; en düşük ve en yüksek değer günün tamamınındır.
  function outlook(rows, nowHour, feel, age, factors, cfg) {
    const days = new Map();
    const felt = new Map();
    for (const row of rows) {
      const { hi, w } = feel(row);
      const date = row.time.slice(0, 10);
      if (!felt.has(date)) felt.set(date, []);
      felt.get(date).push(hi);
      if (row.time < nowHour) continue;
      if (!days.has(date)) days.set(date, []);
      days.get(date).push({ hour: +row.time.slice(11, 13), hi, risk: computeRisk(hi, w, age, factors, cfg) });
    }
    const worse = (a, b) => a.risk.level - b.risk.level || a.risk.score - b.risk.score || Math.abs(a.hi - COLD_BELOW_C) - Math.abs(b.hi - COLD_BELOW_C);
    const clock = (h) => `${String(h).padStart(2, "0")}:00`;
    return [...days].slice(0, FORECAST_DAYS).map(([date, hours]) => {
      const top = hours.reduce((best, h, i) => (worse(h, hours[best]) > 0 ? i : best), 0);
      const { hi, risk, hour } = hours[top];
      const risky = hours.filter((h) => h.risk.level >= Math.min(risk.level, 2));
      const runs = []; // aradaki iki saate kadar boşluk birleştirilir
      for (const { hour: h } of risk.level ? risky : []) {
        if (runs.length && h - runs.at(-1)[1] <= 2) runs.at(-1)[1] = h + 1;
        else runs.push([h, h + 1]);
      }
      return {
        date, kind: risk.kind, level: risk.level, level_info: risk.level_info, score: risk.score, hi_c: round(hi, 1),
        peak: clock(hour), spans: runs.map((r) => r.map(clock)), all_day: risky.length === hours.length,
        hi_min: round(Math.min(...felt.get(date)), 1), hi_max: round(Math.max(...felt.get(date)), 1),
      };
    });
  }

  // İlçe merkezinin saatlik tahmini bir saat saklanır; seçilen nokta dışarı gönderilmez
  const forecasts = new Map(); // ilçe kimliği -> { at, job }
  function districtForecast(d) {
    const cached = forecasts.get(d.id);
    if (cached && Date.now() - cached.at < 3600 * 1000) return cached.job;
    const job = Promise.all([
      openMeteo(WX_URL, [d], { hourly: Object.values(HOURLY).join(), daily: "temperature_2m_min", forecast_days: FORECAST_DAYS }),
      openMeteo(AQ_URL, [d], { hourly: Object.values(AIR_HOURLY).join(), forecast_days: FORECAST_DAYS }).catch(() => [{}]),
    ]).then(([[wx], [air]]) => hourlyWeather(wx, air));
    forecasts.set(d.id, { at: Date.now(), job });
    job.catch(() => forecasts.delete(d.id));
    return job;
  }

  async function forecast({ lat, lon, age, factors, sim }) {
    const cfg = await index();
    const { here, district } = await localClimate(lat, lon, 1, "");
    const feel = (row) => {
      const w = simulate(row, sim);
      return { hi: here ? neighborhoodClimate(here, w, district)[2] : feelsLike(w.temp_c, w.rh, w.wind_kmh), w };
    };
    const nowHour = new Date(turkeyNow().ms).toISOString().slice(0, 13) + ":00";
    return {
      name: (here || district).name,
      district: district.name,
      days: outlook(await districtForecast(district), nowHour, feel, age, factors, cfg),
    };
  }

  /* ---------- Adresler ---------- */
  async function stats() {
    const { counts } = await index();
    return { ...counts, cooling_spots: counts.cooling_spots + ownSpots().length, last_weather_update: weather?.at || "" };
  }
  const withWeather = (handler) => async (q) => {
    await ready();
    return handler(q);
  };
  const GET = {
    "/api/meta": async () => {
      const { factors, levels } = await index();
      return { factors, levels, stats: await stats() };
    },
    "/api/stats": withWeather(stats),
    "/api/places": () => load("yerler"),
    "/api/outline": () => load("sinir"),
    "/api/literature": () => load("yayinlar"),
    "/api/weather-status": async () => ({ running: false, done: 0, total: 0, error: "" }),
    "/api/cooling-spots": spotsIn,
    "/api/provinces": withWeather(async (q) => ({ provinces: await provinceList(q), sim: q.sim })),
    "/api/provinces-geo": withWeather(provincesGeo),
    "/api/districts": withWeather(districtsGeo),
    "/api/neighborhoods": withWeather(neighborhoods),
    "/api/grid": withWeather(grid),
    "/api/cooler": withWeather(cooler),
    "/api/forecast": withWeather(forecast),
  };

  async function request(url, options) {
    const { pathname, searchParams: p } = new URL(url, location.origin);
    if (options?.method === "POST") {
      if (pathname === "/api/cooling-spots") return addSpot(JSON.parse(options.body));
      await fetchProvinces();
      return { ok: true, message: "Hava verisi güncellendi." };
    }
    const number = (key, fallback) => Number(p.get(key) ?? fallback);
    return GET[pathname]({
      lat: number("lat"),
      lon: number("lon"),
      cell_m: number("cell_m", 250),
      radius_m: number("radius_m", 1500),
      radius_km: number("radius_km", 15),
      limit: number("limit", 10),
      age: p.get("age") || "65-74",
      factors: (p.get("factors") || "").split(",").filter(Boolean),
      sim: p.get("sim") || "",
      bbox: p.get("bbox")?.split(",").map(Number),
    });
  }

  // request dışındakiler, sonuçları Python sürümüyle karşılaştırmak içindir
  return { request, isOpen, openStatus, clockAt, useWeather: (w) => (weather = w) };
})();
