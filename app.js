// Konfigurasi sumber data:
// - "firebase": live realtime dari Firebase Realtime Database (cocok untuk GitHub Pages/HTTPS)
// - "http": polling JSON dari endpoint lokal ESP32 (mis. http://192.168.x.x/data) — cocok saat dibuka via localhost di WiFi yang sama
const DATA_MODE = "firebase";

// HTTP (mode "http")
const DATA_ENDPOINT = "http://192.168.1.34/data"; // contoh: "http://192.168.1.50/data"
const POLL_INTERVAL_MS = 10000;

// Firebase Realtime Database (mode "firebase")
const firebaseConfig = {
  apiKey: "AIzaSyCwVGsogTitoABuuPRxVaj7EXX7MwUbZwI",
  authDomain: "monitoring-kualitas-udar-cffd5.firebaseapp.com",
  databaseURL: "https://monitoring-kualitas-udar-cffd5-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "monitoring-kualitas-udar-cffd5",
  storageBucket: "monitoring-kualitas-udar-cffd5.firebasestorage.app",
  messagingSenderId: "248996760386",
  appId: "1:248996760386:web:9c14dd5733ec11598396db"
};

const RTDB_PATH = "latest"; // path data yang dikirim ESP32 (PUT ke /latest.json)

// ID perangkat untuk grafik tren. Samakan dengan DEVICE_ID di firmware.
const HISTORY_DEVICE_ID = "esp32-untan-01";
const HISTORY_PATH = "history/" + HISTORY_DEVICE_ID;

const station = {
  location: "Jl. Parit H. Muksin II",
  area: "Sungai Raya, Kabupaten Kubu Raya, Kalimantan Barat",
  address: "0°06'20.3\"S 109°21'39.9\"E",
  coordinates: { lat: -0.10563888888888889, lng: 109.36108333333333 },
};

// Data contoh sesuai output serial ESP32
const sampleData = {
  pms5003: { pm25: 33.0, pm10: 41.0 },
  mq7: { adcRaw: 471, adcFiltered: 471.0, voltageMv: 838.0, coPpm: 0.14 },
  dht22: { temperature: 31.7, humidity: 76.3 },
  ispu: { pm25: 71.93, pm10: 41.0, co: 2.01, tertinggi: 71.93, melebihiBatas: false, kategori: "SEDANG" },
  updatedAt: null,
};

const CATEGORY_MAP = {
  BAIK: { key: "baik", label: "Baik", desc: "Kualitas udara baik." },
  SEDANG: { key: "sedang", label: "Sedang", desc: "Kualitas udara dapat diterima; kelompok sensitif perlu waspada." },
  "TIDAK SEHAT": { key: "tidak-sehat", label: "Tidak Sehat", desc: "Kelompok sensitif dapat terganggu; kurangi aktivitas luar ruang." },
  "SANGAT TIDAK SEHAT": { key: "sangat-tidak-sehat", label: "Sangat Tidak Sehat", desc: "Berisiko bagi kesehatan; hindari aktivitas luar ruang." },
  BERBAHAYA: { key: "berbahaya", label: "Berbahaya", desc: "Darurat kesehatan; hindari paparan luar ruang." },
};

function normalizeCategory(kategori, ispuValue) {
  if (kategori) {
    const k = String(kategori).trim().toUpperCase();
    if (CATEGORY_MAP[k]) return CATEGORY_MAP[k];
  }
  const v = Number(ispuValue);
  if (!Number.isFinite(v)) return { key: "sedang", label: "Menunggu data", desc: "Menunggu data ISPU dari perangkat." };
  if (v <= 50) return CATEGORY_MAP.BAIK;
  if (v <= 100) return CATEGORY_MAP.SEDANG;
  if (v <= 200) return CATEGORY_MAP["TIDAK SEHAT"];
  if (v <= 300) return CATEGORY_MAP["SANGAT TIDAK SEHAT"];
  return CATEGORY_MAP.BERBAHAYA;
}

