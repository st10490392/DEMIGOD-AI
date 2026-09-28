// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api, setUnauthenticatedHandler } from '../api/client';
import App from '../App';
import { DirectionBadge, FailureState } from '../components/ui';
import { getInstallationId } from '../lib/installation';
import { AuthProvider } from '../state/auth';

type Route = (url: string, init?: RequestInit) => { status: number; body: unknown } | undefined;

function mockFetch(route: Route) {
  const calls: { url: string; init?: RequestInit }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      const r = route(url, init) ?? { status: 404, body: { error: { code: 'NOT_FOUND', message: 'nope' } } };
      return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'Content-Type': 'application/json' } });
    }),
  );
  return calls;
}

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('installation identity', () => {
  it('is a random UUID persisted on the device', () => {
    const id = getInstallationId();
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(getInstallationId()).toBe(id);
    localStorage.clear();
    expect(getInstallationId()).not.toBe(id);
  });
});

describe('API client', () => {
  it('sends the client and installation headers and maps error bodies to typed errors', async () => {
    const calls = mockFetch(() => ({ status: 503, body: { error: { code: 'MARKET_DATA_NOT_CONFIGURED', message: 'MARKET DATA NOT CONFIGURED' } } }));
    const err = (await api('/scanner/scan', { method: 'POST', body: {} }).catch((e: unknown) => e)) as ApiError;
    expect(err).toBeInstanceOf(ApiError);
    expect(err.code).toBe('MARKET_DATA_NOT_CONFIGURED');
    expect(err.status).toBe(503);
    const headers = calls[0].init!.headers as Record<string, string>;
    expect(headers['X-DEMIGOD-Client']).toBe('web');
    expect(headers['X-DEMIGOD-Installation']).toBe(getInstallationId());
    expect(calls[0].init!.cache).toBe('no-store');
  });

  it('reports network failures as NETWORK_ERROR and signals sign-out on 401', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))));
    expect(((await api('/signals').catch((e: unknown) => e)) as ApiError).code).toBe('NETWORK_ERROR');
    const onUnauth = vi.fn();
    setUnauthenticatedHandler(onUnauth);
    mockFetch(() => ({ status: 401, body: { error: { code: 'UNAUTHENTICATED', message: 'Sign in' } } }));
    await api('/signals').catch(() => undefined);
    expect(onUnauth).toHaveBeenCalledOnce();
  });
});

describe('failure states (never shown as NO TRADE)', () => {
  const cases: [string, string][] = [
    ['MARKET_DATA_NOT_CONFIGURED', 'MARKET DATA UNAVAILABLE'],
    ['AI_PROVIDER_UNAVAILABLE', 'AI PROVIDER UNAVAILABLE'],
    ['AI_OUTPUT_INVALID', 'ANALYSIS FAILED'],
    ['LICENCE_EXPIRED', 'LICENCE INVALID'],
    ['INTERNAL_ERROR', 'SERVICE UNAVAILABLE'],
    ['EXECUTION_HALTED', 'FEATURE DISABLED'],
  ];
  it.each(cases)('%s renders as %s', (code, title) => {
    render(
      <MemoryRouter>
        <FailureState error={new ApiError(code as never, 'msg', 500)} />
      </MemoryRouter>,
    );
    expect(screen.getByRole('alert').textContent).toContain(title);
    expect(screen.getByRole('alert').textContent).not.toContain('NO TRADE');
    cleanup();
  });

  it('shows NO TRADE only for a genuine NO_TRADE result, and links licence errors to activation', () => {
    render(<DirectionBadge direction="NO_TRADE" />);
    expect(screen.getByText('NO TRADE')).toBeTruthy();
    cleanup();
    render(
      <MemoryRouter>
        <FailureState error={new ApiError('DEVICE_NOT_ACTIVATED', 'Activate', 403)} />
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: /Manage licence/ }).getAttribute('href')).toBe('/activate');
  });
});

describe('app shell', () => {
  it('shows sign-in with CodePhantom attribution when not authenticated', async () => {
    mockFetch((url) => (url.endsWith('/system/public') ? { status: 200, body: { registrationEnabled: true } } : url.endsWith('/auth/me') ? { status: 401, body: { error: { code: 'UNAUTHENTICATED', message: 'x' } } } : undefined));
    render(
      <MemoryRouter>
        <AuthProvider>
          <App />
        </AuthProvider>
      </MemoryRouter>,
    );
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeTruthy();
    expect(screen.getByText('Produced & Licensed by CodePhantom Technologies')).toBeTruthy();
    expect(screen.getByText(/does not guarantee profits/)).toBeTruthy();
  });

  it('asks for a second factor when the server requires it', async () => {
    const calls = mockFetch((url) => {
      if (url.endsWith('/system/public')) return { status: 200, body: { registrationEnabled: false } };
      if (url.endsWith('/auth/me')) return { status: 401, body: { error: { code: 'UNAUTHENTICATED', message: 'x' } } };
      if (url.endsWith('/auth/login')) return { status: 200, body: { mfaRequired: true, challengeToken: 'challenge-token-123' } };
      if (url.endsWith('/auth/mfa/verify')) return { status: 401, body: { error: { code: 'MFA_INVALID', message: 'Authentication code is incorrect or already used.' } } };
      return undefined;
    });
    render(
      <MemoryRouter>
        <AuthProvider>
          <App />
        </AuthProvider>
      </MemoryRouter>,
    );
    fireEvent.change(await screen.findByLabelText('Email'), { target: { value: 'ops@example.com' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'a-long-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    const code = await screen.findByLabelText('Authentication code');
    fireEvent.change(code, { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('ACCESS DENIED'));
    const verify = calls.find((c) => c.url.endsWith('/auth/mfa/verify'))!;
    expect(JSON.parse(String(verify.init!.body))).toEqual({ challengeToken: 'challenge-token-123', code: '123456' });
  });

  it('serves the password-reset route without a session', async () => {
    mockFetch((url) => (url.endsWith('/auth/me') ? { status: 401, body: { error: { code: 'UNAUTHENTICATED', message: 'x' } } } : undefined));
    render(
      <MemoryRouter initialEntries={['/reset-password?token=abc']}>
        <AuthProvider>
          <App />
        </AuthProvider>
      </MemoryRouter>,
    );
    expect(await screen.findByRole('heading', { name: 'Choose a new password' })).toBeTruthy();
  });
});
