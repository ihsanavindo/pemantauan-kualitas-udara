#include <Arduino.h>
#include <WiFi.h>
#include <WebServer.h>
#include <HTTPClient.h>
#include <WiFiClientSecure.h>
#include <DHT.h>
#include <PMS.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <time.h>

// =====================================================
// KONFIGURASI WIFI (ubah sesuai jaringan Anda)
// =====================================================
const char* WIFI_SSID = "NAMA_WIFI";
const char* WIFI_PASS = "PASSWORD_WIFI";

WebServer server(80);

// =====================================================
// KONFIGURASI FIREBASE REALTIME DATABASE
// ESP32 akan mengirim (PUT) JSON ke /latest.json agar web live
// (set FIREBASE_ENABLED = false jika terjadi crash/boot loop)
// =====================================================
const char* FIREBASE_HOST = "https://monitoring-kualitas-udar-cffd5-default-rtdb.asia-southeast1.firebasedatabase.app";
const char* FIREBASE_AUTH = ""; // isi token/?auth= jika rules membutuhkan, kosongkan jika test mode (read/write terbuka)
const bool  FIREBASE_ENABLED = true;

// =====================================================
// IDENTITAS PERANGKAT & PENGAMBILAN DATA PENELITIAN
// =====================================================
const char* DEVICE_ID = "esp32-untan-01";
const char* FIRMWARE_VERSION = "2.1.0";
const char* STATION_NAME = "Jl. Parit H. Muksin II";
const float STATION_LAT = -0.1056389;
const float STATION_LNG = 109.3610833;

// Riwayat dikirim setiap 1 menit (agregat dari sampel 2 detik)
const unsigned long HISTORY_INTERVAL_MS = 60000UL;
const int HISTORY_BUFFER_MAX = 10;

// Sinkronisasi waktu NTP (WIB = UTC+7)
const char* NTP_SERVER_1 = "pool.ntp.org";
const char* NTP_SERVER_2 = "time.nist.gov";
const long WIB_OFFSET_SEC = 7 * 3600;

// =====================================================
// 1. DEFINISI PIN ESP32-S3 & KONSTANTA
// =====================================================
#define DHTPIN 4
#define DHTTYPE DHT22

#define MQ7_PIN 1

#define PMS_RX 18
#define PMS_TX 17

#define WINDOW_SIZE 5

// Faktor Pembagi Resistor pada GPIO 1 (Misal: 10k & 10k = 2.0). 
// Jika tanpa resistor pembagi tegangan eksternal, gunakan 1.0
const float FAKTOR_PEMBAGI = 2.0;

// Parameter Kalibrasi MQ-7
const float R0 = 0.66;  // Nilai R0 hasil kalkulasi di udara bersih (kOhm)
const float RL = 10.0;  // Resistor beban pada modul MQ-7 (10 kOhm)

// Konversi konsentrasi CO dari ppm ke ug/m3 (pada 25 °C, 1 atm)
// 1 ppm CO = 1,1456 mg/m3 = 1145,6 ug/m3
const float CO_PPM_KE_UGM3 = 1145.6;

// Kode parameter ISPU.
// Sengaja memakai uint8_t (bukan enum) karena Arduino IDE menaruh
// prototipe fungsi otomatis sebelum deklarasi enum, sehingga tipe
// enum kustom pada parameter fungsi bisa gagal dikompilasi.
const uint8_t ISPU_PM25 = 0;
const uint8_t ISPU_PM10 = 1;
const uint8_t ISPU_CO   = 2;

// Interval pembacaan/output (ms)
const unsigned long SAMPLE_INTERVAL_MS = 2000;

// =====================================================
// 2. INISIALISASI SENSOR
// =====================================================
DHT dht(DHTPIN, DHTTYPE);

PMS pms(Serial2);
PMS::DATA data;

// =====================================================
// 3. STRUKTUR MEDIAN FILTER
// =====================================================
struct MedianFilter {
  float samples[WINDOW_SIZE];
  int index = 0;
  int count = 0;
};

// Variabel filter setiap sensor
MedianFilter filterPM25;
MedianFilter filterPM10;
MedianFilter filterMQ7;
MedianFilter filterSuhu;
MedianFilter filterKelembaban;

// =====================================================
// 4. DATA TERAKHIR (untuk endpoint /data)
// =====================================================
struct LatestData {
  float pm25 = NAN;
  float pm10 = NAN;
  int adcRaw = 0;
  float adcFiltered = NAN;
  float voltageMv = NAN;
  float coPpm = NAN;
  float suhu = NAN;
  float kelembapan = NAN;
  float ispuPm25 = NAN;
  float ispuPm10 = NAN;
  float ispuCo = NAN;
  float ispuTertinggi = NAN;
  bool ispuMelebihiBatas = false;
  String kategori = "BELUM TERSEDIA";
  bool hasPms = false;
  bool hasDht = false;
};

LatestData latest;
unsigned long lastSampleMs = 0;
unsigned long lastHistoryMs = 0;

// Statistik agregat untuk riwayat 1 menit
struct Statistik {
  uint32_t jumlah = 0;
  float total = 0;
  float minimum = NAN;
  float maksimum = NAN;

