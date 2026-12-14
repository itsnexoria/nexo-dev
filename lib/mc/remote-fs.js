'use strict';
// One interface over SFTP (ssh2) and FTP/FTPS (basic-ftp) so the UI doesn't care which a host offers.
//   list(dir) readFile(p,max) writeFile(p,buf) download(remote,localFile) upload(localFile,remote)
//   mkdirp(dir) unlink(p) rmdir(p) rename(a,b) stat(p) close()
// Remote paths are absolute POSIX paths (see util.rpath). Server-supplied names are never trusted as paths.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Readable, Writable } = require('stream');
const { rpath, rjoin, safeName } = require('./util');
const posix = path.posix;

const MAX_ENTRIES = 50000;
const S_IFMT = 0o170000, S_IFLNK = 0o120000, S_IFDIR = 0o040000;

const fingerprint = (hex) => 'SHA256:' + Buffer.from(hex, 'hex').toString('base64').replace(/=+$/, '');
const sortEntries = (a) => a.sort((x, y) => (x.type === y.type ? x.name.localeCompare(y.name, undefined, { numeric: true }) : x.type === 'dir' ? -1 : 1));
const pcall = (fn) => new Promise((res, rej) => fn((err, v) => (err ? rej(err) : res(v))));

// ---------------------------------------------------------------- SFTP
async function openSftp(cfg, { password, passphrase, privateKey, trustedHostKey, timeout = 15000 }) {
  const { Client } = require('ssh2');
  const conn = new Client();
  let mismatch = null, seen = null;
  await new Promise((resolve, reject) => {
    conn.once('ready', resolve);
    conn.once('error', (e) => {
      if (mismatch) { const err = new Error(`Host key CHANGED (expected ${trustedHostKey}, got ${mismatch}). Someone may be intercepting the connection — or the server was reinstalled. Remove the saved key in the server settings to trust the new one.`); err.code = 'EHOSTKEY'; return reject(err); }
      const m = /All configured authentication methods failed/.test(e.message) ? 'Login failed — check username/password or key.' : e.code === 'ECONNREFUSED' ? 'Connection refused — wrong host or port?' : e.message;
      reject(new Error(m));
    });
    conn.connect({
      host: cfg.host.replace(/^\[(.*)\]$/, '$1'), port: cfg.port, username: cfg.user,
      password: cfg.auth === 'password' ? password : undefined,
      privateKey: cfg.auth === 'key' ? privateKey : undefined, passphrase: cfg.auth === 'key' && passphrase ? passphrase : undefined,
      readyTimeout: timeout, keepaliveInterval: 15000, keepaliveCountMax: 4,
      hostHash: 'sha256',
      hostVerifier: (hex) => {
        const fp = fingerprint(hex);
        if (trustedHostKey && fp !== trustedHostKey) { mismatch = fp; return false; }
        seen = fp; return true;
      },
    });
  });
  const sftp = await pcall((cb) => conn.sftp(cb));
  const P = (m, ...a) => pcall((cb) => sftp[m](...a, cb));
  const isLink = (attrs) => ((attrs.mode || 0) & S_IFMT) === S_IFLNK;
  const isDir = (attrs) => ((attrs.mode || 0) & S_IFMT) === S_IFDIR;

  const api = {
    kind: 'sftp', hostKey: seen,
    async list(dir) {
      const items = await P('readdir', rpath(dir));
      const out = [];
      for (const it of items) {
        if (!safeName(it.filename)) continue;
        let type = isDir(it.attrs) ? 'dir' : 'file', link = isLink(it.attrs);
        if (link) { try { type = isDir(await P('stat', rjoin(dir, it.filename))) ? 'dir' : 'file'; } catch { type = 'file'; } }
        out.push({ name: it.filename, type, link, size: it.attrs.size || 0, mtime: (it.attrs.mtime || 0) * 1000, mode: (it.attrs.mode || 0) & 0o777 });
      }
      return sortEntries(out);
    },
    async stat(p) {
      try { const a = await P('lstat', rpath(p)); return { type: isDir(a) ? 'dir' : 'file', link: isLink(a), size: a.size || 0 }; } catch { return null; }
    },
    async readFile(p, max) {
      const a = await P('stat', rpath(p));
      if (a.size > max) throw Object.assign(new Error(`File is too large to edit here (${(a.size / 1048576).toFixed(1)} MB).`), { code: 'ETOOBIG' });
      return P('readFile', rpath(p));
    },
    readRange: (p, start, max) => new Promise((resolve, reject) => {
      const chunks = []; let n = 0;
      const rs = sftp.createReadStream(rpath(p), { start, end: start + max - 1 });
      rs.on('data', (c) => { chunks.push(c); n += c.length; }); rs.on('error', reject); rs.on('end', () => resolve(Buffer.concat(chunks, n)));
    }),
    writeFile: (p, buf) => P('writeFile', rpath(p), buf),
    download: (remote, local, onBytes) => P('fastGet', rpath(remote), local, { step: onBytes ? (t) => onBytes(t) : undefined }),
    upload: (local, remote, onBytes) => P('fastPut', local, rpath(remote), { step: onBytes ? (t) => onBytes(t) : undefined }),
    async mkdirp(dir) {
      const parts = rpath(dir).split('/').filter(Boolean);
      let cur = '';
      for (const part of parts) {
        cur += '/' + part;
        try { const a = await P('stat', cur); if (!isDir(a)) throw new Error(`${cur} exists and is not a folder.`); } catch (e) { if (/not a folder/.test(e.message)) throw e; await P('mkdir', cur); }
      }
    },
    async home() { try { return rpath(await P('realpath', '.')); } catch { return '/'; } },
    unlink: (p) => P('unlink', rpath(p)),
    rmdir: (p) => P('rmdir', rpath(p)),
    rename: (a, b) => P('rename', rpath(a), rpath(b)),
    async close() { try { conn.end(); } catch { /* already closed */ } },
  };
  conn.on('close', () => { api.closed = true; });
  return api;
}

