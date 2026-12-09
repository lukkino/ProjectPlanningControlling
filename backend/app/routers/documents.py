import base64
import binascii
import datetime as dt
import re

from fastapi import APIRouter, Body, Depends, HTTPException, Query
from fastapi.responses import Response
from sqlalchemy.orm import Session

from app import models, schemas
from app.database import get_db
from app.routers.settings import SETTINGS_ROW_ID
from app.services.design_input import (
    EMPTY_COMPONENTS,
    SHEET_NAME,
    USER_NEEDS_SHEET_NAME,
    DesignInputError,
    ExportResult,
    Story,
    UserNeed,
    add_stories,
    add_user_needs,
    inspect_workbook,
    read_ids,
)
from app.services.document_generator import (
    generate_regression_analysis,
    generate_release_report,
    get_regression_analysis_defaults,
    get_release_report_defaults,
)
from app.services.ppr_document import (
    PPR_DOCUMENT_TYPES,
    PprError,
    generate_ppr_deliverables_txt,
    review_deliverables,
    generate_ppr_document,
    get_ppr_defaults,
    inspect_ppr_file,
    previous_phase_of,
)
from app.services import release_notice
from app.services.release_notice import NoticeComponent, NoticeInput, default_components, release_of
from app.services.project_folders import existing_folder, file_in_folder, require_folder
from app.services.jira_client import JiraClientError, fetch_requirement_issues
from app.services.kickoff_presentation import generate_kickoff_presentation, scope_narrative_html

router = APIRouter(tags=["documents"])


def _get_project_or_404(db: Session, project_id: int) -> models.Project:
    project = db.get(models.Project, project_id)
    if project is None:
        raise HTTPException(status_code=404, detail="Progetto non trovato")
    return project


