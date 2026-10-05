import { useCallback, useEffect, useRef, useState } from 'react';
import type { AppTab } from '../components/mobile/MobileNavigation';
import { initialMobileTabState, selectMobileTab } from '../components/mobile/mobile-tab-state';
import type { SetupReadiness } from '../lib/setup/readiness';
import { useSetupOnboarding } from './useSetupOnboarding';

/**
 * Tab selection plus setup gating: blocked setup pins Rates; the first resolved check and a
 * setup completed from Welcome land on Calendar; completion after dismissal stays put.
 */
export function useAppTabs(readiness: SetupReadiness, verifyingConfiguredStartup: boolean) {
  const onboarding = useSetupOnboarding(readiness);
  const [tabState, setTabState] = useState(initialMobileTabState);
  const initialCheckResolvedRef = useRef(false);
  const completionOriginRef = useRef<'welcome' | 'dismissed' | null>(null);
  const setupBlocked = readiness.status !== 'ready' && !verifyingConfiguredStartup;

  useEffect(() => {
    if (setupBlocked && tabState.activeTab !== 'rates') {
      setTabState((state) => ({ ...state, activeTab: 'rates' }));
    }
  }, [setupBlocked, tabState.activeTab]);

  useEffect(() => {
    const firstResolution = readiness.status !== 'checking' && !initialCheckResolvedRef.current;
    if (firstResolution) initialCheckResolvedRef.current = true;
    if (onboarding.open) completionOriginRef.current = 'welcome';
    if (readiness.status !== 'ready') return;
    if (completionOriginRef.current === 'welcome') {
      setTabState((state) => selectMobileTab(state, 'calendar'));
    } else if (firstResolution) {
      setTabState((state) => ({ ...state, activeTab: 'calendar' }));
    }
    completionOriginRef.current = null;
  }, [onboarding.open, readiness.status]);

  const dismissOnboarding = useCallback(() => {
    completionOriginRef.current = 'dismissed';
    onboarding.dismiss();
  }, [onboarding]);

  /** Desktop selection; mobile selection also counts Calendar activations. */
  const selectTab = useCallback((tab: AppTab, mobile = false) => {
    setTabState((state) => (mobile ? selectMobileTab(state, tab) : { ...state, activeTab: tab }));
  }, []);

  return {
    activeTab: tabState.activeTab,
    visibleTab: setupBlocked ? ('rates' as const) : tabState.activeTab,
    calendarActivation: tabState.calendarActivation,
    disabledTabs: (verifyingConfiguredStartup
      ? ['invoices', 'income']
      : setupBlocked
        ? ['calendar', 'invoices', 'income']
        : []) as readonly AppTab[],
    setupBlocked,
    selectTab,
    onboardingStep: onboarding.step,
    wizardOpen:
      onboarding.open ||
      (readiness.status === 'checking' && completionOriginRef.current === 'welcome'),
    dismissOnboarding,
    /** Show the bare loading screen until the first setup check resolves. */
    initialLoading:
      readiness.status === 'checking' &&
      !initialCheckResolvedRef.current &&
      !verifyingConfiguredStartup,
  };
}
