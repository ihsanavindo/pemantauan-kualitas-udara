#!/usr/bin/env python3
"""
Export riwayat Firebase Realtime Database ke CSV.

Contoh pemakaian:
    python export_history.py
    python export_history.py --device esp32-untan-01 --out data_historis.csv
    python export_history.py --auth "TOKEN" --raw-out data_mentah.json

Data diambil dari path:
    /history/{device}
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import timedelta, timezone
from pathlib import Path

import pandas as pd
import requests

DEFAULT_HOST = (
    "https://monitoring-kualitas-udar-cffd5-default-rtdb."
    "asia-southeast1.firebasedatabase.app"
)
DEFAULT_DEVICE = "esp32-untan-01"
WIB = timezone(timedelta(hours=7), name="WIB")


def fetch_history(host: str, device: str, auth: str | None, timeout: int) -> dict:
    url = f"{host.rstrip('/')}/history/{device}.json"
    params = {"auth": auth} if auth else None
    response = requests.get(url, params=params, timeout=timeout)
    response.raise_for_status()
    data = response.json()
    return data if isinstance(data, dict) else {}


# Urutan kolom yang enak dibaca: waktu di depan, lalu data, lalu diagnostik.
URUTAN_KOLOM = [
    # waktu
    "waktu_wib",
    "waktu_utc",
    "diterima_wib",
    "diterima_utc",
    # identitas
    "deviceId",
    "fw",
    "samples",
    # partikulat
    "pm25",
    "pm25Min",
    "pm25Max",
    "pm10",
    "pm10Min",
    "pm10Max",
    # gas
    "coPpm",
    "coPpmMin",
    "coPpmMax",
    "coUgM3",
    # suhu & kelembapan
    "temperature",
    "temperatureMin",
    "temperatureMax",
    "humidity",
    "humidityMin",
    "humidityMax",
    # hasil ISPU
    "ispuPm25",
    "ispuPm10",
    "ispuCo",
    "ispu",
    "kategori",
    "melebihiBatas",
    # diagnostik
    "rssi",
    "uptimeSec",
    "freeHeap",
    "pmsOk",
    "dhtOk",
    # mentah
    "firebaseKey",
    "measuredAt",
    "receivedAt",
]

# Jumlah desimal agar CSV tidak penuh angka panjang.
DESIMAL = {
    "pm25": 2,
    "pm25Min": 2,
    "pm25Max": 2,
    "pm10": 2,
    "pm10Min": 2,
    "pm10Max": 2,
    "coPpm": 3,
    "coPpmMin": 3,
    "coPpmMax": 3,
    "coUgM3": 1,
    "temperature": 2,
    "temperatureMin": 2,
    "temperatureMax": 2,
    "humidity": 2,
    "humidityMin": 2,
    "humidityMax": 2,
    "ispuPm25": 2,
    "ispuPm10": 2,
    "ispuCo": 2,
    "ispu": 2,
}


def flatten_history(data: dict) -> pd.DataFrame:
    rows: list[dict] = []
    for key, record in data.items():
        if not isinstance(record, dict):
            continue
        row = dict(record)
        row["firebaseKey"] = key
        rows.append(row)

    if not rows:
        return pd.DataFrame()

    df = pd.DataFrame(rows)

    # Firebase menyimpan timestamp dalam milidetik (epoch UTC).
    for column in ("measuredAt", "receivedAt"):
        if column not in df.columns:
            continue
        dt = pd.to_datetime(df[column], unit="ms", utc=True, errors="coerce")
        df[f"{column}_utc"] = dt
        df[f"{column}_wib"] = dt.dt.tz_convert(WIB)

    # Alias nama kolom waktu agar langsung terbaca saat dibuka di Excel.
    rename = {
        "measuredAt_wib": "waktu_wib",
        "measuredAt_utc": "waktu_utc",
        "receivedAt_wib": "diterima_wib",
        "receivedAt_utc": "diterima_utc",
    }
    df = df.rename(columns={k: v for k, v in rename.items() if k in df.columns})

    # Urutkan kolom: waktu di depan, sisanya mengikuti URUTAN_KOLOM.
    depan = [c for c in URUTAN_KOLOM if c in df.columns]
    sisa = [c for c in df.columns if c not in depan]
    df = df[depan + sisa]

    # Bulatkan angka supaya CSV ringkas.
    for kolom, digit in DESIMAL.items():
        if kolom in df.columns:
            df[kolom] = pd.to_numeric(df[kolom], errors="coerce").round(digit)

    return df


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Export riwayat Firebase RTDB ke CSV untuk analisis skripsi."
    )
    parser.add_argument("--host", default=DEFAULT_HOST, help="URL Firebase RTDB")
    parser.add_argument("--device", default=DEFAULT_DEVICE, help="ID perangkat")
    parser.add_argument("--auth", default=None, help="Token Firebase (opsional)")
    parser.add_argument("--out", default="data_historis.csv", help="File CSV keluaran")
    parser.add_argument(
        "--raw-out",
        default="data_historis_raw.json",
        help="File JSON mentah (backup)",
    )
    parser.add_argument("--timeout", type=int, default=60, help="Timeout HTTP (detik)")
    parser.add_argument(
        "--from-raw",
        default=None,
        help="Bangun ulang CSV dari file JSON mentah (tanpa akses internet)",
    )
    args = parser.parse_args()

    if args.from_raw:
        try:
            data = json.loads(Path(args.from_raw).read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            print(f"Gagal membaca {args.from_raw}: {exc}", file=sys.stderr)
            return 1
        if not isinstance(data, dict):
            print("Isi JSON mentah bukan objek.", file=sys.stderr)
            return 1
    else:
        try:
            data = fetch_history(args.host, args.device, args.auth, args.timeout)
        except requests.RequestException as exc:
            print(f"Gagal mengambil data: {exc}", file=sys.stderr)
            return 1

    if not data:
        print(
            "Tidak ada data di /history. Pastikan firmware sudah mengirim riwayat.",
            file=sys.stderr,
        )
        return 1

    if not args.from_raw:
        Path(args.raw_out).write_text(
            json.dumps(data, indent=2, ensure_ascii=False),
            encoding="utf-8",
        )

    df = flatten_history(data)
    if df.empty:
        print("Data history kosong atau formatnya tidak dikenali.", file=sys.stderr)
        return 1

    if "waktu_utc" in df.columns:
        df = df.sort_values("waktu_utc").reset_index(drop=True)

    df.to_csv(args.out, index=False)
    print(f"{len(df)} record -> {args.out}")
    if not args.from_raw:
        print(f"JSON mentah -> {args.raw_out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
