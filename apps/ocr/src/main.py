
import cv2
import numpy as np
import pytesseract

from fastapi import FastAPI, UploadFile, File, HTTPException
from fastapi.middleware.cors import CORSMiddleware

app = FastAPI(title="Sudoku Studio OCR")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://localhost:4000"],
    allow_methods=["*"],
    allow_headers=["*"],
)


def order_points(points):
    points = np.array(points, dtype="float32")
    result = np.zeros((4, 2), dtype="float32")

    sums = points.sum(axis=1)
    diffs = np.diff(points, axis=1).flatten()

    result[0] = points[np.argmin(sums)]   # top-left
    result[2] = points[np.argmax(sums)]   # bottom-right
    result[1] = points[np.argmin(diffs)]  # top-right
    result[3] = points[np.argmax(diffs)]  # bottom-left

    return result


def extract_grid(image):
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    blurred = cv2.GaussianBlur(gray, (5, 5), 0)

    edges = cv2.Canny(blurred, 40, 150)

    contours, _ = cv2.findContours(
        edges, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE
    )

    candidates = []

    for contour in contours:
        perimeter = cv2.arcLength(contour, True)
        approx = cv2.approxPolyDP(
            contour, 0.02 * perimeter, True
        )

        if len(approx) == 4:
            area = cv2.contourArea(approx)

            if area > image.shape[0] * image.shape[1] * 0.10:
                candidates.append((area, approx))

    if not candidates:
        raise ValueError(
            "Sudoku grid not detected. Upload a clearer image "
            "or crop it around the Sudoku board."
        )

    _, largest = max(candidates, key=lambda item: item[0])

    corners = order_points(largest.reshape(4, 2))

    warped = cv2.getPerspectiveTransform(
        corners,
        np.array([
            [0, 0],
            [900, 0],
            [900, 900],
            [0, 900]
        ], dtype="float32")
    )

    return cv2.warpPerspective(image, warped, (900, 900))


def read_digit(cell):
    height, width = cell.shape

    # Remove grid boundaries around the cell.
    margin_y = int(height * 0.18)
    margin_x = int(width * 0.18)

    cell = cell[
        margin_y:height - margin_y,
        margin_x:width - margin_x
    ]

    enlarged = cv2.resize(
        cell, None, fx=3, fy=3,
        interpolation=cv2.INTER_CUBIC
    )

    _, binary = cv2.threshold(
        enlarged, 0, 255,
        cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU
    )

    # Ignore empty cells.
    if cv2.countNonZero(binary) < 35:
        return 0, 0

    data = pytesseract.image_to_data(
        255 - binary,
        config="--psm 10 -c tessedit_char_whitelist=123456789",
        output_type=pytesseract.Output.DICT
    )

    best_digit = 0
    best_confidence = 0

    for digit, confidence in zip(
        data["text"], data["conf"]
    ):
        try:
            confidence = float(confidence)
        except (ValueError, TypeError):
            continue

        digit = digit.strip()

        if digit in "123456789" and confidence > best_confidence:
            best_digit = int(digit)
            best_confidence = confidence

    return best_digit, round(best_confidence, 2)


def recognize_sudoku(image):
    grid_image = extract_grid(image)

    grid = []
    confidence = []

    for row in range(9):
        row_values = []
        row_confidence = []

        for col in range(9):
            cell = grid_image[
                row * 100:(row + 1) * 100,
                col * 100:(col + 1) * 100
            ]

            digit, score = read_digit(cell)

            row_values.append(digit)
            row_confidence.append(score)

        grid.append(row_values)
        confidence.append(row_confidence)

    return grid, confidence


@app.get("/health")
def health():
    return {"status": "ok", "service": "sudoku-ocr"}


@app.post("/ocr")
async def upload_sudoku(file: UploadFile = File(...)):
    if file.content_type not in (
        "image/png", "image/jpeg", "image/webp"
    ):
        raise HTTPException(400, "Upload a PNG, JPEG or WebP image.")

    content = await file.read()

    if len(content) > 10 * 1024 * 1024:
        raise HTTPException(413, "Image must be under 10 MB.")

    image = cv2.imdecode(
        np.frombuffer(content, np.uint8),
        cv2.IMREAD_COLOR
    )

    if image is None:
        raise HTTPException(400, "Invalid image.")

    try:
        grid, confidence = recognize_sudoku(image)

        return {
            "success": True,
            "grid": grid,
            "confidence": confidence,
            "needs_review": any(
                0 < confidence[r][c] < 65
                for r in range(9)
                for c in range(9)
            )
        }

    except ValueError as error:
        raise HTTPException(422, str(error))
