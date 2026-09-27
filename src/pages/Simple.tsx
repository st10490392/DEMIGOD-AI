import { Bell, Newspaper, ShieldCheck } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { NotificationDTO } from '../../shared/api-types';
import { APP_VERSION, PRODUCER_ATTRIBUTION, PRODUCER_NAME, PRODUCT_NAME } from '../../shared/domain';
import { get, post } from '../api/client';
import { Empty, FailureState, KV, Page, Panel, Spinner, useLoad } from '../components/ui';
import { fmtTime } from '../lib/format';
import { useAuth } from '../state/auth';

export function News() {
  return (
    <Page>
      <Panel className="simple">
        <Newspaper size={32} aria-hidden />
        <h3>News AI</h3>
        <p>
          <b>NOT CONFIGURED.</b> Market-event intelligence requires a licensed news/economic-calendar provider. None is connected, so DEMIGOD shows no headlines rather than inventing them.
        </p>
        <p className="fine">See docs/DEPLOYMENT.md → “Future providers”.</p>
      </Panel>
    </Page>
  );
}

export function Notifications() {
  const list = useLoad((s) => get<{ items: NotificationDTO[]; unread: number }>('/notifications?limit=100', s));
  return (
    <Page>
      <Panel
        title="Notifications"
        kicker={list.data ? `${list.data.unread} UNREAD` : 'IN-APP'}
        actions={list.data?.unread ? <button className="ghost small" onClick={() => void post('/notifications/read', { ids: 'all' }).then(list.reload)}>Mark all read</button> : null}
      >
        {list.loading ? <Spinner /> : list.error ? <FailureState error={list.error} /> : list.data?.items.length ? (
          <ul className="notes">
            {list.data.items.map((n) => (
              <li key={n.id} className={n.readAt ? '' : 'unread'}>
                <div className="note-head">
                  <b>{n.title}</b>
                  <small className="muted">{fmtTime(n.createdAt)}</small>
                </div>
                <pre>{n.body}</pre>
                {typeof n.data?.signalId === 'string' && <Link className="link" to={`/signals/${n.data.signalId}`}>Review setup →</Link>}
              </li>
            ))}
          </ul>
        ) : (
          <Empty icon={<Bell size={28} />} title="No notifications" text="Signal alerts, execution confirmations and system notices appear here." />
        )}
      </Panel>
    </Page>
  );
}

export function About() {
  const { status, me } = useAuth();
  return (
    <Page>
      <Panel className="simple about">
        <ShieldCheck size={36} aria-hidden />
        <h3>{PRODUCT_NAME}</h3>
        <p>AI-assisted market analysis and trading-assistant platform.</p>
        <p className="attribution-block">
          Produced &amp; Licensed by
          <br />
          <b>{PRODUCER_NAME}</b>
        </p>
        <KV
          items={[
            ['APP VERSION', APP_VERSION],
            ['SERVER VERSION', status?.version ?? '—'],
            ['STRATEGY', status ? `${status.strategy.version}${status.strategy.placeholder ? ' (placeholder)' : ''}` : '—'],
            ['LICENSED TO', me?.licence.licence ? me.user.displayName : '—'],
            ['LICENCE', me?.licence.licence ? `${me.licence.licence.type} · ${me.licence.licence.plan}` : me?.licence.state ?? '—'],
            ['LICENSOR', PRODUCER_NAME],
          ]}
        />
        <h4>Risk disclosure</h4>
        <p className="fine left">
          Trading foreign exchange, indices, commodities and crypto-assets on margin carries a high level of risk and may not be suitable for all investors. DEMIGOD provides analysis tools and
          educational information only; it is not financial advice. Signals, AI analyses and risk calculations can be wrong. Past or simulated results do not guarantee future results. You are
          solely responsible for your trading decisions.
        </p>
        <h4>Licence</h4>
        <p className="fine left">
          DEMIGOD AI is licensed, not sold. Use requires a valid licence issued by {PRODUCER_NAME}. No licence grants a right of commercial redistribution unless expressly stated in writing.
        </p>
        <p className="fine">{PRODUCER_ATTRIBUTION}</p>
      </Panel>
    </Page>
  );
}
