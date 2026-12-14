/* Estado de gestión compartido por el equipo, guardado en Google Sheets.

   GET  /api/state          -> { db, tpl, quienes, actividad }
   POST /api/state          -> guarda UNA cosa por vez:
        { op:'lead', id, rec, quien, eventos? }  una fila de Gestion (+ historial)
        { op:'bulk', db, quien }                 importar un respaldo
        { op:'tpl',  tpl, quien }                las plantillas de mensajes

   Se escribe por fila a propósito: dos vendedores trabajando sobre leads
   distintos no se pisan. Sobre el MISMO lead, gana el último que guarda; por
   eso cada fila registra quién y cuándo. */
const L = require('./_lib.js');
const A = require('./_auth.js');

// Columnas: ID, Estado, Notas, Escrito, Volver, Plantilla, Quien, Cuando,
//           Asignado, Rubro, Onboarding, Motivo
function filaARec(r) {
  return {
    e: r[1] || 'nuevo',
    n: r[2] || '',
    t: r[3] || '',
    f: r[4] || '',
    tpl: r[5] || '',
    by: r[6] || '',
    at: r[7] || '',
    a: r[8] || '',
    r: r[9] || '',
    ck: r[10] || '',
    mo: r[11] || '',
  };
}

function recAFila(id, rec, quien) {
  return [
    id,
    rec.e || 'nuevo',
    rec.n || '',
    rec.t || '',
    rec.f || '',
    rec.tpl || '',
    quien || '',
    new Date().toISOString(),
    String(rec.a || '').slice(0, 60),
    String(rec.r || '').slice(0, 60),
    String(rec.ck || '').replace(/[^01]/g, '').slice(0, 20),
    String(rec.mo || '').slice(0, 120),
  ];
}

// Cuántas filas del historial devolvemos al sitio: alcanza para el tablero
// de los últimos 30 días de un equipo chico sin mandar la planilla entera.
const MAX_ACTIVIDAD = 3000;

async function cargar(sheets) {
  const gestion = L.quoteTab(L.TAB_GESTION);
  const config = L.quoteTab(L.TAB_CONFIG);
  const actividad = L.quoteTab(L.TAB_ACTIVIDAD);
  const { data } = await sheets.spreadsheets.values.batchGet({
    spreadsheetId: L.SHEET_ID,
    ranges: [
      gestion + '!A2:' + L.ULTIMA_COL_GESTION,
      config + '!A2:D',
      actividad + '!A2:E',
      gestion + '!A1:' + L.ULTIMA_COL_GESTION + '1',
    ],
  });
  const filasGestion = (data.valueRanges[0] || {}).values || [];
  const filasConfig = (data.valueRanges[1] || {}).values || [];
  const filasActividad = (data.valueRanges[2] || {}).values || [];
  const encabezados = ((data.valueRanges[3] || {}).values || [])[0];

  // Planilla creada con la versión anterior (A-H): completamos I-L.
  await L.completarEncabezados(sheets, L.TAB_GESTION, L.COLS_GESTION, encabezados);

  const db = {};
  const quienes = new Set();
  for (const r of filasGestion) {
    if (!r[0]) continue;
    db[r[0]] = filaARec(r);
    if (r[6]) quienes.add(r[6]);
  }

  let tpl = null;
  for (const r of filasConfig) {
    if (r[0] === 'tpl' && r[1]) {
      try { tpl = JSON.parse(r[1]); } catch (e) { /* config corrupta, la ignoramos */ }
    }
  }
  // Los asignados también son parte del equipo, aunque todavía no editaron.
  Object.values(db).forEach(r => { if (r.a) quienes.add(r.a); });

  const desde = filasActividad.length > MAX_ACTIVIDAD ? filasActividad.length - MAX_ACTIVIDAD : 0;
  const act = filasActividad.slice(desde)
    .filter(r => r[0] && r[1])
    .map(r => ({ at: r[0], id: r[1], tipo: r[2] || '', det: r[3] || '', by: r[4] || '' }));

  return { db, tpl, quienes: [...quienes].sort(), actividad: act };
}

/* Busca en qué fila está el ID y actualiza esa sola; si no está, la agrega.
   Dos llamadas a la API (leer la columna de IDs + escribir), que es el precio
   de no reescribir la planilla entera en cada cambio. */
async function guardarFila(sheets, tab, clave, valores) {
  const t = L.quoteTab(tab);
  const { data } = await sheets.spreadsheets.values.get({
    spreadsheetId: L.SHEET_ID,
    range: t + '!A2:A',
  });
  const ids = (data.values || []).map(r => r[0]);
  const idx = ids.indexOf(clave);

  if (idx === -1) {
    await sheets.spreadsheets.values.append({
      spreadsheetId: L.SHEET_ID,
      range: t + '!A2',
      valueInputOption: 'RAW',
      insertDataOption: 'INSERT_ROWS',
      requestBody: { values: [valores] },
    });
    return { fila: ids.length + 2, nueva: true };
  }
  const fila = idx + 2; // +1 por el encabezado, +1 porque las filas arrancan en 1
  await sheets.spreadsheets.values.update({
    spreadsheetId: L.SHEET_ID,
    range: t + '!A' + fila,
    valueInputOption: 'RAW',
    requestBody: { values: [valores] },
  });
  return { fila, nueva: false };
}

