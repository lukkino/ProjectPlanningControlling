"""Minimal Jira Cloud REST API v3 client, used to sync a project's backlog
from a JQL query. Only reads issues — never writes anything back to Jira.
"""

import datetime as dt
import re
from collections.abc import Callable

import httpx

SEARCH_PATH = "/rest/api/3/search/jql"
APPROXIMATE_COUNT_PATH = "/rest/api/3/search/approximate-count"
CHANGELOG_PATH = "/rest/api/3/issue/{key}/changelog"

# Nome esatto (case-sensitive) dello stato Jira che segna l'inizio lavorazione
# per le Activity, diverso da "In Progress" usato da Story/Bug. Verificato sui
# dati reali del changelog: e' "On-Going", non "On-going"/"Ongoing".
ACTIVITY_START_STATUS = "On-Going"
DEFAULT_START_STATUS = "In Progress"
DONE_STATUS = "Done"

# Frase esatta (case-sensitive) usata da Jira per il link "Polaris work item
# link" quando l'issue corrente e' il lato "inward" della relazione, cioe'
# "questa Story/Bug e' implementata da <Task>".
IMPLEMENTED_BY_PHRASE = "is implemented by"


class JiraClientError(Exception):
    """Raised for any Jira configuration or API failure, with a message
    safe to surface to the frontend."""


class JiraIssue:
    def __init__(
        self,
        key: str,
        issue_type: str,
        summary: str,
        status: str,
        labels: list[str],
        logged_hours: float | None = None,
        actual_start: dt.date | None = None,
        actual_finish: dt.date | None = None,
        parent_key: str | None = None,
        parent_summary: str | None = None,
        implemented_by: list[dict] | None = None,
        description: str | None = None,
        change_description: str | None = None,
        problem_cause: str | None = None,
        components: str | None = None,
        dev_effort_hours: float | None = None,
        impacts_on: str | None = None,
        assignee: str | None = None,
        manual_pn: str | None = None,
    ):
        self.key = key
        self.issue_type = issue_type
        self.summary = summary
        self.status = status
        self.labels = labels
        self.logged_hours = logged_hours
        self.actual_start = actual_start
        self.actual_finish = actual_finish
        self.parent_key = parent_key
        self.parent_summary = parent_summary
        # Lista di {"key", "summary", "fix_version"} per i Task che
        # implementano questa issue (link Jira "is implemented by").
        self.implemented_by = implemented_by or []
        self.description = description
        # Campo custom Jira "Change Description" (customfield_10130): per i
        # Bug va in colonna D dei documenti generati al posto della
        # description standard.
        self.change_description = change_description
        # Campo custom Jira "Problem Cause" (customfield_10129) e campo
        # standard "Components" (nomi uniti da virgola): usati nel Release
        # Report generato.
        self.problem_cause = problem_cause
        self.components = components
        # Ore stimate (colonna "Ore stimate" del Backlog): somma dei campi
        # custom Jira "Developer Effort" (customfield_10146, sulle Story) e
        # "System Test Effort" (customfield_10148, es. sull'activity di
        # System Test di ogni increment); None se mancano entrambi.
        self.dev_effort_hours = dev_effort_hours
        # Campo custom Jira "Impacts On" (customfield_10115, multiselect):
        # valori uniti da virgola, colonna "Impacts on" del Backlog.
        self.impacts_on = impacts_on
        # Nome visualizzato dell'assegnatario; None se l'issue non e' assegnata.
        self.assignee = assignee
        # Campo custom Jira "Manual P/N" (customfield_10352, testo): codice
        # del manuale impattato dalla Story, colonna K della Regression Analysis.
        self.manual_pn = manual_pn


def _sum_hours(*values) -> float | None:
    """Somma dei campi numerici valorizzati; None se nessuno lo e'."""
    numbers = [float(v) for v in values if isinstance(v, (int, float))]
    return sum(numbers) if numbers else None


def _parse_jira_datetime(value: str) -> dt.datetime:
    # Formato Jira: "2026-07-24T15:28:43.019+0200"
    return dt.datetime.strptime(value, "%Y-%m-%dT%H:%M:%S.%f%z")


def _fetch_status_dates(
    client: httpx.Client, base_url: str, key: str, issue_type: str
) -> tuple[dt.date | None, dt.date | None]:
    """Ricava actual_start/actual_finish dallo storico transizioni di stato
    dell'issue (changelog), paginando finche' necessario. actual_start e' la
    PRIMA transizione verso lo stato di "in lavorazione" (On-Going per le
    Activity, In Progress per tutto il resto); actual_finish e' l'ULTIMA
    transizione verso Done (cosi' una issue riaperta e richiusa riflette la
    chiusura definitiva)."""
    start_status = ACTIVITY_START_STATUS if issue_type == "Activity" else DEFAULT_START_STATUS

    actual_start: dt.date | None = None
    actual_finish: dt.date | None = None
    start_at = 0

    while True:
        response = client.get(
            f"{base_url}{CHANGELOG_PATH.format(key=key)}",
            params={"startAt": start_at, "maxResults": 100},
        )
        response.raise_for_status()
        data = response.json()
        values = data.get("values", [])

        for history in values:
            for item in history.get("items", []):
                if item.get("field") != "status":
                    continue
                when = _parse_jira_datetime(history["created"]).date()
                to_status = item.get("toString")
                if to_status == start_status and actual_start is None:
                    actual_start = when
                if to_status == DONE_STATUS:
                    actual_finish = when  # ultima vince: le history sono in ordine cronologico crescente

        if data.get("isLast", True) or not values:
            break
        start_at += len(values)

    return actual_start, actual_finish


def _extract_implemented_by(issuelinks: list[dict]) -> list[dict]:
    """Task collegati a questa issue tramite un link "is implemented by"
    (l'issue corrente e' il lato inward: "questa issue e' implementata
    da <Task>"). Fix version/labels/components vengono aggiunti in un
    secondo momento con una query batch, qui sono sempre None."""
    result = []
    for link in issuelinks:
        link_type = link.get("type", {})
        inward_issue = link.get("inwardIssue")
        if link_type.get("inward") == IMPLEMENTED_BY_PHRASE and inward_issue:
            result.append(
                {
                    "key": inward_issue.get("key"),
                    "summary": (inward_issue.get("fields") or {}).get("summary"),
                    "fix_version": None,
                    "labels": None,
                    "components": None,
                }
            )
    return result


