#!/usr/bin/env python3
"""Local writing studio and static-edition publisher for the PhD proposal."""

import argparse
import base64
import binascii
import functools
import json
import mimetypes
import os
import re
import sqlite3
import sys
import tempfile
import threading
import webbrowser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit


STUDIO = Path(__file__).resolve().parent
ROOT = STUDIO.parent
EDITION = ROOT / "phd" / "edition.json"
MAX_BODY = 32 * 1024 * 1024
MAX_IMAGE = 3 * 1024 * 1024
ID = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
MARKER = re.compile(r"\[\[([^\[\]\n]*)\]\]")
BIBLIOGRAPHIC = ("id", "author", "title", "year", "publication", "url", "locator", "citationLabel")
FIGURE = ("id", "src", "alt", "caption", "credit", "sourceId")
PAGE_PLAN = [
    ("Research premise", ("Abstract", "Research context")),
    ("State of the art", ("Literature and precedents", "Research gap")),
    ("Research design", ("Research questions", "Aims and objectives", "Methods")),
    ("Contribution and host", ("Anticipated publication formats", "Why LUS")),
]


class InputError(Exception):
    def __init__(self, message, status=HTTPStatus.UNPROCESSABLE_ENTITY):
        super().__init__(message)
        self.status = status


def blank_draft():
    pages = [{"heading": heading, "sections": [{"heading": name, "body": ""} for name in sections]}
             for heading, sections in PAGE_PLAN]
    return {"title": "", "subtitle": "", "status": "Working draft", "motivation": "", "pages": pages,
            "sources": [], "figures": [], "timeline": ""}


def initial_draft(edition):
    if edition.is_file():
        previous = json.loads(edition.read_text(encoding="utf-8"))
        if previous is not None:
            for figure in previous.get("figures", []):
                figure["include"] = True
            return normalize(previous)
    return blank_draft()


def strings(record, fields):
    if not isinstance(record, dict):
        raise InputError("Each record must be a JSON object.")
    values = {key: record.get(key, "") for key in fields}
    if any(not isinstance(value, str) for value in values.values()):
        raise InputError("Text fields must contain strings.")
    return values


def sequence(record, key):
    result = record.get(key, [])
    if not isinstance(result, list):
        raise InputError(f"{key.capitalize()} must be a list.")
    return result


def check_id(value, seen, kind):
    if not ID.fullmatch(value) or value in seen:
        raise InputError(f"Each {kind} needs a unique lowercase identifier using letters, numbers or hyphens.")
    seen.add(value)


def normalize(draft):
    """Validate shared structure, preserving incomplete writing for later editing."""
    result = strings(draft, ("title", "subtitle", "motivation", "timeline"))
    result["status"] = draft.get("status", "Working draft")
    if result["status"] not in ("Working draft", "Application edition"):
        raise InputError("Choose Working draft or Application edition for the edition status.")
    pages = []
    for page in sequence(draft, "pages"):
        item = strings(page, ("heading",))
        item["sections"] = [strings(s, ("heading", "body")) for s in sequence(page, "sections")]
        pages.append(item)
    if len(pages) != 4:
        raise InputError("The outline needs four manuscript pages.")
    result["pages"] = pages

    sources = []
    seen = set()
    for source in sequence(draft, "sources"):
        item = strings(source, BIBLIOGRAPHIC + ("quote", "notes"))
        check_id(item["id"], seen, "source")
        item["tags"] = sequence(source, "tags")
        if any(not isinstance(tag, str) for tag in item["tags"]):
            raise InputError("Source tags must be text.")
        sources.append(item)
    result["sources"] = sources

    figures = []
    seen = set()
    for figure in sequence(draft, "figures"):
        item = strings(figure, FIGURE)
        check_id(item["id"], seen, "figure")
        item["include"] = figure.get("include", False)
        if type(item["include"]) is not bool:
            raise InputError("Choose whether each figure belongs in the edition.")
        if item["src"].startswith("data:") and not valid_image(item["src"]):
            raise InputError("Choose a JPEG, PNG or WebP image under 3 MiB.")
        figures.append(item)
    result["figures"] = figures
    return result


def web_link(value, schemes):
    if not value or any(ord(c) < 32 or c in "\\ " for c in value):
        return False
    try:
        parts = urlsplit(value)
        return bool(parts.scheme in schemes and parts.hostname and
                    parts.username is None and parts.password is None)
    except ValueError:
        return False


