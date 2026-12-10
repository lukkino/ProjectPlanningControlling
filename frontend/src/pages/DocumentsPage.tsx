import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Fragment, useEffect, useRef, useState } from 'react'
import { api, saveBlob, type WorkbookDocument, type WorkbookExportResult } from '../api/client'
import type {
  BacklogItem,
  DocumentRevisionMeta,
  ImpactVersions,
  RegressionAnalysisMeta,
  ImplementedByTask,
  IncrementRequirement,
  PprCandidate,
  PprDeliverable,
  PprInspection,
  PprReviewDeliverable,
  Project,
  ReleaseNoticeComponent,
  ReleaseNoticeMeta,
  ReleaseNoticeRequest,
  RequirementCheckItem,
  RequirementsCheck,
} from '../api/types'
import { useReviewDelivery } from '../components/ReviewDelivery'
import { formatDateTime, parseBackendDateTime } from '../lib/dates'
import { StatusBadge } from '../components/StatusBadge'
import { ChangeOrderOverview } from '../components/ChangeOrderOverview'
import { useProjectContext } from './useProjectContext'

// Filtro tipo della tabella in fondo alla pagina. "CVE" sono i Bug di
// vulnerabilita' (stessa regola di isCveBug in BacklogPage.tsx), filtrati a
// parte rispetto agli altri Bug. Le Activity sono nascoste di default.
const DOCUMENT_TYPES = ['Story', 'Bug', 'CVE', 'Activity']
const DEFAULT_HIDDEN_TYPES = ['Activity']
const CVE_PATTERN = /\bCVE\b/i
const documentType = (i: BacklogItem) =>
  i.issue_type?.toLowerCase() === 'bug' && CVE_PATTERN.test(i.summary ?? '') ? 'CVE' : i.issue_type

// Una sottosezione della pagina per ogni review, ognuna con il proprio
// documento PPR e gli altri documenti che servono per quella review.
const PPR_TYPES: { docType: string; label: string }[] = [
  { docType: 'planning', label: 'Planning Review' },
  { docType: 'execution', label: 'Execution Review' },
  { docType: 'deployment', label: 'Deployment Review' },
  { docType: 'release-to-market', label: 'Release to Market Review' },
]

