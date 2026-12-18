import datetime as dt
import json
import re

from sqlalchemy import Boolean, Date, DateTime, Float, ForeignKey, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base


def _utcnow() -> dt.datetime:
    return dt.datetime.utcnow()


class Increment(Base):
    """Un progetto (es. "PTIH-PT13"), con budget (ore per ruolo + materiali)
    e durata: modello UI "Progetto". Appartiene al massimo a un Project (il
    rilascio/"Increment" in UI): piu' Increment (Progetto) possono
    condividere lo stesso Project (rilascio) quando le ore di quel rilascio
    vanno rendicontate su piu' progetti diversi (es. un progetto
    "principale" + uno di maintenance)."""

    __tablename__ = "increments"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    # Utente proprietario (vedi app/ownership.py): ogni PJM vede solo i suoi.
    owner_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True, index=True)
    code: Mapped[str] = mapped_column(String(64), index=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    start_date: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    end_date: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    estimated_budget_hours: Mapped[float] = mapped_column(Float, default=0)
    estimated_budget_material: Mapped[float] = mapped_column(Float, default=0)
    # Project (rilascio/"Increment" in UI) su cui questo progetto rendiconta
    # le ore, se assegnato: un progetto appartiene al massimo a un Project.
    # Resta vuoto se il progetto e' collegato tramite i suoi sotto-progetti
    # (vedi SubProject).
    project_id: Mapped[int | None] = mapped_column(ForeignKey("projects.id", ondelete="SET NULL"), nullable=True)
    # "Calcolatore ore progetto": periodo su cui calcolare le ore disponibili
    # (se vuoto la UI usa start_date/end_date del progetto) e giorni di
    # ferie/chiusura da sottrarre ai giorni lavorativi del periodo. Le
    # tipologie di risorsa sono in IncrementResourceType.
    calc_start_date: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    calc_end_date: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    calc_vacation_days: Mapped[float] = mapped_column(Float, default=0)
    # Fattore correttivo (%) applicato alle ore del team: 85 = ore ridotte
    # del 15% (riunioni, attivita' non di progetto...).
    calc_correction_percent: Mapped[float] = mapped_column(Float, default=100)
    # "Congela budget": da qui il budget iniziale (Dettaglio budget ore e
    # Dettaglio materiali) non cambia piu', solo le review (services/budget.py).
    budget_frozen_at: Mapped[dt.datetime | None] = mapped_column(DateTime, nullable=True)
    # Ultima correzione del budget iniziale fatta dopo il congelamento
    # (errori, risorsa dimenticata), senza passare da una review.
    budget_corrected_at: Mapped[dt.datetime | None] = mapped_column(DateTime, nullable=True)
    # Fissato nella sidebar (scelto dalla pagina elenco).
    sidebar_pinned: Mapped[bool] = mapped_column(Boolean, default=False)
    # Link della cartella/progetto Wrike: gli snapshot del Consumo risorse
    # ne leggono le ore registrate (services/wrike.py).
    wrike_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, default=_utcnow)
    updated_at: Mapped[dt.datetime] = mapped_column(DateTime, default=_utcnow, onupdate=_utcnow)

    project: Mapped["Project | None"] = relationship(back_populates="progetti")
    resource_types: Mapped[list["IncrementResourceType"]] = relationship(
        back_populates="increment", cascade="all, delete-orphan", order_by="IncrementResourceType.order"
    )
    budget_lines: Mapped[list["IncrementBudgetLine"]] = relationship(
        back_populates="increment", cascade="all, delete-orphan", order_by="IncrementBudgetLine.order"
    )
    hours_detail_rows: Mapped[list["IncrementHoursDetailRow"]] = relationship(
        back_populates="increment", cascade="all, delete-orphan", order_by="IncrementHoursDetailRow.order"
    )
    hours_reviews: Mapped[list["IncrementHoursReview"]] = relationship(
        back_populates="increment", cascade="all, delete-orphan", order_by="IncrementHoursReview.order"
    )
    hours_costs: Mapped[list["IncrementHoursCost"]] = relationship(
        back_populates="increment", cascade="all, delete-orphan", order_by="IncrementHoursCost.order"
    )
    material_costs: Mapped[list["IncrementMaterialCost"]] = relationship(
        back_populates="increment", cascade="all, delete-orphan", order_by="IncrementMaterialCost.order"
    )
    material_budget_rows: Mapped[list["IncrementMaterialBudgetRow"]] = relationship(
        back_populates="increment", cascade="all, delete-orphan", order_by="IncrementMaterialBudgetRow.order"
    )
    budget_reviews: Mapped[list["IncrementBudgetReview"]] = relationship(
        back_populates="increment", cascade="all, delete-orphan", order_by="IncrementBudgetReview.order"
    )
    snapshots: Mapped[list["IncrementSnapshot"]] = relationship(
        back_populates="increment", cascade="all, delete-orphan", order_by="IncrementSnapshot.snapshot_date"
    )
    sub_projects: Mapped[list["SubProject"]] = relationship(
        back_populates="increment", cascade="all, delete-orphan", order_by="SubProject.order"
    )