// Ikon wajah (gaya sederhana menyerupai indikator wajah IQAir) menyesuaikan kategori
function faceSvg(key) {
  const common = (mouth) => `
    <svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg" role="img">
      <circle cx="32" cy="32" r="28" fill="rgba(255,255,255,0.95)"/>
      <circle cx="22" cy="26" r="4" fill="#2b3a42"/>
      <circle cx="42" cy="26" r="4" fill="#2b3a42"/>
      ${mouth}
    </svg>`;
  switch (key) {
    case "baik":
      return common('<path d="M20 38c3 6 21 6 24 0" stroke="#2e7d32" stroke-width="4" fill="none" stroke-linecap="round"/>');
    case "sedang":
      return common('<line x1="22" y1="40" x2="42" y2="40" stroke="#1565c0" stroke-width="4" stroke-linecap="round"/>');
    case "tidak-sehat":
      return common('<path d="M22 42c4-4 16-4 20 0" stroke="#8d6e00" stroke-width="4" fill="none" stroke-linecap="round"/>');
    case "sangat-tidak-sehat":
      return common('<path d="M22 44c4-6 16-6 20 0" stroke="#b71c1c" stroke-width="4" fill="none" stroke-linecap="round"/>');
    case "berbahaya":
      return common('<path d="M22 44c4-6 16-6 20 0" stroke="#212121" stroke-width="4" fill="none" stroke-linecap="round"/><path d="M18 20l6 4M46 20l-6 4" stroke="#212121" stroke-width="3" stroke-linecap="round"/>');
    default:
      return common('<line x1="22" y1="40" x2="42" y2="40" stroke="#607d8b" stroke-width="4" stroke-linecap="round"/>');
  }
}

function setText(id, text) {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}
function setHtml(id, html) {
  const el = document.getElementById(id);
  if (el) el.innerHTML = html;
}

