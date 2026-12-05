import express from 'express';
import { z } from 'zod';
import { db, hashPassword, initializeDatabase } from './db.ts';
import {
  authenticateUser,
  bootstrapFirstAdmin,
  getAdminClaimStatus,
  rateLimit,
  requireAuth,
  requireRoles,
  revokeToken,
  signAuthToken,
  writeAuditLog,
  type AuthenticatedRequest,
} from './auth.ts';
import {
  broadcastTelemetry,
  buildPrometheusMetrics,
  collectMonitoringSnapshot,
  measureDbQueryLatency,
  persistMonitoringSnapshot,
  subscribeTelemetry,
} from './monitoring.ts';
import { evaluateAnomalies } from './anomaly.ts';
import { analyzeIncidentWithAI } from './ai.ts';
import { executeRecoveryForIncident } from './recovery.ts';
import { recordHttpMetric, resetSandboxState, sandboxState, triggerSandboxFault } from './simulationState.ts';
import type { FaultType } from './types.ts';

export function createApp(): express.Express {
  initializeDatabase();

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));

  // Same-origin / explicit CORS safeguard (no wildcard on authenticated routes)
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    const appUrl = process.env.APP_URL?.trim();
    if (origin && (origin.includes('localhost') || origin.includes('127.0.0.1') || (appUrl && origin === appUrl))) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  // Real HTTP request latency & status telemetry middleware
  app.use((req, res, next) => {
    const start = performance.now();
    res.on('finish', () => {
      if (req.path.startsWith('/api/') || req.path === '/health' || req.path === '/health/ready') {
        const elapsed = Number((performance.now() - start).toFixed(2));
        recordHttpMetric(res.statusCode, elapsed);
      }
    });
    next();
  });

  // ==================== HEALTH & PROMETHEUS ====================

  app.get('/health', (_req, res) => {
    const snapshot = collectMonitoringSnapshot();
    const healthy = snapshot.availabilityPercent >= 95 && snapshot.dbConnected;
    res.status(healthy ? 200 : 503).json({
      status: healthy ? 'healthy' : 'unhealthy',
      service: 'examguard-ai',
      timestamp: snapshot.timestamp,
      availabilityPercent: snapshot.availabilityPercent,
      isSimulatedFault: snapshot.isSimulated,
      activeFault: snapshot.activeFault,
    });
  });

  app.get('/health/ready', (_req, res) => {
    const dbCheck = measureDbQueryLatency();
    const snapshot = collectMonitoringSnapshot();
    const ready = dbCheck.connected && snapshot.dbConnected && snapshot.availabilityPercent >= 95;
    res.status(ready ? 200 : 503).json({
      ready,
      database: dbCheck.connected && snapshot.dbConnected ? 'connected' : 'disconnected',
      dbLatencyMs: dbCheck.latencyMs,
      activeReplicas: snapshot.activeReplicas,
      isSimulatedFault: snapshot.isSimulated,
    });
  });

  app.get('/metrics', (_req, res) => {
    const snapshot = collectMonitoringSnapshot();
    res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
    res.send(buildPrometheusMetrics(snapshot));
  });

  // ==================== AUTHENTICATION ====================

  app.get('/api/auth/admin-status', (_req, res) => {
    res.json(getAdminClaimStatus());
  });

  app.post('/api/auth/bootstrap-admin', rateLimit(10, 60_000), (req, res) => {
    const schema = z.object({
      username: z.string().min(3).max(60),
      email: z.string().email(),
      password: z.string().min(8).max(128),
      fullName: z.string().min(2).max(100),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid administrator setup payload.' });
      return;
    }

    const result = bootstrapFirstAdmin(parsed.data);
    if (!result.ok) {
      res.status(409).json({ error: result.error });
      return;
    }

    const token = signAuthToken(result.user);
    res.status(201).json({ token, user: result.user });
  });

  app.post('/api/auth/login', rateLimit(25, 60_000), (req, res) => {
    const schema = z.object({
      identifier: z.string().min(1).max(120),
      password: z.string().min(1).max(128),
      portalType: z.enum(['STUDENT', 'ADMIN']).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Credentials are required.' });
      return;
    }

    const user = authenticateUser(parsed.data.identifier, parsed.data.password);
    if (!user) {
      writeAuditLog({
        actorUserId: null,
        actorRole: 'ANONYMOUS',
        action: 'LOGIN_FAILED',
        targetResource: `identifier:${parsed.data.identifier}`,
        details: { portalType: parsed.data.portalType ?? 'ANY' },
        ipAddress: req.ip,
      });
      res.status(401).json({ error: 'Invalid register number/username or password.' });
      return;
    }

    if (parsed.data.portalType === 'ADMIN' && user.role === 'STUDENT') {
      res.status(403).json({ error: 'Student accounts cannot access the EXAMGUARD AI operations console.' });
      return;
    }

    const token = signAuthToken(user);
    writeAuditLog({
      actorUserId: user.id,
      actorRole: user.role,
      action: 'LOGIN_SUCCESS',
      targetResource: `user:${user.username}`,
      details: { role: user.role },
      ipAddress: req.ip,
    });

    res.json({ token, user });
  });

  app.post('/api/auth/logout', requireAuth, (req: AuthenticatedRequest, res) => {
    if (req.authUser) {
      revokeToken(req.authUser.jti);
      writeAuditLog({
        actorUserId: req.authUser.id,
        actorRole: req.authUser.role,
        action: 'LOGOUT',
        targetResource: `user:${req.authUser.username}`,
        details: {},
        ipAddress: req.ip,
      });
    }
    res.json({ ok: true });
  });

  app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ user: req.authUser });
  });

  // ==================== STUDENT PORTAL APIs ====================

  async function applySimulatedPortalBehavior(res: express.Response): Promise<boolean> {
    const fault = sandboxState.activeFault;
    if (!fault) return true;

    if (fault === 'CONTAINER_CRASH' || fault === 'HTTP_503_SPIKE' || fault === 'UNRECOVERABLE_FAULT') {
      res.status(503).json({
        error: 'Examination Result Service Temporarily Unavailable (Simulated Fault Active)',
        code: 'SIMULATED_SERVICE_UNAVAILABLE',
        faultType: fault,
      });
      return false;
    }
    if (fault === 'DB_CONNECTION_FAILURE') {
      res.status(503).json({
        error: 'Database Connection Pool Exhausted (Simulated Fault Active)',
        code: 'SIMULATED_DB_FAILURE',
        faultType: fault,
      });
      return false;
    }
    if (fault === 'HIGH_LATENCY') {
      await new Promise((r) => setTimeout(r, 950));
    }
    return true;
  }

  app.get('/api/students/me', requireAuth, async (req: AuthenticatedRequest, res) => {
    if (!(await applySimulatedPortalBehavior(res))) return;

    const student = db
      .prepare(`
        SELECT s.*, u.email, u.username
        FROM students s
        JOIN users u ON u.id = s.user_id
        WHERE s.user_id = ?
      `)
      .get(req.authUser!.id);

    if (!student) {
      res.status(404).json({ error: 'Student profile not found for this account.' });
      return;
    }
    res.json({ student });
  });

  app.get('/api/results', requireAuth, async (req: AuthenticatedRequest, res) => {
    if (!(await applySimulatedPortalBehavior(res))) return;

    const student = db
      .prepare('SELECT id, register_number, full_name, department, current_semester, cgpa FROM students WHERE user_id = ?')
      .get(req.authUser!.id) as
      | {
          id: number;
          register_number: string;
          full_name: string;
          department: string;
          current_semester: number;
          cgpa: number;
        }
      | undefined;

    if (!student) {
      res.status(404).json({ error: 'Student academic record not found.' });
      return;
    }

    const semParam = req.query.semester ? Number(req.query.semester) : null;
    const results = semParam
      ? db
          .prepare(`
            SELECT r.*, sub.subject_code, sub.subject_name, sub.credits, sub.max_internal, sub.max_external
            FROM examination_results r
            JOIN subjects sub ON sub.id = r.subject_id
            WHERE r.student_id = ? AND r.semester = ?
            ORDER BY sub.subject_code ASC
          `)
          .all(student.id, semParam)
      : db
          .prepare(`
            SELECT r.*, sub.subject_code, sub.subject_name, sub.credits, sub.max_internal, sub.max_external
            FROM examination_results r
            JOIN subjects sub ON sub.id = r.subject_id
            WHERE r.student_id = ?
            ORDER BY r.semester DESC, sub.subject_code ASC
          `)
          .all(student.id);

    res.json({ student, results });
  });

  app.get('/api/results/:resultId', requireAuth, async (req: AuthenticatedRequest, res) => {
    if (!(await applySimulatedPortalBehavior(res))) return;

    const resultId = Number(req.params.resultId);
    if (!Number.isInteger(resultId)) {
      res.status(400).json({ error: 'Invalid result ID.' });
      return;
    }

    const student = db.prepare('SELECT id FROM students WHERE user_id = ?').get(req.authUser!.id) as
      | { id: number }
      | undefined;
    if (!student) {
      res.status(404).json({ error: 'Student record not found.' });
      return;
    }

    const row = db
      .prepare(`
        SELECT r.*, sub.subject_code, sub.subject_name, sub.credits, sub.max_internal, sub.max_external
        FROM examination_results r
        JOIN subjects sub ON sub.id = r.subject_id
        WHERE r.id = ? AND r.student_id = ?
      `)
      .get(resultId, student.id);

    if (!row) {
      res.status(404).json({ error: 'Examination result not found.' });
      return;
    }

    res.json({ result: row });
  });

  // ==================== ADMIN MONITORING APIs ====================

  app.get(
    '/api/monitoring/overview',
    requireAuth,
    requireRoles(['ADMIN', 'SYSTEM_OPERATOR']),
    (_req, res) => {
      const snapshot = collectMonitoringSnapshot();
      const activeIncidentsRow = db
        .prepare("SELECT COUNT(*) as cnt FROM incidents WHERE status NOT IN ('RESOLVED')")
        .get() as { cnt: number };
      const resolvedIncidentsRow = db
        .prepare("SELECT COUNT(*) as cnt FROM incidents WHERE status = 'RESOLVED'")
        .get() as { cnt: number };
      const recoveryStats = db
        .prepare(`
          SELECT
            COUNT(*) as total,
            SUM(CASE WHEN execution_status = 'SUCCESS' THEN 1 ELSE 0 END) as success_count
          FROM recovery_history
        `)
        .get() as { total: number; success_count: number | null };

      const recentLogs = db
        .prepare('SELECT * FROM application_logs ORDER BY id DESC LIMIT 12')
        .all();

      const recoverySuccessRate =
        recoveryStats.total > 0
          ? Number((((recoveryStats.success_count ?? 0) / recoveryStats.total) * 100).toFixed(1))
          : 100.0;

      const overallStatus =
        !snapshot.dbConnected || snapshot.availabilityPercent < 50
          ? 'CRITICAL'
          : snapshot.cpuPercent >= 80 || snapshot.apiResponseMs >= 450 || activeIncidentsRow.cnt > 0
          ? 'DEGRADED'
          : 'HEALTHY';

      res.json({
        overallStatus,
        snapshot,
        counts: {
          activeIncidents: activeIncidentsRow.cnt,
          resolvedIncidents: resolvedIncidentsRow.cnt,
          totalRecoveries: recoveryStats.total,
          recoverySuccessRate,
        },
        recentLogs,
        circuitBreakerActive:
          sandboxState.circuitBreakerTrippedUntil !== null &&
          Date.now() < sandboxState.circuitBreakerTrippedUntil,
      });
    }
  );

  app.get(
    '/api/monitoring/metrics',
    requireAuth,
    requireRoles(['ADMIN', 'SYSTEM_OPERATOR']),
    (_req, res) => {
      res.json({ snapshot: collectMonitoringSnapshot() });
    }
  );

  app.get(
    '/api/monitoring/history',
    requireAuth,
    requireRoles(['ADMIN', 'SYSTEM_OPERATOR']),
    (req, res) => {
      const limit = Math.min(120, Math.max(10, Number(req.query.limit) || 40));
      const rows = db
        .prepare('SELECT * FROM monitoring_metrics ORDER BY id DESC LIMIT ?')
        .all(limit)
        .reverse();
      res.json({ history: rows });
    }
  );

  app.get(
    '/api/monitoring/logs',
    requireAuth,
    requireRoles(['ADMIN', 'SYSTEM_OPERATOR']),
    (req, res) => {
      const level = typeof req.query.level === 'string' ? req.query.level : null;
      const rows = level
        ? db
            .prepare('SELECT * FROM application_logs WHERE level = ? ORDER BY id DESC LIMIT 60')
            .all(level)
        : db.prepare('SELECT * FROM application_logs ORDER BY id DESC LIMIT 60').all();
      res.json({ logs: rows });
    }
  );

  app.get(
    '/api/monitoring/stream',
    requireAuth,
    requireRoles(['ADMIN', 'SYSTEM_OPERATOR']),
    (req, res) => {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders();

      const send = (event: string, data: unknown) => {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };

      send('snapshot', collectMonitoringSnapshot());

      const unsubscribe = subscribeTelemetry((event, data) => {
        send(event, data);
      });

      const heartbeat = setInterval(() => {
        res.write(': heartbeat\n\n');
      }, 15_000);

      req.on('close', () => {
        clearInterval(heartbeat);
        unsubscribe();
      });
    }
  );

  // ==================== INCIDENTS & AI ANALYSIS ====================

  app.get(
    '/api/incidents',
    requireAuth,
    requireRoles(['ADMIN', 'SYSTEM_OPERATOR']),
    (req, res) => {
      const status = typeof req.query.status === 'string' && req.query.status !== 'ALL' ? req.query.status : null;
      const severity = typeof req.query.severity === 'string' && req.query.severity !== 'ALL' ? req.query.severity : null;

      let sql = `
        SELECT i.*,
          (SELECT a.recommended_action FROM ai_analyses a WHERE a.incident_id = i.id ORDER BY a.id DESC LIMIT 1) as recommended_action,
          (SELECT a.probable_root_cause FROM ai_analyses a WHERE a.incident_id = i.id ORDER BY a.id DESC LIMIT 1) as probable_root_cause,
          (SELECT a.confidence FROM ai_analyses a WHERE a.incident_id = i.id ORDER BY a.id DESC LIMIT 1) as ai_confidence,
          (SELECT a.model_used FROM ai_analyses a WHERE a.incident_id = i.id ORDER BY a.id DESC LIMIT 1) as ai_model_used,
          (SELECT a.is_fallback FROM ai_analyses a WHERE a.incident_id = i.id ORDER BY a.id DESC LIMIT 1) as ai_is_fallback
        FROM incidents i
        WHERE 1=1
      `;
      const params: unknown[] = [];
      if (status) {
        sql += ' AND i.status = ?';
        params.push(status);
      }
      if (severity) {
        sql += ' AND i.severity = ?';
        params.push(severity);
      }
      sql += ' ORDER BY i.id DESC LIMIT 100';

      const rows = db.prepare(sql).all(...params);
      res.json({ incidents: rows });
    }
  );

  app.get(
    '/api/incidents/:incidentId',
    requireAuth,
    requireRoles(['ADMIN', 'SYSTEM_OPERATOR']),
    (req, res) => {
      const incidentId = Number(req.params.incidentId);
      if (!Number.isInteger(incidentId)) {
        res.status(400).json({ error: 'Invalid incident ID.' });
        return;
      }

      const incident = db.prepare('SELECT * FROM incidents WHERE id = ?').get(incidentId);
      if (!incident) {
        res.status(404).json({ error: 'Incident not found.' });
        return;
      }

      const analyses = db
        .prepare('SELECT * FROM ai_analyses WHERE incident_id = ? ORDER BY id DESC')
        .all(incidentId);
      const recoveries = db
        .prepare(`
          SELECT rh.*, ra.display_name, ra.risk_level, u.username as executed_by_username
          FROM recovery_history rh
          JOIN recovery_actions ra ON ra.action_code = rh.action_code
          LEFT JOIN users u ON u.id = rh.executed_by_user_id
          WHERE rh.incident_id = ?
          ORDER BY rh.id DESC
        `)
        .all(incidentId);
      const logs = db
        .prepare('SELECT * FROM application_logs WHERE incident_id = ? ORDER BY id DESC')
        .all(incidentId);

      res.json({ incident, analyses, recoveries, logs });
    }
  );

  app.post(
    '/api/incidents/:incidentId/analyse',
    requireAuth,
    requireRoles(['ADMIN', 'SYSTEM_OPERATOR']),
    rateLimit(20, 60_000),
    async (req: AuthenticatedRequest, res) => {
      const incidentId = Number(req.params.incidentId);
      if (!Number.isInteger(incidentId)) {
        res.status(400).json({ error: 'Invalid incident ID.' });
        return;
      }
      try {
        const analysis = await analyzeIncidentWithAI(incidentId, req.authUser!.id);
        res.json(analysis);
      } catch (err) {
        res.status(404).json({ error: err instanceof Error ? err.message : 'Analysis failed' });
      }
    }
  );

  app.post(
    '/api/ai/analyse-incident',
    requireAuth,
    requireRoles(['ADMIN', 'SYSTEM_OPERATOR']),
    rateLimit(20, 60_000),
    async (req: AuthenticatedRequest, res) => {
      const schema = z.object({ incidentId: z.number().int().positive() });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'incidentId is required.' });
        return;
      }
      try {
        const analysis = await analyzeIncidentWithAI(parsed.data.incidentId, req.authUser!.id);
        res.json(analysis);
      } catch (err) {
        res.status(404).json({ error: err instanceof Error ? err.message : 'Analysis failed' });
      }
    }
  );

  app.post(
    '/api/incidents/:incidentId/close',
    requireAuth,
    requireRoles(['ADMIN']),
    (req: AuthenticatedRequest, res) => {
      const incidentId = Number(req.params.incidentId);
      if (!Number.isInteger(incidentId)) {
        res.status(400).json({ error: 'Invalid incident ID.' });
        return;
      }
      const incident = db.prepare('SELECT incident_code FROM incidents WHERE id = ?').get(incidentId) as
        | { incident_code: string }
        | undefined;
      if (!incident) {
        res.status(404).json({ error: 'Incident not found.' });
        return;
      }

      const now = new Date().toISOString();
      db.prepare("UPDATE incidents SET status = 'RESOLVED', resolved_at = COALESCE(resolved_at, ?) WHERE id = ?").run(
        now,
        incidentId
      );

      writeAuditLog({
        actorUserId: req.authUser!.id,
        actorRole: req.authUser!.role,
        action: 'INCIDENT_MANUALLY_CLOSED',
        targetResource: `incident:${incident.incident_code}`,
        details: {},
        ipAddress: req.ip,
      });

      res.json({ ok: true });
    }
  );

  // ==================== RECOVERY ENGINE ====================

  app.get(
    '/api/recovery/actions',
    requireAuth,
    requireRoles(['ADMIN', 'SYSTEM_OPERATOR']),
    (_req, res) => {
      const actions = db.prepare('SELECT * FROM recovery_actions ORDER BY action_code ASC').all();
      res.json({ actions });
    }
  );

  app.post(
    '/api/recovery/:incidentId/approve',
    requireAuth,
    requireRoles(['ADMIN', 'SYSTEM_OPERATOR']),
    async (req: AuthenticatedRequest, res) => {
      const incidentId = Number(req.params.incidentId);
      const actionCode = typeof req.body?.actionCode === 'string' ? req.body.actionCode : undefined;
      if (!Number.isInteger(incidentId)) {
        res.status(400).json({ error: 'Invalid incident ID.' });
        return;
      }
      try {
        const result = await executeRecoveryForIncident({
          incidentId,
          actionCode,
          executedByUserId: req.authUser!.id,
          actorRole: req.authUser!.role,
          manualApproval: true,
        });
        res.status(result.ok ? 200 : 422).json(result);
      } catch (err) {
        res.status(404).json({ error: err instanceof Error ? err.message : 'Recovery error' });
      }
    }
  );

  app.post(
    '/api/recovery/:incidentId/execute',
    requireAuth,
    requireRoles(['ADMIN', 'SYSTEM_OPERATOR']),
    async (req: AuthenticatedRequest, res) => {
      const incidentId = Number(req.params.incidentId);
      const actionCode = typeof req.body?.actionCode === 'string' ? req.body.actionCode : undefined;
      const manualApproval = Boolean(req.body?.manualApproval ?? true);
      if (!Number.isInteger(incidentId)) {
        res.status(400).json({ error: 'Invalid incident ID.' });
        return;
      }
      try {
        const result = await executeRecoveryForIncident({
          incidentId,
          actionCode,
          executedByUserId: req.authUser!.id,
          actorRole: req.authUser!.role,
          manualApproval,
        });
        res.status(result.ok ? 200 : 422).json(result);
      } catch (err) {
        res.status(404).json({ error: err instanceof Error ? err.message : 'Recovery error' });
      }
    }
  );

  app.get(
    '/api/recovery/history',
    requireAuth,
    requireRoles(['ADMIN', 'SYSTEM_OPERATOR']),
    (_req, res) => {
      const history = db
        .prepare(`
          SELECT rh.*, i.incident_code, i.title as incident_title, i.is_simulation,
                 ra.display_name as action_name, ra.risk_level, u.username as executed_by_username
          FROM recovery_history rh
          JOIN incidents i ON i.id = rh.incident_id
          JOIN recovery_actions ra ON ra.action_code = rh.action_code
          LEFT JOIN users u ON u.id = rh.executed_by_user_id
          ORDER BY rh.id DESC
          LIMIT 80
        `)
        .all();
      res.json({ history });
    }
  );

  // ==================== CONTROLLED FAULT SIMULATION ====================

  app.get(
    '/api/simulation/status',
    requireAuth,
    requireRoles(['ADMIN', 'SYSTEM_OPERATOR']),
    (_req, res) => {
      res.json({
        activeFault: sandboxState.activeFault,
        faultStartedAt: sandboxState.faultStartedAt,
        containerHealthy: sandboxState.containerHealthy,
        dbPoolHealthy: sandboxState.dbPoolHealthy,
        activeReplicas: sandboxState.activeReplicas,
        consecutiveRecoveryFailures: sandboxState.consecutiveRecoveryFailures,
        circuitBreakerActive:
          sandboxState.circuitBreakerTrippedUntil !== null &&
          Date.now() < sandboxState.circuitBreakerTrippedUntil,
      });
    }
  );

  app.post(
    '/api/simulation/trigger',
    requireAuth,
    requireRoles(['ADMIN', 'SYSTEM_OPERATOR']),
    (req: AuthenticatedRequest, res) => {
      const schema = z.object({
        faultType: z.enum([
          'CONTAINER_CRASH',
          'HTTP_503_SPIKE',
          'HIGH_CPU',
          'HIGH_LATENCY',
          'DB_CONNECTION_FAILURE',
          'UNRECOVERABLE_FAULT',
        ]),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid simulation faultType.' });
        return;
      }

      const faultType: FaultType = parsed.data.faultType;
      triggerSandboxFault(faultType);

      const snapshot = collectMonitoringSnapshot();
      persistMonitoringSnapshot(snapshot);
      const incident = evaluateAnomalies(snapshot);

      writeAuditLog({
        actorUserId: req.authUser!.id,
        actorRole: req.authUser!.role,
        action: 'SIMULATION_FAULT_TRIGGERED',
        targetResource: `sandbox:${faultType}`,
        details: { incidentCode: incident?.incident_code ?? null },
        ipAddress: req.ip,
      });

      broadcastTelemetry('snapshot', snapshot);
      if (incident) {
        broadcastTelemetry('incident_created', incident);
      }

      res.json({ ok: true, faultType, snapshot, incident });
    }
  );

  app.post(
    '/api/simulation/reset',
    requireAuth,
    requireRoles(['ADMIN', 'SYSTEM_OPERATOR']),
    (req: AuthenticatedRequest, res) => {
      resetSandboxState();
      const now = new Date().toISOString();

      db.prepare(`
        UPDATE incidents
        SET status = 'RESOLVED', resolved_at = COALESCE(resolved_at, ?)
        WHERE is_simulation = 1 AND status NOT IN ('RESOLVED')
      `).run(now);

      const snapshot = collectMonitoringSnapshot();
      persistMonitoringSnapshot(snapshot);

      db.prepare(`
        INSERT INTO application_logs (timestamp, service, level, message, status_code, latency_ms, is_simulated)
        VALUES (?, 'sandbox-controller', 'INFO', 'Demo sandbox environment reset to verified healthy baseline.', 200, ?, 1)
      `).run(now, snapshot.apiResponseMs);

      writeAuditLog({
        actorUserId: req.authUser!.id,
        actorRole: req.authUser!.role,
        action: 'SIMULATION_RESET',
        targetResource: 'sandbox:all',
        details: {},
        ipAddress: req.ip,
      });

      broadcastTelemetry('snapshot', snapshot);
      res.json({ ok: true, snapshot });
    }
  );

  // ==================== AUDIT LOGS & SETTINGS ====================

  app.get(
    '/api/audit-logs',
    requireAuth,
    requireRoles(['ADMIN', 'SYSTEM_OPERATOR']),
    (_req, res) => {
      const logs = db
        .prepare(`
          SELECT al.*, u.username as actor_username
          FROM audit_logs al
          LEFT JOIN users u ON u.id = al.actor_user_id
          ORDER BY al.id DESC
          LIMIT 120
        `)
        .all();
      res.json({ logs });
    }
  );

  app.get(
    '/api/settings',
    requireAuth,
    requireRoles(['ADMIN', 'SYSTEM_OPERATOR']),
    (_req, res) => {
      const settings = db.prepare('SELECT * FROM system_settings ORDER BY key ASC').all();
      const operators = db
        .prepare("SELECT id, username, email, role, full_name, is_active, created_at FROM users WHERE role IN ('ADMIN', 'SYSTEM_OPERATOR') ORDER BY id ASC")
        .all();
      res.json({ settings, operators });
    }
  );

  app.put(
    '/api/settings',
    requireAuth,
    requireRoles(['ADMIN']),
    (req: AuthenticatedRequest, res) => {
      const schema = z.object({
        updates: z.array(z.object({ key: z.string().min(1), value: z.string().min(1) })),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid settings update payload.' });
        return;
      }

      const updateStmt = db.prepare(
        "UPDATE system_settings SET value = ?, updated_at = datetime('now') WHERE key = ?"
      );
      const tx = db.transaction((items: Array<{ key: string; value: string }>) => {
        for (const item of items) {
          updateStmt.run(item.value, item.key);
        }
      });
      tx(parsed.data.updates);

      writeAuditLog({
        actorUserId: req.authUser!.id,
        actorRole: req.authUser!.role,
        action: 'SETTINGS_UPDATED',
        targetResource: 'system_settings',
        details: { keys: parsed.data.updates.map((u) => u.key) },
        ipAddress: req.ip,
      });

      res.json({ ok: true });
    }
  );

  app.post(
    '/api/users/operators',
    requireAuth,
    requireRoles(['ADMIN']),
    (req: AuthenticatedRequest, res) => {
      const schema = z.object({
        username: z.string().min(3).max(60),
        email: z.string().email(),
        password: z.string().min(8).max(128),
        fullName: z.string().min(2).max(100),
        role: z.enum(['ADMIN', 'SYSTEM_OPERATOR']),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid operator payload.' });
        return;
      }

      try {
        const pwHash = hashPassword(parsed.data.password);
        const info = db
          .prepare(`
            INSERT INTO users (username, email, password_hash, role, full_name)
            VALUES (?, ?, ?, ?, ?)
          `)
          .run(
            parsed.data.username.trim(),
            parsed.data.email.trim().toLowerCase(),
            pwHash,
            parsed.data.role,
            parsed.data.fullName.trim()
          );

        writeAuditLog({
          actorUserId: req.authUser!.id,
          actorRole: req.authUser!.role,
          action: 'OPERATOR_CREATED',
          targetResource: `user:${parsed.data.username}`,
          details: { role: parsed.data.role },
          ipAddress: req.ip,
        });

        res.status(201).json({ id: Number(info.lastInsertRowid) });
      } catch {
        res.status(409).json({ error: 'Username or email already exists.' });
      }
    }
  );

  return app;
}
