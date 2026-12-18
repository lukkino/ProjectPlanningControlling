"""Tool Timesheet: i timesheet settimanali di Wrike delle persone che hanno
registrato ore sui progetti dell'utente (Progetti con link Wrike), con
approvazione/rifiuto.

L'approvazione in Wrike vale per l'intero timesheet (persona + settimana),
anche per le ore su progetti non suoi: per questo ogni persona riporta sia
le ore sui progetti dell'utente sia il totale del timesheet.

Lettura con l'API v4 (token WRIKE_TOKEN del backend/.env); l'unica
scrittura e' PUT /timesheets/{id}?approvalStatus=..."""

import datetime as dt
import json
from collections import defaultdict

from app.services.wrike import DEFAULT_HOST, WrikeError, _Client, _paged, parse_folder_url

APPROVAL_STATUSES = ("NotSubmitted", "Pending", "Approved", "Rejected")


def monday_of(day: dt.date) -> dt.date:
    return day - dt.timedelta(days=day.weekday())


def _name(user: dict) -> str:
    return f"{user.get('firstName', '')} {user.get('lastName', '')}".strip() or user.get("id", "")


def _contacts(client: _Client, ids: set[str]) -> dict[str, str]:
    names: dict[str, str] = {}
    ordered = sorted(i for i in ids if i)
    for i in range(0, len(ordered), 100):
        for user in client.get("/contacts/" + ",".join(ordered[i:i + 100])):
            names[user["id"]] = _name(user)
    return names


def _timesheets_of_week(client: _Client, monday: dt.date, user_ids: set[str]) -> dict[str, dict]:
    """Timesheet della settimana per persona. Il periodo di Wrike parte dal
    lunedi' o (per alcuni utenti) dalla domenica prima: si cercano entrambi.
    Le persone che non hanno mai aperto il timesheet della settimana non ne
    hanno uno (non c'e' niente da approvare)."""
    found: dict[str, dict] = {}
    ordered = sorted(user_ids)
    for start in (monday, monday - dt.timedelta(days=1)):
        for i in range(0, len(ordered), 100):
            chunk = ordered[i:i + 100]
            if not chunk:
                continue
            for sheet in _paged(
                client,
                "/timesheets",
                periodStartDate=json.dumps({"equal": start.isoformat()}),
                userIds=json.dumps(chunk),
            ):
                found.setdefault(sheet["userId"], sheet)
    return found


