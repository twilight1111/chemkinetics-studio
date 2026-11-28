import {
  getModel,
  initialFingerprint,
  type ComparisonCandidate,
  type ComparisonRequest,
  type EngineError,
  type ModelComparisonResult,
} from '@/engine';
import {
  comparisonCandidatesKey,
  isComparisonSourceCurrent,
  type ComparisonSource,
  type ComparisonSourceCheck,
} from '@/lib/comparisonSource';
import { useComparisonStore } from '@/stores/comparisonStore';
import { useDatasetStore } from '@/stores/datasetStore';
import { useModelStore } from '@/stores/modelStore';
import { ComparisonClient, type ComparisonWorkerFactory } from './comparisonClient';

/**
 * Module-owned lifecycle for multi-model comparison tasks. Mirrors the sampling
 * and bootstrap stacks: one client, monotonically increasing task ids, explicit
 * start gates, a provenance snapshot frozen AFTER the gates and BEFORE begin,
 * and an independent source re-verification on done — never relying solely on a
 * future React effect for invalidation.
 */
let nextTaskId = 1;
let client: ComparisonClient | null = null;

/**
 * Optional UI-level precheck injected before starting. The engine performs the
 * full scientific validation inside the worker; this hook only exists for
 * stage-specific guards the UI wants to enforce before spawning a worker.
 */
export type ComparisonPrecheck = (request: ComparisonRequest) => EngineError | null;

/** Candidate objects for the requested model ids (UI selections carry no weights). */
function candidatesFromIds(ids: string[]): ComparisonCandidate[] {
  return ids.map((modelId) => ({ modelId }));
}

/** Current dataset/initial-state/candidate inputs from the live stores. */
function currentSourceCheck(candidateIds: string[]): ComparisonSourceCheck {
  return {
    dataset: useDatasetStore.getState().dataset,
    // Rebuilt fresh each call, so the source check compares structurally.
    initialState: useModelStore.getState().getConfirmedInitialState(),
    candidates: candidatesFromIds(candidateIds),
  };
}

/**
 * Layer-3 source check helper for the UI: whether the STORED comparison source
 * still matches the live dataset, confirmed initial state and candidate set.
 * Layers 1 (running task) and 2 (source current) live in the store/manager.
 */
export function isComparisonSourceLive(): boolean {
  const s = useComparisonStore.getState();
  return isComparisonSourceCurrent(s.source, currentSourceCheck(s.candidateIds));
}

function handleDone(taskId: number, result: ModelComparisonResult): void {
  const s = useComparisonStore.getState();
  // Layer 1: not the active running task -> silent discard, zero store writes.
  if (s.status !== 'running' || s.taskId !== taskId) return;
  // Layer 2: task matches but the source went stale -> rejectStale (guarded),
  // idle with no result and no fabricated error.
  if (!isComparisonSourceCurrent(s.source, currentSourceCheck(s.candidateIds))) {
    s.rejectStale(taskId);
    return;
  }
  // Layer 3: source fully current -> complete.
  s.complete(taskId, result, Date.now());
}

function ensureClient(factory?: ComparisonWorkerFactory): ComparisonClient {
  if (!client) {
    client = new ComparisonClient(
      {
        onStarted: (taskId) => useComparisonStore.getState().markStarted(taskId),
        onDone: handleDone,
        onError: (taskId, error) => useComparisonStore.getState().fail(taskId, error, Date.now()),
      },
      factory,
    );
  }
  return client;
}

export type StartComparisonResult = { ok: true; taskId: number } | { ok: false; error: EngineError };

/**
 * Starts a multi-model comparison after explicit start gates, in order:
 *   ① a dataset must be loaded;
 *   ② a CONFIRMED initial state must exist (getConfirmedInitialState);
 *   ③ at least two candidate models must be selected;
 *   ④ every candidate model id must resolve;
 *   ⑤ optional injected precheck.
 * The engine re-validates dataset/IC/observation-set consistency inside the
 * worker, so any model that cannot share the identical valid observation set is
 * EXCLUDED (not a fatal error). The provenance snapshot is frozen before begin.
 */
export function startComparison(
  precheck?: ComparisonPrecheck,
  factory?: ComparisonWorkerFactory,
): StartComparisonResult {
  const store = useComparisonStore.getState();
  // Gate ① dataset present.
  const dataset = useDatasetStore.getState().dataset;
  if (!dataset) {
    return {
      ok: false,
      error: { code: 'FIT_CONFIG_INVALID', message: '多模型比较需要先载入数据集' },
    };
  }
  // Gate ② confirmed initial state.
  const initialState = useModelStore.getState().getConfirmedInitialState();
  if (!initialState) {
    return {
      ok: false,
      error: {
        code: 'INITIAL_STATE_INVALID',
        message: '多模型比较需要一份已显式确认、覆盖全部模型物种的初始状态',
      },
    };
  }
  // Gate ③ at least two candidates.
  const candidateIds = store.candidateIds;
  if (candidateIds.length < 2) {
    return {
      ok: false,
      error: {
        code: 'FIT_CONFIG_INVALID',
        message: '多模型比较至少需要 2 个候选模型（同一数据集、同一初始状态、同一有效观测集）',
      },
    };
  }
  // Gate ④ every candidate model id resolves.
  for (const id of candidateIds) {
    const modelRes = getModel(id);
    if (!modelRes.ok) return { ok: false, error: modelRes.error };
  }
  const candidates = candidatesFromIds(candidateIds);
  const request: ComparisonRequest = { dataset, initialState, candidates };
  // Gate ⑤ injected precheck (optional).
  const precheckError = precheck ? precheck(request) : null;
  if (precheckError) return { ok: false, error: precheckError };

  // Gates passed: freeze the provenance snapshot BEFORE begin. Later UI
  // candidate/IC flips can never mutate what this run actually started with.
  const source: ComparisonSource = Object.freeze({
    dataset,
    initialState,
    candidates,
    request,
    initialStateKey: initialFingerprint(initialState),
    candidatesKey: comparisonCandidatesKey(candidates),
  });
  const taskId = nextTaskId++;
  const c = ensureClient(factory);
  useComparisonStore.getState().begin(taskId, source, Date.now());
  c.start(taskId, request);
  return { ok: true, taskId };
}

/** Real cancellation: terminates the worker thread; no result, not a failure. */
export function cancelComparison(): void {
  if (useComparisonStore.getState().status !== 'running') return;
  client?.cancel();
  useComparisonStore.getState().cancel(Date.now());
}

/** Unmount cleanup; idle-safe no-op when nothing is running. */
export function disposeComparison(): void {
  client?.dispose();
  client = null;
  if (useComparisonStore.getState().status === 'running') {
    useComparisonStore.getState().cancel(Date.now());
  }
}

export function activeComparisonTaskId(): number | null {
  return client?.runningTaskId ?? null;
}
