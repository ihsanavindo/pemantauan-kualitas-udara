#!/usr/bin/env python3
"""
Arsipkan lalu reset data Firebase (mis. setelah alat dikalibrasi ulang).

Default hanya menampilkan isi yang akan dihapus (tidak mengubah apa pun):
    python reset_history.py

Arsipkan ke folder arsip/sebelum-reset-YYYYMMDD-HHMMSS/ lalu hapus /history:
    python reset_history.py --hapus

Opsi lain:
    python reset_history.py --device esp32-untan-01
    python reset_history.py --hapus --hapus-meta      # ikut hapus metadata alat
    python reset_history.py --hapus --hapus-latest    # ikut hapus /latest
    python reset_history.py --hapus --auth "TOKEN_FIREBASE"

Catatan:
- Penghapusan TIDAK bisa dibatalkan. Karena itu data selalu dicadangkan
  lebih dulu ke folder arsip sebelum dihapus.
- File di folder arsip memakai format yang sama dengan /history, sehingga
  bisa diubah ke CSV dengan:
      python export_history.py --from-raw "arsip/.../history_esp32-untan-01.json"
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import requests

DEFAULT_HOST = (
    "https://monitoring-kualitas-udar-cffd5-default-rtdb."
    "asia-southeast1.firebasedatabase.app"
)
DEFAULT_DEVICE = "esp32-untan-01"
WIB = timezone(timedelta(hours=7), name="WIB")


def path_url(host: str, path: str, auth: str | None) -> tuple[str, dict | None]:
    url = f"{host.rstrip('/')}/{path.strip('/')}.json"
    params = {"auth": auth} if auth else None
    return url, params


def get_json(session: requests.Session, host: str, path: str, auth: str | None, timeout: int):
    url, params = path_url(host, path, auth)
    response = session.get(url, params=params, timeout=timeout)
    response.raise_for_status()
    return response.json()


def delete_path(session: requests.Session, host: str, path: str, auth: str | None, timeout: int) -> int:
    url, params = path_url(host, path, auth)
    response = session.delete(url, params=params, timeout=timeout)
    response.raise_for_status()
    return response.status_code


def fmt_ms(value) -> str:
    if not isinstance(value, (int, float)):
        return "-"
    dt = datetime.fromtimestamp(value / 1000, tz=timezone.utc).astimezone(WIB)
    return dt.strftime("%Y-%m-%d %H:%M:%S WIB")


def describe_history(history) -> tuple[int, object, object]:
    """Kembalikan (jumlah, measuredAt paling awal, measuredAt paling akhir)."""
    if not isinstance(history, dict) or not history:
        return 0, None, None
    times = []
    for record in history.values():
        if not isinstance(record, dict):
            continue
        t = record.get("measuredAt") or record.get("receivedAt")
        if isinstance(t, (int, float)):
            times.append(t)
    if not times:
        return len(history), None, None
    return len(history), min(times), max(times)


def print_http_error(exc: Exception, action: str) -> None:
    if isinstance(exc, requests.HTTPError) and exc.response is not None:
        body = exc.response.text.strip()[:300]
        print(f"Gagal {action}: HTTP {exc.response.status_code} - {body}", file=sys.stderr)
        if exc.response.status_code in (401, 403):
            print(
                'Firebase menolak akses. Isi --auth "TOKEN" atau hapus manual lewat Firebase Console.',
                file=sys.stderr,
            )
    else:
        print(f"Gagal {action}: {exc}", file=sys.stderr)


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Arsipkan lalu reset data Firebase Realtime Database."
    )
    parser.add_argument("--host", default=DEFAULT_HOST, help="URL Firebase RTDB")
    parser.add_argument("--device", default=DEFAULT_DEVICE, help="ID perangkat")
    parser.add_argument("--auth", default=None, help="Token Firebase (opsional)")
    parser.add_argument("--timeout", type=int, default=60, help="Timeout HTTP (detik)")
    parser.add_argument("--hapus", action="store_true", help="Arsipkan lalu benar-benar hapus")
    parser.add_argument(
        "--hapus-meta",
        action="store_true",
        help="Ikut hapus /meta/devices/{device} (akan dikirim ulang oleh alat saat boot berikutnya)",
    )
    parser.add_argument(
        "--hapus-latest",
        action="store_true",
        help="Ikut hapus /latest (dashboard kosong sesaat sampai alat mengirim lagi)",
    )
    parser.add_argument("--arsip-dir", default="arsip", help="Folder cadangan")
    args = parser.parse_args()

    history_path = f"/history/{args.device}"
    meta_path = f"/meta/devices/{args.device}"

    with requests.Session() as session:
        try:
            history = get_json(session, args.host, history_path, args.auth, args.timeout)
            meta = get_json(session, args.host, meta_path, args.auth, args.timeout)
            latest = get_json(session, args.host, "/latest", args.auth, args.timeout)
        except requests.RequestException as exc:
            print_http_error(exc, "membaca data")
            return 1

        jumlah, pertama, terakhir = describe_history(history)
        print("Status data saat ini:")
        baris_history = f"  {history_path} : {jumlah} record"
        if jumlah:
            baris_history += f" ({fmt_ms(pertama)} s/d {fmt_ms(terakhir)})"
        print(baris_history)
        if isinstance(meta, dict):
            print(
                f"  {meta_path} : ada"
                f" (r0={meta.get('r0')}, rl={meta.get('rl')}, fw={meta.get('fw')})"
            )
        else:
            print(f"  {meta_path} : kosong")
        print(f"  /latest : {'ada' if isinstance(latest, dict) else 'kosong'}")
        print()

        if not args.hapus:
            print("Mode lihat saja (dry-run). Tidak ada yang dihapus.")
            print("Untuk mengarsipkan lalu menghapus /history, jalankan:")
            print(f"  python reset_history.py --device {args.device} --hapus")
            return 0

        # 1. Cadangkan dulu (terutama history) sebelum menghapus apa pun.
        stamp = datetime.now(WIB).strftime("%Y%m%d-%H%M%S")
        arsip = Path(args.arsip_dir) / f"sebelum-reset-{stamp}"
        arsip.mkdir(parents=True, exist_ok=True)

        history_file = arsip / f"history_{args.device}.json"
        if history:
            history_file.write_text(
                json.dumps(history, indent=2, ensure_ascii=False), encoding="utf-8"
            )
        if meta:
            (arsip / f"meta_{args.device}.json").write_text(
                json.dumps(meta, indent=2, ensure_ascii=False), encoding="utf-8"
            )
        if latest:
            (arsip / "latest.json").write_text(
                json.dumps(latest, indent=2, ensure_ascii=False), encoding="utf-8"
            )

        info = [
            f"Waktu reset : {datetime.now(WIB).strftime('%Y-%m-%d %H:%M:%S WIB')}",
            f"Host        : {args.host}",
            f"Device      : {args.device}",
            f"Jumlah record history : {jumlah}",
            f"Rentang     : {fmt_ms(pertama)} s/d {fmt_ms(terakhir)}",
        ]
        if isinstance(meta, dict):
            info.append(
                f"Meta alat   : r0={meta.get('r0')}, rl={meta.get('rl')}, "
                f"faktorPembagi={meta.get('faktorPembagi')}, fw={meta.get('fw')}"
            )
        (arsip / "info.txt").write_text("\n".join(info) + "\n", encoding="utf-8")

        print(f"Cadangan tersimpan di: {arsip}")

        if history and not history_file.exists():
            print("Gagal membuat cadangan history. Penghapusan dibatalkan.", file=sys.stderr)
            return 1

        # 2. Hapus node yang diminta.
        target = [history_path]
        if args.hapus_meta and meta:
            target.append(meta_path)
        if args.hapus_latest and latest:
            target.append("/latest")

        for path in target:
            try:
                delete_path(session, args.host, path, args.auth, args.timeout)
            except requests.RequestException as exc:
                print_http_error(exc, f"menghapus {path}")
                return 1
            print(f"  dihapus: {path}")

        # 3. Pastikan benar-benar kosong.
        try:
            sisa = get_json(session, args.host, history_path, args.auth, args.timeout)
        except requests.RequestException as exc:
            print_http_error(exc, "verifikasi")
            return 1
        if sisa:
            print(
                f"Peringatan: masih ada {len(sisa)} record di {history_path}.",
                file=sys.stderr,
            )
            return 1

        print()
        print("Selesai. Riwayat kosong; record baru masuk mulai menit berikutnya.")
        if history_file.exists():
            print("Arsip bisa diubah ke CSV kapan saja:")
            print(
                f'  python export_history.py --from-raw "{history_file}" '
                "--out arsip_sebelum_reset.csv"
            )
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