function setDataSourceStatus(state, text) {
  const chip = document.getElementById("dataSourceChip");
  const label = document.getElementById("dataSourceText");
  if (label) label.textContent = text;
  else if (chip) chip.textContent = text;
  if (!chip) return;
  chip.classList.remove("status-connected", "status-disconnected", "status-sample");
  if (state === "connected") chip.classList.add("status-connected");
  else if (state === "sample") chip.classList.add("status-sample");
  else chip.classList.add("status-disconnected");
}
function fmt(v, digits = 2) {
  if (v == null || v === "" || Number.isNaN(Number(v))) return "--";
  const n = Number(v);
  return n.toFixed(digits).replace(/\.00$/, ".00").replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, digits === 0 ? "" : ".00");
}
function fmtFixed(v, digits = 2) {
  if (v == null || v === "" || Number.isNaN(Number(v))) return "--";
  return Number(v).toFixed(digits);
}
function parseTimestampMs(value) {
  if (value == null || value === "") return null;
  const n = Number(value);
  if (Number.isFinite(n)) {
    // Angka kecil = detik sejak boot ESP32, bukan waktu nyata
    if (n > 1e11) return n; // ms epoch
    if (n > 1e9) return n * 1000; // s epoch
    return null;
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.getTime();
}
function fmtTime(value) {
  const ts = parseTimestampMs(value);
  if (ts == null) return "Menunggu data...";
  return new Intl.DateTimeFormat("id-ID", {
    dateStyle: "full",
    timeStyle: "short",
    timeZone: "Asia/Pontianak",
  }).format(new Date(ts)) + " WIB";
}
function renderUpdatedAt(timestampMs) {
  setText("updatedAt", fmtTime(timestampMs));
}
function merge(base, incoming) {
  if (!incoming || typeof incoming !== "object") return base;
  return {
    ...base, ...incoming,
    pms5003: { ...base.pms5003, ...(incoming.pms5003 || {}) },
    mq7: { ...base.mq7, ...(incoming.mq7 || {}) },
    dht22: { ...base.dht22, ...(incoming.dht22 || {}) },
    ispu: { ...base.ispu, ...(incoming.ispu || {}) },
  };
}

function getMainPollutant(ispu) {
  const candidates = [
    { name: "PM2.5", value: Number(ispu.pm25) },
    { name: "PM10", value: Number(ispu.pm10) },
    { name: "CO", value: Number(ispu.co) },
  ].filter((c) => Number.isFinite(c.value));
  if (!candidates.length) return null;
  return candidates.reduce((a, b) => (b.value > a.value ? b : a));
}

function setBar(id, value, max) {
  const el = document.getElementById(id);
  if (!el) return;
  const v = Number(value);
  const pct = Number.isFinite(v) && max > 0 ? Math.max(0, Math.min(100, (v / max) * 100)) : 0;
  requestAnimationFrame(() => { el.style.width = pct + "%"; });
}

function revealOnLoad() {
  const els = document.querySelectorAll(".reveal");
  els.forEach((el, i) => setTimeout(() => el.classList.add("visible"), 80 + i * 90));
}

function render(data, fallbackTimestampMs = null) {
  const ispu = data.ispu || {};
  const pms = data.pms5003 || {};
  const mq7 = data.mq7 || {};
  const dht = data.dht22 || {};

  const tertinggi = ispu.tertinggi ?? ispu.ispuTertinggi ?? Math.max(Number(ispu.pm25) || 0, Number(ispu.pm10) || 0, Number(ispu.co) || 0);
  const category = normalizeCategory(ispu.kategori || ispu.kategoriUdara, tertinggi);
  const main = getMainPollutant(ispu);
  const updatedAtMs = parseTimestampMs(data.updatedAt) ?? fallbackTimestampMs;

  setText("locationName", station.location);
  setText("locationArea", station.area);
  renderUpdatedAt(updatedAtMs);

  setText("ispuTertinggi", Number.isFinite(Number(tertinggi)) ? fmtFixed(tertinggi, 2) : "--");
  setText("hasilIspuTertinggi", Number.isFinite(Number(tertinggi)) ? fmtFixed(tertinggi, 2) : "--");
  const overEl = document.getElementById("ispuOver");
  if (overEl) {
    const over = ispu.melebihiBatas === true || ispu.melebihiBatas === "true";
    overEl.hidden = !over;
  }
  setText("kategoriUdara", category.label.toUpperCase());
  const hasilKategoriEl = document.getElementById("hasilKategori");
  if (hasilKategoriEl) {
    hasilKategoriEl.textContent = (ispu.kategori || category.label).toString().toUpperCase();
    const catColors = { baik: "#2e7d32", sedang: "#1565c0", "tidak-sehat": "#b8860b", "sangat-tidak-sehat": "#c62828", berbahaya: "#212121" };
    hasilKategoriEl.style.color = catColors[category.key] || "#13232f";
  }
  setText("hasilIspuPm25", Number.isFinite(Number(ispu.pm25)) ? fmtFixed(ispu.pm25, 2) : "--");
  setText("hasilIspuPm10", Number.isFinite(Number(ispu.pm10)) ? fmtFixed(ispu.pm10, 2) : "--");
  setText("hasilIspuCo", Number.isFinite(Number(ispu.co)) ? fmtFixed(ispu.co, 2) : "--");

  // Breakdown card: ISPU CO, Suhu, Kelembapan (sesuai permintaan)
  setText("breakdownCo", Number.isFinite(Number(ispu.co)) ? fmtFixed(ispu.co, 2) : "--");
  setText("breakdownSuhu", Number.isFinite(Number(dht.temperature)) ? fmtFixed(dht.temperature, 2) : "--");
  setText("breakdownKelembapan", Number.isFinite(Number(dht.humidity)) ? fmtFixed(dht.humidity, 2) : "--");

  setText("mainPollutant", main ? main.name : "--");
  if (main) {
    if (main.name === "CO") {
      setText("mainPollutantValue", Number.isFinite(Number(mq7.coPpm)) ? `${fmtFixed(mq7.coPpm, 2)} ppm` : "-- ppm");
    } else {
      const conc = main.name === "PM2.5" ? pms.pm25 : pms.pm10;
      setText("mainPollutantValue", Number.isFinite(Number(conc)) ? `${fmtFixed(conc, 2)} µg/m³` : "-- µg/m³");
    }
  } else {
    setText("mainPollutantValue", "--");
  }

  const card = document.getElementById("ispuCard");
  card.className = "card ispu-card reveal visible " + category.key;
  setHtml("faceIcon", faceSvg(category.key));

  setText("pm25", Number.isFinite(Number(pms.pm25)) ? fmtFixed(pms.pm25, 2) : "--");
  setText("pm10", Number.isFinite(Number(pms.pm10)) ? fmtFixed(pms.pm10, 2) : "--");

  setText("teganganAo", Number.isFinite(Number(mq7.voltageMv)) ? fmtFixed(mq7.voltageMv, 2) : "--");
  setText("coPpm", Number.isFinite(Number(mq7.coPpm)) ? fmtFixed(mq7.coPpm, 2) : "--");

  setText("suhu", Number.isFinite(Number(dht.temperature)) ? fmtFixed(dht.temperature, 2) : "--");
  setText("kelembapan", Number.isFinite(Number(dht.humidity)) ? fmtFixed(dht.humidity, 2) : "--");

  // Animasi bar visual (skala referensi tampilan)
  setBar("barPm25", pms.pm25, 150);
  setBar("barPm10", pms.pm10, 200);
  setBar("barCo", mq7.coPpm, 10);
  setBar("barSuhu", dht.temperature, 50);
  setBar("barKelembapan", dht.humidity, 100);
}

let map, marker;
function initMap() {
  const { lat, lng } = station.coordinates;
  map = L.map("map", { scrollWheelZoom: false }).setView([lat, lng], 16);
  L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", {
    maxZoom: 19,
    attribution: "Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community"
  }).addTo(map);
  const popupText = `<strong>${station.location}</strong><br>${station.area}<br>${station.address}`;
  marker = L.marker([lat, lng]).addTo(map).bindPopup(popupText);
  document.getElementById("mapLink").href = `https://www.google.com/maps?q=${lat},${lng}`;
}

