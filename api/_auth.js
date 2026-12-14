/* Acceso individual: usuarios, contraseñas y sesiones.

   - Los usuarios viven en la pestaña "Usuarios" de la planilla. La contraseña
     se guarda con scrypt + sal (nunca en texto): ni quien abre la planilla
     puede leerla.
   - Al entrar, el servidor da una cookie de sesión firmada (HttpOnly: el
     JavaScript de la página no la puede leer, así que no se puede robar con
     un script). Vence sola a los DIAS_SESION días.
   - Cada petición revisa que el usuario siga activo y que su contraseña no
     haya cambiado: desactivar a alguien o resetearle la clave le corta el
     acceso en menos de un minuto, en todos sus dispositivos.
   - Freno a la fuerza bruta: después de varios intentos fallidos el ingreso
     queda bloqueado un rato para ese usuario y para esa conexión. */
const crypto = require('crypto');
const L = require('./_lib.js');

const TAB_USUARIOS = process.env.GOOGLE_SHEET_TAB_USUARIOS || 'Usuarios';
const COLS_USUARIOS = ['Usuario', 'Nombre', 'Rol', 'Clave', 'Activo', 'Cambiar', 'Creado', 'Quien'];
const COOKIE = 'crm_sesion';
const DIAS_SESION = 7;
const CACHE_MS = 45 * 1000;
const MIN_CLAVE = 8;
const ROLES = ['admin', 'vendedor'];

/* ---------- contraseñas ---------- */
function hashClave(clave) {
  const sal = crypto.randomBytes(16);
  const h = crypto.scryptSync(String(clave), sal, 32, { N: 16384, r: 8, p: 1 });
  return 'scrypt$' + sal.toString('base64') + '$' + h.toString('base64');
}
function verificarClave(clave, guardado) {
  const p = String(guardado || '').split('$');
  if (p.length !== 3 || p[0] !== 'scrypt') return false;
  const h = crypto.scryptSync(String(clave), Buffer.from(p[1], 'base64'), 32, { N: 16384, r: 8, p: 1 });
  const g = Buffer.from(p[2], 'base64');
  return g.length === h.length && crypto.timingSafeEqual(g, h);
}
// Sin letras que se confunden (l/1, O/0): se dicta o se copia sin errores.
function claveTemporal() {
  const a = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 12; i++) s += a[crypto.randomInt(a.length)];
  return s;
}
function claveValida(c) {
  c = String(c || '');
  if (c.length < MIN_CLAVE) return 'La contraseña tiene que tener al menos ' + MIN_CLAVE + ' caracteres.';
  if (c.length > 200) return 'La contraseña es demasiado larga.';
  if (/^(.)\1+$/.test(c) || /^(12345678|password|contraseña|qwerty)/i.test(c)) return 'Esa contraseña es muy fácil de adivinar.';
  return '';
}
function normUsuario(u) { return String(u || '').trim().toLowerCase(); }
function usuarioValido(u) { return /^[a-z0-9._@-]{3,60}$/.test(u); }

/* ---------- firma de sesiones ---------- */
function secreto() {
  if (process.env.CRM_SESION_SECRETO) return process.env.CRM_SESION_SECRETO;
  // Sin variable propia, derivamos uno de la clave privada de Google, que ya
  // es secreta y solo existe en el servidor.
  return crypto.createHash('sha256')
    .update('crm-nexus-sesion|' + (process.env.GOOGLE_PRIVATE_KEY || '') + '|' + (process.env.CRM_PASSWORD || ''))
    .digest('hex');
}
const b64 = s => Buffer.from(s).toString('base64url');
function firmar(payload) {
  const cuerpo = b64(JSON.stringify(payload));
  const firma = crypto.createHmac('sha256', secreto()).update(cuerpo).digest('base64url');
  return cuerpo + '.' + firma;
}
function leerToken(token) {
  const [cuerpo, firma] = String(token || '').split('.');
  if (!cuerpo || !firma) return null;
  const esperada = crypto.createHmac('sha256', secreto()).update(cuerpo).digest('base64url');
  if (!L.comparaSegura(firma, esperada)) return null;
  try {
    const p = JSON.parse(Buffer.from(cuerpo, 'base64url').toString('utf8'));
    return p.exp && p.exp > Date.now() ? p : null;
  } catch (e) { return null; }
}
// Huella de la contraseña guardada: si cambia, las sesiones viejas mueren.
const huella = hash => crypto.createHash('sha256').update(String(hash)).digest('base64url').slice(0, 12);

/* ---------- cookies ---------- */
function leerCookie(req, nombre) {
  const c = String((req.headers && req.headers.cookie) || '');
  for (const parte of c.split(';')) {
    const i = parte.indexOf('=');
    if (i > -1 && parte.slice(0, i).trim() === nombre) return decodeURIComponent(parte.slice(i + 1).trim());
  }
  return '';
}
function ponerSesion(res, u) {
  const token = firmar({ u: u.usuario, v: huella(u.clave), exp: Date.now() + DIAS_SESION * 86400000 });
  res.setHeader('Set-Cookie', COOKIE + '=' + token + '; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=' + DIAS_SESION * 86400);
}
function borrarSesion(res) {
  res.setHeader('Set-Cookie', COOKIE + '=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0');
}

