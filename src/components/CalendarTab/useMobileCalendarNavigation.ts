import { useCallback, useEffect, useRef, useState } from 'react';
import { useBackDismiss } from '../../hooks/useBackDismiss.js';
import type { ParsedClass } from '../../lib/types.js';
import { initialMobileDate, selectedDateForMonth } from './calendar-model.js';

type MobileCalendarLevel = 'month' | 'agenda' | 'details';

interface Options {
  enabled: boolean;
  activationKey: number;
  year: number;
  month: number;
  classes: ParsedClass[];
}

interface SelectedLesson {
  lesson: ParsedClass;
  anchor: HTMLButtonElement;
}

// Month → Agenda → Details stack; each level above Month owns one Back entry.
export function useMobileCalendarNavigation({
  enabled,
  activationKey,
  year,
  month,
  classes,
}: Options) {
  const [level, setLevel] = useState<MobileCalendarLevel>('month');
  const [selectedDate, setSelectedDate] = useState(() =>
    initialMobileDate(year, month, classes, new Date())
  );
  const [selectedLesson, setSelectedLesson] = useState<SelectedLesson | null>(null);
  const [agendaFocusRequest, setAgendaFocusRequest] = useState(0);
  const [monthFocusRequest, setMonthFocusRequest] = useState(0);
  const initialSelectionPending = useRef(classes.length === 0);
  const previousClassCount = useRef(classes.length);

  const resetToMonth = useCallback(() => {
    setSelectedLesson(null);
    setLevel('month');
  }, []);

  const showAgenda = useCallback(() => {
    if (level !== 'details') return;
    const anchor = selectedLesson?.anchor;
    setLevel('agenda');
    setSelectedLesson(null);
    queueMicrotask(() => {
      if (anchor?.isConnected) anchor.focus();
      else setAgendaFocusRequest((request) => request + 1);
    });
  }, [level, selectedLesson]);

  useBackDismiss(enabled && level !== 'month', () => {
    resetToMonth();
    setMonthFocusRequest((request) => request + 1);
  });
  useBackDismiss(enabled && level === 'details', showAgenda);

  const openAgenda = useCallback(
    (date: string) => {
      if (!enabled || level !== 'month') return;
      initialSelectionPending.current = false;
      setSelectedDate(date);
      setLevel('agenda');
      setAgendaFocusRequest((request) => request + 1);
    },
    [enabled, level]
  );

  const selectAgendaDate = useCallback((date: string) => {
    initialSelectionPending.current = false;
    setSelectedDate(date);
  }, []);

  const openDetails = useCallback(
    (lesson: ParsedClass, anchor: HTMLButtonElement) => {
      if (!enabled || level !== 'agenda') return;
      setSelectedLesson({ lesson, anchor });
      setLevel('details');
    },
    [enabled, level]
  );

  const changeMonth = useCallback((change: () => void) => {
    initialSelectionPending.current = false;
    change();
  }, []);

  // Re-selecting the Calendar tab or leaving the mobile layout returns to Month.
  useEffect(resetToMonth, [activationKey, enabled, resetToMonth]);

  useEffect(() => {
    setSelectedDate((current) => selectedDateForMonth(current, year, month));
  }, [month, year]);

  useEffect(() => {
    if (initialSelectionPending.current && previousClassCount.current === 0 && classes.length > 0) {
      setSelectedDate(initialMobileDate(year, month, classes, new Date()));
      initialSelectionPending.current = false;
    }
    previousClassCount.current = classes.length;
  }, [classes, month, year]);

  return {
    level,
    selectedDate,
    selectedLesson: selectedLesson?.lesson ?? null,
    selectedLessonAnchor: selectedLesson?.anchor ?? null,
    agendaFocusRequest,
    monthFocusRequest,
    openAgenda,
    selectAgendaDate,
    openDetails,
    closeDetails: showAgenda,
    changeMonth,
  };
}