class SubProject(Base):
    """Un sotto-progetto di un progetto (Increment), con un suo budget ore:
    serve ai progetti che non vanno per intero su un solo rilascio, come una
    maintenance divisa tra piu' rilasci (es. "PTIH-MA26" con un
    sotto-progetto per il rilascio 03-003 e uno per lo 03-004). Ogni
    sotto-progetto si collega a un Project (rilascio) per conto suo.

    Un progetto si collega o per intero (Increment.project_id) o tramite i
    suoi sotto-progetti, mai in entrambi i modi: il vincolo e' applicato in
    routers/increments.py."""

    __tablename__ = "sub_projects"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    increment_id: Mapped[int] = mapped_column(ForeignKey("increments.id", ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(String(128))
    budget_hours: Mapped[float] = mapped_column(Float, default=0)
    # Project (rilascio/"Increment" in UI) su cui questo sotto-progetto
    # rendiconta le ore, se assegnato.
    project_id: Mapped[int | None] = mapped_column(ForeignKey("projects.id", ondelete="SET NULL"), nullable=True)
    order: Mapped[int] = mapped_column(Integer, default=0)

    increment: Mapped["Increment"] = relationship(back_populates="sub_projects")
    project: Mapped["Project | None"] = relationship(back_populates="sub_projects")
    # cascade lato ORM, come per IncrementBudgetLine.snapshot_values.
    snapshot_values: Mapped[list["IncrementSnapshotSubValue"]] = relationship(
        back_populates="sub_project", cascade="all, delete-orphan"
    )

    @property
    def increment_code(self) -> str:
        return self.increment.code

    @property
    def actual_hours(self) -> float:
        """Ore usate: l'Actual di questo sotto-progetto nell'ultimo snapshot
        dello Storico del progetto (0 se non c'e' o non e' stato inserito)."""
        snapshots = self.increment.snapshots
        if not snapshots:
            return 0.0
        return next((v.actual_hours for v in snapshots[-1].sub_values if v.sub_project_id == self.id), 0.0)


# Fasi delle attivita' per Release e della chiusura dei PBI sviluppati
# (BacklogItem.activity_phase / closure_phase) per tipo di increment.
REVIEW_TYPE_PHASES = {
    "full_review": ("execution", "deployment", "release"),
    "medium_change": ("medium_change",),
}


def activity_phase_for(review_type: str | None, value: str | None) -> str | None:
    """La fase valida per il tipo di increment: in un Medium Change tutto
    va sulla review di Medium Change; tornando a Full Review, Medium Change
    diventa Execution."""
    if value is None:
        return None
    allowed = REVIEW_TYPE_PHASES.get(review_type or "full_review", REVIEW_TYPE_PHASES["full_review"])
    return value if value in allowed else allowed[0]


class Project(Base):
    """Un rilascio (es. "PTBSYS-03-004"), sincronizzato da Jira via una fix
    version: modello UI "Increment". Puo' avere piu' Increment (Progetto)
    collegati (vedi Increment.project_id) quando le sue ore vanno
    rendicontate su progetti diversi."""

    __tablename__ = "projects"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    # Utente proprietario (vedi app/ownership.py): ogni PJM vede solo i suoi.
    owner_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True, index=True)
    code: Mapped[str] = mapped_column(String(64), index=True)
    name: Mapped[str] = mapped_column(String(255))
    status: Mapped[str] = mapped_column(String(64), default="Kick-off")
    scope: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Lo Scope in forma discorsiva, per Change Order e Release Notice.
    scope_narrative: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Scope congelato (baseline): da quel momento ogni modifica allo Scope
    # schematico finisce in ScopeRevision. scope_baseline e' lo Scope al
    # momento del freeze; None in scope_frozen_at = non congelato.
    scope_frozen_at: Mapped[dt.datetime | None] = mapped_column(DateTime, nullable=True)
    scope_frozen_by: Mapped[str | None] = mapped_column(String(255), nullable=True)
    scope_baseline: Mapped[str | None] = mapped_column(Text, nullable=True)
    start_date: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    # start_date, code_freeze_date e planned_finish_date sono copie in sola
    # lettura delle date aggiornate delle fasi scelte per l'increment
    # (start_phase_id, code_freeze_phase_id, finish_phase_id; vedi
    # routers/projects.sync_phase_dates): le mantiene il backend, cosi' chi
    # legge l'increment (Backlog, Gantt, Monte Carlo, presentazioni,
    # Releases...) usa sempre le date delle fasi. Fase non scelta = data vuota.
    code_freeze_date: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    planned_finish_date: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    # Fasi che danno Project start, Code freeze e Planned finish
    # dell'increment: le sceglie l'utente (le fasi hanno nomi liberi).
    start_phase_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    code_freeze_phase_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    finish_phase_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # Fasi in ordine: spostando la data aggiornata di una fase, la pagina
    # propone di spostare le successive che finirebbero prima (e avvisa se la
    # fase andrebbe prima della precedente). Disattivabile per increment.
    keep_phase_order: Mapped[bool] = mapped_column(Boolean, default=True)
    # Tipo di increment: "full_review" (Execution, Deployment e Release to
    # Market) o "medium_change" (la sola review di Medium Change, che vale
    # come rilascio). Decide le fasi delle attivita' per Release e della
    # chiusura dei PBI sviluppati (vedi activity_phase_for); si cambia con
    # PUT /api/projects/{id}/review-type.
    review_type: Mapped[str] = mapped_column(String(32), default="full_review")
    # JQL dei Planned e Unplanned PBI Done per le simulazioni del
    # Forecasting (come nel foglio Excel); {inizio_sviluppi} = Inizio
    # sviluppi effettivo (o Project start). Vuote = le JQL predefinite
    # dell'utente (UserSettings), e se mancano anche quelle le label.
    planned_done_jql: Mapped[str | None] = mapped_column(Text, nullable=True)
    unplanned_done_jql: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Inizio reale degli sviluppi (puo' differire da start_date, che spesso e'
    # solo l'avvio formale del progetto): usato in Forecasting per contare
    # solo i PBI Done da quella data in poi quando si crea una nuova
    # simulazione.
    dev_start_date: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    jira_jql: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Link al Change Order (sezione Documents), globale per il progetto, con
    # testo alternativo opzionale da mostrare al posto dell'URL.
    change_order_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    change_order_label: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Impatto Software del CO gia' dichiarato (Involved): True/False quando
    # l'automazione del CO lo ha visto (pulsante Software nel pannello =
    # ancora da dichiarare) o l'utente lo ha segnato; None = non si sa.
    # Decide il passo mostrato in Documents.
    co_software_involved: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    # Status del CO sul portale (es. "02-Draft") e quando e' stato letto:
    # dal pannello del CO, in headless (services/tools/change_order_status.py)
    # o di passaggio quando l'automazione apre il CO.
    co_status: Mapped[str | None] = mapped_column(String(64), nullable=True)
    co_status_checked_at: Mapped[dt.datetime | None] = mapped_column(DateTime, nullable=True)
    # Valutazioni del CO lette insieme allo Status (JSON): righe di
    # Departments Targets (valutazione dei reparti in Execution) e di Row
    # Review (chi fa la review e a che punto e'). Vedi
    # change_order_browser.read_co_details e GET .../change-order/details.
    co_details_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Cartelle su file system (create a mano dall'utente, qui solo il
    # percorso): presentazioni degli scenari delle Story (colonna Scenarios
    # del Backlog) e documenti delle review.
    scenarios_folder: Mapped[str | None] = mapped_column(Text, nullable=True)
    review_documents_folder: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Ultima versione e ultimo testo di revisione usati per generare il
    # Release Report da questa app: propongono i valori di default (versione
    # incrementata, testo da modificare) alla generazione successiva. None
    # finche' il progetto non ha mai generato un Release Report da qui.
    rr_last_version: Mapped[int | None] = mapped_column(Integer, nullable=True)
    rr_last_revision_note: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Versioni di TIH-DI e TIH-UN prodotte dall'ultima esportazione fatta da
    # questa app per l'increment: proposte nella colonna E (Impact on User
    # Needs / DIR / MRS) della Regression Analysis.
    di_last_version: Mapped[int | None] = mapped_column(Integer, nullable=True)
    un_last_version: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # Segna un increment come "in corso" - possono essercene piu' di uno
    # contemporaneamente (es. per capire su quale backlog basare
    # l'ordinamento della colonna Next della Kanban Jira).
    is_current: Mapped[bool] = mapped_column(Boolean, default=False)
    # Data in cui l'increment e' stato rilasciato: valorizzata = "Rilasciato".
    release_date: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    # Posizione della riga nel Gantt della Dashboard generale quando
    # l'ordinamento e' "Manuale" (0 = in alto). None per gli increment mai
    # riordinati a mano: finiscono in fondo, per data di inizio.
    gantt_order: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # Fissato nella sidebar (scelto dalla pagina elenco).
    sidebar_pinned: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, default=_utcnow)
    updated_at: Mapped[dt.datetime] = mapped_column(DateTime, default=_utcnow, onupdate=_utcnow)

    phases: Mapped[list["Phase"]] = relationship(back_populates="project", cascade="all, delete-orphan", order_by="Phase.order")
    non_working_days: Mapped[list["NonWorkingDay"]] = relationship(
        back_populates="project", cascade="all, delete-orphan", order_by="NonWorkingDay.start_date"
    )
    # Tutti gli item, archiviati compresi: serve solo per eliminarli col progetto.
    all_backlog_items: Mapped[list["BacklogItem"]] = relationship(back_populates="project", cascade="all, delete-orphan", order_by="BacklogItem.priority_order")
    # Il backlog vero e proprio, senza gli item archiviati (vedi
    # BacklogItem.archived_at): e' quello che usano metriche, documenti e
    # presentazioni.
    @property
    def backlog_counts(self) -> dict:
        """PBI del backlog in scope (Rejected esclusi, come nella Dashboard
        dell'increment) per stato: popup del Gantt della Dashboard generale."""
        items = [i for i in self.backlog_items if i.in_scope and i.jira_status != "Rejected"]
        statuses = [i.status for i in items]
        return {
            "total": len(items),
            "done": statuses.count("Done"),
            "in_progress": statuses.count("In Progress"),
            "to_do": statuses.count("To Do"),
        }

    backlog_items: Mapped[list["BacklogItem"]] = relationship(
        primaryjoin="and_(Project.id == BacklogItem.project_id, BacklogItem.archived_at.is_(None))",
        viewonly=True,
        order_by="BacklogItem.priority_order",
    )
    snapshots: Mapped[list["Snapshot"]] = relationship(back_populates="project", cascade="all, delete-orphan", order_by="Snapshot.snapshot_date")
    scope_revisions: Mapped[list["ScopeRevision"]] = relationship(
        back_populates="project", cascade="all, delete-orphan", order_by="ScopeRevision.id"
    )
    forecast_simulations: Mapped[list["ForecastSimulation"]] = relationship(
        back_populates="project", cascade="all, delete-orphan", order_by="ForecastSimulation.id"
    )
    progetti: Mapped[list["Increment"]] = relationship(back_populates="project", order_by="Increment.code")
    # Sotto-progetti collegati a questo rilascio (di progetti non collegati
    # per intero, vedi SubProject).
    sub_projects: Mapped[list["SubProject"]] = relationship(back_populates="project", order_by="SubProject.id")


class ScopeRevision(Base):
    """Registro dello Scope congelato: il freeze (kind "freeze", anche un
    nuovo freeze che sposta la baseline), ogni modifica dopo il freeze
    ("change", con lo Scope prima e dopo e il motivo) e lo scongelamento
    ("unfreeze"). Le sole spunte delle caselle non contano come modifica."""

    __tablename__ = "scope_revisions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    kind: Mapped[str] = mapped_column(String(16))
    previous_html: Mapped[str | None] = mapped_column(Text, nullable=True)
    html: Mapped[str | None] = mapped_column(Text, nullable=True)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    user_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, default=_utcnow)

    project: Mapped["Project"] = relationship(back_populates="scope_revisions")


class Phase(Base):
    __tablename__ = "phases"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(String(64))
    # Data originale (baseline): la prima pianificata, poi fissa salvo
    # modifica a mano. planned_date e' la data pianificata aggiornata, quella
    # che vale ora (Backlog, Gantt e presentazioni usano questa); ogni suo
    # cambio finisce in `changes`.
    original_date: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    planned_date: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    actual_date: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    order: Mapped[int] = mapped_column(Integer, default=0)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)

    project: Mapped["Project"] = relationship(back_populates="phases")
    changes: Mapped[list["PhaseDateChange"]] = relationship(
        back_populates="phase", cascade="all, delete-orphan", order_by="PhaseDateChange.changed_at"
    )


class PhaseDateChange(Base):
    """Storico dei cambi della data pianificata aggiornata di una fase."""

    __tablename__ = "phase_date_changes"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    phase_id: Mapped[int] = mapped_column(ForeignKey("phases.id", ondelete="CASCADE"))
    old_date: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    new_date: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    changed_at: Mapped[dt.datetime] = mapped_column(DateTime, default=_utcnow)

    phase: Mapped["Phase"] = relationship(back_populates="changes")


class NonWorkingDay(Base):
    """Giorni non lavorativi del team di un increment (ferie, malattia,
    chiusure), dal primo all'ultimo giorno compresi: la pianificazione del
    Backlog (Sizing -> Fine pian., cascata, predecessori) li salta come i
    sabati e le domeniche."""

    __tablename__ = "non_working_days"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"))
    start_date: Mapped[dt.date] = mapped_column(Date)
    end_date: Mapped[dt.date] = mapped_column(Date)
    description: Mapped[str | None] = mapped_column(String(128), nullable=True)

    project: Mapped["Project"] = relationship(back_populates="non_working_days")


class IncrementBudgetLine(Base):
    """Una voce del progetto (es. "Hours", "Prototype", "Travels"): solo il
    nome e l'unita' (is_hours), niente valori - Budget e Actual vivono
    entrambi per snapshot (vedi IncrementSnapshotValue), perche' anche il
    budget puo' cambiare nel tempo (raramente, per una revisione budget)."""

    __tablename__ = "increment_budget_lines"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    increment_id: Mapped[int] = mapped_column(ForeignKey("increments.id", ondelete="CASCADE"))
    category_name: Mapped[str] = mapped_column(String(128))
    # Distingue le voci in ore (sommate in "Budget ore"/"Ore usate" del
    # Totale progetto) da quelle in altra unita', tipicamente euro (sommate
    # in "Budget materiali"): puramente per i totali aggregati, l'utente
    # sceglie liberamente per ogni voce che aggiunge.
    is_hours: Mapped[bool] = mapped_column(Boolean, default=False)
    order: Mapped[int] = mapped_column(Integer, default=0)

    # cascade lato ORM: SQLite qui non applica i vincoli di FK (niente
    # PRAGMA foreign_keys=ON), quindi senza questa relazione cancellare una
    # voce lascerebbe orfani i suoi valori in ogni IncrementSnapshotValue.
    snapshot_values: Mapped[list["IncrementSnapshotValue"]] = relationship(
        back_populates="budget_line", cascade="all, delete-orphan"
    )

    increment: Mapped["Increment"] = relationship(back_populates="budget_lines")


# Tipologie di risorsa di default del Calcolatore ore di un progetto: create
# alla creazione del progetto (e, una tantum, per quelli gia' esistenti - vedi
# run_lightweight_migrations), poi liberamente modificabili.
# Sono anche le voci della ripartizione dell'Actual ore (vedi
# routers/increments.py, ACTUAL_SPLIT_NAMES): stessi nomi, cosi' budget e
# actual si confrontano ruolo per ruolo.
DEFAULT_RESOURCE_TYPES = ["Project Management", "Develop", "Testing", "System Testing"]
# Nomi usati prima dell'unificazione, rinominati una tantum nei dati
# esistenti (vedi database.run_lightweight_migrations).
LEGACY_RESOURCE_TYPE_NAMES = {
    "PJM": "Project Management",
    "Dev": "Develop",
    "Tester": "Testing",
    "System Tester": "System Testing",
}


