/* ==========================================================================
   Arranque, acceso con contraseña, niños, ajustes y navegación
   ========================================================================== */
'use strict';

const LS = {
  cfg: 'bt_cfg',           // { mode, owner, repo, user, box }
  tok: 'bt_tok',           // { t, exp } token recordado (opcional)
  child: 'bt_child',
  theme: 'bt_theme'
};

const App = {
  view: 'registro',
  selDate: isoDate(),
  childId: null,
  child: null,
  cfg: null,

  /* ---------------- Arranque ---------------- */
  async boot() {
    Theme.init();
    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    }
    $('#sheet .sheet-backdrop').onclick = () => { if (!Sheet.modal) Sheet.close(); };
    $$('.bottomnav button[data-view], .topnav button').forEach(b => b.onclick = () => this.show(b.dataset.view));
    $('#nav-more').onclick = () => Sheet.open(`
      <h3 class="sheet-title">Más secciones</h3>
      <div class="more-grid">
        <button class="more-btn" data-v="leche"><span>🥛</span>Banco de leche</button>
        <button class="more-btn" data-v="permisos"><span>🗓️</span>Permisos</button>
        <button class="more-btn" data-v="regalos"><span>🎁</span>Regalos</button>
      </div>`, { onOpen: body => $$('[data-v]', body).forEach(b => b.onclick = () => { Sheet.close(); this.show(b.dataset.v); }) });
    // Al cruzar el tamaño PC/móvil se repinta con la distribución adecuada
    let wasDesk = this.isDesktop();
    window.addEventListener('resize', () => {
      clearTimeout(this._rz);
      this._rz = setTimeout(() => { const d = this.isDesktop(); if (d !== wasDesk) { wasDesk = d; this.render(); } else if (this.view === 'graficas') this.render(); }, 250);
    });
    $('#child-btn').onclick = () => Children.picker();
    $('#settings-btn').onclick = () => Settings.open();
    $('#sync-pill').onclick = () => { Store.syncAll(); Settings.open(); };
    setInterval(() => RegistroView.tick(), 30000);

    const m = location.hash.match(/#setup=([\w-]+)/);
    if (m) return Gate.join(m[1]);

    this.cfg = JSON.parse(localStorage.getItem(LS.cfg) || 'null');
    if (!this.cfg) return Gate.welcome();
    if (this.cfg.mode === 'local') return this.start({ mode: 'local', user: this.cfg.user });
    const remembered = JSON.parse(localStorage.getItem(LS.tok) || 'null');
    if (remembered && remembered.exp > Date.now()) {
      return this.start({ mode: 'github', owner: this.cfg.owner, repo: this.cfg.repo, token: remembered.t, user: this.cfg.user });
    }
    Gate.lock();
  },

  async start(params) {
    Store.init(params);
    if (!this._listening) {
      this._listening = true;
      Store.on('change', () => { this.refreshChild(); this.render(); });
      Store.on('status', () => this.renderSync());
    }
    $('#gate').classList.add('hidden');
    $('#app').classList.remove('hidden');
    this.renderSync();
    await Store.ensureLoaded('ninos.json', 'ninos');
    if (Store.status === 'error' && Store.lastError.includes('Token')) toast('⚠️ ' + Store.lastError, { tone: 'err', ms: 6000 });
    const kids = Children.list();
    if (!kids.length) { this.render(); return Children.form(null, true); }
    const saved = localStorage.getItem(LS.child);
    await this.openChild(kids.some(k => k.id === saved) ? saved : kids[0].id);
    Store.syncAll();
  },

  async openChild(id) {
    this.childId = id;
    localStorage.setItem(LS.child, id);
    this.refreshChild();
    const docs = [[Ctl.path(), 'control'], [Perm.path(), 'permisos'], [Gifts.path(), 'regalos'], [Health.path(), 'salud']];
    for (const [p, t] of docs) Store.open(p, t);
    this.render();
    await Promise.all(docs.map(([p, t]) => Store.ensureLoaded(p, t)));
    Perm.ensureMeta();
    // Mantiene el "project" del histórico al día (compatibilidad con el formato antiguo)
    const pr = Ctl.data().project;
    if (pr.babyName !== this.child.name || pr.birthDate !== this.child.birthDate) {
      Store.update(Ctl.path(), d => { d.project = { ...d.project, babyName: this.child.name, birthDate: this.child.birthDate, updatedAt: new Date().toISOString() }; });
    }
    ChartsView.from = null;
    this.render();
  },

  refreshChild() {
    this.child = Children.list().find(c => c.id === this.childId) || this.child;
  },

  /* ---------------- Navegación ---------------- */
  isDesktop() { return window.matchMedia('(min-width: 1024px)').matches; },
  show(view) {
    this.view = view;
    $$('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + view));
    $$('.bottomnav button, .topnav button').forEach(b => b.classList.toggle('on', b.dataset.view === view));
    // En móvil, Banco de leche / Permisos / Regalos van dentro de "Más"
    const more = $('#nav-more');
    const MORE = { leche: ['🥛', 'Leche'], permisos: ['🗓️', 'Permisos'], regalos: ['🎁', 'Regalos'] };
    more.classList.toggle('on', !!MORE[view]);
    more.innerHTML = MORE[view] ? `<span>${MORE[view][0]}</span>${MORE[view][1]}` : '<span>☰</span>Más';
    window.scrollTo(0, 0);
    this.render();
  },
  setDate(iso) {
    this.selDate = iso;
    CalendarView.month = iso.slice(0, 7);
    this.render();
  },

  render() {
    this.renderHeader();
    if (!this.child || !Store.get(Ctl.path())) return;
    const views = { registro: RegistroView, calendario: CalendarView, graficas: ChartsView, salud: SaludView, leche: LecheView, permisos: Perm, regalos: Gifts };
    try { views[this.view].render(); } catch (e) { console.error(e); toast('Error al pintar: ' + e.message, { tone: 'err' }); }
  },

  renderHeader() {
    const c = this.child;
    $('#child-name').textContent = c ? c.name : 'BabyTrack';
    $('#child-age').textContent = c ? `${babyAge(c.birthDate)} · nac. ${fmtDateES(c.birthDate)}` : 'Añade un niño para empezar';
    $('#child-avatar').textContent = c && c.emoji ? c.emoji : '👶';
  },

  renderSync() {
    const dot = $('#sync-dot'), txt = $('#sync-text');
    const s = Store.status;
    dot.className = 'dot ' + (s === 'idle' ? '' : s);
    const dirty = Object.values(Store.docs).some(d => d.dirty) || Store.pendingList().length;
    if (Store.scope === 'local') txt.textContent = 'Solo este móvil';
    else if (s === 'syncing') txt.textContent = 'Sincronizando…';
    else if (s === 'offline') txt.textContent = dirty ? 'Sin conexión · pendiente' : 'Sin conexión';
    else if (s === 'error') txt.textContent = 'Error';
    else if (s === 'ok' && Store.lastSync) txt.textContent = '✓ ' + Store.lastSync.toTimeString().slice(0, 5);
    else txt.textContent = '…';
  }
};

/* ==========================================================================
   Pantallas de acceso
   ========================================================================== */
const Gate = {
  show(html, bind) {
    $('#app').classList.add('hidden');
    const g = $('#gate');
    g.classList.remove('hidden');
    g.innerHTML = `<div class="gate"><div class="gate-card card">${html}</div></div>`;
    if (bind) bind(g);
  },

  welcome() {
    this.show(`
      <div class="gate-logo">👶</div>
      <h1>BabyTrack familiar</h1>
      <p class="center muted small">Registro del bebé, permisos y regalos, compartido entre vuestros móviles a través de un repositorio privado de GitHub.</p>
      <details class="mt"><summary class="bold">¿Qué necesito? (5 minutos, una sola vez)</summary>
        <ol class="steps small">
          <li>Crea en GitHub un repositorio <b>privado</b> vacío, por ejemplo <code>babytrack-datos</code>.</li>
          <li>Ve a <b>Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token</b>.</li>
          <li>En <i>Repository access</i> elige <b>Only select repositories</b> → ese repositorio.</li>
          <li>En <i>Permissions → Repository permissions</i> pon <b>Contents: Read and write</b>.</li>
          <li>Copia el token (empieza por <code>github_pat_</code>) y pégalo aquí.</li>
        </ol>
      </details>
      <label class="lbl">Usuario de GitHub (propietario del repo)</label>
      <input class="input" id="w-owner" autocapitalize="off" autocomplete="off" placeholder="tu-usuario">
      <label class="lbl">Repositorio privado de datos</label>
      <input class="input" id="w-repo" autocapitalize="off" autocomplete="off" value="babytrack-datos">
      <label class="lbl">Token de acceso</label>
      <input class="input" id="w-token" type="password" autocomplete="off" placeholder="github_pat_...">
      <label class="lbl">Tu nombre (aparece en lo que registres)</label>
      <input class="input" id="w-user" placeholder="Ej. Papá">
      <label class="lbl">Contraseña familiar (para abrir la app)</label>
      <input class="input" id="w-pass" type="password" autocomplete="new-password">
      <input class="input mt" id="w-pass2" type="password" autocomplete="new-password" placeholder="Repite la contraseña">
      <button class="btn btn-primary btn-block mt" id="w-go">Conectar</button>
      <div class="card mt" style="box-shadow:none">
        <div class="bold">📲 ¿Ya lo usáis en otro móvil?</div>
        <p class="small muted" style="margin:4px 0 8px">Pega aquí el enlace de <b>⚙️ Ajustes → Conectar otro móvil</b> y no tendrás que poner el token.</p>
        <textarea class="input" id="w-link" rows="2" placeholder="https://.../#setup=..."></textarea>
        <button class="btn btn-block mt" id="w-join">Usar enlace</button>
      </div>
      <button class="btn btn-ghost btn-block mt small" id="w-local">Probar sin GitHub (datos solo en este dispositivo)</button>`,
    g => {
      $('#w-go', g).onclick = async () => {
        const owner = $('#w-owner', g).value.trim(), repo = $('#w-repo', g).value.trim();
        const token = $('#w-token', g).value.trim(), user = $('#w-user', g).value.trim();
        const pass = $('#w-pass', g).value, pass2 = $('#w-pass2', g).value;
        if (!owner || !repo || !token || !user) return toast('Rellena todos los campos', { tone: 'warn' });
        if (pass.length < 4) return toast('La contraseña debe tener al menos 4 caracteres', { tone: 'warn' });
        if (pass !== pass2) return toast('Las contraseñas no coinciden', { tone: 'warn' });
        await this.connect({ owner, repo, token, user, pass, btn: $('#w-go', g) });
      };
      $('#w-join', g).onclick = () => {
        const mm = $('#w-link', g).value.trim().match(/setup=([\w-]+)/);
        if (!mm) return toast('Ese texto no contiene un enlace de configuración', { tone: 'warn' });
        this.join(mm[1]);
      };
      $('#w-local', g).onclick = () => {
        const user = $('#w-user', g).value.trim() || 'Yo';
        const cfg = { mode: 'local', user };
        localStorage.setItem(LS.cfg, JSON.stringify(cfg));
        App.cfg = cfg;
        App.start({ mode: 'local', user });
      };
    });
  },

  async connect({ owner, repo, token, user, pass, btn, box }) {
    btn.disabled = true; btn.textContent = 'Comprobando…';
    try {
      const info = await new GitHubBackend(owner, repo, token).check();
      if (!info.private) throw new Error('El repositorio es PÚBLICO. Por seguridad, los datos deben ir en un repositorio privado.');
      if (!info.canWrite) throw new Error('El token no tiene permiso de escritura (Contents: Read and write).');
      const cfg = { mode: 'github', owner, repo, user, box: box || await Crypto.encrypt(token, pass) };
      localStorage.setItem(LS.cfg, JSON.stringify(cfg));
      localStorage.setItem(LS.tok, JSON.stringify({ t: token, exp: Date.now() + 30 * 86400000 }));
      App.cfg = cfg;
      history.replaceState(null, '', location.pathname + location.search);
      App.start({ mode: 'github', owner, repo, token, user });
    } catch (e) {
      const msg = e.status === 401 ? 'Token no válido' : e.status === 404 ? 'No encuentro el repositorio (¿nombre correcto? ¿el token tiene acceso a él?)' : (e instanceof TypeError ? 'Sin conexión a internet' : e.message);
      toast(msg, { tone: 'err', ms: 6000 });
      btn.disabled = false; btn.textContent = 'Conectar';
    }
  },

  lock() {
    const cfg = App.cfg;
    this.show(`
      <div class="gate-logo">🔒</div>
      <h1>Hola, ${esc(cfg.user)}</h1>
      <p class="center muted small">${esc(cfg.owner)}/${esc(cfg.repo)}</p>
      <label class="lbl">Contraseña</label>
      <input class="input" id="l-pass" type="password" autocomplete="current-password" autofocus>
      <label class="check"><input type="checkbox" id="l-rem" checked> Recordar en este móvil 30 días</label>
      <button class="btn btn-primary btn-block" id="l-go">Entrar</button>
      <button class="btn btn-ghost btn-block mt small" id="l-reset">Configurar de nuevo este móvil</button>`,
    g => {
      const go = async () => {
        const btn = $('#l-go', g);
        btn.disabled = true; btn.textContent = 'Abriendo…';
        try {
          const token = await Crypto.decrypt(cfg.box, $('#l-pass', g).value);
          if ($('#l-rem', g).checked) localStorage.setItem(LS.tok, JSON.stringify({ t: token, exp: Date.now() + 30 * 86400000 }));
          App.start({ mode: 'github', owner: cfg.owner, repo: cfg.repo, token, user: cfg.user });
        } catch (_) {
          toast('Contraseña incorrecta', { tone: 'err' });
          btn.disabled = false; btn.textContent = 'Entrar';
        }
      };
      $('#l-go', g).onclick = go;
      $('#l-pass', g).onkeydown = ev => { if (ev.key === 'Enter') go(); };
      $('#l-reset', g).onclick = async () => {
        if (await confirmSheet('Configurar de nuevo', 'Se olvidará la conexión de este móvil (los datos siguen en GitHub).', 'Continuar', true)) {
          localStorage.removeItem(LS.cfg); localStorage.removeItem(LS.tok); location.reload();
        }
      };
    });
  },

  /** Alta de un segundo móvil con el enlace de configuración */
  join(code) {
    let data;
    try { data = JSON.parse(bytesToText(b64ToBytes(unb64url(code)))); } catch (_) { toast('Enlace de configuración no válido', { tone: 'err' }); return this.welcome(); }
    this.show(`
      <div class="gate-logo">🤝</div>
      <h1>Unirse a ${esc(data.o)}/${esc(data.r)}</h1>
      <p class="center muted small">Este móvil se conectará a los mismos datos.</p>
      <label class="lbl">Tu nombre</label>
      <input class="input" id="j-user" placeholder="Ej. Mamá">
      <label class="lbl">Contraseña familiar</label>
      <input class="input" id="j-pass" type="password" autocomplete="current-password">
      <button class="btn btn-primary btn-block mt" id="j-go">Conectar este móvil</button>`,
    g => {
      $('#j-go', g).onclick = async () => {
        const user = $('#j-user', g).value.trim();
        if (!user) return toast('Escribe tu nombre', { tone: 'warn' });
        let token;
        try { token = await Crypto.decrypt(data.b, $('#j-pass', g).value); }
        catch (_) { return toast('Contraseña incorrecta', { tone: 'err' }); }
        await this.connect({ owner: data.o, repo: data.r, token, user, box: data.b, btn: $('#j-go', g) });
      };
    });
  }
};

/* ==========================================================================
   Niños
   ========================================================================== */
const Children = {
  list() { const d = Store.get('ninos.json'); return d ? d.children.filter(c => !c.deleted) : []; },

  picker() {
    const kids = this.list();
    Sheet.open(`
      <h3 class="sheet-title">👶 Niños</h3>
      <div class="timeline">${kids.map(k => `
        <button class="tl-item" data-kid="${esc(k.id)}">
          <div class="avatar" style="width:36px;height:36px;font-size:19px">${esc(k.emoji || '👶')}</div>
          <div class="tl-main"><div class="tl-title">${esc(k.name)} ${k.id === App.childId ? '✓' : ''}</div><div class="tl-sub">${esc(babyAge(k.birthDate))} · ${fmtDateES(k.birthDate)}</div></div>
        </button>`).join('')}</div>
      <div class="row-end">
        ${App.child ? '<button class="btn" id="k-edit">✏️ Editar actual</button>' : ''}
        <button class="btn btn-primary" id="k-add">＋ Añadir niño</button>
      </div>`, {
      onOpen: body => {
        $$('[data-kid]', body).forEach(b => b.onclick = () => { Sheet.close(); App.openChild(b.dataset.kid); });
        $('#k-add', body).onclick = () => this.form(null);
        const e = $('#k-edit', body); if (e) e.onclick = () => this.form(App.child);
      }
    });
  },

  form(child, first = false) {
    const prev = App.child || {};
    const c = child || { name: '', birthDate: isoDate(), padreName: prev.padreName || App.cfg && App.cfg.user || '', madreName: prev.madreName || '', emoji: '👶' };
    Sheet.open(`
      <h3 class="sheet-title">${child ? 'Editar niño' : first ? '¡Bienvenidos! Datos del bebé' : 'Añadir niño'}</h3>
      ${first ? '<p class="small muted">Si ya tienes los archivos JSON de las apps antiguas, después podrás importarlos en ⚙️ Ajustes.</p>' : ''}
      <label class="lbl">Nombre</label><input class="input" id="k-name" value="${esc(c.name)}" placeholder="Nombre del bebé">
      <label class="lbl">Fecha de nacimiento</label><input class="input" type="date" id="k-birth" value="${esc(c.birthDate)}">
      <label class="lbl">Sexo (para los percentiles OMS)</label>
      ${EntryForm.seg('ksex', [['M', '👦 Niño'], ['F', '👧 Niña']], c.sex || '')}
      <div class="grid2">
        <div><label class="lbl">Papá</label><input class="input" id="k-p" value="${esc(c.padreName || '')}"></div>
        <div><label class="lbl">Mamá</label><input class="input" id="k-m" value="${esc(c.madreName || '')}"></div>
      </div>
      <label class="lbl">Icono</label>
      <div class="row-wrap" id="k-emoji">${['👶', '🧒', '👦', '👧', '🐣', '🦁', '🐻', '🌟'].map(e => `<button class="chip ${e === (c.emoji || '👶') ? 'on' : ''}" data-e="${e}">${e}</button>`).join('')}</div>
      <div class="row-end">
        ${first ? '' : '<button class="btn" id="k-x">Cancelar</button>'}
        <button class="btn btn-primary" id="k-ok">Guardar</button>
      </div>`, {
      modal: first,
      onOpen: body => {
        let emoji = c.emoji || '👶';
        let sex = c.sex || '';
        $$('[data-seg="ksex"] button', body).forEach(b => b.onclick = () => { sex = b.dataset.val; $$('[data-seg="ksex"] button', body).forEach(x => x.classList.toggle('on', x === b)); });
        $$('[data-e]', body).forEach(b => b.onclick = () => { emoji = b.dataset.e; $$('[data-e]', body).forEach(x => x.classList.toggle('on', x === b)); });
        const x = $('#k-x', body); if (x) x.onclick = () => Sheet.close();
        $('#k-ok', body).onclick = async () => {
          const name = $('#k-name', body).value.trim(), birthDate = $('#k-birth', body).value;
          if (!name || !birthDate) return toast('Nombre y fecha son obligatorios', { tone: 'warn' });
          const fields = { name, birthDate, sex, padreName: $('#k-p', body).value.trim() || 'Papá', madreName: $('#k-m', body).value.trim() || 'Mamá', emoji };
          let id = child && child.id;
          Store.update('ninos.json', d => {
            if (id) Object.assign(d.children.find(k => k.id === id), fields, { updatedAt: Date.now() });
            else {
              id = slug(name) + '-' + birthDate.slice(0, 4) + '-' + Math.random().toString(36).slice(2, 6);
              d.children.push({ id, ...fields, createdAt: new Date().toISOString(), updatedAt: Date.now() });
            }
          });
          Sheet.close();
          if (child && Store.get(Perm.path())) {
            Store.update(Perm.path(), d => { d.babyName = name; d.birthDate = birthDate; d.padreName = fields.padreName; d.madreName = fields.madreName; d.metaUpdatedAt = Date.now(); });
          }
          await App.openChild(id);
          toast(child ? 'Datos guardados' : `👶 ${name} añadido`);
        };
      }
    });
  }
};

/* ==========================================================================
   Ajustes
   ========================================================================== */
const Settings = {
  open() {
    const cfg = App.cfg || {};
    const st = Store.status;
    const statusTxt = { ok: 'Sincronizado', syncing: 'Sincronizando…', offline: 'Sin conexión (los cambios se guardan en el móvil y se suben al volver la conexión)', error: 'Error: ' + Store.lastError, idle: '—' }[st];
    Sheet.open(`
      <h3 class="sheet-title">⚙️ Ajustes</h3>
      <div class="card">
        <h3 class="card-title">Sincronización</h3>
        ${cfg.mode === 'local'
          ? '<p class="small">Modo prueba: los datos solo están en este dispositivo.</p>'
          : `<p class="small" style="margin:0">Repositorio: <b>${esc(cfg.owner)}/${esc(cfg.repo)}</b><br>Estado: ${esc(statusTxt)}${Store.lastSync ? '<br>Última: ' + Store.lastSync.toLocaleTimeString('es-ES') : ''}</p>
             <div class="row-wrap mt"><button class="btn btn-sm" id="s-sync">🔄 Sincronizar ahora</button><button class="btn btn-sm" id="s-share">📲 Conectar otro móvil</button></div>`}
        <label class="lbl">Tu nombre</label>
        <div class="row"><input class="input" id="s-user" value="${esc(Store.user)}"><button class="btn btn-sm" id="s-user-ok">Guardar</button></div>
      </div>
      <div class="card">
        <h3 class="card-title">Datos de ${esc(App.child ? App.child.name : '')}</h3>
        <div class="row-wrap">
          <label class="btn btn-sm">⬆️ Importar histórico BabyTrack<input type="file" accept=".json,application/json" id="s-imp-ctl" class="hidden"></label>
          <label class="btn btn-sm">⬆️ Importar plan de permisos<input type="file" accept=".json,application/json" id="s-imp-perm" class="hidden"></label>
          <button class="btn btn-sm" id="s-export">⬇️ Descargar copia (.json)</button>
        </div>
        <p class="tiny muted">Importar añade los registros que falten; no borra nada.</p>
      </div>
      <div class="card">
        <h3 class="card-title">Apariencia y seguridad</h3>
        ${EntryForm.seg('theme', [['auto', 'Automático'], ['light', '☀️ Claro'], ['dark', '🌙 Oscuro']], localStorage.getItem(LS.theme) || 'auto')}
        <div class="row-wrap mt">
          ${cfg.mode === 'github' ? '<button class="btn btn-sm" id="s-lock">🔒 Bloquear ahora</button><button class="btn btn-sm" id="s-pass">🔑 Cambiar contraseña</button>' : ''}
          <button class="btn btn-sm" id="s-reload">↻ Recargar app</button>
          <button class="btn btn-sm btn-danger" id="s-logout">Desconectar este móvil</button>
        </div>
      </div>
      <div class="row-end"><button class="btn btn-primary" id="s-close">Cerrar</button></div>`, {
      onOpen: body => {
        $('#s-close', body).onclick = () => Sheet.close();
        const on = (id, fn) => { const el = $('#' + id, body); if (el) el.onclick = fn; };
        on('s-sync', async () => { await Store.syncAll(); Settings.open(); });
        on('s-share', () => this.share());
        on('s-user-ok', () => {
          const u = $('#s-user', body).value.trim(); if (!u) return;
          Store.user = u; App.cfg.user = u; localStorage.setItem(LS.cfg, JSON.stringify(App.cfg)); toast('Nombre guardado');
        });
        on('s-export', () => this.exportAll());
        on('s-lock', () => { localStorage.removeItem(LS.tok); location.reload(); });
        on('s-pass', () => this.changePass());
        on('s-reload', () => location.reload());
        on('s-logout', async () => {
          if (!(await confirmSheet('Desconectar', 'Se borra la configuración y la copia local de este móvil. Lo que no se haya sincronizado se perderá. Los datos de GitHub no se tocan.', 'Desconectar', true))) return;
          Object.keys(localStorage).filter(k => k.startsWith('bt_')).forEach(k => localStorage.removeItem(k));
          location.reload();
        });
        $$('[data-seg="theme"] button', body).forEach(b => b.onclick = () => {
          $$('[data-seg="theme"] button', body).forEach(x => x.classList.toggle('on', x === b));
          Theme.set(b.dataset.val);
        });
        $('#s-imp-ctl', body).onchange = ev => this.importFile(ev, 'control');
        $('#s-imp-perm', body).onchange = ev => this.importFile(ev, 'permisos');
      }
    });
  },

  async share() {
    const cfg = App.cfg;
    const code = b64url(bytesToB64(textToBytes(JSON.stringify({ o: cfg.owner, r: cfg.repo, b: cfg.box }))));
    const url = location.origin + location.pathname + '#setup=' + code;
    Sheet.open(`
      <h3 class="sheet-title">📲 Conectar otro móvil</h3>
      <p class="small">Abre este enlace en el otro móvil. Pedirá un nombre y la <b>misma contraseña</b> que usas aquí. El token va cifrado con esa contraseña.</p>
      <textarea class="input" rows="4" readonly id="sh-url">${esc(url)}</textarea>
      <p class="tiny muted">Envíalo solo por un canal privado (por ejemplo, un chat entre vosotros dos).</p>
      <div class="row-end"><button class="btn" id="sh-copy">Copiar</button>${navigator.share ? '<button class="btn btn-primary" id="sh-share">Compartir…</button>' : ''}</div>`, {
      onOpen: body => {
        $('#sh-copy', body).onclick = async () => {
          try { await navigator.clipboard.writeText(url); toast('Enlace copiado'); }
          catch (_) { $('#sh-url', body).select(); document.execCommand('copy'); toast('Enlace copiado'); }
        };
        const s = $('#sh-share', body);
        if (s) s.onclick = () => navigator.share({ title: 'BabyTrack', url }).catch(() => {});
      }
    });
  },

  changePass() {
    Sheet.open(`
      <h3 class="sheet-title">🔑 Cambiar contraseña de este móvil</h3>
      <label class="lbl">Contraseña actual</label><input class="input" type="password" id="cp-old">
      <label class="lbl">Nueva contraseña</label><input class="input" type="password" id="cp-new">
      <p class="tiny muted">Solo cambia en este móvil. Los enlaces para conectar otros móviles nuevos usarán la nueva.</p>
      <div class="row-end"><button class="btn" id="cp-x">Cancelar</button><button class="btn btn-primary" id="cp-ok">Cambiar</button></div>`, {
      onOpen: body => {
        $('#cp-x', body).onclick = () => Sheet.close();
        $('#cp-ok', body).onclick = async () => {
          let token;
          try { token = await Crypto.decrypt(App.cfg.box, $('#cp-old', body).value); }
          catch (_) { return toast('Contraseña actual incorrecta', { tone: 'err' }); }
          const np = $('#cp-new', body).value;
          if (np.length < 4) return toast('Mínimo 4 caracteres', { tone: 'warn' });
          App.cfg.box = await Crypto.encrypt(token, np);
          localStorage.setItem(LS.cfg, JSON.stringify(App.cfg));
          Sheet.close(); toast('Contraseña cambiada');
        };
      }
    });
  },

  async importFile(ev, kind) {
    const f = ev.target.files[0];
    ev.target.value = '';
    if (!f || !App.child) return;
    let raw;
    try { raw = JSON.parse(await f.text()); } catch (_) { return toast('El archivo no es un JSON válido', { tone: 'err' }); }
    const now = Date.now();
    if (kind === 'control') {
      if (!raw || !Array.isArray(raw.entries)) return toast('No parece un histórico de BabyTrack', { tone: 'err' });
      const inc = DOC_TYPES.control.normalize(raw).entries;
      let added = 0;
      Store.update(Ctl.path(), d => {
        const have = new Set(d.entries.map(e => e.id));
        for (const e of inc) {
          if (!e.id || have.has(e.id)) continue;
          d.entries.push({ ...e, updatedAt: now, by: e.by || 'importado' });
          added++;
        }
      });
      const bd = raw.project && raw.project.birthDate;
      toast(`✅ ${added} registros importados${inc.length - added ? ` (${inc.length - added} ya estaban)` : ''}`, { ms: 5000 });
      if (bd && bd !== App.child.birthDate) toast(`Ojo: el archivo indica nacimiento ${fmtDateES(bd)}`, { tone: 'warn', ms: 6000 });
    } else {
      if (!raw || !raw.cells) return toast('No parece un plan de permisos', { tone: 'err' });
      const plan = DOC_TYPES.permisos.normalize(raw);
      Object.values(plan.cells).forEach(c => { c.u = now; });
      plan.metaUpdatedAt = now;
      Store.update(Perm.path(), d => {
        Object.assign(d, plan, { cells: { ...d.cells, ...plan.cells } });
        Object.values(d.cells).forEach(c => { c.u = now; });
      });
      toast(`✅ Plan de permisos importado (${Object.keys(plan.cells).length} días)`, { ms: 5000 });
    }
    Sheet.close();
    App.render();
  },

  exportAll() {
    const c = App.child;
    const out = {
      exportado: new Date().toISOString(),
      nino: c,
      control: Store.get(Ctl.path()),
      permisos: Store.get(Perm.path()),
      regalos: Store.get(Gifts.path()),
      salud: Store.get(Health.path())
    };
    download(`babytrack_${slug(c.name)}_${isoDate()}.json`, JSON.stringify(out, null, 1));
  }
};

/* ==========================================================================
   Tema claro / oscuro
   ========================================================================== */
const Theme = {
  init() {
    this.apply();
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => this.apply());
  },
  set(v) { localStorage.setItem(LS.theme, v); this.apply(); },
  apply() {
    const v = localStorage.getItem(LS.theme) || 'auto';
    const dark = v === 'dark' || (v === 'auto' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.classList.toggle('dark', dark);
    const meta = $('meta[name="theme-color"]');
    if (meta) meta.content = dark ? '#0e141d' : '#f7f5f1';
  }
};

window.addEventListener('DOMContentLoaded', () => App.boot());
