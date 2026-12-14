const test = require('node:test');
const assert = require('node:assert');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const P = require('../lib/mc/props');
const U = require('../lib/mc/util');
const { validate } = require('../lib/mc/profile');
const { Rcon, packet } = require('../lib/mc/rcon');
const { ping, varint, readVarint, frame, mcString } = require('../lib/mc/ping');
const M = require('../lib/mc/market');
const R = require('../lib/mc/remote-fs');
const { createManager } = require('../lib/mc/manager');

// ---------------------------------------------------------------- server.properties
test('props: round-trips untouched lines byte-for-byte and edits only what changed', () => {
  const t = '#Minecraft server properties\n#Mon Jan 01\nmotd=A \\u00A7aGreen\\: x\nonline-mode=true\nresource-pack=https\\://a.b/c.zip\nmax-players=20\n';
  assert.deepEqual(P.entries(t)[0], { key: 'motd', value: 'A §aGreen: x' });
  assert.equal(P.parse(t).get('resource-pack'), 'https://a.b/c.zip');
  assert.equal(P.apply(t, {}), t);
  assert.equal(P.apply(t, { 'max-players': '20' }), t);
  const o = P.apply(t, { 'max-players': '50', motd: 'Héllo: world', 'new.key': '1', 'resource-pack': null });
  assert.equal(o, '#Minecraft server properties\n#Mon Jan 01\nmotd=H\\u00E9llo\\: world\nonline-mode=true\nmax-players=50\nnew.key=1\n');
  assert.equal(P.parse(o).get('motd'), 'Héllo: world');
});
test('props: CRLF files stay CRLF; written output is ASCII; continuation lines and bare keys parse', () => {
  const o = P.apply('a=1\r\nb=2\r\n', { a: '9' });
  assert.equal(o, 'a=9\r\nb=2\r\n');
  assert.ok(/^[\x00-\x7f]*$/.test(P.apply('', { motd: '日本語 §6' })));
  assert.equal(P.parse('k=one\\\n  two\nflag\nx : y\n').get('k'), 'onetwo');
  assert.equal(P.parse('flag\nx : y\n').get('flag'), '');
  assert.equal(P.parse('x : y\n').get('x'), 'y');
});

// ---------------------------------------------------------------- util / profile
test('util: remote paths are normalised and injection characters are rejected', () => {
  assert.equal(U.rpath('plugins/../world//'), '/world');
  assert.equal(U.rpath('/'), '/');
  assert.equal(U.rjoin('/a', 'b.txt'), '/a/b.txt');
  for (const bad of ['', '/a\nDELE x', '/a\r', '/a\0b', 5, null]) assert.throws(() => U.rpath(bad), /Invalid remote path/);
  assert.ok(U.safeName('a.jar') && !U.safeName('..') && !U.safeName('a/b') && !U.safeName('a\\b') && !U.safeName(''));
  assert.ok(U.validHost('play.example.com') && U.validHost('127.0.0.1') && U.validHost('[::1]'));
  for (const bad of ['-oProxyCommand=x', 'a b', 'a;b', 'a@b', '', 'host\nx']) assert.ok(!U.validHost(bad), bad);
  assert.equal(U.stripFormat('§aHello §lWorld§r'), 'Hello World');
});
test('profile: defaults, validation and key rules', () => {
  const ok = validate({ name: 'S', host: 'h.example.com', user: 'u' });
  assert.ok(ok.ok); assert.equal(ok.config.protocol, 'sftp'); assert.equal(ok.config.port, 22); assert.equal(ok.config.rconPort, 25575);
  assert.equal(validate({ name: 'S', host: 'h', user: 'u', protocol: 'ftps-implicit' }).config.port, 990);
  assert.equal(validate({ name: 'S', host: 'h', user: 'u', protocol: 'ftp', allowSelfSigned: true }).config.allowSelfSigned, true);
  assert.equal(validate({ name: 'S', host: 'h', user: 'u', protocol: 'sftp', allowSelfSigned: true }).config.allowSelfSigned, false);
  assert.match(validate({ name: 'S', host: 'h', user: 'u', auth: 'key' }).error, /key/);
  for (const bad of [{ name: '', host: 'h', user: 'u' }, { name: 'S', host: '-x', user: 'u' }, { name: 'S', host: 'h', user: '' }, { name: 'S', host: 'h', user: 'u', port: 70000 },
    { name: 'S', host: 'h', user: 'u', protocol: 'telnet' }, { name: 'S', host: 'h', user: 'u\nUSER x' }, null]) assert.equal(validate(bad).ok, false);
});

