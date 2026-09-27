import { ChartCandlestick, Copy, Download } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { get, post } from '../api/client';
import { Empty, FailureState, Field, Notice, Page, Panel, useLoad } from '../components/ui';
import { fmtTime } from '../lib/format';

interface BridgeToken {
  id: string;
  label: string;
  terminal: { platform: string; accountMode: string; eaVersion: string } | null;
  createdAt: string;
  lastSeenAt: string | null;
  revokedAt: string | null;
  online: boolean;
}

export default function MetaTrader() {
  const tokens = useLoad((s) => get<{ items: BridgeToken[] }>('/bridge/tokens', s));
  const [label, setLabel] = useState('');
  const [created, setCreated] = useState<{ token: string; label: string } | null>(null);
  const [error, setError] = useState<unknown>(null);

  async function create(e: FormEvent) {
    e.preventDefault();
    try {
      setCreated(await post<{ token: string; label: string }>('/bridge/tokens', { label }));
      setLabel('');
      tokens.reload();
    } catch (err) {
      setError(err);
    }
  }

  return (
    <Page>
      <Notice tone="warn">
        STATUS: HEARTBEAT ONLY. The reference EAs report terminal connectivity to DEMIGOD. They do not place, modify or close trades — live execution is disabled server-side and the command channel is closed.
      </Notice>
      <div className="grid two">
        <Panel title="MetaTrader Bridge" kicker="MT4 / MT5 TERMINAL LINK">
          <ol className="steps">
            <li>Create a bridge token below (shown once — copy it).</li>
            <li>Download the EA for your terminal and attach it to any chart.</li>
            <li>In MT: Tools → Options → Expert Advisors → allow WebRequest for your DEMIGOD API URL.</li>
            <li>Set <code>ApiBase</code> and <code>BridgeToken</code> in the EA inputs.</li>
          </ol>
          <div className="row wrap">
            <a className="secondary as-button" href="/DEMIGOD_Bridge_MT5.mq5" download><Download size={14} aria-hidden /> MT5 EA (.mq5)</a>
            <a className="secondary as-button" href="/DEMIGOD_Bridge_MT4.mq4" download><Download size={14} aria-hidden /> MT4 EA (.mq4)</a>
          </div>
          <p className="fine">DEMIGOD never asks for or stores your broker password. Bridge tokens are stored hashed and can be revoked at any time.</p>
        </Panel>
        <Panel title="Create bridge token" kicker="PER-TERMINAL CREDENTIAL">
          <form className="form" onSubmit={create}>
            <Field label="Terminal name"><input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. VPS MT5 demo" maxLength={60} required /></Field>
            {error ? <FailureState error={error} compact /> : null}
            <button className="primary">Create token</button>
          </form>
          {created && (
            <Notice tone="ok">
              Token for <b>{created.label}</b> — copy it now, it will not be shown again:
              <div className="token-box">
                <code>{created.token}</code>
                <button className="ghost small" onClick={() => void navigator.clipboard?.writeText(created.token)} aria-label="Copy token"><Copy size={14} /></button>
              </div>
            </Notice>
          )}
        </Panel>
      </div>
      <Panel title="Terminals" kicker="BRIDGE STATUS">
        {tokens.data?.items.length ? (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Name</th><th>Status</th><th>Terminal</th><th>Last heartbeat</th><th /></tr></thead>
              <tbody>
                {tokens.data.items.map((t) => (
                  <tr key={t.id}>
                    <td>{t.label}</td>
                    <td>{t.revokedAt ? 'Revoked' : t.online ? <span className="buy">● ONLINE</span> : 'OFFLINE'}</td>
                    <td>{t.terminal ? `${t.terminal.platform} · ${t.terminal.accountMode} · EA ${t.terminal.eaVersion}` : '—'}</td>
                    <td>{fmtTime(t.lastSeenAt)}</td>
                    <td>{!t.revokedAt && <button className="ghost small" onClick={() => void post(`/bridge/tokens/${t.id}/revoke`).then(tokens.reload)}>Revoke</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty icon={<ChartCandlestick size={28} />} title="No terminals linked" />
        )}
      </Panel>
    </Page>
  );
}