def valid_image(src):
    media, sep, data = src.partition(",")
    signatures = {"data:image/png;base64": b"\x89PNG\r\n\x1a\n",
                  "data:image/jpeg;base64": b"\xff\xd8\xff",
                  "data:image/webp;base64": b"RIFF"}
    if not sep or media not in signatures or len(data) > (MAX_IMAGE + 2) // 3 * 4:
        return False
    try:
        raw = base64.b64decode(data, validate=True)
    except (binascii.Error, ValueError):
        return False
    if len(raw) > MAX_IMAGE or not raw.startswith(signatures[media]):
        return False
    return media != "data:image/webp;base64" or raw[8:12] == b"WEBP"


def image_link(src):
    if src.startswith("data:"):
        return valid_image(src)
    if web_link(src, ("https",)):
        return True
    # Only existing, portfolio-owned image files are accepted as relative links.
    match = re.fullmatch(r"(?:\.\./|/)files/([^/\\%?#]+\.(?:png|jpg|jpeg|webp))", src, re.I)
    return bool(match and (ROOT / "files" / match[1]).is_file())


def public_edition(draft, strict):
    """Construct from an allowlist so uncited records and private fields never leave the studio."""
    edition = {key: draft[key] for key in ("title", "subtitle", "motivation", "pages", "timeline")}
    edition["status"] = draft.get("status", "Working draft")
    manuscript = [draft["motivation"]]
    errors = []
    application = edition["status"] == "Application edition"
    if application:
        if not draft["title"].strip() or not draft["motivation"].strip():
            errors.append("Add a research title and a motivation statement.")
        if len(MARKER.sub(" ", draft["motivation"]).split()) > 200:
            errors.append("The motivation statement exceeds 200 words.")
    for number, page in enumerate(draft["pages"], 1):
        if application and (
            not page["heading"].strip() or not page["sections"] or
            any(not s["heading"].strip() or not s["body"].strip() for s in page["sections"])
        ):
            errors.append(f"Finish the heading and sections on page {number}.")
        manuscript.append(page["heading"])
        for section in page["sections"]:
            manuscript.extend((section["heading"], section["body"]))
    manuscript.append(draft["timeline"])

    source_by_id = {s["id"]: s for s in draft["sources"]}
    selected_figures = {f["id"]: f for f in draft["figures"] if f["include"]}
    cited_sources = {}
    for key in dict.fromkeys(MARKER.findall("\n".join(manuscript))):
        if key.startswith("fig:"):
            if key[4:] not in selected_figures:
                errors.append(f"The figure citation [[{key}]] needs a matching illustration selected for the addenda.")
        elif key not in source_by_id:
            errors.append(f"The citation [[{key}]] has no matching source.")
        else:
            cited_sources[key] = source_by_id[key]
    # Plate credits are read after the manuscript. Reuse any existing reference number.
    for figure in selected_figures.values():
        key = figure.get("sourceId", "")
        if key and key not in source_by_id:
            errors.append(f"Choose a library source for figure {figure['id']}, or clear its source.")
        elif key:
            cited_sources[key] = source_by_id[key]

    references = []
    for key, source in cited_sources.items():
        item = strings(source, BIBLIOGRAPHIC)
        if not item["title"].strip():
            errors.append(f"Add a title to cited source {key}.")
        if item["url"] and not web_link(item["url"], ("http", "https")):
            errors.append(f"Use a full web address for cited source {key}.")
            item["url"] = ""
        references.append(item)
    edition["sources"] = references

    figures = []
    for figure in selected_figures.values():
        item = strings(figure, FIGURE)
        if not image_link(item["src"]):
            errors.append(f"Choose a valid image for figure {item['id']}.")
            item["src"] = ""
        if any(not item[key].strip() for key in ("alt", "caption", "credit")):
            errors.append(f"Add alternative text, a caption and a credit for figure {item['id']}.")
        figures.append(item)
    if len(figures) > 3:
        errors.append("Select at most three illustrations for the addenda.")
    edition["figures"] = figures
    if strict and errors:
        raise InputError(" ".join(errors))
    return edition


def default_data_dir():
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / "PhD Proposal"
    base = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share")
    return base / "phd-proposal"


