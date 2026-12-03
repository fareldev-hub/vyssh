"use strict";

function removePortRegistration(entries, port) {
  const list = Array.isArray(entries) ? entries : [];
  const remaining = list.filter((entry) => Number(entry && entry.port) !== Number(port));
  return { removed: remaining.length !== list.length, remaining };
}

module.exports = { removePortRegistration };
