"""pdfprep: the text of each page of a policy PDF or image (POL-04, doc 20 §4). Python standard library only.

POST /extract, body = the file (PDF, PNG or JPEG, at most PDFPREP_MAX_BYTES) -> {"pages": [{"text": "..."}]}.
A PDF page with text is read by pdftotext; a page without is rendered by pdftoppm and read by tesseract.
An image is read by tesseract. Each tool runs as its own process with CPU and memory limits, under one
deadline per file. It masks nothing and calls nothing: it has no network but the one the API reaches it on.
Logs hold sizes, page counts and times, never text. GET /healthz answers 200.
"""
import json
import os
import resource
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MAX_BYTES = int(os.environ.get("PDFPREP_MAX_BYTES", str(5 * 1024 * 1024)))
MAX_PAGES = int(os.environ.get("PDFPREP_MAX_PAGES", "30"))
TIMEOUT = float(os.environ.get("PDFPREP_TIMEOUT_SECONDS", "60"))
MIN_TEXT = 20  # characters below which a PDF page is taken as a scan and read by OCR
TOOL_MEMORY = 768 * 1024 * 1024
SLOTS = threading.BoundedSemaphore(int(os.environ.get("PDFPREP_CONCURRENCY", "2")))


class Refused(Exception):
    def __init__(self, status, code):
        super().__init__(code)
        self.status, self.code = status, code


def limits():
    resource.setrlimit(resource.RLIMIT_AS, (TOOL_MEMORY, TOOL_MEMORY))
    cpu = int(TIMEOUT) + 1
    resource.setrlimit(resource.RLIMIT_CPU, (cpu, cpu))


def run(args, deadline):
    left = deadline - time.monotonic()
    if left <= 0:
        raise Refused(504, "timeout")
    try:
        done = subprocess.run(args, capture_output=True, timeout=left, preexec_fn=limits, check=False)
    except subprocess.TimeoutExpired:
        raise Refused(504, "timeout")
    if done.returncode != 0:
        raise Refused(422, "unreadable")
    return done.stdout.decode("utf-8", "replace")


def kind_of(body):
    if body.startswith(b"%PDF-"):
        return "pdf"
    if body.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if body.startswith(b"\xff\xd8\xff"):
        return "jpeg"
    raise Refused(415, "unsupported_media_type")


def ocr(image, deadline):
    return run(["tesseract", image, "stdout", "-l", "eng", "--psm", "6"], deadline)


def pages_of(body, folder, deadline):
    kind = kind_of(body)
    path = os.path.join(folder, "in." + kind)
    with open(path, "wb") as handle:
        handle.write(body)
    if kind != "pdf":
        return [ocr(path, deadline)]
    info = run(["pdfinfo", path], deadline)
    count = next((int(line.split(":", 1)[1]) for line in info.splitlines() if line.startswith("Pages:")), 0)
    if count < 1:
        raise Refused(422, "unreadable")
    if count > MAX_PAGES:
        raise Refused(422, "too_many_pages")
    pages = []
    for number in range(1, count + 1):
        page = str(number)
        text = run(["pdftotext", "-f", page, "-l", page, "-layout", "-enc", "UTF-8", path, "-"], deadline)
        if len(text.strip()) < MIN_TEXT:
            stem = os.path.join(folder, "page" + page)
            run(["pdftoppm", "-f", page, "-l", page, "-r", "300", "-gray", "-png", "-singlefile", path, stem], deadline)
            text = ocr(stem + ".png", deadline)
            os.remove(stem + ".png")
        pages.append(text)
    return pages


class Handler(BaseHTTPRequestHandler):
    server_version = "pdfprep"
    sys_version = ""
    timeout = 30  # seconds a client may take to send its request

    def answer(self, status, payload):
        data = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        self.answer(200 if self.path == "/healthz" else 404, {"status": "ok"} if self.path == "/healthz" else {"error": "not_found"})

    def do_POST(self):
        started = time.monotonic()
        try:
            if self.path != "/extract":
                raise Refused(404, "not_found")
            length = int(self.headers.get("Content-Length") or "-1")
            if length < 1:
                raise Refused(411, "length_required")
            if length > MAX_BYTES:
                raise Refused(413, "payload_too_large")
            body = self.rfile.read(length)
            if not SLOTS.acquire(timeout=5):
                raise Refused(503, "busy")
            try:
                with tempfile.TemporaryDirectory(prefix="pdfprep-") as folder:
                    pages = pages_of(body, folder, started + TIMEOUT)
            finally:
                SLOTS.release()
            self.answer(200, {"pages": [{"text": text} for text in pages]})
            self.log_message("extract ok bytes=%d pages=%d ms=%d", length, len(pages), (time.monotonic() - started) * 1000)
        except Refused as refused:
            self.answer(refused.status, {"error": refused.code})
            self.log_message("extract refused %s ms=%d", refused.code, (time.monotonic() - started) * 1000)
        except ValueError:
            self.answer(400, {"error": "bad_request"})

    def log_request(self, code="-", size="-"):
        pass  # one line per call from do_POST, without the path's query or any text


if __name__ == "__main__":
    if sys.argv[1:] == ["--check"]:
        import urllib.request
        urllib.request.urlopen("http://127.0.0.1:8080/healthz", timeout=3)
        sys.exit(0)
    ThreadingHTTPServer.daemon_threads = True
    ThreadingHTTPServer(("0.0.0.0", 8080), Handler).serve_forever()