let httpLastUpdatedMs = null;

async function loadData() {
  let current = merge(structuredClone(sampleData), {});
  if (DATA_ENDPOINT) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(DATA_ENDPOINT, { cache: "no-store", signal: controller.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      current = merge(current, json);
      httpLastUpdatedMs = parseTimestampMs(current.updatedAt) ?? Date.now();
      setDataSourceStatus("connected", "ESP32 (terhubung)");
    } catch (err) {
      setDataSourceStatus("disconnected", "ESP32 (terputus)");
      console.warn("Gagal memuat data ESP32:", err);
    } finally {
      clearTimeout(timer);
    }
  } else {
    setDataSourceStatus("sample", "Data contoh (ESP32)");
  }
  render(current, httpLastUpdatedMs);
}

const ESP32_OFFLINE_TIMEOUT_MS = 12000;

function startFirebase() {
  if (typeof firebase === "undefined") {
    setDataSourceStatus("disconnected", "ESP32 (terputus)");
    render(merge(structuredClone(sampleData), {}));
    return;
  }
  try {
    firebase.initializeApp(firebaseConfig);
    const db = firebase.database();
    const ref = db.ref(RTDB_PATH);
    attachTrend(db);

    let serverTimeOffset = 0;
    let hasServerTimeOffset = false;
    let isFirebaseConnected = false;
    let hasSeenFirebaseConnect = false;
    let latestVal = null;
    let lastUpdatedAtMs = null;
    let lastRawUpdatedAt = null;
    let lastLiveChangeAt = null;

    const updateConnectionState = () => {
      if (!latestVal || typeof latestVal !== "object") {
        setDataSourceStatus("disconnected", "ESP32 (terputus)");
        return;
      }

      if (hasSeenFirebaseConnect && !isFirebaseConnected) {
        setDataSourceStatus("disconnected", "ESP32 (terputus)");
        return;
      }

      if (lastUpdatedAtMs !== null) {
        if (hasServerTimeOffset) {
          const ageMs = (Date.now() + serverTimeOffset) - lastUpdatedAtMs;
          if (ageMs <= ESP32_OFFLINE_TIMEOUT_MS) {
            setDataSourceStatus("connected", "ESP32 (terhubung)");
          } else {
            setDataSourceStatus("disconnected", "ESP32 (terputus)");
          }
          return;
        }
        if (lastLiveChangeAt !== null && (Date.now() - lastLiveChangeAt) <= ESP32_OFFLINE_TIMEOUT_MS) {
          setDataSourceStatus("connected", "ESP32 (terhubung)");
        } else {
          setDataSourceStatus("disconnected", "ESP32 (terputus)");
        }
        return;
      }

      if (lastLiveChangeAt !== null && (Date.now() - lastLiveChangeAt) <= ESP32_OFFLINE_TIMEOUT_MS) {
        setDataSourceStatus("connected", "ESP32 (terhubung)");
      } else {
        setDataSourceStatus("disconnected", "ESP32 (terputus)");
      }
    };

    setDataSourceStatus("disconnected", "ESP32 (terputus)");
    render(merge(structuredClone(sampleData), {}));

    db.ref(".info/connected").on("value", (connSnap) => {
      isFirebaseConnected = Boolean(connSnap.val());
      if (isFirebaseConnected) hasSeenFirebaseConnect = true;
      updateConnectionState();
    });

    db.ref(".info/serverTimeOffset").on("value", (offsetSnap) => {
      const offset = offsetSnap.val();
      if (typeof offset === "number" && Number.isFinite(offset)) {
        serverTimeOffset = offset;
        hasServerTimeOffset = true;
        updateConnectionState();
      }
    });

    setInterval(updateConnectionState, 1000);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) updateConnectionState();
    });
    window.addEventListener("focus", updateConnectionState);

    ref.on(
      "value",
      (snapshot) => {
        const val = snapshot.val();
        if (val && typeof val === "object") {
          const rawUpdatedAt = val.updatedAt ?? null;
          const updatedAtMs = parseTimestampMs(rawUpdatedAt);

          if (lastRawUpdatedAt !== null && rawUpdatedAt !== lastRawUpdatedAt) {
            lastLiveChangeAt = Date.now();
          }
          lastRawUpdatedAt = rawUpdatedAt;
          lastUpdatedAtMs = updatedAtMs;
          latestVal = val;

          const fallbackTs = updatedAtMs === null ? Date.now() : null;
          const current = merge(structuredClone(sampleData), val);
          render(current, fallbackTs);
          updateConnectionState();
        } else {
          latestVal = null;
          lastUpdatedAtMs = null;
          lastRawUpdatedAt = null;
          setDataSourceStatus("disconnected", "ESP32 (terputus)");
          render(merge(structuredClone(sampleData), {}));
        }
      },
      (err) => {
        console.warn("Firebase read error:", err);
        latestVal = null;
        lastUpdatedAtMs = null;
        lastRawUpdatedAt = null;
        setDataSourceStatus("disconnected", "ESP32 (terputus)");
        render(merge(structuredClone(sampleData), {}));
      }
    );
  } catch (e) {
    console.warn("Firebase init error:", e);
    setDataSourceStatus("disconnected", "ESP32 (terputus)");
    render(merge(structuredClone(sampleData), {}));
  }
}

