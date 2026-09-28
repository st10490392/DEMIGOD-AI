import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { LicenceStatusDTO, SystemStatusDTO } from '../../shared/api-types';
import type { Role } from '../../shared/domain';
import { ApiError, get, post, setUnauthenticatedHandler } from '../api/client';

export interface Me {
  user: { id: string; email: string; displayName: string; role: Role };
  permissions: string[];
  licence: LicenceStatusDTO;
  mfa: { enabled: boolean; verified: boolean; requiredForStaff: boolean; recoveryCodesRemaining: number };
  email: { verified: boolean; verificationAvailable: boolean; verificationRequired: boolean };
}

interface AuthState {
  me: Me | null;
  status: SystemStatusDTO | null;
  loading: boolean;
  error: ApiError | null;
  refresh(): Promise<void>;
  /** Returns a challenge token when a TOTP code is required, otherwise null (signed in). */
  login(email: string, password: string): Promise<string | null>;
  verifyMfa(challengeToken: string, code: string): Promise<void>;
  logout(): Promise<void>;
  can(permission: string): boolean;
  isStaff: boolean;
  licensed: boolean;
}

const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [status, setStatus] = useState<SystemStatusDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ApiError | null>(null);

  const refresh = useCallback(async () => {
    try {
      const m = await get<Me>('/auth/me');
      setMe(m);
      setError(null);
      setStatus(await get<SystemStatusDTO>('/system/status').catch(() => null));
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setMe(null);
      else setError(e as ApiError);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setUnauthenticatedHandler(() => setMe(null));
    void refresh();
  }, [refresh]);

  const login = useCallback(
    async (email: string, password: string) => {
      const r = await post<{ mfaRequired: boolean; challengeToken?: string }>('/auth/login', { email, password });
      if (r.mfaRequired && r.challengeToken) return r.challengeToken;
      await refresh();
      return null;
    },
    [refresh],
  );

  const verifyMfa = useCallback(
    async (challengeToken: string, code: string) => {
      await post('/auth/mfa/verify', { challengeToken, code });
      await refresh();
    },
    [refresh],
  );

  const logout = useCallback(async () => {
    await post('/auth/logout').catch(() => undefined);
    setMe(null);
    setStatus(null);
  }, []);

  const value = useMemo<AuthState>(() => {
    const isStaff = me?.user.role === 'ADMIN' || me?.user.role === 'CODEPHANTOM_ADMIN';
    return {
      me,
      status,
      loading,
      error,
      refresh,
      login,
      verifyMfa,
      logout,
      can: (p) => !!me?.permissions.includes(p),
      isStaff,
      licensed: me?.licence.state === 'ACTIVE' || me?.licence.state === 'STAFF',
    };
  }, [me, status, loading, error, refresh, login, verifyMfa, logout]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAuth outside AuthProvider');
  return v;
}
