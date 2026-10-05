import { useCallback, useEffect, useState } from 'react';
import {
  installDriveConfigPointer,
  readDriveConfigPointer,
  type DriveConfigPointerRead,
} from '../lib/drive/configPointer';

export interface DriveConfigPointerState {
  loaded: boolean;
  /** `null` until read, or when the read failed. */
  value: DriveConfigPointerRead | null;
  error: string | null;
  install(fileId: string, expectedRaw: string | null): Promise<{ raw: string; fileId: string }>;
}

/** Reads the local pointer to the selected Drive config and installs replacements. */
export function useDriveConfigPointer(): DriveConfigPointerState {
  const [state, setState] = useState<Omit<DriveConfigPointerState, 'install'>>({
    loaded: false,
    value: null,
    error: null,
  });
  useEffect(() => {
    let cancelled = false;
    readDriveConfigPointer().then(
      (value) => {
        if (!cancelled) setState({ loaded: true, value, error: null });
      },
      (cause) => {
        if (!cancelled) setState({ loaded: true, value: null, error: String(cause) });
      }
    );
    return () => {
      cancelled = true;
    };
  }, []);
  const install = useCallback(async (fileId: string, expectedRaw: string | null) => {
    const installed = await installDriveConfigPointer(fileId, expectedRaw);
    setState({
      loaded: true,
      value: { kind: 'valid', raw: installed.raw, fileId: installed.fileId },
      error: null,
    });
    return installed;
  }, []);
  return { ...state, install };
}
