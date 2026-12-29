
export interface OCRResult {
  success: boolean;
  grid: number[][];
  confidence: number[][];
  needs_review: boolean;
}

export async function scanSudoku(file: File): Promise<OCRResult> {
  const formData = new FormData();
  formData.append("file", file);

  const response = await fetch("http://localhost:8000/ocr", {
    method: "POST",
    body: formData,
  });

  if (!response.ok) {
    const error = await response.json();
    throw new Error(error.detail || "Sudoku scanning failed");
  }

  return response.json();
}
