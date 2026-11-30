#!/usr/bin/env python3
"""
Ringkasan ISPU dari CSV hasil export_history.py.

Contoh:
    python analisis_ispu.py --csv data_historis.csv
    python analisis_ispu.py --csv data_historis.csv --freq 1h

Catatan:
- ISPU resmi Permen LHK 14/2020 menggunakan rata-rata 24 jam.
- Script ini menghitung ISPU dari rata-rata periode (default harian).
- Nilai ISPU dibatasi maksimum 500.
"""

from __future__ import annotations

import argparse
import sys
from datetime import timedelta, timezone

import pandas as pd

CO_PPM_KE_UGM3 = 1145.6
WIB = timezone(timedelta(hours=7), name="WIB")

BATAS_KONSENTRASI = {
    "pm25": [0, 15.5, 55.4, 150.4, 250.4, 500],
    "pm10": [0, 50, 150, 350, 420, 500],
    "co": [0, 4000, 8000, 15000, 30000, 45000],
}
BATAS_ISPU = [0, 50, 100, 200, 300, 500]


def hitung_ispu(konsentrasi: float, parameter: str) -> float:
    """ISPU interpolasi linear sesuai Permen LHK 14/2020."""
    if pd.isna(konsentrasi) or konsentrasi < 0:
        return float("nan")

    batas = BATAS_KONSENTRASI[parameter]
    if konsentrasi >= batas[-1]:
        return 500.0

    for i in range(5):
        if konsentrasi <= batas[i + 1]:
            xa, xb = batas[i + 1], batas[i]
            ia, ib = BATAS_ISPU[i + 1], BATAS_ISPU[i]
            return ((ia - ib) / (xa - xb)) * (konsentrasi - xb) + ib

    return float("nan")


def kategori_ispu(nilai: float) -> str:
    if pd.isna(nilai):
        return "BELUM TERSEDIA"
    if nilai <= 50:
        return "BAIK"
    if nilai <= 100:
        return "SEDANG"
    if nilai <= 200:
        return "TIDAK SEHAT"
    if nilai <= 300:
        return "SANGAT TIDAK SEHAT"
    return "BERBAHAYA"


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Hitung ringkasan ISPU harian/per jam dari CSV history."
    )
    parser.add_argument("--csv", default="data_historis.csv", help="CSV hasil export")
    parser.add_argument(
        "--out", default="ringkasan_ispu.csv", help="CSV ringkasan keluaran"
    )
    parser.add_argument(
        "--freq",
        default="1D",
        help="Periode agregasi: 1D (harian) atau 1h (per jam)",
    )
    args = parser.parse_args()

    try:
        df = pd.read_csv(args.csv)
    except FileNotFoundError:
        print(f"File tidak ditemukan: {args.csv}", file=sys.stderr)
        return 1

    # Prioritaskan waktu pengukuran dari alat (WIB), bukan waktu diterima server.
    for kandidat in ("waktu_wib", "waktu_utc", "receivedAt_wib", "receivedAt_utc"):
        if kandidat in df.columns:
            time_col = kandidat
            break
    else:
        print(
            "Kolom waktu tidak ditemukan. Jalankan export_history.py terlebih dahulu.",
            file=sys.stderr,
        )
        return 1

    df[time_col] = pd.to_datetime(df[time_col], errors="coerce", utc=True)
    df = df.dropna(subset=[time_col]).set_index(time_col).sort_index()
    df.index = df.index.tz_convert(WIB)

    for column in ("pm25", "pm10", "coPpm", "temperature", "humidity"):
        if column in df.columns:
            df[column] = pd.to_numeric(df[column], errors="coerce")

    df["coUgM3"] = df["coPpm"] * CO_PPM_KE_UGM3

    grouped = df.resample(args.freq)
    ringkasan = pd.DataFrame(
        {
            "pm25_rata_rata": grouped["pm25"].mean(),
            "pm10_rata_rata": grouped["pm10"].mean(),
            "coPpm_rata_rata": grouped["coPpm"].mean(),
            "suhu_rata_rata": grouped["temperature"].mean(),
            "kelembapan_rata_rata": grouped["humidity"].mean(),
            "jumlah_record": grouped["pm25"].count(),
        }
    )
    ringkasan["coUgM3_rata_rata"] = ringkasan["coPpm_rata_rata"] * CO_PPM_KE_UGM3

    for parameter, kolom in (
        ("pm25", "pm25_rata_rata"),
        ("pm10", "pm10_rata_rata"),
        ("co", "coUgM3_rata_rata"),
    ):
        ringkasan[f"ispu_{parameter}"] = ringkasan[kolom].apply(
            lambda nilai, p=parameter: hitung_ispu(nilai, p)
        )

    kolom_ispu = ["ispu_pm25", "ispu_pm10", "ispu_co"]
    ringkasan["ispu"] = ringkasan[kolom_ispu].max(axis=1, skipna=True)
    ringkasan["kategori"] = ringkasan["ispu"].apply(kategori_ispu)
    ringkasan["polutan_dominan"] = (
        ringkasan[kolom_ispu]
        .idxmax(axis=1)
        .str.replace("ispu_", "", regex=False)
    )

    # Bulatkan agar CSV lebih mudah dibaca
    kolom_bulat = [
        "pm25_rata_rata",
        "pm10_rata_rata",
        "coPpm_rata_rata",
        "suhu_rata_rata",
        "kelembapan_rata_rata",
    ]
    ringkasan[kolom_bulat] = ringkasan[kolom_bulat].round(2)
    ringkasan["coUgM3_rata_rata"] = ringkasan["coUgM3_rata_rata"].round(1)
    ringkasan[kolom_ispu] = ringkasan[kolom_ispu].round(2)
    ringkasan["ispu"] = ringkasan["ispu"].round(2)

    if args.freq.upper().endswith("D"):
        ringkasan["cakupan_persen"] = (
            ringkasan["jumlah_record"] / 1440 * 100
        ).round(1)
    else:
        ringkasan["cakupan_persen"] = (
            ringkasan["jumlah_record"] / 60 * 100
        ).round(1)

    ringkasan.to_csv(args.out, index_label="periode")
    print(f"Ringkasan -> {args.out} ({len(ringkasan)} baris)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
