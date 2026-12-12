"""Collage a daily paint-by-numbers picture with torn scraps of open-licence museum art.

Services run from /home/user/workspace (the repo root). Conventions:

- Persistent state (anything written and read across runs -- cursors,
  caches, snapshots, user records): read and write it under ``DATA_DIR``
  (defined below), never a hardcoded ``data/.apps/collage-table/`` at the
  call site. ``DATA_DIR`` defaults to ``data/.apps/collage-table/`` but
  honors the ``COLLAGE_TABLE_DATA_DIR`` env var, so an editing agent can point a
  throwaway instance at a *copy* of the data instead of the live store
  (see the update-app skill). Do NOT use ``Path(__file__)``-based
  paths for state -- the bug to avoid is one process writing to
  ``/home/user/workspace/data/.apps/...`` while another reads from
  ``/home/user/workspace/system/apps/<pkg>/data/...``.
- Static assets shipped alongside this file (templates, default
  configs, bundled JSON): ``Path(__file__).parent / "assets/..."`` is
  fine and is the right pattern.
- Listen port: bind ``PORT`` (defined below), which defaults to this
  app's assigned port but honors the ``COLLAGE_TABLE_PORT`` env var, so
  an editing agent can boot a throwaway instance on a *spare* port
  alongside the live one (see the update-app skill). Never hardcode
  the port at the ``run_simple`` call.

This is a synchronous Flask app served by the threaded Werkzeug server.
The app owns its own browser origin (the forwarder routes
``http://collage-table.<workspace-host>/`` straight to this port), so it serves
at ``/`` and root-absolute URLs, cookies, and service workers all work
unmodified -- nothing rewrites anything. Use ``flask_sock`` if you need
WebSockets.
"""

import base64
import hashlib
import os
from pathlib import Path

from app_schema.api_schema import (
    DEFAULT_API_SCHEMA_PATH,
    RouteModels,
    RouteTable,
    SchemalessRoute,
    register_api_schema_route,
)
import html
import json
import random
import re
from datetime import datetime, timezone

from app_schema.routes import error_response, model_response, parse_request_body
from flask import Flask, Response, abort, request, send_file
from imbue.imbue_common.frozen_model import FrozenModel
from imbue.imbue_common.logging import setup_logging
from loguru import logger
from PIL import Image
from pydantic import Field
from werkzeug.serving import run_simple

# Persistent state for this app lives under DATA_DIR. It defaults to
# ``data/.apps/collage-table/`` but is overridable via the ``COLLAGE_TABLE_DATA_DIR`` env var
# so a throwaway instance can run against a *copy* of the data while editing --
# see the update-app skill. Always read/write state through DATA_DIR;
# never hardcode ``data/.apps/collage-table/`` at a call site, or the override is
# bypassed. A writing call site should ``DATA_DIR.mkdir(parents=True,
# exist_ok=True)`` before writing.
DATA_DIR = Path(os.environ.get("COLLAGE_TABLE_DATA_DIR", "data/.apps/collage-table"))

# Listen port. Defaults to this app's assigned port but is overridable via
# the ``COLLAGE_TABLE_PORT`` env var so an editing agent can boot a throwaway
# instance on a spare port next to the live one (see the update-app skill).
# Never hardcode the port at the ``run_simple`` call, or the override is bypassed.
PORT = int(os.environ.get("COLLAGE_TABLE_PORT", "8081"))

# The browser-side modules the workspace shell builds and every app serves from
# its own origin: the app contract (how a page talks to the shell framing it) and
# the element context menu (the right-click menu whose last rows hand the
# clicked element to a chat). A module import is a fetch without cookies, which
# the forwarder refuses across origins, so they are served here rather than from
# the shell. Relative to the repo root the service runs from, like DATA_DIR.
SHELL_STATIC_MODULES_DIR = Path("system/apps/system_interface/imbue/system_interface/static/_static")
SHELL_STATIC_MODULE_NAMES = ('app_contract.js', 'context_menu.js')

