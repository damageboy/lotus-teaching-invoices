import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { StagedDriveRoot } from '../lib/drive/folders.js';
import type { CurrentInvoiceSource, DriveInvoiceEntry } from '../lib/drive/invoiceCatalog.js';
import {
  SETUP_DISCOVERY_SOURCES,
  invoiceSourceSignature,
} from '../lib/drive/invoiceSourceSignature.js';
import {
  DriveInvoiceStore,
  DriveStoreError,
  type DriveConfigCandidate,
  type DriveRecoveryIssue,
  type DriveStoreSnapshot,
  type FinalizationInput,
} from '../lib/drive/invoiceStore.js';
import type { DriveConfigSnapshot } from '../lib/drive/configFile.js';
import type { DriveConfigPointerRead } from '../lib/drive/configPointer.js';
import type { AppConfig } from '../lib/types.js';

export type DriveInvoicesStatus =
  | 'authorizationRequired'
  | 'unconfigured'
  | 'confirmationRequired'
  | 'loading'
  | 'ready'
  | 'offline'
  | 'blocked';

export interface DriveInvoicesState {
  status: DriveInvoicesStatus;
  configSnapshot: DriveConfigSnapshot | null;
  snapshot: DriveStoreSnapshot | null;
  error: DriveStoreError | null;
  operationKey: string | null;
  recovery: DriveRecoveryState | null;
  /** Current invoice sources the store reconciles against. */
  sources: readonly CurrentInvoiceSource[];
  /** Replaces the current invoice sources; a changed signature queues a rescan. */
  setSources(sources: readonly CurrentInvoiceSource[], contextKey: string): void;
  refresh(): Promise<void>;
  resolveRoot(staged: StagedDriveRoot, initialConfig?: AppConfig): Promise<DriveRootResolution>;
  completeNewRoot(staged: StagedDriveRoot, config: AppConfig): Promise<DriveStoreSnapshot>;
  confirmRecoveryCandidate(fileId: string): Promise<DriveStoreSnapshot>;
  saveConfig(next: AppConfig, base?: DriveConfigSnapshot | null): Promise<DriveConfigSnapshot>;
  finalize(input: FinalizationInput): Promise<DriveInvoiceEntry>;
  refinalize(input: FinalizationInput, entry: DriveInvoiceEntry): Promise<DriveInvoiceEntry>;
  importHistorical(entry: DriveInvoiceEntry): Promise<DriveInvoiceEntry>;
  downloadVerified(entry: DriveInvoiceEntry): Promise<Uint8Array>;
}

export type DriveRootResolution =
  | { kind: 'activated'; snapshot: DriveStoreSnapshot }
  | { kind: 'confirmationRequired'; recovery: DriveRecoveryState }
  | { kind: 'calendarRequired'; stagedRoot: StagedDriveRoot };

export interface DriveRecoveryState {
  candidates: readonly DriveConfigCandidate[];
  issues: readonly DriveRecoveryIssue[];
  previousPointerRaw: string | null;
}

type DriveInvoiceStoreController = Pick<
  DriveInvoiceStore,
  | 'loadConfigByFileId'
  | 'loadInvoicesForConfig'
  | 'discoverRecovery'
  | 'inspectRecoveryFolder'
  | 'adoptRecoveryCandidate'
  | 'refresh'
  | 'rescanInvoices'
  | 'activateRoot'
  | 'saveConfig'
  | 'finalize'
  | 'refinalize'
  | 'importHistorical'
  | 'downloadVerified'
>;

export interface UseDriveInvoicesOptions {
  store: DriveInvoiceStoreController;
  authorizationIncarnation: number;
  discoveryEnabled: boolean;
  /** Local pointer to the selected Drive config; `null` until it has been read. */
  pointer: DriveConfigPointerRead | null;
  installPointer(
    fileId: string,
    expectedRaw: string | null
  ): Promise<{ raw: string; fileId: string }>;
}

/** Results are only published while the identity they started under is still current. */
interface Identity {
  store: DriveInvoiceStoreController;
  authorizationIncarnation: number;
  pointerKey: string;
}

interface Model extends Pick<
  DriveInvoicesState,
  'status' | 'configSnapshot' | 'snapshot' | 'error' | 'operationKey' | 'recovery'
> {
  identity: Identity;
}

type Fields = Partial<Omit<Model, 'identity'>>;
type Patch = Fields | ((model: Model) => Fields);

