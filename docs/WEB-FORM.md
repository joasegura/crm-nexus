# Formulario de la web → CRM (leads calientes)

Cuando alguien deja sus datos en la web de Nexus, entra solo al CRM como
**lead caliente**:

- aparece **arriba de todo en "Mi día"** (grupo "Leads calientes"), antes que
  los seguimientos atrasados, con la etiqueta 🔥 *Caliente · entró hace X*;
- al equipo que tiene el CRM abierto le aparece un aviso en menos de 30
  segundos, sin recargar, y la pestaña del navegador muestra `(1)`;
- el mensaje sugerido es **"Respuesta web"** ("vi que nos dejaste tu consulta…");
- deja de ser caliente en cuanto alguien lo marca **Contactado**.

Además:

- Si la misma persona vuelve a mandar el formulario dentro de las 24 h, no se
  duplica: queda "Volvió a escribir" en el historial.
- Si su teléfono o email ya es de un prospecto que lleva un vendedor, se le
  asigna directo a ese vendedor.
- Los datos quedan en la pestaña **Web** de la planilla (se crea sola), con
  la fecha y hora de entrada en la columna Grupo y el mensaje en Info.

## 1. Configurar en Vercel (proyecto del CRM)

| Variable | Para qué |
|---|---|
| `CRM_WEB_ORIGENES` | Dominios de la web, separados por coma. Ej: `https://nexus.com.ar,https://www.nexus.com.ar`. Permite que el formulario llame directo desde el navegador. |
| `CRM_WEB_KEY` | (Opcional) Clave para mandar los leads desde un servidor (otro backend, Zapier, Make, n8n). Va en la cabecera `X-Web-Key`. **Nunca** en el código del navegador. |

Sin ninguna de las dos, la entrada web queda apagada (responde 503).

## 2. Opción A: formulario en la web (HTML + JS)

Reemplazá `https://TU-CRM.vercel.app` por la dirección del CRM.

```html
<form id="nexus-form">
  <input name="nombre" placeholder="Tu nombre" required>
  <input name="comercio" placeholder="Nombre de tu comercio" required>
  <input name="telefono" placeholder="WhatsApp" required>
  <input name="email" type="email" placeholder="Email (opcional)">
  <input name="ciudad" placeholder="Ciudad">
  <textarea name="mensaje" placeholder="¿Qué te gustaría resolver?"></textarea>
  <!-- Campo trampa contra robots: no lo borres ni lo muestres -->
  <input name="sitio_web" tabindex="-1" autocomplete="off" style="position:absolute;left:-9999px" aria-hidden="true">
  <button>Quiero que me contacten</button>
  <p id="nexus-ok" hidden>¡Listo! Te escribimos por WhatsApp en un rato.</p>
</form>

<script>
document.getElementById('nexus-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const datos = Object.fromEntries(new FormData(f));
  const q = new URLSearchParams(location.search);
  datos.pagina = location.href.split('?')[0];
  datos.utm_source = q.get('utm_source') || '';
  datos.utm_medium = q.get('utm_medium') || '';
  datos.utm_campaign = q.get('utm_campaign') || '';
  const btn = f.querySelector('button');
  btn.disabled = true;
  try {
    const r = await fetch('https://TU-CRM.vercel.app/api/web-lead', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos),
    });
    const d = await r.json();
    if (!r.ok) throw new Error(d.mensaje);
    f.reset();
    document.getElementById('nexus-ok').hidden = false;
  } catch (err) {
    alert(err.message || 'No pudimos enviar tu consulta. Escribinos por WhatsApp.');
  } finally {
    btn.disabled = false;
  }
});
</script>
```

## 3. Opción B: desde un servidor o una automatización

```bash
curl -X POST https://TU-CRM.vercel.app/api/web-lead \
  -H "Content-Type: application/json" \
  -H "X-Web-Key: $CRM_WEB_KEY" \
  -d '{"nombre":"Lucía","comercio":"Café Norte","telefono":"0379 15 422-2222","mensaje":"Quiero info"}'
```

## Campos

| Campo | Obligatorio | Nota |
|---|---|---|
| `comercio` o `nombre` | uno de los dos | |
| `telefono` (o `whatsapp`) o `email` | uno de los dos | El teléfono se normaliza a WhatsApp (`0379 15 422-2222` → `+5493794222222`). |
| `ciudad`, `provincia`, `rubro`, `mensaje` | no | |
| `pagina`, `utm_source`, `utm_medium`, `utm_campaign` | no | Para saber de qué página o campaña vino. |

Respuestas: `201 {ok, id}` (nuevo), `200 {ok, id, repetido:true}` (ya había
escrito en las últimas 24 h), `400` (faltan datos), `403` (dominio no
autorizado), `429` (demasiados envíos), `503` (entrada web apagada).

Para la ai-office: `GET /api/agent?accion=lista&caliente=1` trae los calientes
y `resumen` incluye `calientes`.
