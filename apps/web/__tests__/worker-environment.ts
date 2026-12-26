import { vi } from "vitest";

// happy-dom has streams but no Web Worker. Exercise the real synchronous implementation.
vi.mock("../src/utils/feature-check", async (original) => ({
  ...(await original<typeof import("../src/utils/feature-check")>()),
  isTransferableStreamsSupported: () => false
}));