// ---------------------------------------------------------------- RCON
function rconServer(handler) {
  const srv = net.createServer((s) => {
    let buf = Buffer.alloc(0);
    s.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 4 && buf.length >= 4 + buf.readInt32LE(0)) {
        const len = buf.readInt32LE(0);
        const p = { id: buf.readInt32LE(4), type: buf.readInt32LE(8), body: buf.toString('utf8', 12, 4 + len - 2) };
        buf = buf.subarray(4 + len);
        handler(s, p);
      }
    });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv)));
}
test('rcon: auth failure, command round-trip and multi-packet replies', async () => {
  const big = 'x'.repeat(4096) + 'TAIL';
  const srv = await rconServer((s, p) => {
    if (p.type === 3) s.write(packet(p.body === 'pw' ? p.id : -1, 2, ''));
    else if (p.type === 2) {
      const text = p.body === 'big' ? big : 'ran:' + p.body;
      for (let i = 0; i < text.length; i += 4096) s.write(packet(p.id, 0, text.slice(i, i + 4096)));
    } else s.write(packet(p.id, 0, 'Unknown request ' + p.type.toString(16)));
  });
  const port = srv.address().port;
  await assert.rejects(new Rcon().connect({ host: '127.0.0.1', port, password: 'bad' }), /authentication failed/);
  const r = new Rcon();
  await r.connect({ host: '127.0.0.1', port, password: 'pw' });
  assert.equal(await r.send('list'), 'ran:list');
  assert.equal(await r.send('big'), big);
  assert.deepEqual(await Promise.all([r.send('a'), r.send('b')]), ['ran:a', 'ran:b']); // serialised, not interleaved
  await assert.rejects(r.send('x'.repeat(1500)), /too long/);
  r.close(); srv.close();
});
test('rcon: servers that ignore the end marker still finish via the idle window; refused port is explained', async () => {
  const srv = await rconServer((s, p) => { if (p.type === 3) s.write(packet(p.id, 2, '')); else if (p.type === 2) s.write(packet(p.id, 0, 'pong')); });
  const port = srv.address().port;
  const r = new Rcon();
  await r.connect({ host: '127.0.0.1', port, password: '' });
  assert.equal(await r.send('ping', { idle: 80 }), 'pong');
  r.close(); await new Promise((res) => srv.close(res));
  await assert.rejects(new Rcon().connect({ host: '127.0.0.1', port, password: '', timeout: 1000 }), /refused|closed/);
});

// ---------------------------------------------------------------- status ping
test('ping: parses status JSON (text components) and measures latency', async () => {
  const srv = net.createServer((s) => {
    let buf = Buffer.alloc(0), step = 0;
    s.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        const l = readVarint(buf, 0);
        if (!l || buf.length < l.size + l.value) return;
        const body = buf.subarray(l.size, l.size + l.value); buf = buf.subarray(l.size + l.value);
        const id = readVarint(body, 0).value;
        if (id === 0 && step === 0) step = 1; // handshake
        else if (id === 0) {
          const json = JSON.stringify({ version: { name: 'Paper 1.21.4', protocol: 769 }, players: { online: 2, max: 20, sample: [{ name: 'Steve', id: 'x' }] }, description: { text: '§aWelcome ', extra: [{ text: 'home' }] } });
          s.write(frame(0, mcString(json)));
        } else if (id === 1) s.write(frame(1, body.subarray(1)));
      }
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  const st = await ping({ host: '127.0.0.1', port, timeout: 3000 });
  assert.equal(st.online, true); assert.equal(st.version, 'Paper 1.21.4'); assert.equal(st.motd, 'Welcome home');
  assert.deepEqual(st.players, { online: 2, max: 20, sample: ['Steve'] }); assert.ok(st.latency >= 0);
  await new Promise((res) => srv.close(res));
  await assert.rejects(ping({ host: '127.0.0.1', port, timeout: 1000 }), /refused|offline/i);
  assert.deepEqual([...varint(300)], [0xac, 0x02]);
});

// ---------------------------------------------------------------- downloads
function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push(url);
    const hit = routes[url];
    if (!hit) return new Response('nope', { status: 404 });
    return typeof hit === 'function' ? hit(opts) : new Response(hit.body, { status: hit.status || 200, headers: hit.headers });
  };
  fn.calls = calls;
  return fn;
}
const sha = (a, b) => require('crypto').createHash(a).update(b).digest('hex');

