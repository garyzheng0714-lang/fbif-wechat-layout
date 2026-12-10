import type { AdminSection } from '../app/nav'
import { AccessPage } from './AccessPage'
import { AssetsPage } from './AssetsPage'
import { AssignmentsPage } from './AssignmentsPage'
import { DeliveryPage } from './DeliveryPage'
import { FailedJobsPage } from './FailedJobsPage'
import { RulesPage } from './RulesPage'
import './admin.css'

export function AdminPage({ section }: { section: AdminSection }) {
  switch (section) {
    case 'assignments':
      return <AssignmentsPage />
    case 'rules':
      return <RulesPage />
    case 'assets':
      return <AssetsPage />
    case 'delivery':
      return <DeliveryPage />
    case 'failed-jobs':
      return <FailedJobsPage />
    case 'access':
      return <AccessPage />
  }
}
