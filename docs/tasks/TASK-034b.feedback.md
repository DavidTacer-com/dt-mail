# TASK-034b feedback
Status: built; PR to `dev`.

## Cause
NOT reproduced. With the mocked api and the live stream on (slow api, live changes during and after the mutation,
mailbox and domain scope, more than one page of unread, mobile and desktop) the TASK-034 code kept the row. What the
code did guarantee: a row stayed only if a local `markRead` mutation found it in the query cache (`useKept.keep` in
`onMutate`). Any other path to "read" (another tab, device or IMAP client arriving as a live invalidation, a read whose
mutation ran with the row not in the cache, a deep link) replaced the list with the server's unread-only answer and the
row vanished, and nothing verified rows that were kept. The fix derives stickiness from what the list showed, so it
does not depend on which path made the thread read. If prod still shows the symptom, the next step is the stack E2E with
a real IMAP read.

## Tests (this session)
See the PR description. Deliberate break: not run. Final run: lint, typecheck, build clean; unit 61 files, 743 tests passed; full Playwright (desktop + mobile) 413 passed, 171 skipped (existing skips + on-request screenshots), 0 failed; api:check and test:int not run (no api change).
