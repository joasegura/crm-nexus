/* Utilidades compartidas por los endpoints. Vercel ignora como ruta a los
   archivos de api/ que empiezan con "_", así que esto no queda expuesto. */
const crypto = require('crypto');
const { google } = require('googleapis');

const SHEET_ID = process.env.GOOGLE_SHEET_ID;

// Pestaña de prospectos (solo lectura) y pestañas de trabajo compartido.
const TAB_GESTION = process.env.GOOGLE_SHEET_TAB_GESTION || 'Gestion';
const TAB_CONFIG = process.env.GOOGLE_SHEET_TAB_CONFIG || 'Config';
const TAB_ACTIVIDAD = process.env.GOOGLE_SHEET_TAB_ACTIVIDAD || 'Actividad';
// Prospectos que entran solos desde la web (los escribe /api/web-lead).
const TAB_WEB = process.env.GOOGLE_SHEET_TAB_WEB || 'Web';
const COLS_LEADS = ['ID', 'Comercio', 'Contacto', 'CUIT', 'Direccion', 'Ciudad', 'Provincia', 'Lista',
  'Grupo', 'Telefonos', 'Emails', 'Rubro', 'Info'];

// Las columnas I-L se agregaron después: una planilla vieja con A-H sigue
// funcionando y los encabezados nuevos se completan solos (ver
// completarEncabezados).
const COLS_GESTION = ['ID', 'Estado', 'Notas', 'Escrito', 'Volver', 'Plantilla', 'Quien', 'Cuando',
  'Asignado', 'Rubro', 'Onboarding', 'Motivo'];
const COLS_CONFIG = ['Clave', 'Valor', 'Quien', 'Cuando'];
// Registro de lo que pasa (cambios de etapa, asignaciones, notas de agentes).
// Solo se agrega al final: es el historial que mide al equipo.
const COLS_ACTIVIDAD = ['Cuando', 'ID', 'Tipo', 'Detalle', 'Quien'];
const ULTIMA_COL_GESTION = String.fromCharCode(64 + COLS_GESTION.length); // 'L'

/* En notación A1 un nombre de hoja con espacios va entre comillas simples.
   Sin eso la API responde "Unable to parse range". */
