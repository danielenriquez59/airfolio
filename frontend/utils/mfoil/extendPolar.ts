// Extension of a computed polar to -180..180 degrees. Port of NFoil's extend_polar (method 'plate').
// MIT License, Copyright (C) 2026 Cayetano Martínez-Muriel, https://github.com/cayetanomarmur/NFoil
//
// The computed points are kept up to shortly after stall. Everything beyond is an empirical
// extrapolation, not a flow solution: the normal force of an inclined plate (Hoerner) scaled to the
// maximum drag, estimated from the geometry (Timmer 2020, J. Phys. Conf. Ser. 1618, 052068).

export interface PolarInput { alpha: number[]; cl: number[]; cd: number[]; cm: number[]; converged?: boolean[] }

// Pairs are [negative side, positive side], except cdmax: [+90 degrees, -90 degrees].
// computed is false for the added points; stall is NaN on a side where none was found.
export interface ExtendedPolar { alpha: number[]; cl: number[]; cd: number[]; cm: number[]; computed: boolean[]; stall: [number, number]; join: [number, number]; cdmax: [number, number] }

const RAD = Math.PI / 180

// The added points outside the range of the solved angles (solved points can reach past the join)
export function extrapolatedPoints(e: ExtendedPolar, solved: number[]) {
  const lo = Math.min(...solved)
  const hi = Math.max(...solved)
  return e.alpha
    .map((alpha, i) => ({ alpha, cl: e.cl[i], cd: e.cd[i], cm: e.cm[i] }))
    .filter((p, i) => !e.computed[i] && (p.alpha < lo || p.alpha > hi))
}

const REVERSED_LIFT = 0.9 // lift-slope factor of the attached reversed flow near 180 degrees

// index j of the interval [x[j], x[j+1]) holding q, clamped to the first and last intervals
function interval(x: number[], q: number): number {
  let j = 0
  while (j < x.length - 2 && q >= x[j + 1]) j++
  return j
}

// np.interp: linear, constant beyond the ends
function interp(q: number, x: number[], y: number[]): number {
  const n = x.length - 1
  if (q <= x[0])
    return y[0]
  if (q >= x[n])
    return y[n]
  const j = interval(x, q)
  return (y[j + 1] - y[j]) / (x[j + 1] - x[j]) * (q - x[j]) + y[j]
}

// scipy's PchipInterpolator for three or more points (Fritsch-Carlson, three-point end slopes)
function pchip(x: number[], y: number[]): (q: number) => number {
  const n = x.length - 1
  const h = Array.from({ length: n }, (_, i) => x[i + 1] - x[i])
  const m = h.map((hi, i) => (y[i + 1] - y[i]) / hi)
  const end = (h0: number, h1: number, m0: number, m1: number) => {
    const d = ((2 * h0 + h1) * m0 - h0 * m1) / (h0 + h1)
    if (Math.sign(d) !== Math.sign(m0))
      return 0
    return (Math.sign(m0) !== Math.sign(m1) && Math.abs(d) > 3 * Math.abs(m0)) ? 3 * m0 : d
  }
  const d = x.map((_, i) => {
    if (i === 0)
      return end(h[0], h[1], m[0], m[1])
    if (i === n)
      return end(h[n - 1], h[n - 2], m[n - 1], m[n - 2])
    if (m[i - 1] * m[i] <= 0)
      return 0
    const w1 = 2 * h[i] + h[i - 1]
    const w2 = h[i] + 2 * h[i - 1]
    return (w1 + w2) / (w1 / m[i - 1] + w2 / m[i])
  })
  return (q) => {
    const j = interval(x, q)
    const s = q - x[j]
    const t = (d[j] + d[j + 1] - 2 * m[j]) / h[j]
    return y[j] + s * (d[j] + s * ((m[j] - d[j]) / h[j] - t + s * t / h[j]))
  }
}

