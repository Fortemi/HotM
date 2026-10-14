import { captureDataContext, ContextChangedError, getDataContextRevision } from './data-context';
import { SystemCompatibilityContractError } from './systemCompatibilityError';
import type { createSystemCompatibilityApi, SystemCompatibilityResponse } from './systemCompatibility';

export type CompatibilityAdmissionState = 'unresolved' | 'checking' | 'compatible' | 'blocked';

export interface CompatibilityAdmissionSnapshot {
  state: CompatibilityAdmissionState;
  response: SystemCompatibilityResponse | null;
  error: SystemCompatibilityContractError | null;
}

export function createCompatibilityAdmissionGate(
  compatibilityApi: ReturnType<typeof createSystemCompatibilityApi>,
) {
  let snapshot: CompatibilityAdmissionSnapshot = {
    state: 'unresolved',
    response: null,
    error: null,
  };
  let pending: Promise<SystemCompatibilityResponse> | null = null;
  let contextRevision = getDataContextRevision();
  let generation = 0;

  const reset = (): void => {
    generation += 1;
    contextRevision = getDataContextRevision();
    pending = null;
    snapshot = { state: 'unresolved', response: null, error: null };
  };
  const syncContext = (): void => {
    if (contextRevision !== getDataContextRevision()) reset();
  };

  const preflight = async (): Promise<SystemCompatibilityResponse> => {
    syncContext();
    if (snapshot.state === 'compatible' && snapshot.response) return snapshot.response;
    if (snapshot.state === 'blocked' && snapshot.error) throw snapshot.error;
    if (pending) return pending;

    snapshot = { state: 'checking', response: null, error: null };
    const context = captureDataContext();
    const started = generation;
    const assertCurrent = (): void => {
      if (started !== generation) throw new ContextChangedError();
      context.assertCurrent();
    };
    pending = compatibilityApi.get()
      .then((response) => {
        assertCurrent();
        snapshot = { state: 'compatible', response, error: null };
        return response;
      })
      .catch((cause: unknown) => {
        assertCurrent();
        const error = cause instanceof SystemCompatibilityContractError
          ? cause
          : new SystemCompatibilityContractError(
            'compatibility_unavailable',
            `Fortemi compatibility could not be established: ${cause instanceof Error ? cause.message : String(cause)}`,
          );
        snapshot = { state: 'blocked', response: null, error };
        throw error;
      })
      .finally(() => {
        context.close();
        if (started === generation) pending = null;
      });
    return pending;
  };

  return {
    preflight,
    async requireRemoteMutation(): Promise<void> {
      await preflight();
    },
    getSnapshot(): CompatibilityAdmissionSnapshot {
      syncContext();
      return snapshot;
    },
    reset,
  };
}