// Documenti attesi alla review (sezione "Deliverable Check" del suo foglio
// nel template MOD-PPR), con requisito e owner dal Task Guideline. Chiuso di
// default; il template non cambia, quindi si legge una volta sola.
function ReviewDeliverablesSection({ docType }: { docType: string }) {
  const { data, error, isLoading } = useQuery({
    queryKey: ['ppr-review-deliverables', docType],
    queryFn: () => api.documents.pprReviewDeliverables(docType),
    staleTime: Infinity,
  })
  return (
    <details className="review-deliverables">
      <summary>
        Documenti per la review{data ? ` (${data.length})` : ''}
        <span className="muted"> · dal Deliverable Check del template MOD-PPR</span>
      </summary>
      {isLoading && <p className="muted">Caricamento...</p>}
      {error && <div className="error-banner">{(error as Error).message}</div>}
      {data && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Documento</th>
                <th>Requisito</th>
                <th>Owner</th>
              </tr>
            </thead>
            <tbody>
              {data.map((item: PprReviewDeliverable) => (
                <tr key={item.name}>
                  <td style={{ whiteSpace: 'normal' }}>{item.name}</td>
                  <td className="muted" style={{ whiteSpace: 'normal' }}>
                    {item.requirement ?? '—'}
                  </td>
                  <td style={{ whiteSpace: 'normal' }}>{item.owner ?? <span className="muted">—</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </details>
  )
}

// "Execution Review" -> "Execution" e il nome del suo file
// ("TIH-EXECUTION-PTBSYS.xlsx"), per dire chiaramente cosa caricare.
const pprDocName = (label: string) => label.replace(/ Review$/, '')
const pprFileName = (label: string) => `TIH-${pprDocName(label).toUpperCase().replace(/ /g, '_')}-PTBSYS.xlsx`

// Popup unico (stessa UI per tutti i documenti generati) per inserire
// versione e testo di revisione prima del download: i valori proposti
// (loadMeta) arrivano freschi dal backend ogni volta che si apre, cosi'
// riflettono l'eventuale ultima generazione fatta (es. la RR incrementa il
// proprio contatore lato server).
function DocumentDownloadButton({
  projectId,
  label,
  loadMeta,
  download,
  askVersion = false,
}: {
  projectId: number
  label: string
  loadMeta: () => Promise<DocumentRevisionMeta>
  download: (version: number, revisionText: string, impact: ImpactVersions) => Promise<{ blob: Blob; filename: string }>
  // Versione da scegliere sempre a mano (campo vuoto, obbligatorio): la
  // proposta del backend compare solo come suggerimento sotto al campo.
  askVersion?: boolean
}) {
  const delivery = useReviewDelivery(projectId)
  const [open, setOpen] = useState(false)
  const [version, setVersion] = useState('')
  const [revisionText, setRevisionText] = useState('')
  const [suggestedVersion, setSuggestedVersion] = useState<number | null>(null)
  const versionNumber = Number(version)
  const versionValid = version.trim() !== '' && Number.isInteger(versionNumber) && versionNumber >= 1
  // Solo Regression Analysis: versioni di TIH-DI e TIH-UN per la colonna E.
  const [impactMeta, setImpactMeta] = useState<RegressionAnalysisMeta | null>(null)
  const [diVersion, setDiVersion] = useState('')
  const [unVersion, setUnVersion] = useState('')
  // Versione del Release Report per la colonna H dei Bug: sempre chiesta
  // (campo vuoto), obbligatoria se ci sono Bug in scope.
  const [rrVersion, setRrVersion] = useState('')
  const toVersion = (value: string) => {
    const n = Number(value)
    return value.trim() !== '' && Number.isInteger(n) && n >= 1 ? n : null
  }

  const prepare = useMutation({
    mutationFn: loadMeta,
    onSuccess: (meta) => {
      if ('di_version' in meta) {
        const impact = meta as RegressionAnalysisMeta
        setImpactMeta(impact)
        setDiVersion(impact.di_version != null ? String(impact.di_version) : '')
        setUnVersion(impact.un_version != null ? String(impact.un_version) : '')
        setRrVersion('')
      } else {
        setImpactMeta(null)
      }
      setSuggestedVersion(meta.next_version)
      setVersion(askVersion ? '' : String(meta.next_version))
      setRevisionText(meta.last_revision_text)
      setOpen(true)
    },
  })

  const confirm = useMutation({
    mutationFn: async () =>
      delivery.deliver([
        await download(Number(version) || 1, revisionText, {
          di_version: toVersion(diVersion),
          un_version: toVersion(unVersion),
          rr_version: toVersion(rrVersion),
        }),
      ]),
    onSuccess: () => setOpen(false),
  })

  const close = () => {
    if (!confirm.isPending) setOpen(false)
  }

  return (
    <>
      <button className="btn btn-primary" disabled={prepare.isPending} onClick={() => prepare.mutate()}>
        {prepare.isPending ? 'Preparazione…' : `${delivery.inFolder ? '💾 Salva' : '⬇ Scarica'} ${label} (.xlsx)`}
      </button>
      {open && (
        // onMouseDown (non onClick): un drag di selezione testo che parte
        // dentro il modale e termina fuori chiuderebbe il popup per
        // errore, perche' il click va all'antenato comune (l'overlay).
        <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && close()}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>{label}</h3>
            <div className="form-row">
              <label>Versione</label>
              <input
                type="number"
                min={1}
                value={version}
                autoFocus={askVersion}
                placeholder={askVersion ? 'obbligatoria' : undefined}
                onChange={(e) => setVersion(e.target.value)}
              />
            </div>
            {askVersion && suggestedVersion !== null && (
              <p className="muted" style={{ marginTop: -4 }}>
                Che versione deve essere? L&apos;ultima generata è la {suggestedVersion - 1}:{' '}
                <button type="button" className="link-btn" onClick={() => setVersion(String(suggestedVersion))}>
                  usa la {suggestedVersion}
                </button>
              </p>
            )}
            <div className="form-row">
              <label>Descrizione revisione</label>
              <textarea rows={3} value={revisionText} onChange={(e) => setRevisionText(e.target.value)} />
            </div>
            {impactMeta && (
              <>
                <h4 style={{ marginBottom: 4 }}>Colonna E · Impact on User Needs / DIR / MRS</h4>
                <div className="form-row">
                  <label>Versione TIH-DI-PTBSYS</label>
                  <input type="number" min={1} value={diVersion} placeholder="non indicata" onChange={(e) => setDiVersion(e.target.value)} />
                </div>
                <p className="muted" style={{ marginTop: -4 }}>
                  Su ogni Story (sui Bug "n.a."). Proposta dall&apos;ultima esportazione del Design Input fatta da qui, altrimenti dai file
                  nella cartella review.
                </p>
                <div className="form-row">
                  <label>Versione TIH-UN-PTBSYS</label>
                  <input type="number" min={1} value={unVersion} placeholder="non indicata" onChange={(e) => setUnVersion(e.target.value)} />
                </div>
                <p className="muted" style={{ marginTop: -4 }}>
                  {impactMeta.user_needs_error ? (
                    <>Jira non raggiungibile, non so quali User Need sono nuove: {impactMeta.user_needs_error}</>
                  ) : impactMeta.new_user_needs.length === 0 ? (
                    <>Nessuna User Need nuova per questo increment: TIH-UN non comparirà.</>
                  ) : (
                    <>
                      User Need nuove dell&apos;increment: {impactMeta.new_user_needs.join(', ')}. TIH-UN va solo sulle Story figlie:{' '}
                      {impactMeta.stories_with_new_user_needs.join(', ') || 'nessuna in scope'}.
                    </>
                  )}
                </p>
                <h4 style={{ marginBottom: 4 }}>Colonna H · Impact on Software / Firmware / Devices Configuration</h4>
                {impactMeta.bug_count > 0 ? (
                  <>
                    <div className="form-row">
                      <label>Versione TIH-RR-PTBSYS</label>
                      <input
                        type="number"
                        min={1}
                        value={rrVersion}
                        placeholder="obbligatoria"
                        onChange={(e) => setRrVersion(e.target.value)}
                      />
                    </div>
                    <p className="muted" style={{ marginTop: -4 }}>
                      Che versione del Release Report devo mettere sui {impactMeta.bug_count} Bug? Sulle Story va &quot;No Impact&quot;.
                      {impactMeta.rr_last_version != null && impactMeta.rr_last_version > 0 && (
                        <>
                          {' '}L&apos;ultima generata è la {impactMeta.rr_last_version}:{' '}
                          <button type="button" className="link-btn" onClick={() => setRrVersion(String(impactMeta.rr_last_version))}>
                            usa la {impactMeta.rr_last_version}
                          </button>
                        </>
                      )}
                    </p>
                  </>
                ) : (
                  <p className="muted">Nessun Bug in scope: sulle Story va &quot;No Impact&quot;.</p>
                )}
              </>
            )}
            {confirm.isError && <div className="error-banner">{(confirm.error as Error).message}</div>}
            <div className="form-actions">
              <button className="btn" onClick={close} disabled={confirm.isPending}>
                Annulla
              </button>
              <button
                className="btn btn-primary"
                onClick={() => confirm.mutate()}
                disabled={
                  confirm.isPending ||
                  (askVersion && !versionValid) ||
                  (!!impactMeta && impactMeta.bug_count > 0 && toVersion(rrVersion) === null)
                }
              >
                {confirm.isPending ? 'Generazione…' : delivery.inFolder ? 'Genera e salva' : 'Genera e scarica'}
              </button>
            </div>
          </div>
        </div>
      )}
      {delivery.dialog}
    </>
  )
}

// Spiegazione, mostrata dalla "i" accanto al pulsante, di come il backend
// compila in automatico il documento (services/document_generator.py): da
// tenere allineata a quel codice.
type DocumentInfo = { intro: string; sections: { title: string; points: string[] }[] }

const REGRESSION_ANALYSIS_INFO: DocumentInfo = {
  intro:
    'Il documento parte dal template ufficiale e viene compilato con i dati del Backlog di questo increment, così come sono dopo l\'ultima sincronizzazione con Jira.',
  sections: [
    {
      title: 'Cover',
      points: [
        'Titolo: "REGRESSION ANALYSIS", ProTube System, codice e nome dell\'increment.',
        'Firmatari: Project Manager, Quality Manager e Development Manager, sempre gli stessi.',
        'Revisione: versione e descrizione inserite nel popup, data di oggi e Project Manager come autore. Il popup propone versione 1 e un testo con il Change Order.',
      ],
    },
    {
      title: 'Foglio "Regression Analysis"',
      points: [
        'Una riga per ogni Story e Bug in scope: prima le Story, poi i Bug, nell\'ordine di priorità del Backlog.',
        'Colonna A: nome del Change Order configurato in questa pagina.',
        'Colonne B e C: ID Jira e tipo (Story o Bug).',
        'Colonna D: per le Story la description di Jira (il summary se è vuota); per i Bug il campo Jira "Change Description", oppure "n.a." se non è compilato.',
        'Colonna E: per le Story la versione di TIH-DI-PTBSYS indicata nel popup e, sotto, quella di TIH-UN-PTBSYS se la Story è figlia (Epic padre) di una User Need nuova dell\'increment, cioè un Epic con Epic Category "UN" e la fix version dell\'increment, letto da Jira. Per i Bug "n.a.".',
        'Colonna F: sempre "No Impact".',
        'Colonna H: "No Impact" per le Story; per i Bug TIH-RR-PTBSYS.<versione>, con la versione del Release Report chiesta nel popup (obbligatoria se ci sono Bug).',
        'Colonna K: per le Story il campo Jira "Manual P/N" (codice del manuale impattato); "No Impact" sui Bug e sulle Story senza manuale impattato (campo vuoto o "None"). Il campo arriva con la sincronizzazione del Backlog.',
        'Le altre colonne restano vuote. Le righe di esempio del template vengono eliminate.',
      ],
    },
    {
      title: 'Numero di documento e nome del file',
      points: [
        'TIH-REA-PTBSYS-<anno>-<codice del Change Order>.<versione>, ad esempio TIH-REA-PTBSYS-2026-0129.1 per CO2026-0129. Compare anche nell\'intestazione di stampa.',
        'Se il nome del Change Order non è nel formato CO<anno>-<codice>, viene usato il codice dell\'increment.',
      ],
    },
  ],
}

const RELEASE_REPORT_INFO: DocumentInfo = {
  intro:
    'Il documento parte dal template ufficiale, che contiene lo storico degli increment precedenti, e viene compilato con i dati del Backlog di questo increment, così come sono dopo l\'ultima sincronizzazione con Jira.',
  sections: [
    {
      title: 'Cover',
      points: [
        'Titolo: "RELEASE REPORT", ProTube System, codice dell\'increment.',
        'Revision history: viene aggiunta una riga in fondo con versione e descrizione inserite nel popup e il Project Manager come autore.',
        'Il popup chiede sempre la versione (campo vuoto, obbligatorio) e suggerisce la successiva all\'ultima generata da qui con un qualunque increment; propone l\'ultima descrizione usata. La prima volta li prende dall\'ultima riga del template.',
      ],
    },
    {
      title: 'Foglio "Release Report": Bug',
      points: [
        'Una riga per ogni Bug in scope, nell\'ordine di priorità del Backlog. Le Story non hanno una riga propria.',
        'Colonne A-C: "Bug", ID Jira, summary.',
        'Colonna D: campo Jira "Problem Cause". Colonna E: campo Jira "Change Description". Se sono vuoti viene scritto "n.a.".',
        'Colonna F: components. Colonna G: "Version: <codice dell\'increment>, Labels: <label del Bug>".',
        'Colonne H e I: "n.a.".',
      ],
    },
    {
      title: 'Foglio "Release Report": Task',
      points: [
        'Dopo i Bug, una riga per ogni Task collegato con il link Jira "is implemented by" a una Story o a un Bug in scope: gli stessi Task della tabella in fondo a questa pagina.',
        'Colonne A-C: "Task", ID Jira, summary. Colonne D, E e H: "n.a.".',
        'Colonna F: components del Task. Colonna G: "Version: <fix version del Task>, Labels: <label del Task>".',
        'Colonna I: ID della Story o del Bug che il Task implementa.',
      ],
    },
    {
      title: 'Numero di documento e nome del file',
      points: [
        'Il file si chiama sempre TIH-RR-PTBSYS.xlsx. La versione compare solo nel numero di documento (TIH-RR-PTBSYS.<versione>), nel titolo del foglio e nell\'intestazione di stampa.',
      ],
    },
  ],
}

// Da tenere allineata a services/kickoff_presentation.py.
const KICKOFF_PRESENTATION_INFO: DocumentInfo = {
  intro:
    'La presentazione parte dal template ufficiale di Kick-off (MOD-KICK_OFF) e ne riscrive solo le slide che dipendono dall\'increment, con i dati del Backlog così come sono dopo l\'ultima sincronizzazione con Jira. Il testo è in inglese, come il template.',
  sections: [
    {
      title: 'Copertina e Team Members',
      points: [
        'Copertina: codice e nome dell\'increment, data di oggi.',
        'Team Members: in "Project Code for Timesheet" i progetti e i sotto-progetti collegati all\'increment.',
      ],
    },
    {
      title: 'Scope Description',
      points: [
        'Testo discorsivo ricavato dai summary delle Story in scope, escluse quelle con la label "oos": un paragrafo d\'apertura con i macro-argomenti e uno per ogni macro-argomento.',
        'Enhancement: le Story che citano un enhancement nel summary o nella description (es. "ENH 02215") hanno un paragrafo a parte, ognuna col suo riferimento in grassetto.',
        'Tickets / Complaints: i Bug in scope, ognuno col numero del complaint in grassetto (dall\'area Complaints, oppure dal prefisso "[12345]" del summary); i Bug che non sono complaint sono citati con l\'ID Jira.',
      ],
    },
    {
      title: 'Major Requirements',
      points: [
        'Le stesse Story, raggruppate per macro-argomento: i macro-argomenti sono le voci di primo livello dello Scope della Dashboard.',
        'Una Story va nella voce che la cita (ID Jira o numero di enhancement), in quella che si chiama come una sua label, oppure in quella di un\'altra Story con lo stesso Epic. Le altre sono raggruppate per Epic, o finiscono in "Other requirements".',
        'Se non stanno in una slide, l\'elenco continua su altre slide.',
      ],
    },
    {
      title: 'Project Timeline',
      points: [
        'Elenco delle fasi dell\'increment con il mese di scadenza, e grafico con una milestone per fase: conta la data effettiva se c\'è, altrimenti quella pianificata.',
        'Nella barra dell\'increment: lo sviluppo fino al Code Freeze e i progetti collegati che hanno date di inizio e fine, con la parte già trascorsa più scura.',
      ],
    },
    {
      title: 'Slide non modificate',
      points: [
        'Agenda, mercati, vincoli, volumi, product line ed effort restano quelli del template: vanno aggiornati a mano.',
      ],
    },
  ],
}

// Presentazione .pptx: nessun dato da chiedere, si scarica subito.
function PresentationDownloadButton({
  projectId,
  label,
  download,
}: {
  projectId: number
  label: string
  download: () => Promise<{ blob: Blob; filename: string }>
}) {
  const delivery = useReviewDelivery(projectId)
  const run = useMutation({
    mutationFn: async () => delivery.deliver([await download()]),
  })

  return (
    <>
      <button className="btn btn-primary" disabled={run.isPending} onClick={() => run.mutate()}>
        {run.isPending ? 'Generazione…' : `${delivery.inFolder ? '💾 Salva' : '⬇ Scarica'} ${label} (.pptx)`}
      </button>
      {run.isError && (
        <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && run.reset()}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>{label}</h3>
            <div className="error-banner">{(run.error as Error).message}</div>
            <div className="form-actions">
              <button className="btn btn-primary" onClick={() => run.reset()}>
                Chiudi
              </button>
            </div>
          </div>
        </div>
      )}
      {delivery.dialog}
    </>
  )
}

// Release Notice: la mail che annuncia il rilascio. Il popup propone
// componenti (sezione Releases: PN, nome, sigla_versione) e Change Order;
// i link del Service Portal e della Compatibility Matrix cambiano a ogni
// release e si scrivono qui. Si scarica il .docx o si copia il corpo della
// mail (HTML) da incollare in Outlook.
function ReleaseNoticeButton({ projectId }: { projectId: number }) {
  const delivery = useReviewDelivery(projectId)
  const [meta, setMeta] = useState<ReleaseNoticeMeta | null>(null)
  const [components, setComponents] = useState<ReleaseNoticeComponent[]>([])
  const [pnLinks, setPnLinks] = useState<Record<string, string>>({})
  const [changeOrderLabel, setChangeOrderLabel] = useState('')
  const [changeOrderUrl, setChangeOrderUrl] = useState('')
  const [matrixUrl, setMatrixUrl] = useState('')
  const [note, setNote] = useState('')
  const [copied, setCopied] = useState<string | null>(null)
  const templateInput = useRef<HTMLInputElement>(null)

  const prepare = useMutation({
    mutationFn: () => api.documents.releaseNoticeMeta(projectId),
    onSuccess: (data) => {
      setMeta(data)
      setComponents(data.components)
      setPnLinks({})
      setChangeOrderLabel(data.change_order_label ?? '')
      setChangeOrderUrl(data.change_order_url ?? '')
      setMatrixUrl('')
      setNote('')
      setCopied(null)
    },
  })
  const payload = (): ReleaseNoticeRequest => ({
    components,
    pn_links: pnLinks,
    change_order_label: changeOrderLabel || null,
    change_order_url: changeOrderUrl || null,
    compatibility_matrix_url: matrixUrl || null,
    note: note || null,
  })
  const download = useMutation({
    mutationFn: async () => delivery.deliver([await api.documents.releaseNotice(projectId, payload())]),
  })
  const copy = useMutation({
    mutationFn: async () => {
      const result = await api.documents.releaseNoticeHtml(projectId, payload())
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/html': new Blob([result.html], { type: 'text/html' }),
          'text/plain': new Blob([result.text], { type: 'text/plain' }),
        }),
      ])
      return result.subject
    },
    onSuccess: (subject) => setCopied(subject),
  })
  // Template: dopo un caricamento o un ripristino si rileggono oggetto,
  // avvisi e stato del template, senza toccare quanto scritto nel popup.
  const template = useMutation({
    mutationFn: async (action: { upload: File } | 'reset' | 'download') => {
      if (action === 'download') {
        const file = await api.documents.releaseNoticeTemplate()
        saveBlob(file.blob, file.filename)
        return null
      }
      if (action === 'reset') await api.documents.resetReleaseNoticeTemplate()
      else await api.documents.uploadReleaseNoticeTemplate(action.upload)
      return api.documents.releaseNoticeMeta(projectId)
    },
    onSuccess: (data) => {
      if (data) setMeta(data)
      setCopied(null)
    },
  })
  const close = () => {
    setMeta(null)
    download.reset()
    copy.reset()
    template.reset()
  }
  const pns = [...new Set(components.map((c) => c.pn.trim()).filter(Boolean))]
  const setComponent = (index: number, field: keyof ReleaseNoticeComponent, value: string) =>
    setComponents((list) => list.map((c, i) => (i === index ? { ...c, [field]: value } : c)))
  const busy = download.isPending || copy.isPending || template.isPending
  const error = (prepare.error ?? download.error ?? copy.error ?? template.error) as Error | null

  return (
    <>
      <button className="btn btn-primary" disabled={prepare.isPending} onClick={() => prepare.mutate()}>
        {prepare.isPending ? 'Caricamento…' : '✉ Release Notice'}
      </button>
      {(meta || prepare.isError) && (
        // onMouseDown (non onClick): vedi commento in DocumentDownloadButton.
        <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && (close(), prepare.reset())}>
          <div className="modal" style={{ width: 760 }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>Release Notice</h3>
            {meta && (
              <>
                <p className="muted" style={{ marginTop: 0 }}>
                  Oggetto: <strong>{meta.subject}</strong>. Le novità vengono dallo Scope discorsivo della Dashboard.
                </p>
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    gap: 8,
                    marginBottom: 10,
                    padding: '6px 10px',
                    border: '1px solid var(--border, #ddd)',
                    borderRadius: 6,
                  }}
                >
                  <span>
                    Template:{' '}
                    <strong>
                      {meta.template.custom
                        ? `personalizzato${meta.template.updated_at ? ` (caricato il ${formatDateTime(meta.template.updated_at)})` : ''}`
                        : 'predefinito'}
                    </strong>
                  </span>
                  <span style={{ marginLeft: 'auto', display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <button className="btn" type="button" disabled={busy} onClick={() => template.mutate('download')}>
                      ⬇ Scarica template
                    </button>
                    <button className="btn" type="button" disabled={busy} onClick={() => templateInput.current?.click()}>
                      ⬆ Carica template
                    </button>
                    {meta.template.custom && (
                      <button
                        className="btn"
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          if (window.confirm('Tornare al template predefinito? Quello caricato viene eliminato.')) template.mutate('reset')
                        }}
                      >
                        ↺ Predefinito
                      </button>
                    )}
                  </span>
                  <input
                    ref={templateInput}
                    type="file"
                    accept=".docx"
                    hidden
                    onChange={(e) => {
                      const file = e.target.files?.[0]
                      e.target.value = ''
                      if (file) template.mutate({ upload: file })
                    }}
                  />
                  <details style={{ flexBasis: '100%' }}>
                    <summary className="muted">
                      Come modificarlo: scaricalo, cambialo in Word usando questi segnaposto e ricaricalo
                    </summary>
                    <table style={{ marginTop: 6, fontSize: 13 }}>
                      <tbody>
                        {meta.template.placeholders.map((p) => (
                          <tr key={p.token}>
                            <td style={{ whiteSpace: 'nowrap', verticalAlign: 'top' }}>
                              <code>{p.token}</code>
                            </td>
                            <td>{p.description}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <p className="muted" style={{ margin: '6px 0 0', fontSize: 12 }}>
                      Il resto del documento (testi, colori, font, elenchi) resta com'è nel template; i paragrafi generati
                      da {'{{scope}}'}, {'{{componenti}}'} e {'{{note}}'} prendono font e dimensione del paragrafo del
                      segnaposto. Il template vale per tutti gli increment.
                    </p>
                  </details>
                </div>
                {meta.warnings.length > 0 && (
                  <div style={{ marginBottom: 12, padding: '8px 12px', borderRadius: 6, background: '#fef3c7', color: '#92400e' }}>
                    {meta.warnings.map((w) => (
                      <div key={w}>⚠ {w}</div>
                    ))}
                  </div>
                )}
                <h4 style={{ margin: '8px 0 4px' }}>Componenti</h4>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>PN</th>
                        <th>Componente</th>
                        <th title="In grassetto nella mail">Sigla_versione</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {components.map((c, index) => (
                        <tr key={index}>
                          <td>
                            <input value={c.pn} onChange={(e) => setComponent(index, 'pn', e.target.value)} style={{ width: 120 }} />
                          </td>
                          <td>
                            <input value={c.name} onChange={(e) => setComponent(index, 'name', e.target.value)} style={{ width: '100%' }} />
                          </td>
                          <td>
                            <input value={c.code} onChange={(e) => setComponent(index, 'code', e.target.value)} style={{ width: 200 }} />
                          </td>
                          <td>
                            <button
                              className="link-btn"
                              type="button"
                              title="Togli dalla mail"
                              onClick={() => setComponents((list) => list.filter((_, i) => i !== index))}
                            >
                              ✕
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <button
                  className="link-btn"
                  type="button"
                  onClick={() => setComponents((list) => [...list, { pn: list.at(-1)?.pn ?? '', name: '', code: '' }])}
                >
                  + Aggiungi componente
                </button>
                <p className="muted" style={{ margin: '4px 0 0', fontSize: 12 }}>
                  Modifiche valide solo per questa mail: sigle e fix version si salvano in Releases (o nella tab Components &amp; PN).
                </p>

                <h4 style={{ margin: '14px 0 4px' }}>Link</h4>
                <div style={{ display: 'grid', gridTemplateColumns: 'max-content 1fr', gap: '6px 10px', alignItems: 'center' }}>
                  {pns.map((pn) => (
                    <Fragment key={pn}>
                      <label>Service Portal {pn}</label>
                      <input
                        value={pnLinks[pn] ?? ''}
                        placeholder="https://…"
                        onChange={(e) => setPnLinks((links) => ({ ...links, [pn]: e.target.value }))}
                      />
                    </Fragment>
                  ))}
                  <label>Change Order</label>
                  <span style={{ display: 'flex', gap: 6 }}>
                    <input
                      value={changeOrderLabel}
                      placeholder="CO2026-…"
                      onChange={(e) => setChangeOrderLabel(e.target.value)}
                      style={{ width: 130 }}
                    />
                    <input
                      value={changeOrderUrl}
                      placeholder="https://…"
                      onChange={(e) => setChangeOrderUrl(e.target.value)}
                      style={{ flex: 1 }}
                    />
                  </span>
                  <label>Compatibility Matrix</label>
                  <input value={matrixUrl} placeholder="https://…" onChange={(e) => setMatrixUrl(e.target.value)} />
                </div>

                <h4 style={{ margin: '14px 0 4px' }}>Note (facoltative)</h4>
                <textarea
                  value={note}
                  rows={3}
                  style={{ width: '100%' }}
                  placeholder="Se vuota, la sezione Note non compare"
                  onChange={(e) => setNote(e.target.value)}
                />
                {copied && (
                  <div style={{ marginTop: 10, padding: '8px 12px', borderRadius: 6, background: '#e6f4ea', color: '#1e6b34' }}>
                    ✓ Corpo della mail copiato: incollalo in una nuova mail di Outlook. Oggetto:{' '}
                    <strong>{copied}</strong>{' '}
                    <button className="link-btn" type="button" onClick={() => void navigator.clipboard.writeText(copied)}>
                      copia oggetto
                    </button>
                  </div>
                )}
              </>
            )}
            {error && <div className="error-banner">{error.message}</div>}
            <div className="form-actions">
              <button className="btn" onClick={() => (close(), prepare.reset())} disabled={busy}>
                Chiudi
              </button>
              {meta && (
                <>
                  <button className="btn" onClick={() => copy.mutate()} disabled={busy}>
                    {copy.isPending ? 'Copia…' : '📋 Copia per email'}
                  </button>
                  <button className="btn btn-primary" onClick={() => download.mutate()} disabled={busy}>
                    {download.isPending ? 'Generazione…' : `${delivery.inFolder ? '💾 Salva' : '⬇ Scarica'} .docx`}
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}
      {delivery.dialog}
    </>
  )
}

// "i" accanto a un pulsante di download: apre un popup con la spiegazione.
function DocumentInfoButton({ label, info }: { label: string; info: DocumentInfo }) {
  const [open, setOpen] = useState(false)

  return (
    <>
      <button
        type="button"
        className="info-icon"
        style={{ background: 'none', padding: 0, cursor: 'pointer' }}
        title={`Come viene compilato ${label}`}
        aria-label={`Come viene compilato ${label}`}
        onClick={() => setOpen(true)}
      >
        i
      </button>
      {open && (
        // onMouseDown (non onClick): vedi commento in DocumentDownloadButton.
        <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
          <div className="modal" style={{ width: 620 }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>Come viene compilato {label}</h3>
            <p style={{ marginTop: 0 }}>{info.intro}</p>
            {info.sections.map((section) => (
              <div key={section.title}>
                <strong>{section.title}</strong>
                <ul style={{ marginTop: 4, paddingLeft: 20 }}>
                  {section.points.map((point) => (
                    <li key={point}>{point}</li>
                  ))}
                </ul>
              </div>
            ))}
            <div className="form-actions">
              <button className="btn btn-primary" onClick={() => setOpen(false)}>
                Chiudi
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

// File scelto dall'utente -> base64 (senza il prefisso "data:...;base64,"),
// per mandarlo al backend dentro un JSON.
function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',', 2)[1] ?? '')
    reader.onerror = () => reject(reader.error ?? new Error('Lettura del file non riuscita'))
    reader.readAsDataURL(file)
  })
}

// Documento precedente scelto nel popup: caricato dal disco (b64) oppure un
// file della cartella review (folderFile), letto direttamente dal backend.
type PprUpload = { name: string; b64: string | null; folderFile: string | null; info: PprInspection }

// Tra i documenti della cartella review, quello da proporre: versione piu'
// alta, a parita' il piu' recente (candidates arriva gia' dal piu' recente).
function bestCandidate(candidates: PprCandidate[]): PprUpload | null {
  let best: PprCandidate | null = null
  for (const c of candidates) {
    if (c.info && (best === null || (c.info.last_version ?? 0) > (best.info?.last_version ?? 0))) best = c
  }
  return best?.info ? { name: best.filename, b64: null, folderFile: best.filename, info: best.info } : null
}

// Scelta di un documento PPR precedente (.xlsx): tra quelli della cartella
// review (gia' controllati dal backend) o dal disco; un file dal disco viene
// controllato appena scelto (tipo giusto, ultima versione).
function PprFilePicker({
  docLabel,
  fileName,
  purpose,
  hint,
  upload,
  candidates,
  inspect,
  onLoad,
  onClear,
  showRevision = true,
}: {
  docLabel: string
  fileName: string
  purpose: string
  hint: string
  upload: PprUpload | null
  candidates: PprCandidate[]
  inspect: (fileB64: string) => Promise<PprInspection>
  onLoad: (upload: PprUpload) => void
  onClear: () => void
  // false: ultima versione e descrizione le mostra chi usa il selettore.
  showRevision?: boolean
}) {
  const fileRef = useRef<HTMLInputElement>(null)
  const check = useMutation({
    mutationFn: async (file: File) => {
      const b64 = await fileToBase64(file)
      return { name: file.name, b64, folderFile: null, info: await inspect(b64) }
    },
    onSuccess: onLoad,
  })

  return (
    // Riquadro col tipo di documento ben in vista: i file da caricare si
    // somigliano (TIH-PLANNING-PTBSYS, TIH-EXECUTION-PTBSYS...).
    <div
      className="form-row"
      style={{ border: '1px solid var(--border)', borderRadius: 6, padding: '8px 10px' }}
    >
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
        <span>Ultimo</span>
        <strong
          style={{
            fontSize: 15,
            textTransform: 'uppercase',
            padding: '1px 8px',
            borderRadius: 4,
            background: 'var(--primary)',
            color: '#fff',
          }}
        >
          {docLabel}
        </strong>
        <span className="muted">
          ({fileName}) · {purpose}
        </span>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 13 }}>
        <input
          ref={fileRef}
          type="file"
          accept=".xlsx"
          style={{ display: 'none' }}
          onChange={(e) => {
            const file = e.target.files?.[0]
            e.target.value = ''
            if (file) check.mutate(file)
          }}
        />
        {candidates.length > 0 && (
          <select
            title="Documenti trovati nella cartella review"
            value={upload?.folderFile ?? ''}
            onChange={(e) => {
              const c = candidates.find((x) => x.filename === e.target.value)
              if (c?.info) onLoad({ name: c.filename, b64: null, folderFile: c.filename, info: c.info })
              else onClear()
            }}
          >
            <option value="">{upload && !upload.folderFile ? 'File dal disco' : '— nessuno —'}</option>
            {candidates.map((c) => (
              <option key={c.filename} value={c.filename} disabled={!c.info} title={c.error ?? undefined}>
                {c.filename}
                {c.info ? ` (v${c.info.last_version ?? '—'})` : ' (non valido)'}
              </option>
            ))}
          </select>
        )}
        <button className="btn" type="button" disabled={check.isPending} onClick={() => fileRef.current?.click()}>
          {check.isPending ? 'Controllo…' : candidates.length > 0 ? 'Dal disco…' : upload ? 'Cambia file' : 'Scegli file…'}
        </button>
        {upload ? (
          <>
            {!upload.folderFile && <span>📄 {upload.name}</span>}
            {showRevision && (
              <span className="muted">
                · ultima versione {upload.info.last_version ?? '—'}
                {upload.info.last_description && `: ${upload.info.last_description}`}
              </span>
            )}
            {upload.info.old_template && (
              <span className="muted" style={{ color: '#b45309' }}>
                · vecchio template: presi solo versione e Revision History
              </span>
            )}
            <button className="link-btn" type="button" title="Togli il file" onClick={onClear}>
              ✕
            </button>
          </>
        ) : (
          <span className="muted">{hint}</span>
        )}
      </div>
      {check.isError && (
        <div className="error-banner" style={{ marginTop: 6 }}>
          {(check.error as Error).message}
        </div>
      )}
    </div>
  )
}

// Documento PPR (Planning, Execution, Deployment, Release to Market): si
// caricano l'ultima versione dello stesso documento (Cover e Revision
// History, facoltativa la prima volta) e, tranne che per il Planning,
// l'ultimo documento della fase precedente (fogli delle review precedenti
// e Action Items). Per il Planning anche la sezione "Deliverable Check",
// precompilata dall'ultimo Planning se caricato. Con la cartella review
// dell'increment i documenti precedenti sono proposti da li' e il documento
// generato (con l'elenco .txt) viene salvato li'.
function PprDownloadButton({
  projectId,
  docType,
  label,
  previousLabel,
}: {
  projectId: number
  docType: string
  label: string
  previousLabel: string | null
}) {
  const delivery = useReviewDelivery(projectId)
  const [open, setOpen] = useState(false)
  const [defaultVersion, setDefaultVersion] = useState(1)
  const [version, setVersion] = useState('')
  const [revisionText, setRevisionText] = useState('')
  const [deliverables, setDeliverables] = useState<PprDeliverable[]>([])
  const [defaultDeliverables, setDefaultDeliverables] = useState<PprDeliverable[]>([])
  const [previous, setPrevious] = useState<PprUpload | null>(null)
  const [previousPhase, setPreviousPhase] = useState<PprUpload | null>(null)
  const [previousCandidates, setPreviousCandidates] = useState<PprCandidate[]>([])
  const [phaseCandidates, setPhaseCandidates] = useState<PprCandidate[]>([])
  const isPlanning = docType === 'planning'

  const loadPrevious = (upload: PprUpload, fallbackDeliverables: PprDeliverable[] = defaultDeliverables) => {
    setPrevious(upload)
    setVersion(String((upload.info.last_version ?? 0) + 1))
    setDeliverables(upload.info.deliverables ?? fallbackDeliverables)
  }
  const clearPrevious = () => {
    setPrevious(null)
    setVersion(String(defaultVersion))
    setDeliverables(defaultDeliverables)
  }

  const prepare = useMutation({
    mutationFn: async () => {
      const [meta, prevCandidates, phaseCands] = await Promise.all([
        api.documents.pprMeta(projectId, docType),
        delivery.inFolder ? api.documents.pprCandidates(projectId, docType, 'previous') : [],
        delivery.inFolder && !isPlanning ? api.documents.pprCandidates(projectId, docType, 'previous_phase') : [],
      ])
      return { meta, prevCandidates, phaseCands }
    },
    onSuccess: ({ meta, prevCandidates, phaseCands }) => {
      setDefaultVersion(meta.next_version)
      setVersion(String(meta.next_version))
      setRevisionText(meta.last_revision_text)
      setDeliverables(meta.deliverables)
      setDefaultDeliverables(meta.deliverables)
      setPreviousCandidates(prevCandidates)
      setPhaseCandidates(phaseCands)
      setPrevious(null)
      setPreviousPhase(bestCandidate(phaseCands))
      const best = bestCandidate(prevCandidates)
      if (best) loadPrevious(best, meta.deliverables)
      setGenerated(null)
      setOpen(true)
    },
  })

  // Senza cartella review, tranne che per il Planning, col documento si
  // prepara anche l'elenco dei documenti attesi alla review con i loro owner
  // (.txt). Non lo si scarica in automatico: un secondo download senza clic,
  // a fine generazione, viene bloccato dal browser. Il popup resta aperto col
  // pulsante. Con la cartella review si salvano entrambi li'.
  const [generated, setGenerated] = useState<{
    filename: string
    list: { blob: Blob; filename: string }
  } | null>(null)

  const confirm = useMutation({
    mutationFn: async () => {
      const document = await api.documents.ppr(projectId, docType, {
        version: Number(version) || 1,
        revision_text: revisionText,
        deliverables: isPlanning ? deliverables : null,
        previous_b64: previous?.b64 ?? null,
        previous_phase_b64: previousPhase?.b64 ?? null,
        previous_filename: previous?.folderFile ?? null,
        previous_phase_filename: previousPhase?.folderFile ?? null,
      })
      const list = isPlanning ? null : await api.documents.pprDeliverablesTxt(projectId, docType)
      if (delivery.inFolder) {
        await delivery.deliver(list ? [document, list] : [document])
        return { document, list: null }
      }
      return { document, list }
    },
    onSuccess: ({ document, list }) => {
      if (!delivery.inFolder) saveBlob(document.blob, document.filename)
      if (list) setGenerated({ filename: document.filename, list })
      else setOpen(false)
    },
  })

  const close = () => {
    if (!confirm.isPending) {
      setOpen(false)
      setGenerated(null)
    }
  }

  const updateDeliverable = (row: number, patch: Partial<PprDeliverable>) => {
    setDeliverables((prev) => prev.map((d) => (d.row === row ? { ...d, ...patch } : d)))
  }

  const missingPreviousPhase = previousLabel !== null && previousPhase === null

  return (
    <>
      <button className="btn btn-primary" disabled={prepare.isPending} onClick={() => prepare.mutate()}>
        {prepare.isPending ? 'Preparazione…' : `${delivery.inFolder ? '💾 Salva' : '⬇ Scarica'} ${label} (.xlsx)`}
      </button>
      {prepare.isError && (
        <div className="error-banner" style={{ flexBasis: '100%', marginBottom: 0 }}>
          {(prepare.error as Error).message}
        </div>
      )}
      {open && generated && (
        <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && close()}>
          <div className="modal" style={{ width: 520 }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>{label}</h3>
            <p style={{ marginTop: 0 }}>✓ Scaricato {generated.filename}</p>
            <p className="muted">
              Elenco dei documenti attesi alla review, con l'owner di ciascuno preso dal Task Guideline.
            </p>
            <div className="form-actions">
              <button className="btn" onClick={close}>
                Chiudi
              </button>
              <button
                className="btn btn-primary"
                onClick={() => {
                  saveBlob(generated.list.blob, generated.list.filename)
                  close()
                }}
              >
                ⬇ Scarica {generated.list.filename}
              </button>
            </div>
          </div>
        </div>
      )}
      {open && !generated && (
        // onMouseDown (non onClick): vedi commento in DocumentDownloadButton.
        <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && close()}>
          <div className="modal" style={{ width: 680 }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>Genera {label}</h3>
            <p className="muted" style={{ marginTop: 0 }}>
              Documenti precedenti{delivery.inFolder ? ' (proposti dalla cartella review)' : ' da caricare'}:
            </p>
            <PprFilePicker
              docLabel={pprDocName(label)}
              fileName={pprFileName(label)}
              purpose="firmatari e Revision History"
              hint="Facoltativo: senza, la Revision History parte dalla versione indicata sotto (primo documento di questo tipo)"
              upload={previous}
              candidates={previousCandidates}
              inspect={(b64) => api.documents.pprInspect(projectId, docType, 'previous', b64)}
              onLoad={(upload) => loadPrevious(upload)}
              onClear={clearPrevious}
            />
            {previousLabel && (
              <PprFilePicker
                docLabel={pprDocName(previousLabel)}
                fileName={pprFileName(previousLabel)}
                purpose="fogli delle review precedenti e Action Items"
                hint="Obbligatorio"
                upload={previousPhase}
                candidates={phaseCandidates}
                inspect={(b64) => api.documents.pprInspect(projectId, docType, 'previous_phase', b64)}
                onLoad={setPreviousPhase}
                onClear={() => setPreviousPhase(null)}
              />
            )}
            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
              <div className="form-row" style={{ width: 100 }}>
                <label>Versione</label>
                <input type="number" value={version} onChange={(e) => setVersion(e.target.value)} />
              </div>
              <div className="form-row" style={{ flex: 1, minWidth: 260 }}>
                <label>Descrizione revisione</label>
                <textarea rows={2} value={revisionText} onChange={(e) => setRevisionText(e.target.value)} />
              </div>
            </div>
            {isPlanning && (
              <div className="form-row">
                <label>
                  Deliverable Check (foglio Planning Review)
                  {previous?.info.deliverables && <span className="muted"> · precompilato dall'ultimo Planning</span>}
                </label>
                <div className="table-wrap" style={{ maxHeight: 320, overflowY: 'auto' }}>
                  <table>
                    <thead>
                      <tr>
                        <th style={{ width: 28 }}></th>
                        <th>Documento</th>
                        <th style={{ width: 150 }}>Nome file</th>
                        <th style={{ width: 200 }}>Note</th>
                      </tr>
                    </thead>
                    <tbody>
                      {deliverables.map((d) => (
                        <tr key={d.row}>
                          <td>
                            <input
                              type="checkbox"
                              checked={d.included}
                              onChange={(e) => updateDeliverable(d.row, { included: e.target.checked })}
                            />
                          </td>
                          <td style={{ whiteSpace: 'normal' }}>{d.name}</td>
                          <td>
                            <input
                              value={d.filename}
                              disabled={!d.included}
                              placeholder={d.included ? 'es. FL-UN.1' : 'N/A'}
                              onChange={(e) => updateDeliverable(d.row, { filename: e.target.value })}
                            />
                          </td>
                          <td>
                            <input
                              value={d.notes}
                              onChange={(e) => updateDeliverable(d.row, { notes: e.target.value })}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
            {confirm.isError && <div className="error-banner">{(confirm.error as Error).message}</div>}
            <div className="form-actions">
              <button className="btn" onClick={close} disabled={confirm.isPending}>
                Annulla
              </button>
              <button
                className="btn btn-primary"
                title={missingPreviousPhase ? `Carica prima l'ultimo ${previousLabel}` : undefined}
                onClick={() => confirm.mutate()}
                disabled={confirm.isPending || missingPreviousPhase}
              >
                {confirm.isPending
                  ? 'Generazione… (Excel, qualche secondo)'
                  : delivery.inFolder
                    ? 'Genera e salva'
                    : 'Genera e scarica'}
              </button>
            </div>
          </div>
        </div>
      )}
      {delivery.dialog}
    </>
  )
}

// Esporta Design Input / User Needs: nel popup si indica l'ultima versione
// disponibile del documento (.xlsx), proposta dalla cartella review se c'e',
// il backend vi aggiunge in cima le righe di questo increment e restituisce
// il file aggiornato, scaricato subito; poi un popup riassume cosa e' stato
// aggiunto e quali righe obsolete sono state dichiarate "Removed" nella
// revision history. Le modifiche vanno in una nuova versione oppure, se
// l'ultima e' ancora in draft, in quella: il popup propone la seconda se
// nessun file di quella versione e' "approved" e la sua ultima revisione e'
// di questo increment. `noun` e' come chiamare le righe aggiunte nei
// messaggi ("story", "user need").
function WorkbookExportButton({
  projectId,
  document,
  label,
  fileName,
  intro,
  noun,
  incrementCode,
  exportFile,
}: {
  projectId: number
  document: WorkbookDocument
  label: string
  fileName: string
  intro: string
  noun: string
  incrementCode: string
  exportFile: (file: File, updateDraft: boolean) => Promise<WorkbookExportResult>
}) {
  const delivery = useReviewDelivery(projectId)
  const [open, setOpen] = useState(false)
  const [upload, setUpload] = useState<PprUpload | null>(null)
  const [candidates, setCandidates] = useState<PprCandidate[]>([])
  // Scelta dell'utente; finche' e' null vale la proposta (looksDraft).
  const [draftChoice, setDraftChoice] = useState<boolean | null>(null)
  const chooseUpload = (next: PprUpload | null) => {
    setUpload(next)
    setDraftChoice(null)
  }

  const lastVersion = upload?.info.last_version ?? null
  const approved =
    !!upload &&
    (/approved/i.test(upload.name) ||
      candidates.some((c) => c.info?.last_version === lastVersion && /approved/i.test(c.filename)))
  const looksDraft = !approved && !!upload?.info.last_description?.includes(incrementCode)
  const updateDraft = lastVersion !== null && (draftChoice ?? looksDraft)

  const prepare = useMutation({
    mutationFn: async () => (delivery.inFolder ? api.documents.workbookCandidates(projectId, document) : []),
    onSuccess: (found) => {
      setCandidates(found)
      chooseUpload(bestCandidate(found))
      run.reset()
      setOpen(true)
    },
  })

  const run = useMutation({
    mutationFn: async ({ source, draft }: { source: PprUpload; draft: boolean }) => {
      const file = source.folderFile
        ? await api.reviewFolder.read(projectId, source.folderFile)
        : new File([Uint8Array.from(atob(source.b64 ?? ''), (c) => c.charCodeAt(0))], source.name)
      const result = await exportFile(file, draft)
      // Il file cambia se ha righe nuove o una nuova riga di revisione. Il
      // riepilogo qui sotto dice gia' dov'e' finito: niente popup "Salvato".
      const changed = result.added.length > 0 || result.removed.length > 0
      const saved = changed ? await delivery.deliver([result], { showSaved: false }) : []
      return { ...result, savedAs: saved[0] ?? null }
    },
    onSuccess: () => setOpen(false),
  })
  const changed = run.isSuccess && (run.data.added.length > 0 || run.data.removed.length > 0)
  const close = () => {
    if (!run.isPending) setOpen(false)
  }

  return (
    <>
      <button className="btn btn-primary" onClick={() => prepare.mutate()} disabled={prepare.isPending}>
        {prepare.isPending ? 'Preparazione…' : `📄 Esporta ${label}`}
      </button>
      {/* flexBasis 100%: il messaggio va a capo sotto i pulsanti della sottosezione. */}
      {prepare.isError && (
        <div className="error-banner" style={{ flexBasis: '100%', marginBottom: 0 }}>
          {(prepare.error as Error).message}
        </div>
      )}
      {open && (
        // onMouseDown: vedi DocumentDownloadButton.
        <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && close()}>
          <div className="modal" style={{ width: 680 }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>Esporta {label}</h3>
            <p style={{ marginTop: 0 }}>
              <strong>Carica prima l'ultima versione disponibile del documento</strong>
              {delivery.inFolder ? ' (proposta dalla cartella review)' : ''}: {intro}
            </p>
            <PprFilePicker
              docLabel={label}
              fileName={fileName}
              purpose="a cui aggiungere le righe"
              hint="Obbligatorio: scegli l'ultima versione disponibile"
              upload={upload}
              candidates={candidates}
              inspect={(b64) => api.documents.workbookInspect(projectId, document, b64)}
              onLoad={chooseUpload}
              onClear={() => chooseUpload(null)}
              showRevision={false}
            />
            {candidates
              .filter((c) => c.error)
              .map((c) => (
                <div key={c.filename} className="muted" style={{ color: '#b45309', marginBottom: 8 }}>
                  Non letto, potrebbe essere la versione più recente: {c.filename} ({c.error})
                </div>
              ))}
            {upload && (
              <div className="form-row">
                <label>Ultima version history</label>
                {upload.info.last_version === null ? (
                  <span className="muted">
                    Revision history non riconosciuta nella Cover: versione e revision history saranno da aggiornare a mano.
                  </span>
                ) : (
                  <div className="table-wrap" style={{ maxHeight: 200, overflowY: 'auto' }}>
                    <table>
                      <thead>
                        <tr>
                          <th style={{ width: 70 }}>Version</th>
                          <th style={{ width: 130 }}>Author</th>
                          <th>Change Description</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr>
                          <td>{upload.info.last_version}</td>
                          <td>{upload.info.last_author ?? <span className="muted">—</span>}</td>
                          <td style={{ whiteSpace: 'normal' }}>
                            {upload.info.last_description ?? <span className="muted">—</span>}
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
            {lastVersion !== null && (
              <div className="form-row">
                <label>Dove aggiungere le modifiche</label>
                <label style={{ display: 'flex', gap: 6, fontWeight: 400 }}>
                  <input type="radio" checked={!updateDraft} onChange={() => setDraftChoice(false)} />
                  Nuova versione {lastVersion + 1}, con una nuova riga nella revision history
                </label>
                <label style={{ display: 'flex', gap: 6, fontWeight: 400 }}>
                  <input type="radio" checked={updateDraft} onChange={() => setDraftChoice(true)} />
                  Versione {lastVersion} ancora in draft: resta la {lastVersion} e si aggiorna la sua riga di revision history
                </label>
                {updateDraft && approved && (
                  <span className="muted" style={{ color: '#b45309' }}>
                    Attenzione: la versione {lastVersion} risulta approvata (file "approved").
                  </span>
                )}
              </div>
            )}
            {run.isError && (
              <div className="error-banner">
                Esportazione {label} non riuscita: {(run.error as Error).message}
              </div>
            )}
            <div className="form-actions">
              <button className="btn" onClick={close} disabled={run.isPending}>
                Annulla
              </button>
              <button
                className="btn btn-primary"
                title={upload ? undefined : "Carica prima l'ultima versione del documento"}
                onClick={() => upload && run.mutate({ source: upload, draft: updateDraft })}
                disabled={run.isPending || !upload}
              >
                {run.isPending ? 'Esportazione…' : delivery.inFolder ? 'Esporta e salva' : 'Esporta e scarica'}
              </button>
            </div>
          </div>
        </div>
      )}
      {run.isSuccess && (
        // Riepilogo di cio' che l'esportazione ha fatto, mostrato dopo il
        // salvataggio del file. onMouseDown: vedi DocumentDownloadButton.
        <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && run.reset()}>
          <div className="modal" style={{ width: 640 }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>{label}: riepilogo</h3>
            {changed ? (
              <p style={{ marginTop: 0 }}>
                {run.data.savedAs ? (
                  <>
                    Salvato nella cartella review: <strong>{run.data.savedAs}</strong>{' '}
                    <button className="link-btn" type="button" onClick={() => delivery.open(run.data.savedAs ?? undefined)}>
                      Apri
                    </button>
                    .{' '}
                  </>
                ) : delivery.inFolder ? (
                  <>Non salvato nella cartella review (file già presente, non sovrascritto). </>
                ) : (
                  <>
                    File salvato: <strong>{run.data.filename}</strong>.{' '}
                  </>
                )}
                {run.data.version != null
                  ? run.variables?.draft
                    ? `Versione ${run.data.version} aggiornata, senza crearne una nuova: la sua riga di revision history riporta le modifiche.`
                    : `Documento portato alla versione ${run.data.version}, con la nuova riga nella revision history.`
                  : 'Versione e revision history non aggiornate (Cover non riconosciuta): da fare a mano.'}
              </p>
            ) : (
              <p style={{ marginTop: 0 }}>Nessuna modifica da fare: il file non è stato salvato.</p>
            )}
            <ExportSummaryList title={`Aggiunte in cima al foglio (${noun})`} keys={run.data.added} />
            <ExportSummaryList
              title="Obsolete: scritte come “Removed” nella revision history"
              keys={run.data.removed}
              note="Le righe NON sono state cancellate: sono ancora nel documento, da togliere a mano dopo il controllo."
            />
            <ExportSummaryList
              title="Obsolete già dichiarate “Removed” in una revisione precedente, ma ancora nel documento"
              keys={run.data.stillPresent}
              note="Da togliere a mano."
            />
            {run.data.duplicates.length > 0 && (
              <div style={{ marginTop: 10 }}>
                <strong>Non aggiunte: stesso contenuto già presente con un altro ID ({run.data.duplicates.length})</strong>
                <div>{run.data.duplicates.map((d) => `${d.key} (uguale a ${d.existing})`).join(', ')}</div>
              </div>
            )}
            {run.data.excluded.length > 0 && (
              <div style={{ marginTop: 10 }}>
                <strong>Non aggiunte pur avendo la fix version dell'increment ({run.data.excluded.length})</strong>
                <div>{run.data.excluded.join(', ')}</div>
              </div>
            )}
            {run.data.skipped > 0 && (
              <div className="muted" style={{ marginTop: 10 }}>
                {run.data.skipped} {noun} dell'increment erano già nel documento.
              </div>
            )}
            <div className="form-actions">
              <button className="btn btn-primary" onClick={() => run.reset()}>
                Chiudi
              </button>
            </div>
          </div>
        </div>
      )}
      {delivery.dialog}
    </>
  )
}

// Una voce del riepilogo dell'esportazione: titolo, chiavi Jira e nota.
function ExportSummaryList({ title, keys, note }: { title: string; keys: string[]; note?: string }) {
  if (keys.length === 0) return null
  return (
    <div style={{ marginTop: 10 }}>
      <strong>
        {title} ({keys.length})
      </strong>
      <div>
        {keys.map((key, index) => (
          <Fragment key={key}>
            {index > 0 && ', '}
            {jiraLink(key)}
          </Fragment>
        ))}
      </div>
      {note && <div className="muted">{note}</div>}
    </div>
  )
}

const jiraLink = (key: string) => (
  <a href={`https://inpeco.atlassian.net/browse/${key}`} target="_blank" rel="noreferrer">
    {key}
  </a>
)

// Una voce dell'esito della verifica: titolo e, sotto, l'elenco delle issue.
function RequirementsCheckList({
  title,
  items,
  detail,
}: {
  title: string
  items: RequirementCheckItem[]
  detail?: (item: RequirementCheckItem) => string
}) {
  if (items.length === 0) return null
  return (
    <div style={{ marginTop: 8 }}>
      <strong>
        {title} ({items.length})
      </strong>
      <ul style={{ margin: '4px 0 0', paddingLeft: 20 }}>
        {items.map((item) => (
          <li key={item.key}>
            {jiraLink(item.key)} {item.summary}
            {detail && <span className="muted"> — {detail(item)}</span>}
          </li>
        ))}
      </ul>
    </div>
  )
}

// Verifica Design Input / User Needs: si sceglie il documento (.xlsx, quello
// di partenza o quello appena esportato) e il backend lo confronta con Jira.
// Il documento dovrebbe contenere tutte e sole le issue non obsolete che
// sono in Done oppure hanno la fix version di questo increment (un'issue
// sostituita da un'altra, "is expanded by", resta in Done ma non deve
// esserci). Il file non viene modificato. `noun` e' come chiamare le righe
// nei messaggi ("Story", "User Need").
function RequirementsCheckButton({
  label,
  code,
  noun,
  checkFile,
}: {
  label: string
  code: string
  noun: string
  checkFile: (file: File) => Promise<RequirementsCheck>
}) {
  const fileRef = useRef<HTMLInputElement>(null)
  const run = useMutation({ mutationFn: checkFile })
  const check = run.data

  // Anomalie: tutto tranne le issue di questo increment (fix version) ancora da chiudere.
  const pending = check?.not_done_in_document.filter((i) => i.current_increment) ?? []
  const notDone = check?.not_done_in_document.filter((i) => !i.current_increment) ?? []
  const problems = check
    ? check.missing.length +
      check.obsolete_in_document.length +
      notDone.length +
      check.wrong_category_in_document.length +
      check.unknown_in_document.length +
      check.repeated_in_document.length
    : 0

  return (
    <>
      <button
        className="btn"
        title={`Scegli un documento ${label} (${code}, .xlsx): viene confrontato con le ${noun} su Jira, senza modificarlo`}
        onClick={() => fileRef.current?.click()}
        disabled={run.isPending}
      >
        {run.isPending ? 'Verifica...' : `🔍 Verifica ${label}`}
      </button>
      <input
        ref={fileRef}
        type="file"
        accept=".xlsx"
        style={{ display: 'none' }}
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) run.mutate(file)
        }}
      />
      {run.isError && (
        <div className="error-banner" style={{ flexBasis: '100%', marginBottom: 0 }}>
          Verifica {label} non riuscita: {(run.error as Error).message}
        </div>
      )}
      {check && (
        <div
          className="error-banner"
          style={{
            flexBasis: '100%',
            marginBottom: 0,
            ...(problems === 0 ? { background: '#e9f7ee', color: '#1a9c5c', borderColor: '#b8e3c8' } : {}),
          }}
        >
          <div>
            <strong>
              {problems === 0
                ? `Verifica ${label}: il documento è allineato a Jira.`
                : `Verifica ${label}: ${problems} ${problems === 1 ? 'anomalia' : 'anomalie'} da controllare.`}
            </strong>
          </div>
          <div>
            Nel documento: {check.document_count} {noun}. Su Jira ({check.jira_project}) in Done e valide:{' '}
            {check.jira_valid_count}
            {check.jira_obsolete_count > 0 && `, più ${check.jira_obsolete_count} in Done ma obsolete (sostituite da un'altra)`}
            .
            {pending.length > 0 &&
              ` Il documento ne ha ${pending.length} in più perché hanno la fix version di questo increment e non sono ancora in Done.`}
          </div>
          <RequirementsCheckList
            title="Attese ma mancanti nel documento"
            items={check.missing}
            detail={(i) => (i.current_increment ? `di questo increment, stato ${i.status}` : i.status)}
          />
          <RequirementsCheckList
            title="Nel documento, ma obsolete su Jira: da togliere"
            items={check.obsolete_in_document}
            detail={(i) => (i.expanded_by.length > 0 ? `sostituita da ${i.expanded_by.join(', ')}` : 'Expand Status = INVALID')}
          />
          <RequirementsCheckList
            title="Nel documento, ma non in Done su Jira e senza la fix version di questo increment"
            items={notDone}
            detail={(i) => i.status}
          />
          <RequirementsCheckList
            title={`Nel documento, ma su Jira non sono ${noun}`}
            items={check.wrong_category_in_document}
            detail={(i) => `Epic Category = ${i.category || 'vuota'}, stato ${i.status}`}
          />
          {check.unknown_in_document.length > 0 && (
            <div style={{ marginTop: 8 }}>
              <strong>Nel documento, ma non trovate su Jira:</strong> {check.unknown_in_document.join(', ')}
            </div>
          )}
          {check.repeated_in_document.length > 0 && (
            <div style={{ marginTop: 8 }}>
              <strong>Ripetute nel documento:</strong> {check.repeated_in_document.join(', ')}
            </div>
          )}
          <RequirementsCheckList
            title="Con la fix version di questo increment, non ancora in Done (attese nel documento)"
            items={pending}
            detail={(i) => i.status}
          />
        </div>
      )}
    </>
  )
}

function IncrementRequirementsTable({
  items,
  withDetails,
  withReason,
}: {
  items: IncrementRequirement[]
  withDetails: boolean
  withReason?: boolean
}) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th style={{ width: 110 }}>ID</th>
            <th>Summary</th>
            <th>Stato</th>
            {withDetails && <th>Components</th>}
            {withDetails && <th>Labels</th>}
            {withReason && <th>Motivo</th>}
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.key}>
              <td>{jiraLink(item.key)}</td>
              <td style={{ whiteSpace: 'normal', minWidth: 260 }}>{item.summary}</td>
              <td>{item.status}</td>
              {withDetails && <td style={{ whiteSpace: 'normal' }}>{item.components.join(', ') || '—'}</td>}
              {withDetails && <td style={{ whiteSpace: 'normal' }}>{item.labels.join(', ') || '—'}</td>}
              {withReason && <td>{item.reason}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

const REQUIREMENT_DOCUMENTS: { document: WorkbookDocument; label: string }[] = [
  { document: 'design-input', label: 'Story (Design Input)' },
  { document: 'user-needs', label: 'User Needs' },
]

// Story e User Need create per l'increment, cioe' quelle che l'esportazione
// aggiunge a Design Input e User Needs. Vengono lette da Jira alla prima
// scelta, non all'apertura della pagina: la lettura richiede qualche secondo.
function IncrementRequirementsCard({ projectId, code }: { projectId: number; code: string }) {
  const [document, setDocument] = useState<WorkbookDocument | null>(null)
  const query = useQuery({
    queryKey: ['increment-requirements', projectId, document],
    queryFn: () => api.documents.incrementRequirements(projectId, document as WorkbookDocument),
    enabled: document !== null,
  })
  const data = query.data
  const withDetails = document === 'design-input'

  return (
    <div className="card">
      <h3 style={{ marginTop: 0 }}>Story e User Need dell'increment</h3>
      <p className="muted" style={{ marginTop: 0 }}>
        Da Jira, con le stesse regole dell'esportazione: fix version {code}, in qualunque stato, escluse le obsolete.
      </p>
      <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
        {REQUIREMENT_DOCUMENTS.map((option) => (
          <button
            key={option.document}
            className={document === option.document ? 'btn btn-primary' : 'btn'}
            onClick={() => setDocument(option.document)}
          >
            {option.label}
          </button>
        ))}
        {document && (
          <button className="btn" onClick={() => query.refetch()} disabled={query.isFetching}>
            {query.isFetching ? 'Lettura da Jira...' : '↻ Aggiorna da Jira'}
          </button>
        )}
      </div>
      {query.isError && (
        <div className="error-banner" style={{ marginTop: 12, marginBottom: 0 }}>
          Lettura da Jira non riuscita: {(query.error as Error).message}
        </div>
      )}
      {data && (
        <>
          <div style={{ marginTop: 12, marginBottom: 8 }}>
            <strong>Vanno nel documento ({data.included.length})</strong>
          </div>
          {data.included.length > 0 ? (
            <IncrementRequirementsTable items={data.included} withDetails={withDetails} />
          ) : (
            <div className="muted">Nessuna issue con questa fix version.</div>
          )}
          {data.left_out.length > 0 && (
            <>
              <div style={{ marginTop: 16, marginBottom: 8 }}>
                <strong>Con la stessa fix version, ma lasciate fuori ({data.left_out.length})</strong>
              </div>
              <IncrementRequirementsTable items={data.left_out} withDetails={withDetails} withReason />
            </>
          )}
        </>
      )}
    </div>
  )
}

function parseImplementedBy(json: string | null): ImplementedByTask[] {
  if (!json) return []
  try {
    const parsed = JSON.parse(json)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

const CO_STATUS_KEY = ['change-order-status']

// Avanzamento dell'automazione del CO: lo script nella finestra di Chrome
// scrive passo per passo cosa sta facendo (backend: GET
// /api/change-order/status), qui si vede senza guardare il browser.
// Interroga spesso mentre la finestra e' aperta, di rado altrimenti.
// Status del CO sul portale (es. "02-Draft"), letto senza finestra dal
// backend (services/tools/change_order_status.py). Si aggiorna da solo
// aprendo la pagina se l'ultima lettura ha piu' di STATUS_MAX_AGE_H ore, o
// col pulsante.
const CO_STATUS_MAX_AGE_H = 6

// Prima dell'Execution (01/02, es. "02-Draft") sul CO non si valuta ancora
// l'impatto: i passi 2 e 3 aspettano. Stato non letto = non si blocca.
function coBeforeExecution(status: string | null): boolean {
  if (!status) return false
  const phase = parseInt(status, 10)
  return /draft/i.test(status) || (!Number.isNaN(phase) && phase < 3)
}

function coStatusTone(status: string): string {
  const s = status.toLowerCase()
  if (/clos|complet|done|releas/.test(s)) return 'done'
  if (/cancel|reject/.test(s)) return 'todo'
  if (/draft|new/.test(s)) return 'ready'
  return 'progress'
}

function ChangeOrderPortalStatus({ project }: { project: Project }) {
  const queryClient = useQueryClient()
  const refresh = useMutation({
    mutationFn: () => api.projects.refreshChangeOrderStatus(project.id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['project', project.id] })
      // Valutazioni dei reparti e review, lette insieme allo Status.
      queryClient.invalidateQueries({ queryKey: ['co-details', project.id] })
    },
  })
  const [manual, setManual] = useState(false)
  const autoDone = useRef(false)
  useEffect(() => {
    if (autoDone.current || !project.change_order_url) return
    autoDone.current = true
    const checked = project.co_status_checked_at ? parseBackendDateTime(project.co_status_checked_at).getTime() : 0
    if (Date.now() - checked > CO_STATUS_MAX_AGE_H * 3600_000) refresh.mutate()
  }, [project.change_order_url, project.co_status_checked_at, refresh])

  return (
    <span className="co-portal-status">
      <span className="muted">Stato sul portale:</span>
      {project.co_status ? (
        <span className={`badge ${coStatusTone(project.co_status)}`}>{project.co_status}</span>
      ) : (
        <span className="muted">{refresh.isPending ? '' : 'non letto'}</span>
      )}
      {refresh.isPending ? (
        <span className="muted">lettura dal portale…</span>
      ) : (
        <>
          {project.co_status_checked_at && (
            <span className="muted" style={{ fontSize: 12 }}>
              letto {formatDateTime(project.co_status_checked_at)}
            </span>
          )}
          <button
            className="btn"
            style={{ padding: '2px 10px', fontSize: 12 }}
            title="Rilegge lo stato dal portale dei Change Order (senza aprire finestre, circa 10 secondi)"
            onClick={() => {
              setManual(true)
              refresh.mutate()
            }}
          >
            ⟳ Aggiorna
          </button>
        </>
      )}
      {refresh.isError && manual && <span className="co-portal-error">{(refresh.error as Error).message}</span>}
    </span>
  )
}

function ChangeOrderProgress({ projectId }: { projectId: number }) {
  const queryClient = useQueryClient()
  const { data: status } = useQuery({
    queryKey: CO_STATUS_KEY,
    queryFn: api.projects.changeOrderStatus,
    refetchInterval: (query) => (query.state.data?.running ? 1500 : 10000),
  })
  // Lo script registra sull'increment se l'impatto Software e' dichiarato:
  // a ogni cambio di fase si rilegge l'increment per aggiornare i passi.
  const phase = status?.project_id === projectId ? status.phase : null
  useEffect(() => {
    if (phase) queryClient.invalidateQueries({ queryKey: ['project', projectId] })
  }, [phase, projectId, queryClient])
  if (!status || status.project_id !== projectId || !status.phase) return null

  const title = status.action === 'fill-target' ? `Compilazione target ${status.pn}` : 'Apertura parte Software'
  const failed = status.phase === 'Errore'
  const finished = status.phase === 'Fatto'
  const state = failed ? 'Interrotta' : finished ? 'Completata' : status.running ? 'In corso' : 'Finestra chiusa'
  const stateColor = failed ? '#b91c1c' : finished ? '#15803d' : status.running ? '#1d4ed8' : '#6b7280'
  const total = status.rows_total ?? 0
  const done = status.rows_done ?? 0
  const events = (status.events ?? []).slice(-8)

  return (
    <div className="card" style={{ background: 'var(--bg)', marginTop: 12, marginBottom: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <strong>Automazione CO — {title}</strong>
        <span style={{ fontSize: 12, fontWeight: 600, color: stateColor }}>● {state}</span>
        {status.phase && !failed && !finished && <span className="muted" style={{ fontSize: 12 }}>{status.phase}</span>}
      </div>

      {status.running && status.waiting_user && (
        <div
          style={{
            marginTop: 8,
            padding: '8px 12px',
            borderRadius: 6,
            background: '#fef3c7',
            color: '#78350f',
            fontWeight: 600,
            fontSize: 13,
          }}
        >
          👉 Tocca a te nella finestra di Chrome: {status.message}
        </div>
      )}
      {failed && status.error && <div className="error-banner" style={{ marginTop: 8 }}>{status.error}</div>}

      {total > 0 && (
        <div style={{ marginTop: 10 }}>
          <div style={{ fontSize: 12, marginBottom: 4 }}>
            Righe Data Collection: {done} / {total}
          </div>
          <div style={{ height: 8, borderRadius: 4, background: 'var(--border, #e5e7eb)', overflow: 'hidden' }}>
            <div
              style={{
                width: `${Math.round((done / total) * 100)}%`,
                height: '100%',
                background: finished ? '#15803d' : '#1d4ed8',
                transition: 'width .3s',
              }}
            />
          </div>
        </div>
      )}

      {events.length > 0 && (
        <ol style={{ margin: '10px 0 0', paddingLeft: 0, listStyle: 'none', fontSize: 12 }}>
          {events.map((event, index) => (
            <li
              key={`${event.at}-${index}`}
              className={index === events.length - 1 ? undefined : 'muted'}
              style={{ fontWeight: index === events.length - 1 ? 600 : 400 }}
            >
              <span style={{ fontVariantNumeric: 'tabular-nums' }}>{event.at}</span> — {event.text}
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

// Target Software del Change Order (uno per PN, dalla tab Components & PN)
// con le righe Data Collection da inserire. "Compila nel CO" apre il CO nel
// browser della macchina del backend, crea il target se manca e compila le
// righe mancanti: ogni Save lo preme l'utente.
function ChangeOrderTargets({ projectId, blocked = false }: { projectId: number; blocked?: boolean }) {
  const { data: targets, error } = useQuery({
    queryKey: ['change-order-targets', projectId],
    queryFn: () => api.projects.changeOrderTargets(projectId),
  })
  const queryClient = useQueryClient()
  const fill = useMutation({
    mutationFn: (pn: string) => api.projects.fillChangeOrderTarget(projectId, pn),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: CO_STATUS_KEY }),
  })

  if (error) return <div className="error-banner">{(error as Error).message}</div>
  if (!targets) return null
  if (targets.length === 0) {
    return (
      <p className="muted" style={{ margin: 0, fontSize: 13 }}>
        Nessun PN: aggiungi i componenti rilasciati nella tab Components &amp; PN.
      </p>
    )
  }
  return (
    <div>
      <p className="muted" style={{ marginTop: 0, fontSize: 13 }}>
        Un target per PN, dalla tab Components &amp; PN. "Compila nel CO" apre il CO in una finestra di Chrome, crea il
        target se manca (Change Reason = PN) e compila le righe Data Collection mancanti: ogni Save lo premi tu, un banner
        in cima alla pagina dice cosa controllare. Load Type, Disposition, Backwards Compatible e Specific Impact restano
        ai valori di default.
      </p>
      {fill.isError && <div className="error-banner">{(fill.error as Error).message}</div>}
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Target (Change Reason)</th>
              <th>Bom Level</th>
              <th>Old Code</th>
              <th>New Code</th>
              <th>Code Description</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {targets.map((target, index) =>
              target.rows.map((row, rowIndex) => (
                <tr key={`${target.pn}-${rowIndex}`}>
                  {rowIndex === 0 && (
                    <td rowSpan={target.rows.length} style={{ verticalAlign: 'top' }}>
                      <strong>{target.change_reason}</strong>
                      {index === 0 && <div className="muted" style={{ fontSize: 12 }}>primo target</div>}
                      {target.warnings.map((warning) => (
                        <div key={warning} style={{ fontSize: 11, color: '#b45309' }}>
                          ⚠ {warning}
                        </div>
                      ))}
                    </td>
                  )}
                  <td>{row.bom_level}</td>
                  <td>{row.old_code ?? <span style={{ color: '#b45309' }}>—</span>}</td>
                  <td>{row.new_code}</td>
                  <td>{row.code_description ?? <span style={{ color: '#b45309' }}>—</span>}</td>
                  {rowIndex === 0 && (
                    <td rowSpan={target.rows.length} style={{ verticalAlign: 'top' }}>
                      <button
                        className="btn"
                        disabled={fill.isPending || blocked}
                        title={blocked ? 'Il CO non è ancora in Execution' : undefined}
                        onClick={() => fill.mutate(target.pn)}
                      >
                        Compila nel CO
                      </button>
                    </td>
                  )}
                </tr>
              )),
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}

export function DocumentsPage() {
  const { project } = useProjectContext()
  const queryClient = useQueryClient()
  const reviewFolder = useReviewDelivery(project.id)
  const [folderError, setFolderError] = useState<string | null>(null)
  const [hiddenTypes, setHiddenTypes] = useState<Set<string>>(new Set(DEFAULT_HIDDEN_TYPES))
  // Box di configurazione del Change Order: aperto di default solo se non
  // ancora configurato, altrimenti la pagina mostra solo il nome cliccabile
  // (si riapre col bottone "Modifica").
  const [editingChangeOrder, setEditingChangeOrder] = useState(!project.change_order_url)
  const [coUrl, setCoUrl] = useState(project.change_order_url ?? '')
  const [coLabel, setCoLabel] = useState(project.change_order_label ?? '')

  const { data: items } = useQuery({
    queryKey: ['backlog', project.id],
    queryFn: () => api.backlog.list(project.id),
  })

  const updateProject = useMutation({
    mutationFn: (data: Partial<Project>) => api.projects.update(project.id, data),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['project', project.id] }),
  })

  const coInvolved = project.co_software_involved === true
  const coWaiting = coBeforeExecution(project.co_status)
  const openCoSoftware = useMutation({
    mutationFn: () => api.projects.openChangeOrderSoftware(project.id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: CO_STATUS_KEY }),
  })

  const toggleType = (type: string) => {
    setHiddenTypes((prev) => {
      const next = new Set(prev)
      if (next.has(type)) next.delete(type)
      else next.add(type)
      return next
    })
  }

  const documentItems = (items ?? []).filter((i) => {
    const type = documentType(i)
    return i.in_scope && type && DOCUMENT_TYPES.includes(type) && !hiddenTypes.has(type)
  })

  return (
    <div>
      <div className="card">
        <div className="page-header" style={{ marginBottom: 0 }}>
          <div>
            <h3 style={{ margin: 0 }}>Documents</h3>
            <span className="sub muted">
              Story, Bug e Activity in scope del Backlog, con il parent (Epic) e i Task collegati che li implementano (link
              Jira "is implemented by").
            </span>
          </div>
        </div>
      </div>

      {/* In alto: Status del CO e chi ha gia' valutato / chi manca. */}
      {project.change_order_url && !editingChangeOrder && (
        <ChangeOrderOverview projectId={project.id} status={<ChangeOrderPortalStatus project={project} />} />
      )}

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Change Order</h3>
        <ol className="co-steps">
          <li className={project.change_order_url && !editingChangeOrder ? 'co-step done' : 'co-step current'}>
            <div className="co-step-title">Collega il Change Order</div>
            {!editingChangeOrder && project.change_order_url ? (
              <div className="co-step-body">
                <a href={project.change_order_url} target="_blank" rel="noreferrer" className="btn btn-primary">
                  {project.change_order_label || project.change_order_url}
                </a>
                <button
                  className="btn"
                  onClick={() => {
                    setCoUrl(project.change_order_url ?? '')
                    setCoLabel(project.change_order_label ?? '')
                    setEditingChangeOrder(true)
                  }}
                >
                  Modifica
                </button>
              </div>
            ) : (
              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
                <div className="form-row" style={{ marginBottom: 0, minWidth: 260, flex: 1 }}>
                  <label>URL Change Order</label>
                  <input placeholder="https://..." value={coUrl} onChange={(e) => setCoUrl(e.target.value)} />
                </div>
                <div className="form-row" style={{ marginBottom: 0, minWidth: 200, flex: 1 }}>
                  <label>Nome Change Order</label>
                  <input placeholder="es. CO2026-0123" value={coLabel} onChange={(e) => setCoLabel(e.target.value)} />
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  {project.change_order_url && (
                    <button className="btn" onClick={() => setEditingChangeOrder(false)} disabled={updateProject.isPending}>
                      Annulla
                    </button>
                  )}
                  <button
                    className="btn btn-primary"
                    disabled={!coUrl.trim() || updateProject.isPending}
                    onClick={() =>
                      updateProject.mutate(
                        {
                          change_order_url: coUrl.trim() || null,
                          change_order_label: coLabel.trim() || null,
                          // Altro CO: l'impatto Software va riverificato.
                          ...(coUrl.trim() !== (project.change_order_url ?? '')
                            ? { co_software_involved: null, co_status: null, co_status_checked_at: null }
                            : {}),
                        },
                        { onSuccess: () => setEditingChangeOrder(false) },
                      )
                    }
                  >
                    {updateProject.isPending ? 'Salvataggio…' : 'Salva'}
                  </button>
                </div>
              </div>
            )}
          </li>

          <li
            className={
              !project.change_order_url || coWaiting ? 'co-step' : coInvolved ? 'co-step done' : 'co-step current'
            }
          >
            <div className="co-step-title">Dichiara l'impatto Software (Involved)</div>
            {project.change_order_url && coWaiting && (
              <p className="co-step-warning">
                Il CO è in <strong>{project.co_status}</strong>: la valutazione d'impatto si fa quando passa in
                Execution. Aggiorna lo stato dal passo 1 quando è stato avanzato.
              </p>
            )}
            {project.change_order_url && (
              <>
                <p className="muted co-step-help">
                  {coInvolved
                    ? 'Impatto già dichiarato. "Apri parte Software" apre il dettaglio della riga Software (Department Targets e Data Collection) per controllare o correggere a mano.'
                    : 'Su un CO nuovo il team Software deve prima dichiararsi Involved: il pulsante apre il CO in una finestra di Chrome e clicca "Software" nel pannello; nel popup scegli Involved e salva. Senza questo passo la compilazione dei target non parte.'}
                  {project.co_software_involved === false &&
                    ' L’ultima apertura del CO ha trovato l’impatto ancora da dichiarare.'}
                </p>
                <div className="co-step-body">
                  <button
                    className={coInvolved || coWaiting ? 'btn' : 'btn btn-primary'}
                    disabled={openCoSoftware.isPending || coWaiting}
                    onClick={() => openCoSoftware.mutate()}
                    title="La prima volta va fatto il login Microsoft nella finestra di Chrome"
                  >
                    {openCoSoftware.isPending ? 'Apertura…' : coInvolved ? 'Apri parte Software' : 'Imposta impatto Software'}
                  </button>
                  <label className="co-step-check" title="Si aggiorna anche da solo quando l'automazione apre il CO">
                    <input
                      type="checkbox"
                      checked={coInvolved}
                      disabled={updateProject.isPending || coWaiting}
                      onChange={(e) => updateProject.mutate({ co_software_involved: e.target.checked })}
                    />
                    Impatto dichiarato
                  </label>
                </div>
              </>
            )}
          </li>

          <li className={!project.change_order_url || coWaiting ? 'co-step' : coInvolved ? 'co-step current' : 'co-step'}>
            <div className="co-step-title">Compila i target per PN</div>
            {project.change_order_url && !editingChangeOrder && (
              <>
                {coWaiting ? (
                  <p className="co-step-warning">
                    La data collection si fa dopo la valutazione d'impatto, con il CO in Execution.
                  </p>
                ) : (
                  !coInvolved && (
                    <p className="co-step-warning">Prima completa il passo 2: senza impatto dichiarato la compilazione si ferma.</p>
                  )
                )}
                <ChangeOrderTargets projectId={project.id} blocked={coWaiting} />
              </>
            )}
          </li>
        </ol>
        {updateProject.isError && <div className="error-banner">{(updateProject.error as Error).message}</div>}
        {openCoSoftware.isError && <div className="error-banner">{(openCoSoftware.error as Error).message}</div>}
        {project.change_order_url && <ChangeOrderProgress projectId={project.id} />}
      </div>

      {/* Dove finiscono i documenti generati qui sotto (vedi useReviewDelivery). */}
      <div className="card" style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', fontSize: 13 }}>
        <strong>Cartella review</strong>
        {reviewFolder.inFolder ? (
          <>
            <span className="muted" style={{ wordBreak: 'break-all' }}>
              {reviewFolder.folder?.folder}
            </span>
            <button
              className="btn"
              onClick={() => {
                setFolderError(null)
                api.reviewFolder.open(project.id).catch((e: Error) => setFolderError(e.message))
              }}
            >
              📂 Apri cartella
            </button>
            <span className="muted">
              I documenti generati vengono salvati qui; i PPR precedenti sono proposti da qui.
            </span>
          </>
        ) : (
          <span className="muted">
            {reviewFolder.folder?.folder
              ? `La cartella non esiste: ${reviewFolder.folder.folder}.`
              : 'Non impostata (Modifica increment).'}{' '}
            I documenti generati vengono scaricati nel browser.
          </span>
        )}
        {folderError && (
          <div className="error-banner" style={{ flexBasis: '100%', marginBottom: 0 }}>
            {folderError}
          </div>
        )}
      </div>

      {PPR_TYPES.map(({ docType, label }, index) => (
        <div className="card" key={docType}>
          <h3 style={{ marginTop: 0 }}>{label}</h3>
          <p className="muted" style={{ marginTop: 0 }}>
            {index === 0
              ? "Documento di review dal template MOD-PPR: Cover e Revision History proseguono dall'ultimo Planning caricato, il foglio Planning Review è nuovo, col Deliverable Check compilato dal popup."
              : `Documento di review dal template MOD-PPR: Cover e Revision History proseguono dall'ultimo ${label} caricato, il foglio ${label} è nuovo, mentre ${PPR_TYPES.slice(0, index)
                  .map((t) => t.label)
                  .join(', ')} e Action Items vengono dall'ultimo ${PPR_TYPES[index - 1].label}.`}
          </p>
          <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
            <PprDownloadButton
              projectId={project.id}
              docType={docType}
              label={label}
              previousLabel={index > 0 ? PPR_TYPES[index - 1].label : null}
            />
            {docType === 'planning' && (
              <>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <PresentationDownloadButton
                    projectId={project.id}
                    label="presentazione Kick-off"
                    download={() => api.documents.kickoffPresentation(project.id)}
                  />
                  <DocumentInfoButton label="la presentazione Kick-off" info={KICKOFF_PRESENTATION_INFO} />
                </span>
                <WorkbookExportButton
                  projectId={project.id}
                  document="design-input"
                  label="Design Input"
                  fileName="TIH-DI-PTBSYS.xlsx"
                  noun="story"
                  intro={`le Story di questo increment (lette da Jira: fix version ${project.code}, anche non ancora in Done, escluse le obsolete) vengono aggiunte in cima al foglio "Design Input - Stories", con "Increment ${project.code}" nella colonna Notes.`}
                  incrementCode={project.code}
                  exportFile={(file, draft) => api.documents.designInput(project.id, file, draft)}
                />
                <WorkbookExportButton
                  projectId={project.id}
                  document="user-needs"
                  label="User Needs"
                  fileName="TIH-UN-PTBSYS.xlsx"
                  noun="user need"
                  intro={`le User Need di questo increment (lette da Jira: Epic con Epic Category "UN" e fix version ${project.code}, anche non ancora in Done, escluse le obsolete) vengono aggiunte in cima al foglio "User Needs", con "Increment ${project.code}" nella colonna Notes.`}
                  incrementCode={project.code}
                  exportFile={(file, draft) => api.documents.userNeeds(project.id, file, draft)}
                />
                <RequirementsCheckButton
                  label="Design Input"
                  code="TIH-DI"
                  noun="Story"
                  checkFile={(file) => api.documents.designInputCheck(project.id, file)}
                />
                <RequirementsCheckButton
                  label="User Needs"
                  code="TIH-UN"
                  noun="User Need"
                  checkFile={(file) => api.documents.userNeedsCheck(project.id, file)}
                />
              </>
            )}
            {/* Regression Analysis e Release Report: compilano Cover e foglio
                dati dei template Excel ufficiali con i dati dell'increment. */}
            {docType === 'deployment' && (
              <>
                {/* Pulsante e "i" in un unico blocco: non si separano quando la riga va a capo. */}
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <DocumentDownloadButton
                    projectId={project.id}
                    label="Regression Analysis"
                    loadMeta={() => api.documents.regressionAnalysisMeta(project.id)}
                    download={(version, revisionText, impact) =>
                      api.documents.regressionAnalysis(project.id, version, revisionText, impact)
                    }
                  />
                  <DocumentInfoButton label="Regression Analysis" info={REGRESSION_ANALYSIS_INFO} />
                </span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <DocumentDownloadButton
                    projectId={project.id}
                    label="Release Report"
                    loadMeta={() => api.documents.releaseReportMeta(project.id)}
                    askVersion
                    download={(version, revisionText) => api.documents.releaseReport(project.id, version, revisionText)}
                  />
                  <DocumentInfoButton label="Release Report" info={RELEASE_REPORT_INFO} />
                </span>
              </>
            )}
            {docType === 'release-to-market' && <ReleaseNoticeButton projectId={project.id} />}
          </div>
          <ReviewDeliverablesSection docType={docType} />
        </div>
      ))}

      <IncrementRequirementsCard projectId={project.id} code={project.code} />

      <div className="card">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12, fontSize: 13 }}>
          <span className="muted">Tipo:</span>
          {DOCUMENT_TYPES.map((type) => (
            <label key={type} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <input type="checkbox" checked={!hiddenTypes.has(type)} onChange={() => toggleType(type)} />
              {type}
            </label>
          ))}
        </div>

        <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th style={{ width: 110 }}>ID</th>
              <th>Summary</th>
              <th>Tipo</th>
              <th>Stato</th>
              <th style={{ width: 140 }}>Parent</th>
              <th style={{ width: 110 }}>Task</th>
              <th>Task Summary</th>
              <th style={{ width: 120 }}>Fix Version</th>
            </tr>
          </thead>
          <tbody>
            {documentItems.map((item) => {
              const tasks = parseImplementedBy(item.implemented_by_json)
              const rowCount = Math.max(1, tasks.length)
              return (
                <Fragment key={item.id}>
                  {Array.from({ length: rowCount }).map((_, idx) => {
                    const task = tasks[idx]
                    return (
                      <tr key={`${item.id}-${idx}`}>
                        {idx === 0 && (
                          <>
                            <td rowSpan={rowCount}>
                              <a
                                href={`https://inpeco.atlassian.net/browse/${item.jira_key}`}
                                target="_blank"
                                rel="noreferrer"
                              >
                                {item.jira_key}
                              </a>
                            </td>
                            <td rowSpan={rowCount} style={{ whiteSpace: 'normal', minWidth: 260 }}>
                              {item.summary ?? <span className="muted">—</span>}
                            </td>
                            <td rowSpan={rowCount}>{item.issue_type}</td>
                            <td rowSpan={rowCount}>
                              <StatusBadge status={item.status} jiraStatus={item.jira_status} />
                            </td>
                            <td rowSpan={rowCount}>
                              {item.parent_key ? (
                                <a
                                  href={`https://inpeco.atlassian.net/browse/${item.parent_key}`}
                                  target="_blank"
                                  rel="noreferrer"
                                  title={item.parent_summary ?? undefined}
                                >
                                  {item.parent_key}
                                </a>
                              ) : (
                                <span className="muted">—</span>
                              )}
                            </td>
                          </>
                        )}
                        <td>
                          {task ? (
                            <a href={`https://inpeco.atlassian.net/browse/${task.key}`} target="_blank" rel="noreferrer">
                              {task.key}
                            </a>
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </td>
                        <td style={{ whiteSpace: 'normal', minWidth: 220 }}>
                          {task ? task.summary ?? <span className="muted">—</span> : <span className="muted">—</span>}
                        </td>
                        <td>{task ? task.fix_version ?? <span className="muted">—</span> : <span className="muted">—</span>}</td>
                      </tr>
                    )
                  })}
                </Fragment>
              )
            })}
            {documentItems.length === 0 && (
              <tr>
                <td colSpan={8} className="muted">
                  Nessun item in scope trovato (o nascosto dal filtro tipo).
                </td>
              </tr>
            )}
          </tbody>
        </table>
        </div>
      </div>
    </div>
  )
}