module.exports = async (req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');

  const yo = await A.requerirSesion(req, res);
  if (!yo) return;

  if (!L.SHEET_ID) {
    return res.status(503).json({
      error: 'sin-sheet',
      mensaje: 'Falta GOOGLE_SHEET_ID: el estado compartido necesita la planilla.',
    });
  }

  try {
    const sheets = L.getSheets({ write: true });
    await L.asegurarTabs(sheets, [
      { title: L.TAB_GESTION, cols: L.COLS_GESTION },
      { title: L.TAB_CONFIG, cols: L.COLS_CONFIG },
      { title: L.TAB_ACTIVIDAD, cols: L.COLS_ACTIVIDAD },
    ]);

    if (req.method === 'GET') {
      const estado = await cargar(sheets);
      return res.status(200).json(Object.assign({ ok: true }, estado));
    }

    if (req.method === 'POST') {
      const body = await L.leerBody(req);
      if (!body || !body.op) {
        return res.status(400).json({ error: 'body', mensaje: 'Falta "op" en el cuerpo.' });
      }
      // Firma con la identidad de la sesión, no con lo que diga el navegador.
      const quien = yo.nombre;
      if ((body.op === 'bulk' || body.op === 'tpl') && yo.rol !== 'admin') {
        return res.status(403).json({ error: 'admin', mensaje: 'Solo un administrador puede hacer esto.' });
      }

      if (body.op === 'lead') {
        if (!body.id) return res.status(400).json({ error: 'body', mensaje: 'Falta "id".' });
        const r = await guardarFila(
          sheets, L.TAB_GESTION, String(body.id), recAFila(String(body.id), body.rec || {}, quien)
        );
        // Historial: cambios de etapa, asignaciones. Si falla no perdemos el
        // guardado del lead, que es lo importante.
        if (Array.isArray(body.eventos) && body.eventos.length) {
          try {
            await L.registrarActividad(sheets, body.eventos.slice(0, 5).map(e => ({
              id: body.id, tipo: e.tipo, detalle: e.detalle, quien,
            })));
          } catch (e) { console.error('No se pudo registrar actividad:', e.message); }
        }
        return res.status(200).json({ ok: true, id: body.id, quien, at: new Date().toISOString(), fila: r.fila });
      }

      /* Importar un respaldo toca cientos de leads. Una petición por lead
         reventaría la cuota de Google (~60 escrituras/minuto), así que
         resolvemos todo en dos llamadas: un batchUpdate para las filas que ya
         existen y un append para las nuevas. */
      if (body.op === 'bulk') {
        const db = body.db || {};
        const ids = Object.keys(db);
        if (!ids.length) return res.status(200).json({ ok: true, escritos: 0 });

        const t = L.quoteTab(L.TAB_GESTION);
        const { data } = await sheets.spreadsheets.values.get({
          spreadsheetId: L.SHEET_ID,
          range: t + '!A2:A',
        });
        const existentes = (data.values || []).map(r => r[0]);
        const posicion = new Map(existentes.map((id, k) => [id, k + 2]));

        const actualizar = [];
        const agregar = [];
        for (const id of ids) {
          const valores = recAFila(id, db[id] || {}, quien);
          if (posicion.has(id)) actualizar.push({ range: t + '!A' + posicion.get(id), values: [valores] });
          else agregar.push(valores);
        }

        if (actualizar.length) {
          await sheets.spreadsheets.values.batchUpdate({
            spreadsheetId: L.SHEET_ID,
            requestBody: { valueInputOption: 'RAW', data: actualizar },
          });
        }
        if (agregar.length) {
          await sheets.spreadsheets.values.append({
            spreadsheetId: L.SHEET_ID,
            range: t + '!A2',
            valueInputOption: 'RAW',
            insertDataOption: 'INSERT_ROWS',
            requestBody: { values: agregar },
          });
        }
        return res.status(200).json({
          ok: true, escritos: ids.length,
          actualizados: actualizar.length, agregados: agregar.length,
        });
      }

      if (body.op === 'tpl') {
        await guardarFila(sheets, L.TAB_CONFIG, 'tpl', [
          'tpl', JSON.stringify(body.tpl || {}), quien, new Date().toISOString(),
        ]);
        return res.status(200).json({ ok: true, quien });
      }

      return res.status(400).json({ error: 'op', mensaje: 'op desconocida: ' + body.op });
    }

    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ error: 'metodo', mensaje: 'Usá GET o POST.' });
  } catch (err) {
    console.error('Error en /api/state:', err.message);
    const permisos = /permission|forbidden|403|The caller does not have permission/i.test(err.message);
    return res.status(500).json({
      error: permisos ? 'permisos' : 'sheets',
      mensaje: permisos
        ? 'La service account necesita permiso de Editor en la planilla (hoy es Lector).'
        : String(err.message).slice(0, 300),
    });
  }
};

module.exports.filaARec = filaARec;
module.exports.recAFila = recAFila;
module.exports.guardarFila = guardarFila;
module.exports.cargar = cargar;
