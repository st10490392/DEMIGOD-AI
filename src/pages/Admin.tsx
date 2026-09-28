import { Copy, Power } from 'lucide-react';
import { Fragment, useState, type FormEvent } from 'react';
import type { ActivationDTO, FlagStateDTO, LicenceDTO, SystemStatusDTO, UserDTO } from '../../shared/api-types';
import { ENTITLEMENTS, LICENCE_TYPES } from '../../shared/domain';
import { get, patch, post, put } from '../api/client';
import { FailureState, Field, KV, Notice, Page, Panel, Spinner, StatusBadge, useLoad } from '../components/ui';
import { fmtTime } from '../lib/format';
import { useAuth } from '../state/auth';

type Tab = 'overview' | 'licences' | 'users' | 'flags' | 'audit';

export default function Admin() {
  const { isStaff } = useAuth();
  const [tab, setTab] = useState<Tab>('overview');
  if (!isStaff) return <Page><FailureState error={{ message: 'Administrator access required.' }} /></Page>;
  return (
    <Page>
      <div className="chips" role="tablist" aria-label="Admin sections">
        {(['overview', 'licences', 'users', 'flags', 'audit'] as Tab[]).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'chip on' : 'chip'} onClick={() => setTab(t)}>
            {t.toUpperCase()}
          </button>
        ))}
      </div>
      {tab === 'overview' && <Overview />}
      {tab === 'licences' && <Licences />}
      {tab === 'users' && <Users />}
      {tab === 'flags' && <Flags />}
      {tab === 'audit' && <Audit />}
    </Page>
  );
}

function Overview() {
  const { can } = useAuth();
  const o = useLoad((s) =>
    get<{ status: SystemStatusDTO; counts: Record<string, number>; licences: { status: string; type: string; count: number }[]; failedScans24h: { code: string; count: number }[]; notificationChannels: { id: string; configured: boolean }[] }>('/admin/overview', s),
  );
  const [run, setRun] = useState<string>('');
  if (o.loading) return <Spinner />;
  if (o.error || !o.data) return <FailureState error={o.error} />;
  const { status: st, counts } = o.data;
  return (
    <div className="grid two">
      <Panel title="System status" kicker="SERVICE HEALTH">
        <KV
          items={[
            ['ENVIRONMENT', st.environment],
            ['VERSION', st.version],
            ['MARKET DATA', st.marketData.configured ? st.marketData.provider : 'NOT CONFIGURED'],
            ['AI PROVIDER', st.ai.configured ? `${st.ai.provider} · ${st.ai.model}` : 'NOT CONFIGURED'],
            ['STRATEGY', `${st.strategy.version}${st.strategy.placeholder ? ' (placeholder)' : ''}`],
            ['SCHEDULER', st.scanner.schedulerRunning ? `running · last ${fmtTime(st.scanner.lastRunAt)}` : 'not running on this instance'],
            ['SCHEDULER ERROR', st.scanner.lastError ?? 'none'],
            ['PUSH', st.push.configured ? 'configured' : 'not configured'],
          ]}
        />
        {can('strategy:manage') && (
          <div className="row">
            <button className="secondary small" onClick={() => void post<{ scanned: number; failed: number; skipped: string | null }>('/admin/scanner/run').then((r) => setRun(r.skipped ? `Skipped: ${r.skipped}` : `Scanned ${r.scanned}, failed ${r.failed}`)).catch((e) => setRun(e.message))}>
              Run scanner now
            </button>
            {run && <small className="muted">{run}</small>}
          </div>
        )}
      </Panel>
      <Panel title="Execution safety" kicker="SERVER-ENFORCED">
        <KV
          items={[
            ['KILL SWITCH', st.execution.halted ? 'ENGAGED — all execution halted' : 'released'],
            ['PAPER EXECUTION', st.execution.paperEnabled ? 'enabled' : 'disabled'],
            ['LIVE EXECUTION', st.execution.liveEnabled ? 'ENABLED' : 'disabled'],
            ['AUTO MODE', st.execution.autoEnabled ? 'ENABLED' : 'disabled'],
          ]}
        />
      </Panel>
      <Panel title="Platform" kicker="COUNTS">
        <KV items={Object.entries(counts).map(([k, v]) => [k.replace(/([A-Z])/g, ' $1').toUpperCase(), String(v)] as [string, string])} />
      </Panel>
      <Panel title="Licences & failures" kicker="LAST 24H">
        <KV items={o.data.licences.map((l) => [`${l.type} ${l.status}`, String(l.count)] as [string, string])} />
        <h4>Failed scans (24h)</h4>
        {o.data.failedScans24h.length ? <KV items={o.data.failedScans24h.map((f) => [f.code ?? 'UNKNOWN', String(f.count)] as [string, string])} /> : <p className="muted small">None</p>}
      </Panel>
    </div>
  );
}

