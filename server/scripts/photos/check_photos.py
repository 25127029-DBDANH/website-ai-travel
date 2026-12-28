"""Scan catalog photos for dead links and print broken counts by district & category (T-254).

Checks local `/images/...` files on disk and remote HTTP(S) URLs with concurrent HEAD
requests (falling back to ranged GET only on 405/501) so 3,000+ URLs finish well under 60s.
Exits with code 1 when broken places exceed `--max-broken-places` (default 0).
"""

from __future__ import annotations

import argparse
import asyncio
import csv
import json
import time
from collections import defaultdict
from pathlib import Path
from typing import Any

import httpx

USER_AGENT = "Mozilla/5.0 (compatible; CatalogPhotoHealthCheck/1.0)"
DEFAULT_CONCURRENCY = 24
DEFAULT_TIMEOUT_SEC = 5.0


def check_local_photo(url: str, public_dir: Path) -> int:
    rel = url.split("?", 1)[0].split("#", 1)[0].lstrip("/")
    target = (public_dir / rel).resolve()
    try:
        target.relative_to(public_dir.resolve())
    except ValueError:
        return 400
    if target.is_file() and target.stat().st_size > 0:
        return 200
    return 404


async def probe_remote_url(
    client: httpx.AsyncClient,
    semaphore: asyncio.Semaphore,
    url: str,
) -> int:
    async with semaphore:
        for attempt in range(2):
            try:
                resp = await client.head(url)
                if resp.status_code in {405, 501}:
                    resp = await client.get(url, headers={"Range": "bytes=0-0"})
                if resp.status_code == 206:
                    return 200
                if resp.status_code >= 500 and attempt == 0:
                    await asyncio.sleep(0.35)
                    continue
                return resp.status_code
            except httpx.HTTPError:
                if attempt == 0:
                    await asyncio.sleep(0.35)
                    continue
                return 0
    return 0


async def scan_catalog_urls(
    catalog: list[dict[str, Any]],
    public_dir: Path,
    *,
    concurrency: int = DEFAULT_CONCURRENCY,
    timeout_sec: float = DEFAULT_TIMEOUT_SEC,
    transport: httpx.AsyncBaseTransport | None = None,
) -> dict[str, int]:
    """Return `{url: status_code}` for every unique photo URL in `catalog`."""
    statuses: dict[str, int] = {}
    remote_urls: list[str] = []
    seen_remote: set[str] = set()

    for row in catalog:
        for raw_url in row.get("photo_urls") or []:
            if not isinstance(raw_url, str) or not raw_url.strip():
                continue
            url = raw_url.strip()
            if url.startswith("/"):
                if url not in statuses:
                    statuses[url] = check_local_photo(url, public_dir)
            elif url.startswith(("http://", "https://")):
                if url not in seen_remote:
                    seen_remote.add(url)
                    remote_urls.append(url)
            else:
                statuses[url] = 400

    if remote_urls:
        semaphore = asyncio.Semaphore(max(1, concurrency))
        limits = httpx.Limits(
            max_connections=max(4, concurrency),
            max_keepalive_connections=max(4, concurrency),
        )
        async with httpx.AsyncClient(
            headers={"User-Agent": USER_AGENT},
            follow_redirects=True,
            timeout=httpx.Timeout(timeout_sec),
            limits=limits,
            transport=transport,
        ) as client:
            codes = await asyncio.gather(
                *(probe_remote_url(client, semaphore, u) for u in remote_urls)
            )
            for u, code in zip(remote_urls, codes, strict=True):
                statuses[u] = code

    return statuses


def summarize_scan(
    catalog: list[dict[str, Any]],
    statuses: dict[str, int],
) -> dict[str, Any]:
    by_district: dict[str, dict[str, int]] = defaultdict(
        lambda: {
            "places": 0,
            "broken_places": 0,
            "broken_all": 0,
            "broken_partial": 0,
            "urls": 0,
            "broken_urls": 0,
        }
    )
    by_category: dict[str, dict[str, int]] = defaultdict(
        lambda: {
            "places": 0,
            "commons_places": 0,
            "google_places": 0,
            "no_photo_places": 0,
            "broken_places": 0,
            "broken_all": 0,
            "broken_partial": 0,
            "urls": 0,
            "broken_urls": 0,
        }
    )

    total_places = len(catalog)
    total_broken_places = 0
    total_broken_all = 0
    total_broken_partial = 0
    total_urls = 0
    total_broken_urls = 0

    for row in catalog:
        district = str(row.get("district") or "Khác")
        category = str(row.get("category") or "unknown")
        urls = [
            u.strip() for u in (row.get("photo_urls") or []) if isinstance(u, str) and u.strip()
        ]
        d_bucket = by_district[district]
        c_bucket = by_category[category]
        d_bucket["places"] += 1
        c_bucket["places"] += 1

        if not urls:
            c_bucket["no_photo_places"] += 1
            continue

        has_commons = any(u.startswith("/images/places/") for u in urls)
        has_google = any("googleusercontent.com" in u for u in urls)
        if has_commons:
            c_bucket["commons_places"] += 1
        if has_google:
            c_bucket["google_places"] += 1

        dead_count = sum(1 for u in urls if statuses.get(u, 0) != 200)
        total_urls += len(urls)
        total_broken_urls += dead_count
        d_bucket["urls"] += len(urls)
        d_bucket["broken_urls"] += dead_count
        c_bucket["urls"] += len(urls)
        c_bucket["broken_urls"] += dead_count

        if dead_count > 0:
            total_broken_places += 1
            d_bucket["broken_places"] += 1
            c_bucket["broken_places"] += 1
            if dead_count == len(urls):
                total_broken_all += 1
                d_bucket["broken_all"] += 1
                c_bucket["broken_all"] += 1
            else:
                total_broken_partial += 1
                d_bucket["broken_partial"] += 1
                c_bucket["broken_partial"] += 1

    return {
        "total_places": total_places,
        "broken_places": total_broken_places,
        "broken_all": total_broken_all,
        "broken_partial": total_broken_partial,
        "total_urls": total_urls,
        "broken_urls": total_broken_urls,
        "by_district": dict(sorted(by_district.items())),
        "by_category": dict(sorted(by_category.items())),
    }


