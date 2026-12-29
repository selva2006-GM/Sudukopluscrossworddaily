export interface OCRResult {
  success: boolean;
  grid: number[][];
  confidence: number[][];
  needs_review: boolean;
  recognized_count?: number;
  detection_method?: "perspective" | "grid-lines" | "line-projection";
}

const OCR_BASE_URL = (import.meta.env.VITE_OCR_API_URL || "http://localhost:8000").replace(/\/$/, "");

export async function scanSudoku(file: File): Promise<OCRResult> {
  const formData = new FormData();
  formData.append("file", file);

  const response = await fetch(`${OCR_BASE_URL}/ocr`, {
    method: "POST",
    body: formData,
  });

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new Error("The OCR service returned an unreadable response. Check that the OCR server is running.");
  }

  if (!response.ok) {
    const detail = payload && typeof payload === "object" && "detail" in payload
      ? String((payload as { detail?: unknown }).detail ?? "")
      : "";
    throw new Error(detail || "Sudoku scanning failed.");
  }

  const result = payload as Partial<OCRResult>;
  if (!result.success || !Array.isArray(result.grid) || result.grid.length !== 9 ||
      !Array.isArray(result.confidence) || result.confidence.length !== 9) {
    throw new Error("The OCR service did not return a complete 9×9 Sudoku grid.");
  }
  return result as OCRResult;
}
