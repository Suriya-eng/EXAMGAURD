import { db } from './db.ts';
import { writeAuditLog } from './auth.ts';
import { collectMonitoringSnapshot, measureDbQueryLatency, persistMonitoringSnapshot, broadcastTelemetry } from './monitoring.ts';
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

function getSettingNumber(key: string, fallback: number): number {
  const row = db.prepare('SELECT value FROM system_settings WHERE key = ?').get(key) as
    | { value: string }
    | undefined;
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
  const incident = db
    .prepare('SELECT * FROM incidents WHERE id = ?')
    .get(params.incidentId) as
    | {
        id: number;
        incident_code: string;
        title: string;
        affected_service: string;
        error_category: string;
        status: string;
        is_simulation: number;
        simulation_fault_type: string | null;
      }
    | undefined;

  if (!incident) {
    throw new Error('Incident not found');
  }

  // Step 3: Determine action from explicit allowlisted choice or latest AI analysis
  let chosenCode = params.actionCode;
  if (!chosenCode) {
    const latestAi = db
      .prepare('SELECT recommended_action FROM ai_analyses WHERE incident_id = ? ORDER BY id DESC LIMIT 1')
      .get(incident.id) as { recommended_action: string } | undefined;
    chosenCode = latestAi?.recommended_action ?? 'RESTART_API_WORKER';
  }

  // Step 4: Check allowlist in recovery_actions table
  const actionDef = db
    .prepare('SELECT * FROM recovery_actions WHERE action_code = ? AND is_allowlisted = 1')
    .get(chosenCode) as
    | {
        action_code: RecoveryActionCode;
        display_name: string;
        target_service: string;
        risk_level: string;
        requires_approval: number;
        cooldown_seconds: number;
        max_retries: number;
      }
    | undefined;

  if (!actionDef) {
    writeAuditLog({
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

  // Step 5: Check approval policy
  if (actionDef.requires_approval === 1 && !params.manualApproval) {
    db.prepare("UPDATE incidents SET status = 'AWAITING_APPROVAL' WHERE id = ?").run(incident.id);
    return {
      ok: false,
      status: 'BLOCKED_POLICY',
      incidentStatus: 'AWAITING_APPROVAL',
      actionCode: actionDef.action_code,
      message: `Action '${actionDef.display_name}' requires explicit administrator approval before execution.`,
      verificationEvidence: {},
    };
  }

  // Step 6: Check circuit breaker, cooldown, and max retries
  const maxFailures = getSettingNumber('circuit_breaker_max_failures', 2);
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

  const retryRow = db
    .prepare('SELECT COUNT(*) as cnt FROM recovery_history WHERE incident_id = ?')
    .get(incident.id) as { cnt: number };

  if (retryRow.cnt >= actionDef.max_retries) {
    db.prepare("UPDATE incidents SET status = 'ESCALATED' WHERE id = ?").run(incident.id);
    return {
      ok: false,
      status: 'BLOCKED_CIRCUIT_BREAKER',
      incidentStatus: 'ESCALATED',
      actionCode: actionDef.action_code,
      message: `Maximum retry limit (${actionDef.max_retries}) reached for ${incident.incident_code}. Escalated to human SRE.`,
      verificationEvidence: { attempts: retryRow.cnt, maxRetries: actionDef.max_retries },
    };
  }

  const lastExecution = db
    .prepare('SELECT started_at FROM recovery_history WHERE action_code = ? ORDER BY id DESC LIMIT 1')
    .get(actionDef.action_code) as { started_at: string } | undefined;

  if (lastExecution && !incident.is_simulation) {
    const elapsedSec = (Date.now() - new Date(lastExecution.started_at + 'Z').getTime()) / 1000;
    if (elapsedSec >= 0 && elapsedSec < actionDef.cooldown_seconds) {
      return {
        ok: false,
        status: 'BLOCKED_COOLDOWN',
        incidentStatus: incident.status,
        actionCode: actionDef.action_code,
        message: `Cooldown active for ${actionDef.action_code}. Retry after ${Math.ceil(actionDef.cooldown_seconds - elapsedSec)}s.`,
        verificationEvidence: { cooldownSeconds: actionDef.cooldown_seconds },
      };
    }
  }

  // Step 7: Transition to RECOVERING and execute predefined safe orchestrator handler
  const preSnapshot = collectMonitoringSnapshot();
  const previousHealthStatus = preSnapshot.availabilityPercent >= 95 && preSnapshot.dbConnected ? 'HEALTHY' : 'DEGRADED';

  db.prepare("UPDATE incidents SET status = 'RECOVERING' WHERE id = ?").run(incident.id);
  broadcastTelemetry('incident_update', { incidentId: incident.id, status: 'RECOVERING' });

  await new Promise((r) => setTimeout(r, 350));

  const isUnrecoverable = incident.simulation_fault_type === 'UNRECOVERABLE_FAULT';

  if (!isUnrecoverable) {
    if (actionDef.action_code === 'SCALE_PORTAL_REPLICAS') {
      sandboxState.activeReplicas = Math.min(6, sandboxState.activeReplicas + 2);
      if (
        sandboxState.activeFault === 'HIGH_CPU' ||
        sandboxState.activeFault === 'HIGH_LATENCY'
      ) {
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

  // Step 8 & 9: Transition to VERIFYING and run post-recovery health checks
  db.prepare("UPDATE incidents SET status = 'VERIFYING' WHERE id = ?").run(incident.id);
  broadcastTelemetry('incident_update', { incidentId: incident.id, status: 'VERIFYING' });

  await new Promise((r) => setTimeout(r, 350));

  const dbCheck = measureDbQueryLatency();
  const postSnapshot = collectMonitoringSnapshot();
  persistMonitoringSnapshot(postSnapshot);

  const healthChecksPassed =
    !isUnrecoverable &&
    dbCheck.connected &&
    postSnapshot.dbConnected &&
    postSnapshot.availabilityPercent >= 95 &&
    postSnapshot.errorRatePercent < 5 &&
    postSnapshot.apiResponseMs < 450 &&
    postSnapshot.cpuPercent < 88;

  const verificationEvidence = {
    healthEndpoint: postSnapshot.availabilityPercent >= 95 ? 'PASS (200 OK)' : 'FAIL (503 Service Unavailable)',
    databaseConnectivity: dbCheck.connected && postSnapshot.dbConnected ? `PASS (${dbCheck.latencyMs}ms)` : 'FAIL (Pool Timeout)',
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

    db.prepare("UPDATE incidents SET status = 'RESOLVED', resolved_at = ? WHERE id = ?").run(
      resolvedAt,
      incident.id
    );

    const histRes = db
      .prepare(`
        INSERT INTO recovery_history (
          incident_id, action_code, executed_by_user_id, execution_mode,
          previous_health_status, execution_status, post_recovery_health_status,
          verification_evidence_json, verified_at
        ) VALUES (?, ?, ?, ?, ?, 'SUCCESS', 'HEALTHY', ?, ?)
      `)
      .run(
        incident.id,
        actionDef.action_code,
        params.executedByUserId,
        params.manualApproval ? 'MANUAL_APPROVED' : 'AUTO',
        previousHealthStatus,
        JSON.stringify(verificationEvidence),
        resolvedAt
      );

    db.prepare(`
      INSERT INTO application_logs (timestamp, service, level, message, status_code, latency_ms, incident_id, is_simulated)
      VALUES (?, ?, 'INFO', ?, 200, ?, ?, ?)
    `).run(
      resolvedAt,
      incident.affected_service,
      `RECOVERY VERIFIED: Executed ${actionDef.action_code}; portal availability restored to ${postSnapshot.availabilityPercent}%.`,
      postSnapshot.apiResponseMs,
      incident.id,
      incident.is_simulation
    );

    writeAuditLog({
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
      historyId: Number(histRes.lastInsertRowid),
    };
  }

  // Step 10 (Failure Path): Escalate and trip circuit breaker if threshold reached
  sandboxState.consecutiveRecoveryFailures += 1;
  const shouldEscalate = sandboxState.consecutiveRecoveryFailures >= maxFailures || isUnrecoverable;
  const finalIncidentStatus = shouldEscalate ? 'ESCALATED' : 'FAILED';

  if (shouldEscalate) {
    sandboxState.circuitBreakerTrippedUntil = Date.now() + 60_000;
  }

  db.prepare('UPDATE incidents SET status = ? WHERE id = ?').run(finalIncidentStatus, incident.id);

  const histRes = db
    .prepare(`
      INSERT INTO recovery_history (
        incident_id, action_code, executed_by_user_id, execution_mode,
        previous_health_status, execution_status, post_recovery_health_status,
        verification_evidence_json, verified_at
      ) VALUES (?, ?, ?, ?, ?, 'FAILED', 'UNHEALTHY', ?, ?)
    `)
    .run(
      incident.id,
      actionDef.action_code,
      params.executedByUserId,
      params.manualApproval ? 'MANUAL_APPROVED' : 'AUTO',
      previousHealthStatus,
      JSON.stringify(verificationEvidence),
      new Date().toISOString()
    );

  db.prepare(`
    INSERT INTO application_logs (timestamp, service, level, message, status_code, latency_ms, incident_id, is_simulated)
    VALUES (?, ?, 'CRITICAL', ?, 503, ?, ?, ?)
  `).run(
    new Date().toISOString(),
    incident.affected_service,
    `RECOVERY VERIFICATION FAILED: ${actionDef.action_code} did not restore health. Incident ${finalIncidentStatus} for manual SRE intervention.`,
    postSnapshot.apiResponseMs,
    incident.id,
    incident.is_simulation
  );

  writeAuditLog({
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
    historyId: Number(histRes.lastInsertRowid),
  };
}