function Licences() {
  const [openDevices, setOpenDevices] = useState<string | null>(null);
  const { can } = useAuth();
  const [q, setQ] = useState('');
  const list = useLoad((s) => get<{ items: LicenceDTO[] }>(`/admin/licences?limit=200${q ? `&q=${encodeURIComponent(q)}` : ''}`, s), [q]);
  const [issued, setIssued] = useState<{ key: string; licence: LicenceDTO } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [form, setForm] = useState({ type: 'STANDARD', email: '', devices: '', days: '', notes: '', entitlements: [...ENTITLEMENTS] as string[] });

  async function issue(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const r = await post<{ key: string; licence: LicenceDTO }>('/admin/licences', {
        type: form.type,
        ...(form.email ? { issuedToEmail: form.email } : {}),
        ...(form.devices ? { maxDevices: Number(form.devices) } : {}),
        ...(form.days && form.type !== 'FOUNDER' ? { durationDays: Number(form.days) } : {}),
        ...(form.notes ? { notes: form.notes } : form.type === 'FOUNDER' ? { notes: 'DEMIGOD FOUNDER LICENCE' } : {}),
        entitlements: form.entitlements,
      });
      setIssued(r);
      list.reload();
    } catch (err) {
      setError(err);
    }
  }

  async function action(l: LicenceDTO, what: 'revoke' | 'suspend' | 'reinstate' | 'reset-activations') {
    const reason = prompt(`Reason to ${what.replace('-', ' ')} licence …${l.keyHint}:`);
    if (!reason || reason.length < 3) return;
    try {
      await post(`/admin/licences/${l.id}/${what}`, { reason });
      list.reload();
    } catch (err) {
      setError(err);
    }
  }

  return (
    <>
      {can('licences:issue') && (
        <Panel title="Issue licence" kicker="LICENSING">
          <form className="form" onSubmit={issue}>
            <div className="form-row">
              <Field label="Type">
                <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
                  {LICENCE_TYPES.filter((t) => t !== 'FOUNDER' || can('licences:issue_founder')).map((t) => (
                    <option key={t} value={t}>{t === 'FOUNDER' ? 'FOUNDER (lifetime)' : t}</option>
                  ))}
                </select>
              </Field>
              <Field label="Licensee email" hint="Licence binds to this account on activation"><input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
              <Field label="Max devices"><input inputMode="numeric" value={form.devices} onChange={(e) => setForm({ ...form, devices: e.target.value })} placeholder="default" /></Field>
              {form.type !== 'FOUNDER' && <Field label="Duration (days)"><input inputMode="numeric" value={form.days} onChange={(e) => setForm({ ...form, days: e.target.value })} placeholder="default" /></Field>}
            </div>
            <fieldset className="field">
              <span>Entitlements</span>
              <div className="chips">
                {ENTITLEMENTS.map((en) => {
                  const on = form.entitlements.includes(en);
                  return <button type="button" key={en} aria-pressed={on} className={on ? 'chip on' : 'chip'} onClick={() => setForm({ ...form, entitlements: on ? form.entitlements.filter((x) => x !== en) : [...form.entitlements, en] })}>{en}</button>;
                })}
              </div>
            </fieldset>
            <Field label="Notes"><input value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} maxLength={1000} /></Field>
            {form.type === 'FOUNDER' && <Notice tone="info">DEMIGOD FOUNDER LICENCE · Plan: Lifetime · Expiry: Never · Commercial redistribution: not implied · Issuer: CodePhantom Technologies.</Notice>}
            {error ? <FailureState error={error} compact /> : null}
            <button className="primary">Issue licence</button>
          </form>
          {issued && (
            <Notice tone="ok">
              Licence issued ({issued.licence.type}). Copy the key now — it is not stored and cannot be shown again:
              <div className="token-box">
                <code>{issued.key}</code>
                <button className="ghost small" onClick={() => void navigator.clipboard?.writeText(issued.key)} aria-label="Copy key"><Copy size={14} /></button>
              </div>
            </Notice>
          )}
        </Panel>
      )}
      <Panel title="Licences" kicker="ALL LICENCES" actions={<input className="small-input" placeholder="Search email / last 4" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search licences" />}>
        {list.loading ? <Spinner /> : list.error ? <FailureState error={list.error} /> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Key</th><th>Type</th><th>Status</th><th>Licensee</th><th>Devices</th><th>Expires</th><th /></tr></thead>
              <tbody>
                {list.data?.items.map((l) => (
                  <Fragment key={l.id}>
                  <tr>
                    <td className="mono">…{l.keyHint}</td>
                    <td>{l.type}<br /><small className="muted">{l.plan}</small></td>
                    <td><StatusBadge status={l.status} /></td>
                    <td>{l.userEmail ?? l.issuedToEmail ?? <span className="muted">unassigned</span>}</td>
                    <td>
                      <button className="ghost small" aria-expanded={openDevices === l.id} onClick={() => setOpenDevices(openDevices === l.id ? null : l.id)}>
                        {l.activeDevices}/{l.maxDevices}
                      </button>
                    </td>
                    <td>{l.expiresAt ? fmtTime(l.expiresAt) : 'Never'}</td>
                    <td>
                      {can('licences:manage') && l.status !== 'REVOKED' && (
                        <div className="row wrap">
                          <button className="ghost small" onClick={() => void action(l, 'reset-activations')}>Reset devices</button>
                          {l.status === 'ACTIVE' ? <button className="ghost small" onClick={() => void action(l, 'suspend')}>Suspend</button> : <button className="ghost small" onClick={() => void action(l, 'reinstate')}>Reinstate</button>}
                          <button className="ghost small danger" onClick={() => void action(l, 'revoke')}>Revoke</button>
                        </div>
                      )}
                    </td>
                  </tr>
                  {openDevices === l.id && (
                    <tr>
                      <td colSpan={7}>
                        <LicenceDevices licenceId={l.id} canManage={can('licences:manage')} onChange={list.reload} />
                      </td>
                    </tr>
                  )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </>
  );
}

function Users() {
  const { can, me } = useAuth();
  const [q, setQ] = useState('');
  const list = useLoad((s) => get<{ items: UserDTO[] }>(`/admin/users?limit=200${q ? `&q=${encodeURIComponent(q)}` : ''}`, s), [q]);
  const [error, setError] = useState<unknown>(null);
  const change = async (u: UserDTO, body: object) => {
    try {
      await patch(`/admin/users/${u.id}`, body);
      list.reload();
    } catch (e) {
      setError(e);
    }
  };
  return (
    <Panel title="Users" kicker="ACCOUNTS" actions={<input className="small-input" placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search users" />}>
      {error ? <FailureState error={error} compact /> : null}
      {list.loading ? <Spinner /> : (
        <div className="table-wrap">
          <table>
            <thead><tr><th>User</th><th>Role</th><th>Created</th><th>Status</th><th /></tr></thead>
            <tbody>
              {list.data?.items.map((u) => (
                <tr key={u.id}>
                  <td>{u.displayName}<br /><small className="muted">{u.email}</small></td>
                  <td>
                    {can('users:assign_staff_role') && u.id !== me?.user.id ? (
                      <select value={u.role} onChange={(e) => void change(u, { role: e.target.value })} aria-label="Role">
                        <option>USER</option><option>ADMIN</option><option>CODEPHANTOM_ADMIN</option>
                      </select>
                    ) : u.role}
                  </td>
                  <td>{fmtTime(u.createdAt)}</td>
                  <td>
                    {u.disabled ? 'Disabled' : 'Active'}
                    <br />
                    <small className="muted">{u.emailVerified ? 'email verified' : 'email unverified'} · {u.mfaEnabled ? '2FA on' : '2FA off'}</small>
                    {!u.emailVerified && can('users:manage') && (
                      <button className="ghost small" onClick={() => { if (confirm(`Mark ${u.email} as verified? Only do this after confirming the person's identity.`)) void post(`/admin/users/${u.id}/verify-email`).then(list.reload).catch(setError); }}>
                        Verify email
                      </button>
                    )}
                  </td>
                  <td>{u.id !== me?.user.id && <button className="ghost small" onClick={() => void change(u, { disabled: !u.disabled })}>{u.disabled ? 'Enable' : 'Disable'}</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

function Flags() {
  const { can } = useAuth();
  const f = useLoad((s) => get<{ flags: FlagStateDTO[]; executionHalted: { effective: boolean; env: boolean; stored: boolean } }>('/admin/flags', s));
  const [error, setError] = useState<unknown>(null);
  if (f.loading) return <Spinner />;
  if (!f.data) return <FailureState error={f.error} />;
  const set = async (key: string, enabled: boolean) => {
    try {
      f.setData(await put(`/admin/flags/${key}`, { enabled }));
    } catch (e) {
      setError(e);
    }
  };
  const halt = async (halted: boolean) => {
    const reason = prompt(halted ? 'Reason for engaging the kill switch:' : 'Reason for releasing the kill switch:');
    if (!reason || reason.length < 3) return;
    try {
      f.setData(await post('/admin/execution/kill-switch', { halted, reason }));
    } catch (e) {
      setError(e);
    }
  };
  const h = f.data.executionHalted;
  return (
    <div className="grid two">
      <Panel title="Global execution kill switch" kicker="EMERGENCY DISABLE">
        <p className={h.effective ? 'sell' : 'buy'}><Power size={16} aria-hidden /> {h.effective ? 'ENGAGED — all execution halted' : 'Released — execution permitted where enabled'}</p>
        {h.env && <Notice tone="danger">Engaged by the server environment (EXECUTION_HALTED=true). It can only be released by changing deployment configuration.</Notice>}
        {can('execution:kill_switch') && (
          <button className={h.stored ? 'secondary' : 'primary danger-bg'} onClick={() => void halt(!h.stored)}>
            {h.stored ? 'Release kill switch' : 'ENGAGE KILL SWITCH'}
          </button>
        )}
      </Panel>
      <Panel title="Feature flags" kicker="EFFECTIVE = ENVIRONMENT CEILING AND CONSOLE VALUE">
        {error ? <FailureState error={error} compact /> : null}
        <table>
          <tbody>
            {f.data.flags.map((fl) => (
              <tr key={fl.key}>
                <td><code>{fl.key}</code>{fl.dangerous && <span className="badge st-rejected">DANGEROUS</span>}</td>
                <td>{fl.effective ? <span className="buy">ON</span> : <span className="muted">OFF</span>}</td>
                <td>
                  {fl.lockedByEnvironment ? (
                    <small className="muted">locked off by environment</small>
                  ) : can('flags:write') ? (
                    <button className="ghost small" onClick={() => void set(fl.key, !fl.stored)}>{fl.stored ? 'Disable' : 'Enable'}</button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>
    </div>
  );
}

function Audit() {
  const [action, setAction] = useState('');
  const a = useLoad((s) => get<{ items: { id: string; action: string; actorRole: string | null; actorUserId: string | null; targetType: string | null; targetId: string | null; metadata: unknown; createdAt: string; ip: string | null }[] }>(`/admin/audit?limit=300${action ? `&action=${action}` : ''}`, s), [action]);
  return (
    <Panel title="Audit log" kicker="APPEND-ONLY" actions={<input className="small-input" placeholder="Filter action, e.g. licence.revoked" value={action} onChange={(e) => setAction(e.target.value.trim())} aria-label="Filter action" />}>
      {a.loading ? <Spinner /> : a.error ? <FailureState error={a.error} /> : (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Time</th><th>Action</th><th>Actor</th><th>Target</th><th>Details</th></tr></thead>
            <tbody>
              {a.data?.items.map((e) => (
                <tr key={e.id}>
                  <td>{fmtTime(e.createdAt)}</td>
                  <td className="mono">{e.action}</td>
                  <td>{e.actorRole ?? '—'}<br /><small className="muted mono">{e.actorUserId?.slice(0, 8) ?? ''}</small></td>
                  <td>{e.targetType ?? '—'}<br /><small className="muted mono">{e.targetId?.slice(0, 8) ?? ''}</small></td>
                  <td className="small mono">{e.metadata ? JSON.stringify(e.metadata).slice(0, 160) : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

function LicenceDevices({ licenceId, canManage, onChange }: { licenceId: string; canManage: boolean; onChange: () => void }) {
  const detail = useLoad((sig) => get<{ licence: LicenceDTO; activations: ActivationDTO[] }>(`/admin/licences/${licenceId}`, sig), [licenceId]);
  const [error, setError] = useState<unknown>(null);
  if (detail.loading) return <Spinner />;
  if (detail.error || !detail.data) return <FailureState error={detail.error} compact />;
  const deactivate = async (a: ActivationDTO) => {
    if (!confirm(`Deactivate "${a.deviceLabel}"? It will need the licence key again.`)) return;
    try {
      await post(`/admin/activations/${a.id}/deactivate`);
      detail.reload();
      onChange();
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="inset-list">
      {error ? <FailureState error={error} compact /> : null}
      {detail.data.activations.length === 0 ? (
        <p className="muted small">No device has been activated on this licence.</p>
      ) : (
        <table>
          <thead><tr><th>Device</th><th>Platform</th><th>Activated</th><th>Last seen</th><th>Status</th><th /></tr></thead>
          <tbody>
            {detail.data.activations.map((a) => (
              <tr key={a.id}>
                <td>{a.deviceLabel}</td>
                <td>{a.platform ?? '—'}</td>
                <td>{fmtTime(a.activatedAt)}</td>
                <td>{fmtTime(a.lastSeenAt)}</td>
                <td>{a.deactivatedAt ? `Deactivated ${fmtTime(a.deactivatedAt)}` : 'Active'}</td>
                <td>{canManage && !a.deactivatedAt && <button className="ghost small" onClick={() => void deactivate(a)}>Deactivate</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
