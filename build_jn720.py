"""P2TL > Monitoring JN720: pelanggan yang jam nyalanya melewati 720 jam sehingga kWh pada rekening dikoreksi (dibatasi) ke 720 jam nyala.

Sumber: folder Drive "Pengendalian Susut/P2TL/Selisih kwh Billing/" - satu Excel per periode ("Monitoring Selisih KWH - Billing YYMM.xlsx"),
header baris pertama: unitup, idpel, nama, thblrek, tarif, daya, kogol, pemkwh_sebelum_koreksi, jamnyala_sebelum_koreksi, pemkwh_terbiling,
jamnyala_setelah_koreksi, selisih_kwh_billing, kategori_720 (kolom lain diabaikan).
Keluaran: tul_data id='jn720' = {cols, rows (semua periode), periods, files, generated_at}. Aturan prioritas dan dugaan penyebab dihitung di
browser (docs/assets/jn.js) agar bisa disetel tanpa membangun ulang data.
"""
from __future__ import annotations

import warnings
from datetime import datetime, timezone
from pathlib import Path

import openpyxl

warnings.simplefilter("ignore")
ULP = {"32910": "ULP Manakarra", "32920": "ULP Pasangkayu", "32930": "ULP Majene", "32940": "ULP Wonomulyo", "32950": "ULP Polewali", "32960": "ULP Mamasa"}
COLS = ["ym", "unit", "ulp", "idpel", "nama", "tarif", "daya", "kogol", "kwh_sebelum", "jn_sebelum", "kwh_bill", "jn_sesudah", "selisih", "kategori"]
NEED = ("idpel", "thblrek", "selisih_kwh_billing")


def _s(v) -> str:
    return str(v).strip() if v is not None else ""


def _n(v) -> float:
    try:
        return float(v) if v not in (None, "") else 0.0
    except (TypeError, ValueError):
        return 0.0


def build(src: Path):
    rows, info, warns, seen = [], [], [], set()
    for f in sorted(src.rglob("*.xlsx")):
        if f.name.startswith("~$"):
            continue
        n = 0
        try:
            wb = openpyxl.load_workbook(f, read_only=True, data_only=True)
            try:
                ws = wb.worksheets[0]
                ws.reset_dimensions()
                it = ws.iter_rows(values_only=True)
                ix = {_s(h).lower(): i for i, h in enumerate(next(it, ())) if _s(h)}
                miss = [c for c in NEED if c not in ix]
                if miss:
                    raise ValueError("kolom tidak ada: " + ", ".join(miss))
                g = lambda r, c: r[ix[c]] if c in ix and ix[c] < len(r) else None  # noqa: E731
                for r in it:
                    idp, ym = _s(g(r, "idpel")), _s(g(r, "thblrek"))[:6]
                    if not (idp and ym.isdigit()) or (ym, idp) in seen:
                        continue
                    seen.add((ym, idp))
                    u = _s(g(r, "unitup")) or idp[:5]
                    rows.append([ym, u, ULP.get(u, u), idp, _s(g(r, "nama")), _s(g(r, "tarif")), int(_n(g(r, "daya"))), _s(g(r, "kogol")),
                                 round(_n(g(r, "pemkwh_sebelum_koreksi"))), round(_n(g(r, "jamnyala_sebelum_koreksi")), 1), round(_n(g(r, "pemkwh_terbiling"))),
                                 round(_n(g(r, "jamnyala_setelah_koreksi")), 1), round(_n(g(r, "selisih_kwh_billing"))), _s(g(r, "kategori_720"))])
                    n += 1
            finally:
                wb.close()
        except Exception as e:  # satu file rusak tidak menggagalkan yang lain
            warns.append(f"{f.name}: dilewati ({e})")
            continue
        info.append({"file": f.name, "rows": n})
    if not rows:
        raise RuntimeError("tidak ada data selisih kWh billing yang terbaca")
    rows.sort(key=lambda r: (r[0], -r[12]))
    doc = {"cols": COLS, "rows": rows, "periods": sorted({r[0] for r in rows}), "files": info, "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds")}
    return doc, warns
