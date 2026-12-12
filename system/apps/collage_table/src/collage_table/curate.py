"""Gather a big pool of sharp, open-licence museum pictures to tear up.

Six museum archives are searched with phrases for each kind of picture (landscapes,
people, animals, flowers, objects, textiles, patterns). Each result's photo is
checked, anything too small or too soft to tear without looking blurry is thrown
away, and the rest go into ``DATA_DIR/pool.json``, which the app's gallery draws
its 100 pictures from.

Everything fetched is kept so a rerun is cheap and a change in processing needs no
refetch: each museum's own record (``images/<source>/<id>.json``), a 1600px copy of
its photo (``images/<source>/<id>.jpg``), each picture's verdict (``scores.json``)
and each search (``searches.json``).

Run: ``collage-table-curate [--source aic ...] [--per-kind 12]``
"""

import argparse
import io
import json
import os
import random
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable
from datetime import datetime, timezone
from pathlib import Path

from typing import Protocol

from imbue.imbue_common.frozen_model import FrozenModel
from loguru import logger
from PIL import Image, ImageFilter, ImageStat

DATA_DIR = Path(os.environ.get("COLLAGE_TABLE_DATA_DIR", "data/.apps/collage-table"))
IMAGES_DIR = DATA_DIR / "images"
POOL_PATH = DATA_DIR / "pool.json"
SCORES_PATH = DATA_DIR / "scores.json"
SEARCHES_PATH = DATA_DIR / "searches.json"

USER_AGENT = "collage-table/0.2 (personal collage app)"

# Some archives turn away clients that ask too fast, so calls to each are paced.
BLOCKED_BACKOFF_SECONDS = 90
BLOCKED_RETRIES = 4

# A scrap is stretched across a space on a 600px sheet and exported at 1800px, so a
# photo must be big enough not to be stretched past its own detail.
MIN_SHORT_SIDE = 1000
MIN_LONG_SIDE = 1500
SAVED_LONG_SIDE = 1600
# Detail measured on the photo's middle at a fixed size: below this it reads as blurry.
MIN_SHARPNESS = 100.0
MAX_DOWNLOAD_BYTES = 60_000_000

PER_KIND = 12
LOOK_PER_KIND = 36

KINDS = ["landscape", "people", "animals", "flowers", "objects", "textiles", "patterns"]

KIND_QUERIES: dict[str, list[str]] = {
    "landscape": ["landscape", "river landscape", "mountains", "seascape", "garden"],
    "people": ["portrait", "woman", "dancers", "musicians"],
    "animals": ["birds", "horse", "cat", "fish", "deer"],
    "flowers": ["flowers", "still life", "botanical", "fruit"],
    "objects": ["vase", "porcelain", "teapot", "bowl", "jewelry"],
    "textiles": ["tapestry", "textile", "silk", "carpet", "embroidery"],
    "patterns": ["wallpaper", "ornament", "tile", "pattern"],
}

TEXTILE_WORDS = re.compile(r"textile|tapestr|carpet|\brug\b|lace|embroider|costume|quilt|silk|velvet|sampler|brocade|weaving|woven", re.I)
OBJECT_WORDS = re.compile(
    r"ceramic|porcelain|pottery|earthenware|stoneware|metalwork|furniture|sculpture|glass|jewel|vessel|vase|bowl|"
    r"teapot|lacquer|bronze|silver|\bgold\b|coin|ivory|jade|enamel|arms|armor|vessels|tableware|decorative art",
    re.I,
)

_save_lock = threading.Lock()


class ArchiveError(Exception):
    """An archive answered in a way we can't use."""


class DownloadTooLargeError(ArchiveError):
    """A photo bigger than we are willing to download."""


class ArchiveBlockedError(ArchiveError):
    """An archive kept turning us away after every backoff."""


# What one picture's fetch can fail with: network and HTTP errors (OSError), a body that
# isn't JSON or an image (ValueError, OSError), or a record missing what we expected.
FETCH_ERRORS = (OSError, ValueError, KeyError, IndexError, TypeError, AttributeError, ArchiveError, Image.DecompressionBombError)


