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

const fake = require('./_fake-sheet.js');
const { cargarConPlanilla } = fake;

/* Todas las planillas de prueba traen un equipo con usuarios: los endpoints
   de datos exigen sesión. La sesión se firma igual que en producción. */
const CLAVE_FALSA = 'scrypt$c2Fs$aGFzaA==';
const EQUIPO = { 'Ana': ['ana', 'admin'], 'Sofía': ['sofia', 'vendedor'], 'Bruno': ['bruno', 'vendedor'] };
const SEMILLA = [['Usuario', 'Nombre', 'Rol', 'Clave', 'Activo', 'Cambiar', 'Creado', 'Quien']]
  .concat(Object.entries(EQUIPO).map(([n, [u, rol]]) => [u, n, rol, CLAVE_FALSA, 'si', 'no', '', '']));
function crearPlanilla(hojas) { return fake.crearPlanilla(Object.assign({ Usuarios: SEMILLA.map(f => f.slice()) }, hojas)); }
let AUTH = null;
function cookieDe(usuario, clave, exp) {
  if (!AUTH) AUTH = cargarConPlanilla(fake.crearPlanilla({}), '_auth.js');
  return 'crm_sesion=' + AUTH.firmar({ u: usuario, v: AUTH.huella(clave || CLAVE_FALSA), exp: exp || Date.now() + 3600000 });
}
function cargarHandler(planilla) { return cargarConPlanilla(planilla, 'state.js'); }
function cargarAgente(planilla) { return cargarConPlanilla(planilla, 'agent.js'); }

/* Por defecto la petición va con la sesión de quien diga body.quien (o Ana).
   cookie: '' -> sin sesión; cookie: '...' -> esa cookie tal cual. */
