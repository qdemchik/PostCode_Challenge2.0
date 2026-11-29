import { useEffect, useState } from 'react';

type ScanResult = 'pending' | 'placed' | 'answered';
const changed = 'postcode:scan-results';
const keyFor = (tripId: string) => `postcode.scan-results.${tripId}`;
const inMemory = new Map<string, Record<string, ScanResult>>();

export function readScanResults(tripId: string): Record<string, ScanResult> {
  const fallback = inMemory.get(tripId);
  if (fallback) return fallback;
  try {
    const value: unknown = JSON.parse(localStorage.getItem(keyFor(tripId)) ?? '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, ScanResult> : {};
  } catch {
    return {};
  }
}

export function recordScan(tripId: string, barcode: string, result: ScanResult, allowUndo = false) {
  const previous = readScanResults(tripId);
  if (!allowUndo && previous[barcode] === 'placed' && result !== 'placed') return;
  const results = { ...previous, [barcode]: result };
  try {
    localStorage.setItem(keyFor(tripId), JSON.stringify(results));
    inMemory.delete(tripId);
  } catch {
    inMemory.set(tripId, results);
  }
  dispatchEvent(new Event(changed));
}

export function pendingScans(tripId: string) {
  return Object.entries(readScanResults(tripId)).filter(([, result]) => result === 'pending').map(([barcode]) => barcode);
}

export function useScanResults(tripId: string) {
  const [results, setResults] = useState(() => readScanResults(tripId));
  useEffect(() => {
    const update = () => setResults(readScanResults(tripId));
    update();
    window.addEventListener(changed, update);
    window.addEventListener('storage', update);
    return () => {
      window.removeEventListener(changed, update);
      window.removeEventListener('storage', update);
    };
  }, [tripId]);
  return results;
}
