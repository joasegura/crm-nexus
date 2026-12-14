#!/usr/bin/env node
/* Test de /api/state contra una planilla falsa en memoria.

   Lo que más importa verificar acá es la aritmética de filas del upsert: un
   error de índice no rompe nada visible, simplemente escribe el estado de un
   prospecto sobre la fila de otro.

   Uso: npm test */
const path = require('path');

let fallos = 0;
let pruebas = 0;
function ok(cond, msg) {
  pruebas++;
  if (cond) { console.log('  ok   ' + msg); }
  else { console.log('  FALLA ' + msg); fallos++; }
}
function igual(a, b, msg) {
  const A = JSON.stringify(a), B = JSON.stringify(b);
  ok(A === B, msg + (A === B ? '' : '\n         esperado: ' + B + '\n         obtenido: ' + A));
}

const { crearPlanilla, cargarConPlanilla } = require('./_fake-sheet.js');
function cargarHandler(planilla) { return cargarConPlanilla(planilla, 'state.js'); }
function cargarAgente(planilla) { return cargarConPlanilla(planilla, 'agent.js'); }

function llamar(handler, { method = 'GET', body = null, pass = null, agente = null, query = {} } = {}) {
  return new Promise(resolve => {
    const req = { method, headers: {}, body, query };
    if (pass !== null) req.headers['x-crm-auth'] = pass;
    if (agente !== null) req.headers['x-agent-key'] = agente;
    const res = {
      _code: 0, _json: null, _headers: {},
      setHeader(k, v) { this._headers[k.toLowerCase()] = v; },
      status(c) { this._code = c; return this; },
      json(d) { this._json = d; resolve({ code: this._code, body: d, headers: this._headers }); return this; },
    };
    handler(req, res);
  });
}

