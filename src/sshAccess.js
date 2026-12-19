function parseActiveSshSessions(output, limit = 32) {
  const sessions = [];
  const seen = new Set();
  const maxSessions = Math.max(0, Math.min(128, Number(limit) || 0));

  for (const line of String(output || "").split(/\r?\n/)) {
    const match = line.trim().match(/^(\S+)\s+(pts\/\S+)\s+(.+?)\s+\(([^()]*)\)\s*$/);
    if (!match) continue;

    const user = match[1].slice(0, 64);
    const tty = match[2].slice(0, 32);
    const source = match[4].trim().slice(0, 255);
    if (!source || source === ":0" || source.toLowerCase() === "localhost") continue;

    const key = `${user}\0${tty}\0${source}`;
    if (seen.has(key)) continue;
    seen.add(key);

    sessions.push({
      user,
      tty,
      since: match[3].trim().split(/\s+/).slice(0, 2).join(" ").slice(0, 40),
      source
    });
    if (sessions.length >= maxSessions) break;
  }

  return sessions;
}

module.exports = { parseActiveSshSessions };