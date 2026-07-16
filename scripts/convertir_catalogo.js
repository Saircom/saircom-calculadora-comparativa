import fs from "node:fs";
import path from "node:path";
import { read, utils } from "xlsx";

const EXCEL_PATH = path.resolve("src/data/maestro/DATA_BASE_KAISHAN.xlsx");

const OUT_CATALOGO = path.resolve("src/data/catalogo_equipos.json");
const OUT_CURVAS = path.resolve("src/data/curvas_vsd.json");

function normalizarTexto(valor) {
  return String(valor ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[\s_\-().:/]+/g, "");
}

function numero(valor) {
  if (valor === null || valor === undefined || valor === "") return null;

  const limpio = String(valor)
    .replace(",", ".")
    .replace(/[^\d.-]/g, "");

  const n = Number(limpio);
  return Number.isFinite(n) ? n : null;
}

function obtenerValor(fila, posiblesNombres) {
  const claves = Object.keys(fila);

  for (const nombreBuscado of posiblesNombres) {
    const buscado = normalizarTexto(nombreBuscado);

    const clave = claves.find((k) => {
      const nk = normalizarTexto(k);
      return nk === buscado || nk.includes(buscado) || buscado.includes(nk);
    });

    if (clave && fila[clave] !== null && fila[clave] !== undefined && fila[clave] !== "") {
      return fila[clave];
    }
  }

  return null;
}

function psiABar(psi) {
  if (psi === null) return null;
  return Number((psi * 0.0689476).toFixed(2));
}

function crearId({ marca, modelo, hp, presionPsig, tipoControl }) {
  return [
    marca,
    modelo,
    hp ? `${hp}HP` : "",
    presionPsig ? `${presionPsig}PSI` : "",
    tipoControl
  ]
    .join("_")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_|_$/g, "");
}

function limpiarModeloCurva(modelo, hp, presionPsig) {
  let limpio = String(modelo ?? "").trim().toUpperCase();

  // Quitar textos comunes
  limpio = limpio
    .replace(/\bVSD\b/g, "")
    .replace(/\bVARIABLE SPEED\b/g, "")
    .replace(/\bFIXED SPEED\b/g, "")
    .replace(/\bPSI\b/g, "")
    .replace(/\bPSIG\b/g, "")
    .trim();

  // Normalizar espacios
  limpio = limpio.replace(/\s+/g, " ");

  // Quitar presión al final si el modelo vino como KRSP2-75-100 VSD
  // Ejemplo: KRSP2-75-100 + presión 100 => KRSP2-75
  if (presionPsig) {
    const p = String(Math.round(Number(presionPsig)));

    limpio = limpio.replace(new RegExp(`[-_\\s]+${p}$`), "");
  }

  // Quitar HP al final si viniera duplicado como KRSP2-75-75HP
  if (hp) {
    const h = String(Math.round(Number(hp)));

    limpio = limpio.replace(new RegExp(`[-_\\s]+${h}HP$`), "");
  }

  limpio = limpio
    .replace(/\s+/g, " ")
    .replace(/[-_\s]+$/g, "")
    .trim();

  return limpio;
}

function leerHojaComoObjetos(workbook, nombreHoja) {
  const hoja = workbook.Sheets[nombreHoja];

    const matriz = utils.sheet_to_json(hoja, {
    header: 1,
    defval: null,
    raw: false
    });

  const indiceCabecera = matriz.findIndex((fila) => {
    const texto = fila.map((c) => normalizarTexto(c)).join("|");

    const tieneModelo = texto.includes("model") || texto.includes("modelo");
    const tieneHp = texto.includes("hp") || texto.includes("horsepower");
    const tieneCaudal = texto.includes("capacity") || texto.includes("capacidad") || texto.includes("acfm");
    const tienePotencia = texto.includes("inputpower") || texto.includes("power") || texto.includes("potencia");

    return tieneModelo && (tieneHp || tieneCaudal || tienePotencia);
  });

  if (indiceCabecera === -1) {
    throw new Error(`No se pudo detectar la cabecera en la hoja: ${nombreHoja}`);
  }

  const cabeceras = matriz[indiceCabecera].map((h, i) => {
    const nombre = String(h ?? "").trim();
    return nombre || `col_${i + 1}`;
  });

  const filas = [];

  for (let i = indiceCabecera + 1; i < matriz.length; i++) {
    const filaRaw = matriz[i];
    const obj = {};

    cabeceras.forEach((h, idx) => {
      obj[h] = filaRaw[idx];
    });

    const tieneDatos = Object.values(obj).some((v) => v !== null && v !== undefined && v !== "");
    if (tieneDatos) filas.push(obj);
  }

  return filas;
}

