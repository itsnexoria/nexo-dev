'use strict';
// Saved server profiles (secrets encrypted through the injected adapter), live file connections and RCON sessions.
const fs = require('fs');
const crypto = require('crypto');
const { validate } = require('./profile');
const remoteFs = require('./remote-fs');
const { Rcon } = require('./rcon');
const { ping } = require('./ping');

function createManager({ store, secrets, openers = {}, rconFactory = () => new Rcon(), pingFn = ping }) {
  const open = { sftp: openers.sftp || remoteFs.openSftp, ftp: openers.ftp || remoteFs.openFtp };
  const live = new Map(); // connId -> { id, remote }
  const rcons = new Map(); // profile id -> Rcon
  const data = () => { const d = store.read() || {}; return { servers: Array.isArray(d.servers) ? d.servers : [] }; };
  const find = (id) => { const r = data().servers.find((s) => s.id === id); if (!r) throw new Error('Unknown server.'); return r; };

  function list() { return data().servers.map(({ pw, rpw, ...rest }) => ({ ...rest, hasPassword: !!pw, hasRcon: !!rpw })); }

  // password / rconPassword: undefined = keep, '' = clear, string = replace.
  function save(profile, { password, rconPassword, forgetHostKey } = {}) {
    const v = validate(profile);
    if (!v.ok) return v;
    const d = data();
    const cfg = v.config;
    cfg.id = cfg.id || crypto.randomBytes(8).toString('hex');
    const prev = d.servers.find((s) => s.id === cfg.id);
    let pw = prev && prev.pw, rpw = prev && prev.rpw;
    if (typeof password === 'string') pw = password === '' ? undefined : secrets.encrypt(password);
    if (typeof rconPassword === 'string') rpw = rconPassword === '' ? undefined : secrets.encrypt(rconPassword);
    // The host key is only ever set by a successful connection (trust on first use) — never taken from the renderer.
    const keepKey = prev && prev.host === cfg.host && prev.port === cfg.port && prev.protocol === cfg.protocol && !forgetHostKey;
    if (cfg.favorites === undefined) cfg.favorites = prev && prev.favorites;
    if (cfg.macros === undefined) cfg.macros = prev && prev.macros;
    if (cfg.root === undefined && !(profile && profile.root === '')) cfg.root = prev && prev.root;
    const next = { ...cfg, pw, rpw, hostKey: keepKey ? prev.hostKey : undefined };
    d.servers = prev ? d.servers.map((s) => (s.id === cfg.id ? next : s)) : [...d.servers, next];
    store.write(d);
    return { ok: true, id: cfg.id };
  }
  function remove(id) { const d = data(); d.servers = d.servers.filter((s) => s.id !== id); store.write(d); closeRcon(id); for (const [c, v] of live) if (v.id === id) closeConn(c); return { ok: true }; }

  async function connect(id) {
    const rec = find(id);
    const secret = rec.pw ? secrets.decrypt(rec.pw) : '';
    let remote;
    if (rec.protocol === 'sftp') {
      let privateKey;
      if (rec.auth === 'key') {
        try { const st = fs.statSync(rec.keyFile); if (st.size > 65536) throw new Error('too big'); privateKey = fs.readFileSync(rec.keyFile); } catch { throw new Error('Cannot read the private key file. Pick it again in the server settings.'); }
      }
      remote = await open.sftp(rec, { password: secret, passphrase: secret, privateKey, trustedHostKey: rec.hostKey });
    } else {
      remote = await open.ftp(rec, { password: secret });
    }
    let newHostKey;
    if (rec.protocol === 'sftp' && !rec.hostKey && remote.hostKey) {
      const d = data(); const s = d.servers.find((x) => x.id === id);
      if (s) { s.hostKey = remote.hostKey; store.write(d); newHostKey = remote.hostKey; }
    }
    const connId = crypto.randomBytes(8).toString('hex');
    const home = remote.home ? await remote.home() : '/';
    live.set(connId, { id, remote, home });
    return { connId, newHostKey, protocol: rec.protocol, home };
  }
  function get(connId) {
    const c = live.get(connId);
    if (!c) throw new Error('Not connected.');
    if (c.remote.closed) { live.delete(connId); throw new Error('Connection lost — connect again.'); }
    return c.remote;
  }
  // Server a live connection belongs to (for read-only mode and the audit log).
  function info(connId) { const c = live.get(connId); if (!c) throw new Error('Not connected.'); const rec = find(c.id); return { id: c.id, name: rec.name, readOnly: !!rec.readOnly, home: c.home || '/' }; }
  function profileInfo(id) { const rec = find(id); return { id, name: rec.name, readOnly: !!rec.readOnly }; }
  async function closeConn(connId) { const c = live.get(connId); if (c) { live.delete(connId); await c.remote.close(); } }

  async function rconSend(id, command) {
    const rec = find(id);
    let r = rcons.get(id);
    if (!r || r.closed) {
      if (!rec.rpw) throw new Error('Set the RCON password for this server first (and enable-rcon=true in server.properties).');
      r = rconFactory();
      await r.connect({ host: rec.mcHost || rec.host, port: rec.rconPort || 25575, password: secrets.decrypt(rec.rpw) });
      rcons.set(id, r);
    }
    try { return await r.send(command); } catch (e) { if (r.closed) rcons.delete(id); throw e; }
  }
  function closeRcon(id) { const r = rcons.get(id); if (r) { rcons.delete(id); r.close(); } }
  function status(id) { const rec = find(id); return pingFn({ host: rec.mcHost || rec.host, port: rec.mcPort }); }

  async function closeAll() { for (const c of [...live.keys()]) await closeConn(c); for (const id of [...rcons.keys()]) closeRcon(id); }
  return { list, save, remove, connect, get, info, profileInfo, closeConn, rconSend, closeRcon, status, closeAll };
}

module.exports = { createManager };
