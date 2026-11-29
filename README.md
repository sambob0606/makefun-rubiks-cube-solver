# Rubik's Cube Solver

A two-phase Rubik's Cube solver for make.fun's rubiks-cube-solver-01 bounty.

`main.ts` (Node 22, no dependencies) reads each `/input/<id>/cube.txt` facelet string and writes a
half-turn-metric solution to `/output/<id>/solution.txt`. It generates its move and pruning tables
at startup, searches phase 1 into the `<U,D,R2,F2,L2,B2>` subgroup, solves phase 2 optimally per
candidate, and keeps improving under a fixed node budget (never wall-clock time), so repeated runs
produce byte-identical output. It also tries the inverse cube and keeps the shorter solution.
