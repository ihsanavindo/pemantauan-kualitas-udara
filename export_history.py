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
    args = parser.parse_args()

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

    Path(args.raw_out).write_text(
        json.dumps(data, indent=2, ensure_ascii=False),
        encoding="utf-8",
    )

    df = flatten_history(data)
    if df.empty:
        print("Data history kosong atau formatnya tidak dikenali.", file=sys.stderr)
        return 1

    if "receivedAt_utc" in df.columns:
        df = df.sort_values("receivedAt_utc").reset_index(drop=True)

    df.to_csv(args.out, index=False)
    print(f"{len(df)} record -> {args.out}")
    print(f"JSON mentah -> {args.raw_out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