  void tambah(float nilai) {
    if (isnan(nilai) || isinf(nilai)) return;
    jumlah++;
    total += nilai;
    if (isnan(minimum) || nilai < minimum) minimum = nilai;
    if (isnan(maksimum) || nilai > maksimum) maksimum = nilai;
  }

  float rataRata() const {
    return jumlah > 0 ? total / jumlah : NAN;
  }

  void reset() {
    jumlah = 0;
    total = 0;
    minimum = NAN;
    maksimum = NAN;
  }
};

Statistik statPM25, statPM10, statCO, statSuhu, statKelembapan;
unsigned long siklusSampel = 0;

// Buffer sederhana di RAM jika pengiriman riwayat gagal (mis. WiFi putus)
String bufferRiwayat[HISTORY_BUFFER_MAX];
int jumlahBufferRiwayat = 0;

// =====================================================
// FUNGSI UTIL JSON
// =====================================================
String jsonNumberOrNull(float v, int digits = 2) {
  if (isnan(v) || isinf(v)) return "null";
  return String(v, (unsigned int)digits);
}

void addCorsHeaders() {
  server.sendHeader("Access-Control-Allow-Origin", "*");
  server.sendHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  server.sendHeader("Access-Control-Allow-Headers", "Content-Type");
  server.sendHeader("Cache-Control", "no-store");
}

String buildJsonPayload(bool useServerTimestamp = false) {
  String json = "{";
  json += "\"pms5003\":{";
  json += "\"pm25\":" + jsonNumberOrNull(latest.pm25, 2) + ",";
  json += "\"pm10\":" + jsonNumberOrNull(latest.pm10, 2);
  json += "},";
  json += "\"mq7\":{";
  json += "\"adcRaw\":" + String(latest.adcRaw) + ",";
  json += "\"adcFiltered\":" + jsonNumberOrNull(latest.adcFiltered, 2) + ",";
  json += "\"voltageMv\":" + jsonNumberOrNull(latest.voltageMv, 2) + ",";
  json += "\"coPpm\":" + jsonNumberOrNull(latest.coPpm, 2);
  json += "},";
  json += "\"dht22\":{";
  json += "\"temperature\":" + jsonNumberOrNull(latest.suhu, 2) + ",";
  json += "\"humidity\":" + jsonNumberOrNull(latest.kelembapan, 2);
  json += "},";
  json += "\"ispu\":{";
  json += "\"pm25\":" + jsonNumberOrNull(latest.ispuPm25, 2) + ",";
  json += "\"pm10\":" + jsonNumberOrNull(latest.ispuPm10, 2) + ",";
  json += "\"co\":" + jsonNumberOrNull(latest.ispuCo, 2) + ",";
  json += "\"melebihiBatas\":" + String(latest.ispuMelebihiBatas ? "true" : "false") + ",";
  json += "\"tertinggi\":" + jsonNumberOrNull(latest.ispuTertinggi, 2) + ",";
  json += "\"kategori\":\"" + latest.kategori + "\"";
  json += "},";
  if (useServerTimestamp) {
    json += "\"updatedAt\":{\".sv\":\"timestamp\"}";
  } else {
    json += "\"updatedAt\":" + String((unsigned long)(millis() / 1000));
  }
  json += "}";
  return json;
}

bool kirimJsonFirebase(const String &path, const String &json, bool gunakanPOST) {
  if (!FIREBASE_ENABLED) return false;
  if (WiFi.status() != WL_CONNECTED) {
    static unsigned long peringatanTerakhir = 0;
    if (millis() - peringatanTerakhir > 10000) {
      peringatanTerakhir = millis();
      Serial.println("Firebase: WiFi belum terhubung, data ditunda.");
    }
    return false;
  }

  WiFiClientSecure client;
  client.setInsecure(); // prototipe: lewati verifikasi sertifikat TLS

  HTTPClient https;
  String url = String(FIREBASE_HOST) + path;
  if (String(FIREBASE_AUTH).length() > 0) {
    url += "?auth=" + String(FIREBASE_AUTH);
  }

  if (!https.begin(client, url)) {
    Serial.println("Firebase: gagal begin HTTPS.");
    return false;
  }

  https.addHeader("Content-Type", "application/json");
  int httpCode = gunakanPOST ? https.POST(json) : https.PUT(json);
  if (httpCode > 0 && httpCode < 300) {
    Serial.printf("Firebase: %s OK (HTTP %d)\n", path.c_str(), httpCode);
    https.end();
    return true;
  } else {
    Serial.printf("Firebase: gagal %s (HTTP %d) %s\n", path.c_str(), httpCode, https.errorToString(httpCode).c_str());
    https.end();
    return false;
  }
}

bool sendToFirebase(const String &json) {
  return kirimJsonFirebase("/latest.json", json, false);
}

void handleData() {
  addCorsHeaders();
  server.send(200, "application/json", buildJsonPayload());
}

void handleOptions() {
  addCorsHeaders();
  server.send(204);
}

