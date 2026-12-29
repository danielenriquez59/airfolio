// Paneling, inviscid solution, Newton step and converged points against nfoil.py, and the public solvePolar.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { MfoilInput, MfoilPoint } from '../../utils/mfoil/index.ts'
import { newMfoil, setoper, solve, solvePolar, surfacesToCoords } from '../../utils/mfoil/index.ts'
import { open_base } from '../../utils/mfoil/geometry.ts'
import { build_gamma, build_wake, get_ueinv, init_thermo, set_wake_gap } from '../../utils/mfoil/inviscid.ts'
import { upgrade } from '../../utils/mfoil/types.ts'
import { NewtonState, init_boundary_layer } from '../../utils/mfoil/viscous.ts'
import { assertClose, flat, loadFixture } from './helpers.ts'

function setup(input: any) {
  const M = newMfoil(flat(input.coords), input.npanel)
  setoper(M, input)
  if (input.thick)
    upgrade(M.param)
  return M
}

// fixture loop (upper TE -> LE -> lower TE) as database surfaces
function surfaces(coords: number[]) {
  const n = coords.length / 2
  const [x, y] = [coords.slice(0, n), coords.slice(n)]
  const le = x.indexOf(Math.min(...x))
  return { upperX: x.slice(0, le + 1), upperY: y.slice(0, le + 1), lowerX: x.slice(le), lowerY: y.slice(le) }
}

function polar(input: MfoilInput) {
  const pts: MfoilPoint[] = []
  solvePolar(input, p => pts.push(p))
  return pts
}

for (const name of ['naca2412_blunt_a4', 'naca2412_sharp_a4', 'naca2412_a2_M03', 'du97w300_thick_a8']) {
  describe(name, () => {
    const F = loadFixture(name)
    const M = setup(F.input)

    it('paneling', () => {
      assertClose(M.foil.x, F.x, { rtol: 0, atol: 1e-13, label: 'x' })
      assertClose(M.foil.s, F.s, { rtol: 0, atol: 1e-13, label: 's' })
      assertClose(M.foil.t, F.t, { rtol: 0, atol: 1e-11, label: 't' })
    })

    it('inviscid solution, wake and source influence', () => {
      const I = F.inviscid
      init_thermo(M)
      build_gamma(M)
      build_wake(M)
      set_wake_gap(M)
      assert.equal(M.isol.nogap, name === 'naca2412_sharp_a4')
      assertClose(M.isol.gamref, I.gamref, { rtol: 1e-10, atol: 1e-10, label: 'gamref' })
      assertClose(M.isol.uewiref, I.uewiref, { rtol: 1e-10, atol: 1e-10, label: 'uewiref' })
      assertClose(M.wake.x, I.wake, { rtol: 0, atol: 1e-12, label: 'wake' })
      assertClose(M.vsol.wgap, I.wgap, { rtol: 0, atol: 1e-13, label: 'wgap' })
      // products of d(ue)/d(mass) with a vector from both sides check the whole matrix. In Python, moving
      // the nodes by 1e-16 already changes them by up to 7e-11 of the scale
      const n = M.foil.N + M.wake.N
      const right = new Float64Array(n)
      const left = new Float64Array(n)
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) {
          right[i] += M.vsol.ue_mu[i * n + j] * Math.cos(j)
          left[j] += Math.cos(i) * M.vsol.ue_mu[i * n + j]
        }
      }
      const scale = Math.max(...left.map(Math.abs))
      assertClose(right, I.ue_mu_v, { rtol: 1e-9, atol: 1e-10 * scale, label: 'ue_mu v' })
      assertClose(left, I.v_ue_mu, { rtol: 1e-9, atol: 1e-10 * scale, label: 'v ue_mu' })
    })

    if (F.newton) {
      it('boundary-layer start-up, sweep and Newton step', () => {
        const E = F.newton
        M.glob.Nsys = M.foil.N + M.wake.N
        init_boundary_layer(M)
        const S = new NewtonState(M)
        S.load()
        assertClose(S.U, E.U0, { rtol: 1e-8, atol: 1e-12, label: 'U after start-up' })
        S.march(true)
        assertClose(S.U, E.U1, { rtol: 1e-7, atol: 1e-12, label: 'U after sweep' })
        assert.deepEqual(Array.from(S.turb), E.turb)
        assertClose(S.xt, E.xt, { rtol: 1e-8, label: 'xt' })
        assertClose(S.residual(get_ueinv(M)), E.Rnorm, { rtol: 1e-8, label: 'Rnorm' })
        const step = S.solve()!
        const scale = (a: number[]) => 1e-9 * Math.max(...a.map(Math.abs))
        assertClose(step.dU, E.dU, { rtol: 1e-6, atol: scale(E.dU), label: 'dU' })
        assertClose(step.dUa, E.dUa, { rtol: 1e-6, atol: scale(E.dUa), label: 'dUa' })
        assertClose(step.dxt, E.dxt, { rtol: 1e-6, label: 'dxt' })
      })
    }

    it('converged point', () => {
      const M = setup(F.input)
      const E = F.final
      const hist = solve(M)
      assert.ok(M.glob.conv)
      assert.equal(hist.length - 1, E.niter)
      for (const k of ['cl', 'cd', 'cm', 'cdf', 'cdp'] as const)
        assertClose(M.post[k], E[k], { rtol: 1e-9, atol: 1e-11, label: k })
      for (const k of ['cp', 'cpi', 'th', 'ds', 'cf', 'Hk', 'ue'] as const)
        assertClose(M.post[k], E[k], { rtol: 1e-7, atol: 1e-10, label: k })
      assertClose(M.vsol.Xt, E.Xt, { rtol: 1e-8, label: 'Xt' })
      assert.deepEqual(Array.from(M.vsol.turb), E.turb)
    })
  })
}

