// State containers of the nfoil port, mirroring the Python classes in references/nfoil/nfoil.py
// (same field names and defaults; fields that the ported path does not use are dropped).
//
// Conventions used by every module here:
// - vectors are Float64Array; index lists are Int32Array (0-based);
// - a Python 2-D array of shape [r, c] is a flat row-major Float64Array of length r*c, with
//   [i, j] at i*c + j: foil.x [2, N] has x at j and z at N + j; glob.U [4, Nsys] has U[k*Nsys + j];
// - one station state is [th, ds, sa, ue].

import type { LU } from './linalg.ts'

export interface Geom {
  chord: number // chord length
  wakelen: number // wake extent length, in chords
  npoint: number // number of geometry representation points
  xpoint: Float64Array // point coordinates [2, npoint]
  xref: Float64Array // moment reference point
}

export interface Panel {
  N: number // number of nodes
  x: Float64Array // node coordinates [2, N]
  s: Float64Array // arclength values at nodes
  t: Float64Array // dx/ds, dz/ds tangents at nodes [2, N]
}

export interface Oper {
  Vinf: number
  alpha: number // degrees
  rho: number
  initbl: boolean // true to initialize the boundary layer, false to start from the current solution
  viscous: boolean
  Re: number
  Ma: number
}

export interface Isol {
  LU: LU | null // LU factors of the aero influence coefficient matrix [N+1, N+1]
  nogap: boolean // sharp trailing edge
  bis: Float64Array // sharp TE: point just inside the TE, and the bisector [4]
  Bp: Float64Array // d(gamma)/d(airfoil source) [N, N-1]; depends on the geometry only
  gamref: Float64Array // 0,90-deg alpha vortex strengths [N, 2]
  gam: Float64Array // vortex strengths at the current alpha [N]
  sstag: number // s location of the stagnation point
  sstag_ue: Float64Array // d(sstag)/d(adjacent ue) [2]
  uref: Float64Array // the adjacent ue values that place it [2]
  xstag: Float64Array // [2]
  Istag: number // node just before the stagnation point
  onnode: number // node on which the stagnation point lies, -1 if none
  sgnue: Float64Array // +/- 1 on upper/lower surface nodes [N]
  xi: Float64Array // distance from the stagnation point at all points [Nsys]
  uewiref: Float64Array // 0,90-deg alpha inviscid ue on the wake [Nw, 2]
  alpha_wake: number // angle of attack (deg) for which the wake was built, NaN if none
}

export interface Vsol {
  Is: Int32Array[] // node indices of the lower, upper and wake surfaces
  wgap: Float64Array // wake gap over wake points [Nw]
  ue_mu: Float64Array // d(ue)/d(mass) for unsigned ue, mass [Nsys, Nsys]
  sgn: Float64Array // sign of ue on all nodes [Nsys]
  turb: Uint8Array // 0 = laminar, 1 = turbulent, per node
  Xt: Float64Array // transition xi, x for the lower and upper surfaces [2, 2]
  str: Float64Array // transition arclength s, lower/upper (NaN if laminar)
}

export interface Glob {
  Nsys: number
  U: Float64Array // [4, Nsys]
  dUda: Float64Array | null // sensitivity of the states to angle of attack [4, Nsys], per degree
  dxda: Float64Array // sensitivity of the transition locations [2]
  alpha: number // angle of attack of the stored solution
  conv: boolean
  hist: number[] // residual norms of the last viscous solve (all attempts)
}

export interface Post {
  cp: Float64Array
  cpi: Float64Array // inviscid
  cl: number
  cm: number
  cdpi: number
  cd: number
  cdf: number
  cdp: number
  th: Float64Array
  ds: Float64Array
  ue: Float64Array // compressible edge velocity
  cf: Float64Array
  Hk: Float64Array
}

export interface Param {
  rtol: number // residual tolerance for Newton
  niglob: number // maximum number of global iterations
  ncrit: number
  Cuq: number // scales the uq term in the shear lag equation
  Dlr: number // wall/wake dissipation length ratio
  SlagK: number // shear lag constant
  klag: 'const' | 'rfoil2025' // shear lag: SlagK, or dependent on Hk
  lwgap: number // length of the dead-air region behind a blunt TE, in base heights
  dragcorr: number | 'auto' // drag correction factor g (Ramanujam et al. 2016); 0 = none
  CtauC: number
  CtauE: number
  GA: number
  GB: number
  GC: number
  Minf: number
  Vinf: number
  muinf: number
  mu0: number
  rho0: number
  H0: number
  Tsrat: number
  gam: number
  KTb: number
  KTl: number
}

export interface Mfoil {
  geom: Geom
  foil: Panel
  wake: Panel
  oper: Oper
  isol: Isol
  vsol: Vsol
  glob: Glob
  post: Post
  param: Param
}

const empty = () => new Float64Array(0)
const newPanel = (): Panel => ({ N: 0, x: empty(), s: empty(), t: empty() })

export function newParam(): Param {
  return {
    rtol: 1e-10,
    niglob: 50,
    ncrit: 9,
    Cuq: 1,
    Dlr: 0.9,
    SlagK: 5.6,
    klag: 'const',
    lwgap: 2.5,
    dragcorr: 0,
    CtauC: 1.8,
    CtauE: 3.3,
    GA: 6.7,
    GB: 0.75,
    GC: 18,
    Minf: 0,
    Vinf: 0,
    muinf: 0,
    mu0: 0,
    rho0: 1,
    H0: 0,
    Tsrat: 0.35,
    gam: 1.4,
    KTb: 1,
    KTl: 0,
  }
}

// Model recommended for wind-turbine sections: RFOIL's G-beta constants, shear lag that depends on Hk,
// and drag correction
export function upgrade(p: Param): void {
  p.GA = 6.75
  p.GB = 0.83
  p.klag = 'rfoil2025'
  p.dragcorr = 'auto'
}

export function newMfoilState(): Mfoil {
  return {
    geom: { chord: 1, wakelen: 1, npoint: 1, xpoint: empty(), xref: Float64Array.of(0.25, 0) },
    foil: newPanel(),
    wake: newPanel(),
    oper: { Vinf: 1, alpha: 0, rho: 1, initbl: true, viscous: false, Re: 1e5, Ma: 0 },
    isol: {
      LU: null,
      nogap: false,
      bis: empty(),
      Bp: empty(),
      gamref: empty(),
      gam: empty(),
      sstag: 0,
      sstag_ue: new Float64Array(2),
      uref: new Float64Array(2),
      xstag: new Float64Array(2),
      Istag: 0,
      onnode: -1,
      sgnue: empty(),
      xi: empty(),
      uewiref: empty(),
      alpha_wake: NaN,
    },
    vsol: { Is: [], wgap: empty(), ue_mu: empty(), sgn: empty(), turb: new Uint8Array(0), Xt: new Float64Array(4), str: new Float64Array(2).fill(NaN) },
    glob: { Nsys: 0, U: empty(), dUda: null, dxda: new Float64Array(2), alpha: 0, conv: false, hist: [] },
    post: { cp: empty(), cpi: empty(), cl: NaN, cm: NaN, cdpi: NaN, cd: NaN, cdf: NaN, cdp: NaN, th: empty(), ds: empty(), ue: empty(), cf: empty(), Hk: empty() },
    param: newParam(),
  }
}
