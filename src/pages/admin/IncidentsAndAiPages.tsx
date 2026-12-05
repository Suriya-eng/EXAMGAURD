import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { BrainCircuit, CheckCircle2, Play, RefreshCw, Search, ShieldAlert } from 'lucide-react';
import { ApiError, apiRequest } from '../../services/api';
import { StatusLabel } from '../../components/StatusBadge';
import type {
  AIAnalysisRow,
  ApplicationLogRow,
  IncidentRow,
  RecoveryActionDef,
  RecoveryHistoryRow,
} from '../../types';

export function IncidentsPage() {
  const [incidents, setIncidents] = useState<IncidentRow[]>([]);
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [severityFilter, setSeverityFilter] = useState('ALL');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);

  const loadIncidents = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (statusFilter !== 'ALL') qs.set('status', statusFilter);
      if (severityFilter !== 'ALL') qs.set('severity', severityFilter);
      const res = await apiRequest<{ incidents: IncidentRow[] }>(`/api/incidents?${qs.toString()}`);
      setIncidents(res.incidents);
    } finally {
      setLoading(false);
    }
  }, [statusFilter, severityFilter]);

  useEffect(() => {
    void loadIncidents();
  }, [loadIncidents]);

  const filtered = incidents.filter((inc) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      inc.incident_code.toLowerCase().includes(q) ||
      inc.title.toLowerCase().includes(q) ||
      inc.affected_service.toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">Incident Management</h1>
          <p className="text-sm text-slate-400 mt-1">
            Detected infrastructure anomalies, AI diagnoses, and self-healing verification states.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadIncidents()}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
        >
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Refresh</span>
        </button>
      </div>

      <div className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-4">
        <div className="relative flex-1 max-w-sm">
          <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search incident code, title, or service..."
            className="w-full pl-9 pr-4 py-2 text-sm bg-[#0F172A] border border-slate-700 rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            aria-label="Filter by incident status"
            className="px-3 py-2 text-xs bg-[#0F172A] border border-slate-700 rounded-lg text-slate-200"
          >
            <option value="ALL">All Statuses</option>
            <option value="DETECTED">DETECTED</option>
            <option value="INVESTIGATING">INVESTIGATING</option>
            <option value="AWAITING_APPROVAL">AWAITING_APPROVAL</option>
            <option value="RECOVERING">RECOVERING</option>
            <option value="VERIFYING">VERIFYING</option>
            <option value="RESOLVED">RESOLVED</option>
            <option value="FAILED">FAILED</option>
            <option value="ESCALATED">ESCALATED</option>
          </select>

          <select
            value={severityFilter}
            onChange={(e) => setSeverityFilter(e.target.value)}
            aria-label="Filter by severity"
            className="px-3 py-2 text-xs bg-[#0F172A] border border-slate-700 rounded-lg text-slate-200"
          >
            <option value="ALL">All Severities</option>
            <option value="CRITICAL">CRITICAL</option>
            <option value="HIGH">HIGH</option>
            <option value="MEDIUM">MEDIUM</option>
            <option value="LOW">LOW</option>
          </select>
        </div>
      </div>

      <div className="bg-[#0F172A] border border-slate-800 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#0B1222] text-slate-400 border-b border-slate-800">
              <tr>
                <th className="px-5 py-3">Incident ID</th>
                <th className="px-5 py-3">Title & Origin</th>
                <th className="px-5 py-3">Service</th>
                <th className="px-5 py-3">Severity</th>
                <th className="px-5 py-3">Status</th>
                <th className="px-5 py-3">Recommended Action</th>
                <th className="px-5 py-3">Detected</th>
                <th className="px-5 py-3 text-right">Inspect</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {loading ? (
                <tr>
                  <td colSpan={8} className="px-5 py-8 text-center text-slate-500">
                    Loading incidents...
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-5 py-10 text-center text-slate-400">
                    No incidents found. Visit{' '}
                    <Link to="/admin/simulation" className="text-blue-400 hover:underline">
                      Fault Simulation
                    </Link>{' '}
                    to trigger a controlled outage test.
                  </td>
                </tr>
              ) : (
                filtered.map((inc) => (
                  <tr key={inc.id} className="hover:bg-slate-800/30">
                    <td className="px-5 py-3.5 font-mono font-semibold text-blue-400 whitespace-nowrap">
                      {inc.incident_code}
                    </td>
                    <td className="px-5 py-3.5">
                      <p className="font-medium text-slate-100">{inc.title}</p>
                      <p className="text-slate-500 mt-0.5 font-mono">
                        {inc.is_simulation ? `SIMULATION (${inc.simulation_fault_type})` : 'PRODUCTION'}
                      </p>
                    </td>
                    <td className="px-5 py-3.5 font-mono text-slate-300">{inc.affected_service}</td>
                    <td className="px-5 py-3.5">
                      <StatusLabel status={inc.severity} dark />
                    </td>
                    <td className="px-5 py-3.5">
                      <StatusLabel status={inc.status} dark />
                    </td>
                    <td className="px-5 py-3.5 font-mono text-slate-300">
                      {inc.recommended_action ?? 'Pending AI analysis'}
                    </td>
                    <td className="px-5 py-3.5 font-mono text-slate-400 whitespace-nowrap">
                      {new Date(inc.detected_at).toLocaleTimeString([], { hour12: false })}
                    </td>
                    <td className="px-5 py-3.5 text-right">
                      <Link
                        to={`/admin/incidents/${inc.id}`}
                        className="px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-md whitespace-nowrap"
                      >
                        Open
                      </Link>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export function IncidentDetailPage() {
  const { incidentId } = useParams();
  const [incident, setIncident] = useState<IncidentRow | null>(null);
  const [analyses, setAnalyses] = useState<AIAnalysisRow[]>([]);
  const [recoveries, setRecoveries] = useState<RecoveryHistoryRow[]>([]);
  const [logs, setLogs] = useState<ApplicationLogRow[]>([]);
  const [actions, setActions] = useState<RecoveryActionDef[]>([]);
  const [selectedAction, setSelectedAction] = useState<string>('');
  const [busy, setBusy] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const loadDetail = useCallback(async () => {
    if (!incidentId) return;
    const [detail, actRes] = await Promise.all([
      apiRequest<{
        incident: IncidentRow;
        analyses: AIAnalysisRow[];
        recoveries: RecoveryHistoryRow[];
        logs: ApplicationLogRow[];
      }>(`/api/incidents/${incidentId}`),
      apiRequest<{ actions: RecoveryActionDef[] }>('/api/recovery/actions'),
    ]);
    setIncident(detail.incident);
    setAnalyses(detail.analyses);
    setRecoveries(detail.recoveries);
    setLogs(detail.logs);
    setActions(actRes.actions);
    if (detail.analyses[0]?.recommended_action) {
      setSelectedAction(detail.analyses[0].recommended_action);
    } else if (actRes.actions[0]) {
      setSelectedAction(actRes.actions[0].action_code);
    }
  }, [incidentId]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  const handleAnalyse = async () => {
    if (!incident) return;
    setBusy('analyse');
    setBanner(null);
    try {
      const res = await apiRequest<{ modelUsed: string; isFallback: boolean }>(
        `/api/incidents/${incident.id}/analyse`,
        { method: 'POST' }
      );
      setBanner({
        type: 'ok',
        text: `Root cause analysis completed via ${res.modelUsed}${res.isFallback ? ' (deterministic fallback)' : ''}.`,
      });
      await loadDetail();
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof ApiError ? err.message : 'AI analysis failed.' });
    } finally {
      setBusy(null);
    }
  };

  const handleRecover = async () => {
    if (!incident) return;
    setBusy('recover');
    setBanner(null);
    try {
      const res = await apiRequest<{ ok: boolean; message: string }>(`/api/recovery/${incident.id}/approve`, {
        method: 'POST',
        body: JSON.stringify({ actionCode: selectedAction }),
      });
      setBanner({ type: res.ok ? 'ok' : 'err', text: res.message });
      await loadDetail();
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof ApiError ? err.message : 'Recovery execution blocked or failed.' });
      await loadDetail();
    } finally {
      setBusy(null);
    }
  };

  const handleClose = async () => {
    if (!incident) return;
    setBusy('close');
    try {
      await apiRequest(`/api/incidents/${incident.id}/close`, { method: 'POST' });
      setBanner({ type: 'ok', text: 'Incident manually closed and marked RESOLVED.' });
      await loadDetail();
    } finally {
      setBusy(null);
    }
  };

  if (!incident) {
    return <div className="h-64 bg-[#0F172A] border border-slate-800 rounded-xl animate-pulse" />;
  }

  const latestAnalysis = analyses[0];
  const parsedEvidence = latestAnalysis ? (JSON.parse(latestAnalysis.evidence_json || '[]') as string[]) : [];
  const parsedStrategies = latestAnalysis
    ? (JSON.parse(latestAnalysis.alternative_strategies_json || '[]') as string[])
    : [];

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-3 text-xs font-mono text-slate-400">
            <Link to="/admin/incidents" className="text-blue-400 hover:underline">
              Incidents
            </Link>
            <span>/</span>
            <span>{incident.incident_code}</span>
            <span>·</span>
            <span>{incident.is_simulation ? 'SIMULATION SANDBOX' : 'PRODUCTION'}</span>
          </div>
          <h1 className="text-2xl font-bold text-white mt-1">{incident.title}</h1>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <StatusLabel status={incident.severity} dark />
          <StatusLabel status={incident.status} dark />
          {incident.status !== 'RESOLVED' && (
            <button
              type="button"
              disabled={busy !== null}
              onClick={handleClose}
              className="px-3.5 py-2 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg cursor-pointer"
            >
              Close Incident
            </button>
          )}
        </div>
      </div>

      {banner && (
        <div
          className={`p-4 rounded-xl border text-sm ${
            banner.type === 'ok'
              ? 'bg-emerald-950/40 border-emerald-700/60 text-emerald-200'
              : 'bg-red-950/40 border-red-700/60 text-red-200'
          }`}
        >
          {banner.text}
        </div>
      )}

      {/* Workflow Actions */}
      <div className="bg-[#0F172A] border border-slate-800 rounded-xl p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-5">
        <div className="space-y-1">
          <h2 className="text-sm font-semibold text-white">Self-Healing Control Pipeline</h2>
          <p className="text-xs text-slate-400">
            1. Analyse telemetry with Gemini AI · 2. Select an allowlisted recovery action · 3. Execute & verify health probes
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={busy !== null}
            onClick={handleAnalyse}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 rounded-lg cursor-pointer whitespace-nowrap"
          >
            <BrainCircuit className="w-4 h-4" aria-hidden="true" />
            <span>{busy === 'analyse' ? 'Analysing...' : 'Run AI Root Cause Analysis'}</span>
          </button>

          <select
            value={selectedAction}
            onChange={(e) => setSelectedAction(e.target.value)}
            aria-label="Allowlisted recovery action"
            className="px-3 py-2 text-xs font-mono bg-[#070D19] border border-slate-700 rounded-lg text-slate-100"
          >
            {actions.map((a) => (
              <option key={a.action_code} value={a.action_code}>
                {a.action_code} ({a.risk_level})
              </option>
            ))}
          </select>

          <button
            type="button"
            disabled={busy !== null || incident.status === 'RESOLVED'}
            onClick={handleRecover}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 rounded-lg cursor-pointer whitespace-nowrap"
          >
            <Play className="w-4 h-4" aria-hidden="true" />
            <span>{busy === 'recover' ? 'Executing & Verifying...' : 'Approve & Execute Recovery'}</span>
          </button>
        </div>
      </div>

      {/* AI Diagnosis & Verification Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-[#0F172A] border border-slate-800 rounded-xl p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white">AI Root Cause Diagnosis</h2>
            {latestAnalysis && (
              <span className="text-xs font-mono text-slate-400">
                {latestAnalysis.model_used} · Confidence {latestAnalysis.confidence}%
              </span>
            )}
          </div>

          {!latestAnalysis ? (
            <p className="text-sm text-slate-400">
              No AI analysis recorded yet. Click "Run AI Root Cause Analysis" above to inspect logs and metrics.
            </p>
          ) : (
            <div className="space-y-4 text-sm">
              <div>
                <p className="text-xs text-slate-400">Probable Root Cause</p>
                <p className="text-slate-100 mt-1">{latestAnalysis.probable_root_cause}</p>
              </div>
              <div>
                <p className="text-xs text-slate-400">Supporting Evidence</p>
                <ul className="mt-1 space-y-1 text-xs font-mono text-slate-300 list-disc list-inside">
                  {parsedEvidence.map((ev, idx) => (
                    <li key={idx}>{ev}</li>
                  ))}
                </ul>
              </div>
              <div className="grid grid-cols-2 gap-4 pt-2 border-t border-slate-800">
                <div>
                  <p className="text-xs text-slate-400">Recommended Action</p>
                  <p className="text-xs font-mono font-semibold text-blue-400 mt-1">
                    {latestAnalysis.recommended_action}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-slate-400">Approval Policy</p>
                  <p className="text-xs font-semibold text-slate-200 mt-1">
                    {latestAnalysis.requires_approval ? 'Admin Approval Required' : 'Auto-Heal Eligible'}
                  </p>
                </div>
              </div>
              <div>
                <p className="text-xs text-slate-400">Recovery Risk & Explanation</p>
                <p className="text-xs text-slate-300 mt-1 leading-relaxed">{latestAnalysis.recovery_risk}</p>
                <p className="text-xs text-slate-400 mt-2 leading-relaxed">{latestAnalysis.explanation}</p>
              </div>
              {parsedStrategies.length > 0 && (
                <div>
                  <p className="text-xs text-slate-400">Alternative Strategies</p>
                  <ul className="mt-1 space-y-1 text-xs text-slate-300 list-disc list-inside">
                    {parsedStrategies.map((st, idx) => (
                      <li key={idx}>{st}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="bg-[#0F172A] border border-slate-800 rounded-xl p-6 space-y-4">
          <h2 className="text-sm font-semibold text-white">Recovery Executions & Verification Evidence</h2>
          {recoveries.length === 0 ? (
            <p className="text-sm text-slate-400">No recovery executions recorded for this incident yet.</p>
          ) : (
            <div className="space-y-4">
              {recoveries.map((rec) => {
                const evidence = JSON.parse(rec.verification_evidence_json || '{}') as Record<string, unknown>;
                return (
                  <div key={rec.id} className="bg-[#070D19] border border-slate-800 rounded-lg p-4 space-y-2.5 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-mono font-semibold text-white">{rec.action_code}</span>
                      <StatusLabel status={rec.execution_status} dark />
                    </div>
                    <p className="text-slate-400">
                      Mode: {rec.execution_mode} · Pre: {rec.previous_health_status} → Post:{' '}
                      <span className="text-slate-200 font-semibold">{rec.post_recovery_health_status}</span>
                    </p>
                    <pre className="text-[11px] font-mono text-slate-300 bg-[#0B1222] p-3 rounded border border-slate-800 overflow-x-auto">
                      {JSON.stringify(evidence, null, 2)}
                    </pre>
                  </div>
                );
              })}
            </div>
          )}

          <div className="pt-3 border-t border-slate-800 space-y-2">
            <h3 className="text-xs font-semibold text-slate-300">Correlated Logs</h3>
            {logs.map((l) => (
              <div key={l.id} className="text-xs font-mono text-slate-400">
                [{new Date(l.timestamp).toLocaleTimeString([], { hour12: false })}] {l.level}: {l.message}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

export function AiRootCausePage() {
  const [incidents, setIncidents] = useState<IncidentRow[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [latestOutput, setLatestOutput] = useState<{
    modelUsed: string;
    isFallback: boolean;
    result: Record<string, unknown>;
    errorNote?: string;
  } | null>(null);

  const load = useCallback(async () => {
    const res = await apiRequest<{ incidents: IncidentRow[] }>('/api/incidents');
    setIncidents(res.incidents);
    if (res.incidents[0] && selectedId === null) {
      setSelectedId(res.incidents[0].id);
    }
  }, [selectedId]);

  useEffect(() => {
    void load();
  }, [load]);

  const runAnalysis = async () => {
    if (!selectedId) return;
    setBusy(true);
    try {
      const res = await apiRequest<{
        modelUsed: string;
        isFallback: boolean;
        result: Record<string, unknown>;
        errorNote?: string;
      }>('/api/ai/analyse-incident', {
        method: 'POST',
        body: JSON.stringify({ incidentId: selectedId }),
      });
      setLatestOutput(res);
      await load();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-white">AI Root Cause Analysis Engine</h1>
        <p className="text-sm text-slate-400 mt-1">
          Structured Gemini intelligence with Zod schema validation, allowlist enforcement, and deterministic runbook fallback.
        </p>
      </div>

      <div className="bg-[#0F172A] border border-slate-800 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex-1 max-w-md">
          <label htmlFor="ai-inc-select" className="block text-xs text-slate-400 mb-1.5">
            Select Incident for Deep Root Cause Inspection
          </label>
          <select
            id="ai-inc-select"
            value={selectedId ?? ''}
            onChange={(e) => setSelectedId(Number(e.target.value))}
            className="w-full px-3.5 py-2 text-sm bg-[#070D19] border border-slate-700 rounded-lg text-white"
          >
            {incidents.length === 0 ? (
              <option value="">No incidents available — trigger a fault simulation first</option>
            ) : (
              incidents.map((inc) => (
                <option key={inc.id} value={inc.id}>
                  {inc.incident_code} — {inc.title} ({inc.status})
                </option>
              ))
            )}
          </select>
        </div>

        <button
          type="button"
          disabled={!selectedId || busy}
          onClick={runAnalysis}
          className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 rounded-lg cursor-pointer whitespace-nowrap shrink-0"
        >
          <BrainCircuit className="w-4 h-4" aria-hidden="true" />
          <span>{busy ? 'Running Gemini Analysis...' : 'Analyse Incident with AI'}</span>
        </button>
      </div>

      {latestOutput && (
        <div className="bg-[#0F172A] border border-slate-800 rounded-xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <CheckCircle2 className="w-4 h-4 text-emerald-400" aria-hidden="true" />
              <span>Validated Structured AI Diagnosis</span>
            </div>
            <span className="text-xs font-mono text-slate-400">
              Engine: {latestOutput.modelUsed} {latestOutput.isFallback ? '(Rule-Based Fallback)' : '(Live Gemini API)'}
            </span>
          </div>
          {latestOutput.errorNote && (
            <p className="text-xs text-amber-300 bg-amber-950/40 border border-amber-800/60 rounded-lg px-3.5 py-2">
              {latestOutput.errorNote}
            </p>
          )}
          <pre className="p-4 text-xs font-mono text-slate-200 bg-[#070D19] border border-slate-800 rounded-lg overflow-x-auto">
            {JSON.stringify(latestOutput.result, null, 2)}
          </pre>
        </div>
      )}

      <div className="bg-[#0F172A] border border-slate-800 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-800">
          <h2 className="text-sm font-semibold text-white">Recent Diagnosed Incidents</h2>
        </div>
        <div className="divide-y divide-slate-800">
          {incidents.filter((i) => i.probable_root_cause).length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500 flex flex-col items-center gap-2">
              <ShieldAlert className="w-5 h-5 text-slate-500" aria-hidden="true" />
              <span>No incidents have been analysed by AI yet.</span>
            </div>
          ) : (
            incidents
              .filter((i) => i.probable_root_cause)
              .map((inc) => (
                <div key={inc.id} className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="space-y-1">
                    <p className="text-sm font-semibold text-white">
                      <span className="font-mono text-blue-400 mr-2">{inc.incident_code}</span>
                      {inc.title}
                    </p>
                    <p className="text-xs text-slate-300">{inc.probable_root_cause}</p>
                    <p className="text-xs font-mono text-slate-400">
                      Action: {inc.recommended_action} · Confidence: {inc.ai_confidence}% · Model: {inc.ai_model_used}
                    </p>
                  </div>
                  <Link
                    to={`/admin/incidents/${inc.id}`}
                    className="px-3.5 py-2 text-xs font-medium text-white bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg whitespace-nowrap shrink-0"
                  >
                    Inspect Detail
                  </Link>
                </div>
              ))
          )}
        </div>
      </div>
    </div>
  );
}