/* ---------- usuarios en la planilla ---------- */
let cache = null;
function filaAUsuario(r) {
  return {
    usuario: normUsuario(r[0]), nombre: String(r[1] || '').trim(), rol: ROLES.includes(r[2]) ? r[2] : 'vendedor',
    clave: r[3] || '', activo: r[4] !== 'no', cambiar: r[5] === 'si', creado: r[6] || '', quien: r[7] || '',
  };
}
function usuarioAFila(u) {
  return [u.usuario, u.nombre, u.rol, u.clave, u.activo ? 'si' : 'no', u.cambiar ? 'si' : 'no', u.creado || new Date().toISOString(), u.quien || ''];
}
async function usuarios(sheets, fresco) {
  if (!fresco && cache && Date.now() - cache.t < CACHE_MS) return cache.lista;
  const s = sheets || L.getSheets({ write: true });
  let filas = [];
  try {
    const { data } = await s.spreadsheets.values.get({ spreadsheetId: L.SHEET_ID, range: L.quoteTab(TAB_USUARIOS) + '!A2:H' });
    filas = data.values || [];
  } catch (e) {
    if (!/Unable to parse range|not found/i.test(e.message)) throw e; // pestaña todavía no creada
  }
  const lista = filas.filter(r => r[0]).map(filaAUsuario);
  cache = { t: Date.now(), lista };
  return lista;
}
async function guardarUsuario(sheets, u) {
  await L.asegurarTabs(sheets, [{ title: TAB_USUARIOS, cols: COLS_USUARIOS }]);
  const t = L.quoteTab(TAB_USUARIOS);
  const { data } = await sheets.spreadsheets.values.get({ spreadsheetId: L.SHEET_ID, range: t + '!A2:A' });
  const idx = (data.values || []).map(r => normUsuario(r[0])).indexOf(u.usuario);
  if (idx === -1) {
    await sheets.spreadsheets.values.append({
      spreadsheetId: L.SHEET_ID, range: t + '!A2', valueInputOption: 'RAW', insertDataOption: 'INSERT_ROWS',
      requestBody: { values: [usuarioAFila(u)] },
    });
  } else {
    await sheets.spreadsheets.values.update({
      spreadsheetId: L.SHEET_ID, range: t + '!A' + (idx + 2), valueInputOption: 'RAW',
      requestBody: { values: [usuarioAFila(u)] },
    });
  }
  cache = null;
}
const publico = u => ({ usuario: u.usuario, nombre: u.nombre, rol: u.rol, activo: u.activo, cambiar: u.cambiar, creado: u.creado });

/* ---------- sesión en cada petición ---------- */
async function sesionDe(req) {
  const p = leerToken(leerCookie(req, COOKIE));
  if (!p) return null;
  const valido = u => u && u.activo && huella(u.clave) === p.v;
  let u = (await usuarios()).find(x => x.usuario === p.u);
  // Firma válida pero no coincide con la copia en memoria: puede ser un
  // usuario recién creado o una contraseña recién cambiada (cada función de
  // Vercel tiene su copia). Releemos la planilla antes de rechazar.
  if (!valido(u)) u = (await usuarios(null, true)).find(x => x.usuario === p.u);
  return valido(u) ? u : null;
}
/* Devuelve el usuario, o responde 401/403 y devuelve null.
   opciones.admin: solo administradores. opciones.aunqueDebaCambiar: deja
   pasar a quien todavía tiene la contraseña temporal (para cambiarla). */
async function requerirSesion(req, res, opciones) {
  const o = opciones || {};
  let u = null;
  try { u = await sesionDe(req); } catch (e) {
    console.error('sesion:', e.message);
    res.status(500).json({ error: 'sesion', mensaje: 'No se pudo verificar la sesión.' });
    return null;
  }
  if (!u) { res.status(401).json({ error: 'auth', mensaje: 'Iniciá sesión para continuar.' }); return null; }
  if (u.cambiar && !o.aunqueDebaCambiar) { res.status(403).json({ error: 'cambiar', mensaje: 'Tenés que cambiar la contraseña temporal.' }); return null; }
  if (o.admin && u.rol !== 'admin') { res.status(403).json({ error: 'admin', mensaje: 'Solo un administrador puede hacer esto.' }); return null; }
  return u;
}

/* ---------- freno a la fuerza bruta ---------- */
const fallos = new Map();
const VENTANA = 15 * 60 * 1000;
function ipDe(req) {
  return String((req.headers && req.headers['x-forwarded-for']) || (req.socket && req.socket.remoteAddress) || '').split(',')[0].trim();
}
function bloqueado(clave, max) {
  const v = (fallos.get(clave) || []).filter(t => Date.now() - t < VENTANA);
  fallos.set(clave, v);
  return v.length >= max;
}
function anotarFallo(...claves) { claves.forEach(k => fallos.set(k, (fallos.get(k) || []).concat(Date.now()))); }
function limpiarFallos(k) { fallos.delete(k); }

module.exports = {
  TAB_USUARIOS, COLS_USUARIOS, COOKIE, DIAS_SESION, ROLES, MIN_CLAVE,
  hashClave, verificarClave, claveTemporal, claveValida, normUsuario, usuarioValido,
  firmar, leerToken, huella, ponerSesion, borrarSesion,
  usuarios, guardarUsuario, publico, sesionDe, requerirSesion,
  ipDe, bloqueado, anotarFallo, limpiarFallos,
  _limpiarCache() { cache = null; fallos.clear(); },
};
