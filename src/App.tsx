import { useCurrentPerson } from './lib/currentPerson';
import { ManagerApp } from './manager/ManagerApp';
import { EmployeeApp } from './employee/EmployeeApp';
import { Spinner, EmptyState } from './components/ui/bits';
import { errorMessage } from './api/client';
import { AlertTriangle, Users } from 'lucide-react';

/** Chooses the Manager or Employee app from the "View as" person. */
export function App() {
  const { me, loading, error, isManagerApp } = useCurrentPerson();
  if (loading) return <Spinner />;
  if (error)
    return (
      <EmptyState
        icon={AlertTriangle}
        title="Can't reach the API"
        subtitle={`${errorMessage(error)}. Is "npm run dev" running and the database set up (npm run db:push && npm run db:seed)?`}
      />
    );
  if (!me) return <EmptyState icon={Users} title="No people yet" subtitle='Run "npm run db:seed" to load demo data.' />;
  return isManagerApp ? <ManagerApp /> : <EmployeeApp />;
}