function llamar(handler, { method = 'GET', body = null, cookie = null, agente = null, query = {}, ip = '1.1.1.1' } = {}) {
  return new Promise(resolve => {
    const req = { method, headers: { 'x-forwarded-for': ip }, body, query };
    if (cookie === null) {
      const quien = (body && body.quien) || 'Ana';
      if (EQUIPO[quien]) req.headers.cookie = cookieDe(EQUIPO[quien][0]);
    } else if (cookie) req.headers.cookie = cookie;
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

  console.log('\n== Sesiones: sin usuario no hay datos ==');
  {
    const p = crearPlanilla({ 'Hoja 1': [['ID']], Gestion: [['ID']], Config: [['Clave']] });
    const h = cargarHandler(p);
    const hl = cargarConPlanilla(p, 'leads.js');
    ok((await llamar(h, { cookie: '' })).code === 401, 'estado sin sesión -> 401');
    ok((await llamar(hl, { cookie: '' })).code === 401, 'prospectos sin sesión -> 401');
    process.env.CRM_PASSWORD = 'secreta123';
    const viejo = await new Promise(r => { const res = { setHeader() {}, status(c) { this.c = c; return this; }, json() { r(this.c); } }; hl({ method: 'GET', headers: { 'x-crm-auth': 'secreta123' } }, res); });
    ok(viejo === 401, 'la contraseña compartida vieja ya no da acceso a los datos');
    delete process.env.CRM_PASSWORD;
    const c = cookieDe('ana');
    ok((await llamar(h, { cookie: c.slice(0, -3) + 'xyz' })).code === 401, 'cookie adulterada -> 401');
    ok((await llamar(h, { cookie: cookieDe('ana', null, Date.now() - 1000) })).code === 401, 'sesión vencida -> 401');
    ok((await llamar(h, { cookie: cookieDe('nadie') })).code === 401, 'usuario inexistente -> 401');
    ok((await llamar(h, { cookie: cookieDe('ana', 'scrypt$otra$clave') })).code === 401, 'si la contraseña cambió, la sesión vieja muere');
    ok((await llamar(h)).code === 200, 'con sesión válida -> 200');
    await llamar(h, { method: 'POST', cookie: cookieDe('sofia'), body: { op: 'lead', id: 'C1', rec: { e: 'cont' }, quien: 'Bruno' } });
    ok(p.hojas.Gestion[1][6] === 'Sofía', 'firma con el usuario de la sesión, no con el nombre que mande el navegador');
    ok((await llamar(h, { method: 'POST', body: { op: 'bulk', quien: 'Sofía', db: { C1: { e: 'nuevo' } } } })).code === 403, 'un vendedor no puede importar');
    ok((await llamar(h, { method: 'POST', body: { op: 'tpl', quien: 'Bruno', tpl: {} } })).code === 403, 'un vendedor no puede cambiar los mensajes del equipo');
    p.hojas.Usuarios[2][4] = 'no';
    const h2 = cargarHandler(p);
    ok((await llamar(h2, { cookie: cookieDe('sofia') })).code === 401, 'un usuario desactivado pierde el acceso');
    p.hojas.Usuarios[3][5] = 'si';
    const h3 = cargarHandler(p);
    const r = await llamar(h3, { cookie: cookieDe('bruno') });
    ok(r.code === 403 && r.body.error === 'cambiar', 'con contraseña temporal no ve datos hasta cambiarla');
  }

  console.log('\n== Ingreso, primer administrador y usuarios ==');
  {
    process.env.CRM_PASSWORD = 'clave-vieja-equipo';
    const p = fake.crearPlanilla({ 'Hoja 1': [['ID']] });
    const auth = cargarConPlanilla(p, 'auth.js');
    const g = await llamar(auth, { cookie: '' });
    ok(g.code === 401 && g.body.setup === true, 'sin usuarios, pide crear el primer administrador');
    const mal = await llamar(auth, { method: 'POST', cookie: '', body: { op: 'setup', claveEquipo: 'otra', usuario: 'joaquin', nombre: 'Joaquin', clave: 'MiClave2026!' } });
    ok(mal.code === 401, 'crear el admin exige la contraseña vieja del equipo');
    const corta = await llamar(auth, { method: 'POST', cookie: '', body: { op: 'setup', claveEquipo: 'clave-vieja-equipo', usuario: 'joaquin', nombre: 'Joaquin', clave: 'corta' } });
    ok(corta.code === 400, 'rechaza contraseñas cortas');
    const s1 = await llamar(auth, { method: 'POST', cookie: '', body: { op: 'setup', claveEquipo: 'clave-vieja-equipo', usuario: 'Joaquin', nombre: 'Joaquin', clave: 'MiClave2026!' } });
    ok(s1.code === 201 && s1.body.sesion.rol === 'admin' && s1.body.sesion.usuario === 'joaquin', 'crea el primer administrador');
    const fila = p.hojas.Usuarios[1];
    ok(fila[3].startsWith('scrypt$') && !fila.join('|').includes('MiClave2026!'), 'la contraseña se guarda con hash, nunca en texto');
    const ck = String(s1.headers['set-cookie']);
    ok(/HttpOnly/.test(ck) && /Secure/.test(ck) && /SameSite=Strict/.test(ck), 'cookie HttpOnly, Secure y SameSite=Strict');
    const s2 = await llamar(auth, { method: 'POST', cookie: '', body: { op: 'setup', claveEquipo: 'clave-vieja-equipo', usuario: 'intruso', nombre: 'X', clave: 'OtraClave2026!' } });
    ok(s2.code === 409, 'con usuarios creados, nadie más puede usar la configuración inicial');
    const cookie = ck.split(';')[0];
    const yo = await llamar(auth, { cookie });
    ok(yo.code === 200 && yo.body.sesion.nombre === 'Joaquin', 'la cookie identifica a la persona');

    const usr = cargarConPlanilla(p, 'usuarios.js');
    const nu = await llamar(usr, { method: 'POST', cookie, body: { op: 'crear', usuario: 'ana.gomez', nombre: 'Ana Gómez', rol: 'vendedor' } });
    ok(nu.code === 201 && nu.body.clave.length === 12, 'el admin crea un usuario y recibe una contraseña temporal');
    const auth2 = cargarConPlanilla(p, 'auth.js');
    const la = await llamar(auth2, { method: 'POST', cookie: '', body: { op: 'login', usuario: 'ANA.GOMEZ', clave: nu.body.clave } });
    ok(la.code === 200 && la.body.sesion.cambiar === true, 'entra con la temporal y se le pide cambiarla');
    const ckAna = String(la.headers['set-cookie']).split(';')[0];
    ok((await llamar(cargarConPlanilla(p, 'state.js'), { cookie: ckAna })).code === 403, 'con la temporal todavía no ve datos');
    const cb = await llamar(auth2, { method: 'POST', cookie: ckAna, body: { op: 'cambiar', actual: nu.body.clave, nueva: 'AnaPropia2026' } });
    ok(cb.code === 200 && cb.body.sesion.cambiar === false, 'cambia la contraseña');
    const ckAna2 = String(cb.headers['set-cookie']).split(';')[0];
    ok((await llamar(cargarConPlanilla(p, 'state.js'), { cookie: ckAna2 })).code === 200, 'con la propia ya ve los datos');
    ok((await llamar(cargarConPlanilla(p, 'state.js'), { cookie: ckAna })).code === 401, 'la sesión con la temporal quedó cerrada');
    ok((await llamar(cargarConPlanilla(p, 'usuarios.js'), { cookie: ckAna2 })).code === 403, 'un vendedor no puede administrar usuarios');

    // Fuerza bruta: 6 fallos bloquean al usuario aunque después acierte.
    const auth3 = cargarConPlanilla(p, 'auth.js');
    for (let i = 0; i < 6; i++) await llamar(auth3, { method: 'POST', cookie: '', ip: '9.9.9.' + i, body: { op: 'login', usuario: 'ana.gomez', clave: 'mala' + i } });
    const bl = await llamar(auth3, { method: 'POST', cookie: '', ip: '8.8.8.8', body: { op: 'login', usuario: 'ana.gomez', clave: 'AnaPropia2026' } });
    ok(bl.code === 429, 'después de 6 intentos fallidos el usuario queda bloqueado 15 minutos');
    const ot = await llamar(auth3, { method: 'POST', cookie: '', body: { op: 'login', usuario: 'nadie', clave: 'x' } });
    ok(ot.code === 401 && ot.body.mensaje === 'Usuario o contraseña incorrectos.', 'no revela si el usuario existe');

    const usr2 = cargarConPlanilla(p, 'usuarios.js');
    ok((await llamar(usr2, { method: 'POST', cookie, body: { op: 'activo', usuario: 'joaquin', activo: false } })).code === 400, 'no se puede desactivar a uno mismo');
    ok((await llamar(usr2, { method: 'POST', cookie, body: { op: 'rol', usuario: 'joaquin', rol: 'vendedor' } })).code === 400, 'siempre queda al menos un administrador');
    ok((await llamar(usr2, { method: 'POST', cookie, body: { op: 'activo', usuario: 'ana.gomez', activo: false } })).code === 200, 'el admin desactiva a un usuario');
    ok((await llamar(cargarConPlanilla(p, 'state.js'), { cookie: ckAna2 })).code === 401, 'y pierde el acceso en el acto');
    const rs = await llamar(usr2, { method: 'POST', cookie, body: { op: 'reset', usuario: 'ana.gomez' } });
    ok(rs.code === 200 && rs.body.clave && p.hojas.Usuarios.find(f => f[0] === 'ana.gomez')[5] === 'si', 'resetear da otra temporal y obliga a cambiarla');
    ok(p.hojas.Actividad && p.hojas.Actividad.some(f => f.join('|').includes('Desactivado')), 'las altas, bajas y resets quedan en Actividad');
    const lo = await llamar(auth3, { method: 'POST', cookie, body: { op: 'logout' } });
    ok(/Max-Age=0/.test(String(lo.headers['set-cookie'])), 'cerrar sesión borra la cookie');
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