# The script every page serves (keep it on every page): it connects the page to
# the shell, reports where the page is on the handshake so the shell can reopen
# this app's window at the same place, and installs the element context menu.
# A page visited outside the shell runs it harmlessly: nothing arrives, and the
# menu's Explain and Modify rows grey out.
SHELL_PAGE_SCRIPT_BODY = """
  import { connectToShell } from "/_static/app_contract.js";
  import { installElementContextMenu } from "/_static/context_menu.js";
  let handshake = null;
  const connection = connectToShell({
    onHandshake: (received) => {
      handshake = received;
      connection.location(location.pathname + location.search, document.title);
    },
  });
  installElementContextMenu({ connection, handshake: () => handshake });
"""
SHELL_PAGE_SCRIPT = f'<script type="module">{SHELL_PAGE_SCRIPT_BODY}</script>'


def inline_script_source(body: str) -> str:
    """The Content-Security-Policy source admitting one inline <script> whose body is exactly ``body``."""
    return "'sha256-" + base64.b64encode(hashlib.sha256(body.encode()).digest()).decode() + "'"


# Every HTML page is served under this policy (the app is reachable from the
# internet once the workspace is shared): scripts only from this origin plus the
# inline blocks listed here by hash, fetches, sockets and images only from this
# origin, inline styles, frames of any http(s) page, no plugins. Anything else a
# page pulls in (a CDN script, Google Fonts, an image hosted elsewhere, a
# third-party API called from the browser) is blocked until its origin is added
# to the matching directive; a new inline <script> needs its
# ``inline_script_source`` added.
# The browser posts every block to ``/_csp-report`` below, which logs it on
# stderr (the supervisor log), so a blocked resource is never silent; the
# ``'report-sample'`` makes the browser include where a blocked inline script
# is and how it starts, since the report otherwise names it only as "inline".
CONTENT_SECURITY_POLICY = (
    "default-src 'self'; "
    f"script-src 'self' 'report-sample' {inline_script_source(SHELL_PAGE_SCRIPT_BODY)}; "
    "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-src http: https:; "
    "object-src 'none'; base-uri 'self'; form-action 'self'; "
    "report-uri /_csp-report"
)
BROWSER_EXTENSION_SCHEMES = ("chrome-extension:", "moz-extension:", "safari-web-extension:")


class ScrapDetails(FrozenModel):
    """What a museum's record says about one scrap's source artwork."""

    id: str = Field(description="The scrap's id, '<archive>-<the museum's own id>'")
    source: str = Field(description="Which archive it came from, e.g. 'met', 'aic'")
    source_name: str = Field(description="The museum's name")
    title: str = Field(description="The artwork's title")
    maker: str = Field(description="Who made it, or the culture or place it comes from; empty when unknown")
    date: str = Field(description="When it was made, as the museum writes it")
    begin_year: int = Field(description="Earliest year it may have been made (negative is BCE); 0 when unknown")
    medium: str = Field(description="What it is made of, empty when unrecorded")
    kind: str = Field(description="Which kind of picture it is, e.g. 'landscape', 'textiles'")
    page_url: str = Field(description="The artwork's page on the museum's website")
    record_url: str = Field(description="This app's page showing the museum's full original record")


class GalleryScrap(FrozenModel):
    """One picture in the gallery: a sharp, open-licence museum photo to tear scraps from."""

    id: str = Field(description="The scrap's id; its photo is at /images/<id>.jpg")
    source: str = Field(description="Which archive it came from, e.g. 'met'")
    source_name: str = Field(description="The museum's name")
    title: str = Field(description="The artwork's title")
    date: str = Field(description="When it was made, as the museum writes it")
    maker: str = Field(description="Who made it, or where it comes from; empty when unknown")
    url: str = Field(description="The artwork's page on the museum's website")
    w: int = Field(description="Width of the saved photo in pixels")
    h: int = Field(description="Height of the saved photo in pixels")
    color: str = Field(description="The photo's most common colour, as #rrggbb")
    kind: str = Field(description="Which kind of picture it is, one of the gallery's filters")
    suggested_region: int = Field(description="The numbered space whose colour it is closest to; 0 when no colours were given")


