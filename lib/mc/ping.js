'use strict';
// Minecraft Java "Server List Ping" (status). Pure Node. Resolves _minecraft._tcp SRV records when no port is given.
const net = require('net');
const dns = require('dns').promises;

const varint = (n) => { const o = []; n >>>= 0; do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; o.push(b); } while (n); return Buffer.from(o); };
function readVarint(buf, off) {
  let r = 0, shift = 0;
  for (let i = 0; i < 5; i++) {
    if (off + i >= buf.length) return null;
    const b = buf[off + i];
    r |= (b & 0x7f) << shift;
    if (!(b & 0x80)) return { value: r, size: i + 1 };
    shift += 7;
  }
  throw new Error('Bad VarInt.');
}
const frame = (id, payload) => { const body = Buffer.concat([varint(id), payload]); return Buffer.concat([varint(body.length), body]); };
const mcString = (s) => { const b = Buffer.from(s, 'utf8'); return Buffer.concat([varint(b.length), b]); };

// JSON text component -> plain string.
function flatten(c) {
  if (c == null) return '';
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map(flatten).join('');
  return String(c.text || '') + (c.extra ? flatten(c.extra) : '');
}

async function resolve(host, port) {
  if (port || net.isIP(host)) return { host, port: port || 25565 };
  try { const srv = await dns.resolveSrv('_minecraft._tcp.' + host); if (srv && srv[0]) return { host: srv[0].name, port: srv[0].port }; } catch { /* no SRV record */ }
  return { host, port: 25565 };
}

async function ping({ host, port, timeout = 5000 }) {
  const target = await resolve(host, port);
  return new Promise((resolveP, reject) => {
    const started = Date.now();
    const sock = net.connect(target);
    let buf = Buffer.alloc(0), status = null, sentPing = 0, done = false;
    const result = (latency) => {
      const players = status.players || {};
      return {
        online: true, host: target.host, port: target.port,
        version: status.version ? status.version.name : '', protocol: status.version ? status.version.protocol : null,
        players: { online: players.online || 0, max: players.max || 0, sample: (players.sample || []).map((s) => s.name) },
        motd: flatten(status.description).replace(/§[0-9a-fk-or]/gi, ''),
        latency, ms: Date.now() - started,
      };
    };
    // Some proxies never answer the latency ping: a received status is still a valid answer.
    const finish = (err, val) => { if (done) return; done = true; clearTimeout(t); sock.destroy(); (err && status) ? resolveP(result(null)) : err ? reject(err) : resolveP(val); };
    const t = setTimeout(() => finish(new Error('Server did not respond (offline, wrong port, or firewalled).')), timeout);
    sock.on('error', (e) => finish(new Error(e.code === 'ECONNREFUSED' ? 'Connection refused — server is offline or the port is wrong.' : e.message)));
    sock.on('close', () => finish(new Error('Connection closed before the server answered.')));
    sock.once('connect', () => {
      const pb = Buffer.alloc(2); pb.writeUInt16BE(target.port);
      sock.write(frame(0, Buffer.concat([varint(767), mcString(host), pb, varint(1)])));
      sock.write(frame(0, Buffer.alloc(0)));
    });
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      try {
        for (;;) {
          const len = readVarint(buf, 0);
          if (!len || buf.length < len.size + len.value) return;
          const body = buf.subarray(len.size, len.size + len.value);
          buf = buf.subarray(len.size + len.value);
          const id = readVarint(body, 0);
          if (id.value === 0 && !status) {
            const sl = readVarint(body, id.size);
            status = JSON.parse(body.toString('utf8', id.size + sl.size, id.size + sl.size + sl.value));
            sentPing = Date.now();
            const p = Buffer.alloc(8); p.writeBigInt64BE(BigInt(sentPing));
            sock.write(frame(1, p));
          } else if (id.value === 1 && status) {
            return finish(null, result(Date.now() - sentPing));
          }
        }
      } catch (e) {
        finish(status ? null : new Error('Unexpected reply (not a Minecraft Java server?).'), status ? result(null) : undefined);
      }
    });
  });
}

module.exports = { ping, flatten, varint, readVarint, frame, mcString };