test('market: only allow-listed https hosts, including across redirects', async () => {
  for (const u of ['http://api.modrinth.com/x', 'https://evil.example/x', 'https://api.modrinth.com.evil.example/x', 'https://u:p@api.modrinth.com/x', 'file:///etc/passwd']) assert.throws(() => M.checkUrl(u), /Blocked|Invalid URL/, u);
  const f = fakeFetch({ 'https://api.modrinth.com/v2/a': { status: 302, headers: { location: 'https://evil.example/steal' } }, 'https://api.modrinth.com/v2/b': { status: 302, headers: { location: 'https://cdn.modrinth.com/ok' } }, 'https://cdn.modrinth.com/ok': { body: 'fine' } });
  await assert.rejects(M.getBuffer('https://api.modrinth.com/v2/a', { fetchImpl: f, ua: 't' }), /not allowed/);
  assert.equal((await M.getBuffer('https://api.modrinth.com/v2/b', { fetchImpl: f, ua: 't' })).toString(), 'fine');
  await assert.rejects(M.getBuffer('https://api.modrinth.com/v2/c', { fetchImpl: fakeFetch({ 'https://api.modrinth.com/v2/c': { body: 'x'.repeat(100) } }), ua: 't', maxBytes: 10 }), /larger/);
});
test('market: Paper picks the newest STABLE build and verifies the checksum', async () => {
  const jar = Buffer.from('PAPERJAR');
  const url = 'https://fill-data.papermc.io/v1/objects/abc/paper-1.21.4-9.jar';
  const builds = [{ id: 10, channel: 'ALPHA', downloads: { 'server:default': { name: 'paper-1.21.4-10.jar', url: 'https://fill-data.papermc.io/x', checksums: { sha256: 'x' }, size: 1 } } },
    { id: 9, channel: 'STABLE', downloads: { 'server:default': { name: 'paper-1.21.4-9.jar', url, checksums: { sha256: sha('sha256', jar) }, size: jar.length } } }];
  const f = fakeFetch({ 'https://fill.papermc.io/v3/projects/paper': { body: JSON.stringify({ versions: { '1.21': ['1.21.4', '1.21.3'], '1.20': ['1.20.6'] } }) },
    'https://fill.papermc.io/v3/projects/paper/versions/1.21.4/builds': { body: JSON.stringify(builds) }, [url]: { body: jar } });
  const o = { fetchImpl: f, ua: 't' };
  assert.deepEqual(await M.paperVersions('paper', o), ['1.21.4', '1.21.3', '1.20.6']);
  const b = await M.paperBuild('paper', '1.21.4', o);
  assert.equal(b.build, 9); assert.equal(b.channel, 'STABLE');
  const d = await M.paperDownload('paper', '1.21.4', o);
  assert.equal(d.name, 'paper-1.21.4-9.jar'); assert.equal(d.buf.toString(), 'PAPERJAR');
  assert.ok(f.calls.every((c) => c.startsWith('https://fill')));
  const bad = fakeFetch({ 'https://fill.papermc.io/v3/projects/paper/versions/1.21.4/builds': { body: JSON.stringify(builds) }, [url]: { body: 'TAMPERED' } });
  await assert.rejects(M.paperDownload('paper', '1.21.4', { fetchImpl: bad, ua: 't' }), /Checksum mismatch/);
  await assert.rejects(M.paperVersions('evil', o), /Unknown project/);
  await assert.rejects(M.paperBuild('paper', '../x', o), /Invalid/);
});
test('market: Modrinth search facets, version filter and verified download', async () => {
  const jar = Buffer.from('PLUGIN');
  const file = { filename: 'LuckPerms.jar', primary: true, url: 'https://cdn.modrinth.com/data/a/versions/b/LuckPerms.jar', hashes: { sha512: sha('sha512', jar) } };
  const f = fakeFetch({
    [`https://api.modrinth.com/v2/search?${new URLSearchParams({ query: 'luck', facets: JSON.stringify([['categories:paper', 'categories:spigot', 'categories:bukkit'], ['versions:1.21.4']]), index: 'relevance', limit: '20', offset: '0' })}`]: { body: JSON.stringify({ total_hits: 1, hits: [{ project_id: 'Vebnzrzj', slug: 'luckperms', title: 'LuckPerms', description: 'perms', author: 'Luck', downloads: 5 }] }) },
    [`https://api.modrinth.com/v2/project/Vebnzrzj/version?${new URLSearchParams({ loaders: '["paper","spigot","bukkit"]', game_versions: '["1.21.4"]' })}`]: { body: JSON.stringify([{ id: 'v1', name: 'n', version_number: '5.4', version_type: 'release', game_versions: ['1.21.4'], loaders: ['paper'], date_published: 'd', files: [file] }]) },
    'https://api.modrinth.com/v2/version/v1': { body: JSON.stringify({ id: 'v1', version_number: '5.4', files: [file] }) },
    'https://api.modrinth.com/v2/version/v2': { body: JSON.stringify({ id: 'v2', files: [{ ...file, hashes: {} }] }) },
    [file.url]: { body: jar },
  });
  const o = { fetchImpl: f, ua: 't' };
  const s = await M.mrSearch({ query: 'luck', loader: 'Plugins (Paper/Spigot/Bukkit)', gameVersion: '1.21.4' }, o);
  assert.equal(s.hits[0].id, 'Vebnzrzj');
  assert.equal((await M.mrVersions('Vebnzrzj', { loader: 'Plugins (Paper/Spigot/Bukkit)', gameVersion: '1.21.4' }, o))[0].file, 'LuckPerms.jar');
  assert.equal((await M.mrDownload('v1', o)).buf.toString(), 'PLUGIN');
  await assert.rejects(M.mrDownload('v2', o), /No checksum/);
  await assert.rejects(M.mrDownload('../etc', o), /Invalid/);
  await assert.rejects(M.mrSearch({ query: 'x', loader: 'nope' }, o), /Unknown loader/);
  await assert.rejects(M.mrSearch({ query: 'x', loader: 'Fabric', gameVersion: '1.21&x=1' }, o), /Invalid Minecraft version/);
});

