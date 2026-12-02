// localStorage mock for node environment (feedback / telemetry tests).
if (typeof localStorage === 'undefined') {
  class MockStorage {
    private data: Record<string, string> = {};
    getItem(key: string) { return this.data[key] ?? null; }
    setItem(key: string, value: string) { this.data[key] = String(value); }
    removeItem(key: string) { delete this.data[key]; }
    clear() { this.data = {}; }
    get length() { return Object.keys(this.data).length; }
    key(index: number) { return Object.keys(this.data)[index] ?? null; }
  }
  // `configurable` matters: Node versions that ship no built-in localStorage
  // create this property from scratch, and a non-configurable one cannot be
  // overridden by tests that simulate a throwing storage (opaque origin,
  // Safari private mode). Making it configurable keeps the mock replaceable.
  Object.defineProperty(globalThis, 'localStorage', {
    value: new MockStorage(),
    configurable: true,
  });
}

// jest-dom matchers (toBeInTheDocument etc.).
import '@testing-library/jest-dom/vitest';

