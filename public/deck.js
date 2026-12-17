// The "Recently added" row at the top of the Movies and TV Shows pages: one row of tiles, exactly as many as fit
// across (the same tile size as the grid below), newest first.
export function deckCount(row) {
  const w = row.clientWidth;
  if (!w) return 0;
  const cs = getComputedStyle(row);
  const gap = parseFloat(cs.columnGap) || 20;
  const min = parseFloat(row.style.getPropertyValue('--mvmin')) || 170;
  return Math.max(1, Math.floor((w + gap) / (min + gap)));
}