def _request(url: str, timeout: int = 60, accept: str | None = None) -> bytes:
    headers = {"User-Agent": USER_AGENT}
    if accept:
        headers["Accept"] = accept
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as response:
        length = int(response.headers.get("Content-Length") or 0)
        if length > MAX_DOWNLOAD_BYTES:
            raise DownloadTooLargeError(f"too large to download ({length} bytes)")
        return response.read(MAX_DOWNLOAD_BYTES + 1)


class Pacer:
    """Spaces out calls to one archive and waits out a block when it turns us away."""

    def __init__(self, name: str, interval: float) -> None:
        self.name = name
        self.interval = interval
        self._last = 0.0

    def _take_turn(self, extra_wait: float = 0.0) -> None:
        # The archives ask clients to pace their calls, so this wait really is about time.
        wait = max(extra_wait, self.interval - (time.monotonic() - self._last))
        if wait > 0:
            time.sleep(wait)
        self._last = time.monotonic()

    def json(self, url: str, accept: str | None = None) -> dict:
        backoff = 0.0
        for attempt in range(BLOCKED_RETRIES + 1):
            self._take_turn(backoff)
            last_try = attempt == BLOCKED_RETRIES
            try:
                body = _request(url, accept=accept)
            except urllib.error.HTTPError as error:
                if error.code not in (403, 429) or last_try:
                    raise
                logger.warning("{} is turning requests away; waiting {}s", self.name, BLOCKED_BACKOFF_SECONDS)
                backoff = BLOCKED_BACKOFF_SECONDS
                continue
            try:
                return json.loads(body)
            except json.JSONDecodeError:
                # A block page arrives as HTML with a 200.
                if last_try:
                    raise
                logger.warning("{} answered with a block page; waiting {}s", self.name, BLOCKED_BACKOFF_SECONDS)
                backoff = BLOCKED_BACKOFF_SECONDS
        raise ArchiveBlockedError(f"{self.name} kept turning requests away")

    def bytes(self, url: str) -> bytes:
        self._take_turn()
        return _request(url, timeout=120)


def _load(path: Path) -> dict:
    return json.loads(path.read_text()) if path.is_file() else {}


