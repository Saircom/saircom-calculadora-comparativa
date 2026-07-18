import "./style.css";
import Chart from "chart.js/auto";
import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";

import catalogoEquipos from "./data/catalogo_equipos.json";
import curvasVsd from "./data/curvas_vsd.json";
import factoresEmision from "./data/factores_emision.json";
import factoresAltura from "./data/factores_altura.json";

const app = document.querySelector("#app");

let estado = {
  proyecto: {
    cliente: "",
    planta: "",
    sala: "",
    responsable: "",
    fecha: new Date().toISOString().slice(0, 10),
    moneda: "USD",
    tipoCambio: 3.75,
    tarifaElectrica: 0.08,
    altitudMsnm: 0,
    presionReferencia: 115,
    unidadPresion: "psi",
  },
  horario: [
    {
      id: crypto.randomUUID(),
      descripcion: "Lunes a domingo",
      diasPorSemana: 7,
      horaInicio: "08:00",
      horaFin: "07:59",
      demandaPct: 100,
    },
  ],
  compresoresCliente: [],
  compresoresPropuestos: [],
};

let graficoConsumo = null;
let graficoCosto = null;
let graficoPotenciaEspecifica = null;

const catalogoOrdenado = [...catalogoEquipos].sort((a, b) => {
  const hpA = Number(a.hp ?? 0);
  const hpB = Number(b.hp ?? 0);
  if (hpA !== hpB) return hpA - hpB;
  return String(a.modelo).localeCompare(String(b.modelo));
});

function numero(valor, decimales = 2) {
  const n = Number(valor);
  if (!Number.isFinite(n)) return "-";
  return n.toLocaleString("es-PE", {
    minimumFractionDigits: decimales,
    maximumFractionDigits: decimales,
  });
}

function capacidadTotalClienteActiva() {
  return estado.compresoresCliente
    .filter((compresor) => !compresor.reserva)
    .reduce((total, compresor) => {
      return total + Math.max(Number(compresor.caudalCfm || 0), 0);
    }, 0);
}

function capacidadTotalPropuestaActiva() {
  return estado.compresoresPropuestos
    .filter((propuesto) => !propuesto.reserva)
    .reduce((total, propuesto) => {
      const equipo = getEquipoCatalogo(propuesto.idCatalogo);
      return total + Math.max(Number(equipo?.capacidad_cfm || 0), 0);
    }, 0);
}

function participacionClienteCalculada(compresor) {
  if (!compresor || compresor.reserva) return 0;

  const capacidadEquipo = Math.max(Number(compresor.caudalCfm || 0), 0);
  const capacidadTotal = capacidadTotalClienteActiva();

  if (capacidadEquipo <= 0 || capacidadTotal <= 0) return 0;

  return (capacidadEquipo / capacidadTotal) * 100;
}

function participacionPropuestaCalculada(propuesto) {
  if (!propuesto || propuesto.reserva) return 0;

  const equipo = getEquipoCatalogo(propuesto.idCatalogo);
  const capacidadEquipo = Math.max(Number(equipo?.capacidad_cfm || 0), 0);
  const capacidadTotal = capacidadTotalPropuestaActiva();

  if (capacidadEquipo <= 0 || capacidadTotal <= 0) return 0;

  return (capacidadEquipo / capacidadTotal) * 100;
}

function cargaRelativaProporcional(
  demandaFactor,
  capacidadEquipo,
  capacidadTotal
) {
  const demanda = clamp(Number(demandaFactor || 0), 0, 1);
  const capacidad = Math.max(Number(capacidadEquipo || 0), 0);
  const total = Math.max(Number(capacidadTotal || 0), 0);

  if (demanda <= 0 || capacidad <= 0 || total <= 0) return 0;

  const participacion = capacidad / total;
  const caudalDemandadoTotal = total * demanda;
  const caudalAsignadoEquipo = caudalDemandadoTotal * participacion;

  return clamp(caudalAsignadoEquipo / capacidad, 0, 1);
}

function getEquipoCatalogo(id) {
  if (!id) return null;

  return catalogoEquipos.find((eq) => String(eq.id) === String(id)) ?? null;
}

function nombreTipoControl(tipo) {
  const nombres = {
    velocidad_fija: "Fijo",
    vsd: "VSD",
  };

  return nombres[tipo] || tipo || "-";
}

function obtenerFamiliaEquipo(equipo) {
  const modelo = String(equipo?.modelo || "").trim().toUpperCase();

  if (!modelo) return "-";

  // Ejemplos:
  // KRSP2-75 => KRSP2
  // KRSP-50 => KRSP
  // KRSD-100 => KRSD
  // KRSB-7.5 => KRSB
  // PK-5 3 Phase => PK
  const match = modelo.match(/^([A-Z]+[0-9]?)/);

  return match ? match[1] : modelo.split("-")[0];
}

function valoresUnicos(lista, selector) {
  const valores = lista
    .map(selector)
    .filter((v) => v !== null && v !== undefined && v !== "");

  return [...new Set(valores)].sort((a, b) => {
    const na = Number(a);
    const nb = Number(b);

    if (Number.isFinite(na) && Number.isFinite(nb)) {
      return na - nb;
    }

    return String(a).localeCompare(String(b));
  });
}

function filtrarCatalogoPropuesto(propuesto, ignorarCampo = "") {
  return catalogoOrdenado.filter((eq) => {
    const familia = obtenerFamiliaEquipo(eq);

    if (
      ignorarCampo !== "tipo" &&
      propuesto.filtroTipo &&
      eq.tipo_control !== propuesto.filtroTipo
    ) {
      return false;
    }

    if (
      ignorarCampo !== "familia" &&
      propuesto.filtroFamilia &&
      familia !== propuesto.filtroFamilia
    ) {
      return false;
    }

    if (
      ignorarCampo !== "hp" &&
      propuesto.filtroHp !== "" &&
      propuesto.filtroHp !== undefined &&
      Number(eq.hp) !== Number(propuesto.filtroHp)
    ) {
      return false;
    }

    if (
      ignorarCampo !== "presion" &&
      propuesto.filtroPresion !== "" &&
      propuesto.filtroPresion !== undefined &&
      Number(eq.presion_psig) !== Number(propuesto.filtroPresion)
    ) {
      return false;
    }

    return true;
  });
}

function tiposDisponibles() {
  return valoresUnicos(catalogoOrdenado, (eq) => eq.tipo_control);
}

function familiasDisponibles(propuesto) {
  return valoresUnicos(
    filtrarCatalogoPropuesto(propuesto, "familia"),
    (eq) => obtenerFamiliaEquipo(eq)
  );
}

function hpsDisponibles(propuesto) {
  return valoresUnicos(
    filtrarCatalogoPropuesto(propuesto, "hp"),
    (eq) => eq.hp
  );
}

function presionesDisponibles(propuesto) {
  return valoresUnicos(
    filtrarCatalogoPropuesto(propuesto, "presion"),
    (eq) => eq.presion_psig
  );
}

function renderOpcionesEquiposFiltrados(propuesto) {
  const equipos = filtrarCatalogoPropuesto(propuesto);

  if (equipos.length === 0) {
    return `<option value="">Sin equipos disponibles</option>`;
  }

  return `
    <option value="">Seleccione equipo...</option>
    ${equipos
      .map((eq) => {
        const selected = eq.id === propuesto.idCatalogo ? "selected" : "";

        return `
          <option value="${eq.id}" ${selected}>
            ${eq.marca} ${eq.modelo} | ${eq.hp} HP | ${eq.presion_psig ?? "-"} psi | ${eq.capacidad_cfm ?? "-"} cfm | ${nombreTipoControl(eq.tipo_control)}
          </option>
        `;
      })
      .join("")}
  `;
}

function puntosCurvaVsd(idEquipo) {
  return curvasVsd
    .filter((p) => p.id_equipo === idEquipo)
    .map((p) => ({
      punto: Number(p.punto || 0),
      capacidad_cfm: Number(p.capacidad_cfm || 0),
      input_power_kw: Number(p.input_power_kw || 0),
      specific_power_kw_100cfm: Number(p.specific_power_kw_100cfm || 0),
      porcentaje_carga: Number(p.porcentaje_carga || 0),
    }))
    .filter((p) => p.capacidad_cfm > 0 && p.input_power_kw > 0)
    .sort((a, b) => b.capacidad_cfm - a.capacidad_cfm);
}

