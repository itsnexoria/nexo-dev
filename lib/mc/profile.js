'use strict';
// Validation/normalisation of a saved Minecraft server profile. Secrets (password, RCON password) are handled by the manager.
const { validHost, validPort, rpath } = require('./util');

const PROTOCOLS = { sftp: 22, ftp: 21, ftps: 21, 'ftps-implicit': 990 };
const optPort = (v, def) => (v == null || v === '' ? def : Number(v));

function validate(p) {
  if (!p || typeof p !== 'object') return { ok: false, error: 'Invalid profile.' };
  const name = String(p.name || '').trim();
  if (!name || name.length > 60) return { ok: false, error: 'Give the server a name (max 60 characters).' };
  const host = String(p.host || '').trim();
  if (!validHost(host)) return { ok: false, error: 'Invalid host name or IP address.' };
  const protocol = p.protocol || 'sftp';
  if (!(protocol in PROTOCOLS)) return { ok: false, error: 'Unknown protocol.' };
  const port = optPort(p.port, PROTOCOLS[protocol]);
  if (!validPort(port)) return { ok: false, error: 'Invalid port.' };
  const user = String(p.user || '').trim();
  if (!user || user.length > 128 || /[\0\r\n]/.test(user)) return { ok: false, error: 'Enter the login user name.' };
  const auth = protocol === 'sftp' && p.auth === 'key' ? 'key' : 'password';
  let keyFile = '';
  if (auth === 'key') { keyFile = String(p.keyFile || ''); if (!keyFile || /\0/.test(keyFile)) return { ok: false, error: 'Choose your private key file.' }; }
  const mcHost = String(p.mcHost || '').trim();
  if (mcHost && !validHost(mcHost)) return { ok: false, error: 'Invalid game address.' };
  const mcPort = p.mcPort == null || p.mcPort === '' ? undefined : Number(p.mcPort);
  if (mcPort !== undefined && !validPort(mcPort)) return { ok: false, error: 'Invalid game port.' };
  const rconPort = optPort(p.rconPort, 25575);
  if (!validPort(rconPort)) return { ok: false, error: 'Invalid RCON port.' };
  let favorites, macros, root;
  if (p.root !== undefined && p.root !== '') { try { root = rpath(p.root); } catch { return { ok: false, error: 'Invalid server folder.' }; } }
  if (p.favorites !== undefined) {
    if (!Array.isArray(p.favorites)) return { ok: false, error: 'Invalid favourites.' };
    try { favorites = [...new Set(p.favorites.slice(0, 20).map(rpath))]; } catch { return { ok: false, error: 'Invalid favourite path.' }; }
  }
  if (p.macros !== undefined) {
    if (!Array.isArray(p.macros)) return { ok: false, error: 'Invalid macros.' };
    macros = p.macros.slice(0, 30).map((m) => String(m).trim()).filter((m) => m && m.length <= 200 && !/[\r\n\0]/.test(m));
  }
  return {
    ok: true,
    config: {
      id: typeof p.id === 'string' && /^[0-9a-f]{16}$/.test(p.id) ? p.id : undefined,
      name, host, protocol, port, user, auth, keyFile, allowSelfSigned: protocol !== 'sftp' && p.allowSelfSigned === true,
      mcHost: mcHost || undefined, mcPort, rconPort, readOnly: p.readOnly === true, favorites, macros, root,
    },
  };
}

module.exports = { validate, PROTOCOLS };