// ---------------------------------------------------------------- recursive transfer helpers (against a local-disk fake remote)
function diskRemote(root) {
  const abs = (p) => path.join(root, U.rpath(p));
  return {
    async list(d) { return fs.readdirSync(abs(d), { withFileTypes: true }).map((e) => ({ name: e.name, type: e.isDirectory() ? 'dir' : 'file', link: e.isSymbolicLink(), size: 0 })); },
    async stat(p) { try { const s = fs.lstatSync(abs(p)); return { type: s.isDirectory() ? 'dir' : 'file', link: s.isSymbolicLink(), size: s.size }; } catch { return null; } },
    async download(r, l) { fs.copyFileSync(abs(r), l); }, async upload(l, r) { fs.copyFileSync(l, abs(r)); },
    async mkdirp(d) { fs.mkdirSync(abs(d), { recursive: true }); }, async unlink(p) { fs.unlinkSync(abs(p)); }, async rmdir(p) { fs.rmdirSync(abs(p)); },
  };
}
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), n));
test('transfer: upload skips symlinks, download/remove walk folders, root deletion is refused', async () => {
  const root = tmp('mc-remote-'), src = tmp('mc-src-'), dst = tmp('mc-dst-');
  fs.mkdirSync(path.join(src, 'world', 'region'), { recursive: true });
  fs.writeFileSync(path.join(src, 'world', 'level.dat'), 'L'); fs.writeFileSync(path.join(src, 'world', 'region', 'r.mca'), 'R');
  try { fs.symlinkSync('/etc/passwd', path.join(src, 'world', 'evil')); } catch { /* no symlink permission (Windows) */ }
  const r = diskRemote(root);
  await R.uploadTree(r, path.join(src, 'world'), '/srv');
  assert.ok(fs.existsSync(path.join(root, 'srv', 'world', 'region', 'r.mca')));
  assert.ok(!fs.existsSync(path.join(root, 'srv', 'world', 'evil')));
  const got = []; await R.downloadTree(r, '/srv/world', dst, (n) => got.push(n));
  assert.deepEqual(got.sort(), ['level.dat', 'r.mca']); assert.equal(fs.readFileSync(path.join(dst, 'world', 'level.dat'), 'utf8'), 'L');
  await assert.rejects(R.removeTree(r, '/'), /root/);
  await R.removeTree(r, '/srv');
  assert.equal(await r.stat('/srv'), null);
});
test('transfer: a hostile server cannot write outside the download folder', async () => {
  const dst = tmp('mc-dst-'), outside = path.join(dst, '..', 'pwned-' + process.pid);
  const evil = {
    async stat() { return { type: 'dir', link: false, size: 0 }; },
    async list() { return [{ name: '../pwned-' + process.pid, type: 'file', link: false }, { name: 'a/b', type: 'file', link: false }, { name: 'ok.txt', type: 'file', link: false }]; },
    async download(r, l) { fs.writeFileSync(l, 'x'); },
  };
  // list() is normally filtered by the adapters (safeName); the tree helper must hold even if it is not.
  const got = [];
  await assert.rejects(R.downloadTree(evil, '/pack', dst, (n) => got.push(n)));
  assert.ok(!fs.existsSync(outside));
});
test('transfer: entry limit stops runaway trees', async () => {
  const many = { async stat() { return { type: 'dir', link: false, size: 0 }; }, async list() { return Array.from({ length: R.MAX_ENTRIES + 1 }, (_, i) => ({ name: 'f' + i, type: 'file', link: false })); }, async unlink() {}, async rmdir() {} };
  await assert.rejects(R.removeTree(many, '/big'), /Too many entries/);
});