def _xlsx_response(content: bytes, filename_stem: str) -> Response:
    filename = f"{filename_stem}.xlsx"
    return Response(
        content=content,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


def _resolve(
    version: int | None, revision_text: str | None, defaults: tuple[int, str]
) -> tuple[int, str]:
    default_version, default_text = defaults
    return (
        version if version is not None else default_version,
        revision_text if revision_text is not None else default_text,
    )


def _latest_folder_version(project: models.Project, document: str) -> int | None:
    """Versione piu' alta di TIH-DI o TIH-UN tra i file nella cartella review
    dell'increment (None senza cartella o senza file leggibili)."""
    sheet_name, prefix = WORKBOOK_DOCUMENTS[document]
    folder = existing_folder(project.review_documents_folder)
    if folder is None:
        return None
    versions = []
    for path in folder.iterdir():
        if path.is_file() and path.suffix.lower() == ".xlsx" and path.name.lower().startswith(prefix.lower()):
            try:
                version = inspect_workbook(path.read_bytes(), sheet_name)[0]
            except (DesignInputError, OSError):
                continue
            if version is not None:
                versions.append(version)
    return max(versions, default=None)


def _new_user_needs(db: Session, project: models.Project) -> set[str]:
    """User Need nuove di questo increment: gli Epic con Epic Category "UN" e
    la sua fix version, cioe' quelli che l'esportazione aggiunge a TIH-UN."""
    own, _, _ = _increment_requirements(db, project, "Epic")
    return {issue["key"] for issue in own}


def _stories_with(project: models.Project, user_needs: set[str]) -> list[str]:
    return [
        item.jira_key
        for item in project.backlog_items
        if item.in_scope and item.issue_type == "Story" and item.parent_key in user_needs
    ]


@router.get("/api/projects/{project_id}/documents/regression-analysis/meta", response_model=schemas.RegressionAnalysisMeta)
def regression_analysis_meta(project_id: int, db: Session = Depends(get_db)):
    """Valori proposti per il popup: versione e testo di revisione, versioni
    di TIH-DI e TIH-UN per la colonna E (dall'ultima esportazione fatta da
    qui, altrimenti dai file nella cartella review) e le Story figlie di una
    User Need nuova dell'increment."""
    project = _get_project_or_404(db, project_id)
    next_version, last_revision_text = get_regression_analysis_defaults(project)
    meta = schemas.RegressionAnalysisMeta(
        next_version=next_version,
        last_revision_text=last_revision_text,
        di_version=project.di_last_version or _latest_folder_version(project, "design-input"),
        un_version=project.un_last_version or _latest_folder_version(project, "user-needs"),
        rr_last_version=_release_report_defaults(db, project)[0] - 1,
        bug_count=sum(1 for i in project.backlog_items if i.in_scope and i.issue_type == "Bug"),
    )
    try:
        new_user_needs = _new_user_needs(db, project)
    except HTTPException as exc:
        meta.user_needs_error = str(exc.detail)
    else:
        meta.new_user_needs = sorted(new_user_needs)
        meta.stories_with_new_user_needs = _stories_with(project, new_user_needs)
    return meta


@router.get("/api/projects/{project_id}/documents/regression-analysis")
def download_regression_analysis(
    project_id: int,
    version: int | None = Query(None),
    revision_text: str | None = Query(None),
    di_version: int | None = Query(None),
    un_version: int | None = Query(None),
    rr_version: int | None = Query(None),
    db: Session = Depends(get_db),
):
    """Colonna H dei Bug: TIH-RR-PTBSYS.<rr_version>, obbligatoria se ci sono
    Bug in scope. Colonna E: TIH-DI.<di_version> su ogni Story e, per le Story figlie di
    una User Need nuova dell'increment (letta da Jira), anche
    TIH-UN.<un_version>."""
    project = _get_project_or_404(db, project_id)
    has_bugs = any(i.in_scope and i.issue_type == "Bug" for i in project.backlog_items)
    if has_bugs and (rr_version is None or rr_version < 1):
        raise HTTPException(status_code=400, detail="Indica la versione del Release Report (TIH-RR-PTBSYS) per la colonna H dei Bug")
    resolved_version, resolved_text = _resolve(version, revision_text, get_regression_analysis_defaults(project))
    new_user_needs = _new_user_needs(db, project) if un_version is not None else set()
    content, filename_stem = generate_regression_analysis(
        project, resolved_version, resolved_text, di_version, un_version, new_user_needs, rr_version
    )
    return _xlsx_response(content, filename_stem)


def _release_report_defaults(db: Session, project: models.Project) -> tuple[int, str]:
    """Il Release Report e' un unico documento di sistema (TIH-RR-PTBSYS),
    non uno per progetto: la versione proposta parte dall'ultima generata
    con uno qualunque dei progetti dello stesso utente, non solo da questo."""
    latest = (
        db.query(models.Project)
        .filter(models.Project.owner_id == project.owner_id, models.Project.rr_last_version.is_not(None))
        .order_by(models.Project.rr_last_version.desc())
        .first()
    )
    return get_release_report_defaults(latest or project)


@router.get("/api/projects/{project_id}/documents/release-report/meta", response_model=schemas.DocumentRevisionMeta)
def release_report_meta(project_id: int, db: Session = Depends(get_db)):
    """Valori di riferimento per il popup di generazione: prossima versione
    (ultima usata + 1, mostrata solo come suggerimento: l'utente deve
    sceglierla) e testo di revisione (ultimo usato)."""
    project = _get_project_or_404(db, project_id)
    next_version, last_revision_text = _release_report_defaults(db, project)
    return schemas.DocumentRevisionMeta(next_version=next_version, last_revision_text=last_revision_text)


@router.get("/api/projects/{project_id}/documents/release-report")
def download_release_report(
    project_id: int,
    version: int | None = Query(None),
    revision_text: str | None = Query(None),
    db: Session = Depends(get_db),
):
    project = _get_project_or_404(db, project_id)
    # La versione va sempre scelta esplicitamente dall'utente nel popup:
    # niente fallback automatico, il file viene salvato con quel numero.
    if version is None or version < 1:
        raise HTTPException(status_code=400, detail="Indica la versione del Release Report da generare")
    resolved_version, resolved_text = _resolve(version, revision_text, _release_report_defaults(db, project))

    content, filename_stem = generate_release_report(project, resolved_version, resolved_text)

    # La versione/testo usati diventano il default proposto alla prossima
    # generazione (incrementale rispetto a questa) - solo per la RR, che a
    # differenza di REA/PPR e' uno storico cumulativo di sistema.
    project.rr_last_version = resolved_version
    project.rr_last_revision_note = resolved_text
    db.commit()

    return _xlsx_response(content, filename_stem)


def _get_ppr_type_or_404(doc_type: str) -> None:
    if doc_type not in PPR_DOCUMENT_TYPES:
        raise HTTPException(status_code=404, detail=f"Tipo documento sconosciuto: {doc_type}")


@router.get("/api/projects/{project_id}/documents/ppr/{doc_type}/meta", response_model=schemas.PprDocumentMeta)
def ppr_meta(project_id: int, doc_type: str, db: Session = Depends(get_db)):
    """Valori proposti all'apertura del popup, prima di caricare i documenti
    precedenti (versione e Deliverable Check si aggiornano poi da quelli,
    vedi ppr_inspect)."""
    _get_ppr_type_or_404(doc_type)
    project = _get_project_or_404(db, project_id)
    return schemas.PprDocumentMeta(**get_ppr_defaults(project, doc_type))


def _decode_b64(value: str, what: str) -> bytes:
    try:
        return base64.b64decode(value, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise HTTPException(status_code=400, detail=f"{what}: file non valido") from exc


@router.post("/api/projects/{project_id}/documents/ppr/{doc_type}/inspect", response_model=schemas.PprInspection)
def ppr_inspect(project_id: int, doc_type: str, payload: schemas.PprInspectRequest, db: Session = Depends(get_db)):
    """Controlla un documento scelto nel popup (che sia del tipo giusto, coi
    fogli che servono) e ne legge ultima versione e descrizione della
    Revision History, per proporre la prossima. Il file non viene salvato."""
    _get_ppr_type_or_404(doc_type)
    _get_project_or_404(db, project_id)
    try:
        return inspect_ppr_file(doc_type, payload.role, _decode_b64(payload.file_b64, "Documento"))
    except PprError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/api/projects/{project_id}/documents/ppr/{doc_type}/candidates", response_model=list[schemas.PprCandidate])
def ppr_candidates(
    project_id: int,
    doc_type: str,
    role: str = Query(..., pattern="^(previous|previous_phase)$"),
    db: Session = Depends(get_db),
):
    """Documenti della cartella review dell'increment che possono fare da
    ultima versione (role=previous) o da fase precedente (previous_phase):
    gli .xlsx il cui nome inizia col codice del documento (es.
    "TIH-EXECUTION-PTBSYS.16-approved.xlsx"), ciascuno gia' controllato come
    se lo si caricasse nel popup. Dal piu' recente; vuoto senza cartella."""
    _get_ppr_type_or_404(doc_type)
    project = _get_project_or_404(db, project_id)
    expected_type = doc_type if role == "previous" else previous_phase_of(doc_type)
    folder = existing_folder(project.review_documents_folder)
    if folder is None or expected_type is None:
        return []
    prefix = PPR_DOCUMENT_TYPES[expected_type].filename.lower()
    files = [
        p
        for p in folder.iterdir()
        if p.is_file() and p.suffix.lower() == ".xlsx" and p.name.lower().startswith(prefix)
    ]
    candidates = []
    for path in sorted(files, key=lambda p: p.stat().st_mtime, reverse=True):
        candidate = schemas.PprCandidate(
            filename=path.name, modified=dt.datetime.fromtimestamp(path.stat().st_mtime)
        )
        try:
            candidate.info = schemas.PprInspection(**inspect_ppr_file(doc_type, role, path.read_bytes()))
        except (PprError, OSError) as exc:
            candidate.error = str(exc)
        candidates.append(candidate)
    return candidates


def _previous_content(project: models.Project, b64: str | None, filename: str | None, what: str) -> bytes | None:
    """Documento precedente del popup: caricato dal disco (base64) o scelto
    tra quelli della cartella review."""
    if b64:
        return _decode_b64(b64, what)
    if filename:
        path = file_in_folder(require_folder(project.review_documents_folder, "documenti delle review"), filename)
        if not path.is_file():
            raise HTTPException(status_code=404, detail=f"{what}: file non trovato nella cartella review: {filename}")
        return path.read_bytes()
    return None


@router.post("/api/projects/{project_id}/documents/ppr/{doc_type}")
def download_ppr_document(
    project_id: int, doc_type: str, payload: schemas.PprGenerateRequest, db: Session = Depends(get_db)
):
    """Genera il documento PPR (vedi services/ppr_document.py) dai documenti
    precedenti caricati nel popup (in base64 nel corpo) o scelti nella
    cartella review: il documento generato torna nella risposta, a salvarlo
    nella cartella ci pensa il frontend (vedi routers/review_folder.py)."""
    _get_ppr_type_or_404(doc_type)
    project = _get_project_or_404(db, project_id)
    previous = _previous_content(project, payload.previous_b64, payload.previous_filename, "Ultima versione")
    previous_phase = _previous_content(
        project, payload.previous_phase_b64, payload.previous_phase_filename, "Fase precedente"
    )
    try:
        content, filename_stem = generate_ppr_document(
            project,
            doc_type,
            payload.version,
            payload.revision_text,
            [d.model_dump() for d in payload.deliverables or []],
            previous,
            previous_phase,
        )
    except PprError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return _xlsx_response(content, filename_stem)


@router.get("/api/documents/ppr/{doc_type}/deliverables", response_model=list[schemas.PprReviewDeliverable])
def list_ppr_deliverables(doc_type: str):
    """Documenti attesi alla review, dal template MOD-PPR: li mostra la
    sezione Documents nel riquadro di ogni review."""
    _get_ppr_type_or_404(doc_type)
    return review_deliverables(doc_type)


@router.get("/api/projects/{project_id}/documents/ppr/{doc_type}/deliverables-txt")
def download_ppr_deliverables_txt(project_id: int, doc_type: str, db: Session = Depends(get_db)):
    """Elenco dei documenti attesi alla review con il loro owner (dal Task
    Guideline), scaricato insieme al documento PPR. Non c'e' per il
    Planning, i cui Deliverable Check si compilano nel popup."""
    _get_ppr_type_or_404(doc_type)
    if doc_type == "planning":
        raise HTTPException(status_code=404, detail="Elenco non previsto per il Planning")
    project = _get_project_or_404(db, project_id)
    content, filename = generate_ppr_deliverables_txt(project, doc_type)
    return Response(
        content=content,
        media_type="text/plain; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/api/projects/{project_id}/documents/kickoff-presentation")
def download_kickoff_presentation(project_id: int, db: Session = Depends(get_db)):
    """Presentazione di Kick-off (.pptx) dal template ufficiale, con scope,
    major requirements e timeline compilati dai dati dell'increment (vedi
    services/kickoff_presentation.py)."""
    project = _get_project_or_404(db, project_id)
    content, filename_stem = generate_kickoff_presentation(project, _complaint_numbers(db, project))
    return Response(
        content=content,
        media_type="application/vnd.openxmlformats-officedocument.presentationml.presentation",
        headers={"Content-Disposition": f'attachment; filename="{filename_stem}.pptx"'},
    )


def _complaint_numbers(db: Session, project: models.Project) -> dict[str, str]:
    """Numero del case Salesforce dei Bug dell'increment che sono complaint."""
    bug_keys = [i.jira_key for i in project.backlog_items if i.issue_type == "Bug"]
    return {
        c.jira_key: c.salesforce_case_number or ""
        for c in db.query(models.Complaint).filter(
            models.Complaint.jira_key.in_(bug_keys), models.Complaint.owner_id == project.owner_id
        )
    }


@router.get("/api/projects/{project_id}/documents/scope-narrative", response_model=schemas.ScopeNarrative)
def generate_scope_narrative(project_id: int, db: Session = Depends(get_db)):
    """Proposta di Scope discorsivo ricavata da Scope, Story e Bug in scope,
    con le regole della presentazione di Kick-off. Non viene salvata."""
    project = _get_project_or_404(db, project_id)
    return schemas.ScopeNarrative(html=scope_narrative_html(project, _complaint_numbers(db, project)))


# Documenti a cui l'esportazione aggiunge righe: foglio dei dati e inizio del
# nome del file.
WORKBOOK_DOCUMENTS = {
    "design-input": (SHEET_NAME, "TIH-DI-PTBSYS"),
    "user-needs": (USER_NEEDS_SHEET_NAME, "TIH-UN-PTBSYS"),
}
REQUIREMENT_ISSUE_TYPES = {"design-input": "Story", "user-needs": "Epic"}


def _get_workbook_document_or_404(document: str) -> tuple[str, str]:
    if document not in WORKBOOK_DOCUMENTS:
        raise HTTPException(status_code=404, detail=f"Documento sconosciuto: {document}")
    return WORKBOOK_DOCUMENTS[document]


def _workbook_inspection(content: bytes, sheet_name: str) -> schemas.PprInspection:
    version, author, description = inspect_workbook(content, sheet_name)
    return schemas.PprInspection(
        title=sheet_name, last_version=version, last_author=author, last_description=description
    )


@router.post("/api/projects/{project_id}/documents/{document}/inspect", response_model=schemas.PprInspection)
def workbook_inspect(project_id: int, document: str, payload: schemas.WorkbookInspectRequest, db: Session = Depends(get_db)):
    """Controlla il documento scelto nel popup di esportazione (Design Input o
    User Needs) e ne legge l'ultima versione. Il file non viene salvato."""
    sheet_name, _ = _get_workbook_document_or_404(document)
    _get_project_or_404(db, project_id)
    try:
        return _workbook_inspection(_decode_b64(payload.file_b64, "Documento"), sheet_name)
    except DesignInputError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/api/projects/{project_id}/documents/{document}/candidates", response_model=list[schemas.PprCandidate])
def workbook_candidates(project_id: int, document: str, db: Session = Depends(get_db)):
    """Versioni del documento presenti nella cartella review dell'increment,
    dalla piu' recente e gia' controllate come in workbook_inspect. Vuoto
    senza cartella."""
    sheet_name, prefix = _get_workbook_document_or_404(document)
    folder = existing_folder(_get_project_or_404(db, project_id).review_documents_folder)
    if folder is None:
        return []
    files = [
        p
        for p in folder.iterdir()
        if p.is_file() and p.suffix.lower() == ".xlsx" and p.name.lower().startswith(prefix.lower())
    ]
    candidates = []
    for path in sorted(files, key=lambda p: p.stat().st_mtime, reverse=True):
        candidate = schemas.PprCandidate(
            filename=path.name, modified=dt.datetime.fromtimestamp(path.stat().st_mtime)
        )
        try:
            candidate.info = _workbook_inspection(path.read_bytes(), sheet_name)
        except PermissionError:
            candidate.error = "aperto in un altro programma: chiudilo e riapri questo popup"
        except (DesignInputError, OSError) as exc:
            candidate.error = str(exc)
        candidates.append(candidate)
    return candidates


@router.post("/api/projects/{project_id}/documents/design-input")
def add_stories_to_design_input(
    project_id: int,
    filename: str = Query("TIH-DI-PTBSYS.xlsx"),
    update_draft: bool = Query(False),
    workbook: bytes = Body(..., media_type="application/octet-stream"),
    db: Session = Depends(get_db),
):
    """Riceve il documento Design Input corrente (il file .xlsx cosi' com'e',
    nel corpo della richiesta) e lo restituisce con le Story di questo
    increment aggiunte in cima al foglio "Design Input - Stories". Le Story
    dell'increment sono lette da Jira: quelle con la fix version
    dell'increment, in qualunque stato (anche non ancora Done), escluse
    quelle obsolete, che vengono solo segnalate. Con update_draft le
    modifiche restano nell'ultima versione, non ancora approvata, invece di
    crearne una nuova. Il file non viene salvato sul server."""
    project = _get_project_or_404(db, project_id)
    own, excluded, obsolete = _increment_requirements(db, project, "Story")
    stories = [
        Story(
            key=issue["key"],
            title=issue["summary"],
            description=issue["description"],
            components=", ".join(issue["components"]) or EMPTY_COMPONENTS,
            labels=", ".join(sorted(issue["labels"])),
        )
        for issue in own
    ]
    try:
        result = add_stories(
            workbook, stories, notes=f"Increment {project.code}", obsolete=obsolete, update_draft=update_draft
        )
    except DesignInputError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    response = _xlsx_response(result.content, _export_stem("design-input", filename, result.version, project))
    _set_export_headers(response, "X-Stories", result, excluded)
    if result.version is not None:
        project.di_last_version = result.version
        db.commit()
    return response


def _export_stem(document: str, filename: str, version: int | None, project: models.Project) -> str:
    """Nome del file esportato: col numero di versione del documento, non
    quello del file di partenza (che puo' dire "41-approved")."""
    _, code = WORKBOOK_DOCUMENTS[document]
    if version is not None:
        return f"{code}.{version} - {project.code}"
    stem = re.sub(r"[^\w\-. ()+]", "_", filename.rsplit(".", 1)[0], flags=re.ASCII) or code
    return stem if stem.endswith(f" - {project.code}") else f"{stem} - {project.code}"


def _set_export_headers(response: Response, prefix: str, result: ExportResult, excluded: list[str]) -> None:
    response.headers[f"{prefix}-Added"] = ", ".join(result.added_keys)
    response.headers[f"{prefix}-Skipped"] = str(result.skipped)
    # Lasciate fuori perche' il documento ha gia' lo stesso contenuto sotto
    # un altro ID: "NUOVO=ESISTENTE, ...".
    response.headers[f"{prefix}-Duplicates"] = ", ".join(f"{new}={old}" for new, old in result.duplicates)
    # Nuova versione del documento (revision history aggiornata); vuoto se la
    # Cover non e' stata aggiornata.
    response.headers[f"{prefix}-Version"] = str(result.version or "")
    # Issue con la fix version dell'increment lasciate fuori: "CHIAVE (motivo), ...".
    response.headers[f"{prefix}-Excluded"] = ", ".join(excluded)
    # Obsolete presenti nel foglio (le righe non vengono cancellate): quelle
    # scritte come "Removed" nella nuova revisione, e quelle gia' dichiarate
    # in una revisione precedente ma ancora presenti.
    response.headers[f"{prefix}-Removed"] = ", ".join(result.removed)
    response.headers[f"{prefix}-Still-Present"] = ", ".join(result.still_present)


def _issue_number(jira_key: str) -> int:
    number = jira_key.rsplit("-", 1)[-1]
    return int(number) if number.isdigit() else 0


@router.post("/api/projects/{project_id}/documents/user-needs")
def add_user_needs_to_document(
    project_id: int,
    filename: str = Query("TIH-UN-PTBSYS.xlsx"),
    update_draft: bool = Query(False),
    workbook: bytes = Body(..., media_type="application/octet-stream"),
    db: Session = Depends(get_db),
):
    """Come il Design Input, per il documento User Needs (TIH-UN): riceve il
    file .xlsx corrente e lo restituisce con le User Need di questo increment
    aggiunte in cima al foglio "User Needs". Le User Need dell'increment sono
    lette da Jira: gli Epic con Epic Category "UN" e la fix version
    dell'increment, in qualunque stato (anche non ancora Done), escluse
    quelle obsolete. Gli Epic con quella fix version lasciati fuori (non
    User Need, oppure obsoleti) vengono solo segnalati."""
    project = _get_project_or_404(db, project_id)
    own, excluded, obsolete = _increment_requirements(db, project, "Epic")
    try:
        result = add_user_needs(
            workbook,
            [UserNeed(key=issue["key"], text=issue["summary"]) for issue in own],
            notes=f"Increment {project.code}",
            obsolete=obsolete,
            update_draft=update_draft,
        )
    except DesignInputError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    response = _xlsx_response(result.content, _export_stem("user-needs", filename, result.version, project))
    _set_export_headers(response, "X-User-Needs", result, excluded)
    if result.version is not None:
        project.un_last_version = result.version
        db.commit()
    return response


def _fetch_requirements(db: Session, project: models.Project, issue_type: str) -> list[dict]:
    """Issue di un tipo (Epic per le User Need, Story per i Design Input) del
    progetto Jira dell'increment (es. PTBSYS), lette da Jira."""
    jira_settings = db.get(models.AppSettings, SETTINGS_ROW_ID)
    try:
        return fetch_requirement_issues(
            (jira_settings.jira_base_url if jira_settings else None) or "",
            (jira_settings.jira_email if jira_settings else None) or "",
            (jira_settings.jira_api_token if jira_settings else None) or "",
            project.code.split("-", 1)[0],
            issue_type,
        )
    except JiraClientError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


def _in_increment(issue: dict, project: models.Project) -> bool:
    """L'issue ha la fix version di questo increment. Su Jira il nome della
    fix version puo' avere un suffisso dopo il codice (es. "PTBSYS-03-004 -
    December 26" per l'increment PTBSYS-03-004)."""
    return any(
        name == project.code or name.startswith((f"{project.code} ", f"{project.code}-"))
        for name in issue["fix_versions"]
    )


def _increment_requirements(
    db: Session, project: models.Project, issue_type: str
) -> tuple[list[dict], list[str], set[str]]:
    """Issue da aggiungere al documento per questo increment: quelle con la
    sua fix version, in qualunque stato, dalla piu' recente (numero di issue
    piu' alto) come nel documento. Restituisce anche quelle con la stessa fix
    version lasciate fuori, come "CHIAVE (motivo)", e le chiavi di tutte le
    issue obsolete (di qualunque increment), che nel documento non devono
    esserci."""
    everything = _fetch_requirements(db, project, issue_type)
    obsolete = {issue["key"] for issue in everything if issue["eligible"] and issue["obsolete"]}
    own, left_out = _split_increment(everything, project)
    return own, [f"{issue['key']} ({_left_out_reason(issue)})" for issue in left_out], obsolete


def _split_increment(issues: list[dict], project: models.Project) -> tuple[list[dict], list[dict]]:
    """Le issue con la fix version dell'increment, dalla piu' recente: quelle
    che vanno nel documento e quelle lasciate fuori."""
    mine = sorted(
        (issue for issue in issues if _in_increment(issue, project)),
        key=lambda issue: _issue_number(issue["key"]),
        reverse=True,
    )
    return (
        [issue for issue in mine if issue["eligible"] and not issue["obsolete"]],
        [issue for issue in mine if not issue["eligible"] or issue["obsolete"]],
    )


def _left_out_reason(issue: dict) -> str:
    return "obsoleta" if issue["eligible"] else f"Epic Category {issue['category'] or 'vuota'}"


@router.get("/api/projects/{project_id}/documents/{document}/requirements", response_model=schemas.IncrementRequirements)
def increment_requirements(project_id: int, document: str, db: Session = Depends(get_db)):
    """Le Story o User Need create per questo increment, lette da Jira con le
    stesse regole dell'esportazione: quelle che andranno nel documento e
    quelle con la stessa fix version lasciate fuori, col motivo."""
    _get_workbook_document_or_404(document)
    project = _get_project_or_404(db, project_id)
    own, left_out = _split_increment(_fetch_requirements(db, project, REQUIREMENT_ISSUE_TYPES[document]), project)

    def item(issue: dict, reason: str = "") -> schemas.IncrementRequirement:
        return schemas.IncrementRequirement(
            key=issue["key"],
            summary=issue["summary"],
            status=issue["status"],
            components=issue["components"],
            labels=sorted(issue["labels"]),
            reason=reason,
        )

    return schemas.IncrementRequirements(
        included=[item(issue) for issue in own],
        left_out=[item(issue, _left_out_reason(issue)) for issue in left_out],
    )


@router.post("/api/projects/{project_id}/documents/user-needs/check", response_model=schemas.RequirementsCheck)
def check_user_needs_document(
    project_id: int,
    workbook: bytes = Body(..., media_type="application/octet-stream"),
    db: Session = Depends(get_db),
):
    """Confronta il foglio "User Needs" del file ricevuto con le User Need su
    Jira: vedi _check_requirements."""
    return _check_requirements(db, _get_project_or_404(db, project_id), workbook, USER_NEEDS_SHEET_NAME, "Epic")


@router.post("/api/projects/{project_id}/documents/design-input/check", response_model=schemas.RequirementsCheck)
def check_design_input_document(
    project_id: int,
    workbook: bytes = Body(..., media_type="application/octet-stream"),
    db: Session = Depends(get_db),
):
    """Confronta il foglio "Design Input - Stories" del file ricevuto con le
    Story su Jira: vedi _check_requirements."""
    return _check_requirements(db, _get_project_or_404(db, project_id), workbook, SHEET_NAME, "Story")


def _check_requirements(
    db: Session, project: models.Project, workbook: bytes, sheet_name: str, issue_type: str
) -> schemas.RequirementsCheck:
    """Confronta gli ID di un foglio (User Needs o Design Input) con le issue
    su Jira (sola lettura): il documento dovrebbe contenere tutte e sole
    quelle non obsolete che sono in Done oppure hanno la fix version di
    questo increment (nuove, anche se non ancora Done). Un'issue sostituita
    da un'altra ("is expanded by") resta in Done su Jira ma nel documento
    non deve esserci. Il file non viene modificato ne' salvato."""
    try:
        document_ids = read_ids(workbook, sheet_name)
    except DesignInputError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    issues = _fetch_requirements(db, project, issue_type)
    all_by_key = {issue["key"]: issue for issue in issues}
    by_key = {key: issue for key, issue in all_by_key.items() if issue["eligible"]}
    in_document = set(document_ids)
    current = {issue["key"] for issue in issues if _in_increment(issue, project)}

    def item(key: str) -> schemas.RequirementCheckItem:
        issue = all_by_key[key]
        return schemas.RequirementCheckItem(
            key=key,
            summary=issue["summary"],
            status=issue["status"],
            category=issue["category"],
            expanded_by=issue["expanded_by"],
            current_increment=key in current,
        )

    def newest_first(keys) -> list[str]:
        return sorted(keys, key=_issue_number, reverse=True)

    valid = {k for k, issue in by_key.items() if issue["done"] and not issue["obsolete"]}
    expected = valid | {k for k, issue in by_key.items() if k in current and not issue["obsolete"]}
    known = in_document & set(by_key)
    return schemas.RequirementsCheck(
        jira_project=project.code.split("-", 1)[0],
        document_count=len(document_ids),
        jira_valid_count=len(valid),
        jira_obsolete_count=sum(1 for issue in by_key.values() if issue["done"] and issue["obsolete"]),
        missing=[item(k) for k in newest_first(expected - in_document)],
        obsolete_in_document=[item(k) for k in newest_first(k for k in known if by_key[k]["obsolete"])],
        not_done_in_document=[
            item(k) for k in newest_first(k for k in known if not by_key[k]["done"] and not by_key[k]["obsolete"])
        ],
        wrong_category_in_document=[item(k) for k in newest_first((in_document & set(all_by_key)) - known)],
        unknown_in_document=newest_first(in_document - set(all_by_key)),
        repeated_in_document=newest_first({k for k in document_ids if document_ids.count(k) > 1}),
    )


# ---------- Release Notice ----------


def _release_notice_input(db: Session, project: models.Project, payload: schemas.ReleaseNoticeRequest) -> NoticeInput:
    release = release_of(db, project)
    return NoticeInput(
        increment_code=project.code,
        scope_html=project.scope_narrative,
        fallback_scope=release.objective if release else None,
        components=[NoticeComponent(pn=c.pn.strip(), name=c.name.strip(), code=c.code.strip()) for c in payload.components],
        pn_links=payload.pn_links,
        change_order_label=payload.change_order_label,
        change_order_url=payload.change_order_url,
        compatibility_matrix_url=payload.compatibility_matrix_url,
        note=payload.note,
    )


def _release_notice_template_info(tokens: list[str] | None = None) -> schemas.ReleaseNoticeTemplateInfo:
    custom = release_notice.is_custom_template()
    found = tokens if tokens is not None else release_notice.template_tokens()
    return schemas.ReleaseNoticeTemplateInfo(
        custom=custom,
        updated_at=(
            dt.datetime.fromtimestamp(release_notice.template_path().stat().st_mtime, tz=dt.timezone.utc) if custom else None
        ),
        unknown_placeholders=release_notice.unknown_tokens(found),
        placeholders=[schemas.ReleaseNoticePlaceholder(token=t, description=d) for t, d in release_notice.PLACEHOLDERS],
    )


@router.get("/api/projects/{project_id}/documents/release-notice/meta", response_model=schemas.ReleaseNoticeMeta)
def release_notice_meta(project_id: int, db: Session = Depends(get_db)):
    """Valori proposti per il popup: componenti della release dell'increment
    (sezione Releases) e Change Order, piu' lo stato del template."""
    project = _get_project_or_404(db, project_id)
    release = release_of(db, project)
    components = default_components(db, release)
    warnings = []
    if not (project.scope_narrative or "").strip():
        warnings.append(
            "Manca lo Scope discorsivo dell'increment (Dashboard): "
            + ("si usa lo Scopo scritto in Releases." if release and release.objective else "la sezione delle novità resta vuota.")
        )
    if not components:
        warnings.append("Nessun componente nella release dell'increment (sezione Releases o tab Components & PN).")
    missing = [c.name or c.pn for c in components if not c.code or "_" not in c.code]
    if missing:
        warnings.append("Componenti senza sigla o fix version: " + ", ".join(missing) + ".")
    if not project.change_order_label:
        warnings.append("Manca il Change Order dell'increment (sezione Documents).")
    request = schemas.ReleaseNoticeRequest(
        components=[schemas.ReleaseNoticeComponent(pn=c.pn, name=c.name, code=c.code) for c in components],
        change_order_label=project.change_order_label,
    )
    try:
        subject = release_notice.subject(_release_notice_input(db, project, request))
        template = _release_notice_template_info()
    except Exception as exc:  # template caricato non leggibile
        raise HTTPException(status_code=422, detail=f"Template della Release Notice non leggibile: {exc}") from exc
    if template.unknown_placeholders:
        warnings.append("Segnaposto non riconosciuti nel template: " + ", ".join(template.unknown_placeholders) + ".")
    return schemas.ReleaseNoticeMeta(
        subject=subject,
        components=request.components,
        change_order_label=project.change_order_label,
        change_order_url=project.change_order_url,
        has_scope_narrative=bool((project.scope_narrative or "").strip()),
        warnings=warnings,
        template=template,
    )


INVALID_FILENAME_CHARS = re.compile(r'[\\/:*?"<>|]+')


@router.post("/api/projects/{project_id}/documents/release-notice")
def download_release_notice(project_id: int, payload: schemas.ReleaseNoticeRequest, db: Session = Depends(get_db)):
    project = _get_project_or_404(db, project_id)
    content, subject = release_notice.generate_docx(_release_notice_input(db, project, payload))
    filename = INVALID_FILENAME_CHARS.sub("-", subject).strip() or f"Release Notice {project.code}"
    return Response(
        content=content,
        media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        headers={"Content-Disposition": f'attachment; filename="{filename}.docx"'},
    )


@router.post("/api/projects/{project_id}/documents/release-notice/html", response_model=schemas.ReleaseNoticeHtml)
def release_notice_html(project_id: int, payload: schemas.ReleaseNoticeRequest, db: Session = Depends(get_db)):
    """Il corpo della mail da incollare in Outlook (HTML e testo semplice)."""
    project = _get_project_or_404(db, project_id)
    subject, html, text = release_notice.generate_html(_release_notice_input(db, project, payload))
    return schemas.ReleaseNoticeHtml(subject=subject, html=html, text=text)


@router.get("/api/documents/release-notice/template")
def download_release_notice_template():
    """Il template in uso (personalizzato o predefinito), da modificare in Word."""
    return Response(
        content=release_notice.template_path().read_bytes(),
        media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        headers={"Content-Disposition": 'attachment; filename="Release Notice - template.docx"'},
    )


@router.put("/api/documents/release-notice/template", response_model=schemas.ReleaseNoticeTemplateInfo)
def upload_release_notice_template(content: bytes = Body(..., media_type="application/octet-stream")):
    try:
        tokens = release_notice.validate_template(content)
        release_notice.save_custom_template(content)
    except release_notice.ReleaseNoticeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return _release_notice_template_info(tokens)


@router.delete("/api/documents/release-notice/template", response_model=schemas.ReleaseNoticeTemplateInfo)
def reset_release_notice_template():
    """Torna al template predefinito."""
    release_notice.reset_template()
    return _release_notice_template_info()