class KindFilter(FrozenModel):
    """One of the gallery's type filters."""

    id: str = Field(description="The kind, e.g. 'landscape'")
    label: str = Field(description="What the filter button says")


class GalleryResponse(FrozenModel):
    """One draw of 100 pictures from the pool; each refresh draws a different 100."""

    date: str = Field(description="The day the draw is for (YYYY-MM-DD)")
    round: int = Field(description="Which refresh this is; 0 is the first draw of the day")
    ready: bool = Field(description="False until the first pictures have been gathered")
    pool_size: int = Field(description="How many pictures the pool holds in all")
    kinds: list[KindFilter] = Field(description="The type filters, in order")
    scraps: list[GalleryScrap] = Field(description="The pictures in this draw")


class DraftBody(FrozenModel):
    """A day's collage in progress: the pieces on the sheet, as the page keeps them."""

    template_id: str = Field(description="The day's picture")
    pieces: list[dict[str, object]] = Field(description="Each piece: its scrap, space, place, size, turn, layer and tears")


class DraftResponse(FrozenModel):
    """A day's saved collage in progress, empty when nothing was placed yet."""

    date: str = Field(description="The day (YYYY-MM-DD)")
    template_id: str = Field(description="The day's picture, empty when nothing is saved")
    pieces: list[dict[str, object]] = Field(description="The pieces on the sheet")
    saved_at: str = Field(description="When it was last saved (ISO 8601), empty when nothing is saved")


class PostcardBody(FrozenModel):
    """A finished postcard to keep: the collage picture and the story of each piece."""

    date: str = Field(description="The day it was made for (YYYY-MM-DD)")
    template_id: str = Field(description="The day's picture")
    template_name: str = Field(description="The day's picture's name, e.g. 'Hills and a house'")
    front_png: str = Field(description="The collage as a PNG data URL")
    items: list[dict[str, object]] = Field(description="Each piece's details for the back of the card")
    pieces: list[dict[str, object]] = Field(description="The pieces on the sheet, so the collage can be reopened")


class PostcardSummary(FrozenModel):
    """One kept postcard, as the calendar shows it."""

    date: str = Field(description="The day it was made for (YYYY-MM-DD)")
    template_name: str = Field(description="The day's picture's name")
    made_at: str = Field(description="When it was kept (ISO 8601)")
    pieces_count: int = Field(description="How many artworks it holds")
    image_url: str = Field(description="The collage picture")


class Postcard(FrozenModel):
    """One kept postcard: its collage picture and the story of each piece."""

    date: str = Field(description="The day it was made for (YYYY-MM-DD)")
    template_id: str = Field(description="The day's picture")
    template_name: str = Field(description="The day's picture's name")
    made_at: str = Field(description="When it was kept (ISO 8601)")
    image_url: str = Field(description="The collage picture")
    items: list[dict[str, object]] = Field(description="Each piece's details for the back of the card")
    pieces: list[dict[str, object]] = Field(description="The pieces on the sheet")


class PostcardList(FrozenModel):
    """Every kept postcard, newest first."""

    postcards: list[PostcardSummary] = Field(description="The postcards")


class HealthResponse(FrozenModel):
    """What the health probe answers."""

    status: str = Field(description="Always 'ok'")


