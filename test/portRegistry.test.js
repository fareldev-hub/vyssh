"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { removePortRegistration } = require("../src/portRegistry");

test("removes the matching registered port and preserves other entries", () => {
  const entries = [
    { port: 8080, via: "ngrok" },
    { port: 3000, via: "direct" }
  ];

  assert.deepEqual(removePortRegistration(entries, 8080), {
    removed: true,
    remaining: [{ port: 3000, via: "direct" }]
  });
});

test("reports an unregistered port without changing the list", () => {
  const entries = [{ port: 3000, via: "direct" }];

  assert.deepEqual(removePortRegistration(entries, 8080), {
    removed: false,
    remaining: entries
  });
});
