export type KdsUrgency = 'normal' | 'warn' | 'urgent' | 'overdue';

export interface KdsThresholdConfig {
  readonly warnPct: number;
  readonly urgentPct: number;
  readonly chimeOverPct: number;
}

export const DEFAULT_KDS_THRESHOLDS: KdsThresholdConfig = {
  warnPct: 50,
  urgentPct: 100,
  chimeOverPct: 125,
};

export interface KdsTimerState {
  readonly elapsedS: number;
  readonly pct: number;
  readonly urgency: KdsUrgency;
  readonly shouldChime: boolean;
}

export function computeKdsTimerState(
  firedAtIso: string,
  prepTargetS: number,
  nowMs: number = Date.now(),
  thresholds: KdsThresholdConfig = DEFAULT_KDS_THRESHOLDS,
): KdsTimerState {
  const firedMs = new Date(firedAtIso).getTime();
  const elapsedS = Math.max(0, Math.floor((nowMs - firedMs) / 1000));
  const safeTarget = Math.max(1, prepTargetS);
  const pct = Math.round((elapsedS / safeTarget) * 100);

  let urgency: KdsUrgency = 'normal';
  if (pct >= thresholds.chimeOverPct) {
    urgency = 'overdue';
  } else if (pct >= thresholds.urgentPct) {
    urgency = 'urgent';
  } else if (pct >= thresholds.warnPct) {
    urgency = 'warn';
  }

  return {
    elapsedS,
    pct,
    urgency,
    shouldChime: pct >= thresholds.chimeOverPct,
  };
}