def _adf_to_text(node: dict, depth: int = 0) -> str:
    """Converte in testo semplice un nodo ADF (Atlassian Document Format,
    il formato ricco della description di Jira Cloud). Non e' un rendering
    fedele (niente numerazione automatica delle liste), ma resta leggibile
    in una cella Excel: paragrafi separati da riga vuota, grassetto tra
    asterischi, elenchi con trattino e indentazione."""
    node_type = node.get("type")

    if node_type == "text":
        text = node.get("text", "")
        if any(m.get("type") == "strong" for m in node.get("marks", [])):
            text = f"*{text}*"
        return text
    if node_type == "hardBreak":
        return "\n"
    if node_type == "inlineCard":
        return node.get("attrs", {}).get("url", "")
    if node_type == "mention":
        return f"@{node.get('attrs', {}).get('text', '')}"

    children = node.get("content", [])

    if node_type == "paragraph":
        return "".join(_adf_to_text(c, depth) for c in children)
    if node_type == "listItem":
        prefix = "  " * depth + "- "
        parts = [_adf_to_text(c, depth) for c in children]
        parts = [p for p in parts if p]
        if not parts:
            return prefix
        return prefix + parts[0] + ("\n" + "\n".join(parts[1:]) if len(parts) > 1 else "")
    if node_type in ("orderedList", "bulletList"):
        return "\n".join(_adf_to_text(c, depth + 1) for c in children)
    if node_type == "doc":
        parts = [_adf_to_text(c, depth) for c in children]
        return "\n\n".join(p for p in parts if p.strip())

    return "".join(_adf_to_text(c, depth) for c in children)


def _rich_text(value) -> str | None:
    """Campo di testo Jira come testo semplice: ADF (Jira Cloud) o stringa."""
    if isinstance(value, dict):
        return _extract_description(value)
    if isinstance(value, str):
        return value.strip() or None
    return None


def _extract_description(description_adf: dict | None) -> str | None:
    if not description_adf:
        return None
    text = _adf_to_text(description_adf).strip()
    return text or None


def _fetch_task_details(client: httpx.Client, base_url: str, keys: list[str]) -> dict[str, dict]:
    """Una singola query batch (paginata se necessario) per fix version,
    labels e components di un elenco di issue key (i Task collegati via
    "is implemented by"), invece di una chiamata per issue. Usato sia per
    la colonna Fix Version dei Documents sia per "Fix Version + Label" /
    "Components" del Release Report."""
    if not keys:
        return {}

    details: dict[str, dict] = {}
    unique_keys = sorted(set(keys))

    # "key in (...)" regge query molto lunghe, ma per sicurezza spezziamo
    # in blocchi da 100 chiavi.
    for i in range(0, len(unique_keys), 100):
        chunk = unique_keys[i : i + 100]
        jql = "key in (" + ", ".join(chunk) + ")"
        next_page_token: str | None = None
        while True:
            payload = {"jql": jql, "maxResults": 100, "fields": ["fixVersions", "labels", "components"]}
            if next_page_token:
                payload["nextPageToken"] = next_page_token
            response = client.post(f"{base_url}{SEARCH_PATH}", json=payload)
            response.raise_for_status()
            data = response.json()
            for raw in data.get("issues", []):
                f = raw.get("fields", {}) or {}
                versions = f.get("fixVersions") or []
                components = f.get("components") or []
                details[raw.get("key")] = {
                    "fix_version": ", ".join(v.get("name", "") for v in versions) or None,
                    "labels": ";".join(f.get("labels") or []) or None,
                    "components": ", ".join(c.get("name", "") for c in components) or None,
                }
            next_page_token = data.get("nextPageToken")
            if not next_page_token or data.get("isLast", True):
                break

    return details


def test_connection(base_url: str, email: str, api_token: str) -> str:
    """Verifica le credenziali con una chiamata leggera a Jira (GET
    /rest/api/3/myself, l'account autenticato) invece di lanciare una sync
    intera. Ritorna il nome visualizzato dell'account su successo, solleva
    JiraClientError con un messaggio presentabile in UI altrimenti."""
    if not (base_url and email and api_token):
        raise JiraClientError("Compila Jira base URL, email e API token prima di testare la connessione")

    try:
        with httpx.Client(auth=(email, api_token), timeout=15.0) as client:
            response = client.get(f"{base_url.rstrip('/')}/rest/api/3/myself")
            if response.status_code == 401:
                raise JiraClientError("Credenziali non valide: email o API token errati (o il token è scaduto)")
            response.raise_for_status()
            data = response.json()
            return data.get("displayName") or data.get("emailAddress") or email
    except httpx.HTTPError as exc:
        raise JiraClientError(f"Errore di comunicazione con Jira: {exc}") from exc


def count_issues_by_type(base_url: str, email: str, api_token: str, jql: str) -> dict[str, int]:
    """Conta le issue di una JQL per issuetype, senza costruire JiraIssue
    completi (niente changelog/task-detail per issue): usata per aggregati
    di sola conta come il grafico "Metriche" della Dashboard generale, dove
    servono solo i totali e recuperare 40+ changelog sarebbe inutilmente
    lento."""
    if not (base_url and email and api_token):
        raise JiraClientError(
            "Integrazione Jira non configurata: compila Jira base URL, email e API token "
            "nella sezione Configurazione"
        )

    base_url = base_url.rstrip("/")
    counts: dict[str, int] = {}
    next_page_token: str | None = None

    try:
        with httpx.Client(auth=(email, api_token), timeout=30.0) as client:
            while True:
                payload = {"jql": jql, "maxResults": 100, "fields": ["issuetype"]}
                if next_page_token:
                    payload["nextPageToken"] = next_page_token

                response = client.post(f"{base_url}{SEARCH_PATH}", json=payload)
                if response.status_code == 401:
                    raise JiraClientError("Autenticazione Jira fallita: verifica email e API token in .env")
                if response.status_code == 400:
                    raise JiraClientError(f"JQL non valida: {response.text}")
                response.raise_for_status()
                data = response.json()

                for raw in data.get("issues", []):
                    type_name = ((raw.get("fields") or {}).get("issuetype") or {}).get("name", "")
                    counts[type_name] = counts.get(type_name, 0) + 1

                next_page_token = data.get("nextPageToken")
                if not next_page_token or data.get("isLast", True):
                    break
    except httpx.HTTPError as exc:
        raise JiraClientError(f"Errore di comunicazione con Jira: {exc}") from exc

    return counts


def count_issues(base_url: str, email: str, api_token: str, jql: str) -> int:
    """Totale issue di una JQL, quando non serve il dettaglio per issuetype
    (es. una JQL che filtra gia' un solo issuetype)."""
    return sum(count_issues_by_type(base_url, email, api_token, jql).values())


