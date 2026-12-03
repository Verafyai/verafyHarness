# @verafyharness/lean

A Lean 4 verification kernel inside the harness. Optional, zero dependencies, needs a `lean` binary (install [elan](https://github.com/leanprover/elan); the package pins `leanprover/lean4:v4.36.0` in `lean-toolchain`).

## Where the kernel lives

The kernel is generic. It is not generated per application and it is the same on every harness. What changes per application is the artifact: a spec, an implementation and a proof in one Lean file, the format [GFVC](https://github.com/Verafyai/GFVC) produces:

```
-- @spec   what the rule requires
-- @end
-- @impl   the code an agent runs
-- @end
-- @proof  theorems that the impl meets the spec
-- @end
```

## What it checks

1. The file elaborates (Lean accepts every definition and proof).
2. Every named theorem depends only on `propext`, `Classical.choice` and `Quot.sound`. `sorry` and declared axioms are refused, because Lean itself only warns about them.
3. Optionally, the spec hash equals the hash a ratification approved (`expectSpec`). The kernel proves code meets a spec; it cannot tell whether the spec means the words. That is the ratifier's job, and this pin makes the kernel hold them to it.

## Use

```js
import { checkArtifact, loadArtifact, kernelRecord } from '@verafyharness/lean'
const r = checkArtifact(loadArtifact('path/to/artifact-dir'), { expectSpec: ratifiedSpecHash })
r.ok        // true only if all three checks pass
kernelRecord(r)  // hashes and the verdict, hashed, to keep next to a ruling
```

```
verafy lean check <artifact-dir> [--spec <hash>] [--json]
```

Hashes are SHA-256 over normalized UTF-8 text (LF endings, no trailing spaces), the same as GFVC, so a harness and the compiler agree on every hash.

## Not yet

Not wired into rulings or settlement. The planned use: an exit program or a GFVC cache entry carries an artifact hash, and a harness re-checks it before an agent acts on it, recording `kernelRecord` beside the ruling.
