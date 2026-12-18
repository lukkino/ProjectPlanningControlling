import { useEffect, useState } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { useAuth } from './components/authContext'
import { DocumentTitle } from './components/DocumentTitle'
import { Sidebar } from './components/Sidebar'
import { TopBar } from './components/TopBar'
import { BacklogPage } from './pages/BacklogPage'
import { ChangelogPage } from './pages/ChangelogPage'
import { ComplaintsKpiPage } from './pages/ComplaintsKpiPage'
import { ComplaintsMismatchPage } from './pages/ComplaintsMismatchPage'
import { ComplaintsLayout } from './pages/ComplaintsLayout'
import { ComplaintsPage } from './pages/ComplaintsPage'
import { ConfigurationPage } from './pages/ConfigurationPage'
import { DashboardPage } from './pages/DashboardPage'
import { DocumentsPage } from './pages/DocumentsPage'
import { ForecastingPage } from './pages/ForecastingPage'
import { IncrementComponentsPage } from './pages/IncrementComponentsPage'
import { IncrementDetailPage } from './pages/IncrementDetailPage'
import { IncrementSummaryPage } from './pages/IncrementSummaryPage'
import { IncrementWrikePage } from './pages/IncrementWrikePage'
import { IncrementsPage } from './pages/IncrementsPage'
import { MonteCarloPage } from './pages/MonteCarloPage'
import { OverviewDashboardPage } from './pages/OverviewDashboardPage'
import { ProjectIncrementLinkPage } from './pages/ProjectIncrementLinkPage'
import { ProjectLayout } from './pages/ProjectLayout'
import { ProjectsDashboardPage } from './pages/ProjectsDashboardPage'
import { ProjectsListPage } from './pages/ProjectsListPage'
import { ReleasesPage } from './pages/ReleasesPage'
import { ToolsPage } from './pages/ToolsPage'
import { UsersPage } from './pages/UsersPage'
import { CertificationTicketsPage } from './pages/tools/CertificationTicketsPage'
import { CvePage } from './pages/tools/CvePage'
import { BugsPage } from './pages/tools/BugsPage'
import { CapacityPlannerPage } from './pages/tools/CapacityPlannerPage'
import { CommercialCodingPage } from './pages/tools/CommercialCodingPage'
import { EnhancementsPage } from './pages/tools/EnhancementsPage'
import { PurchaseRequisitionsPage } from './pages/tools/PurchaseRequisitionsPage'
import { ShippingToolPage } from './pages/tools/ShippingToolPage'
import { TimesheetsPage } from './pages/tools/TimesheetsPage'
import { WelcomePage } from './pages/WelcomePage'
import { WorkloadPage } from './pages/WorkloadPage'

const WIDE_PAGE_SUFFIXES = ['/backlog', '/forecasting', '/montecarlo', '/documents', '/projects-dashboard', '/dashboard', '/tools/complaints', '/tools/complaints/kpi', '/tools/complaints/disallineamenti', '/releases', '/tools/spedizioni', '/tools/certificazioni', '/tools/cve', '/tools/bugs', '/tools/commercial-coding', '/tools/enhancements', '/tools/rda', '/tools/capacity-planner', '/tools/timesheet', '/workload']

