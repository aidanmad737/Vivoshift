import { useNavigate } from 'react-router-dom';
import { Eye } from 'lucide-react';
import { useCurrentPerson } from '../../lib/currentPerson';
import './shell.css';

/** Blue banner shown while a manager previews the Employee app as themselves. */
export function EmployeeViewBanner() {
  const { employeeView, setEmployeeView } = useCurrentPerson();
  const navigate = useNavigate();
  if (!employeeView) return null;
  return (
    <div className="sh-ev-banner" role="status">
      <Eye size={20} style={{ flexShrink: 0 }} />
      <div className="sh-ev-text">
        <div className="sh-ev-title">Viewing as Employee</div>
        <div className="sh-ev-sub">This is a preview of the employee experience.</div>
      </div>
      <button
        type="button"
        className="btn sh-ev-exit"
        onClick={() => {
          setEmployeeView(false);
          navigate('/');
        }}
      >
        Exit Employee View
      </button>
    </div>
  );
}
