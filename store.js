"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

function createStore(dataDir, { maxTickets = 2000 } = {}) {
  const file = path.join(dataDir, "tickets.jsonl");
  let queue = Promise.resolve();
  let cache = null; // loaded once; this prototype is a single process

  function load() {
    if (cache) return cache;
    cache = [];
    if (fs.existsSync(file)) {
      for (const line of fs.readFileSync(file, "utf8").split("\n")) {
        if (!line.trim()) continue;
        try { cache.push(JSON.parse(line)); } catch { /* skip a corrupt line instead of failing the desk */ }
      }
    }
    return cache;
  }

  const readAll = () => load().slice();
  const count = () => load().length;

  function newRef(existing) {
    const d = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    for (let i = 0; i < 20; i++) {
      let s = "";
      for (const b of crypto.randomBytes(5)) s += ALPHABET[b % ALPHABET.length];
      const ref = `RLY-${d}-${s}`;
      if (!existing.has(ref)) return ref;
    }
    throw new Error("Could not generate a unique reference");
  }

  // Appends are serialised so concurrent requests cannot interleave lines.
  function append(build) {
    const run = queue.then(() => {
      const all = load();
      if (all.length >= maxTickets) {
        const e = new Error(`The prototype store is full (${maxTickets} tickets).`); e.code = "STORE_FULL"; throw e;
      }
      fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
      const ticket = build(newRef(new Set(all.map((t) => t.ref))));
      fs.appendFileSync(file, JSON.stringify(ticket) + "\n", { mode: 0o600 });
      all.push(ticket);
      return ticket;
    });
    queue = run.catch(() => {});
    return run;
  }

  return { file, readAll, count, append, maxTickets };
}

module.exports = { createStore };
