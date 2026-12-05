import { db } from './db.ts';
import type { IncidentSeverity, MonitoringSnapshot } from './types.ts';

interface Thresholds {
  cpuHigh: number;
  cpuCritical: number;
  memHigh: number;
  latencyHighMs: number;
  errorRateHigh: number;
}

function getThresholds(): Thresholds {
  const rows = db.prepare('SELECT key, value FROM system_settings').all() as Array<{
    key: string;
    value: string;
  }>;
  const map = new Map(rows.map((r) => [r.key, Number(r.value)]));
  return {
    cpuHigh: map.get('cpu_threshold_high') || 80,
    cpuCritical: map.get('cpu_threshold_critical') || 92,
    memHigh: map.get('memory_threshold_high') || 82,
    latencyHighMs: map.get('latency_threshold_high_ms') || 450,
    errorRateHigh: map.get('error_rate_threshold_percent') || 5,
  };
}

export interface DetectedIncidentRecord {
  id: number;
  incident_code: string;
  title: string;
  affected_service: string;
  error_category: string;
  severity: IncidentSeverity;
  status: string;
  is_simulation: number;
  simulation_fault_type: string | null;
  detected_at: string;
}

function computeMovingAverage(column: 'cpu_percent' | 'api_response_ms' | 'error_rate_percent', limit = 5): number {
  const rows = db
    .prepare(`SELECT ${column} as val FROM monitoring_metrics ORDER BY id DESC LIMIT ?`)
    .all(limit) as Array<{ val: number }>;
  if (rows.length === 0) return 0;
  return rows.reduce((sum, r) => sum + r.val, 0) / rows.length;
}

