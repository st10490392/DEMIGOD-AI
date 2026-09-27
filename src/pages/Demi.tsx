import { Bot, Plus, Send, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { del, get, post } from '../api/client';
import { FailureState, Notice, Page, Panel, useLoad } from '../components/ui';
import { relTime } from '../lib/format';
import { useAuth } from '../state/auth';

interface Msg {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  model?: string | null;
  pending?: boolean;
}

export default function Demi() {
  const { status } = useAuth();
  const [params] = useSearchParams();
  const signalId = params.get('signal') ?? undefined;
  const convs = useLoad((s) => get<{ items: { id: string; title: string; updatedAt: string }[] }>('/demi/conversations', s));
  const [active, setActive] = useState<string | null>(null);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!active) return setMessages([]);
    get<{ messages: Msg[] }>(`/demi/conversations/${active}`)
      .then((c) => setMessages(c.messages))
      .catch(setError);
  }, [active]);
  useEffect(() => endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }), [messages]);

  async function send(e: FormEvent) {
    e.preventDefault();
    const content = input.trim();
    if (!content) return;
    setBusy(true);
    setError(null);
    setMessages((m) => [...m, { id: 'pending', role: 'user', content, pending: true }]);
    try {
      const r = await post<{ conversationId: string; reply: string; model: string }>('/demi/messages', { content, ...(active ? { conversationId: active } : {}), ...(signalId && !active ? { signalId } : {}) });
      setInput('');
      if (!active) {
        setActive(r.conversationId);
        convs.reload();
      } else {
        setMessages((m) => [...m.filter((x) => !x.pending), { id: crypto.randomUUID(), role: 'user', content }, { id: crypto.randomUUID(), role: 'assistant', content: r.reply, model: r.model }]);
      }
    } catch (err) {
      setMessages((m) => m.filter((x) => !x.pending));
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    if (!confirm('Delete this conversation?')) return;
    await del(`/demi/conversations/${id}`).catch(setError);
    if (active === id) setActive(null);
    convs.reload();
  }

  return (
    <Page>
      {status && !status.ai.configured && <Notice tone="warn">AI PROVIDER UNAVAILABLE — DEMI needs an AI provider configured on the server. DEMI does not give canned answers.</Notice>}
      <div className="demi">
        <Panel title="Conversations" kicker="DEMI" className="demi-list" actions={<button className="ghost small" onClick={() => setActive(null)} aria-label="New conversation"><Plus size={14} /> New</button>}>
          <ul className="conv-list">
            {convs.data?.items.map((c) => (
              <li key={c.id} className={active === c.id ? 'on' : ''}>
                <button onClick={() => setActive(c.id)}>
                  <b>{c.title}</b>
                  <small>{relTime(c.updatedAt)}</small>
                </button>
                <button className="icon-only" onClick={() => void remove(c.id)} aria-label="Delete conversation"><Trash2 size={14} /></button>
              </li>
            ))}
            {!convs.data?.items.length && <li className="muted small">No conversations yet.</li>}
          </ul>
        </Panel>
        <Panel title="DEMI AI" kicker="TRADING ASSISTANT" className="demi-chat">
          <div className="messages" aria-live="polite">
            {messages.length === 0 && (
              <div className="answer">
                <Bot size={20} aria-hidden /> Ask DEMI about your signals, why a setup was detected, risk, entries, stops or targets.
                {signalId && <p className="small">DEMI will be given the details of the signal you opened.</p>}
                <p className="fine">DEMI only knows what DEMIGOD has actually recorded. It has no live prices unless a data provider supplies them.</p>
              </div>
            )}
            {messages.map((m) => (
              <div key={m.id} className={`bubble ${m.role}${m.pending ? ' pending' : ''}`}>
                <p>{m.content}</p>
                {m.model && <small>{m.model}</small>}
              </div>
            ))}
            {busy && <div className="bubble assistant pending"><p>DEMI is thinking…</p></div>}
            <div ref={endRef} />
          </div>
          {error ? <FailureState error={error} compact /> : null}
          <form className="chat" onSubmit={send}>
            <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Ask a trading question…" maxLength={4000} aria-label="Message DEMI" />
            <button className="primary" disabled={busy || !input.trim()} aria-label="Send"><Send size={16} /> Ask</button>
          </form>
        </Panel>
      </div>
    </Page>
  );
}
