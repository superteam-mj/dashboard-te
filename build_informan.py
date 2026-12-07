"""P2TL > TO Informan: titik Target Operasi dari informan (ekspor aplikasi peta: CSV/Excel berkolom Latitude, Longitude, Title, Description, Timestamp).

Sumber: folder Drive "Pengendalian Susut/P2TL/TO INFORMAN/" (boleh banyak berkas; .csv atau .xlsx).
Keluaran: tul_data id='informan' = {rows:[{id, nm, ket, la, ln, tgl}], files, generated_at}. Id titik stabil (dari koordinat + judul) agar hasil pemeriksaan di peta TO tetap menempel
walau berkas diekspor ulang.
"""
from __future__ import annotations

import csv
import hashlib
import io
import re
import warnings
from datetime import datetime, timedelta, timezone
from pathlib import Path

import openpyxl

warnings.simplefilter("ignore")
LAT, LNG = (-5.0, 1.0), (117.0, 121.0)
WITA = timezone(timedelta(hours=8))


def _s(v) -> str:
    return re.sub(r"\s+", " ", str(v)).strip() if v is not None else ""


def _f(v):
    try:
        return float(str(v).replace(",", "."))
    except (TypeError, ValueError):
        return None


def _tgl(v) -> str:
    if hasattr(v, "year"):
        return f"{v.year:04d}-{v.month:02d}-{v.day:02d}"
    t = _s(v)
    try:
        return datetime.fromisoformat(t.replace("Z", "+00:00")).astimezone(WITA).strftime("%Y-%m-%d")
    except ValueError:
        return t[:10]


def _read(p: Path):
    """-> list[dict] dengan kunci huruf kecil dari baris header."""
    if p.suffix.lower() == ".csv":
        txt = p.read_text(encoding="utf-8-sig", errors="replace")
        rd = csv.DictReader(io.StringIO(txt))
        return [{(k or "").strip().lower(): v for k, v in r.items()} for r in rd]
    wb = openpyxl.load_workbook(p, read_only=True, data_only=True)
    try:
        it = wb.worksheets[0].iter_rows(values_only=True)
        head = [_s(h).lower() for h in next(it)]
        return [dict(zip(head, r)) for r in it]
    finally:
        wb.close()


def build(src: Path):
    rows, files, warns, seen = [], [], [], set()
    for p in sorted(list(src.rglob("*.csv")) + list(src.rglob("*.xlsx"))):
        if p.name.startswith("~$"):
            continue
        n = 0
        try:
            for r in _read(p):
                la, ln = _f(r.get("latitude")), _f(r.get("longitude"))
                if la is None or ln is None:
                    continue
                if not (LAT[0] <= la <= LAT[1] and LNG[0] <= ln <= LNG[1]):
                    warns.append(f"{p.name}: titik di luar wilayah dilewati ({la:.4f}, {ln:.4f})")
                    continue
                nm = _s(r.get("title")) or "Tanpa judul"
                pid = "INF" + hashlib.md5(f"{la:.5f},{ln:.5f}|{nm.lower()}".encode()).hexdigest()[:10]
                if pid in seen:
                    continue
                seen.add(pid)
                rows.append({"id": pid, "nm": nm, "ket": _s(r.get("description")), "la": round(la, 6), "ln": round(ln, 6), "tgl": _tgl(r.get("timestamp"))})
                n += 1
        except Exception as e:  # satu berkas rusak tidak menggagalkan yang lain
            warns.append(f"{p.name}: dilewati ({e})")
            continue
        files.append({"file": p.name, "rows": n})
    rows.sort(key=lambda x: (x["tgl"], x["nm"]), reverse=True)
    return {"rows": rows, "files": files, "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds")}, warns


if __name__ == "__main__":
    import sys
    d, w = build(Path(sys.argv[1]))
    print(len(d["rows"]), d["files"], w)