interface MutationContext {
  store: DriveInvoiceStoreController;
  options: UseDriveInvoicesOptions;
  sources: readonly CurrentInvoiceSource[];
  /** Throws when the identity changed since the mutation was requested. */
  guard(): void;
  publish(patch: Patch): void;
}

function initialModel(identity: Identity): Model {
  return {
    identity,
    status: 'loading',
    configSnapshot: null,
    snapshot: null,
    error: null,
    operationKey: null,
    recovery: null,
  };
}

/**
 * Moves the model to a new identity. Installing a pointer to the config already loaded (setup or
 * recovery) keeps the loaded state; any other identity change starts over.
 */
function rebase(model: Model, identity: Identity, pointer: DriveConfigPointerRead | null): Model {
  if (model.identity === identity) return model;
  const sameAccount =
    model.identity.store === identity.store &&
    model.identity.authorizationIncarnation === identity.authorizationIncarnation;
  return sameAccount &&
    pointer?.kind === 'valid' &&
    model.snapshot?.config.file.id === pointer.fileId
    ? { ...model, identity }
    : initialModel(identity);
}

function ready(snapshot: DriveStoreSnapshot): Patch {
  return {
    status: 'ready',
    snapshot,
    configSnapshot: snapshot.config,
    recovery: null,
    error: null,
  };
}

function normalizeError(error: unknown): DriveStoreError {
  if (error instanceof DriveStoreError) return error;
  return new DriveStoreError(
    'invalidState',
    error instanceof Error ? error.message : `${error}`,
    false
  );
}

/** Publishes a failure; `discovery` failures also drop recovery and conclusive snapshots. */
function failed(error: DriveStoreError, discovery: boolean): Patch {
  const code = error.code;
  const status =
    code === 'authorizationRequired' || code === 'unconfigured' || code === 'offline'
      ? code
      : 'blocked';
  const conclusive = discovery && (code === 'authorizationRequired' || code === 'unconfigured');
  return (state) => ({
    status,
    error,
    snapshot: error.snapshot ?? (conclusive ? null : state.snapshot),
    configSnapshot: error.snapshot?.config ?? state.configSnapshot,
    ...(discovery ? { recovery: null } : {}),
  });
}

function obsoleteError(started: Identity, current: Identity): DriveStoreError {
  return started.store !== current.store ||
    started.authorizationIncarnation !== current.authorizationIncarnation
    ? new DriveStoreError(
        'authorizationRequired',
        'Google authorization changed before the Drive operation completed',
        true
      )
    : new DriveStoreError(
        'invalidState',
        'Drive configuration selection changed before the Drive operation completed',
        true
      );
}

function rootKey(staged: StagedDriveRoot): string {
  return `${staged.root.driveId ?? 'my-drive'}:${staged.root.folderId}`;
}

/**
 * Owns the Drive invoice store for the current (store, authorization, pointer) identity. Every
 * store call runs through one FIFO queue because the store keeps last-writer-wins state
 * (current sources, snapshot, selected config); queued refreshes coalesce.
 */
