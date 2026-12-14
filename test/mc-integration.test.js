// Real-server checks, skipped unless available:
//   SFTP: NEXO_TEST_SFTP=host:port:user:password   (e.g. a throw-away OpenSSH container)
//   FTP:  `npm i --no-save ftp-srv` (an in-process FTP server is started on a random port)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const R = require('../lib/mc/remote-fs');

const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), n));
async function exercise(r, base) {
  await r.mkdirp(base + '/plugins');
  await r.writeFile(base + '/server.properties', Buffer.from('motd=hi\n'));
  assert.equal((await r.readFile(base + '/server.properties', 1e6)).toString(), 'motd=hi\n');
  const src = tmp('mc-src-'); fs.mkdirSync(path.join(src, 'world', 'region'), { recursive: true });
  fs.writeFileSync(path.join(src, 'world', 'region', 'r.mca'), Buffer.alloc(200000, 7));
  await R.uploadTree(r, path.join(src, 'world'), base);
  assert.deepEqual((await r.list(base)).map((e) => e.name), ['plugins', 'world', 'server.properties']);
  const dst = tmp('mc-dst-'); await R.downloadTree(r, base + '/world', dst);
  assert.equal(fs.statSync(path.join(dst, 'world', 'region', 'r.mca')).size, 200000);
  await assert.rejects(r.readFile(base + '/world/region/r.mca', 1000), (e) => e.code === 'ETOOBIG');
  await R.removeTree(r, base);
  assert.equal(await r.stat(base), null);
}

const sftp = process.env.NEXO_TEST_SFTP;
test('sftp: files round-trip, host key is pinned, wrong key refused', { skip: !sftp }, async () => {
  const [host, port, user, ...pw] = sftp.split(':');
  const cfg = { host, port: +port, user, auth: 'password' };
  const first = await R.openSftp(cfg, { password: pw.join(':') });
  const key = first.hostKey; await first.close();
  assert.match(key, /^SHA256:/);
  await assert.rejects(R.openSftp(cfg, { password: pw.join(':'), trustedHostKey: 'SHA256:bogus' }), (e) => e.code === 'EHOSTKEY');
  const r = await R.openSftp(cfg, { password: pw.join(':'), trustedHostKey: key });
  await exercise(r, '/tmp/nexo-mc-test-' + process.pid);
  await r.close();
});

let FtpSrv; try { FtpSrv = require('ftp-srv'); } catch { /* optional */ }
test('ftp: files round-trip and bad password is explained', { skip: !FtpSrv }, async () => {
  const root = tmp('mc-ftp-');
  const srv = new FtpSrv({ url: 'ftp://127.0.0.1:0', pasv_url: '127.0.0.1', pasv_min: 31000, pasv_max: 31100, anonymous: false, log: { child() { return this; }, trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {} } });
  srv.on('login', ({ username, password }, ok, no) => (username === 'u' && password === 'p' ? ok({ root }) : no(new Error('bad'))));
  await srv.listen();
  const port = srv.server.address().port;
  try {
    const cfg = { host: '127.0.0.1', port, user: 'u', protocol: 'ftp' };
    await assert.rejects(R.openFtp(cfg, { password: 'x' }), /Login failed/);
    const r = await R.openFtp(cfg, { password: 'p' });
    await exercise(r, '/srv');
    await r.close();
  } finally { srv.close(); }
});
