/* Serin Nokta TR - Tanıtım sayfası: yer seçimi ve canlı il haritası */
(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const deg = (v) => `${Math.round(v)}°`.replace("-", "\u2212").replace("\u22120°", "0°");
  // Yer bilgisi # işaretinden sonra gider; bu bölüm hiçbir sunucuya gönderilmez
  const openMap = (lat, lon, zoom) => (location.href = `harita.html#${lat.toFixed(5)},${lon.toFixed(5)},${zoom}`);

  /* ---------- Yer seçimi ---------- */
  let places = [];
  SerinMotor.request("/api/places").then(
    (res) => {
      places = res.provinces;
      $("prov").append(...places.map((p) => new Option(p.name, p.name)));
    },
    () => ($("finderNote").textContent = "İl listesi yüklenemedi. Haritadan seçebilirsiniz.")
  );
  const province = () => places.find((p) => p.name === $("prov").value);

  $("prov").onchange = () => {
    const p = province();
    $("dist").replaceChildren(new Option(p ? "Tüm il" : "Önce il seçin", ""), ...(p ? p.districts : []).map((d) => new Option(d.name, d.name)));
    $("dist").disabled = !p;
  };
  $("finder").onsubmit = (e) => {
    e.preventDefault();
    const p = province();
    const d = p.districts.find((x) => x.name === $("dist").value);
    if (d) openMap(d.lat, d.lon, 13);
    else openMap(p.lat, p.lon, 9);
  };

  const button = $("useLocation");
  button.onclick = () => {
    const fail = (text) => {
      $("finderNote").textContent = text;
      button.disabled = false;
    };
    if (!navigator.geolocation) return fail("Tarayıcınız konum özelliğini desteklemiyor. İl ve ilçe seçin.");
    button.disabled = true;
    $("finderNote").textContent = "";
    navigator.geolocation.getCurrentPosition(
      ({ coords: { latitude, longitude } }) => {
        if (latitude < 35.75 || latitude > 42.2 || longitude < 25.55 || longitude > 44.9) return fail("Konumunuz Türkiye dışında görünüyor. İl ve ilçe seçin.");
        button.disabled = false;
        openMap(latitude, longitude, 14);
      },
      () => fail("Konum alınamadı. Tarayıcı izinlerini denetleyin ya da il ve ilçe seçin."),
      { timeout: 15000 }
    );
  };

  /* ---------- Canlı il haritası ---------- */
  const COLD = -10;
  const HOT = 40;
  const RAMP = ["#7fa9c9", "#a5c8c6", "#b9d3a0", "#f0dd9a", "#eda85f", "#cf5f3c"].map((hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)));
  $("ramp").style.background = `linear-gradient(90deg, ${RAMP.map((c) => `rgb(${c})`)})`;
  function color(t) {
    const x = Math.min(0.9999, Math.max(0, (t - COLD) / (HOT - COLD))) * (RAMP.length - 1);
    const i = Math.floor(x);
    return `rgb(${RAMP[i].map((v, k) => Math.round(v + (RAMP[i + 1][k] - v) * (x - i)))})`;
  }

  const svg = $("trMap");
  const links = new Map([...svg.querySelectorAll("a")].map((a) => [Number(a.dataset.plate), a]));
  const BIG = [34, 6, 35, 7, 1, 25, 65, 61, 21, 42, 55, 16, 27, 38, 58, 17, 48, 37, 4, 36];
  let provinces = [];
  let summary = "";

  // Yazı boyu ekrandaki genişliğe göre ayarlanır; çakışan sıcaklık yazılmaz
  function drawTemps() {
    const unit = 1000 / svg.clientWidth;
    const size = 14 * unit;
    const boxes = [];
    const order = [...provinces].sort((a, b) => ((BIG.indexOf(a.plate) + 99) % 99) - ((BIG.indexOf(b.plate) + 99) % 99));
    $("trTemps").setAttribute("font-size", size);
    $("trTemps").replaceChildren(
      ...order.flatMap((p) => {
        const { x, y } = links.get(p.plate).dataset;
        const box = [x - size * 1.4, y - size * 0.9, +x + size * 1.4, +y + size * 0.9];
        if (boxes.some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) return [];
        boxes.push(box);
        const text = document.createElementNS("http://www.w3.org/2000/svg", "text");
        text.setAttribute("x", x);
        text.setAttribute("y", +y + size * 0.35);
        text.textContent = deg(p.temp_c);
        return text;
      })
    );
  }

  SerinMotor.request("/api/provinces").then(
    (res) => {
      provinces = res.provinces;
      for (const p of provinces) {
        const a = links.get(p.plate);
        a.querySelector("path").style.fill = color(p.temp_c);
        a.setAttribute("aria-label", `${p.name}, ${deg(p.temp_c)}`);
        const tell = () => ($("now").textContent = `${p.name}: ${deg(p.temp_c)}, hissedilen ${deg(p.hi_c)}, risk ${p.risk_name.toLocaleLowerCase("tr")}`);
        a.onmouseenter = a.onfocus = tell;
        a.onmouseleave = a.onblur = () => ($("now").textContent = summary);
      }
      const sorted = [...provinces].sort((a, b) => a.temp_c - b.temp_c);
      const [cold, hot] = [sorted[0], sorted.at(-1)];
      const time = new Date(hot.fetched_at).toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit" });
      summary = `En sıcak ${hot.name} ${deg(hot.temp_c)}, en soğuk ${cold.name} ${deg(cold.temp_c)} (saat ${time})`;
      // İl riskleri KOAH'lı bir yetişkine göre hesaplanır
      const alerts = [["cold", "soğuk"], ["heat", "sıcak"]]
        .map(([kind, name]) => [provinces.filter((p) => p.risk_kind === kind && p.risk_level >= 2).length, name])
        .filter(([n]) => n)
        .map(([n, name]) => `${n} ilde yüksek ${name} riski`);
      if (alerts.length) summary += `. KOAH hastaları için ${alerts.join(", ")}`;
      $("now").textContent = summary;
      drawTemps();
      new ResizeObserver(drawTemps).observe(svg);
    },
    () => ($("now").textContent = "Canlı hava şu an alınamıyor; yine de bir ile tıklayabilirsiniz.")
  );
})();
