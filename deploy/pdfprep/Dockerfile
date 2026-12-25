# pdfprep (POL-04, doc 20 §4): the text of a policy PDF or image, for the API to mask and send (AI-1).
# poppler-utils (GPL) and tesseract-ocr (Apache-2.0) run as separate processes of a stdlib Python server;
# nothing links them into the API. MuPDF (AGPL) is not used. The base image is pinned (confirm, OQ-94).
FROM debian:12.8-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 poppler-utils tesseract-ocr tesseract-ocr-eng \
  && rm -rf /var/lib/apt/lists/* \
  && useradd --system --uid 10001 --no-create-home --shell /usr/sbin/nologin pdfprep
COPY pdfprep.py /app/pdfprep.py
USER 10001:10001
ENV PDFPREP_MAX_BYTES=5242880 PDFPREP_MAX_PAGES=30 PDFPREP_TIMEOUT_SECONDS=60 PDFPREP_CONCURRENCY=2 OMP_THREAD_LIMIT=1
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD ["python3", "/app/pdfprep.py", "--check"]
CMD ["python3", "/app/pdfprep.py"]