// =====================================================
// GRAFIK TREN (membaca Firebase /history)
// =====================================================
const TREND_METRICS = {
  ispu: { label: "ISPU", unit: "ISPU", digits: 1, field: "ispu" },
  pm25: { label: "PM2.5", unit: "µg/m³", digits: 1, field: "pm25" },
  pm10: { label: "PM10", unit: "µg/m³", digits: 1, field: "pm10" },
  co: { label: "CO", unit: "ppm", digits: 2, field: "coPpm" },
  temperature: { label: "Suhu", unit: "°C", digits: 1, field: "temperature" },
};

const TREND_RANGE_LABEL = {
  30: "30 menit terakhir",
  180: "3 jam terakhir",
  1440: "24 jam terakhir",
};

const trend = { metric: "ispu", range: 30, records: [], db: null, ref: null, geo: null };

function fmtId(value, digits) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "--";
  return n.toLocaleString("id-ID", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

function wibClock(ms) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Asia/Pontianak",
  }).formatToParts(new Date(ms));
  const h = parts.find((p) => p.type === "hour")?.value ?? "00";
  const m = parts.find((p) => p.type === "minute")?.value ?? "00";
  return `${h}:${m}`;
}

function niceStep(span, targetTicks = 3) {
  if (!Number.isFinite(span) || span <= 0) return 1;
  const rough = span / targetTicks;
  const pow = Math.pow(10, Math.floor(Math.log10(rough)));
  const norm = rough / pow;
  let mult = 1;
  if (norm > 5) mult = 10;
  else if (norm > 2) mult = 5;
  else if (norm > 1) mult = 2;
  return mult * pow;
}

function r2(n) {
  return Math.round(n * 100) / 100;
}

