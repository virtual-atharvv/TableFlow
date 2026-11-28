export interface TransitionError {
  readonly machine: string;
  readonly fromState: string;
  readonly eventType: string;
  readonly reason: string;
}

export type TransitionResult<TState extends string> =
  | { readonly ok: true; readonly state: TState }
  | { readonly ok: false; readonly error: TransitionError };

export function ok<TState extends string>(state: TState): TransitionResult<TState> {
  return { ok: true, state };
}

export function fail<TState extends string>(
  machine: string,
  fromState: string,
  eventType: string,
  reason: string,
): TransitionResult<TState> {
  return {
    ok: false,
    error: { machine, fromState, eventType, reason },
  };
}
