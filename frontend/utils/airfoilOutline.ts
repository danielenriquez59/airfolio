/**
 * SVG path for an airfoil outline with y negated (SVG y points down).
 * Returns '' when there is nothing drawable, so callers can skip the path.
 */
export function outlinePath(points: Array<{ x: number; y: number }>, closed = false): string {
  if (points.length < 2 || points.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y)))
    return ''
  // 5 decimals is far below a pixel and keeps the prerendered HTML small
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${+p.x.toFixed(5)} ${+(-p.y).toFixed(5)}`).join('')
  return closed ? `${d}Z` : d
}
