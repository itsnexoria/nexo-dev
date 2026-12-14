'use strict';
// Append-only audit trail of everything that changes a server (uploads, deletes, edits, RCON commands). One JSON object per line.
const fs = require('fs');
const path = require('path');

const MAX_BYTES = 1024 * 1024;

function createAudit(file) {
  function add(server, op, target, extra) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      try { if (fs.statSync(file).size > MAX_BYTES) fs.renameSync(file, file + '.1'); } catch { /* no log yet */ }
      const rec = { t: new Date().toISOString(), server, op, target: String(target == null ? '' : target).slice(0, 300), ...(extra ? { extra: String(extra).slice(0, 200) } : {}) };
      fs.appendFileSync(file, JSON.stringify(rec) + '\n', { mode: 0o600 });
    } catch { /* auditing must never break the action itself */ }
  }
  function recent(n = 200) {
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
    const out = [];
    for (const line of text.split('\n').slice(-n - 1)) { if (!line) continue; try { out.push(JSON.parse(line)); } catch { /* skip */ } }
    return out.reverse();
  }
  return { add, recent };
}

module.exports = { createAudit };
