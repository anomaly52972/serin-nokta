/* Serin Nokta TR - İnteraktif Harita ve Serin Bölge İstemcisi */
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);

  const svg = (body) =>
    `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

  const CATEGORIES = {
    park: { label: "Park / Koruluk", icon: svg('<path d="M12 21v-7"/><circle cx="12" cy="8.5" r="5.5"/>') },
    orman: { label: "Orman / Mesire", icon: svg('<path d="M12 22v-5"/><path d="M12 2 7 9h2.5L5 17h14l-4.500-8H17z"/>') },
    sahil: { label: "Sahil / Esinti", icon: svg('<path d="M2 8c3.300-3 6.700 3 10 0s6.700 3 10 0"/><path d="M2 16c3.300-3 6.700 3 10 0s6.700 3 10 0"/>') },
    kutuphane: { label: "Kütüphane", icon: svg('<path d="M12 6v14"/><path d="M12 6c-2-1.500-5-2-9-2v14c4 0 7 .5 9 2 2-1.500 5-2 9-2V4c-4 0-7 .5-9 2z"/>') },
    kamu: { label: "Kültür / kamu binası", icon: svg('<path d="M3 21h18"/><path d="M5 21V10M10 21V10M14 21V10M19 21V10"/><path d="M3 10 12 4l9 6z"/>') },
    avm: { label: "Alışveriş merkezi", icon: svg('<path d="M5 8h14l1 13H4z"/><path d="M9 11V7a3 3 0 0 1 6 0v4"/>') },
  };
  const AREA_ICON = svg('<path d="M12 21s-7-6.200-7-11.500a7 7 0 0 1 14 0C19 14.800 12 21 12 21z"/><circle cx="12" cy="9.500" r="2.500"/>');
  const category = (key) => CATEGORIES[key] || { label: key, icon: AREA_ICON };

  // risk.py ALERT_LEVELS ve COLD_LEVELS ile aynı renkler
  const NORMAL = "#8fae7e";
  const RISK_LEVELS = {
    heat: [["#dfb64c", "Dikkat"], ["#d17a3c", "Yüksek"], ["#b03a2e", "Acil"]],
    cold: [["#8db4d9", "Dikkat"], ["#3f76b5", "Yüksek"], ["#3b3a8f", "Tehlikeli"]],
  };
  const PALE = "#d3d8c4"; // "Normal" içinde 0 °C ve altının tonu
  const INDOOR = new Set(["kutuphane", "kamu", "avm"]);
  // Sıcaklık yüzeyi: su, yaprak, kum, toprak
  const SURFACE_RAMP = ["#2f6f8f", "#6ea2ab", "#b5cdb4", "#f0e8cd", "#e2b47b", "#c87a4a", "#a5472e"];

  const TURKEY = [
    [35.75, 25.55],
    [42.2, 44.9],
  ];
  const SURFACE_MIN_ZOOM = 13;
  const MODE_NAMES = { prov: "İller", dist: "İlçeler", nb: "Mahalleler", grid: "Sıcaklık yüzeyi" };
  // Etiket çakışmasında önce büyük şehirler yer alır
  const CITY_PRIORITY = [34, 6, 35, 1, 7, 16, 27, 42, 61, 21, 25, 65, 38, 55, 33, 48];

  /* ---------- Yardımcılar ---------- */
  const numberFormats = {};
  function num(v, digits = 1) {
    if (v == null || Number.isNaN(Number(v))) return "—";
    const nf = (numberFormats[digits] ??= new Intl.NumberFormat("tr-TR", { maximumFractionDigits: digits }));
    return nf.format(v).replace("-", "\u2212").replace(/^\u22120$/, "0");
  }
  const deg = (v) => (v == null ? "—" : `${num(v)} °C`);
  const km = (v) => (v < 1 ? `${Math.round(v * 100) * 10} m` : `${num(v)} km`);
  const cooler = (diff) => `${num(Math.abs(diff))} °C serin`;
  const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ESCAPES[c]);

  const toRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
  function rampColor(stops, t) {
    const x = Math.min(0.9999, Math.max(0, t)) * (stops.length - 1);
    return mix(stops[Math.floor(x)], stops[Math.floor(x) + 1], x % 1);
  }
  const PALE_RGB = toRgb(PALE);
  const NORMAL_RGB = toRgb(NORMAL);
  // Risk rengi; "Normal" düzeyde soğuktan ılığa hafif ton farkı bölgeleri ayırt ettirir
  const riskFill = (p) =>
    p.risk_level > 0 ? p.risk_color : `rgb(${mix(PALE_RGB, NORMAL_RGB, Math.min(1, Math.max(0, p.hi_c / 20)))})`;

  // Yönler: 0 = kuzey, saat yönünde 45'er derece
  const DIR_AT = ["kuzeyde", "kuzeydoğuda", "doğuda", "güneydoğuda", "güneyde", "güneybatıda", "batıda", "kuzeybatıda"];
  const DIR_TO = ["Kuzeye", "Kuzeydoğuya", "Doğuya", "Güneydoğuya", "Güneye", "Güneybatıya", "Batıya", "Kuzeybatıya"];
  const compass = (names, bearing) => names[Math.round(bearing / 45) % 8];

  const DAYS = { Mo: "Pzt", Tu: "Sal", We: "Çar", Th: "Per", Fr: "Cum", Sa: "Cmt", Su: "Paz", PH: "resmî tatil", off: "kapalı" };
  const clock = (t) => t.replace(":", ".");
  // OSM biçimindeki saati Türkçe yazar: "Mo-Fr 09:00-17:00" -> "Hafta içi 09.00–17.00"
  function hours(h) {
    if (!h || /(\d\d:\d\d)-\1/.test(h)) return "";
    if (h === "24/7" || h === "24 saat") return "24 saat açık";
    if (h.includes(" | ")) {
      const [winter, summer] = h.split(" | ").map(hours);
      return `Kışın ${winter.toLocaleLowerCase("tr")}, yazın ${summer.toLocaleLowerCase("tr")}`;
    }
    return h
      .split(/;\s*/)
      .filter(Boolean)
      .map((rule) =>
        rule
          .trim()
          .replace(/^(?=\d\d:)/, "Mo-Su ")
          .replace(/^Mo-Su\b/, "Her gün")
          .replace(/^Mo-Fr\b/, "Hafta içi")
          .replace(/^Sa-Su\b/, "Hafta sonu")
          .replace(/^Tu-Su\b/, "Pazartesi hariç")
          .replace("sunrise-sunset", "gün doğumundan batımına")
          .replace(/\b(Mo|Tu|We|Th|Fr|Sa|Su|PH|off)\b/g, (d) => DAYS[d])
          .replace(/(\d\d):(\d\d)/g, "$1.$2")
          .replace(/-/g, "–")
      )
      .join(", ");
  }
  // Saati kayıtlı olmayan yerde türün olağan saati yazılır (refuge.py USUAL_HOURS); kesin bilgi değildir
  const USUAL = { avm: "her gün 10.00–22.00", kutuphane: "hafta içi 09.00–17.00", kamu: "hafta içi 09.00–17.00" };
  function hoursLine(s) {
    const known = hours(s.open_hours);
    if (!known) return USUAL[s.category] ? `Saati kayıtlı değil; genellikle ${USUAL[s.category]}` : "Saati kayıtlı değil, açık alan";
    if (s.open_now == null || known === "24 saat açık") return esc(known);
    const next = s.changes_at ? ` · ${s.open_now ? "kapanış" : "açılış"} ${clock(s.changes_at)}` : "";
    return `<b class="${s.open_now ? "is-open" : "is-closed"}">${s.open_now ? "Açık" : "Kapalı"}${next}</b><br>${esc(known)}`;
  }
  const phoneLink = (s) => (s.phone ? `<a href="tel:${esc(s.phone.split("(")[0].replace(/\D/g, ""))}">${esc(s.phone)}</a>` : "");
  const needsBooking = (s) => /^Rezervasyon/.test(s.note || "");

  // Bildirim birkaç saniye kalır, sonra yerini katman ipucuna bırakır
  let hint = "";
  let noticeTimer = null;
  function setStatus(msg) {
    $("statusMsg").textContent = msg;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      noticeTimer = null;
      $("statusMsg").textContent = hint;
    }, 6000);
  }
  function setHint(msg) {
    hint = msg;
    if (!noticeTimer) $("statusMsg").textContent = msg;
  }

  /* ---------- Durum ---------- */
  const state = {
    lat: 38.4237,
    lon: 27.1428,
    age: "65-74",
    factors: ["copd", "alone"],
    sim: "", // "", "heat" veya "cold"; kaydedilmez, uygulama hep canlı havayla açılır
    radiusKm: 15,
    gridOn: true,
    surfaceKm: 2,
    meterOn: true,
  };
  try {
    Object.assign(state, JSON.parse(localStorage.getItem("serinNoktaState") || "null"));
  } catch (_) {}
  // Bağlantıyla gelen yer: #enlem,boylam,ölçek
  const linked = location.hash.slice(1).split(",").map(Number);
  const hasLink = linked.length === 3 && linked.every(Number.isFinite);
  if (hasLink) [state.lat, state.lon] = linked;
  if (!L.latLngBounds(TURKEY).contains([state.lat, state.lon])) Object.assign(state, { lat: 38.4237, lon: 27.1428 });

  let kind = "heat"; // seçili noktadaki havaya göre: "heat" veya "cold"
  const word = (heat, cold) => (kind === "cold" ? cold : heat);

  function saveState() {
    try {
      localStorage.setItem("serinNoktaState", JSON.stringify({ ...state, sim: "" }));
    } catch (_) {}
  }

  /* ---------- API: aynı adres tekrar istenmez, eşzamanlı istekler birleşir ---------- */
  const responses = new Map();
  let pending = 0;

  function setPending(delta) {
    pending += delta;
    $("mapProgress").classList.toggle("on", pending > 0);
  }

  async function request(url, options) {
    setPending(1);
    try {
      // İnternet sitesinde sunucu yoktur; aynı yanıtı tarayıcıdaki motor.js üretir
      if (window.SerinMotor) return await window.SerinMotor.request(url, options);
      const r = await fetch(url, options);
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.error || `API hatası: ${r.status}`);
      return body;
    } finally {
      setPending(-1);
    }
  }

  function apiGet(url) {
    let p = responses.get(url);
    if (!p) {
      p = request(url);
      p.catch(() => responses.delete(url));
      responses.set(url, p);
      if (responses.size > 40) responses.delete(responses.keys().next().value);
    }
    return p;
  }

  /* ---------- Harita ---------- */
  const map = L.map("map", {
    maxBounds: L.latLngBounds(TURKEY).pad(0.01),
    maxBoundsViscosity: 1,
    zoomControl: false,
  }).setView([state.lat, state.lon], hasLink ? linked[2] : 13);
  L.control.zoom({ zoomInTitle: "Yakınlaştır", zoomOutTitle: "Uzaklaştır" }).addTo(map);

  // En uzak görünüm Türkiye'nin ekrana tam sığdığı ölçektir
  function fitMinZoom() {
    map.options.zoomSnap = 0.25;
    const z = map.getBoundsZoom(TURKEY);
    map.options.zoomSnap = 1;
    map.setMinZoom(z);
  }
  // En uzak ölçek küsuratlı olabilir (ülke tam sığsın); diğer ölçekler tam sayı ki altlık net kalsın
  map._limitZoom = (z) => {
    const min = map.getMinZoom();
    return z <= min + 0.01 ? min : Math.min(map.getMaxZoom(), Math.max(min, Math.ceil(z - 0.5)));
  };
  fitMinZoom();
  map.attributionControl.setPrefix('<a href="https://leafletjs.com">Leaflet</a>');
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> katkıcıları',
  }).addTo(map);

  // Sabit katman sırası: alanlar < rota < etiketler < serin noktalar (markerPane)
  function addPane(name, zIndex, passThrough) {
    const pane = map.createPane(name);
    pane.style.zIndex = zIndex;
    if (passThrough) pane.style.pointerEvents = "none";
  }
  addPane("surface", 300, true);
  addPane("mask", 400, true); // Türkiye dışındaki altlığı ve yüzeyi örter
  addPane("areas", 410);
  addPane("meter", 430, true);
  addPane("route", 450, true);
  addPane("labels", 560, true);

  // Tüm poligonlar tek canvas'a çizilir; yüzlerce SVG düğümü oluşmaz
  const areaRenderer = L.canvas({ pane: "areas", padding: 0.5 });

  // "knockout" işaretli poligon altındaki dolguyu silip yerine çizilir; renkler üst üste binmez
  areaRenderer._fillStroke = function (ctx, shape) {
    if (shape.options.knockout) {
      ctx.save();
      ctx.globalCompositeOperation = "destination-out";
      ctx.globalAlpha = 1;
      ctx.fill("evenodd");
      ctx.restore();
    }
    L.Canvas.prototype._fillStroke.call(this, ctx, shape);
  };
  const maskRenderer = L.canvas({ pane: "mask", padding: 0.6 });
  const meterRenderer = L.canvas({ pane: "meter", padding: 0.3 });
  const routeRenderer = L.svg({ pane: "route" });

  const labelLayer = L.layerGroup().addTo(map);
  const spotLayer = L.layerGroup().addTo(map);
  const routeLayer = L.layerGroup().addTo(map);
  const meterLayer = L.layerGroup().addTo(map);
  const selectedMarker = L.marker([state.lat, state.lon], {
    icon: L.divIcon({ className: "", html: '<div class="sel-dot"></div><div class="sel-temp" id="selTemp"></div>', iconSize: [18, 18] }),
    interactive: false,
    keyboard: false,
    zIndexOffset: 500,
  }).addTo(map);

  let outlineRings = null;

  async function loadOutline() {
    const { features } = await apiGet("/api/outline");
    outlineRings = features[0].geometry.coordinates.map((poly) => poly[0]);
    const flip = (ring) => ring.map(([x, y]) => [y, x]);
    const world = [
      [15, 0],
      [15, 75],
      [60, 75],
      [60, 0],
    ];
    L.polygon([world, ...outlineRings.map(flip)], {
      renderer: maskRenderer,
      interactive: false,
      color: "#8a9a8c",
      weight: 1,
      fillColor: "#dfe8e6",
      fillOpacity: 1,
    }).addTo(map);
    borderLayer = L.polyline(features[1].geometry.coordinates.map(flip), {
      renderer: areaRenderer,
      interactive: false,
      color: "#4d5f52",
      weight: 1.6,
      opacity: 0.75,
    });
    if (mode === "dist") borderLayer.addTo(map);
  }
  let borderLayer = null;

  function inTurkey(lat, lon) {
    if (!outlineRings) return L.latLngBounds(TURKEY).contains([lat, lon]);
    return outlineRings.some((ring) => {
      let inside = false;
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [x1, y1] = ring[i];
        const [x2, y2] = ring[j];
        if (y1 > lat !== y2 > lat && lon < ((x2 - x1) * (lat - y1)) / (y2 - y1) + x1) inside = !inside;
      }
      return inside;
    });
  }

  const canHover = matchMedia("(hover: hover)").matches;

  let mode = null; // prov | dist | nb | grid
  const areas = { prov: null, dist: null, nb: null, spots: null, grid: null }; // { key, data, layer, bounds }
  const VISIBLE = { prov: ["prov"], dist: ["dist"], nb: ["dist", "nb", "spots"], grid: ["grid", "nb", "spots"] };

  function modeForZoom() {
    const z = map.getZoom();
    if (z < 8) return "prov";
    if (z < 11) return "dist";
    return state.gridOn && z >= SURFACE_MIN_ZOOM ? "grid" : "nb";
  }

  const isGreen = (p) => p.category === "park" || p.category === "orman";
  const LINE = "#5b6b5f";
  const STYLES = {
    prov: (f) => ({ color: LINE, weight: 0.9, opacity: 0.8, fillColor: riskFill(f.properties), fillOpacity: 0.72 }),
    dist: (f) =>
      mode === "nb"
        ? { color: LINE, weight: 1.6, opacity: 0.7, fillColor: riskFill(f.properties), fillOpacity: 0.28 }
        : { color: LINE, weight: 0.7, opacity: 0.7, fillColor: riskFill(f.properties), fillOpacity: 0.62 },
    nb: (f) => {
      const p = f.properties;
      if (f.isPoint) return { color: "#4d5f52", weight: 1.5, opacity: 0.9, fillColor: riskFill(p), fillOpacity: 1, radius: mode === "grid" ? 3 : 4 };
      return mode === "grid"
        ? { color: LINE, weight: 1, opacity: 0.45, fill: false, knockout: false }
        : { color: LINE, weight: 0.7, opacity: 0.7, fill: true, fillColor: riskFill(p), fillOpacity: 0.58, knockout: true };
    },
    spots: (f) => ({
      color: "#fff",
      weight: 1.2,
      opacity: 1,
      fillColor: isGreen(f.properties) ? "#5c8a58" : word("#2f6f8f", "#a5472e"),
      fillOpacity: 1,
      radius: map.getZoom() < 14 ? 4 : 6,
    }),
  };

  const away = (lat, lon) => `Seçili noktaya ${km(map.distance([state.lat, state.lon], [lat, lon]) / 1000)}`;
  const riskLine = (p) => `Risk ${num(p.risk_score)} (${esc(p.risk_name)})`;
  const TOOLTIPS = {
    prov: (p) => `<b>${esc(p.name)}</b><br>${deg(p.temp_c)} · Hissedilen ${deg(p.hi_c)}<br>Nem %${num(p.rh, 0)} · ${riskLine(p)}`,
    dist: (p) => `<b>${esc(p.name)}</b>, ${esc(p.province)}<br>${deg(p.temp_c)} · Hissedilen ${deg(p.hi_c)}<br>${riskLine(p)}`,
    nb: (p) =>
      `<b>${esc(p.name)}</b>, ${esc(p.district)}<br>${deg(p.temp_c)} · Hissedilen ${deg(p.hi_c)}<br>${[
        p.elev_m != null && `Rakım ${num(p.elev_m, 0)} m`,
        p.coast_km != null && p.coast_km < 30 && `Kıyıya ${km(p.coast_km)}`,
      ]
        .filter(Boolean)
        .join(" · ")}<br>${riskLine(p)}<br>${away(p.lat, p.lon)}`,
    spots: (p) => `<b>${esc(p.name)}</b><br>${esc(category(p.category).label)}<br>${away(p.lat, p.lon)}`,
  };

  const ON_CLICK = {
    prov: (p) => goTo(p.lat, p.lon, 9),
    dist: (p, latlng) => goTo(latlng.lat, latlng.lng, 12),
    nb: (p, latlng) => queryCooler(latlng.lat, latlng.lng),
  };

  function buildArea(name, data) {
    if (name === "grid") return buildSurface(data);
    const onEachFeature = (f, shape) => {
      const p = f.properties;
      if (canHover) {
        shape.bindTooltip(() => TOOLTIPS[name](p), { sticky: true, direction: "top", offset: [0, -8] });
        shape.on("mouseover", () => {
          const st = STYLES[name](f);
          shape.setStyle({ weight: st.weight + 1.2, color: "#26302a", opacity: 1, fillOpacity: Math.min(0.9, (st.fillOpacity ?? 0) + 0.15) });
        });
        shape.on("mouseout", () => shape.setStyle(STYLES[name](f)));
      }
      if (name === "spots") {
        shape.bindPopup(() => spotPopup(p));
        shape.on("click", L.DomEvent.stopPropagation);
        return;
      }
      shape.on("click", (e) => {
        L.DomEvent.stopPropagation(e);
        userActed = true;
        ON_CLICK[name](p, e.latlng);
      });
    };
    const dots = (items) =>
      items.map((p) => {
        const f = { isPoint: true, properties: p };
        const dot = L.circleMarker([p.lat, p.lon], { renderer: areaRenderer, ...STYLES[name](f) });
        dot.feature = f;
        onEachFeature(f, dot);
        return dot;
      });
    // Soğukta park ve sahil sığınak değildir, gösterilmez
    if (name === "spots") return L.featureGroup(dots(data.items.filter((p) => kind === "heat" || INDOOR.has(p.category))));
    const layer = L.geoJSON(data, { renderer: areaRenderer, style: STYLES[name], onEachFeature });
    dots(data.points || []).forEach((d) => layer.addLayer(d));
    return layer;
  }

  /* Sıcaklık yüzeyi: örnekler arası eğrisel geçişle boyanır, kenarda erir */
  function buildSurface(data) {
    const { meta, t } = data;
    const n = meta.size;
    const size = 220;
    const span = surfaceSpan(data);
    const stops = SURFACE_RAMP.map(toRgb);
    const at = (x, y) => t[Math.min(n - 1, Math.max(0, y)) * n + Math.min(n - 1, Math.max(0, x))];
    const cubic = (a, b, c, d, f) => b + 0.5 * f * (c - a + f * (2 * a - 5 * b + 4 * c - d + f * (3 * (b - c) + d - a)));
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext("2d");
    const img = ctx.createImageData(size, size);
    for (let j = 0; j < size; j++) {
      const gy = ((j + 0.5) / size) * n - 0.5;
      const y0 = Math.floor(gy);
      for (let i = 0; i < size; i++) {
        const r = Math.hypot(i + 0.5 - size / 2, j + 0.5 - size / 2) / (size / 2);
        if (r >= 1) continue;
        const gx = ((i + 0.5) / size) * n - 0.5;
        const x0 = Math.floor(gx);
        const rows = [-1, 0, 1, 2].map((k) => cubic(at(x0 - 1, y0 + k), at(x0, y0 + k), at(x0 + 1, y0 + k), at(x0 + 2, y0 + k), gx - x0));
        const v = cubic(...rows, gy - y0);
        const c = rampColor(stops, 0.5 + (v - meta.center_t) / (2 * span));
        const fade = Math.min(1, (1 - r) / 0.25);
        const o = (j * size + i) * 4;
        img.data.set(c, o);
        img.data[o + 3] = 255 * 0.72 * fade * fade * (3 - 2 * fade);
      }
    }
    ctx.putImageData(img, 0, 0);
    return L.imageOverlay(canvas.toDataURL(), surfaceBounds(meta), { pane: "surface", interactive: false });
  }

  // Görünen daire içindeki en serin ve en sıcak örnek (köşeler çizilmediği için sayılmaz)
  function surfaceRange({ meta, t }) {
    const c = (meta.size - 1) / 2;
    let lo = t.length >> 1;
    let hi = lo;
    t.forEach((v, i) => {
      if (Math.hypot((i % meta.size) - c, Math.floor(i / meta.size) - c) > c * 0.85) return;
      if (v < t[lo]) lo = i;
      if (v > t[hi]) hi = i;
    });
    return { lo, hi, min: t[lo], max: t[hi] };
  }

  function surfaceBounds({ lat, lon, dlat, dlon, size }) {
    return L.latLngBounds([lat - (dlat * size) / 2, lon - (dlon * size) / 2], [lat + (dlat * size) / 2, lon + (dlon * size) / 2]);
  }

  // Renk aralığı alana uyar ama ±1 °C'nin altına inmez: küçük farklar büyük görünmesin
  function surfaceSpan(data) {
    const { min, max } = surfaceRange(data);
    const mid = data.meta.center_t;
    return Math.max(1, Math.ceil(Math.max(max - mid, mid - min) * 2) / 2);
  }

  const surfaceTip = L.tooltip({ direction: "top", offset: [0, -10] });
  if (canHover) {
    map.on("mousemove", (e) => {
      const g = mode === "grid" && areas.grid?.data;
      const { meta } = g || {};
      const inside = g && surfaceBounds(meta).contains(e.latlng) && e.latlng.distanceTo([meta.lat, meta.lon]) < (meta.size * meta.cell_m) / 2 && !document.querySelector(".leaflet-interactive:hover");
      if (!inside) return surfaceTip.remove();
      const x = Math.round((e.latlng.lng - meta.lon) / meta.dlon + (meta.size - 1) / 2);
      const y = Math.round((meta.lat - e.latlng.lat) / meta.dlat + (meta.size - 1) / 2);
      const i = Math.min(meta.size - 1, Math.max(0, y)) * meta.size + Math.min(meta.size - 1, Math.max(0, x));
      const diff = g.t[i] - meta.center_t;
      const d = num(Math.abs(diff));
      surfaceTip
        .setLatLng(e.latlng)
        .setContent(
          `<b>${deg(g.t[i])}</b> ${esc(g.label[i])}<br>${d === "0" ? "Seçili noktayla aynı" : `Seçili noktadan ${d} °C daha ${diff < 0 ? word("serin", "soğuk") : word("sıcak", "ılık")}`}<br>Hissedilen ${deg(g.hi[i])} · Nem %${g.rh[i]}<br>${away(e.latlng.lat, e.latlng.lng)}`
        )
        .addTo(map);
    });
    map.on("mouseout zoomstart", () => surfaceTip.remove());
  }

  // Alt katman, üstte tıklanabilir bir katman varken olay yakalamaz
  function restyle(name) {
    if (name === "grid") return;
    const interactive = name === mode || name === "spots";
    areas[name].layer.eachLayer((shape) => {
      shape.options.interactive = interactive || (shape.feature.isPoint && mode === "grid");
      shape.setStyle(STYLES[name](shape.feature));
    });
  }

  function setArea(name, key, data) {
    if (areas[name]) areas[name].layer.remove();
    areas[name] = { key, data, layer: buildArea(name, data) };
  }

  // Seçili noktanın havası sıcaktan soğuğa (veya tersine) geçtiğinde mekân katmanı ve sözcükler değişir
  function setKind(next) {
    if (next === kind) return;
    kind = next;
    $("map").classList.toggle("cold", kind === "cold");
    $("tabSpots").textContent = word("Serin mekânlar", "Sıcak mekânlar");
    if (!areas.spots) return;
    const { key, data, bounds } = areas.spots;
    setArea("spots", key, data);
    areas.spots.bounds = bounds;
    if (VISIBLE[mode].includes("spots")) areas.spots.layer.addTo(map);
    renderLegend();
  }

  const VIEW_URLS = {
    dist: (bbox, sim) => `/api/districts?bbox=${bbox}&sim=${sim}`,
    nb: (bbox, sim) => `/api/neighborhoods?bbox=${bbox}&limit=6000&sim=${sim}`,
    spots: (bbox) => `/api/cooling-spots?bbox=${bbox}&limit=600`,
  };

  async function ensureArea(name, sim) {
    const cur = areas[name];
    if (name === "prov") {
      if (cur?.key === sim) return;
      const data = await apiGet(`/api/provinces-geo?sim=${sim}`);
      return () => setArea(name, sim, data);
    }
    if (name === "grid") {
      const radiusM = state.surfaceKm * 1000;
      const url = `/api/grid?lat=${state.lat.toFixed(5)}&lon=${state.lon.toFixed(5)}&cell_m=${Math.round(radiusM / 12)}&radius_m=${radiusM}&sim=${sim}`;
      if (cur?.key === url) return;
      const data = await apiGet(url);
      return () => setArea("grid", url, data);
    }
    const view = map.getBounds();
    if (cur && cur.key === sim && cur.bounds.contains(view)) return;
    // Görünümden geniş alan alınır; küçük kaydırmalar yeni istek açmaz
    const b = view.pad(0.35);
    const bbox = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].map((v) => v.toFixed(3)).join(",");
    const data = await apiGet(VIEW_URLS[name](bbox, sim));
    return () => {
      setArea(name, sim, data);
      areas[name].bounds = b;
    };
  }

  // Katmanları zoom ve duruma göre eşitler; yalnızca son çağrının sonucu çizilir
  let syncSeq = 0;
  let drawnSeq = -1;
  async function syncLayers() {
    const seq = ++syncSeq;
    const next = modeForZoom();
    if (next !== mode) {
      mode = next;
      $("map").dataset.mode = mode;
      $("zoomBadge").textContent = MODE_NAMES[mode];
      renderLegend();
      labelLayer.clearLayers();
      if (borderLayer) mode === "dist" ? borderLayer.addTo(map) : borderLayer.remove();
      Object.keys(areas).forEach((n) => {
        if (areas[n] && !VISIBLE[mode].includes(n)) areas[n].layer.remove();
      });
    }

    const names = VISIBLE[mode];
    let commits;
    try {
      commits = await Promise.all(names.map((n) => ensureArea(n, state.sim)));
    } catch (err) {
      if (seq === syncSeq) setStatus("Harita verisi yüklenemedi: " + err.message);
      return;
    }
    if (seq !== syncSeq) return;

    commits.forEach((commit) => commit && commit());
    names.forEach((n) => {
      restyle(n);
      areas[n].layer.addTo(map);
      if (n !== "grid") areas[n].layer.bringToFront();
    });
    if (mode === "dist") borderLayer?.bringToFront();
    drawnSeq = seq;
    renderLabels();
    describeLayers();
  }

  function describeLayers() {
    if (mode === "grid") {
      const { min, max } = surfaceRange(areas.grid.data);
      setHint(`Çevrede ${num(min)} ile ${num(max)} °C arası (model tahmini)`);
    } else if (mode === "nb") {
      const { features, points } = areas.nb.data;
      setHint(points.length && features.length ? "Noktalar: sınırı haritalanmamış mahalle ve köyler" : points.length ? "Burada yalnızca yerleşim noktaları haritalanmış" : "");
    } else {
      setHint(mode === "dist" ? "Mahalleler için bir ilçeye tıklayın" : "İlçeler için bir ile tıklayın");
    }
    renderLegend();
  }

  function renderLegend() {
    const square = meterStep ? `<span class="leg-item"><i class="square"></i>Bir kare ${km(meterStep / 1000)}</span>` : "";
    const spot = word(
      '<span class="leg-item"><i class="dot green"></i>Park, orman</span><span class="leg-item"><i class="dot"></i>Bina, sahil</span>',
      '<span class="leg-item"><i class="dot warm"></i>Kapalı mekân</span>'
    );
    if (mode === "grid") {
      const span = areas.grid ? num(surfaceSpan(areas.grid.data)) : "";
      $("legend").innerHTML = `<span class="leg-title">Seçili noktaya göre</span>
        <span class="leg-ramp">${span} °C ${word("serin", "soğuk")}<i style="background:linear-gradient(90deg,${SURFACE_RAMP})"></i>${span} °C ${word("sıcak", "ılık")}</span>${spot}${square}`;
      return;
    }
    // Haritada hangi risk varsa onun renkleri açıklanır; ülke genelinde ikisi birden olabilir
    const data = areas[mode]?.data;
    const shown = [...(data?.features || []).map((f) => f.properties), ...(data?.points || [])];
    let kinds = ["cold", "heat"].filter((k) => shown.some((p) => p.risk_level > 0 && p.risk_kind === k));
    if (!kinds.length) kinds = [shown.length && shown.filter((p) => p.risk_kind === "cold").length * 2 >= shown.length ? "cold" : "heat"];
    const swatch = ([c, label]) => `<span class="leg-item"><i style="background:${c}"></i>${label}</span>`;
    const scales = kinds.map((k) => `<span class="leg-title">${k === "cold" ? "Soğuk" : "Sıcak"} riski</span>${RISK_LEVELS[k].map(swatch).join("")}`);
    $("legend").innerHTML = `<span class="leg-item"><i class="wide" style="background:linear-gradient(90deg,${PALE},${NORMAL})"></i>Normal</span>${scales.join("")}${mode === "nb" ? spot + square : ""}`;
  }

  /* ---------- Etiketler: birbirine veya iğnelere değen etiket çizilmez ---------- */
  const measureCtx = document.createElement("canvas").getContext("2d");
  const LABEL_FONT = '600 12px "Segoe UI", system-ui, sans-serif';

  function makePlacer() {
    const boxes = [];
    return (pt, w, h, force) => {
      const box = [pt.x - w / 2, pt.y - h / 2, pt.x + w / 2, pt.y + h / 2];
      const hit = boxes.some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1]);
      if (hit && !force) return false;
      boxes.push(box);
      return true;
    };
  }

  function addLabel(lat, lon, className, html) {
    labelLayer.addLayer(
      L.marker([lat, lon], {
        pane: "labels",
        interactive: false,
        keyboard: false,
        icon: L.divIcon({ className: "", html: `<div class="map-lbl ${className}">${html}</div>`, iconSize: [0, 0] }),
      })
    );
  }

  function reserveMarkers(place, at, size) {
    spotLayer.eachLayer((m) => {
      const { lat, lng } = m.getLatLng();
      place(at(lat, lng), size, size, true);
    });
  }

  /* Seçili noktaya göre hizalı silik kareler: uzaklık göz kararı okunur */
  let meterStep = 0; // bir karenin kenarı (m); ızgara kapalıysa 0

  function renderMeter(place, at) {
    meterLayer.clearLayers();
    meterStep = 0;
    if (!state.meterOn || (mode !== "grid" && mode !== "nb")) return;
    const { lat, lng } = selectedMarker.getLatLng();
    const perPx = (156543.03 * Math.cos((lat * Math.PI) / 180)) / 2 ** map.getZoom();
    meterStep = [25, 50, 100, 250, 500, 1000, 2000, 5000].find((m) => m / perPx >= 44) || 10000;
    const dLat = meterStep / 110950;
    const dLon = meterStep / (111320 * Math.cos((lat * Math.PI) / 180));
    const b = map.getBounds().pad(0.3);
    const range = (from, to) => {
      const out = [];
      for (let k = Math.ceil(from); k <= to; k++) out.push(k);
      return out;
    };
    const cols = range((b.getWest() - lng) / dLon, (b.getEast() - lng) / dLon);
    const rows = range((b.getSouth() - lat) / dLat, (b.getNorth() - lat) / dLat);
    const vertical = (k) => [[b.getSouth(), lng + k * dLon], [b.getNorth(), lng + k * dLon]];
    const horizontal = (k) => [[lat + k * dLat, b.getWest()], [lat + k * dLat, b.getEast()]];
    const line = (paths, opacity) =>
      L.polyline(paths, { renderer: meterRenderer, interactive: false, color: "#26302a", weight: 1, opacity }).addTo(meterLayer);
    line([...cols.filter(Boolean).map(vertical), ...rows.filter(Boolean).map(horizontal)], 0.16);
    // Seçili noktadan geçen iki eksen biraz daha belirgin
    line([...cols.filter((k) => !k).map(vertical), ...rows.filter((k) => !k).map(horizontal)], 0.38);

    const label = (y, x, k) => {
      const text = km((Math.abs(k) * meterStep) / 1000);
      if (place(at(y, x), text.length * 7 + 6, 16)) addLabel(y, x, "meter", text);
    };
    cols.filter(Boolean).forEach((k) => label(lat, lng + k * dLon, k));
    rows.filter(Boolean).forEach((k) => label(lat + k * dLat, lng, k));
  }

  function renderLabels() {
    labelLayer.clearLayers();
    const z = map.getZoom();
    const place = makePlacer();
    const at = (lat, lon) => map.project([lat, lon], z);
    $("map").dataset.mode = mode;

    if (mode === "grid" && areas.grid) {
      // Çevrenin en serin ve en sıcak yeri; fark belirginse
      const { meta, t } = areas.grid.data;
      const sel = selectedMarker.getLatLng();
      place(at(sel.lat, sel.lng), 60, 60, true);
      reserveMarkers(place, at, 30);
      const spotLabel = (i, text) => {
        const lat = meta.lat + ((meta.size - 1) / 2 - Math.floor(i / meta.size)) * meta.dlat;
        const lon = meta.lon + ((i % meta.size) - (meta.size - 1) / 2) * meta.dlon;
        if (place(at(lat, lon), 96, 24)) addLabel(lat, lon, "area", `<span>${text}</span><b>${num(t[i])}°</b>`);
      };
      const range = surfaceRange(areas.grid.data);
      if (meta.center_t - range.min >= 0.5) spotLabel(range.lo, word("En serin", "En soğuk"));
      if (range.max - meta.center_t >= 0.5) spotLabel(range.hi, word("En sıcak", "En ılık"));
    } else if (mode === "prov" || mode === "dist") {
      const sel = selectedMarker.getLatLng();
      place(at(sel.lat, sel.lng), 18, 18, true);
      if (mode === "dist") reserveMarkers(place, at, 12);
      const rank = (p) => {
        const i = CITY_PRIORITY.indexOf(p.plate);
        return i < 0 ? 99 : i;
      };
      const view = map.getBounds().pad(0.5);
      const items = (areas[mode]?.data.features || [])
        .map((f) => f.properties)
        .filter((p) => view.contains([p.lat, p.lon]))
        .sort(mode === "prov" ? (a, b) => rank(a) - rank(b) : (a, b) => b.pop - a.pop);
      measureCtx.font = LABEL_FONT;
      const tryPlace = (p, withName) => {
        // "Merkez" tek başına anlamsız; ilin adıyla göster
        const name = p.name === "Merkez" ? p.province : p.name;
        const temp = `${num(p.temp_c, 0)}°`;
        const w = measureCtx.measureText(withName ? `${name} ${temp}` : temp).width + 20;
        if (!place(at(p.lat, p.lon), w, 24)) return false;
        addLabel(p.lat, p.lon, "area", `${withName ? `<span>${esc(name)}</span>` : ""}<b>${temp}</b>`);
        return true;
      };
      const named = mode === "dist" || z >= 7;
      items.forEach((p) => ((named || (z >= 5 && rank(p) < 10)) && tryPlace(p, true)) || (mode === "prov" && tryPlace(p, false)));
    } else {
      const sel = selectedMarker.getLatLng();
      place(at(sel.lat, sel.lng), 30, 30, true);
      reserveMarkers(place, at, 30);
    }
    renderMeter(place, at);
  }

  /* ---------- Seçilen nokta: risk + en yakın uygun yerler ---------- */
  let userActed = false;
  let querySeq = 0;

  // Leaflet, zoom animasyonu sürerken gelen konum değişikliğini yok sayar; bitince uygula
  let queuedMove = null;
  function moveMap(move) {
    if (!map._animatingZoom) return move();
    if (!queuedMove) {
      map.once("zoomend", () =>
        setTimeout(() => {
          const run = queuedMove;
          queuedMove = null;
          run();
        })
      );
    }
    queuedMove = move; // birden çok istek birikirse sonuncusu geçerli
  }

  function goTo(lat, lon, zoom) {
    moveMap(() => map.setView([lat, lon], zoom));
    queryCooler(lat, lon);
  }

  async function queryCooler(lat, lon) {
    if (!inTurkey(lat, lon)) {
      setStatus("Harita Türkiye ile sınırlı; kara üzerinde bir nokta seçin.");
      return;
    }
    const seq = ++querySeq;
    state.lat = lat;
    state.lon = lon;
    saveState();
    selectedMarker.setLatLng([lat, lon]);
    closeRoute();
    clearOutlook("Tahmin alınıyor…");
    $("spCoord").textContent = `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
    const synced = mode === "grid" ? syncLayers() : null;

    const params = new URLSearchParams({
      lat: lat.toFixed(5),
      lon: lon.toFixed(5),
      radius_km: state.radiusKm,
      age: state.age,
      factors: state.factors.join(","),
      sim: state.sim,
      limit: 10,
    });
    let res;
    try {
      res = await apiGet(`/api/cooler?${params}`);
    } catch (err) {
      if (seq === querySeq) showNoRisk(err.message);
      return;
    }
    if (seq !== querySeq) return; // daha yeni bir nokta seçildi

    setKind(res.risk.kind);
    renderRisk(res, lat, lon);
    renderDanger(res);
    renderSpots(res.cooling_spots);
    renderNeighborhoods(res.better_neighborhoods);
    loadOutlook(seq, params, res.risk.level);
    if (syncSeq === drawnSeq) renderLabels(); // iğneler değişti, etiket yerleri yeniden hesaplanır
    await synced;
  }

  // Hesap yapılamadıysa kartta önceki yerin ya da "Normal"in kalması yanıltır
  function showNoRisk(reason) {
    setStatus("Risk hesaplanamadı: " + reason);
    $("riskCard").className = "risk-card unknown";
    $("rcLevel").textContent = "Risk bilinmiyor";
    $("rcTitle").textContent = "Hesaplanamadı";
    $("rcArea").textContent = `Neden: ${reason}.`;
    ["rcScore", "mTemp", "mHI", "mRH", "mPM25"].forEach((id) => ($(id).textContent = "—"));
    ["rcRecs", "spotsList", "nbsList"].forEach((id) => $(id).replaceChildren());
    $("rcMeta").textContent = "Yeniden denemek için haritada bir noktaya tıklayın.";
    $("selTemp").textContent = "";
    $("recsMore").hidden = true;
    $("dangerAlert").hidden = true;
    clearOutlook("");
    spotLayer.clearLayers();
  }

  function renderRisk({ risk, location: loc, recommendations }, lat, lon) {
    $("riskCard").className = `risk-card level-${risk.level} ${risk.kind}`;
    $("rcLevel").textContent = risk.level_info.name;
    $("rcTitle").textContent = loc.name;
    $("rcArea").textContent = `${loc.district}, ${loc.province}`;
    $("selTemp").textContent = `${num(loc.temp_c)}°`;
    selectPlace(loc.province, loc.district);
    $("rcScore").textContent = num(risk.score, 0);
    $("mTemp").textContent = deg(loc.temp_c);
    $("mHI").textContent = deg(loc.hi_c);
    // Sıcakta nem, soğukta rüzgâr hissedileni belirler
    $("mRHLabel").textContent = word("Nem", "Rüzgâr");
    $("mRH").textContent = word(`%${num(loc.rh, 0)}`, loc.wind_kmh != null ? `${num(loc.wind_kmh, 0)} km/sa` : "—");
    $("mPM25").textContent = loc.pm25 != null ? `${num(loc.pm25)} µg` : "—";
    $("rcMeta").textContent = [`${lat.toFixed(4)}, ${lon.toFixed(4)}`, loc.elev_m != null && `Rakım ${num(loc.elev_m, 0)} m`, loc.source, when(loc.fetched_at)]
      .filter(Boolean)
      .join(" · ");
    $("rcRecs").innerHTML = recommendations.map((r) => `<li>${esc(r)}</li>`).join("");
    updateRecsToggle();
  }

  // Hava verisinin saati; bugünden eskiyse tarihi de yazılır
  function when(iso) {
    const t = new Date(iso);
    if (!iso || Number.isNaN(+t)) return "";
    const time = { hour: "2-digit", minute: "2-digit" };
    const sameDay = t.toDateString() === new Date().toDateString();
    return t.toLocaleString("tr-TR", sameDay ? time : { day: "numeric", month: "long", ...time });
  }

  /* ---------- Tehlike uyarısı ---------- */
  let dismissed = ""; // kapatılan uyarı, aynı yer ve düzey için yeniden açılmaz
  let refuge = null;

  function renderDanger({ risk, location: loc, refuge: target }) {
    const key = `${risk.kind}|${risk.level}|${loc.name}|${loc.district}`;
    refuge = target;
    const box = $("dangerAlert");
    if (risk.level < 2 || key === dismissed) {
      box.hidden = true;
      return;
    }
    const urgent = risk.level === 3;
    const cold = risk.kind === "cold";
    box.classList.toggle("urgent", urgent);
    box.classList.toggle("cold", cold);
    const what = cold ? risk.level_info.name : urgent ? "Tehlikeli sıcak" : "Yüksek sıcak riski";
    $("alTitle").textContent = `${state.sim ? "Simülasyon · " : ""}${what}: ${loc.name}, ${loc.district}. Hissedilen ${deg(loc.hi_c)}`;
    if (cold) {
      $("alSos").textContent = urgent
        ? "Durdurulamayan titreme, uyuşukluk, konuşma bozukluğu veya bilinç bulanıklığı donma belirtisi olabilir: 112'yi arayın."
        : "Dışarıda az kalın, kat kat giyinin; göğüs ağrısı, nefes darlığı veya uyuşukluk olursa 112'yi arayın.";
    } else {
      $("alSos").textContent = urgent
        ? "Bilinç bulanıklığı, bayılma, nefes darlığı veya terlemenin durması acil durumdur: 112'yi arayın."
        : "Güneşe çıkmayın, su için; baş dönmesi veya nefes darlığı olursa 112'yi arayın.";
    }
    $("alRoute").hidden = !target;
    if (target) {
      const how = target.travel === "walk" ? `yürüyerek yaklaşık ${target.minutes} dk` : `araçla yaklaşık ${target.minutes} dk. Bu ${word("sıcakta", "soğukta")} yürümeyin`;
      const call = target.phone ? `gitmeden arayın: ${phoneLink(target)}.` : "gitmeden arayın.";
      const when = target.changes_at ? ` ${target.open_now ? "Kapanış" : "Açılış"} ${clock(target.changes_at)}.` : "";
      const open =
        (target.open_now
          ? `Şu an açık.${when}`
          : target.open_now === false
            ? `Şu an kapalı.${when}`
            : !INDOOR.has(target.category)
              ? ""
              : target.usable
                ? `Çalışma saati kayıtlı değil, ${call}`
                : `Şu an kapalı olabilir, ${call}`) + (needsBooking(target) ? ` Rezervasyon gerekiyor, ${call}` : "");
      // Soğukta asıl öneri evde kalmaktır; mekân, evi ısınmayan veya dışarıda kalan içindir
      $("alHow").innerHTML = `${cold ? "Eviniz sıcaksa çıkmayın. Isınacak en yakın kapalı yer" : "En yakın uygun serin yer"} <b>${esc(target.name)}</b> (${esc(category(target.category).label.toLocaleLowerCase("tr"))}): ${km(target.distance_km)} ${compass(DIR_AT, target.bearing)}, ${how}. ${open}`;
    } else {
      $("alHow").textContent = cold
        ? "Yakında kayıtlı kapalı mekân yok. Evde tek bir odayı ısıtıp orada kalın, kapı ve pencere aralıklarını kapatın; sobalı odayı ara ara havalandırın."
        : "Yakında kayıtlı serin mekân yok. Binanın en serin, gölgeli odasında kalın; bileklerinizi ve ensenizi ıslatın.";
    }
    box.hidden = false;
    box.dataset.key = key;
  }
  $("alClose").onclick = () => {
    dismissed = $("dangerAlert").dataset.key;
    $("dangerAlert").hidden = true;
  };
  $("alRoute").onclick = () => {
    const target = [...spotMarkers.keys()].find((s) => s.id === refuge.id);
    selectTab("spots");
    focusRoute(target, document.querySelector(`#spotsList .spot-item[data-i="${[...spotMarkers.keys()].indexOf(target)}"]`), refuge.travel);
  };

  /* ---------- Erken uyarı: önümüzdeki günler ---------- */
  let earlyDismissed = "";
  const isoDay = (shift) => new Date(Date.now() + (3 + 24 * shift) * 3600 * 1000).toISOString().slice(0, 10); // Türkiye saati
  function dayName(date, style = "long") {
    if (date === isoDay(0)) return "Bugün";
    if (date === isoDay(1)) return "Yarın";
    return new Date(`${date}T00:00:00Z`).toLocaleDateString("tr-TR", { weekday: style, timeZone: "UTC" });
  }
  const riskName = (d) => (d.kind === "cold" ? d.level_info.name : ["Normal", "Sıcakta dikkat", "Yüksek sıcak riski", "Tehlikeli sıcak"][d.level]);
  const spans = (d) =>
    d.all_day ? "Gün boyu riskli" : `Riskli saatler ${d.spans.map(([a, b]) => `${clock(a)}–\u2060${clock(b)}`).join(" ve ")}`;
  const riskHours = (d) => `${spans(d)}; en ağırı ${clock(d.peak)} civarı.`;

  function clearOutlook(text) {
    $("earlyAlert").hidden = $("alNext").hidden = true;
    $("olDays").replaceChildren();
    $("olDetail").textContent = text;
    $("outlook").hidden = !text;
  }

  async function loadOutlook(seq, params, levelNow) {
    const query = new URLSearchParams(["lat", "lon", "age", "factors", "sim"].map((k) => [k, params.get(k)]));
    let res;
    try {
      res = await apiGet(`/api/forecast?${query}`);
    } catch (_) {
      if (seq === querySeq) clearOutlook("Önümüzdeki günlerin tahmini alınamadı.");
      return;
    }
    if (seq !== querySeq || !res.days.length) return;
    const worst = res.days.reduce((a, b) => (b.level > a.level ? b : a));
    $("olDays").replaceChildren(
      ...res.days.map((d) => {
        const el = document.createElement("button");
        el.type = "button";
        el.className = `ol-day level-${d.level} ${d.kind}`;
        el.setAttribute("aria-label", `${dayName(d.date)}: ${riskName(d)}, hissedilen en yüksek ${deg(Math.round(d.hi_max))}, en düşük ${deg(Math.round(d.hi_min))}`);
        el.innerHTML = `<span>${esc(dayName(d.date, "short"))}</span><i></i><b>${num(d.hi_max, 0)}°</b><small>${num(d.hi_min, 0)}°</small>`;
        el.onclick = () => showDay(d, el);
        return el;
      })
    );
    showDay(worst, $("olDays").children[res.days.indexOf(worst)]);
    renderEarly(res, levelNow);
  }

  function showDay(d, el) {
    for (const x of $("olDays").children) x.setAttribute("aria-pressed", String(x === el));
    const [low, high] = [Math.round(d.hi_min), Math.round(d.hi_max)];
    const range = low === high ? `Hissedilen ${deg(high)}.` : `Hissedilen ${num(low)} ile ${deg(high)} arasında.`;
    $("olDetail").innerHTML = d.level
      ? `<b>${esc(dayName(d.date))}: ${esc(riskName(d).toLocaleLowerCase("tr"))}.</b> ${riskHours(d)} ${range}`
      : `<b>${esc(dayName(d.date))}: sıcak veya soğuk riski beklenmiyor.</b> ${range}`;
  }

  // Şu an tehlike yoksa yaklaşan tehlike ayrı bantta, varsa yalnızca ağırlaşacağı asıl uyarıda yazılır
  function renderEarly({ name, district, days }, levelNow) {
    const heavier = levelNow >= 2 && days.find((d) => d.level > levelNow);
    $("alNext").hidden = !heavier;
    if (heavier) $("alNext").textContent = `Ağırlaşıyor: ${dayName(heavier.date).toLocaleLowerCase("tr")} ${clock(heavier.peak)} civarında ${riskName(heavier).toLocaleLowerCase("tr")}, hissedilen ${deg(heavier.hi_c)} bekleniyor.`;
    const risky = days.filter((d) => d.level >= 2);
    const first = risky[0];
    const key = first && `${first.date}|${first.kind}|${first.level}|${name}|${district}`;
    const box = $("earlyAlert");
    box.hidden = !first || levelNow >= 2 || key === earlyDismissed;
    if (box.hidden) return;
    const cold = first.kind === "cold";
    box.classList.toggle("cold", cold);
    box.dataset.key = key;
    $("eaTitle").textContent = `${state.sim ? "Simülasyon · " : ""}Erken uyarı: ${dayName(first.date)} ${riskName(first).toLocaleLowerCase("tr")}. ${name}, ${district}`;
    const others = risky.slice(1).map((d) => dayName(d.date).toLocaleLowerCase("tr"));
    const also = others.length ? ` Riskli diğer günler: ${others.join(", ")}.` : "";
    $("eaWhen").textContent = `${riskHours(first)} Hissedilen sıcaklık ${deg(first.hi_c)} olabilir.${also} Bu bir tahmindir, değişebilir.`;
    $("eaPrep").textContent = cold
      ? "İlaç, yiyecek ve yakacağınızı önceden hazırlayın; bu saatlerde dışarı çıkmayı planlamayın."
      : "İlaç ve içme suyunuzu önceden hazırlayın; dışarıdaki işlerinizi daha serin saatlere alın.";
  }
  $("eaClose").onclick = () => {
    earlyDismissed = $("earlyAlert").dataset.key;
    $("earlyAlert").hidden = true;
  };

  function updateRecsToggle() {
    const total = $("rcRecs").children.length;
    const open = $("rcRecs").classList.contains("open");
    $("recsMore").hidden = total <= 3;
    $("recsMore").textContent = open ? "Daha az göster" : `${total - 3} öneri daha göster`;
    $("recsMore").setAttribute("aria-expanded", String(open));
  }
  $("recsMore").onclick = () => {
    $("rcRecs").classList.toggle("open");
    updateRecsToggle();
  };

  function renderList(box, items, emptyText, toHtml) {
    box.innerHTML = items.length
      ? items.map((it, i) => `<button type="button" class="spot-item" data-i="${i}">${toHtml(it)}</button>`).join("")
      : `<p class="hint">${emptyText}</p>`;
    box.onclick = (e) => {
      const el = e.target.closest(".spot-item");
      if (el) focusRoute(items[el.dataset.i], el);
    };
  }

  const spotMarkers = new Map();

  function spotPopup(s) {
    const where = [s.district, s.city].filter(Boolean).join(", ");
    return [
      `<b>${esc(s.name)}</b>`,
      esc(category(s.category).label) + (s.ac_available ? " · Klimalı" : ""),
      where && esc(where),
      s.distance_km != null && `${km(s.distance_km)} uzakta`,
      kind === "heat" && `Yaklaşık ${cooler(s.cool_bonus_c)}`,
      hoursLine(s) + (s.hours_src ? ` (${esc(s.hours_src)})` : ""),
      phoneLink(s) && `Telefon: ${phoneLink(s)}`,
      s.note && esc(s.note),
    ]
      .filter(Boolean)
      .join("<br>");
  }

  function renderSpots(spots) {
    spotLayer.clearLayers();
    spotMarkers.clear();
    spots.forEach((s) => {
      const cat = category(s.category);
      const marker = L.marker([s.lat, s.lon], {
        icon: L.divIcon({ className: "", html: `<div class="spot-pin">${cat.icon}</div>`, iconSize: [28, 28] }),
        alt: s.name,
        title: s.name,
      }).bindPopup(() => spotPopup(s));
      spotMarkers.set(s, marker);
      spotLayer.addLayer(marker);
    });

    renderList($("spotsList"), spots, `Yakında kayıtlı ${word("serin", "kapalı")} mekân yok. Yarıçapı büyütün veya "+ Ekle" sekmesinden ekleyin.`, (s) => {
      const cat = category(s.category);
      return `<span class="si-icon">${cat.icon}</span>
        <span class="si-name">${esc(s.name)}</span>
        <span class="si-diff">${s.temp_diff != null ? `${num(s.temp_diff)} °C` : ""}</span>
        <span class="si-meta">${km(s.distance_km)} · ${esc(cat.label)}<br>${hoursLine(s)}${s.note && (kind === "heat" || needsBooking(s)) ? `<br>${esc(s.note)}` : ""}</span>`;
    });
  }

  function renderNeighborhoods(nbs) {
    renderList(
      $("nbsList"),
      nbs,
      `Bu yarıçapta belirgin biçimde daha ${word("serin", "ılık")} mahalle yok. Yarıçapı büyütmeyi deneyin.`,
      (n) => `<span class="si-icon">${AREA_ICON}</span>
        <span class="si-name">${esc(n.name)}, ${esc(n.district)}</span>
        <span class="si-diff">${n.temp_diff > 0 ? "+" : ""}${num(n.temp_diff)} °C</span>
        <span class="si-meta">${km(n.distance_km)} · Rakım ${num(n.elev_m, 0)} m<br>${esc(n.reason)}</span>`
    );
  }

  /* ---------- Yol tarifi ---------- */
  const ROUTERS = { walk: "routed-foot", car: "routed-car" };
  const TURNS = {
    left: "Sola dönün",
    right: "Sağa dönün",
    "slight left": "Hafif sola yönelin",
    "slight right": "Hafif sağa yönelin",
    "sharp left": "Keskin sola dönün",
    "sharp right": "Keskin sağa dönün",
    uturn: "Geri dönün",
    straight: "Düz devam edin",
  };
  const meters = (m) => (m < 1000 ? `${Math.max(10, Math.round(m / 10) * 10)} m` : `${num(m / 1000)} km`);
  const isFrail = () => ["0-4", "65-74", "75+"].includes(state.age) || ["copd", "heart", "mob", "preg"].some((f) => state.factors.includes(f));

  let routeSeq = 0;
  let routeTarget = null;

  function closeRoute() {
    routeSeq++;
    routeTarget = null;
    routeLayer.clearLayers();
    $("routePanel").hidden = true;
    document.querySelectorAll(".spot-item.on").forEach((x) => x.classList.remove("on"));
    spotMarkers.forEach((m) => m.getElement()?.firstElementChild.classList.remove("on"));
  }
  $("rtClose").onclick = closeRoute;
  $("rtWalk").onclick = () => showRoute(routeTarget, "walk");
  $("rtCar").onclick = () => showRoute(routeTarget, "car");

  function focusRoute(target, el, travel) {
    userActed = true;
    closeRoute();
    el?.classList.add("on");
    spotMarkers.get(target)?.getElement()?.firstElementChild.classList.add("on");
    showRoute(target, travel || (target.distance_km > (state.factors.includes("mob") ? 0.4 : word(1.2, 0.8)) ? "car" : "walk"));
    const phone = matchMedia("(max-width: 760px)").matches;
    (phone ? $("map") : $("routePanel")).scrollIntoView({ behavior: "smooth", block: phone ? "start" : "nearest" });
  }

  function drawRoute(target, path) {
    routeLayer.clearLayers();
    const style = { renderer: routeRenderer, interactive: false, lineCap: "round", lineJoin: "round" };
    if (path) {
      L.polyline(path, { ...style, color: "#fff", weight: 8, opacity: 0.9 }).addTo(routeLayer);
      L.polyline(path, { ...style, color: "#1f5a78", weight: 4.5 }).addTo(routeLayer);
    } else {
      L.polyline([[state.lat, state.lon], [target.lat, target.lon]], { ...style, color: "#26302a", weight: 3, dashArray: "2 8" }).addTo(routeLayer);
    }
    if (!spotMarkers.has(target)) {
      L.circleMarker([target.lat, target.lon], { ...style, radius: 7, color: "#fff", weight: 3, fillColor: "#26302a", fillOpacity: 1 }).addTo(routeLayer);
    }
  }

  // OSRM adımlarını Türkçe cümlelere çevirir; düz giden ardışık parçalar birleşir
  function describeSteps(steps, name) {
    const out = [];
    for (const { maneuver: m, name: road, distance } of steps) {
      if (m.type === "arrive") {
        const side = { left: " Solunuzda kalacak.", right: " Sağınızda kalacak." }[m.modifier] || "";
        out.push({ text: `${name} varış noktanız.${side}`, m: 0 });
        continue;
      }
      const last = out[out.length - 1];
      const straight = m.modifier === "straight" || !m.modifier;
      const round = m.type === "roundabout" || m.type === "rotary";
      if (last && ((straight && !round) || m.type.startsWith("exit"))) {
        last.m += distance;
        last.road ||= road;
        continue;
      }
      const turn =
        m.type === "depart"
          ? `${compass(DIR_TO, m.bearing_after)} doğru yola çıkın`
          : round
            ? `Dönel kavşakta ${m.exit || 1}. çıkıştan çıkın`
            : TURNS[m.modifier];
      out.push({ turn, road, m: distance });
    }
    return out.map((x) => x.text || `${x.turn}${x.road ? `, ${x.road} üzerinden` : " ve"} ${meters(x.m)} ilerleyin.`);
  }

  async function showRoute(target, travel) {
    const seq = ++routeSeq;
    routeTarget = target;
    const from = [state.lat, state.lon];
    const to = [target.lat, target.lon];
    $("routePanel").hidden = false;
    $("rtTitle").textContent = target.name;
    const info = target.category ? [hoursLine(target), phoneLink(target) && `Telefon: ${phoneLink(target)}`, needsBooking(target) && esc(target.note)] : [];
    $("rtInfo").innerHTML = info.filter(Boolean).join("<br>");
    $("rtSummary").textContent = `Kuş uçuşu ${km(target.distance_km)}. Yol tarifi alınıyor…`;
    $("rtSteps").replaceChildren();
    $("rtWarn").hidden = true;
    $("rtWalk").setAttribute("aria-pressed", String(travel === "walk"));
    $("rtCar").setAttribute("aria-pressed", String(travel === "car"));
    $("rtMaps").href = `https://www.google.com/maps/dir/?api=1&origin=${from}&destination=${to}&travelmode=${travel === "walk" ? "walking" : "driving"}`;
    drawRoute(target);
    moveMap(() => map.fitBounds([from, to], { padding: [50, 50], maxZoom: 16 }));

    const point = ([lat, lon]) => `${lon.toFixed(5)},${lat.toFixed(5)}`;
    const url = `https://routing.openstreetmap.de/${ROUTERS[travel]}/route/v1/driving/${point(from)};${point(to)}?overview=full&geometries=geojson&steps=true`;
    let route;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
      route = (await res.json()).routes?.[0];
      if (!route) throw new Error("rota yok");
    } catch (_) {
      if (seq === routeSeq) $("rtSummary").textContent = `Adım adım tarif alınamadı. Hedef ${km(target.distance_km)} uzakta; haritadaki kesikli çizgi yönü gösterir.`;
      return;
    }
    if (seq !== routeSeq) return;

    const path = route.geometry.coordinates.map(([x, y]) => [y, x]);
    const minutes = Math.max(1, Math.round(travel === "walk" ? route.distance / 1000 / (isFrail() ? 3.2 : 4.6) * 60 : route.duration / 60));
    $("rtSummary").textContent = `${meters(route.distance)}, ${travel === "walk" ? "yürüyerek" : "araçla"} yaklaşık ${minutes} dk`;
    $("rtSteps").replaceChildren(
      ...describeSteps(route.legs[0].steps, target.name).map((text) => Object.assign(document.createElement("li"), { textContent: text }))
    );
    const tooFar = travel === "walk" && minutes > word(25, 15) && !$("riskCard").matches(".level-0, .level-1");
    $("rtWarn").textContent = `Bu ${word("sıcakta", "soğukta")} bu kadar yürümek tehlikeli olabilir. Araçla gitmeyi seçin veya bir yakınınızdan yardım isteyin.`;
    $("rtWarn").hidden = !tooFar;
    drawRoute(target, path);
    moveMap(() => map.fitBounds(L.latLngBounds([from, to, ...path]), { padding: [50, 50], maxZoom: 16 }));
  }

  /* ---------- Sağlık profili ve istatistikler ---------- */
  const refreshQuery = () => queryCooler(state.lat, state.lon);

  async function loadMeta() {
    const meta = await apiGet("/api/meta");
    const box = $("factorChecks");
    box.replaceChildren(
      ...Object.entries(meta.factors).map(([k, info]) => {
        const lbl = document.createElement("label");
        lbl.className = "chk";
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.checked = state.factors.includes(k);
        cb.onchange = () => {
          state.factors = state.factors.filter((x) => x !== k);
          if (cb.checked) state.factors.push(k);
          refreshQuery();
        };
        const text = document.createElement("span");
        text.textContent = info.label;
        lbl.append(cb, text);
        return lbl;
      })
    );
    updateStats(meta.stats);
  }

  function updateStats(st) {
    $("stProv").textContent = num(st.provinces, 0);
    $("stDist").textContent = num(st.districts, 0);
    $("stNb").textContent = num(st.neighborhoods, 0);
    $("stSpot").textContent = num(st.cooling_spots, 0);
  }

  /* ---------- İl / ilçe seçici ---------- */
  let places = [];
  const option = (value, text) => new Option(text, value);

  async function loadPlaces() {
    places = (await apiGet("/api/places")).provinces;
    $("provSelect").append(...places.map((p) => option(p.name, p.name)));
    if (pendingPlace) selectPlace(...pendingPlace);
  }

  let pendingPlace = null;
  function selectPlace(province, district) {
    pendingPlace = [province, district];
    const p = places.find((x) => x.name === province);
    if (!p) return;
    if ($("provSelect").value !== province || $("distSelect").options.length < 2) {
      $("provSelect").value = province;
      $("distSelect").replaceChildren(option("", "İlçe seçin"), ...p.districts.map((d) => option(d.name, d.name)));
      $("distSelect").disabled = false;
    }
    $("distSelect").value = district || "";
  }

  $("provSelect").onchange = (e) => {
    const p = places.find((x) => x.name === e.target.value);
    if (!p) return;
    userActed = true;
    $("distSelect").replaceChildren();
    goTo(p.lat, p.lon, 9);
  };
  $("distSelect").onchange = (e) => {
    const p = places.find((x) => x.name === $("provSelect").value);
    const d = p?.districts.find((x) => x.name === e.target.value);
    if (!d) return;
    userActed = true;
    goTo(d.lat, d.lon, 13);
  };

  /* ---------- Olaylar ---------- */
  map.on("click", (e) => {
    userActed = true;
    queryCooler(e.latlng.lat, e.latlng.lng);
  });
  let moveTimer = null;
  map.on("moveend", () => {
    clearTimeout(moveTimer);
    moveTimer = setTimeout(syncLayers, 120);
    surfaceTip.remove();
  });
  new ResizeObserver(() => {
    map.invalidateSize({ pan: false });
    fitMinZoom();
  }).observe($("map"));

  function bindControl(id, key, read, after) {
    const el = $(id);
    if (el.type === "checkbox") el.checked = state[key];
    else el.value = String(state[key]);
    el.onchange = () => {
      state[key] = read(el);
      saveState();
      after();
    };
  }
  bindControl("ageSelect", "age", (el) => el.value, refreshQuery);
  bindControl("radiusSelect", "radiusKm", (el) => parseFloat(el.value), refreshQuery);
  bindControl("gridToggle", "gridOn", (el) => el.checked, syncLayers);
  bindControl("meterToggle", "meterOn", (el) => el.checked, syncLayers);
  bindControl("gridSizeSelect", "surfaceKm", (el) => parseFloat(el.value), syncLayers);
  bindControl("simSelect", "sim", (el) => el.value, () => {
    syncLayers();
    refreshQuery();
  });

  $("btnTurkey").onclick = () => {
    userActed = true;
    moveMap(() => map.setView(L.latLngBounds(TURKEY).getCenter(), map.getMinZoom()));
  };

  function locate(onFail, options) {
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        if (options?.auto && userActed) return; // kullanıcı bu arada başka yere baktı
        if (inTurkey(coords.latitude, coords.longitude)) goTo(coords.latitude, coords.longitude, 14);
        else if (!options?.auto) setStatus("Konumunuz Türkiye dışında görünüyor.");
      },
      onFail,
      { timeout: options?.auto ? 4500 : 15000 }
    );
  }

  $("btnLocate").onclick = () => {
    if (!navigator.geolocation) return setStatus("Tarayıcınız konum özelliğini desteklemiyor.");
    setStatus("Konum alınıyor…");
    locate(() => setStatus("Konum alınamadı. Tarayıcı izinlerini denetleyin veya haritadan seçin."));
  };

  async function reloadWeather() {
    responses.clear();
    Object.values(areas).forEach((a) => a && (a.key = null));
    await Promise.all([syncLayers(), refreshQuery()]);
  }

  // İller hemen, 973 ilçe kota sınırı nedeniyle birkaç dakikada arka planda güncellenir
  async function followRefresh() {
    const btn = $("btnRefresh");
    btn.disabled = true;
    try {
      for (;;) {
        const st = await request("/api/weather-status");
        if (!st.running) {
          if (st.error) setStatus("İlçe havası tamamlanamadı; eksikler komşu illerden tahmin ediliyor.");
          else if (st.total) {
            await reloadWeather();
            setStatus("Tüm ilçelerin havası güncellendi.");
          }
          break;
        }
        btn.textContent = `İlçeler ${st.done}/${st.total || "…"}`;
        await new Promise((r) => setTimeout(r, 8000));
      }
    } catch (err) {
      setStatus("Güncelleme izlenemedi: " + err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = "Canlı Veri Güncelle";
    }
  }

  // Eski havayla uyarı vermek yanıltır: 3 saatten eski veri kendiliğinden yenilenir
  const STALE_MS = 3 * 3600 * 1000;
  async function refreshIfStale() {
    if ($("btnRefresh").disabled) return;
    const { last_weather_update: last } = await request("/api/stats");
    if (!last || Date.now() - Date.parse(last) > STALE_MS) refreshWeather();
  }

  async function refreshWeather() {
    const btn = $("btnRefresh");
    btn.disabled = true;
    btn.textContent = "Güncelleniyor…";
    try {
      const { message } = await request("/api/refresh-weather", { method: "POST" });
      await reloadWeather();
      setStatus(message || "İller güncellendi, ilçeler sırayla güncelleniyor.");
      followRefresh();
    } catch (err) {
      setStatus("Güncellenemedi: " + err.message);
      btn.disabled = false;
      btn.textContent = "Canlı Veri Güncelle";
    }
  }
  $("btnRefresh").onclick = refreshWeather;

  function selectTab(name) {
    document.querySelectorAll(".tab").forEach((t) => {
      const on = t.dataset.tab === name;
      t.classList.toggle("active", on);
      t.setAttribute("aria-selected", String(on));
    });
    document.querySelectorAll(".tab-pane").forEach((p) => p.classList.toggle("active", p.id === "tab-" + name));
  }
  document.querySelectorAll(".tab").forEach((t) => (t.onclick = () => selectTab(t.dataset.tab)));

  $("spDays").onchange = () => {
    const timed = $("spDays").value.includes("-");
    $("spTimes").hidden = !timed;
    $("spFrom").required = $("spTo").required = timed;
  };
  $("addSpotForm").onsubmit = async (e) => {
    e.preventDefault();
    const form = e.target;
    const payload = {
      name: $("spName").value.trim(),
      category: $("spCat").value,
      lat: state.lat,
      lon: state.lon,
      cool_bonus_c: parseFloat($("spBonus").value || "2.5"),
      ac_available: $("spAC").checked,
      open_hours: $("spDays").value.includes("-") ? `${$("spDays").value} ${$("spFrom").value}-${$("spTo").value}` : $("spDays").value,
      note: $("spNote").value.trim(),
    };
    try {
      await request("/api/cooling-spots", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      form.reset();
      $("spDays").onchange();
      responses.clear();
      [areas.grid, areas.spots].forEach((a) => a && (a.key = null)); // yeni mekân yüzeyi de serinletir
      updateStats(await apiGet("/api/stats"));
      await refreshQuery();
      selectTab("spots");
      setStatus("Yeni mekân kaydedildi.");
    } catch (err) {
      setStatus("Nokta kaydedilemedi: " + err.message);
    }
  };

  $("btnLit").onclick = async () => {
    try {
      const res = await apiGet("/api/literature");
      $("litList").innerHTML = res.items
        .map(
          (it) => `
        <div class="lit-item">
          <a href="${esc(it.url)}" target="_blank" rel="noopener">${esc(it.title)}</a>
          <div class="lit-meta">${esc(it.authors)} · <i>${esc(it.journal)}</i> (${esc(it.year)}) · ${esc(it.scope)}</div>
          <div class="lit-sum">${esc(it.summary)}</div>
        </div>`
        )
        .join("");
      $("litModal").showModal();
    } catch (err) {
      setStatus("Yayınlar yüklenemedi: " + err.message);
    }
  };
  $("closeLit").onclick = () => $("litModal").close();
  $("litModal").onclick = (e) => {
    if (e.target === $("litModal")) $("litModal").close();
  };

  /* ---------- Başlat ---------- */
  loadMeta().catch((err) => setStatus("Sunucuya ulaşılamadı: " + err.message));
  loadPlaces().catch(() => {});
  // Dış hat önce gelir ki Türkiye dışı hiç görünmesin
  loadOutline()
    .catch(() => setStatus("Türkiye sınırı yüklenemedi."))
    .then(() => {
      syncLayers();
      refreshQuery();
      refreshIfStale().catch(() => {});
    });
  setInterval(() => refreshIfStale().catch(() => {}), 10 * 60 * 1000);
  if (navigator.geolocation && !hasLink) locate(() => {}, { auto: true });
})();
