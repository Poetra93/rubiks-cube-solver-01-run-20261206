# Rubik's Cube solver

A fast, deterministic Rubik's Cube solver in plain JavaScript (in a `.ts`
file, run by Node 22's type stripping), built for make.fun's "Build the best
Rubik's Cube solver, 6 December 2026" bounty.

## How it works

Kociemba two-phase search, written from scratch:

- Cubie model (corner permutation/orientation, edge permutation/orientation)
  with the six face turns as permutation + orientation tables.
- Phase 1 coordinates: corner twist (3^7), edge flip (2^11), UD-slice edge
  positions (C(12,4)). Phase 2 coordinates: corner permutation (8!),
  UD-edge permutation (8!), slice permutation (4!).
- Move tables and pruning tables built once at startup as flat typed
  arrays (Uint16Array/Int8Array), including a combined twist+flip pruning
  table and corner/edge-permutation x slice-permutation tables, so the
  lower bounds are tight.
- Iterative-deepening DFS over the phase-1 depth (max 12); for each
  phase-1 solution found, an iterative-deepening phase-2 search (max 18).
  The best solution found is kept and improved while the budget lasts.
- The search is cut off by deterministic node counts only — no clock, no
  randomness — so two runs produce byte-identical output. Every cube always
  gets a valid solving solution written, even if a search budget is
  exhausted (best-so-far is kept, with a first-solution fallback pass).

## How it runs

```
node /bot/main.ts
```

Reads `/input/<id>/cube.txt` (54-letter facelet string, Kociemba order
U,R,F,D,L,B) for `i001`..`i010` and writes `/output/<id>/solution.txt`
(moves separated by whitespace, half-turn metric). `MAKEFUN_INPUT_DIR` and
`MAKEFUN_OUTPUT_DIR` override `/input` and `/output` for local runs.

## Local results (practice set)

- Score 625,807 / 1,000,000; 10/10 solved, average 20.4 moves.
- House baseline (make.fun two-phase 1.0.0): 564,967 on the same set.
- Whole-set wall time ~6 s on this machine; deterministic (two runs
  byte-identical).
- Stress-tested on 3 freshly generated sets: 10/10 solved on each
  (scores 609,434 / 601,587 / 616,235; baseline 570,591 / 558,182 /
  579,147 on the same sets).

## License

MIT — see [LICENSE](LICENSE).