function renderTablaCurvaVsd(equipo) {
  if (!equipo || equipo.tipo_control !== "vsd") return "";

  const puntos = puntosCurvaVsd(equipo.id);

  if (puntos.length === 0) {
    return `
      <div class="vsd-warning">
        Este equipo VSD no tiene puntos de curva cargados.
      </div>
    `;
  }

  return `
    <div class="vsd-curve">
      <div class="vsd-title">
        Curva VSD cargada: <strong>${puntos.length} puntos</strong>
      </div>

      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Punto</th>
              <th>Carga %</th>
              <th>Capacidad cfm</th>
              <th>Input Power kW</th>
              <th>Specific Power</th>
            </tr>
          </thead>
          <tbody>
            ${puntos
              .map((p) => {
                return `
                  <tr>
                    <td>${p.punto}</td>
                    <td>${numero(p.porcentaje_carga, 1)}%</td>
                    <td>${numero(p.capacidad_cfm, 1)}</td>
                    <td>${numero(p.input_power_kw, 2)}</td>
                    <td>${numero(p.specific_power_kw_100cfm, 2)} kW/100 cfm</td>
                  </tr>
                `;
              })
              .join("")}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function descripcionEquipoCatalogo(id) {
  const eq = getEquipoCatalogo(id);
  if (!eq) return "Equipo no encontrado";

  return `${eq.marca} ${eq.modelo} - ${eq.hp} HP - ${eq.presion_psig ?? "-"} psi`;
}

function potenciaClienteKw(compresor) {
  if (compresor.inputPowerKwMedido && Number(compresor.inputPowerKwMedido) > 0) {
    return Number(compresor.inputPowerKwMedido);
  }

  const hp = Number(compresor.hp || 0);
  const eficiencia = Number(compresor.eficienciaMotor || 0.9);

  if (hp <= 0 || eficiencia <= 0) return 0;

  return (hp * 0.746) / eficiencia;
}

function totalesCliente() {
  return estado.compresoresCliente.reduce(
    (acc, c) => {
      if (c.reserva) return acc;

      const cfm = Number(c.caudalCfm || 0);

      acc.hp += Number(c.hp || 0);
      acc.cfm += cfm;
      acc.cfmCorregido += caudalCorregidoPorAltura(cfm);
      acc.kw += potenciaClienteKw(c);

      const presionPsi = presionAPsi(c.presion, c.unidadPresion);
      if (presionPsi > 0) acc.presionesPsi.push(presionPsi);

      return acc;
    },
    { hp: 0, cfm: 0, cfmCorregido: 0, kw: 0, presionesPsi: [] }
  );
}

function totalesPropuesta() {
  return estado.compresoresPropuestos.reduce(
    (acc, p) => {
      if (p.reserva) return acc;

      const eq = getEquipoCatalogo(p.idCatalogo);
      if (!eq) return acc;

      const cfm = Number(eq.capacidad_cfm || 0);

      acc.hp += Number(eq.hp || 0);
      acc.cfm += cfm;
      acc.cfmCorregido += caudalCorregidoPorAltura(cfm);
      acc.kw += Number(eq.input_power_kw || 0);

      const presionPsi = Number(eq.presion_psig || 0);
      if (presionPsi > 0) acc.presionesPsi.push(presionPsi);

      return acc;
    },
    { hp: 0, cfm: 0, cfmCorregido: 0, kw: 0, presionesPsi: [] }
  );
}

function specificPower(kw, cfm) {
  if (!kw || !cfm) return 0;
  return (kw / cfm) * 100;
}

function barAPsi(bar) {
  return Number(bar || 0) * 14.5038;
}

function psiABarValor(psi) {
  return Number(psi || 0) * 0.0689476;
}

function presionAPsi(valor, unidad) {
  if (unidad === "bar") return barAPsi(valor);
  return Number(valor || 0);
}

function obtenerFactorAltura(altitudMsnm) {
  const altitud = Number(altitudMsnm || 0);

  const puntos = [...factoresAltura]
    .map((p) => ({
      altitud: Number(p.altitud_msnm),
      factor: Number(p.factor),
    }))
    .filter((p) => Number.isFinite(p.altitud) && Number.isFinite(p.factor))
    .sort((a, b) => a.altitud - b.altitud);

  if (puntos.length === 0) return 1;

  if (altitud <= puntos[0].altitud) return puntos[0].factor;

  const ultimo = puntos[puntos.length - 1];
  if (altitud >= ultimo.altitud) return ultimo.factor;

  for (let i = 0; i < puntos.length - 1; i++) {
    const p1 = puntos[i];
    const p2 = puntos[i + 1];

    if (altitud >= p1.altitud && altitud <= p2.altitud) {
      const proporcion = (altitud - p1.altitud) / (p2.altitud - p1.altitud);
      return p1.factor + proporcion * (p2.factor - p1.factor);
    }
  }

  return 1;
}

function caudalCorregidoPorAltura(cfm) {
  const factor = obtenerFactorAltura(estado.proyecto.altitudMsnm);
  return Number(cfm || 0) * factor;
}

function clamp(valor, min, max) {
  return Math.min(Math.max(valor, min), max);
}

function horasEntre(inicio, fin) {
  const [hi, mi] = inicio.split(":").map(Number);
  const [hf, mf] = fin.split(":").map(Number);

  let horas = hf + mf / 60 - (hi + mi / 60);

  // Si el horario cruza medianoche
  if (horas < 0) horas += 24;

  return horas;
}

function horasAnualesBloque(bloque) {
  const horasDia = horasEntre(bloque.horaInicio, bloque.horaFin);
  return horasDia * Number(bloque.diasPorSemana || 0) * 52;
}

function potenciaClienteBloque(compresor, demandaFactor) {
  if (compresor.reserva) return 0;

  const capacidadEquipo = Number(compresor.caudalCfm || 0);
  const capacidadTotal = capacidadTotalClienteActiva();

  const cargaRelativa = cargaRelativaProporcional(
    demandaFactor,
    capacidadEquipo,
    capacidadTotal
  );

  if (cargaRelativa <= 0) return 0;

  const kwFull = potenciaClienteKw(compresor);

  if (kwFull <= 0) return 0;

  switch (compresor.tipoControl) {
    case "carga_vacio": {
      // Aproximación: en vacío consume aprox. 35% de plena carga.
      // La carga relativa representa el ciclo de trabajo promedio.
      const kwVacio = kwFull * 0.35;
      return kwVacio + (kwFull - kwVacio) * cargaRelativa;
    }

    case "modulacion": {
      // La modulación suele ahorrar poco frente a carga/vacío.
      const kwMinimo = kwFull * 0.7;
      return kwMinimo + (kwFull - kwMinimo) * cargaRelativa;
    }

    case "vsd": {
      // Aproximación simple para equipo VSD del cliente.
      return kwFull * cargaRelativa;
    }

    case "desconocido":
    default: {
      return kwFull * cargaRelativa;
    }
  }
}

function potenciaVsdInterpolada(equipo, cargaRelativa) {
  const demandaCfm = Number(equipo.capacidad_cfm || 0) * cargaRelativa;

  const puntos = curvasVsd
    .filter((p) => p.id_equipo === equipo.id)
    .map((p) => ({
      cfm: Number(p.capacidad_cfm || 0),
      kw: Number(p.input_power_kw || 0),
    }))
    .filter((p) => p.cfm > 0 && p.kw > 0)
    .sort((a, b) => a.cfm - b.cfm);

  if (demandaCfm <= 0) return 0;

  // Si todavía solo tenemos un punto VSD, usamos aproximación proporcional.
  if (puntos.length < 2) {
    return Number(equipo.input_power_kw || 0) * cargaRelativa;
  }

  const menor = puntos[0];
  const mayor = puntos[puntos.length - 1];

  if (demandaCfm <= menor.cfm) {
    // Por ahora se aproxima proporcionalmente hasta el punto mínimo.
    return menor.kw * (demandaCfm / menor.cfm);
  }

  if (demandaCfm >= mayor.cfm) {
    return mayor.kw;
  }

  for (let i = 0; i < puntos.length - 1; i++) {
    const p1 = puntos[i];
    const p2 = puntos[i + 1];

    if (demandaCfm >= p1.cfm && demandaCfm <= p2.cfm) {
      const proporcion = (demandaCfm - p1.cfm) / (p2.cfm - p1.cfm);
      return p1.kw + proporcion * (p2.kw - p1.kw);
    }
  }

  return Number(equipo.input_power_kw || 0) * cargaRelativa;
}

function potenciaPropuestaBloque(propuesto, demandaFactor) {
  if (propuesto.reserva) return 0;

  const equipo = getEquipoCatalogo(propuesto.idCatalogo);
  if (!equipo) return 0;

  const capacidadEquipo = Number(equipo.capacidad_cfm || 0);
  const capacidadTotal = capacidadTotalPropuestaActiva();

  const cargaRelativa = cargaRelativaProporcional(
    demandaFactor,
    capacidadEquipo,
    capacidadTotal
  );

  if (cargaRelativa <= 0) return 0;

  const kwFull = Number(equipo.input_power_kw || 0);
  const kwZero = Number(equipo.zero_flow_kw || kwFull * 0.35);

  if (equipo.tipo_control === "vsd") {
    return potenciaVsdInterpolada(equipo, cargaRelativa);
  }

  // Velocidad fija: usa zero flow si existe.
  return kwZero + (kwFull - kwZero) * cargaRelativa;
}

function convertirCostoAMonedas(costoPrincipal) {
  const moneda = estado.proyecto.moneda;
  const tc = Number(estado.proyecto.tipoCambio || 1);

  if (moneda === "USD") {
    return {
      usd: costoPrincipal,
      pen: costoPrincipal * tc,
    };
  }

  return {
    pen: costoPrincipal,
    usd: tc > 0 ? costoPrincipal / tc : 0,
  };
}

function calcularEnergiaAnual() {
  const tarifa = Number(estado.proyecto.tarifaElectrica || 0);
  const factorCo2 = Number(
    factoresEmision.electricidad_kgco2_kwh || 0.4521
  );

  let kwhCliente = 0;
  let kwhPropuesta = 0;

  const detalleBloques = [];

  for (const bloque of estado.horario) {
    const horasAnuales = horasAnualesBloque(bloque);
    const demandaFactor = Number(bloque.demandaPct || 0) / 100;

    const kwClienteBloque = estado.compresoresCliente.reduce(
      (acc, c) => acc + potenciaClienteBloque(c, demandaFactor),
      0
    );

    const kwPropuestaBloque = estado.compresoresPropuestos.reduce(
      (acc, p) => acc + potenciaPropuestaBloque(p, demandaFactor),
      0
    );

    const kwhClienteBloque = kwClienteBloque * horasAnuales;
    const kwhPropuestaBloque = kwPropuestaBloque * horasAnuales;

    kwhCliente += kwhClienteBloque;
    kwhPropuesta += kwhPropuestaBloque;

    detalleBloques.push({
      descripcion: bloque.descripcion,
      horasAnuales,
      demandaPct: Number(bloque.demandaPct || 0),
      kwClienteBloque,
      kwPropuestaBloque,
      kwhClienteBloque,
      kwhPropuestaBloque,
    });
  }

  const costoClientePrincipal = kwhCliente * tarifa;
  const costoPropuestaPrincipal = kwhPropuesta * tarifa;

  const costoCliente = convertirCostoAMonedas(costoClientePrincipal);
  const costoPropuesta = convertirCostoAMonedas(costoPropuestaPrincipal);

  const ahorroKwh = kwhCliente - kwhPropuesta;
  const ahorroPrincipal = costoClientePrincipal - costoPropuestaPrincipal;
  const ahorro = convertirCostoAMonedas(ahorroPrincipal);

  const ahorroPct = kwhCliente > 0 ? (ahorroKwh / kwhCliente) * 100 : 0;

  return {
    kwhCliente,
    kwhPropuesta,
    ahorroKwh,
    ahorroPct,
    costoCliente,
    costoPropuesta,
    ahorro,
    co2ClienteTon: (kwhCliente * factorCo2) / 1000,
    co2PropuestaTon: (kwhPropuesta * factorCo2) / 1000,
    detalleBloques,
  };
}

function calcularDetalleVsdPorHorario() {
  const filas = [];

  for (const propuesto of estado.compresoresPropuestos) {
    if (propuesto.reserva) continue;

    const equipo = getEquipoCatalogo(propuesto.idCatalogo);
    if (!equipo || equipo.tipo_control !== "vsd") continue;

    const puntos = puntosCurvaVsd(equipo.id);

    for (const bloque of estado.horario) {
      const demandaFactor = Number(bloque.demandaPct || 0) / 100;
      const capacidadEquipo = Number(equipo.capacidad_cfm || 0);
      const capacidadTotal = capacidadTotalPropuestaActiva();
      const participacionPct = participacionPropuestaCalculada(propuesto);

      const cargaRelativa = cargaRelativaProporcional(
        demandaFactor,
        capacidadEquipo,
        capacidadTotal
      );

      const demandaCfm = capacidadEquipo * cargaRelativa;
      const kwInterpolado = potenciaVsdInterpolada(equipo, cargaRelativa);

      filas.push({
        equipo: `${equipo.marca} ${equipo.modelo}`,
        presion: equipo.presion_psig,
        bloque: bloque.descripcion,
        demandaPct: Number(bloque.demandaPct || 0),
        participacionPct,
        cargaRelativaPct: cargaRelativa * 100,
        demandaCfm,
        kwInterpolado,
        puntosCurva: puntos.length,
        metodo:
          puntos.length >= 2
            ? "Interpolación por curva VSD"
            : "Estimación proporcional",
      });
    }
  }

  return filas;
}

function agregarCompresorCliente() {
  const nuevo = {
    id: crypto.randomUUID(),
    nombre: `Compresor cliente ${estado.compresoresCliente.length + 1}`,
    marca: "",
    modelo: "",
    hp: 15,
    caudalCfm: 65,
    presion: 115,
    unidadPresion: "psi",
    tipoControl: "desconocido",
    eficienciaMotor: 0.9,
    inputPowerKwMedido: "",
    reserva: false,
  };

  estado.compresoresCliente.push(nuevo);
  render();
}

function agregarCompresorPropuesto() {
  const nuevo = {
    id: crypto.randomUUID(),

    filtroTipo: "",
    filtroFamilia: "",
    filtroHp: "",
    filtroPresion: "",
    idCatalogo: "",

    reserva: false,
  };

  estado.compresoresPropuestos.push(nuevo);
  render();
}

function eliminarCliente(id) {
  estado.compresoresCliente = estado.compresoresCliente.filter((c) => c.id !== id);
  render();
}

function eliminarPropuesto(id) {
  estado.compresoresPropuestos = estado.compresoresPropuestos.filter((p) => p.id !== id);
  render();
}

function actualizarProyecto(campo, valor) {
  estado.proyecto[campo] = valor;
}

function actualizarCliente(id, campo, valor) {
  const c = estado.compresoresCliente.find((x) => x.id === id);
  if (!c) return;

  if (campo === "reserva") {
    c.reserva = valor;
  } else {
    c[campo] = valor;
  }

  render();
}

function actualizarPropuesto(id, campo, valor) {
  const p = estado.compresoresPropuestos.find((x) => x.id === id);
  if (!p) return;

  if (campo === "reserva") {
    p.reserva = valor;
  } else {
    p[campo] = valor;
  }

  render();
}

function actualizarFiltroPropuesto(id, campo, valor) {
  const p = estado.compresoresPropuestos.find((x) => x.id === id);
  if (!p) return;

  p[campo] = valor;

  if (campo === "filtroTipo") {
    p.filtroFamilia = "";
    p.filtroHp = "";
    p.filtroPresion = "";
    p.idCatalogo = "";
  }

  if (campo === "filtroFamilia") {
    p.filtroHp = "";
    p.filtroPresion = "";
    p.idCatalogo = "";
  }

  if (campo === "filtroHp") {
    p.filtroPresion = "";
    p.idCatalogo = "";
  }

  if (campo === "filtroPresion") {
    p.idCatalogo = "";
  }

  const equiposFiltrados = filtrarCatalogoPropuesto(p);

  if (equiposFiltrados.length === 1) {
    p.idCatalogo = equiposFiltrados[0].id;
  }

  render();
}

function agregarHorario() {
  estado.horario.push({
    id: crypto.randomUUID(),
    descripcion: "Nuevo horario",
    diasPorSemana: 1,
    horaInicio: "08:00",
    horaFin: "18:00",
    demandaPct: 80,
  });

  render();
}

function actualizarHorario(id, campo, valor) {
  const bloque = estado.horario.find((h) => h.id === id);
  if (!bloque) return;

  bloque[campo] = valor;
  render();
}

function eliminarHorario(id) {
  estado.horario = estado.horario.filter((h) => h.id !== id);
  render();
}

function renderOpcionesCatalogo(idSeleccionado) {
  return catalogoOrdenado
    .map((eq) => {
      const selected = eq.id === idSeleccionado ? "selected" : "";
      return `
        <option value="${eq.id}" ${selected}>
          ${eq.marca} ${eq.modelo} | ${eq.hp} HP | ${eq.presion_psig ?? "-"} psi | ${eq.capacidad_cfm ?? "-"} cfm | ${eq.tipo_control}
        </option>
      `;
    })
    .join("");
}

function renderDatosProyecto() {
  const p = estado.proyecto;

  return `
    <section class="card">
      <h2>1. Datos del proyecto</h2>

      <div class="grid">
        <label>
          Cliente
          <input value="${p.cliente}" onchange="window.appActions.updateProyecto('cliente', this.value)" />
        </label>

        <label>
          Planta
          <input value="${p.planta}" onchange="window.appActions.updateProyecto('planta', this.value)" />
        </label>

        <label>
          Sala
          <input value="${p.sala}" onchange="window.appActions.updateProyecto('sala', this.value)" />
        </label>

        <label>
          Responsable
          <input value="${p.responsable}" onchange="window.appActions.updateProyecto('responsable', this.value)" />
        </label>

        <label>
          Fecha
          <input type="date" value="${p.fecha}" onchange="window.appActions.updateProyecto('fecha', this.value)" />
        </label>

        <label>
          Tarifa eléctrica
          <input type="number" step="0.001" value="${p.tarifaElectrica}" onchange="window.appActions.updateProyecto('tarifaElectrica', Number(this.value))" />
        </label>

        <label>
          Moneda
          <select onchange="window.appActions.updateProyecto('moneda', this.value)">
            <option value="USD" ${p.moneda === "USD" ? "selected" : ""}>USD</option>
            <option value="PEN" ${p.moneda === "PEN" ? "selected" : ""}>PEN</option>
          </select>
        </label>

        <label>
          Tipo de cambio
          <input type="number" step="0.01" value="${p.tipoCambio}" onchange="window.appActions.updateProyecto('tipoCambio', Number(this.value))" />
        </label>

        <label>
          Altitud m.s.n.m.
          <input type="number" value="${p.altitudMsnm}" onchange="window.appActions.updateProyecto('altitudMsnm', Number(this.value))" />
        </label>

        <label>
          Presión de referencia
          <input type="number" value="${p.presionReferencia}" onchange="window.appActions.updateProyecto('presionReferencia', Number(this.value))" />
        </label>

        <label>
          Unidad de presión
          <select onchange="window.appActions.updateProyecto('unidadPresion', this.value)">
            <option value="psi" ${p.unidadPresion === "psi" ? "selected" : ""}>psi</option>
            <option value="bar" ${p.unidadPresion === "bar" ? "selected" : ""}>bar</option>
          </select>
        </label>
      </div>
    </section>
  `;
}

function renderHorario() {
  return `
    <section class="card">
      <div class="section-header">
        <h2>2. Horario de operación o trabajo</h2>
        <button onclick="window.appActions.addHorario()">+ Agregar horario</button>
      </div>

      <p class="info">
        El horario es único para todos los equipos. La demanda representa el porcentaje de aire requerido en ese bloque horario.
      </p>

      ${
        estado.horario.length === 0
          ? `<p class="empty">No hay bloques de horario configurados.</p>`
          : ""
      }

      <div class="table-scroll">
        <table>
          <thead>
            <tr>
              <th>Descripción</th>
              <th>Días/semana</th>
              <th>Inicio</th>
              <th>Fin</th>
              <th>Demanda %</th>
              <th>Horas/año</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            ${estado.horario
              .map((h) => {
                return `
                  <tr>
                    <td>
                      <input value="${h.descripcion}" onchange="window.appActions.updateHorario('${h.id}', 'descripcion', this.value)" />
                    </td>
                    <td>
                      <input type="number" min="0" max="7" value="${h.diasPorSemana}" onchange="window.appActions.updateHorario('${h.id}', 'diasPorSemana', Number(this.value))" />
                    </td>
                    <td>
                      <input type="time" value="${h.horaInicio}" onchange="window.appActions.updateHorario('${h.id}', 'horaInicio', this.value)" />
                    </td>
                    <td>
                      <input type="time" value="${h.horaFin}" onchange="window.appActions.updateHorario('${h.id}', 'horaFin', this.value)" />
                    </td>
                    <td>
                      <input type="number" min="0" max="100" value="${h.demandaPct}" onchange="window.appActions.updateHorario('${h.id}', 'demandaPct', Number(this.value))" />
                    </td>
                    <td>
                      <strong>${numero(horasAnualesBloque(h), 1)}</strong>
                    </td>
                    <td>
                      <button class="danger" onclick="window.appActions.deleteHorario('${h.id}')">Eliminar</button>
                    </td>
                  </tr>
                `;
              })
              .join("")}
          </tbody>
        </table>
      </div>
    </section>
  `;
}

function renderCompresoresCliente() {
  const capacidadActiva = capacidadTotalClienteActiva();

  return `
    <section class="card">
      <div class="section-header">
        <h2>3. Compresores actuales del cliente</h2>
        <button onclick="window.appActions.addCliente()">+ Agregar cliente</button>
      </div>

      <p class="info">
        La participación se calcula automáticamente según el caudal nominal de cada
        equipo activo. Capacidad activa total:
        <strong>${numero(capacidadActiva, 1)} cfm</strong>.
      </p>

      ${
        estado.compresoresCliente.length === 0
          ? `<p class="empty">Aún no agregaste compresores del cliente.</p>`
          : ""
      }

      ${estado.compresoresCliente
        .map((c) => {
          return `
            <div class="equipment-card">
              <div class="equipment-title">
                <strong>${c.nombre}</strong>
                <button class="danger" onclick="window.appActions.deleteCliente('${c.id}')">Eliminar</button>
              </div>

              <div class="grid">
                <label>
                  Nombre
                  <input value="${c.nombre}" onchange="window.appActions.updateCliente('${c.id}', 'nombre', this.value)" />
                </label>

                <label>
                  Marca
                  <input value="${c.marca}" onchange="window.appActions.updateCliente('${c.id}', 'marca', this.value)" />
                </label>

                <label>
                  Modelo
                  <input value="${c.modelo}" onchange="window.appActions.updateCliente('${c.id}', 'modelo', this.value)" />
                </label>

                <label>
                  HP
                  <input type="number" value="${c.hp}" onchange="window.appActions.updateCliente('${c.id}', 'hp', Number(this.value))" />
                </label>

                <label>
                  Caudal cfm
                  <input type="number" value="${c.caudalCfm}" onchange="window.appActions.updateCliente('${c.id}', 'caudalCfm', Number(this.value))" />
                </label>

                <label>
                  Presión
                  <input type="number" value="${c.presion}" onchange="window.appActions.updateCliente('${c.id}', 'presion', Number(this.value))" />
                </label>

                <label>
                  Unidad presión
                  <select onchange="window.appActions.updateCliente('${c.id}', 'unidadPresion', this.value)">
                    <option value="psi" ${c.unidadPresion === "psi" ? "selected" : ""}>psi</option>
                    <option value="bar" ${c.unidadPresion === "bar" ? "selected" : ""}>bar</option>
                  </select>
                </label>

                <label>
                  Tipo de control
                  <select onchange="window.appActions.updateCliente('${c.id}', 'tipoControl', this.value)">
                    <option value="desconocido" ${c.tipoControl === "desconocido" ? "selected" : ""}>Desconocido</option>
                    <option value="carga_vacio" ${c.tipoControl === "carga_vacio" ? "selected" : ""}>Carga/vacío</option>
                    <option value="modulacion" ${c.tipoControl === "modulacion" ? "selected" : ""}>Modulación</option>
                    <option value="vsd" ${c.tipoControl === "vsd" ? "selected" : ""}>VSD</option>
                  </select>
                </label>

                <label>
                  Eficiencia motor
                  <input type="number" step="0.01" value="${c.eficienciaMotor}" onchange="window.appActions.updateCliente('${c.id}', 'eficienciaMotor', Number(this.value))" />
                </label>

                <label>
                  kW medido opcional
                  <input type="number" step="0.01" value="${c.inputPowerKwMedido}" onchange="window.appActions.updateCliente('${c.id}', 'inputPowerKwMedido', this.value)" />
                </label>

                <label>
                  Participación calculada
                  <input
                    type="text"
                    value="${numero(participacionClienteCalculada(c), 1)}%"
                    readonly
                  />
                </label>

                <label class="check">
                  <input type="checkbox" ${c.reserva ? "checked" : ""} onchange="window.appActions.updateCliente('${c.id}', 'reserva', this.checked)" />
                  Equipo reserva
                </label>
              </div>

              <div class="mini-result">
                kW estimado: <strong>${numero(potenciaClienteKw(c), 2)} kW</strong>
              </div>
            </div>
          `;
        })
        .join("")}
    </section>
  `;
}

function renderCompresoresPropuestos() {
  const capacidadActiva = capacidadTotalPropuestaActiva();

  return `
    <section class="card">
      <div class="section-header">
        <h2>4. Compresores propuestos</h2>
        <button onclick="window.appActions.addPropuesto()">+ Agregar propuesto</button>
      </div>

      <p class="info">
        Catálogo cargado:
        <strong>${catalogoEquipos.length}</strong> equipos.
        La participación se calcula automáticamente según el caudal nominal de cada
        equipo activo. Capacidad activa total:
        <strong>${numero(capacidadActiva, 1)} cfm</strong>.
      </p>

      ${
        estado.compresoresPropuestos.length === 0
          ? `<p class="empty">Aún no agregaste compresores propuestos.</p>`
          : ""
      }

      ${estado.compresoresPropuestos
        .map((p) => {
          const eq = getEquipoCatalogo(p.idCatalogo);

          return `
            <div class="equipment-card locked">
              <div class="equipment-title">
                <strong>${eq ? `${eq.marca} ${eq.modelo}` : "Equipo no seleccionado"}</strong>
                <button class="danger" onclick="window.appActions.deletePropuesto('${p.id}')">Eliminar</button>
              </div>

              <div class="filter-grid four">
                <label>
                  Tipo de velocidad
                  <select onchange="window.appActions.updateFiltroPropuesto('${p.id}', 'filtroTipo', this.value)">
                    <option value="">Seleccione tipo...</option>
                    ${tiposDisponibles()
                      .map((tipo) => {
                        return `
                          <option value="${tipo}" ${p.filtroTipo === tipo ? "selected" : ""}>
                            ${nombreTipoControl(tipo)}
                          </option>
                        `;
                      })
                      .join("")}
                  </select>
                </label>

                <label>
                  Familia
                  <select
                    ${!p.filtroTipo ? "disabled" : ""}
                    onchange="window.appActions.updateFiltroPropuesto('${p.id}', 'filtroFamilia', this.value)"
                  >
                    <option value="">Seleccione familia...</option>
                    ${familiasDisponibles(p)
                      .map((familia) => {
                        return `
                          <option value="${familia}" ${p.filtroFamilia === familia ? "selected" : ""}>
                            ${familia}
                          </option>
                        `;
                      })
                      .join("")}
                  </select>
                </label>

                <label>
                  Motor HP
                  <select
                    ${!p.filtroTipo || !p.filtroFamilia ? "disabled" : ""}
                    onchange="window.appActions.updateFiltroPropuesto('${p.id}', 'filtroHp', this.value)"
                  >
                    <option value="">Seleccione HP...</option>
                    ${hpsDisponibles(p)
                      .map((hp) => {
                        return `
                          <option value="${hp}" ${Number(p.filtroHp) === Number(hp) ? "selected" : ""}>
                            ${hp} HP
                          </option>
                        `;
                      })
                      .join("")}
                  </select>
                </label>

                <label>
                  Presión
                  <select
                    ${!p.filtroTipo || !p.filtroFamilia || !p.filtroHp ? "disabled" : ""}
                    onchange="window.appActions.updateFiltroPropuesto('${p.id}', 'filtroPresion', this.value)"
                  >
                    <option value="">Seleccione presión...</option>
                    ${presionesDisponibles(p)
                      .map((presion) => {
                        return `
                          <option value="${presion}" ${Number(p.filtroPresion) === Number(presion) ? "selected" : ""}>
                            ${presion} psi / ${numero(psiABarValor(presion), 2)} bar
                          </option>
                        `;
                      })
                      .join("")}
                  </select>
                </label>
              </div>

              <label>
                Equipo filtrado
                <select
                  ${!p.filtroTipo || !p.filtroFamilia || !p.filtroHp || !p.filtroPresion ? "disabled" : ""}
                  onchange="window.appActions.updatePropuesto('${p.id}', 'idCatalogo', this.value)"
                >
                  ${renderOpcionesEquiposFiltrados(p)}
                </select>
              </label>

              <p class="info">
                Equipos encontrados con el filtro actual:
                <strong>${filtrarCatalogoPropuesto(p).length}</strong>
              </p>

              ${
                eq
                  ? `
                    <div class="spec-grid">
                      <div><span>Tipo</span><strong>${eq.tipo_control}</strong></div>
                      <div><span>HP</span><strong>${eq.hp}</strong></div>
                      <div><span>Presión</span><strong>${eq.presion_psig ?? "-"} psi / ${eq.presion_bar ?? "-"} bar</strong></div>
                      <div><span>Caudal</span><strong>${eq.capacidad_cfm} cfm</strong></div>
                      <div><span>Input Power</span><strong>${eq.input_power_kw} kW</strong></div>
                      <div><span>Specific Power</span><strong>${eq.specific_power_kw_100cfm} kW/100 cfm</strong></div>
                      <div>
                        <span>Curva VSD</span>
                        <strong>
                          ${
                            eq.tipo_control === "vsd"
                              ? `${puntosCurvaVsd(eq.id).length} puntos`
                              : "No aplica"
                          }
                        </strong>
                      </div>
                    </div>

                    ${renderTablaCurvaVsd(eq)}
                  `
                  : ""
              }

              <div class="grid">
                <label>
                  Participación calculada
                  <input
                    type="text"
                    value="${numero(participacionPropuestaCalculada(p), 1)}%"
                    readonly
                  />
                </label>

                <label class="check">
                  <input type="checkbox" ${p.reserva ? "checked" : ""} onchange="window.appActions.updatePropuesto('${p.id}', 'reserva', this.checked)" />
                  Equipo reserva
                </label>
              </div>
            </div>
          `;
        })
        .join("")}
    </section>
  `;
}

function promedio(lista) {
  if (!lista.length) return 0;
  return lista.reduce((acc, n) => acc + n, 0) / lista.length;
}

function generarAlertasTecnicas() {
  const alertas = [];

  const cliente = totalesCliente();
  const propuesta = totalesPropuesta();

  const activosCliente = estado.compresoresCliente.filter((c) => !c.reserva);
  const activosPropuesta = estado.compresoresPropuestos.filter((p) => !p.reserva);

  if (activosCliente.length > 0 && capacidadTotalClienteActiva() <= 0) {
    alertas.push({
      tipo: "error",
      texto: "Los compresores activos del cliente no tienen un caudal válido para calcular su participación.",
    });
  }

  if (activosPropuesta.length > 0 && capacidadTotalPropuestaActiva() <= 0) {
    alertas.push({
      tipo: "error",
      texto: "Los compresores propuestos activos no tienen equipos válidos seleccionados para calcular su participación.",
    });
  }

  if (Number(estado.proyecto.altitudMsnm || 0) <= 0) {
    alertas.push({
      tipo: "warn",
      texto: "No se ha definido altitud de operación. Se está usando condición a nivel del mar.",
    });
  }

  const altitudIngresada = Number(estado.proyecto.altitudMsnm || 0);
  const maxAltitudTabla = Math.max(
    ...factoresAltura.map((p) => Number(p.altitud_msnm || 0))
  );

  if (altitudIngresada > maxAltitudTabla) {
    alertas.push({
      tipo: "warn",
      texto: `La altitud ingresada (${numero(altitudIngresada, 0)} m.s.n.m.) supera el rango de la tabla de corrección (${numero(maxAltitudTabla, 0)} m.s.n.m.). Se está usando el último factor disponible.`,
    });
  }

  const presionCliente = promedio(cliente.presionesPsi);
  const presionPropuesta = promedio(propuesta.presionesPsi);

  if (presionCliente > 0 && presionPropuesta > 0) {
    const diferencia = Math.abs(presionCliente - presionPropuesta);

    if (diferencia > 10) {
      alertas.push({
        tipo: "error",
        texto: `La presión promedio cliente/propuesta difiere en ${numero(diferencia, 1)} psi. Diferencia fuerte.`,
      });
    } else if (diferencia > 5) {
      alertas.push({
        tipo: "warn",
        texto: `La presión promedio cliente/propuesta difiere en ${numero(diferencia, 1)} psi. Revisar equivalencia de comparación.`,
      });
    }
  }

  if (propuesta.cfmCorregido > 0 && cliente.cfmCorregido > 0) {
    if (propuesta.cfmCorregido < cliente.cfmCorregido) {
      alertas.push({
        tipo: "error",
        texto: `El caudal corregido de la propuesta es menor al caudal corregido actual del cliente.`,
      });
    }

    if (propuesta.cfmCorregido > cliente.cfmCorregido * 1.35) {
      alertas.push({
        tipo: "warn",
        texto: `El caudal corregido de la propuesta supera en más de 35% al caudal actual. Revisar posible sobredimensionamiento.`,
      });
    }
  }

  const energia = calcularEnergiaAnual();

  if (energia.ahorroKwh < 0) {
    alertas.push({
      tipo: "warn",
      texto: "Con los datos actuales, la propuesta consume más energía que la condición actual del cliente.",
    });
  }

  for (const p of estado.compresoresPropuestos) {
    const eq = getEquipoCatalogo(p.idCatalogo);

    if (!eq || p.reserva) continue;

    if (eq.tipo_control === "vsd") {
      const puntos = puntosCurvaVsd(eq.id);

      if (puntos.length < 2) {
        alertas.push({
          tipo: "warn",
          texto: `El equipo VSD ${eq.modelo} solo tiene ${puntos.length} punto de curva. El consumo será estimado de forma proporcional.`,
        });
      }

      if (puntos.length >= 2) {
        alertas.push({
          tipo: "ok",
          texto: `El equipo VSD ${eq.modelo} tiene ${puntos.length} puntos de curva cargados para interpolación.`,
        });
      }
    }
  }  

  return alertas;
}

function renderAlertasTecnicas() {
  const alertas = generarAlertasTecnicas();

  if (alertas.length === 0) {
    return `
      <section class="card">
        <h2>5. Alertas técnicas</h2>
        <p class="alert ok-alert">No se detectaron observaciones técnicas críticas.</p>
      </section>
    `;
  }

  return `
    <section class="card">
      <h2>5. Alertas técnicas</h2>

      <div class="alerts">
        ${alertas
          .map((a) => {
            return `
              <div class="alert ${
                a.tipo === "error"
                  ? "error-alert"
                  : a.tipo === "ok"
                  ? "ok-alert"
                  : "warn-alert"
              }">
                ${a.texto}
              </div>
            `;
          })
          .join("")}
      </div>
    </section>
  `;
}

function renderResumen() {
  const cliente = totalesCliente();
  const propuesta = totalesPropuesta();

  const spCliente = specificPower(cliente.kw, cliente.cfm);
  const spPropuesta = specificPower(propuesta.kw, propuesta.cfm);

  return `
    <section class="card">
      <h2>6. Resumen técnico preliminar</h2>

      <div class="summary-grid">
        <div class="kpi">
          <span>Cliente HP total</span>
          <strong>${numero(cliente.hp, 1)} HP</strong>
        </div>

        <div class="kpi">
          <span>Propuesta HP total</span>
          <strong>${numero(propuesta.hp, 1)} HP</strong>
        </div>

        <div class="kpi">
          <span>Cliente caudal total</span>
          <strong>${numero(cliente.cfm, 1)} cfm</strong>
        </div>

        <div class="kpi">
          <span>Propuesta caudal total</span>
          <strong>${numero(propuesta.cfm, 1)} cfm</strong>
        </div>

        <div class="kpi">
          <span>Cliente caudal corregido</span>
          <strong>${numero(cliente.cfmCorregido, 1)} cfm</strong>
        </div>

        <div class="kpi">
          <span>Propuesta caudal corregido</span>
          <strong>${numero(propuesta.cfmCorregido, 1)} cfm</strong>
        </div>

        <div class="kpi">
          <span>Cliente kW estimado</span>
          <strong>${numero(cliente.kw, 2)} kW</strong>
        </div>

        <div class="kpi">
          <span>Propuesta kW package</span>
          <strong>${numero(propuesta.kw, 2)} kW</strong>
        </div>

        <div class="kpi">
          <span>Cliente potencia específica</span>
          <strong>${numero(spCliente, 2)} kW/100 cfm</strong>
        </div>

        <div class="kpi">
          <span>Propuesta potencia específica</span>
          <strong>${numero(spPropuesta, 2)} kW/100 cfm</strong>
        </div>
      </div>

      <p class="note">
        Este resumen todavía es técnico preliminar. En el siguiente paso agregaremos horario único,
        demanda por bloque, kWh/año, costo anual y ahorro.
      </p>
    </section>
  `;
}

function renderResumenEnergetico() {
  const energia = calcularEnergiaAnual();

  return `
    <section class="card">
      <h2>7. Resumen energético anual</h2>

      <div class="summary-grid">
        <div class="kpi">
          <span>Consumo cliente</span>
          <strong>${numero(energia.kwhCliente, 0)} kWh/año</strong>
        </div>

        <div class="kpi">
          <span>Consumo propuesta</span>
          <strong>${numero(energia.kwhPropuesta, 0)} kWh/año</strong>
        </div>

        <div class="kpi">
          <span>Ahorro energético</span>
          <strong>${numero(energia.ahorroKwh, 0)} kWh/año</strong>
        </div>

        <div class="kpi">
          <span>Ahorro energético %</span>
          <strong>${numero(energia.ahorroPct, 1)}%</strong>
        </div>

        <div class="kpi">
          <span>Costo cliente USD</span>
          <strong>USD ${numero(energia.costoCliente.usd, 2)}</strong>
        </div>

        <div class="kpi">
          <span>Costo propuesta USD</span>
          <strong>USD ${numero(energia.costoPropuesta.usd, 2)}</strong>
        </div>

        <div class="kpi">
          <span>Ahorro USD</span>
          <strong>USD ${numero(energia.ahorro.usd, 2)}</strong>
        </div>

        <div class="kpi">
          <span>Ahorro PEN</span>
          <strong>S/ ${numero(energia.ahorro.pen, 2)}</strong>
        </div>

        <div class="kpi">
          <span>CO₂ cliente</span>
          <strong>${numero(energia.co2ClienteTon, 2)} tCO₂/año</strong>
        </div>

        <div class="kpi">
          <span>CO₂ propuesta</span>
          <strong>${numero(energia.co2PropuestaTon, 2)} tCO₂/año</strong>
        </div>
      </div>

      <h3>Detalle por bloque horario</h3>

      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Bloque</th>
              <th>Demanda</th>
              <th>Horas/año</th>
              <th>kW cliente</th>
              <th>kW propuesta</th>
              <th>kWh cliente</th>
              <th>kWh propuesta</th>
            </tr>
          </thead>
          <tbody>
            ${energia.detalleBloques
              .map((b) => {
                return `
                  <tr>
                    <td>${b.descripcion}</td>
                    <td>${numero(b.demandaPct, 1)}%</td>
                    <td>${numero(b.horasAnuales, 1)}</td>
                    <td>${numero(b.kwClienteBloque, 2)}</td>
                    <td>${numero(b.kwPropuestaBloque, 2)}</td>
                    <td>${numero(b.kwhClienteBloque, 0)}</td>
                    <td>${numero(b.kwhPropuestaBloque, 0)}</td>
                  </tr>
                `;
              })
              .join("")}
          </tbody>
        </table>
      </div>

      <p class="note">
        La participación se calcula automáticamente según la capacidad nominal de cada
        equipo activo. La demanda del bloque se distribuye proporcionalmente entre dichos
        equipos. En velocidad fija se considera consumo en vacío cuando existe dato de
        zero flow. En VSD se usa interpolación cuando el catálogo tiene varios puntos de curva.
      </p>
    </section>
  `;
}

function renderDiagnosticoVsd() {
  const filas = calcularDetalleVsdPorHorario();

  if (filas.length === 0) {
    return "";
  }

  return `
    <section class="card">
      <h2>7.1. Validación de cálculo VSD</h2>

      <p class="info">
        Esta tabla permite verificar que los compresores VSD estén calculando su consumo mediante la curva cargada desde CAGI.
      </p>

      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Equipo</th>
              <th>Presión</th>
              <th>Bloque</th>
              <th>Demanda</th>
              <th>Participación</th>
              <th>Carga efectiva</th>
              <th>CFM requerido</th>
              <th>kW calculado</th>
              <th>Curva</th>
              <th>Método</th>
            </tr>
          </thead>
          <tbody>
            ${filas
              .map((f) => {
                return `
                  <tr>
                    <td>${f.equipo}</td>
                    <td>${numero(f.presion, 0)} psi</td>
                    <td>${f.bloque}</td>
                    <td>${numero(f.demandaPct, 1)}%</td>
                    <td>${numero(f.participacionPct, 1)}%</td>
                    <td>${numero(f.cargaRelativaPct, 1)}%</td>
                    <td>${numero(f.demandaCfm, 1)} cfm</td>
                    <td><strong>${numero(f.kwInterpolado, 2)} kW</strong></td>
                    <td>${f.puntosCurva} puntos</td>
                    <td>${f.metodo}</td>
                  </tr>
                `;
              })
              .join("")}
          </tbody>
        </table>
      </div>
    </section>
  `;
}

function renderGraficos() {
  return `
    <section class="card">
      <div class="section-header">
        <h2>8. Gráficos comparativos</h2>
        <button onclick="window.appActions.generarPDF()">Descargar PDF</button>
      </div>

      <div class="charts-grid">
        <div class="chart-card">
          <h3>Consumo anual</h3>
          <div class="chart-box">
            <canvas id="chartConsumo"></canvas>
          </div>
        </div>

        <div class="chart-card">
          <h3>Costo anual USD</h3>
          <div class="chart-box">
            <canvas id="chartCosto"></canvas>
          </div>
        </div>

        <div class="chart-card">
          <h3>Potencia específica</h3>
          <div class="chart-box">
            <canvas id="chartPotenciaEspecifica"></canvas>
          </div>
        </div>
      </div>
    </section>
  `;
}

function dibujarGraficos() {
  const energia = calcularEnergiaAnual();

  const cliente = totalesCliente();
  const propuesta = totalesPropuesta();

  const spCliente = specificPower(cliente.kw, cliente.cfm);
  const spPropuesta = specificPower(propuesta.kw, propuesta.cfm);

  if (graficoConsumo) graficoConsumo.destroy();
  if (graficoCosto) graficoCosto.destroy();
  if (graficoPotenciaEspecifica) graficoPotenciaEspecifica.destroy();

  const ctxConsumo = document.getElementById("chartConsumo");
  const ctxCosto = document.getElementById("chartCosto");
  const ctxPotencia = document.getElementById("chartPotenciaEspecifica");

  if (!ctxConsumo || !ctxCosto || !ctxPotencia) return;

  const pluginValoresBarras = {
    id: "valoresBarras",
    afterDatasetsDraw(chart) {
      const { ctx } = chart;

      ctx.save();
      ctx.font = "bold 12px Arial";
      ctx.fillStyle = "#0b1f36";
      ctx.textAlign = "center";
      ctx.textBaseline = "bottom";

      chart.data.datasets.forEach((dataset, datasetIndex) => {
        const meta = chart.getDatasetMeta(datasetIndex);

        meta.data.forEach((bar, index) => {
          const valor = dataset.data[index];

          if (!Number.isFinite(valor)) return;

          ctx.fillText(
            numero(valor, valor > 100 ? 0 : 2),
            bar.x,
            bar.y - 6
          );
        });
      });

      ctx.restore();
    },
  };

  graficoConsumo = new Chart(ctxConsumo, {
    type: "bar",
    data: {
      labels: ["Cliente actual", "Propuesta"],
      datasets: [
        {
          label: "kWh/año",
          data: [energia.kwhCliente, energia.kwhPropuesta],
          backgroundColor: ["#3B82A0", "#10B3B6"],
          borderColor: ["#2C6F86", "#0C8F92"],
          borderWidth: 1,
        },
      ],
    },
    plugins: [pluginValoresBarras],
    options: {
      responsive: true,
      maintainAspectRatio: false,
      layout: {
        padding: {
          top: 24,
        },
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: (ctx) => `${numero(ctx.raw, 0)} kWh/año`,
          },
        },
      },
      scales: {
        y: {
          beginAtZero: true,
          suggestedMax: Math.max(energia.kwhCliente, energia.kwhPropuesta) * 1.2,
        },
      },
    },
  });

  graficoCosto = new Chart(ctxCosto, {
    type: "bar",
    data: {
      labels: ["Cliente actual", "Propuesta"],
      datasets: [
        {
          label: "USD/año",
          data: [energia.costoCliente.usd, energia.costoPropuesta.usd],
          backgroundColor: ["#D97706", "#22C55E"],
          borderColor: ["#A85F04", "#15803D"],
          borderWidth: 1,
        },
      ],
    },
    plugins: [pluginValoresBarras],
    options: {
      responsive: true,
      maintainAspectRatio: false,
      layout: {
        padding: {
          top: 24,
        },
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: (ctx) => `USD ${numero(ctx.raw, 2)}`,
          },
        },
      },
      scales: {
        y: {
          beginAtZero: true,
          suggestedMax: Math.max(energia.costoCliente.usd, energia.costoPropuesta.usd) * 1.2,
        },
      },
    },
  });

  graficoPotenciaEspecifica = new Chart(ctxPotencia, {
    type: "bar",
    data: {
      labels: ["Cliente actual", "Propuesta"],
      datasets: [
        {
          label: "kW/100 cfm",
          data: [spCliente, spPropuesta],
          backgroundColor: ["#7C3AED", "#06B6D4"],
          borderColor: ["#5B21B6", "#0891B2"],
          borderWidth: 1,
        },
      ],
    },
    plugins: [pluginValoresBarras],
    options: {
      responsive: true,
      maintainAspectRatio: false,
      layout: {
        padding: {
          top: 24,
        },
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: (ctx) => `${numero(ctx.raw, 2)} kW/100 cfm`,
          },
        },
      },
      scales: {
        y: {
          beginAtZero: true,
          suggestedMax: Math.max(spCliente, spPropuesta) * 1.25,
        },
      },
    },
  });
}


function rutaPublica(archivo) {
  return `${import.meta.env.BASE_URL}${String(archivo).replace(/^\/+/, "")}`;
}

function cargarImagenComoDataURL(url) {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";

    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;

        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0);

        resolve(canvas.toDataURL("image/png"));
      } catch (error) {
        console.warn("No se pudo convertir la imagen para el PDF:", url, error);
        resolve(null);
      }
    };

    img.onerror = () => {
      console.warn("No se pudo cargar la imagen para el PDF:", url);
      resolve(null);
    };

    img.src = url;
  });
}

async function generarPDF() {

  dibujarGraficos();
  await new Promise((resolve) => setTimeout(resolve, 300));

  const doc = new jsPDF("p", "mm", "a4");
  const logoSaircom = await cargarImagenComoDataURL(
    rutaPublica("logo_saircom.png")
  );

  const p = estado.proyecto;
  const cliente = totalesCliente();
  const propuesta = totalesPropuesta();
  const energia = calcularEnergiaAnual();
  const alertas = generarAlertasTecnicas();

  const margen = 14;
  const anchoPagina = doc.internal.pageSize.getWidth();
  const altoPagina = doc.internal.pageSize.getHeight();

  function header(titulo) {
    doc.setFillColor(15, 76, 117);
    doc.rect(0, 0, anchoPagina, 20, "F");

    if (logoSaircom) {
      if (logoSaircom) {
        doc.addImage(logoSaircom, "PNG", margen, 4.5, 38, 11);
      } else {
        doc.setFont("helvetica", "bold");
        doc.setFontSize(12);
        doc.setTextColor(255, 255, 255);
        doc.text("SAIRCOM", margen, 12);
      }
    } else {
      doc.setTextColor(255, 255, 255);
      doc.setFontSize(11);
      doc.setFont("helvetica", "bold");
      doc.text("SAIRCOM", margen, 12);
    }

    doc.setTextColor(255, 255, 255);
    doc.setFontSize(10);
    doc.setFont("helvetica", "bold");
    doc.text(titulo, anchoPagina - margen, 12, { align: "right" });

    doc.setTextColor(0, 0, 0);
  }

  function footer() {
    const pagina = doc.internal.getNumberOfPages();

    doc.setFontSize(8);
    doc.setTextColor(110, 110, 110);
    doc.text(`Página ${pagina}`, anchoPagina - margen, altoPagina - 8, {
      align: "right",
    });

    doc.text("Comparador energético de compresores - desarrollado por Abraham Yauri", margen, altoPagina - 8);
    doc.setTextColor(0, 0, 0);
  }

  function tituloSeccion(texto, y) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(14);
    doc.setTextColor(15, 76, 117);
    doc.text(texto, margen, y);
    doc.setTextColor(0, 0, 0);
  }

  // =========================
  // PÁGINA 1 - PORTADA
  // =========================
  header("Reporte comparativo v0.1");

  doc.setFont("helvetica", "bold");
  doc.setFontSize(23);
  doc.setTextColor(15, 76, 117);
  doc.text("Comparativo energético", anchoPagina / 2, 48, {
    align: "center",
  });

  doc.setFontSize(16);
  doc.text("Sistema de aire comprimido", anchoPagina / 2, 59, {
    align: "center",
  });

  doc.setDrawColor(15, 76, 117);
  doc.setLineWidth(0.5);
  doc.line(45, 66, anchoPagina - 45, 66);

  doc.setTextColor(0, 0, 0);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(11);

  autoTable(doc, {
    startY: 82,
    theme: "grid",
    head: [["Campo", "Detalle"]],
    body: [
      ["Cliente", p.cliente || "-"],
      ["Planta", p.planta || "-"],
      ["Sala", p.sala || "-"],
      ["Responsable", p.responsable || "-"],
      ["Fecha", p.fecha || "-"],
      ["Tarifa eléctrica", `${p.moneda} ${numero(p.tarifaElectrica, 4)} / kWh`],
      ["Tipo de cambio", numero(p.tipoCambio, 2)],
      ["Altitud", `${numero(p.altitudMsnm, 0)} m.s.n.m.`],
      ["Presión referencia", `${numero(p.presionReferencia, 1)} ${p.unidadPresion}`],
    ],
    styles: {
      fontSize: 10,
      cellPadding: 3,
    },
    headStyles: {
      fillColor: [15, 76, 117],
    },
    columnStyles: {
      0: { fontStyle: "bold", cellWidth: 55 },
      1: { cellWidth: 115 },
    },
    margin: { left: margen, right: margen },
  });

  const yResumenEjecutivo = doc.lastAutoTable.finalY + 14;

  const hayAhorro = energia.ahorroKwh >= 0;
  const tituloEnergia = hayAhorro ? "Ahorro energético anual" : "Incremento energético anual";
  const tituloCosto = hayAhorro ? "Ahorro económico anual" : "Incremento económico anual";
  const tituloPorcentaje = hayAhorro ? "Ahorro porcentual" : "Incremento porcentual";

  tituloSeccion("Resumen ejecutivo", yResumenEjecutivo);

  autoTable(doc, {
    startY: yResumenEjecutivo + 8,
    theme: "grid",
    head: [["Indicador", "Valor"]],
    body: [
      [
        tituloEnergia,
        `${numero(Math.abs(energia.ahorroKwh), 0)} kWh/año`
      ],
      [
        tituloCosto,
        `USD ${numero(Math.abs(energia.ahorro.usd), 2)} / S/ ${numero(Math.abs(energia.ahorro.pen), 2)}`
      ],
      [
        tituloPorcentaje,
        `${numero(Math.abs(energia.ahorroPct), 1)}%`
      ],
      [
        energia.co2ClienteTon - energia.co2PropuestaTon >= 0
          ? "Reducción CO₂"
          : "Incremento CO₂",
        `${numero(Math.abs(energia.co2ClienteTon - energia.co2PropuestaTon), 2)} tCO₂/año`
      ],
    ],
    styles: {
      fontSize: 10,
      cellPadding: 3,
    },
    headStyles: {
      fillColor: hayAhorro ? [8, 127, 91] : [180, 35, 24],
    },
    columnStyles: {
      0: { fontStyle: "bold", cellWidth: 75 },
      1: { cellWidth: 95 },
    },
    margin: { left: margen, right: margen },
  });

  footer();

  // =========================
  // PÁGINA 2 - RESUMEN TÉCNICO
  // =========================
  doc.addPage();
  header("Resumen técnico");

  tituloSeccion("Resumen técnico preliminar", 32);

  autoTable(doc, {
    startY: 40,
    theme: "grid",
    head: [["Parámetro", "Cliente actual", "Propuesta"]],
    body: [
      ["HP total", `${numero(cliente.hp, 1)} HP`, `${numero(propuesta.hp, 1)} HP`],
      ["Caudal nominal total", `${numero(cliente.cfm, 1)} cfm`, `${numero(propuesta.cfm, 1)} cfm`],
      ["Caudal corregido por altura", `${numero(cliente.cfmCorregido, 1)} cfm`, `${numero(propuesta.cfmCorregido, 1)} cfm`],
      ["kW estimado / package", `${numero(cliente.kw, 2)} kW`, `${numero(propuesta.kw, 2)} kW`],
      [
        "Potencia específica",
        `${numero(specificPower(cliente.kw, cliente.cfm), 2)} kW/100 cfm`,
        `${numero(specificPower(propuesta.kw, propuesta.cfm), 2)} kW/100 cfm`,
      ],
    ],
    styles: { fontSize: 9, cellPadding: 3 },
    headStyles: { fillColor: [15, 76, 117] },
    margin: { left: margen, right: margen },
  });

  tituloSeccion("Compresores actuales del cliente", doc.lastAutoTable.finalY + 14);

  autoTable(doc, {
    startY: doc.lastAutoTable.finalY + 20,
    theme: "grid",
    head: [["Equipo", "HP", "Caudal", "Presión", "Control", "Participación", "Reserva"]],
    body: estado.compresoresCliente.map((c) => [
      `${c.marca || "-"} ${c.modelo || c.nombre || "-"}`,
      `${numero(c.hp, 1)}`,
      `${numero(c.caudalCfm, 1)} cfm`,
      `${numero(c.presion, 1)} ${c.unidadPresion}`,
      c.tipoControl,
      `${numero(participacionClienteCalculada(c), 1)}%`,
      c.reserva ? "Sí" : "No",
    ]),
    styles: { fontSize: 8, cellPadding: 2.5 },
    headStyles: { fillColor: [15, 76, 117] },
    margin: { left: margen, right: margen },
  });

  tituloSeccion("Compresores propuestos", doc.lastAutoTable.finalY + 14);

  autoTable(doc, {
    startY: doc.lastAutoTable.finalY + 20,
    theme: "grid",
    head: [["Equipo", "HP", "Caudal", "Presión", "Tipo", "kW package", "Participación", "Reserva"]],
    body: estado.compresoresPropuestos.map((p) => {
      const eq = getEquipoCatalogo(p.idCatalogo);

      return [
        descripcionEquipoCatalogo(p.idCatalogo),
        eq ? `${numero(eq.hp, 1)}` : "-",
        eq ? `${numero(eq.capacidad_cfm, 1)} cfm` : "-",
        eq ? `${numero(eq.presion_psig, 1)} psi` : "-",
        eq ? eq.tipo_control : "-",
        eq ? `${numero(eq.input_power_kw, 2)} kW` : "-",
        `${numero(participacionPropuestaCalculada(p), 1)}%`,
        p.reserva ? "Sí" : "No",
      ];
    }),
    styles: { fontSize: 8, cellPadding: 2.5 },
    headStyles: { fillColor: [15, 76, 117] },
    margin: { left: margen, right: margen },
  });

  footer();

  // =========================
  // PÁGINA 3 - RESUMEN ENERGÉTICO
  // =========================
  doc.addPage();
  header("Resumen energético");

  tituloSeccion("Resumen energético anual", 32);

  autoTable(doc, {
    startY: 40,
    theme: "grid",
    head: [["Parámetro", "Cliente actual", "Propuesta", "Diferencia / ahorro"]],
    body: [
      [
        "Consumo anual",
        `${numero(energia.kwhCliente, 0)} kWh/año`,
        `${numero(energia.kwhPropuesta, 0)} kWh/año`,
        `${numero(energia.ahorroKwh, 0)} kWh/año`,
      ],
      [
        "Costo anual USD",
        `USD ${numero(energia.costoCliente.usd, 2)}`,
        `USD ${numero(energia.costoPropuesta.usd, 2)}`,
        `USD ${numero(energia.ahorro.usd, 2)}`,
      ],
      [
        "Costo anual PEN",
        `S/ ${numero(energia.costoCliente.pen, 2)}`,
        `S/ ${numero(energia.costoPropuesta.pen, 2)}`,
        `S/ ${numero(energia.ahorro.pen, 2)}`,
      ],
      [
        "Ahorro porcentual",
        "-",
        "-",
        `${numero(energia.ahorroPct, 1)}%`,
      ],
      [
        "Emisiones CO2",
        `${numero(energia.co2ClienteTon, 2)} tCO2/año`,
        `${numero(energia.co2PropuestaTon, 2)} tCO2/año`,
        `${numero(energia.co2ClienteTon - energia.co2PropuestaTon, 2)} tCO2/año`,
      ],
    ],
    styles: { fontSize: 9, cellPadding: 3 },
    headStyles: { fillColor: [15, 76, 117] },
    margin: { left: margen, right: margen },
  });

  tituloSeccion("Detalle por bloque horario", doc.lastAutoTable.finalY + 14);

  autoTable(doc, {
    startY: doc.lastAutoTable.finalY + 20,
    theme: "grid",
    head: [["Bloque", "Demanda", "Horas/año", "kW cliente", "kW propuesta", "kWh cliente", "kWh propuesta"]],
    body: energia.detalleBloques.map((b) => [
      b.descripcion,
      `${numero(b.demandaPct, 1)}%`,
      `${numero(b.horasAnuales, 1)}`,
      `${numero(b.kwClienteBloque, 2)}`,
      `${numero(b.kwPropuestaBloque, 2)}`,
      `${numero(b.kwhClienteBloque, 0)}`,
      `${numero(b.kwhPropuestaBloque, 0)}`,
    ]),
    styles: { fontSize: 8, cellPadding: 2.5 },
    headStyles: { fillColor: [15, 76, 117] },
    margin: { left: margen, right: margen },
  });

  if (alertas.length > 0) {
    tituloSeccion("Observaciones técnicas automáticas", doc.lastAutoTable.finalY + 14);

    autoTable(doc, {
      startY: doc.lastAutoTable.finalY + 20,
      theme: "grid",
      head: [["Tipo", "Observación"]],
      body: alertas.map((a) => [
        a.tipo === "error" ? "Crítica" : "Advertencia",
        a.texto,
      ]),
      styles: { fontSize: 8, cellPadding: 2.5 },
      headStyles: { fillColor: [15, 76, 117] },
      margin: { left: margen, right: margen },
    });
  }

  doc.setFontSize(8);
  doc.setTextColor(90, 90, 90);
  doc.text(
    "Nota: Los cálculos son estimados y dependen de la calidad de los datos ingresados. Para equipos propuestos se usa Total Package Input Power. Para equipos del cliente, si no existe medición real, se estima la potencia a partir de HP y eficiencia de motor.",
    margen,
    altoPagina - 18,
    { maxWidth: 180 }
  );
  doc.setTextColor(0, 0, 0);

  footer();

  // =========================
  // PÁGINA VSD - VALIDACIÓN DE CÁLCULO
  // =========================

  const detalleVsd = calcularDetalleVsdPorHorario();

  if (detalleVsd.length > 0) {
    doc.addPage();
    header("Validación VSD");

    tituloSeccion("Validación de cálculo VSD", 32);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.setTextColor(80, 80, 80);
    doc.text(
      "Esta sección verifica que los compresores VSD sean calculados mediante interpolación de la curva cargada desde CAGI.",
      margen,
      40,
      { maxWidth: 180 }
    );
    doc.setTextColor(0, 0, 0);

    autoTable(doc, {
      startY: 50,
      theme: "grid",
      head: [[
        "Equipo",
        "Presión",
        "Bloque",
        "Demanda",
        "Participación",
        "Carga efectiva",
        "CFM requerido",
        "kW calculado",
        "Curva",
        "Método"
      ]],
      body: detalleVsd.map((f) => [
        f.equipo,
        `${numero(f.presion, 0)} psi`,
        f.bloque,
        `${numero(f.demandaPct, 1)}%`,
        `${numero(f.participacionPct, 1)}%`,
        `${numero(f.cargaRelativaPct, 1)}%`,
        `${numero(f.demandaCfm, 1)} cfm`,
        `${numero(f.kwInterpolado, 2)} kW`,
        `${f.puntosCurva} puntos`,
        f.metodo,
      ]),
      styles: {
        fontSize: 7,
        cellPadding: 2,
      },
      headStyles: {
        fillColor: [15, 76, 117],
      },
      margin: { left: margen, right: margen },
    });

    const yNotaVsd = doc.lastAutoTable.finalY + 10;

    doc.setFontSize(8);
    doc.setTextColor(90, 90, 90);
    doc.text(
      "Nota: Para equipos VSD, el consumo se calcula interpolando entre los puntos de capacidad e input power disponibles en la curva CAGI. Si solo existe un punto, el cálculo se realiza de forma proporcional y debe revisarse.",
      margen,
      yNotaVsd,
      { maxWidth: 180 }
    );
    doc.setTextColor(0, 0, 0);

    footer();
  }

  // =========================
  // PÁGINA FINAL - GRÁFICOS
  // =========================
  doc.addPage();
  header("Gráficos comparativos");

  tituloSeccion("Gráficos comparativos", 32);

  const chartConsumo = document.getElementById("chartConsumo");
  const chartCosto = document.getElementById("chartCosto");
  const chartPotencia = document.getElementById("chartPotenciaEspecifica");

  const grafW = 82;
  const grafH = 62;

  const xIzq = margen;
  const xDer = margen + grafW + 14;
  const xCentro = (anchoPagina - grafW) / 2;

  function insertarGraficoPDF(canvas, titulo, x, y) {
    if (!canvas) return;

    doc.setDrawColor(210, 225, 235);
    doc.setFillColor(248, 251, 253);
    doc.roundedRect(x - 2, y - 8, grafW + 4, grafH + 16, 3, 3, "FD");

    doc.setFont("helvetica", "bold");
    doc.setFontSize(10);
    doc.setTextColor(15, 76, 117);
    doc.text(titulo, x, y - 2);

    const img = canvas.toDataURL("image/png", 1.0);
    doc.addImage(img, "PNG", x, y + 2, grafW, grafH);

    doc.setTextColor(0, 0, 0);
  }

  insertarGraficoPDF(chartConsumo, "Consumo anual", xIzq, 48);
  insertarGraficoPDF(chartCosto, "Costo anual USD", xDer, 48);
  insertarGraficoPDF(chartPotencia, "Potencia específica", xCentro, 128);

  footer();

  const nombreCliente = (p.cliente || "CLIENTE")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_");

  doc.save(`COMPARATIVO_COMPRESORES_${nombreCliente}.pdf`);
}

const STORAGE_KEY = "saircom_comparador_proyecto_v1";

function guardarProyectoLocal() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(estado));
  alert("Proyecto guardado correctamente en este navegador.");
}

function cargarProyectoLocal() {
  const data = localStorage.getItem(STORAGE_KEY);

  if (!data) {
    alert("No hay ningún proyecto guardado.");
    return;
  }

  try {
    estado = JSON.parse(data);
    render();
    alert("Proyecto cargado correctamente.");
  } catch (error) {
    console.error(error);
    alert("No se pudo cargar el proyecto guardado.");
  }
}

function limpiarProyecto() {
  const confirmar = confirm("¿Seguro que deseas limpiar el proyecto actual?");

  if (!confirmar) return;

  localStorage.removeItem(STORAGE_KEY);

  estado = {
    proyecto: {
      cliente: "",
      planta: "",
      sala: "",
      responsable: "",
      fecha: new Date().toISOString().slice(0, 10),
      moneda: "USD",
      tipoCambio: 3.75,
      tarifaElectrica: 0.08,
      altitudMsnm: 0,
      presionReferencia: 115,
      unidadPresion: "psi",
    },
    horario: [
      {
        id: crypto.randomUUID(),
        descripcion: "Lunes a viernes",
        diasPorSemana: 5,
        horaInicio: "08:00",
        horaFin: "18:00",
        demandaPct: 80,
      },
    ],
    compresoresCliente: [],
    compresoresPropuestos: [],
  };

  render();
}

function limpiarTextoArchivo(texto) {
  return String(texto || "CLIENTE")
    .toUpperCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 50);
}

function nombreArchivoProyectoJson() {
  const cliente = limpiarTextoArchivo(estado.proyecto.cliente || "CLIENTE");
  const planta = limpiarTextoArchivo(estado.proyecto.planta || "");
  const fecha = estado.proyecto.fecha || new Date().toISOString().slice(0, 10);

  const partes = ["COMPARATIVO", cliente];

  if (planta) partes.push(planta);

  partes.push(fecha);

  return `${partes.join("_")}.json`;
}

function exportarProyectoJson() {
  const payload = {
    tipo: "SAIRCOM_COMPARADOR_PROYECTO",
    version: "1.0.0",
    exportadoEn: new Date().toISOString(),
    estado,
  };

  const contenido = JSON.stringify(payload, null, 2);

  const blob = new Blob([contenido], {
    type: "application/json;charset=utf-8",
  });

  const url = URL.createObjectURL(blob);

  const enlace = document.createElement("a");
  enlace.href = url;
  enlace.download = nombreArchivoProyectoJson();

  document.body.appendChild(enlace);
  enlace.click();
  enlace.remove();

  URL.revokeObjectURL(url);
}

function solicitarImportarProyectoJson() {
  const input = document.getElementById("inputImportarProyectoJson");

  if (!input) {
    alert("No se encontró el selector de archivo para importar.");
    return;
  }

  input.click();
}

function estadoBase() {
  return {
    proyecto: {
      cliente: "",
      planta: "",
      sala: "",
      responsable: "",
      fecha: new Date().toISOString().slice(0, 10),
      moneda: "USD",
      tipoCambio: 3.75,
      tarifaElectrica: 0.08,
      altitudMsnm: 0,
      presionReferencia: 115,
      unidadPresion: "psi",
    },
    horario: [
      {
        id: crypto.randomUUID(),
        descripcion: "Lunes a viernes",
        diasPorSemana: 5,
        horaInicio: "08:00",
        horaFin: "18:00",
        demandaPct: 80,
      },
    ],
    compresoresCliente: [],
    compresoresPropuestos: [],
  };
}

function filtrosDesdeEquipoCatalogo(idCatalogo) {
  const eq = getEquipoCatalogo(idCatalogo);

  if (!eq) {
    return {
      filtroTipo: "",
      filtroFamilia: "",
      filtroHp: "",
      filtroPresion: "",
    };
  }

  return {
    filtroTipo: eq.tipo_control || "",
    filtroFamilia: obtenerFamiliaEquipo(eq),
    filtroHp: eq.hp ?? "",
    filtroPresion: eq.presion_psig ?? "",
  };
}

function normalizarEstadoImportado(data) {
  const base = estadoBase();

  const nuevoEstado = {
    proyecto: {
      ...base.proyecto,
      ...(data.proyecto || {}),
    },
    horario: Array.isArray(data.horario) ? data.horario : base.horario,
    compresoresCliente: Array.isArray(data.compresoresCliente)
      ? data.compresoresCliente
      : [],
    compresoresPropuestos: Array.isArray(data.compresoresPropuestos)
      ? data.compresoresPropuestos
      : [],
  };

  nuevoEstado.horario = nuevoEstado.horario.map((h) => ({
    id: h.id || crypto.randomUUID(),
    descripcion: h.descripcion || "Horario",
    diasPorSemana: Number(h.diasPorSemana || 0),
    horaInicio: h.horaInicio || "08:00",
    horaFin: h.horaFin || "18:00",
    demandaPct: Number(h.demandaPct || 0),
  }));

  nuevoEstado.compresoresCliente = nuevoEstado.compresoresCliente.map((c, index) => ({
    id: c.id || crypto.randomUUID(),
    nombre: c.nombre || `Compresor cliente ${index + 1}`,
    marca: c.marca || "",
    modelo: c.modelo || "",
    hp: Number(c.hp || 0),
    caudalCfm: Number(c.caudalCfm || 0),
    presion: Number(c.presion || 0),
    unidadPresion: c.unidadPresion || "psi",
    tipoControl: c.tipoControl || "desconocido",
    eficienciaMotor: Number(c.eficienciaMotor || 0.9),
    inputPowerKwMedido: c.inputPowerKwMedido ?? "",
    reserva: Boolean(c.reserva),
  }));

  nuevoEstado.compresoresPropuestos = nuevoEstado.compresoresPropuestos.map((p) => {
    const filtros = filtrosDesdeEquipoCatalogo(p.idCatalogo);

    return {
      id: p.id || crypto.randomUUID(),

      filtroTipo: p.filtroTipo ?? filtros.filtroTipo,
      filtroFamilia: p.filtroFamilia ?? filtros.filtroFamilia,
      filtroHp: p.filtroHp ?? filtros.filtroHp,
      filtroPresion: p.filtroPresion ?? filtros.filtroPresion,

      idCatalogo: p.idCatalogo || "",
      reserva: Boolean(p.reserva),
    };
  });

  return nuevoEstado;
}

function validarProyectoImportado(data) {
  if (!data || typeof data !== "object") {
    return "El archivo no contiene un objeto JSON válido.";
  }

  const estadoImportado = data.estado || data;

  if (!estadoImportado.proyecto) {
    return "El archivo no contiene la sección proyecto.";
  }

  if (!Array.isArray(estadoImportado.horario)) {
    return "El archivo no contiene la sección horario como lista.";
  }

  if (!Array.isArray(estadoImportado.compresoresCliente)) {
    return "El archivo no contiene la sección compresoresCliente como lista.";
  }

  if (!Array.isArray(estadoImportado.compresoresPropuestos)) {
    return "El archivo no contiene la sección compresoresPropuestos como lista.";
  }

  return null;
}

function importarProyectoJsonDesdeInput(input) {
  const archivo = input.files?.[0];

  if (!archivo) return;

  const lector = new FileReader();

  lector.onload = () => {
    try {
      const data = JSON.parse(lector.result);
      const error = validarProyectoImportado(data);

      if (error) {
        alert(`No se pudo importar el proyecto.\n\n${error}`);
        input.value = "";
        return;
      }

      const confirmar = confirm(
        "Esto reemplazará el proyecto actual con el contenido del archivo JSON. ¿Deseas continuar?"
      );

      if (!confirmar) {
        input.value = "";
        return;
      }

      const estadoImportado = data.estado || data;

      estado = normalizarEstadoImportado(estadoImportado);

      localStorage.setItem(STORAGE_KEY, JSON.stringify(estado));

      render();

      alert("Proyecto importado correctamente.");
    } catch (error) {
      console.error(error);
      alert("No se pudo leer el archivo. Verifica que sea un JSON válido.");
    } finally {
      input.value = "";
    }
  };

  lector.onerror = () => {
    alert("No se pudo leer el archivo seleccionado.");
    input.value = "";
  };

  lector.readAsText(archivo);
}

function render() {
  app.innerHTML = `
    <header class="hero">
      <div>
        <h1>Calculadora Energetica SAIRCOM</h1>
        <p>Etapa 1: comparación eléctrica estacionaria con participación calculada automáticamente.</p>
      </div>
    </header>

    <main>
      <section class="card">
        <div class="section-header">
          <h2>Acciones del proyecto</h2>
          <div class="actions-row">
            <button onclick="window.appActions.guardarProyectoLocal()">Guardar proyecto</button>
            <button onclick="window.appActions.cargarProyectoLocal()">Cargar proyecto</button>

            <button onclick="window.appActions.exportarProyectoJson()">Exportar JSON</button>
            <button onclick="window.appActions.solicitarImportarProyectoJson()">Importar JSON</button>

            <button class="danger" onclick="window.appActions.limpiarProyecto()">Limpiar</button>

            <input
              id="inputImportarProyectoJson"
              type="file"
              accept=".json,application/json"
              style="display: none"
              onchange="window.appActions.importarProyectoJsonDesdeInput(this)"
            />
          </div>
        </div>
        <p class="info">
          El guardado local funciona solo en este navegador. Usa Exportar JSON / Importar JSON para mover un proyecto entre laptop, celular u otra computadora.
        </p>
      </section>

      ${renderDatosProyecto()}
      ${renderHorario()}
      ${renderCompresoresCliente()}
      ${renderCompresoresPropuestos()}
      ${renderAlertasTecnicas()}
      ${renderResumen()}
      ${renderResumenEnergetico()}
      ${renderDiagnosticoVsd()}
      ${renderGraficos()}
    </main>
    
    <div class="mobile-bottom-bar">
      <button onclick="window.appActions.guardarProyectoLocal()">
        Guardar
      </button>
      <button onclick="window.appActions.generarPDF()">
        PDF
      </button>
    </div>
  `;
  setTimeout(dibujarGraficos, 0);
}

window.appActions = {
  updateProyecto: actualizarProyecto,

  addHorario: agregarHorario,
  updateHorario: actualizarHorario,
  deleteHorario: eliminarHorario,

  addCliente: agregarCompresorCliente,
  addPropuesto: agregarCompresorPropuesto,
  deleteCliente: eliminarCliente,
  deletePropuesto: eliminarPropuesto,
  updateCliente: actualizarCliente,
  updatePropuesto: actualizarPropuesto,
  updateFiltroPropuesto: actualizarFiltroPropuesto,

  generarPDF,
  guardarProyectoLocal,
  cargarProyectoLocal,
  limpiarProyecto,

  exportarProyectoJson,
  solicitarImportarProyectoJson,
  importarProyectoJsonDesdeInput,
};

render();