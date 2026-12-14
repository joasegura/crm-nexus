/* Lista de prospectos. Solo lectura: la base de clientes se edita en la
   planilla, nunca desde el sitio. El estado de gestión (contactado, notas,
   fechas) va por /api/state, que es lo único que el equipo escribe. */
const A = require('./_auth.js');
const { obtenerLeads } = require('./_leads.js');

/* La cabecera X-Leads-Source dice de dónde salieron los datos:
     sheet         -> se leyó la Google Sheet
     local         -> no hay GOOGLE_SHEET_ID configurado
     local-error   -> se intentó leer la Sheet y falló (ver X-Leads-Error)
   Así un fallback silencioso se nota, en vez de parecer que la sync anda. */
module.exports = async (req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  res.setHeader('Cache-Control', 'no-store');
  if (!(await A.requerirSesion(req, res))) return;

  const r = await obtenerLeads();
  res.setHeader('X-Leads-Source', r.fuente);
  if (r.error) {
    res.setHeader('X-Leads-Error', String(r.error).replace(/[^\x20-\x7E]/g, ' ').slice(0, 200));
    res.setHeader('X-Leads-Vars', r.vars);
  }
  res.status(200).json(r.leads);
};
