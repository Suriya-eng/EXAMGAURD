export type UserRole = 'STUDENT' | 'ADMIN' | 'SYSTEM_OPERATOR';

export interface AuthUser {
  id: number;
  username: string;
  email: string;
  role: UserRole;
  fullName: string;
}

export interface StudentProfile {
  id: number;
  user_id: number;
  register_number: string;
  full_name: string;
  department: string;
  current_semester: number;
  academic_year: string;
  batch: string;
  cgpa: number;
  advisor: string;
  email: string;
  username: string;
}

export interface ExamResultRow {
  id: number;
  student_id: number;
  subject_id: number;
  semester: number;
  exam_session: string;
  internal_marks: number;
  external_marks: number;
  total_marks: number;
  grade: string;
  grade_points: number;
  status: 'PASS' | 'FAIL';
  published_at: string;
  subject_code: string;
  subject_name: string;
  credits: number;
  max_internal: number;
  max_external: number;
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
  activeFault: string | null;
}

export interface MonitoringHistoryPoint {
  id: number;
  timestamp: string;
  cpu_percent: number;
  memory_percent: number;
  disk_percent: number;
  api_response_ms: number;
  request_rate_rpm: number;
  error_rate_percent: number;
  db_connected: number;
  db_latency_ms: number;
  availability_percent: number;
  is_simulated: number;
}

export interface IncidentRow {
  id: number;
  incident_code: string;
  title: string;
  affected_service: string;
  error_category: string;
  severity: 'INFO' | 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  status:
    | 'DETECTED'
    | 'INVESTIGATING'
    | 'AWAITING_APPROVAL'
    | 'RECOVERING'
    | 'VERIFYING'
    | 'RESOLVED'
    | 'FAILED'
    | 'ESCALATED';
  is_simulation: number;
  simulation_fault_type: string | null;
  observed_metrics_json: string;
  related_logs_json: string;
  detected_at: string;
  resolved_at: string | null;
  recommended_action?: string | null;
  probable_root_cause?: string | null;
  ai_confidence?: number | null;
  ai_model_used?: string | null;
  ai_is_fallback?: number | null;
}

export interface AIAnalysisRow {
  id: number;
  incident_id: number;
  model_used: string;
  is_fallback: number;
  incident_category: string;
  severity: string;
  probable_root_cause: string;
  evidence_json: string;
  confidence: number;
  recommended_action: string;
  recovery_risk: string;
  requires_approval: number;
  explanation: string;
  alternative_strategies_json: string;
  created_at: string;
}

export interface RecoveryActionDef {
  action_code: string;
  display_name: string;
  description: string;
  target_service: string;
  risk_level: 'LOW' | 'MEDIUM' | 'HIGH';
  requires_approval: number;
  cooldown_seconds: number;
  max_retries: number;
  is_allowlisted: number;
}

export interface RecoveryHistoryRow {
  id: number;
  incident_id: number;
  incident_code?: string;
  incident_title?: string;
  is_simulation?: number;
  action_code: string;
  action_name?: string;
  display_name?: string;
  risk_level?: string;
  executed_by_username?: string | null;
  execution_mode: 'AUTO' | 'MANUAL_APPROVED';
  previous_health_status: string;
  execution_status: 'SUCCESS' | 'FAILED' | 'BLOCKED_COOLDOWN' | 'BLOCKED_CIRCUIT_BREAKER';
  post_recovery_health_status: string;
  verification_evidence_json: string;
  started_at: string;
  verified_at: string | null;
}

export interface ApplicationLogRow {
  id: number;
  timestamp: string;
  service: string;
  level: 'INFO' | 'WARN' | 'ERROR' | 'CRITICAL';
  message: string;
  status_code: number | null;
  latency_ms: number | null;
  incident_id: number | null;
  is_simulated: number;
}

export interface AuditLogRow {
  id: number;
  timestamp: string;
  actor_user_id: number | null;
  actor_username?: string | null;
  actor_role: string;
  action: string;
  target_resource: string;
  details_json: string;
  ip_address: string;
}

export interface SystemSettingRow {
  key: string;
  value: string;
  description: string;
  updated_at: string;
}
