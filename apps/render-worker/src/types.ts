import type { RenderClaim, RenderHeartbeat, RenderWorkerStatus } from "@marble-studio/shared-types";

/** Worker-side aliases for the normative internal API schemas. */
export type RenderClaimInput = RenderClaim;
export type RenderHeartbeatInput = RenderHeartbeat;
export type RenderWorkerStatusInput = RenderWorkerStatus;

export type WorkerJobStatus = RenderWorkerStatus["status"];

/** Validated trace facts shared by the job runner and the manifest. */
export interface VerifiedTrace {
  mstBytes: number;
  eventsBytes: number;
  totalBytes: number;
  marbleCount: number;
  snapshotCount: number;
  snapshotIntervalTicks: number;
  durationTicks: number;
  simulationVersion: string;
  simulationVersionCode: number;
  runId: string;
  seed: string;
  eventCount: number;
  hasVelocity: boolean;
  combinedChecksum: string;
  footerChecksum: string;
}

export interface SegmentRecord {
  index: number;
  firstFrame: number;
  frameCount: number;
  bytes: number;
  sha256: string;
  codecConfigHash: string | null;
  firstPtsUs: number;
  path: string;
}

export interface EncodedFrameMessage {
  frameIndex: number;
  payload: Buffer;
}
