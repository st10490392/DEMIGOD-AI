import type { SignalSource, SignalStatus } from './domain';

/** Allowed signal lifecycle transitions. Terminal states have no outgoing edges. */
export const SIGNAL_TRANSITIONS: Record<SignalStatus, readonly SignalStatus[]> = {
  DETECTED: ['PENDING_REVIEW', 'INVALIDATED', 'EXPIRED', 'CANCELLED'],
  PENDING_REVIEW: ['APPROVED', 'REJECTED', 'INVALIDATED', 'EXPIRED', 'CANCELLED'],
  APPROVED: ['ACTIVE', 'CANCELLED', 'EXPIRED', 'INVALIDATED'],
  ACTIVE: ['COMPLETED', 'CANCELLED'],
  REJECTED: [],
  COMPLETED: [],
  INVALIDATED: [],
  EXPIRED: [],
  CANCELLED: [],
};

export const canTransition = (from: SignalStatus, to: SignalStatus): boolean => SIGNAL_TRANSITIONS[from]?.includes(to) ?? false;

export const OPEN_SIGNAL_STATUSES: readonly SignalStatus[] = ['DETECTED', 'PENDING_REVIEW', 'APPROVED'];

/** Sources that may ever be routed to a LIVE broker (once live execution exists and is enabled). */
export const LIVE_ELIGIBLE_SOURCES: readonly SignalSource[] = ['STRATEGY', 'HYBRID'];