// Maximum drag coefficients at +90 and -90 degrees.
// Works on the loop from the trailing edge, lower surface first (clockwise), as NFoil stores it.
function maxDrag(coords: { x: number[]; y: number[] }): [number, number] {
  let { x, y } = coords
  let area = 0
  for (let i = 0; i < x.length - 1; i++) area += (x[i + 1] - x[i]) * (y[i + 1] + y[i])
  if (area < 0) { // counter-clockwise: upper surface first
    x = [...x].reverse()
    y = [...y].reverse()
  }
  const n = x.length - 1
  let le = 0
  for (let i = 1; i <= n; i++) {
    if (x[i] < x[le])
      le = i
  }
  const cx = 0.5 * (x[0] + x[n]) - x[le]
  const cy = 0.5 * (y[0] + y[n]) - y[le]
  const c2 = Math.hypot(cx, cy) ** 2
  // chord line along x, unit chord, origin at the leading edge
  const pts = x.map((xi, i) => {
    const dx = xi - x[le]
    const dy = y[i] - y[le]
    return [(cx * dx + cy * dy) / c2, (cx * dy - cy * dx) / c2]
  })
  // upwind surface: lower at +90, upper at -90
  const drag = (side: number, surface: number[][]) => {
    const s = surface.sort((a, b) => a[0] - b[0])
    const z = (q: number) => interp(q, s.map(p => p[0]), s.map(p => p[1]))
    const xe = s[s.length - 1][0]
    const t = Math.abs(z(0.0125))
    const b = side * Math.atan2(z(xe) - z(0.95), xe - 0.95) / RAD // > 0 if it points to leeward
    return 1.976 - 5.366 * t - (0.05815 * t + 0.00246) * b
  }
  return [drag(1, pts.slice(0, le + 1).reverse()), drag(-1, pts.slice(le))]
}

interface Side { a: number[]; cl: number[]; cd: number[]; xcp: number[] }

// Extends one side of the polar; angles and lift measured towards that side.
// Returns the angles beyond the last point given, with cl, cd and centre of pressure.
function extendSide(p: Side, cdmax: number, step: number, cd180: number): Side {
  const last = p.a.length - 1
  const aj = p.a[last]
  const start = Math.floor(aj / step) * step + step
  const n: number[] = []
  for (let i = 0, q = start; q < 180; q = start + ++i * step) {
    if (q > aj + 0.25 * step)
      n.push(q)
  }
  n.push(180)

  const w = n.map(q => 1 / (1 + ((180 - q) / 10) ** 4)) // attached reversed flow near 180
  const cl: number[] = []
  const cd: number[] = []
  n.forEach((q, i) => {
    const s = Math.sin(q * RAD)
    const c = Math.cos(q * RAD)
    const cn = cdmax * 0.505 * s / (0.222 * s + 0.283) // inclined plate
    const d = (180 - q) * RAD
    const att = -2 * Math.PI * Math.sin(d) * Math.cos(d) * REVERSED_LIFT
    cl.push(w[i] * att + (1 - w[i]) * cn * c)
    cd.push(cn * s + w[i] * cd180)
  })

  // smooth transition from the last computed points to the plate
  const a1 = Math.max(30, aj + 10)
  const far = (_: number, i: number) => n[i] >= a1
  for (const [q, v] of [[cl, p.cl], [cd, p.cd]]) {
    const f = pchip([...p.a.slice(-4), ...n.filter(far)], [...v.slice(-4), ...q.filter(far)])
    n.forEach((ni, i) => {
      if (ni < a1)
        q[i] = f(ni)
    })
  }
  const floor = Math.min(...p.cd, cd180)
  cl[n.length - 1] = 0

  // centre of pressure: from its last computed value to that of a plate at a1, and to 3/4 of
  // the chord when the reversed flow is attached
  const xcp = n.map((q, i) => {
    const plate = w[i] * 0.75 + (1 - w[i]) * (0.5 + 0.175 * (q - 90) / 90)
    const t = Math.min(Math.max((q - aj) / (a1 - aj), 0), 1)
    const b = t * t * (3 - 2 * t)
    return (1 - b) * p.xcp[last] + b * plate
  })
  return { a: n, cl, cd: cd.map(v => Math.max(v, floor)), xcp }
}

