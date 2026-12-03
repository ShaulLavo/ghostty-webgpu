# Firefox compositor stall after worker terminal teardown

Status: Idea

## Problem

Under CPU load, Firefox 155 sometimes stops rendering a page for about 10 seconds just after a worker
terminal is torn down and another terminal starts. During the stall the content process's refresh
driver waits for one compositor transaction to complete and skips every tick, so no
`requestAnimationFrame` callback runs. The page shows nothing new until Firefox's fixed recovery,
then rendering resumes on its own.

In browser tests this showed up as three Firefox-only timeouts: the xterm case of
`src/render/tests/held-output.browser.test.ts` (it ran right after the prototype-worker case), worker
canvas geometry in `src/worker/terminal.browser.test.ts`, and `main returns to the bottom` in the
same file. Those tests now have hang caps above the stall. A user who disposes a worker terminal and
opens another one in Firefox could see the same 10 s freeze. It has not been reported outside CI.

The stall can also fail a worker terminal outright. With the test caps raised, 2 of 64 loaded runs
of `src/worker/terminal.browser.test.ts` failed on the product's own 15 s `workerOperationTimeout`
(`src/worker/protocol.ts`): once on `open` in the canvas geometry test, once on `dispose` in
`webgl cancels opening authority explicitly`. The CI geometry failure ran 20 s and hit the 15 s test
cap while `open` was still pending, so caps alone do not fix that test. Either the operation
timeout must cover a stall plus loaded startup, or `open` and `dispose` must stop waiting on
anything frame-paced while the refresh driver is stalled.

## Evidence

All runs used the CI Playwright image (`v1.63.0-noble`) with Firefox under `xvfb-run -a` and
llvmpipe WebGL2, on 4 parallel containers plus 12 busy loops.

- The refresh-driver log (`MOZ_LOG=nsRefreshDriver:5,timestamp`) of one failure shows transaction
  28 allocated, then wait mode for 10.002 s with 604 skipped paints, then the transaction completed
  10.08 s after allocation. The log is saved in `/work/reports/flakes-20261203/`.
- xterm diagnostics in failures ruled out WebGL context loss, canvas resizes, character-size
  changes and xterm's IntersectionObserver pause. xterm's next frame was requested and fired
  10,050 ms later.
- The held-output xterm case failed in about 8% of loaded runs (9/96) with the worker case before
  it, and 0/64 without the worker case.

## Teardown orders tried

Each order ran 200 isolated worker-teardown → new-terminal cycles. None stalled, so none of them
is a fix by itself:

| Variant                                                 | Stalls |
| ------------------------------------------------------- | ------ |
| Current order: remove DOM, then dispose worker renderer | 0/200  |
| Dispose worker renderer before removing the DOM         | 0/200  |
| Skip `loseContext()` in the worker renderer             | 0/200  |
| Remove DOM, wait one frame, then dispose the worker     | 0/200  |
| Open failure (no dispose message, terminate only)       | 0/200  |
| Protocol failure mid-session                            | 0/200  |

Inside the full held-output file, at 64 runs each: no `loseContext()` 1/64, canvas removed first
0/64, no worker terminate 3/64, unchanged 1/64. These counts are too small to tell apart.

## Next steps

1. Build a standalone page that reproduces the stall without the test runner, starting from the
   full held-output sequence and removing pieces until the stall stops. Attach the result to the
   ready-to-file entry in `/work/reports/upstream-bugs/README.md`.
2. Check whether hardware WebGL (not llvmpipe) and an unloaded machine still show it, to judge
   whether real users can hit it.
3. Find what the worker's `open` and `dispose` replies wait on during a stall (worker
   `requestAnimationFrame` through `frameCoordinator`, OffscreenCanvas commits, or plain CPU
   starvation), then decide with the owner whether to change that path or `workerOperationTimeout`.
4. If a teardown order avoids it in the standalone page, change `TerminalHost.dispose()` and add a
   Firefox regression test for worker teardown followed by a new terminal.
