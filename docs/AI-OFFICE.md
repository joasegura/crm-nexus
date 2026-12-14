# Conectar la ai-office al CRM Nexus

Los agentes de IA trabajan sobre el mismo pipeline que el equipo, por
`/api/agent`. Leen los prospectos ya cruzados con su estado y con las reglas
comerciales (`js/reglas.js`), y todo lo que escriben queda firmado
`IA · <agente>` en la planilla y en la pestaña `Actividad`, igual que un
vendedor.

## Activarla

En Vercel, `Project Settings → Environment Variables`:

| Variable | Valor |
|---|---|
| `CRM_AGENT_KEY` | Una clave larga y aleatoria, solo para los agentes |

Sin `CRM_AGENT_KEY` la API responde 503 (apagada). Es una clave distinta de
`CRM_PASSWORD`: si un agente se filtra, se cambia esa sola sin tocar la del
equipo. Cada pedido lleva la cabecera:

```
X-Agent-Key: <CRM_AGENT_KEY>
```

## Leer

### `GET /api/agent?accion=resumen`

Foto del pipeline: total, contactables, cantidad por etapa, agenda
(atrasados, para hoy, sin próximo paso), cartera por vendedor y actividad de
los últimos 7 días. Ideal para un agente "jefe de ventas" que arma el parte
diario.

### `GET /api/agent?accion=lista`

Prospectos ordenados por prioridad (qué conviene hacer primero). Filtros, todos
opcionales y combinables:

| Parámetro | Ejemplo | Qué filtra |
|---|---|---|
| `estado` | `cont` | Etapa: `nuevo`, `cont`, `resp`, `reunion`, `prop`, `cliente`, `desc` |
| `agenda` | `atrasado` | `atrasado`, `hoy`, `sin-fecha`, `futuro` |
| `asignado` | `Ana` / `-` | Responsable (`-` = sin responsable) |
| `rubro` | `Heladería` | Rubro (cargado o sugerido) |
| `nucleo` | `1` / `0` | Solo Clientes Núcleo / solo los que no lo son |
| `lista` | `Clientes Núcleo` | Lista de origen |
| `provincia` | `Corrientes` | Provincia |
| `q` | `pizza` | Texto en comercio, contacto, ciudad o notas |
| `limite` | `50` | Máximo 600 |
| `incluirPruebas` | `1` | Por defecto se excluyen las cuentas de prueba |

Cada prospecto trae: `id, comercio, contacto, ciudad, provincia, rubro,
nucleo, lista, telefonos[{numero, whatsapp, dudoso}], emails, estado, estadoTexto, notas,
escrito, volver, asignado, motivo, onboarding[], ultimaEdicion, agenda,
prioridad, proximoPaso, plantillaSugerida, mismaCuenta[], prueba, exterior`.

`mismaCuenta` lista otros registros del mismo dueño (mismo CUIT real,
teléfono, email o nombre): un agente **no debe** escribirle a una cuenta que
ya trabaja otra persona.

### `GET /api/agent?accion=lead&id=C012`

Un prospecto más sus últimos 30 eventos de historial.

## Escribir

### `POST /api/agent`

```json
{
  "op": "actualizar",
  "id": "C012",
  "agente": "Prospector",
  "cambios": { "estado": "cont", "volver": "2026-12-16", "asignado": "Ana", "rubro": "Heladería", "motivo": "" },
  "nota": "Le mandé la presentación por WhatsApp. Pidió que le escriban el lunes."
}
```

Todo es opcional salvo `op` e `id`. Reglas que aplica el servidor (las mismas
que el sitio):

- Al cambiar de etapa sin `volver`, se agenda el próximo contacto solo
  (48-72 h; cliente: 4 días para el seguimiento de onboarding).
- `desc` (no interesa) borra la fecha; mandá `motivo` para que el tablero mida
  por qué se pierde.
- La `nota` se **agrega** a las notas existentes con fecha y firma; nunca las
  pisa.
- Cada cambio de etapa, asignación y nota queda en `Actividad`.

Responde `{ ok, lead }` con el prospecto ya actualizado.

## Ideas de agentes

- **Jefe de ventas**: cada mañana lee `resumen` y `lista?agenda=atrasado`, y
  manda a cada vendedor su lista del día.
- **Prospector**: toma `lista?estado=nuevo&asignado=-`, prepara el primer
  mensaje con la plantilla sugerida y lo deja en `nota` para que un humano lo
  revise antes de enviar.
- **Calidad de datos**: recorre `mismaCuenta`, `prueba` y teléfonos
  `dudoso` y propone limpiezas en la planilla.
- **Coach**: lee notas y motivos de pérdida y sugiere mejoras al guion.

Importante: los agentes **no envían mensajes por su cuenta** con esta API;
registran y proponen. El envío por WhatsApp sigue siendo de un vendedor.

## Probar sin tocar la planilla real

```powershell
$env:CRM_AGENT_KEY="prueba"; npm run local
```

```powershell
curl.exe -s -H "X-Agent-Key: prueba" "http://localhost:3000/api/agent?accion=resumen"
```

## Libres Friday

- `GET /api/agent?accion=lista&libres=1` devuelve solo los comercios de la campaña Libres Friday.
- Cada prospecto trae `libresFriday` (bool), `estadoEnLista` (Aprobado / Pendiente / Rechazado en la campaña) e `infoOrigen` (rubro, horario, redes y promo que cargó el comercio). Sirve para personalizar el primer mensaje: ya conocen a ATOM por la campaña.
- `resumen` incluye `libresFriday` (cantidad).
