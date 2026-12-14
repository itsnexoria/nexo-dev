'use strict';
// IPC for the Minecraft server tools. Channels are prefixed `mc:`.
// The renderer never supplies a URL or a command line: remote work goes through saved profiles + connection ids,
// downloads come from fixed APIs (lib/mc/market.js), and local paths are either picked in a main-process dialog or scope-checked.
const fs = require('fs');
const path = require('path');
const { createManager } = require('./mc/manager');
const { createAudit } = require('./mc/audit');
const { validate } = require('./mc/profile');
const remoteFs = require('./mc/remote-fs');
const market = require('./mc/market');
const { rpath, rjoin, safeName, stripFormat } = require('./mc/util');
const { writeFileAtomic } = require('./atomic');

const MAX_EDIT_BYTES = 1024 * 1024;

function register({ ipcMain, dialog, getWindow, scope, storePath, auditPath, secrets, userAgent, openers }) {
  const store = {
    read() { try { return JSON.parse(fs.readFileSync(storePath, 'utf-8')); } catch { return {}; } },
    write(obj) { fs.mkdirSync(path.dirname(storePath), { recursive: true }); writeFileAtomic(storePath, JSON.stringify(obj, null, 2), 0o600); },
  };
  const mgr = createManager({ store, secrets, openers });
  const audit = createAudit(auditPath || path.join(path.dirname(storePath), 'minecraft-audit.log'));
  // Anything that changes the server goes through writer(): refuses read-only profiles and leaves an audit entry.
  const writer = (connId, op, target, extra) => {
    const i = mgr.info(connId);
    if (i.readOnly) throw new Error(`"${i.name}" is in read-only mode. Turn it off in Edit server to make changes.`);
    audit.add(i.name, op, target, extra);
    return mgr.get(connId);
  };
  const SAFE_RCON = new Set(['list', 'tps', 'mspt', 'seed', 'plugins', 'pl', 'version', 'ver', 'help', 'banlist', 'difficulty', 'time', 'spark']);
  const rconAllowed = (cmd) => { const w = cmd.trim().split(/\s+/); return SAFE_RCON.has(w[0].toLowerCase()) && !(w[0].toLowerCase() === 'time' && w[1] !== 'query') && !(w[0].toLowerCase() === 'difficulty' && w[1]); };
  const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');
  const net = { ua: userAgent || 'NexoDev (https://dev.nexorealm.org)' };
  const wrap = (fn) => async (evt, ...args) => {
    try { return { ok: true, ...(await fn(...args)) }; } catch (err) { return { ok: false, error: String((err && err.message) || err), code: err && err.code }; }
  };
  const str = (v, what = 'value') => { if (typeof v !== 'string' || !v) throw new Error('Invalid ' + what + '.'); return v; };
  const progress = (op) => { let files = 0; return (name) => { const w = getWindow(); files++; if (w && !w.isDestroyed()) w.webContents.send('mc:progress', { op, files, name }); }; };

  ipcMain.handle('mc:list', wrap(async () => ({ servers: mgr.list() })));
  ipcMain.handle('mc:save', wrap(async (profile, opts) => {
    const o = opts && typeof opts === 'object' ? opts : {};
    const r = mgr.save(profile, { password: o.password, rconPassword: o.rconPassword, forgetHostKey: o.forgetHostKey === true });
    if (!r.ok) throw new Error(r.error);
    return { id: r.id };
  }));
  ipcMain.handle('mc:delete', wrap(async (id) => mgr.remove(str(id))));
  ipcMain.handle('mc:pick-key', wrap(async () => {
    const res = await dialog.showOpenDialog(getWindow(), { title: 'Choose your SSH private key', properties: ['openFile', 'showHiddenFiles'] });
    return res.canceled ? { canceled: true } : { file: res.filePaths[0] };
  }));

  // ---- file connection
  ipcMain.handle('mc:open', wrap(async (id) => mgr.connect(str(id))));
  ipcMain.handle('mc:close', wrap(async (connId) => { await mgr.closeConn(connId); return {}; }));
  ipcMain.handle('mc:ls', wrap(async (connId, dir) => ({ dir: rpath(dir), entries: await mgr.get(connId).list(dir) })));
  ipcMain.handle('mc:read', wrap(async (connId, file) => {
    const buf = await mgr.get(connId).readFile(file, MAX_EDIT_BYTES);
    if (buf.subarray(0, 8000).includes(0)) throw new Error('This looks like a binary file — download it instead.');
    return { text: buf.toString('utf8'), size: buf.length };
  }));
  ipcMain.handle('mc:write', wrap(async (connId, file, text) => {
    if (typeof text !== 'string' || Buffer.byteLength(text) > MAX_EDIT_BYTES) throw new Error('Content too large.');
    await writer(connId, 'edit', file).writeFile(file, Buffer.from(text, 'utf8'));
    return {};
  }));
  ipcMain.handle('mc:mkdir', wrap(async (connId, dir) => { await writer(connId, 'mkdir', dir).mkdirp(dir); return {}; }));
  ipcMain.handle('mc:rename', wrap(async (connId, from, to) => { await writer(connId, 'rename', from, '→ ' + to).rename(from, to); return {}; }));
  // trash=true moves to /.nexo-trash/<time>-<name> (undoable); otherwise deletes for good.
  const trashOf = (connId) => rjoin(mgr.info(connId).home, '.nexo-trash');
  ipcMain.handle('mc:rm', wrap(async (connId, p, trash) => {
    const n = rpath(p); const TRASH = trashOf(connId);
    if (trash === true && n !== TRASH && !n.startsWith(TRASH + '/')) {
      const r = writer(connId, 'trash', n);
      await r.mkdirp(TRASH);
      const dest = rjoin(TRASH, `${stamp()}-${n.split('/').pop()}`);
      await r.rename(n, dest);
      return { trashed: dest };
    }
    await remoteFs.removeTree(writer(connId, 'delete', n), n);
    return {};
  }));
  ipcMain.handle('mc:trash-empty', wrap(async (connId) => {
    const TRASH = trashOf(connId);
    const r = writer(connId, 'empty-trash', TRASH);
    if (await r.stat(TRASH)) await remoteFs.removeTree(r, TRASH);
    return {};
  }));
  ipcMain.handle('mc:find', wrap(async (connId, dir, query) => ({ ...(await remoteFs.findFiles(mgr.get(connId), dir, query)) })));
  // Incremental log tail: first call (offset null) returns the last ~16 KB; later calls return only what was appended.
  ipcMain.handle('mc:tail', wrap(async (connId, file, offset) => {
    const r = mgr.get(connId);
    const st = await r.stat(file);
    if (!st) throw new Error('File not found.');
    const MAX = 262144;
    let from = Number.isInteger(offset) && offset >= 0 && offset <= st.size ? offset : Math.max(0, st.size - 16384);
    if (st.size - from > MAX) from = st.size - MAX;
    const buf = from >= st.size ? Buffer.alloc(0) : await r.readRange(file, from, st.size - from);
    return { text: buf.toString('utf8'), offset: from + buf.length, reset: offset != null && offset > st.size };
  }));

  ipcMain.handle('mc:download', wrap(async (connId, remote, localDir) => {
    let dest = localDir;
    if (!dest) {
      const res = await dialog.showOpenDialog(getWindow(), { title: 'Download to…', properties: ['openDirectory', 'createDirectory'] });
      if (res.canceled) return { canceled: true };
      dest = res.filePaths[0]; // chosen by the user in a native dialog: no renderer scope needed
    }
    const tick = progress('download');
    const out = await remoteFs.downloadTree(mgr.get(connId), remote, dest, tick);
    return { dest: out };
  }));
  ipcMain.handle('mc:upload-pick', wrap(async (connId, remoteDir, kind) => {
    const folder = kind === 'folder';
    const res = await dialog.showOpenDialog(getWindow(), { title: folder ? 'Upload a folder' : 'Upload files', properties: folder ? ['openDirectory'] : ['openFile', 'multiSelections'] });
    if (res.canceled) return { canceled: true };
    const remote = writer(connId, 'upload', remoteDir, res.filePaths.map((p) => path.basename(p)).join(', ')); const tick = progress('upload');
    for (const p of res.filePaths) await remoteFs.uploadTree(remote, p, remoteDir, tick);
    return { count: res.filePaths.length };
  }));
  ipcMain.handle('mc:upload-local', wrap(async (connId, remoteDir, localPath) => {
    await remoteFs.uploadTree(writer(connId, 'upload', remoteDir, localPath), str(localPath, 'path'), remoteDir, progress('upload'));
    return {};
  }));

  // ---- console + status
  ipcMain.handle('mc:rcon', wrap(async (id, command) => {
    const cmd = str(command, 'command').replace(/[\r\n]+/g, ' ');
    const i = mgr.profileInfo(str(id));
    if (i.readOnly && !rconAllowed(cmd)) throw new Error(`"${i.name}" is in read-only mode: only harmless commands (list, tps, version…) are allowed.`);
    audit.add(i.name, 'rcon', cmd);
    return { output: stripFormat(await mgr.rconSend(id, cmd)) };
  }));
  ipcMain.handle('mc:rcon-close', wrap(async (id) => { mgr.closeRcon(str(id)); return {}; }));
  ipcMain.handle('mc:status', wrap(async (id) => ({ status: await mgr.status(str(id)) })));

  // ---- server jars / plugins / mods
  ipcMain.handle('mc:loaders', wrap(async () => ({ loaders: Object.keys(market.LOADERS), projects: market.PAPER_PROJECTS })));
  ipcMain.handle('mc:paper-versions', wrap(async (project) => ({ versions: await market.paperVersions(project, net) })));
  ipcMain.handle('mc:paper-build', wrap(async (project, version) => ({ build: await market.paperBuild(project, version, net) })));
  ipcMain.handle('mc:mr-search', wrap(async (q) => ({ ...(await market.mrSearch(q && typeof q === 'object' ? q : {}, net)) })));
  ipcMain.handle('mc:mr-versions', wrap(async (projectId, q) => ({ versions: await market.mrVersions(projectId, q && typeof q === 'object' ? q : {}, net) })));

  // target: { connId, dir } installs onto the server over the open connection; omit it to save the file locally (native dialog).
  async function deliver(file, target) {
    if (!safeName(file.name)) throw new Error('Unsafe file name from the download server.');
    if (target && target.connId) {
      const remote = writer(target.connId, 'install', target.dir || '/', file.name);
      const dir = rpath(target.dir || '/');
      await remote.mkdirp(dir);
      if (target.rename != null && !safeName(target.rename)) throw new Error('Invalid file name.');
      const dest = rjoin(dir, target.rename != null ? target.rename : file.name);
      await remote.writeFile(dest, file.buf);
      return { installed: dest, size: file.buf.length };
    }
    const res = await dialog.showSaveDialog(getWindow(), { defaultPath: file.name });
    if (res.canceled || !res.filePath) return { canceled: true };
    fs.writeFileSync(res.filePath, file.buf);
    return { saved: res.filePath, size: file.buf.length };
  }
  ipcMain.handle('mc:paper-install', wrap(async (project, version, target) => deliver(await market.paperDownload(project, version, net), target)));
  ipcMain.handle('mc:mr-install', wrap(async (versionId, target) => deliver(await market.mrDownload(versionId, net), target)));


  // ---- world backup: flush + pause saving over RCON (when configured), download the folder, resume saving.
  ipcMain.handle('mc:backup', wrap(async (id, connId, worldDir) => {
    const i = mgr.profileInfo(str(id));
    const remote = mgr.get(connId);
    const world = rpath(worldDir);
    if (world === '/') throw new Error('Pick the world folder, not the server root.');
    const res = await dialog.showOpenDialog(getWindow(), { title: 'Save backup into…', properties: ['openDirectory', 'createDirectory'] });
    if (res.canceled) return { canceled: true };
    const hasRcon = !!(mgr.list().find((s) => s.id === id) || {}).hasRcon;
    const dest = path.join(res.filePaths[0], `${world.split('/').pop()}-backup-${stamp()}`);
    audit.add(i.name, 'backup', world, dest);
    let paused = false;
    try {
      if (hasRcon) { await mgr.rconSend(id, 'save-off'); paused = true; await mgr.rconSend(id, 'save-all flush'); }
      await remoteFs.downloadTree(remote, world, dest, progress('download'));
    } finally {
      if (paused) { try { await mgr.rconSend(id, 'save-on'); } catch { /* reported below */ } }
    }
    return { dest, rcon: hasRcon };
  }));

  // ---- profiles: export (never secrets / host keys), import, per-server favourites + macros
  ipcMain.handle('mc:export', wrap(async () => {
    const res = await dialog.showSaveDialog(getWindow(), { defaultPath: 'nexo-minecraft-servers.json', filters: [{ name: 'JSON', extensions: ['json'] }] });
    if (res.canceled || !res.filePath) return { canceled: true };
    const servers = mgr.list().map(({ id, hasPassword, hasRcon, hostKey, ...rest }) => rest);
    fs.writeFileSync(res.filePath, JSON.stringify({ format: 'nexo-minecraft-servers', version: 1, servers }, null, 2));
    return { file: res.filePath, count: servers.length };
  }));
  ipcMain.handle('mc:import', wrap(async () => {
    const res = await dialog.showOpenDialog(getWindow(), { title: 'Import servers', properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }] });
    if (res.canceled) return { canceled: true };
    if (fs.statSync(res.filePaths[0]).size > 1048576) throw new Error('File is too large.');
    let doc; try { doc = JSON.parse(fs.readFileSync(res.filePaths[0], 'utf8')); } catch { throw new Error('Not a valid JSON file.'); }
    if (!doc || doc.format !== 'nexo-minecraft-servers' || !Array.isArray(doc.servers)) throw new Error('This is not a Nexo Minecraft server export.');
    let imported = 0, skipped = 0;
    for (const p of doc.servers.slice(0, 200)) {
      const v = validate({ ...p, id: undefined });
      if (v.ok && mgr.save({ ...p, id: undefined }).ok) imported++; else skipped++;
    }
    return { imported, skipped };
  }));
  ipcMain.handle('mc:meta', wrap(async (id, meta) => {
    const cur = mgr.list().find((s) => s.id === str(id));
    if (!cur) throw new Error('Unknown server.');
    const m = meta && typeof meta === 'object' ? meta : {};
    const { hasPassword, hasRcon, hostKey, ...profile } = cur;
    const r = mgr.save({ ...profile, ...(m.favorites ? { favorites: m.favorites } : {}), ...(m.macros ? { macros: m.macros } : {}), ...(typeof m.root === 'string' ? { root: m.root } : {}) });
    if (!r.ok) throw new Error(r.error);
    return {};
  }));
  ipcMain.handle('mc:audit', wrap(async () => ({ entries: audit.recent(200) })));

  return { shutdown: () => mgr.closeAll(), manager: mgr };
}

module.exports = { register };
