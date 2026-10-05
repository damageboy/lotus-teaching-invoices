import { invoke } from '@tauri-apps/api/core';
import { getAccessToken } from '../gmail/auth';
import { logInfo, logError } from '../logger';
import type { CalendarAccessRole } from '../types';

export interface CalendarListEntry {
  id: string;
  summary: string;
  accessRole?: CalendarAccessRole;
}

interface CalendarListDependencies {
  getAccessToken: typeof getAccessToken;
  invoke: <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
}

interface CalendarListOptions {
  interactive?: boolean;
}

const calendarListDependencies: CalendarListDependencies = {
  getAccessToken,
  invoke,
};

function calendarAccessRole(value: unknown): CalendarAccessRole | undefined {
  return value === 'owner' || value === 'writer' || value === 'reader' || value === 'freeBusyReader'
    ? value
    : undefined;
}

function mapCalendarListEntries(items: unknown): CalendarListEntry[] {
  if (!Array.isArray(items)) return [];
  return items.map((item: any) => {
    const accessRole = calendarAccessRole(item.accessRole);
    return {
      id: item.id,
      summary: item.summary,
      ...(accessRole ? { accessRole } : {}),
    };
  });
}

/** Pure mapper: extracts id, summary, and a validated role from a calendarList API response. */
export function mapCalendarListResponse(data: any): CalendarListEntry[] {
  return mapCalendarListEntries(data?.items);
}

/** Fetches the list of calendars visible to the authenticated user. */
export async function listCalendars(
  dependencies: CalendarListDependencies = calendarListDependencies,
  options: CalendarListOptions = {}
): Promise<CalendarListEntry[]> {
  const token = await dependencies.getAccessToken({ interactive: options.interactive === true });
  logInfo('Fetching calendar list from Google Calendar API...');
  try {
    const response = await dependencies.invoke<unknown>('list_calendars', {
      accessToken: token,
    });
    const calendars = mapCalendarListEntries(response);
    logInfo(`Found ${calendars.length} calendars`);
    return calendars;
  } catch (error) {
    logError(`Failed to fetch calendar list: ${calendarErrorMessage(error)}`);
    throw error;
  }
}

export function calendarErrorMessage(error: unknown): string {
  if (typeof error === 'object' && error !== null) {
    const message =
      'message' in error && typeof error.message === 'string' ? error.message : undefined;
    const code = 'code' in error && typeof error.code === 'string' ? error.code : undefined;
    if (message && code) return `${message} (${code})`;
    if (message) return message;
    if (code) return `Google Calendar request failed (${code})`;
  }
  return String(error);
}
