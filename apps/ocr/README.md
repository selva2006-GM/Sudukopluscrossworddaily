# Sudoku Studio OCR

The OCR service converts a photo or screenshot of a Sudoku board into an editable 9×9 grid. It uses OpenCV for board detection and perspective correction, then Tesseract for digit recognition.

## Requirements

- Python 3.10+
- Tesseract OCR installed on the system
- The Python packages in `requirements.txt`

On Ubuntu:

```bash
sudo apt update
sudo apt install -y tesseract-ocr
```

## Run locally

From the repository root:

```bash
python3 -m venv .venv-ocr
source .venv-ocr/bin/activate
pip install -r apps/ocr/requirements.txt
cd apps/ocr/src
uvicorn main:app --reload --host 0.0.0.0 --port 8000
```

Health check: http://localhost:8000/health

Keep the OCR service running alongside the web app and API. The frontend defaults to `http://localhost:8000`; override it with `VITE_OCR_API_URL` in `apps/web/.env` when needed.

## Image guidance

Use a clear, straight-on image where the full 9×9 Sudoku board is visible. The service accepts PNG, JPEG, and WebP images up to 10 MB. OCR results are suggestions: always review and correct the editable grid before publishing.