def fetch_created_and_status(base_url: str, email: str, api_token: str, jql: str) -> dict[str, tuple[dt.date, str]]:
    """Data di creazione e stato attuale (key -> (date, status)) delle issue
    di una JQL, senza altri campi ne' changelog: usata dal grafico "Bug
    aperti" della Dashboard generale, che aggrega per mese di apertura e
    riassume per stato."""
    if not (base_url and email and api_token):
        raise JiraClientError(
            "Integrazione Jira non configurata: compila Jira base URL, email e API token "
            "nella sezione Configurazione"
        )

    base_url = base_url.rstrip("/")
    results: dict[str, tuple[dt.date, str]] = {}
    next_page_token: str | None = None

    try:
        with httpx.Client(auth=(email, api_token), timeout=30.0) as client:
            while True:
                payload = {"jql": jql, "maxResults": 100, "fields": ["created", "status"]}
                if next_page_token:
                    payload["nextPageToken"] = next_page_token

                response = client.post(f"{base_url}{SEARCH_PATH}", json=payload)
                if response.status_code == 401:
                    raise JiraClientError("Autenticazione Jira fallita: verifica email e API token in .env")
                if response.status_code == 400:
                    raise JiraClientError(f"JQL non valida: {response.text}")
                response.raise_for_status()
                data = response.json()

                for raw in data.get("issues", []):
                    fields = raw.get("fields") or {}
                    created = fields.get("created")
                    if created:
                        status = (fields.get("status") or {}).get("name", "")
                        results[raw.get("key", "")] = (_parse_jira_datetime(created).date(), status)

                next_page_token = data.get("nextPageToken")
                if not next_page_token or data.get("isLast", True):
                    break
    except httpx.HTTPError as exc:
        raise JiraClientError(f"Errore di comunicazione con Jira: {exc}") from exc

    return results


def fetch_types_and_versions(base_url: str, email: str, api_token: str, jql: str) -> dict[str, tuple[str, str | None, list[dict]]]:
    """Tipo, email del reporter e fix version (key -> (issuetype, reporter,
    [{"name", "released", "releaseDate"}])) delle issue di una JQL: usata dal
    grafico "PBI chiusi per increment" della Dashboard generale."""
    if not (base_url and email and api_token):
        raise JiraClientError(
            "Integrazione Jira non configurata: compila Jira base URL, email e API token "
            "nella sezione Configurazione"
        )

    base_url = base_url.rstrip("/")
    results: dict[str, tuple[str, str | None, list[dict]]] = {}
    next_page_token: str | None = None

    try:
        with httpx.Client(auth=(email, api_token), timeout=30.0) as client:
            while True:
                payload = {"jql": jql, "maxResults": 100, "fields": ["issuetype", "reporter", "fixVersions"]}
                if next_page_token:
                    payload["nextPageToken"] = next_page_token

                response = client.post(f"{base_url}{SEARCH_PATH}", json=payload)
                if response.status_code == 401:
                    raise JiraClientError("Autenticazione Jira fallita: verifica email e API token in .env")
                if response.status_code == 400:
                    raise JiraClientError(f"JQL non valida: {response.text}")
                response.raise_for_status()
                data = response.json()

                for raw in data.get("issues", []):
                    fields = raw.get("fields") or {}
                    results[raw.get("key", "")] = (
                        (fields.get("issuetype") or {}).get("name", ""),
                        (fields.get("reporter") or {}).get("emailAddress"),
                        [
                            {"name": v["name"], "released": bool(v.get("released")), "releaseDate": v.get("releaseDate")}
                            for v in fields.get("fixVersions") or []
                            if v.get("name")
                        ],
                    )

                next_page_token = data.get("nextPageToken")
                if not next_page_token or data.get("isLast", True):
                    break
    except httpx.HTTPError as exc:
        raise JiraClientError(f"Errore di comunicazione con Jira: {exc}") from exc

    return results


# Account bot che apre e chiude automaticamente i Bug generati dallo scan di
# sicurezza (CVE su pacchetti/OS, vedi reporter delle issue): scoperto
# investigando perche' giugno 2026 avesse 35 Bug Done, quando 34 erano in
# realta' una chiusura massiva automatica dello stesso giorno, non lavoro di
# sviluppo. Usato per evidenziare questi Bug separatamente nei grafici.
CVE_BUG_REPORTER_EMAIL = "jira.security-pipeline@inpeco.com"


class CycleTimeIssue:
    def __init__(
        self,
        key: str,
        issue_type: str,
        actual_start: dt.date | None,
        actual_finish: dt.date | None,
        is_cve: bool = False,
    ):
        self.key = key
        self.issue_type = issue_type
        self.actual_start = actual_start
        self.actual_finish = actual_finish
        self.is_cve = is_cve


def fetch_cycle_times(
    base_url: str,
    email: str,
    api_token: str,
    jql: str,
    on_progress: Callable[[str, int, int], None] | None = None,
) -> list[CycleTimeIssue]:
    """Come search_issues, ma solo issuetype/reporter + le date effettive dal
    changelog (niente description/task collegati/campi custom): usata dal
    grafico Cycle Time della Dashboard generale, dove serve solo la coppia
    (actual_start, actual_finish) per PBI, piu' il reporter per distinguere i
    Bug CVE del security-pipeline (vedi CVE_BUG_REPORTER_EMAIL).
    on_progress(fase, fatti, totale) come in search_issues: "changelog" per
    ogni issue letta, col totale dal conteggio approssimato di Jira."""
    report = on_progress or (lambda phase, done, total: None)
    if not (base_url and email and api_token):
        raise JiraClientError(
            "Integrazione Jira non configurata: compila Jira base URL, email e API token "
            "nella sezione Configurazione"
        )

    base_url = base_url.rstrip("/")
    results: list[CycleTimeIssue] = []
    next_page_token: str | None = None

    try:
        with httpx.Client(auth=(email, api_token), timeout=30.0) as client:
            report("search", 0, 0)
            total = _approximate_count(client, base_url, jql)
            report("changelog", 0, total)
            while True:
                payload = {"jql": jql, "maxResults": 100, "fields": ["issuetype", "reporter"]}
                if next_page_token:
                    payload["nextPageToken"] = next_page_token

                response = client.post(f"{base_url}{SEARCH_PATH}", json=payload)
                if response.status_code == 401:
                    raise JiraClientError("Autenticazione Jira fallita: verifica email e API token in .env")
                if response.status_code == 400:
                    raise JiraClientError(f"JQL non valida: {response.text}")
                response.raise_for_status()
                data = response.json()

                for raw in data.get("issues", []):
                    key = raw.get("key", "")
                    fields = raw.get("fields") or {}
                    issue_type = (fields.get("issuetype") or {}).get("name", "")
                    reporter_email = (fields.get("reporter") or {}).get("emailAddress")
                    is_cve = issue_type == "Bug" and reporter_email == CVE_BUG_REPORTER_EMAIL
                    actual_start, actual_finish = _fetch_status_dates(client, base_url, key, issue_type)
                    results.append(CycleTimeIssue(key, issue_type, actual_start, actual_finish, is_cve))
                    # Il conteggio e' approssimato: il totale non scende mai
                    # sotto quanto gia' letto.
                    report("changelog", len(results), max(total, len(results)))

                next_page_token = data.get("nextPageToken")
                if not next_page_token or data.get("isLast", True):
                    break
    except httpx.HTTPError as exc:
        raise JiraClientError(f"Errore di comunicazione con Jira: {exc}") from exc

    return results


