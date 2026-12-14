/* Capa de sincronización con el backend (Google Sheets vía /api/state).

   Antes esto era un shim sobre localStorage y cada persona tenía sus propias
   notas. Ahora el estado es compartido: lo que guarda uno lo ve el resto.

   En localStorage quedan solo dos cosas, que son de cada navegador y no del
   equipo: la contraseña (para no pedirla en cada visita) y el nombre de quien
   está usando la app. */
(function () {
  // Restos de la versión con contraseña compartida: se borran del navegador.
  try { localStorage.removeItem('crm-nexus-pass'); localStorage.removeItem('crm-nexus-quien'); } catch (e) { /* modo privado */ }

  // Al escribir notas no mandamos una petición por tecla: esperamos a que la
  // persona deje de escribir. Google limita ~60 escrituras por minuto.
  const ESPERA_MS = 900;

  const pendientes = new Map();   // id -> rec por guardar
  const eventosPend = new Map();  // id -> [eventos de historial] por mandar
  const timers = new Map();       // id -> timeout
  let enVuelo = 0;

  const sync = {
    quienes: [],
    actividad: [],

    // Quién está usando la app: viene de la sesión del servidor (cookie
    // HttpOnly que el JavaScript no puede leer), no de lo que se escriba acá.
    sesion: null,
    get quien() { return (this.sesion && this.sesion.nombre) || ''; },
    get esAdmin() { return !!this.sesion && this.sesion.rol === 'admin'; },

    // Los sobrescribe app.js para reflejar el estado en pantalla.
    onEstado: function () {},
    onError: function () {},
    onCambioRemoto: function () {},
    onSesionVencida: function () {},

    async pedir(url, opts) {
      const o = Object.assign({ credentials: 'same-origin' }, opts || {});
      o.headers = Object.assign({ 'Content-Type': 'application/json' }, o.headers || {});
      const res = await fetch(url, o);
      if (res.status === 401 || (res.status === 403 && url !== '/api/auth')) {
        const d = await res.clone().json().catch(() => ({}));
        if (res.status === 401 || d.error === 'cambiar') {
          const err = new Error(d.mensaje || 'auth');
          err.auth = true; err.codigo = d.error;
          this.onSesionVencida(err);
          throw err;
        }
      }
      return res;
    },

    /* ---------- sesión ---------- */
    async verSesion() {
      const res = await fetch('/api/auth', { credentials: 'same-origin' });
      const d = await res.json().catch(() => ({}));
      if (res.ok) { this.sesion = d.sesion; return { sesion: d.sesion }; }
      this.sesion = null;
      return { setup: !!d.setup, error: res.status === 401 ? '' : (d.mensaje || 'No se pudo verificar el ingreso.') };
    },
    async auth(cuerpo) {
      const res = await fetch('/api/auth', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.mensaje || 'No se pudo completar.');
      if (d.sesion) this.sesion = d.sesion;
      return d;
    },
    entrar(usuario, clave) { return this.auth({ op: 'login', usuario, clave }); },
    configurar(datos) { return this.auth(Object.assign({ op: 'setup' }, datos)); },
    cambiarClave(actual, nueva) { return this.auth({ op: 'cambiar', actual, nueva }); },
    async salir() {
      await this.vaciarTodo().catch(() => {});
      await this.auth({ op: 'logout' }).catch(() => {});
      this.sesion = null;
    },

    /* ---------- equipo (solo administradores) ---------- */
    async usuarios(cuerpo) {
      const res = await this.pedir('/api/usuarios', cuerpo ? { method: 'POST', body: JSON.stringify(cuerpo) } : {});
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.mensaje || 'No se pudo completar.');
      return d;
    },

    async leads() {
      const res = await this.pedir('/api/leads');
      return res.json();
    },

    async cargarEstado() {
      const res = await this.pedir('/api/state');
      const d = await res.json();
      if (!res.ok) throw new Error(d.mensaje || 'No se pudo leer el estado compartido.');
      this.quienes = d.quienes || [];
      this.actividad = d.actividad || [];
      return d;
    },

    /* Guardado por lead, con espera. Si alguien sigue editando el mismo lead,
       se reemplaza lo pendiente en vez de encolar otra escritura. */
    guardarLead(id, rec, eventos) {
      pendientes.set(id, JSON.parse(JSON.stringify(rec)));
      // Los eventos se acumulan (no se reemplazan): dos cambios de etapa
      // seguidos son dos líneas del historial.
      if (eventos && eventos.length) eventosPend.set(id, (eventosPend.get(id) || []).concat(eventos));
      clearTimeout(timers.get(id));
      timers.set(id, setTimeout(() => this.vaciar(id), ESPERA_MS));
      this.onEstado('pendiente');
    },

    async vaciar(id) {
      const rec = pendientes.get(id);
      if (!rec) return;
      const eventos = eventosPend.get(id) || [];
      pendientes.delete(id);
      eventosPend.delete(id);
      timers.delete(id);
      enVuelo++;
      this.onEstado('guardando');
      try {
        const res = await this.pedir('/api/state', {
          method: 'POST',
          body: JSON.stringify({ op: 'lead', id, rec, eventos, quien: this.quien }),
        });
        const d = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(d.mensaje || 'Error al guardar.');
        this.onEstado(--enVuelo > 0 ? 'guardando' : 'guardado');
        return d;
      } catch (e) {
        enVuelo--;
        // Lo devolvemos a la cola para no perder el cambio.
        if (!pendientes.has(id)) pendientes.set(id, rec);
        if (eventos.length) eventosPend.set(id, eventos.concat(eventosPend.get(id) || []));
        this.onEstado('error');
        this.onError(e.auth ? 'Se cerró la sesión. Recargá la página.' : ('No se pudo guardar: ' + e.message));
        throw e;
      }
    },

    /* Fuerza el guardado de todo lo pendiente. Se usa al cerrar la pestaña. */
    async vaciarTodo() {
      const ids = [...pendientes.keys()];
      for (const id of ids) {
        clearTimeout(timers.get(id));
        await this.vaciar(id).catch(() => {});
      }
    },

    hayPendientes() { return pendientes.size > 0 || enVuelo > 0; },

    /* Importar un respaldo: se manda todo junto, no lead por lead. */
    async guardarBulk(db) {
      this.onEstado('guardando');
      const res = await this.pedir('/api/state', {
        method: 'POST',
        body: JSON.stringify({ op: 'bulk', db, quien: this.quien }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { this.onEstado('error'); throw new Error(d.mensaje || 'Error al importar.'); }
      this.onEstado('guardado');
      return d;
    },

    async guardarTpl(tpl) {
      this.onEstado('guardando');
      try {
        const res = await this.pedir('/api/state', {
          method: 'POST',
          body: JSON.stringify({ op: 'tpl', tpl, quien: this.quien }),
        });
        if (!res.ok) {
          const d = await res.json().catch(() => ({}));
          throw new Error(d.mensaje || 'Error al guardar las plantillas.');
        }
        this.onEstado('guardado');
      } catch (e) {
        this.onEstado('error');
        this.onError('No se pudieron guardar las plantillas: ' + e.message);
      }
    },
  };

  // Si alguien cierra la pestaña con cambios sin mandar, intentamos avisarle.
  window.addEventListener('beforeunload', e => {
    if (sync.hayPendientes()) { e.preventDefault(); e.returnValue = ''; }
  });

  window.sync = sync;
})();