// Kurva halus tanpa overshoot (monotone cubic, seperti d3.curveMonotoneX)
function monotonePath(points) {
  const n = points.length;
  if (n === 0) return "";
  if (n === 1) return `M${r2(points[0].x)},${r2(points[0].y)}`;

  const dx = new Array(n - 1);
  const slope = new Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    dx[i] = points[i + 1].x - points[i].x;
    const dy = points[i + 1].y - points[i].y;
    slope[i] = dx[i] === 0 ? 0 : dy / dx[i];
  }

  const tangent = new Array(n);
  tangent[0] = slope[0];
  tangent[n - 1] = slope[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (slope[i - 1] * slope[i] <= 0) {
      tangent[i] = 0;
    } else {
      const w1 = 2 * dx[i] + dx[i - 1];
      const w2 = dx[i] + 2 * dx[i - 1];
      tangent[i] = (w1 + w2) / (w1 / slope[i - 1] + w2 / slope[i]);
    }
  }

  let d = `M${r2(points[0].x)},${r2(points[0].y)}`;
  for (let i = 0; i < n - 1; i++) {
    const x1 = points[i].x + dx[i] / 3;
    const y1 = points[i].y + (tangent[i] * dx[i]) / 3;
    const x2 = points[i + 1].x - dx[i] / 3;
    const y2 = points[i + 1].y - (tangent[i + 1] * dx[i]) / 3;
    d += ` C${r2(x1)},${r2(y1)} ${r2(x2)},${r2(y2)} ${r2(points[i + 1].x)},${r2(points[i + 1].y)}`;
  }
  return d;
}

function attachTrend(db) {
  trend.db = db;
  reloadTrend();
}

function reloadTrend() {
  if (!trend.db) return;
  if (trend.ref) {
    trend.ref.off();
    trend.ref = null;
  }
  trend.ref = trend.db.ref(HISTORY_PATH).limitToLast(trend.range);
  trend.ref.on(
    "value",
    (snapshot) => {
      const val = snapshot.val();
      if (!val || typeof val !== "object") {
        trend.records = [];
        renderTrend("Belum ada riwayat. Pastikan perangkat mengirim ke /history.");
        return;
      }
      trend.records = Object.values(val)
        .filter((r) => r && typeof r === "object")
        .map((r) => ({ t: parseTimestampMs(r.measuredAt) ?? parseTimestampMs(r.receivedAt), r }))
        .filter((item) => item.t !== null)
        .sort((a, b) => a.t - b.t);
      renderTrend();
    },
    (err) => {
      console.warn("Gagal membaca riwayat /history:", err);
      trend.records = [];
      renderTrend("Riwayat tidak dapat dibaca. Cek aturan (rules) Firebase.");
    }
  );
}

