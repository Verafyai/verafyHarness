/**
 * @verafyharness/lean: a Lean 4 verification kernel in the harness. Optional;
 * zero dependencies. It needs a `lean` binary (installed with elan) to check
 * anything, and reports "not configured" without one.
 *
 * Where the kernel lives: the Lean kernel is not generated per application. It
 * is one small, generic checker, the same for every contract. What changes per
 * application is the artifact it checks: a spec, an implementation and a proof,
 * in one file with three marked sections. That is why it belongs here, next to
 * the jurors, rather than inside any one product: every harness runs the same
 * checker, so every harness reaches the same verdict on the same bytes.
 *
 * What it adds to a ruling: a jury still decides what words mean. The kernel
 * decides whether code meets a spec, which no jury needs to vote on. A harness
 * can re-check a GFVC cache entry (github.com/Verafyai/GFVC) before it lets an
 * agent act on it, and record the result next to the ruling.
 *
 * Context is evidence: the artifact is data. Nothing here runs a model or follows
 * text found in a file; the only judge is the kernel's accept or reject.
 * @module @verafyharness/lean
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { sha256 } from '../../core/src/hash.js'

/** The axioms that ship with Lean's standard logic. Anything else is refused. */
export const STANDARD_AXIOMS = Object.freeze(['propext', 'Classical.choice', 'Quot.sound'])

/** The package root holds lean-toolchain, which pins the kernel version for elan. */
export const PINNED_CWD = fileURLToPath(new URL('../', import.meta.url))

const SECTION = /^-- @(spec|impl|proof)\s*$([\s\S]*?)^-- @end\s*$/gm
const DEPENDS = /'([^']+)' depends on axioms: \[([^\]]*)\]/g
const NONE = /'([^']+)' does not depend on any axioms/g

/**
 * Normalize text before hashing: LF line endings, no trailing spaces, no blank
 * lines at either end. GFVC hashes text the same way, so hashes agree across both.
 * @param {string} text - source text.
 * @returns {string} normalized text.
 */
export function normalize(text) {
  return String(text).replace(/\r\n/g, '\n').split('\n').map(l => l.replace(/\s+$/, '')).join('\n').replace(/^\n+|\n+$/g, '')
}

/**
 * Split an artifact into its spec, impl and proof sections.
 * @param {string} lean - the artifact source.
 * @returns {{spec: string, impl: string, proof: string}} the sections.
 */
export function splitSections(lean) {
  const found = {}
  for (const [, kind, body] of String(lean).matchAll(SECTION)) {
    if (found[kind] !== undefined) throw new Error(`section @${kind} appears more than once`)
    found[kind] = body.replace(/^\n+|\n+$/g, '')
  }
  const missing = ['spec', 'impl', 'proof'].filter(k => found[k] === undefined)
  if (missing.length) throw new Error(`missing section(s): ${missing.map(k => '@' + k).join(', ')}`)
  return found
}

/**
 * The hashes a cache entry or an on-chain record commits to.
 * @param {{intent?: string, lean: string}} a - the artifact.
 * @returns {{intent?: string, spec: string, impl: string, proof: string, artifact: string}} hex digests.
 */
export function hashArtifact(a) {
  const s = splitSections(a.lean)
  const out = { spec: sha256(normalize(s.spec)), impl: sha256(normalize(s.impl)), proof: sha256(normalize(s.proof)), artifact: sha256(normalize(a.lean)) }
  if (a.intent !== undefined) out.intent = sha256(normalize(a.intent))
  return out
}

/**
 * Read the axioms each theorem depends on from `#print axioms` output.
 * @param {string} output - Lean's output.
 * @returns {Record<string, string[]>} theorem name to sorted axioms.
 */
export function parseAxioms(output) {
  const axioms = {}
  for (const [, name, list] of String(output).matchAll(DEPENDS)) axioms[name] = list.split(',').map(s => s.trim()).filter(Boolean).sort()
  for (const [, name] of String(output).matchAll(NONE)) axioms[name] = []
  return axioms
}

/**
 * Decide from the axioms alone whether every named theorem is proved.
 * @param {Record<string, string[]>} axioms - from parseAxioms.
 * @param {string[]} theorems - fully qualified theorem names.
 * @returns {string[]} errors; empty when all are proved with standard axioms only.
 */
export function axiomErrors(axioms, theorems) {
  const errors = []
  for (const t of theorems) {
    if (!axioms[t]) { errors.push(`theorem ${t} was not found or did not elaborate`); continue }
    const extra = axioms[t].filter(x => !STANDARD_AXIOMS.includes(x))
    if (extra.includes('sorryAx')) errors.push(`${t} depends on sorry: it is not proved`)
    else if (extra.length) errors.push(`${t} depends on non-standard axioms: ${extra.join(', ')}`)
  }
  return errors
}

