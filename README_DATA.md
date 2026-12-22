# Panduan Pengambilan Data Penelitian

Dokumen ini menjelaskan alur penyimpanan data, ekspor, dan analisis untuk
monitoring kualitas udara berbasis ESP32-S3 + ISPU.

## 1. Arsitektur data

```text
ESP32-S3
  ├─ setiap 2 detik  → PUT  /latest        → dashboard real-time
  └─ setiap 1 menit  → POST /history/{id}  → data penelitian
                              │
                              ├─ export_history.py  → CSV
                              └─ analisis_ispu.py   → ringkasan ISPU
```

Data pada `/latest` akan selalu tertimpa. Data penelitian **wajib** diambil dari
`/history`, bukan dari `/latest`.

## 2. Path Firebase Realtime Database

| Path | Isi |
|---|---|
| `/latest` | Data terakhir untuk dashboard |
| `/history/{deviceId}` | Riwayat agregat 1 menit |
| `/meta/devices/{deviceId}` | Metadata alat, lokasi, dan kalibrasi |

`deviceId` default: `esp32-untan-01` (ubah di `monitoring_ispu_wifi.ino`).

Dashboard web membaca `/latest` untuk angka real-time dan `/history` untuk grafik
tren. Jika `DEVICE_ID` diganti di firmware, ubah juga di `app.js`:

```js
const HISTORY_DEVICE_ID = "esp32-untan-01";
```

## 3. Konfigurasi firmware

Di bagian atas `monitoring_ispu_wifi.ino`:

```cpp
const char* DEVICE_ID = "esp32-untan-01";
const char* FIRMWARE_VERSION = "2.1.0";
const char* STATION_NAME = "Jl. Parit H. Muksin II";
const unsigned long HISTORY_INTERVAL_MS = 60000UL;
```

Firmware akan:

- menyinkronkan waktu lewat NTP (WIB),
- mengakumulasi sampel 2 detik selama 1 menit,
- mengirim rata-rata/min/max ke `/history`,
- menyimpan sementara di RAM bila pengiriman gagal (maks. 10 record),
- mengirim metadata alat ke `/meta/devices`.

## 4. Struktur satu record history

| Field | Keterangan |
|---|---|
| `deviceId` | ID perangkat |
| `fw` | Versi firmware |
| `measuredAt` | Waktu pengukuran (epoch ms, dari NTP) |
| `receivedAt` | Waktu diterima server Firebase (epoch ms) |
| `samples` | Jumlah siklus sampel dalam 1 menit |
| `pm25`, `pm25Min`, `pm25Max` | PM2.5 (µg/m³) |
| `pm10`, `pm10Min`, `pm10Max` | PM10 (µg/m³) |
| `coPpm`, `coPpmMin`, `coPpmMax` | CO (ppm) |
| `coUgM3` | CO (µg/m³) |
| `temperature`, `temperatureMin`, `temperatureMax` | Suhu (°C) |
| `humidity`, `humidityMin`, `humidityMax` | Kelembapan (%) |
| `ispuPm25`, `ispuPm10`, `ispuCo` | ISPU per polutan |
| `ispu` | ISPU tertinggi |
| `kategori` | Kategori ISPU |
| `melebihiBatas` | `true` bila ada konsentrasi di atas batas tabel |
| `rssi`, `uptimeSec`, `freeHeap` | Diagnostik perangkat |
| `pmsOk`, `dhtOk` | Status validitas sensor |

## 5. Ekspor ke CSV

Instal dependensi:

```bash
python -m pip install -r requirements.txt
```

Jalankan:

```bash
python export_history.py
```

Hasil:

- `data_historis.csv` — data siap analisis
- `data_historis_raw.json` — backup JSON mentah

Opsi lain:

```bash
python export_history.py --device esp32-untan-01 --out data_historis.csv
python export_history.py --auth "TOKEN_FIREBASE"

# Bangun ulang CSV dari JSON mentah yang sudah tersimpan (tanpa internet)
python export_history.py --from-raw data_historis_raw.json --out data_historis.csv
```

### Cara membaca CSV

Kolom waktu sengaja diletakkan paling depan:

| Kolom | Arti |
|---|---|
| `waktu_wib` | Waktu pengukuran dari jam alat (NTP), zona WIB. **Pakai ini untuk analisis.** |
| `waktu_utc` | Sama, dalam UTC |
| `diterima_wib` | Waktu server Firebase menerima data (WIB). Selisihnya dengan `waktu_wib` menunjukkan keterlambatan jaringan |
| `diterima_utc` | Sama, dalam UTC |

