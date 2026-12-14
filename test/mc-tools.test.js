const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const T = require('../lib/mc/tools');
const P = require('../lib/mc/props');
const U = require('../lib/mc/util');
const R = require('../lib/mc/remote-fs');
const { validate } = require('../lib/mc/profile');
const { createAudit } = require('../lib/mc/audit');
const { register } = require('../lib/ipc-mc');

const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), n));

test('tools: connection links parse (and never keep a password)', () => {
  assert.deepEqual(T.parseConnUrl('sftp://mc.ab12@node1.panel.net:2022/'), { protocol: 'sftp', host: 'node1.panel.net', port: 2022, user: 'mc.ab12' });
  assert.deepEqual(T.parseConnUrl('ftpes://bob:hunter2@h.example.com'), { protocol: 'ftps', host: 'h.example.com', port: 21, user: 'bob' });
  assert.equal(T.parseConnUrl('ssh://root@10.0.0.5').protocol, 'sftp');
  for (const bad of ['http://x.com', 'sftp://', 'sftp://h:99999', 'sftp://h/ -oProxyCommand=x', '']) assert.equal(T.parseConnUrl(bad), null, bad);
});
test('tools: MOTD codes -> styled segments; & becomes § for the property', () => {
  const [l1, l2] = T.parseMotd('&6&lHi &r&aThere\\n&#ff8800Two');
  assert.deepEqual(l1.map((s) => [s.text, s.color, s.bold]), [['Hi ', '#ffaa00', true], ['There', '#55ff55', false]]);
  assert.equal(l2[0].color, '#ff8800');
  assert.equal(T.parseMotd('50% & more')[0][0].text, '50% & more');
  assert.equal(T.motdToProperty('&6A &lB & C'), '§6A §lB & C');
  assert.equal(P.parse(P.apply('', { motd: T.motdToProperty('&6Hi') })).get('motd'), '§6Hi');
});
test('tools: presets only use known keys; start scripts are well-formed and reject odd jar names', () => {
  for (const [name, preset] of Object.entries(T.PRESETS)) for (const k of Object.keys(preset)) assert.ok(P.KNOWN[k], `${name}: ${k}`);
  const sh = T.startScript({ platform: 'sh', ramGb: 6, jar: 'paper.jar' });
  assert.match(sh, /^#!\/usr\/bin\/env bash\n/); assert.match(sh, /-Xms6G -Xmx6G/); assert.match(sh, /G1HeapRegionSize=8M/); assert.match(sh, /-jar paper\.jar --nogui\n$/);
  assert.match(T.startScript({ platform: 'sh', ramGb: 16, jar: 'p.jar' }), /G1HeapRegionSize=16M/);
  const bat = T.startScript({ platform: 'bat', ramGb: 2, jar: 'p.jar', aikar: false, restart: true });
  assert.match(bat, /^@echo off\r\n:start\r\njava -Xms2G -Xmx2G -jar p\.jar --nogui\r\n/); assert.match(bat, /goto start/); assert.ok(!/UseG1GC/.test(bat));
  for (const jar of ['a b.jar', '../x.jar', 'x;rm.jar', '']) assert.throws(() => T.startScript({ platform: 'sh', ramGb: 4, jar: jar || ' ' }), /Jar name/);
  assert.match(T.eulaText(), /\neula=true\n$/);
  assert.ok(T.validPlayer('Steve_01') && T.validPlayer('.BedrockGuy') && !T.validPlayer('a b') && !T.validPlayer('x;stop') && !T.validPlayer('a'.repeat(17)));
});
test('profile: read-only, favourites, macros and server folder are validated', () => {
  const base = { name: 'S', host: 'h', user: 'u' };
  const v = validate({ ...base, readOnly: true, favorites: ['plugins/', '/world', '/world'], macros: ['list', '  ', 'say hi', 'bad\ncmd'], root: '/srv/mc/' });
  assert.deepEqual(v.config.favorites, ['/plugins', '/world']); assert.deepEqual(v.config.macros, ['list', 'say hi']); assert.equal(v.config.root, '/srv/mc'); assert.equal(v.config.readOnly, true);
  assert.equal(validate({ ...base, favorites: ['/a\nb'] }).ok, false); assert.equal(validate({ ...base, favorites: 'x' }).ok, false); assert.equal(validate({ ...base, root: '/a\r' }).ok, false);
  assert.equal(validate(base).config.readOnly, false);
});
test('audit: appends JSON lines, newest first, rotates, never throws', () => {
  const f = path.join(tmp('mc-audit-'), 'a.log');
  const a = createAudit(f);
  a.add('Prod', 'delete', '/plugins/x.jar'); a.add('Prod', 'rcon', 'say hi', 'extra');
  const r = a.recent(); assert.equal(r.length, 2); assert.equal(r[0].op, 'rcon'); assert.equal(r[1].target, '/plugins/x.jar');
  fs.writeFileSync(f, 'x'.repeat(1024 * 1024 + 1)); a.add('Prod', 'edit', '/a'); assert.ok(fs.existsSync(f + '.1')); assert.equal(a.recent().length, 1);
  assert.doesNotThrow(() => createAudit(path.join(f, 'under-a-file', 'a.log')).add('s', 'o', 't'));
});

function diskRemote(root) {
  const abs = (p) => path.join(root, U.rpath(p));
  const ent = (e) => ({ name: e.name, type: e.isDirectory() ? 'dir' : 'file', link: e.isSymbolicLink(), size: 0 });
  return {
    home: async () => '/home/u',
    list: async (d) => fs.readdirSync(abs(d), { withFileTypes: true }).map(ent),
    stat: async (p) => { try { const s = fs.lstatSync(abs(p)); return { type: s.isDirectory() ? 'dir' : 'file', link: s.isSymbolicLink(), size: s.size }; } catch { return null; } },
    readFile: async (p) => fs.readFileSync(abs(p)), writeFile: async (p, b) => fs.writeFileSync(abs(p), b),
    readRange: async (p, start, max) => fs.readFileSync(abs(p)).subarray(start, start + max),
    mkdirp: async (d) => fs.mkdirSync(abs(d), { recursive: true }), rename: async (a, b) => fs.renameSync(abs(a), abs(b)),
    unlink: async (p) => fs.unlinkSync(abs(p)), rmdir: async (p) => fs.rmdirSync(abs(p)), close: async () => {},
  };
}
test('findFiles: case-insensitive recursive name search with limits', async () => {
  const root = tmp('mc-find-'); const r = diskRemote(root);
  fs.mkdirSync(path.join(root, 'a/b'), { recursive: true }); fs.writeFileSync(path.join(root, 'a/b/Config.YML'), ''); fs.writeFileSync(path.join(root, 'a/config.txt'), '');
  const f = await R.findFiles(r, '/', 'config');
  assert.deepEqual(f.results.map((x) => x.path).sort(), ['/a/b/Config.YML', '/a/config.txt']);
  assert.equal((await R.findFiles(r, '/', 'config', { maxResults: 1 })).truncated, true);
  await assert.rejects(R.findFiles(r, '/', ''), /something/);
});

// ---- IPC level: read-only mode, audit trail, trash, log tail (fake remote, fake dialogs)
async function ipcHarness() {
  const handlers = {}; const root = tmp('mc-ipc-'); const dir = tmp('mc-ipc-state-');
  const remote = diskRemote(root); fs.mkdirSync(path.join(root, 'home/u'), { recursive: true });
  const ipc = register({ ipcMain: { handle: (c, f) => { handlers[c] = f; } }, dialog: {}, getWindow: () => null, scope: null, storePath: dir + '/s.json', auditPath: dir + '/a.log',
    secrets: { encrypt: (s) => s, decrypt: (s) => s }, userAgent: 't', openers: { sftp: async () => remote, ftp: async () => remote } });
  const call = (ch, ...a) => handlers[ch]({}, ...a);
  return { call, root, ipc, audit: () => fs.readFileSync(dir + '/a.log', 'utf8').trim().split('\n').map((l) => JSON.parse(l)) };
}
test('ipc: read-only profiles refuse changes and unsafe commands; everything else is audited', async () => {
  const h = await ipcHarness();
  const { id } = await h.call('mc:save', { name: 'Prod', host: 'h', user: 'u', readOnly: true }, {});
  const { connId, home } = await h.call('mc:open', id);
  assert.equal(home, '/home/u');
  for (const [ch, args] of [['mc:write', [connId, '/home/u/a.txt', 'x']], ['mc:mkdir', [connId, '/home/u/d']], ['mc:rename', [connId, '/a', '/b']], ['mc:rm', [connId, '/a', true]], ['mc:trash-empty', [connId]]]) {
    const r = await h.call(ch, ...args); assert.equal(r.ok, false, ch); assert.match(r.error, /read-only/);
  }
  assert.equal((await h.call('mc:rcon', id, 'stop')).ok, false);
  assert.match((await h.call('mc:rcon', id, 'time set day')).error, /read-only/);
  assert.match((await h.call('mc:rcon', id, 'difficulty hard')).error, /read-only/);
  assert.equal(fs.existsSync(path.join(h.root, 'home/u/a.txt')), false);
  await h.call('mc:save', { id, name: 'Prod', host: 'h', user: 'u', readOnly: false }, {});
  const c2 = (await h.call('mc:open', id)).connId;
  assert.equal((await h.call('mc:write', c2, '/home/u/a.txt', 'hello')).ok, true);
  const rm = await h.call('mc:rm', c2, '/home/u/a.txt', true);
  assert.match(rm.trashed, /^\/home\/u\/\.nexo-trash\/\d{8}-\d{6}-a\.txt$/); assert.equal(fs.existsSync(path.join(h.root, rm.trashed)), true);
  assert.equal((await h.call('mc:rm', c2, rm.trashed, true)).ok, true, 'deleting inside the trash really deletes (no trash-of-trash)');
  assert.deepEqual(h.audit().map((e) => e.op), ['edit', 'trash', 'delete']);
  assert.equal((await h.call('mc:audit')).entries[0].op, 'delete');
  await h.ipc.shutdown();
});
test('ipc: log tail returns the end first, then only appended text, and detects rotation', async () => {
  const h = await ipcHarness();
  const { id } = await h.call('mc:save', { name: 'S', host: 'h', user: 'u' }, {});
  const { connId } = await h.call('mc:open', id);
  const log = path.join(h.root, 'latest.log');
  fs.writeFileSync(log, 'x'.repeat(20000) + 'START\n');
  const a = await h.call('mc:tail', connId, '/latest.log', null);
  assert.ok(a.text.length <= 16384 && a.text.endsWith('START\n'));
  fs.appendFileSync(log, 'more\n');
  const b = await h.call('mc:tail', connId, '/latest.log', a.offset); assert.equal(b.text, 'more\n');
  assert.equal((await h.call('mc:tail', connId, '/latest.log', b.offset)).text, '');
  fs.writeFileSync(log, 'new\n');
  const c = await h.call('mc:tail', connId, '/latest.log', b.offset); assert.equal(c.reset, true); assert.equal(c.text, 'new\n');
  assert.equal((await h.call('mc:tail', connId, '/missing.log', null)).ok, false);
  await h.ipc.shutdown();
});
