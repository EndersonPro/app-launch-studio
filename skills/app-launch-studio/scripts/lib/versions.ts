/** Tool versions this release was verified with. */
export const VERSIONS = {
  bunMin: "1.4.5",
  /** What e2e 0.26 asks for (`runner: e2e` only). */
  nodeMin: "22.22.3",
  agentDeviceMin: "0.22.0",
  /** assets/stage and the films use let-chains (edition 2024). */
  rustMin: "1.88.0",
  /** The engine of 3D films, pinned in assets/stage/Cargo.toml too. */
  fframes: "1.5.0",
} as const;
