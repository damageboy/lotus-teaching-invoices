import { useEffect, useMemo, useState } from 'react';
import type { CurrentInvoiceSource } from '../lib/drive/invoiceCatalog';
import { SETUP_DISCOVERY_SOURCES } from '../lib/drive/invoiceSourceSignature';
import {
  buildCurrentInvoiceSources,
  currentInvoiceSourceInputKey,
  visibleCurrentInvoiceSourceBuild,
  type CurrentInvoiceSourceBuild,
} from '../lib/invoice/rows';
import { logInfo } from '../lib/logger';
import type { AppConfig, ParsedClass } from '../lib/types';

const NO_BUILD: CurrentInvoiceSourceBuild = {
  inputKey: null,
  sources: [],
  issues: [],
  error: null,
};

/**
 * Builds current invoice sources from classes and config while `enabled` (setup ready) and
 * hands them to Drive via `publish`; until a build matches the inputs Drive sees the
 * setup-discovery context with no sources.
 */
export function useInvoiceSources(
  classes: ParsedClass[],
  config: AppConfig,
  enabled: boolean,
  publish: (sources: readonly CurrentInvoiceSource[], contextKey: string) => void
) {
  const inputKey = useMemo(() => currentInvoiceSourceInputKey(classes, config), [classes, config]);
  const [build, setBuild] = useState(NO_BUILD);

  useEffect(() => {
    if (!enabled) {
      setBuild(NO_BUILD);
      return;
    }
    let cancelled = false;
    buildCurrentInvoiceSources(classes, config).then(
      ({ sources, issues }) => {
        if (!cancelled) setBuild({ inputKey, sources, issues, error: null });
      },
      (cause) => {
        if (cancelled) return;
        const error = cause instanceof Error ? cause.message : String(cause);
        logInfo(`Current invoice sources unavailable: ${error}`);
        setBuild({ inputKey, sources: [], issues: [], error });
      }
    );
    return () => {
      cancelled = true;
    };
  }, [classes, config, enabled, inputKey]);

  const visible = visibleCurrentInvoiceSourceBuild(inputKey, build);
  useEffect(() => {
    if (visible.ready) publish(visible.sources, inputKey);
    else publish([], SETUP_DISCOVERY_SOURCES);
  }, [inputKey, publish, visible.ready, visible.sources]);
  return visible;
}
