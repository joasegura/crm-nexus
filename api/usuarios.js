/* Administración del equipo (solo administradores).

   GET  /api/usuarios                                   -> { usuarios }
   POST /api/usuarios { op:'crear', usuario, nombre, rol } -> { clave }  (temporal)
   POST /api/usuarios { op:'reset', usuario }              -> { clave }  (temporal)
   POST /api/usuarios { op:'rol', usuario, rol }
   POST /api/usuarios { op:'activo', usuario, activo }

   La contraseña temporal se muestra UNA sola vez; al entrar, la persona la
   tiene que cambiar. Resetear o desactivar corta sus sesiones abiertas. */
const L = require('./_lib.js');
const A = require('./_auth.js');

module.exports = async (req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  const yo = await A.requerirSesion(req, res, { admin: true });
  if (!yo) return;

  try {
    const sheets = L.getSheets({ write: true });
    const lista = await A.usuarios(sheets, true);

    if (req.method === 'GET') return res.status(200).json({ usuarios: lista.map(A.publico) });
    if (req.method !== 'POST') return res.status(405).json({ error: 'metodo', mensaje: 'Usá GET o POST.' });

    const b = (await L.leerBody(req)) || {};
    const usuario = A.normUsuario(b.usuario);
    const u = lista.find(x => x.usuario === usuario);
    const firma = { quien: yo.nombre };
    const evento = det => L.registrarActividad(sheets, [{ id: 'usuario:' + usuario, tipo: 'acceso', detalle: det, quien: yo.nombre }]).catch(() => {});
    const admins = lista.filter(x => x.rol === 'admin' && x.activo);

    if (b.op === 'crear') {
      if (!A.usuarioValido(usuario)) return res.status(400).json({ error: 'datos', mensaje: 'Usuario inválido: letras, números, punto, guion o @ (3 a 60).' });
      if (u) return res.status(409).json({ error: 'existe', mensaje: 'Ya existe ese usuario.' });
      const nombre = String(b.nombre || '').trim().slice(0, 60);
      if (!nombre) return res.status(400).json({ error: 'datos', mensaje: 'Falta el nombre.' });
      const clave = A.claveTemporal();
      await A.guardarUsuario(sheets, Object.assign({ usuario, nombre, rol: A.ROLES.includes(b.rol) ? b.rol : 'vendedor', clave: A.hashClave(clave), activo: true, cambiar: true }, firma));
      await evento('Alta de ' + nombre + ' (' + (b.rol === 'admin' ? 'admin' : 'vendedor') + ')');
      return res.status(201).json({ ok: true, clave });
    }

    if (!u) return res.status(404).json({ error: 'no-existe', mensaje: 'No existe ese usuario.' });

    if (b.op === 'reset') {
      const clave = A.claveTemporal();
      await A.guardarUsuario(sheets, Object.assign({}, u, { clave: A.hashClave(clave), cambiar: true }, firma));
      await evento('Contraseña reseteada');
      return res.status(200).json({ ok: true, clave });
    }
    if (b.op === 'rol') {
      if (!A.ROLES.includes(b.rol)) return res.status(400).json({ error: 'datos', mensaje: 'Rol inválido.' });
      if (u.rol === 'admin' && b.rol !== 'admin' && admins.length <= 1) return res.status(400).json({ error: 'ultimo', mensaje: 'Tiene que quedar al menos un administrador.' });
      await A.guardarUsuario(sheets, Object.assign({}, u, { rol: b.rol }, firma));
      await evento('Rol: ' + b.rol);
      return res.status(200).json({ ok: true });
    }
    if (b.op === 'activo') {
      const activo = !!b.activo;
      if (!activo && u.usuario === yo.usuario) return res.status(400).json({ error: 'propio', mensaje: 'No podés desactivarte a vos mismo.' });
      if (!activo && u.rol === 'admin' && admins.length <= 1) return res.status(400).json({ error: 'ultimo', mensaje: 'Tiene que quedar al menos un administrador.' });
      await A.guardarUsuario(sheets, Object.assign({}, u, { activo }, firma));
      await evento(activo ? 'Reactivado' : 'Desactivado');
      return res.status(200).json({ ok: true });
    }
    return res.status(400).json({ error: 'op', mensaje: 'Operación desconocida.' });
  } catch (e) {
    console.error('usuarios:', e.message);
    return res.status(500).json({ error: 'interno', mensaje: 'No se pudo guardar el cambio.' });
  }
};
