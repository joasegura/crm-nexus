/* Reglas comerciales de Nexus, compartidas entre el sitio (navegador) y la
   API para agentes (Node). Todo lo que define "cómo vende el equipo" vive
   acá, alineado con el manual "Proceso de Venta Nexus":

   - Nunca dejar un prospecto activo sin fecha de próximo contacto.
   - Interés tibio -> segundo contacto en 48-72 h.
   - Cliente nuevo -> onboarding en el acto y volver en 3-5 días.

   Funciona en los dos lados: en el navegador queda como window.REGLAS y en
   Node se usa con require('../js/reglas.js'). */
(function (root) {
  const ESTADOS = [
    { k: 'nuevo',   t: 'Sin contactar',     c: '#8B9AAC' },
    { k: 'cont',    t: 'Contactado',        c: '#0B5C9D' },
    { k: 'resp',    t: 'Respondió',         c: '#6D4AD6' },
    { k: 'reunion', t: 'Demo agendada',     c: '#C2740A' },
    { k: 'prop',    t: 'Lo está pensando',  c: '#C0316F' },
    { k: 'cliente', t: 'Cliente',           c: '#128B4F' },
    { k: 'desc',    t: 'No interesa',       c: '#C8323C' },
  ];
  const EST = Object.fromEntries(ESTADOS.map(e => [e.k, e]));

  // Estados en los que el prospecto está "vivo": tienen que tener fecha.
  const ACTIVOS = ['cont', 'resp', 'reunion', 'prop'];

  // Días hasta el próximo contacto que se agenda solo al pasar a cada estado.
  const DIAS_SEGUIMIENTO = { cont: 3, resp: 2, reunion: 1, prop: 3, cliente: 4 };

  // Plantilla que conviene mandar en cada etapa, si el vendedor no eligió otra.
  const TPL_POR_ESTADO = {
    nuevo: 'presenta', cont: 'segui', resp: 'demo', reunion: 'demo',
    prop: 'cierre', cliente: 'postventa', desc: 'segui',
  };

  const MOTIVOS = [
    'No responde',
    'Ya usa otro sistema',
    'Precio',
    'No lo necesita / no le interesa',
    'Cerró el local',
    'Dato erróneo o duplicado',
    'Otro',
  ];

  // Checklist de onboarding del manual (sección 5). Se guarda como "10110".
  const ONBOARDING = [
    'Catálogo mínimo (10-15 productos) publicado',
    'Fotos simples cargadas',
    'El dueño vio su catálogo del lado del cliente',
    'Venta de prueba en el POS',
    'Seguimiento agendado (3-5 días)',
  ];

  // Qué hacer en cada etapa. Resumen del manual para tenerlo a mano.
  const GUION = {
    nuevo: 'Abrí con el beneficio: organizar ventas y stock, y que lo encuentren clientes nuevos de la zona. Pedí 3 minutos, no una reunión. No abras con precio ni con las palabras "sistema" o "software".',
    cont: 'Si no contesta en 48-72 h, mandá el Seguimiento. Nunca lo dejes sin fecha.',
    resp: 'Proponé día y horario concretos para mostrarlo funcionando. Si hay clientes reales en su zona o rubro, nombrá 1 o 2 (nunca inventes).',
    reunion: 'Llevá la demo cargada en el celular y ajustá el ejemplo a su rubro. Objetivo: alta en el momento, no "después lo cargamos".',
    prop: 'Interés tibio: segundo contacto en 48-72 h con día y horario. "Cualquier cosa te llamo" mata la venta.',
    cliente: 'Onboarding en el acto: 10-15 productos, fotos simples, que vea su catálogo publicado y una venta de prueba. Volvé en 3-5 días.',
    desc: 'Dejá la puerta abierta y registrá el motivo: sirve para mejorar el pitch del equipo.',
  };

  /* ---------- rubro ----------
     Sugerencia a partir del nombre del comercio. Es una ayuda, no un dato:
     el vendedor lo corrige en la ficha y desde ahí manda lo que cargó. */
  const RUBROS = [
    ['Heladería', /helad|gelat|cremas|freddo|persicco|libereco|grido|guapaleta|icecream|icerol/],
    ['Cafetería / Panadería', /caf[eé]|kafe|coffee|caffe|panader|pasteler|patisser|passtiser|confiter|medialun|alfajor|chipa|bakery|del pan|de pan|migas|torta|dulce|chocolat|chocor|budin|baguet|croquant|macake/],
    ['Pizzería', /pizz/],
    ['Comida rápida', /burg|hambur|lomo|pancho|sangu|sandwich|sangui|empanad|milanes|fast|rotis|rostis|delivery|pollo|poller|food|comidas|teque|bajon/],
    ['Sushi / Oriental', /sushi|wok|ramen|nikkei|japon|china|oriental|okami|ikkenai|katsu/],
    ['Bar / Cervecería', /\bbar\b|cervec|beer|\bpub\b|tragos|drinks|club|birra|vinoteca|bebidas|pisco|botiller|brew/],
    ['Restaurante', /resto|restaurant|bodeg|parrill|grill|bistr|cantina|quincho|cocina|asador|trattor|gourmet|catering|chef|buffet|fuego|hoster|cazuela|mex/],
    ['Almacén / Dietética', /diet[eé]t|almac|natural|organ|sin tacc|granja|mercado|kiosco|kiosko|super|minimarket|despensa|autoservicio|carnic|verduler|fiambr|distrib|frigor|drugstore/],
    ['Ferretería', /ferret|ferre/],
    ['Tecnología / Celulares', /tecno|tech|celular|\bcell|smart|store|inform|compu|electr/],
    ['Indumentaria', /indument|ropa|moda|boutique|calzad|zapat|deport|pilcha/],
    ['Mascotas', /\bpet|mascot|veterin|acuario/],
    ['Belleza / Salud', /nails|est[eé]tic|peluq|barber|\bspa\b|farmac|optic|beauty/],
    ['Regalería / Librería', /cotill|regal|librer|jugueter|bazar|polietil|descartab|grafic|imprent/],
  ];
  const RUBROS_LISTA = RUBROS.map(r => r[0]).concat(['Otro']);

  function sinAcentos(s) {
    return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  }
  function rubroSugerido(nombre) {
    const s = ' ' + sinAcentos(nombre) + ' ';
    for (const [k, re] of RUBROS) if (re.test(s)) return k;
    return '';
  }

  /* ---------- calidad de datos ---------- */
  const PRUEBA = /\b(test|testing|prueba|ni idea)\b|^ff$|soy test/i;
  const EXTERIOR = ['Uruguay', 'Chile', 'Paraguay', 'Brasil', 'Bolivia', 'Perú', 'Colombia', 'Venezuela', 'Costa Rica', 'México', 'España', 'Estados Unidos'];

  /* Clientes Núcleo: la base de clientes de Núcleo, que en la planilla viene
     con Lista = "Clientes". Se muestra siempre como "Clientes Núcleo" para
     diferenciarla de las listas de prospectos nuevos. Si en la planilla se
     renombra la lista a "Clientes Núcleo", sigue funcionando igual. */
  const LISTAS_NUCLEO = ['clientes', 'clientes nucleo', 'nucleo'];
  const NUCLEO = 'Clientes Núcleo';
  function esNucleo(l) { return LISTAS_NUCLEO.includes(sinAcentos(l.l).trim()); }
  function nombreLista(l) { return esNucleo(l) ? NUCLEO : (l.l || ''); }

  /* Libres Friday: comercios de Paso de los Libres que se anotaron en la
     campaña (ya conocen a ATOM). Lista = "Libres Friday"; Grupo = estado en
     la campaña (Aprobado / Pendiente / Rechazado). */
  const LIBRES = 'Libres Friday';
  function esLibres(l) { return sinAcentos(l.l).trim() === 'libres friday'; }

  // Rubro: el que cargó el vendedor, si no el que vino en la lista, si no el
  // que sugiere el nombre.
  function rubroDe(l, r) { return (r && r.r) || l.r || rubroSugerido(l.c); }

  /* Teléfono argentino a formato WhatsApp: 549 + característica + número
     (10 dígitos, sin 0 ni 15). Devuelve [raw, formateado, ok] o null. */
  function normalizarTelefono(s) {
    let d = String(s || '').replace(/\D/g, '');
    if (d.replace(/^0+/, '').length < 8) return null;
    d = d.replace(/^54/, '').replace(/^0/, '');
    if (d.length === 11 && d[0] === '9') d = d.slice(1);
    // Con el 15 son 12 dígitos; la característica puede tener 4, 3 o 2.
    for (const k of [4, 3, 2]) {
      if (d.length === 12 && d.slice(k, k + 2) === '15') { d = d.slice(0, k) + d.slice(k + 2); break; }
    }
    return ['549' + d, '+549' + d, d.length === 10 ? 1 : 0];
  }

  /* Lead caliente: pidió información por la web y nadie le escribió todavía.
     Va primero que todo, incluso antes que los seguimientos atrasados: un
     inbound se enfría en horas. */
  const LISTA_WEB = 'Web Nexus';
  function esCaliente(l, rec) {
    return l.l === LISTA_WEB && ((rec && rec.e) || 'nuevo') === 'nuevo';
  }
  // Cuándo entró por la web (la columna Grupo guarda la fecha y hora).
  function ingresoWeb(l) {
    const t = l.l === LISTA_WEB && l.g ? new Date(l.g).getTime() : NaN;
    return isNaN(t) ? null : t;
  }

  function esPrueba(l) { return PRUEBA.test(l.c || ''); }
  function esExterior(l) { return EXTERIOR.includes(l.p); }
  function tieneWhatsapp(l) { return (l.t || []).some(t => t[2]); }
  function cuitValido(q) { return String(q || '').replace(/\D/g, '').length === 11; }
  function normNombre(s) { return sinAcentos(s).replace(/[^a-z0-9]/g, ''); }

  /* Agrupa registros que son la misma cuenta (mismo dueño o decisor): mismo
     nombre, CUIT real, teléfono o email. El CUIT "99999999" es un relleno que
     comparten 160 registros, por eso solo cuenta un CUIT de 11 dígitos.
     Devuelve { id -> [ids de la misma cuenta, incluido él] }. */
  function cuentas(leads) {
    const padre = {};
    leads.forEach(l => { padre[l.i] = l.i; });
    const raiz = x => (padre[x] === x ? x : (padre[x] = raiz(padre[x])));
    const visto = {};
    const unir = (k, id) => {
      if (!k) return;
      if (visto[k]) padre[raiz(id)] = raiz(visto[k]);
      else visto[k] = id;
    };
    for (const l of leads) {
      // El nombre solo une dentro de la misma provincia: "Entre Amigos" de
      // Berisso y el de Paso de los Libres son dos comercios distintos.
      const n = normNombre(l.c);
      if (n.length > 3) unir('n:' + n + '|' + normNombre(l.p), l.i);
      if (cuitValido(l.q)) unir('q:' + String(l.q).replace(/\D/g, ''), l.i);
      (l.t || []).forEach(t => unir('t:' + t[0], l.i));
      (l.m || []).forEach(m => unir('m:' + String(m).toLowerCase(), l.i));
    }
    const grupos = {};
    leads.forEach(l => { (grupos[raiz(l.i)] = grupos[raiz(l.i)] || []).push(l.i); });
    const out = {};
    Object.values(grupos).forEach(g => g.forEach(id => { out[id] = g; }));
    return out;
  }

  /* ---------- fechas ---------- */
  // Fecha local (no UTC): en Argentina, después de las 21 h toISOString ya
  // devuelve el día siguiente.
  function hoy(d) {
    const x = d || new Date();
    return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0');
  }
  function sumarDias(n, desde) {
    const d = desde ? new Date(desde + 'T12:00:00') : new Date();
    d.setDate(d.getDate() + n);
    return hoy(d);
  }
  function diasEntre(a, b) {
    return Math.round((new Date(b + 'T12:00:00') - new Date(a + 'T12:00:00')) / 86400000);
  }

  /* ---------- agenda y prioridad ---------- */
  // 'atrasado' | 'hoy' | 'sin-fecha' | 'futuro' | ''
  function agenda(rec, ref) {
    const h = ref || hoy();
    const e = (rec && rec.e) || 'nuevo';
    const f = rec && rec.f;
    if (e === 'desc') return '';
    if (f) {
      if (f < h) return 'atrasado';
      if (f === h) return 'hoy';
      return 'futuro';
    }
    // Activo sin fecha, o cliente con el onboarding a medias: falta el
    // próximo paso.
    const vivo = ACTIVOS.includes(e) || (e === 'cliente' && !onboardingCompleto(rec));
    return vivo ? 'sin-fecha' : '';
  }

  function onboardingCompleto(rec) {
    const ck = String((rec && rec.ck) || '');
    return ck.length >= ONBOARDING.length && !ck.includes('0');
  }

  /* Puntaje para ordenar "qué hago primero". Más alto = antes. */
  function prioridad(l, rec, ref) {
    const e = (rec && rec.e) || 'nuevo';
    const ag = agenda(rec, ref);
    let p = { prop: 500, reunion: 450, resp: 400, cont: 200, nuevo: 100, cliente: 60, desc: 0 }[e] || 0;
    if (ag === 'atrasado') p += 1000 + Math.min(diasEntre(rec.f, ref || hoy()), 60);
    else if (ag === 'hoy') p += 900;
    else if (ag === 'sin-fecha') p += 300;
    else if (ag === 'futuro') p -= 150;
    if (esCaliente(l, rec)) {
      // Por encima de cualquier atrasado (máx. ~1560); el más nuevo primero.
      p += 2000;
      const t = ingresoWeb(l);
      if (t) p += Math.max(0, 72 - Math.floor((Date.now() - t) / 3600000));
    }
    if (e === 'nuevo') {
      if (tieneWhatsapp(l)) p += 20;
      if (esPrueba(l) || esExterior(l)) p -= 200;
    }
    if (e === 'cliente' && !onboardingCompleto(rec)) p += 250;
    return p;
  }

  const R = {
    ESTADOS, EST, ACTIVOS, DIAS_SEGUIMIENTO, TPL_POR_ESTADO, MOTIVOS, ONBOARDING, GUION,
    RUBROS_LISTA, rubroSugerido, NUCLEO, esNucleo, LIBRES, esLibres, rubroDe, LISTA_WEB, esCaliente, ingresoWeb, normalizarTelefono, nombreLista, esPrueba, esExterior, tieneWhatsapp, cuitValido, cuentas,
    hoy, sumarDias, diasEntre, agenda, onboardingCompleto, prioridad,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = R;
  else root.REGLAS = R;
})(typeof window !== 'undefined' ? window : this);
