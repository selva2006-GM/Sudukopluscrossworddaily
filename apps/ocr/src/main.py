import cv2
import numpy as np
import pytesseract

from fastapi import FastAPI, UploadFile, File, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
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



def _find_contours_compat(image, mode, method):
    """Support both OpenCV 3 (three return values) and OpenCV 4+ (two)."""
    result = cv2.findContours(image, mode, method)
    if len(result) == 2:
        contours, hierarchy = result
    elif len(result) == 3:
        _legacy_image, contours, hierarchy = result
    else:
        raise RuntimeError(
            f"Unexpected cv2.findContours return format: {len(result)} values"
        )
    return contours, hierarchy


def _valid_board_quad(contour, image_area):
    perimeter = cv2.arcLength(contour, True)
    if perimeter <= 0:
        return None

    for epsilon_factor in (0.012, 0.018, 0.025, 0.035):
        approx = cv2.approxPolyDP(contour, epsilon_factor * perimeter, True)
        if len(approx) != 4 or not cv2.isContourConvex(approx):
            continue

        area = abs(cv2.contourArea(approx))
        if area < image_area * 0.12:
            continue

        rect = cv2.minAreaRect(approx)
        width, height = rect[1]
        if width < 2 or height < 2:
            continue

        ratio = min(width, height) / max(width, height)
        # Sudoku boards are square; tolerate perspective and imperfect photos.
        if ratio < 0.58:
            continue

        # Favor square board contours over a surrounding sheet of paper.
        return area * (ratio ** 4), approx.reshape(4, 2)

    return None


