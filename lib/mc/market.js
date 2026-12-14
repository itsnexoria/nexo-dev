'use strict';
// Server-jar / plugin / mod sources: PaperMC "Fill" v3 and Modrinth. Runs in the main process only (the renderer's CSP blocks network).
// Hardening: https only, fixed host allow-list re-checked on every redirect, size caps, and checksum verification of downloads.
const crypto = require('crypto');

const HOSTS = new Set(['api.modrinth.com', 'cdn.modrinth.com', 'fill.papermc.io', 'fill-data.papermc.io']);
const PAPER_PROJECTS = ['paper', 'folia', 'velocity'];
const MAX_JSON = 4 * 1024 * 1024;
const MAX_DOWNLOAD = 250 * 1024 * 1024;

// UI presets -> Modrinth loader categories.
const LOADERS = {
  'Plugins (Paper/Spigot/Bukkit)': ['paper', 'spigot', 'bukkit'],
  Purpur: ['purpur', 'paper', 'spigot', 'bukkit'],
  Folia: ['folia'],
  Fabric: ['fabric'], Forge: ['forge'], NeoForge: ['neoforge'], Quilt: ['quilt'],
  Velocity: ['velocity'], BungeeCord: ['bungeecord', 'waterfall'],
};
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const VER_RE = /^[A-Za-z0-9._+-]{1,40}$/;

function checkUrl(u) {
  const url = new URL(u);
  if (url.protocol !== 'https:' || !HOSTS.has(url.hostname) || url.username || url.password) throw new Error('Blocked: this download host is not allowed.');
  return url;
}

async function getBuffer(url, { fetchImpl = globalThis.fetch, ua, maxBytes = MAX_JSON, timeout = 30000 } = {}) {
  let cur = checkUrl(url);
  for (let hop = 0; hop < 5; hop++) {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), timeout);
    try {
      const res = await fetchImpl(cur.href, { redirect: 'manual', signal: ac.signal, headers: { 'User-Agent': ua, Accept: 'application/json, */*' } });
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) { cur = checkUrl(new URL(res.headers.get('location'), cur).href); continue; }
      if (!res.ok) throw new Error(`Server answered ${res.status}${res.status === 404 ? ' (not found)' : ''}.`);
      const len = Number(res.headers.get('content-length'));
      if (len > maxBytes) throw new Error('Download is larger than the allowed limit.');
      const chunks = []; let total = 0;
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > maxBytes) { try { await reader.cancel(); } catch { /* ignore */ } throw new Error('Download is larger than the allowed limit.'); }
        chunks.push(Buffer.from(value));
      }
      return Buffer.concat(chunks);
    } catch (e) {
      throw new Error(e.name === 'AbortError' ? 'The download server timed out.' : e.message);
    } finally { clearTimeout(t); }
  }
  throw new Error('Too many redirects.');
}
const getJson = async (url, opts) => JSON.parse((await getBuffer(url, opts)).toString('utf8'));
const hash = (algo, buf) => crypto.createHash(algo).update(buf).digest('hex');

// ---------------------------------------------------------------- Paper / Folia / Velocity
async function paperVersions(project, opts) {
  if (!PAPER_PROJECTS.includes(project)) throw new Error('Unknown project.');
  const j = await getJson(`https://fill.papermc.io/v3/projects/${project}`, opts);
  const out = [];
  for (const group of Object.values(j.versions || {})) for (const v of group) if (!out.includes(v)) out.push(v);
  return out; // newest first, as the API orders them
}

async function paperBuild(project, version, opts) {
  if (!PAPER_PROJECTS.includes(project) || !VER_RE.test(String(version))) throw new Error('Invalid project or version.');
  const builds = await getJson(`https://fill.papermc.io/v3/projects/${project}/versions/${encodeURIComponent(version)}/builds`, opts);
  if (!Array.isArray(builds) || !builds.length) throw new Error('No builds for that version.');
  const b = builds.find((x) => x.channel === 'STABLE') || builds[0];
  const d = b.downloads && b.downloads['server:default'];
  if (!d || !d.url) throw new Error('This build has no server download.');
  return { project, version, build: b.id, channel: b.channel, name: d.name, url: d.url, sha256: d.checksums && d.checksums.sha256, size: d.size };
}

