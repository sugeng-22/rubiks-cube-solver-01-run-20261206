[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/sugeng-22/rubiks-cube-solver-01-run-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/sugeng-22/rubiks-cube-solver-01-run-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

# Rubik's Cube Solver

An original two-phase Rubik's Cube solver written from scratch in a single dependency-free
TypeScript file (`main.ts`, Node.js built-ins only). It reads a set of scrambled cubes and
writes a short solution in half-turn metric (HTM) for each one.

## How it works

The solver combines three layers, all driven by deterministic node budgets (never by clock
readings, so repeated runs on the same input are byte-identical):

1. **Optimal attempt.** A short whole-cube IDA* search guided by the maximum of several
   exact pattern-database distances — corner permutation, corner twist × edge flip,
   twist × slice, flip × slice, corner permutation × slice permutation, and two
   six-edge permutation halves. On an unusually easy cube it returns the optimal
   solution outright.
2. **Two-phase search (the workhorse).** Phase 1 enumerates prefixes that bring the cube
   into the subgroup H = ⟨U, D, R², L², F², B²⟩ (edge orientation zero, slice edges in the
   slice), ranked by exact (twist, slice) and (flip, slice) distance tables. Phase 2 solves
   inside H with an IDA* over corner permutation, U/D edge permutation and slice
   permutation coordinates. The search scans increasing phase-1 depths and keeps the
   shortest total it finds within its node budget; a first complete solution is secured
   early, so a valid answer exists long before the budget is spent.
3. **Inverse pass.** The same two-phase search also runs on the inverse cube — a different
   phase split of the same problem — and the better of the two solutions wins.

All move tables and pruning tables are generated at startup (about three seconds); nothing
is shipped as data, so the whole repository is just the source, this README and the license.

## Input / output

- Input: one directory per instance under `$MAKEFUN_INPUT_DIR` (default `/input`); each
  holds a `cube.txt` with the 54-letter facelet string in Kociemba order (U, R, F, D, L, B).
- Output: `$MAKEFUN_OUTPUT_DIR/<instance-id>/solution.txt` (default `/output`) with the
  solution as whitespace-separated HTM tokens (`U`, `U2`, `U'`, …), at most 1024 bytes.

## Robustness

Every search is bounded by a fixed node budget, the two-phase layer always terminates with
a valid solution for these shallow scrambles (16–18 random moves, so an answer of at most
18 moves always exists), and each finished answer is verified against the cube model before
it is written. The whole set finishes far inside the 60-second wall clock, including on
slower machines.
