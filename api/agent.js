/* API para los agentes de IA (ai-office).

   Es la puerta de entrada de los agentes al CRM: leen el pipeline ya cruzado
   (prospecto + estado de gestión + reglas comerciales) y registran lo que
   hacen. Todo lo que escribe un agente queda firmado "IA · <nombre>" en la
   planilla y en el historial, igual que un vendedor.

   Autenticación: cabecera X-Agent-Key igual a la variable CRM_AGENT_KEY. Es
   una clave aparte de la del equipo para poder revocarla sin cambiar la de
   los vendedores. Sin CRM_AGENT_KEY la API queda apagada (503).

   GET  /api/agent?accion=resumen
   GET  /api/agent?accion=lista[&estado=cont][&agenda=atrasado|hoy|sin-fecha]
                              [&asignado=Ana][&rubro=Heladería][&provincia=CABA]
                              [&nucleo=1|0][&libres=1|0][&caliente=1][&lista=...][&q=texto][&limite=50]
   GET  /api/agent?accion=lead&id=C012
   POST /api/agent  { op:'actualizar', id, agente, cambios:{estado, volver,
                      asignado, rubro, motivo}, nota }

   Ver docs/AI-OFFICE.md para el contrato completo. */
const L = require('./_lib.js');
const { obtenerLeads } = require('./_leads.js');
const state = require('./state.js');
const R = require('../js/reglas.js');

function autorizadoAgente(req, res) {
  const clave = process.env.CRM_AGENT_KEY;
  if (!clave) {
    res.status(503).json({ error: 'apagada', mensaje: 'La API de agentes está apagada: falta CRM_AGENT_KEY.' });
    return false;
  }
  const enviada = req.headers['x-agent-key'] || '';
  if (enviada && L.comparaSegura(enviada, clave)) return true;
  res.status(401).json({ error: 'auth', mensaje: 'X-Agent-Key incorrecta o faltante.' });
  return false;
}

function vista(l, rec, cuenta, porId, ref) {
  const r = rec || { e: 'nuevo' };
  return {
    id: l.i,
    comercio: l.c,
    contacto: l.n,
    ciudad: l.y,
    provincia: l.p,
    direccion: l.d,
    cuit: l.q,
    lista: R.nombreLista(l),
    nucleo: R.esNucleo(l),
    libresFriday: R.esLibres(l),
    caliente: R.esCaliente(l, r),
    ingresoWeb: R.ingresoWeb(l) ? new Date(R.ingresoWeb(l)).toISOString() : '',
    estadoEnLista: l.g || '',
    infoOrigen: l.x || '',
    rubro: R.rubroDe(l, r),
    rubroConfirmado: !!r.r,
    telefonos: (l.t || []).map(t => ({ numero: t[1], whatsapp: 'https://wa.me/' + t[0], dudoso: !t[2] })),
    emails: l.m || [],
    estado: r.e || 'nuevo',
    estadoTexto: (R.EST[r.e] || R.EST.nuevo).t,
    notas: r.n || '',
    escrito: r.t || '',
    volver: r.f || '',
    asignado: r.a || '',
    motivo: r.mo || '',
    onboarding: R.ONBOARDING.map((txt, k) => ({ paso: txt, hecho: String(r.ck || '')[k] === '1' })),
    ultimaEdicion: r.by ? { quien: r.by, cuando: r.at } : null,
    agenda: R.agenda(r, ref),
    prioridad: R.prioridad(l, r, ref),
    proximoPaso: R.GUION[r.e || 'nuevo'],
    plantillaSugerida: R.TPL_POR_ESTADO[r.e || 'nuevo'],
    mismaCuenta: (cuenta || []).filter(x => x !== l.i).map(x => ({ id: x, comercio: (porId[x] || {}).c })),
    prueba: R.esPrueba(l),
    exterior: R.esExterior(l),
  };
}

async function contexto() {
  const sheets = L.getSheets({ write: true });
  await L.asegurarTabs(sheets, [
    { title: L.TAB_GESTION, cols: L.COLS_GESTION },
    { title: L.TAB_CONFIG, cols: L.COLS_CONFIG },
    { title: L.TAB_ACTIVIDAD, cols: L.COLS_ACTIVIDAD },
  ]);
  const [{ leads }, estado] = await Promise.all([obtenerLeads(), state.cargar(sheets)]);
  const porId = Object.fromEntries(leads.map(l => [l.i, l]));
  const cuentas = R.cuentas(leads);
  const ref = R.hoy();
  const todos = leads.map(l => vista(l, estado.db[l.i], cuentas[l.i], porId, ref));
  return { sheets, leads, porId, estado, todos };
}

