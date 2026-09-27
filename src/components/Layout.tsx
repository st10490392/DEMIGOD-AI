import {
  Activity,
  Bell,
  Bot,
  Calculator,
  ChartCandlestick,
  CircleUserRound,
  FileClock,
  History,
  LayoutDashboard,
  LogOut,
  Menu,
  Newspaper,
  Radar,
  ScanSearch,
  Settings,
  ShieldCheck,
  Signal,
  Wallet,
  X,
  Zap,
} from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { PRODUCER_ATTRIBUTION } from '../../shared/domain';
import { get } from '../api/client';
import { useAuth } from '../state/auth';

type Item = { to: string; label: string; icon: typeof Zap; staff?: boolean };

const NAV: Item[] = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard },
  { to: '/scanner', label: 'Market Scanner', icon: Radar },
  { to: '/chart', label: 'Chart Scanner', icon: ScanSearch },
  { to: '/signals', label: 'Signals', icon: Signal },
  { to: '/history', label: 'History', icon: History },
  { to: '/demi', label: 'DEMI AI', icon: Bot },
  { to: '/risk', label: 'Risk Engine', icon: Calculator },
  { to: '/paper', label: 'Paper Trading', icon: Wallet },
  { to: '/metatrader', label: 'MetaTrader', icon: ChartCandlestick },
  { to: '/news', label: 'News AI', icon: Newspaper },
  { to: '/notifications', label: 'Notifications', icon: Activity },
  { to: '/settings', label: 'Settings', icon: Settings },
  { to: '/about', label: 'About', icon: ShieldCheck },
  { to: '/admin', label: 'CodePhantom Admin', icon: FileClock, staff: true },
];

const BOTTOM: Item[] = [
  { to: '/', label: 'Home', icon: LayoutDashboard },
  { to: '/scanner', label: 'Scan', icon: Radar },
  { to: '/signals', label: 'Signals', icon: Signal },
  { to: '/demi', label: 'DEMI', icon: Bot },
];

const TITLES: Record<string, string> = Object.fromEntries(NAV.map((n) => [n.to, n.label]));

export function Layout({ children }: { children: ReactNode }) {
  const { me, status, isStaff, logout } = useAuth();
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const loc = useLocation();
  const section = '/' + (loc.pathname.split('/')[1] ?? '');
  const title = TITLES[section] ?? (section === '/activate' ? 'Licence' : 'DEMIGOD');

  useEffect(() => setOpen(false), [loc.pathname]);
  useEffect(() => {
    let alive = true;
    const load = () =>
      get<{ unread: number }>('/notifications?limit=1')
        .then((r) => alive && setUnread(r.unread))
        .catch(() => undefined);
    void load();
    const id = setInterval(load, 60_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [loc.pathname]);

  const online = !!status;
  return (
    <div className="app">
      <a className="skip" href="#main">
        Skip to content
      </a>
      <aside className={open ? 'side open' : 'side'} aria-label="Main navigation">
        <div className="brand">
          <div className="mark" aria-hidden>
            <Zap />
          </div>
          <div>
            <b>DEMIGOD</b>
            <small>AI TRADING TERMINAL</small>
          </div>
          <button className="menu close" onClick={() => setOpen(false)} aria-label="Close menu">
            <X />
          </button>
        </div>
        <nav>
          {NAV.filter((n) => !n.staff || isStaff).map(({ to, label, icon: Icon }) => (
            <NavLink key={to} to={to} end={to === '/'} className={({ isActive }) => (isActive ? 'nav active' : 'nav')}>
              <Icon size={18} aria-hidden />
              {label}
              {to === '/notifications' && unread > 0 && <span className="count">{unread}</span>}
            </NavLink>
          ))}
        </nav>
        <div className="owner">
          <small>SIGNED IN</small>
          <b title={me?.user.email}>{me?.user.displayName}</b>
          <button className="ghost small" onClick={() => void logout()}>
            <LogOut size={14} aria-hidden /> Sign out
          </button>
          <small className="attribution">{PRODUCER_ATTRIBUTION}</small>
        </div>
      </aside>
      {open && <div className="scrim" onClick={() => setOpen(false)} aria-hidden />}
      <main id="main">
        <header>
          <button className="menu" onClick={() => setOpen(true)} aria-label="Open menu" aria-expanded={open}>
            <Menu />
          </button>
          <div className="head-title">
            <small>AI CHART SCANNER & TRADING ASSISTANT</small>
            <h1>{title}</h1>
          </div>
          <div className="head-right">
            <span className={online ? 'online' : 'online off'} title={online ? 'Connected to DEMIGOD service' : 'Service status unknown'}>
              ● {online ? 'SYSTEM ONLINE' : 'CONNECTING'}
            </span>
            <NavLink to="/notifications" className="icon-btn" aria-label={`Notifications (${unread} unread)`}>
              <Bell size={18} />
              {unread > 0 && <span className="dot" />}
            </NavLink>
            <NavLink to="/settings" className="icon-btn" aria-label="Account settings">
              <CircleUserRound size={18} />
            </NavLink>
          </div>
        </header>
        {children}
      </main>
      <nav className="bottom-nav" aria-label="Quick navigation">
        {BOTTOM.map(({ to, label, icon: Icon }) => (
          <NavLink key={to} to={to} end={to === '/'} className={({ isActive }) => (isActive ? 'active' : '')}>
            <Icon size={20} aria-hidden />
            <span>{label}</span>
          </NavLink>
        ))}
        <button onClick={() => setOpen(true)} aria-label="More">
          <Menu size={20} aria-hidden />
          <span>More</span>
        </button>
      </nav>
    </div>
  );
}