def search_issues(
    base_url: str,
    email: str,
    api_token: str,
    jql: str,
    on_progress: Callable[[str, int, int], None] | None = None,
) -> list[JiraIssue]:
    """on_progress(fase, fatti, totale), se passato, viene chiamato durante la
    sync per mostrare l'avanzamento in UI. Fasi: "search" (pagine della JQL,
    totale ancora ignoto: 0), "changelog" (una chiamata per issue, la parte
    lenta, col totale noto), "details" (query batch dei Task collegati)."""
    report = on_progress or (lambda phase, done, total: None)
    if not (base_url and email and api_token):
        raise JiraClientError(
            "Integrazione Jira non configurata: compila Jira base URL, email e API token "
            "nella sezione Configurazione"
        )

    base_url = base_url.rstrip("/")
    auth = (email, api_token)
    # customfield_10130 = "Change Description", usato per i Bug al posto
    # della description standard nei documenti generati.
    CHANGE_DESCRIPTION_FIELD = "customfield_10130"
    # customfield_10129 = "Problem Cause", usato nel Release Report generato.
    PROBLEM_CAUSE_FIELD = "customfield_10129"
    # customfield_10146 = "Developer Effort" (solo Story), colonna "Ore
    # stimate" del Backlog.
    DEV_EFFORT_FIELD = "customfield_10146"
    # customfield_10148 = "System Test Effort": si somma al Developer Effort
    # nelle "Ore stimate" (l'activity di System Test dell'increment ha solo
    # questo).
    SYSTEM_TEST_EFFORT_FIELD = "customfield_10148"
    # customfield_10115 = "Impacts On" (multiselect), colonna "Impacts on"
    # del Backlog.
    IMPACTS_ON_FIELD = "customfield_10115"
    # customfield_10352 = "Manual P/N" (testo), colonna K della Regression
    # Analysis.
    MANUAL_PN_FIELD = "customfield_10352"
    fields = [
        "summary",
        "issuetype",
        "status",
        "labels",
        "timetracking",
        "parent",
        "issuelinks",
        "description",
        "components",
        "assignee",
        CHANGE_DESCRIPTION_FIELD,
        PROBLEM_CAUSE_FIELD,
        DEV_EFFORT_FIELD,
        SYSTEM_TEST_EFFORT_FIELD,
        IMPACTS_ON_FIELD,
        MANUAL_PN_FIELD,
    ]

    raw_issues: list[dict] = []
    issues: list[JiraIssue] = []
    next_page_token: str | None = None

    try:
        with httpx.Client(auth=auth, timeout=30.0) as client:
            # Prima tutte le pagine della JQL (veloci), poi i changelog: cosi'
            # durante la parte lenta il totale e' gia' noto e l'avanzamento
            # si puo' dare in percentuale.
            report("search", 0, 0)
            while True:
                payload = {"jql": jql, "maxResults": 100, "fields": fields}
                if next_page_token:
                    payload["nextPageToken"] = next_page_token

                response = client.post(f"{base_url}{SEARCH_PATH}", json=payload)
                if response.status_code == 401:
                    raise JiraClientError("Autenticazione Jira fallita: verifica email e API token in .env")
                if response.status_code == 400:
                    raise JiraClientError(f"JQL non valida: {response.text}")
                response.raise_for_status()
                data = response.json()
                raw_issues.extend(data.get("issues", []))
                report("search", len(raw_issues), 0)

                next_page_token = data.get("nextPageToken")
                if not next_page_token or data.get("isLast", True):
                    break

            total = len(raw_issues)
            report("changelog", 0, total)
            for index, raw in enumerate(raw_issues, start=1):
                f = raw.get("fields", {})
                key = raw.get("key", "")
                issue_type = (f.get("issuetype") or {}).get("name", "")
                time_spent_seconds = (f.get("timetracking") or {}).get("timeSpentSeconds")
                status = (f.get("status") or {}).get("name", "")
                actual_start, actual_finish = _fetch_status_dates(client, base_url, key, issue_type)
                # La Fine eff. vale solo se l'issue e' Done adesso: una
                # issue riaperta (passata da Done e tornata in
                # lavorazione) ha ancora la vecchia chiusura nel
                # changelog, ma non e' conclusa.
                if status != DONE_STATUS:
                    actual_finish = None
                parent = f.get("parent") or {}
                implemented_by = _extract_implemented_by(f.get("issuelinks") or [])
                components = ", ".join(c.get("name", "") for c in (f.get("components") or [])) or None
                impacts_on = ", ".join(o.get("value", "") for o in (f.get(IMPACTS_ON_FIELD) or [])) or None
                issues.append(
                    JiraIssue(
                        key=key,
                        issue_type=issue_type,
                        summary=f.get("summary", ""),
                        status=status,
                        labels=f.get("labels") or [],
                        logged_hours=(time_spent_seconds / 3600) if time_spent_seconds is not None else None,
                        actual_start=actual_start,
                        actual_finish=actual_finish,
                        parent_key=parent.get("key"),
                        parent_summary=(parent.get("fields") or {}).get("summary"),
                        implemented_by=implemented_by,
                        description=_extract_description(f.get("description")),
                        change_description=_extract_description(f.get(CHANGE_DESCRIPTION_FIELD)),
                        problem_cause=_extract_description(f.get(PROBLEM_CAUSE_FIELD)),
                        components=components,
                        dev_effort_hours=_sum_hours(f.get(DEV_EFFORT_FIELD), f.get(SYSTEM_TEST_EFFORT_FIELD)),
                        impacts_on=impacts_on,
                        assignee=(f.get("assignee") or {}).get("displayName"),
                        manual_pn=(f.get(MANUAL_PN_FIELD) or "").strip() or None,
                    )
                )
                report("changelog", index, total)

            # Una sola query batch per fix version/labels/components di tutti
            # i Task collegati trovati, invece di una chiamata per task.
            report("details", total, total)
            all_task_keys = [t["key"] for issue in issues for t in issue.implemented_by if t.get("key")]
            task_details = _fetch_task_details(client, base_url, all_task_keys)
            for issue in issues:
                for task in issue.implemented_by:
                    details = task_details.get(task["key"], {})
                    task["fix_version"] = details.get("fix_version")
                    task["labels"] = details.get("labels")
                    task["components"] = details.get("components")
    except httpx.HTTPError as exc:
        raise JiraClientError(f"Errore di comunicazione con Jira: {exc}") from exc

    return issues


