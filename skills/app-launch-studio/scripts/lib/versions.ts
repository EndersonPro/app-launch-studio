/** Tool versions this release was verified with. */
export const VERSIONS = {
  bunMin: "1.4.5",
  /** HyperFrames requires Node >= 22.19. */
  nodeMin: "22.19.0",
  /** Pinned so every render of a production uses the same engine. */
  hyperframes: "0.10.46",
  agentDeviceMin: "0.22.0",
  /** assets/stage and the films use let-chains (edition 2024). */
  rustMin: "1.88.0",
  /** The engine of 3D films, pinned in assets/stage/Cargo.toml too. */
  fframes: "1.5.0",
} as const;

/** How every HyperFrames call is launched. */
export const HYPERFRAMES_CMD = ["npx", "-y", `hyperframes@${VERSIONS.hyperframes}`] as const;
