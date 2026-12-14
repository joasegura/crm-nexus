#!/usr/bin/env node
/* Servidor local SIN Google ni Vercel: sirve el sitio y las funciones de api/
   contra una planilla falsa en memoria, cargada con data/leads.json (o el
   sample si no está). Sirve para probar cambios de pantalla sin tocar la
   planilla real del equipo. Lo que se edita se pierde al cerrarlo.

   Uso: npm run local   ->  http://localhost:3000
   Variables opcionales: PORT, CRM_PASSWORD, CRM_AGENT_KEY, CRM_WEB_KEY. */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { crearPlanilla, cargarConPlanilla } = require('./_fake-sheet.js');

const RAIZ = path.join(__dirname, '..');
const PORT = +process.env.PORT || 3000;

process.env.GOOGLE_SHEET_ID = 'planilla-local';
process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL = 'local@local.iam.gserviceaccount.com';
process.env.GOOGLE_PRIVATE_KEY = 'local';
process.env.GOOGLE_SHEET_RANGE = 'Prospectos!A2:M';
// La primera vez pide crear el administrador con esta "contraseña del equipo".
process.env.CRM_PASSWORD = process.env.CRM_PASSWORD || 'local';
// Para probar el formulario web en local: clave fija y el propio sitio como origen.
process.env.CRM_WEB_KEY = process.env.CRM_WEB_KEY || 'local-web';
process.env.CRM_WEB_ORIGENES = process.env.CRM_WEB_ORIGENES || 'http://localhost:' + (+process.env.PORT || 3000);

const real = path.join(RAIZ, 'data', 'leads.json');
const archivo = fs.existsSync(real) ? real : path.join(RAIZ, 'data', 'leads.sample.json');
const leads = JSON.parse(fs.readFileSync(archivo, 'utf8'));
const filas = leads.map(l => [l.i, l.c, l.n, l.q, l.d, l.y, l.p, l.l, l.g,
  (l.t || []).map(t => t[1] + (t[2] ? '' : ' ?')).join(' / '), (l.m || []).join(' / '), l.r || '', l.x || '']);
const planilla = crearPlanilla({
  Prospectos: [['ID', 'Comercio', 'Contacto', 'CUIT', 'Direccion', 'Ciudad', 'Provincia', 'Lista', 'Grupo', 'Telefonos', 'Emails', 'Rubro', 'Info']].concat(filas),
});
const api = {
  '/api/leads': cargarConPlanilla(planilla, 'leads.js'),
  '/api/state': cargarConPlanilla(planilla, 'state.js'),
  '/api/agent': cargarConPlanilla(planilla, 'agent.js'),
  '/api/web-lead': cargarConPlanilla(planilla, 'web-lead.js'),
  '/api/auth': cargarConPlanilla(planilla, 'auth.js'),
  '/api/usuarios': cargarConPlanilla(planilla, 'usuarios.js'),
};

const TIPOS = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml' };

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const h = api[url.pathname];
  if (h) {
    req.query = Object.fromEntries(url.searchParams);
    res.status = c => { res.statusCode = c; return res; };
    res.json = d => { if (!res.getHeader('Content-Type')) res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(d)); return res; };
    return Promise.resolve(h(req, res)).catch(e => { res.statusCode = 500; res.end(String(e)); });
  }
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/') rel = '/index.html';
  const f = path.normalize(path.join(RAIZ, rel));
  // Solo archivos del sitio: nada de data/, scripts/ ni node_modules/.
  const permitido = f.startsWith(RAIZ) && /^[\\/](index\.html|css|js|assets)([\\/]|$)/.test(f.slice(RAIZ.length));
  if (!permitido || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.statusCode = 404; return res.end('No encontrado'); }
  res.setHeader('Content-Type', TIPOS[path.extname(f)] || 'application/octet-stream');
  fs.createReadStream(f).pipe(res);
}).listen(PORT, () => {
  console.log('CRM Nexus local en http://localhost:' + PORT + '  (' + leads.length + ' prospectos de ' + path.basename(archivo) + ', planilla en memoria)');
});
