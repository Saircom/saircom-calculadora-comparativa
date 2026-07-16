from pathlib import Path
import re
import fitz  # PyMuPDF
import pandas as pd


# =========================================================
# RUTAS
# =========================================================

BASE_DIR = Path(__file__).resolve().parent
CARPETA_PDF = BASE_DIR / "entrada_cagi_pdf"
CARPETA_SALIDA = BASE_DIR / "salida"
CARPETA_SALIDA.mkdir(exist_ok=True)

ARCHIVO_SALIDA = CARPETA_SALIDA / "CURVAS_VSD_EXTRAIDAS.xlsx"


# =========================================================
# FUNCIONES AUXILIARES
# =========================================================

def limpiar_texto(texto: str) -> str:
    texto = texto.replace("\xa0", " ")
    texto = texto.replace("\ufb01", "fi")
    texto = texto.replace("\ufb02", "fl")
    texto = re.sub(r"[ \t]+", " ", texto)
    texto = re.sub(r"\n{2,}", "\n", texto)
    return texto.strip()


def extraer_texto_pdf(ruta_pdf: Path) -> str:
    textos = []

    with fitz.open(ruta_pdf) as doc:
        for page in doc:
            textos.append(page.get_text("text"))

    return limpiar_texto("\n".join(textos))


def buscar_numero(texto: str, patrones):
    for patron in patrones:
        m = re.search(patron, texto, flags=re.IGNORECASE)
        if m:
            valor = m.group(1)
            valor = valor.replace(",", ".")
            try:
                return float(valor)
            except ValueError:
                pass
    return None


def buscar_modelo(texto: str, ruta_pdf: Path):
    patrones = [
        r"Model\s*(?:Number)?\s*[:\-]?\s*([A-Z0-9\-\s]+)",
        r"Compressor\s+Model\s*[:\-]?\s*([A-Z0-9\-\s]+)",
        r"Modelo\s*[:\-]?\s*([A-Z0-9\-\s]+)",
    ]

    for patron in patrones:
        m = re.search(patron, texto, flags=re.IGNORECASE)
        if m:
            modelo = m.group(1).strip()
            modelo = re.split(r"\n|Rated|Pressure|Capacity|Input", modelo)[0].strip()
            modelo = re.sub(r"\s+", " ", modelo)
            if 2 <= len(modelo) <= 40:
                return modelo

    # Fallback: usar nombre del archivo
    return ruta_pdf.stem.replace("_", " ").replace("-", "-")


def detectar_vsd(texto: str, nombre_archivo: str):
    t = (texto + " " + nombre_archivo).lower()

    palabras_vsd = [
        "vsd",
        "variable speed",
        "variable-speed",
        "velocidad variable",
        "variable frequency",
        "vfd"
    ]

    return any(p in t for p in palabras_vsd)


def crear_id_equipo(marca, modelo, hp, presion_psig, tipo_control):
    partes = [
        marca,
        modelo,
        f"{int(hp)}HP" if hp else "",
        f"{int(presion_psig)}PSI" if presion_psig else "",
        tipo_control
    ]

    texto = "_".join([p for p in partes if p])
    texto = texto.upper()
    texto = re.sub(r"[^A-Z0-9]+", "_", texto)
    texto = re.sub(r"^_|_$", "", texto)
    return texto


def extraer_hp(texto: str):
    patrones = [
        r"Compressor\s+Motor\s+Nominal\s+Rating.*?([0-9]+(?:\.[0-9]+)?)\s*(?:hp|HP)",
        r"Motor\s+Nominal\s+Rating.*?([0-9]+(?:\.[0-9]+)?)\s*(?:hp|HP)",
        r"Nominal\s+Rating.*?([0-9]+(?:\.[0-9]+)?)\s*(?:hp|HP)",
        r"([0-9]+(?:\.[0-9]+)?)\s*(?:hp|HP)",
    ]

    return buscar_numero(texto, patrones)


def extraer_presion(texto: str):
    patrones = [
        r"Full\s+Load\s+Operating\s+Pressure.*?([0-9]+(?:\.[0-9]+)?)\s*(?:psig|psi)",
        r"Operating\s+Pressure.*?([0-9]+(?:\.[0-9]+)?)\s*(?:psig|psi)",
        r"Pressure.*?([0-9]+(?:\.[0-9]+)?)\s*(?:psig|psi)",
        r"([0-9]+(?:\.[0-9]+)?)\s*(?:psig|psi)",
    ]

    return buscar_numero(texto, patrones)