Satu baris = satu agregat **1 menit**. Kolom angka tanpa akhiran `Min`/`Max`
adalah rata-rata 1 menit dari 30 sampel (interval 2 detik).

| Kelompok | Kolom | Satuan |
|---|---|---|
| Identitas | `deviceId`, `fw`, `samples` | — |
| Partikulat | `pm25`, `pm10` (+`Min`, `Max`) | µg/m³ |
| Gas | `coPpm` (+`Min`, `Max`), `coUgM3` | ppm, µg/m³ |
| Suhu & RH | `temperature`, `humidity` (+`Min`, `Max`) | °C, % |
| ISPU | `ispuPm25`, `ispuPm10`, `ispuCo`, `ispu`, `kategori`, `melebihiBatas` | indeks |
| Diagnostik | `rssi`, `uptimeSec`, `freeHeap`, `pmsOk`, `dhtOk` | — |
| Mentah | `firebaseKey`, `measuredAt`, `receivedAt` | epoch ms |

## 6. Analisis ISPU

```bash
python analisis_ispu.py --csv data_historis.csv
```

Hasil: `ringkasan_ispu.csv`, berisi rata-rata harian PM2.5, PM10, CO, suhu,
kelembapan, ISPU per polutan, ISPU tertinggi, kategori, polutan dominan, dan
persentase cakupan data.

Analisis per jam:

```bash
python analisis_ispu.py --csv data_historis.csv --freq 1h --out ringkasan_per_jam.csv
```

## 7. Catatan metodologi

- **ISPU resmi menggunakan rata-rata 24 jam.** Nilai ISPU pada dashboard dan
  record history adalah estimasi dari data 1 menit, bukan ISPU resmi.
- Gunakan `analisis_ispu.py` untuk menghitung ISPU dari rata-rata harian.
- Zona waktu analisis: `Asia/Jakarta` (WIB, UTC+7).
- Simpan JSON mentah dan CSV bersih secara terpisah; jangan mengubah data mentah.
- Catat tanggal kalibrasi `R0`, versi firmware, dan lokasi alat di laporan.
- Lakukan uji coba 1–2 hari sebelum periode pengambilan data yang sebenarnya.
- Backup data minimal mingguan ke penyimpanan terpisah.

## 8. Jika data tidak muncul

1. Cek Serial Monitor: pastikan ada log `Riwayat: 1 menit tersimpan`.
2. Cek Firebase Console di `/history/{deviceId}`.
3. Pastikan `FIREBASE_ENABLED = true` dan WiFi terhubung.
4. Jika memakai Firebase Rules, pastikan `FIREBASE_AUTH` diisi token yang valid.
5. Cek sinkronisasi NTP; jika `measuredAt` bernilai `null`, waktu belum tersinkron.

## 9. Reset data setelah kalibrasi

Data sebelum alat dikalibrasi tidak boleh dicampur dengan data penelitian.
`reset_history.py` membaca isi Firebase terlebih dahulu, menampilkan ringkasannya,
lalu (setelah `--hapus`) mengarsipkan data lama ke folder `arsip/` sebelum
menghapus node yang diminta.

Lihat status tanpa mengubah apa pun (dry-run):

```bash
python reset_history.py
```

Arsipkan lalu hapus `/history` saja (paling aman; rekomendasi):

```bash
python reset_history.py --hapus
```

Hapus juga metadata alat dan data dashboard:

```bash
python reset_history.py --hapus --hapus-meta --hapus-latest
```

Opsi `--device`, `--auth "TOKEN_FIREBASE"`, dan `--arsip-dir` tersedia bila
diperlukan. Jika Firebase Rules menolak penghapusan, gunakan Firebase Console:
buka node `/history/esp32-untan-01`, lalu hapus node tersebut secara manual.

Catatan:

- Data baru akan masuk mulai menit berikutnya setelah `/history` kosong.
- Perangkat ESP32 tidak perlu di-reset; buffer RAM hanya menyimpan record yang
  belum terkirim dan hilang saat perangkat dimatikan.
- Arsip di folder `arsip/sebelum-reset-*/` bisa diubah menjadi CSV kapan saja:

```bash
python export_history.py --from-raw "arsip/sebelum-reset-YYYYMMDD-HHMMSS/history_esp32-untan-01.json" --out arsip_lama.csv
```

- Setelah reset, jalankan `python export_history.py` dan `python analisis_ispu.py`
  ulang agar data yang dianalisis hanya berisi data pasca-kalibrasi.
- Catat tanggal/waktu reset sebagai tanggal mulai data penelitian di laporan.
