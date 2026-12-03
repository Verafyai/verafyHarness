import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import {
  splitSections, hashArtifact, parseAxioms, axiomErrors, normalize, findLean, checkArtifact, loadArtifact, kernelRecord, STANDARD_AXIOMS,
} from '../src/index.js'

const fx = name => loadArtifact(fileURLToPath(new URL(`fixtures/${name}/`, import.meta.url)))
const LEAN = findLean()
const real = { skip: LEAN ? false : 'lean is not installed (install elan to run the kernel tests)' }

test('sections split and hash independently', () => {
  const a = fx('treasury-cap')
  const s = splitSections(a.lean)
  assert.match(s.spec, /def Spec/)
  assert.match(s.impl, /def allow/)
  assert.match(s.proof, /theorem meets_spec/)
  const h = hashArtifact(a)
  for (const k of ['intent', 'spec', 'impl', 'proof', 'artifact']) assert.match(h[k], /^[0-9a-f]{64}$/)
})

test('a missing section is an error, not a pass', () => {
  assert.throws(() => splitSections('-- @spec\ndef x := 1\n-- @end\n'), /missing section/)
})

test('hashes agree with GFVC (normalized UTF-8 text, SHA-256)', () => {
  assert.equal(normalize('a rule.   \r\n\n'), 'a rule.')
  // Same value GFVC prints for examples/treasury-cap: `spec 2ba7fb48f05e`.
  assert.ok(hashArtifact(fx('treasury-cap')).spec.startsWith('2ba7fb48f05e'))
})

test('spec drift keeps the intent hash and changes the spec hash', () => {
  const good = hashArtifact(fx('treasury-cap'))
  const drift = hashArtifact(fx('spec-drift'))
  assert.equal(good.intent, drift.intent)
  assert.notEqual(good.spec, drift.spec)
})

test('axiom audit: standard axioms pass, sorry and custom axioms fail', () => {
  const out = [
    "'N.a' depends on axioms: [propext, Quot.sound]",
    "'N.b' does not depend on any axioms",
    "'N.c' depends on axioms: [sorryAx]",
    "'N.d' depends on axioms: [propext, trust_me]",
  ].join('\n')
  const ax = parseAxioms(out)
  assert.deepEqual(ax['N.b'], [])
  assert.deepEqual(axiomErrors(ax, ['N.a', 'N.b']), [])
  assert.match(axiomErrors(ax, ['N.c'])[0], /sorry/)
  assert.match(axiomErrors(ax, ['N.d'])[0], /trust_me/)
  assert.match(axiomErrors(ax, ['N.missing'])[0], /not found/)
  assert.deepEqual([...STANDARD_AXIOMS], ['propext', 'Classical.choice', 'Quot.sound'])
})

test('without lean the kernel reports not configured', () => {
  const r = checkArtifact(fx('treasury-cap'), { lean: false })
  assert.equal(r.configured, false)
  assert.equal(r.ok, false)
  assert.match(r.errors[0], /not configured/)
})

test('kernel accepts the treasury cap proof', real, () => {
  const r = checkArtifact(fx('treasury-cap'))
  assert.equal(r.ok, true, r.errors.join('; ') + '\n' + r.output)
  assert.deepEqual(r.axioms['GFVC.TreasuryCap.meets_spec'], ['propext'])
  const rec = kernelRecord(r)
  assert.equal(rec.ok, true)
  assert.match(rec.hash, /^[0-9a-f]{64}$/)
})

test('kernel refuses sorry even though Lean only warns', real, () => {
  const r = checkArtifact(fx('sorry'))
  assert.equal(r.ok, false)
  assert.ok(r.errors.some(e => /sorry/.test(e)), r.errors.join('; '))
})

test('a valid proof of the wrong spec checks, and fails against the ratified spec hash', real, () => {
  const ratified = hashArtifact(fx('treasury-cap')).spec
  const loose = checkArtifact(fx('spec-drift'))
  assert.equal(loose.ok, true, 'the kernel cannot see that 50% is not 5%')
  const pinned = checkArtifact(fx('spec-drift'), { expectSpec: ratified })
  assert.equal(pinned.ok, false)
  assert.ok(pinned.errors.includes('spec hash differs from the ratified spec'))
})