export function evaluateAnomalies(snapshot: MonitoringSnapshot): DetectedIncidentRecord | null {
  const t = getThresholds();

  let candidate: {
    title: string;
    service: string;
    category: string;
    severity: IncidentSeverity;
    logMessage: string;
    statusCode: number;
  } | null = null;

  if (snapshot.activeFault === 'UNRECOVERABLE_FAULT') {
    candidate = {
      title: 'Critical Multi-Layer Portal Outage & Storage Lock',
      service: 'student-portal-api',
      category: 'UNRECOVERABLE_OUTAGE',
      severity: 'CRITICAL',
      logMessage: 'CRITICAL: Container crash combined with persistent database pool deadlock; automated restart unverified.',
      statusCode: 503,
    };
  } else if (!snapshot.dbConnected) {
    candidate = {
      title: 'PostgreSQL / Database Connection Pool Exhausted',
      service: 'postgres-pool',
      category: 'DATABASE_CONNECTIVITY_FAILURE',
      severity: 'CRITICAL',
      logMessage: 'ERROR: Unable to acquire database connection from pool within 2000ms timeout.',
      statusCode: 503,
    };
  } else if (snapshot.availabilityPercent <= 0) {
    candidate = {
      title: 'Student Portal Application Container Unresponsive',
      service: 'student-portal-api',
      category: 'APPLICATION_UNAVAILABLE',
      severity: 'CRITICAL',
      logMessage: 'CRITICAL: Health probe /health/ready failed with connection refused; portal container unreachable.',
      statusCode: 503,
    };
  } else if (snapshot.errorRatePercent >= t.errorRateHigh) {
    candidate = {
      title: 'Elevated HTTP 503 / 500 Error Spike on Result Endpoints',
      service: 'student-portal-api',
      category: 'HTTP_5XX_SPIKE',
      severity: snapshot.errorRatePercent >= 20 ? 'CRITICAL' : 'HIGH',
      logMessage: `ERROR: HTTP 5xx error rate reached ${snapshot.errorRatePercent}% (threshold ${t.errorRateHigh}%).`,
      statusCode: 503,
    };
  } else if (snapshot.apiResponseMs >= t.latencyHighMs) {
    const movingAvg = computeMovingAverage('api_response_ms', 3);
    if (snapshot.isSimulated || movingAvg >= t.latencyHighMs * 0.8) {
      candidate = {
        title: 'API Response Latency Degradation on /api/results',
        service: 'student-portal-api',
        category: 'HIGH_API_LATENCY',
        severity: snapshot.apiResponseMs >= 1200 ? 'HIGH' : 'MEDIUM',
        logMessage: `WARN: API p95 response latency climbed to ${snapshot.apiResponseMs}ms (moving avg ${movingAvg.toFixed(1)}ms).`,
        statusCode: 200,
      };
    }
  } else if (snapshot.cpuPercent >= t.cpuHigh) {
    const movingAvg = computeMovingAverage('cpu_percent', 3);
    if (snapshot.isSimulated || movingAvg >= t.cpuHigh) {
      candidate = {
        title: 'Sustained CPU Saturation on Portal Compute Node',
        service: 'student-portal-api',
        category: 'HIGH_CPU_UTILIZATION',
        severity: snapshot.cpuPercent >= t.cpuCritical ? 'CRITICAL' : 'HIGH',
        logMessage: `WARN: CPU utilization sustained at ${snapshot.cpuPercent}% (threshold ${t.cpuHigh}%).`,
        statusCode: 200,
      };
    }
  } else if (snapshot.memoryPercent >= t.memHigh) {
    const movingAvg = computeMovingAverage('memory_percent' as never, 3);
    if (snapshot.isSimulated || movingAvg >= t.memHigh) {
      candidate = {
        title: 'High Memory Utilization Approaching Container Limit',
        service: 'student-portal-api',
        category: 'HIGH_MEMORY_UTILIZATION',
        severity: snapshot.memoryPercent >= 92 ? 'CRITICAL' : 'MEDIUM',
        logMessage: `WARN: Memory utilization reached ${snapshot.memoryPercent}% (threshold ${t.memHigh}%).`,
        statusCode: 200,
      };
    }
  }

  if (!candidate) return null;

  // Deduplication: check for active unresolved incident with same service + category
  const existing = db
    .prepare(`
      SELECT id, incident_code, title, affected_service, error_category, severity, status,
             is_simulation, simulation_fault_type, detected_at
      FROM incidents
      WHERE affected_service = ? AND error_category = ?
        AND status NOT IN ('RESOLVED', 'FAILED', 'ESCALATED')
      ORDER BY id DESC LIMIT 1
    `)
    .get(candidate.service, candidate.category) as DetectedIncidentRecord | undefined;

  if (existing) {
    db.prepare('UPDATE incidents SET observed_metrics_json = ? WHERE id = ?').run(
      JSON.stringify(snapshot),
      existing.id
    );
    return null;
  }

  const incidentCode = `INC-${Date.now().toString().slice(-6)}`;
  const relatedLogs = [
    `[${snapshot.timestamp}] ${candidate.logMessage}`,
    `[${snapshot.timestamp}] Metrics: CPU=${snapshot.cpuPercent}%, Mem=${snapshot.memoryPercent}%, Latency=${snapshot.apiResponseMs}ms, ErrRate=${snapshot.errorRatePercent}%, DB=${snapshot.dbConnected ? 'UP' : 'DOWN'}`,
  ];

  const res = db
    .prepare(`
      INSERT INTO incidents (
        incident_code, title, affected_service, error_category, severity,
        status, is_simulation, simulation_fault_type, observed_metrics_json, related_logs_json
      ) VALUES (?, ?, ?, ?, ?, 'DETECTED', ?, ?, ?, ?)
    `)
    .run(
      incidentCode,
      candidate.title,
      candidate.service,
      candidate.category,
      candidate.severity,
      snapshot.isSimulated ? 1 : 0,
      snapshot.activeFault,
      JSON.stringify(snapshot),
      JSON.stringify(relatedLogs)
    );

  const incidentId = Number(res.lastInsertRowid);

  db.prepare(`
    INSERT INTO application_logs (timestamp, service, level, message, status_code, latency_ms, incident_id, is_simulated)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    snapshot.timestamp,
    candidate.service,
    candidate.severity === 'CRITICAL' ? 'CRITICAL' : 'ERROR',
    candidate.logMessage,
    candidate.statusCode,
    snapshot.apiResponseMs,
    incidentId,
    snapshot.isSimulated ? 1 : 0
  );

  return db
    .prepare(`
      SELECT id, incident_code, title, affected_service, error_category, severity, status,
             is_simulation, simulation_fault_type, detected_at
      FROM incidents WHERE id = ?
    `)
    .get(incidentId) as DetectedIncidentRecord;
}
