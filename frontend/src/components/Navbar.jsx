import { Link, NavLink, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useSocket } from '../context/SocketContext';

const SOCKET_STATUS_STYLES = {
  connected: {
    label: 'Live',
    dot: 'bg-[#34c759]',
    pulse: true,
    text: 'text-[#1b7a34] bg-[#34c759]/12 border-[#34c759]/25',
  },
  connecting: {
    label: 'Connecting',
    dot: 'bg-[#ff9500]',
    pulse: true,
    text: 'text-[#a15c00] bg-[#ff9500]/12 border-[#ff9500]/25',
  },
  reconnecting: {
    label: 'Reconnecting',
    dot: 'bg-[#ff9500]',
    pulse: true,
    text: 'text-[#a15c00] bg-[#ff9500]/12 border-[#ff9500]/25',
  },
  error: {
    label: 'Live offline',
    dot: 'bg-[#8e8e93]',
    pulse: false,
    text: 'text-[#636366] bg-black/[0.05] border-black/[0.08]',
  },
  disconnected: {
    label: 'Offline',
    dot: 'bg-[#8e8e93]',
    pulse: false,
    text: 'text-[#636366] bg-black/[0.05] border-black/[0.08]',
  },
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
    <header className="apple-glass sticky top-0 z-40 border-b border-black/[0.07]">
      <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3 sm:px-6">
        <Link
          to={isAuthenticated ? '/dashboard' : '/login'}
          className="group flex items-center gap-3 text-[#1d1d1f]"
        >
          <span
            aria-hidden="true"
            className="inline-flex h-9 w-9 items-center justify-center rounded-[11px] bg-gradient-to-b from-[#2c2c2e] to-[#1d1d1f] shadow-[0_2px_6px_rgba(0,0,0,0.16),inset_0_1px_0_rgba(255,255,255,0.18)] transition-transform duration-200 group-hover:scale-[1.03]"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              className="h-5 w-5 text-[#34c759]"
              stroke="currentColor"
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M3 12h4l2.5-6 4 12 2.5-6H21" />
            </svg>
          </span>
          <div>
            <span className="block text-[15px] font-semibold tracking-[-0.02em] text-[#1d1d1f]">
              SignalStack
            </span>
            <span className="block text-[11px] font-medium tracking-[-0.005em] text-[#6e6e73]">
              Uptime &amp; Incident Monitor
            </span>
          </div>
        </Link>

        <nav aria-label="Primary navigation" className="flex items-center gap-2 sm:gap-2.5">
          {isAuthenticated ? (
            <>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${statusMeta.text}`}
                title="Socket.IO real-time status"
              >
                <span className="relative flex h-2 w-2 items-center justify-center" aria-hidden="true">
                  {statusMeta.pulse && (
                    <span
                      className={`absolute inline-flex h-full w-full animate-ping rounded-full opacity-55 ${statusMeta.dot}`}
                    />
                  )}
                  <span className={`relative inline-flex h-1.5 w-1.5 rounded-full ${statusMeta.dot}`} />
                </span>
                {statusMeta.label}
              </span>

              <NavLink
                to="/dashboard"
                className={({ isActive }) =>
                  `rounded-full px-3.5 py-1.5 text-[13px] font-medium transition-colors ${
                    isActive
                      ? 'bg-black/[0.06] text-[#1d1d1f]'
                      : 'text-[#6e6e73] hover:bg-black/[0.04] hover:text-[#1d1d1f]'
                  }`
                }
              >
                Dashboard
              </NavLink>

              {user?.email && (
                <span className="hidden rounded-full bg-black/[0.035] px-3 py-1 text-xs font-medium text-[#6e6e73] md:inline">
                  {user.email}
                </span>
              )}

              <button
                type="button"
                onClick={handleLogout}
                className="rounded-full border border-black/[0.1] bg-white/90 px-3.5 py-1.5 text-[13px] font-medium text-[#1d1d1f] shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition-all hover:bg-[#f5f5f7] active:scale-[0.98]"
              >
                Sign out
              </button>
            </>
          ) : (
            <>
              <NavLink
                to="/login"
                className={({ isActive }) =>
                  `rounded-full px-3.5 py-1.5 text-[13px] font-medium transition-colors ${
                    isActive
                      ? 'bg-black/[0.06] text-[#1d1d1f]'
                      : 'text-[#6e6e73] hover:bg-black/[0.04] hover:text-[#1d1d1f]'
                  }`
                }
              >
                Sign in
              </NavLink>
              <NavLink
                to="/register"
                className="rounded-full bg-[#007aff] px-4 py-1.5 text-[13px] font-medium text-white shadow-[0_1px_2px_rgba(0,122,255,0.28)] transition-all hover:bg-[#0066d6] active:scale-[0.98]"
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
