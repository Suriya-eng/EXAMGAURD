import { GoogleGenAI, Type } from '@google/genai';
import { z } from 'zod';
import { db } from './db.ts';
import { writeAuditLog } from './auth.ts';
import {
  ALLOWLISTED_RECOVERY_ACTIONS,
  type AIAnalysisStructured,
  type IncidentSeverity,
  type RecoveryActionCode,
} from './types.ts';

const AIAnalysisSchema = z.object({
  incident_category: z.string().min(2),
  severity: z.enum(['INFO', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL']),
  probable_root_cause: z.string().min(5),
  evidence: z.array(z.string()).min(1),
  confidence: z.number().min(0).max(100),
  recommended_action: z.enum(ALLOWLISTED_RECOVERY_ACTIONS),
  recovery_risk: z.string().min(3),
  requires_approval: z.boolean(),
  explanation: z.string().min(10),
  alternative_strategies: z.array(z.string()).optional(),
});

function buildDeterministicFallback(incident: {
  id: number;
  title: string;
  affected_service: string;
  error_category: string;
  severity: IncidentSeverity;
  observed_metrics_json: string;
  related_logs_json: string;
}): AIAnalysisStructured {
  const metrics = JSON.parse(incident.observed_metrics_json || '{}') as Record<string, unknown>;
  const logs = JSON.parse(incident.related_logs_json || '[]') as string[];

  let recommended_action: RecoveryActionCode = 'RESTART_API_WORKER';
  let probable_root_cause = 'Transient worker stall or memory pressure on examination portal API.';
  let recovery_risk = 'Low risk: brief sub-second connection drain on active worker.';
  let requires_approval = false;
  let alternative_strategies = [
    'Scale portal worker replicas horizontally to redistribute traffic.',
    'Inspect Nginx upstream keepalive timeouts and PostgreSQL max_connections.',
  ];

  if (incident.error_category === 'DATABASE_CONNECTIVITY_FAILURE') {
    recommended_action = 'RECYCLE_DB_POOL';
    probable_root_cause =
      'Database connection pool exhaustion caused by concurrent student result queries holding stale connections.';
    recovery_risk = 'Low risk: active idle connections are closed and fresh pool connections are established.';
    requires_approval = false;
    alternative_strategies = [
      'Restart portal application container if pool drain fails.',
      'Enable PgBouncer transaction pooling before peak result publication.',
    ];
  } else if (
    incident.error_category === 'APPLICATION_UNAVAILABLE' ||
    incident.error_category === 'UNRECOVERABLE_OUTAGE'
  ) {
    recommended_action = 'RESTART_PORTAL_CONTAINER';
    probable_root_cause =
      'Application worker container stopped responding to readiness probes due to uncaught runtime fault or OOM condition.';
    recovery_risk = 'Medium risk: restarts the application container; in-flight requests return 503 for ~2 seconds.';
    requires_approval = true;
    alternative_strategies = [
      'Roll back recent deployment if container crashes repeatedly after restart.',
      'Escalate to Site Reliability Engineer to inspect host volume locks.',
    ];
  } else if (incident.error_category === 'HIGH_CPU_UTILIZATION') {
    recommended_action = 'SCALE_PORTAL_REPLICAS';
    probable_root_cause =
      'Heavy concurrent result lookups saturated single-worker CPU cores during peak publication window.';
    recovery_risk = 'Low risk: adds horizontal replicas without disrupting existing worker processes.';
    requires_approval = false;
  } else if (incident.error_category === 'HTTP_5XX_SPIKE') {
    recommended_action = 'RESTART_API_WORKER';
    probable_root_cause =
      'Upstream worker pool returning HTTP 503 Service Unavailable under burst load or thread lock.';
    recovery_risk = 'Low risk: gracefully cycles worker process while preserving database integrity.';
    requires_approval = false;
  } else if (incident.error_category === 'HIGH_API_LATENCY') {
    recommended_action = 'SCALE_PORTAL_REPLICAS';
    probable_root_cause =
      'Request queueing inside portal backend increased p95 response latency above SLA threshold.';
    recovery_risk = 'Low risk: scales worker replicas to drain queued requests.';
    requires_approval = false;
  }

  return {
    incident_category: incident.error_category,
    severity: incident.severity,
    probable_root_cause,
    evidence: [
      ...logs.slice(0, 2),
      `CPU=${metrics.cpuPercent ?? 'N/A'}%, Memory=${metrics.memoryPercent ?? 'N/A'}%, Latency=${metrics.apiResponseMs ?? 'N/A'}ms, ErrorRate=${metrics.errorRatePercent ?? 'N/A'}%`,
    ],
    confidence: 86,
    recommended_action,
    recovery_risk,
    requires_approval,
    explanation:
      `Deterministic SRE Runbook Analysis: ${probable_root_cause} Recommended allowlisted action '${recommended_action}' targets '${incident.affected_service}' without altering any student academic records.`,
    alternative_strategies,
  };
}

export async function analyzeIncidentWithAI(
  incidentId: number,
  actorUserId: number | null = null
): Promise<{
  analysisId: number;
  modelUsed: string;
  isFallback: boolean;
  result: AIAnalysisStructured;
  errorNote?: string;
}> {
  const incident = db
    .prepare('SELECT * FROM incidents WHERE id = ?')
    .get(incidentId) as
    | {
        id: number;
        incident_code: string;
        title: string;
        affected_service: string;
        error_category: string;
        severity: IncidentSeverity;
        status: string;
        observed_metrics_json: string;
        related_logs_json: string;
      }
    | undefined;

  if (!incident) {
    throw new Error('Incident not found');
  }

  if (incident.status === 'DETECTED') {
    db.prepare("UPDATE incidents SET status = 'INVESTIGATING' WHERE id = ?").run(incident.id);
  }

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  let modelUsed = 'deterministic-runbook-v1';
  let isFallback = true;
  let result: AIAnalysisStructured | null = null;
  let errorNote: string | undefined;

  if (apiKey) {
    try {
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });

      const prompt = `Analyze this technical infrastructure incident on the Examination Result Portal.
Incident Code: ${incident.incident_code}
Title: ${incident.title}
Affected Service: ${incident.affected_service}
Error Category: ${incident.error_category}
Initial Severity: ${incident.severity}
Observed Metrics JSON: ${incident.observed_metrics_json}
Related Logs JSON: ${incident.related_logs_json}

Rules:
1. Only solve technical infrastructure issues. Never modify student marks, grades, or academic data.
2. You MUST choose recommended_action strictly from this allowlist: ${ALLOWLISTED_RECOVERY_ACTIONS.join(', ')}.
3. Set requires_approval to true for RESTART_PORTAL_CONTAINER or ROLLBACK_DEPLOYMENT, and false for low-risk actions (RESTART_API_WORKER, RECYCLE_DB_POOL, SCALE_PORTAL_REPLICAS).
4. Ground evidence directly in the provided metrics and logs.`;

      const geminiCall = ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          systemInstruction:
            'You are EXAMGUARD AI, a principal Site Reliability Engineer diagnosing examination portal infrastructure failures. Return precise, evidence-based JSON only.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              incident_category: { type: Type.STRING },
              severity: { type: Type.STRING },
              probable_root_cause: { type: Type.STRING },
              evidence: { type: Type.ARRAY, items: { type: Type.STRING } },
              confidence: { type: Type.NUMBER },
              recommended_action: { type: Type.STRING },
              recovery_risk: { type: Type.STRING },
              requires_approval: { type: Type.BOOLEAN },
              explanation: { type: Type.STRING },
              alternative_strategies: { type: Type.ARRAY, items: { type: Type.STRING } },
            },
            required: [
              'incident_category',
              'severity',
              'probable_root_cause',
              'evidence',
              'confidence',
              'recommended_action',
              'recovery_risk',
              'requires_approval',
              'explanation',
            ],
          },
        },
      });

      const timeoutPromise = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Gemini API request timed out after 12s')), 12000)
      );

      const response = await Promise.race([geminiCall, timeoutPromise]);
      const rawText = (response.text ?? '').trim();
      const parsedJson = JSON.parse(rawText);
      const validated = AIAnalysisSchema.parse(parsedJson);

      result = validated;
      modelUsed = 'gemini-4-hydrogen';
      isFallback = false;
    } catch (err) {
      errorNote = err instanceof Error ? err.message : 'Gemini analysis unavailable; deterministic runbook used.';
      result = buildDeterministicFallback(incident);
      modelUsed = 'deterministic-runbook-fallback';
      isFallback = true;
    }
  } else {
    errorNote = 'GEMINI_API_KEY not configured; deterministic runbook analysis executed.';
    result = buildDeterministicFallback(incident);
  }

  const insertRes = db
    .prepare(`
      INSERT INTO ai_analyses (
        incident_id, model_used, is_fallback, incident_category, severity,
        probable_root_cause, evidence_json, confidence, recommended_action,
        recovery_risk, requires_approval, explanation, alternative_strategies_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      incident.id,
      modelUsed,
      isFallback ? 1 : 0,
      result.incident_category,
      result.severity,
      result.probable_root_cause,
      JSON.stringify(result.evidence),
      result.confidence,
      result.recommended_action,
      result.recovery_risk,
      result.requires_approval ? 1 : 0,
      result.explanation,
      JSON.stringify(result.alternative_strategies ?? [])
    );

  // Update incident status based on approval policy if still investigating
  const nextStatus = result.requires_approval ? 'AWAITING_APPROVAL' : 'INVESTIGATING';
  db.prepare(`
    UPDATE incidents
    SET severity = ?, status = CASE WHEN status IN ('DETECTED', 'INVESTIGATING') THEN ? ELSE status END
    WHERE id = ?
  `).run(result.severity, nextStatus, incident.id);

  writeAuditLog({
    actorUserId,
    actorRole: actorUserId ? 'ADMIN' : 'AI_ENGINE',
    action: 'AI_INCIDENT_ANALYSED',
    targetResource: `incident:${incident.incident_code}`,
    details: {
      modelUsed,
      isFallback,
      recommendedAction: result.recommended_action,
      confidence: result.confidence,
      errorNote,
    },
  });

  return {
    analysisId: Number(insertRes.lastInsertRowid),
    modelUsed,
    isFallback,
    result,
    errorNote,
  };
}
