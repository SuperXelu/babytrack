/* ==========================================================================
   Cifrado del token de GitHub con la contraseña familiar (AES-GCM + PBKDF2)
   El token nunca se guarda en claro salvo que se elija "recordar en este móvil".
   ========================================================================== */
'use strict';

const Crypto = {
  ITER: 250000,

  async deriveKey(password, salt) {
    const base = await crypto.subtle.importKey('raw', textToBytes(password), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: this.ITER, hash: 'SHA-256' },
      base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
    );
  },

  async encrypt(plain, password) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await this.deriveKey(password, salt);
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, textToBytes(plain)));
    return { s: bytesToB64(salt), i: bytesToB64(iv), c: bytesToB64(ct) };
  },

  /** Devuelve el texto o lanza error si la contraseña no es correcta */
  async decrypt(box, password) {
    const key = await this.deriveKey(password, b64ToBytes(box.s));
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64ToBytes(box.i) }, key, b64ToBytes(box.c));
    return bytesToText(new Uint8Array(pt));
  },

  /** SHA-1 "blob" de git: permite conocer el sha de un fichero descargado en bruto */
  async gitBlobSha(bytes) {
    const header = textToBytes(`blob ${bytes.length}\0`);
    const all = new Uint8Array(header.length + bytes.length);
    all.set(header, 0);
    all.set(bytes, header.length);
    const h = new Uint8Array(await crypto.subtle.digest('SHA-1', all));
    return Array.from(h).map(b => b.toString(16).padStart(2, '0')).join('');
  }
};
