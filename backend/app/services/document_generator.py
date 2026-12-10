"""Genera documenti Excel formali a partire da template statici (cartella
app/templates/): Regression Analysis e Release Report. I verbali di review
Planning/Execution/Deployment/Release to Market sono in ppr_document.py."""

import datetime as dt
import json
import re
from copy import copy
from io import BytesIO
from pathlib import Path

import openpyxl
from openpyxl.styles import Alignment, Border, Font, Side
from openpyxl.utils import get_column_letter

from app import models

# Ordine dei tipi issue nel foglio dati: tutte le Story, poi tutti i Bug.
ISSUE_TYPE_ORDER = {"Story": 0, "Bug": 1}

TEMPLATES_DIR = Path(__file__).resolve().parent.parent / "templates"

# "ProTube System" e i firmatari sono valori fissi per questa linea di
# prodotto (non cambiano da progetto a progetto).
SYSTEM_NAME = "ProTube System"
PROJECT_MANAGER = "Luca Contini"
QUALITY_MANAGER = "Stefania Ingrosso"
DEV_MANAGER = "Alberto Vidili"
# Firmatari specifici della Cover Planning/Execution/Deployment/Release to
# Market Review (ruoli diversi da quelli della Regression Analysis).
PRODUCT_COMPLIANCE_ENGINEER_SENIOR = "Francesca Marchese"
PRODUCT_MANAGER_TTP = "Antimo Bianco"
HEAD_OF_SW_INTEGRATED_SYSTEM = "Elisa Simoncini"

CHANGE_ORDER_RE = re.compile(r"^CO(\d{4})-(\d+)$")
# Codice del Release Report: sempre lo stesso (non dipende dal Change
# Order), e' anche il nome con cui il file va salvato.
RELEASE_REPORT_CODE = "TIH-RR-PTBSYS"
# Codice incremento (es. "PTBSYS-03-003") incorporato nel nome del progetto
# ("ProTube Increment PTBSYS-03-003"), usato nel titolo della Cover del
# Release Report (indipendente dal Change Order corrente).
INCREMENT_RE = re.compile(r"PTBSYS-\d{2}-\d{3}")

# Riga di intestazione ("Version"/"Export executor"/"Change Description") e
# prima riga dati della tabella Revision History nella Cover del Release
# Report: layout fisso del template, come le altre celle hardcoded qui sopra.
REVISION_HISTORY_HEADER_ROW = 28
REVISION_HISTORY_FIRST_ROW = 29

# Stima dell'altezza riga in base alla lunghezza del testo in colonna D
# (larghezza ~100 unita', wrap_text attivo nel template): non e' un calcolo
# esatto (dipende da font/rendering), ma si avvicina a sufficienza per
# rendere leggibile la description senza doverla ritagliare a mano.
CHARS_PER_LINE = 95
LINE_HEIGHT_PT = 14.5
MIN_ROW_HEIGHT = 15.0
MAX_ROW_HEIGHT = 409.0  # limite massimo di Excel per l'altezza di una riga


