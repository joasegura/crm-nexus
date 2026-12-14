/* CRM Nexus: lógica del sitio.
   Las reglas comerciales (etapas, seguimientos, prioridad, rubros,
   duplicados) viven en js/reglas.js y son las mismas que usa la API de
   agentes. Acá está solo la pantalla. */
const RG = window.REGLAS;
const ESTADOS = RG.ESTADOS;
const EST = RG.EST;
const hoy = () => RG.hoy();

let LEADS = [];
let PORID = {};
let CUENTAS = {};   // id -> [ids de la misma cuenta]

async function loadLeads(){
  LEADS = await window.sync.leads();
  PORID = Object.fromEntries(LEADS.map(l=>[l.i,l]));
  CUENTAS = RG.cuentas(LEADS);
}

/* ---------- plantillas ----------
   Escritas siguiendo el manual "Proceso de Venta Nexus": beneficio primero,
   pedir 3 minutos, monto fijo, nada de "sistema/software" de entrada, sin
   prometer resultados ni decir "sin compromiso". */
const TPL_DEF = {
  web: {
    nombre:'Respuesta web',
    txt:`Hola {nombre}, ¿cómo estás? Soy {vendedor}, de ATOM Soluciones IT. Vi que nos dejaste tu consulta en la web de Nexus, ¡gracias!

Te cuento en 3 minutos cómo funciona para {comercio}: ordenás ventas y stock, y te encuentran clientes nuevos de la zona, por un monto fijo por mes.

¿Te queda bien que lo veamos hoy? Decime un horario y te lo muestro funcionando.`
  },
  presenta: {
    nombre:'Presentación',
    txt:`Hola {nombre}, ¿cómo estás? Soy {vendedor}, de ATOM Soluciones IT.

Te cuento en 3 minutos algo que ya usan otros comercios para organizar sus ventas y su stock, y para que los encuentren clientes nuevos de la zona. Se llama Nexus: es un monto fijo por mes, se activa en el momento y no tenés que cambiar cómo atendés en {comercio}.

¿Te lo muestro funcionando? Decime qué día y horario te queda cómodo.`
  },
  corto: {
    nombre:'Corto',
    txt:`Hola {nombre}, soy {vendedor} de ATOM. Ayudamos a comercios como {comercio} a ordenar ventas y stock y a que los encuentren clientes nuevos de la zona, por un monto fijo por mes. ¿Te muestro cómo funciona en 3 minutos?`
  },
  segui: {
    nombre:'Seguimiento',
    txt:`Hola {nombre}, ¿cómo va? Te había escrito por Nexus, para ordenar las ventas de {comercio} y sumarlo a la vidriera digital de la zona.

Si esta semana tenés 3 minutos, te lo muestro funcionando y vos decidís. ¿Te queda mejor mañana a la mañana o a la tarde?`
  },
  demo: {
    nombre:'Coordinar demo',
    txt:`¡Buenísimo, {nombre}! Te lo muestro funcionando en {comercio}, son pocos minutos y no tenés que dejar de atender.

¿Te queda bien mañana a las 10 o preferís a la tarde?`
  },
  cierre: {
    nombre:'Cierre',
    txt:`Hola {nombre}, ¿pudiste pensarlo? Lo activamos en el momento: en 10 minutos {comercio} ya queda visible para los clientes de la zona, con un monto fijo por mes.

¿Arrancamos? Puedo pasar mañana o te lo hago por videollamada, como te quede mejor.`
  },
  postventa: {
    nombre:'Post-venta',
    txt:`Hola {nombre}, ¿cómo venís con Nexus en {comercio}? Paso a ver cómo va la carga del resto del catálogo y a resolver cualquier duda.

¿Te queda bien que lo veamos juntos esta semana?`
  }
};
let TPL = JSON.parse(JSON.stringify(TPL_DEF));
let tplActiva = 'presenta';

/* ---------- estado compartido ----------
   DB es { id: {e, n, f, t, tpl, a, r, ck, mo, by, at} } y vive en la
   pestaña "Gestion" de la planilla: lo que guarda uno lo ve todo el equipo.
     e estado · n notas · t fecha de primer contacto · f volver a escribir
     a asignado · r rubro · ck checklist de onboarding · mo motivo de pérdida */
let DB = {};
let ACT = [];       // historial (pestaña Actividad)

function mezclarTpl(guardadas){
  TPL = Object.assign(JSON.parse(JSON.stringify(TPL_DEF)), guardadas || {});
}

async function load(){
  const d = await window.sync.cargarEstado();
  DB = d.db || {};
  ACT = d.actividad || [];
  if(d.tpl) mezclarTpl(d.tpl);
}

// save(id) guarda SOLO ese lead, con los eventos de historial que haya.
function save(id, eventos){
  if(!id) return;
  const r = rec(id);
  r.by = window.sync.quien;
  r.at = new Date().toISOString();
  window.sync.guardarLead(id, {e:r.e, n:r.n, f:r.f, t:r.t, tpl:r.tpl||'', a:r.a||'', r:r.r||'', ck:r.ck||'', mo:r.mo||''}, eventos);
  // Lo sumamos al historial local para que el tablero lo muestre ya.
  (eventos||[]).forEach(e=>ACT.push({at:r.at, id, tipo:e.tipo, det:e.detalle, by:r.by}));
}
function rec(id){
  if(!DB[id]) DB[id] = {e:'nuevo', n:'', f:'', t:'', tpl:'', a:'', r:'', ck:'', mo:'', by:'', at:''};
  return DB[id];
}

/* Refresca desde la planilla para ver lo que cargaron los demás. No pisa el
   lead que esté abierto: si lo estás editando, tu versión manda. */
async function refrescar(){
  if(window.sync.hayPendientes()) return;
  let d;
  try{ d = await window.sync.cargarEstado(); }
  catch(e){ return; }
  const nuevo = d.db || {};
  let cambios = 0;
  for(const id of Object.keys(nuevo)){
    if(id === abiertoId) continue;
    const a = DB[id], b = nuevo[id];
    // Se compara el contenido, no la hora: el servidor sella su propia hora
    // al guardar y eso no es un cambio de otra persona.
    const distinto = !a || ['e','n','f','t','a','r','ck','mo'].some(k=>(a[k]||'')!==(b[k]||''));
    if(distinto) cambios++;
    if(distinto || a.at!==b.at) DB[id] = b;
  }
  ACT = d.actividad || ACT;
  if(d.tpl) mezclarTpl(d.tpl);
  const entraron = [...new Set(ACT.filter(e=>e.tipo==='web' && !PORID[e.id]).map(e=>e.id))];
  if(entraron.length){
    try{ await loadLeads(); }catch(e){ return; }
    const n = entraron.map(id=>PORID[id]).filter(Boolean);
    if(n.length){
      selects(); render(true);
      toast(n.length===1 ? '🔥 Lead caliente: ' + n[0].c + ' pidió información por la web' : '🔥 ' + n.length + ' leads calientes nuevos desde la web');
      return;
    }
  }
  if(cambios){ selects(); render(); toast(cambios===1 ? 'Se actualizó 1 prospecto' : 'Se actualizaron '+cambios+' prospectos'); }
}

function haceCuanto(iso){
  if(!iso) return '';
  const s = Math.floor((Date.now() - new Date(iso).getTime())/1000);
  if(isNaN(s)) return '';
  if(s < 60) return 'recién';
  if(s < 3600) return 'hace ' + Math.floor(s/60) + ' min';
  if(s < 86400) return 'hace ' + Math.floor(s/3600) + ' h';
  return 'hace ' + Math.floor(s/86400) + ' d';
}