// ---------------------------------------------------------------- manager
function memStore() { let d = {}; return { read: () => JSON.parse(JSON.stringify(d)), write: (o) => { d = JSON.parse(JSON.stringify(o)); }, raw: () => d }; }
const secrets = { encrypt: (s) => 'enc:' + s, decrypt: (s) => s.replace(/^enc:/, '') };
test('manager: secrets never leave the main process, keys are trusted on first use and reset on host change', async () => {
  const store = memStore(); const opened = [];
  const openers = { sftp: async (cfg, o) => { opened.push(o); return { hostKey: 'SHA256:abc', close: async () => {} }; }, ftp: async () => ({ close: async () => {} }) };
  const m = createManager({ store, secrets, openers });
  const { id } = m.save({ name: 'S', host: 'h.example.com', user: 'u' }, { password: 'pw', rconPassword: 'rc' });
  const [s] = m.list();
  assert.equal(s.hasPassword, true); assert.equal(s.hasRcon, true); assert.ok(!JSON.stringify(m.list()).includes('pw') && !('pw' in s) && !('rpw' in s));
  m.save({ id, name: 'S2', host: 'h.example.com', user: 'u' }); // no secrets passed: keep them
  assert.equal(store.raw().servers[0].pw, 'enc:pw');
  const c = await m.connect(id);
  assert.equal(c.newHostKey, 'SHA256:abc'); assert.equal(opened[0].password, 'pw'); assert.equal(opened[0].trustedHostKey, undefined);
  await m.connect(id); assert.equal(opened[1].trustedHostKey, 'SHA256:abc');
  m.save({ id, name: 'S2', host: 'other.example.com', user: 'u' });
  assert.equal(store.raw().servers[0].hostKey, undefined, 'a different host must not inherit the old key');
  await m.connect(id); m.save({ id, name: 'S2', host: 'other.example.com', user: 'u' }, { forgetHostKey: true });
  assert.equal(store.raw().servers[0].hostKey, undefined);
  m.save({ id, name: 'S2', host: 'other.example.com', user: 'u' }, { password: '' });
  assert.equal(m.list()[0].hasPassword, false);
  assert.throws(() => m.get('nope'), /Not connected/);
  assert.equal(m.save({ name: '', host: 'h', user: 'u' }).ok, false);
});
test('manager: RCON needs a saved password and reuses its session; lost connections are reported', async () => {
  const store = memStore(); let made = 0;
  const rconFactory = () => { made++; return { closed: false, connect: async () => {}, send: async (c) => 'out:' + c, close() { this.closed = true; } }; };
  const lost = { closed: true, close: async () => {} };
  const m = createManager({ store, secrets, rconFactory, openers: { sftp: async () => lost, ftp: async () => lost } });
  const { id } = m.save({ name: 'S', host: 'h', user: 'u' });
  await assert.rejects(m.rconSend(id, 'list'), /RCON password/);
  m.save({ id, name: 'S', host: 'h', user: 'u' }, { rconPassword: 'x' });
  assert.equal(await m.rconSend(id, 'list'), 'out:list'); await m.rconSend(id, 'save-all'); assert.equal(made, 1);
  const { connId } = await m.connect(id);
  assert.throws(() => m.get(connId), /Connection lost/);
  await m.closeAll();
});