# What every route exchanges, which the app's API document publishes and every parse and answer
# is checked against (build-app skill, "The app describes its own API"): a route that reads or
# answers JSON names its pydantic models here and uses ``parse_request_body`` and
# ``model_response``; a page, a file or a stream is declared schemaless with the reason.
ROUTE_TABLE: RouteTable = {
    ("GET", "/"): SchemalessRoute(reason="the app's page"),
    ("GET", "/assets/{name}"): SchemalessRoute(reason="a file the page loads (script, style, template data)"),
    ("GET", "/images/{scrap_id}.jpg"): SchemalessRoute(reason="a downloaded museum photo (?size=thumb for a small square copy)"),
    ("GET", "/_static/{basename}"): SchemalessRoute(reason="a browser-side module the shell builds"),
    ("GET", "/health"): RouteModels(response_model=HealthResponse),
    ("GET", "/api/scraps/{scrap_id}"): RouteModels(response_model=ScrapDetails),
    ("GET", "/scraps/{scrap_id}/record"): SchemalessRoute(reason="a page showing the museum's full original record"),
    ("GET", "/api/gallery"): RouteModels(response_model=GalleryResponse),
    ("GET", "/api/days/{day}/draft"): RouteModels(response_model=DraftResponse),
    ("PUT", "/api/days/{day}/draft"): RouteModels(request_model=DraftBody, response_model=DraftResponse),
    ("GET", "/api/postcards"): RouteModels(response_model=PostcardList),
    ("POST", "/api/postcards"): RouteModels(request_model=PostcardBody, response_model=PostcardSummary, success_status=201),
    ("GET", "/api/postcards/{day}"): RouteModels(response_model=Postcard),
    ("GET", "/postcards/{day}.png"): SchemalessRoute(reason="a kept postcard's collage picture"),
    ("POST", "/_csp-report"): SchemalessRoute(reason="the browser's report of what the page's policy blocked"),
}

app = Flask("collage_table", static_folder=None)
# The app describes its own API: an OpenAPI document of every route below, served at the
# manifest's api_schema_path.
register_api_schema_route(
    app, DEFAULT_API_SCHEMA_PATH, title='Everyday Masterpiece', description='Collage a daily paint-by-numbers picture with torn scraps of open-licence museum art, and keep each day as a postcard.', route_table=ROUTE_TABLE
)


@app.after_request
def add_content_security_policy(response: Response) -> Response:
    if response.mimetype == "text/html":
        response.headers.setdefault("Content-Security-Policy", CONTENT_SECURITY_POLICY)
    return response


