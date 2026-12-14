'use strict';
// Minimal Source-RCON client (what Minecraft's enable-rcon speaks). Pure Node, no dependencies.
const net = require('net');

const T_AUTH = 3, T_CMD = 2, T_VALUE = 0;
const MAX_CMD_BYTES = 1446; // Minecraft's client->server limit

function packet(id, type, body) {
  const b = Buffer.from(body, 'utf8');
  const out = Buffer.alloc(14 + b.length);
  out.writeInt32LE(10 + b.length, 0); out.writeInt32LE(id, 4); out.writeInt32LE(type, 8);
  b.copy(out, 12);
  return out;
}

class Rcon {
  constructor() { this.sock = null; this.buf = Buffer.alloc(0); this.waiters = []; this.nextId = 1; this.closed = true; this.queue = Promise.resolve(); }

  connect({ host, port = 25575, password, timeout = 8000 }) {
    return new Promise((resolve, reject) => {
      const sock = net.connect({ host, port });
      this.sock = sock; this.closed = false;
      let settled = false;
      const fail = (err) => { if (!settled) { settled = true; clearTimeout(timer); sock.destroy(); reject(err); } };
      const timer = setTimeout(() => fail(new Error('RCON connection timed out.')), timeout);
      sock.setNoDelay(true);
      sock.on('data', (d) => { this.buf = Buffer.concat([this.buf, d]); this._drain(); });
      sock.on('error', (e) => { const m = e.code === 'ECONNREFUSED' ? 'Connection refused — is enable-rcon=true and the RCON port open?' : e.message; this._end(new Error(m)); fail(new Error(m)); });
      sock.on('close', () => { this._end(new Error('RCON connection closed.')); fail(new Error('RCON connection closed.')); });
      sock.once('connect', async () => {
        try {
          const id = this._id();
          sock.write(packet(id, T_AUTH, String(password || '')));
          // Some servers send an empty RESPONSE_VALUE before the auth response.
          let p = await this._next(timeout);
          if (p.type === T_VALUE && p.body === '') p = await this._next(timeout);
          if (p.id === -1) throw new Error('RCON authentication failed (wrong rcon.password).');
          if (!settled) { settled = true; clearTimeout(timer); resolve(); }
        } catch (e) { fail(e); }
      });
    });
  }

  _id() { this.nextId = (this.nextId % 0x7ffffff0) + 1; return this.nextId; }
  _drain() {
    while (this.buf.length >= 4) {
      const len = this.buf.readInt32LE(0);
      if (len < 10 || len > 8192) { this._end(new Error('Malformed RCON packet.')); this.sock && this.sock.destroy(); return; }
      if (this.buf.length < 4 + len) return;
      const p = { id: this.buf.readInt32LE(4), type: this.buf.readInt32LE(8), body: this.buf.toString('utf8', 12, 4 + len - 2) };
      this.buf = this.buf.subarray(4 + len);
      const w = this.waiters.shift();
      if (w) w.resolve(p); else (this.pending = this.pending || []).push(p);
    }
  }
  _next(timeout) {
    if (this.pending && this.pending.length) return Promise.resolve(this.pending.shift());
    if (this.closed) return Promise.reject(new Error('RCON connection closed.'));
    return new Promise((resolve, reject) => {
      const w = { resolve: (p) => { clearTimeout(w.t); resolve(p); }, reject };
      w.t = setTimeout(() => { this.waiters = this.waiters.filter((x) => x !== w); reject(new Error('RCON timed out.')); }, timeout);
      this.waiters.push(w);
    });
  }
  _end(err) { this.closed = true; for (const w of this.waiters.splice(0)) { clearTimeout(w.t); w.reject(err); } }

  // Replies over ~4 KB are split by the server. A bogus follow-up packet makes it answer "Unknown request" with its own id,
  // which marks the end; servers that don't answer it fall back to a short idle window.
  send(command, { timeout = 10000, idle = 350 } = {}) {
    const run = async () => {
      command = String(command);
      if (Buffer.byteLength(command) > MAX_CMD_BYTES) throw new Error(`Command too long (max ${MAX_CMD_BYTES} bytes).`);
      if (this.closed) throw new Error('RCON connection closed.');
      const id = this._id(), endId = this._id();
      this.pending = [];
      this.sock.write(Buffer.concat([packet(id, T_CMD, command), packet(endId, T_VALUE, '')]));
      let out = '';
      let first = true;
      for (;;) {
        let p;
        try { p = await this._next(first ? timeout : idle); } catch (e) { if (!first) break; throw e; }
        first = false;
        if (p.id === endId) break;
        if (p.id === id) out += p.body;
      }
      return out;
    };
    const r = this.queue.then(run, run);
    this.queue = r.catch(() => {});
    return r;
  }
  close() { this.closed = true; if (this.sock) this.sock.destroy(); this._end(new Error('RCON connection closed.')); }
}

module.exports = { Rcon, packet, MAX_CMD_BYTES };