def _save(path: Path, data: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(f".{threading.get_ident()}.tmp")
    tmp.write_text(json.dumps(data, indent=1, ensure_ascii=False))
    tmp.replace(path)


def safe_id(native: object) -> str:
    return re.sub(r"[^A-Za-z0-9_.-]", "_", str(native))[:80]


class Found(FrozenModel):
    """One search hit: enough to fetch its photo, plus the museum's own record."""

    native_id: str
    image_url: str
    record: dict
    title: str
    date: str
    maker: str
    page_url: str
    classification: str
    public_domain: bool = True


# ---- the archives ----------------------------------------------------------


class Archive(Protocol):
    """One museum's open-access collection: search it, then fetch a hit's record and photo."""

    key: str
    name: str
    pacer: Pacer

    def search(self, query: str) -> list[str]: ...

    def fetch(self, native_id: str) -> Found | None: ...



def _first(items: object, key: str) -> str:
    if isinstance(items, list) and items and isinstance(items[0], dict):
        return str(items[0].get(key) or "")
    return ""


class Met:
    key, name = "met", "The Metropolitan Museum of Art"
    pacer = Pacer("The Met", 1.0)

    def search(self, query: str) -> list[str]:
        url = f"https://collectionapi.metmuseum.org/public/collection/v1.1/search?hasImages=true&isPublicDomain=true&limit=60&q={urllib.parse.quote(query)}"
        return [str(i) for i in (self.pacer.json(url).get("objectIDs") or [])]

    def fetch(self, native_id: str) -> Found | None:
        record = self.pacer.json(f"https://collectionapi.metmuseum.org/public/collection/v1/objects/{native_id}")
        if not record.get("primaryImage"):
            return None
        return Found(
            native_id=native_id,
            image_url=record["primaryImage"],
            record=record,
            title=str(record.get("title") or "Untitled"),
            date=str(record.get("objectDate") or ""),
            maker=str(record.get("artistDisplayName") or record.get("culture") or ""),
            page_url=str(record.get("objectURL") or ""),
            classification=" ".join(str(record.get(k) or "") for k in ("classification", "objectName", "department")),
            public_domain=bool(record.get("isPublicDomain")),
        )


class ArtInstituteChicago:
    key, name = "aic", "Art Institute of Chicago"
    pacer = Pacer("Art Institute of Chicago", 0.6)

    def search(self, query: str) -> list[str]:
        url = (
            "https://api.artic.edu/api/v1/artworks/search?limit=60&fields=id&query%5Bterm%5D%5Bis_public_domain%5D=true"
            f"&q={urllib.parse.quote(query)}"
        )
        return [str(hit["id"]) for hit in self.pacer.json(url).get("data", [])]

    def fetch(self, native_id: str) -> Found | None:
        record = self.pacer.json(f"https://api.artic.edu/api/v1/artworks/{native_id}")
        data = record.get("data") or {}
        if not data.get("image_id"):
            return None
        base = (record.get("config") or {}).get("iiif_url") or "https://www.artic.edu/iiif/2"
        return Found(
            native_id=native_id,
            # Chicago's image server only serves its listed widths, of which 1686 is the largest.
            image_url=f"{base}/{data['image_id']}/full/1686,/0/default.jpg",
            record=record,
            title=str(data.get("title") or "Untitled"),
            date=str(data.get("date_display") or ""),
            maker=str(data.get("artist_title") or data.get("place_of_origin") or ""),
            page_url=f"https://www.artic.edu/artworks/{native_id}",
            classification=" ".join(str(data.get(k) or "") for k in ("artwork_type_title", "classification_title", "medium_display")),
            public_domain=bool(data.get("is_public_domain")),
        )


class Cleveland:
    key, name = "cma", "Cleveland Museum of Art"
    pacer = Pacer("Cleveland Museum of Art", 0.5)

    def __init__(self) -> None:
        self._hits: dict[str, dict] = {}

    def search(self, query: str) -> list[str]:
        url = f"https://openaccess-api.clevelandart.org/api/artworks/?cc0=1&has_image=1&limit=60&q={urllib.parse.quote(query)}"
        ids = []
        for item in self.pacer.json(url).get("data", []):
            self._hits[str(item["id"])] = item
            ids.append(str(item["id"]))
        return ids

    def fetch(self, native_id: str) -> Found | None:
        record = self._hits.get(native_id) or self.pacer.json(f"https://openaccess-api.clevelandart.org/api/artworks/{native_id}").get("data", {})
        images = record.get("images") or {}
        image = images.get("print") or images.get("web") or {}
        if not image.get("url"):
            return None
        return Found(
            native_id=native_id,
            image_url=image["url"],
            record=record,
            title=str(record.get("title") or "Untitled"),
            date=str(record.get("creation_date") or ""),
            maker=_first(record.get("creators"), "description") or ", ".join(record.get("culture") or []),
            page_url=str(record.get("url") or ""),
            classification=" ".join(str(record.get(k) or "") for k in ("type", "technique", "department")),
            public_domain=record.get("share_license_status") == "CC0",
        )


class StatensMuseum:
    key, name = "smk", "SMK, National Gallery of Denmark"
    pacer = Pacer("SMK", 0.5)

    def __init__(self) -> None:
        self._hits: dict[str, dict] = {}

    def search(self, query: str) -> list[str]:
        filters = urllib.parse.quote("[public_domain:true],[has_image:true]")
        url = f"https://api.smk.dk/api/v1/art/search/?keys={urllib.parse.quote(query)}&filters={filters}&offset=0&rows=60&lang=en"
        ids = []
        for item in self.pacer.json(url).get("items") or []:
            native = safe_id(item.get("id") or item.get("object_number"))
            self._hits[native] = item
            ids.append(native)
        return ids

    def fetch(self, native_id: str) -> Found | None:
        record = self._hits.get(native_id)
        if not record or not (record.get("image_iiif_id") or record.get("image_native")):
            return None
        titles = record.get("titles") or []
        title = next((t.get("title") for t in titles if str(t.get("language", "")).startswith(("en", "engelsk"))), None) or _first(titles, "title")
        iiif = record.get("image_iiif_id")
        return Found(
            native_id=native_id,
            image_url=f"{iiif}/full/!{SAVED_LONG_SIDE},{SAVED_LONG_SIDE}/0/default.jpg" if iiif else str(record["image_native"]),
            record=record,
            title=str(title or "Untitled"),
            date=_first(record.get("production_date"), "period"),
            maker=_first(record.get("production"), "creator"),
            page_url=str(record.get("frontend_url") or ""),
            classification=" ".join(str(o.get("name") or "") for o in record.get("object_names") or []),
            public_domain=bool(record.get("public_domain")),
        )


AAT_ENGLISH = "http://vocab.getty.edu/aat/300388277"


def _english(entries: object, kind: str) -> str:
    """The English text of a Linked Art name/notation list, falling back to any."""
    if not isinstance(entries, list):
        return ""
    texts = []
    for entry in entries:
        if not isinstance(entry, dict) or (kind and entry.get("type") != kind):
            continue
        langs = [lang.get("id") for lang in entry.get("language") or [] if isinstance(lang, dict)]
        texts.append((AAT_ENGLISH not in langs, str(entry.get("content") or "")))
    texts.sort(key=lambda t: t[0])
    return texts[0][1] if texts else ""


class Rijksmuseum:
    key, name = "rijks", "Rijksmuseum"
    pacer = Pacer("Rijksmuseum", 0.5)

    def search(self, query: str) -> list[str]:
        url = f"https://data.rijksmuseum.nl/search/collection?description={urllib.parse.quote(query)}&imageAvailable=true"
        page = self.pacer.json(url, accept="application/ld+json")
        return [item["id"].rsplit("/", 1)[-1] for item in page.get("orderedItems") or []]

    def fetch(self, native_id: str) -> Found | None:
        record = self.pacer.json(f"https://id.rijksmuseum.nl/{native_id}", accept="application/ld+json")
        image = ""
        licence = ""
        for subject in record.get("subject_of") or []:
            for carrier in subject.get("digitally_carried_by") or []:
                for point in carrier.get("access_point") or []:
                    if "iiif" in str(point.get("id")):
                        image = point["id"]
                licence = licence or " ".join(str(r.get("_label") or "") for r in carrier.get("referred_to_by") or [])
        if not image:
            return None
        number = next(
            (str(i.get("content")) for i in record.get("identified_by") or [] if i.get("type") == "Identifier"),
            native_id,
        )
        maker = ""
        date = ""
        production = record.get("produced_by") or {}
        if isinstance(production, list):
            production = production[0] if production else {}
        for part in production.get("part") or [production]:
            if not isinstance(part, dict):
                continue
            # The maker's name is spelled out in the production's English statement, "painter: Name (signed)".
            statement = _english(part.get("referred_to_by"), "LinguisticObject")
            if statement and not maker:
                maker = re.sub(r"\s*\(.*?\)", "", statement.split(":", 1)[-1]).strip()
        timespan = production.get("timespan") or {}
        if isinstance(timespan, list):
            timespan = timespan[0] if timespan else {}
        date = _english(timespan.get("identified_by"), "Name") or str(timespan.get("begin_of_the_begin") or "")[:4]
        kinds = []
        for entry in record.get("classified_as") or []:
            notes = [n for n in entry.get("notation") or [] if isinstance(n, dict)]
            kinds.append(next((str(n.get("@value")) for n in notes if n.get("@language") == "en"), ""))
        return Found(
            native_id=native_id,
            image_url=image.replace("/full/max/", f"/full/!{SAVED_LONG_SIDE},{SAVED_LONG_SIDE}/"),
            record=record,
            title=_english(record.get("identified_by"), "Name") or "Untitled",
            date=date,
            maker="" if maker == "anonymous" else maker,
            page_url=f"https://www.rijksmuseum.nl/en/collection/{urllib.parse.quote(number)}",
            classification=" ".join(kinds),
            public_domain="public domain" in licence.lower() or not licence,
        )


class Wellcome:
    key, name = "wellcome", "Wellcome Collection"
    pacer = Pacer("Wellcome Collection", 0.4)

    def __init__(self) -> None:
        self._hits: dict[str, dict] = {}

    def search(self, query: str) -> list[str]:
        url = (
            "https://api.wellcomecollection.org/catalogue/v2/works?items.locations.license=pdm&workType=k"
            f"&include=items,production,contributors,genres,subjects&pageSize=60&query={urllib.parse.quote(query)}"
        )
        ids = []
        for work in self.pacer.json(url).get("results") or []:
            self._hits[work["id"]] = work
            ids.append(work["id"])
        return ids

    def fetch(self, native_id: str) -> Found | None:
        record = self._hits.get(native_id)
        if not record:
            return None
        image = ""
        for item in record.get("items") or []:
            for location in item.get("locations") or []:
                if (location.get("locationType") or {}).get("id") == "iiif-image":
                    image = str(location.get("url") or "").replace("/info.json", "")
        if not image:
            return None
        production = record.get("production") or []
        date = production[0]["dates"][0]["label"] if production and production[0].get("dates") else ""
        contributors = record.get("contributors") or []
        maker = (contributors[0].get("agent") or {}).get("label", "") if contributors else ""
        return Found(
            native_id=native_id,
            # Wellcome's image server refuses confined sizes but serves a width.
            image_url=f"{image}/full/{SAVED_LONG_SIDE},/0/default.jpg",
            record=record,
            title=str(record.get("title") or "Untitled"),
            date=str(date),
            maker=str(maker),
            page_url=f"https://wellcomecollection.org/works/{native_id}",
            classification=" ".join(str(g.get("label") or "") for g in record.get("genres") or []),
        )


ARCHIVES: dict[str, Callable[[], Archive]] = {
    "met": Met,
    "aic": ArtInstituteChicago,
    "cma": Cleveland,
    "smk": StatensMuseum,
    "rijks": Rijksmuseum,
    "wellcome": Wellcome,
}
SOURCE_NAMES = {
    "met": Met.name,
    "aic": ArtInstituteChicago.name,
    "cma": Cleveland.name,
    "smk": StatensMuseum.name,
    "rijks": Rijksmuseum.name,
    "wellcome": Wellcome.name,
}


# ---- checking a photo -------------------------------------------------------


def sharpness(image: Image.Image) -> float:
    """How much fine detail the middle of a photo holds, measured at a fixed size."""
    gray = image.convert("L")
    gray.thumbnail((1200, 1200))
    w, h = gray.size
    middle = gray.crop((w // 4, h // 4, w * 3 // 4, h * 3 // 4))
    laplacian = middle.filter(ImageFilter.Kernel((3, 3), [0, 1, 0, 1, -4, 1, 0, 1, 0], scale=1, offset=128))
    return float(ImageStat.Stat(laplacian).var[0])


def dominant_color(image: Image.Image) -> str:
    """The most common colour in the middle of a photo, where a scrap is torn from."""
    small = image.convert("RGB")
    small.thumbnail((200, 200))
    w, h = small.size
    middle = small.crop((w // 5, h // 5, w * 4 // 5, h * 4 // 5)).quantize(colors=5)
    palette = middle.getpalette() or []
    counts = sorted(middle.getcolors() or [], reverse=True)
    top = counts[0][1] if counts else 0
    index = top if isinstance(top, int) else 0
    r, g, b = palette[index * 3 : index * 3 + 3]
    return f"#{r:02x}{g:02x}{b:02x}"


def color_distance(a: str, b: str) -> float:
    """Perceptual-ish distance between two colours (the 'redmean' weighting)."""
    r1, g1, b1 = (int(a[i : i + 2], 16) for i in (1, 3, 5))
    r2, g2, b2 = (int(b[i : i + 2], 16) for i in (1, 3, 5))
    rm = (r1 + r2) / 2
    return ((2 + rm / 256) * (r1 - r2) ** 2 + 4 * (g1 - g2) ** 2 + (2 + (255 - rm) / 256) * (b1 - b2) ** 2) ** 0.5


def classify(classification: str, title: str, query_kind: str) -> str:
    """Which kind of picture this is: the museum's own type first, then the search."""
    if TEXTILE_WORDS.search(classification):
        return "textiles"
    if OBJECT_WORDS.search(classification):
        return "objects"
    if query_kind in ("objects", "textiles"):
        # Found by an object search but it's a picture: sort it by what it shows.
        for kind in ("landscape", "flowers", "animals", "people"):
            if any(word in title.lower() for word in KIND_QUERIES[kind]):
                return kind
        return "patterns" if re.search(r"design|ornament|pattern", classification + title, re.I) else query_kind
    return query_kind


def assess(archive: Archive, native_id: str, query_kind: str, scores: dict) -> dict:
    """Fetch one picture, check its photo, and record the verdict. Cached per picture."""
    source = archive.key
    scrap_id = f"{source}-{safe_id(native_id)}"
    if scrap_id in scores:
        return scores[scrap_id]
    verdict: dict = {"id": scrap_id}
    folder = IMAGES_DIR / source
    try:
        found = archive.fetch(native_id)
        if found is None:
            verdict["status"] = "no_image"
        elif not found.public_domain:
            verdict["status"] = "not_public_domain"
        else:
            _save(folder / f"{safe_id(native_id)}.json", found.record)
            image = Image.open(io.BytesIO(archive.pacer.bytes(found.image_url)))
            image.load()
            verdict.update(source_w=image.width, source_h=image.height)
            if min(image.size) < MIN_SHORT_SIDE or max(image.size) < MIN_LONG_SIDE:
                verdict["status"] = "too_small"
            else:
                verdict["sharpness"] = round(sharpness(image), 1)
                if verdict["sharpness"] < MIN_SHARPNESS:
                    verdict["status"] = "blurry"
                else:
                    saved = image.convert("RGB")
                    saved.thumbnail((SAVED_LONG_SIDE, SAVED_LONG_SIDE), Image.Resampling.LANCZOS)
                    folder.mkdir(parents=True, exist_ok=True)
                    saved.save(folder / f"{safe_id(native_id)}.jpg", quality=86)
                    verdict.update(
                        status="kept",
                        w=saved.width,
                        h=saved.height,
                        color=dominant_color(saved),
                        kind=classify(found.classification, found.title, query_kind),
                        source=source,
                        title=found.title[:300],
                        date=found.date[:120],
                        maker=found.maker[:200],
                        url=found.page_url,
                        classification=found.classification[:200],
                    )
    except FETCH_ERRORS as error:  # one bad picture must not stop the run
        verdict.update(status="failed", error=str(error)[:200])
    with _save_lock:
        scores[scrap_id] = verdict
        _save(SCORES_PATH, scores)
    logger.info("{}: {}", scrap_id, verdict.get("status"))
    return verdict


# ---- building the pool ------------------------------------------------------


def write_pool(scores: dict) -> int:
    """Every kept picture whose photo is on disk, as the gallery reads it."""
    pool = []
    with _save_lock:
        snapshot = list(scores.items())
    for scrap_id, verdict in snapshot:
        if verdict.get("status") != "kept" or not verdict.get("source"):
            continue
        source, native = scrap_id.split("-", 1)
        if not (IMAGES_DIR / source / f"{native}.jpg").is_file():
            continue
        pool.append({k: verdict.get(k) for k in ("id", "source", "title", "date", "maker", "url", "w", "h", "color", "sharpness", "kind")})
    with _save_lock:
        _save(POOL_PATH, {"built_at": datetime.now(timezone.utc).isoformat(), "scraps": pool})
    return len(pool)


def gather_source(source: str, scores: dict, searches: dict, per_kind: int, look: int) -> None:
    archive = ARCHIVES[source]()
    for kind in KINDS:
        with _save_lock:
            snapshot = list(scores.values())
        kept = sum(1 for v in snapshot if v.get("source") == source and v.get("status") == "kept" and v.get("kind") == kind)
        looked = 0
        id_lists = []
        for query in KIND_QUERIES[kind]:
            key = f"{source}:{query}"
            try:
                ids = archive.search(query)
            except FETCH_ERRORS as error:  # one failed search must not stop the run
                logger.warning("{} search {!r} failed: {}", source, query, error)
                ids = searches.get(key, [])
            with _save_lock:
                searches[key] = ids
                _save(SEARCHES_PATH, searches)
            id_lists.append(ids)
        # Walk the searches in turn, a few results from each, so one phrase can't fill the kind.
        for rank in range(60):
            for ids in id_lists:
                if kept >= per_kind or looked >= look or rank >= len(ids):
                    continue
                scrap_id = f"{source}-{safe_id(ids[rank])}"
                if scrap_id in scores:
                    continue
                looked += 1
                if assess(archive, ids[rank], kind, scores).get("status") == "kept":
                    kept += 1
            if kept >= per_kind or looked >= look:
                break
        logger.info("{} {}: {} kept", source, kind, kept)
        write_pool(scores)


def migrate_legacy_met(scores: dict) -> None:
    """Move the first version's Met-only files and verdicts into the shared layout."""
    met_dir = IMAGES_DIR / "met"
    legacy = [k for k in scores if k.isdigit()]
    if not legacy:
        return
    met_dir.mkdir(parents=True, exist_ok=True)
    searches = _load(SEARCHES_PATH)
    query_of: dict[str, str] = {}
    for query, ids in searches.items():
        if ":" in query:
            continue
        for object_id in ids:
            query_of.setdefault(str(object_id), query)
    for key in legacy:
        verdict = scores.pop(key)
        new_id = f"met-{key}"
        for suffix in (".jpg", ".json"):
            old = IMAGES_DIR / f"{key}{suffix}"
            if old.is_file():
                old.replace(met_dir / f"{key}{suffix}")
        verdict["id"] = new_id
        if verdict.get("status") == "kept":
            record = _load(met_dir / f"{key}.json")
            classification = " ".join(str(record.get(k) or "") for k in ("classification", "objectName", "department"))
            query = query_of.get(key, "")
            query_kind = next((kind for kind, words in LEGACY_QUERY_KINDS if re.search(words, query, re.I)), "patterns")
            verdict.update(
                source="met",
                title=str(record.get("title") or "Untitled")[:300],
                date=str(record.get("objectDate") or "")[:120],
                maker=str(record.get("artistDisplayName") or record.get("culture") or "")[:200],
                url=str(record.get("objectURL") or ""),
                classification=classification[:200],
                kind=classify(classification, str(record.get("title") or ""), query_kind),
            )
        scores[new_id] = verdict
    _save(SCORES_PATH, scores)
    logger.info("moved {} earlier Met pictures into the shared pool", len(legacy))


LEGACY_QUERY_KINDS = [
    ("textiles", r"textile|silk|carpet|lace|embroider|brocade|velvet|tapestr"),
    ("flowers", r"botanical|rose|peony|poppy|cherry|leaves"),
    ("landscape", r"landscape|seascape|sky"),
    ("objects", r"porcelain|vessel|jar|vase|lacquer|bronze|wood|furniture|jewel|coin|carving|ceramic|silver|amber|lapis|figure"),
    ("patterns", r"wallpaper|tile|manuscript|parchment"),
]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--source", action="append", choices=sorted(ARCHIVES), help="archive to gather from (default: all, at once)")
    parser.add_argument("--per-kind", type=int, default=PER_KIND, help="pictures to keep per kind per archive")
    parser.add_argument("--look", type=int, default=LOOK_PER_KIND, help="most pictures to check per kind per archive")
    args = parser.parse_args()
    scores, searches = _load(SCORES_PATH), _load(SEARCHES_PATH)
    migrate_legacy_met(scores)
    write_pool(scores)
    sources = args.source or list(ARCHIVES)
    random.shuffle(sources)
    threads = [threading.Thread(target=gather_source, args=(s, scores, searches, args.per_kind, args.look), name=s) for s in sources]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    logger.info("pool holds {} pictures", write_pool(scores))


if __name__ == "__main__":
    main()