describe('solvePolar', () => {
  const F = loadFixture('naca2412_sweep')
  const input = (over: Partial<MfoilInput> = {}): MfoilInput => ({ ...surfaces(F.input.coords), reynolds: F.input.Re, mach: F.input.Ma, ncrit: 9, alphas: F.alpha, npanel: F.input.npanel, ...over })

  it('works outwards from zero, matches the Python polar and maps the surfaces', () => {
    const pts = polar(input())
    assert.deepEqual(pts.map(p => p.alpha), [0, 2, 4, 6, 8, 10, 12, 14, 16, -2, -4, -6, -8, -10])
    for (const p of pts) {
      const i = F.alpha.indexOf(p.alpha)
      assert.ok(p.converged && p.reason === undefined)
      const e = { cl: F.cl, cd: F.cd, cm: F.cm, cdf: F.cdf, cdp: F.cdp, xtrUpper: F.xtu, xtrLower: F.xtl }
      for (const [k, v] of Object.entries(e))
        assertClose(p[k as keyof typeof e], v[i], { rtol: 1e-8, atol: 1e-10, label: `${k} at ${p.alpha}` })
    }
    const p = pts[0]
    assert.ok(p.x.length === p.cp.length && p.x.length === p.cpi.length)
    assert.ok(p.x[0] > 0.99 && p.x.at(-1)! > 0.99 && Math.min(...p.x) < 1e-3) // lower TE -> LE -> upper TE
    for (const s of [p.upper, p.lower]) {
      assert.ok(s.x[0] < 0.01 && s.x.at(-1)! > 0.99) // stagnation -> TE
      assert.ok([s.cf, s.ds, s.th, s.hk, s.ue].every(a => a.length === s.x.length))
    }
  })

  it('applies the thick-airfoil model', () => {
    const G = loadFixture('du97w300_thick_a8')
    const { Re, Ma, npanel, coords, alpha } = G.input
    const run = (model: MfoilInput['model']) => polar({ ...surfaces(coords), reynolds: Re, mach: Ma, ncrit: 9, alphas: [alpha], npanel, model })[0]
    const thick = run('thick')
    assertClose([thick.cl, thick.cd], [G.final.cl, G.final.cd], { rtol: 1e-8, label: 'cl cd' })
    assert.ok(Math.abs(run('standard').cd / thick.cd - 1) > 0.02)
  })

  it('reports an angle that cannot be solved and goes on', () => {
    const pts = polar(input({ alphas: [0, 90, 2] }))
    assert.deepEqual(pts.map(p => p.converged), [true, true, false])
    assert.equal(pts[2].reason, 'Did not converge')
    const [alone] = polar(input({ alphas: [90] }))
    assert.equal(alone.converged, false)
  })

  it('solves a crossed trailing edge like a slightly open one', () => {
    const s = surfaces(loadFixture('naca2412_sharp_a4').input.coords)
    const lift = (y: number[], x: number[], gap: number) => y.map((v, i) => v + gap / 2 * x[i])
    const run = (gap: number) => polar(input({ ...s, upperY: lift(s.upperY, s.upperX, gap), lowerY: lift(s.lowerY, s.lowerX, -gap), alphas: [4] }))[0]
    const crossed = run(-1e-5)
    assert.ok(crossed.converged)
    assertClose(crossed.cl, run(1e-4).cl, { rtol: 1e-4, label: 'cl' })
  })
})

describe('coordinates', () => {
  it('surfacesToCoords joins database surfaces into one loop with the LE point once', () => {
    const X = surfacesToCoords([1, 0.5, 0], [0, 0.05, 0], [0, 0.5, 1], [0, -0.05, 0])
    assert.deepEqual(Array.from(X), [1, 0.5, 0, 0.5, 1, 0, 0.05, 0, -0.05, 0])
  })

  it('open_base removes the points on a blunt base only', () => {
    const coords = flat(loadFixture('du97w300_thick_a8').input.coords)
    const n = coords.length / 2
    const x = Array.from(coords.subarray(0, n)).reverse()
    const z = Array.from(coords.subarray(n)).reverse()
    assert.equal(open_base(Float64Array.from([...x, ...z])).length, 2 * n)
    const zm = (z[0] + z[n - 1]) / 2
    assert.deepEqual(open_base(Float64Array.from([1, ...x, 1, zm, ...z, zm])), Float64Array.from([...x, ...z]))
  })
})