class ComplaintIssue:
    def __init__(
        self,
        key: str,
        summary: str,
        status: str,
        labels: list[str],
        created: dt.date | None,
        resolved: dt.date | None,
        source_note: str | None,
        salesforce_case_id: str | None,
        severity: str | None,
        fix_versions: list[str],
        tsb_activities: list[dict],
        rejection_reason: str | None = None,
    ):
        self.key = key
        self.summary = summary
        self.status = status
        self.labels = labels
        # Campo Jira "Fix versions": i nomi delle versioni, nell'ordine di Jira.
        self.fix_versions = fix_versions
        self.created = created
        # Data di chiusura: valorizzata solo se l'issue e' in uno stato
        # "chiuso" (categoria Jira "done": Done, Rejected...).
        self.resolved = resolved
        # Campo custom Jira "Source Note" (customfield_10189): per i
        # complaint contiene il numero del case Salesforce (es. "00076665").
        self.source_note = source_note
        # Campo custom Jira "Salesforce Case ID" (customfield_10286): id
        # tecnico del record Salesforce, presente solo sui case creati
        # dall'integrazione automatica.
        self.salesforce_case_id = salesforce_case_id
        # Campo custom Jira "Severity" (customfield_10185): menu a tendina
        # High/Medium/Low.
        self.severity = severity
        # Activity collegate con "relates to" che descrivono il TSB che
        # risolve il bug (vedi _extract_tsb_activities): [{key, summary,
        # status}].
        self.tsb_activities = tsb_activities
        # Campo custom Jira "Rejection Reason" (customfield_10196, testo
        # ricco): perche' il bug e' stato rifiutato, in testo semplice.
        self.rejection_reason = rejection_reason


# Le activity con i dettagli di un TSB (Technical Service Bulletin) hanno
# sempre la parola TSB nel summary.
_TSB_RE = re.compile(r"\bTSB", re.IGNORECASE)


def _extract_tsb_activities(issuelinks: list[dict]) -> list[dict]:
    """Issue collegate con un link "relates to" (in entrambe le direzioni:
    il tipo Relates e' simmetrico) il cui summary contiene TSB."""
    result = []
    for link in issuelinks:
        if (link.get("type") or {}).get("name") != "Relates":
            continue
        other = link.get("inwardIssue") or link.get("outwardIssue") or {}
        fields = other.get("fields") or {}
        summary = fields.get("summary") or ""
        if other.get("key") and _TSB_RE.search(summary) and all(a["key"] != other["key"] for a in result):
            status = (fields.get("status") or {}).get("name")
            result.append({"key": other["key"], "summary": summary, "status": status})
    return result


def _approximate_count(client: httpx.Client, base_url: str, jql: str) -> int:
    """Numero (approssimato) di issue di una JQL, solo per dare una
    percentuale di avanzamento: /search/jql non restituisce il totale. Se la
    chiamata non va a buon fine si torna 0 (totale ignoto), non e' un errore
    della sync."""
    try:
        response = client.post(f"{base_url}{APPROXIMATE_COUNT_PATH}", json={"jql": jql})
        response.raise_for_status()
        return int(response.json().get("count") or 0)
    except (httpx.HTTPError, ValueError):
        return 0


def fetch_complaints(
    base_url: str,
    email: str,
    api_token: str,
    jql: str,
    on_progress: Callable[[str, int, int], None] | None = None,
) -> list[ComplaintIssue]:
    """Issue di una JQL con i soli campi che servono all'area Complaints:
    niente changelog ne' task collegati, quindi poche chiamate anche con
    centinaia di issue. on_progress(fase, fatti, totale) come in
    search_issues, qui solo con la fase "search" (totale dal conteggio
    approssimato di Jira, 0 se non disponibile)."""
    report = on_progress or (lambda phase, done, total: None)
    if not (base_url and email and api_token):
        raise JiraClientError(
            "Integrazione Jira non configurata: compila Jira base URL, email e API token "
            "nella sezione Configurazione"
        )

    base_url = base_url.rstrip("/")
    SOURCE_NOTE_FIELD = "customfield_10189"
    SALESFORCE_CASE_ID_FIELD = "customfield_10286"
    SEVERITY_FIELD = "customfield_10185"
    REJECTION_REASON_FIELD = "customfield_10196"
    fields = [
        "summary",
        "status",
        "labels",
        "fixVersions",
        "created",
        "resolutiondate",
        "statuscategorychangedate",
        "issuelinks",
        SOURCE_NOTE_FIELD,
        SALESFORCE_CASE_ID_FIELD,
        SEVERITY_FIELD,
        REJECTION_REASON_FIELD,
    ]
    results: list[ComplaintIssue] = []
    next_page_token: str | None = None

    try:
        with httpx.Client(auth=(email, api_token), timeout=30.0) as client:
            report("search", 0, 0)
            total = _approximate_count(client, base_url, jql)
            report("search", 0, total)
            while True:
                payload = {"jql": jql, "maxResults": 100, "fields": fields}
                if next_page_token:
                    payload["nextPageToken"] = next_page_token

                response = client.post(f"{base_url}{SEARCH_PATH}", json=payload)
                if response.status_code == 401:
                    raise JiraClientError("Autenticazione Jira fallita: verifica email e API token in Configurazione")
                if response.status_code == 400:
                    raise JiraClientError(f"JQL non valida: {response.text}")
                response.raise_for_status()
                data = response.json()

                for raw in data.get("issues", []):
                    f = raw.get("fields") or {}
                    created = f.get("created")
                    status = f.get("status") or {}
                    # Chiusura: la data di risoluzione se il workflow la
                    # valorizza, altrimenti quella dell'ultimo cambio di
                    # categoria di stato (per un'issue chiusa e' il passaggio
                    # a "done"). Senza changelog, quindi nessuna chiamata in piu'.
                    resolved = None
                    if (status.get("statusCategory") or {}).get("key") == "done":
                        resolved = f.get("resolutiondate") or f.get("statuscategorychangedate")
                    results.append(
                        ComplaintIssue(
                            key=raw.get("key", ""),
                            summary=f.get("summary", ""),
                            status=status.get("name", ""),
                            labels=f.get("labels") or [],
                            created=_parse_jira_datetime(created).date() if created else None,
                            resolved=_parse_jira_datetime(resolved).date() if resolved else None,
                            source_note=f.get(SOURCE_NOTE_FIELD),
                            salesforce_case_id=f.get(SALESFORCE_CASE_ID_FIELD),
                            severity=(f.get(SEVERITY_FIELD) or {}).get("value"),
                            fix_versions=[v["name"] for v in (f.get("fixVersions") or []) if v.get("name")],
                            tsb_activities=_extract_tsb_activities(f.get("issuelinks") or []),
                            rejection_reason=_rich_text(f.get(REJECTION_REASON_FIELD)),
                        )
                    )
                # Il conteggio e' approssimato: il totale non scende mai
                # sotto quanto gia' letto.
                report("search", len(results), max(total, len(results)))

                next_page_token = data.get("nextPageToken")
                if not next_page_token or data.get("isLast", True):
                    break
    except httpx.HTTPError as exc:
        raise JiraClientError(f"Errore di comunicazione con Jira: {exc}") from exc

    return results