function quoteTab(title) {
  return /^[A-Za-z0-9_]+$/.test(title) ? title : "'" + String(title).replace(/'/g, "''") + "'";
}

function normalizeRange(range) {
  const cut = range.lastIndexOf('!');
  if (cut === -1) return range;
  const sheet = range.slice(0, cut);
  const cells = range.slice(cut + 1);
  if (sheet.startsWith("'") || !/\s/.test(sheet)) return range;
  return quoteTab(sheet) + '!' + cells;
}

/* Contraseña compartida del equipo. Si CRM_PASSWORD no está configurada, el
   sitio queda abierto: lo avisamos en la respuesta para que no pase
   inadvertido. */
function passwordConfigurada() {
  return !!(process.env.CRM_PASSWORD && process.env.CRM_PASSWORD.length);
}

function comparaSegura(a, b) {
  const A = Buffer.from(String(a || ''), 'utf8');
  const B = Buffer.from(String(b || ''), 'utf8');
  // timingSafeEqual exige el mismo largo; comparamos hashes para no filtrarlo.
  const ha = crypto.createHash('sha256').update(A).digest();
  const hb = crypto.createHash('sha256').update(B).digest();
  return crypto.timingSafeEqual(ha, hb);
}

/* Devuelve true si la petición puede seguir. Si no, ya respondió 401. */
function autorizado(req, res) {
  if (!passwordConfigurada()) return true;
  const enviada = req.headers['x-crm-auth'] || '';
  if (enviada && comparaSegura(enviada, process.env.CRM_PASSWORD)) return true;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.status(401).json({ error: 'auth', mensaje: 'Contraseña incorrecta o faltante.' });
  return false;
}

function getSheets({ write } = {}) {
  /* Ojo: la forma posicional new JWT(email, null, key, scopes) no funciona en
     google-auth-library 10.x — devuelve un cliente sin credenciales y la
     petición sale sin autenticar. Hay que usar el objeto. */
  const auth = new google.auth.JWT({
    email: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
    key: (process.env.GOOGLE_PRIVATE_KEY || '').replace(/\\n/g, '\n'),
    scopes: [write
      ? 'https://www.googleapis.com/auth/spreadsheets'
      : 'https://www.googleapis.com/auth/spreadsheets.readonly'],
  });
  return google.sheets({ version: 'v4', auth });
}

/* Crea la pestaña con sus encabezados si todavía no existe, para que el
   equipo no tenga que armarlas a mano. Devuelve los títulos existentes. */
async function asegurarTabs(sheets, tabs) {
  const meta = await sheets.spreadsheets.get({
    spreadsheetId: SHEET_ID,
    fields: 'sheets.properties.title',
  });
  const existentes = meta.data.sheets.map(s => s.properties.title);
  const faltantes = tabs.filter(t => !existentes.includes(t.title));
  if (!faltantes.length) return existentes;

  await sheets.spreadsheets.batchUpdate({
    spreadsheetId: SHEET_ID,
    requestBody: {
      requests: faltantes.map(t => ({ addSheet: { properties: { title: t.title } } })),
    },
  });
  // Encabezados, en una sola llamada.
  await sheets.spreadsheets.values.batchUpdate({
    spreadsheetId: SHEET_ID,
    requestBody: {
      valueInputOption: 'RAW',
      data: faltantes.map(t => ({
        range: quoteTab(t.title) + '!A1',
        values: [t.cols],
      })),
    },
  });
  return existentes.concat(faltantes.map(t => t.title));
}

/* Una pestaña creada con menos columnas (la Gestion original tenía A-H)
   recibe los encabezados que le faltan. No toca datos. */
async function completarEncabezados(sheets, title, cols, actuales) {
  const fila = actuales || [];
  if (fila.length >= cols.length) return false;
  await sheets.spreadsheets.values.update({
    spreadsheetId: SHEET_ID,
    range: quoteTab(title) + '!A1',
    valueInputOption: 'RAW',
    requestBody: { values: [cols] },
  });
  return true;
}

/* Agrega eventos al final de Actividad, en una sola llamada. */
async function registrarActividad(sheets, eventos) {
  const filas = (eventos || []).filter(e => e && e.id && e.tipo).map(e => [
    e.cuando || new Date().toISOString(),
    String(e.id),
    String(e.tipo).slice(0, 40),
    String(e.detalle || '').slice(0, 500),
    String(e.quien || '').slice(0, 60),
  ]);
  if (!filas.length) return 0;
  await sheets.spreadsheets.values.append({
    spreadsheetId: SHEET_ID,
    range: quoteTab(TAB_ACTIVIDAD) + '!A2',
    valueInputOption: 'RAW',
    insertDataOption: 'INSERT_ROWS',
    requestBody: { values: filas },
  });
  return filas.length;
}

/* Cuerpo JSON de la petición, venga como venga (Vercel ya lo parsea; el
   servidor local y los tests a veces no). */
function leerBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  const parsear = raw => {
    try { return JSON.parse(raw); } catch (e) { /* no es JSON */ }
    if (/^[^=&\s]+=/.test(raw)) return Object.fromEntries(new URLSearchParams(raw));
    return null;
  };
  if (typeof req.body === 'string') return parsear(req.body);
  return new Promise(resolve => {
    let raw = '';
    req.on('data', c => { raw += c; if (raw.length > 100000) req.destroy(); });
    req.on('end', () => resolve(parsear(raw)));
    req.on('error', () => resolve(null));
  });
}

module.exports = {
  SHEET_ID, TAB_GESTION, TAB_CONFIG, TAB_ACTIVIDAD, TAB_WEB, COLS_LEADS,
  COLS_GESTION, COLS_CONFIG, COLS_ACTIVIDAD, ULTIMA_COL_GESTION,
  quoteTab, normalizeRange, autorizado, passwordConfigurada, comparaSegura, getSheets,
  asegurarTabs, completarEncabezados, registrarActividad, leerBody,
};
