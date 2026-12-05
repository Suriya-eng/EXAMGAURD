import type { FaultType } from './types.ts';

export interface SandboxState {
  activeFault: FaultType | null;
  faultStartedAt: string | null;
  containerHealthy: boolean;
  dbPoolHealthy: boolean;
  activeReplicas: number;
  consecutiveRecoveryFailures: number;
  circuitBreakerTrippedUntil: number | null;
  totalRequests: number;
  http4xx: number;
  http5xx: number;
  recentLatenciesMs: number[];
  recentRequestsTimestamps: number[];
}

export const sandboxState: SandboxState = {
  activeFault: null,
  faultStartedAt: null,
  containerHealthy: true,
  dbPoolHealthy: true,
  activeReplicas: 2,
  consecutiveRecoveryFailures: 0,
  circuitBreakerTrippedUntil: null,
  totalRequests: 0,
  http4xx: 0,
  http5xx: 0,
  recentLatenciesMs: [],
  recentRequestsTimestamps: [],
};

export function recordHttpMetric(statusCode: number, latencyMs: number): void {
  sandboxState.totalRequests += 1;
  if (statusCode >= 400 && statusCode < 500) {
    sandboxState.http4xx += 1;
  } else if (statusCode >= 500) {
    sandboxState.http5xx += 1;
  }
  sandboxState.recentLatenciesMs.push(latencyMs);
  if (sandboxState.recentLatenciesMs.length > 50) {
    sandboxState.recentLatenciesMs.shift();
  }
  const now = Date.now();
  sandboxState.recentRequestsTimestamps.push(now);
  const cutoff = now - 60_000;
  while (
    sandboxState.recentRequestsTimestamps.length > 0 &&
    sandboxState.recentRequestsTimestamps[0] < cutoff
  ) {
    sandboxState.recentRequestsTimestamps.shift();
  }
}

export function triggerSandboxFault(fault: FaultType): void {
  sandboxState.activeFault = fault;
  sandboxState.faultStartedAt = new Date().toISOString();
  if (fault === 'CONTAINER_CRASH') {
    sandboxState.containerHealthy = false;
    sandboxState.dbPoolHealthy = true;
  } else if (fault === 'DB_CONNECTION_FAILURE') {
    sandboxState.dbPoolHealthy = false;
    sandboxState.containerHealthy = true;
  } else {
    sandboxState.containerHealthy = true;
    sandboxState.dbPoolHealthy = true;
  }
}

export function resetSandboxState(): void {
  sandboxState.activeFault = null;
  sandboxState.faultStartedAt = null;
  sandboxState.containerHealthy = true;
  sandboxState.dbPoolHealthy = true;
  sandboxState.activeReplicas = 2;
  sandboxState.consecutiveRecoveryFailures = 0;
  sandboxState.circuitBreakerTrippedUntil = null;
}