function detectarHoja(workbook, opciones) {
  const nombres = workbook.SheetNames;

  for (const opcion of opciones) {
    const buscado = normalizarTexto(opcion);
    const encontrado = nombres.find((n) => normalizarTexto(n).includes(buscado));
    if (encontrado) return encontrado;
  }

  return null;
}

function convertirEquipo(fila, tipoControl) {
  const marca = String(
    obtenerValor(fila, ["marca", "brand"]) || "KAISHAN"
  ).trim();

  const modelo = String(
    obtenerValor(fila, ["modelo", "model", "modelo cagi", "cagi model"]) || ""
  ).trim();

  const hp = numero(
    obtenerValor(fila, ["hp", "motor nominal hp", "nominal motor hp", "horsepower"])
  );

  const presionPsig = numero(
    obtenerValor(fila, [
      "presion",
      "pressure",
      "full load operating pressure",
      "full-load operating pressure",
      "psig"
    ])
  );

  const capacidadCfm = numero(
    obtenerValor(fila, [
      "capacity",
      "capacidad",
      "rated capacity",
      "rated capacity at full load",
      "acfm",
      "cfm"
    ])
  );

  const inputPowerKw = numero(
    obtenerValor(fila, [
      "total package input power at rated capacity",
      "input power",
      "input power kw",
      "package input power",
      "potencia total package",
      "potencia total",
      "potencia kw"
    ])
  );

  const zeroFlowKw = numero(
    obtenerValor(fila, [
      "total package input power at zero flow",
      "zero flow",
      "flujo cero",
      "potencia flujo cero"
    ])
  );

  let specificPower = numero(
    obtenerValor(fila, [
      "specific power",
      "specific power kw/100 acfm",
      "kw/100 acfm",
      "kw/100 cfm",
      "potencia especifica"
    ])
  );

  if (!specificPower && inputPowerKw && capacidadCfm) {
    specificPower = Number(((inputPowerKw / capacidadCfm) * 100).toFixed(2));
  }

  if (!modelo || !hp || !capacidadCfm || !inputPowerKw) {
    return null;
  }

  const id = crearId({
    marca,
    modelo,
    hp,
    presionPsig,
    tipoControl
  });

  return {
    id,
    marca,
    modelo,
    tipo_control: tipoControl,
    hp,
    presion_psig: presionPsig,
    presion_bar: psiABar(presionPsig),
    capacidad_cfm: capacidadCfm,
    input_power_kw: inputPowerKw,
    zero_flow_kw: zeroFlowKw,
    specific_power_kw_100cfm: specificPower,
    fuente: "CAGI / DATA_BASE_KAISHAN",
    bloqueado: true
  };
}

function generarCurvaBasicaDesdeEquipo(equipo) {
  return {
    id_equipo: equipo.id,
    punto: 1,
    capacidad_cfm: equipo.capacidad_cfm,
    input_power_kw: equipo.input_power_kw,
    specific_power_kw_100cfm: equipo.specific_power_kw_100cfm,
    porcentaje_carga: 100
  };
}