class IncrementResourceType(Base):
    """Una tipologia di risorsa ("DEV") del Calcolatore ore progetto: quante
    risorse di quel tipo lavorano sul progetto e quante ore effettive al
    giorno ciascuna. Le ore disponibili (giorni lavorativi netti x risorse x
    ore/giorno) sono calcolate dalla UI, qui restano solo i dati inseriti."""

    __tablename__ = "increment_resource_types"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    increment_id: Mapped[int] = mapped_column(ForeignKey("increments.id", ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(String(128))
    # Float: una risorsa puo' essere assegnata al progetto solo in parte
    # (es. 0.5).
    resource_count: Mapped[float] = mapped_column(Float, default=1)
    hours_per_day: Mapped[float] = mapped_column(Float, default=8)
    # Reparto DEV del file di budget (es. DEV060 SW Design) e societa'
    # delle risorse stimate (senza persone); con le persone vale la loro.
    department: Mapped[str | None] = mapped_column(String(16), nullable=True)
    company: Mapped[str] = mapped_column(String(8), default="SpA")
    order: Mapped[int] = mapped_column(Integer, default=0)

    increment: Mapped["Increment"] = relationship(back_populates="resource_types")
    # Persone della tipologia (composizione del team di progetto). Se ce ne
    # sono, le ore della tipologia sono la somma delle loro (ognuna con le
    # proprie ore/giorno e ferie) e resource_count/hours_per_day non contano
    # piu' per il calcolo: hours_per_day resta il default delle persone nuove.
    members: Mapped[list["IncrementTeamMember"]] = relationship(
        back_populates="resource_type", cascade="all, delete-orphan", order_by="IncrementTeamMember.order"
    )


class IncrementTeamMember(Base):
    """Una persona del team di progetto, in una tipologia di risorsa del
    Capacity Planner: le ore disponibili al giorno e le ferie nel periodo."""

    __tablename__ = "increment_team_members"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    resource_type_id: Mapped[int] = mapped_column(ForeignKey("increment_resource_types.id", ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(String(128))
    hours_per_day: Mapped[float] = mapped_column(Float, default=8)
    # Societa' della persona (SpA/SA/TPM): le ore del file di budget sono
    # divise per societa'.
    company: Mapped[str] = mapped_column(String(8), default="SpA")
    # Quota del tempo della persona dedicata al progetto (100 = a tempo pieno):
    # le sue ore = giorni disponibili x ore/giorno x fte_percent/100, e la
    # tipologia riporta la somma degli FTE delle sue persone.
    fte_percent: Mapped[float] = mapped_column(Float, default=100)
    order: Mapped[int] = mapped_column(Integer, default=0)

    resource_type: Mapped["IncrementResourceType"] = relationship(back_populates="members")
    absences: Mapped[list["IncrementMemberAbsence"]] = relationship(
        back_populates="member", cascade="all, delete-orphan", order_by="IncrementMemberAbsence.start_date"
    )


ABSENCE_KINDS = ["Ferie", "Malattia", "Altro"]


class IncrementMemberAbsence(Base):
    """Assenza (ferie, malattia...) di una persona del team: dal primo
    all'ultimo giorno compresi, anche un giorno solo. Solo i lun-ven dentro il
    periodo del Capacity Planner tolgono ore."""

    __tablename__ = "increment_member_absences"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    member_id: Mapped[int] = mapped_column(ForeignKey("increment_team_members.id", ondelete="CASCADE"))
    start_date: Mapped[dt.date] = mapped_column(Date)
    end_date: Mapped[dt.date] = mapped_column(Date)
    # Uno di ABSENCE_KINDS: solo informativo, tutte tolgono ore allo stesso modo.
    kind: Mapped[str] = mapped_column(String(32), default="Ferie")
    note: Mapped[str | None] = mapped_column(String(128), nullable=True)

    member: Mapped["IncrementTeamMember"] = relationship(back_populates="absences")


# Colonne di revisione del Dettaglio budget ore di un progetto che non ne ha
# ancora: create la prima volta che il dettaglio viene letto.
DEFAULT_HOURS_REVIEWS = ["Review 1", "Review 2"]


class IncrementHoursDetailRow(Base):
    """Dettaglio budget ore progetto: le ore di una tipologia di risorsa,
    copiate dal Calcolatore ore progetto col pulsante "Aggiorna ore progetto"
    (non seguono le modifiche successive del calcolatore). Le ore rivedute
    nelle revisioni sono in IncrementHoursReviewValue."""

    __tablename__ = "increment_hours_detail_rows"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    increment_id: Mapped[int] = mapped_column(ForeignKey("increments.id", ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(String(128))
    # Reparto DEV e societa' (SpA/SA/TPM): una riga per tipologia e societa'.
    department: Mapped[str | None] = mapped_column(String(16), nullable=True)
    company: Mapped[str] = mapped_column(String(8), default="SpA")
    resource_count: Mapped[float] = mapped_column(Float, default=0)
    hours: Mapped[float] = mapped_column(Float, default=0)
    order: Mapped[int] = mapped_column(Integer, default=0)

    increment: Mapped["Increment"] = relationship(back_populates="hours_detail_rows")
    # cascade lato ORM: SQLite qui non applica i vincoli di FK.
    review_values: Mapped[list["IncrementHoursReviewValue"]] = relationship(
        back_populates="row", cascade="all, delete-orphan"
    )


class IncrementHoursCost(Base):
    """Budget ore del progetto, in lavorazione: un'attivita' di un reparto
    con le ore per societa', inserita a mano o copiata dal Capacity Planner
    (tool). Vale per il progetto solo dopo "Aggiorna ore progetto", che la
    copia nel Dettaglio budget ore (IncrementHoursDetailRow), come per i
    materiali."""

    __tablename__ = "increment_hours_costs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    increment_id: Mapped[int] = mapped_column(ForeignKey("increments.id", ondelete="CASCADE"))
    department: Mapped[str] = mapped_column(String(16))
    description: Mapped[str] = mapped_column(String(255))
    spa: Mapped[float] = mapped_column(Float, default=0)
    sa: Mapped[float] = mapped_column(Float, default=0)
    tpm: Mapped[float] = mapped_column(Float, default=0)
    order: Mapped[int] = mapped_column(Integer, default=0)

    increment: Mapped["Increment"] = relationship(back_populates="hours_costs")


class IncrementMaterialCost(Base):
    """Budget materiali del progetto, in lavorazione: una voce di costo
    (descrizione e importo in euro), inserita a mano accanto al Calcolatore
    ore. Vale per il progetto solo dopo "Aggiorna materiali progetto", che la
    copia in IncrementMaterialBudgetRow (come le ore del Calcolatore nel
    Dettaglio budget ore)."""

    __tablename__ = "increment_material_costs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    increment_id: Mapped[int] = mapped_column(ForeignKey("increments.id", ondelete="CASCADE"))
    # Categoria e sezione del foglio Materials and Expenses (vedi
    # services/budget.MATERIAL_CATEGORIES/MATERIAL_SECTIONS); la sezione e'
    # vuota per Consultancies e Travel Expenses.
    category: Mapped[str] = mapped_column(String(64))
    section: Mapped[str | None] = mapped_column(String(64), nullable=True)
    description: Mapped[str] = mapped_column(String(255))
    # Costo = costo unitario x unita' per modulo x numero di moduli.
    unit_cost: Mapped[float] = mapped_column(Float, default=0)
    units: Mapped[float] = mapped_column(Float, default=1)
    modules: Mapped[float] = mapped_column(Float, default=1)
    order: Mapped[int] = mapped_column(Integer, default=0)

    increment: Mapped["Increment"] = relationship(back_populates="material_costs")


class IncrementMaterialBudgetRow(Base):
    """Dettaglio materiali progetto (budget iniziale): le voci del Budget
    materiali copiate col pulsante "Aggiorna materiali progetto" (non
    seguono le modifiche successive), come le ore del Calcolatore nel
    Dettaglio budget ore. Vedi services/budget.py."""

    __tablename__ = "increment_material_budget_rows"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    increment_id: Mapped[int] = mapped_column(ForeignKey("increments.id", ondelete="CASCADE"))
    # Categoria e sezione del foglio Materials and Expenses (vedi
    # services/budget.MATERIAL_CATEGORIES/MATERIAL_SECTIONS); la sezione e'
    # vuota per Consultancies e Travel Expenses.
    category: Mapped[str] = mapped_column(String(64))
    section: Mapped[str | None] = mapped_column(String(64), nullable=True)
    description: Mapped[str] = mapped_column(String(255))
    # Costo = costo unitario x unita' per modulo x numero di moduli.
    unit_cost: Mapped[float] = mapped_column(Float, default=0)
    units: Mapped[float] = mapped_column(Float, default=1)
    modules: Mapped[float] = mapped_column(Float, default=1)
    order: Mapped[int] = mapped_column(Integer, default=0)
    published_at: Mapped[dt.datetime] = mapped_column(DateTime, default=_utcnow)

    increment: Mapped["Increment"] = relationship(back_populates="material_budget_rows")


class IncrementBudgetReview(Base):
    """Review di budget del progetto (foglio Budget Review del file): dopo
    il congelamento, aggiunge righe di extra (ore o costi, anche negativi)
    al budget iniziale. Il budget che vale e' cumulativo."""

    __tablename__ = "increment_budget_reviews"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    increment_id: Mapped[int] = mapped_column(ForeignKey("increments.id", ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(String(128))
    review_date: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    order: Mapped[int] = mapped_column(Integer, default=0)

    increment: Mapped["Increment"] = relationship(back_populates="budget_reviews")
    hours_items: Mapped[list["IncrementBudgetReviewHours"]] = relationship(
        back_populates="review", cascade="all, delete-orphan", order_by="IncrementBudgetReviewHours.order"
    )
    material_items: Mapped[list["IncrementBudgetReviewMaterial"]] = relationship(
        back_populates="review", cascade="all, delete-orphan", order_by="IncrementBudgetReviewMaterial.order"
    )


class IncrementBudgetReviewHours(Base):
    """Ore extra di una review: un'attivita' di un reparto DEV, divisa per
    societa' (SpA/SA/TPM), come nel foglio Budget Review."""

    __tablename__ = "increment_budget_review_hours"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    review_id: Mapped[int] = mapped_column(ForeignKey("increment_budget_reviews.id", ondelete="CASCADE"))
    department: Mapped[str] = mapped_column(String(16))
    description: Mapped[str] = mapped_column(String(255))
    spa: Mapped[float] = mapped_column(Float, default=0)
    sa: Mapped[float] = mapped_column(Float, default=0)
    tpm: Mapped[float] = mapped_column(Float, default=0)
    order: Mapped[int] = mapped_column(Integer, default=0)

    review: Mapped["IncrementBudgetReview"] = relationship(back_populates="hours_items")


class IncrementBudgetReviewMaterial(Base):
    """Costo extra di una review: una riga materiali come nel Dettaglio
    materiali (costo unitario x unita' x moduli, anche negativo)."""

    __tablename__ = "increment_budget_review_materials"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    review_id: Mapped[int] = mapped_column(ForeignKey("increment_budget_reviews.id", ondelete="CASCADE"))
    # Categoria e sezione del foglio Materials and Expenses (vedi
    # services/budget.MATERIAL_CATEGORIES/MATERIAL_SECTIONS); la sezione e'
    # vuota per Consultancies e Travel Expenses.
    category: Mapped[str] = mapped_column(String(64))
    section: Mapped[str | None] = mapped_column(String(64), nullable=True)
    description: Mapped[str] = mapped_column(String(255))
    # Costo = costo unitario x unita' per modulo x numero di moduli.
    unit_cost: Mapped[float] = mapped_column(Float, default=0)
    units: Mapped[float] = mapped_column(Float, default=1)
    modules: Mapped[float] = mapped_column(Float, default=1)
    order: Mapped[int] = mapped_column(Integer, default=0)

    review: Mapped["IncrementBudgetReview"] = relationship(back_populates="material_items")


class IncrementHoursReview(Base):
    """Una colonna di revisione ("Review 1") del Dettaglio budget ore
    progetto: per ogni riga le ore rivedute, inserite a mano."""

    __tablename__ = "increment_hours_reviews"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    increment_id: Mapped[int] = mapped_column(ForeignKey("increments.id", ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(String(128))
    order: Mapped[int] = mapped_column(Integer, default=0)

    increment: Mapped["Increment"] = relationship(back_populates="hours_reviews")
    values: Mapped[list["IncrementHoursReviewValue"]] = relationship(
        back_populates="review", cascade="all, delete-orphan"
    )


class IncrementHoursReviewValue(Base):
    """Ore di una riga del Dettaglio budget ore in una revisione: la riga
    esiste solo da quando il valore viene inserito."""

    __tablename__ = "increment_hours_review_values"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    review_id: Mapped[int] = mapped_column(ForeignKey("increment_hours_reviews.id", ondelete="CASCADE"))
    row_id: Mapped[int] = mapped_column(ForeignKey("increment_hours_detail_rows.id", ondelete="CASCADE"))
    hours: Mapped[float] = mapped_column(Float, default=0)

    review: Mapped["IncrementHoursReview"] = relationship(back_populates="values")
    row: Mapped["IncrementHoursDetailRow"] = relationship(back_populates="review_values")


class IncrementSnapshot(Base):
    """Storico progetto: una fotografia periodica di Budget e Actual
    (entrambi cumulativi ad oggi, non del solo periodo) per ogni voce -
    stesso concetto dello Snapshot dell'Increment, applicato alle voci di
    budget invece che a PBI/ore Jira."""

    __tablename__ = "increment_snapshots"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    increment_id: Mapped[int] = mapped_column(ForeignKey("increments.id", ondelete="CASCADE"))
    snapshot_date: Mapped[dt.date] = mapped_column(Date)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)

    increment: Mapped["Increment"] = relationship(back_populates="snapshots")
    values: Mapped[list["IncrementSnapshotValue"]] = relationship(
        back_populates="snapshot", cascade="all, delete-orphan"
    )
    sub_values: Mapped[list["IncrementSnapshotSubValue"]] = relationship(
        back_populates="snapshot", cascade="all, delete-orphan"
    )


class IncrementSnapshotSubValue(Base):
    """Actual ore di un sotto-progetto in uno snapshot dello Storico del suo
    progetto: cumulativo ad oggi come gli altri valori dello snapshot. Il
    budget invece sta sul sotto-progetto (SubProject.budget_hours). La riga
    esiste solo da quando il valore viene inserito (o ereditato dallo
    snapshot precedente): se manca vale 0."""

    __tablename__ = "increment_snapshot_sub_values"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    snapshot_id: Mapped[int] = mapped_column(ForeignKey("increment_snapshots.id", ondelete="CASCADE"))
    sub_project_id: Mapped[int] = mapped_column(ForeignKey("sub_projects.id", ondelete="CASCADE"))
    actual_hours: Mapped[float] = mapped_column(Float, default=0)

    snapshot: Mapped["IncrementSnapshot"] = relationship(back_populates="sub_values")
    sub_project: Mapped["SubProject"] = relationship(back_populates="snapshot_values")


class IncrementSnapshotValue(Base):
    __tablename__ = "increment_snapshot_values"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    snapshot_id: Mapped[int] = mapped_column(ForeignKey("increment_snapshots.id", ondelete="CASCADE"))
    budget_line_id: Mapped[int] = mapped_column(ForeignKey("increment_budget_lines.id", ondelete="CASCADE"))
    # Di solito costante da uno snapshot all'altro (un nuovo snapshot riparte
    # dal valore del precedente): editabile per le rare revisioni di budget.
    budget_value: Mapped[float] = mapped_column(Float, default=0)
    actual_value: Mapped[float] = mapped_column(Float, default=0)

    snapshot: Mapped["IncrementSnapshot"] = relationship(back_populates="values")
    budget_line: Mapped["IncrementBudgetLine"] = relationship(back_populates="snapshot_values")
    # Ripartizione dell'Actual (solo voci in ore: Project Management,
    # Develop, ...): se ci sono righe, actual_value e' la loro somma
    # (ricalcolata a ogni modifica).
    entries: Mapped[list["IncrementSnapshotValueEntry"]] = relationship(
        back_populates="value",
        cascade="all, delete-orphan",
        order_by="IncrementSnapshotValueEntry.id",
    )
    # Voci di spesa lette dalle RDA (services/requisition_actuals.py): le
    # RDA che compongono l'Actual, [{"number", "name", "status", "amount"}].
    requisitions_json: Mapped[str | None] = mapped_column(Text, nullable=True)

    @property
    def requisitions(self) -> list[dict]:
        return json.loads(self.requisitions_json) if self.requisitions_json else []


class IncrementSnapshotValueEntry(Base):
    """Ore di una voce di ripartizione (es. "Develop") nell'Actual di una
    voce in ore di uno snapshot: cumulative ad oggi come il valore che
    compongono."""

    __tablename__ = "increment_snapshot_value_entries"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    value_id: Mapped[int] = mapped_column(ForeignKey("increment_snapshot_values.id", ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(String(128), default="")
    hours: Mapped[float] = mapped_column(Float, default=0)
    # Ore per persona registrate su Wrike tra lo snapshot precedente e
    # questo ([{"name", "hours"}]): solo se lette da Wrike.
    people_json: Mapped[str | None] = mapped_column(Text, nullable=True)

    value: Mapped["IncrementSnapshotValue"] = relationship(back_populates="entries")

    @property
    def people(self) -> list[dict]:
        return json.loads(self.people_json) if self.people_json else []


# Bug di vulnerabilita' (es. "[CVE-2026-9256] The remote Red Hat host is
# missing..."): in scope, ma di norma senza impatto sul code freeze. Il sync
# li crea con included_in_codefreeze=False (vedi routers/backlog.py); il flag
# resta modificabile a mano. Stessa regola di isCveBug in
# frontend/src/pages/BacklogPage.tsx.
CVE_PATTERN = re.compile(r"\bCVE\b", re.IGNORECASE)


def is_cve_bug(issue_type: str | None, summary: str | None) -> bool:
    return (issue_type or "").lower() == "bug" and bool(CVE_PATTERN.search(summary or ""))


# Milestone: item Jira (di solito un'Activity) con la label "Milestone". Nel
# Gantt e' un rombo su un giorno solo, fuori dal code freeze; si puo'
# collegare a una fase dell'increment (milestone_phase_id) e ne prende la
# data. Stessa regola di isMilestone in frontend/src/lib/milestone.ts.
MILESTONE_LABEL = "milestone"


def is_milestone(labels: list[str] | str | None) -> bool:
    values = labels.split(";") if isinstance(labels, str) else (labels or [])
    return any(value.strip().lower() == MILESTONE_LABEL for value in values)


def align_milestone(item: "BacklogItem", phase: "Phase") -> None:
    """Data di una milestone collegata a una fase (Start = Fine pian.): la
    data aggiornata della fase finche' la milestone non e' chiusa, poi quella
    effettiva (della fase, se no la chiusura su Jira)."""
    if item.status == "Done":
        day = phase.actual_date or item.actual_finish or phase.planned_date
    else:
        day = phase.planned_date
    if day is not None:
        item.planned_start = day
        item.expected_finish = day


def milestone_baseline(item: "BacklogItem") -> dt.date | None:
    """Baseline di una milestone: la data originale della fase collegata
    (come nelle Fasi increment), se no la baseline della milestone."""
    if item.milestone_phase_id is not None:
        phase = next((p for p in item.project.phases if p.id == item.milestone_phase_id), None)
        if phase is not None and phase.original_date is not None:
            return phase.original_date
    return item.baseline_finish


class BacklogItem(Base):
    __tablename__ = "backlog_items"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"))

    jira_key: Mapped[str] = mapped_column(String(64), index=True)
    # Float (non int) per permettere di inserire una riga "a meta'" tra due
    # esistenti via drag&drop, senza dover rinumerare tutto il backlog.
    priority_order: Mapped[float] = mapped_column(Float, default=0)

    # Campi sincronizzati da Jira (sovrascritti a ogni /sync)
    summary: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Description completa (convertita da ADF a testo semplice), usata per
    # esempio nella colonna "Change Description" dei documenti generati.
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Campo custom Jira "Change Description": per i Bug sostituisce la
    # description standard nella colonna D dei documenti generati.
    change_description: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Campo custom Jira "Problem Cause": per i Bug in colonna D del Release
    # Report generato.
    problem_cause: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Campo standard Jira "Components" (nomi separati da virgola): colonna F
    # del Release Report generato.
    components: Mapped[str | None] = mapped_column(String(255), nullable=True)
    # Campo custom Jira "Developer Effort" (solo sulle Story): colonna "Ore
    # stimate" del Backlog.
    dev_effort_hours: Mapped[float | None] = mapped_column(Float, nullable=True)
    # Campo custom Jira "Impacts On" (valori separati da virgola): colonna
    # "Impacts on" del Backlog.
    impacts_on: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Campo custom Jira "Manual P/N": codice del manuale impattato (colonna
    # K della Regression Analysis).
    manual_pn: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Assegnatario Jira (nome visualizzato): colonna del Backlog e etichetta
    # a destra delle barre del Gantt.
    assignee: Mapped[str | None] = mapped_column(String(255), nullable=True)
    issue_type: Mapped[str | None] = mapped_column(String(64), nullable=True)
    jira_status: Mapped[str | None] = mapped_column(String(64), nullable=True)
    labels: Mapped[str | None] = mapped_column(String(255), nullable=True)
    # Epic/parent dell'issue (se presente): sincronizzato come gli altri
    # campi qui sopra.
    parent_key: Mapped[str | None] = mapped_column(String(64), nullable=True)
    parent_summary: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Task collegati via link Jira "is implemented by", come JSON:
    # [{"key","summary","fix_version"}, ...]. Usato dalla sezione Documents.
    implemented_by_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Ore da Time Tracking Jira (timeSpentSeconds): sincronizzato come gli
    # altri campi qui sopra, Jira e' sempre la fonte di verita' e sovrascrive
    # qualunque valore inserito a mano nell'app.
    logged_hours: Mapped[float | None] = mapped_column(Float, nullable=True)
    # Ricavate dal changelog Jira (prima transizione a In Progress/On-Going,
    # ultima a Done): sincronizzate come i campi sopra, sovrascritte ad ogni
    # sync anche se modificate a mano nell'app.
    actual_start: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    actual_finish: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    last_synced_at: Mapped[dt.datetime | None] = mapped_column(DateTime, nullable=True)

    # Campi di pianificazione, gestiti dall'utente (mai toccati dal sync)
    ready_for_refinement: Mapped[bool] = mapped_column(Boolean, default=False)
    in_scope: Mapped[bool] = mapped_column(Boolean, default=True)
    # Un item puo' essere in scope ma senza impatto diretto sul team di
    # sviluppo (es. attivita' amministrative): questo flag permette di
    # escluderlo dai totali PBI (Backlog, Snapshot, Forecasting) senza
    # doverlo anche togliere dallo scope del progetto.
    included_in_codefreeze: Mapped[bool] = mapped_column(Boolean, default=True)
    # Attivita' di servizio (es. validazione col cliente, preparazione
    # documenti): fuori dal code freeze come sopra, ma a differenza di una
    # story senza sviluppi va comunque mostrata in tabella e nel Gantt.
    # Resta fuori dalla pianificazione a cascata degli sviluppi.
    # Implica included_in_codefreeze=False (vedi routers/backlog.py).
    is_activity: Mapped[bool] = mapped_column(Boolean, default=False)
    # Fase a cui serve l'attivita' di servizio, e entro cui va fatta:
    # "execution", "deployment" o "release" (Release to Market); None per
    # un item normale. is_activity e' True se e solo se e' valorizzata
    # (allineati da routers/backlog.py::_apply_update).
    activity_phase: Mapped[str | None] = mapped_column(String(32), nullable=True)
    # PBI del code freeze sviluppato entro il code freeze ma chiuso dopo (es.
    # durante i system test, prima dell'Execution Review): code_complete_on
    # e' il giorno in cui lo sviluppo e' finito, closure_phase la fase entro
    # cui si chiude ("execution", "deployment" o "release"). Conta come
    # completato per il code freeze e resta aperto per la Release (vedi
    # is_developed). reopened_after_freeze_on: il segno di sviluppato e'
    # stato tolto dopo il code freeze (es. un bug dai system test), cioe'
    # una modifica al codice dopo il code freeze. Campi manuali: la sync
    # Jira non li tocca.
    code_complete_on: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    closure_phase: Mapped[str | None] = mapped_column(String(32), nullable=True)
    reopened_after_freeze_on: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    # Milestone (vedi is_milestone) collegata a una fase dell'increment:
    # Start e Fine pian. sono la data della fase (vedi align_milestone),
    # riallineate quando cambia la fase o lo stato su Jira. Una per fase.
    milestone_phase_id: Mapped[int | None] = mapped_column(
        ForeignKey("phases.id", ondelete="SET NULL"), nullable=True
    )
    # Baseline (date originali), come per le Fasi: fissata col pulsante
    # "Fissa baseline" del Backlog (routers/backlog.py::set_baseline) dalle
    # date pianificate di quel momento, poi ferma mentre Start/Fine pian.
    # cambiano. Un item arrivato dopo la prende la prima volta che viene
    # ripianificato (vedi _apply_update).
    baseline_start: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    baseline_finish: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    # Presentazione degli scenari collegata a mano (Story gia' fatte prima
    # della cartella Scenarios, o file altrove): percorso di un file o URL
    # (es. SharePoint). Se manca vale il pptx trovato nella cartella
    # Scenarios dell'increment (vedi services/scenarios.py).
    scenarios_link: Mapped[str | None] = mapped_column(Text, nullable=True)

    # Le due regole usate in tutta l'app (stesse di frontend/src/lib/
    # backlogStats.ts): i numeri (PBI, completamento, snapshot, Forecasting)
    # contano solo il lavoro del code freeze; le liste e il piano mostrano
    # anche le attivita' di servizio.
    @property
    def counts_for_codefreeze(self) -> bool:
        return self.in_scope and self.included_in_codefreeze

    @property
    def is_in_plan(self) -> bool:
        return self.in_scope and (self.included_in_codefreeze or self.is_activity)

    @property
    def is_developed(self) -> bool:
        """Sviluppato entro il code freeze, chiusura posticipata: non ancora
        Done ma con lo sviluppo finito."""
        return self.code_complete_on is not None and self.status != "Done"

    @property
    def is_code_complete(self) -> bool:
        """Completato per il code freeze: Done oppure sviluppato."""
        return self.status == "Done" or self.code_complete_on is not None

    @property
    def code_complete_date(self) -> dt.date | None:
        """Giorno in cui conta come completato: fine dello sviluppo se
        segnata, altrimenti la Fine effettiva."""
        return self.code_complete_on or self.actual_finish

    planned: Mapped[bool] = mapped_column(Boolean, default=False)
    planned_duration_days: Mapped[float | None] = mapped_column(Float, nullable=True)
    dev_estimate_hours: Mapped[float | None] = mapped_column(Float, nullable=True)
    test_estimate_hours: Mapped[float | None] = mapped_column(Float, nullable=True)
    planned_hours: Mapped[float | None] = mapped_column(Float, nullable=True)
    planned_start: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    expected_finish: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    # Testo libero (non Date) per poter scrivere anche "n.a." oltre a una data.
    refinement_date: Mapped[str | None] = mapped_column(String(32), nullable=True)
    ta_date: Mapped[str | None] = mapped_column(String(32), nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Gruppo (argomento) scelto a mano nel Backlog: nel Gantt diventa un task
    # di summary che contiene i PBI. Se vuoto vale il gruppo dello Scope
    # schematico (la voce padre che cita il PBI), calcolato dal frontend.
    summary_group: Mapped[str | None] = mapped_column(String(200), nullable=True)
    # Progetto su cui rendicontare le ore di questo item, scelto a mano tra
    # quelli collegati al Project (Increment) di questo item: serve quando un
    # Increment ha piu' progetti collegati e le ore vanno divise tra loro.
    progetto_id: Mapped[int | None] = mapped_column(ForeignKey("increments.id", ondelete="SET NULL"), nullable=True)
    # Predecessori: chiavi Jira (separate da virgola) degli item dello stesso
    # backlog che devono finire prima che questo possa iniziare. Chiavi e non
    # id perche' restano valide se la sync ricrea l'item; una chiave che non
    # e' piu' nel backlog viene semplicemente ignorata dalla UI.
    predecessors: Mapped[str | None] = mapped_column(String(512), nullable=True)
    # Quando la sync non ha piu' trovato l'item nella JQL. Non si cancella: le
    # date e gli altri dati inseriti qui esistono solo in questo database, e
    # Jira puo' restituire una lista incompleta. Un item archiviato sparisce
    # dal backlog e torna com'era se rientra nella JQL.
    archived_at: Mapped[dt.datetime | None] = mapped_column(DateTime, nullable=True)

    project: Mapped["Project"] = relationship(back_populates="all_backlog_items")
    progetto: Mapped["Increment | None"] = relationship()

    @property
    def status(self) -> str:
        # Se sincronizzato da Jira, jira_status e' la fonte di verita' (mappato
        # sui 3 stati locali). Solo per item creati a mano senza jira_status
        # si usa il fallback storico basato sulle date effettive.
        if self.jira_status:
            if self.jira_status == "Done":
                return "Done"
            if self.jira_status in ("In Progress", "In Review", "On-Going"):
                return "In Progress"
            return "To Do"
        if self.actual_finish is not None:
            return "Done"
        if self.actual_start is not None:
            return "In Progress"
        return "To Do"


class ForecastSimulation(Base):
    """Una riga della tabella Forecasting: una simulazione/snapshot manuale
    usata per proiettare la data di completamento del progetto (equivalente
    alla tabella "Throughput" del foglio Excel originale). Tutti i campi
    numerici/data sono per ora inseriti a mano; la logica di calcolo verra'
    aggiunta in seguito."""

    __tablename__ = "forecast_simulations"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"))

    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    simulation_date: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    pbi_remaining: Mapped[int | None] = mapped_column(Integer, nullable=True)
    pbi_done: Mapped[int | None] = mapped_column(Integer, nullable=True)
    planned_pbi_done: Mapped[int | None] = mapped_column(Integer, nullable=True)
    unplanned_pbi_done: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # Jira key dei PBI contati in planned_pbi_done/unplanned_pbi_done al
    # momento della creazione (", " come separatore), per il tooltip "i" in
    # UI. Congelate come i conteggi: non si aggiornano da sole in seguito.
    planned_pbi_keys: Mapped[str | None] = mapped_column(Text, nullable=True)
    unplanned_pbi_keys: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Testo libero (non Date) perche' nel foglio originale può restare vuoto
    # o contenere una nota invece di una data vera e propria.
    traditional_forecasting: Mapped[str | None] = mapped_column(String(32), nullable=True)
    code_freeze_deadline: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    completion_likelihood: Mapped[float | None] = mapped_column(Float, nullable=True)
    completion_date_85pct: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    pbi_completed_by_deadline_85pct: Mapped[int | None] = mapped_column(Integer, nullable=True)
    completion_date_85pct_with_holidays: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    # Parametri Monte Carlo con cui le previsioni sono state calcolate
    # ("+ Aggiungi simulazione"), come JSON gestito dal frontend: servono a
    # ricalcolarle se si cambia la deadline della riga. Null per le righe
    # inserite a mano.
    mc_params: Mapped[str | None] = mapped_column(Text, nullable=True)

    project: Mapped["Project"] = relationship(back_populates="forecast_simulations")


class CachedExtraction(Base):
    """Ultima estrazione Jira lenta andata a buon fine (es. "cycle-time:sw",
    i PBI Done dei 12 mesi usati da Cycle Time e Monte Carlo), come JSON
    della risposta: resta disponibile anche dopo un riavvio o ricaricando la
    pagina, finche' non la si aggiorna di nuovo."""

    __tablename__ = "cached_extractions"

    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    payload: Mapped[str] = mapped_column(Text)
    fetched_at: Mapped[dt.datetime] = mapped_column(DateTime, default=_utcnow)


class Snapshot(Base):
    __tablename__ = "snapshots"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"))
    snapshot_date: Mapped[dt.date] = mapped_column(Date)
    actual_hours: Mapped[float | None] = mapped_column(Float, nullable=True)
    logged_hours: Mapped[float | None] = mapped_column(Float, nullable=True)
    pbi_total: Mapped[int | None] = mapped_column(Integer, nullable=True)
    pbi_done: Mapped[int | None] = mapped_column(Integer, nullable=True)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)

    project: Mapped["Project"] = relationship(back_populates="snapshots")


class AppSettings(Base):
    """Riga singola (id=1) con le credenziali Jira, modificabili dalla
    sezione Configurazione senza toccare backend/.env ne' riavviare il
    server - a differenza di app.config.Settings (env-only), qui il valore
    e' letto ad ogni richiesta. Seminata al primo avvio con gli eventuali
    valori gia' in .env (vedi run_lightweight_migrations)."""

    __tablename__ = "app_settings"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    jira_base_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    jira_email: Mapped[str | None] = mapped_column(Text, nullable=True)
    jira_api_token: Mapped[str | None] = mapped_column(Text, nullable=True)
    # JQL "base" (project/issuetype/label, senza filtro di status/finestra
    # temporale ne' AND finale, aggiunti dal backend) che seleziona i PBI dei
    # due team per i grafici della Dashboard generale (Metriche, Cycle Time,
    # Throughput) - stesso progetto Jira, issuetype e label diversi.
    team_sw_base_jql: Mapped[str | None] = mapped_column(Text, nullable=True)
    team_embedded_base_jql: Mapped[str | None] = mapped_column(Text, nullable=True)
    # JQL base dell'area Complaints (completa, usata cosi' com'e' dalla
    # sync); null = DEFAULT_COMPLAINTS_JQL.
    complaints_base_jql: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Jira Cloud non espone la scadenza di un token esistente via API: va
    # inserita a mano (e' visibile solo su id.atlassian.com alla creazione),
    # solo per mostrare un avviso in Configurazione - non blocca nulla da
    # sola quando passa, lo stato vero lo dice test_connection.
    jira_api_token_expires_at: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    updated_at: Mapped[dt.datetime] = mapped_column(DateTime, default=_utcnow, onupdate=_utcnow)


class DashboardSnapshot(Base):
    """Fotografia dei grafici Jira della Dashboard generale (Metriche anno
    corrente/precedente, Cycle Time/Throughput, Bug aperti) per entrambi i
    team, presa in un giorno preciso: i grafici live cambiano ogni giorno
    (finestre relative a oggi, issue che cambiano stato), mentre per la
    presentazione mensile servono numeri congelati e rivedibili in seguito.
    I dati sono le stesse risposte degli endpoint live, serializzate in JSON
    (vedi schemas.DashboardSnapshotTeamData), cosi' il frontend li mostra
    con gli stessi componenti senza una tabella per grafico."""

    __tablename__ = "dashboard_snapshots"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    # Utente proprietario (vedi app/ownership.py): ogni PJM vede solo i suoi.
    owner_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True, index=True)
    snapshot_date: Mapped[dt.date] = mapped_column(Date)
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, default=_utcnow)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    data_json: Mapped[str] = mapped_column(Text)


# JQL base di default dell'area Complaints (modificabile dalla pagina, vedi
# AppSettings.complaints_base_jql): i Bug aperti in Jira dall'integrazione
# Salesforce a fronte di un reclamo.
DEFAULT_COMPLAINTS_JQL = 'project = PTBSYS AND type = Bug AND "source type[dropdown]" = Complaint'


class Complaint(Base):
    """Un complaint: un Bug Jira nato da un case Salesforce, sincronizzato
    dalla JQL base dell'area Complaints (non appartiene a un Project).

    Da Jira (sovrascritti a ogni sync): summary, stato, fix version, severity,
    label, numero e id del case Salesforce. Architettura e Sito Cliente non hanno un campo Jira
    dedicato: sono ricavati dalle label (vedi routers/complaints.py).

    Da Salesforce (letti dopo la sync Jira, vedi services/tools/
    salesforce_cases.py): Status, cliente (Account), priorita' e impatto del
    Case. Per i complaint il cui Case non si trova, lo stato Salesforce resta
    gestito a mano."""

    __tablename__ = "complaints"
    # Lo stesso complaint Jira puo' essere sincronizzato da piu' utenti.
    __table_args__ = (UniqueConstraint("owner_id", "jira_key", name="uq_complaints_owner_key"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    # Utente proprietario (vedi app/ownership.py): ogni PJM vede solo i suoi.
    owner_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True, index=True)
    jira_key: Mapped[str] = mapped_column(String(64), index=True)
    summary: Mapped[str | None] = mapped_column(Text, nullable=True)
    jira_status: Mapped[str | None] = mapped_column(String(64), nullable=True)
    # Campo Jira "Fix versions": nomi delle versioni, piu' d'una separate da
    # ", "; None se non valorizzato.
    fix_versions: Mapped[str | None] = mapped_column(String(255), nullable=True)
    # Campo Jira "Severity" (High/Medium/Low); None se non valorizzato.
    severity: Mapped[str | None] = mapped_column(String(64), nullable=True)
    jira_created: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    # Data di chiusura su Jira (vedi jira_client.fetch_complaints): None
    # finche' il complaint e' aperto, o se viene riaperto. Usata dai KPI.
    jira_resolved: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    # Label Jira separate da ";" (come BacklogItem.labels).
    labels: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Label di architettura (Legacy/NA5/NA6/NA7); piu' d'una separate da ", ".
    architecture: Mapped[str | None] = mapped_column(String(64), nullable=True)
    # True se l'architettura e' stata impostata a mano (label mancante o
    # sbagliata su Jira): la sync non la ricalcola piu' dalle label.
    architecture_manual: Mapped[bool] = mapped_column(Boolean, default=False)
    # Numero del case Salesforce come lo vede l'utente (campo Jira "Source
    # Note", es. "00076665") e id tecnico del record ("Salesforce Case ID",
    # es. "500Vj00000atnMqIAI"), valorizzato solo sui case piu' recenti.
    salesforce_case_number: Mapped[str | None] = mapped_column(String(128), nullable=True)
    salesforce_case_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    salesforce_status: Mapped[str] = mapped_column(String(16), default="Aperto")
    customer_site: Mapped[str | None] = mapped_column(String(255), nullable=True)
    # True se il Sito Cliente e' stato corretto a mano: la sync non lo
    # ricalcola piu' dalle label.
    customer_site_manual: Mapped[bool] = mapped_column(Boolean, default=False)
    # Activity Jira con i dettagli del TSB che risolve il bug (link "relates
    # to" con TSB nel summary), come JSON [{"key", "summary", "status"}];
    # None se non ce ne sono.
    tsb_activities: Mapped[str | None] = mapped_column(Text, nullable=True)
    last_synced_at: Mapped[dt.datetime | None] = mapped_column(DateTime, nullable=True)
    # Case Salesforce trovato (per id, chiave Jira o numero del case): id del
    # record e campi letti; None se non trovato. sf_synced_at = ultima lettura
    # riuscita.
    sf_record_id: Mapped[str | None] = mapped_column(String(32), nullable=True)
    sf_status: Mapped[str | None] = mapped_column(String(64), nullable=True)
    sf_account: Mapped[str | None] = mapped_column(String(255), nullable=True)
    sf_inpeco_priority: Mapped[str | None] = mapped_column(String(32), nullable=True)
    sf_customer_impact: Mapped[str | None] = mapped_column(String(16), nullable=True)
    sf_safety: Mapped[str | None] = mapped_column(String(32), nullable=True)
    sf_severity: Mapped[str | None] = mapped_column(String(64), nullable=True)
    sf_synced_at: Mapped[dt.datetime | None] = mapped_column(DateTime, nullable=True)
    # Campo Jira "Rejection Reason": perche' il bug e' stato rifiutato.
    rejection_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Campo "JiraID" del Case trovato: se diverso da jira_key il collegamento
    # in Salesforce e' sbagliato (vedi la sezione Disallineamenti). "" =
    # letto e vuoto; None = non ancora letto.
    sf_jira_key: Mapped[str | None] = mapped_column(String(64), nullable=True)


class SalesforceScopeCase(Base):
    """Un Case Salesforce del perimetro dei complaint (linea di prodotto e
    livello in routers/complaints.py, creato dal primo complaint in poi),
    letto a ogni sync: serve alla sezione Disallineamenti per trovare i Case
    senza un complaint su Jira. Sostituiti per intero a ogni lettura."""

    __tablename__ = "complaint_sf_scope_cases"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    owner_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True, index=True)
    record_id: Mapped[str] = mapped_column(String(32))
    case_number: Mapped[str | None] = mapped_column(String(32), nullable=True)
    jira_key: Mapped[str | None] = mapped_column(String(64), nullable=True)
    status: Mapped[str | None] = mapped_column(String(64), nullable=True)
    is_closed: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    account: Mapped[str | None] = mapped_column(String(255), nullable=True)
    created: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    synced_at: Mapped[dt.datetime | None] = mapped_column(DateTime, nullable=True)


class Release(Base):
    """Una release del sistema: dati dell'increment e, sotto, i componenti
    rilasciati. Non e' collegata ai Project: nasce dal foglio PTBSYS-03 del
    file dei componenti, importato una volta sola."""

    __tablename__ = "releases"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    # Utente proprietario (vedi app/ownership.py): ogni PJM vede solo i suoi.
    owner_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True, index=True)
    ptih_code: Mapped[str | None] = mapped_column(String(64), nullable=True)
    increment_code: Mapped[str | None] = mapped_column(String(64), nullable=True)
    objective: Mapped[str | None] = mapped_column(Text, nullable=True)
    start_date: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    expected_release_date: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    actual_release_date: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    change_order: Mapped[str | None] = mapped_column(String(64), nullable=True)
    process: Mapped[str | None] = mapped_column(Text, nullable=True)
    sort_order: Mapped[int] = mapped_column(Integer, default=0)

    components: Mapped[list["ReleaseComponent"]] = relationship(
        back_populates="release",
        cascade="all, delete-orphan",
        order_by="ReleaseComponent.sort_order, ReleaseComponent.id",
    )


class ReleaseComponent(Base):
    __tablename__ = "release_components"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    release_id: Mapped[int] = mapped_column(ForeignKey("releases.id", ondelete="CASCADE"))
    pn: Mapped[str | None] = mapped_column(String(64), nullable=True)
    component: Mapped[str | None] = mapped_column(String(255), nullable=True)
    fix_version: Mapped[str | None] = mapped_column(String(64), nullable=True)
    # Sigla del componente (es. PSDA, PTBS): nella Release Notice il
    # componente diventa "<nome> <SIGLA>_<fix version>".
    abbreviation: Mapped[str | None] = mapped_column(String(32), nullable=True)
    # Link all'artefatto del componente su Artifactory (servira' anche per il
    # rilascio).
    artifactory_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    detail: Mapped[str | None] = mapped_column(Text, nullable=True)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    sort_order: Mapped[int] = mapped_column(Integer, default=0)

    release: Mapped[Release] = relationship(back_populates="components")


class ComponentCatalogEntry(Base):
    """Componente creato a mano dalla tab "Components & PN" perche' assente
    dalla sezione Releases. pn_family: la parte del PN prima del punto (es.
    PTB-SRV), da cui si calcola il PN proposto."""

    __tablename__ = "component_catalog"
    __table_args__ = (UniqueConstraint("owner_id", "name", name="uq_component_catalog_owner_name"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    # Utente proprietario (vedi app/ownership.py): ogni PJM vede solo i suoi.
    owner_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True, index=True)
    name: Mapped[str] = mapped_column(String(255))
    pn_family: Mapped[str | None] = mapped_column(String(64), nullable=True)


# ---------- Tools ----------


class CertificationTicket(Base):
    """Tool Ticket certificazioni: un ticket del portale Product
    Certification (Freshservice), letto dal portale (vedi
    services/tools/certification_tickets.py). Campi della richiesta e del
    ticket come JSON {etichetta: valore}: restano validi anche se il portale
    aggiunge o rinomina campi."""

    __tablename__ = "tool_certification_tickets"
    __table_args__ = (UniqueConstraint("owner_id", "ticket_id", name="uq_cert_tickets_owner_ticket"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    owner_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True, index=True)
    # Numero del ticket nel portale (URL /support/tickets/<ticket_id>).
    ticket_id: Mapped[int] = mapped_column(Integer)
    display_id: Mapped[str | None] = mapped_column(String(32), nullable=True)
    subject: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[dt.datetime | None] = mapped_column(DateTime, nullable=True)
    assigned_to: Mapped[str | None] = mapped_column(String(255), nullable=True)
    stage: Mapped[str | None] = mapped_column(String(64), nullable=True)
    item_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    ticket_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    replies: Mapped[int] = mapped_column(Integer, default=0)
    synced_at: Mapped[dt.datetime | None] = mapped_column(DateTime, nullable=True)


# Tool CVE: JQL predefinita dei bug di sicurezza aperti in Jira dalla
# pipeline delle vulnerabilita' (reporter jira.security-pipeline).
DEFAULT_CVE_JQL = "project = PTBSYS AND type = Bug AND reporter = 712020:e92dd447-7eab-4206-991a-87c85572c2ef"


class CveIssue(Base):
    """Tool CVE: un bug Jira di sicurezza (una o piu' CVE nel summary),
    letto dalla JQL dell'utente (UserSettings.cve_jql). Copia di sola
    lettura: la sync la riallinea a Jira e toglie quelli non piu' nella JQL."""

    __tablename__ = "tool_cve_issues"
    __table_args__ = (UniqueConstraint("owner_id", "jira_key", name="uq_cve_issues_owner_key"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    owner_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True, index=True)
    jira_key: Mapped[str] = mapped_column(String(32))
    summary: Mapped[str | None] = mapped_column(Text, nullable=True)
    # CVE citate nel summary, separate da virgola (es. "CVE-2026-97024").
    cve_ids: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Pacchetto dal summary ("... security updates for flatpak.").
    package: Mapped[str | None] = mapped_column(String(255), nullable=True)
    status: Mapped[str | None] = mapped_column(String(64), nullable=True)
    status_category: Mapped[str | None] = mapped_column(String(16), nullable=True)
    priority: Mapped[str | None] = mapped_column(String(32), nullable=True)
    severity: Mapped[str | None] = mapped_column(String(32), nullable=True)
    cvss_base: Mapped[float | None] = mapped_column(Float, nullable=True)
    cvss_inpeco: Mapped[float | None] = mapped_column(Float, nullable=True)
    discovered_in: Mapped[str | None] = mapped_column(String(255), nullable=True)
    fix_versions_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    labels_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Component Jira (di norma uno: Core, INTS, PAS...), JSON lista di nomi.
    components_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    assignee: Mapped[str | None] = mapped_column(String(255), nullable=True)
    rejection_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    created: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    updated: Mapped[dt.datetime | None] = mapped_column(DateTime, nullable=True)
    resolved: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    # Ultimo passaggio allo stato "Confirmed" (UTC, dal changelog Jira): da
    # qui partono le scadenze di risoluzione in base al CVSS Inpeco.
    confirmed_at: Mapped[dt.datetime | None] = mapped_column(DateTime, nullable=True)
    synced_at: Mapped[dt.datetime | None] = mapped_column(DateTime, nullable=True)


# Tool Bug: JQL predefinita di tutti i bug del progetto (CVE comprese; il
# frontend le nasconde di default).
DEFAULT_BUG_JQL = "project = PTBSYS AND type = Bug"


class BugIssue(Base):
    """Tool Bug: un bug Jira letto dalla JQL dell'utente
    (UserSettings.bug_jql). Copia di sola lettura: la sync la riallinea a
    Jira e toglie quelli non piu' nella JQL."""

    __tablename__ = "tool_bug_issues"
    __table_args__ = (UniqueConstraint("owner_id", "jira_key", name="uq_bug_issues_owner_key"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    owner_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True, index=True)
    jira_key: Mapped[str] = mapped_column(String(32))
    summary: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[str | None] = mapped_column(String(64), nullable=True)
    status_category: Mapped[str | None] = mapped_column(String(16), nullable=True)
    # Severity del bug (campo custom, lo stesso del tool CVE).
    severity: Mapped[str | None] = mapped_column(String(32), nullable=True)
    discovered_in: Mapped[str | None] = mapped_column(String(255), nullable=True)
    fix_versions_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    labels_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    components_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    assignee: Mapped[str | None] = mapped_column(String(255), nullable=True)
    reporter: Mapped[str | None] = mapped_column(String(255), nullable=True)
    # Bug della pipeline delle vulnerabilita' (reporter bot o "CVE" nel summary).
    is_cve: Mapped[bool] = mapped_column(Boolean, default=False)
    created: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    updated: Mapped[dt.datetime | None] = mapped_column(DateTime, nullable=True)
    resolved: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    synced_at: Mapped[dt.datetime | None] = mapped_column(DateTime, nullable=True)


class CommercialCodingTicket(Base):
    """Tool Commercial Coding: un ticket della lista SharePoint "Tickets" del
    sito Development creato dall'utente, letto con le API REST di SharePoint
    (vedi services/tools/commercial_coding.py). I dati tecnici
    dell'articolo (temperature, umidita'...) come JSON {etichetta: valore}."""

    __tablename__ = "tool_commercial_coding_tickets"
    __table_args__ = (UniqueConstraint("owner_id", "item_id", name="uq_cc_tickets_owner_item"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    owner_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True, index=True)
    # ID dell'elemento nella lista SharePoint.
    item_id: Mapped[int] = mapped_column(Integer)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    vendor: Mapped[str | None] = mapped_column(String(255), nullable=True)
    vendor_code: Mapped[str | None] = mapped_column(String(255), nullable=True)
    family: Mapped[str | None] = mapped_column(String(255), nullable=True)
    status: Mapped[str | None] = mapped_column(String(64), nullable=True)
    final_coding: Mapped[str | None] = mapped_column(String(255), nullable=True)
    change_reason: Mapped[str | None] = mapped_column(String(64), nullable=True)
    # Numero del ticket del portale Product Certification (Freshservice).
    certification_ticket: Mapped[str | None] = mapped_column(String(64), nullable=True)
    department: Mapped[str | None] = mapped_column(String(64), nullable=True)
    agent: Mapped[str | None] = mapped_column(String(255), nullable=True)
    author: Mapped[str | None] = mapped_column(String(255), nullable=True)
    has_attachments: Mapped[bool] = mapped_column(Boolean, default=False)
    details_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[dt.datetime | None] = mapped_column(DateTime, nullable=True)
    modified_at: Mapped[dt.datetime | None] = mapped_column(DateTime, nullable=True)
    synced_at: Mapped[dt.datetime | None] = mapped_column(DateTime, nullable=True)


class SalesforceEnhancement(Base):
    """Tool Enhancements: un Enhancement (Opportunity) di una list view di
    Salesforce, letto con l'API REST (vedi services/tools/enhancements.py).
    jira_key: dal campo Salesforce con l'ID Jira, quando esistera'."""

    __tablename__ = "tool_enhancements"
    __table_args__ = (UniqueConstraint("owner_id", "sf_id", name="uq_enhancements_owner_sf"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    owner_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True, index=True)
    # Id del record Opportunity in Salesforce.
    sf_id: Mapped[str] = mapped_column(String(32))
    request_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    name: Mapped[str | None] = mapped_column(Text, nullable=True)
    stage: Mapped[str | None] = mapped_column(String(128), nullable=True)
    priority: Mapped[str | None] = mapped_column(String(64), nullable=True)
    enhancement_type: Mapped[str | None] = mapped_column(String(128), nullable=True)
    source: Mapped[str | None] = mapped_column(String(128), nullable=True)
    product_line: Mapped[str | None] = mapped_column(String(255), nullable=True)
    target_release: Mapped[str | None] = mapped_column(String(255), nullable=True)
    expected_due_date: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    release_date: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    short_description: Mapped[str | None] = mapped_column(Text, nullable=True)
    accounts: Mapped[str | None] = mapped_column(Text, nullable=True)
    cases: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_closed: Mapped[bool] = mapped_column(Boolean, default=False)
    sf_owner: Mapped[str | None] = mapped_column(String(255), nullable=True)
    created_by: Mapped[str | None] = mapped_column(String(255), nullable=True)
    jira_key: Mapped[str | None] = mapped_column(String(255), nullable=True)
    # Dati Jira delle issue collegate, letti alla sync: JSON {chiave:
    # {"status", "fix_versions", "summary"}} (chiavi inesistenti assenti).
    jira_info_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    # ID Jira inserito a mano dall'utente (es. "PTBSYS-4059"), finche'
    # Salesforce non ha il campo: vince sulla chiave letta dal nome, perde
    # su quella del campo Salesforce. La sync non lo tocca.
    manual_jira_key: Mapped[str | None] = mapped_column(String(255), nullable=True)
    # Increment (UI; models.Project) associato a mano dall'utente: non viene
    # da Salesforce, la sync non lo tocca. Vale solo se la fix version Jira
    # non indica un increment (quella vince).
    increment_id: Mapped[int | None] = mapped_column(
        ForeignKey("projects.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[dt.datetime | None] = mapped_column(DateTime, nullable=True)
    modified_at: Mapped[dt.datetime | None] = mapped_column(DateTime, nullable=True)
    synced_at: Mapped[dt.datetime | None] = mapped_column(DateTime, nullable=True)


class ShippingAddress(Base):
    """Tool Modulo Spedizioni: rubrica indirizzi (mittenti e destinatari)."""

    __tablename__ = "tool_shipping_addresses"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    label: Mapped[str] = mapped_column(String(255))
    company: Mapped[str] = mapped_column(String(255), default="")
    address: Mapped[str] = mapped_column(Text, default="")
    contact: Mapped[str] = mapped_column(String(255), default="")
    email: Mapped[str] = mapped_column(String(255), default="")
    phone: Mapped[str] = mapped_column(String(64), default="")


class ShippingContact(Base):
    """Tool Modulo Spedizioni: rubrica persone di riferimento."""

    __tablename__ = "tool_shipping_contacts"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(String(255))
    company: Mapped[str] = mapped_column(String(255), default="")
    email: Mapped[str] = mapped_column(String(255), default="")
    phone: Mapped[str] = mapped_column(String(64), default="")


# ---------- Utenti ----------


class User(Base):
    """Utente dell'app. Ruoli: "admin" (utenti, configurazione, template),
    "editor" (modifica tutto il resto), "viewer" (sola lettura, puo' generare
    documenti). auth_provider "local" = password nell'app; in futuro
    "microsoft" per l'accesso con l'account aziendale (password_hash vuota)."""

    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    username: Mapped[str] = mapped_column(String(128), unique=True, index=True)
    display_name: Mapped[str] = mapped_column(String(255))
    email: Mapped[str | None] = mapped_column(String(255), nullable=True)
    password_hash: Mapped[str | None] = mapped_column(String(255), nullable=True)
    auth_provider: Mapped[str] = mapped_column(String(32), default="local")
    role: Mapped[str] = mapped_column(String(16), default="viewer")
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, default=_utcnow)
    last_login_at: Mapped[dt.datetime | None] = mapped_column(DateTime, nullable=True)


class UserSession(Base):
    """Sessione di login: nel cookie c'e' il token, qui solo il suo hash."""

    __tablename__ = "user_sessions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, default=_utcnow)
    expires_at: Mapped[dt.datetime] = mapped_column(DateTime)
    last_seen_at: Mapped[dt.datetime] = mapped_column(DateTime, default=_utcnow)


class UserSettings(Base):
    """Impostazioni personali di un utente (le JQL dei suoi dati): vuote per
    un utente nuovo, da compilare in Configurazione / Complaints."""

    __tablename__ = "user_settings"

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    team_sw_base_jql: Mapped[str | None] = mapped_column(Text, nullable=True)
    team_embedded_base_jql: Mapped[str | None] = mapped_column(Text, nullable=True)
    complaints_base_jql: Mapped[str | None] = mapped_column(Text, nullable=True)
    # JQL predefinite dei Planned/Unplanned PBI Done del Forecasting, per
    # tutti gli increment dell'utente (un increment le puo' sostituire con
    # le sue, vedi Project.planned_done_jql).
    planned_done_jql: Mapped[str | None] = mapped_column(Text, nullable=True)
    unplanned_done_jql: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Tool RDA: link all'elenco "Richieste di acquisto preparate dall'utente"
    # in Dynamics 365 (ambiente e societa'); None = quello predefinito.
    d365_requisitions_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Tool Commercial Coding: link alla lista SharePoint dei ticket (vuoto =
    # quella predefinita, vedi services/tools/commercial_coding.py).
    cc_tickets_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Tool Enhancements: link alla list view Salesforce (vuoto = quella
    # predefinita) e nome del campo con l'ID Jira trovato all'ultima lettura
    # (vuoto = Salesforce non ha ancora il campo).
    enh_list_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    enh_jira_field: Mapped[str | None] = mapped_column(String(128), nullable=True)
    # Tool CVE: JQL dei bug di sicurezza (vuota = DEFAULT_CVE_JQL).
    cve_jql: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Tool Bug: JQL dei bug (vuota = DEFAULT_BUG_JQL).
    bug_jql: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Dashboard: presentazione mensile "Project Review TTP" da aggiornare
    # (percorso del file; si parte dalla versione piu' recente nella cartella).
    ttp_review_path: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Tool Timesheet: modalita' test (None = attiva) in cui si possono
    # approvare/respingere solo i timesheet delle persone elencate (JSON
    # [id utente Wrike]).
    timesheet_test_mode: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    timesheet_test_users: Mapped[str | None] = mapped_column(Text, nullable=True)


class PurchaseRequisition(Base):
    """Tool RDA: una richiesta di acquisto preparata dall'utente in Dynamics
    365 (vedi services/tools/purchase_requisitions.py). Le righe come JSON
    [{line, status, product, quantity, price, amount, vendor_name...}]:
    restano valide anche se si aggiungono campi."""

    __tablename__ = "tool_purchase_requisitions"
    __table_args__ = (UniqueConstraint("owner_id", "number", name="uq_purch_req_owner_number"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    owner_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True, index=True)
    # Numero della RDA in Dynamics (es. "RDA123456").
    number: Mapped[str] = mapped_column(String(32))
    name: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Stato Dynamics: Draft, InReview, Approved, Rejected, Cancelled, Closed.
    status: Mapped[str | None] = mapped_column(String(32), nullable=True)
    project_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    legal_entity: Mapped[str | None] = mapped_column(String(16), nullable=True)
    purpose: Mapped[str | None] = mapped_column(String(32), nullable=True)
    justification_code: Mapped[str | None] = mapped_column(String(64), nullable=True)
    justification: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Data contabile predefinita della RDA (= data di creazione/invio).
    date: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    requested_date: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    on_hold: Mapped[bool] = mapped_column(Boolean, default=False)
    on_hold_explanation: Mapped[str | None] = mapped_column(Text, nullable=True)
    lines_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Flusso di approvazione: approvatori [{name, status}] (Pending = in
    # carico, Completed = approvato), chi ha in carico la RDA ("; ") e
    # l'ultima azione (data/ora locale e utente, solo per le RDA aperte).
    approvers_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    in_charge: Mapped[str | None] = mapped_column(Text, nullable=True)
    last_action_at: Mapped[dt.datetime | None] = mapped_column(DateTime, nullable=True)
    last_action_by: Mapped[str | None] = mapped_column(String(255), nullable=True)
    synced_at: Mapped[dt.datetime | None] = mapped_column(DateTime, nullable=True)
    # Link alla RDA in Dynamics, chiesto a Dynamics la prima volta che la si
    # apre dall'app (e' cifrato: non si costruisce dal numero).
    dynamics_url: Mapped[str | None] = mapped_column(Text, nullable=True)


class TeamRole(Base):
    """Carico team: un ruolo del team dell'utente (Project Manager,
    Developer...), con le sue persone. Il team vale per tutti gli increment:
    serve a calcolare le ore davvero disponibili di ogni assegnatario."""

    __tablename__ = "workload_team_roles"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    owner_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True, index=True)
    name: Mapped[str] = mapped_column(String(128))
    order: Mapped[int] = mapped_column(Integer, default=0)

    resources: Mapped[list["TeamResource"]] = relationship(
        back_populates="role", cascade="all, delete-orphan", order_by="TeamResource.order"
    )


class TeamResource(Base):
    """Una persona del team: il nome e' quello dell'assegnatario in Jira (cosi'
    si collega ai suoi item), con le ore lavorative al giorno e le assenze."""

    __tablename__ = "workload_team_resources"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    role_id: Mapped[int] = mapped_column(ForeignKey("workload_team_roles.id", ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(String(128))
    hours_per_day: Mapped[float] = mapped_column(Float, default=8)
    order: Mapped[int] = mapped_column(Integer, default=0)

    role: Mapped["TeamRole"] = relationship(back_populates="resources")
    absences: Mapped[list["TeamResourceAbsence"]] = relationship(
        back_populates="resource", cascade="all, delete-orphan", order_by="TeamResourceAbsence.start_date"
    )


class TeamResourceAbsence(Base):
    """Assenza di una persona del team (come IncrementMemberAbsence): dal
    primo all'ultimo giorno compresi; tolgono ore solo i lun-ven."""

    __tablename__ = "workload_team_absences"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    resource_id: Mapped[int] = mapped_column(ForeignKey("workload_team_resources.id", ondelete="CASCADE"))
    start_date: Mapped[dt.date] = mapped_column(Date)
    end_date: Mapped[dt.date] = mapped_column(Date)
    kind: Mapped[str] = mapped_column(String(32), default="Ferie")
    note: Mapped[str | None] = mapped_column(String(128), nullable=True)

    resource: Mapped["TeamResource"] = relationship(back_populates="absences")


class WrikeTask(Base):
    """Cartella/progetto o attivita' Wrike sotto la cartella collegata a un
    progetto (Increment.wrike_url), copiata dall'ultima sincronizzazione
    della pagina "Project": albero via parent_wrike_id (None = primo
    livello) e position (ordine tra fratelli). Ogni sincronizzazione
    sostituisce tutte le righe del progetto."""

    __tablename__ = "wrike_tasks"
    __table_args__ = (UniqueConstraint("increment_id", "wrike_id", name="uq_wrike_tasks_increment_wrike"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    increment_id: Mapped[int] = mapped_column(ForeignKey("increments.id", ondelete="CASCADE"), index=True)
    wrike_id: Mapped[str] = mapped_column(String(32))
    parent_wrike_id: Mapped[str | None] = mapped_column(String(32), nullable=True)
    kind: Mapped[str] = mapped_column(String(16))  # "folder" | "task"
    title: Mapped[str] = mapped_column(Text)
    status: Mapped[str | None] = mapped_column(String(128), nullable=True)
    status_group: Mapped[str | None] = mapped_column(String(32), nullable=True)
    color: Mapped[str | None] = mapped_column(String(32), nullable=True)
    start: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    due: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    duration_days: Mapped[float | None] = mapped_column(Float, nullable=True)
    effort_hours: Mapped[float | None] = mapped_column(Float, nullable=True)
    # Ore registrate su Wrike (Time spent) sull'attivita'.
    time_spent_hours: Mapped[float | None] = mapped_column(Float, nullable=True)
    assignees: Mapped[str | None] = mapped_column(Text, nullable=True)
    permalink: Mapped[str | None] = mapped_column(Text, nullable=True)
    position: Mapped[int] = mapped_column(Integer, default=0)
    synced_at: Mapped[dt.datetime] = mapped_column(DateTime)
