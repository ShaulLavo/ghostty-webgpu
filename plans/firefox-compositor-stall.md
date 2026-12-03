# Firefox compositor stall after worker terminal teardown

Status: Idea

## Problem

Under CPU load, Firefox 155 sometimes stops rendering a page for 10 or 20 seconds. During the
stall the content process's refresh driver waits for one compositor transaction to complete and
skips every tick, so no `requestAnimationFrame` callback runs. The page shows nothing new until
the transaction completes, then rendering resumes on its own. It shows up most often around worker
terminal teardown, but it also hit a main-thread terminal test.

In browser tests this showed up as three Firefox-only timeouts: the xterm case of
`src/render/tests/held-output.browser.test.ts` (it ran right after the prototype-worker case), worker
canvas geometry in `src/worker/terminal.browser.test.ts`, and `main returns to the bottom` in the
same file. Those tests now have hang caps above the stall. A user in Firefox could see the same
freeze. It has not been reported outside CI.

## Worker open during a stall

A worker's `getContext('webgl2')` on its `OffscreenCanvas` blocks for as long as the stall lasts.
The call returns within about 20 ms of the stalled transaction completing, so Firefox
appears to wait on the compositor inside it. Nothing in our protocol waits on a frame. The worker thread is simply stuck
inside that call, so it can't reply to `open` or to anything queued behind it. Replying to `open`
earlier wouldn't help, because every later request waits behind the same blocked thread.

With a 20 s stall this ran past the 15 s `workerOperationTimeout`, so `open` failed. A `dispose`
sent during that `open` failed the same way. The guard now follows the worker, because the worker
thread is what blocks. While a worker owes any terminal an `open` reply, every request sent to it,
from any terminal it serves, gets `workerOpenTimeout` (60 s, `src/worker/protocol.ts`). Once no
`open` is outstanding, requests get the 15 s guard again. Each terminal tracks its outstanding
`open` by request id until the worker's reply arrives, because `dispose` stops waiting on `open`
locally before it sends its own request.

A failed `open` makes the worker clean up and stop that terminal, so it never answers a `dispose`
queued behind it. The page treats that failure reply as the end of the disposal, as it does when
`dispose` follows a failed `open`, instead of waiting out the hang guard. The worker reports a
failed cleanup with the `cleanup` operation, keeping the cause's own diagnostics, and then
`dispose()` rejects with it. A terminal that fails drops its claim on the worker before its error
listeners run, so a listener calling a sibling terminal gets the 15 s guard.

Browser tests and fixtures wait on frames with hang caps above the stall: polls 30 s, tests 60 s,
and helper deadlines and fixture reply timers 30–45 s. `browserHangCaps` in `src/tests/hang-caps.ts`
holds the poll and test caps. `vitest.browser.config.ts` and test helpers read them from there. The
browser setup file gives `vi.waitFor` and `vi.waitUntil` the same poll cap, replacing their 1 s
default, so a call without its own timeout can't time out during a stall. No test overrides the
shared cap with a shorter one. Three native iOS stages (`selection-worker-ownership`, `write-queue`,
`canvas-theme-cache`) and the worker WebGL capability probe were re-pinned for those values.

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
- A step trace of the worker's `open` showed `getContext('webgl2')` entered at 09:14:21.187,
  inside a stall that ran from 09:14:21.088 to 09:14:41.097 (20.01 s). The page's 15 s timeout
  fired while the call was still blocked. In 128 loaded runs, all 4 slow `getContext` calls
  (4.9–9.9 s) returned 13–17 ms after a stall ended. The trace is saved next to the log.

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
3. If a teardown order avoids it in the standalone page, change `TerminalHost.dispose()` and add a
   Firefox regression test for worker teardown followed by a new terminal.