class Notebook:
    def __init__(self, data_dir, edition=EDITION):
        data_dir = data_dir.expanduser().resolve()
        if data_dir == ROOT or ROOT in data_dir.parents:
            raise ValueError("Choose a private data directory outside the portfolio checkout.")
        data_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.path = data_dir / "studio.sqlite3"
        if self.path.is_symlink():
            raise ValueError("The studio database cannot be a symbolic link.")
        self.edition = edition
        # Create with private permissions before SQLite opens it.
        with os.fdopen(os.open(self.path, os.O_CREAT | os.O_RDWR, 0o600), "rb+"):
            pass
        with sqlite3.connect(self.path) as db:
            db.execute("CREATE TABLE IF NOT EXISTS manuscript "
                       "(id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL, draft TEXT NOT NULL)")
            db.execute("BEGIN IMMEDIATE")
            if db.execute("SELECT 1 FROM manuscript WHERE id=1").fetchone() is None:
                db.execute("INSERT INTO manuscript VALUES (1, 1, ?)", (json.dumps(initial_draft(edition)),))

    def read(self):
        with sqlite3.connect(self.path) as db:
            revision, value = db.execute("SELECT revision, draft FROM manuscript WHERE id=1").fetchone()
        draft = json.loads(value)
        draft.setdefault("status", "Working draft")
        for source in draft["sources"]:
            source.setdefault("citationLabel", "")
        for figure in draft["figures"]:
            figure.setdefault("sourceId", "")
        return {"revision": revision, "draft": draft}

    @staticmethod
    def check_revision(db, revision):
        actual, = db.execute("SELECT revision FROM manuscript WHERE id=1").fetchone()
        if type(revision) is not int or actual != revision:
            raise InputError("This draft changed in another tab. Reload the latest version before continuing.",
                             HTTPStatus.CONFLICT)

    def save(self, revision, draft):
        draft = normalize(draft)
        with sqlite3.connect(self.path, timeout=15) as db:
            db.execute("BEGIN IMMEDIATE")
            self.check_revision(db, revision)
            db.execute("UPDATE manuscript SET revision=revision+1, draft=? WHERE id=1",
                       (json.dumps(draft, ensure_ascii=False),))
        return {"revision": revision + 1, "draft": draft}

    def publish(self, revision):
        with sqlite3.connect(self.path, timeout=15) as db:
            # Serialize file replacement with saves and other publications.
            db.execute("BEGIN IMMEDIATE")
            self.check_revision(db, revision)
            raw, = db.execute("SELECT draft FROM manuscript WHERE id=1").fetchone()
            edition = public_edition(json.loads(raw), strict=True)
            self.edition.parent.mkdir(exist_ok=True)
            with tempfile.NamedTemporaryFile("w", dir=self.edition.parent, encoding="utf-8",
                                             prefix=".edition-", delete=False) as out:
                tmp = Path(out.name)
                try:
                    json.dump(edition, out, ensure_ascii=False, indent=2)
                    out.write("\n")
                    out.flush()
                    os.fsync(out.fileno())
                    os.replace(tmp, self.edition)
                finally:
                    tmp.unlink(missing_ok=True)
        return {"ok": True, "revision": revision}