async function paperDownload(project, version, opts) {
  const info = await paperBuild(project, version, opts);
  const buf = await getBuffer(info.url, { ...opts, maxBytes: MAX_DOWNLOAD, timeout: 120000 });
  if (info.sha256 && hash('sha256', buf) !== info.sha256.toLowerCase()) throw new Error('Checksum mismatch — download discarded.');
  return { name: info.name, buf, info };
}

// ---------------------------------------------------------------- Modrinth
async function mrSearch({ query = '', loader, gameVersion, offset = 0, limit = 20 }, opts) {
  const loaders = LOADERS[loader];
  if (!loaders) throw new Error('Unknown loader.');
  const facets = [loaders.map((l) => 'categories:' + l)];
  if (gameVersion) { if (!VER_RE.test(gameVersion)) throw new Error('Invalid Minecraft version.'); facets.push(['versions:' + gameVersion]); }
  const qs = new URLSearchParams({ query: String(query).slice(0, 100), facets: JSON.stringify(facets), index: query ? 'relevance' : 'downloads', limit: String(Math.min(50, Math.max(1, limit | 0))), offset: String(Math.max(0, offset | 0)) });
  const j = await getJson('https://api.modrinth.com/v2/search?' + qs, opts);
  return { total: j.total_hits || 0, hits: (j.hits || []).map((h) => ({ id: h.project_id, slug: h.slug, title: h.title, description: h.description, author: h.author, downloads: h.downloads, icon: h.icon_url || null })) };
}

async function mrVersions(projectId, { loader, gameVersion }, opts) {
  if (!ID_RE.test(String(projectId))) throw new Error('Invalid project.');
  const loaders = LOADERS[loader];
  if (!loaders) throw new Error('Unknown loader.');
  const qs = new URLSearchParams({ loaders: JSON.stringify(loaders) });
  if (gameVersion) { if (!VER_RE.test(gameVersion)) throw new Error('Invalid Minecraft version.'); qs.set('game_versions', JSON.stringify([gameVersion])); }
  const list = await getJson(`https://api.modrinth.com/v2/project/${encodeURIComponent(projectId)}/version?` + qs, opts);
  return list.slice(0, 30).map((v) => ({ id: v.id, name: v.name, number: v.version_number, channel: v.version_type, gameVersions: v.game_versions, loaders: v.loaders, date: v.date_published, file: (v.files.find((f) => f.primary) || v.files[0] || {}).filename }));
}

async function mrDownload(versionId, opts) {
  if (!ID_RE.test(String(versionId))) throw new Error('Invalid version.');
  const v = await getJson(`https://api.modrinth.com/v2/version/${encodeURIComponent(versionId)}`, opts);
  const f = (v.files || []).find((x) => x.primary) || (v.files || [])[0];
  if (!f || !f.url) throw new Error('This version has no downloadable file.');
  const buf = await getBuffer(f.url, { ...opts, maxBytes: MAX_DOWNLOAD, timeout: 120000 });
  const want = f.hashes && f.hashes.sha512;
  if (!want) throw new Error('No checksum published for this file — refusing to install it.');
  if (hash('sha512', buf) !== want.toLowerCase()) throw new Error('Checksum mismatch — download discarded.');
  return { name: f.filename, buf, version: { id: v.id, number: v.version_number } };
}

module.exports = { paperVersions, paperBuild, paperDownload, mrSearch, mrVersions, mrDownload, getBuffer, checkUrl, LOADERS, PAPER_PROJECTS, HOSTS };