# Requisiti dei documenti User Needs e Design Input. Le User Need sono Epic
# con il campo custom "Epic Category" (customfield_10114) = "UN" (gli altri
# Epic, es. categoria "DIR", non lo sono); i Design Input sono le Story.
USER_NEED_CATEGORY_FIELD = "customfield_10114"
USER_NEED_CATEGORY = "UN"
# Un requisito sostituito da un altro ha il link "is expanded by" verso il
# nuovo e/o il campo custom "Expand Status" (customfield_10231) = "INVALID":
# resta in Done ma e' obsoleto. ("EXPANDED" e' invece il nuovo, valido.)
EXPAND_STATUS_FIELD = "customfield_10231"
EXPAND_STATUS_OBSOLETE = "INVALID"
EXPANDED_BY_PHRASE = "is expanded by"


BULK_FETCH_PATH = "/rest/api/3/issue/bulkfetch"


def fetch_issue_basics(base_url: str, email: str, api_token: str, keys: list[str]) -> dict[str, dict]:
    """Stato, fix version e summary di issue Jira date per chiave (fino a
    100 per chiamata): {chiave: {"status", "fix_versions", "summary"}}. Le
    chiavi che non esistono (o non visibili) mancano dal risultato, senza
    errore."""
    if not (base_url and email and api_token):
        raise JiraClientError(
            "Integrazione Jira non configurata: compila Jira base URL, email e API token "
            "nella sezione Configurazione"
        )
    base_url = base_url.rstrip("/")
    result: dict[str, dict] = {}
    unique = sorted(set(keys))
    try:
        with httpx.Client(auth=(email, api_token), timeout=30.0) as client:
            for i in range(0, len(unique), 100):
                response = client.post(
                    f"{base_url}{BULK_FETCH_PATH}",
                    json={"issueIdsOrKeys": unique[i : i + 100], "fields": ["status", "fixVersions", "summary"]},
                )
                if response.status_code == 401:
                    raise JiraClientError("Autenticazione Jira fallita: verifica email e API token in Configurazione")
                response.raise_for_status()
                for raw in response.json().get("issues", []):
                    f = raw.get("fields") or {}
                    result[raw.get("key", "")] = {
                        "status": (f.get("status") or {}).get("name"),
                        "fix_versions": [v.get("name", "") for v in f.get("fixVersions") or [] if v.get("name")],
                        "summary": f.get("summary"),
                    }
    except httpx.HTTPError as exc:
        raise JiraClientError(f"Errore di comunicazione con Jira: {exc}") from exc
    return result


def fetch_requirement_issues(
    base_url: str, email: str, api_token: str, jira_project: str, issue_type: str
) -> list[dict]:
    """Tutte le issue di un tipo ("Epic" per le User Need, "Story" per i
    Design Input) di un progetto Jira, per compilare e controllare i
    documenti User Needs e Design Input. Per ognuna: "key", "summary",
    "description" (testo), "components" e "labels" (liste di nomi), "status",
    "done" (categoria di stato Done), "category" (Epic Category), "eligible"
    (puo' stare nel documento: per gli Epic solo quelli di categoria "UN"),
    "obsolete" (sostituita da un'altra: vedi sopra), "expanded_by" (chiavi
    delle issue che la sostituiscono), "fix_versions" (nomi). Le issue non
    "eligible" restano nell'elenco per poter dire cosa sono se compaiono nel
    documento."""
    if not (base_url and email and api_token):
        raise JiraClientError(
            "Integrazione Jira non configurata: compila Jira base URL, email e API token "
            "nella sezione Configurazione"
        )

    base_url = base_url.rstrip("/")
    jql = f'project = "{jira_project}" AND issuetype = "{issue_type}"'
    fields = [
        "summary",
        "description",
        "components",
        "labels",
        "status",
        "issuelinks",
        "fixVersions",
        USER_NEED_CATEGORY_FIELD,
        EXPAND_STATUS_FIELD,
    ]
    issues: list[dict] = []
    next_page_token: str | None = None

    try:
        with httpx.Client(auth=(email, api_token), timeout=30.0) as client:
            while True:
                payload = {"jql": jql, "maxResults": 100, "fields": fields}
                if next_page_token:
                    payload["nextPageToken"] = next_page_token

                response = client.post(f"{base_url}{SEARCH_PATH}", json=payload)
                if response.status_code == 401:
                    raise JiraClientError("Autenticazione Jira fallita: verifica email e API token in .env")
                if response.status_code == 400:
                    raise JiraClientError(f"JQL non valida: {response.text}")
                response.raise_for_status()
                data = response.json()

                for raw in data.get("issues", []):
                    f = raw.get("fields") or {}
                    category = (f.get(USER_NEED_CATEGORY_FIELD) or {}).get("value") or ""
                    status = f.get("status") or {}
                    expanded_by = [
                        link["inwardIssue"].get("key")
                        for link in f.get("issuelinks") or []
                        if link.get("inwardIssue") and (link.get("type") or {}).get("inward") == EXPANDED_BY_PHRASE
                    ]
                    issues.append(
                        {
                            "key": raw.get("key", ""),
                            "summary": f.get("summary") or "",
                            "description": _extract_description(f.get("description")) or "",
                            "components": [c.get("name", "") for c in f.get("components") or []],
                            "labels": f.get("labels") or [],
                            "status": status.get("name", ""),
                            "done": (status.get("statusCategory") or {}).get("key") == "done",
                            "category": category,
                            "eligible": issue_type != "Epic" or category == USER_NEED_CATEGORY,
                            "obsolete": bool(expanded_by) or f.get(EXPAND_STATUS_FIELD) == EXPAND_STATUS_OBSOLETE,
                            "expanded_by": expanded_by,
                            "fix_versions": [v.get("name", "") for v in f.get("fixVersions") or []],
                        }
                    )

                next_page_token = data.get("nextPageToken")
                if not next_page_token or data.get("isLast", True):
                    break
    except httpx.HTTPError as exc:
        raise JiraClientError(f"Errore di comunicazione con Jira: {exc}") from exc

    return issues