void handleRoot() {
  addCorsHeaders();
  server.send(200, "text/plain", "ESP32-S3 Monitoring ISPU aktif. Gunakan endpoint /data untuk JSON.");
}

// =====================================================
// 5. FUNGSI MENAMBAHKAN DATA KE WINDOW
// =====================================================
void tambahSampel(MedianFilter &filter, float nilai) {
  if (isnan(nilai) || isinf(nilai)) {
    return;
  }

  filter.samples[filter.index] = nilai;
  filter.index++;

  if (filter.index >= WINDOW_SIZE) {
    filter.index = 0;
  }

  if (filter.count < WINDOW_SIZE) {
    filter.count++;
  }
}

// =====================================================
// 6. FUNGSI MEDIAN FILTER
// =====================================================
void urutkanSampel(const MedianFilter &filter, float out[WINDOW_SIZE]) {
  for (int i = 0; i < filter.count; i++) {
    out[i] = filter.samples[i];
  }

  // Mengurutkan data dari kecil ke besar (Bubble Sort)
  for (int i = 0; i < filter.count - 1; i++) {
    for (int j = 0; j < filter.count - i - 1; j++) {
      if (out[j] > out[j + 1]) {
        float swap = out[j];
        out[j] = out[j + 1];
        out[j + 1] = swap;
      }
    }
  }
}

float medianFilter(MedianFilter &filter) {
  if (filter.count == 0) {
    return NAN;
  }

  float temp[WINDOW_SIZE];
  urutkanSampel(filter, temp);

  // Mengambil nilai tengah
  if (filter.count % 2 == 1) {
    return temp[filter.count / 2];
  } else {
    int tengah = filter.count / 2;
    return (temp[tengah - 1] + temp[tengah]) / 2.0;
  }
}

// =====================================================
// 7. FUNGSI KALIBRASI MATEMATIKA MQ-7 (PERHITUNGAN PPM)
// =====================================================
float hitungPPM_MQ7(float teganganAO_mV) {
  float V_AO = teganganAO_mV / 1000.0; // Konversi mV ke Volt
  
  if (V_AO <= 0 || V_AO >= 5.0) return 0.0; // Proteksi pembagian nol/overflow

  // 1. Hitung Resistansi Sensor (Rs) saat ini
  float Rs = ((5.0 - V_AO) / V_AO) * RL;

  // 2. Hitung Rasio Rs/R0
  float rasio = Rs / R0;

  // 3. Persamaan Logaritmik Kurva MQ-7 (ppm CO)
  float ppm = 99.041 * pow(rasio, -1.518);
  
  return ppm;
}

// =====================================================
// 8. FUNGSI PERHITUNGAN ISPU
// Berdasarkan Permen LHK No. 14 Tahun 2020
// Mendukung PM2.5, PM10, dan CO
// =====================================================
float hitungISPU(float konsentrasi, uint8_t parameter) {
  if (isnan(konsentrasi) || konsentrasi < 0) {
    return NAN;
  }

  // Batas konsentrasi ambien (µg/m³, rata-rata 24 jam)
  const float batasPM25[] = {0, 15.5, 55.4, 150.4, 250.4, 500};
  const float batasPM10[] = {0, 50, 150, 350, 420, 500};
  const float batasCO[]   = {0, 4000, 8000, 15000, 30000, 45000};

  // Batas nilai ISPU
  const float batasISPU[] = {0, 50, 100, 200, 300, 500};

  const float *batasKonsentrasi;

  switch (parameter) {
    case ISPU_PM25:
      batasKonsentrasi = batasPM25;
      break;
    case ISPU_PM10:
      batasKonsentrasi = batasPM10;
      break;
    case ISPU_CO:
      batasKonsentrasi = batasCO;
      break;
    default:
      return NAN;
  }

  // ISPU resmi dibatasi maksimum 500.
  // Jika konsentrasi melampaui batas atas tabel, tetap dilaporkan 500.
  if (konsentrasi >= batasKonsentrasi[5]) {
    return 500;
  }

  // Interpolasi linear
  for (int i = 0; i < 5; i++) {
    if (konsentrasi <= batasKonsentrasi[i + 1]) {
      float Xa = batasKonsentrasi[i + 1];
      float Xb = batasKonsentrasi[i];

      float Ia = batasISPU[i + 1];
      float Ib = batasISPU[i];

      float ISPU = ((Ia - Ib) / (Xa - Xb)) * (konsentrasi - Xb) + Ib;
      return ISPU;
    }
  }

  return NAN;
}

// =====================================================
// 9. FUNGSI MENENTUKAN KATEGORI ISPU
// =====================================================
String dapatkanKategoriISPU(float nilai) {
  if (isnan(nilai)) {
    return "BELUM TERSEDIA";
  }

  if (nilai <= 50) {
    return "BAIK";
  } else if (nilai <= 100) {
    return "SEDANG";
  } else if (nilai <= 200) {
    return "TIDAK SEHAT";
  } else if (nilai <= 300) {
    return "SANGAT TIDAK SEHAT";
  } else {
    return "BERBAHAYA";
  }
}