def fila_cagi_valida(kw, cfm, sp):
    """
    Valida que la fila tenga sentido físico:
    specific power = kW / cfm * 100
    """

    if kw is None or cfm is None or sp is None:
        return False

    if not (1 <= kw <= 3000):
        return False

    if not (10 <= cfm <= 20000):
        return False

    if not (5 <= sp <= 80):
        return False

    sp_calc = (kw / cfm) * 100

    error_abs = abs(sp_calc - sp)
    error_rel = error_abs / sp if sp else 999

    # Tolerancia: 0.8 puntos o 6%
    return error_abs <= 0.8 or error_rel <= 0.06


def extraer_tabla_item_8_desde_pdf(ruta_pdf: Path):
    """
    Extrae la tabla CAGI de Input Power / Capacity / Specific Power
    usando posiciones de palabras del PDF.

    Esto evita capturar notas como:
    'Y-Axis Scale, 10 to 35, +5kW/100acfm...'
    """

    filas = []

    with fitz.open(ruta_pdf) as doc:
        for page in doc:
            texto_pagina = page.get_text("text")
            texto_pagina_norm = texto_pagina.lower()

            # Procesar solo páginas candidatas
            if not (
                "input power" in texto_pagina_norm
                and ("capacity" in texto_pagina_norm or "acfm" in texto_pagina_norm)
                and "specific power" in texto_pagina_norm
            ):
                continue

            words = page.get_text("words")

            # Agrupar palabras por línea usando coordenada Y
            lineas = {}

            for w in words:
                x0, y0, x1, y1, texto, block_no, line_no, word_no = w

                # Redondeo para agrupar líneas cercanas
                key = round(y0 / 3) * 3

                if key not in lineas:
                    lineas[key] = []

                lineas[key].append((x0, texto))

            for y, palabras in sorted(lineas.items()):
                palabras_ordenadas = [t for x, t in sorted(palabras, key=lambda item: item[0])]
                linea = " ".join(palabras_ordenadas).strip()
                linea_norm = linea.lower()

                if not linea:
                    continue

                # Descartar notas, escalas y texto de gráficos
                palabras_prohibidas = [
                    "note",
                    "notes",
                    "axis",
                    "scale",
                    "increments",
                    "increment",
                    "graph",
                    "chart",
                    "tested",
                    "tolerance",
                    "shall",
                    "above",
                    "below",
                    "maximum",
                    "minimum",
                ]

                if any(p in linea_norm for p in palabras_prohibidas):
                    continue

                # Extraer números de la línea
                numeros = re.findall(r"[-+]?\d+(?:\.\d+)?", linea)

                if len(numeros) < 3:
                    continue

                valores = [float(n) for n in numeros]

                # Buscar cualquier triple consecutivo que cumpla:
                # kW, cfm, specific power
                for i in range(len(valores) - 2):
                    kw = valores[i]
                    cfm = valores[i + 1]
                    sp = valores[i + 2]

                    if fila_cagi_valida(kw, cfm, sp):
                        filas.append({
                            "input_power_kw": kw,
                            "capacidad_cfm": cfm,
                            "specific_power_kw_100cfm": sp,
                            "linea_origen": linea
                        })
                        break

    # Quitar duplicados
    unicas = []
    vistos = set()

    for f in filas:
        clave = (
            round(f["input_power_kw"], 3),
            round(f["capacidad_cfm"], 3),
            round(f["specific_power_kw_100cfm"], 3),
        )

        if clave not in vistos:
            vistos.add(clave)
            unicas.append(f)

    return unicas

