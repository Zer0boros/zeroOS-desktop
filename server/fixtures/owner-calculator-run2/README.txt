Disposable Owner calculator fixture — Run2
Original source: /private/tmp/zer0-run64-owner-roots-20261014/home/zeroOS Workspaces/zer0-313f892e4218/app
Saved follow-up commit a6a101a1edffce6d40dccf341b4479c5b396e9ee.
Original index.html SHA256 cf29d6d13fbd162b00158bd6003547933df672d9a6ddb4a8c599d458ef236eeb
Original calculator.js SHA256 55c719f1fba0f02e25b880207e2af93a35e113acf10f90f6f8888c145aa3a091
Original evidence is unchanged. The broken module is stored verbatim as .js.txt
so static project lint does not mistake deliberately defective evidence for host
code. behavior.js.txt is the fixture payload, copied to behavior.js only inside
the private test worktree, then executed by existing Coding RUN (pinned Node,
Seatbelt, custody and receipts). Never execute these payloads directly on host.

repaired/index.html retains styling and controls, fixes the actual inline code,
adds visible history and wires equals directly. It needs no disconnected module.
The fixture-only test loads this HTML's scripts/onclick handlers and key listener
with a minimal document stub. It is not a general HTML parser/browser runner.
Twelve explicit cases cover arithmetic, decimals, clear/delete, errors, consecutive
calculations, keyboard and history. Browser layout/default event behavior and
real-model generation remain unqualified. Existing RUN output status is command
completion only; assertion evidence is assessed from the exact fixture/test bytes.