// index of the first maximum of cl at positive lift, and whether there is one
function findStall(cl: number[]): [number, boolean] {
  const min = 0.3 * Math.max(...cl)
  const i = cl.findIndex((c, i) => i > 0 && i < cl.length - 1 && c > min && c >= cl[i - 1] && c > cl[i + 1])
  return i < 0 ? [cl.length - 1, false] : [i, true]
}

const flip = (v: number[]) => v.map(q => -q).reverse()

// coords: airfoil loop starting and ending at the trailing edge, in either direction.
// margin: degrees kept after stall; step: spacing of the added points, degrees; xref: moment reference x/c.
export function extendPolar(p: PolarInput, coords: { x: number[]; y: number[] }, opts: { margin?: number; step?: number; xref?: number } = {}): ExtendedPolar {
  const { margin = 3, step = 2, xref = 0.25 } = opts
  const pts = p.alpha
    .map((a, i) => ({ a, cl: p.cl[i], cd: p.cd[i], cm: p.cm[i], ok: p.converged?.[i] ?? true }))
    .filter(q => q.ok && Number.isFinite(q.cl + q.cd + q.cm))
    .sort((q, r) => q.a - r.a)
    .filter((q, i, all) => i === 0 || q.a !== all[i - 1].a)
  if (pts.length < 5 || pts[0].a > -2 || pts[pts.length - 1].a < 6)
    throw new Error('The computed polar must include converged points from -2 to 6 degrees at least')
  const cdmax = maxDrag(coords)

  const clAll = pts.map(q => q.cl)
  const [i, foundPos] = findStall(clAll)
  const [mr, foundNeg] = clAll[0] < 0 ? findStall(flip(clAll)) : [pts.length - 1, false]
  const m = pts.length - 1 - mr
  const kept = pts.filter(q => q.a >= pts[m].a - margin - 1e-9 && q.a <= pts[i].a + margin + 1e-9)
  if (kept.length < 4 || kept[kept.length - 1].a <= 0 || kept[0].a >= 0)
    throw new Error('Too few computed points between the joins')

  const a = kept.map(q => q.a)
  const cl = kept.map(q => q.cl)
  const cd = kept.map(q => q.cd)
  const xcp = kept.map((q) => {
    const cn = q.cl * Math.cos(q.a * RAD) + q.cd * Math.sin(q.a * RAD)
    return Math.abs(cn) < 0.05 ? 0.25 : Math.min(Math.max(xref - q.cm / cn, 0), 0.6)
  })
  const cd180 = 2 * Math.min(...cd) // twice the minimum, as measured by Critzos et al., NACA TN 3361
  const pos = extendSide({ a, cl, cd, xcp }, cdmax[0], step, cd180)
  const neg = extendSide({ a: flip(a), cl: flip(cl), cd: [...cd].reverse(), xcp: [...xcp].reverse() }, cdmax[1], step, cd180)
  // one drag value at +-180
  pos.cd[pos.cd.length - 1] = neg.cd[neg.cd.length - 1] = 0.5 * (pos.cd[pos.cd.length - 1] + neg.cd[neg.cd.length - 1])

  const moment = (s: Side) => s.a.map((q, j) =>
    q === 180 ? 0 : -(s.cl[j] * Math.cos(q * RAD) + s.cd[j] * Math.sin(q * RAD)) * (s.xcp[j] - xref))
  return {
    alpha: [...flip(neg.a), ...a, ...pos.a],
    cl: [...flip(neg.cl), ...cl, ...pos.cl].map(v => v + 0), // + 0 turns -0 into 0
    cd: [...[...neg.cd].reverse(), ...cd, ...pos.cd],
    cm: [...flip(moment(neg)), ...kept.map(q => q.cm), ...moment(pos)].map(v => v + 0),
    computed: [...neg.a.map(() => false), ...a.map(() => true), ...pos.a.map(() => false)],
    stall: [foundNeg ? pts[m].a : Number.NaN, foundPos ? pts[i].a : Number.NaN],
    join: [a[0], a[a.length - 1]],
    cdmax,
  }
}
