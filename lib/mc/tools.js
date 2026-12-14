'use strict';
// Pure helpers for the Minecraft tools: connection-URL parsing, MOTD colour codes, server.properties presets,
// startup scripts / Aikar flags, player-name checks. UMD: also loaded in the renderer (src/order.json).
(function (root) {
  const DEFAULT_PORT = { sftp: 22, ftp: 21, ftps: 21, 'ftps-implicit': 990 };

  // sftp://user@host:2022/path, ftp://..., ftps://..., ftpes://... (explicit TLS). Passwords in URLs are ignored on purpose.
  function parseConnUrl(input) {
    const m = /^(sftp|ssh|ftp|ftps|ftpes):\/\/(?:([^@/:\s]+)(?::[^@/\s]*)?@)?(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9.-]+)(?::(\d{1,5}))?(?:\/\S*)?$/i.exec(String(input).trim());
    if (!m) return null;
    const scheme = m[1].toLowerCase();
    const protocol = scheme === 'ssh' ? 'sftp' : scheme === 'ftpes' ? 'ftps' : scheme;
    const port = m[4] ? Number(m[4]) : DEFAULT_PORT[protocol];
    if (port < 1 || port > 65535) return null;
    return { protocol, host: m[3], port, user: m[2] ? decodeURIComponent(m[2]) : '' };
  }

  const COLORS = { 0: '#000000', 1: '#0000aa', 2: '#00aa00', 3: '#00aaaa', 4: '#aa0000', 5: '#aa00aa', 6: '#ffaa00', 7: '#aaaaaa', 8: '#555555', 9: '#5555ff', a: '#55ff55', b: '#55ffff', c: '#ff5555', d: '#ff55ff', e: '#ffff55', f: '#ffffff' };
  // "&a&lHi" / "§aHi" / "&#ff8800Hi" -> lines of { text, color, bold, italic, underline, strike } (for a safe DOM preview; no HTML involved).
  function parseMotd(src) {
    const lines = [[]];
    let st = { color: '', bold: false, italic: false, underline: false, strike: false };
    let buf = '';
    const flush = () => { if (buf) { lines[lines.length - 1].push({ text: buf, ...st }); buf = ''; } };
    const s = String(src).replace(/\\n/g, '\n');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '\n') { flush(); lines.push([]); continue; }
      if ((c === '&' || c === '§') && s[i + 1] === '#' && /^[0-9a-fA-F]{6}$/.test(s.slice(i + 2, i + 8))) { flush(); st = { ...st, color: '#' + s.slice(i + 2, i + 8) }; i += 7; continue; }
      if ((c === '&' || c === '§') && /[0-9a-fk-orA-FK-OR]/.test(s[i + 1] || '')) {
        flush();
        const k = s[++i].toLowerCase();
        if (k in COLORS) st = { color: COLORS[k], bold: false, italic: false, underline: false, strike: false };
        else if (k === 'l') st = { ...st, bold: true }; else if (k === 'o') st = { ...st, italic: true };
        else if (k === 'n') st = { ...st, underline: true }; else if (k === 'm') st = { ...st, strike: true };
        else if (k === 'r') st = { color: '', bold: false, italic: false, underline: false, strike: false };
        continue;
      }
      buf += c;
    }
    flush();
    return lines;
  }
  // Value for the motd= line: & codes -> §, newline -> \n (the properties writer escapes the rest).
  const motdToProperty = (text) => String(text).replace(/&(?=[0-9a-fk-orA-FK-OR])/g, '§').replace(/\r?\n/g, '\n');

  const PRESETS = {
    'Survival (vanilla-like)': { gamemode: 'survival', difficulty: 'normal', pvp: 'true', 'spawn-protection': '16', 'view-distance': '10', 'simulation-distance': '10' },
    'Creative / building': { gamemode: 'creative', difficulty: 'peaceful', pvp: 'false', 'spawn-monsters': 'false', 'allow-flight': 'true', 'spawn-protection': '0' },
    'Minigame / lobby': { gamemode: 'adventure', difficulty: 'peaceful', pvp: 'false', 'spawn-monsters': 'false', 'spawn-animals': 'false', 'spawn-npcs': 'false', 'allow-nether': 'false', 'view-distance': '6', 'simulation-distance': '4', 'spawn-protection': '0', 'force-gamemode': 'true' },
    'Performance (large server)': { 'view-distance': '7', 'simulation-distance': '5', 'network-compression-threshold': '256', 'sync-chunk-writes': 'false', 'max-tick-time': '-1', 'entity-broadcast-range-percentage': '80' },
    'Behind a proxy (Velocity/Bungee)': { 'online-mode': 'false', 'prevent-proxy-connections': 'false', 'network-compression-threshold': '-1' },
    'Hardened': { 'enable-rcon': 'false', 'enable-query': 'false', 'enable-command-block': 'false', 'white-list': 'true', 'enforce-whitelist': 'true', 'online-mode': 'true', 'op-permission-level': '2' },
  };

  // Aikar's flags (https://docs.papermc.io/paper/aikars-flags). G1 region/new-size values change at 12 GB and up.
  function aikarFlags(ramGb) {
    const big = ramGb >= 12;
    return ['-XX:+UseG1GC', '-XX:+ParallelRefProcEnabled', '-XX:MaxGCPauseMillis=200', '-XX:+UnlockExperimentalVMOptions', '-XX:+DisableExplicitGC', '-XX:+AlwaysPreTouch',
      `-XX:G1NewSizePercent=${big ? 40 : 30}`, `-XX:G1MaxNewSizePercent=${big ? 50 : 40}`, `-XX:G1HeapRegionSize=${big ? 16 : 8}M`, `-XX:G1ReservePercent=${big ? 15 : 20}`,
      '-XX:G1HeapWastePercent=5', '-XX:G1MixedGCCountTarget=4', `-XX:InitiatingHeapOccupancyPercent=${big ? 20 : 15}`, '-XX:G1MixedGCLiveThresholdPercent=90',
      '-XX:G1RSetUpdatingPauseTimePercent=5', '-XX:SurvivorRatio=32', '-XX:+PerfDisableSharedMem', '-XX:MaxTenuringThreshold=1',
      '-Dusing.aikars.flags=https://mcflags.emc.gs', '-Daikars.new.flags=true'];
  }
  // opts: { platform:'sh'|'bat', ramGb, jar, aikar, nogui, restart }
  function startScript(o) {
    const ram = Math.max(1, Math.min(512, Math.floor(Number(o.ramGb) || 4)));
    const jar = String(o.jar || 'server.jar');
    if (!/^[A-Za-z0-9._-]+$/.test(jar)) throw new Error('Jar name may only contain letters, digits, dot, dash and underscore.');
    const flags = o.aikar === false ? [] : aikarFlags(ram);
    const cmd = ['java', `-Xms${ram}G`, `-Xmx${ram}G`, ...flags, '-jar', jar, ...(o.nogui === false ? [] : ['--nogui'])].join(' ');
    if (o.platform === 'bat') return `@echo off\r\n${o.restart ? ':start\r\n' : ''}${cmd}\r\n${o.restart ? 'echo Server stopped. Restarting in 5 seconds (Ctrl+C to cancel)...\r\ntimeout /t 5\r\ngoto start\r\n' : ''}pause\r\n`;
    return `#!/usr/bin/env bash\ncd "$(dirname "$0")"\n${o.restart ? 'while true; do\n  ' + cmd + '\n  echo "Server stopped. Restarting in 5 seconds (Ctrl+C to cancel)..."\n  sleep 5\ndone\n' : cmd + '\n'}`;
  }
  const eulaText = () => `# By changing the setting below to TRUE you are indicating your agreement to the Minecraft EULA (https://aka.ms/MinecraftEULA).\neula=true\n`;

  // Java names are 3-16 of [A-Za-z0-9_]; Floodgate/Bedrock names may start with a prefix such as "." or "*".
  const validPlayer = (n) => /^[.*]?[A-Za-z0-9_]{1,16}$/.test(String(n));

  const api = { parseConnUrl, parseMotd, motdToProperty, PRESETS, aikarFlags, startScript, eulaText, validPlayer, COLORS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.NexoMcTools = api;
})(typeof window !== 'undefined' ? window : globalThis);
