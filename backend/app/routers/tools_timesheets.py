"""Tool Timesheet: timesheet Wrike settimanali delle persone che hanno ore
sui Progetti dell'utente (quelli con link Wrike), con approvazione e
rifiuto (vedi services/wrike_timesheets.py).

Modalita' test (attiva di default): si possono approvare/respingere solo i
timesheet delle persone scelte nelle impostazioni del tool, cosi' la prima
prova si fa su un timesheet di test e non su quelli veri."""

import datetime as dt
import json

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app import models
from app.database import get_db
from app.ownership import scope_user_id, user_settings, user_settings_for_update
from app.services import wrike_timesheets as ts
from app.services.wrike import WrikeError, parse_folder_url

router = APIRouter(prefix="/api/tools/timesheets", tags=["tools"])


class TimesheetRow(BaseModel):
    task_id: str
    title: str
    project: str | None
    permalink: str | None
    days: dict[str, float]
    total: float


class TimesheetPerson(BaseModel):
    user_id: str
    name: str
    timesheet_id: str | None
    status: str | None
    submitted_at: str | None
    approved_at: str | None
    approver: str | None
    my_hours: float
    total_hours: float
    rows: list[TimesheetRow]
    # Approvabile ora (c'e' un timesheet e, in modalita' test, la persona
    # e' tra quelle di test).
    can_change: bool
    is_test_user: bool


class TimesheetWeek(BaseModel):
    week_start: dt.date
    week_end: dt.date
    me_id: str
    me_name: str
    projects: list[str]
    people: list[TimesheetPerson]
    test_mode: bool
    test_user_ids: list[str]


class TimesheetSettings(BaseModel):
    test_mode: bool
    test_user_ids: list[str]


class StatusChange(BaseModel):
    timesheet_ids: list[str]
    status: str


class StatusChangeResult(BaseModel):
    timesheet_id: str
    ok: bool
    status: str | None = None
    message: str | None = None


def _settings(db: Session) -> TimesheetSettings:
    row = user_settings(db)
    try:
        users = json.loads(row.timesheet_test_users or "[]")
    except ValueError:
        users = []
    return TimesheetSettings(
        test_mode=row.timesheet_test_mode is not False,
        test_user_ids=[str(u) for u in users if u] if isinstance(users, list) else [],
    )


def _projects(db: Session) -> list[tuple[str, str]]:
    rows = (
        db.query(models.Increment)
        .filter(models.Increment.owner_id == scope_user_id(), models.Increment.wrike_url.isnot(None))
        .order_by(models.Increment.code)
        .all()
    )
    return [(r.code, r.wrike_url) for r in rows if (r.wrike_url or "").strip()]


def _read(db: Session, monday: dt.date) -> tuple[dict, TimesheetSettings]:
    settings = _settings(db)
    projects = _projects(db)
    if not projects:
        raise HTTPException(
            status_code=400,
            detail="Nessun progetto con link Wrike: aggiungilo nella scheda Project di un Progetto",
        )
    try:
        week = ts.read_week(projects, monday, set(settings.test_user_ids))
    except WrikeError as exc:
        raise HTTPException(status_code=502, detail=str(exc))
    return week, settings


@router.get("/settings", response_model=TimesheetSettings)
def get_settings(db: Session = Depends(get_db)):
    return _settings(db)


@router.put("/settings", response_model=TimesheetSettings)
def update_settings(payload: TimesheetSettings, db: Session = Depends(get_db)):
    row = user_settings_for_update(db)
    row.timesheet_test_mode = payload.test_mode
    row.timesheet_test_users = json.dumps(sorted({u.strip() for u in payload.test_user_ids if u.strip()}))
    db.commit()
    return _settings(db)


@router.get("", response_model=TimesheetWeek)
def get_week(week: dt.date | None = None, db: Session = Depends(get_db)):
    monday = ts.monday_of(week or dt.date.today())
    data, settings = _read(db, monday)
    test_ids = set(settings.test_user_ids)
    people = [
        TimesheetPerson(
            **person,
            is_test_user=person["user_id"] in test_ids,
            can_change=bool(person["timesheet_id"])
            and (not settings.test_mode or person["user_id"] in test_ids),
        )
        for person in data["people"]
    ]
    return TimesheetWeek(
        week_start=data["week_start"],
        week_end=data["week_end"],
        me_id=data["me"]["id"],
        me_name=data["me"]["name"],
        projects=data["projects"],
        people=people,
        test_mode=settings.test_mode,
        test_user_ids=settings.test_user_ids,
    )


@router.post("/status", response_model=list[StatusChangeResult])
def change_status(payload: StatusChange, week: dt.date, db: Session = Depends(get_db)):
    """Approva (Approved) o respinge (Rejected) i timesheet indicati della
    settimana: si rilegge la settimana per controllare che ogni timesheet sia
    di una persona dei progetti dell'utente e, in modalita' test, di una
    persona di test."""
    if payload.status not in ("Approved", "Rejected", "Pending"):
        raise HTTPException(status_code=400, detail="Stato non valido")
    data, settings = _read(db, ts.monday_of(week))
    by_sheet = {p["timesheet_id"]: p for p in data["people"] if p["timesheet_id"]}
    host = parse_folder_url(_projects(db)[0][1])[0]
    results = []
    for sheet_id in dict.fromkeys(payload.timesheet_ids):
        person = by_sheet.get(sheet_id)
        if person is None:
            results.append(StatusChangeResult(timesheet_id=sheet_id, ok=False, message="Timesheet non tra quelli della settimana"))
            continue
        if settings.test_mode and person["user_id"] not in settings.test_user_ids:
            results.append(
                StatusChangeResult(
                    timesheet_id=sheet_id, ok=False, message=f"Modalità test: {person['name']} non è tra le persone di test"
                )
            )
            continue
        try:
            status = ts.set_status(host, sheet_id, payload.status)
            results.append(StatusChangeResult(timesheet_id=sheet_id, ok=True, status=status))
        except WrikeError as exc:
            results.append(StatusChangeResult(timesheet_id=sheet_id, ok=False, message=str(exc)))
    return results