// =====================================================
// 9B. RIWAYAT PENELITIAN (FIREBASE /history)
// =====================================================
String epochMsJson() {
  time_t sekarang = time(nullptr);
  // Jika NTP belum tersinkron, kirim null agar tidak menghasilkan 1970
  if (sekarang < 1600000000) return "null";

  char buf[24];
  snprintf(buf, sizeof(buf), "%lu000", (unsigned long)sekarang);
  return String(buf);
}

void resetAgregat() {
  statPM25.reset();
  statPM10.reset();
  statCO.reset();
  statSuhu.reset();
  statKelembapan.reset();
  siklusSampel = 0;
}

String buildHistoryJson() {
  float pm25Avg = statPM25.rataRata();
  float pm10Avg = statPM10.rataRata();
  float coAvg = statCO.rataRata();
  float suhuAvg = statSuhu.rataRata();
  float rhAvg = statKelembapan.rataRata();
  float coUgM3 = coAvg * CO_PPM_KE_UGM3;

  float ispuPM25 = hitungISPU(pm25Avg, ISPU_PM25);
  float ispuPM10 = hitungISPU(pm10Avg, ISPU_PM10);
  float ispuCO = hitungISPU(coUgM3, ISPU_CO);

  float ispuTertinggi = NAN;
  if (!isnan(ispuPM25)) ispuTertinggi = ispuPM25;
  if (!isnan(ispuPM10) && (isnan(ispuTertinggi) || ispuPM10 > ispuTertinggi)) ispuTertinggi = ispuPM10;
  if (!isnan(ispuCO) && (isnan(ispuTertinggi) || ispuCO > ispuTertinggi)) ispuTertinggi = ispuCO;

  String kategori = dapatkanKategoriISPU(ispuTertinggi);

  bool melebihi = false;
  if (!isnan(statPM25.maksimum) && statPM25.maksimum > 500) melebihi = true;
  if (!isnan(statPM10.maksimum) && statPM10.maksimum > 500) melebihi = true;
  if (!isnan(statCO.maksimum) && statCO.maksimum * CO_PPM_KE_UGM3 > 45000) melebihi = true;

  String json = "{";
  json += "\"deviceId\":\"" + String(DEVICE_ID) + "\",";
  json += "\"fw\":\"" + String(FIRMWARE_VERSION) + "\",";
  json += "\"measuredAt\":" + epochMsJson() + ",";
  json += "\"receivedAt\":{\".sv\":\"timestamp\"},";
  json += "\"samples\":" + String(siklusSampel) + ",";

  json += "\"pm25\":" + jsonNumberOrNull(pm25Avg, 2) + ",";
  json += "\"pm25Min\":" + jsonNumberOrNull(statPM25.minimum, 2) + ",";
  json += "\"pm25Max\":" + jsonNumberOrNull(statPM25.maksimum, 2) + ",";

  json += "\"pm10\":" + jsonNumberOrNull(pm10Avg, 2) + ",";
  json += "\"pm10Min\":" + jsonNumberOrNull(statPM10.minimum, 2) + ",";
  json += "\"pm10Max\":" + jsonNumberOrNull(statPM10.maksimum, 2) + ",";

  json += "\"coPpm\":" + jsonNumberOrNull(coAvg, 2) + ",";
  json += "\"coPpmMin\":" + jsonNumberOrNull(statCO.minimum, 2) + ",";
  json += "\"coPpmMax\":" + jsonNumberOrNull(statCO.maksimum, 2) + ",";
  json += "\"coUgM3\":" + jsonNumberOrNull(coUgM3, 1) + ",";

  json += "\"temperature\":" + jsonNumberOrNull(suhuAvg, 2) + ",";
  json += "\"temperatureMin\":" + jsonNumberOrNull(statSuhu.minimum, 2) + ",";
  json += "\"temperatureMax\":" + jsonNumberOrNull(statSuhu.maksimum, 2) + ",";

  json += "\"humidity\":" + jsonNumberOrNull(rhAvg, 2) + ",";
  json += "\"humidityMin\":" + jsonNumberOrNull(statKelembapan.minimum, 2) + ",";
  json += "\"humidityMax\":" + jsonNumberOrNull(statKelembapan.maksimum, 2) + ",";

  json += "\"ispuPm25\":" + jsonNumberOrNull(ispuPM25, 2) + ",";
  json += "\"ispuPm10\":" + jsonNumberOrNull(ispuPM10, 2) + ",";
  json += "\"ispuCo\":" + jsonNumberOrNull(ispuCO, 2) + ",";
  json += "\"ispu\":" + jsonNumberOrNull(ispuTertinggi, 2) + ",";
  json += "\"kategori\":\"" + kategori + "\",";
  json += "\"melebihiBatas\":" + String(melebihi ? "true" : "false") + ",";

  json += "\"rssi\":" + String(WiFi.RSSI()) + ",";
  json += "\"uptimeSec\":" + String((unsigned long)(millis() / 1000)) + ",";
  json += "\"freeHeap\":" + String(ESP.getFreeHeap()) + ",";
  json += "\"pmsOk\":" + String(statPM25.jumlah > 0 ? "true" : "false") + ",";
  json += "\"dhtOk\":" + String(statSuhu.jumlah > 0 ? "true" : "false");
  json += "}";
  return json;
}

