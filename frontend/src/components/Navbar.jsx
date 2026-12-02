import { Link, NavLink, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useSocket } from '../context/SocketContext';

const SOCKET_STATUS_STYLES = {
  connected: { label: 'Live', dot: 'bg-emerald-500', text: 'text-emerald-700 bg-emerald-50 border-emerald-200' },
  connecting: { label: 'Connecting', dot: 'bg-amber-500', text: 'text-amber-700 bg-amber-50 border-amber-200' },
  reconnecting: { label: 'Reconnecting', dot: 'bg-amber-500', text: 'text-amber-700 bg-amber-50 border-amber-200' },
  error: { label: 'Live offline', dot: 'bg-slate-400', text: 'text-slate-600 bg-slate-100 border-slate-200' },
  disconnected: { label: 'Offline', dot: 'bg-slate-400', text: 'text-slate-600 bg-slate-100 border-slate-200' },
};

export default function Navbar() {
  const { isAuthenticated, user, logout } = useAuth();
  const { connectionStatus } = useSocket();
  const navigate = useNavigate();

  const statusMeta = SOCKET_STATUS_STYLES[connectionStatus] || SOCKET_STATUS_STYLES.disconnected;

  const handleLogout = () => {
    logout();
    navigate('/login', { replace: true });
  };

  return (
    <header className="border-b border-slate-200 bg-white">
      <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3 sm:px-6">
        <Link
          to={isAuthenticated ? '/dashboard' : '/login'}
          className="flex items-center gap-2.5 text-slate-900"
        >
          <span
            aria-hidden="true"
            className="inline-flex h-8 w-8 items-center justify-center rounded-md bg-slate-900 text-sm font-semibold text-white"
          >
            SS
          </span>
          <div>
            <span className="block text-sm font-semibold tracking-tight text-slate-900">
              SignalStack
            </span>
            <span className="block text-xs text-slate-500">Uptime &amp; Incident Monitor</span>
          </div>
        </Link>

        <nav aria-label="Primary navigation" className="flex items-center gap-3">
          {isAuthenticated ? (
            <>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${statusMeta.text}`}
                title="Socket.IO real-time status"
              >
                <span className={`h-1.5 w-1.5 rounded-full ${statusMeta.dot}`} aria-hidden="true" />
                {statusMeta.label}
              </span>
              <NavLink
                to="/dashboard"
                className={({ isActive }) =>
                  `rounded-md px-3 py-1.5 text-sm font-medium ${
                    isActive
                      ? 'bg-slate-100 text-slate-900'
                      : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                  }`
                }
              >
                Dashboard
              </NavLink>
              {user?.email && (
                <span className="hidden text-sm text-slate-500 md:inline">{user.email}</span>
              )}
              <button
                type="button"
                onClick={handleLogout}
                className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Sign out
              </button>
            </>
          ) : (
            <>
              <NavLink
                to="/login"
                className={({ isActive }) =>
                  `rounded-md px-3 py-1.5 text-sm font-medium ${
                    isActive
                      ? 'bg-slate-100 text-slate-900'
                      : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                  }`
                }
              >
                Sign in
              </NavLink>
              <NavLink
                to="/register"
                className="rounded-md bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-800"
              >
                Create account
              </NavLink>
            </>
          )}
        </nav>
      </div>
    </header>
  );
}
