const test = require("node:test");
const assert = require("node:assert/strict");
const { parseActiveSshSessions } = require("../src/sshAccess");

test("parses active pseudo-terminal SSH users and source addresses", () => {
  const sessions = parseActiveSshSessions([
    "farel pts/2 2026-12-19 12:10 00:00 1723 (198.51.100.42)",
    "deploy pts/5 2026-12-19 12:11 00:01 1844 (203.0.113.19)",
    "root tty1 2026-12-19 12:00 00:00 1000 (:0)",
    "local pts/0 2026-12-19 12:12 00:00 1900 (:0)",
    "farel pts/2 2026-12-19 12:10 00:00 1723 (198.51.100.42)"
  ].join("\n"));

  assert.deepEqual(sessions, [
    { user: "farel", tty: "pts/2", since: "2026-12-19 12:10", source: "198.51.100.42" },
    { user: "deploy", tty: "pts/5", since: "2026-12-19 12:11", source: "203.0.113.19" }
  ]);
});

test("limits active SSH sessions", () => {
  const lines = Array.from({ length: 5 }, (_, index) =>
    `user${index} pts/${index} 2026-12-19 12:10 00:00 ${1000 + index} (198.51.100.${index + 1})`
  ).join("\n");

  assert.equal(parseActiveSshSessions(lines, 2).length, 2);
});