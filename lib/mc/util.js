'use strict';
// Shared validation for the Minecraft tools (host/port/remote-path checks). Everything here is pure.
const path = require('path');
const posix = path.posix;

const HOST_RE = /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,252}[A-Za-z0-9])?$/;
const IPV6_RE = /^[0-9A-Fa-f:.]{2,45}$/;

function validHost(h) {
  if (typeof h !== 'string') return false;
  const s = h.replace(/^\[(.*)\]$/, '$1');
  return HOST_RE.test(s) || (s.includes(':') && IPV6_RE.test(s));
}
const bareHost = (h) => String(h).replace(/^\[(.*)\]$/, '$1');
const validPort = (p) => Number.isInteger(p) && p >= 1 && p <= 65535;

// Remote paths are absolute POSIX paths. CR/LF/NUL are rejected: FTP is line-based, so they would allow command injection.
function rpath(p) {
  if (typeof p !== 'string' || p === '' || /[\0\r\n]/.test(p)) throw new Error('Invalid remote path.');
  const n = posix.normalize(p.startsWith('/') ? p : '/' + p);
  return n.length > 1 ? n.replace(/\/+$/, '') : n;
}
const rjoin = (dir, name) => rpath(posix.join(rpath(dir), name));
// A single file name coming from a *server listing* or the renderer: never a path.
const safeName = (n) => typeof n === 'string' && n !== '' && n !== '.' && n !== '..' && n.length <= 255 && !/[\\/\0\r\n]/.test(n);

// Strip Minecraft '§x' formatting codes (RCON/MOTD output).
const stripFormat = (s) => String(s).replace(/§[0-9a-fk-or]/gi, '');

module.exports = { validHost, bareHost, validPort, rpath, rjoin, safeName, stripFormat };