// ---------------------------------------------------------------- FTP / FTPS
async function openFtp(cfg, { password, timeout = 20000 }) {
  const ftp = require('basic-ftp');
  const c = new ftp.Client(timeout);
  c.ftp.verbose = false;
  try {
    await c.access({
      host: cfg.host.replace(/^\[(.*)\]$/, '$1'), port: cfg.port, user: cfg.user, password: password || '',
      secure: cfg.protocol === 'ftps' ? true : cfg.protocol === 'ftps-implicit' ? 'implicit' : false,
      secureOptions: cfg.protocol === 'ftp' ? undefined : { rejectUnauthorized: !cfg.allowSelfSigned },
    });
  } catch (e) {
    c.close();
    const m = /530/.test(e.message) ? 'Login failed — check username/password.' : /ECONNREFUSED/.test(String(e.code || e.message)) ? 'Connection refused — wrong host or port?' : /self[- ]signed|certificate/i.test(e.message) ? 'The server\'s TLS certificate is not trusted. Enable "Allow self-signed certificate" if you trust this host.' : e.message;
    throw new Error(m);
  }
  // basic-ftp runs one task at a time per connection: serialise everything.
  let q = Promise.resolve();
  const run = (fn) => { const r = q.then(fn, fn); q = r.catch(() => {}); return r; };
  const withProgress = (onBytes, fn) => run(async () => { if (onBytes) c.trackProgress((i) => onBytes(i.bytes)); try { return await fn(); } finally { c.trackProgress(); } });
  const typeOf = (f) => (f.isDirectory ? 'dir' : 'file');

  const api = {
    kind: 'ftp',
    get closed() { return c.closed; },
    list: (dir) => run(async () => sortEntries((await c.list(rpath(dir))).filter((f) => safeName(f.name)).map((f) => ({
      name: f.name, type: typeOf(f), link: !!f.isSymbolicLink, size: f.size || 0, mtime: f.modifiedAt ? f.modifiedAt.getTime() : 0,
    })))),
    stat: (p) => run(async () => {
      const n = rpath(p);
      if (n === '/') return { type: 'dir', link: false, size: 0 };
      try { const f = (await c.list(posix.dirname(n))).find((x) => x.name === posix.basename(n)); return f ? { type: typeOf(f), link: !!f.isSymbolicLink, size: f.size || 0 } : null; } catch { return null; }
    }),
    async readFile(p, max) {
      const st = await api.stat(p);
      if (!st) throw new Error('File not found.');
      if (st.size > max) throw Object.assign(new Error(`File is too large to edit here (${(st.size / 1048576).toFixed(1)} MB).`), { code: 'ETOOBIG' });
      const chunks = [];
      await run(() => c.downloadTo(new Writable({ write(ch, _e, cb) { chunks.push(ch); cb(); } }), rpath(p)));
      return Buffer.concat(chunks);
    },
    async readRange(p, start, max) {
      const chunks = []; let n = 0;
      await run(() => c.downloadTo(new Writable({ write(ch, _e, cb) { if (n < max) { chunks.push(ch); n += ch.length; } cb(); } }), rpath(p), start));
      return Buffer.concat(chunks).subarray(0, max);
    },
    writeFile: (p, buf) => run(() => c.uploadFrom(Readable.from([buf]), rpath(p))),
    download: (remote, local, onBytes) => withProgress(onBytes, () => c.downloadTo(local, rpath(remote))),
    upload: (local, remote, onBytes) => withProgress(onBytes, () => c.uploadFrom(local, rpath(remote))),
    mkdirp: (dir) => run(async () => { await c.ensureDir(rpath(dir)); await c.cd('/'); }),
    home: () => run(async () => { try { return rpath(await c.pwd()); } catch { return '/'; } }),
    unlink: (p) => run(() => c.remove(rpath(p))),
    rmdir: (p) => run(() => c.removeEmptyDir(rpath(p))),
    rename: (a, b) => run(() => c.rename(rpath(a), rpath(b))),
    async close() { c.close(); },
  };
  return api;
}