def format_report(summary: dict[str, Any], elapsed_sec: float, max_broken_places: int) -> str:
    lines = [
        f"Quét catalog: {summary['total_places']} điểm · {summary['total_urls']} ảnh · "
        f"{elapsed_sec:.1f}s",
        f"Điểm có ảnh chết: {summary['broken_places']} "
        f"(hỏng hết: {summary['broken_all']}, hỏng một phần: {summary['broken_partial']}) · "
        f"Ảnh chết: {summary['broken_urls']}/{summary['total_urls']} · "
        f"Ngưỡng cho phép: <= {max_broken_places} điểm hỏng",
        "",
        "Theo quận:",
        (
            f"  {'Quận':<14} {'Điểm':>6} {'Điểm hỏng':>10} "
            f"{'Hỏng hết':>9} {'1 phần':>7} {'Ảnh chết':>12}"
        ),
    ]
    for district, b in summary["by_district"].items():
        dead_ratio = f"{b['broken_urls']}/{b['urls']}"
        lines.append(
            f"  {district:<14} {b['places']:>6} {b['broken_places']:>10} "
            f"{b['broken_all']:>9} {b['broken_partial']:>7} {dead_ratio:>12}"
        )

    lines.extend(
        [
            "",
            "Theo loại:",
            f"  {'Loại':<14} {'Điểm':>6} {'Commons':>8} {'Google':>7} {'Không ảnh':>10} "
            f"{'Điểm hỏng':>10} {'Ảnh chết':>12}",
        ]
    )
    for category, b in summary["by_category"].items():
        dead_ratio = f"{b['broken_urls']}/{b['urls']}"
        lines.append(
            f"  {category:<14} {b['places']:>6} {b['commons_places']:>8} "
            f"{b['google_places']:>7} {b['no_photo_places']:>10} "
            f"{b['broken_places']:>10} {dead_ratio:>12}"
        )
    return "\n".join(lines)


def write_scan_csv(
    csv_path: Path,
    catalog: list[dict[str, Any]],
    statuses: dict[str, int],
) -> None:
    csv_path.parent.mkdir(parents=True, exist_ok=True)
    with csv_path.open("w", encoding="utf-8", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(["idx", "name", "district", "category", "photo_no", "url", "status"])
        for idx, row in enumerate(catalog):
            for p_no, raw_url in enumerate(row.get("photo_urls") or []):
                if not isinstance(raw_url, str) or not raw_url.strip():
                    continue
                url = raw_url.strip()
                writer.writerow(
                    [
                        idx,
                        row.get("name_vi") or row.get("name") or "",
                        row.get("district") or "",
                        row.get("category") or "",
                        p_no,
                        url,
                        statuses.get(url, 0),
                    ]
                )


def build_parser() -> argparse.ArgumentParser:
    root = Path(__file__).resolve().parents[3]
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--catalog",
        type=Path,
        default=root / "server/app/db/places_catalog.json",
        help="Path to places_catalog.json",
    )
    parser.add_argument(
        "--public-dir",
        type=Path,
        default=root / "client/public",
        help="Path to client/public for local /images/ verification",
    )
    parser.add_argument(
        "--max-broken-places",
        type=int,
        default=0,
        help="Maximum allowed places with dead photo links before exiting 1",
    )
    parser.add_argument(
        "--concurrency",
        type=int,
        default=DEFAULT_CONCURRENCY,
        help="Concurrent HEAD requests (default: 24)",
    )
    parser.add_argument(
        "--timeout",
        type=float,
        default=DEFAULT_TIMEOUT_SEC,
        help="Per-request timeout in seconds (default: 5.0)",
    )
    parser.add_argument(
        "--csv-out",
        type=Path,
        default=None,
        help="Optional path to write per-URL scan CSV",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    catalog = json.loads(args.catalog.read_text(encoding="utf-8"))
    started = time.monotonic()
    statuses = asyncio.run(
        scan_catalog_urls(
            catalog,
            args.public_dir,
            concurrency=args.concurrency,
            timeout_sec=args.timeout,
        )
    )
    elapsed = time.monotonic() - started
    summary = summarize_scan(catalog, statuses)
    print(format_report(summary, elapsed, args.max_broken_places))
    if args.csv_out is not None:
        write_scan_csv(args.csv_out, catalog, statuses)
    return 1 if summary["broken_places"] > args.max_broken_places else 0


if __name__ == "__main__":
    raise SystemExit(main())