# --- Tool CVE -----------------------------------------------------------------
# Bug di sicurezza aperti dalla pipeline delle vulnerabilita': CVE e
# pacchetto stanno nel summary ("[CVE-2026-97024] The remote Red Hat host is
# missing one or more security updates for flatpak."), i punteggi CVSS in
# due campi custom.
CVSS_BASE_FIELD = "customfield_10192"
CVSS_INPECO_FIELD = "customfield_10193"
DISCOVERED_IN_FIELD = "customfield_10123"
CVE_SEVERITY_FIELD = "customfield_10185"
CVE_REJECTION_REASON_FIELD = "customfield_10196"
CVE_CONFIRMED_STATUS = "Confirmed"
CHANGELOG_BULK_PATH = "/rest/api/3/changelog/bulkfetch"
CVE_RE = re.compile(r"CVE-\d{4}-\d{4,}", re.IGNORECASE)
CVE_PACKAGE_RE = re.compile(r"security updates? for (.+?)\.?\s*$", re.IGNORECASE)


class CveJiraIssue:
    def __init__(self, **values):
        self.__dict__.update(values)


def _float_or_none(value) -> float | None:
    try:
        return float(value) if value is not None and value != "" else None
    except (TypeError, ValueError):
        return None


def _fetch_confirmed_dates(
    client: httpx.Client,
    base_url: str,
    issue_ids: list[str],
    report: Callable[[str, int, int], None],
) -> dict[str, dt.datetime]:
    """Ultimo passaggio a "Confirmed" di ogni issue (id Jira -> data UTC
    senza fuso), dal changelog dei soli cambi di stato letto in blocco: 100
    issue per chiamata invece di una chiamata per issue."""
    confirmed: dict[str, dt.datetime] = {}
    total = len(issue_ids)
    report("changelog", 0, total)
    for start in range(0, total, 100):
        batch = issue_ids[start : start + 100]
        next_page_token: str | None = None
        while True:
            payload = {"issueIdsOrKeys": batch, "fieldIds": ["status"], "maxResults": 1000}
            if next_page_token:
                payload["nextPageToken"] = next_page_token
            response = client.post(f"{base_url}{CHANGELOG_BULK_PATH}", json=payload)
            response.raise_for_status()
            data = response.json()
            for log in data.get("issueChangeLogs", []):
                issue_id = str(log.get("issueId"))
                for history in log.get("changeHistories", []):
                    if not any(
                        item.get("fieldId") == "status" and item.get("toString") == CVE_CONFIRMED_STATUS
                        for item in history.get("items", [])
                    ):
                        continue
                    created = history.get("created")
                    when = (
                        dt.datetime.fromtimestamp(created / 1000, dt.timezone.utc)
                        if isinstance(created, (int, float))
                        else _parse_jira_datetime(created).astimezone(dt.timezone.utc)
                    ).replace(tzinfo=None)
                    if issue_id not in confirmed or when > confirmed[issue_id]:
                        confirmed[issue_id] = when
            next_page_token = data.get("nextPageToken")
            if not next_page_token:
                break
        report("changelog", min(start + 100, total), total)
    return confirmed


def fetch_cves(
    base_url: str,
    email: str,
    api_token: str,
    jql: str,
    on_progress: Callable[[str, int, int], None] | None = None,
) -> list[CveJiraIssue]:
    """Issue della JQL del tool CVE, con i soli campi che servono (niente
    changelog: un'unica ricerca paginata anche con migliaia di issue)."""
    report = on_progress or (lambda phase, done, total: None)
    if not (base_url and email and api_token):
        raise JiraClientError(
            "Integrazione Jira non configurata: compila Jira base URL, email e API token "
            "nella sezione Configurazione"
        )
    base_url = base_url.rstrip("/")
    fields = [
        "summary",
        "status",
        "priority",
        "labels",
        "components",
        "fixVersions",
        "assignee",
        "created",
        "updated",
        "resolutiondate",
        "statuscategorychangedate",
        CVSS_BASE_FIELD,
        CVSS_INPECO_FIELD,
        DISCOVERED_IN_FIELD,
        CVE_SEVERITY_FIELD,
        CVE_REJECTION_REASON_FIELD,
    ]
    results: list[CveJiraIssue] = []
    next_page_token: str | None = None
    try:
        with httpx.Client(auth=(email, api_token), timeout=60.0) as client:
            report("search", 0, 0)
            total = _approximate_count(client, base_url, jql)
            report("search", 0, total)
            while True:
                payload = {"jql": jql, "maxResults": 100, "fields": fields}
                if next_page_token:
                    payload["nextPageToken"] = next_page_token
                response = client.post(f"{base_url}{SEARCH_PATH}", json=payload)
                if response.status_code == 401:
                    raise JiraClientError("Autenticazione Jira fallita: verifica email e API token in Configurazione")
                if response.status_code == 400:
                    raise JiraClientError(f"JQL non valida: {response.text}")
                response.raise_for_status()
                data = response.json()
                for raw in data.get("issues", []):
                    f = raw.get("fields") or {}
                    summary = f.get("summary") or ""
                    status = f.get("status") or {}
                    category = (status.get("statusCategory") or {}).get("key")
                    resolved = None
                    if category == "done":
                        resolved = f.get("resolutiondate") or f.get("statuscategorychangedate")
                    discovered = f.get(DISCOVERED_IN_FIELD)
                    if isinstance(discovered, list):
                        discovered = ", ".join(v.get("name", "") for v in discovered if isinstance(v, dict))
                    elif isinstance(discovered, dict):
                        discovered = discovered.get("name")
                    package = CVE_PACKAGE_RE.search(summary)
                    created = f.get("created")
                    updated = f.get("updated")
                    results.append(
                        CveJiraIssue(
                            id=str(raw.get("id", "")),
                            key=raw.get("key", ""),
                            summary=summary,
                            cve_ids=sorted({m.upper() for m in CVE_RE.findall(summary)}),
                            package=package.group(1).strip() if package else None,
                            status=status.get("name"),
                            status_category=category,
                            priority=(f.get("priority") or {}).get("name"),
                            severity=(f.get(CVE_SEVERITY_FIELD) or {}).get("value"),
                            cvss_base=_float_or_none(f.get(CVSS_BASE_FIELD)),
                            cvss_inpeco=_float_or_none(f.get(CVSS_INPECO_FIELD)),
                            discovered_in=discovered or None,
                            fix_versions=[v["name"] for v in (f.get("fixVersions") or []) if v.get("name")],
                            labels=f.get("labels") or [],
                            components=[c["name"] for c in (f.get("components") or []) if c.get("name")],
                            assignee=(f.get("assignee") or {}).get("displayName"),
                            rejection_reason=_rich_text(f.get(CVE_REJECTION_REASON_FIELD)),
                            created=_parse_jira_datetime(created).date() if created else None,
                            updated=_parse_jira_datetime(updated).astimezone(dt.timezone.utc).replace(tzinfo=None) if updated else None,
                            resolved=_parse_jira_datetime(resolved).date() if resolved else None,
                        )
                    )
                report("search", len(results), max(total, len(results)))
                next_page_token = data.get("nextPageToken")
                if not next_page_token or data.get("isLast", True):
                    break
            confirmed = _fetch_confirmed_dates(client, base_url, [r.id for r in results if r.id], report)
            for r in results:
                r.confirmed_at = confirmed.get(r.id)
    except httpx.HTTPError as exc:
        raise JiraClientError(f"Errore di comunicazione con Jira: {exc}") from exc
    return results