function renderTrend(message) {
  const svg = document.getElementById("trendSvg");
  const wrap = document.getElementById("trendChartWrap");
  const emptyEl = document.getElementById("trendEmpty");
  if (!svg || !wrap) return;

  const metric = TREND_METRICS[trend.metric] || TREND_METRICS.ispu;
  setText("trendMetricName", metric.label);
  setText("trendUnit", metric.unit);
  setText("trendRangeLabel", `(${TREND_RANGE_LABEL[trend.range] || ""})`);

  const points = trend.records
    .map((item) => ({ t: item.t, v: Number(item.r[metric.field]) }))
    .filter((p) => Number.isFinite(p.v));

  const lastPoint = points[points.length - 1];
  setText("trendValue", lastPoint ? fmtId(lastPoint.v, metric.digits) : "--");
  hideTrendHover();

  if (points.length < 2) {
    svg.innerHTML = "";
    trend.geo = null;
    if (emptyEl) {
      emptyEl.textContent = message || "Menunggu minimal 2 menit data riwayat…";
      emptyEl.hidden = false;
    }
    setText("trendMeta", "Belum ada data");
    return;
  }
  if (emptyEl) emptyEl.hidden = true;

  const width = wrap.clientWidth || 640;
  const height = wrap.clientHeight || 250;
  const pad = { top: 18, right: 16, bottom: 30, left: 40 };
  const plotW = Math.max(10, width - pad.left - pad.right);
  const plotH = Math.max(10, height - pad.top - pad.bottom);

  const values = points.map((p) => p.v);
  const tMin = points[0].t;
  const tMax = points[points.length - 1].t;
  const spanT = tMax - tMin;
  const useTime = spanT > 0;

  let vMin = Math.min(...values);
  let vMax = Math.max(...values);
  if (!(vMax > vMin)) {
    const padV = Math.abs(vMax) * 0.02 || 1;
    vMin -= padV;
    vMax += padV;
  }
  const rawSpan = vMax - vMin;
  const step = niceStep(rawSpan, 3);
  const lo = Math.floor((vMin - rawSpan * 0.15) / step) * step;
  const hi = Math.ceil((vMax + rawSpan * 0.15) / step) * step;

  const xOf = (t, i) =>
    pad.left + (useTime ? ((t - tMin) / spanT) * plotW : (plotW * i) / Math.max(1, points.length - 1));
  const yOf = (v) => pad.top + plotH - ((v - lo) / (hi - lo || 1)) * plotH;

  const xy = points.map((p, i) => ({ x: xOf(p.t, i), y: yOf(p.v), t: p.t, v: p.v }));
  const linePath = monotonePath(xy);
  const baseline = pad.top + plotH;
  const areaPath = `${linePath} L${r2(xy[xy.length - 1].x)},${baseline} L${r2(xy[0].x)},${baseline} Z`;

  const tickDecimals = step < 0.1 ? 2 : step < 1 ? 1 : 0;
  const yTicks = [];
  for (let v = lo; v <= hi + step * 0.001; v += step) yTicks.push(v);

  const gridLines = yTicks
    .map((v) => {
      const y = yOf(v);
      return `<line x1="${pad.left}" y1="${r2(y)}" x2="${pad.left + plotW}" y2="${r2(y)}" stroke="currentColor" stroke-opacity="0.16" stroke-width="1"/>`;
    })
    .join("");

  const yLabels = yTicks
    .map((v) => {
      const y = yOf(v);
      return `<text x="${pad.left - 12}" y="${r2(y + 4)}" text-anchor="end" fill="currentColor" fill-opacity="0.85" font-size="11">${fmtId(v, tickDecimals)}</text>`;
    })
    .join("");

  // Jumlah label sumbu X mengikuti lebar grafik agar tidak bertumpuk di layar HP
  const maxLabels = Math.max(2, Math.min(6, Math.floor(plotW / 52)));
  const labelCount = Math.min(maxLabels, xy.length);
  const idxLabel = [];
  for (let i = 0; i < labelCount; i++) {
    idxLabel.push(Math.round((i * (xy.length - 1)) / Math.max(1, labelCount - 1)));
  }
  const xLabels = [...new Set(idxLabel)]
    .map((idx) => {
      const p = xy[idx];
      const anchor = idx === 0 ? "start" : idx === xy.length - 1 ? "end" : "middle";
      return `<text class="trend-xlabel" x="${r2(p.x)}" y="${height - 7}" text-anchor="${anchor}" fill="currentColor" fill-opacity="0.85" font-size="11">${wibClock(p.t)}</text>`;
    })
    .join("");

  const tip = xy[xy.length - 1];
  const rDot = 3.6;

  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.innerHTML = `
    <defs>
      <linearGradient id="trendAreaFill" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="rgba(15,118,110,0.22)"/>
        <stop offset="55%" stop-color="rgba(15,118,110,0.07)"/>
        <stop offset="100%" stop-color="rgba(15,118,110,0)"/>
      </linearGradient>
      <linearGradient id="trendStroke" gradientUnits="userSpaceOnUse" x1="${pad.left}" y1="0" x2="${pad.left + plotW}" y2="0">
        <stop offset="0%" stop-color="#0f766e"/>
        <stop offset="100%" stop-color="#2563eb"/>
      </linearGradient>
    </defs>
    ${gridLines}
    ${yLabels}
    ${xLabels}
    <path d="${areaPath}" fill="url(#trendAreaFill)"/>
    <path d="${linePath}" fill="none" stroke="rgba(15,118,110,0.13)" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="${linePath}" fill="none" stroke="url(#trendStroke)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="${r2(tip.x)}" cy="${r2(tip.y)}" r="8" fill="rgba(15,118,110,0.16)"/>
    <circle cx="${r2(tip.x)}" cy="${r2(tip.y)}" r="${rDot}" fill="#0f766e" stroke="#ffffff" stroke-width="2"/>
  `;

  trend.geo = { xy, pad, plotW, plotH };
  fitXLabels(svg);
  setText("trendMeta", `${points.length} titik · ${wibClock(points[0].t)}–${wibClock(tip.t)} WIB`);
}

