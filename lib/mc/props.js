'use strict';
// server.properties (Java .properties) parser/editor. Round-trips comments, order and untouched lines byte-for-byte;
// changed values are written ASCII-only (\uXXXX) so they survive both Latin-1 and UTF-8 readers.
// Loaded in the renderer too (src/order.json) -> UMD, no Node APIs.
(function (root) {
  const KNOWN = {
    'motd': { t: 'str', d: 'Server list message (supports § colour codes).' },
    'server-port': { t: 'int', d: 'Port players connect to (default 25565).' },
    'max-players': { t: 'int', d: 'Player slots.' },
    'gamemode': { t: 'enum', o: ['survival', 'creative', 'adventure', 'spectator'], d: 'Default game mode for new players.' },
    'force-gamemode': { t: 'bool', d: 'Reset players to the default mode on join.' },
    'difficulty': { t: 'enum', o: ['peaceful', 'easy', 'normal', 'hard'], d: 'World difficulty.' },
    'hardcore': { t: 'bool', d: 'One life; banned on death.' },
    'pvp': { t: 'bool', d: 'Players can damage each other.' },
    'online-mode': { t: 'bool', d: 'Verify accounts with Mojang. Keep true unless behind a proxy (Velocity/Bungee).' },
    'white-list': { t: 'bool', d: 'Only whitelisted players can join.' },
    'enforce-whitelist': { t: 'bool', d: 'Kick non-whitelisted players when the whitelist reloads.' },
    'level-name': { t: 'str', d: 'World folder name.' },
    'level-seed': { t: 'str', d: 'World seed (blank = random).' },
    'level-type': { t: 'str', d: 'World type, e.g. minecraft:normal, minecraft:flat.' },
    'generate-structures': { t: 'bool', d: 'Generate villages, strongholds, etc.' },
    'allow-nether': { t: 'bool', d: 'Enable the Nether.' },
    'allow-flight': { t: 'bool', d: 'Allow flying (needed by some mods; stops "flying" kicks).' },
    'spawn-protection': { t: 'int', d: 'Radius around spawn only ops can edit (0 = off).' },
    'spawn-monsters': { t: 'bool', d: 'Spawn hostile mobs.' },
    'spawn-animals': { t: 'bool', d: 'Spawn animals.' },
    'spawn-npcs': { t: 'bool', d: 'Spawn villagers.' },
    'view-distance': { t: 'int', d: 'Chunks sent to players (lower = faster).' },
    'simulation-distance': { t: 'int', d: 'Chunks around players that tick.' },
    'max-world-size': { t: 'int', d: 'Max world radius in blocks.' },
    'max-tick-time': { t: 'int', d: 'Watchdog: ms before the server is killed (-1 = off).' },
    'network-compression-threshold': { t: 'int', d: 'Compress packets above this size (-1 = off).' },
    'player-idle-timeout': { t: 'int', d: 'Minutes before idle players are kicked (0 = never).' },
    'op-permission-level': { t: 'int', d: 'Default permission level for ops (1-4).' },
    'function-permission-level': { t: 'int', d: 'Permission level for functions (1-4).' },
    'enable-command-block': { t: 'bool', d: 'Allow command blocks.' },
    'enable-rcon': { t: 'bool', d: 'Enable remote console (needed for the Console tab).' },
    'rcon.port': { t: 'int', d: 'RCON port (default 25575).' },
    'rcon.password': { t: 'str', d: 'RCON password. Required when RCON is on; never expose the port publicly.' },
    'broadcast-rcon-to-ops': { t: 'bool', d: 'Show RCON commands to online ops.' },
    'broadcast-console-to-ops': { t: 'bool', d: 'Show console commands to online ops.' },
    'enable-query': { t: 'bool', d: 'Enable GameSpy4 query protocol.' },
    'query.port': { t: 'int', d: 'Query port.' },
    'enable-status': { t: 'bool', d: 'Show in the server list (false = appears offline).' },
    'hide-online-players': { t: 'bool', d: 'Hide the player list from the server list.' },
    'resource-pack': { t: 'str', d: 'URL of the server resource pack.' },
    'resource-pack-sha1': { t: 'str', d: 'SHA-1 of the resource pack.' },
    'require-resource-pack': { t: 'bool', d: 'Kick players who decline the pack.' },
    'entity-broadcast-range-percentage': { t: 'int', d: 'Entity render distance, percent.' },
    'sync-chunk-writes': { t: 'bool', d: 'Synchronous chunk writes (safer, slower).' },
    'use-native-transport': { t: 'bool', d: 'Linux epoll packet optimisation.' },
    'prevent-proxy-connections': { t: 'bool', d: 'Block known VPN/proxy IPs.' },
    'rate-limit': { t: 'int', d: 'Max packets per second per player (0 = off).' },
    'accepts-transfers': { t: 'bool', d: 'Accept players transferred from other servers.' },
  };

  function unescape(s) {
    let out = '';
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c !== '\\') { out += c; continue; }
      const n = s[++i];
      if (n === undefined) break;
      if (n === 'u' && /^[0-9a-fA-F]{4}$/.test(s.slice(i + 1, i + 5))) { out += String.fromCharCode(parseInt(s.slice(i + 1, i + 5), 16)); i += 4; }
      else if (n === 'n') out += '\n'; else if (n === 't') out += '\t'; else if (n === 'r') out += '\r'; else if (n === 'f') out += '\f';
      else out += n;
    }
    return out;
  }
  function escape(s, isKey) {
    let out = '';
    for (const ch of String(s)) {
      const code = ch.codePointAt(0);
      if (ch === '\\') out += '\\\\';
      else if (ch === '\n') out += '\\n'; else if (ch === '\r') out += '\\r'; else if (ch === '\t') out += '\\t'; else if (ch === '\f') out += '\\f';
      else if ('=:#!'.includes(ch)) out += '\\' + ch;
      else if (ch === ' ' && isKey) out += '\\ ';
      else if (code < 0x20 || code > 0x7e) { for (let k = 0; k < ch.length; k++) out += '\\u' + ch.charCodeAt(k).toString(16).toUpperCase().padStart(4, '0'); }
      else out += ch;
    }
    return out;
  }

  // Returns { lines: [{ raw, key?, value? }], get(key), has(key) }. Continuation lines (trailing "\") are kept inside one entry.
  function parse(text) {
    const src = String(text).replace(/^﻿/, '');
    const eol = /\r\n/.test(src) ? '\r\n' : '\n';
    const rows = src.split(/\r\n|\n|\r/);
    if (rows.length && rows[rows.length - 1] === '') rows.pop();
    const lines = [];
    for (let i = 0; i < rows.length; i++) {
      let raw = rows[i];
      const t = raw.replace(/^[ \t\f]+/, '');
      if (t === '' || t[0] === '#' || t[0] === '!') { lines.push({ raw }); continue; }
      let logical = t;
      while (/(?:^|[^\\])(?:\\\\)*\\$/.test(logical) && i + 1 < rows.length) { logical = logical.slice(0, -1) + rows[++i].replace(/^[ \t\f]+/, ''); raw += eol + rows[i]; }
      let k = 0;
      while (k < logical.length) {
        const c = logical[k];
        if (c === '\\') { k += 2; continue; }
        if (c === '=' || c === ':' || c === ' ' || c === '\t' || c === '\f') break;
        k++;
      }
      let v = k;
      while (v < logical.length && /[ \t\f]/.test(logical[v])) v++;
      if (logical[v] === '=' || logical[v] === ':') v++;
      while (v < logical.length && /[ \t\f]/.test(logical[v])) v++;
      lines.push({ raw, key: unescape(logical.slice(0, k)), value: unescape(logical.slice(v)) });
    }
    const find = (key) => { for (let i = lines.length - 1; i >= 0; i--) if (lines[i].key === key) return lines[i]; return null; };
    return { lines, eol, get: (key) => { const l = find(key); return l ? l.value : undefined; }, has: (key) => !!find(key) };
  }

  // Apply { key: value } changes (value null/undefined = remove). Untouched lines stay byte-identical.
  function apply(text, changes) {
    const doc = parse(text);
    const pending = new Map(Object.entries(changes || {}));
    const out = [];
    for (const l of doc.lines) {
      if (l.key === undefined || !pending.has(l.key)) { out.push(l.raw); continue; }
      const nv = pending.get(l.key);
      pending.delete(l.key);
      if (nv == null) continue;
      out.push(nv === l.value ? l.raw : escape(l.key, true) + '=' + escape(nv, false));
    }
    for (const [k, v] of pending) if (v != null) out.push(escape(k, true) + '=' + escape(v, false));
    return out.join(doc.eol) + doc.eol;
  }

  const entries = (text) => parse(text).lines.filter((l) => l.key !== undefined).map((l) => ({ key: l.key, value: l.value }));
  const api = { parse, apply, entries, escape, unescape, KNOWN };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.NexoMcProps = api;
})(typeof window !== 'undefined' ? window : globalThis);