# --- Tool Bug -----------------------------------------------------------------
# Account Jira del bot che apre i bug CVE (lo stesso di models.DEFAULT_CVE_JQL):
# l'email del reporter puo' essere nascosta dalla privacy del profilo, l'id no.
CVE_BUG_REPORTER_ACCOUNT_ID = "712020:e92dd447-7eab-4206-991a-87c85572c2ef"
_CVE_WORD_RE = re.compile(r"\bCVE\b", re.IGNORECASE)


def fetch_bugs(
    base_url: str,
    email: str,
    api_token: str,
    jql: str,
    on_progress: Callable[[str, int, int], None] | None = None,
) -> list[CveJiraIssue]:
    """Issue della JQL del tool Bug, con i soli campi che servono. is_cve
    segna i bug della pipeline delle vulnerabilita' (reporter bot o "CVE"
    nel summary), che il frontend nasconde di default."""
    report = on_progress or (lambda phase, done, total: None)
    if not (base_url and email and api_token):
        raise JiraClientError(
            "Integrazione Jira non configurata: compila Jira base URL, email e API token "
            "nella sezione Configurazione"
        )
    base_url = base_url.rstrip("/")
    fields = [
        "summary",
        "status",
        CVE_SEVERITY_FIELD,
        "labels",
        "components",
        "fixVersions",
        "assignee",
        "reporter",
        "created",
        "updated",
        "resolutiondate",
        "statuscategorychangedate",
        DISCOVERED_IN_FIELD,
    ]
    results: list[CveJiraIssue] = []
    next_page_token: str | None = None
    try:
        with httpx.Client(auth=(email, api_token), timeout=60.0) as client:
            report("search", 0, 0)
            total = _approximate_count(client, base_url, jql)
            report("search", 0, total)
            while True:
                payload = {"jql": jql, "maxResults": 100, "fields": fields}
                if next_page_token:
                    payload["nextPageToken"] = next_page_token
                response = client.post(f"{base_url}{SEARCH_PATH}", json=payload)
                if response.status_code == 401:
                    raise JiraClientError("Autenticazione Jira fallita: verifica email e API token in Configurazione")
                if response.status_code == 400:
                    raise JiraClientError(f"JQL non valida: {response.text}")
                response.raise_for_status()
                data = response.json()
                for raw in data.get("issues", []):
                    f = raw.get("fields") or {}
                    summary = f.get("summary") or ""
                    status = f.get("status") or {}
                    category = (status.get("statusCategory") or {}).get("key")
                    resolved = None
                    if category == "done":
                        resolved = f.get("resolutiondate") or f.get("statuscategorychangedate")
                    discovered = f.get(DISCOVERED_IN_FIELD)
                    if isinstance(discovered, list):
                        discovered = ", ".join(v.get("name", "") for v in discovered if isinstance(v, dict))
                    elif isinstance(discovered, dict):
                        discovered = discovered.get("name")
                    reporter = f.get("reporter") or {}
                    is_cve = (
                        reporter.get("accountId") == CVE_BUG_REPORTER_ACCOUNT_ID
                        or reporter.get("emailAddress") == CVE_BUG_REPORTER_EMAIL
                        or bool(_CVE_WORD_RE.search(summary))
                    )
                    created = f.get("created")
                    updated = f.get("updated")
                    results.append(
                        CveJiraIssue(
                            key=raw.get("key", ""),
                            summary=summary,
                            status=status.get("name"),
                            status_category=category,
                            severity=(f.get(CVE_SEVERITY_FIELD) or {}).get("value"),
                            discovered_in=discovered or None,
                            fix_versions=[v["name"] for v in (f.get("fixVersions") or []) if v.get("name")],
                            labels=f.get("labels") or [],
                            components=[c["name"] for c in (f.get("components") or []) if c.get("name")],
                            assignee=(f.get("assignee") or {}).get("displayName"),
                            reporter=reporter.get("displayName"),
                            is_cve=is_cve,
                            created=_parse_jira_datetime(created).date() if created else None,
                            updated=_parse_jira_datetime(updated).astimezone(dt.timezone.utc).replace(tzinfo=None) if updated else None,
                            resolved=_parse_jira_datetime(resolved).date() if resolved else None,
                        )
                    )
                report("search", len(results), max(total, len(results)))
                next_page_token = data.get("nextPageToken")
                if not next_page_token or data.get("isLast", True):
                    break
    except httpx.HTTPError as exc:
        raise JiraClientError(f"Errore di comunicazione con Jira: {exc}") from exc
    return results