/* ---------- helpers ---------- */
function toast(m){
  const t = document.getElementById('toast');
  t.textContent = m; t.classList.add('show');
  clearTimeout(t._h); t._h = setTimeout(()=>t.classList.remove('show'), 2600);
}
function esc(s){ return String(s==null?'':s).replace(/[&<>"]/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])); }
function fechaCorta(f){ if(!f) return ''; const [a,m,d]=f.split('-'); return d+'/'+m; }
function primerNombre(l){
  const n = (l.n||'').trim();
  if(!n) return '';
  if(n.toLowerCase() === (l.c||'').toLowerCase()) return '';
  const p = n.split(' ')[0];
  return p.length > 2 ? p : n.split(' ').slice(0,2).join(' ');
}
function rellenar(t, l){
  const pn = primerNombre(l);
  const vend = (window.sync.quien||'').split(' ')[0];
  t = pn ? t.replace(/\{nombre\}/g, pn)
         : t.replace(/\{nombre\}/g, '').replace(/ +,/g, ',').replace(/  +/g, ' ').replace(/¡Buenísimo, !/,'¡Buenísimo!');
  t = vend ? t.replace(/\{vendedor\}/g, vend) : t.replace(/Soy \{vendedor\}, de /g,'Te escribo de ').replace(/soy \{vendedor\} de /g,'te escribo de ').replace(/\{vendedor\}/g,'');
  t = t.replace(/\{comercio\}/g, l.c || 'tu comercio');
  t = t.replace(/\{ciudad\}/g, l.y || 'tu ciudad');
  return t;
}
function tplDe(l){
  const r = rec(l.i);
  const k = r.tpl && TPL[r.tpl] ? r.tpl : (l.l===RG.LISTA_WEB && r.e==='nuevo' ? 'web' : (RG.TPL_POR_ESTADO[r.e] || tplActiva));
  return TPL[k] ? k : 'presenta';
}
function armarMensaje(l, clave){ return rellenar(TPL[clave || tplDe(l)].txt, l); }
function rubroDe(l){ return RG.rubroDe(l, rec(l.i)); }
function yo(){ return window.sync.quien || ''; }

/* Otros registros de la misma cuenta que ya está trabajando alguien. Evita
   que dos vendedores le escriban al mismo dueño. */
function otrosEnCuenta(l){ return (CUENTAS[l.i]||[]).filter(x=>x!==l.i); }
function cuentaTrabajada(l){
  for(const x of otrosEnCuenta(l)){
    const r = DB[x];
    if(r && r.e && r.e!=='nuevo') return {id:x, rec:r};
  }
  return null;
}

/* ---------- cambios de etapa ----------
   Las reglas del manual se aplican solas:
   - al pasar a una etapa activa se agenda el próximo contacto (48-72 h);
   - quien mueve un prospecto sin dueño, se lo queda;
   - "No interesa" pide motivo y saca la fecha. */
function cambiarEstado(id, k){
  const r = rec(id);
  const prev = r.e || 'nuevo';
  if(prev === k) return;
  const ev = [{tipo:'estado', detalle:EST[prev].t+' → '+EST[k].t}];
  r.e = k;
  if(k!=='nuevo' && !r.t) r.t = hoy();
  if(k==='desc'){ r.f = ''; }
  else if(RG.DIAS_SEGUIMIENTO[k] && (!r.f || r.f <= hoy())) r.f = RG.sumarDias(RG.DIAS_SEGUIMIENTO[k]);
  if(k==='nuevo'){ r.f = ''; }
  if(k!=='nuevo' && !r.a && yo()){
    r.a = yo();
    ev.push({tipo:'asignado', detalle:'Sin asignar → '+yo()});
  }
  if(k==='cliente' && !r.ck) r.ck = '0'.repeat(RG.ONBOARDING.length);
  r.tpl = '';   // que tome la plantilla de la nueva etapa
  save(id, ev);
  if(k==='desc') { abiertoId = id; toast('Marcado como No interesa. Elegí el motivo.'); }
  else if(r.f) toast(EST[k].t + ' · próximo contacto el ' + fechaCorta(r.f));
  else toast(EST[k].t);
}

/* ====================================================================
   PANTALLA
   ==================================================================== */
const MESES = ['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic'];
function fechaLarga(f){ if(!f) return ''; const [a,m,d]=f.split('-'); return (+d)+' '+MESES[+m-1]; }
function ico(n, cls){ return '<svg class="i'+(cls?' '+cls:'')+'"><use href="#i-'+n+'"/></svg>'; }
function iniciales(s){
  const p = String(s||'').replace(/[^\p{L}\p{N} ]/gu,' ').trim().split(/\s+/).filter(Boolean);
  if(!p.length) return '?';
  return (p[0][0] + (p.length>1 ? p[1][0] : (p[0][1]||''))).toUpperCase();
}
function pill(k){ const e = EST[k]||EST.nuevo; return `<span class="pill" style="color:${e.c};border-color:${e.c}40;background:${e.c}12"><span class="dot" style="background:${e.c}"></span>${e.t}</span>`; }
function avatarDe(l, cls){ const e = EST[rec(l.i).e]||EST.nuevo; return `<span class="av${cls?' '+cls:''}" style="background:${e.c}1C;color:${e.c}">${esc(iniciales(l.c))}</span>`; }
function ownerAv(n){ return n ? `<span class="av sm${n===yo()?' me':''}" title="${esc(n)}">${esc(iniciales(n))}</span>` : ''; }

/* ---------- vistas ----------
   Las vistas de lista comparten filtros. "Mi día" agrupa lo que hay que
   hacer hoy; los segmentos son atajos a una porción de la base. */
const VISTAS = {
  hoy:     {t:'Mi día'},
  todos:   {t:'Prospectos', sub:'Toda la base, sin cuentas de prueba'},
  nucleo:  {t:'Clientes Núcleo', sub:'Base de clientes de Núcleo'},
  libres:  {t:'Libres Friday', sub:'Comercios de Paso de los Libres anotados en la campaña: ya conocen a ATOM'},
  mios:    {t:'Mis prospectos', sub:'Los que tenés asignados'},
  sinasig: {t:'Sin responsable', sub:'Abiertos que nadie tomó todavía'},
  web:     {t:'Llegaron por la web', sub:'Vinieron solos: atenderlos primero'},
  dup:     {t:'Misma cuenta', sub:'Mismo dueño, CUIT, teléfono o email: que los trabaje una sola persona'},
  sintel:  {t:'Sin teléfono', sub:'Conseguir un número o escribir por mail'},
  prueba:  {t:'Cuentas de prueba', sub:'No son prospectos: quedan fuera de los números'},
  embudo:  {t:'Embudo', sub:'Arrastrá una tarjeta para cambiarla de etapa'},
  tablero: {t:'Tablero comercial', sub:'Cómo viene el equipo · se actualiza con cada cambio'},
  guion:   {t:'Guion de venta', sub:'Del manual "Proceso de Venta Nexus"'},
  equipo:  {t:'Usuarios', sub:'Quién puede entrar al CRM · solo administradores', admin:true},
};
const DE_LISTA = ['hoy','todos','nucleo','libres','mios','sinasig','web','dup','sintel','prueba'];
let vista = 'hoy';

let filtro = {q:'', prov:'', lista:'', rubro:'', asig:'', est:'', orden:'prio', kpi:''};
let visibles = 60;
let abiertoId = null;

function enSegmento(l, r, v){
  switch(v){
    case 'nucleo': return RG.esNucleo(l);
    case 'libres': return RG.esLibres(l);
    case 'mios': return !!yo() && r.a===yo();
    case 'sinasig': return !r.a && r.e!=='desc' && r.e!=='cliente';
    case 'dup': return otrosEnCuenta(l).length>0;
    case 'sintel': return !l.t.length;
    case 'web': return l.l==='Web Nexus';
    case 'prueba': return RG.esPrueba(l);
    case 'hoy': { if(RG.esCaliente(l, r)) return true; const ag = RG.agenda(r); return ag==='atrasado' || ag==='hoy' || ag==='sin-fecha' || PARA_EMPEZAR.has(l.i); }
  }
  return true;
}

/* "Para empezar": los nuevos de más prioridad, para que Mi día nunca quede
   vacío mientras haya base sin tocar. Se recalcula al reordenar. */
let PARA_EMPEZAR = new Set();
function calcularParaEmpezar(){
  const h = hoy();
  const nuevos = LEADS.filter(l=>rec(l.i).e==='nuevo' && !RG.esCaliente(l, rec(l.i)) && !RG.esPrueba(l) && !RG.esExterior(l) && (l.t.length||l.m.length) && pasaFiltros(l, true));
  nuevos.sort((a,b)=>RG.prioridad(b,rec(b.i),h)-RG.prioridad(a,rec(a.i),h));
  PARA_EMPEZAR = new Set(nuevos.slice(0,15).map(l=>l.i));
}

// Filtros del panel (búsqueda, provincia, lista, rubro, responsable).
function pasaFiltros(l, sinEst){
  const r = rec(l.i);
  if(!sinEst && filtro.est && r.e !== filtro.est) return false;
  if(filtro.prov && l.p !== filtro.prov) return false;
  if(filtro.lista && RG.nombreLista(l) !== filtro.lista) return false;
  if(filtro.rubro && rubroDe(l) !== (filtro.rubro==='-' ? '' : filtro.rubro)) return false;
  if(filtro.asig && (filtro.asig==='-' ? !!r.a : r.a !== filtro.asig)) return false;
  if(filtro.q){
    const s = (l.c+' '+l.n+' '+l.y+' '+l.p+' '+l.d+' '+r.n+' '+(r.a||'')+' '+l.t.map(x=>x[0]).join(' ')).toLowerCase();
    if(!s.includes(filtro.q)) return false;
  }
  return true;
}
function pasa(l, sinEst){
  const r = rec(l.i);
  if(vista!=='prueba' && RG.esPrueba(l)) return false;
  if(!enSegmento(l, r, vista)) return false;
  if(vista==='hoy' && filtro.kpi && grupoHoy(l)!==filtro.kpi) return false;
  return pasaFiltros(l, sinEst);
}

function grupoHoy(l){
  if(RG.esCaliente(l, rec(l.i))) return 'caliente';
  const ag = RG.agenda(rec(l.i));
  if(ag==='atrasado') return 'atrasado';
  if(ag==='hoy') return 'hoy';
  if(ag==='sin-fecha') return 'sinfecha';
  return 'empezar';
}
const GRUPOS_HOY = [
  ['caliente','Leads calientes · pidieron información por la web','fire','hot'],
  ['atrasado','Atrasados','alert','bad'],
  ['hoy','Para hoy','cal','warn'],
  ['sinfecha','Sin próximo paso','alert','warn'],
  ['empezar','Para empezar · nuevos con más prioridad','star','brand'],
];

function ordenar(arr){
  const h = hoy();
  if(filtro.orden==='az') return arr.sort((a,b)=>a.c.localeCompare(b.c,'es'));
  if(filtro.orden==='reciente') return arr.sort((a,b)=>(rec(b.i).at||'').localeCompare(rec(a.i).at||''));
  const p = {};
  arr.forEach(l=>{ p[l.i] = RG.prioridad(l, rec(l.i), h); });
  return arr.sort((a,b)=>p[b.i]-p[a.i] || a.c.localeCompare(b.c,'es'));
}

/* ---------- render general ----------
   El orden se congela mientras se trabaja: marcar "Contactado" o cambiar la
   etapa no hace saltar la fila. Se reordena al cambiar de vista, filtro u
   orden (render(true)). */
let ordenCache = null;
function render(reordenar){
  if(reordenar || !ordenCache){ calcularParaEmpezar(); ordenCache = null; }
  pintarNav();
  pintarCabecera();
  const esLista = DE_LISTA.includes(vista);
  document.getElementById('v-list').hidden = !esLista;
  document.getElementById('v-board').hidden = vista!=='embudo';
  document.getElementById('v-tablero').hidden = vista!=='tablero';
  document.getElementById('v-guion').hidden = vista!=='guion';
  document.getElementById('v-equipo').hidden = vista!=='equipo';
  const conFiltros = esLista || vista==='embudo';
  document.getElementById('head-tools').hidden = !conFiltros;
  if(!conFiltros){ document.getElementById('filterbar').hidden = true; document.getElementById('btn-filtros').classList.remove('on'); }
  if(esLista) renderLista();
  if(vista==='embudo') renderEmbudo();
  if(vista==='tablero') tablero();
  if(vista==='equipo') pintarUsuarios();
  renderFicha();
}

function pintarNav(){
  const c = contar();
  const set = (id,v)=>{ const el=document.getElementById(id); if(el) el.textContent = v ? v : ''; };
  set('n-hoy', c.hoy); set('n-todos', c.total); set('n-nucleo', c.nucleo); set('n-libres', c.libres); set('n-mios', c.mios);
  set('n-sinasig', c.sinasig); set('n-web', c.web); set('n-dup', c.dup); set('n-sintel', c.sintel); set('n-prueba', c.prueba);
  document.getElementById('n-hoy').classList.toggle('alerta', !!c.caliente);
  document.getElementById('n-web').classList.toggle('alerta', !!c.caliente);
  document.title = (c.caliente ? '('+c.caliente+') ' : '') + VISTAS[vista].t + ' · CRM Nexus';
  document.querySelectorAll('.nav-i[data-view]').forEach(b=>b.classList.toggle('on', b.dataset.view===vista));
  const n = ['prov','lista','rubro','asig'].filter(k=>filtro[k]).length;
  const nf = document.getElementById('n-filtros');
  nf.hidden = !n; nf.textContent = n;
  ['prov','lista','rubro','asig'].forEach(k=>document.getElementById('f-'+k).classList.toggle('set', !!filtro[k]));
}

function pintarCabecera(){
  const v = VISTAS[vista];
  document.getElementById('v-title').textContent = v.t;
  let sub = v.sub || '';
  if(vista==='hoy'){
    const dia = new Date().toLocaleDateString('es-AR',{weekday:'long', day:'numeric', month:'long'});
    sub = dia.charAt(0).toUpperCase()+dia.slice(1) + (yo() ? ' · Hola, '+yo().split(' ')[0] : '');
  }
  document.getElementById('v-sub').textContent = sub;
}

/* ---------- lista ---------- */
function renderLista(){
  const $list = document.getElementById('list');
  const visible = l => l.i === abiertoId || pasa(l);
  let arr;
  if(!ordenCache){
    arr = ordenar(LEADS.filter(visible));
    ordenCache = arr.map(l=>l.i);
  }else{
    const pos = new Map(ordenCache.map((id,k)=>[id,k]));
    arr = LEADS.filter(visible).sort((a,b)=>(pos.has(a.i)?pos.get(a.i):1e9)-(pos.has(b.i)?pos.get(b.i):1e9));
  }

  // Indicadores solo en Mi día; pestañas de etapa en todas las listas.
  const kp = document.getElementById('kpis');
  if(vista==='hoy'){
    const base = LEADS.filter(l=>!RG.esPrueba(l) && pasaFiltros(l) && enSegmento(l, rec(l.i), 'hoy'));
    const cnt = k => base.filter(l=>grupoHoy(l)===k).length;
    const k = [['caliente','Calientes','Escribieron por la web: contactar ya','hot'],['atrasado','Atrasados','Seguimientos vencidos','bad'],['hoy','Para hoy','Agendados para hoy','warn'],['sinfecha','Sin próximo paso','Activos sin fecha','warn'],['empezar','Para empezar','Nuevos con más prioridad','']];
    kp.innerHTML = k.map(([id,t,s,cls])=>{ const n = cnt(id); return `<button class="kpi ${n?cls:'cero'}${filtro.kpi===id?' on':''}" data-kpi="${id}"><b>${n}</b><span>${t}</span><small>${s}</small></button>`; }).join('');
    kp.hidden = false;
  }else kp.hidden = true;

  const tabs = document.getElementById('tabs');
  const baseTabs = LEADS.filter(l=>pasa(l, true));
  const porEst = {}; baseTabs.forEach(l=>{ const e=rec(l.i).e; porEst[e]=(porEst[e]||0)+1; });
  tabs.innerHTML = `<button class="tab${!filtro.est?' on':''}" data-est="">Todas <small>${baseTabs.length}</small></button>` +
    ESTADOS.map(s=>`<button class="tab${filtro.est===s.k?' on':''}" data-est="${s.k}"><span class="dot" style="background:${s.c}"></span>${s.t} <small>${porEst[s.k]||0}</small></button>`).join('');

  const empty = document.getElementById('empty');
  document.getElementById('table-h').hidden = !arr.length;
  if(!arr.length){
    $list.innerHTML = '';
    empty.hidden = false;
    empty.innerHTML = vista==='hoy' && !filtro.q && !filtro.est && !filtro.kpi
      ? `<span class="ico">${ico('check')}</span><h3>Nada pendiente para hoy</h3><p>No hay seguimientos atrasados ni prospectos sin próximo paso.</p><button class="btn primary" data-view="todos">Ver todos los prospectos</button>`
      : `<h3>No hay prospectos con estos filtros</h3><p>Probá con otra búsqueda o limpiá los filtros.</p><button class="btn" id="limpiar2">Limpiar filtros</button>`;
    document.getElementById('more').hidden = true;
    return;
  }
  empty.hidden = true;

  const slice = arr.slice(0, visibles);
  if(vista==='hoy' && !filtro.kpi){
    // Agrupado: atrasados, hoy, sin próximo paso, para empezar.
    const g = {}; slice.forEach(l=>{ const k = grupoHoy(l); (g[k] = g[k] || []).push(l); });
    $list.innerHTML = GRUPOS_HOY.filter(([k])=>g[k]).map(([k,t,i,cls])=>
      `<div class="group-h ${cls}">${ico(i)}${t} <small>${g[k].length}</small></div>` + g[k].map(fila).join('')).join('');
  }else{
    $list.innerHTML = slice.map(fila).join('');
  }
  const more = document.getElementById('more');
  more.hidden = arr.length <= visibles;
  more.textContent = 'Mostrar más (' + (arr.length - visibles) + ' restantes)';
}

function proximo(r){
  const ag = RG.agenda(r);
  if(ag==='atrasado') return `<span class="it-next bad">${ico('alert')}Atrasado · ${fechaLarga(r.f)}</span>`;
  if(ag==='hoy') return `<span class="it-next hoy">${ico('cal')}Hoy</span>`;
  if(ag==='sin-fecha') return `<span class="it-next warn">${ico('alert')}Sin fecha</span>`;
  if(ag==='futuro') return `<span class="it-next">${ico('cal')}${fechaLarga(r.f)}</span>`;
  return '<span class="it-next none">—</span>';
}

function banderas(l, completo){
  const r = rec(l.i);
  const f = [];
  if(RG.esNucleo(l)) f.push(`<span class="flag nucleo">${ico('star')}Clientes Núcleo</span>`);
  else if(RG.esLibres(l)) f.push(`<span class="flag libres">${ico('tag')}Libres Friday${l.g && l.g!=='Aprobado' ? ' · '+esc(l.g) : ''}</span>`);
  else if(l.l) f.push(`<span class="flag">${esc(l.l)}</span>`);
  if(RG.esCaliente(l, r)){ const t = RG.ingresoWeb(l); f.unshift(`<span class="flag hot">${ico('fire')}Caliente${t ? ' · entró '+haceCuanto(new Date(t).toISOString()) : ''}</span>`); }
  const otra = cuentaTrabajada(l);
  if(otra) f.push(`<span class="flag bad" title="Mismo dueño, CUIT, teléfono o email">Misma cuenta que ${esc((PORID[otra.id]||{}).c)} · ${esc(otra.rec.a||otra.rec.by||'')}</span>`);
  else if(completo && otrosEnCuenta(l).length) f.push(`<span class="flag">Misma cuenta que ${otrosEnCuenta(l).length} más</span>`);
  if(completo){ const rub = rubroDe(l); if(rub) f.push(`<span class="flag${r.r?'':' auto'}" title="${r.r?'Rubro':'Rubro sugerido por el nombre'}">${esc(rub)}</span>`); }
  if(RG.esExterior(l)) f.push('<span class="flag warn">Exterior</span>');
  if(RG.esPrueba(l)) f.push('<span class="flag warn">Cuenta de prueba</span>');
  if(l.t.some(t=>!t[2])) f.push('<span class="flag warn">Revisar número</span>');
  if(r.e==='desc' && r.mo) f.push(`<span class="flag">${esc(r.mo)}</span>`);
  return f.join('');
}

function telPrincipal(l){ const t = l.t.find(x=>x[2]) || l.t[0]; return t ? t[0] : ''; }

function fila(l){
  const r = rec(l.i);
  const sub = [l.n && l.n!==l.c ? l.n : '', [l.y, l.p].filter(Boolean).join(', ')].filter(Boolean).join(' · ');
  const tel = telPrincipal(l);
  const acts = (tel ? `<button class="btn wa sm" data-wa="${l.i}" data-tel="${tel}" title="Abrir WhatsApp con el mensaje listo">${ico('wa')}WhatsApp</button>` : '')
    + (r.e==='nuevo' ? `<button class="btn sm" data-cont="${l.i}" title="Ya le escribí">${ico('check')}Contactado</button>` : '');
  return `
  <div class="item${l.i===abiertoId?' sel':''}${r.e==='desc'?' done':''}" data-open="${l.i}">
    <div class="it-who">
      ${avatarDe(l)}
      <div class="it-txt">
        <div class="it-name"><span>${esc(l.c)}</span></div>
        <div class="it-sub">${esc(sub) || '&nbsp;'}</div>
        <div class="it-flags">${banderas(l)}</div>
      </div>
    </div>
    <div class="it-stage">${pill(r.e)}</div>
    ${proximo(r)}
    <div class="it-owner${r.a?'':' none'}">${r.a ? ownerAv(r.a)+'<span>'+esc(r.a)+'</span>' : 'Sin asignar'}</div>
    <div class="it-acts">${acts}</div>
  </div>`;
}

/* ---------- embudo ---------- */
const POR_COLUMNA = 40;
function renderEmbudo(){
  const base = LEADS.filter(l=>!RG.esPrueba(l) && pasaFiltros(l, true));
  const h = hoy();
  document.getElementById('board').innerHTML = ESTADOS.map(s=>{
    const items = base.filter(l=>rec(l.i).e===s.k).sort((a,b)=>RG.prioridad(b,rec(b.i),h)-RG.prioridad(a,rec(a.i),h));
    const cards = items.slice(0, POR_COLUMNA).map(l=>{
      const r = rec(l.i); const ag = RG.agenda(r, h);
      const badge = ag==='atrasado' ? '<span class="flag bad">Atrasado</span>' : ag==='hoy' ? '<span class="flag warn">Hoy</span>' : ag==='sin-fecha' ? '<span class="flag warn">Sin fecha</span>' : (r.f && s.k!=='desc' ? `<span class="flag">${fechaLarga(r.f)}</span>` : '');
      return `<div class="card-k${l.i===abiertoId?' sel':''}" draggable="true" data-open="${l.i}" data-drag="${l.i}">
        <b>${esc(l.c)}</b>
        <div class="s">${esc([l.y,l.p].filter(Boolean).join(', ') || l.n || '')}</div>
        <div class="f">${RG.esNucleo(l)?`<span class="flag nucleo">${ico('star')}Núcleo</span>`:''}${RG.esLibres(l)?`<span class="flag libres">${ico('tag')}Libres Friday</span>`:''}${badge}${ownerAv(r.a)}</div>
      </div>`;
    }).join('');
    const mas = items.length > POR_COLUMNA ? `<button class="col-more" data-vermas="${s.k}">Ver los ${items.length} en la lista</button>` : '';
    return `<div class="col" data-col="${s.k}" style="--c:${s.c}">
      <div class="col-h"><span class="dot" style="background:${s.c}"></span>${s.t}<small>${items.length}</small></div>
      <div class="col-b">${cards}${mas}</div>
    </div>`;
  }).join('');
}

let arrastrando = null;
document.addEventListener('dragstart', e=>{
  const c = e.target.closest && e.target.closest('[data-drag]'); if(!c) return;
  arrastrando = c.dataset.drag; c.classList.add('drag');
  e.dataTransfer.effectAllowed = 'move';
  try{ e.dataTransfer.setData('text/plain', arrastrando); }catch(err){}
});
document.addEventListener('dragend', ()=>{
  document.querySelectorAll('.card-k.drag').forEach(x=>x.classList.remove('drag'));
  document.querySelectorAll('.col.over').forEach(x=>x.classList.remove('over'));
  arrastrando = null;
});
document.addEventListener('dragover', e=>{
  const col = e.target.closest && e.target.closest('[data-col]'); if(!col || !arrastrando) return;
  e.preventDefault();
  document.querySelectorAll('.col.over').forEach(x=>{ if(x!==col) x.classList.remove('over'); });
  col.classList.add('over');
});
document.addEventListener('drop', e=>{
  const col = e.target.closest && e.target.closest('[data-col]'); if(!col || !arrastrando) return;
  e.preventDefault();
  const id = arrastrando; arrastrando = null;
  cambiarEstado(id, col.dataset.col);
  render();
});

/* ---------- ficha (panel lateral) ---------- */
function equipo(){
  const s = new Set(window.sync.quienes || []);
  if(yo()) s.add(yo());
  Object.values(DB).forEach(r=>{ if(r.a) s.add(r.a); if(r.by && !/^IA ·/.test(r.by)) s.add(r.by); });
  return [...s].filter(Boolean).sort((a,b)=>a.localeCompare(b,'es'));
}

function referencias(l){
  // Prueba social local: clientes reales de la misma ciudad o provincia.
  const mismos = LEADS.filter(x=>x.i!==l.i && rec(x.i).e==='cliente' && !RG.esPrueba(x));
  const ciudad = mismos.filter(x=>x.y && x.y===l.y);
  const prov = mismos.filter(x=>x.p && x.p===l.p && x.y!==l.y);
  const rub = rubroDe(l);
  const lista = ciudad.concat(prov).slice(0,5);
  if(!lista.length) return '<p class="muted">Todavía no hay clientes en '+esc(l.y||l.p||'su zona')+'. No nombres referencias que no existan.</p>';
  return '<div class="mini-list">'+lista.map(x=>`<div>${ico('check')}<span>${esc(x.c)}</span><span class="m">${esc(x.y||x.p||'')}${rub && rubroDe(x)===rub?' · mismo rubro':''}</span></div>`).join('')+'</div>';
}

const PASOS = ESTADOS.filter(s=>s.k!=='desc');
const CORTO = {nuevo:'Nuevo', cont:'Contactado', resp:'Respondió', reunion:'Demo', prop:'Pensando', cliente:'Cliente'};
function renderFicha(){
  const dr = document.getElementById('drawer');
  const l = abiertoId && PORID[abiertoId];
  document.getElementById('scrim-drawer').classList.toggle('show', !!l);
  if(!l){ dr.classList.remove('open'); dr.setAttribute('aria-hidden','true'); return; }
  // Si el foco está en las notas no repintamos: se perdería lo que escribe.
  const act = document.activeElement;
  if(act && act.dataset && act.dataset.nota===l.i && dr.dataset.id===l.i) return;
  const prevBody = dr.querySelector('.dr-body');
  const scroll = prevBody && dr.dataset.id===l.i ? prevBody.scrollTop : 0;

  const r = rec(l.i);
  const idx = PASOS.findIndex(s=>s.k===r.e);
  const stepper = PASOS.map((s,k)=>`<button class="step${k<idx?' done':''}${k===idx?' on':''}" style="--c:${s.c}" data-st="${l.i}|${s.k}" title="Pasar a ${s.t}"><i></i>${CORTO[s.k]}</button>`).join('');
  const tk = tplDe(l);
  const eq = equipo();
  const sug = l.r || RG.rubroSugerido(l.c);
  const ck = String(r.ck||'');
  const hechos = RG.ONBOARDING.filter((_,k)=>ck[k]==='1').length;
  const hist = ACT.filter(x=>x.id===l.i).slice(-8).reverse();
  const otros = otrosEnCuenta(l);
  const tels = l.t.length===1
    ? `<button class="btn wa" data-wa="${l.i}" data-tel="${l.t[0][0]}">${ico('wa')}WhatsApp</button>`
    : l.t.map((t,k)=>`<button class="btn wa" data-wa="${l.i}" data-tel="${t[0]}" title="${esc(t[1])}">${ico('wa')}WhatsApp ${k+1}</button>`).join('');
  const estadoDe = x => EST[rec(x).e]||EST.nuevo;

  dr.dataset.id = l.i;
  dr.innerHTML = `
    <div class="dr-head">
      <div class="dr-top">
        ${avatarDe(l, 'lg')}
        <div class="t">
          <h2>${esc(l.c)}</h2>
          <p>${esc([l.n && l.n!==l.c ? l.n : '', [l.y,l.p].filter(Boolean).join(', ')].filter(Boolean).join(' · '))}</p>
        </div>
        <button class="icon-btn" data-cerrar-ficha aria-label="Cerrar">${ico('x')}</button>
      </div>
      <div class="dr-flags">${pill(r.e)}${banderas(l, true)}</div>
      <div class="dr-acts">
        ${tels}
        ${l.m.length ? `<button class="btn" data-mail="${l.i}">${ico('mail')}Mail</button>` : ''}
        ${r.e==='nuevo' ? `<button class="btn primary" data-cont="${l.i}">${ico('check')}Ya le escribí</button>` : ''}
      </div>
    </div>
    <div class="dr-body">
      <div class="sec">
        <div class="sec-h">Etapa</div>
        <div class="stepper">${stepper}</div>
        <div class="lost">
          ${r.e==='desc' ? '<span class="muted">Marcado como <b style="color:var(--bad)">No interesa</b></span>' : '<span></span>'}
          <button class="link${r.e==='desc'?' on':''}" data-st="${l.i}|desc">${ico('x')}No le interesa</button>
        </div>
        ${r.e==='desc' ? `<label class="fld${r.mo?'':' falta'}" style="margin-top:10px"><span>Motivo (sirve para medir por qué perdemos)</span><select data-motivo="${l.i}"><option value="">Elegí un motivo</option>${RG.MOTIVOS.map(m=>`<option${m===r.mo?' selected':''}>${esc(m)}</option>`).join('')}</select></label>` : ''}
      </div>

      <div class="sec">
        <div class="sec-h">Próximo paso</div>
        <div class="next-card"><b>${esc(EST[r.e].t)}:</b> ${esc(RG.GUION[r.e]||'')}</div>
        ${r.e!=='desc' ? `
        <label class="fld" style="margin-top:12px">
          <span>Volver a contactar</span>
          <input type="date" data-fecha="${l.i}" value="${r.f}">
        </label>
        <div class="quick">
          <button class="chipb" data-mas="${l.i}|0">Hoy</button>
          <button class="chipb" data-mas="${l.i}|1">Mañana</button>
          <button class="chipb" data-mas="${l.i}|3">En 3 días</button>
          <button class="chipb" data-mas="${l.i}|7">En 1 semana</button>
        </div>` : ''}
      </div>

      ${r.e==='cliente' ? `
      <div class="sec">
        <div class="sec-h">Onboarding en el acto <span class="link" style="pointer-events:none">${hechos} de ${RG.ONBOARDING.length}</span></div>
        <div class="progress"><i style="width:${hechos/RG.ONBOARDING.length*100}%"></i></div>
        <div class="checks">${RG.ONBOARDING.map((t,k)=>`<label class="${ck[k]==='1'?'ok':''}"><input type="checkbox" data-ck="${l.i}|${k}"${ck[k]==='1'?' checked':''}> ${esc(t)}</label>`).join('')}</div>
      </div>` : ''}

      <div class="sec">
        <div class="row2">
          <label class="fld"><span>Responsable</span><select data-asig="${l.i}"><option value="">Sin asignar</option>${eq.map(p=>`<option${p===r.a?' selected':''}>${esc(p)}</option>`).join('')}</select></label>
          <label class="fld"><span>Rubro</span><select data-rubro="${l.i}"><option value="">${sug?'Sugerido: '+esc(sug):'Sin rubro'}</option>${RG.RUBROS_LISTA.map(x=>`<option${x===r.r?' selected':''}>${esc(x)}</option>`).join('')}</select></label>
        </div>
      </div>

      ${l.x ? `<div class="sec">
        <div class="sec-h">${RG.esLibres(l) ? 'Lo que cargó en Libres Friday' : l.l===RG.LISTA_WEB ? 'Lo que pidió en la web' : 'Datos de origen'}</div>
        <div class="origen">${esc(l.x)}</div>
      </div>` : ''}

      <div class="sec">
        <div class="sec-h">Notas</div>
        <textarea data-nota="${l.i}" placeholder="Qué contestó, qué usa hoy, objeciones, quién decide…">${esc(r.n)}</textarea>
      </div>

      <div class="sec">
        <div class="sec-h">Mensaje</div>
        <div class="quick" style="margin-top:0">${Object.keys(TPL).map(k=>`<button class="chipb${k===tk?' on':''}" data-tpl2="${l.i}|${k}">${esc(TPL[k].nombre)}</button>`).join('')}</div>
        <div class="prev">${esc(armarMensaje(l, tk))}</div>
      </div>

      <div class="sec">
        <div class="sec-h">Referencias reales en la zona</div>
        ${referencias(l)}
      </div>

      ${otros.length ? `<div class="sec">
        <div class="sec-h">Misma cuenta</div>
        <div class="mini-list">${otros.map(x=>`<div><span class="dot" style="background:${estadoDe(x).c}"></span><button class="link" data-ir="${x}">${esc(PORID[x].c)}</button><span class="m">${esc(estadoDe(x).t)}${rec(x).a?' · '+esc(rec(x).a):''}</span></div>`).join('')}</div>
      </div>` : ''}

      ${hist.length ? `<div class="sec">
        <div class="sec-h">Historial</div>
        <div class="timeline">${hist.map(h=>`<div><span class="tdot"></span><div>${esc(h.det||h.tipo)}<small>${esc(h.by)} · ${esc(fechaLarga((h.at||'').slice(0,10)))} · ${esc(haceCuanto(h.at))}</small></div></div>`).join('')}</div>
      </div>` : ''}

      <div class="sec">
        <div class="sec-h">Datos</div>
        <dl class="data">
          ${l.t.length ? `<dt>Teléfonos</dt><dd>${l.t.map(t=>esc(t[1])+(t[2]?'':' (revisar)')).join('<br>')}</dd>` : ''}
          ${l.m.length ? `<dt>Email</dt><dd>${l.m.map(esc).join('<br>')}</dd>` : ''}
          ${l.d ? `<dt>Dirección</dt><dd>${esc(l.d)}</dd>` : ''}
          ${RG.cuitValido(l.q) ? `<dt>CUIT</dt><dd>${esc(l.q)}</dd>` : ''}
          <dt>Lista</dt><dd>${esc(RG.nombreLista(l))}</dd>
          ${r.t ? `<dt>1er contacto</dt><dd>${esc(fechaLarga(r.t))}</dd>` : ''}
          ${r.by ? `<dt>Últ. edición</dt><dd>${esc(r.by)} · ${esc(haceCuanto(r.at))}</dd>` : ''}
          <dt>ID</dt><dd>${esc(l.i)}</dd>
        </dl>
      </div>
    </div>`;
  dr.classList.add('open'); dr.setAttribute('aria-hidden','false');
  dr.querySelector('.dr-body').scrollTop = scroll;
}

function abrir(id){ abiertoId = id; render(); }
function cerrarFicha(){ abiertoId = null; render(); }

/* ---------- contadores ---------- */
function contar(){
  const c = {nuevo:0,cont:0,resp:0,reunion:0,prop:0,cliente:0,desc:0, total:0, nucleo:0, libres:0, caliente:0, hoy:0, atrasado:0, sinfecha:0, mios:0, sinasig:0, dup:0, sintel:0, web:0, prueba:0};
  const h = hoy();
  LEADS.forEach(l=>{
    const r = rec(l.i);
    if(RG.esPrueba(l)){ c.prueba++; return; }
    c.total++;
    c[r.e] = (c[r.e]||0) + 1;
    const ag = RG.agenda(r, h);
    if(RG.esCaliente(l, r)){ c.caliente++; c.hoy++; }
    else if(ag==='hoy' || ag==='atrasado') c.hoy++;
    if(ag==='atrasado') c.atrasado++;
    if(ag==='sin-fecha') c.sinfecha++;
    if(yo() && r.a===yo()) c.mios++;
    if(!r.a && r.e!=='desc' && r.e!=='cliente') c.sinasig++;
    if(otrosEnCuenta(l).length) c.dup++;
    if(!l.t.length) c.sintel++;
    if(l.l==='Web Nexus') c.web++;
    if(RG.esNucleo(l)) c.nucleo++;
    if(RG.esLibres(l)) c.libres++;
  });
  return c;
}

/* ---------- filtros (selects) ---------- */
function selects(){
  const provs = [...new Set(LEADS.map(l=>l.p).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'es'));
  const listas = [...new Set(LEADS.map(RG.nombreLista).filter(Boolean))];
  const opt = (v, sel) => `<option${v===sel?' selected':''}>${esc(v)}</option>`;
  const conf = [
    ['prov', '<option value="">Todas las provincias</option>' + provs.map(p=>opt(p, filtro.prov)).join('')],
    ['lista', '<option value="">Todas las listas</option>' + listas.map(p=>opt(p, filtro.lista)).join('')],
    ['rubro', '<option value="">Todos los rubros</option>' + RG.RUBROS_LISTA.map(p=>opt(p, filtro.rubro)).join('') + `<option value="-"${filtro.rubro==='-'?' selected':''}>Sin rubro</option>`],
    ['asig', '<option value="">Todo el equipo</option>' + equipo().map(p=>opt(p, filtro.asig)).join('') + `<option value="-"${filtro.asig==='-'?' selected':''}>Sin responsable</option>`],
  ];
  conf.forEach(([k,html])=>{
    const el = document.getElementById('f-'+k);
    el.innerHTML = html;
    el.onchange = ()=>{ filtro[k] = el.value; visibles=60; render(true); };
  });
  const fo = document.getElementById('f-orden');
  fo.value = filtro.orden;
  fo.onchange = ()=>{ filtro.orden = fo.value; render(true); };
}
function limpiarFiltros(){
  Object.assign(filtro, {q:'', prov:'', lista:'', rubro:'', asig:'', est:'', kpi:''});
  document.getElementById('q').value = '';
  selects(); visibles = 60; render(true);
}
document.getElementById('f-limpiar').onclick = limpiarFiltros;
document.getElementById('btn-filtros').onclick = ()=>{
  const fb = document.getElementById('filterbar');
  fb.hidden = !fb.hidden;
  document.getElementById('btn-filtros').classList.toggle('on', !fb.hidden);
};

function cerrarMenu(){
  document.getElementById('side').classList.remove('open');
  document.getElementById('scrim-side').classList.remove('show');
}
function irA(v, est){
  if(!VISTAS[v] || (VISTAS[v].admin && !window.sync.esAdmin)) v = 'hoy';
  vista = v; filtro.kpi = ''; filtro.est = est || ''; visibles = 60;
  cerrarMenu();
  try{ history.replaceState(null, '', '#'+v); }catch(e){}
  render(true); window.scrollTo({top:0});
}

/* ---------- eventos ---------- */
document.addEventListener('click', e=>{
  const b = e.target.closest('button');
  if(b){
    if(b.dataset.cerrar){ document.getElementById(b.dataset.cerrar).classList.remove('open'); return; }
    if(b.hasAttribute('data-cerrar-ficha')){ cerrarFicha(); return; }
    if(b.dataset.view){ irA(b.dataset.view); return; }
    if(b.dataset.wa){
      const l = PORID[b.dataset.wa];
      // Abrir el mensaje no registra nada: lo marca el vendedor con "Contactado".
      window.open('https://wa.me/' + b.dataset.tel + '?text=' + encodeURIComponent(armarMensaje(l)), '_blank');
      return;
    }
    if(b.dataset.mail){
      const l = PORID[b.dataset.mail];
      location.href = 'mailto:' + l.m.join(',') + '?subject=' + encodeURIComponent('Nexus para ' + (l.c||'tu comercio')) + '&body=' + encodeURIComponent(armarMensaje(l));
      return;
    }
    if(b.dataset.cont){ cambiarEstado(b.dataset.cont, 'cont'); render(); return; }
    if(b.dataset.st){ const [id,k] = b.dataset.st.split('|'); cambiarEstado(id, k); render(); return; }
    if(b.dataset.mas){
      const [id,n] = b.dataset.mas.split('|');
      rec(id).f = RG.sumarDias(+n); save(id); render();
      toast('Próximo contacto: ' + (+n===0 ? 'hoy' : fechaLarga(rec(id).f))); return;
    }
    if(b.dataset.tpl2){ const [id,k] = b.dataset.tpl2.split('|'); rec(id).tpl = k; save(id); render(); return; }
    if(b.dataset.ir){ abrir(b.dataset.ir); return; }
    if(b.dataset.est !== undefined){ filtro.est = b.dataset.est; visibles = 60; render(true); return; }
    if(b.dataset.kpi){ filtro.kpi = filtro.kpi===b.dataset.kpi ? '' : b.dataset.kpi; visibles = 60; render(true); return; }
    if(b.dataset.vermas){ irA('todos', b.dataset.vermas); return; }
    if(b.id==='more'){ visibles += 60; render(); return; }
    if(b.id==='limpiar2'){ limpiarFiltros(); return; }
    if(b.id==='btn-menu'){ document.getElementById('side').classList.add('open'); document.getElementById('scrim-side').classList.add('show'); return; }
    return;
  }
  if(e.target.closest('input,select,textarea,label,a')) return;
  const it = e.target.closest('[data-open]');
  if(it){ abiertoId === it.dataset.open ? cerrarFicha() : abrir(it.dataset.open); return; }
  if(e.target.id==='scrim-drawer') cerrarFicha();
  if(e.target.id==='scrim-side') cerrarMenu();
});

document.addEventListener('input', e=>{
  const t = e.target;
  if(t.dataset.nota){ rec(t.dataset.nota).n = t.value; save(t.dataset.nota); }
});
document.addEventListener('focusout', e=>{
  // Al salir de las notas repintamos (firma y hora de la última edición).
  if(e.target.dataset && e.target.dataset.nota) setTimeout(()=>render(), 0);
});

document.addEventListener('change', e=>{
  const t = e.target;
  if(t.dataset.fecha){ rec(t.dataset.fecha).f = t.value; save(t.dataset.fecha); render(); }
  if(t.dataset.asig){
    const r = rec(t.dataset.asig);
    const ev = [{tipo:'asignado', detalle:(r.a||'Sin asignar')+' → '+(t.value||'Sin asignar')}];
    r.a = t.value; save(t.dataset.asig, ev); render();
    toast(t.value ? 'Ahora lo lleva ' + t.value : 'Quedó sin responsable');
  }
  if(t.dataset.rubro){ rec(t.dataset.rubro).r = t.value; save(t.dataset.rubro); render(); }
  if(t.dataset.motivo){
    const r = rec(t.dataset.motivo);
    r.mo = t.value; save(t.dataset.motivo, t.value ? [{tipo:'motivo', detalle:t.value}] : []); render();
  }
  if(t.dataset.ck){
    const [id,k] = t.dataset.ck.split('|');
    const r = rec(id);
    const a = (r.ck || '').padEnd(RG.ONBOARDING.length, '0').split('');
    a[+k] = t.checked ? '1' : '0';
    r.ck = a.join('');
    const ev = RG.onboardingCompleto(r) ? [{tipo:'onboarding', detalle:'Onboarding completo'}] : [];
    save(id, ev); render();
    if(ev.length) toast('Onboarding completo 🎉');
  }
});

let tq;
document.getElementById('q').addEventListener('input', e=>{
  clearTimeout(tq);
  tq = setTimeout(()=>{ filtro.q = e.target.value.trim().toLowerCase(); visibles = 60; render(true); }, 120);
});
document.addEventListener('keydown', e=>{
  if(e.key==='Escape'){
    const m = document.querySelector('.modal.open');
    if(m) return m.classList.remove('open');
    if(abiertoId) return cerrarFicha();
  }
  // "/" enfoca la búsqueda.
  if(e.key==='/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)){ e.preventDefault(); document.getElementById('q').focus(); }
});
window.addEventListener('hashchange', ()=>{ const h = location.hash.slice(1); if(arrancado && VISTAS[h] && h!==vista) irA(h); });
window.addEventListener('scroll', ()=>{ document.querySelector('.head').classList.toggle('scrolled', window.scrollY > 4); }, {passive:true});
document.querySelectorAll('.modal').forEach(m=>m.addEventListener('click', e=>{ if(e.target===m) m.classList.remove('open'); }));

/* ---------- tablero ---------- */
function barras(filas, total){
  const max = Math.max(1, ...filas.map(f=>f[1]));
  return '<div class="hbars">' + filas.map(([t,v,extra,color])=>`
    <div class="hb" title="${esc(t)}: ${v}${total?' ('+Math.round(v/total*100)+'%)':''}">
      <span class="hb-l">${color?`<span class="dot" style="background:${color}"></span>`:''}${esc(t)}</span>
      <span class="hb-t"><i style="width:${v/max*100}%"></i></span>
      <span class="hb-v">${v}${extra?'<small> '+esc(extra)+'</small>':''}</span>
    </div>`).join('') + '</div>';
}
function pct(a,b){ return b ? Math.round(a/b*100)+'%' : '—'; }

function tablero(){
  const validos = LEADS.filter(l=>!RG.esPrueba(l));
  const c = contar();
  const tot = validos.length;
  const tocados = tot - c.nuevo;
  const respondieron = c.resp + c.reunion + c.prop + c.cliente;
  const hace = d => Date.now() - d*86400000;
  const ev7 = ACT.filter(e=>new Date(e.at).getTime() >= hace(7));
  const ev30 = ACT.filter(e=>new Date(e.at).getTime() >= hace(30));
  const cuentas = new Set(validos.filter(l=>!RG.esExterior(l)).map(l=>CUENTAS[l.i][0])).size;

  const vend = {};
  const v = n => (vend[n] = vend[n] || {cartera:0, activos:0, atr:0, cli:0, cont7:0, av7:0, gan30:0});
  validos.forEach(l=>{
    const r = rec(l.i); if(!r.a) return;
    const x = v(r.a); x.cartera++;
    if(RG.ACTIVOS.includes(r.e)) x.activos++;
    if(RG.agenda(r)==='atrasado') x.atr++;
    if(r.e==='cliente') x.cli++;
  });
  ev7.filter(e=>e.tipo==='estado' && e.by).forEach(e=>{ const x = v(e.by); x.av7++; if(/→ Contactado$/.test(e.det)) x.cont7++; });
  ev30.filter(e=>e.tipo==='estado' && e.by && /→ Cliente$/.test(e.det)).forEach(e=>{ v(e.by).gan30++; });
  const filasV = Object.entries(vend).sort((a,b)=>b[1].av7-a[1].av7 || b[1].cartera-a[1].cartera);

  const motivos = {};
  validos.forEach(l=>{ const r=rec(l.i); if(r.e==='desc'){ const k=r.mo||'Sin motivo cargado'; motivos[k]=(motivos[k]||0)+1; } });
  const provs = {};
  validos.forEach(l=>{ const k=l.p||'Sin provincia'; const r=rec(l.i); provs[k]=provs[k]||[0,0,0]; provs[k][0]++; if(r.e!=='nuevo') provs[k][1]++; if(r.e==='cliente') provs[k][2]++; });
  const rubros = {};
  validos.forEach(l=>{ const k=rubroDe(l)||'Sin rubro'; const r=rec(l.i); rubros[k]=rubros[k]||[0,0]; rubros[k][0]++; if(r.e==='cliente') rubros[k][1]++; });
  const nuc = validos.filter(RG.esNucleo);
  const nucTocados = nuc.filter(l=>rec(l.i).e!=='nuevo').length;

  const kpi = (n,t,sub,cls) => `<div class="kpi ${cls||''}"><b>${n}</b><span>${t}</span>${sub?'<small>'+sub+'</small>':''}</div>`;
  document.getElementById('tablero').innerHTML = `<div class="dash">
    <div class="kpis">
      ${kpi(cuentas, 'Cuentas a trabajar', 'Únicas en Argentina, de '+tot+' registros')}
      ${kpi(pct(tocados,tot), 'Base contactada', tocados+' de '+tot)}
      ${kpi(pct(respondieron,tocados), 'Tasa de respuesta', respondieron+' respondieron')}
      ${kpi(pct(c.cliente,respondieron), 'Cierre sobre respuestas', c.cliente+' clientes')}
      ${kpi(c.atrasado, 'Seguimientos atrasados', c.sinfecha+' activos sin próximo paso', c.atrasado?'bad':'')}
      ${kpi(pct(nucTocados,nuc.length), 'Clientes Núcleo trabajados', nucTocados+' de '+nuc.length)}
    </div>
    <div class="cols">
      <div class="card"><h3>Embudo</h3>${barras(ESTADOS.map(s=>[s.t, c[s.k]||0, '', s.c]), tot)}</div>
      <div class="card"><h3>Últimos 7 días</h3>${barras([
        ['Contactados', ev7.filter(e=>e.tipo==='estado' && /→ Contactado$/.test(e.det)).length],
        ['Avances de etapa', ev7.filter(e=>e.tipo==='estado').length],
        ['Demos agendadas', ev7.filter(e=>e.tipo==='estado' && /→ Demo agendada$/.test(e.det)).length],
        ['Clientes nuevos', ev7.filter(e=>e.tipo==='estado' && /→ Cliente$/.test(e.det)).length],
      ])}</div>
    </div>
    <div class="card"><h3>Equipo</h3>
      ${filasV.length ? `<div style="overflow-x:auto"><table class="tbl"><thead><tr><th>Vendedor</th><th>Cartera</th><th>Activos</th><th>Atrasados</th><th>Contactó (7 d)</th><th>Avances (7 d)</th><th>Cerró (30 d)</th><th>Clientes</th></tr></thead><tbody>
        ${filasV.map(([n,x])=>`<tr><td>${esc(n)}</td><td>${x.cartera}</td><td>${x.activos}</td><td class="${x.atr?'bad':''}">${x.atr}</td><td>${x.cont7}</td><td>${x.av7}</td><td>${x.gan30}</td><td>${x.cli}</td></tr>`).join('')}
      </tbody></table></div>` : '<p class="muted">Todavía no hay prospectos asignados ni actividad registrada. Se llena solo a medida que el equipo trabaja.</p>'}
    </div>
    <div class="cols">
      <div class="card"><h3>Por qué perdemos</h3>${Object.keys(motivos).length ? barras(Object.entries(motivos).sort((a,b)=>b[1]-a[1]), c.desc) : '<p class="muted">Sin descartes todavía.</p>'}</div>
      <div class="card"><h3>Rubros · total y clientes</h3>${barras(Object.entries(rubros).sort((a,b)=>b[1][0]-a[1][0]).slice(0,10).map(([k,x])=>[k,x[0], x[1]?x[1]+' clientes':'']))}</div>
    </div>
    <div class="card"><h3>Provincias · total y contactados</h3>${barras(Object.entries(provs).sort((a,b)=>b[1][0]-a[1][0]).slice(0,12).map(([k,x])=>[k,x[0], x[1]+' contactados'+(x[2]?' · '+x[2]+' clientes':'')]))}</div>
  </div>`;
}

/* ---------- modal mensajes ---------- */
const modal = document.getElementById('modal');
document.getElementById('btn-msg').onclick = ()=>{ cerrarMenu(); modal.classList.add('open'); pintaTpl(); };
function pintaTpl(){
  document.getElementById('tpl-tabs').innerHTML = Object.keys(TPL).map(k=>
    `<button class="chipb${k===tplActiva?' on':''}" data-tab="${k}">${esc(TPL[k].nombre)}</button>`).join('');
  document.getElementById('tpl-text').value = TPL[tplActiva].txt;
  previewTpl();
}
function previewTpl(){
  const l = LEADS.find(x=>x.n && x.c && !RG.esPrueba(x)) || LEADS[0];
  const t = rellenar(document.getElementById('tpl-text').value, l);
  document.getElementById('tpl-prev').textContent = 'Vista previa con ' + l.c + ':\n\n' + t;
}
document.getElementById('tpl-text').addEventListener('input', previewTpl);
document.getElementById('tpl-tabs').addEventListener('click', e=>{
  const b = e.target.closest('[data-tab]'); if(!b) return;
  TPL[tplActiva].txt = document.getElementById('tpl-text').value;
  tplActiva = b.dataset.tab; pintaTpl();
});
document.getElementById('tpl-save').onclick = ()=>{
  if(!window.sync.esAdmin) return toast('Solo un administrador puede cambiar los mensajes del equipo');
  TPL[tplActiva].txt = document.getElementById('tpl-text').value;
  window.sync.guardarTpl(TPL); modal.classList.remove('open'); render(); toast('Mensaje guardado para todo el equipo');
};
document.getElementById('tpl-reset').onclick = ()=>{
  TPL[tplActiva].txt = TPL_DEF[tplActiva].txt; pintaTpl(); toast('Mensaje restaurado');
};

/* ---------- exportar / importar ---------- */
document.getElementById('btn-exp').onclick = ()=>{
  if(!window.sync.esAdmin) return;
  const filas = [['ID','Comercio','Contacto','Ciudad','Provincia','Rubro','Telefonos','Emails','Lista','Etapa','Responsable','Primer contacto','Proximo contacto','Agenda','Motivo','Notas']];
  LEADS.forEach(l=>{
    const r = rec(l.i);
    filas.push([l.i,l.c,l.n,l.y,l.p,rubroDe(l),l.t.map(t=>t[1]).join(' / '),l.m.join(' / '),RG.nombreLista(l),(EST[r.e]||EST.nuevo).t,r.a||'',r.t||'',r.f||'',RG.agenda(r),r.mo||'',(r.n||'').replace(/\n/g,' ')]);
  });
  const csv = '﻿' + filas.map(f=>f.map(c=>'"'+String(c==null?'':c).replace(/"/g,'""')+'"').join(';')).join('\n');
  baja(new Blob([csv],{type:'text/csv;charset=utf-8'}), 'prospectos-nexus-'+hoy()+'.csv');
  baja(new Blob([JSON.stringify({db:DB,tpl:TPL},null,1)],{type:'application/json'}), 'respaldo-crm-nexus-'+hoy()+'.json');
  toast('Descargué el CSV y el respaldo');
};
function baja(blob, nombre){
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = nombre; a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href), 4000);
}
document.getElementById('btn-imp').onclick = ()=>document.getElementById('file').click();
document.getElementById('file').onchange = e=>{
  const f = e.target.files[0]; if(!f) return;
  const rd = new FileReader();
  rd.onload = async ()=>{
    let d;
    try{ d = JSON.parse(rd.result); }
    catch(err){ return toast('Ese archivo no es un respaldo válido'); }
    const cuantos = Object.keys(d.db||{}).length;
    // Importar pisa el trabajo de todo el equipo, no solo el propio.
    if(!confirm('Vas a importar '+cuantos+' prospectos sobre el estado compartido.\n\nEsto reemplaza lo que haya cargado el equipo en esos prospectos. ¿Seguir?')) return;
    try{
      DB = Object.assign(DB, d.db||{});
      if(d.tpl){ mezclarTpl(Object.assign({}, TPL, d.tpl)); await window.sync.guardarTpl(TPL); }
      const r = await window.sync.guardarBulk(d.db||{});
      render(); toast('Respaldo importado: '+r.escritos+' prospectos');
    }catch(err){ toast('No se pudo importar: '+err.message); }
  };
  rd.readAsText(f);
  e.target.value = '';
};

/* ---------- identidad y sesión ----------
   La identidad sale de la sesión del servidor: cada persona entra con su
   usuario y su nombre firma los cambios. No se puede "elegir" otro nombre. */
function pintarQuien(){
  const ses = window.sync.sesion || {};
  document.getElementById('quien').textContent = yo() || '…';
  document.getElementById('quien-rol').textContent = ses.rol==='admin' ? 'Administrador' : 'Vendedor';
  document.getElementById('quien-av').textContent = yo() ? iniciales(yo()) : '?';
  document.querySelectorAll('.solo-admin').forEach(el=>{ el.hidden = !window.sync.esAdmin; });
  const ts = document.getElementById('tpl-save');
  if(ts){ ts.disabled = !window.sync.esAdmin; ts.title = window.sync.esAdmin ? '' : 'Solo un administrador puede cambiar los mensajes del equipo'; }
}

function abrirCuenta(){
  const ses = window.sync.sesion || {};
  document.getElementById('cta-nombre').textContent = ses.nombre || 'Mi cuenta';
  document.getElementById('cta-info').textContent = 'Usuario: ' + (ses.usuario||'') + ' · ' + (ses.rol==='admin' ? 'Administrador' : 'Vendedor') + '. Tu nombre firma cada cambio y se usa en los mensajes ("Soy ' + (ses.nombre||'').split(' ')[0] + ', de ATOM"). Para cambiarlo, pedíselo a un administrador.';
  document.getElementById('cta-user').value = ses.usuario || '';
  ['cta-actual','cta-nueva','cta-nueva2'].forEach(id=>document.getElementById(id).value='');
  document.getElementById('cta-msg').textContent = '';
  document.getElementById('modal-cuenta').classList.add('open');
}
document.getElementById('quien-btn').onclick = ()=>{ cerrarMenu(); abrirCuenta(); };
document.getElementById('cta-form').addEventListener('submit', async e=>{
  e.preventDefault();
  const msg = document.getElementById('cta-msg');
  const a = document.getElementById('cta-actual').value, n = document.getElementById('cta-nueva').value, n2 = document.getElementById('cta-nueva2').value;
  if(!a || !n) return msg.textContent = 'Completá los tres campos.';
  if(n !== n2) return msg.textContent = 'Las dos contraseñas nuevas no coinciden.';
  try{
    await window.sync.cambiarClave(a, n);
    document.getElementById('modal-cuenta').classList.remove('open');
    toast('Contraseña cambiada. Se cerraron tus sesiones en otros dispositivos.');
  }catch(err){ msg.textContent = err.message; }
});
async function salir(){
  await window.sync.salir();
  location.replace(location.pathname);
}
document.getElementById('cta-salir').onclick = salir;
document.getElementById('gate-salir').onclick = salir;

/* ---------- usuarios (solo administradores) ---------- */
let USUARIOS = null;
async function cargarUsuarios(){
  try{ USUARIOS = (await window.sync.usuarios()).usuarios; }
  catch(e){ USUARIOS = []; toast(e.message); }
  if(vista==='equipo') pintarUsuarios();
}
function pintarUsuarios(){
  const box = document.getElementById('equipo-box');
  if(!USUARIOS){ box.innerHTML = '<div class="card">Cargando…</div>'; cargarUsuarios(); return; }
  const mio = (window.sync.sesion||{}).usuario;
  const lista = USUARIOS.slice().sort((a,b)=>(b.activo-a.activo) || a.nombre.localeCompare(b.nombre));
  box.innerHTML = `<div class="usr-top"><p class="help">Cada persona entra con su propio usuario. Desactivar o resetear la contraseña le cierra la sesión en todos sus dispositivos en menos de un minuto.</p><button class="btn primary" id="usr-nuevo">+ Nuevo usuario</button></div>
  <div class="card usr-list">${lista.map(u=>`
    <div class="usr${u.activo?'':' off'}">
      <span class="av">${esc(iniciales(u.nombre))}</span>
      <div class="usr-t"><b>${esc(u.nombre)}${u.usuario===mio?' <small>(vos)</small>':''}</b><small>${esc(u.usuario)} · ${u.rol==='admin'?'Administrador':'Vendedor'}${!u.activo?' · <span class="bad">Desactivado</span>':u.cambiar?' · <span class="warn">Falta que entre y cambie la contraseña</span>':''}</small></div>
      <div class="usr-acc">
        ${u.activo?`<button class="btn sm" data-usr-reset="${esc(u.usuario)}">Resetear contraseña</button>
        ${u.usuario!==mio?`<button class="btn sm" data-usr-rol="${esc(u.usuario)}" data-rol="${u.rol==='admin'?'vendedor':'admin'}">${u.rol==='admin'?'Pasar a vendedor':'Hacer admin'}</button>`:''}`:''}
        ${u.usuario!==mio?`<button class="btn sm${u.activo?' peligro':''}" data-usr-activo="${esc(u.usuario)}" data-v="${u.activo?'0':'1'}">${u.activo?'Desactivar':'Reactivar'}</button>`:''}
      </div>
    </div>`).join('')}</div>`;
}
function mostrarClave(titulo, texto, clave){
  document.getElementById('mc-h').textContent = titulo;
  document.getElementById('mc-p').textContent = texto;
  document.getElementById('mc-clave').textContent = clave;
  document.getElementById('modal-clave').classList.add('open');
}
document.getElementById('mc-copiar').onclick = async ()=>{
  try{ await navigator.clipboard.writeText(document.getElementById('mc-clave').textContent); toast('Copiada'); }catch(e){ toast('Seleccionala y copiala a mano'); }
};
document.getElementById('equipo-box').addEventListener('click', async e=>{
  const b = e.target.closest('button'); if(!b) return;
  if(b.id==='usr-nuevo'){
    ['nu-nombre','nu-user'].forEach(id=>document.getElementById(id).value='');
    document.getElementById('nu-rol').value = 'vendedor';
    document.getElementById('nu-msg').textContent = '';
    document.getElementById('modal-usuario').classList.add('open');
    setTimeout(()=>document.getElementById('nu-nombre').focus(), 30);
    return;
  }
  const u = (USUARIOS||[]).find(x=>x.usuario===(b.dataset.usrReset||b.dataset.usrRol||b.dataset.usrActivo));
  if(!u) return;
  try{
    if(b.dataset.usrReset){
      if(!confirm('¿Resetear la contraseña de '+u.nombre+'?\n\nSe le cierra la sesión y va a tener que entrar con una contraseña temporal nueva.')) return;
      const r = await window.sync.usuarios({op:'reset', usuario:u.usuario});
      mostrarClave('Nueva contraseña de '+u.nombre, 'Usuario: '+u.usuario, r.clave);
    } else if(b.dataset.usrRol){
      await window.sync.usuarios({op:'rol', usuario:u.usuario, rol:b.dataset.rol});
      toast(u.nombre+' ahora es '+(b.dataset.rol==='admin'?'administrador':'vendedor'));
    } else if(b.dataset.usrActivo){
      const activo = b.dataset.v==='1';
      if(!activo && !confirm('¿Desactivar a '+u.nombre+'?\n\nNo va a poder entrar más y se le cierra la sesión. Sus prospectos y notas quedan como están.')) return;
      await window.sync.usuarios({op:'activo', usuario:u.usuario, activo});
      toast(u.nombre+(activo?' puede volver a entrar':' ya no puede entrar'));
    }
  }catch(err){ return toast(err.message); }
  USUARIOS = null; pintarUsuarios();
});
document.getElementById('nu-form').addEventListener('submit', async e=>{
  e.preventDefault();
  const msg = document.getElementById('nu-msg');
  const nombre = document.getElementById('nu-nombre').value.trim();
  const usuario = document.getElementById('nu-user').value.trim().toLowerCase();
  const rol = document.getElementById('nu-rol').value;
  if(!nombre || !usuario) return msg.textContent = 'Completá nombre y usuario.';
  try{
    const r = await window.sync.usuarios({op:'crear', nombre, usuario, rol});
    document.getElementById('modal-usuario').classList.remove('open');
    mostrarClave('Usuario creado: '+nombre, 'Usuario: '+usuario+' · Entra en '+location.origin, r.clave);
    USUARIOS = null; pintarUsuarios();
  }catch(err){ msg.textContent = err.message; }
});
// Sugerimos un usuario a partir del nombre: "Ana Gómez" -> "ana.gomez".
document.getElementById('nu-nombre').addEventListener('input', e=>{
  const u = document.getElementById('nu-user');
  if(u.dataset.tocado) return;
  u.value = e.target.value.normalize('NFD').replace(/[̀-ͯ]/g,'').toLowerCase().trim().split(/\s+/).slice(0,2).join('.').replace(/[^a-z0-9.]/g,'');
});
document.getElementById('nu-user').addEventListener('input', e=>{ e.target.dataset.tocado = e.target.value ? '1' : ''; });

function pintarEstadoSync(e){
  const el = document.getElementById('sync');
  if(!el) return;
  const txt = {pendiente:'Sin guardar…', guardando:'Guardando…', guardado:'Guardado', error:'Error al guardar'};
  el.textContent = txt[e] || '';
  el.className = 'sync ' + e;
  if(e === 'guardado'){ clearTimeout(el._h); el._h = setTimeout(()=>{ el.textContent=''; el.className='sync'; }, 1800); }
}

function mostrarError(msg){
  const g = document.getElementById('gate');
  g.hidden = false;
  g.querySelector('.gate-box').innerHTML =
    '<h2>No se pudo cargar</h2>' +
    '<p>' + esc(msg || 'Error desconocido.') + '</p>' +
    '<button class="btn primary block" onclick="location.reload()">Reintentar</button>';
}

/* ---------- pantalla de ingreso ----------
   Tres modos: login (normal), setup (todavía no hay usuarios: el primero se
   crea como administrador probando que conoce la contraseña vieja del
   equipo) y cambiar (entró con una contraseña temporal). */
let modoGate = 'login';
const GATE = {
  login:   {h:'CRM Nexus', p:'Entrá con tu usuario y contraseña.', btn:'Entrar'},
  setup:   {h:'Crear el primer administrador', p:'El CRM pasa a tener un usuario por persona. Para empezar, creá el tuyo: probá que tenés acceso con la contraseña que usaba todo el equipo y elegí tu usuario y una contraseña nueva, solo tuya.', btn:'Crear y entrar'},
  cambiar: {h:'Elegí tu contraseña', p:'Entraste con una contraseña temporal. Elegí una nueva, solo tuya (mínimo 8 caracteres).', btn:'Guardar y entrar'},
};
function mostrarLogin(modo, mensaje){
  modoGate = modo || 'login';
  const g = document.getElementById('gate'), c = GATE[modoGate];
  g.hidden = false;
  document.getElementById('gate-h').textContent = c.h;
  document.getElementById('gate-p').textContent = c.p;
  document.getElementById('gate-btn').textContent = c.btn;
  document.getElementById('gate-msg').textContent = mensaje || '';
  document.getElementById('gate-salir').hidden = modoGate !== 'cambiar';
  const pass = document.getElementById('gate-pass');
  pass.placeholder = modoGate==='login' ? 'Contraseña' : 'Contraseña nueva';
  pass.autocomplete = modoGate==='login' ? 'current-password' : 'new-password';
  let primero = null;
  document.querySelectorAll('#gate-form [data-modo]').forEach(i=>{
    const ver = i.dataset.modo.split(' ').includes(modoGate);
    i.hidden = !ver; if(i.type==='password') i.value = '';
    if(ver && !primero && !i.value) primero = i;
  });
  (primero || pass).focus();
}
document.getElementById('gate-form').addEventListener('submit', async e=>{
  e.preventDefault();
  const v = id => document.getElementById(id).value;
  const msg = document.getElementById('gate-msg');
  const btn = document.getElementById('gate-btn');
  msg.textContent = '';
  if(modoGate!=='login' && v('gate-pass') !== v('gate-pass2')) return msg.textContent = 'Las dos contraseñas no coinciden.';
  btn.disabled = true; btn.textContent = 'Verificando…';
  try{
    let r;
    if(modoGate==='login'){
      if(!v('gate-user') || !v('gate-pass')) throw new Error('Completá usuario y contraseña.');
      r = await window.sync.entrar(v('gate-user'), v('gate-pass'));
    } else if(modoGate==='setup'){
      r = await window.sync.configurar({claveEquipo:v('gate-claveq'), nombre:v('gate-nombre'), usuario:v('gate-user'), clave:v('gate-pass')});
    } else {
      r = await window.sync.cambiarClave(v('gate-actual'), v('gate-pass'));
    }
    if(r.sesion && r.sesion.cambiar) return mostrarLogin('cambiar');
    document.querySelectorAll('#gate-form input').forEach(i=>{ if(i.type==='password') i.value=''; });
    document.getElementById('gate').hidden = true;
    arrancar();
  }catch(err){
    msg.textContent = err.message;
  }finally{
    btn.disabled = false; btn.textContent = GATE[modoGate].btn;
  }
});

/* ---------- arranque ---------- */
let arrancado = false;
let refresco = null;
async function arrancar(){
  if(arrancado) return;
  arrancado = true;
  window.sync.onEstado = pintarEstadoSync;
  window.sync.onError = m => toast(m);
  // Sesión vencida, contraseña reseteada o usuario desactivado: volvemos al
  // ingreso y descartamos los datos de la pantalla.
  window.sync.onSesionVencida = err => {
    if(!arrancado) return;
    arrancado = false; clearInterval(refresco);
    LEADS = []; PORID = {}; DB = {};
    document.getElementById('drawer').innerHTML = '';
    mostrarLogin(err.codigo==='cambiar' ? 'cambiar' : 'login', err.codigo==='cambiar' ? '' : 'Tu sesión terminó. Entrá de nuevo.');
  };
  try{
    await loadLeads();
    await load();
  }catch(e){
    arrancado = false;
    if(e && e.auth) return;
    // Un fallo acá deja la app sin datos: conviene mostrarlo en grande. El
    // caso típico es que la service account siga como Lector.
    return mostrarError(e.message);
  }
  pintarQuien();
  // Se puede entrar directo a una vista con el link (#embudo, #nucleo...).
  const h = (location.hash||'').slice(1);
  vista = VISTAS[h] && !(VISTAS[h].admin && !window.sync.esAdmin) ? h : 'hoy';
  selects(); render(true);
  refresco = setInterval(refrescar, 25000);
}
document.addEventListener('visibilitychange', ()=>{ if(!document.hidden && arrancado) refrescar(); });

(async ()=>{
  const r = await window.sync.verSesion().catch(e=>({error:e.message}));
  if(r.sesion) return r.sesion.cambiar ? mostrarLogin('cambiar') : arrancar();
  if(r.error) return mostrarError(r.error);
  mostrarLogin(r.setup ? 'setup' : 'login');
})();
