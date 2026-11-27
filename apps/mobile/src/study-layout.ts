export const studyGutter = 16;

/** Width is measured inside the page padding and safe area. */
export function studyColumnWidth(width: number, fontScale: number) {
  const column = (width - studyGutter) / 2;
  return fontScale < 1.6 && column >= 288 * Math.max(1, fontScale) ? column : undefined;
}