function convertirCurvasVsd(workbook, nombreHojaCurvas) {
  const filas = leerHojaComoObjetos(workbook, nombreHojaCurvas);
  const curvas = [];

  for (const fila of filas) {
    const idManual = String(
      obtenerValor(fila, ["id_equipo", "id equipo", "id"]) || ""
    ).trim();

    const marca = String(
      obtenerValor(fila, ["marca", "brand"]) || "KAISHAN"
    ).trim();

    const modeloOriginal = String(
      obtenerValor(fila, ["modelo", "model"]) || ""
    ).trim();

    const hp = numero(
      obtenerValor(fila, ["hp"])
    );

    const presionPsig = numero(
      obtenerValor(fila, ["presion_psig", "presion", "pressure", "psig"])
    );

    const modelo = limpiarModeloCurva(modeloOriginal, hp, presionPsig);

    const idEquipo = crearId({
      marca,
      modelo,
      hp,
      presionPsig,
      tipoControl: "vsd"
    });

    const punto = numero(
      obtenerValor(fila, ["punto", "point"])
    );

    const capacidadCfm = numero(
      obtenerValor(fila, ["capacidad_cfm", "capacity", "capacidad", "acfm", "cfm"])
    );

    const inputPowerKw = numero(
      obtenerValor(fila, ["input_power_kw", "input power", "kw", "potencia"])
    );

    let specificPower = numero(
      obtenerValor(fila, [
        "specific_power_kw_100cfm",
        "specific_power",
        "specific power",
        "kw/100 acfm",
        "kw/100 cfm"
      ])
    );

    if (!specificPower && inputPowerKw && capacidadCfm) {
      specificPower = Number(((inputPowerKw / capacidadCfm) * 100).toFixed(2));
    }

    if (!modelo || !hp || !presionPsig || !capacidadCfm || !inputPowerKw) continue;

    curvas.push({
      id_equipo: idEquipo,
      marca,
      modelo,
      hp,
      presion_psig: presionPsig,
      tipo_control: "vsd",
      punto: punto || curvas.length + 1,
      capacidad_cfm: capacidadCfm,
      input_power_kw: inputPowerKw,
      specific_power_kw_100cfm: specificPower,
      porcentaje_carga: null
    });
  }

  const agrupadas = {};

  for (const curva of curvas) {
    if (!agrupadas[curva.id_equipo]) agrupadas[curva.id_equipo] = [];
    agrupadas[curva.id_equipo].push(curva);
  }

  const resultado = [];

  for (const [idEquipo, puntos] of Object.entries(agrupadas)) {
    const maxCfm = Math.max(...puntos.map((p) => Number(p.capacidad_cfm || 0)));

    puntos
      .sort((a, b) => Number(b.capacidad_cfm) - Number(a.capacidad_cfm))
      .forEach((p, index) => {
        resultado.push({
          ...p,
          punto: index + 1,
          porcentaje_carga: maxCfm > 0
            ? Number(((Number(p.capacidad_cfm) / maxCfm) * 100).toFixed(1))
            : null
        });
      });
  }

  return resultado;
}

function main() {
  if (!fs.existsSync(EXCEL_PATH)) {
    throw new Error(`No se encontró el Excel en: ${EXCEL_PATH}`);
  }

  const buffer = fs.readFileSync(EXCEL_PATH);
  const workbook = read(buffer, { type: "buffer" });

  console.log("Hojas encontradas:");
  workbook.SheetNames.forEach((h) => console.log(`- ${h}`));

  const hojaFija = detectarHoja(workbook, [
    "velocidad fija",
    "fija",
    "fixed",
    "fixed speed"
  ]);

  const hojaVsd = detectarHoja(workbook, [
    "vsd",
    "variable",
    "velocidad variable"
  ]);

  const hojaCurvasVsd = detectarHoja(workbook, [
  "curvas_vsd",
  "curvas vsd",
  "curva vsd",
  "curvas"
  ]);

  if (!hojaFija) {
    throw new Error("No se encontró hoja de velocidad fija.");
  }

  if (!hojaVsd) {
    throw new Error("No se encontró hoja de VSD.");
  }

  const filasFijas = leerHojaComoObjetos(workbook, hojaFija);
  const filasVsd = leerHojaComoObjetos(workbook, hojaVsd);

  const curvasVsdDesdeExcel = hojaCurvasVsd
  ? convertirCurvasVsd(workbook, hojaCurvasVsd)
  : [];

  const equiposConCurvaManual = new Set(
    curvasVsdDesdeExcel.map((c) => c.id_equipo)
  );

  const catalogo = [];
  const curvasVsd = [];

  for (const fila of filasFijas) {
    const equipo = convertirEquipo(fila, "velocidad_fija");
    if (equipo) catalogo.push(equipo);
  }

  for (const fila of filasVsd) {
    const equipo = convertirEquipo(fila, "vsd");

    if (equipo) {
      catalogo.push(equipo);

      if (!equiposConCurvaManual.has(equipo.id)) {
        curvasVsd.push(generarCurvaBasicaDesdeEquipo(equipo));
      }
    }
  }

  curvasVsd.push(...curvasVsdDesdeExcel);

  fs.writeFileSync(OUT_CATALOGO, JSON.stringify(catalogo, null, 2), "utf8");
  fs.writeFileSync(OUT_CURVAS, JSON.stringify(curvasVsd, null, 2), "utf8");

  console.log("");
  console.log("Conversión completada.");
  console.log(`Equipos en catálogo: ${catalogo.length}`);
  console.log(`Puntos VSD generados: ${curvasVsd.length}`);
  console.log("");
  console.log(`Archivo generado: ${OUT_CATALOGO}`);
  console.log(`Archivo generado: ${OUT_CURVAS}`);
}

main();