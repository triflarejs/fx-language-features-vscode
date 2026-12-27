/** Generation and active-run state helpers for cancellation-safe UI updates. */

export interface GenerationState {
  token: number;
}

export function createGenerationState(): GenerationState {
  return { token: 0 };
}

export function nextGeneration(state: GenerationState): number {
  state.token += 1;
  return state.token;
}

export function cancelGeneration(state: GenerationState): number {
  state.token += 1;
  return state.token;
}

export function isCurrentGeneration(state: GenerationState, token: number): boolean {
  return state.token === token;
}

export type ActiveRunKind = 'test' | 'run';

export interface ActiveRunInfo {
  kind: ActiveRunKind;
  label: string;
  token: number;
}

export interface RunTracker {
  active: ActiveRunInfo | null;
  generation: GenerationState;
  start(kind: ActiveRunKind, label: string): ActiveRunInfo;
  finish(token: number, kind: ActiveRunKind): boolean;
  cancel(): void;
  isActive(token: number): boolean;
}

export function createRunTracker(): RunTracker {
  const generation = createGenerationState();
  const tracker: RunTracker = {
    active: null,
    generation,
    start(kind, label) {
      const token = nextGeneration(generation);
      const active: ActiveRunInfo = { kind, label, token };
      tracker.active = active;
      return active;
    },
    finish(token, kind) {
      if (tracker.active && tracker.active.token === token && tracker.active.kind === kind) {
        tracker.active = null;
        return true;
      }
      return false;
    },
    cancel() {
      cancelGeneration(generation);
      tracker.active = null;
    },
    isActive(token) {
      return isCurrentGeneration(generation, token) && tracker.active !== null && tracker.active.token === token;
    },
  };
  return tracker;
}

/** True when a late async result belongs to a superseded or cancelled run. */
export function shouldIgnoreResult(state: GenerationState, token: number, cancelled: boolean): boolean {
  return cancelled || !isCurrentGeneration(state, token);
}
