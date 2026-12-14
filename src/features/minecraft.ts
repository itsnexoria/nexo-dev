// Minecraft server tools: SFTP/FTP file manager, RCON console + status ping, server.properties editor, Paper/Modrinth installer.
// Loaded after tools.ts; relies on its globals (state, switchRailView, FULL_WORKSPACES, PALETTE_COMMANDS, flashToast).
'use strict';
(function () {
  const $ = (sel: any, root = document) => root.querySelector(sel);
  const el = (tag: any, props: Record<string, any> = {}, ...kids: any[]) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else n.setAttribute(k, v);
    }
    for (const kid of kids.flat()) if (kid != null) n.append(kid);
    return n;
  };
  const P: any = (window as any).NexoMcProps;
  const T: any = (window as any).NexoMcTools;
  const api: any = () => window.nexo;
  const CUBE = '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z"/><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5"/>';
  const railIcon = (body: any) => `<svg class="rail-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

  const css = `
.mc-bar{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:12px}
.mc-bar select,.mc-bar input[type=text]{padding:7px 9px}
.mc-chip{font-size:11px;font-weight:700;padding:3px 8px;border-radius:999px;border:1px solid var(--border-strong);color:var(--text-muted)}
.mc-chip.on{color:var(--ok);border-color:var(--ok)}
.mc-tabs{display:flex;gap:2px;border-bottom:1px solid var(--border);margin-bottom:14px}
.mc-tab{background:none;border:0;border-bottom:2px solid transparent;padding:8px 14px;color:var(--text-dim);font-weight:600;cursor:pointer}
.mc-tab.active{color:var(--accent-a);border-bottom-color:var(--accent-a)}
.mc-pane{display:none;flex-direction:column;gap:10px;min-width:0}.mc-pane.active{display:flex}
.mc-path{flex:1;min-width:160px;font-family:var(--code-font);font-size:12.5px}
.mc-files td.mc-name{cursor:pointer;color:var(--text)}.mc-files td.mc-name:hover{color:var(--accent-a)}
.mc-files .mc-act{white-space:nowrap;text-align:right}
.mc-act button{margin-left:4px}
.mc-muted{color:var(--text-muted);font-size:11.5px}
.mc-warn{padding:8px 10px;border:1px solid var(--border-strong);border-radius:var(--radius-s);color:var(--text-dim);font-size:11.5px;background:var(--bg-2)}
.mc-console{height:300px;overflow:auto;white-space:pre-wrap;word-break:break-word;margin:0;padding:10px;border:1px solid var(--border-strong);border-radius:var(--radius-m);background:var(--bg-2);font-family:var(--code-font);font-size:12px}
.mc-console .warn{color:var(--warn,#e0a030)}.mc-console .cmd{color:var(--accent-a)}.mc-console .err{color:var(--danger)}
.mc-prop{display:grid;grid-template-columns:230px 1fr;gap:4px 14px;align-items:center;padding:5px 0;border-bottom:1px solid var(--border)}
.mc-prop label{font-family:var(--code-font);font-size:12px}.mc-prop .d{grid-column:2;color:var(--text-muted);font-size:11px}
.mc-prop input[type=text],.mc-prop input[type=number],.mc-prop select{padding:5px 8px;width:100%;max-width:420px}
.mc-prop.changed label::after{content:' •';color:var(--accent-a)}
.mc-card{display:flex;flex-direction:column;gap:6px;padding:12px;border:1px solid var(--border-strong);border-radius:var(--radius-m);background:var(--bg-2)}
.mc-hit{display:flex;justify-content:space-between;gap:10px;padding:8px 10px;border-radius:var(--radius-s);cursor:pointer}
.mc-hit:hover{background:var(--hover-bg)}.mc-hit.active{background:color-mix(in srgb,var(--accent-a) 14%,transparent)}
.mc-hit b{display:block}.mc-hit span{color:var(--text-muted);font-size:11.5px}
.mc-modal{position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center}
.mc-modal-box{width:min(900px,92vw);height:min(640px,86vh);display:flex;flex-direction:column;gap:8px;padding:14px;border-radius:var(--radius-m);background:var(--bg);border:1px solid var(--border-strong)}
.mc-modal-box textarea{flex:1;font-family:var(--code-font);font-size:12.5px;padding:10px;resize:none;white-space:pre;tab-size:2}
`;
  const st = el('style', { id: 'mc-style' }); st.textContent = css; document.head.append(st);

  function addWorkspace(id: any, label: any, title: any, icon: any, build: any) {
    const ws = el('div', { id: `workspace-${id}`, class: 'workspace' });
    $('#workspace-settings').after(ws);
    FULL_WORKSPACES[id] = `workspace-${id}`;
    const btn = el('button', { class: 'rail-btn', id: `rail-${id}`, 'data-view': id, title });
    btn.innerHTML = `<span class="rail-icon">${railIcon(icon)}</span><span class="rail-label">${label}</span>`;
    btn.addEventListener('click', () => switchRailView(id));
    $('#rail-settings').before(btn);
    build(ws);
  }

  const mc: any = { servers: [], id: '', connId: '', protocol: '', dir: '/', entries: [], props: null, hist: [], histPos: -1, hit: null, root: '/', home: '/', log: { timer: null, lines: [], offset: null, partial: '', busy: false } };
  const ui: any = {};
  const cur = () => mc.servers.find((s: any) => s.id === mc.id);
  const fmtSize = (n: number) => (n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : n < 1073741824 ? (n / 1048576).toFixed(1) + ' MB' : (n / 1073741824).toFixed(2) + ' GB');
  const fmtDate = (ms: number) => (ms ? new Date(ms).toLocaleString() : '');
  const join = (dir: string, name: string) => (dir === '/' ? '' : dir) + '/' + name;
  const parent = (dir: string) => dir.replace(/\/[^/]*$/, '') || '/';
  const rp = (name: string) => join(mc.root || '/', name);
  const note = (text: string) => { ui.status.textContent = text; };
  // Run an IPC call, toast failures, and drop the connection state if the server went away.
  async function call(p: Promise<any>) {
    const r = await p;
    if (!r.ok) {
      flashToast(r.error || 'Something went wrong.');
      if (/Connection lost|Not connected/.test(r.error || '')) { mc.connId = ''; paintConn(); }
    }
    return r;
  }
  const needConn = () => { if (!mc.connId) { flashToast('Connect to a server first.'); return false; } return true; };

  // ------------------------------------------------------------ servers
  async function loadServers(select?: string) {
    const r = await api().mcList();
    mc.servers = r.ok ? r.servers : [];
    if (select) mc.id = select;
    if (!cur()) mc.id = mc.servers[0] ? mc.servers[0].id : '';
    ui.select.replaceChildren(...mc.servers.map((s: any) => el('option', { value: s.id, text: `${s.name} (${s.protocol})` })), ...(mc.servers.length ? [] : [el('option', { value: '', text: 'No servers yet — add one →' })]));
    ui.select.value = mc.id;
    paintConn();
  }
  function paintConn() {
    const on = !!mc.connId;
    ui.chip.textContent = on ? `● Connected (${mc.protocol.toUpperCase()})${cur() && cur().readOnly ? ' · READ-ONLY' : ''}` : 'Not connected';
    ui.chip.classList.toggle('on', on);
    ui.connectBtn.textContent = on ? 'Disconnect' : 'Connect';
    ui.connectBtn.disabled = !mc.id;
    ui.editBtn.disabled = !mc.id;
    if (!on) { ui.rows.replaceChildren(); ui.path.value = ''; }
    if (ui.favSel) paintFavs();
    if (ui.macroBar) paintMacros();
  }
  // The "server folder": where server.properties, logs/, plugins/, whitelist.json … live. Defaults to the login folder.
  function setRoot(root: string) {
    mc.root = root || '/'; ui.rootIn.value = mc.root;
    ui.propPath.value = rp('server.properties'); ui.logPath.value = rp('logs/latest.log'); ui.jarDir.value = mc.root;
    ui.mrDir.value = rp(/Fabric|Forge|NeoForge|Quilt/.test(ui.mrLoader.value) ? 'mods' : 'plugins');
  }
  async function saveRoot() {
    const v = ui.rootIn.value.trim() || mc.home;
    if (!v.startsWith('/')) { flashToast('Use an absolute path such as /home/minecraft/server.'); return; }
    setRoot(v.replace(/\/+$/, '') || '/');
    if (cur() && v !== (cur().root || mc.home)) await saveMeta({ root: mc.root });
    loadDir(mc.root);
  }
  async function disconnect() { stopLog(); if (mc.connId) await api().mcClose(mc.connId); mc.connId = ''; paintConn(); }
  async function connect() {
    if (!mc.id) return;
    if (mc.connId) { await disconnect(); return; }
    note('Connecting…');
    const r = await call(api().mcOpen(mc.id));
    note('');
    if (!r.ok) return;
    mc.connId = r.connId; mc.protocol = r.protocol; mc.home = r.home || '/'; setRoot((cur() && cur().root) || mc.home);
    if (r.newHostKey) flashToast(`Trusted this host's key on first use: ${r.newHostKey}`);
    paintConn();
    await loadDir(mc.root);
  }

  function serverForm(existing?: any) {
    const e = existing || {};
    const f: any = {};
    const field = (label: string, input: any) => el('label', { class: 'db-field' }, el('span', { text: label }), input);
    f.name = el('input', { type: 'text', value: e.name || '', placeholder: 'My survival server' });
    f.protocol = el('select', {}, ...[['sftp', 'SFTP (SSH) — recommended'], ['ftps', 'FTPS (explicit TLS)'], ['ftps-implicit', 'FTPS (implicit TLS)'], ['ftp', 'FTP (unencrypted)']].map(([v, t]) => el('option', { value: v, text: t })));
    f.protocol.value = e.protocol || 'sftp';
    f.host = el('input', { type: 'text', value: e.host || '', placeholder: 'play.example.com', spellcheck: 'false' });
    f.port = el('input', { type: 'number', value: e.port || '', placeholder: 'default (SFTP 22, FTP 21)' });
    f.user = el('input', { type: 'text', value: e.user || '', spellcheck: 'false' });
    f.auth = el('select', {}, el('option', { value: 'password', text: 'Password' }), el('option', { value: 'key', text: 'SSH key file' }));
    f.auth.value = e.auth || 'password';
    f.password = el('input', { type: 'password', placeholder: e.hasPassword ? '•••••• (saved — leave blank to keep)' : '', autocomplete: 'off' });
    f.keyFile = e.keyFile || '';
    f.keyLabel = el('span', { class: 'mc-muted', text: f.keyFile || 'No key chosen' });
    f.keyBtn = el('button', { class: 'tbtn', text: 'Choose key…', onclick: async () => { const r = await api().mcPickKey(); if (r.ok && r.file) { f.keyFile = r.file; f.keyLabel.textContent = r.file; } } });
    f.selfSigned = el('input', { type: 'checkbox' }); f.selfSigned.checked = !!e.allowSelfSigned;
    f.mcHost = el('input', { type: 'text', value: e.mcHost || '', placeholder: 'same as host', spellcheck: 'false' });
    f.mcPort = el('input', { type: 'number', value: e.mcPort || '', placeholder: '25565' });
    f.rconPort = el('input', { type: 'number', value: e.rconPort || 25575 });
    f.rconPw = el('input', { type: 'password', placeholder: e.hasRcon ? '•••••• (saved — leave blank to keep)' : 'rcon.password from server.properties', autocomplete: 'off' });
    f.forget = el('input', { type: 'checkbox' });
    f.ro = el('input', { type: 'checkbox' }); f.ro.checked = !!e.readOnly;
    f.url = el('input', { type: 'text', placeholder: 'sftp://user@host:2022  or  ftp://user@host', spellcheck: 'false' });
    f.url.addEventListener('input', () => {
      const u = T.parseConnUrl(f.url.value); if (!u) return;
      f.protocol.value = u.protocol; f.host.value = u.host; f.port.value = u.port; if (u.user) f.user.value = u.user; sync();
    });
    const err = el('div', { class: 'db-error' });
    const keyRow = el('div', { class: 'db-field' }, el('span', { text: 'Private key' }), el('div', { class: 'db-form-actions' }, f.keyBtn, f.keyLabel));
    const warn = el('div', { class: 'mc-warn' });
    const sync = () => {
      const p = f.protocol.value, key = p === 'sftp' && f.auth.value === 'key';
      f.auth.parentElement.classList.toggle('hidden', p !== 'sftp');
      keyRow.classList.toggle('hidden', !key);
      selfRow.classList.toggle('hidden', p === 'sftp' || p === 'ftp');
      warn.textContent = p === 'ftp' ? 'Plain FTP sends your password and files unencrypted. Use it only if your host offers nothing else.' : p === 'sftp' ? 'Panel hosts (Pterodactyl etc.) usually use SFTP on port 2022 with a user like name.abcd1234.' : '';
      warn.classList.toggle('hidden', !warn.textContent);
    };
    const selfRow = el('label', { class: 'db-check' }, f.selfSigned, el('span', { text: 'Allow self-signed certificate (only if you trust this host)' }));
    f.protocol.addEventListener('change', sync); f.auth.addEventListener('change', sync);
    const form = el('div', { class: 'db-form', id: 'mc-form' },
      ...(e.id ? [] : [field('Quick connect (paste a link)', f.url)]), field('Name', f.name), field('Protocol', f.protocol), warn, field('Host', f.host), field('Port', f.port), field('User', f.user),
      field('Login method', f.auth), field('Password / key passphrase', f.password), keyRow, selfRow,
      el('label', { class: 'db-check' }, f.ro, el('span', { text: 'Read-only (production safety): block uploads, edits, deletes and changing RCON commands' })),
      el('div', { class: 'http-pane-title', text: 'GAME / CONSOLE (optional)' }),
      field('Game address (if different from host)', f.mcHost), field('Game port', f.mcPort), field('RCON port', f.rconPort), field('RCON password', f.rconPw),
      ...(e.hostKey ? [el('label', { class: 'db-check' }, f.forget, el('span', { text: `Forget saved host key (${e.hostKey}) — tick if the server was reinstalled` }))] : []),
      err,
      el('div', { class: 'db-form-actions' },
        el('button', { class: 'tbtn primary', text: 'Save', onclick: async () => {
          const profile = { id: e.id, name: f.name.value, protocol: f.protocol.value, host: f.host.value, port: f.port.value || undefined, user: f.user.value, auth: f.auth.value, keyFile: f.keyFile, allowSelfSigned: f.selfSigned.checked, mcHost: f.mcHost.value, mcPort: f.mcPort.value || undefined, rconPort: f.rconPort.value, readOnly: f.ro.checked };
          const r = await api().mcSave(profile, { password: f.password.value || undefined, rconPassword: f.rconPw.value || undefined, forgetHostKey: f.forget.checked });
          if (!r.ok) { err.textContent = r.error; return; }
          form.remove(); await loadServers(r.id);
        } }),
        el('button', { class: 'tbtn', text: 'Cancel', onclick: () => form.remove() }),
        ...(e.id ? [el('button', { class: 'tbtn', text: 'Delete server', onclick: async () => { if (!confirm(`Delete "${e.name}" from Nexo Dev? (Nothing is deleted on the server.)`)) return; if (mc.connId) await disconnect(); await api().mcDelete(e.id); form.remove(); await loadServers(); } })] : [])));
    sync();
    return form;
  }
  function showForm(existing?: any) { $('#mc-form')?.remove(); ui.formHost.prepend(serverForm(existing)); }

  // ------------------------------------------------------------ files
  async function loadDir(dir: string) {
    if (!needConn()) return;
    note('Loading…');
    const r = await call(api().mcLs(mc.connId, dir));
    note('');
    if (!r.ok) return;
    mc.dir = r.dir; mc.entries = r.entries; ui.path.value = r.dir; paintFavs();
    const rows: any[] = [];
    if (r.dir !== '/') rows.push(el('tr', {}, el('td', { class: 'mc-name', colspan: '4', text: '📁 ..', onclick: () => loadDir(parent(r.dir)) })));
    for (const en of r.entries) {
      const full = join(r.dir, en.name);
      const btn = (t: string, title: string, fn: any) => el('button', { class: 'git-section-action', text: t, title, onclick: fn });
      rows.push(el('tr', {},
        el('td', { class: 'mc-name', title: full, text: (en.type === 'dir' ? '📁 ' : '📄 ') + en.name + (en.link ? ' →' : ''), onclick: () => (en.type === 'dir' ? loadDir(full) : editFile(full, en.size)) }),
        el('td', { text: en.type === 'dir' ? '' : fmtSize(en.size) }), el('td', { class: 'mc-muted', text: fmtDate(en.mtime) }),
        el('td', { class: 'mc-act' },
          ...(en.type === 'file' ? [btn('Edit', 'Edit as text', () => editFile(full, en.size))] : []),
          btn('Download', 'Download…', () => download(full)),
          ...(state.projectRoot ? [btn('→ Project', 'Download into the open project folder', () => download(full, state.projectRoot || undefined))] : []),
          btn('Rename', 'Rename or move', () => rename(full, en.name)), btn('Delete', 'Delete', () => remove(full, en)))));
    }
    if (!r.entries.length) rows.push(el('tr', {}, el('td', { class: 'db-note', colspan: '4', text: 'This folder is empty.' })));
    ui.rows.replaceChildren(...rows);
  }
  async function download(full: string, localDir?: string) {
    if (!needConn()) return;
    note('Downloading…');
    const r = await call(api().mcDownload(mc.connId, full, localDir));
    note('');
    if (r.ok && !r.canceled) flashToast(`Downloaded to ${r.dest}`);
  }
  async function upload(kind: string) {
    if (!needConn()) return;
    note('Uploading…');
    const r = await call(api().mcUploadPick(mc.connId, mc.dir, kind));
    note('');
    if (r.ok && !r.canceled) { flashToast(`Uploaded ${r.count} item${r.count === 1 ? '' : 's'}.`); loadDir(mc.dir); }
  }
  async function rename(full: string, name: string) {
    const to = prompt('New name, or a full path to move it:', name);
    if (!to || to === name) return;
    const dest = to.startsWith('/') ? to : join(mc.dir, to);
    if ((await call(api().mcRename(mc.connId, full, dest))).ok) loadDir(mc.dir);
  }
  async function remove(full: string, en: any) {
    const trash = ui.trash.checked && !full.includes('/.nexo-trash');
    if (!confirm(trash ? `Move "${en.name}" to the .nexo-trash folder in your login directory? (You can restore it from there.)` : en.type === 'dir' ? `Delete the folder "${en.name}" and EVERYTHING inside it on the server? This cannot be undone.` : `Delete "${en.name}" on the server? This cannot be undone.`)) return;
    note('Deleting…');
    const r = await call(api().mcRm(mc.connId, full, trash));
    note('');
    if (r.ok) { if (r.trashed) flashToast('Moved to ' + r.trashed); loadDir(mc.dir); }
  }
  async function newFolder() {
    if (!needConn()) return;
    const name = prompt('New folder name:');
    if (name && /^[^/\\]+$/.test(name) && (await call(api().mcMkdir(mc.connId, join(mc.dir, name)))).ok) loadDir(mc.dir);
  }
  async function newFile() {
    if (!needConn()) return;
    const name = prompt('New file name:');
    if (name && /^[^/\\]+$/.test(name) && (await call(api().mcWrite(mc.connId, join(mc.dir, name), ''))).ok) { await loadDir(mc.dir); editFile(join(mc.dir, name), 0); }
  }
  async function editFile(full: string, size: number) {
    if (size > 1048576) { flashToast('Too large to edit here — download it instead.'); return; }
    note('Opening…');
    const r = await call(api().mcRead(mc.connId, full));
    note('');
    if (!r.ok) return;
    const ta = el('textarea', { spellcheck: 'false' }); ta.value = r.text;
    let saved = r.text;
    const msg = el('span', { class: 'mc-muted' });
    const close = () => { if (ta.value !== saved && !confirm('Discard unsaved changes?')) return; modal.remove(); document.removeEventListener('keydown', onKey, true); };
    const save = async () => {
      const w = await call(api().mcWrite(mc.connId, full, ta.value));
      if (w.ok) { saved = ta.value; msg.textContent = 'Saved ' + new Date().toLocaleTimeString(); }
    };
    const onKey = (ev: any) => { if (ev.ctrlKey && ev.key.toLowerCase() === 's') { ev.preventDefault(); ev.stopPropagation(); save(); } else if (ev.key === 'Escape') { ev.stopPropagation(); close(); } };
    document.addEventListener('keydown', onKey, true);
    const modal = el('div', { class: 'mc-modal' }, el('div', { class: 'mc-modal-box' },
      el('div', { class: 'http-bar' }, el('strong', { text: full, class: 'db-file' }), el('span', { class: 'db-spacer' }), msg,
        el('button', { class: 'tbtn primary', text: 'Save (Ctrl+S)', onclick: save }), el('button', { class: 'tbtn', text: 'Close', onclick: close })), ta));
    document.body.append(modal);
    ta.focus();
  }

  // ------------------------------------------------------------ server.properties
  const propsPath = () => (ui.propSrc.value === 'local' ? (state.projectRoot ? state.projectRoot + '/server.properties' : '') : ui.propPath.value.trim() || '/server.properties');
  async function propsLoad() {
    let text: string | undefined;
    if (ui.propSrc.value === 'local') {
      if (!state.projectRoot) { flashToast('Open a folder first.'); return; }
      const r = await api().readFile(propsPath());
      if (!r.ok) { flashToast(r.error || 'Could not read server.properties in the project folder.'); return; }
      text = r.content;
    } else {
      if (!needConn()) return;
      const r = await call(api().mcRead(mc.connId, propsPath()));
      if (!r.ok) return;
      text = r.text;
    }
    mc.props = { text, changes: {} };
    propsRender();
  }
  function propsRender() {
    const pr = mc.props;
    if (!pr) return;
    const q = ui.propFilter.value.trim().toLowerCase();
    const doc = P.parse(pr.text);
    const keys: string[] = [];
    for (const l of doc.lines) if (l.key !== undefined && !keys.includes(l.key)) keys.push(l.key);
    for (const k of Object.keys(pr.changes)) if (!keys.includes(k)) keys.push(k);
    const rows: any[] = [];
    for (const key of keys) {
      if (pr.changes[key] === null) continue;
      if (q && !key.toLowerCase().includes(q) && !(P.KNOWN[key] && P.KNOWN[key].d.toLowerCase().includes(q))) continue;
      const known = P.KNOWN[key] || { t: 'str', d: '' };
      const orig = doc.get(key);
      const val = key in pr.changes ? pr.changes[key] : orig;
      const set = (v: string) => { if (v === orig) delete pr.changes[key]; else pr.changes[key] = v; row.classList.toggle('changed', key in pr.changes); paintPropsDirty(); };
      let input: any;
      if (known.t === 'bool') { input = el('input', { type: 'checkbox' }); input.checked = val === 'true'; input.addEventListener('change', () => set(input.checked ? 'true' : 'false')); }
      else if (known.t === 'enum') { const opts = known.o.includes(val) ? known.o : [val, ...known.o]; input = el('select', {}, ...opts.map((o: string) => el('option', { value: o, text: o }))); input.value = val; input.addEventListener('change', () => set(input.value)); }
      else { input = el('input', { type: known.t === 'int' ? 'number' : 'text', spellcheck: 'false' }); input.value = val ?? ''; input.addEventListener('input', () => set(input.value)); }
      const row: any = el('div', { class: 'mc-prop' + (key in pr.changes ? ' changed' : '') }, el('label', { text: key }),
        el('div', { class: 'db-form-actions' }, input, el('button', { class: 'git-section-action danger', title: 'Remove this setting', text: '✕', onclick: () => { if (orig === undefined) delete pr.changes[key]; else pr.changes[key] = null; propsRender(); paintPropsDirty(); } })),
        ...(known.d ? [el('div', { class: 'd', text: known.d })] : []));
      rows.push(row);
    }
    ui.propRows.replaceChildren(...(rows.length ? rows : [el('div', { class: 'db-note', text: 'No matching settings.' })]));
    const missing = Object.keys(P.KNOWN).filter((k) => !keys.includes(k));
    ui.propAdd.replaceChildren(el('option', { value: '', text: 'Add a setting…' }), ...missing.map((k) => el('option', { value: k, text: k })), el('option', { value: '__custom', text: 'Custom key…' }));
    paintPropsDirty();
  }
  function paintPropsDirty() { const n = mc.props ? Object.keys(mc.props.changes).length : 0; ui.propSave.disabled = !n; ui.propSave.textContent = n ? `Save ${n} change${n === 1 ? '' : 's'}` : 'Save'; }
  async function propsSave() {
    const pr = mc.props;
    if (!pr || !Object.keys(pr.changes).length) return;
    const next = P.apply(pr.text, pr.changes);
    let ok: boolean;
    if (ui.propSrc.value === 'local') ok = (await api().writeFile(propsPath(), next)).ok;
    else ok = (await call(api().mcWrite(mc.connId, propsPath(), next))).ok;
    if (ok) { mc.props = { text: next, changes: {} }; propsRender(); flashToast('server.properties saved. Restart the server for most changes to apply.'); }
    else flashToast('Could not save server.properties.');
  }

  // ------------------------------------------------------------ console + status
  function logLine(text: string, cls = '') {
    const line = el('div', { class: cls, text });
    ui.out.append(line);
    while (ui.out.childNodes.length > 1500) ui.out.firstChild.remove();
    ui.out.scrollTop = ui.out.scrollHeight;
  }
  async function sendRcon(cmd: string) {
    cmd = cmd.trim().replace(/^\//, '');
    if (!cmd) return;
    if (!mc.id) { flashToast('Add a server first.'); return; }
    logLine('> ' + cmd, 'cmd');
    mc.hist.push(cmd); mc.histPos = mc.hist.length;
    const r = await api().mcRcon(mc.id, cmd);
    if (!r.ok) logLine(r.error, 'err'); else logLine(r.output || '(no output)');
  }
  async function pingServer() {
    if (!mc.id) { flashToast('Add a server first.'); return; }
    ui.statusBox.textContent = 'Pinging…';
    const r = await api().mcStatus(mc.id);
    if (!r.ok) { ui.statusBox.textContent = '● Offline — ' + r.error; return; }
    const s = r.status;
    ui.statusBox.textContent = `● Online  ${s.host}:${s.port}\n${s.motd}\nVersion: ${s.version}   Players: ${s.players.online}/${s.players.max}${s.latency != null ? `   Latency: ${s.latency} ms` : ''}${s.players.sample.length ? '\nOnline: ' + s.players.sample.join(', ') : ''}`;
  }

  // ------------------------------------------------------------ jars / plugins / mods
  const dest = () => (mc.connId ? { connId: mc.connId } : undefined);
  async function jarVersions() {
    ui.jarVer.replaceChildren(el('option', { text: 'Loading…' }));
    const r = await call(api().mcPaperVersions(ui.jarProject.value));
    ui.jarVer.replaceChildren(...(r.ok ? r.versions : []).map((v: string) => el('option', { value: v, text: v })));
    if (r.ok) jarInfo();
  }
  async function jarInfo() {
    if (!ui.jarVer.value) return;
    ui.jarInfo.textContent = 'Looking up the latest build…';
    const r = await api().mcPaperBuild(ui.jarProject.value, ui.jarVer.value);
    mc.jar = r.ok ? r.build : null;
    ui.jarInfo.textContent = r.ok ? `${r.build.name} — build ${r.build.build} (${r.build.channel.toLowerCase()}), ${fmtSize(r.build.size || 0)}${r.build.channel !== 'STABLE' ? '  ⚠ no stable build yet' : ''}` : r.error;
  }
  async function jarInstall(remote: boolean) {
    if (!mc.jar) return;
    if (remote) {
      if (!needConn()) return;
      const name = ui.jarName.value.trim() || 'server.jar';
      if (!confirm(`Install ${mc.jar.name} as ${name} in ${ui.jarDir.value || '/'} on the server? An existing file with that name will be replaced.`)) return;
    }
    ui.jarInfo.textContent = 'Downloading and verifying…';
    const r = await call(api().mcPaperInstall(ui.jarProject.value, ui.jarVer.value, remote ? { connId: mc.connId, dir: ui.jarDir.value || '/', rename: ui.jarName.value.trim() || 'server.jar' } : undefined));
    await jarInfo();
    if (r.ok && !r.canceled) { flashToast(r.installed ? `Installed ${r.installed}` : `Saved ${r.saved}`); if (r.installed && mc.connId) loadDir(mc.dir); }
  }
  async function mrSearch() {
    ui.mrOut.replaceChildren(el('div', { class: 'db-note', text: 'Searching…' }));
    const r = await call(api().mcMrSearch({ query: ui.mrQuery.value.trim(), loader: ui.mrLoader.value, gameVersion: ui.mrGame.value.trim() || undefined }));
    if (!r.ok) { ui.mrOut.replaceChildren(); return; }
    ui.mrOut.replaceChildren(...(r.hits.length ? r.hits.map((h: any) => el('div', { class: 'mc-hit', onclick: (ev: any) => mrPick(h, ev.currentTarget) },
      el('div', {}, el('b', { text: h.title }), el('span', { text: h.description })), el('span', { text: `${h.downloads.toLocaleString()} ↓` }))) : [el('div', { class: 'db-note', text: 'No results.' })]));
  }
  async function mrPick(hit: any, node: any) {
    for (const n of ui.mrOut.querySelectorAll('.mc-hit')) n.classList.remove('active');
    node.classList.add('active');
    mc.hit = hit;
    ui.mrVers.replaceChildren(el('div', { class: 'db-note', text: 'Loading versions…' }));
    const r = await call(api().mcMrVersions(hit.id, { loader: ui.mrLoader.value, gameVersion: ui.mrGame.value.trim() || undefined }));
    if (!r.ok) { ui.mrVers.replaceChildren(); return; }
    ui.mrDir.value = rp(/Fabric|Forge|NeoForge|Quilt/.test(ui.mrLoader.value) ? 'mods' : 'plugins');
    ui.mrVers.replaceChildren(el('div', { class: 'http-pane-title', text: hit.title.toUpperCase() + ' — VERSIONS' }), ...(r.versions.length ? r.versions.map((v: any) => el('div', { class: 'mc-hit' },
      el('div', {}, el('b', { text: `${v.number}${v.channel !== 'release' ? ' (' + v.channel + ')' : ''}` }), el('span', { text: `${v.gameVersions.slice(-4).join(', ')} · ${v.file || ''}` })),
      el('div', { class: 'db-form-actions' },
        el('button', { class: 'tbtn primary', text: 'Install to server', onclick: () => mrInstall(v, true) }), el('button', { class: 'tbtn', text: 'Download…', onclick: () => mrInstall(v, false) })))) : [el('div', { class: 'db-note', text: 'No compatible versions for this loader / Minecraft version.' })]));
  }
  async function mrInstall(v: any, remote: boolean) {
    if (remote && !needConn()) return;
    note('Downloading and verifying…');
    const r = await call(api().mcMrInstall(v.id, remote ? { connId: mc.connId, dir: ui.mrDir.value || '/plugins' } : undefined));
    note('');
    if (r.ok && !r.canceled) { flashToast(r.installed ? `Installed ${r.installed} — restart or reload the server to load it.` : `Saved ${r.saved}`); if (r.installed) loadDir(mc.dir); }
  }


  // ------------------------------------------------------------ favourites, search, import/export
  async function saveMeta(meta: any) { const r = await call(api().mcMeta(mc.id, meta)); if (r.ok) await loadServers(mc.id); return r.ok; }
  function paintFavs() {
    const favs: string[] = (cur() && cur().favorites) || [];
    ui.favSel.replaceChildren(el('option', { value: '', text: '★ Favourites' }), ...favs.map((f) => el('option', { value: f, text: f })));
    ui.favBtn.textContent = favs.includes(mc.dir) ? '★' : '☆';
  }
  async function toggleFav() {
    if (!cur()) return;
    const favs: string[] = (cur().favorites || []).slice();
    const i = favs.indexOf(mc.dir);
    if (i >= 0) favs.splice(i, 1); else favs.push(mc.dir);
    if (await saveMeta({ favorites: favs })) paintFavs();
  }
  async function findFiles() {
    if (!needConn()) return;
    const q = ui.findQ.value.trim();
    if (!q) { ui.findOut.replaceChildren(); return; }
    note('Searching…');
    const r = await call(api().mcFind(mc.connId, mc.dir, q));
    note('');
    if (!r.ok) return;
    ui.findOut.replaceChildren(el('div', { class: 'http-pane-title', text: `${r.results.length}${r.truncated ? '+' : ''} MATCHES UNDER ${mc.dir}` }),
      ...r.results.map((x: any) => el('div', { class: 'mc-hit', title: x.path, onclick: () => (x.type === 'dir' ? loadDir(x.path) : loadDir(x.path.replace(/\/[^/]*$/, '') || '/')) }, el('div', {}, el('b', { text: (x.type === 'dir' ? '📁 ' : '📄 ') + x.path })), el('span', { text: x.type === 'dir' ? '' : fmtSize(x.size) }))),
      el('button', { class: 'tbtn', text: 'Clear results', onclick: () => ui.findOut.replaceChildren() }));
  }
  async function emptyTrash() {
    if (!needConn() || !confirm('Permanently delete everything in the .nexo-trash folder on the server?')) return;
    if ((await call(api().mcTrashEmpty(mc.connId))).ok) { flashToast('Trash emptied.'); loadDir(mc.dir); }
  }
  async function exportServers() { const r = await call(api().mcExport()); if (r.ok && !r.canceled) flashToast(`Exported ${r.count} server(s) to ${r.file} — passwords are never exported.`); }
  async function importServers() { const r = await call(api().mcImport()); if (r.ok && !r.canceled) { flashToast(`Imported ${r.imported} server(s)${r.skipped ? `, skipped ${r.skipped} invalid` : ''}. Enter passwords under Edit server.`); await loadServers(); } }

  // ------------------------------------------------------------ macros + backup (console tab)
  function paintMacros() {
    const macros: string[] = (cur() && cur().macros) || [];
    ui.macroBar.replaceChildren(el('span', { class: 'mc-muted', text: 'Macros:' }), ...macros.map((m) => el('span', { class: 'db-form-actions' },
      el('button', { class: 'tbtn', text: m.length > 28 ? m.slice(0, 28) + '…' : m, title: m, onclick: () => sendRcon(m) }),
      el('button', { class: 'git-section-action danger', text: '✕', title: 'Remove macro', onclick: () => saveMeta({ macros: macros.filter((x) => x !== m) }) }))),
      el('button', { class: 'tbtn', text: '+ Macro', onclick: () => { const m = (prompt('Command to save as a macro (without the leading /):') || '').trim().replace(/^\//, ''); if (m && cur()) saveMeta({ macros: [...macros, m] }); } }));
  }
  async function backupWorld() {
    if (!needConn()) return;
    const world = prompt('World folder on the server to back up:', rp('world'));
    if (!world) return;
    note('Backing up…');
    const r = await call(api().mcBackup(mc.id, mc.connId, world));
    note('');
    if (r.ok && !r.canceled) flashToast(`Backup saved to ${r.dest}${r.rcon ? '' : ' (RCON not set up: the world was not flushed first, so it may be slightly inconsistent)'}`);
  }

  // ------------------------------------------------------------ players (whitelist / ops / bans)
  const PLAYER_FILES: any = { whitelist: ['whitelist.json', 'whitelist add', 'whitelist remove'], ops: ['ops.json', 'op', 'deop'], bans: ['banned-players.json', 'ban', 'pardon'] };
  async function playersLoad() {
    if (!needConn()) return;
    for (const [kind, [file, , rm]] of Object.entries(PLAYER_FILES) as any) {
      const r = await api().mcRead(mc.connId, rp(file));
      let list: any[] = [];
      if (r.ok) { try { list = JSON.parse(r.text); } catch { list = []; } }
      const box = ui.plBox[kind];
      box.replaceChildren(...(list.length ? list.map((p: any) => el('div', { class: 'mc-hit' }, el('div', {}, el('b', { text: p.name || p.uuid }), el('span', { text: kind === 'bans' ? p.reason || '' : kind === 'ops' ? 'level ' + p.level : '' })),
        el('button', { class: 'git-section-action danger', text: 'Remove', onclick: () => plCmd(`${rm} ${p.name}`) }))) : [el('div', { class: 'db-note', text: r.ok ? 'Empty.' : 'File not found (the server creates it on first use).' })]));
    }
  }
  async function plCmd(cmd: string) {
    const r = await api().mcRcon(mc.id, cmd);
    flashToast(r.ok ? (r.output || 'Done.').slice(0, 140) : r.error);
    if (r.ok) setTimeout(playersLoad, 700);
  }
  function plAdd() {
    const name = ui.plName.value.trim();
    if (!T.validPlayer(name)) { flashToast('Enter a valid player name (letters, digits, underscore; max 16).'); return; }
    const kind = ui.plKind.value;
    plCmd(`${PLAYER_FILES[kind][1]} ${name}${kind === 'bans' && ui.plReason.value.trim() ? ' ' + ui.plReason.value.trim().replace(/[\r\n]+/g, ' ') : ''}`);
    ui.plName.value = ''; ui.plReason.value = '';
  }
  async function playersOnline() {
    const r = await api().mcStatus(mc.id);
    ui.plOnline.textContent = r.ok ? `${r.status.players.online}/${r.status.players.max} online${r.status.players.sample.length ? ': ' + r.status.players.sample.join(', ') : ''}` : r.error;
  }

  // ------------------------------------------------------------ logs (live tail + audit)
  const LOG_CAP = 3000;
  function logClass(l: string) { return /\/(ERROR|FATAL)\]|Exception|\bat [\w.$]+\(/.test(l) ? 'err' : /\/WARN\]/.test(l) ? 'warn' : /joined the game|left the game/.test(l) ? 'cmd' : ''; }
  function renderLog() {
    const q = ui.logFilter.value.trim().toLowerCase();
    const shown = mc.log.lines.filter((l: string) => !q || l.toLowerCase().includes(q)).slice(-600);
    const stick = ui.logOut.scrollTop + ui.logOut.clientHeight >= ui.logOut.scrollHeight - 20;
    ui.logOut.replaceChildren(...shown.map((l: string) => el('div', { class: logClass(l), text: l })));
    if (stick) ui.logOut.scrollTop = ui.logOut.scrollHeight;
  }
  async function pollLog() {
    if (!mc.connId || mc.log.busy) return;
    mc.log.busy = true;
    const r = await api().mcTail(mc.connId, ui.logPath.value.trim() || '/logs/latest.log', mc.log.offset);
    mc.log.busy = false;
    if (!r.ok) { flashToast(r.error); stopLog(); return; }
    if (r.reset) mc.log.lines.push('--- log rotated ---');
    mc.log.offset = r.offset;
    if (r.text) { const parts = (mc.log.partial + r.text).split(/\r?\n/); mc.log.partial = parts.pop(); mc.log.lines.push(...parts); if (mc.log.lines.length > LOG_CAP) mc.log.lines.splice(0, mc.log.lines.length - LOG_CAP); renderLog(); }
  }
  function startLog() {
    if (!needConn()) return;
    stopLog(); mc.log = { offset: null, lines: [], partial: '', timer: null, busy: false };
    ui.logToggle.textContent = '⏸ Stop'; pollLog(); mc.log.timer = setInterval(pollLog, 2500);
  }
  function stopLog() { if (mc.log && mc.log.timer) { clearInterval(mc.log.timer); mc.log.timer = null; } if (ui.logToggle) ui.logToggle.textContent = '▶ Live tail'; }
  async function auditLoad() {
    const r = await call(api().mcAudit());
    if (!r.ok) return;
    ui.auditRows.replaceChildren(...(r.entries.length ? r.entries.map((e: any) => el('tr', {}, el('td', { class: 'mc-muted', text: new Date(e.t).toLocaleString() }), el('td', { text: e.server }), el('td', { text: e.op }), el('td', { text: e.target + (e.extra ? '  ' + e.extra : ''), title: e.target })))
      : [el('tr', {}, el('td', { class: 'db-note', colspan: '4', text: 'Nothing recorded yet.' }))]));
  }

  // ------------------------------------------------------------ generators (MOTD, presets, start script)
  function motdPreview() {
    const lines = T.parseMotd(ui.motdIn.value);
    ui.motdOut.replaceChildren(...lines.map((segs: any[]) => el('div', {}, ...segs.map((s) => { const sp = el('span', { text: s.text }); sp.style.color = s.color || '#aaaaaa'; if (s.bold) sp.style.fontWeight = '700'; if (s.italic) sp.style.fontStyle = 'italic'; sp.style.textDecoration = [s.underline ? 'underline' : '', s.strike ? 'line-through' : ''].join(' ').trim() || 'none'; return sp; }))));
  }
  function needProps() { if (!mc.props) { flashToast('Open the server.properties tab and press Load first.'); return false; } return true; }
  function applyMotd() {
    if (!needProps()) return;
    mc.props.changes['motd'] = T.motdToProperty(ui.motdIn.value);
    propsRender(); flashToast('MOTD staged — press Save in the server.properties tab.');
  }
  function applyPreset() {
    if (!needProps()) return;
    const preset = T.PRESETS[ui.presetSel.value]; if (!preset) return;
    const doc = P.parse(mc.props.text);
    for (const [k, v] of Object.entries(preset)) { if (doc.get(k) === v) delete mc.props.changes[k]; else mc.props.changes[k] = v; }
    propsRender(); flashToast(`"${ui.presetSel.value}" staged (${Object.keys(preset).length} settings) — review, then Save.`);
  }
  const genScript = () => { try { ui.scriptOut.value = T.startScript({ platform: ui.scPlat.value, ramGb: ui.scRam.value, jar: ui.scJar.value.trim(), aikar: ui.scAikar.checked, restart: ui.scRestart.checked }); } catch (e: any) { ui.scriptOut.value = ''; flashToast(e.message); } };
  async function uploadGenerated(name: string, text: string) {
    if (!needConn() || !text) return;
    const dir = mc.dir;
    if (!confirm(`Write ${name} into ${dir} on the server? An existing file will be replaced.`)) return;
    if ((await call(api().mcWrite(mc.connId, (dir === '/' ? '' : dir) + '/' + name, text))).ok) { flashToast(`Wrote ${name}.` + (name.endsWith('.sh') ? ' Make it executable (chmod +x) in your panel or SSH.' : '')); loadDir(dir); }
  }
  async function copyText(text: string) { try { await navigator.clipboard.writeText(text); flashToast('Copied.'); } catch { flashToast('Could not access the clipboard.'); } }

  // ------------------------------------------------------------ layout
  addWorkspace('minecraft', 'Minecraft', 'Minecraft Server Tools', CUBE, (ws: any) => {
    ui.select = el('select', { id: 'mc-server', onchange: async () => { if (mc.connId) await disconnect(); mc.id = ui.select.value; mc.props = null; paintConn(); } });
    ui.chip = el('span', { class: 'mc-chip', id: 'mc-chip', text: 'Not connected' });
    ui.connectBtn = el('button', { class: 'tbtn primary', id: 'mc-connect', text: 'Connect', onclick: connect });
    ui.editBtn = el('button', { class: 'tbtn', id: 'mc-edit', text: 'Edit server', onclick: () => cur() && showForm(cur()) });
    ui.status = el('span', { class: 'mc-muted', id: 'mc-status' });
    ui.formHost = el('div', {});
    ui.rootIn = el('input', { type: 'text', id: 'mc-root', class: 'mc-path', style: 'flex:0 1 260px;min-width:140px', title: 'Server folder: where server.properties, logs/ and plugins/ live', placeholder: 'Server folder (after connecting)', spellcheck: 'false' });
    ui.rootIn.addEventListener('keydown', (e: any) => { if (e.key === 'Enter') saveRoot(); });
    const bar = el('div', { class: 'mc-bar' }, ui.select, ui.connectBtn, ui.chip, el('button', { class: 'tbtn', id: 'mc-new', text: '+ Server…', onclick: () => showForm() }), ui.editBtn,
      el('button', { class: 'tbtn', text: 'Server folder ↵', title: 'Use the typed folder as this server’s folder and open it', onclick: saveRoot }), ui.rootIn,
      el('button', { class: 'tbtn', text: 'Import', title: 'Import servers (no passwords)', onclick: importServers }), el('button', { class: 'tbtn', text: 'Export', title: 'Export servers (no passwords)', onclick: exportServers }), el('span', { class: 'db-spacer' }), ui.status);

    // files
    ui.path = el('input', { type: 'text', class: 'mc-path', id: 'mc-path', spellcheck: 'false', placeholder: '/' });
    ui.path.addEventListener('keydown', (e: any) => { if (e.key === 'Enter') loadDir(ui.path.value.trim() || '/'); });
    ui.rows = el('tbody', {});
    const files = el('div', { class: 'mc-pane active', id: 'mc-pane-files' },
      el('div', { class: 'mc-bar' }, el('button', { class: 'tbtn', text: '↑', title: 'Parent folder', onclick: () => loadDir(parent(mc.dir)) }), ui.path,
        el('button', { class: 'tbtn', text: 'Go', onclick: () => loadDir(ui.path.value.trim() || '/') }), el('button', { class: 'tbtn', text: '⟳', title: 'Refresh', onclick: () => loadDir(mc.dir) }),
        el('button', { class: 'tbtn primary', text: '⬆ Upload files…', onclick: () => upload('files') }), el('button', { class: 'tbtn', text: '⬆ Upload folder…', onclick: () => upload('folder') }),
        el('button', { class: 'tbtn', text: '+ Folder', onclick: newFolder }), el('button', { class: 'tbtn', text: '+ File', onclick: newFile })),
      el('table', { class: 'db-grid mc-files' }, el('thead', {}, el('tr', {}, el('th', { text: 'Name' }), el('th', { text: 'Size' }), el('th', { text: 'Modified' }), el('th', { text: '' }))), ui.rows));

    ui.favSel = el('select', { onchange: () => { if (ui.favSel.value) loadDir(ui.favSel.value); } });
    ui.favBtn = el('button', { class: 'tbtn', text: '☆', title: 'Add / remove this folder from favourites', onclick: toggleFav });
    ui.findQ = el('input', { type: 'search', placeholder: 'Find file or folder by name (searches subfolders)…', class: 'mc-path' });
    ui.findQ.addEventListener('keydown', (e: any) => { if (e.key === 'Enter') findFiles(); });
    ui.trash = el('input', { type: 'checkbox', id: 'mc-trash' }); ui.trash.checked = true;
    ui.findOut = el('div', {});
    files.insertBefore(el('div', { class: 'mc-bar' }, ui.favBtn, ui.favSel, ui.findQ, el('button', { class: 'tbtn', text: 'Find', onclick: findFiles }),
      el('label', { class: 'db-check' }, ui.trash, el('span', { text: 'Deletes go to /.nexo-trash' })), el('button', { class: 'tbtn', text: 'Empty trash', onclick: emptyTrash })), files.querySelector('table'));
    files.insertBefore(ui.findOut, files.querySelector('table'));

    // properties
    ui.propSrc = el('select', { id: 'mc-prop-src' }, el('option', { value: 'remote', text: 'On the server' }), el('option', { value: 'local', text: 'In the open project folder' }));
    ui.propPath = el('input', { type: 'text', value: '/server.properties', class: 'mc-path', spellcheck: 'false' });
    ui.propSrc.addEventListener('change', () => ui.propPath.classList.toggle('hidden', ui.propSrc.value === 'local'));
    ui.propFilter = el('input', { type: 'search', placeholder: 'Filter settings…', oninput: propsRender });
    ui.propAdd = el('select', { onchange: () => {
      const k = ui.propAdd.value; ui.propAdd.value = '';
      if (!k || !mc.props) return;
      const key = k === '__custom' ? (prompt('Setting name (e.g. my.custom-key):') || '').trim() : k;
      if (!key || /[\s=:#!\\]/.test(key)) return;
      const known = P.KNOWN[key];
      mc.props.changes[key] = known && known.t === 'bool' ? 'false' : known && known.t === 'enum' ? known.o[0] : '';
      ui.propFilter.value = ''; propsRender();
    } });
    ui.propSave = el('button', { class: 'tbtn primary', id: 'mc-prop-save', text: 'Save', disabled: 'true', onclick: propsSave });
    ui.propRows = el('div', {});
    const props = el('div', { class: 'mc-pane', id: 'mc-pane-props' },
      el('div', { class: 'mc-bar' }, ui.propSrc, ui.propPath, el('button', { class: 'tbtn', id: 'mc-prop-load', text: 'Load', onclick: propsLoad }), ui.propFilter, ui.propAdd, el('span', { class: 'db-spacer' }), ui.propSave),
      el('div', { class: 'mc-muted', text: 'Only the settings you change are rewritten; comments and everything else stay as they are.' }), ui.propRows);

    // console
    ui.statusBox = el('pre', { class: 'mc-console', id: 'mc-statusbox', style: 'height:auto;min-height:60px', text: 'Press Ping to check whether the server is online.' });
    ui.out = el('div', { class: 'mc-console', id: 'mc-out' });
    ui.cmd = el('input', { type: 'text', class: 'mc-path', id: 'mc-cmd', spellcheck: 'false', placeholder: 'Command (e.g. list, say hello, whitelist add Steve)  — Enter to send' });
    ui.cmd.addEventListener('keydown', (e: any) => {
      if (e.key === 'Enter') { sendRcon(ui.cmd.value); ui.cmd.value = ''; }
      else if (e.key === 'ArrowUp' && mc.hist.length) { mc.histPos = Math.max(0, mc.histPos - 1); ui.cmd.value = mc.hist[mc.histPos]; e.preventDefault(); }
      else if (e.key === 'ArrowDown' && mc.hist.length) { mc.histPos = Math.min(mc.hist.length, mc.histPos + 1); ui.cmd.value = mc.hist[mc.histPos] || ''; e.preventDefault(); }
    });
    const quick = (label: string, cmd: string, confirmMsg?: string) => el('button', { class: 'tbtn', text: label, onclick: () => { if (!confirmMsg || confirm(confirmMsg)) sendRcon(cmd); } });
    const consoleTab = el('div', { class: 'mc-pane', id: 'mc-pane-console' },
      el('div', { class: 'mc-bar' }, el('button', { class: 'tbtn primary', id: 'mc-ping', text: 'Ping server', onclick: pingServer }), el('span', { class: 'mc-muted', text: 'Uses the game address/port from the server settings.' })), ui.statusBox,
      el('div', { class: 'http-pane-title', text: 'CONSOLE (RCON)' }),
      el('div', { class: 'mc-warn', text: 'Needs enable-rcon=true and rcon.password in server.properties, plus the RCON password saved under Edit server. RCON is unencrypted: don’t expose its port to the internet — close it in your firewall or use an SSH tunnel.' }),
      ui.out, el('div', { class: 'mc-bar' }, ui.cmd, el('button', { class: 'tbtn primary', text: 'Send', onclick: () => { sendRcon(ui.cmd.value); ui.cmd.value = ''; } })),
      el('div', { class: 'mc-bar' }, quick('list', 'list'), quick('save-all', 'save-all'), quick('whitelist reload', 'whitelist reload'), quick('stop server', 'stop', 'Stop the Minecraft server? It will shut down and must be started again from your host.'),
        el('button', { class: 'tbtn', text: 'Close RCON', onclick: () => mc.id && api().mcRconClose(mc.id) }), el('button', { class: 'tbtn', text: 'Clear', onclick: () => ui.out.replaceChildren() })));

    ui.macroBar = el('div', { class: 'mc-bar' });
    consoleTab.append(ui.macroBar, el('div', { class: 'http-pane-title', text: 'WORLD BACKUP' }),
      el('div', { class: 'mc-bar' }, el('button', { class: 'tbtn primary', id: 'mc-backup', text: '⬇ Backup world…', onclick: backupWorld }),
        el('span', { class: 'mc-muted', text: 'Pauses saving over RCON, downloads the world folder to your PC, then resumes saving.' })));

    // players
    ui.plBox = { whitelist: el('div', {}), ops: el('div', {}), bans: el('div', {}) };
    ui.plKind = el('select', {}, el('option', { value: 'whitelist', text: 'Whitelist' }), el('option', { value: 'ops', text: 'Operator' }), el('option', { value: 'bans', text: 'Ban' }));
    ui.plName = el('input', { type: 'text', placeholder: 'Player name', spellcheck: 'false', style: 'width:180px' });
    ui.plReason = el('input', { type: 'text', placeholder: 'Ban reason (optional)', style: 'width:220px' });
    ui.plOnline = el('span', { class: 'mc-muted', text: '' });
    const section = (t: string, box: any) => el('div', { class: 'mc-card' }, el('div', { class: 'http-pane-title', text: t }), box);
    const players = el('div', { class: 'mc-pane', id: 'mc-pane-players' },
      el('div', { class: 'mc-bar' }, el('button', { class: 'tbtn primary', id: 'mc-pl-load', text: 'Load lists', onclick: playersLoad }), el('button', { class: 'tbtn', text: 'Who is online?', onclick: playersOnline }), ui.plOnline),
      el('div', { class: 'mc-muted', text: 'Changes are made with RCON commands (so the running server applies them immediately). Needs the RCON password saved under Edit server.' }),
      el('div', { class: 'mc-bar' }, ui.plKind, ui.plName, ui.plReason, el('button', { class: 'tbtn primary', text: 'Add', onclick: plAdd })),
      section('WHITELIST', ui.plBox.whitelist), section('OPERATORS', ui.plBox.ops), section('BANNED', ui.plBox.bans));

    // logs
    ui.logPath = el('input', { type: 'text', value: '/logs/latest.log', class: 'mc-path', spellcheck: 'false' });
    ui.logFilter = el('input', { type: 'search', placeholder: 'Filter lines…', oninput: renderLog });
    ui.logToggle = el('button', { class: 'tbtn primary', id: 'mc-log-toggle', text: '▶ Live tail', onclick: () => (mc.log.timer ? stopLog() : startLog()) });
    ui.logOut = el('div', { class: 'mc-console', id: 'mc-log-out', style: 'height:360px' });
    ui.auditRows = el('tbody', {});
    const logs = el('div', { class: 'mc-pane', id: 'mc-pane-logs' },
      el('div', { class: 'mc-bar' }, ui.logToggle, ui.logPath, ui.logFilter, el('button', { class: 'tbtn', text: 'Clear', onclick: () => { mc.log.lines = []; renderLog(); } })), ui.logOut,
      el('div', { class: 'http-pane-title', text: 'AUDIT LOG (everything this app changed on your servers)' }),
      el('div', { class: 'mc-bar' }, el('button', { class: 'tbtn', id: 'mc-audit-load', text: 'Refresh', onclick: auditLoad })),
      el('table', { class: 'db-grid' }, el('thead', {}, el('tr', {}, el('th', { text: 'Time' }), el('th', { text: 'Server' }), el('th', { text: 'Action' }), el('th', { text: 'Target' }))), ui.auditRows));

    // generators
    ui.motdIn = el('textarea', { id: 'mc-motd-in', rows: '2', spellcheck: 'false', style: 'width:100%;max-width:520px;font-family:var(--code-font)' }); ui.motdIn.value = '&6&lMy Server &r&7— &aWelcome!\n&bSurvival · Events · Friends';
    ui.motdIn.addEventListener('input', motdPreview);
    ui.motdOut = el('div', { class: 'mc-console', id: 'mc-motd-out', style: 'height:auto;background:#1a1a1a;font-family:Consolas,monospace' });
    ui.presetSel = el('select', { id: 'mc-preset' }, ...Object.keys(T.PRESETS).map((k) => el('option', { value: k, text: k })));
    ui.scPlat = el('select', {}, el('option', { value: 'sh', text: 'Linux / macOS (start.sh)' }), el('option', { value: 'bat', text: 'Windows (start.bat)' }));
    ui.scRam = el('input', { type: 'number', value: '4', min: '1', max: '512', style: 'width:70px' });
    ui.scJar = el('input', { type: 'text', value: 'server.jar', spellcheck: 'false', style: 'width:160px' });
    ui.scAikar = el('input', { type: 'checkbox' }); ui.scAikar.checked = true;
    ui.scRestart = el('input', { type: 'checkbox' });
    ui.scriptOut = el('textarea', { id: 'mc-script-out', rows: '8', spellcheck: 'false', readonly: 'true', style: 'width:100%;font-family:var(--code-font);font-size:12px' });
    for (const c of [ui.scPlat, ui.scRam, ui.scJar, ui.scAikar, ui.scRestart]) { c.addEventListener('input', genScript); c.addEventListener('change', genScript); }
    const gens = el('div', { class: 'mc-pane', id: 'mc-pane-gens' },
      el('div', { class: 'mc-card' }, el('div', { class: 'http-pane-title', text: 'MOTD BUILDER' }), el('div', { class: 'mc-muted', text: 'Use & codes (&6 gold, &l bold, &r reset, &#ff8800 hex). Two lines max.' }), ui.motdIn, ui.motdOut,
        el('div', { class: 'mc-bar' }, el('button', { class: 'tbtn primary', id: 'mc-motd-apply', text: 'Stage in server.properties', onclick: applyMotd }), el('button', { class: 'tbtn', text: 'Copy', onclick: () => copyText(T.motdToProperty(ui.motdIn.value)) }))),
      el('div', { class: 'mc-card' }, el('div', { class: 'http-pane-title', text: 'SERVER.PROPERTIES PRESETS' }), el('div', { class: 'mc-muted', text: 'Stages the preset’s settings in the loaded server.properties; you review and Save.' }),
        el('div', { class: 'mc-bar' }, ui.presetSel, el('button', { class: 'tbtn primary', id: 'mc-preset-apply', text: 'Stage preset', onclick: applyPreset }))),
      el('div', { class: 'mc-card' }, el('div', { class: 'http-pane-title', text: 'START SCRIPT & EULA' }),
        el('div', { class: 'mc-bar' }, ui.scPlat, el('span', { class: 'mc-muted', text: 'RAM (GB)' }), ui.scRam, el('span', { class: 'mc-muted', text: 'Jar' }), ui.scJar,
          el('label', { class: 'db-check' }, ui.scAikar, el('span', { text: 'Aikar’s flags' })), el('label', { class: 'db-check' }, ui.scRestart, el('span', { text: 'Auto-restart loop' }))), ui.scriptOut,
        el('div', { class: 'mc-bar' }, el('button', { class: 'tbtn primary', id: 'mc-script-upload', text: 'Write to current server folder', onclick: () => uploadGenerated(ui.scPlat.value === 'bat' ? 'start.bat' : 'start.sh', ui.scriptOut.value) }),
          el('button', { class: 'tbtn', text: 'Copy', onclick: () => copyText(ui.scriptOut.value) }), el('button', { class: 'tbtn', text: 'Write eula.txt (accept EULA)', onclick: () => uploadGenerated('eula.txt', T.eulaText()) }))));

    // jars / plugins
    ui.jarProject = el('select', { id: 'mc-jar-project', onchange: jarVersions }, ...['paper', 'folia', 'velocity'].map((p) => el('option', { value: p, text: p })));
    ui.jarVer = el('select', { id: 'mc-jar-ver', onchange: jarInfo });
    ui.jarInfo = el('div', { class: 'mc-muted', text: 'Pick a project and version, then install the latest build.' });
    ui.jarDir = el('input', { type: 'text', value: '/', spellcheck: 'false', style: 'width:140px' });
    ui.jarName = el('input', { type: 'text', value: 'server.jar', spellcheck: 'false', style: 'width:180px' });
    ui.mrLoader = el('select', { id: 'mc-mr-loader' });
    ui.mrGame = el('input', { type: 'text', placeholder: 'MC version (optional) e.g. 1.21.4', spellcheck: 'false', style: 'width:210px' });
    ui.mrQuery = el('input', { type: 'search', placeholder: 'Search plugins / mods…', class: 'mc-path' });
    ui.mrQuery.addEventListener('keydown', (e: any) => { if (e.key === 'Enter') mrSearch(); });
    ui.mrDir = el('input', { type: 'text', value: '/plugins', spellcheck: 'false', style: 'width:140px' });
    ui.mrOut = el('div', {}); ui.mrVers = el('div', {});
    const jars = el('div', { class: 'mc-pane', id: 'mc-pane-jars' },
      el('div', { class: 'mc-card' }, el('div', { class: 'http-pane-title', text: 'SERVER SOFTWARE (PaperMC)' }),
        el('div', { class: 'mc-bar' }, ui.jarProject, ui.jarVer, el('button', { class: 'tbtn', text: 'Load versions', onclick: jarVersions })), ui.jarInfo,
        el('div', { class: 'mc-bar' }, el('span', { class: 'mc-muted', text: 'Install to folder' }), ui.jarDir, el('span', { class: 'mc-muted', text: 'as' }), ui.jarName,
          el('button', { class: 'tbtn primary', id: 'mc-jar-install', text: 'Install on server', onclick: () => jarInstall(true) }), el('button', { class: 'tbtn', text: 'Download…', onclick: () => jarInstall(false) }))),
      el('div', { class: 'mc-card' }, el('div', { class: 'http-pane-title', text: 'PLUGINS & MODS (MODRINTH)' }),
        el('div', { class: 'mc-bar' }, ui.mrLoader, ui.mrGame), el('div', { class: 'mc-bar' }, ui.mrQuery, el('button', { class: 'tbtn primary', id: 'mc-mr-search', text: 'Search', onclick: mrSearch })),
        el('div', { class: 'mc-bar' }, el('span', { class: 'mc-muted', text: 'Install into' }), ui.mrDir, el('span', { class: 'mc-muted', text: 'Downloads are checksum-verified before they touch your server.' })), ui.mrOut, ui.mrVers));

    const panes: any = { files, props, console: consoleTab, players, logs, gens, jars };
    const tabBtns = Object.entries({ files: 'Files', props: 'server.properties', console: 'Console & Status', players: 'Players', logs: 'Logs', gens: 'Generators', jars: 'Jars, Plugins & Mods' }).map(([k, t]) => el('button', { class: 'mc-tab' + (k === 'files' ? ' active' : ''), 'data-tab': k, text: t, onclick: () => { for (const b of tabBtns) b.classList.toggle('active', b.dataset.tab === k); for (const [n, p] of Object.entries(panes)) (p as any).classList.toggle('active', n === k); if (k === 'jars' && !ui.jarVer.options.length) jarVersions(); } }));
    ws.append(el('div', { class: 'tool-page' }, el('h2', { text: 'Minecraft Server Tools' }), bar, ui.formHost, el('div', { class: 'mc-tabs' }, ...tabBtns), files, props, consoleTab, players, logs, gens, jars));

    api().mcLoaders().then((r: any) => { if (r.ok) ui.mrLoader.replaceChildren(...r.loaders.map((l: string) => el('option', { value: l, text: l }))); });
    api().onMcProgress((p: any) => note(`${p.op === 'upload' ? 'Uploaded' : 'Downloaded'} ${p.files} file${p.files === 1 ? '' : 's'}… ${p.name}`));
    loadServers(); motdPreview(); genScript();
  });

  PALETTE_COMMANDS.push(
    { label: 'Minecraft: Server Tools', run: () => switchRailView('minecraft') },
    { label: 'Minecraft: Add Server (SFTP/FTP)…', run: () => { switchRailView('minecraft'); document.getElementById('mc-new')!.click(); } },
    { label: 'Minecraft: Ping Server', run: () => { switchRailView('minecraft'); document.getElementById('mc-ping')!.click(); } },
  );
})();