void queueRiwayat(const String &json) {
  if (jumlahBufferRiwayat < HISTORY_BUFFER_MAX) {
    bufferRiwayat[jumlahBufferRiwayat++] = json;
  } else {
    // Buffer penuh: buang record tertua, simpan yang terbaru
    for (int i = 1; i < HISTORY_BUFFER_MAX; i++) {
      bufferRiwayat[i - 1] = bufferRiwayat[i];
    }
    bufferRiwayat[HISTORY_BUFFER_MAX - 1] = json;
    Serial.println("Riwayat: buffer penuh, record tertua dibuang.");
  }
}

void flushRiwayat(int maksimal) {
  if (jumlahBufferRiwayat == 0) return;
  if (WiFi.status() != WL_CONNECTED) return;
  if (!FIREBASE_ENABLED) return;

  int terkirim = 0;
  while (jumlahBufferRiwayat > 0 && terkirim < maksimal) {
    String path = String("/history/") + DEVICE_ID + ".json";
    if (!kirimJsonFirebase(path, bufferRiwayat[0], true)) break;

    for (int i = 1; i < jumlahBufferRiwayat; i++) {
      bufferRiwayat[i - 1] = bufferRiwayat[i];
    }
    bufferRiwayat[jumlahBufferRiwayat - 1] = "";
    jumlahBufferRiwayat--;
    terkirim++;
  }

  if (terkirim > 0) {
    Serial.printf("Riwayat: %d record buffer terkirim.\n", terkirim);
  }
}

void kirimRiwayat() {
  flushRiwayat(2);

  String json = buildHistoryJson();
  bool ok = kirimJsonFirebase(String("/history/") + DEVICE_ID + ".json", json, true);

  if (ok) {
    Serial.printf("Riwayat: 1 menit tersimpan (%lu sampel).\n", siklusSampel);
  } else {
    queueRiwayat(json);
    Serial.printf("Riwayat: gagal kirim, masuk buffer (%d).\n", jumlahBufferRiwayat);
  }

  resetAgregat();
}

bool kirimMetadataPerangkat() {
  String json = "{";
  json += "\"deviceId\":\"" + String(DEVICE_ID) + "\",";
  json += "\"nama\":\"ESP32-S3 Monitoring ISPU\",";
  json += "\"lokasi\":\"" + String(STATION_NAME) + "\",";
  json += "\"lat\":" + String(STATION_LAT, 7) + ",";
  json += "\"lng\":" + String(STATION_LNG, 7) + ",";
  json += "\"r0\":" + String(R0, 3) + ",";
  json += "\"rl\":" + String(RL, 2) + ",";
  json += "\"faktorPembagi\":" + String(FAKTOR_PEMBAGI, 2) + ",";
  json += "\"fw\":\"" + String(FIRMWARE_VERSION) + "\",";
  json += "\"intervalRiwayatDetik\":" + String(HISTORY_INTERVAL_MS / 1000);
  json += "}";

  bool ok = kirimJsonFirebase(String("/meta/devices/") + DEVICE_ID + ".json", json, false);
  Serial.printf("Metadata perangkat: %s\n", ok ? "OK" : "gagal");
  return ok;
}

void setupNTP() {
  configTime(WIB_OFFSET_SEC, 0, NTP_SERVER_1, NTP_SERVER_2);
  Serial.println("NTP: sinkronisasi waktu dimulai.");
}

void printWiFiInfo() {
  Serial.print("WiFi terhubung. IP ESP32: ");
  Serial.println(WiFi.localIP());
  Serial.println("Endpoint data: http://" + WiFi.localIP().toString() + "/data");
  Serial.printf("Sinyal WiFi: %d dBm | Channel: %d\n", WiFi.RSSI(), WiFi.channel());
}

const char* namaEnkripsiWiFi(wifi_auth_mode_t mode) {
  switch (mode) {
    case WIFI_AUTH_OPEN: return "OPEN";
    case WIFI_AUTH_WEP: return "WEP";
    case WIFI_AUTH_WPA_PSK: return "WPA";
    case WIFI_AUTH_WPA2_PSK: return "WPA2";
    case WIFI_AUTH_WPA_WPA2_PSK: return "WPA/WPA2";
    case WIFI_AUTH_WPA2_ENTERPRISE: return "WPA2-Enterprise";
    case WIFI_AUTH_WPA3_PSK: return "WPA3";
    case WIFI_AUTH_WPA2_WPA3_PSK: return "WPA2/WPA3";
    default: return "LAINNYA";
  }
}

void pindaiWiFi() {
  Serial.println("Memindai jaringan WiFi 2.4 GHz...");
  int jumlah = WiFi.scanNetworks();
  if (jumlah <= 0) {
    Serial.println("Tidak ada jaringan ditemukan.");
    Serial.println("Cek: antena, daya, dan pastikan router memancarkan 2.4 GHz.");
    return;
  }

  for (int i = 0; i < jumlah; i++) {
    Serial.printf("  %2d. %-32s RSSI=%4d dBm  ch=%2d  %s\n",
                  i + 1,
                  WiFi.SSID(i).c_str(),
                  WiFi.RSSI(i),
                  WiFi.channel(i),
                  namaEnkripsiWiFi(WiFi.encryptionType(i)));
  }
  WiFi.scanDelete();
}