def extraer_datos_pdf(ruta_pdf: Path):
    texto = extraer_texto_pdf(ruta_pdf)

    requiere_ocr = len(texto.strip()) < 200

    marca = "KAISHAN"
    modelo = buscar_modelo(texto, ruta_pdf)
    hp = extraer_hp(texto)
    presion_psig = extraer_presion(texto)
    es_vsd = detectar_vsd(texto, ruta_pdf.name)
    tipo_control = "vsd" if es_vsd else "velocidad_fija"

    id_equipo = crear_id_equipo(
        marca=marca,
        modelo=modelo,
        hp=hp,
        presion_psig=presion_psig,
        tipo_control=tipo_control
    )

    filas_tabla = extraer_tabla_item_8_desde_pdf(ruta_pdf)

    curvas = []
    revision = []

    if requiere_ocr:
        revision.append({
            "archivo": ruta_pdf.name,
            "estado": "REQUIERE_OCR",
            "observacion": "No se pudo extraer texto suficiente. Probablemente el PDF es escaneado.",
            "modelo": modelo,
            "hp": hp,
            "presion_psig": presion_psig,
            "tipo_control": tipo_control,
        })

    if not filas_tabla:
        revision.append({
            "archivo": ruta_pdf.name,
            "estado": "SIN_TABLA_ITEM_8",
            "observacion": "No se detectó tabla Input Power / Capacity / Specific Power.",
            "modelo": modelo,
            "hp": hp,
            "presion_psig": presion_psig,
            "tipo_control": tipo_control,
        })

    if es_vsd and len(filas_tabla) < 2:
        revision.append({
            "archivo": ruta_pdf.name,
            "estado": "VSD_CURVA_INCOMPLETA",
            "observacion": f"Solo se detectaron {len(filas_tabla)} puntos de curva. Revisar PDF.",
            "modelo": modelo,
            "hp": hp,
            "presion_psig": presion_psig,
            "tipo_control": tipo_control,
    })

    for idx, fila in enumerate(filas_tabla, start=1):
        curvas.append({
            "archivo": ruta_pdf.name,
            "id_equipo": id_equipo,
            "marca": marca,
            "modelo": modelo,
            "hp": hp,
            "presion_psig": presion_psig,
            "tipo_control": tipo_control,
            "punto": idx,
            "capacidad_cfm": fila["capacidad_cfm"],
            "input_power_kw": fila["input_power_kw"],
            "specific_power_kw_100cfm": fila["specific_power_kw_100cfm"],
            "linea_origen": fila["linea_origen"]
        })

    return curvas, revision


def main():
    pdfs = sorted(CARPETA_PDF.glob("*.pdf"))

    if not pdfs:
        print(f"No se encontraron PDFs en: {CARPETA_PDF}")
        return

    todas_curvas = []
    todas_revisiones = []

    print(f"PDFs encontrados: {len(pdfs)}")

    for pdf in pdfs:
        print(f"Procesando: {pdf.name}")

        try:
            curvas, revision = extraer_datos_pdf(pdf)
            todas_curvas.extend(curvas)
            todas_revisiones.extend(revision)

        except Exception as e:
            todas_revisiones.append({
                "archivo": pdf.name,
                "estado": "ERROR",
                "observacion": str(e),
                "modelo": "",
                "hp": "",
                "presion_psig": "",
                "tipo_control": "",
            })

    df_curvas = pd.DataFrame(todas_curvas)
    df_revision = pd.DataFrame(todas_revisiones)

    if not df_curvas.empty:
        # Calcular porcentaje de carga dentro de cada equipo
        df_curvas["capacidad_max_cfm"] = df_curvas.groupby("id_equipo")["capacidad_cfm"].transform("max")
        df_curvas["porcentaje_carga"] = (
            df_curvas["capacidad_cfm"] / df_curvas["capacidad_max_cfm"] * 100
        ).round(1)

        columnas_curvas = [
            "id_equipo",
            "marca",
            "modelo",
            "hp",
            "presion_psig",
            "tipo_control",
            "punto",
            "capacidad_cfm",
            "input_power_kw",
            "specific_power_kw_100cfm",
            "porcentaje_carga",
            "archivo",
            "linea_origen"
        ]

        df_curvas = df_curvas[columnas_curvas]

    with pd.ExcelWriter(ARCHIVO_SALIDA, engine="openpyxl") as writer:
        df_curvas.to_excel(writer, sheet_name="CURVAS_VSD", index=False)
        df_revision.to_excel(writer, sheet_name="REVISION", index=False)

    print("")
    print("Proceso terminado.")
    print(f"Curvas extraídas: {len(df_curvas)}")
    print(f"Observaciones: {len(df_revision)}")
    print(f"Archivo generado: {ARCHIVO_SALIDA}")


if __name__ == "__main__":
    main()