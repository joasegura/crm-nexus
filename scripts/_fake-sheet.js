/* Planilla de Google falsa, en memoria, para los tests y el servidor local.
   Implementa solo lo que usan los endpoints (get, batchGet, update,
   batchUpdate, append, addSheet). */
const path = require('path');
const Module = require('module');

function crearPlanilla(tabs) {
  const hojas = JSON.parse(JSON.stringify(tabs));
  const col = c => c.charCodeAt(0) - 65;

  function parseRange(range) {
    const m = range.match(/^'?([^'!]+)'?!([A-Z])(\d+)?(?::([A-Z])(\d*))?$/);
    if (!m) throw new Error('rango no soportado en el fake: ' + range);
    return { tab: m[1], c1: col(m[2]), f1: m[3] ? +m[3] : 1, c2: m[4] ? col(m[4]) : null };
  }
  function leer(range) {
    const r = parseRange(range);
    const filas = hojas[r.tab] || [];
    const out = [];
    for (let i = r.f1 - 1; i < filas.length; i++) {
      const fila = filas[i] || [];
      out.push(r.c2 === null ? fila.slice(r.c1, r.c1 + 1) : fila.slice(r.c1, r.c2 + 1));
    }
    while (out.length && out[out.length - 1].every(v => v === '' || v == null)) out.pop();
    return out;
  }
  function escribir(range, values) {
    const r = parseRange(range);
    if (!hojas[r.tab]) hojas[r.tab] = [];
    values.forEach((fila, k) => {
      const idx = r.f1 - 1 + k;
      while (hojas[r.tab].length <= idx) hojas[r.tab].push([]);
      hojas[r.tab][idx] = fila.slice();
    });
  }

  const api = {
    spreadsheets: {
      get: async ({ fields }) => ({
        data: {
          properties: { title: 'Planilla de prueba' },
          sheets: Object.keys(hojas).map(t => ({ properties: { title: t } })),
        },
      }),
      batchUpdate: async ({ requestBody }) => {
        for (const req of requestBody.requests || []) {
          if (req.addSheet) hojas[req.addSheet.properties.title] = [];
        }
        return { data: {} };
      },
      values: {
        get: async ({ range }) => ({ data: { values: leer(range) } }),
        batchGet: async ({ ranges }) => ({ data: { valueRanges: ranges.map(r => ({ values: leer(r) })) } }),
        update: async ({ range, requestBody }) => { escribir(range, requestBody.values); return { data: {} }; },
        batchUpdate: async ({ requestBody }) => {
          for (const d of requestBody.data) escribir(d.range, d.values);
          return { data: {} };
        },
        append: async ({ range, requestBody }) => {
          const r = parseRange(range);
          if (!hojas[r.tab]) hojas[r.tab] = [];
          for (const fila of requestBody.values) hojas[r.tab].push(fila.slice());
          return { data: {} };
        },
      },
    },
  };
  return { api, hojas };
}


/* Carga un handler de api/ con googleapis reemplazado por la planilla falsa. */
function cargarConPlanilla(planilla, archivo) {
  const real = Module._load;
  Module._load = function (pedido, padre, esMain) {
    if (pedido === 'googleapis') {
      return { google: { sheets: () => planilla.api, auth: { JWT: function () {} } } };
    }
    return real.apply(this, arguments);
  };
  for (const k of Object.keys(require.cache)) {
    if (k.includes(path.sep + 'api' + path.sep)) delete require.cache[k];
  }
  try {
    return require(path.join(__dirname, '..', 'api', archivo));
  } finally {
    Module._load = real;
  }
}

module.exports = { crearPlanilla, cargarConPlanilla };