void onWiFiEvent(arduino_event_id_t event, arduino_event_info_t info) {
  if (event == ARDUINO_EVENT_WIFI_STA_CONNECTED) {
    Serial.println("WiFi: terhubung ke access point.");
  } else if (event == ARDUINO_EVENT_WIFI_STA_GOT_IP) {
    Serial.print("WiFi: IP didapat = ");
    Serial.println(WiFi.localIP());
  } else if (event == ARDUINO_EVENT_WIFI_STA_DISCONNECTED) {
    wifi_err_reason_t alasan = (wifi_err_reason_t)info.wifi_sta_disconnected.reason;
    Serial.printf("WiFi: terputus, reason=%d (%s)\n",
                  (int)alasan, WiFi.disconnectReasonName(alasan));
  }
}

void connectWiFi() {
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);  // matikan power save agar koneksi lebih stabil
  WiFi.setAutoReconnect(true);
  WiFi.persistent(false);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  Serial.println("Menghubungkan ke WiFi (SSID: " + String(WIFI_SSID) + ")");
  Serial.print("Status");

  unsigned long start = millis();
  unsigned long statusTerakhir = 0;
  while (WiFi.status() != WL_CONNECTED) {
    delay(500);
    Serial.print(".");

    if (millis() - statusTerakhir >= 2000) {
      statusTerakhir = millis();
      Serial.printf(" [status=%d]", WiFi.status());
    }

    if (millis() - start > 30000) {
      Serial.println("\nGagal terhubung WiFi (timeout 30 detik).");
      Serial.printf("Status akhir: %d\n", WiFi.status());
      pindaiWiFi();
      Serial.println("Akan mencoba ulang otomatis di background.");
      Serial.println("Pastikan: SSID/password benar, 2.4 GHz, WPA2, channel 1-11, sinyal kuat.");
      return;
    }
  }
  Serial.println();
  printWiFiInfo();
}

// =====================================================
// 10. SETUP
// =====================================================
void setup() {
  Serial.begin(115200);
  delay(1000);

  Serial.println("======================================");
  Serial.println(" SISTEM MONITORING KUALITAS UDARA");
  Serial.println(" ESP32-S3 + MEDIAN FILTER + MQ7 PPM");
  Serial.println(" + WiFi WebServer /data (JSON)");
  Serial.println("======================================");

  // Inisialisasi DHT22
  dht.begin();

  // Inisialisasi PMS5003 (Hardware Serial2)
  Serial2.begin(9600, SERIAL_8N1, PMS_RX, PMS_TX);

  // Inisialisasi MQ-7
  pinMode(MQ7_PIN, INPUT);
  analogReadResolution(12);
  analogSetPinAttenuation(MQ7_PIN, ADC_11db);

  Serial.println("Inisialisasi sensor selesai.");
  delay(100);

  WiFi.onEvent(onWiFiEvent);
  Serial.println("Memulai koneksi WiFi...");
  connectWiFi();

  setupNTP();
  lastHistoryMs = millis();

  server.on("/", HTTP_GET, handleRoot);
  server.on("/data", HTTP_GET, handleData);
  server.on("/data", HTTP_OPTIONS, handleOptions);
  server.begin();
  Serial.println("WebServer aktif (endpoint /data).");
}

void printMedianFilterResult(const char* label, const MedianFilter &filter, float rawValue, float filteredValue, const char* unit, int rawDigits = 2) {
  Serial.printf("%-11s | Raw: ", label);
  if (isnan(rawValue) || isinf(rawValue)) {
    Serial.print("N/A");
  } else {
    Serial.print(rawValue, rawDigits);
  }

  Serial.printf(" | Sampel (%d/%d): [", filter.count, WINDOW_SIZE);
  int start = (filter.count < WINDOW_SIZE) ? 0 : filter.index;
  for (int i = 0; i < filter.count; i++) {
    int idx = (start + i) % WINDOW_SIZE;
    Serial.print(filter.samples[idx], rawDigits);
    if (i < filter.count - 1) Serial.print(", ");
  }

  float sorted[WINDOW_SIZE];
  urutkanSampel(filter, sorted);
  Serial.print("] | Sorted: [");
  for (int i = 0; i < filter.count; i++) {
    Serial.print(sorted[i], rawDigits);
    if (i < filter.count - 1) Serial.print(", ");
  }
  Serial.print("] | Median: ");

  if (isnan(filteredValue) || isinf(filteredValue)) {
    Serial.println("Belum tersedia");
  } else {
    Serial.print(filteredValue, 2);
    if (unit && unit[0] != '\0') {
      Serial.print(" ");
      Serial.print(unit);
    }
    Serial.println();
  }
}