ASSETS_DIR = Path(__file__).parent / "assets"
ASSET_TYPES = {".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".woff2": "font/woff2"}
IMAGES_DIR = DATA_DIR / "images"


@app.route("/")
def index() -> Response:
    """The craft table: pick a picture, then fill its numbered spaces with torn scraps."""
    page = (ASSETS_DIR / "index.html").read_text()
    return Response(page.replace("</body>", SHELL_PAGE_SCRIPT + "</body>"), mimetype="text/html")


@app.route("/assets/<name>")
def asset(name: str) -> Response:
    """A file the page loads: its script, styles, picture outlines or sample scraps."""
    path = ASSETS_DIR / name
    if Path(name).name != name or path.suffix not in ASSET_TYPES or not path.is_file():
        abort(404)
    response = send_file(path.absolute(), mimetype=ASSET_TYPES[path.suffix])
    response.headers["Cache-Control"] = "no-cache"
    return response


THUMB_SIZE = 260


def thumbnail(path: Path) -> Path:
    """A small copy of a scrap photo for the gallery, made once and kept beside it."""
    thumb = path.parent / "thumbs" / path.name
    if not thumb.is_file() or thumb.stat().st_mtime < path.stat().st_mtime:
        thumb.parent.mkdir(parents=True, exist_ok=True)
        with Image.open(path) as image:
            small = image.convert("RGB")
            # Thumbnails show the middle of the photo, where a scrap is torn from.
            w, h = small.size
            side = min(w, h)
            small = small.crop(((w - side) // 2, (h - side) // 2, (w + side) // 2, (h + side) // 2))
            small.thumbnail((THUMB_SIZE, THUMB_SIZE), Image.Resampling.LANCZOS)
            tmp = thumb.with_suffix(".tmp.jpg")
            small.save(tmp, quality=84)
            tmp.replace(thumb)
    return thumb


SOURCE_NAMES = {
    "met": "The Metropolitan Museum of Art",
    "aic": "Art Institute of Chicago",
    "cma": "Cleveland Museum of Art",
    "smk": "SMK, National Gallery of Denmark",
    "rijks": "Rijksmuseum",
    "wellcome": "Wellcome Collection",
}
SCRAP_ID_PATTERN = re.compile(r"^(met|aic|cma|smk|rijks|wellcome)-([A-Za-z0-9_.-]{1,80})$")
DAY_PATTERN = re.compile(r"^\d{4}-\d{2}-\d{2}$")
POOL_PATH = DATA_DIR / "pool.json"
DRAFTS_DIR = DATA_DIR / "drafts"
POSTCARDS_DIR = DATA_DIR / "postcards"
GALLERY_SIZE = 100
COLOR_MATCHES_PER_SPACE = 4
KINDS = [
    ("landscape", "Landscapes"),
    ("people", "People"),
    ("animals", "Animals"),
    ("flowers", "Flowers & still life"),
    ("objects", "Objects"),
    ("textiles", "Textiles & tapestry"),
    ("patterns", "Patterns & prints"),
]


def scrap_path(scrap_id: str, suffix: str) -> Path | None:
    """Where a scrap's saved photo or record lives, or None for an id that isn't one."""
    match = SCRAP_ID_PATTERN.match(scrap_id)
    if not match:
        return None
    return IMAGES_DIR / match.group(1) / f"{match.group(2)}{suffix}"


@app.route("/images/<scrap_id>.jpg")
def image(scrap_id: str) -> Response:
    """A museum photo the app downloaded, by scrap id."""
    path = scrap_path(scrap_id, ".jpg")
    if path is None or not path.is_file():
        abort(404)
    if request.args.get("size") == "thumb":
        path = thumbnail(path)
    response = send_file(path.absolute(), mimetype="image/jpeg")
    response.headers["Cache-Control"] = "max-age=86400"
    return response


def load_pool() -> list[dict]:
    if not POOL_PATH.is_file():
        return []
    return [s for s in json.loads(POOL_PATH.read_text()).get("scraps", []) if s.get("kind") and s.get("color")]


def color_distance(a: str, b: str) -> float:
    """Perceptual-ish distance between two colours (the 'redmean' weighting)."""
    r1, g1, b1 = (int(a[i : i + 2], 16) for i in (1, 3, 5))
    r2, g2, b2 = (int(b[i : i + 2], 16) for i in (1, 3, 5))
    rm = (r1 + r2) / 2
    return ((2 + rm / 256) * (r1 - r2) ** 2 + 4 * (g1 - g2) ** 2 + (2 + (255 - rm) / 256) * (b1 - b2) ** 2) ** 0.5


def draw_round(available: list[dict], colors: list[str], rng: random.Random) -> list[dict]:
    """100 pictures: a few close to each space's colour, the rest spread across the kinds."""
    chosen: dict[str, dict] = {}
    for color in colors:
        for scrap in sorted(available, key=lambda s: color_distance(s["color"], color))[:COLOR_MATCHES_PER_SPACE]:
            chosen.setdefault(scrap["id"], scrap)
    by_kind: dict[str, list[dict]] = {kind: [] for kind, _ in KINDS}
    for scrap in available:
        if scrap["id"] not in chosen:
            by_kind.setdefault(scrap["kind"], []).append(scrap)
    while len(chosen) < GALLERY_SIZE and any(by_kind.values()):
        for queue in by_kind.values():
            if queue and len(chosen) < GALLERY_SIZE:
                scrap = queue.pop(0)
                chosen[scrap["id"]] = scrap
    picked = list(chosen.values())
    rng.shuffle(picked)
    return picked


def draw_gallery(pool: list[dict], day: str, round_number: int, colors: list[str]) -> list[dict]:
    """The day's draw for one refresh: no picture repeats until the pool runs out."""
    order = sorted(pool, key=lambda s: s["id"])
    random.Random(day).shuffle(order)
    shown: set[str] = set()
    picked: list[dict] = []
    for number in range(round_number + 1):
        available = [s for s in order if s["id"] not in shown]
        if len(available) < GALLERY_SIZE:
            shown, available = set(), order
        picked = draw_round(available, colors, random.Random(f"{day}:{number}"))
        shown.update(s["id"] for s in picked)
    return picked


@app.route("/api/gallery")
def gallery() -> Response:
    """A draw of 100 pictures for the day; ?round=N for the Nth refresh, ?colors=hex,... for the day's spaces."""
    day = request.args.get("date", "")
    if not DAY_PATTERN.match(day):
        day = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    round_number = max(0, min(request.args.get("round", 0, type=int), 999))
    colors = [f"#{c.lower()}" for c in request.args.get("colors", "").split(",") if re.fullmatch(r"[0-9a-fA-F]{6}", c)][:12]
    pool = load_pool()
    picked = draw_gallery(pool, day, round_number, colors) if pool else []
    scraps = []
    for scrap in picked:
        region = min(range(len(colors)), key=lambda i: color_distance(scrap["color"], colors[i])) + 1 if colors else 0
        scraps.append(
            GalleryScrap(
                id=scrap["id"],
                source=scrap["source"],
                source_name=SOURCE_NAMES.get(scrap["source"], scrap["source"]),
                title=str(scrap.get("title") or "Untitled"),
                date=str(scrap.get("date") or ""),
                maker=str(scrap.get("maker") or ""),
                url=str(scrap.get("url") or ""),
                w=int(scrap["w"]),
                h=int(scrap["h"]),
                color=scrap["color"],
                kind=scrap["kind"],
                suggested_region=region,
            )
        )
    return model_response(
        GalleryResponse(
            date=day,
            round=round_number,
            ready=bool(pool),
            pool_size=len(pool),
            kinds=[KindFilter(id=kind, label=label) for kind, label in KINDS],
            scraps=scraps,
        )
    )


def load_record(scrap_id: str) -> dict | None:
    """The museum's original record for a scrap, as downloaded, or None when it was never saved."""
    path = scrap_path(scrap_id, ".json")
    if path is None or not path.is_file():
        return None
    return json.loads(path.read_text())


def record_medium(source: str, record: dict) -> str:
    """What the artwork is made of, from wherever each museum writes it."""
    if source == "met":
        return str(record.get("medium") or "")
    if source == "aic":
        return str((record.get("data") or {}).get("medium_display") or "")
    if source == "cma":
        return str(record.get("technique") or "")
    if source == "smk":
        return ", ".join(str(t) for t in (record.get("techniques") or []) + (record.get("materials") or []))
    if source == "wellcome":
        return str(record.get("physicalDescription") or "")
    return ""


def first_year(source: str, record: dict, date: str) -> int:
    """The earliest year the artwork may have been made: the museum's own number, else read from its date."""
    if source == "met" and record.get("objectBeginDate") is not None:
        return int(record["objectBeginDate"])
    if source == "aic" and (record.get("data") or {}).get("date_start") is not None:
        return int(record["data"]["date_start"])
    if source == "cma" and record.get("creation_date_earliest") is not None:
        return int(record["creation_date_earliest"])
    match = re.search(r"(\d{3,4})", date)
    if not match:
        return 0
    year = int(match.group(1))
    return -year if re.search(r"B\.?C", date, re.I) else year


def pool_entry(scrap_id: str) -> dict | None:
    return next((s for s in load_pool() if s["id"] == scrap_id), None)


@app.route("/api/scraps/<scrap_id>")
def scrap_details(scrap_id: str) -> Response:
    """The story behind one scrap: title, maker, date and material from the museum's record."""
    record = load_record(scrap_id)
    entry = pool_entry(scrap_id)
    if record is None or entry is None:
        return error_response(f"No saved record for {scrap_id}", 404)
    source = entry["source"]
    date = str(entry.get("date") or "")
    return model_response(
        ScrapDetails(
            id=scrap_id,
            source=source,
            source_name=SOURCE_NAMES.get(source, source),
            title=str(entry.get("title") or "Untitled"),
            maker=str(entry.get("maker") or ""),
            date=date,
            begin_year=first_year(source, record, date),
            medium=record_medium(source, record)[:300],
            kind=entry["kind"],
            page_url=str(entry.get("url") or ""),
            record_url=f"/scraps/{scrap_id}/record",
        )
    )


@app.route("/scraps/<scrap_id>/record")
def scrap_record(scrap_id: str) -> Response:
    """The museum's full original record for one scrap, as it was downloaded."""
    record = load_record(scrap_id)
    if record is None:
        abort(404)
    entry = pool_entry(scrap_id) or {}
    source = scrap_id.split("-", 1)[0]
    pretty = html.escape(json.dumps(record, indent=2, ensure_ascii=False))
    link = html.escape(str(entry.get("url") or ""))
    name = html.escape(SOURCE_NAMES.get(source, source))
    page = (
        f"<!doctype html><html><head><meta charset='utf-8'><title>{name} record</title>"
        "<style>body{font-family:ui-sans-serif,system-ui,sans-serif;background:#fbf7ee;color:#2f2620;margin:24px}"
        "pre{font-family:ui-monospace,Menlo,monospace;font-size:13px;white-space:pre-wrap}a{color:#9c3b25}</style></head><body>"
        f"<p>{name}'s original record, as downloaded. <a href='{link}'>Open on the museum's site</a></p><pre>{pretty}</pre>"
        + SHELL_PAGE_SCRIPT
        + "</body></html>"
    )
    return Response(page, mimetype="text/html")


def save_json(path: Path, data: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False))
    tmp.replace(path)


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


@app.route("/api/days/<day>/draft", methods=["GET", "PUT"])
def day_draft(day: str) -> Response:
    """A day's collage in progress: read it back, or save it as the pieces change (PUT)."""
    if not DAY_PATTERN.match(day):
        return error_response(f"Not a day: {day!r}", 404)
    path = DRAFTS_DIR / f"{day}.json"
    if request.method == "PUT":
        body = parse_request_body(DraftBody)
        save_json(path, {"date": day, "template_id": body.template_id, "pieces": body.pieces, "saved_at": now_iso()})
    if not path.is_file():
        return model_response(DraftResponse(date=day, template_id="", pieces=[], saved_at=""))
    return model_response(DraftResponse(**json.loads(path.read_text())))


def postcard_summary(data: dict) -> PostcardSummary:
    return PostcardSummary(
        date=data["date"],
        template_name=data["template_name"],
        made_at=data["made_at"],
        pieces_count=len(data.get("items") or []),
        image_url=f"/postcards/{data['date']}.png?v={data['made_at']}",
    )


@app.route("/api/postcards", methods=["GET", "POST"])
def postcards() -> Response:
    """Every kept postcard for the calendar, newest first; POST keeps the day's postcard (one per day, the latest wins)."""
    if request.method == "POST":
        body = parse_request_body(PostcardBody)
        if not DAY_PATTERN.match(body.date):
            return error_response(f"Not a day: {body.date!r}", 400)
        prefix = "data:image/png;base64,"
        if not body.front_png.startswith(prefix):
            return error_response("front_png must be a PNG data URL", 400)
        try:
            png = base64.b64decode(body.front_png[len(prefix) :], validate=True)
        except ValueError:
            return error_response("front_png is not valid base64", 400)
        POSTCARDS_DIR.mkdir(parents=True, exist_ok=True)
        tmp = POSTCARDS_DIR / f"{body.date}.png.tmp"
        tmp.write_bytes(png)
        tmp.replace(POSTCARDS_DIR / f"{body.date}.png")
        data = {
            "date": body.date,
            "template_id": body.template_id,
            "template_name": body.template_name,
            "made_at": now_iso(),
            "items": body.items,
            "pieces": body.pieces,
        }
        save_json(POSTCARDS_DIR / f"{body.date}.json", data)
        return model_response(postcard_summary(data), 201)
    cards = []
    for path in sorted(POSTCARDS_DIR.glob("*.json"), reverse=True) if POSTCARDS_DIR.is_dir() else []:
        cards.append(postcard_summary(json.loads(path.read_text())))
    return model_response(PostcardList(postcards=cards))


@app.route("/api/postcards/<day>")
def postcard(day: str) -> Response:
    """One kept postcard: its collage picture and the story of each piece."""
    path = POSTCARDS_DIR / f"{day}.json"
    if not DAY_PATTERN.match(day) or not path.is_file():
        return error_response(f"No postcard for {day}", 404)
    data = json.loads(path.read_text())
    return model_response(
        Postcard(
            date=data["date"],
            template_id=data["template_id"],
            template_name=data["template_name"],
            made_at=data["made_at"],
            image_url=f"/postcards/{day}.png?v={data['made_at']}",
            items=data.get("items") or [],
            pieces=data.get("pieces") or [],
        )
    )


@app.route("/postcards/<day>.png")
def postcard_image(day: str) -> Response:
    """A kept postcard's collage picture."""
    path = POSTCARDS_DIR / f"{day}.png"
    if not DAY_PATTERN.match(day) or not path.is_file():
        abort(404)
    return send_file(path.absolute(), mimetype="image/png")


@app.route("/_csp-report", methods=["POST"])
def content_security_policy_report() -> Response:
    """Where the browser reports what the page's security policy blocked."""
    body = request.get_json(force=True, silent=True)
    report = body.get("csp-report") if isinstance(body, dict) else None
    if not isinstance(report, dict):
        return Response(status=204)
    blocked, page, source, directive, line, sample = (
        str(report.get(key, ""))[:500]
        for key in ("blocked-uri", "document-uri", "source-file", "effective-directive", "line-number", "script-sample")
    )
    # A block caused by a browser extension is the policy doing its job and is not logged.
    if blocked.startswith(BROWSER_EXTENSION_SCHEMES) or source.startswith(BROWSER_EXTENSION_SCHEMES):
        return Response(status=204)
    # An inline script or style is reported as "inline": say where it is and how it starts instead.
    where = f" at {source}:{line}" if source and line else ""
    starting = f" starting {sample!r}" if sample else ""
    remedy = (
        "add its inline_script_source to CONTENT_SECURITY_POLICY if the page needs it"
        if blocked == "inline"
        else "add its origin to CONTENT_SECURITY_POLICY if the page needs it"
    )
    logger.error(
        "Content-Security-Policy blocked {!r} on {!r} ({}){}{}; {}", blocked, page, directive, where, starting, remedy
    )
    return Response(status=204)


@app.route("/_static/<basename>")
def shell_module(basename: str) -> Response:
    """One of the two browser-side modules the workspace shell builds and every app serves from its own origin."""
    # The two shell-built modules and nothing else: a name that is not one of
    # them is a 404, so this route can never read outside that directory.
    if basename not in SHELL_STATIC_MODULE_NAMES:
        abort(404)
    module_path = SHELL_STATIC_MODULES_DIR / basename
    if not module_path.is_file():
        abort(404)
    # Flask resolves a relative path against the app's own directory, not the cwd.
    return send_file(module_path.absolute(), mimetype="text/javascript")


@app.route("/health")
def health() -> Response:
    """Whether the app is up."""
    return model_response(HealthResponse(status="ok"))


def main() -> None:
    setup_logging()
    run_simple(
        "127.0.0.1", PORT, app, threaded=True, use_reloader=False, use_debugger=False
    )


if __name__ == "__main__":
    main()