// Buang label sumbu X yang bertumpuk, berdasarkan lebar teks sebenarnya.
// Ini membuat grafik tetap rapi walau layar sempit atau ukuran font sistem diperbesar.
function fitXLabels(svg) {
  const labels = [...svg.querySelectorAll("text.trend-xlabel")];
  if (labels.length <= 2) return;

  let boxes;
  try {
    boxes = labels.map((el) => {
      const b = el.getBBox();
      return { el, l: b.x, r: b.x + b.width };
    });
  } catch (err) {
    return; // getBBox gagal bila SVG belum ter-layout
  }

  const first = boxes[0];
  const last = boxes[boxes.length - 1];
  let prevRight = first.r;

  for (let i = 1; i < boxes.length - 1; i++) {
    const cur = boxes[i];
    if (cur.l - prevRight >= 8 && last.l - cur.r >= 8) {
      prevRight = cur.r;
    } else {
      cur.el.remove();
    }
  }
}

function hideTrendHover() {
  const tooltip = document.getElementById("trendTooltip");
  const guide = document.getElementById("trendGuide");
  if (tooltip) tooltip.hidden = true;
  if (guide) guide.hidden = true;
}

function onTrendPointer(event) {
  const geo = trend.geo;
  const wrap = document.getElementById("trendChartWrap");
  const tooltip = document.getElementById("trendTooltip");
  const guide = document.getElementById("trendGuide");
  if (!geo || !wrap || !tooltip || !guide) return;

  const rect = wrap.getBoundingClientRect();
  const x = event.clientX - rect.left;
  if (x < geo.pad.left - 24 || x > geo.pad.left + geo.plotW + 24) {
    hideTrendHover();
    return;
  }

  let nearest = geo.xy[0];
  let best = Infinity;
  for (const p of geo.xy) {
    const d = Math.abs(p.x - x);
    if (d < best) {
      best = d;
      nearest = p;
    }
  }

  const metric = TREND_METRICS[trend.metric] || TREND_METRICS.ispu;

  guide.hidden = false;
  guide.style.left = `${nearest.x}px`;
  guide.style.top = `${geo.pad.top}px`;
  guide.style.height = `${geo.plotH}px`;

  tooltip.hidden = false;
  tooltip.innerHTML = `<strong>${fmtId(nearest.v, metric.digits)} ${metric.unit}</strong><span>${wibClock(nearest.t)} WIB</span>`;
  tooltip.style.left = `${Math.min(Math.max(nearest.x, 58), rect.width - 58)}px`;
  if (nearest.y - 12 < 46) {
    tooltip.style.transform = "translate(-50%, 0)";
    tooltip.style.top = `${nearest.y + 16}px`;
  } else {
    tooltip.style.transform = "translate(-50%, -100%)";
    tooltip.style.top = `${nearest.y - 12}px`;
  }
}

function initTrendControls() {
  const tabs = document.getElementById("trendTabs");
  if (tabs) {
    tabs.addEventListener("click", (event) => {
      const btn = event.target.closest("[data-metric]");
      if (!btn || !TREND_METRICS[btn.dataset.metric]) return;
      trend.metric = btn.dataset.metric;
      tabs.querySelectorAll(".trend-tab").forEach((b) => b.classList.toggle("is-active", b === btn));
      renderTrend();
    });
  }

  const ranges = document.getElementById("trendRanges");
  if (ranges) {
    ranges.addEventListener("click", (event) => {
      const btn = event.target.closest("[data-range]");
      if (!btn) return;
      const value = Number(btn.dataset.range);
      if (!Number.isFinite(value) || value === trend.range) return;
      trend.range = value;
      ranges.querySelectorAll(".trend-range").forEach((b) => b.classList.toggle("is-active", b === btn));
      renderTrend();
      reloadTrend();
    });
  }

  const wrap = document.getElementById("trendChartWrap");
  if (wrap) {
    wrap.addEventListener("pointermove", onTrendPointer);
    wrap.addEventListener("pointerleave", hideTrendHover);
  }

  if (wrap && typeof ResizeObserver !== "undefined") {
    let raf = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => renderTrend());
    });
    observer.observe(wrap);
  }

  renderTrend();
}

(async function main() {
  initMap();
  revealOnLoad();
  initTrendControls();
  if (DATA_MODE === "firebase") {
    startFirebase();
  } else {
    renderTrend("Grafik tren membaca Firebase /history. Mode HTTP belum mendukung grafik.");
    await loadData();
    if (DATA_ENDPOINT) setInterval(loadData, POLL_INTERVAL_MS);
  }
})();