// =====================================================
// 11. BACA SENSOR & UPDATE DATA
// =====================================================
void sampleSensors() {
  // ---------------------------------------------------
  // A. PEMBACAAN SENSOR DHT22
  // ---------------------------------------------------
  float suhuRaw = dht.readTemperature();
  float kelembabanRaw = dht.readHumidity();

  if (!isnan(suhuRaw) && !isnan(kelembabanRaw)) {
    tambahSampel(filterSuhu, suhuRaw);
    tambahSampel(filterKelembaban, kelembabanRaw);
    latest.hasDht = true;
  }

  // ---------------------------------------------------
  // B. PEMBACAAN SENSOR MQ-7 & PERHITUNGAN PPM
  // ---------------------------------------------------
  int mq7Raw = analogRead(MQ7_PIN);
  float teganganPin_mV = analogReadMilliVolts(MQ7_PIN);
  float teganganAO_mV = teganganPin_mV * FAKTOR_PEMBAGI;

  tambahSampel(filterMQ7, (float)mq7Raw);
  float mq7Filtered = medianFilter(filterMQ7);

  // Perhitungan PPM CO
  float coPPM = hitungPPM_MQ7(teganganAO_mV);

  // ---------------------------------------------------
  // C. PEMBACAAN SENSOR PMS5003
  // ---------------------------------------------------
  bool pmsReady = pms.readUntil(data, 2000);
  float pm25Raw = NAN;
  float pm10Raw = NAN;

  if (pmsReady) {
    pm25Raw = data.PM_AE_UG_2_5;
    pm10Raw = data.PM_AE_UG_10_0;
    tambahSampel(filterPM25, pm25Raw);
    tambahSampel(filterPM10, pm10Raw);
    latest.hasPms = true;
  }

  // ---------------------------------------------------
  // D. HASIL MEDIAN FILTER
  // ---------------------------------------------------
  float pm25Filtered = medianFilter(filterPM25);
  float pm10Filtered = medianFilter(filterPM10);
  float suhuFiltered = medianFilter(filterSuhu);
  float kelembabanFiltered = medianFilter(filterKelembaban);

  // Akumulasi untuk riwayat 1 menit
  statPM25.tambah(pm25Filtered);
  statPM10.tambah(pm10Filtered);
  statCO.tambah(coPPM);
  statSuhu.tambah(suhuFiltered);
  statKelembapan.tambah(kelembabanFiltered);
  siklusSampel++;

  // ---------------------------------------------------
  // E. PERHITUNGAN NILAI ISPU
  // ---------------------------------------------------
  // CO dari MQ-7 masih dalam ppm, dikonversi ke ug/m3
  // agar sesuai tabel batas ambien ISPU (Permen LHK 14/2020).
  float coUgM3 = coPPM * CO_PPM_KE_UGM3;

  float ispuPM25 = hitungISPU(pm25Filtered, ISPU_PM25);
  float ispuPM10 = hitungISPU(pm10Filtered, ISPU_PM10);
  float ispuCO   = hitungISPU(coUgM3, ISPU_CO);

  // Tandai jika ada konsentrasi yang melampaui batas atas tabel ISPU.
  // Nilai tetap 500, tetapi web dapat menampilkan label ">500".
  bool melebihiBatas = false;
  if (!isnan(pm25Filtered) && pm25Filtered > 500) melebihiBatas = true;
  if (!isnan(pm10Filtered) && pm10Filtered > 500) melebihiBatas = true;
  if (!isnan(coUgM3) && coUgM3 > 45000) melebihiBatas = true;

  // Nilai ISPU tertinggi dari ketiga parameter
  float ispuTertinggi = NAN;

  if (!isnan(ispuPM25)) {
    ispuTertinggi = ispuPM25;
  }

  if (!isnan(ispuPM10)) {
    if (isnan(ispuTertinggi) || ispuPM10 > ispuTertinggi) {
      ispuTertinggi = ispuPM10;
    }
  }

  if (!isnan(ispuCO)) {
    if (isnan(ispuTertinggi) || ispuCO > ispuTertinggi) {
      ispuTertinggi = ispuCO;
    }
  }

  String kategoriUdara = dapatkanKategoriISPU(ispuTertinggi);

  // Simpan ke struct untuk /data
  latest.pm25 = pm25Filtered;
  latest.pm10 = pm10Filtered;
  latest.adcRaw = mq7Raw;
  latest.adcFiltered = mq7Filtered;
  latest.voltageMv = teganganAO_mV;
  latest.coPpm = coPPM;
  latest.suhu = suhuFiltered;
  latest.kelembapan = kelembabanFiltered;
  latest.ispuPm25 = ispuPM25;
  latest.ispuPm10 = ispuPM10;
  latest.ispuCo = ispuCO;
  latest.ispuTertinggi = ispuTertinggi;
  latest.ispuMelebihiBatas = melebihiBatas;
  latest.kategori = kategoriUdara;

  // ---------------------------------------------------
  // F. OUTPUT SERIAL MONITOR (format lama)
  // ---------------------------------------------------
  Serial.println("\n========== MONITORING KUALITAS UDARA ==========");

  // Output PMS5003
  Serial.println("[DATA PMS5003]");
  if (!isnan(pm25Filtered)) {
    Serial.printf("PM2.5              : %.2f ug/m3\n", pm25Filtered);
  } else {
    Serial.println("PM2.5              : Data belum tersedia.");
  }

  if (!isnan(pm10Filtered)) {
    Serial.printf("PM10               : %.2f ug/m3\n", pm10Filtered);
  } else {
    Serial.println("PM10               : Data belum tersedia.");
  }

  // Output MQ-7
  Serial.println("\n[DATA MQ-7]");
  Serial.printf("ADC Raw            : %d\n", mq7Raw);
  Serial.printf("ADC Filtered       : %.2f\n", mq7Filtered);
  Serial.printf("Tegangan AO        : %.2f mV\n", teganganAO_mV);
  Serial.printf("Konsentrasi CO     : %.2f ppm (%.0f ug/m3)\n", coPPM, coUgM3);

  // Output DHT22
  Serial.println("\n[DATA DHT22]");
  if (!isnan(suhuFiltered)) {
    Serial.printf("Suhu               : %.2f °C\n", suhuFiltered);
    Serial.printf("Kelembapan         : %.2f %%\n", kelembabanFiltered);
  } else {
    Serial.println("Data belum tersedia.");
  }

  // Output Hasil Median Filter (Raw, Window Sampel, dan Nilai Median)
  Serial.printf("\n[HASIL MEDIAN FILTER (Window = %d)]\n", WINDOW_SIZE);
  printMedianFilterResult("PM2.5", filterPM25, pm25Raw, pm25Filtered, "ug/m3", 2);
  printMedianFilterResult("PM10", filterPM10, pm10Raw, pm10Filtered, "ug/m3", 2);
  printMedianFilterResult("MQ-7 ADC", filterMQ7, (float)mq7Raw, mq7Filtered, "", 0);
  printMedianFilterResult("Suhu", filterSuhu, suhuRaw, suhuFiltered, "°C", 2);
  printMedianFilterResult("Kelembapan", filterKelembaban, kelembabanRaw, kelembabanFiltered, "%", 2);

  // Output ISPU
  Serial.println("\n[HASIL ISPU]");
  if (!isnan(ispuPM25)) {
    Serial.printf("ISPU PM2.5         : %.2f\n", ispuPM25);
  }
  if (!isnan(ispuPM10)) {
    Serial.printf("ISPU PM10          : %.2f\n", ispuPM10);
  }
  if (!isnan(ispuCO)) {
    Serial.printf("ISPU CO            : %.2f\n", ispuCO);
  }
  if (!isnan(ispuTertinggi)) {
    Serial.printf("ISPU Tertinggi     : %.2f\n", ispuTertinggi);
    Serial.printf("Kategori Udara     : %s\n", kategoriUdara.c_str());
    Serial.printf("Melebihi batas     : %s\n", melebihiBatas ? "YA (nilai sebenarnya > 500)" : "TIDAK");
  } else {
    Serial.println("ISPU belum dapat dihitung.");
  }

  Serial.println("===============================================");

  // Output JSON satu baris (opsional, berguna untuk jembatan serial/USB)
  Serial.print("JSON:");
  Serial.println(buildJsonPayload(false));

  // Kirim ke Firebase Realtime Database agar web bisa live
  sendToFirebase(buildJsonPayload(true));
}