def _find_quad(gray):
    image_area = gray.shape[0] * gray.shape[1]
    blurred = cv2.GaussianBlur(gray, (5, 5), 0)
    candidates = []

    edge_maps = [
        cv2.Canny(blurred, 35, 130),
        cv2.Canny(blurred, 55, 180),
    ]

    # Adaptive threshold works better on shadows and uneven paper lighting.
    block_size = max(15, min(51, (min(gray.shape[:2]) // 12) | 1))
    if block_size % 2 == 0:
        block_size += 1
    adaptive = cv2.adaptiveThreshold(
        blurred, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
        cv2.THRESH_BINARY_INV, block_size, 7
    )
    edge_maps.append(adaptive)

    _, otsu = cv2.threshold(
        blurred, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU
    )
    edge_maps.append(otsu)

    for edge_map in edge_maps:
        # Join small gaps in the outside border before contour detection.
        closed = cv2.morphologyEx(
            edge_map, cv2.MORPH_CLOSE,
            cv2.getStructuringElement(cv2.MORPH_RECT, (7, 7)),
            iterations=2
        )
        contours, _ = _find_contours_compat(
            closed, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE
        )

        for contour in contours:
            found = _valid_board_quad(contour, image_area)
            if found:
                area, corners = found
                candidates.append((area, corners))

    if not candidates:
        return None

    # Prefer the largest roughly-square quadrilateral.
    return max(candidates, key=lambda item: item[0])[1]


def _find_grid_bounds(gray):
    """Fallback for scans where the outside border is broken or not quadrilateral."""
    height, width = gray.shape[:2]
    image_area = height * width
    blurred = cv2.GaussianBlur(gray, (3, 3), 0)

    block_size = max(15, min(51, (min(height, width) // 12) | 1))
    if block_size % 2 == 0:
        block_size += 1

    binary = cv2.adaptiveThreshold(
        blurred, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
        cv2.THRESH_BINARY_INV, block_size, 7
    )

    horizontal_length = max(20, width // 18)
    vertical_length = max(20, height // 18)
    horizontal = cv2.morphologyEx(
        binary, cv2.MORPH_OPEN,
        cv2.getStructuringElement(cv2.MORPH_RECT, (horizontal_length, 1))
    )
    vertical = cv2.morphologyEx(
        binary, cv2.MORPH_OPEN,
        cv2.getStructuringElement(cv2.MORPH_RECT, (1, vertical_length))
    )

    grid_lines = cv2.add(horizontal, vertical)
    grid_lines = cv2.dilate(
        grid_lines, cv2.getStructuringElement(cv2.MORPH_RECT, (3, 3)),
        iterations=2
    )

    contours, _ = _find_contours_compat(
        grid_lines, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE
    )

    candidates = []
    for contour in contours:
        x, y, box_width, box_height = cv2.boundingRect(contour)
        area = box_width * box_height
        if area < image_area * 0.055 or box_width < 80 or box_height < 80:
            continue

        ratio = min(box_width, box_height) / max(box_width, box_height)
        if ratio < 0.58:
            continue

        # A stronger square match is preferred when several line groups exist.
        score = area * ratio
        candidates.append((score, x, y, box_width, box_height))

    if not candidates:
        return None

    _, x, y, box_width, box_height = max(candidates, key=lambda item: item[0])
    return np.array([
        [x, y],
        [x + box_width - 1, y],
        [x + box_width - 1, y + box_height - 1],
        [x, y + box_height - 1],
    ], dtype="float32")



def _projected_line_centers(mask, projection_axis):
    """
    Find strong horizontal/vertical line positions from a morphology mask.
    projection_axis=1: row positions; projection_axis=0: column positions.
    """
    projection = np.count_nonzero(mask, axis=projection_axis)
    if projection.size == 0 or int(projection.max()) == 0:
        return []

    span = mask.shape[1] if projection_axis == 1 else mask.shape[0]
    threshold = max(10, int(projection.max() * 0.22), int(span * 0.035))
    active = np.flatnonzero(projection >= threshold)
    if active.size == 0:
        return []

    groups = []
    current = [int(active[0])]
    for index in active[1:]:
        position = int(index)
        if position - current[-1] <= 3:
            current.append(position)
        else:
            weights = projection[current].astype(float)
            center = float(np.average(current, weights=np.maximum(weights, 1)))
            groups.append((center, float(weights.max())))
            current = [position]

    weights = projection[current].astype(float)
    center = float(np.average(current, weights=np.maximum(weights, 1)))
    groups.append((center, float(weights.max())))
    return groups


def _best_ten_line_window(groups):
    """Pick ten near-equally-spaced grid lines from a noisy projection."""
    if len(groups) < 10:
        return None

    best = None
    for start in range(len(groups) - 9):
        window = groups[start:start + 10]
        positions = np.array([item[0] for item in window], dtype=float)
        gaps = np.diff(positions)
        mean_gap = float(gaps.mean())
        if mean_gap < 5:
            continue

        irregularity = float(gaps.std() / mean_gap)
        if irregularity > 0.32:
            continue

        # Favor large, evenly-spaced boards with strong line responses.
        strength = float(np.mean([item[1] for item in window]))
        score = (positions[-1] - positions[0]) * strength / (1 + irregularity * 8)
        if best is None or score > best[0]:
            best = (score, positions)

    return None if best is None else best[1]


def _find_projected_grid(gray):
    """
    Last detection fallback for flat/near-flat Sudoku photos and screenshots.
    Finds ten horizontal and ten vertical grid lines independently.
    """
    height, width = gray.shape[:2]
    blurred = cv2.GaussianBlur(gray, (3, 3), 0)

    block_size = max(15, min(61, (min(height, width) // 18) | 1))
    if block_size % 2 == 0:
        block_size += 1

    adaptive = cv2.adaptiveThreshold(
        blurred, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
        cv2.THRESH_BINARY_INV, block_size, 5
    )

    horizontal_kernel = max(15, width // 40)
    vertical_kernel = max(15, height // 40)
    horizontal = cv2.morphologyEx(
        adaptive, cv2.MORPH_OPEN,
        cv2.getStructuringElement(cv2.MORPH_RECT, (horizontal_kernel, 1))
    )
    vertical = cv2.morphologyEx(
        adaptive, cv2.MORPH_OPEN,
        cv2.getStructuringElement(cv2.MORPH_RECT, (1, vertical_kernel))
    )

    horizontal_lines = _best_ten_line_window(
        _projected_line_centers(horizontal, projection_axis=1)
    )
    vertical_lines = _best_ten_line_window(
        _projected_line_centers(vertical, projection_axis=0)
    )

    if horizontal_lines is None or vertical_lines is None:
        return None

    x_span = float(vertical_lines[-1] - vertical_lines[0])
    y_span = float(horizontal_lines[-1] - horizontal_lines[0])
    if x_span < width * 0.12 or y_span < height * 0.12:
        return None

    square_ratio = min(x_span, y_span) / max(x_span, y_span)
    if square_ratio < 0.62:
        return None

    return np.array([
        [vertical_lines[0], horizontal_lines[0]],
        [vertical_lines[-1], horizontal_lines[0]],
        [vertical_lines[-1], horizontal_lines[-1]],
        [vertical_lines[0], horizontal_lines[-1]],
    ], dtype="float32")


def extract_grid(image):
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)

    corners = _find_quad(gray)
    detection_method = "perspective"

    if corners is None:
        corners = _find_grid_bounds(gray)
        detection_method = "grid-lines"

    if corners is None:
        corners = _find_projected_grid(gray)
        detection_method = "line-projection"

    if corners is None:
        raise ValueError(
            f"Sudoku board not detected in this {image.shape[1]}×{image.shape[0]} image. "
            "The detector could not find the outer board or ten evenly spaced grid lines. "
            "Crop the image close to the Sudoku square so all 9 rows, all 9 columns, "
            "and the outside border are visible. Keep the board upright and avoid glare."
        )

    corners = order_points(corners)
    target = np.array([
        [0, 0],
        [899, 0],
        [899, 899],
        [0, 899],
    ], dtype="float32")

    transform = cv2.getPerspectiveTransform(corners, target)
    # Warp the grayscale frame: read_digit() expects each cell to be 2D.
    warped = cv2.warpPerspective(
        gray, transform, (900, 900),
        flags=cv2.INTER_CUBIC,
        borderMode=cv2.BORDER_REPLICATE
    )

    return warped, detection_method


def _read_single_digit(image, page_segmentation_mode=8):
    """Read one isolated Sudoku digit and return its OCR confidence."""
    data = pytesseract.image_to_data(
        image,
        config=(
            f"--oem 3 --psm {page_segmentation_mode} "
            "-c tessedit_char_whitelist=123456789"
        ),
        output_type=pytesseract.Output.DICT
    )

    candidates = []
    for token, confidence in zip(data["text"], data["conf"]):
        try:
            score = float(confidence)
        except (ValueError, TypeError):
            continue

        token = token.strip()
        if len(token) == 1 and token in "123456789":
            candidates.append((int(token), score))

    return max(candidates, key=lambda item: item[1]) if candidates else (0, 0)


def read_digit(cell):
    height, width = cell.shape

    # Primary crop: keep most of the glyph but remove the grid borders.
    margin = int(min(height, width) * 0.10)
    primary = cell[margin:height - margin, margin:width - margin]
    enlarged = cv2.resize(
        primary, None, fx=3, fy=3,
        interpolation=cv2.INTER_CUBIC
    )
    enlarged = cv2.GaussianBlur(enlarged, (3, 3), 0)

    # Otsu is unreliable on Sudoku layouts with alternating gray cell fills.
    # Estimate the cell background locally and threshold below that level.
    background_level = float(np.median(enlarged))
    cutoff = int(np.clip(background_level - 60, 100, 190))
    _, ink_mask = cv2.threshold(
        enlarged, cutoff, 255, cv2.THRESH_BINARY_INV
    )

    # Empty shaded cells should contain almost no dark pixels after the
    # border crop. This prevents the gray fill from becoming a false clue.
    ink_count = cv2.countNonZero(ink_mask)
    if ink_count < 300:
        return 0, 0

    primary_image = cv2.copyMakeBorder(
        255 - ink_mask, 16, 16, 16, 16,
        cv2.BORDER_CONSTANT, value=255
    )
    primary_digit, primary_confidence = _read_single_digit(primary_image, 8)

    # Recovery pass: a tighter, larger grayscale crop retains anti-aliased
    # strokes which may disappear during binarization.
    recovery_margin = int(min(height, width) * 0.18)
    recovery = cell[
        recovery_margin:height - recovery_margin,
        recovery_margin:width - recovery_margin
    ]
    recovery = cv2.resize(
        recovery, None, fx=4, fy=4,
        interpolation=cv2.INTER_CUBIC
    )
    recovery = cv2.GaussianBlur(recovery, (3, 3), 0)
    recovery_image = cv2.copyMakeBorder(
        recovery, 16, 16, 16, 16,
        cv2.BORDER_CONSTANT, value=255
    )
    recovery_digit, recovery_confidence = _read_single_digit(recovery_image, 8)

    # Keep agreeing detections. A single-pass result is retained but its
    # confidence is preserved so the UI can highlight it for human review.
    if primary_digit and recovery_digit and primary_digit == recovery_digit:
        return primary_digit, round(max(primary_confidence, recovery_confidence), 2)

    if primary_digit and not recovery_digit:
        return primary_digit, round(primary_confidence, 2)

    if recovery_digit and not primary_digit:
        return recovery_digit, round(recovery_confidence, 2)

    if primary_digit and recovery_digit and primary_digit != recovery_digit:
        confidence_gap = abs(primary_confidence - recovery_confidence)
        if confidence_gap >= 25:
            if primary_confidence > recovery_confidence:
                return primary_digit, round(primary_confidence, 2)
            return recovery_digit, round(recovery_confidence, 2)

    # Conflicting low-confidence predictions are safer left blank.
    return 0, 0

def recognize_sudoku(image):
    grid_image, detection_method = extract_grid(image)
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

    return grid, confidence, detection_method


@app.exception_handler(RequestValidationError)
async def handle_request_validation(request: Request, exc: RequestValidationError):
    if request.url.path == "/ocr":
        return JSONResponse(
            status_code=422,
            content={
                "detail": (
                    "The OCR request did not contain a valid image upload. "
                    "Choose a PNG, JPEG, or WebP file and try again."
                ),
                "validation": exc.errors(),
            },
        )
    return JSONResponse(status_code=422, content={"detail": "Request validation failed."})


@app.get("/health")
def health():
    return {"status": "ok", "service": "sudoku-ocr", "version": "0.4.4", "detectors": ["perspective", "grid-lines", "line-projection"]}


@app.post("/ocr")
async def upload_sudoku(file: UploadFile = File(...)):
    allowed_types = {"image/png", "image/jpeg", "image/webp"}
    if file.content_type not in allowed_types:
        raise HTTPException(400, "Upload a PNG, JPEG or WebP image.")

    content = await file.read()
    if not content:
        raise HTTPException(400, "The uploaded image is empty.")
    if len(content) > 10 * 1024 * 1024:
        raise HTTPException(413, "Image must be under 10 MB.")

    image = cv2.imdecode(np.frombuffer(content, np.uint8), cv2.IMREAD_COLOR)
    if image is None:
        raise HTTPException(400, "The uploaded file could not be decoded as an image.")

    try:
        grid, confidence, detection_method = recognize_sudoku(image)
    except ValueError as error:
        print(f"[OCR] Board detection failed for {image.shape[1]}x{image.shape[0]} image: {error}")
        raise HTTPException(422, str(error))
    except cv2.error as error:
        print(f"[OCR] OpenCV failed while processing image: {error}")
        raise HTTPException(
            422,
            "The image could not be processed. Try a smaller, clearer image with the full Sudoku board visible."
        )

    recognized_count = sum(value != 0 for row in grid for value in row)
    low_confidence = any(
        grid[row][col] != 0 and confidence[row][col] < 65
        for row in range(9)
        for col in range(9)
    )

    return {
        "success": True,
        "grid": grid,
        "confidence": confidence,
        "needs_review": low_confidence,
        "recognized_count": recognized_count,
        "detection_method": detection_method,
    }
