// Response shapes returned by the DEMIGOD API (server serialisers produce these).
import type {
  AnalysisMode,
  Direction,
  ExecutionCommand,
  ExecutionVenue,
  FeatureFlag,
  LicencePlan,
  LicenceStatus,
  LicenceType,
  Entitlement,
  Role,
  SignalOutcome,
  SignalSource,
  SignalStatus,
} from './domain';
import type { RiskAssessment } from './risk';

export interface UserDTO {
  id: string;
  email: string;
  displayName: string;
  role: Role;
  createdAt: string;
  disabled?: boolean;
  emailVerified?: boolean;
  mfaEnabled?: boolean;
}

export type LicenceState =
  | 'ACTIVE'
  | 'NO_LICENCE'
  | 'EXPIRED'
  | 'REVOKED'
  | 'SUSPENDED'
  | 'DEVICE_NOT_ACTIVATED'
  | 'STAFF';

export interface LicenceDTO {
  id: string;
  keyHint: string;
  type: LicenceType;
  plan: LicencePlan;
  status: LicenceStatus;
  issuer: string;
  issuedAt: string;
  expiresAt: string | null;
  maxDevices: number;
  entitlements: Entitlement[];
  commercialRedistribution: boolean;
  userId: string | null;
  userEmail?: string | null;
  issuedToEmail: string | null;
  activeDevices: number;
  notes?: string | null;
}

export interface ActivationDTO {
  id: string;
  licenceId: string;
  deviceLabel: string;
  platform: string | null;
  activatedAt: string;
  lastSeenAt: string;
  deactivatedAt: string | null;
  current: boolean;
}

export interface LicenceStatusDTO {
  state: LicenceState;
  licence: LicenceDTO | null;
  activations: ActivationDTO[];
  entitlements: Entitlement[];
}

export interface SignalDTO {
  id: string;
  source: SignalSource;
  strategyId: string | null;
  strategyVersion: string | null;
  analysisMode: AnalysisMode;
  aiProvider: string | null;
  aiModel: string | null;
  symbol: string;
  timeframe: string;
  direction: Direction;
  entry: number | null;
  stopLoss: number | null;
  takeProfits: number[];
  riskReward: number | null;
  confidence: number | null;
  setupReasons: string[];
  invalidationReason: string | null;
  warnings: string[];
  risk: RiskAssessment | null;
  status: SignalStatus;
  scanId: string | null;
  candleTime: string | null;
  detectedAt: string;
  expiresAt: string | null;
  reviewedAt: string | null;
  outcome: SignalOutcome | null;
  outcomeSource: string | null;
  outcomeR: number | null;
  outcomeNote: string | null;
  executable: boolean;
}

export interface SignalReviewDTO {
  id: string;
  signalId: string;
  provider: string;
  model: string;
  promptVersion: string;
  verdict: 'SUPPORTS' | 'CAUTION' | 'CONTRADICTS' | 'INSUFFICIENT_DATA';
  summary: string;
  risks: string[];
  dataUsed: 'CANDLES' | 'SIGNAL_ONLY';
  trigger: 'USER' | 'AUTO';
  createdAt: string;
}

export interface ScanDTO {
  id: string;
  kind: 'STRATEGY' | 'AI_CHART';
  trigger: 'USER' | 'SCHEDULER';
  symbol: string | null;
  timeframe: string | null;
  strategyId: string | null;
  strategyVersion: string | null;
  aiProvider: string | null;
  aiModel: string | null;
  outcome: 'SIGNAL' | 'NO_TRADE' | 'FAILED' | 'NOT_TRADEABLE';
  failureCode: string | null;
  failureMessage: string | null;
  result: unknown;
  signalId: string | null;
  marketDataAsOf: string | null;
  durationMs: number | null;
  createdAt: string;
}

export interface NotificationDTO {
  id: string;
  type: 'SIGNAL' | 'EXECUTION' | 'SYSTEM' | 'LICENCE';
  title: string;
  body: string;
  data: Record<string, unknown> | null;
  readAt: string | null;
  createdAt: string;
}

export interface PositionDTO {
  id: string;
  signalId: string;
  venue: ExecutionVenue;
  symbol: string;
  side: 'BUY' | 'SELL';
  orderType: string;
  entryPrice: number;
  fillPrice: number;
  fillSource: string;
  stopLoss: number;
  initialStopLoss: number;
  takeProfit: number | null;
  volumeLots: number | null;
  riskAmount: number | null;
  riskPercent: number | null;
  status: 'OPEN' | 'CLOSED' | 'CANCELLED';
  openedAt: string;
  closedAt: string | null;
  exitPrice: number | null;
  exitSource: string | null;
  realizedR: number | null;
  closeReason: string | null;
}

export interface ExecutionResultDTO {
  requestId: string;
  idempotentReplay: boolean;
  status: 'ACCEPTED' | 'REJECTED' | 'FAILED';
  command: ExecutionCommand;
  venue: ExecutionVenue;
  rejectCode: string | null;
  rejectReason: string | null;
  position: PositionDTO | null;
}

export interface FlagStateDTO {
  key: FeatureFlag;
  effective: boolean;
  envCeiling: boolean;
  stored: boolean;
  lockedByEnvironment: boolean;
  dangerous: boolean;
}

export interface SystemStatusDTO {
  product: string;
  producer: string;
  version: string;
  environment: string;
  marketData: { configured: boolean; provider: string };
  ai: { configured: boolean; provider: string; model: string | null };
  strategy: { id: string; version: string; name: string; placeholder: boolean };
  execution: {
    halted: boolean;
    paperEnabled: boolean;
    liveEnabled: boolean;
    autoEnabled: boolean;
  };
  push: { configured: boolean; publicKey: string | null };
  scanner: { schedulerRunning: boolean; lastRunAt: string | null; lastError: string | null };
  flags: Record<FeatureFlag, boolean>;
}