// =====================================================
// 12. LOOP UTAMA
// =====================================================
void loop() {
  server.handleClient();

  // Coba reconnect WiFi berkala jika terputus/gagal awal
  static unsigned long lastWifiRetry = 0;
  static bool wasConnected = false;
  bool connected = (WiFi.status() == WL_CONNECTED);
  if (connected && !wasConnected) {
    printWiFiInfo();
  }
  if (!connected && millis() - lastWifiRetry > 10000) {
    lastWifiRetry = millis();
    Serial.println("WiFi belum terhubung, mencoba reconnect...");
    WiFi.disconnect();
    WiFi.begin(WIFI_SSID, WIFI_PASS);
  }
  wasConnected = connected;

  unsigned long now = millis();
  if (now - lastSampleMs >= SAMPLE_INTERVAL_MS) {
    lastSampleMs = now;
    sampleSensors();
  }

  // Kirim metadata perangkat sekali (atau ulangi tiap 30 detik bila gagal)
  static bool metadataTerkirim = false;
  static unsigned long lastMetadataMs = 0;
  if (connected && !metadataTerkirim && millis() - lastMetadataMs > 30000) {
    lastMetadataMs = millis();
    metadataTerkirim = kirimMetadataPerangkat();
  }

  // Kirim agregat riwayat setiap 1 menit
  if (millis() - lastHistoryMs >= HISTORY_INTERVAL_MS) {
    lastHistoryMs = millis();
    kirimRiwayat();
  }

  // Coba kirim ulang buffer riwayat yang tertunda
  static unsigned long lastRetryRiwayat = 0;
  if (millis() - lastRetryRiwayat >= 30000) {
    lastRetryRiwayat = millis();
    flushRiwayat(2);
  }
}