def read_week(folder_urls: list[tuple[str, str]], monday: dt.date, extra_user_ids: set[str]) -> dict:
    """folder_urls: [(nome progetto, link Wrike)]. extra_user_ids: persone da
    mostrare comunque (gli utenti di test) anche senza ore sui progetti.

    {"week_start", "week_end", "me": {id, name}, "projects": [nomi],
     "people": [{user_id, name, timesheet_id, status, submitted_at,
                 approved_at, approver, my_hours, total_hours,
                 rows: [{task_id, title, project, permalink, days: {data: ore}, total}]}]}
    Le righe dei task fuori dai progetti dell'utente hanno project None
    (in fondo all'elenco, ognuna col suo titolo)."""
    sunday = monday + dt.timedelta(days=6)
    hosts = {parse_folder_url(url)[0] for _, url in folder_urls} or {DEFAULT_HOST}
    if len(hosts) > 1:
        raise WrikeError("I progetti hanno link Wrike di account diversi: non so quale usare")
    client = _Client(hosts.pop())
    try:
        me = client.get("/contacts", me="true")[0]
        task_project: dict[str, str] = {}
        my_hours: dict[str, dict[str, dict[str, float]]] = defaultdict(lambda: defaultdict(lambda: defaultdict(float)))
        for project_name, url in folder_urls:
            _, v2_id = parse_folder_url(url)
            ids = client.get("/ids", ids=f"[{v2_id}]", type="ApiV2Folder")
            if not ids:
                raise WrikeError(f"Cartella Wrike del progetto {project_name} non trovata: controlla il link")
            logs = client.get(
                f"/folders/{ids[0]['id']}/timelogs",
                descendants="true",
                trackedDate=json.dumps({"start": monday.isoformat(), "end": sunday.isoformat()}),
            )
            for log in logs:
                hours = log.get("hours") or 0
                if hours <= 0:
                    continue
                task_project.setdefault(log["taskId"], project_name)
                my_hours[log["userId"]][log["taskId"]][log["trackedDate"][:10]] += hours

        people_ids = set(my_hours) | extra_user_ids
        sheets = _timesheets_of_week(client, monday, people_ids)

        # Righe del timesheet (anche dei task di altri progetti).
        sheet_tasks = {
            row["taskId"]
            for sheet in sheets.values()
            for row in sheet.get("rows", [])
            if row.get("taskId")
        }
        all_tasks = sorted(sheet_tasks | set(task_project))
        tasks: dict[str, dict] = {}
        for i in range(0, len(all_tasks), 100):
            for task in client.get("/tasks/" + ",".join(all_tasks[i:i + 100])):
                tasks[task["id"]] = task

        approver_ids = {
            (sheet.get("approval") or {}).get("approverId") for sheet in sheets.values()
        }
        names = _contacts(client, people_ids | {a for a in approver_ids if a})
    finally:
        client.close()

    people = []
    for uid in people_ids:
        sheet = sheets.get(uid)
        days_by_task: dict[str, dict[str, float]] = defaultdict(lambda: defaultdict(float))
        if sheet:
            for row in sheet.get("rows", []):
                key = row.get("taskId") or row.get("rowId")
                for entry in row.get("weeklyEntries", []):
                    if entry.get("sum"):
                        days_by_task[key][entry["date"][:10]] += entry["sum"]
        # Le ore sui progetti dell'utente vengono dai timelog (ci sono anche
        # senza timesheet o con registrazioni non ancora nel timesheet).
        for task_id, days in my_hours.get(uid, {}).items():
            days_by_task[task_id] = defaultdict(float, days)

        rows = []
        for task_id, days in days_by_task.items():
            total = round(sum(days.values()), 2)
            if total <= 0:
                continue
            task = tasks.get(task_id, {})
            rows.append(
                {
                    "task_id": task_id,
                    "title": task.get("title") or "Attività non accessibile",
                    "project": task_project.get(task_id),
                    "permalink": task.get("permalink") if task_id in task_project else None,
                    "days": {d: round(h, 2) for d, h in sorted(days.items()) if h},
                    "total": total,
                }
            )
        rows.sort(key=lambda r: (r["project"] is None, r["project"] or "", r["title"].lower()))
        approval = (sheet or {}).get("approval") or {}
        people.append(
            {
                "user_id": uid,
                "name": names.get(uid, uid),
                "timesheet_id": sheet["timesheetId"] if sheet else None,
                "status": approval.get("approvalStatus") if sheet else None,
                "submitted_at": approval.get("submissionChangeDate"),
                "approved_at": approval.get("approvalChangeDate"),
                "approver": names.get(approval.get("approverId") or "", None),
                "my_hours": round(sum(r["total"] for r in rows if r["project"] is not None), 2),
                "total_hours": round(sum(r["total"] for r in rows), 2),
                "rows": rows,
            }
        )
    people.sort(key=lambda p: p["name"].lower())
    return {
        "week_start": monday.isoformat(),
        "week_end": sunday.isoformat(),
        "me": {"id": me["id"], "name": _name(me)},
        "projects": [name for name, _ in folder_urls],
        "people": people,
    }


def set_status(host: str, timesheet_id: str, status: str) -> str:
    """Approva/respinge un timesheet; restituisce lo stato dopo la modifica."""
    if status not in APPROVAL_STATUSES:
        raise WrikeError(f"Stato non valido: {status}")
    client = _Client(host)
    try:
        response = client.http.put(
            f"{client.base}/timesheets/{timesheet_id}", params={"approvalStatus": status}
        )
        if response.status_code == 403:
            raise WrikeError("Wrike non ti permette di approvare questo timesheet (non sei tra gli approvatori?)")
        if response.status_code != 200:
            try:
                detail = response.json().get("errorDescription") or response.text[:200]
            except ValueError:
                detail = response.text[:200]
            raise WrikeError(f"Wrike ha risposto {response.status_code}: {detail}")
        data = response.json().get("data") or [{}]
        return ((data[0].get("approval") or {}).get("approvalStatus")) or status
    finally:
        client.close()

