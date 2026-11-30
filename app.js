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

  // Breakdown card: CO, Suhu, Kelembapan (sesuai permintaan)
  setText("breakdownCo", Number.isFinite(Number(mq7.coPpm)) ? fmtFixed(mq7.coPpm, 2) : "--");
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

(async function main() {
  initMap();
  revealOnLoad();
  if (DATA_MODE === "firebase") {
    startFirebase();
  } else {
    await loadData();
    if (DATA_ENDPOINT) setInterval(loadData, POLL_INTERVAL_MS);
  }
})();
