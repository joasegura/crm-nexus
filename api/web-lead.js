/* Entrada de prospectos desde la web de Nexus.

   POST /api/web-lead   { comercio, nombre, telefono, email, ciudad, provincia,
                          rubro, mensaje, pagina, utm_source, utm_campaign }
   Acepta JSON o un formulario HTML común (application/x-www-form-urlencoded).

   Cada pedido queda como una fila en la pestaña "Web" de la planilla (se crea
   sola), con Lista = "Web Nexus". El CRM lo muestra como LEAD CALIENTE: arriba
   de todo en "Mi día" hasta que alguien lo contacta.

   - Si el mismo teléfono o email ya escribió en las últimas 24 h, no se
     duplica: se anota "Volvió a escribir" en el historial.
   - Si el teléfono o email ya es de un prospecto que lleva un vendedor, el
     lead nuevo se le asigna a ese vendedor (misma cuenta, mismo dueño).

   Quién puede escribir (al menos una de las dos, si no la API queda apagada):
   - CRM_WEB_ORIGENES: dominios de la web separados por coma
     (https://nexus.com.ar,https://www.nexus.com.ar). El formulario puede
     llamar directo desde el navegador.
   - CRM_WEB_KEY: clave para llamar servidor a servidor, en la cabecera
     X-Web-Key (nunca ponerla en el código del navegador).

   Ver docs/WEB-FORM.md. */
const L = require('./_lib.js');
const { obtenerLeads } = require('./_leads.js');
const state = require('./state.js');
const R = require('../js/reglas.js');

const REPETIDO_HORAS = 24;
const LIMITE = { ventanaMs: 10 * 60 * 1000, max: 5 };
const porIp = new Map(); // freno básico contra envíos en masa (por instancia)

function origenes() {
  return String(process.env.CRM_WEB_ORIGENES || '').split(',').map(s => s.trim().replace(/\/$/, '')).filter(Boolean);
}

function cors(req, res) {
  const o = String(req.headers.origin || '').replace(/\/$/, '');
  const ok = !!o && origenes().includes(o);
  if (ok) {
    res.setHeader('Access-Control-Allow-Origin', o);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Max-Age', '86400');
  }
  return ok;
}

function frenado(req) {
  const ip = String(req.headers['x-forwarded-for'] || (req.socket && req.socket.remoteAddress) || '').split(',')[0].trim();
  if (!ip) return false;
  const ahora = Date.now();
  const v = (porIp.get(ip) || []).filter(t => ahora - t < LIMITE.ventanaMs);
  v.push(ahora);
  porIp.set(ip, v);
  return v.length > LIMITE.max;
}

const txt = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000B-\u001F]/g, '').trim().slice(0, n);

function idNuevo() {
  const d = new Date(Date.now() - 3 * 3600000).toISOString(); // hora argentina
  return 'W' + d.slice(2, 10).replace(/-/g, '') + d.slice(11, 19).replace(/:/g, '') + Math.random().toString(36).slice(2, 4).toUpperCase();
}

