import type { FirmCaseloadData, FirmDashboardData } from '../../lib/firmApi'
import type { CaseloadStatus, FirmAbilities, FirmTabKey } from '../../lib/firmDashboard'

export type PeopleFilter = 'all' | 'attorneys' | 'staff'

/** What every Firm Dashboard tab receives from the screen. */
export type FirmTabProps = {
  data: FirmDashboardData
  caseload: FirmCaseloadData | null
  abilities: FirmAbilities
  canSeeTab: (tab: FirmTabKey) => boolean
  goToTab: (tab: FirmTabKey, opts?: { people?: PeopleFilter; status?: CaseloadStatus; member?: string }) => void
  /** Reload the firm summary (and caseload); resolves when done. */
  refresh: () => Promise<void>
}
