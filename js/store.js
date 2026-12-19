/* ==========================================================================
   Almacén de datos con sincronización contra un repositorio PRIVADO de GitHub.

   - Cada "documento" es un JSON del repo (ninos.json, ninos/<id>/control.json...).
   - Se guarda primero en el móvil (localStorage) y se sincroniza en segundo plano.
   - Nunca se sobrescribe a ciegas: se descarga la versión remota, se FUSIONA
     registro a registro (por id + updatedAt, con marcas de borrado) y se sube.
   - Si otro móvil ha subido algo entre medias, GitHub rechaza la subida (sha
     distinto) y se repite el ciclo descarga → fusión → subida.
   ========================================================================== */
'use strict';

const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------------- Tipos de documento: vacío, normalizar y fusionar ---------------- */
function sortRecords(list, keyFn) {
  return list.sort((a, b) => {
    const ka = keyFn(a), kb = keyFn(b);
    return ka < kb ? -1 : ka > kb ? 1 : (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  });
}
/** Fusión "el último cambio gana" por id. Los borrados son marcas (deleted:true). */
function mergeRecords(local = [], remote = []) {
  const map = new Map();
  for (const r of remote) map.set(r.id, r);
  for (const l of local) {
    const r = map.get(l.id);
    if (!r || (l.updatedAt || 0) > (r.updatedAt || 0)) map.set(l.id, l);
  }
  return Array.from(map.values());
}

const DOC_TYPES = {
  ninos: {
    empty: () => ({ version: 1, children: [] }),
    normalize(d) {
      return { version: 1, children: Array.isArray(d && d.children) ? d.children : [] };
    },
    merge(l, r) {
      return { version: 1, children: sortRecords(mergeRecords(l.children, r.children), c => c.createdAt || '') };
    }
  },

  control: {
    empty: () => ({ version: 2, project: {}, entries: [] }),
    normalize(d) {
      d = d || {};
      return {
        version: 2,
        project: d.project || {},
        entries: (Array.isArray(d.entries) ? d.entries : []).map(e => ({ ...e, note: e.note || '' }))
      };
    },
    merge(l, r) {
      const project = (l.project.updatedAt || '') >= (r.project.updatedAt || '') ? l.project : r.project;
      return {
        version: 2,
        project,
        entries: sortRecords(mergeRecords(l.entries, r.entries), e => (e.date || '') + ' ' + (e.time || ''))
      };
    }
  },

  permisos: {
    empty: () => ({
      version: 2, babyName: '', birthDate: '', endDate: '', padreName: 'Papá', madreName: 'Mamá',
      metaUpdatedAt: 0,
      config: {
        padre: { lactanciaDays: 30, lactanciaMode: 'naturales', vacacionesPrev: 0, vacacionesCurr: 22 },
        madre: { lactanciaDays: 30, lactanciaMode: 'naturales', vacacionesPrev: 0, vacacionesCurr: 22 }
      },
      cells: {}
    }),
    normalize(d) {
      const base = DOC_TYPES.permisos.empty();
      if (!d) return base;
      for (const k of ['babyName', 'birthDate', 'endDate', 'padreName', 'madreName']) if (d[k]) base[k] = d[k];
      base.metaUpdatedAt = d.metaUpdatedAt || 0;
      if (d.config) for (const p of ['padre', 'madre']) if (d.config[p]) Object.assign(base.config[p], d.config[p]);
      if (d.cells) {
        for (const [iso, c] of Object.entries(d.cells)) {
          if (!c || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) continue;
          base.cells[iso] = {
            festivo: !!c.festivo,
            padre: c.padre && c.padre.type ? { type: c.padre.type, groupId: c.padre.groupId || null } : null,
            madre: c.madre && c.madre.type ? { type: c.madre.type, groupId: c.madre.groupId || null } : null,
            u: c.u || 0
          };
        }
      }
      return base;
    },
    merge(l, r) {
      const meta = (l.metaUpdatedAt || 0) >= (r.metaUpdatedAt || 0) ? l : r;
      const out = {
        version: 2,
        babyName: meta.babyName, birthDate: meta.birthDate, endDate: meta.endDate,
        padreName: meta.padreName, madreName: meta.madreName,
        metaUpdatedAt: meta.metaUpdatedAt || 0,
        config: JSON.parse(JSON.stringify(meta.config)),
        cells: {}
      };
      const keys = new Set([...Object.keys(l.cells), ...Object.keys(r.cells)]);
      Array.from(keys).sort().forEach(k => {
        const a = l.cells[k], b = r.cells[k];
        out.cells[k] = !b ? a : !a ? b : ((a.u || 0) > (b.u || 0) ? a : b);
      });
      return out;
    }
  },

  salud: {
    empty: () => ({ version: 1, meds: [], vaccines: [], visits: [] }),
    normalize(d) {
      d = d || {};
      return {
        version: 1,
        meds: Array.isArray(d.meds) ? d.meds : [],
        vaccines: Array.isArray(d.vaccines) ? d.vaccines : [],
        visits: Array.isArray(d.visits) ? d.visits : []
      };
    },
    merge(l, r) {
      return {
        version: 1,
        meds: sortRecords(mergeRecords(l.meds, r.meds), m => m.createdAt || ''),
        vaccines: sortRecords(mergeRecords(l.vaccines, r.vaccines), v => (v.dueDate || '') + (v.name || '')),
        visits: sortRecords(mergeRecords(l.visits, r.visits), v => (v.date || '') + ' ' + (v.time || ''))
      };
    }
  },

  regalos: {
    empty: () => ({ version: 1, gifts: [] }),
    normalize(d) { return { version: 1, gifts: Array.isArray(d && d.gifts) ? d.gifts : [] }; },
    merge(l, r) {
      return { version: 1, gifts: sortRecords(mergeRecords(l.gifts, r.gifts), g => (g.date || '') + (g.createdAt || '')) };
    }
  }
};

/* ---------------- Backends: GitHub o "solo este dispositivo" ---------------- */
class GitHubBackend {
  constructor(owner, repo, token) { this.owner = owner; this.repo = repo; this.token = token; }
  url(path) {
    const p = path.split('/').map(encodeURIComponent).join('/');
    return `https://api.github.com/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}/contents/${p}`;
  }
  /** fetch con límite de tiempo: si la red se queda colgada (p. ej. al suspender el PC) se reintenta después */
  async req(url, opt = {}, ms = 25000) {
    const c = new AbortController(), t = setTimeout(() => c.abort(), ms);
    try {
      const res = await fetch(url, { ...opt, signal: c.signal });
      const body = new Uint8Array(await res.arrayBuffer()); // la descarga también cuenta para el límite
      return new Response([204, 205, 304].includes(res.status) ? null : body, { status: res.status, headers: res.headers });
    } catch (e) {
      const err = new Error(e.name === 'AbortError' ? 'GitHub tarda demasiado en responder' : 'Sin conexión');
      err.network = true;
      throw err;
    } finally { clearTimeout(t); }
  }
  headers(accept) {
    return {
      Authorization: `Bearer ${this.token}`,
      Accept: accept || 'application/vnd.github+json'
    };
  }
  async get(path) {
    const res = await this.req(this.url(path) + '?t=' + Date.now(), {
      headers: this.headers('application/vnd.github.raw+json'), cache: 'no-store'
    });
    if (res.status === 404) return null;
    if (!res.ok) throw await this.err(res);
    const bytes = new Uint8Array(await res.arrayBuffer());
    return { bytes, sha: await Crypto.gitBlobSha(bytes) };
  }
  async put(path, bytes, sha, message) {
    const body = { message, content: bytesToB64(bytes) };
    if (sha) body.sha = sha;
    const res = await this.req(this.url(path), {
      method: 'PUT', headers: { ...this.headers(), 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    if (res.status === 409 || res.status === 422) {
      const e = new Error('conflicto'); e.conflict = true; e.status = res.status; throw e;
    }
    if (!res.ok) throw await this.err(res);
    const j = await res.json();
    return j.content && j.content.sha;
  }
  async del(path, message) {
    const meta = await this.req(this.url(path), { headers: this.headers(), cache: 'no-store' });
    if (meta.status === 404) return;
    if (!meta.ok) throw await this.err(meta);
    const { sha } = await meta.json();
    const res = await this.req(this.url(path), {
      method: 'DELETE', headers: { ...this.headers(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, sha })
    });
    if (!res.ok && res.status !== 404) throw await this.err(res);
  }
  async check() {
    const res = await this.req(`https://api.github.com/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}`, {
      headers: this.headers(), cache: 'no-store'
    });
    if (!res.ok) throw await this.err(res);
    const j = await res.json();
    return { private: j.private, canWrite: !!(j.permissions && j.permissions.push) };
  }
  async err(res) {
    let msg = `GitHub ${res.status}`;
    try { const j = await res.json(); if (j.message) msg += ': ' + j.message; } catch (_) { /* nada */ }
    const e = new Error(msg); e.status = res.status;
    if (res.status === 401) e.auth = true;
    return e;
  }
}

/** Simula un repositorio dentro del propio navegador (para probar sin GitHub) */
class LocalBackend {
  key(path) { return APP.id + '_localrepo:' + path; }
  async get(path) {
    const v = localStorage.getItem(this.key(path));
    if (v == null) return null;
    const bytes = b64ToBytes(v);
    return { bytes, sha: await Crypto.gitBlobSha(bytes) };
  }
  async put(path, bytes, sha) {
    const cur = await this.get(path);
    if ((cur && cur.sha !== sha) || (!cur && sha)) { const e = new Error('conflicto'); e.conflict = true; throw e; }
    localStorage.setItem(this.key(path), bytesToB64(bytes));
    return Crypto.gitBlobSha(bytes);
  }
  async del(path) { localStorage.removeItem(this.key(path)); }
  async check() { return { private: true, canWrite: true }; }
}

/* ---------------- Store ---------------- */
const Store = {
  backend: null,
  scope: '',
  user: '',
  docs: {},            // path -> { type, data, rev, dirty }
  status: 'idle',      // idle | syncing | ok | offline | error
  lastSync: null,
  lastError: '',
  listeners: { change: [], status: [] },
  _timer: null,
  _syncing: null,
  blobUrls: {},

  on(evt, fn) { this.listeners[evt].push(fn); },
  emit(evt, arg) { this.listeners[evt].forEach(fn => { try { fn(arg); } catch (e) { console.error(e); } }); },
  setStatus(s, err = '') {
    this.status = s; this.lastError = err;
    if (s === 'ok') this.lastSync = new Date();
    this.emit('status', s);
  },

  init({ mode, owner, repo, token, user }) {
    this.backend = mode === 'local' ? new LocalBackend() : new GitHubBackend(owner, repo, token);
    this.scope = mode === 'local' ? 'local' : `${owner}/${repo}`;
    this.user = user || '';
    this.docs = {};
    if (!this._polling) {
      this._polling = true;
      setInterval(() => { if (document.visibilityState === 'visible') this.syncAll(); }, 45000);
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') this.syncAll(); });
      window.addEventListener('pageshow', e => { if (e.persisted) this.syncAll(); });
      window.addEventListener('online', () => this.syncAll());
    }
  },

  lsKey(path) { return `${APP.id}_doc:${this.scope}:${path}`; },

  /** Abre (o crea) un documento. Devuelve sus datos locales al instante. */
  open(path, type) {
    if (this.docs[path]) return this.docs[path].data;
    const T = DOC_TYPES[type];
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(this.lsKey(path)) || 'null'); } catch (_) { saved = null; }
    this.docs[path] = {
      type,
      data: saved ? T.normalize(saved.data) : T.empty(),
      dirty: saved ? !!saved.dirty : false,
      rev: 0,
      loaded: !!saved
    };
    return this.docs[path].data;
  },
  get(path) { return this.docs[path] && this.docs[path].data; },

  persist(path) {
    const d = this.docs[path];
    try {
      localStorage.setItem(this.lsKey(path), JSON.stringify({ data: d.data, dirty: d.dirty }));
    } catch (e) {
      console.error('No se pudo guardar en el móvil', e);
      toast('⚠️ No queda sitio en el navegador: lo último no se ha guardado. Descarga una copia en ⚙️ Ajustes', { tone: 'err', ms: 8000 });
    }
  },

  /** Modifica un documento: fn(data) muta los datos. Se guarda y se programa la subida. */
  update(path, fn) {
    const d = this.docs[path];
    fn(d.data);
    d.rev++;
    d.dirty = true;
    this.persist(path);
    this.scheduleSync();
  },

  scheduleSync(ms = 1200) {
    clearTimeout(this._timer);
    this._timer = setTimeout(() => this.syncAll(), ms);
  },

  async syncAll() {
    if (!this.backend) return;
    if (this._syncing) { this._again = true; return this._syncing; }
    this._syncing = (async () => {
      this.setStatus('syncing');
      try {
        for (const path of Object.keys(this.docs)) await this.syncDoc(path);
        await this.flushBlobs();
        this.setStatus('ok');
      } catch (e) {
        console.warn('Sync', e);
        if (e.auth) this.setStatus('error', 'Token de GitHub no válido o caducado');
        else if (!navigator.onLine || e.network) this.setStatus('offline', `${e.message}: lo apuntado se guarda aquí y se subirá solo`);
        else this.setStatus('error', e.message);
      } finally {
        this._syncing = null;
        if (this._again) { this._again = false; this.scheduleSync(500); }
      }
    })();
    return this._syncing;
  },

  async syncDoc(path) {
    const d = this.docs[path];
    const T = DOC_TYPES[d.type];
    // Modo «solo en este móvil»: el documento ya está guardado; no hace falta una segunda copia
    if (this.scope === 'local' && d.loaded) { d.dirty = false; this.persist(path); return; }
    for (let attempt = 0; attempt < 5; attempt++) {
      const rev0 = d.rev;
      const localSnap = d.data;
      const remote = await this.backend.get(path);
      let remoteData = null, merged;
      if (remote) {
        try { remoteData = T.normalize(JSON.parse(bytesToText(remote.bytes))); }
        catch (e) { throw new Error(`El archivo ${path} del repositorio no es JSON válido`); }
        merged = T.merge(localSnap, remoteData);
      } else {
        merged = localSnap;
      }
      const mergedStr = JSON.stringify(merged);
      const needsUpload = !remote || mergedStr !== JSON.stringify(remoteData);
      if (needsUpload) {
        try {
          await this.backend.put(path, textToBytes(JSON.stringify(merged, null, 1)), remote && remote.sha,
            `${this.user || 'app'}: ${path}`);
        } catch (e) {
          if (e.conflict) { await sleep(800 * (attempt + 1)); continue; }
          throw e;
        }
      }
      const localChanged = JSON.stringify(localSnap) !== mergedStr;
      if (d.rev === rev0) {
        d.data = merged;
        d.dirty = false;
      } else {
        // El usuario ha tocado algo mientras sincronizábamos: se fusiona y se vuelve a subir luego
        d.data = T.merge(d.data, merged);
        this._again = true;
      }
      d.loaded = true;
      this.persist(path);
      if (localChanged) this.emit('change', path);
      return;
    }
    throw new Error('Demasiados conflictos seguidos, se reintentará');
  },

  /** Descarga un documento antes de mostrarlo (si nunca se ha cargado en este móvil) */
  async ensureLoaded(path, type) {
    this.open(path, type);
    const d = this.docs[path];
    if (d.loaded) return d.data;
    try { await this.syncDoc(path); } catch (e) { console.warn(e); }
    return d.data;
  },

  /* ---------------- Fotos (binarios) ---------------- */
  pendingKey() { return `${APP.id}_pending_blobs:${this.scope}`; },
  pendingList() { try { return JSON.parse(localStorage.getItem(this.pendingKey()) || '[]'); } catch (_) { return []; } },
  setPending(list) { localStorage.setItem(this.pendingKey(), JSON.stringify(list)); },
  blobKey(path) { return `${APP.id}_blob:${this.scope}:${path}`; },

  putBlob(path, dataUrl) {
    try {
      localStorage.setItem(this.blobKey(path), dataUrl);
    } catch (e) {
      toast('⚠️ No cabe la foto en la memoria del móvil; se intentará subir ya', { tone: 'warn' });
      this._mem = this._mem || {};
      this._mem[path] = dataUrl;
    }
    const list = this.pendingList();
    if (!list.includes(path)) list.push(path);
    this.setPending(list);
    this.scheduleSync(300);
  },

  async flushBlobs() {
    const list = this.pendingList();
    for (const path of list) {
      const dataUrl = localStorage.getItem(this.blobKey(path)) || (this._mem && this._mem[path]);
      if (!dataUrl) { this.setPending(this.pendingList().filter(p => p !== path)); continue; }
      const bytes = b64ToBytes(dataUrl.split(',')[1]);
      try {
        await this.backend.put(path, bytes, undefined, `${this.user || 'app'}: foto ${path}`);
      } catch (e) {
        if (!e.conflict) throw e; // conflicto = ya existe: se da por subida
      }
      await this.cachePut(path, bytes);
      localStorage.removeItem(this.blobKey(path));
      if (this._mem) delete this._mem[path];
      this.setPending(this.pendingList().filter(p => p !== path));
    }
  },

  async cachePut(path, bytes) {
    try {
      if (!('caches' in window)) return;
      const c = await caches.open(APP.id + '-fotos');
      await c.put(new Request('/__fotos/' + this.scope + '/' + path), new Response(bytes, { headers: { 'Content-Type': 'image/jpeg' } }));
    } catch (_) { /* sin caché */ }
  },

  /** URL mostrable de una foto (pendiente local, caché o descarga de GitHub) */
  async blobUrl(path) {
    if (!path) return null;
    const pending = localStorage.getItem(this.blobKey(path)) || (this._mem && this._mem[path]);
    if (pending) return pending;
    if (this.blobUrls[path]) return this.blobUrls[path];
    try {
      if ('caches' in window) {
        const c = await caches.open(APP.id + '-fotos');
        const hit = await c.match('/__fotos/' + this.scope + '/' + path);
        if (hit) return (this.blobUrls[path] = URL.createObjectURL(await hit.blob()));
      }
    } catch (_) { /* nada */ }
    const r = await this.backend.get(path);
    if (!r) return null;
    await this.cachePut(path, r.bytes);
    return (this.blobUrls[path] = URL.createObjectURL(new Blob([r.bytes], { type: 'image/jpeg' })));
  },

  async deleteBlob(path) {
    if (!path) return;
    localStorage.removeItem(this.blobKey(path));
    this.setPending(this.pendingList().filter(p => p !== path));
    try { await this.backend.del(path, `${this.user || 'app'}: borra ${path}`); } catch (e) { console.warn(e); }
  }
};