module.exports = async (req, res) => {
  const origenOk = cors(req, res);
  if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end(); }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (req.method !== 'POST') return res.status(405).json({ error: 'metodo', mensaje: 'Usá POST.' });

  const clave = process.env.CRM_WEB_KEY;
  if (!clave && !origenes().length) {
    return res.status(503).json({ error: 'apagada', mensaje: 'La entrada web está apagada: falta CRM_WEB_ORIGENES o CRM_WEB_KEY.' });
  }
  const conClave = !!clave && !!req.headers['x-web-key'] && L.comparaSegura(req.headers['x-web-key'], clave);
  if (!conClave && !origenOk) return res.status(403).json({ error: 'origen', mensaje: 'Origen no autorizado.' });
  if (!conClave && frenado(req)) return res.status(429).json({ error: 'limite', mensaje: 'Demasiados envíos, probá en unos minutos.' });

  const b = (await L.leerBody(req)) || {};
  // Campo trampa: invisible para personas, los robots lo completan.
  if (txt(b.sitio_web, 200)) return res.status(201).json({ ok: true });

  const d = {
    comercio: txt(b.comercio, 120),
    nombre: txt(b.nombre, 80),
    telefono: txt(b.telefono || b.whatsapp, 40),
    email: txt(b.email, 120).toLowerCase(),
    ciudad: txt(b.ciudad, 80),
    provincia: txt(b.provincia, 60),
    rubro: txt(b.rubro, 60),
    mensaje: txt(b.mensaje, 1000),
    pagina: txt(b.pagina, 300),
    campana: [txt(b.utm_source, 60), txt(b.utm_medium, 60), txt(b.utm_campaign, 80)].filter(Boolean).join(' / '),
  };
  const tel = R.normalizarTelefono(d.telefono);
  if (d.email && !/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(d.email)) d.email = '';
  if (!d.comercio && !d.nombre) return res.status(400).json({ error: 'datos', mensaje: 'Falta el nombre o el comercio.' });
  if (!tel && !d.email) return res.status(400).json({ error: 'datos', mensaje: 'Falta un teléfono o un email para contactarte.' });

  try {
    const sheets = L.getSheets({ write: true });
    await L.asegurarTabs(sheets, [
      { title: L.TAB_WEB, cols: L.COLS_LEADS },
      { title: L.TAB_ACTIVIDAD, cols: L.COLS_ACTIVIDAD },
      { title: L.TAB_GESTION, cols: L.COLS_GESTION },
      { title: L.TAB_CONFIG, cols: L.COLS_CONFIG },
    ]);

    const { leads } = await obtenerLeads();
    const mismo = l => (tel && (l.t || []).some(t => t[0] === tel[0])) || (d.email && (l.m || []).some(m => String(m).toLowerCase() === d.email));
    const ahora = new Date();

    // ¿Ya escribió hace poco? No duplicamos.
    const reciente = leads.find(l => l.l === R.LISTA_WEB && mismo(l) && l.g &&
      ahora - new Date(l.g) < REPETIDO_HORAS * 3600000);
    if (reciente) {
      await L.registrarActividad(sheets, [{ id: reciente.i, tipo: 'web', detalle: 'Volvió a escribir por la web' + (d.mensaje ? ': ' + d.mensaje.slice(0, 200) : ''), quien: 'Web' }]);
      return res.status(200).json({ ok: true, id: reciente.i, repetido: true });
    }

    // ¿Es de una cuenta que ya lleva alguien? Se la damos a esa persona.
    const { db } = await state.cargar(sheets);
    const duenio = leads.filter(mismo).map(l => (db[l.i] || {}).a).find(Boolean) || '';

    const id = idNuevo();
    const info = [
      d.mensaje ? 'Mensaje: ' + d.mensaje : '',
      d.rubro ? 'Rubro que indicó: ' + d.rubro : '',
      d.pagina ? 'Desde: ' + d.pagina : '',
      d.campana ? 'Campaña: ' + d.campana : '',
    ].filter(Boolean).join('\n');
    const rubro = R.RUBROS_LISTA.includes(d.rubro) ? d.rubro : (R.rubroSugerido(d.comercio + ' ' + d.rubro) || '');
    const fila = [id, d.comercio || d.nombre, d.nombre, '', '', d.ciudad, d.provincia, R.LISTA_WEB, ahora.toISOString(),
      tel ? tel[1] + (tel[2] ? '' : ' ?') : '', d.email, rubro, info];

    await sheets.spreadsheets.values.append({
      spreadsheetId: L.SHEET_ID,
      range: L.quoteTab(L.TAB_WEB) + '!A2',
      valueInputOption: 'RAW', // nunca se evalúa como fórmula lo que escribe la web
      insertDataOption: 'INSERT_ROWS',
      requestBody: { values: [fila] },
    });
    const eventos = [{ id, tipo: 'web', detalle: 'Entró por la web' + (d.mensaje ? ': ' + d.mensaje.slice(0, 200) : ''), quien: 'Web' }];
    if (duenio) {
      await state.guardarFila(sheets, L.TAB_GESTION, id, state.recAFila(id, { e: 'nuevo', a: duenio }, 'Web'));
      eventos.push({ id, tipo: 'asignado', detalle: 'Sin asignar → ' + duenio + ' (ya llevaba esta cuenta)', quien: 'Web' });
    }
    await L.registrarActividad(sheets, eventos);
    return res.status(201).json({ ok: true, id, asignado: duenio || undefined });
  } catch (e) {
    console.error('web-lead:', e.message);
    return res.status(500).json({ error: 'interno', mensaje: 'No pudimos registrar tu consulta. Escribinos por WhatsApp.' });
  }
};
