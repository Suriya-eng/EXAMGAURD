export type UserRole = 'STUDENT' | 'ADMIN' | 'SYSTEM_OPERATOR';

export type IncidentSeverity = 'INFO' | 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export type IncidentStatus =
  | 'DETECTED'
  | 'INVESTIGATING'
  | 'AWAITING_APPROVAL'
  | 'RECOVERING'
  | 'VERIFYING'
  | 'RESOLVED'
  | 'FAILED'
  | 'ESCALATED';

export type FaultType =
  | 'CONTAINER_CRASH'
  | 'HTTP_503_SPIKE'
  | 'HIGH_CPU'
  | 'HIGH_LATENCY'
  | 'DB_CONNECTION_FAILURE'
  | 'UNRECOVERABLE_FAULT';

export const ALLOWLISTED_RECOVERY_ACTIONS = [
  'RESTART_PORTAL_CONTAINER',
  'RESTART_API_WORKER',
  'RECYCLE_DB_POOL',
  'SCALE_PORTAL_REPLICAS',
  'ROLLBACK_DEPLOYMENT',
] as const;

export type RecoveryActionCode = (typeof ALLOWLISTED_RECOVERY_ACTIONS)[number];

export interface AuthUser {
  id: number;
  username: string;
  email: string;
  role: UserRole;
  fullName: string;
}

export interface MonitoringSnapshot {
  timestamp: string;
  cpuPercent: number;
  memoryPercent: number;
  diskPercent: number;
  networkRxKbps: number;
  networkTxKbps: number;
  apiResponseMs: number;
  requestRateRpm: number;
  totalRequests: number;
  http4xx: number;
  http5xx: number;
  errorRatePercent: number;
  dbConnected: boolean;
  dbLatencyMs: number;
  availabilityPercent: number;
  activeReplicas: number;
  isSimulated: boolean;
  activeFault: FaultType | null;
}

export interface AIAnalysisStructured {
  incident_category: string;
  severity: IncidentSeverity;
  probable_root_cause: string;
  evidence: string[];
  confidence: number;
  recommended_action: RecoveryActionCode;
  recovery_risk: string;
  requires_approval: boolean;
  explanation: string;
  alternative_strategies?: string[];
}