/**
 * Find a lean binary: LEAN_BIN, then PATH, then ~/.elan/bin/lean.
 * @param {object} [env] - the environment.
 * @returns {string|null} the path, or null when none is installed.
 */
export function findLean(env = process.env) {
  if (env.LEAN_BIN) return env.LEAN_BIN
  for (const dir of String(env.PATH ?? '').split(':')) if (dir && existsSync(join(dir, 'lean'))) return join(dir, 'lean')
  const elan = join(homedir(), '.elan', 'bin', 'lean')
  return existsSync(elan) ? elan : null
}

/**
 * Check an artifact with the Lean kernel and audit the axioms of every theorem.
 * @param {{lean: string, namespace: string, theorems: string[], intent?: string}} a - the artifact.
 * @param {{lean?: string, cwd?: string, timeoutMs?: number, expectSpec?: string}} [o] - options. `expectSpec`
 *   is the spec hash a ratification approved; a different spec fails even if the proof checks.
 * @returns {{ok: boolean, configured: boolean, toolchain?: string, axioms: object, errors: string[], hashes?: object, ms?: number, output?: string}}
 */
export function checkArtifact(a, o = {}) {
  const bin = o.lean ?? findLean()
  if (!bin) return { ok: false, configured: false, axioms: {}, errors: ['lean: not configured (install elan, or set LEAN_BIN)'] }
  let hashes
  try { hashes = hashArtifact(a) } catch (e) { return { ok: false, configured: true, axioms: {}, errors: [e.message] } }
  if (!a.namespace || !Array.isArray(a.theorems) || !a.theorems.length) return { ok: false, configured: true, axioms: {}, errors: ['an artifact names its namespace and at least one theorem'], hashes }

  const names = a.theorems.map(t => `${a.namespace}.${t}`)
  const dir = mkdtempSync(join(tmpdir(), 'verafy-lean-'))
  const file = join(dir, 'Artifact.lean')
  writeFileSync(file, a.lean.replace(/\s+$/, '') + '\n\n' + names.map(n => `#print axioms ${n}`).join('\n') + '\n')
  const t0 = Date.now()
  try {
    const run = spawnSync(bin, [file], { cwd: o.cwd ?? PINNED_CWD, encoding: 'utf8', timeout: o.timeoutMs ?? 300_000 })
    const ms = Date.now() - t0
    const output = (run.stdout ?? '') + (run.stderr ?? '')
    const version = spawnSync(bin, ['--version'], { cwd: o.cwd ?? PINNED_CWD, encoding: 'utf8' })
    const errors = []
    if (run.error) errors.push(`lean: ${run.error.message}`)
    else if (run.status !== 0) errors.push('Lean rejected the file')
    const axioms = parseAxioms(output)
    errors.push(...axiomErrors(axioms, names))
    if (o.expectSpec && o.expectSpec !== hashes.spec) errors.push('spec hash differs from the ratified spec')
    return { ok: errors.length === 0, configured: true, toolchain: (version.stdout ?? '').trim(), axioms, errors, hashes, ms, output }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * Load a GFVC artifact directory: intent.md, artifact.lean and gfvc.json.
 * @param {string} dir - the directory.
 * @returns {{intent: string, lean: string, namespace: string, theorems: string[], manifest: object}}
 */
export function loadArtifact(dir) {
  const manifest = JSON.parse(readFileSync(join(dir, 'gfvc.json'), 'utf8'))
  return {
    intent: existsSync(join(dir, 'intent.md')) ? readFileSync(join(dir, 'intent.md'), 'utf8') : undefined,
    lean: readFileSync(join(dir, 'artifact.lean'), 'utf8'),
    namespace: manifest.namespace,
    theorems: manifest.theorems ?? [],
    manifest,
  }
}

/**
 * The record a harness keeps next to a ruling after re-checking an artifact.
 * It holds hashes and the verdict, never the artifact, and is hashed itself.
 * @param {object} result - from checkArtifact.
 * @returns {object} the record, with its own `hash`.
 */
export function kernelRecord(result) {
  const body = {
    kind: 'lean-kernel',
    ok: result.ok,
    toolchain: result.toolchain ?? null,
    hashes: result.hashes ?? null,
    axioms: result.axioms,
    errors: result.errors,
  }
  return { ...body, hash: sha256(body) }
}