function resumen(todos, actividad) {
  const porEstado = {};
  const porAgenda = { atrasado: 0, hoy: 0, 'sin-fecha': 0 };
  const porAsignado = {};
  for (const v of todos) {
    porEstado[v.estado] = (porEstado[v.estado] || 0) + 1;
    if (porAgenda[v.agenda] !== undefined) porAgenda[v.agenda]++;
    const a = v.asignado || 'Sin asignar';
    porAsignado[a] = porAsignado[a] || { total: 0, activos: 0, clientes: 0, atrasados: 0 };
    porAsignado[a].total++;
    if (R.ACTIVOS.includes(v.estado)) porAsignado[a].activos++;
    if (v.estado === 'cliente') porAsignado[a].clientes++;
    if (v.agenda === 'atrasado') porAsignado[a].atrasados++;
  }
  const hace7 = Date.now() - 7 * 86400000;
  const semana = (actividad || []).filter(e => new Date(e.at).getTime() >= hace7);
  return {
    total: todos.length,
    nucleo: todos.filter(v => v.nucleo && !v.prueba).length,
    libresFriday: todos.filter(v => v.libresFriday && !v.prueba).length,
    calientes: todos.filter(v => v.caliente && !v.prueba).length,
    contactables: todos.filter(v => !v.prueba && !v.exterior && (v.telefonos.length || v.emails.length)).length,
    porEstado, porAgenda, porAsignado,
    ultimos7dias: {
      eventos: semana.length,
      contactados: semana.filter(e => e.tipo === 'estado' && /→ Contactado/.test(e.det)).length,
      clientesNuevos: semana.filter(e => e.tipo === 'estado' && /→ Cliente/.test(e.det)).length,
    },
  };
}

function filtrar(todos, q) {
  let out = todos;
  if (q.estado) out = out.filter(v => v.estado === q.estado);
  if (q.agenda) out = out.filter(v => v.agenda === q.agenda);
  if (q.asignado) out = out.filter(v => (q.asignado === '-' ? !v.asignado : v.asignado === q.asignado));
  if (q.rubro) out = out.filter(v => v.rubro === q.rubro);
  if (q.nucleo === '1') out = out.filter(v => v.nucleo);
  if (q.nucleo === '0') out = out.filter(v => !v.nucleo);
  if (q.libres === '1') out = out.filter(v => v.libresFriday);
  if (q.caliente === '1') out = out.filter(v => v.caliente);
  if (q.libres === '0') out = out.filter(v => !v.libresFriday);
  if (q.lista) out = out.filter(v => v.lista === q.lista);
  if (q.provincia) out = out.filter(v => v.provincia === q.provincia);
  if (q.q) {
    const t = String(q.q).toLowerCase();
    out = out.filter(v => (v.comercio + ' ' + v.contacto + ' ' + v.ciudad + ' ' + v.notas).toLowerCase().includes(t));
  }
  if (q.incluirPruebas !== '1') out = out.filter(v => !v.prueba);
  out = out.slice().sort((a, b) => b.prioridad - a.prioridad);
  const limite = Math.min(Math.max(parseInt(q.limite, 10) || 50, 1), 600);
  return { total: out.length, leads: out.slice(0, limite) };
}