def _estimate_row_height(text: str) -> float:
    if not text:
        return MIN_ROW_HEIGHT
    lines = sum(max(1, -(-len(segment) // CHARS_PER_LINE)) for segment in text.split("\n"))
    return max(MIN_ROW_HEIGHT, min(MAX_ROW_HEIGHT, lines * LINE_HEIGHT_PT))


def build_document_id(project: models.Project, version: int) -> str:
    """"TIH-REA-PTBSYS-{anno CO}-{codice CO}.{versione}", stesso schema del
    numero di documento che compare nell'header di stampa del template
    (es. "TIH-REA-PTBSYS-2026-0129.1" per CO2026-0129). Ricade su
    project.code se il Change Order non e' nel formato "CO<anno>-<codice>"."""
    match = CHANGE_ORDER_RE.match((project.change_order_label or "").strip())
    if match:
        year, code = match.groups()
        return f"TIH-REA-PTBSYS-{year}-{code}.{version}"
    return f"TIH-REA-{project.code}.{version}"


def _increment_code(project: models.Project) -> str:
    """Codice incremento (es. "PTBSYS-03-003") per il titolo della Cover del
    Release Report: e' il codice stesso del Project (un Project e' proprio
    l'Increment/rilascio, identificato dalla sua fix version Jira). Ricade
    sull'estrazione via regex dal nome solo per i progetti storici il cui
    codice non segue ancora questo formato."""
    if INCREMENT_RE.fullmatch(project.code):
        return project.code
    match = INCREMENT_RE.search(project.name or "")
    return match.group(0) if match else (project.name or project.code)


def _copy_row_style(ws, src_row: int, dst_row: int, max_col: int) -> None:
    """Copia lo stile (font/bordi/riempimento/formato/allineamento) di una
    riga gia' formattata del template su una nuova riga aggiunta oltre il
    range originale, cosi' resta visivamente coerente col resto del foglio."""
    for col in range(1, max_col + 1):
        src = ws.cell(row=src_row, column=col)
        dst = ws.cell(row=dst_row, column=col)
        dst.font = copy(src.font)
        dst.border = copy(src.border)
        dst.fill = copy(src.fill)
        dst.number_format = src.number_format
        dst.alignment = copy(src.alignment)
    if ws.row_dimensions[src_row].height:
        ws.row_dimensions[dst_row].height = ws.row_dimensions[src_row].height


def _find_last_revision_row(cover) -> tuple[int, int | None, str | None]:
    """Scorre la tabella Revision History della Cover del Release Report
    (colonna B=Version, E=Change Description) finche' trova righe compilate.
    Restituisce (indice ultima riga con dati o header se vuota, ultima
    versione, ultimo testo)."""
    row = REVISION_HISTORY_FIRST_ROW
    last_row = REVISION_HISTORY_HEADER_ROW
    last_version: int | None = None
    last_text: str | None = None
    while cover.cell(row=row, column=2).value not in (None, ""):
        last_row = row
        last_version = cover.cell(row=row, column=2).value
        last_text = cover.cell(row=row, column=5).value
        row += 1
    return last_row, last_version, last_text


def get_release_report_defaults(project: models.Project) -> tuple[int, str]:
    """Prossima versione proposta (ultima usata + 1) e testo di revisione
    proposto (ultimo usato, da modificare) per il form di generazione del
    Release Report. Finche' il progetto non ha mai generato un Release
    Report da questa app, ricade sull'ultima riga gia' presente nel
    template (che nel documento reale contiene lo storico di tutti gli
    incrementi passati)."""
    if project.rr_last_version is not None and project.rr_last_revision_note is not None:
        return project.rr_last_version + 1, project.rr_last_revision_note

    wb = openpyxl.load_workbook(TEMPLATES_DIR / "release_report_template.xlsx", read_only=True)
    try:
        _, last_version, last_text = _find_last_revision_row(wb["Cover"])
    finally:
        wb.close()
    return (last_version or 0) + 1, last_text or ""


def _append_revision_row(cover, version: int, author: str, text: str) -> None:
    """Aggiunge una riga alla tabella Revision History della Cover, subito
    dopo l'ultima gia' presente, copiandone stile e merge (colonne C:D ed
    E:J unite come nelle righe esistenti)."""
    last_row, _, _ = _find_last_revision_row(cover)
    new_row = last_row + 1
    _copy_row_style(cover, last_row, new_row, max_col=10)
    cover.cell(row=new_row, column=2, value=version)
    cover.cell(row=new_row, column=3, value=author)
    cover.cell(row=new_row, column=5, value=text)
    cover.merge_cells(f"C{new_row}:D{new_row}")
    cover.merge_cells(f"E{new_row}:J{new_row}")
    cover.row_dimensions[new_row].height = _estimate_row_height(text)


def get_regression_analysis_defaults(project: models.Project) -> tuple[int, str]:
    """Versione e testo di revisione proposti (modificabili) per il form di
    generazione: a differenza della RR, la REA non ha una tabella di
    revision history che cresce nel tempo (una sola riga, C24/G24), quindi
    propone sempre versione 1 e un testo composto dal Change Order
    corrente, senza bisogno di leggere uno stato precedente."""
    change_order = project.change_order_label or project.change_order_url or "N/D"
    return 1, f"Regression Analysis for Change Order {change_order} for increment {_increment_code(project)}"


def _impact_on_user_needs(
    item: models.BacklogItem, di_version: int | None, un_version: int | None, new_user_needs: set[str]
) -> str | None:
    """Colonna E (Impact on User Needs / DIR / MRS): per le Story la versione
    di TIH-DI appena rilasciata e, se la Story e' figlia di una User Need
    nuova di questo increment (Epic padre aggiunto in TIH-UN per questo
    rilascio), anche quella di TIH-UN, su due righe come nel template. Per i
    Bug "n.a."."""
    if item.issue_type != "Story":
        return "n.a."
    lines = []
    if di_version is not None:
        lines.append(f"TIH-DI-PTBSYS.{di_version}")
    if un_version is not None and item.parent_key in new_user_needs:
        lines.append(f"TIH-UN-PTBSYS.{un_version}")
    return "\n".join(lines) or None


def generate_regression_analysis(
    project: models.Project,
    version: int,
    revision_text: str,
    di_version: int | None = None,
    un_version: int | None = None,
    new_user_needs: set[str] = frozenset(),
    rr_version: int | None = None,
) -> tuple[bytes, str]:
    wb = openpyxl.load_workbook(TEMPLATES_DIR / "regression_analysis_template.xlsx")
    cover = wb["Cover"]

    document_id = build_document_id(project, version)

    cover["E2"] = f"REGRESSION ANALYSIS\n {SYSTEM_NAME}\n {project.code} - {project.name}"
    cover["F11"] = PROJECT_MANAGER
    cover["F13"] = QUALITY_MANAGER
    cover["F15"] = DEV_MANAGER

    cover["C24"] = version
    cover["D24"] = dt.date.today()
    cover["F24"] = PROJECT_MANAGER
    cover["G24"] = revision_text

    # Il foglio dati contiene ancora l'esempio del template (di un altro
    # progetto): lo svuotiamo prima di scrivere le righe vere.
    reg = wb["Regression Analysis"]
    original_last_row = reg.max_row
    for row in reg.iter_rows(min_row=3, max_row=original_last_row, min_col=1, max_col=12):
        for cell in row:
            cell.value = None

    # Una riga per ogni Story/Bug in scope (a prescindere dal codefreeze),
    # Story prima e poi Bug, nell'ordine di priorita' del Backlog.
    items = [i for i in project.backlog_items if i.in_scope and i.issue_type in ISSUE_TYPE_ORDER]
    items.sort(key=lambda i: (ISSUE_TYPE_ORDER[i.issue_type], i.priority_order))

    # Colonna A: esattamente il testo alternativo del Change Order (pagina
    # Documents), non l'URL di fallback usato invece nella Revision History.
    change_order_code = project.change_order_label or ""

    for offset, item in enumerate(items):
        row_idx = 3 + offset
        if row_idx > original_last_row:
            _copy_row_style(reg, 3, row_idx, max_col=12)

        # Per i Bug la colonna D e' il campo Jira "Change Description"
        # (customfield_10130), non la description standard del Bug.
        if item.issue_type == "Bug":
            # Nessun fallback su description/summary: se il campo Jira e'
            # vuoto deve restare visibile come tale ("n.a."), per capire
            # su quali Bug manca ancora la compilazione.
            change_description = item.change_description or "n.a."
        else:
            change_description = item.description or item.summary or ""

        reg.cell(row=row_idx, column=1, value=change_order_code)
        reg.cell(row=row_idx, column=2, value=item.jira_key)
        reg.cell(row=row_idx, column=3, value=item.issue_type)
        reg.cell(row=row_idx, column=4, value=change_description)
        impact = _impact_on_user_needs(item, di_version, un_version, new_user_needs)
        reg.cell(row=row_idx, column=5, value=impact)
        # Colonna F (Impact on MDS / SRS / FRS / HRS): sempre "No Impact".
        reg.cell(row=row_idx, column=6, value="No Impact")
        # Colonna H (Impact on Software / Firmware / Devices Configuration):
        # "No Impact" per le Story, il Release Report per i Bug.
        if item.issue_type == "Story":
            reg.cell(row=row_idx, column=8, value="No Impact")
        elif rr_version is not None:
            reg.cell(row=row_idx, column=8, value=f"{RELEASE_REPORT_CODE}.{rr_version}")
        # Colonna K (Impact on Operations Manual / Service Manual): per le
        # Story il campo Jira "Manual P/N" (codice del manuale impattato);
        # "No Impact" in tutti gli altri casi (Bug, campo vuoto o "None").
        manual = item.manual_pn if item.issue_type == "Story" else None
        if not manual or manual.lower() == "none":
            manual = "No Impact"
        reg.cell(row=row_idx, column=11, value=manual)
        # Altezza calcolata su tutte le colonne (D descrizione, E su due righe DI/UN, ...).
        _fit_row_height(reg, row_idx, 12)

    # Righe del template rimaste vuote dopo l'ultimo item: eliminate del
    # tutto (non solo svuotate), cosi' la tabella finisce dove finiscono i
    # dati veri invece di lasciare righe fantasma.
    last_data_row = 2 + len(items)
    if last_data_row < original_last_row:
        reg.delete_rows(last_data_row + 1, original_last_row - last_data_row)

    # Header di stampa (angolo in alto a destra) su entrambi i fogli, come
    # nel template originale.
    for sheet in (cover, reg):
        sheet.oddHeader.right.text = document_id

    buffer = BytesIO()
    wb.save(buffer)
    return buffer.getvalue(), document_id


# Stile uniforme delle righe dati del Release Report: nel template solo le
# prime ~30 righe sono formattate (le altre sono Calibri senza bordi), quindi
# ogni riga scritta riceve lo stesso stile esplicito invece di ereditare
# quello della riga del template su cui capita.
RR_COLUMNS = 9
RR_FONT = Font(name="Montserrat", size=11)
_RR_SIDE = Side(style="thin")
RR_BORDER = Border(left=_RR_SIDE, right=_RR_SIDE, top=_RR_SIDE, bottom=_RR_SIDE)
# Colonne testuali allineate a sinistra (Text, Problem Cause, Change
# Description, Components, Fix Version + Label); le altre centrate, come
# nelle righe formattate del template.
RR_LEFT_COLUMNS = {3, 4, 5, 6, 7}
# Montserrat 11 e' piu' largo del carattere standard: ~0.8 caratteri per
# unita' di larghezza colonna, 18 pt per riga di testo (tarati sull'AutoFit
# di Excel con i dati reali: nessuna riga risulta troppo bassa).
RR_CHARS_PER_WIDTH_UNIT = 0.8
RR_LINE_HEIGHT_PT = 18.0
RR_ROW_PADDING_PT = 4.0


def _wrapped_lines(text: str, width: float, font_size: float = 11.0) -> int:
    # Caratteri per riga proporzionali alla larghezza e inversamente alla
    # dimensione del carattere (taratura fatta su Montserrat 11).
    chars_per_line = max(1, int(width * RR_CHARS_PER_WIDTH_UNIT * 11.0 / font_size))
    lines = 0
    for segment in str(text).split("\n"):
        # A capo per parole, come fa Excel: una parola che non sta va sulla riga dopo.
        current = 0
        seg_lines = 1
        for word in segment.split(" "):
            length = len(word)
            if current and current + 1 + length > chars_per_line:
                seg_lines += 1
                current = 0
            if length > chars_per_line:
                seg_lines += length // chars_per_line
                length %= chars_per_line
            current += (1 if current else 0) + length
        lines += seg_lines
    return lines


def _style_release_report_row(ws, row: int) -> None:
    """Montserrat 11, centrato in verticale, a capo automatico, bordi sottili
    su tutti i lati; altezza riga calcolata sul testo piu' lungo (in righe
    a capo) della riga, senza toccare la larghezza delle colonne."""
    for col in range(1, RR_COLUMNS + 1):
        cell = ws.cell(row=row, column=col)
        cell.font = copy(RR_FONT)
        cell.border = copy(RR_BORDER)
        cell.alignment = Alignment(
            horizontal="left" if col in RR_LEFT_COLUMNS else "center",
            vertical="center",
            wrap_text=True,
        )
    _fit_row_height(ws, row, RR_COLUMNS)


def _fit_row_height(ws, row: int, max_col: int) -> None:
    """Altezza riga sufficiente a mostrare tutto il testo della cella piu'
    "alta" (righe a capo secondo la larghezza della colonna e la dimensione
    del carattere di ogni cella), senza toccare la larghezza delle colonne."""
    height = MIN_ROW_HEIGHT
    for col in range(1, max_col + 1):
        cell = ws.cell(row=row, column=col)
        if cell.value in (None, ""):
            continue
        size = float(cell.font.sz or 11)
        width = ws.column_dimensions[get_column_letter(col)].width or 8.43
        lines = _wrapped_lines(cell.value, width, size)
        height = max(height, lines * RR_LINE_HEIGHT_PT * size / 11.0 + RR_ROW_PADDING_PT)
    ws.row_dimensions[row].height = min(MAX_ROW_HEIGHT, height)


def _fix_version_label(version: str | None, labels: str | None) -> str:
    """Colonna "Fix Version + Label" del Release Report, stesso formato
    osservato nel template originale (es. "Version: PTBSYS-03-002, Labels:
    NA7;skip")."""
    return f"Version: {version or 'n.a.'}, Labels: {labels or 'n.a.'}"


def generate_release_report(project: models.Project, version: int, revision_text: str) -> tuple[bytes, str]:
    """Release Report: come la Regression Analysis ma limitata ai Bug in
    scope (non le Story) piu' una riga per ogni Task collegato via "is
    implemented by" a qualunque Story/Bug in scope (flatten di
    implemented_by_json, gia' usato dalla pagina Documents).

    version e revision_text arrivano dal form di conferma mostrato
    all'utente (proposti di default da get_release_report_defaults, ma
    modificabili): version diventa il nuovo numero di documento e
    revision_text la nuova riga della Revision History della Cover.

    Restituisce (contenuto, nome file senza estensione): per il Release
    Report il nome file e' sempre "TIH-RR-PTBSYS", senza Change Order ne'
    versione."""
    wb = openpyxl.load_workbook(TEMPLATES_DIR / "release_report_template.xlsx")
    cover = wb["Cover"]

    # A differenza della Regression Analysis, il Release Report non e' legato
    # a un Change Order: e' un documento unico del sistema, sempre salvato
    # come "TIH-RR-PTBSYS.xlsx". La versione compare solo nel numero di
    # documento (titolo e header di stampa), non nel nome del file.
    document_id = f"{RELEASE_REPORT_CODE}.{version}"
    # Codice incremento (es. "PTBSYS-03-003"), indipendente dal Change
    # Order: usato nel titolo della Cover e come "Version" dei Bug in
    # colonna G (stesso schema osservato nel template originale, dove la
    # versione dei Bug e' l'incremento corrente, non il CO).
    increment = _increment_code(project)
    cover["C3"] = f"RELEASE REPORT\n PROTUBE SYSTEM\nIncrement {increment} "
    _append_revision_row(cover, version, PROJECT_MANAGER, revision_text)

    report = wb["Release Report"]
    report["A2"] = f"Release Report - {SYSTEM_NAME} - {document_id}"

    # Il foglio dati contiene ancora l'esempio del template (di un altro
    # incremento): lo svuotiamo prima di scrivere le righe vere.
    original_last_row = report.max_row
    for row in report.iter_rows(min_row=4, max_row=original_last_row, min_col=1, max_col=9):
        for cell in row:
            cell.value = None

    # Righe Bug: solo i Bug in scope (non le Story), nell'ordine di
    # priorita' del Backlog.
    bugs = [i for i in project.backlog_items if i.in_scope and i.issue_type == "Bug"]
    bugs.sort(key=lambda i: i.priority_order)

    # Righe Task: flatten di implemented_by_json su tutte le Story/Bug in
    # scope (stesso elenco gia' mostrato nella pagina Documents), una riga
    # per ogni relazione (padre, task) con la Story/Bug padre in colonna I.
    parents = [i for i in project.backlog_items if i.in_scope and i.issue_type in ISSUE_TYPE_ORDER]
    parents.sort(key=lambda i: (ISSUE_TYPE_ORDER[i.issue_type], i.priority_order))
    task_rows: list[tuple[models.BacklogItem, dict]] = []
    for parent in parents:
        if not parent.implemented_by_json:
            continue
        for task in json.loads(parent.implemented_by_json):
            task_rows.append((parent, task))

    row_idx = 4
    for bug in bugs:
        change_description = bug.change_description or "n.a."
        report.cell(row=row_idx, column=1, value="Bug")
        report.cell(row=row_idx, column=2, value=bug.jira_key)
        report.cell(row=row_idx, column=3, value=bug.summary or "")
        report.cell(row=row_idx, column=4, value=bug.problem_cause or "n.a.")
        report.cell(row=row_idx, column=5, value=change_description)
        report.cell(row=row_idx, column=6, value=bug.components or "n.a.")
        report.cell(row=row_idx, column=7, value=_fix_version_label(increment, bug.labels))
        report.cell(row=row_idx, column=8, value="n.a.")
        report.cell(row=row_idx, column=9, value="n.a.")
        _style_release_report_row(report, row_idx)
        row_idx += 1

    for parent, task in task_rows:
        report.cell(row=row_idx, column=1, value="Task")
        report.cell(row=row_idx, column=2, value=task.get("key"))
        report.cell(row=row_idx, column=3, value=task.get("summary") or "")
        report.cell(row=row_idx, column=4, value="n.a.")
        report.cell(row=row_idx, column=5, value="n.a.")
        report.cell(row=row_idx, column=6, value=task.get("components") or "n.a.")
        report.cell(row=row_idx, column=7, value=_fix_version_label(task.get("fix_version"), task.get("labels")))
        report.cell(row=row_idx, column=8, value="n.a.")
        report.cell(row=row_idx, column=9, value=parent.jira_key)
        _style_release_report_row(report, row_idx)
        row_idx += 1

    # Righe del template rimaste vuote dopo l'ultimo item: eliminate del
    # tutto (non solo svuotate), cosi' la tabella finisce dove finiscono i
    # dati veri invece di lasciare righe fantasma.
    last_data_row = row_idx - 1
    if last_data_row < original_last_row:
        report.delete_rows(last_data_row + 1, original_last_row - last_data_row)

    for sheet in (cover, report):
        sheet.oddHeader.right.text = document_id

    buffer = BytesIO()
    wb.save(buffer)
    return buffer.getvalue(), RELEASE_REPORT_CODE