class Handler(BaseHTTPRequestHandler):
    server_version = "ProposalStudio/1"

    def __init__(self, *args, notebook, **kwargs):
        self.notebook = notebook
        super().__init__(*args, **kwargs)

    def respond(self, status, body=b"", content_type="application/json; charset=utf-8", location=None):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        # The portfolio's live analytics must never run on the origin that serves private drafts.
        self.send_header("Content-Security-Policy",
                         "script-src 'self'; connect-src 'self'; object-src 'none'; "
                         "frame-ancestors 'self'; base-uri 'self'; form-action 'self'")
        if location:
            self.send_header("Location", location)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def json(self, status, value):
        self.respond(status, json.dumps(value, ensure_ascii=True).encode("ascii"))

    def request_path(self):
        host = self.headers.get("Host", "")
        port = self.server.server_address[1]
        if host not in (f"127.0.0.1:{port}", f"localhost:{port}"):
            raise InputError("Use the local studio address printed at startup.", HTTPStatus.FORBIDDEN)
        if self.headers.get("Sec-Fetch-Site") == "cross-site" and self.headers.get("Sec-Fetch-Mode") != "navigate":
            raise InputError("Cross-site requests are unavailable.", HTTPStatus.FORBIDDEN)
        path = unquote(urlsplit(self.path).path)
        if not path.startswith("/") or "//" in path or "\\" in path or any(
            p.startswith(".") for p in path.split("/")
        ):
            raise InputError("Page not found.", HTTPStatus.NOT_FOUND)
        return path

    def request_object(self):
        origin = self.headers.get("Origin")
        if origin is not None and origin != "http://" + self.headers["Host"]:
            raise InputError("Only the local writing studio can make changes.", HTTPStatus.FORBIDDEN)
        if self.headers.get_content_type() != "application/json":
            raise InputError("Send JSON data to change a draft.", HTTPStatus.UNSUPPORTED_MEDIA_TYPE)
        try:
            length = int(self.headers.get("Content-Length", ""))
        except ValueError:
            raise InputError("A content length is required.", HTTPStatus.LENGTH_REQUIRED)
        if not 0 < length <= MAX_BODY:
            raise InputError("The draft must be under 32 MiB.", HTTPStatus.REQUEST_ENTITY_TOO_LARGE)
        try:
            obj = json.loads(self.rfile.read(length).decode("utf-8"))
        except (ValueError, RecursionError):
            raise InputError("The request must contain valid JSON.", HTTPStatus.BAD_REQUEST)
        if not isinstance(obj, dict):
            raise InputError("The request must contain a JSON object.", HTTPStatus.BAD_REQUEST)
        return obj

    def static_file(self, path):
        if path in ("/studio", "/phd"):
            self.respond(HTTPStatus.MOVED_PERMANENTLY, location=path + "/")
            return
        public_files = {"/": "index.html", "/index.html": "index.html", "/style.css": "style.css",
                        "/contents/resume.html": "contents/resume.html", "/phd/": "phd/index.html"}
        studio_files = {"/studio/": "index.html", "/studio/index.html": "index.html",
                        "/studio/studio.css": "studio.css", "/studio/studio.js": "studio.js",
                        "/studio/writing-surface.js": "writing-surface.js",
                        "/studio/evidence-picker.js": "evidence-picker.js",
                        "/studio/evidence-picker.css": "evidence-picker.css"}
        if path in studio_files:
            filename = STUDIO / studio_files[path]
            allowed_dir = STUDIO
        elif path in public_files:
            filename = ROOT / public_files[path]
            allowed_dir = ROOT
        elif path.startswith("/phd/") or path.startswith("/files/"):
            filename = ROOT / path.lstrip("/")
            allowed_dir = ROOT / path.split("/")[1]
            allowed = {".html", ".css", ".js", ".png", ".jpg", ".jpeg", ".webp", ".avif", ".svg",
                       ".pdf", ".woff", ".woff2", ".ico"}
            if filename.suffix.lower() not in allowed and filename != EDITION:
                raise InputError("Page not found.", HTTPStatus.NOT_FOUND)
        else:
            raise InputError("Page not found.", HTTPStatus.NOT_FOUND)
        if allowed_dir not in filename.resolve().parents or not filename.is_file():
            raise InputError("Page not found.", HTTPStatus.NOT_FOUND)
        mime = mimetypes.guess_type(str(filename))[0] or "application/octet-stream"
        self.respond(HTTPStatus.OK, filename.read_bytes(), mime)

    def dispatch(self):
        try:
            path = self.request_path()
            if self.command in ("GET", "HEAD"):
                if path == "/api/draft":
                    self.json(HTTPStatus.OK, self.notebook.read())
                elif path == "/api/preview":
                    self.json(HTTPStatus.OK, public_edition(self.notebook.read()["draft"], strict=False))
                else:
                    self.static_file(path)
            elif (self.command, path) == ("PUT", "/api/draft"):
                obj = self.request_object()
                self.json(HTTPStatus.OK, self.notebook.save(obj.get("revision"), obj.get("draft")))
            elif (self.command, path) == ("POST", "/api/publish"):
                obj = self.request_object()
                self.json(HTTPStatus.OK, self.notebook.publish(obj.get("revision")))
            else:
                raise InputError("Page not found.", HTTPStatus.NOT_FOUND)
        except InputError as exc:
            self.json(exc.status, {"error": str(exc)})
        except (sqlite3.Error, OSError) as exc:
            if isinstance(exc, (ConnectionResetError, BrokenPipeError)):
                return
            self.log_error("Storage error: %s", exc)
            self.json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Storage failed. Check the studio terminal and retry."})

    do_GET = do_HEAD = do_PUT = do_POST = dispatch


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--data-dir", type=Path, default=default_data_dir(),
                        help="directory outside the portfolio for the private SQLite database")
    parser.add_argument("--open", action="store_true", help="open the studio in a browser")
    options = parser.parse_args()
    try:
        notebook = Notebook(options.data_dir)
        handler = functools.partial(Handler, notebook=notebook)
        server = ThreadingHTTPServer(("127.0.0.1", options.port), handler)
    except (InputError, ValueError, OSError, sqlite3.Error) as exc:
        parser.exit(1, f"Could not start the studio: {exc}\n")
    url = f"http://127.0.0.1:{server.server_address[1]}/studio/"
    print(f"Writing studio: {url}\nPrivate database: {notebook.path}", flush=True)
    if options.open:
        threading.Timer(0.2, webbrowser.open, args=(url,)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