async function actualizar(ctx, body) {
  const id = String(body.id || '');
  if (!ctx.porId[id]) return { code: 404, json: { error: 'id', mensaje: 'No existe el prospecto ' + id } };
  const agente = String(body.agente || 'Agente').slice(0, 40);
  const quien = 'IA · ' + agente;
  const c = body.cambios || {};
  const antes = Object.assign({ e: 'nuevo', n: '', t: '', f: '', tpl: '', a: '', r: '', ck: '', mo: '' },
    ctx.estado.db[id] || {});
  const rec = Object.assign({}, antes);
  const eventos = [];

  if (c.estado !== undefined) {
    if (!R.EST[c.estado]) return { code: 400, json: { error: 'estado', mensaje: 'Estado inválido. Usá: ' + Object.keys(R.EST).join(', ') } };
    if (c.estado !== rec.e) {
      eventos.push({ tipo: 'estado', detalle: R.EST[rec.e].t + ' → ' + R.EST[c.estado].t });
      rec.e = c.estado;
      if (rec.e !== 'nuevo' && !rec.t) rec.t = R.hoy();
      // Misma regla que el sitio: un prospecto vivo nunca queda sin fecha.
      if (!rec.f && R.DIAS_SEGUIMIENTO[rec.e] && c.volver === undefined) rec.f = R.sumarDias(R.DIAS_SEGUIMIENTO[rec.e]);
      if (rec.e === 'desc') rec.f = '';
    }
  }
  if (c.volver !== undefined) {
    if (c.volver && !/^\d{4}-\d{2}-\d{2}$/.test(c.volver)) return { code: 400, json: { error: 'volver', mensaje: 'volver tiene que ser AAAA-MM-DD o vacío.' } };
    rec.f = c.volver || '';
  }
  if (c.asignado !== undefined && c.asignado !== rec.a) {
    eventos.push({ tipo: 'asignado', detalle: (rec.a || 'Sin asignar') + ' → ' + (c.asignado || 'Sin asignar') });
    rec.a = String(c.asignado || '').slice(0, 60);
  }
  if (c.rubro !== undefined) rec.r = String(c.rubro || '').slice(0, 60);
  if (c.motivo !== undefined) rec.mo = String(c.motivo || '').slice(0, 120);
  if (body.nota) {
    const nota = String(body.nota).slice(0, 1000);
    rec.n = (rec.n ? rec.n + '\n' : '') + '[' + R.hoy() + ' ' + quien + '] ' + nota;
    eventos.push({ tipo: 'nota', detalle: nota.slice(0, 200) });
  }

  await state.guardarFila(ctx.sheets, L.TAB_GESTION, id, state.recAFila(id, rec, quien));
  if (eventos.length) {
    try { await L.registrarActividad(ctx.sheets, eventos.map(e => Object.assign({ id, quien }, e))); }
    catch (e) { console.error('No se pudo registrar actividad:', e.message); }
  }
  rec.by = quien; rec.at = new Date().toISOString();
  const cuentas = R.cuentas(ctx.leads);
  return { code: 200, json: { ok: true, lead: vista(ctx.porId[id], rec, cuentas[id], ctx.porId, R.hoy()) } };
}

module.exports = async (req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  if (!autorizadoAgente(req, res)) return;
  if (!L.SHEET_ID) {
    return res.status(503).json({ error: 'sin-sheet', mensaje: 'Falta GOOGLE_SHEET_ID: la API de agentes necesita la planilla.' });
  }

  try {
    const ctx = await contexto();
    if (req.method === 'GET') {
      const q = req.query || Object.fromEntries(new URL(req.url, 'http://x').searchParams);
      const accion = q.accion || 'resumen';
      if (accion === 'resumen') return res.status(200).json(Object.assign({ ok: true }, resumen(ctx.todos, ctx.estado.actividad)));
      if (accion === 'lista') return res.status(200).json(Object.assign({ ok: true }, filtrar(ctx.todos, q)));
      if (accion === 'lead') {
        const v = ctx.todos.find(x => x.id === q.id);
        if (!v) return res.status(404).json({ error: 'id', mensaje: 'No existe el prospecto ' + q.id });
        const historial = ctx.estado.actividad.filter(e => e.id === q.id).slice(-30);
        return res.status(200).json({ ok: true, lead: v, historial });
      }
      return res.status(400).json({ error: 'accion', mensaje: 'accion: resumen, lista o lead.' });
    }
    if (req.method === 'POST') {
      const body = await L.leerBody(req);
      if (!body || body.op !== 'actualizar') return res.status(400).json({ error: 'op', mensaje: 'Usá { op:"actualizar", id, cambios, nota, agente }.' });
      const r = await actualizar(ctx, body);
      return res.status(r.code).json(r.json);
    }
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ error: 'metodo', mensaje: 'Usá GET o POST.' });
  } catch (err) {
    console.error('Error en /api/agent:', err.message);
    return res.status(500).json({ error: 'interno', mensaje: String(err.message).slice(0, 300) });
  }
};
