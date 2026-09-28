import { lazy, Suspense, useEffect, useState } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout';
import { FailureState, Page, Spinner } from './components/ui';
import Dashboard from './pages/Dashboard';
import Login from './pages/Login';
import { applyUpdate, onUpdateAvailable } from './pwa/register';
import { useAuth } from './state/auth';

const MarketScanner = lazy(() => import('./pages/MarketScanner'));
const ChartScanner = lazy(() => import('./pages/ChartScanner'));
const Signals = lazy(() => import('./pages/Signals'));
const SignalDetail = lazy(() => import('./pages/Signals').then((m) => ({ default: m.SignalDetail })));
const History = lazy(() => import('./pages/History'));
const Demi = lazy(() => import('./pages/Demi'));
const RiskEngine = lazy(() => import('./pages/RiskEngine'));
const PaperTrading = lazy(() => import('./pages/PaperTrading'));
const MetaTrader = lazy(() => import('./pages/MetaTrader'));
const Settings = lazy(() => import('./pages/Settings'));
const Activate = lazy(() => import('./pages/Activate'));
const Admin = lazy(() => import('./pages/Admin'));
const ResetPassword = lazy(() => import('./pages/AccountRecovery').then((m) => ({ default: m.ResetPassword })));
const VerifyEmail = lazy(() => import('./pages/AccountRecovery').then((m) => ({ default: m.VerifyEmail })));
const News = lazy(() => import('./pages/Simple').then((m) => ({ default: m.News })));
const Notifications = lazy(() => import('./pages/Simple').then((m) => ({ default: m.Notifications })));
const About = lazy(() => import('./pages/Simple').then((m) => ({ default: m.About })));

function UpdateBanner() {
  const [reg, setReg] = useState<ServiceWorkerRegistration | null>(null);
  useEffect(() => onUpdateAvailable(setReg), []);
  if (!reg) return null;
  return (
    <div className="update-banner" role="status">
      A new version of DEMIGOD is available.
      <button className="primary small" onClick={() => applyUpdate(reg)}>Update now</button>
    </div>
  );
}

export default function App() {
  const { me, loading, error, isStaff } = useAuth();

  if (loading) return <div className="boot"><Spinner label="Starting DEMIGOD…" /></div>;
  if (!me && error) return <div className="boot"><Page><FailureState error={error} /></Page></div>;
  if (!me) {
    return (
      <Suspense fallback={<div className="boot"><Spinner /></div>}>
        <Routes>
          <Route path="/reset-password" element={<ResetPassword />} />
          <Route path="/verify-email" element={<VerifyEmail />} />
          <Route path="*" element={<Login />} />
        </Routes>
      </Suspense>
    );
  }

  return (
    <Layout>
      <UpdateBanner />
      <Suspense fallback={<Page><Spinner /></Page>}>
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/scanner" element={<MarketScanner />} />
          <Route path="/chart" element={<ChartScanner />} />
          <Route path="/signals" element={<Signals />} />
          <Route path="/signals/:id" element={<SignalDetail />} />
          <Route path="/history" element={<History />} />
          <Route path="/demi" element={<Demi />} />
          <Route path="/risk" element={<RiskEngine />} />
          <Route path="/paper" element={<PaperTrading />} />
          <Route path="/metatrader" element={<MetaTrader />} />
          <Route path="/news" element={<News />} />
          <Route path="/notifications" element={<Notifications />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/activate" element={<Activate />} />
          <Route path="/about" element={<About />} />
          <Route path="/admin" element={isStaff ? <Admin /> : <Navigate to="/" replace />} />
          <Route path="/verify-email" element={<VerifyEmail />} />
          <Route path="/reset-password" element={<ResetPassword />} />
          <Route path="/login" element={<Navigate to="/" replace />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </Layout>
  );
}
