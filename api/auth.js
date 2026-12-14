/* Ingreso al CRM.

   GET  /api/auth                       -> { sesion } o 401 { setup }
   POST /api/auth { op:'login', usuario, clave }
   POST /api/auth { op:'logout' }
   POST /api/auth { op:'cambiar', actual, nueva }       (la propia contraseña)
   POST /api/auth { op:'setup', claveEquipo, usuario, nombre, clave }
        Solo mientras no hay ningún usuario: crea el primer administrador.
        Pide la contraseña compartida anterior (CRM_PASSWORD) para probar que
        quien lo hace ya tenía acceso. Después, CRM_PASSWORD deja de servir
        para entrar. */
const L = require('./_lib.js');
const A = require('./_auth.js');

const MAX_FALLOS_USUARIO = 6;
const MAX_FALLOS_IP = 20;
const espera = ms => new Promise(r => setTimeout(r, ms));

module.exports = async (req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  if (!L.SHEET_ID) return res.status(503).json({ error: 'sin-sheet', mensaje: 'Falta GOOGLE_SHEET_ID.' });

  try {
    const sheets = L.getSheets({ write: true });

    if (req.method === 'GET') {
      const u = await A.sesionDe(req);
      if (u) return res.status(200).json({ sesion: A.publico(u) });
      // Si la copia en memoria dice "no hay usuarios", confirmamos con la
      // planilla: alguien pudo haber creado el primero hace segundos.
      const hay = (await A.usuarios(sheets)).length > 0 || (await A.usuarios(sheets, true)).length > 0;
      return res.status(401).json({ error: 'auth', setup: !hay });
    }
    if (req.method !== 'POST') return res.status(405).json({ error: 'metodo', mensaje: 'Usá GET o POST.' });

    const b = (await L.leerBody(req)) || {};
    const ip = A.ipDe(req);

    if (b.op === 'logout') { A.borrarSesion(res); return res.status(200).json({ ok: true }); }

    if (b.op === 'login') {
      const usuario = A.normUsuario(b.usuario);
      if (A.bloqueado('u:' + usuario, MAX_FALLOS_USUARIO) || A.bloqueado('ip:' + ip, MAX_FALLOS_IP)) {
        return res.status(429).json({ error: 'bloqueado', mensaje: 'Demasiados intentos fallidos. Esperá 15 minutos o pedile a un administrador que te resetee la contraseña.' });
      }
      const u = (await A.usuarios(sheets, true)).find(x => x.usuario === usuario);
      // Se verifica igual aunque el usuario no exista, para no revelar cuáles existen por el tiempo de respuesta.
      const ok = A.verificarClave(String(b.clave || ''), u ? u.clave : A.hashClave('x'));
      if (!u || !ok || !u.activo) {
        A.anotarFallo('u:' + usuario, 'ip:' + ip);
        await espera(400);
        return res.status(401).json({ error: 'credenciales', mensaje: u && ok && !u.activo ? 'Tu usuario está desactivado.' : 'Usuario o contraseña incorrectos.' });
      }
      A.limpiarFallos('u:' + usuario);
      A.ponerSesion(res, u);
      return res.status(200).json({ sesion: A.publico(u) });
    }

    if (b.op === 'setup') {
      const lista = await A.usuarios(sheets, true);
      if (lista.length) return res.status(409).json({ error: 'hecho', mensaje: 'Ya hay usuarios creados: entrá con el tuyo.' });
      if (!process.env.CRM_PASSWORD) return res.status(503).json({ error: 'sin-clave', mensaje: 'Para crear el primer administrador hace falta CRM_PASSWORD en Vercel.' });
      if (A.bloqueado('ip:' + ip, MAX_FALLOS_IP)) return res.status(429).json({ error: 'bloqueado', mensaje: 'Demasiados intentos. Esperá 15 minutos.' });
      if (!L.comparaSegura(String(b.claveEquipo || ''), process.env.CRM_PASSWORD)) {
        A.anotarFallo('ip:' + ip);
        await espera(400);
        return res.status(401).json({ error: 'credenciales', mensaje: 'La contraseña actual del equipo no es correcta.' });
      }
      const usuario = A.normUsuario(b.usuario);
      if (!A.usuarioValido(usuario)) return res.status(400).json({ error: 'datos', mensaje: 'El usuario solo puede tener letras, números, punto, guion o @ (3 a 60).' });
      const nombre = String(b.nombre || '').trim().slice(0, 60);
      if (!nombre) return res.status(400).json({ error: 'datos', mensaje: 'Falta tu nombre.' });
      const mal = A.claveValida(b.clave);
      if (mal) return res.status(400).json({ error: 'clave', mensaje: mal });
      const u = { usuario, nombre, rol: 'admin', clave: A.hashClave(b.clave), activo: true, cambiar: false, quien: 'Configuración inicial' };
      await A.guardarUsuario(sheets, u);
      A.ponerSesion(res, u);
      return res.status(201).json({ sesion: A.publico(u) });
    }

    if (b.op === 'cambiar') {
      const u = await A.requerirSesion(req, res, { aunqueDebaCambiar: true });
      if (!u) return;
      if (!A.verificarClave(String(b.actual || ''), u.clave)) {
        A.anotarFallo('u:' + u.usuario);
        return res.status(401).json({ error: 'credenciales', mensaje: 'La contraseña actual no es correcta.' });
      }
      const mal = A.claveValida(b.nueva);
      if (mal) return res.status(400).json({ error: 'clave', mensaje: mal });
      if (b.nueva === b.actual) return res.status(400).json({ error: 'clave', mensaje: 'La nueva tiene que ser distinta de la actual.' });
      const nu = Object.assign({}, u, { clave: A.hashClave(b.nueva), cambiar: false });
      await A.guardarUsuario(sheets, nu);
      A.ponerSesion(res, nu); // las demás sesiones de esta persona quedan cerradas
      return res.status(200).json({ sesion: A.publico(nu) });
    }

    return res.status(400).json({ error: 'op', mensaje: 'Operación desconocida.' });
  } catch (e) {
    console.error('auth:', e.message);
    return res.status(500).json({ error: 'interno', mensaje: 'No se pudo completar el ingreso.' });
  }
};