export function useDriveInvoices(options: UseDriveInvoicesOptions): DriveInvoicesState {
  const [sourceState, setSourceState] = useState({
    sources: [] as readonly CurrentInvoiceSource[],
    signature: invoiceSourceSignature(SETUP_DISCOVERY_SOURCES, []),
  });
  const { sources, signature } = sourceState;
  const pointerKey = JSON.stringify(options.pointer);
  const identity = useMemo<Identity>(
    () => ({
      store: options.store,
      authorizationIncarnation: options.authorizationIncarnation,
      pointerKey,
    }),
    [options.store, options.authorizationIncarnation, pointerKey]
  );
  const [model, setModel] = useState(() => initialModel(identity));
  const modelRef = useRef(model);
  const latestRef = useRef({ options, identity, sources });
  const mountedRef = useRef(false);
  const queueRef = useRef<Promise<unknown>>(Promise.resolve());
  const pendingRefreshRef = useRef<{ full: boolean; promise: Promise<void> } | null>(null);

  useLayoutEffect(() => {
    latestRef.current = { options, identity, sources };
    if (modelRef.current.identity !== identity) {
      modelRef.current = rebase(modelRef.current, identity, options.pointer);
      setModel(modelRef.current);
    }
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const publish = useCallback((token: Identity, patch: Patch): void => {
    const current = modelRef.current;
    if (!mountedRef.current || current.identity !== token) return;
    modelRef.current = { ...current, ...(typeof patch === 'function' ? patch(current) : patch) };
    setModel(modelRef.current);
  }, []);

  const enqueue = useCallback(<T>(task: () => Promise<T>): Promise<T> => {
    const run = queueRef.current.then(task);
    queueRef.current = run.catch(() => undefined);
    return run;
  }, []);

  const runRefresh = useCallback(
    async (full: boolean): Promise<void> => {
      const { options: current, identity: token, sources } = latestRef.current;
      const { store, pointer } = current;
      if (!mountedRef.current || pointer === null) return;
      const configured = modelRef.current.snapshot !== null;
      publish(token, { status: configured ? 'ready' : 'loading', error: null });
      const isCurrent = () => mountedRef.current && latestRef.current.identity === token;
      try {
        if (configured) {
          publish(
            token,
            ready(full ? await store.refresh(sources) : await store.rescanInvoices(sources))
          );
          return;
        }
        let snapshot: DriveStoreSnapshot | null = null;
        let recoveryError: DriveStoreError | null = null;
        if (pointer.kind === 'valid') {
          try {
            const configSnapshot = await store.loadConfigByFileId(pointer.fileId);
            if (!isCurrent()) return;
            publish(token, { configSnapshot });
            snapshot = await store.loadInvoicesForConfig(configSnapshot, sources);
          } catch (cause) {
            recoveryError = normalizeError(cause);
            if (
              recoveryError.retryable ||
              recoveryError.code === 'authorizationRequired' ||
              recoveryError.code === 'offline'
            ) {
              throw recoveryError;
            }
          }
        }
        if (snapshot !== null) {
          publish(token, ready(snapshot));
          return;
        }
        if (!isCurrent()) return;
        const discovered = await store.discoverRecovery();
        publish(token, {
          status: discovered.candidates.length === 0 ? 'unconfigured' : 'confirmationRequired',
          snapshot: null,
          recovery: { ...discovered, previousPointerRaw: pointer.raw },
          error: recoveryError,
        });
      } catch (cause) {
        const error = normalizeError(cause);
        publish(token, failed(error, true));
        if (isCurrent()) throw error;
      }
    },
    [publish]
  );

  /** Queues a refresh, joining one that is queued but not yet started. */
  const requestRefresh = useCallback(
    (full: boolean): Promise<void> => {
      const pending = pendingRefreshRef.current;
      if (pending !== null) {
        pending.full ||= full;
        return pending.promise;
      }
      const entry = { full, promise: Promise.resolve() };
      entry.promise = enqueue(() => {
        pendingRefreshRef.current = null;
        return runRefresh(entry.full);
      });
      pendingRefreshRef.current = entry;
      return entry.promise;
    },
    [enqueue, runRefresh]
  );

  const mutate = useCallback(
    <T>(key: string, run: (context: MutationContext) => Promise<T>): Promise<T> => {
      const token = latestRef.current.identity;
      return enqueue(async () => {
        const guard = () => {
          const current = latestRef.current.identity;
          if (!mountedRef.current || current !== token) throw obsoleteError(token, current);
        };
        guard();
        publish(token, { operationKey: key });
        try {
          const result = await run({
            store: token.store,
            options: latestRef.current.options,
            sources: latestRef.current.sources,
            guard,
            publish: (patch) => publish(token, patch),
          });
          guard();
          return result;
        } catch (cause) {
          guard();
          const error = normalizeError(cause);
          publish(token, failed(error, false));
          throw error;
        } finally {
          publish(token, (state) => (state.operationKey === key ? { operationKey: null } : {}));
        }
      });
    },
    [enqueue, publish]
  );

  const refresh = useCallback(() => requestRefresh(true), [requestRefresh]);

  const setSources = useCallback(
    (next: readonly CurrentInvoiceSource[], contextKey: string): void => {
      const nextSignature = invoiceSourceSignature(contextKey, next);
      setSourceState((current) =>
        current.signature === nextSignature ? current : { sources: next, signature: nextSignature }
      );
    },
    []
  );

  const confirmRecoveryCandidate = useCallback(
    (fileId: string): Promise<DriveStoreSnapshot> => {
      const recovery = modelRef.current.recovery;
      if (recovery === null || !recovery.candidates.some((c) => c.fileId === fileId)) {
        return Promise.reject(
          new DriveStoreError(
            'invalidState',
            'Drive recovery candidate is no longer available',
            false
          )
        );
      }
      return mutate(
        `confirmRecovery:${fileId}`,
        async ({ store, options: current, sources: currentSources, guard, publish }) => {
          const adopted = await store.adoptRecoveryCandidate(fileId, currentSources);
          guard();
          await current.installPointer(fileId, recovery.previousPointerRaw);
          guard();
          publish(ready(adopted));
          return adopted;
        }
      );
    },
    [mutate]
  );

  const resolveRoot = useCallback(
    (staged: StagedDriveRoot, initialConfig?: AppConfig): Promise<DriveRootResolution> =>
      mutate(
        `resolveRoot:${rootKey(staged)}`,
        async ({ store, options: current, sources: currentSources, guard, publish }) => {
          const configured = modelRef.current.snapshot !== null;
          if (current.pointer === null || configured) {
            const activated = await store.activateRoot(
              staged,
              currentSources,
              configured ? undefined : initialConfig
            );
            publish(ready(activated));
            return { kind: 'activated', snapshot: activated };
          }
          const discovered = await store.inspectRecoveryFolder(staged.root.folderId);
          guard();
          if (discovered.candidates.length === 0)
            return { kind: 'calendarRequired', stagedRoot: staged };
          const recovery = { ...discovered, previousPointerRaw: current.pointer.raw };
          publish({ status: 'confirmationRequired', snapshot: null, recovery, error: null });
          return { kind: 'confirmationRequired', recovery };
        }
      ),
    [mutate]
  );

  const completeNewRoot = useCallback(
    (staged: StagedDriveRoot, config: AppConfig): Promise<DriveStoreSnapshot> =>
      mutate(
        `completeNewRoot:${rootKey(staged)}`,
        async ({ store, options: current, sources: currentSources, guard, publish }) => {
          const activated = await store.activateRoot(staged, currentSources, config);
          guard();
          if (current.pointer !== null) {
            await current.installPointer(activated.config.file.id, current.pointer.raw);
            guard();
          }
          publish(ready(activated));
          return activated;
        }
      ),
    [mutate]
  );

  const saveConfig = useCallback(
    (next: AppConfig, base?: DriveConfigSnapshot | null): Promise<DriveConfigSnapshot> =>
      mutate('saveConfig', async ({ store, sources: currentSources, guard, publish }) => {
        const snapshot = modelRef.current.snapshot;
        if (snapshot === null) {
          throw new DriveStoreError(
            'unconfigured',
            'Drive invoice storage is not configured',
            false
          );
        }
        const saved = await store.saveConfig(
          { ...snapshot, config: base ?? snapshot.config },
          next,
          currentSources,
          guard
        );
        publish(ready(saved));
        return saved.config;
      }),
    [mutate]
  );

  const finalize = useCallback(
    (input: FinalizationInput): Promise<DriveInvoiceEntry> =>
      mutate(
        `finalize:${input.key.studioSlug}:${input.key.monthKey}`,
        async ({ store, publish }) => {
          const result = await store.finalize(input);
          publish(ready(result.snapshot));
          return result.entry;
        }
      ),
    [mutate]
  );

  const refinalize = useCallback(
    (input: FinalizationInput, entry: DriveInvoiceEntry): Promise<DriveInvoiceEntry> =>
      mutate(`refinalize:${entry.file.id}`, async ({ store, publish }) => {
        const result = await store.refinalize(input, entry);
        publish(ready(result.snapshot));
        return result.entry;
      }),
    [mutate]
  );

  const downloadVerified = useCallback(
    (entry: DriveInvoiceEntry): Promise<Uint8Array> =>
      mutate(`download:${entry.file.id}`, ({ store }) => store.downloadVerified(entry)),
    [mutate]
  );

  const importHistorical = useCallback(
    (entry: DriveInvoiceEntry): Promise<DriveInvoiceEntry> =>
      mutate(`import:${entry.file.id}`, async ({ store, guard, publish }) => {
        const result = await store.importHistorical(entry, guard);
        publish(ready(result.snapshot));
        return result.entry;
      }),
    [mutate]
  );

  useEffect(() => {
    if (options.discoveryEnabled) void requestRefresh(false).catch(() => undefined);
  }, [options.discoveryEnabled, identity, signature, requestRefresh]);

  const visible = rebase(model, identity, options.pointer);
  return {
    status: visible.status,
    configSnapshot: visible.configSnapshot,
    snapshot: visible.snapshot,
    error: visible.error,
    operationKey: visible.operationKey,
    recovery: visible.recovery,
    sources,
    setSources,
    refresh,
    resolveRoot,
    completeNewRoot,
    confirmRecoveryCandidate,
    saveConfig,
    finalize,
    refinalize,
    importHistorical,
    downloadVerified,
  };
}