// ---------------------------------------------------------------- recursive helpers (shared by both protocols)
function counter() { let n = 0; return () => { if (++n > MAX_ENTRIES) throw new Error(`Too many entries (limit ${MAX_ENTRIES}). Do this in smaller parts.`); return n; }; }

async function removeTree(r, p, tick = counter()) {
  const n = rpath(p);
  if (n === '/') throw new Error('Refusing to delete the root folder.');
  const st = await r.stat(n);
  if (!st) throw new Error('Not found.');
  if (st.type !== 'dir' || st.link) { tick(); return r.unlink(n); }
  for (const e of await r.list(n)) {
    tick();
    if (e.type === 'dir' && !e.link) await removeTree(r, rjoin(n, e.name), tick); else await r.unlink(rjoin(n, e.name));
  }
  await r.rmdir(n);
}

// Downloads a file or folder into localDir/<basename>. Symlinks are skipped (no loops, no surprise reads).
async function downloadTree(r, remote, localDir, onFile, tick = counter()) {
  const n = rpath(remote);
  const st = await r.stat(n);
  if (!st) throw new Error('Not found.');
  const name = n === '/' ? 'server-root' : posix.basename(n);
  if (!safeName(name)) throw new Error('Unsafe name.');
  const dest = path.join(localDir, name);
  if (path.resolve(dest).indexOf(path.resolve(localDir) + path.sep) !== 0) throw new Error('Unsafe destination.');
  if (st.type === 'file') { tick(); await fs.promises.mkdir(localDir, { recursive: true }); await r.download(n, dest); onFile && onFile(name); return dest; }
  await fs.promises.mkdir(dest, { recursive: true });
  for (const e of await r.list(n)) {
    if (e.link) continue;
    if (e.type === 'dir') await downloadTree(r, rjoin(n, e.name), dest, onFile, tick);
    else { tick(); await r.download(rjoin(n, e.name), path.join(dest, e.name)); onFile && onFile(e.name); }
  }
  return dest;
}

async function uploadTree(r, localPath, remoteDir, onFile, tick = counter()) {
  const st = await fs.promises.lstat(localPath);
  if (st.isSymbolicLink()) return;
  const name = path.basename(localPath);
  if (!safeName(name)) throw new Error('Unsafe name: ' + name);
  const target = rjoin(remoteDir, name);
  if (st.isDirectory()) {
    await r.mkdirp(target);
    for (const child of await fs.promises.readdir(localPath)) await uploadTree(r, path.join(localPath, child), target, onFile, tick);
  } else if (st.isFile()) {
    tick(); await r.mkdirp(remoteDir); await r.upload(localPath, target); onFile && onFile(name);
  }
}

// Name search below `dir` (case-insensitive substring). Symlinks are not followed; bounded in time and size.
async function findFiles(r, dir, query, { maxResults = 500, maxDirs = 3000 } = {}) {
  const q = String(query).toLowerCase();
  if (!q) throw new Error('Type something to search for.');
  const out = []; const queue = [rpath(dir)]; let dirs = 0, truncated = false;
  while (queue.length) {
    const d = queue.shift();
    if (++dirs > maxDirs) { truncated = true; break; }
    let items; try { items = await r.list(d); } catch { continue; }
    for (const e of items) {
      if (e.name.toLowerCase().includes(q)) { out.push({ path: rjoin(d, e.name), type: e.type, size: e.size }); if (out.length >= maxResults) return { results: out, truncated: true }; }
      if (e.type === 'dir' && !e.link) queue.push(rjoin(d, e.name));
    }
  }
  return { results: out, truncated };
}

const sha = (algo, buf) => crypto.createHash(algo).update(buf).digest('hex');

module.exports = { openSftp, openFtp, findFiles, removeTree, downloadTree, uploadTree, fingerprint, sha, MAX_ENTRIES };