(async () => {
  process.env.GOOGLE_SHEET_ID = 'fake';
  process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL = 'x@y.iam.gserviceaccount.com';
  process.env.GOOGLE_PRIVATE_KEY = 'fake';
  delete process.env.CRM_PASSWORD;

  console.log('\n== Las pestañas se crean solas ==');
  {
    const p = crearPlanilla({ 'Hoja 1': [['ID', 'Comercio']] });
    const h = cargarHandler(p);
    const r = await llamar(h);
    ok(r.code === 200, 'GET responde 200 con la planilla vacía');
    ok(!!p.hojas['Gestion'], 'creó la pestaña Gestion');
    ok(!!p.hojas['Config'], 'creó la pestaña Config');
    igual(p.hojas['Gestion'][0], ['ID', 'Estado', 'Notas', 'Escrito', 'Volver', 'Plantilla', 'Quien', 'Cuando',
      'Asignado', 'Rubro', 'Onboarding', 'Motivo'], 'Gestion tiene los encabezados correctos');
    ok(!!p.hojas['Actividad'], 'creó la pestaña Actividad');
    igual(r.body.db, {}, 'db arranca vacío');
  }

  console.log('\n== Guardar un lead nuevo y releerlo ==');
  {
    const p = crearPlanilla({ 'Hoja 1': [['ID']], Gestion: [['ID', 'Estado', 'Notas', 'Escrito', 'Volver', 'Plantilla', 'Quien', 'Cuando']], Config: [['Clave', 'Valor']] });
    const h = cargarHandler(p);
    await llamar(h, { method: 'POST', body: { op: 'lead', id: 'C007', rec: { e: 'cont', n: 'Llamé, pidió mail', t: '2026-09-08' }, quien: 'Sofía' } });
    igual(p.hojas['Gestion'][1].slice(0, 5), ['C007', 'cont', 'Llamé, pidió mail', '2026-09-08', ''], 'la fila quedó en la posición 2');
    ok(p.hojas['Gestion'][1][6] === 'Sofía', 'guardó quién editó');
    const r = await llamar(h);
    ok(r.body.db.C007.e === 'cont', 'al releer vuelve el estado');
    ok(r.body.db.C007.by === 'Sofía', 'al releer vuelve el autor');
    igual(r.body.quienes, ['Sofía'], 'lista de personas del equipo');
  }

  console.log('\n== Editar un lead existente no toca a los vecinos ==');
  {
    const p = crearPlanilla({
      'Hoja 1': [['ID']],
      Gestion: [
        ['ID', 'Estado', 'Notas', 'Escrito', 'Volver', 'Plantilla', 'Quien', 'Cuando'],
        ['C001', 'cont', 'nota uno', '', '', '', 'Ana', ''],
        ['C002', 'resp', 'nota dos', '', '', '', 'Ana', ''],
        ['C003', 'nuevo', 'nota tres', '', '', '', 'Ana', ''],
      ],
      Config: [['Clave', 'Valor']],
    });
    const h = cargarHandler(p);
    await llamar(h, { method: 'POST', body: { op: 'lead', id: 'C002', rec: { e: 'cliente', n: 'CERRADO' }, quien: 'Bruno' } });
    igual(p.hojas['Gestion'][1].slice(0, 3), ['C001', 'cont', 'nota uno'], 'la fila de arriba quedó intacta');
    igual(p.hojas['Gestion'][2].slice(0, 3), ['C002', 'cliente', 'CERRADO'], 'se actualizó la fila correcta');
    igual(p.hojas['Gestion'][3].slice(0, 3), ['C003', 'nuevo', 'nota tres'], 'la fila de abajo quedó intacta');
    ok(p.hojas['Gestion'].length === 4, 'no se agregaron filas de más');
  }

  console.log('\n== Import masivo: mezcla actualizar y agregar ==');
  {
    const p = crearPlanilla({
      'Hoja 1': [['ID']],
      Gestion: [
        ['ID', 'Estado', 'Notas', 'Escrito', 'Volver', 'Plantilla', 'Quien', 'Cuando'],
        ['C001', 'cont', 'vieja', '', '', '', '', ''],
      ],
      Config: [['Clave', 'Valor']],
    });
    const h = cargarHandler(p);
    const r = await llamar(h, { method: 'POST', body: { op: 'bulk', quien: 'Ana', db: {
      C001: { e: 'cliente', n: 'nueva' },
      C009: { e: 'resp', n: 'agregado' },
    } } });
    ok(r.body.actualizados === 1 && r.body.agregados === 1, 'reporta 1 actualizado y 1 agregado');
    igual(p.hojas['Gestion'][1].slice(0, 3), ['C001', 'cliente', 'nueva'], 'actualizó el existente');
    igual(p.hojas['Gestion'][2].slice(0, 3), ['C009', 'resp', 'agregado'], 'agregó el nuevo al final');
  }

  console.log('\n== Plantillas compartidas ==');
  {
    const p = crearPlanilla({ 'Hoja 1': [['ID']], Gestion: [['ID']], Config: [['Clave', 'Valor', 'Quien', 'Cuando']] });
    const h = cargarHandler(p);
    await llamar(h, { method: 'POST', body: { op: 'tpl', tpl: { corto: { nombre: 'Corto', txt: 'Hola {nombre}' } }, quien: 'Ana' } });
    const r = await llamar(h);
    ok(r.body.tpl && r.body.tpl.corto.txt === 'Hola {nombre}', 'la plantilla vuelve al releer');
  }

  console.log('\n== Contraseña compartida ==');
  {
    process.env.CRM_PASSWORD = 'secreta123';
    const p = crearPlanilla({ 'Hoja 1': [['ID']], Gestion: [['ID']], Config: [['Clave']] });
    const h = cargarHandler(p);
    ok((await llamar(h, { pass: null })).code === 401, 'sin contraseña -> 401');
    ok((await llamar(h, { pass: 'otra' })).code === 401, 'contraseña incorrecta -> 401');
    ok((await llamar(h, { pass: 'secreta123' })).code === 200, 'contraseña correcta -> 200');
    ok((await llamar(h, { method: 'POST', pass: 'mala', body: { op: 'lead', id: 'X', rec: {} } })).code === 401,
      'no se puede escribir sin la contraseña');
    delete process.env.CRM_PASSWORD;
  }

  console.log('\n== Entradas inválidas ==');
  {
    const p = crearPlanilla({ 'Hoja 1': [['ID']], Gestion: [['ID']], Config: [['Clave']] });
    const h = cargarHandler(p);
    ok((await llamar(h, { method: 'POST', body: { op: 'lead', rec: {} } })).code === 400, 'POST lead sin id -> 400');
    ok((await llamar(h, { method: 'POST', body: {} })).code === 400, 'POST sin op -> 400');
    ok((await llamar(h, { method: 'POST', body: { op: 'inventada' } })).code === 400, 'op desconocida -> 400');
    ok((await llamar(h, { method: 'DELETE' })).code === 405, 'DELETE -> 405');
  }


  console.log('\n== Planilla vieja (A-H): se completan los encabezados nuevos ==');
  {
    const p = crearPlanilla({
      'Hoja 1': [['ID']],
      Gestion: [['ID', 'Estado', 'Notas', 'Escrito', 'Volver', 'Plantilla', 'Quien', 'Cuando'],
        ['C001', 'cont', 'vieja', '2026-09-01', '', '', 'Ana', '']],
      Config: [['Clave']],
    });
    const h = cargarHandler(p);
    const r = await llamar(h);
    ok(p.hojas['Gestion'][0].length === 12, 'agregó Asignado, Rubro, Onboarding y Motivo');
    igual(p.hojas['Gestion'][1].slice(0, 3), ['C001', 'cont', 'vieja'], 'no tocó los datos');
    ok(r.body.db.C001.a === '' && r.body.db.C001.e === 'cont', 'lee filas viejas sin columnas nuevas');
  }

  console.log('\n== Campos nuevos y historial ==');
  {
    const p = crearPlanilla({ 'Hoja 1': [['ID']] });
    const h = cargarHandler(p);
    await llamar(h);
    await llamar(h, { method: 'POST', quien: 'x', body: { op: 'lead', id: 'C010', quien: 'Ana',
      rec: { e: 'cliente', a: 'Ana', r: 'Heladería', ck: '10100', mo: '' },
      eventos: [{ tipo: 'estado', detalle: 'Demo agendada → Cliente' }] } });
    const r = await llamar(h);
    const x = r.body.db.C010;
    ok(x.a === 'Ana' && x.r === 'Heladería' && x.ck === '10100', 'guarda responsable, rubro y onboarding');
    ok(r.body.actividad.length === 1 && r.body.actividad[0].det === 'Demo agendada → Cliente' && r.body.actividad[0].by === 'Ana',
      'el cambio de etapa quedó en Actividad con su autor');
    ok(r.body.quienes.includes('Ana'), 'Ana figura en el equipo');
  }

  console.log('\n== API de agentes ==');
  {
    const p = crearPlanilla({ 'Hoja 1': [
      ['ID', 'Comercio', 'Contacto', 'CUIT', 'Direccion', 'Ciudad', 'Provincia', 'Lista', 'Grupo', 'Telefonos', 'Emails'],
      ['C001', 'Heladería Sol', 'Ana', '', '', 'Corrientes', 'Corrientes', 'Clientes', '', '+5493790000001', ''],
      ['C002', 'Pizzería Luna', 'Beto', '', '', 'Paso de los Libres', 'Corrientes', 'Web Nexus', '', '+5493790000002', ''],
      ['C003', 'Prueba', '', '', '', '', '', 'Clientes', '', '', ''],
    ] });
    delete process.env.CRM_AGENT_KEY;
    let h = cargarAgente(p);
    ok((await llamar(h, { agente: 'x' })).code === 503, 'sin CRM_AGENT_KEY la API está apagada');
    process.env.CRM_AGENT_KEY = 'clave-agente';
    h = cargarAgente(p);
    ok((await llamar(h, { agente: 'mala' })).code === 401, 'clave incorrecta -> 401');
    const res = await llamar(h, { agente: 'clave-agente', query: { accion: 'resumen' } });
    ok(res.code === 200 && res.body.total > 0, 'resumen responde con el total de prospectos');
    const lista = await llamar(h, { agente: 'clave-agente', query: { accion: 'lista', limite: '2' } });
    ok(lista.body.leads.length === 2 && 'prioridad' in lista.body.leads[0], 'lista trae prospectos con prioridad');
    const nuc = await llamar(h, { agente: 'clave-agente', query: { accion: 'lista', nucleo: '1' } });
    ok(nuc.body.total === 1 && nuc.body.leads[0].lista === 'Clientes Núcleo', 'filtro nucleo=1 trae solo Clientes Núcleo');
    const id = lista.body.leads[0].id;
    const up = await llamar(h, { method: 'POST', agente: 'clave-agente', body: {
      op: 'actualizar', id, agente: 'Prospector', cambios: { estado: 'cont' }, nota: 'Le escribí por WhatsApp' } });
    ok(up.code === 200 && up.body.lead.estado === 'cont', 'el agente cambia la etapa');
    ok(/^\d{4}-\d{2}-\d{2}$/.test(up.body.lead.volver), 'y se agenda el seguimiento solo');
    const g = p.hojas['Gestion'].find(f => f[0] === id);
    ok(g && g[6] === 'IA · Prospector', 'queda firmado como IA en la planilla');
    ok(/Le escribí por WhatsApp/.test(g[2]), 'la nota se agrega a las notas');
    ok(p.hojas['Actividad'].length === 3, 'registró etapa y nota en Actividad');
    const mal = await llamar(h, { method: 'POST', agente: 'clave-agente', body: { op: 'actualizar', id, cambios: { estado: 'ganado' } } });
    ok(mal.code === 400, 'estado inválido -> 400');
    const no = await llamar(h, { method: 'POST', agente: 'clave-agente', body: { op: 'actualizar', id: 'NOEXISTE' } });
    ok(no.code === 404, 'prospecto inexistente -> 404');
    delete process.env.CRM_AGENT_KEY;
  }

  console.log('\n== Reglas comerciales ==');
  {
    const R = require('../js/reglas.js');
    const h = '2026-12-13';
    ok(R.agenda({ e: 'cont', f: '2026-12-10' }, h) === 'atrasado', 'fecha pasada -> atrasado');
    ok(R.agenda({ e: 'resp', f: '' }, h) === 'sin-fecha', 'activo sin fecha -> sin próximo paso');
    ok(R.agenda({ e: 'desc', f: '2026-12-10' }, h) === '', 'descartado no cuenta como atrasado');
    ok(R.agenda({ e: 'cliente', ck: '11111' }, h) === '', 'cliente con onboarding completo no pide fecha');
    ok(R.agenda({ e: 'cliente', ck: '11000' }, h) === 'sin-fecha', 'cliente con onboarding a medias sí');
    const l = { i: 'A', c: 'X', t: [['1', '+1', 1]], m: [], l: 'Clientes' };
    ok(R.prioridad(l, { e: 'cont', f: '2026-12-01' }, h) > R.prioridad(l, { e: 'prop', f: '2026-12-20' }, h), 'un atrasado va antes que uno agendado');
    const c = R.cuentas([
      { i: '1', c: 'Uno', q: '99999999', t: [], m: [] },
      { i: '2', c: 'Dos', q: '99999999', t: [], m: [] },
      { i: '3', c: 'Tres Sucursal', q: '30-71419776-9', t: [], m: [] },
      { i: '4', c: 'Tres Centro', q: '30-71419776-9', t: [], m: [] },
    ]);
    ok(c['1'].length === 1, 'el CUIT de relleno 99999999 no junta cuentas');
    ok(c['3'].length === 2, 'mismo CUIT real -> misma cuenta');
    ok(R.rubroSugerido('Heladería Los Amores') === 'Heladería', 'sugiere rubro por el nombre');
    ok(R.esNucleo({ l: 'Clientes' }) && R.nombreLista({ l: 'Clientes' }) === 'Clientes Núcleo', 'la lista Clientes se muestra como Clientes Núcleo');
    ok(R.esNucleo({ l: 'Clientes Nucleo' }), 'también si la planilla ya dice Clientes Núcleo');
    ok(!R.esNucleo({ l: 'Web Nexus' }) && R.nombreLista({ l: 'Web Nexus' }) === 'Web Nexus', 'las otras listas no cambian');
    ok(R.esLibres({ l: 'Libres Friday' }) && !R.esNucleo({ l: 'Libres Friday' }), 'Libres Friday es su propio segmento');
    const n = R.cuentas([
      { i: 'a', c: 'Entre Amigos', p: 'Bs. As.', t: [], m: [] },
      { i: 'b', c: 'Entre Amigos', p: 'Corrientes', t: [], m: [] },
      { i: 'c', c: 'Entre Amigos', p: 'Corrientes', t: [], m: [] },
    ]);
    ok(n['a'].length === 1 && n['b'].length === 2, 'mismo nombre solo une dentro de la misma provincia');
    ok(R.rubroDe({ c: 'Zeta', r: 'Indumentaria' }, {}) === 'Indumentaria', 'usa el rubro que vino en la lista');
    ok(R.rubroDe({ c: 'Zeta', r: 'Indumentaria' }, { r: 'Otro' }) === 'Otro', 'el rubro del vendedor manda');
  }

  console.log('\n== Entrada desde la web ==');
  {
    const R = require('../js/reglas.js');
    ok(R.normalizarTelefono('0379 15 422-2222')[0] === '5493794222222' && R.normalizarTelefono('3772 15 459401')[0] === '5493772459401'
      && R.normalizarTelefono('+54 9 11 6511-7730')[0] === '5491165117730', 'normaliza teléfonos con 0, 15 y +54 9');
    const p = crearPlanilla({ 'Hoja 1': [
      ['ID', 'Comercio', 'Contacto', 'CUIT', 'Direccion', 'Ciudad', 'Provincia', 'Lista', 'Grupo', 'Telefonos', 'Emails'],
      ['C001', 'Heladería Sol', 'Ana', '', '', 'Corrientes', 'Corrientes', 'Clientes', '', '+5493794111111', ''],
    ], Gestion: [
      ['ID', 'Estado', 'Notas', 'Escrito', 'Volver', 'Plantilla', 'Quien', 'Cuando', 'Asignado', 'Rubro', 'Onboarding', 'Motivo'],
      ['C001', 'cont', '', '', '', '', 'Sofía', '', 'Sofía', '', '', ''],
    ] });
    const web = (body, headers) => new Promise(resolve => {
      const h = cargarConPlanilla(p, 'web-lead.js');
      const res = { _code: 0, setHeader() {}, status(c) { this._code = c; return this; }, end() { resolve({ code: this.statusCode }); },
        json(d) { resolve({ code: this._code, body: d }); return this; } };
      h({ method: 'POST', headers: headers || {}, body, socket: {} }, res);
    });
    delete process.env.CRM_WEB_KEY; delete process.env.CRM_WEB_ORIGENES;
    ok((await web({ comercio: 'X', telefono: '3794000000' })).code === 503, 'sin configurar, la entrada web está apagada');
    process.env.CRM_WEB_ORIGENES = 'https://nexus.com.ar';
    process.env.CRM_WEB_KEY = 'clave-web';
    ok((await web({ comercio: 'X', telefono: '3794000000' }, { origin: 'https://otro.com' })).code === 403, 'otro dominio -> 403');
    ok((await web({ comercio: 'X' }, { origin: 'https://nexus.com.ar' })).code === 400, 'sin teléfono ni email -> 400');
    const trampa = await web({ comercio: 'Robot', telefono: '3794000000', sitio_web: 'spam' }, { origin: 'https://nexus.com.ar' });
    ok(trampa.code === 201 && !(p.hojas.Web || []).some(f => f[1] === 'Robot'), 'el campo trampa descarta robots sin avisarles');
    const a = await web({ comercio: 'Café Norte', nombre: 'Lucía', telefono: '0379 15 422-2222', mensaje: 'Quiero info' }, { origin: 'https://nexus.com.ar' });
    const fila = p.hojas.Web.find(f => f[0] === a.body.id);
    ok(a.code === 201 && fila && fila[7] === 'Web Nexus' && fila[9] === '+5493794222222', 'crea el lead en la pestaña Web con el WhatsApp normalizado');
    ok(p.hojas.Actividad.some(e => e[1] === a.body.id && e[2] === 'web'), 'queda en el historial como entrada web');
    const b = await web({ comercio: 'Café Norte', telefono: '3794222222', mensaje: 'Sigo esperando' }, { 'x-web-key': 'clave-web' });
    ok(b.body.repetido && b.body.id === a.body.id && p.hojas.Web.filter(f => f[1] === 'Café Norte').length === 1, 'si vuelve a escribir no se duplica');
    const c = await web({ comercio: 'Heladería Sol Centro', telefono: '+54 9 379 411-1111' }, { 'x-web-key': 'clave-web' });
    ok(c.body.asignado === 'Sofía' && p.hojas.Gestion.some(f => f[0] === c.body.id && f[8] === 'Sofía'), 'si la cuenta ya la lleva alguien, se le asigna a esa persona');
    const leads = await llamar(cargarConPlanilla(p, 'leads.js'));
    const lw = (leads.body.leads || leads.body).find(l => l.i === a.body.id);
    ok(lw && R.esCaliente(lw, { e: 'nuevo' }), 'el sitio lo lee como lead caliente');
    ok(R.prioridad(lw, { e: 'nuevo' }) > R.prioridad({ l: 'Clientes', t: [] }, { e: 'prop', f: '2020-01-01' }), 'un caliente va antes que el atrasado más viejo');
    ok(!R.esCaliente(lw, { e: 'cont' }), 'deja de ser caliente cuando alguien lo contacta');
    delete process.env.CRM_WEB_KEY; delete process.env.CRM_WEB_ORIGENES;
  }

  console.log('\n' + (fallos ? fallos + ' de ' + pruebas + ' FALLARON' : 'Las ' + pruebas + ' pruebas pasaron'));
  process.exit(fallos ? 1 : 0);
})();
