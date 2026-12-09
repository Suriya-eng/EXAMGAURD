import express from 'express';
import { z } from 'zod';
import {
  dbAll,
  dbGet,
  dbRun,
  dbTransaction,
  ensureDbReady,
  getStorageMode,
  hashPassword,
} from './db.ts';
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

let baselineSeeded = false;

export function createApp(): express.Express {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));

  // Ensure DB schema + initial seed + baseline snapshot exist before handling any request
  app.use(async (_req, _res, next) => {
    try {
      await ensureDbReady();
      if (!baselineSeeded) {
        const metricCount = await dbGet<{ cnt: number }>('SELECT COUNT(*) as cnt FROM monitoring_metrics');
        if (Number(metricCount?.cnt ?? 0) === 0) {
          const initial = await collectMonitoringSnapshot();
          await persistMonitoringSnapshot(initial);
        }
        baselineSeeded = true;
      }
      next();
    } catch (err) {
      next(err);
    }
  });

  // Same-origin / explicit CORS safeguard (no wildcard on authenticated routes)
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    const appUrl = process.env.APP_URL?.trim().replace(/\/+$/, '');
    const vercelUrl = process.env.VERCEL_URL?.trim() ? `https://${process.env.VERCEL_URL.trim()}` : '';
    const vercelProdUrl = process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim()
      ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL.trim()}`
      : '';
    const hostHeader = (req.headers['x-forwarded-host'] || req.headers.host || '').toString();
    const allowedExtras = (process.env.ALLOWED_ORIGINS || '')
      .split(',')
      .map((s) => s.trim().replace(/\/+$/, ''))
      .filter(Boolean);

    const isAllowed =
      Boolean(origin) &&
      (origin!.includes('localhost') ||
        origin!.includes('127.0.0.1') ||
        (appUrl && origin === appUrl) ||
        (vercelUrl && origin === vercelUrl) ||
        (vercelProdUrl && origin === vercelProdUrl) ||
        (hostHeader && (origin === `https://${hostHeader}` || origin === `http://${hostHeader}`)) ||
        allowedExtras.includes(origin!));

    if (isAllowed && origin) {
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

  app.get('/health', async (_req, res) => {
    const snapshot = await collectMonitoringSnapshot();
    const healthy = snapshot.availabilityPercent >= 95 && snapshot.dbConnected;
    res.status(healthy ? 200 : 503).json({
      status: healthy ? 'healthy' : 'unhealthy',
      service: 'examguard-ai',
      storageMode: getStorageMode(),
      timestamp: snapshot.timestamp,
      availabilityPercent: snapshot.availabilityPercent,
      isSimulatedFault: snapshot.isSimulated,
      activeFault: snapshot.activeFault,
    });
  });

  app.get('/health/ready', async (_req, res) => {
    const dbCheck = await measureDbQueryLatency();
    const snapshot = await collectMonitoringSnapshot();
    const ready = dbCheck.connected && snapshot.dbConnected && snapshot.availabilityPercent >= 95;
    res.status(ready ? 200 : 503).json({
      ready,
      storageMode: getStorageMode(),
      database: dbCheck.connected && snapshot.dbConnected ? 'connected' : 'disconnected',
      dbLatencyMs: dbCheck.latencyMs,
      activeReplicas: snapshot.activeReplicas,
      isSimulatedFault: snapshot.isSimulated,
    });
  });

  app.get('/metrics', async (_req, res) => {
    const snapshot = await collectMonitoringSnapshot();
    res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
    res.send(buildPrometheusMetrics(snapshot));
  });

  // ==================== AUTHENTICATION ====================

  app.get('/api/auth/admin-status', async (_req, res) => {
    res.json(await getAdminClaimStatus());
  });

  app.post('/api/auth/bootstrap-admin', rateLimit(10, 60_000), async (req, res) => {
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

    const result = await bootstrapFirstAdmin(parsed.data);
    if (!result.ok) {
      res.status(409).json({ error: result.error });
      return;
    }

    const token = signAuthToken(result.user);
    res.status(201).json({ token, user: result.user });
  });

  app.post('/api/auth/login', rateLimit(25, 60_000), async (req, res) => {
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

    const user = await authenticateUser(parsed.data.identifier, parsed.data.password);
    if (!user) {
      await writeAuditLog({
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
    await writeAuditLog({
      actorUserId: user.id,
      actorRole: user.role,
      action: 'LOGIN_SUCCESS',
      targetResource: `user:${user.username}`,
      details: { role: user.role },
      ipAddress: req.ip,
    });

    res.json({ token, user });
  });

  app.post('/api/auth/logout', requireAuth, async (req: AuthenticatedRequest, res) => {
    if (req.authUser) {
      await revokeToken(req.authUser.jti);
      await writeAuditLog({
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

    const student = await dbGet(
      `SELECT s.*, u.email, u.username
       FROM students s
       JOIN users u ON u.id = s.user_id
       WHERE s.user_id = ?`,
      req.authUser!.id
    );

    if (!student) {
      res.status(404).json({ error: 'Student profile not found for this account.' });
      return;
    }
    res.json({ student });
  });

  app.get('/api/results', requireAuth, async (req: AuthenticatedRequest, res) => {
    if (!(await applySimulatedPortalBehavior(res))) return;

    const student = await dbGet<{
      id: number;
      register_number: string;
      full_name: string;
      department: string;
      current_semester: number;
      cgpa: number;
    }>(
      'SELECT id, register_number, full_name, department, current_semester, cgpa FROM students WHERE user_id = ?',
      req.authUser!.id
    );

    if (!student) {
      res.status(404).json({ error: 'Student academic record not found.' });
      return;
    }

    const semParam = req.query.semester ? Number(req.query.semester) : null;
    const results = semParam
      ? await dbAll(
          `SELECT r.*, sub.subject_code, sub.subject_name, sub.credits, sub.max_internal, sub.max_external
           FROM examination_results r
           JOIN subjects sub ON sub.id = r.subject_id
           WHERE r.student_id = ? AND r.semester = ?
           ORDER BY sub.subject_code ASC`,
          student.id,
          semParam
        )
      : await dbAll(
          `SELECT r.*, sub.subject_code, sub.subject_name, sub.credits, sub.max_internal, sub.max_external
           FROM examination_results r
           JOIN subjects sub ON sub.id = r.subject_id
           WHERE r.student_id = ?
           ORDER BY r.semester DESC, sub.subject_code ASC`,
          student.id
        );

    res.json({ student, results });
  });

  app.get('/api/results/:resultId', requireAuth, async (req: AuthenticatedRequest, res) => {
    if (!(await applySimulatedPortalBehavior(res))) return;

    const resultId = Number(req.params.resultId);
    if (!Number.isInteger(resultId)) {
      res.status(400).json({ error: 'Invalid result ID.' });
      return;
    }

    const student = await dbGet<{ id: number }>(
      'SELECT id FROM students WHERE user_id = ?',
      req.authUser!.id
    );
    if (!student) {
      res.status(404).json({ error: 'Student record not found.' });
      return;
    }

    const row = await dbGet(
      `SELECT r.*, sub.subject_code, sub.subject_name, sub.credits, sub.max_internal, sub.max_external
       FROM examination_results r
       JOIN subjects sub ON sub.id = r.subject_id
       WHERE r.id = ? AND r.student_id = ?`,
      resultId,
      student.id
    );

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
    async (_req, res) => {
      const snapshot = await collectMonitoringSnapshot();
      const activeIncidentsRow = await dbGet<{ cnt: number }>(
        "SELECT COUNT(*) as cnt FROM incidents WHERE status NOT IN ('RESOLVED')"
      );
      const resolvedIncidentsRow = await dbGet<{ cnt: number }>(
        "SELECT COUNT(*) as cnt FROM incidents WHERE status = 'RESOLVED'"
      );
      const recoveryStats = await dbGet<{ total: number; success_count: number | null }>(`
        SELECT
          COUNT(*) as total,
          SUM(CASE WHEN execution_status = 'SUCCESS' THEN 1 ELSE 0 END) as success_count
        FROM recovery_history
      `);

      const recentLogs = await dbAll('SELECT * FROM application_logs ORDER BY id DESC LIMIT 12');

      const totalRec = Number(recoveryStats?.total ?? 0);
      const successCount = Number(recoveryStats?.success_count ?? 0);
      const recoverySuccessRate =
        totalRec > 0 ? Number(((successCount / totalRec) * 100).toFixed(1)) : 100.0;

      const activeCnt = Number(activeIncidentsRow?.cnt ?? 0);
      const overallStatus =
        !snapshot.dbConnected || snapshot.availabilityPercent < 50
          ? 'CRITICAL'
          : snapshot.cpuPercent >= 80 || snapshot.apiResponseMs >= 450 || activeCnt > 0
          ? 'DEGRADED'
          : 'HEALTHY';

      res.json({
        overallStatus,
        storageMode: getStorageMode(),
        snapshot,
        counts: {
          activeIncidents: activeCnt,
          resolvedIncidents: Number(resolvedIncidentsRow?.cnt ?? 0),
          totalRecoveries: totalRec,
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
    async (_req, res) => {
      res.json({ snapshot: await collectMonitoringSnapshot() });
    }
  );

  app.get(
    '/api/monitoring/history',
    requireAuth,
    requireRoles(['ADMIN', 'SYSTEM_OPERATOR']),
    async (req, res) => {
      const limit = Math.min(120, Math.max(10, Number(req.query.limit) || 40));
      const rows = (
        await dbAll('SELECT * FROM monitoring_metrics ORDER BY id DESC LIMIT ?', limit)
      ).reverse();
      res.json({ history: rows });
    }
  );

  app.get(
    '/api/monitoring/logs',
    requireAuth,
    requireRoles(['ADMIN', 'SYSTEM_OPERATOR']),
    async (req, res) => {
      const level = typeof req.query.level === 'string' ? req.query.level : null;
      const rows = level
        ? await dbAll('SELECT * FROM application_logs WHERE level = ? ORDER BY id DESC LIMIT 60', level)
        : await dbAll('SELECT * FROM application_logs ORDER BY id DESC LIMIT 60');
      res.json({ logs: rows });
    }
  );

  app.get(
    '/api/monitoring/stream',
    requireAuth,
    requireRoles(['ADMIN', 'SYSTEM_OPERATOR']),
    async (req, res) => {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders();

      const send = (event: string, data: unknown) => {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };

      send('snapshot', await collectMonitoringSnapshot());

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
    async (req, res) => {
      const status =
        typeof req.query.status === 'string' && req.query.status !== 'ALL' ? req.query.status : null;
      const severity =
        typeof req.query.severity === 'string' && req.query.severity !== 'ALL'
          ? req.query.severity
          : null;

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

      const rows = await dbAll(sql, ...params);
      res.json({ incidents: rows });
    }
  );

  app.get(
    '/api/incidents/:incidentId',
    requireAuth,
    requireRoles(['ADMIN', 'SYSTEM_OPERATOR']),
    async (req, res) => {
      const incidentId = Number(req.params.incidentId);
      if (!Number.isInteger(incidentId)) {
        res.status(400).json({ error: 'Invalid incident ID.' });
        return;
      }

      const incident = await dbGet('SELECT * FROM incidents WHERE id = ?', incidentId);
      if (!incident) {
        res.status(404).json({ error: 'Incident not found.' });
        return;
      }

      const analyses = await dbAll(
        'SELECT * FROM ai_analyses WHERE incident_id = ? ORDER BY id DESC',
        incidentId
      );
      const recoveries = await dbAll(
        `SELECT rh.*, ra.display_name, ra.risk_level, u.username as executed_by_username
         FROM recovery_history rh
         JOIN recovery_actions ra ON ra.action_code = rh.action_code
         LEFT JOIN users u ON u.id = rh.executed_by_user_id
         WHERE rh.incident_id = ?
         ORDER BY rh.id DESC`,
        incidentId
      );
      const logs = await dbAll(
        'SELECT * FROM application_logs WHERE incident_id = ? ORDER BY id DESC',
        incidentId
      );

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
    async (req: AuthenticatedRequest, res) => {
      const incidentId = Number(req.params.incidentId);
      if (!Number.isInteger(incidentId)) {
        res.status(400).json({ error: 'Invalid incident ID.' });
        return;
      }
      const incident = await dbGet<{ incident_code: string }>(
        'SELECT incident_code FROM incidents WHERE id = ?',
        incidentId
      );
      if (!incident) {
        res.status(404).json({ error: 'Incident not found.' });
        return;
      }

      const now = new Date().toISOString();
      await dbRun(
        "UPDATE incidents SET status = 'RESOLVED', resolved_at = COALESCE(resolved_at, ?) WHERE id = ?",
        now,
        incidentId
      );

      await writeAuditLog({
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
    async (_req, res) => {
      const actions = await dbAll('SELECT * FROM recovery_actions ORDER BY action_code ASC');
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
    async (_req, res) => {
      const history = await dbAll(`
        SELECT rh.*, i.incident_code, i.title as incident_title, i.is_simulation,
               ra.display_name as action_name, ra.risk_level, u.username as executed_by_username
        FROM recovery_history rh
        JOIN incidents i ON i.id = rh.incident_id
        JOIN recovery_actions ra ON ra.action_code = rh.action_code
        LEFT JOIN users u ON u.id = rh.executed_by_user_id
        ORDER BY rh.id DESC
        LIMIT 80
      `);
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
    async (req: AuthenticatedRequest, res) => {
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

      const snapshot = await collectMonitoringSnapshot();
      await persistMonitoringSnapshot(snapshot);
      const incident = await evaluateAnomalies(snapshot);

      await writeAuditLog({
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
    async (req: AuthenticatedRequest, res) => {
      resetSandboxState();
      const now = new Date().toISOString();

      await dbRun(
        `UPDATE incidents
         SET status = 'RESOLVED', resolved_at = COALESCE(resolved_at, ?)
         WHERE is_simulation = 1 AND status NOT IN ('RESOLVED')`,
        now
      );

      const snapshot = await collectMonitoringSnapshot();
      await persistMonitoringSnapshot(snapshot);

      await dbRun(
        `INSERT INTO application_logs (timestamp, service, level, message, status_code, latency_ms, is_simulated)
         VALUES (?, 'sandbox-controller', 'INFO', 'Demo sandbox environment reset to verified healthy baseline.', 200, ?, 1)`,
        now,
        snapshot.apiResponseMs
      );

      await writeAuditLog({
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
    async (_req, res) => {
      const logs = await dbAll(`
        SELECT al.*, u.username as actor_username
        FROM audit_logs al
        LEFT JOIN users u ON u.id = al.actor_user_id
        ORDER BY al.id DESC
        LIMIT 120
      `);
      res.json({ logs });
    }
  );

  app.get(
    '/api/settings',
    requireAuth,
    requireRoles(['ADMIN', 'SYSTEM_OPERATOR']),
    async (_req, res) => {
      const settings = await dbAll('SELECT * FROM system_settings ORDER BY key ASC');
      const operators = await dbAll(
        "SELECT id, username, email, role, full_name, is_active, created_at FROM users WHERE role IN ('ADMIN', 'SYSTEM_OPERATOR') ORDER BY id ASC"
      );
      res.json({ settings, operators });
    }
  );

  app.put(
    '/api/settings',
    requireAuth,
    requireRoles(['ADMIN']),
    async (req: AuthenticatedRequest, res) => {
      const schema = z.object({
        updates: z.array(z.object({ key: z.string().min(1), value: z.string().min(1) })),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid settings update payload.' });
        return;
      }

      await dbTransaction(async (tx) => {
        for (const item of parsed.data.updates) {
          await tx.run(
            "UPDATE system_settings SET value = ?, updated_at = datetime('now') WHERE key = ?",
            item.value,
            item.key
          );
        }
      });

      await writeAuditLog({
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
    async (req: AuthenticatedRequest, res) => {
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
        const info = await dbRun(
          `INSERT INTO users (username, email, password_hash, role, full_name)
           VALUES (?, ?, ?, ?, ?)`,
          parsed.data.username.trim(),
          parsed.data.email.trim().toLowerCase(),
          pwHash,
          parsed.data.role,
          parsed.data.fullName.trim()
        );

        await writeAuditLog({
          actorUserId: req.authUser!.id,
          actorRole: req.authUser!.role,
          action: 'OPERATOR_CREATED',
          targetResource: `user:${parsed.data.username}`,
          details: { role: parsed.data.role },
          ipAddress: req.ip,
        });

        res.status(201).json({ id: info.lastInsertRowid });
      } catch {
        res.status(409).json({ error: 'Username or email already exists.' });
      }
    }
  );

  // Safe JSON error handler for unexpected server errors
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error('Unhandled API error:', err);
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}