export default function App() {
  const location = useLocation()
  const { can } = useAuth()
  const isWide =
    WIDE_PAGE_SUFFIXES.some((suffix) => location.pathname.endsWith(suffix)) ||
    // Pagina di dettaglio di un progetto (non la lista /increments): la
    // tabella dello Storico progetto ha bisogno di spazio per non dover
    // scorrere.
    /^\/increments\/\d+(\/project)?$/.test(location.pathname) ||
    // Dashboard dell'increment (rotta index del progetto): la tabella delle
    // fasi, con date, scostamento e note, ha bisogno di tutta la larghezza.
    /^\/projects\/\d+\/?$/.test(location.pathname)

  // Sidebar chiusa per liberare spazio, ricordato in questo browser.
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try {
      return localStorage.getItem('sidebar-collapsed') === '1'
    } catch {
      return false
    }
  })
  useEffect(() => {
    try {
      localStorage.setItem('sidebar-collapsed', sidebarCollapsed ? '1' : '0')
    } catch {
      // solo una comodita' per-browser
    }
    // Le pagine che misurano la larghezza (tabelle, grafici) si riadattano.
    window.dispatchEvent(new Event('resize'))
  }, [sidebarCollapsed])

  return (
    <div className={sidebarCollapsed ? 'app-shell app-shell--collapsed' : 'app-shell'}>
      <DocumentTitle />
      {sidebarCollapsed ? (
        <aside className="sidebar sidebar--collapsed">
          <button
            type="button"
            className="sidebar-toggle"
            onClick={() => setSidebarCollapsed(false)}
            title="Apri la barra laterale"
            aria-label="Apri la barra laterale"
          >
            »
          </button>
        </aside>
      ) : (
        <Sidebar onCollapse={() => setSidebarCollapsed(true)} />
      )}
      <div className="main-column">
        <TopBar />
        <main className={isWide ? 'main-content main-content--wide' : 'main-content'}>
        {!can('editor') && (
          <div className="readonly-banner">
            👁 Accesso in sola lettura (ruolo Viewer): puoi consultare tutto e generare documenti, ma non modificare i dati.
          </div>
        )}
        <Routes>
          <Route path="/" element={<WelcomePage />} />
          <Route path="/dashboard" element={<OverviewDashboardPage />} />
          <Route path="/tools/complaints" element={<ComplaintsLayout />}>
            <Route index element={<ComplaintsPage />} />
            <Route path="kpi" element={<ComplaintsKpiPage />} />
            <Route path="disallineamenti" element={<ComplaintsMismatchPage />} />
          </Route>
          {/* Indirizzi di prima che Complaints passasse nei Tools (segnalibri). */}
          <Route path="/complaints" element={<Navigate to="/tools/complaints" replace />} />
          <Route path="/complaints/kpi" element={<Navigate to="/tools/complaints/kpi" replace />} />
          <Route
            path="/complaints/disallineamenti"
            element={<Navigate to="/tools/complaints/disallineamenti" replace />}
          />
          <Route path="/releases" element={<ReleasesPage />} />
          <Route path="/workload" element={<WorkloadPage />} />
          <Route path="/settings" element={can('editor') ? <ConfigurationPage /> : <Navigate to="/" replace />} />
          <Route path="/users" element={can('admin') ? <UsersPage /> : <Navigate to="/" replace />} />
          <Route path="/projects-dashboard" element={<ProjectsDashboardPage />} />
          <Route path="/increments" element={<IncrementsPage />} />
          <Route path="/projects" element={<ProjectsListPage />} />
          <Route path="/tools" element={<ToolsPage />} />
          <Route path="/changelog" element={<ChangelogPage />} />
          <Route path="/tools/spedizioni" element={<ShippingToolPage />} />
          <Route path="/tools/certificazioni" element={<CertificationTicketsPage />} />
          <Route path="/tools/cve" element={<CvePage />} />
          <Route path="/tools/bugs" element={<BugsPage />} />
          <Route path="/tools/commercial-coding" element={<CommercialCodingPage />} />
          <Route path="/tools/enhancements" element={<EnhancementsPage />} />
          <Route path="/tools/rda" element={<PurchaseRequisitionsPage />} />
          <Route path="/tools/capacity-planner" element={<CapacityPlannerPage />} />
          <Route path="/tools/timesheet" element={<TimesheetsPage />} />
          <Route path="/increments/:incrementId" element={<IncrementDetailPage />}>
            <Route index element={<IncrementSummaryPage />} />
            <Route path="project" element={<IncrementWrikePage />} />
          </Route>
          <Route path="/projects/:projectId" element={<ProjectLayout />}>
            <Route index element={<DashboardPage />} />
            <Route path="backlog" element={<BacklogPage />} />
            <Route path="snapshots" element={<Navigate to=".." relative="path" replace />} />
            <Route path="forecasting" element={<ForecastingPage />} />
            <Route path="montecarlo" element={<MonteCarloPage />} />
            <Route path="documents" element={<DocumentsPage />} />
            <Route path="progetti" element={<ProjectIncrementLinkPage />} />
            <Route path="components" element={<IncrementComponentsPage />} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        </main>
      </div>
    </div>
  )
}
