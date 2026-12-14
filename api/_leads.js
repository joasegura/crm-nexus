/* Lectura de la lista de prospectos (pestaña principal de la planilla, o el
   JSON local como respaldo). La usan /api/leads y /api/agent. */
const fs = require('fs');
const path = require('path');
const L = require('./_lib.js');

// Ojo: en notación A1, un nombre de hoja con espacios va entre comillas
// simples ('Hoja 1'!A2:K). Sin comillas la API responde "Unable to parse
// range" y caíamos al fallback local como si todo estuviera bien.
const SHEET_RANGE = process.env.GOOGLE_SHEET_RANGE || "'Hoja 1'!A2:M";

// La columna "Telefonos" guarda cada número formateado (+549...), separados
// por " / "; un " ?" al final de un número marca "revisar" (dudoso).
function parsePhones(cell) {
  if (!cell) return [];
  return cell.split('/').map(s => s.trim()).filter(Boolean).map(entry => {
    const dudoso = entry.endsWith('?');
    const formatted = (dudoso ? entry.slice(0, -1) : entry).trim();
    const raw = formatted.replace(/^\+/, '');
    return [raw, formatted, dudoso ? 0 : 1];
  });
}

function parseEmails(cell) {
  if (!cell) return [];
  return cell.split('/').map(s => s.trim()).filter(Boolean);
}

async function fetchFromSheet() {
  const sheets = L.getSheets();
  const { data } = await sheets.spreadsheets.values.get({
    spreadsheetId: L.SHEET_ID,
    range: L.normalizeRange(SHEET_RANGE),
  });
  const leads = filasALeads(data.values || []);
  // La pestaña Web es opcional: si todavía no existe o falla, seguimos con
  // la lista principal.
  try {
    const web = await sheets.spreadsheets.values.get({
      spreadsheetId: L.SHEET_ID,
      range: L.quoteTab(L.TAB_WEB) + '!A2:M',
    });
    const ya = new Set(leads.map(l => l.i));
    filasALeads(web.data.values || [], 'W').forEach(l => { if (!ya.has(l.i)) leads.push(l); });
  } catch (e) { /* sin pestaña Web todavía */ }
  return leads;
}

function filasALeads(rows, pre) {
  // Columnas: ID, Comercio, Contacto, CUIT, Direccion, Ciudad, Provincia,
  // Lista, Grupo, Telefonos, Emails y, opcionales, Rubro e Info (datos de
  // origen, por ejemplo lo que cargó el comercio en Libres Friday).
  return rows.filter(r => r[1]).map((r, idx) => ({
    i: r[0] || ((pre || 'R') + (idx + 2)),
    c: r[1] || '',
    n: r[2] || '',
    q: r[3] || '',
    d: r[4] || '',
    y: r[5] || '',
    p: r[6] || '',
    l: r[7] || '',
    g: r[8] || '',
    t: parsePhones(r[9]),
    m: parseEmails(r[10]),
    r: r[11] || '',
    x: r[12] || '',
  }));
}

function fallback() {
  const realPath = path.join(process.cwd(), 'data', 'leads.json');
  const samplePath = path.join(process.cwd(), 'data', 'leads.sample.json');
  const file = fs.existsSync(realPath) ? realPath : samplePath;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/* Describe la FORMA de las variables de entorno, nunca su contenido: sirve
   para diagnosticar un fallo de auth sin exponer la clave privada. */
function diagnostico() {
  const partes = [];

  partes.push('id=' + (L.SHEET_ID ? 'ok' : 'FALTA'));

  const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL || '';
  partes.push('email=' + (!email ? 'FALTA'
    : /^[^@\s"']+@[^@\s"']+\.iam\.gserviceaccount\.com$/.test(email) ? 'ok'
    : 'FORMATO-RARO'));

  const key = process.env.GOOGLE_PRIVATE_KEY || '';
  if (!key) {
    partes.push('key=FALTA');
  } else {
    const k = [];
    k.push('len' + key.length);
    if (/^["']|["']$/.test(key.trim())) k.push('CON-COMILLAS');
    if (!key.includes('BEGIN PRIVATE KEY')) k.push('SIN-BEGIN');
    if (!key.includes('END PRIVATE KEY')) k.push('SIN-END');
    // Tiene que haber saltos reales o "\n" literales; si no hay ninguno de
    // los dos, la clave llegó en una sola línea y no va a poder parsearse.
    if (!key.includes('\n') && !key.includes('\\n')) k.push('SIN-SALTOS');
    partes.push('key=' + k.join('/'));
  }

  partes.push('range=' + (process.env.GOOGLE_SHEET_RANGE ? 'puesto' : 'default'));
  return partes.join(' ');
}

/* Devuelve { leads, fuente, error, vars }. fuente es 'sheet', 'local' o
   'local-error' (se intentó leer la planilla y falló). Nunca tira: si la
   planilla falla, cae a los datos locales para no dejar al equipo sin nada. */
async function obtenerLeads() {
  if (!L.SHEET_ID) return { leads: fallback(), fuente: 'local' };
  try {
    return { leads: await fetchFromSheet(), fuente: 'sheet' };
  } catch (err) {
    console.error('Error leyendo Google Sheets, usando fallback local:', err.message);
    return { leads: fallback(), fuente: 'local-error', error: err.message, vars: diagnostico() };
  }
}

module.exports = { obtenerLeads, parsePhones, parseEmails };
