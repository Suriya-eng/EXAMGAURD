import { dbGet, dbRun } from './db.ts';
import { writeAuditLog } from './auth.ts';
import {
  broadcastTelemetry,
  collectMonitoringSnapshot,
  measureDbQueryLatency,
  persistMonitoringSnapshot,
} from './monitoring.ts';
import { sandboxState } from './simulationState.ts';
import type { RecoveryActionCode } from './types.ts';

export interface RecoveryExecutionResult {
  ok: boolean;
  status: 'SUCCESS' | 'FAILED' | 'BLOCKED_COOLDOWN' | 'BLOCKED_CIRCUIT_BREAKER' | 'BLOCKED_POLICY';
  incidentStatus: string;
  actionCode: string;
  message: string;
  verificationEvidence: Record<string, unknown>;
  historyId?: number;
}

async function getSettingNumber(key: string, fallback: number): Promise<number> {
  const row = await dbGet<{ value: string }>('SELECT value FROM system_settings WHERE key = ?', key);
  const parsed = row ? Number(row.value) : NaN;
  return Number.isFinite(parsed) ? parsed : fallback;
}

export async function executeRecoveryForIncident(params: {
  incidentId: number;
  actionCode?: string;
  executedByUserId: number | null;
  actorRole: string;
  manualApproval: boolean;
}): Promise<RecoveryExecutionResult> {
  const incident = await dbGet<{
    id: number;
    incident_code: string;
    title: string;
    affected_service: string;
    error_category: string;
    status: string;
    is_simulation: number;
    simulation_fault_type: string | null;
  }>('SELECT * FROM incidents WHERE id = ?', params.incidentId);

  if (!incident) {
    throw new Error('Incident not found');
  }

  let chosenCode = params.actionCode;
  if (!chosenCode) {
    const latestAi = await dbGet<{ recommended_action: string }>(
      'SELECT recommended_action FROM ai_analyses WHERE incident_id = ? ORDER BY id DESC LIMIT 1',
      incident.id
    );
    chosenCode = latestAi?.recommended_action ?? 'RESTART_API_WORKER';
  }

  const actionDef = await dbGet<{
    action_code: RecoveryActionCode;
    display_name: string;
    target_service: string;
    risk_level: string;
    requires_approval: number;
    cooldown_seconds: number;
    max_retries: number;
  }>('SELECT * FROM recovery_actions WHERE action_code = ? AND is_allowlisted = 1', chosenCode);

  if (!actionDef) {
    await writeAuditLog({
      actorUserId: params.executedByUserId,
      actorRole: params.actorRole,
      action: 'RECOVERY_BLOCKED_ALLOWLIST',
      targetResource: `incident:${incident.incident_code}`,
      details: { attemptedAction: chosenCode },
    });
    return {
      ok: false,
      status: 'BLOCKED_POLICY',
      incidentStatus: incident.status,
      actionCode: chosenCode,
      message: `Action '${chosenCode}' is not on the approved recovery allowlist.`,
      verificationEvidence: {},
    };
  }

  if (Number(actionDef.requires_approval) === 1 && !params.manualApproval) {
    await dbRun("UPDATE incidents SET status = 'AWAITING_APPROVAL' WHERE id = ?", incident.id);
    return {
      ok: false,
      status: 'BLOCKED_POLICY',
      incidentStatus: 'AWAITING_APPROVAL',
      actionCode: actionDef.action_code,
      message: `Action '${actionDef.display_name}' requires explicit administrator approval before execution.`,
      verificationEvidence: {},
    };
  }

  const maxFailures = await getSettingNumber('circuit_breaker_max_failures', 2);
  if (sandboxState.circuitBreakerTrippedUntil && Date.now() < sandboxState.circuitBreakerTrippedUntil) {
    return {
      ok: false,
      status: 'BLOCKED_CIRCUIT_BREAKER',
      incidentStatus: 'ESCALATED',
      actionCode: actionDef.action_code,
      message: 'Circuit breaker is open due to consecutive failed recoveries. Human intervention required.',
      verificationEvidence: { consecutiveFailures: sandboxState.consecutiveRecoveryFailures },
    };
  }

  const retryRow = await dbGet<{ cnt: number }>(
    'SELECT COUNT(*) as cnt FROM recovery_history WHERE incident_id = ?',
    incident.id
  );

  if (Number(retryRow?.cnt ?? 0) >= Number(actionDef.max_retries)) {
    await dbRun("UPDATE incidents SET status = 'ESCALATED' WHERE id = ?", incident.id);
    return {
      ok: false,
      status: 'BLOCKED_CIRCUIT_BREAKER',
      incidentStatus: 'ESCALATED',
      actionCode: actionDef.action_code,
      message: `Maximum retry limit (${actionDef.max_retries}) reached for ${incident.incident_code}. Escalated to human SRE.`,
      verificationEvidence: { attempts: retryRow?.cnt ?? 0, maxRetries: actionDef.max_retries },
    };
  }

  const lastExecution = await dbGet<{ started_at: string }>(
    'SELECT started_at FROM recovery_history WHERE action_code = ? ORDER BY id DESC LIMIT 1',
    actionDef.action_code
  );

  if (lastExecution && Number(incident.is_simulation) === 0) {
    const elapsedSec = (Date.now() - new Date(lastExecution.started_at + 'Z').getTime()) / 1000;
    if (elapsedSec >= 0 && elapsedSec < Number(actionDef.cooldown_seconds)) {
      return {
        ok: false,
        status: 'BLOCKED_COOLDOWN',
        incidentStatus: incident.status,
        actionCode: actionDef.action_code,
        message: `Cooldown active for ${actionDef.action_code}. Retry after ${Math.ceil(Number(actionDef.cooldown_seconds) - elapsedSec)}s.`,
        verificationEvidence: { cooldownSeconds: actionDef.cooldown_seconds },
      };
    }
  }

  const preSnapshot = await collectMonitoringSnapshot();
  const previousHealthStatus =
    preSnapshot.availabilityPercent >= 95 && preSnapshot.dbConnected ? 'HEALTHY' : 'DEGRADED';

  await dbRun("UPDATE incidents SET status = 'RECOVERING' WHERE id = ?", incident.id);
  broadcastTelemetry('incident_update', { incidentId: incident.id, status: 'RECOVERING' });

  await new Promise((r) => setTimeout(r, 350));

  const isUnrecoverable = incident.simulation_fault_type === 'UNRECOVERABLE_FAULT';

  if (!isUnrecoverable) {
    if (actionDef.action_code === 'SCALE_PORTAL_REPLICAS') {
      sandboxState.activeReplicas = Math.min(6, sandboxState.activeReplicas + 2);
      if (sandboxState.activeFault === 'HIGH_CPU' || sandboxState.activeFault === 'HIGH_LATENCY') {
        sandboxState.activeFault = null;
      }
    } else if (actionDef.action_code === 'RECYCLE_DB_POOL') {
      sandboxState.dbPoolHealthy = true;
      if (sandboxState.activeFault === 'DB_CONNECTION_FAILURE') {
        sandboxState.activeFault = null;
      }
    } else if (
      actionDef.action_code === 'RESTART_PORTAL_CONTAINER' ||
      actionDef.action_code === 'RESTART_API_WORKER' ||
      actionDef.action_code === 'ROLLBACK_DEPLOYMENT'
    ) {
      sandboxState.containerHealthy = true;
      sandboxState.dbPoolHealthy = true;
      sandboxState.activeFault = null;
      sandboxState.http5xx = 0;
    }
  }

  await dbRun("UPDATE incidents SET status = 'VERIFYING' WHERE id = ?", incident.id);
  broadcastTelemetry('incident_update', { incidentId: incident.id, status: 'VERIFYING' });

  await new Promise((r) => setTimeout(r, 350));

  const dbCheck = await measureDbQueryLatency();
  const postSnapshot = await collectMonitoringSnapshot();
  await persistMonitoringSnapshot(postSnapshot);

  const healthChecksPassed =
    !isUnrecoverable &&
    dbCheck.connected &&
    postSnapshot.dbConnected &&
    postSnapshot.availabilityPercent >= 95 &&
    postSnapshot.errorRatePercent < 5 &&
    postSnapshot.apiResponseMs < 450 &&
    postSnapshot.cpuPercent < 88;

  const verificationEvidence = {
    healthEndpoint:
      postSnapshot.availabilityPercent >= 95 ? 'PASS (200 OK)' : 'FAIL (503 Service Unavailable)',
    databaseConnectivity:
      dbCheck.connected && postSnapshot.dbConnected ? `PASS (${dbCheck.latencyMs}ms)` : 'FAIL (Pool Timeout)',
    apiResponseMs: postSnapshot.apiResponseMs,
    errorRatePercent: postSnapshot.errorRatePercent,
    cpuPercent: postSnapshot.cpuPercent,
    activeReplicas: postSnapshot.activeReplicas,
    verifiedAt: new Date().toISOString(),
  };

  if (healthChecksPassed) {
    sandboxState.consecutiveRecoveryFailures = 0;
    sandboxState.circuitBreakerTrippedUntil = null;
    const resolvedAt = new Date().toISOString();

    await dbRun("UPDATE incidents SET status = 'RESOLVED', resolved_at = ? WHERE id = ?", resolvedAt, incident.id);

    const histRes = await dbRun(
      `INSERT INTO recovery_history (
         incident_id, action_code, executed_by_user_id, execution_mode,
         previous_health_status, execution_status, post_recovery_health_status,
         verification_evidence_json, verified_at
       ) VALUES (?, ?, ?, ?, ?, 'SUCCESS', 'HEALTHY', ?, ?)`,
      incident.id,
      actionDef.action_code,
      params.executedByUserId,
      params.manualApproval ? 'MANUAL_APPROVED' : 'AUTO',
      previousHealthStatus,
      JSON.stringify(verificationEvidence),
      resolvedAt
    );

    await dbRun(
      `INSERT INTO application_logs (timestamp, service, level, message, status_code, latency_ms, incident_id, is_simulated)
       VALUES (?, ?, 'INFO', ?, 200, ?, ?, ?)`,
      resolvedAt,
      incident.affected_service,
      `RECOVERY VERIFIED: Executed ${actionDef.action_code}; portal availability restored to ${postSnapshot.availabilityPercent}%.`,
      postSnapshot.apiResponseMs,
      incident.id,
      incident.is_simulation
    );

    await writeAuditLog({
      actorUserId: params.executedByUserId,
      actorRole: params.actorRole,
      action: 'RECOVERY_VERIFIED_RESOLVED',
      targetResource: `incident:${incident.incident_code}`,
      details: { actionCode: actionDef.action_code, verificationEvidence },
    });

    broadcastTelemetry('snapshot', postSnapshot);
    broadcastTelemetry('incident_update', { incidentId: incident.id, status: 'RESOLVED' });

    return {
      ok: true,
      status: 'SUCCESS',
      incidentStatus: 'RESOLVED',
      actionCode: actionDef.action_code,
      message: `Recovery action '${actionDef.display_name}' executed and verified healthy.`,
      verificationEvidence,
      historyId: histRes.lastInsertRowid,
    };
  }

  sandboxState.consecutiveRecoveryFailures += 1;
  const shouldEscalate = sandboxState.consecutiveRecoveryFailures >= maxFailures || isUnrecoverable;
  const finalIncidentStatus = shouldEscalate ? 'ESCALATED' : 'FAILED';

  if (shouldEscalate) {
    sandboxState.circuitBreakerTrippedUntil = Date.now() + 60_000;
  }

  await dbRun('UPDATE incidents SET status = ? WHERE id = ?', finalIncidentStatus, incident.id);

  const histRes = await dbRun(
    `INSERT INTO recovery_history (
       incident_id, action_code, executed_by_user_id, execution_mode,
       previous_health_status, execution_status, post_recovery_health_status,
       verification_evidence_json, verified_at
     ) VALUES (?, ?, ?, ?, ?, 'FAILED', 'UNHEALTHY', ?, ?)`,
    incident.id,
    actionDef.action_code,
    params.executedByUserId,
    params.manualApproval ? 'MANUAL_APPROVED' : 'AUTO',
    previousHealthStatus,
    JSON.stringify(verificationEvidence),
    new Date().toISOString()
  );

  await dbRun(
    `INSERT INTO application_logs (timestamp, service, level, message, status_code, latency_ms, incident_id, is_simulated)
     VALUES (?, ?, 'CRITICAL', ?, 503, ?, ?, ?)`,
    new Date().toISOString(),
    incident.affected_service,
    `RECOVERY VERIFICATION FAILED: ${actionDef.action_code} did not restore health. Incident ${finalIncidentStatus} for manual SRE intervention.`,
    postSnapshot.apiResponseMs,
    incident.id,
    incident.is_simulation
  );

  await writeAuditLog({
    actorUserId: params.executedByUserId,
    actorRole: params.actorRole,
    action: 'RECOVERY_FAILED_ESCALATED',
    targetResource: `incident:${incident.incident_code}`,
    details: {
      actionCode: actionDef.action_code,
      finalIncidentStatus,
      verificationEvidence,
      suggestedStrategy: 'Perform manual volume/database inspection or reset demo sandbox environment.',
    },
  });

  broadcastTelemetry('incident_update', { incidentId: incident.id, status: finalIncidentStatus });

  return {
    ok: false,
    status: 'FAILED',
    incidentStatus: finalIncidentStatus,
    actionCode: actionDef.action_code,
    message:
      'Post-recovery health checks failed. Automated retries halted and incident escalated for human engineer intervention.',
    verificationEvidence,
    historyId: histRes.lastInsertRowid,
  };
}
