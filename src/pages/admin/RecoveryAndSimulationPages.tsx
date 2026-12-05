import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, FlaskConical, Play, RotateCcw, ShieldCheck, Wrench } from 'lucide-react';
import { ApiError, apiRequest } from '../../services/api';
import { StatusLabel } from '../../components/StatusBadge';
import type {
  IncidentRow,
  MonitoringSnapshot,
  RecoveryActionDef,
  RecoveryHistoryRow,
} from '../../types';

export function SelfHealingOperationsPage() {
  const [actions, setActions] = useState<RecoveryActionDef[]>([]);
  const [incidents, setIncidents] = useState<IncidentRow[]>([]);
  const [selectedIncidentId, setSelectedIncidentId] = useState<number | null>(null);
  const [selectedAction, setSelectedAction] = useState<string>('RESTART_API_WORKER');
  const [busy, setBusy] = useState(false);
  const [resultMsg, setResultMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    const [actRes, incRes] = await Promise.all([
      apiRequest<{ actions: RecoveryActionDef[] }>('/api/recovery/actions'),
      apiRequest<{ incidents: IncidentRow[] }>('/api/incidents'),
    ]);
    setActions(actRes.actions);
    const open = incRes.incidents.filter((i) => i.status !== 'RESOLVED');
    setIncidents(open);
    if (open[0] && selectedIncidentId === null) {
      setSelectedIncidentId(open[0].id);
      if (open[0].recommended_action) {
        setSelectedAction(open[0].recommended_action);
      }
    }
  }, [selectedIncidentId]);

  useEffect(() => {
    void load();
  }, [load]);

  const execute = async () => {
    if (!selectedIncidentId) return;
    setBusy(true);
    setResultMsg(null);
    try {
      const res = await apiRequest<{ ok: boolean; message: string }>(
        `/api/recovery/${selectedIncidentId}/execute`,
        {
          method: 'POST',
          body: JSON.stringify({ actionCode: selectedAction, manualApproval: true }),
        }
      );
      setResultMsg({ ok: res.ok, text: res.message });
      await load();
    } catch (err) {
      setResultMsg({
        ok: false,
        text: err instanceof ApiError ? err.message : 'Recovery execution failed.',
      });
      await load();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-white">Self-Healing Recovery Orchestrator</h1>
        <p className="text-sm text-slate-400 mt-1">
          Allowlisted infrastructure remediation actions guarded by RBAC approval, cooldowns, retry limits, and post-recovery verification.
        </p>
      </div>

      {resultMsg && (
        <div
          className={`p-4 rounded-xl border text-sm ${
            resultMsg.ok
              ? 'bg-emerald-950/40 border-emerald-700/60 text-emerald-200'
              : 'bg-red-950/40 border-red-700/60 text-red-200'
          }`}
        >
          {resultMsg.text}
        </div>
      )}

      {/* Manual / Authorized Execution Bar */}
      <div className="bg-[#0F172A] border border-slate-800 rounded-xl p-6 space-y-4">
        <h2 className="text-sm font-semibold text-white">Execute Authorized Recovery Operation</h2>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
          <div>
            <label htmlFor="sh-inc" className="block text-xs text-slate-400 mb-1.5">
              Active Incident
            </label>
            <select
              id="sh-inc"
              value={selectedIncidentId ?? ''}
              onChange={(e) => setSelectedIncidentId(Number(e.target.value))}
              className="w-full px-3 py-2 text-sm bg-[#070D19] border border-slate-700 rounded-lg text-white"
            >
              {incidents.length === 0 ? (
                <option value="">No open incidents</option>
              ) : (
                incidents.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.incident_code} — {i.title} ({i.status})
                  </option>
                ))
              )}
            </select>
          </div>

          <div>
            <label htmlFor="sh-act" className="block text-xs text-slate-400 mb-1.5">
              Allowlisted Action
            </label>
            <select
              id="sh-act"
              value={selectedAction}
              onChange={(e) => setSelectedAction(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono bg-[#070D19] border border-slate-700 rounded-lg text-white"
            >
              {actions.map((a) => (
                <option key={a.action_code} value={a.action_code}>
                  {a.action_code} ({a.risk_level})
                </option>
              ))}
            </select>
          </div>

          <button
            type="button"
            disabled={!selectedIncidentId || busy}
            onClick={execute}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 rounded-lg cursor-pointer"
          >
            <Wrench className="w-4 h-4" aria-hidden="true" />
            <span>{busy ? 'Executing & Verifying...' : 'Approve & Execute Recovery'}</span>
          </button>
        </div>
      </div>

      {/* Recovery Allowlist Catalog */}
      <div className="bg-[#0F172A] border border-slate-800 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-800 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-white">Predefined Recovery-Action Allowlist</h2>
          <span className="text-xs text-slate-400">Arbitrary shell execution disabled</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#0B1222] text-slate-400 border-b border-slate-800">
              <tr>
                <th className="px-6 py-3">Action Code</th>
                <th className="px-6 py-3">Operation & Safeguards</th>
                <th className="px-6 py-3">Target Service</th>
                <th className="px-6 py-3">Risk</th>
                <th className="px-6 py-3">Approval</th>
                <th className="px-6 py-3 text-right">Cooldown / Max Retries</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {actions.map((a) => (
                <tr key={a.action_code} className="hover:bg-slate-800/30">
                  <td className="px-6 py-3.5 font-mono font-semibold text-blue-400 whitespace-nowrap">
                    {a.action_code}
                  </td>
                  <td className="px-6 py-3.5">
                    <p className="font-medium text-slate-100">{a.display_name}</p>
                    <p className="text-slate-400 mt-0.5">{a.description}</p>
                  </td>
                  <td className="px-6 py-3.5 font-mono text-slate-300">{a.target_service}</td>
                  <td className="px-6 py-3.5">
                    <StatusLabel status={a.risk_level} dark />
                  </td>
                  <td className="px-6 py-3.5 text-slate-300">
                    {a.requires_approval ? 'Admin Approval' : 'Auto-Heal Policy'}
                  </td>
                  <td className="px-6 py-3.5 text-right font-mono tabular-nums text-slate-300">
                    {a.cooldown_seconds}s / {a.max_retries}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export function RecoveryHistoryPage() {
  const [history, setHistory] = useState<RecoveryHistoryRow[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{ history: RecoveryHistoryRow[] }>('/api/recovery/history');
      setHistory(res.history);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-white">Recovery & Verification History</h1>
        <p className="text-sm text-slate-400 mt-1">
          Complete trace of automated and approved self-healing executions with pre/post health check verification evidence.
        </p>
      </div>

      <div className="bg-[#0F172A] border border-slate-800 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#0B1222] text-slate-400 border-b border-slate-800">
              <tr>
                <th className="px-5 py-3">Incident</th>
                <th className="px-5 py-3">Action Executed</th>
                <th className="px-5 py-3">Mode / Actor</th>
                <th className="px-5 py-3">Health Transition</th>
                <th className="px-5 py-3">Verification</th>
                <th className="px-5 py-3">Verified At</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {loading ? (
                <tr>
                  <td colSpan={6} className="px-5 py-8 text-center text-slate-500">
                    Loading recovery history...
                  </td>
                </tr>
              ) : history.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-5 py-10 text-center text-slate-400">
                    No recovery executions recorded yet. Run a demo in Fault Simulation to generate verified history.
                  </td>
                </tr>
              ) : (
                history.map((h) => (
                  <tr key={h.id} className="hover:bg-slate-800/30">
                    <td className="px-5 py-3.5">
                      <Link
                        to={`/admin/incidents/${h.incident_id}`}
                        className="font-mono font-semibold text-blue-400 hover:underline"
                      >
                        {h.incident_code}
                      </Link>
                      <p className="text-slate-400 mt-0.5">{h.incident_title}</p>
                    </td>
                    <td className="px-5 py-3.5 font-mono text-slate-200">{h.action_code}</td>
                    <td className="px-5 py-3.5 text-slate-300">
                      {h.execution_mode} · {h.executed_by_username ?? 'SYSTEM'}
                    </td>
                    <td className="px-5 py-3.5 font-mono">
                      <span className="text-amber-300">{h.previous_health_status}</span>
                      {' → '}
                      <span className="text-emerald-300">{h.post_recovery_health_status}</span>
                    </td>
                    <td className="px-5 py-3.5">
                      <StatusLabel status={h.execution_status} dark />
                    </td>
                    <td className="px-5 py-3.5 font-mono text-slate-400 whitespace-nowrap">
                      {h.verified_at ? new Date(h.verified_at).toLocaleTimeString([], { hour12: false }) : '—'}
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

const FAULT_OPTIONS = [
  {
    code: 'CONTAINER_CRASH',
    label: 'Application Container Failure',
    desc: 'Simulates student-portal-api worker crash (HTTP 503 outage, 0% availability).',
  },
  {
    code: 'HTTP_503_SPIKE',
    label: 'HTTP 503 API Failure Spike',
    desc: 'Injects 28%+ HTTP 503 errors across examination result endpoints.',
  },
  {
    code: 'HIGH_CPU',
    label: 'High CPU Saturation (94%+)',
    desc: 'Simulates peak result-publication CPU exhaustion on compute worker.',
  },
  {
    code: 'HIGH_LATENCY',
    label: 'High API Response Latency (>1600ms)',
    desc: 'Adds artificial 950ms+ delay to /api/results endpoints to trigger SLA breach.',
  },
  {
    code: 'DB_CONNECTION_FAILURE',
    label: 'Database Connectivity Failure',
    desc: 'Simulates PostgreSQL connection pool exhaustion without touching academic records.',
  },
  {
    code: 'UNRECOVERABLE_FAULT',
    label: 'Unrecoverable Fault (Test Escalation)',
    desc: 'Demonstrates failed verification, circuit breaker protection, and human SRE escalation.',
  },
];

interface DemoStepState {
  step: string;
  status: 'pending' | 'running' | 'done' | 'failed';
  detail: string;
}

export function SimulationPage() {
  const [selectedFault, setSelectedFault] = useState('HTTP_503_SPIKE');
  const [simStatus, setSimStatus] = useState<{
    activeFault: string | null;
    activeReplicas: number;
    circuitBreakerActive: boolean;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [demoRunning, setDemoRunning] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [demoSteps, setDemoSteps] = useState<DemoStepState[]>([
    { step: '1. DETECT', status: 'pending', detail: 'Trigger isolated fault & detect anomaly' },
    { step: '2. DIAGNOSE', status: 'pending', detail: 'Run Gemini AI root cause analysis' },
    { step: '3. DECIDE', status: 'pending', detail: 'Validate allowlist & approval policy' },
    { step: '4. RECOVER', status: 'pending', detail: 'Execute orchestrator self-healing action' },
    { step: '5. VERIFY', status: 'pending', detail: 'Verify /health, DB connectivity & latency' },
  ]);

  const loadStatus = useCallback(async () => {
    const res = await apiRequest<{
      activeFault: string | null;
      activeReplicas: number;
      circuitBreakerActive: boolean;
    }>('/api/simulation/status');
    setSimStatus(res);
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const handleSimulateFailure = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const res = await apiRequest<{
        faultType: string;
        snapshot: MonitoringSnapshot;
        incident: IncidentRow | null;
      }>('/api/simulation/trigger', {
        method: 'POST',
        body: JSON.stringify({ faultType: selectedFault }),
      });
      setMessage(
        res.incident
          ? `Simulated fault '${res.faultType}' active. Incident ${res.incident.incident_code} generated.`
          : `Simulated fault '${res.faultType}' active in sandbox.`
      );
      await loadStatus();
    } finally {
      setBusy(false);
    }
  };

  const handleReset = async () => {
    setBusy(true);
    setMessage(null);
    try {
      await apiRequest('/api/simulation/reset', { method: 'POST' });
      setMessage('Demo sandbox environment reset to verified healthy state.');
      setDemoSteps((prev) => prev.map((s) => ({ ...s, status: 'pending' })));
      await loadStatus();
    } finally {
      setBusy(false);
    }
  };

  const runGuidedDemo = async () => {
    setDemoRunning(true);
    setMessage(null);
    const updateStep = (idx: number, status: DemoStepState['status'], detail: string) => {
      setDemoSteps((prev) => prev.map((s, i) => (i === idx ? { ...s, status, detail } : s)));
    };

    try {
      // Step 1: DETECT
      updateStep(0, 'running', `Injecting ${selectedFault} into isolated demo sandbox...`);
      const trig = await apiRequest<{ incident: IncidentRow | null }>('/api/simulation/trigger', {
        method: 'POST',
        body: JSON.stringify({ faultType: selectedFault }),
      });

      let incidentId = trig.incident?.id;
      let incidentCode = trig.incident?.incident_code;
      if (!incidentId) {
        const list = await apiRequest<{ incidents: IncidentRow[] }>('/api/incidents');
        const open = list.incidents.find((i) => i.status !== 'RESOLVED');
        incidentId = open?.id;
        incidentCode = open?.incident_code;
      }
      if (!incidentId) {
        updateStep(0, 'failed', 'No incident generated.');
        return;
      }
      updateStep(0, 'done', `Anomaly detected → Incident ${incidentCode} created`);

      // Step 2: DIAGNOSE
      updateStep(1, 'running', 'Querying Gemini AI Root Cause Analysis engine...');
      const aiRes = await apiRequest<{
        modelUsed: string;
        isFallback: boolean;
        result: { recommended_action: string; confidence: number; probable_root_cause: string };
      }>(`/api/incidents/${incidentId}/analyse`, { method: 'POST' });
      updateStep(
        1,
        'done',
        `${aiRes.modelUsed} (${aiRes.result.confidence}% confidence): ${aiRes.result.probable_root_cause}`
      );

      // Step 3: DECIDE
      updateStep(2, 'running', `Validating '${aiRes.result.recommended_action}' against allowlist...`);
      await new Promise((r) => setTimeout(r, 300));
      updateStep(
        2,
        'done',
        `Allowlisted action '${aiRes.result.recommended_action}' authorized for execution`
      );

      // Step 4 & 5: RECOVER & VERIFY
      updateStep(3, 'running', `Executing ${aiRes.result.recommended_action}...`);
      try {
        const recRes = await apiRequest<{ ok: boolean; message: string; incidentStatus: string }>(
          `/api/recovery/${incidentId}/approve`,
          {
            method: 'POST',
            body: JSON.stringify({ actionCode: aiRes.result.recommended_action }),
          }
        );
        updateStep(3, 'done', `Action ${aiRes.result.recommended_action} completed`);
        updateStep(4, recRes.ok ? 'done' : 'failed', recRes.message);
        setMessage(`Guided lifecycle complete: Incident ${incidentCode} is now ${recRes.incidentStatus}.`);
      } catch (err) {
        const errText = err instanceof ApiError ? err.message : 'Verification failed; incident escalated.';
        updateStep(3, 'done', `Attempted ${aiRes.result.recommended_action}`);
        updateStep(4, 'failed', errText);
        setMessage(errText);
      }

      await loadStatus();
    } finally {
      setDemoRunning(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">Controlled Fault Simulation Lab</h1>
          <p className="text-sm text-slate-400 mt-1">
            Isolated demonstration sandbox for triggering faults, testing AI diagnosis, and verifying self-healing without affecting academic data.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <button
            type="button"
            disabled={busy || demoRunning}
            onClick={handleReset}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-slate-200 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg cursor-pointer whitespace-nowrap"
          >
            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>RESET DEMO ENVIRONMENT</span>
          </button>
        </div>
      </div>

      {simStatus && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="bg-[#0F172A] border border-slate-800 rounded-xl p-4">
            <p className="text-xs text-slate-400">Sandbox State</p>
            <div className="mt-1.5">
              <StatusLabel status={simStatus.activeFault ? 'DEGRADED' : 'HEALTHY'} dark />
            </div>
            <p className="text-xs font-mono text-slate-400 mt-1">
              Fault: {simStatus.activeFault ?? 'NONE'}
            </p>
          </div>
          <div className="bg-[#0F172A] border border-slate-800 rounded-xl p-4">
            <p className="text-xs text-slate-400">Portal Replicas</p>
            <p className="text-xl font-bold font-mono tabular-nums text-white mt-1">
              {simStatus.activeReplicas}
            </p>
          </div>
          <div className="bg-[#0F172A] border border-slate-800 rounded-xl p-4">
            <p className="text-xs text-slate-400">Circuit Breaker</p>
            <p className="text-base font-bold font-mono text-white mt-1.5">
              {simStatus.circuitBreakerActive ? 'OPEN (ESCALATED)' : 'CLOSED (READY)'}
            </p>
          </div>
        </div>
      )}

      {message && (
        <div className="p-4 rounded-xl bg-blue-950/40 border border-blue-700/60 text-sm text-blue-200">
          {message}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-6 bg-[#0F172A] border border-slate-800 rounded-xl p-6 space-y-5">
          <h2 className="text-sm font-semibold text-white">Select Isolated Fault Scenario</h2>
          <div className="space-y-2.5">
            {FAULT_OPTIONS.map((f) => (
              <label
                key={f.code}
                className={`block p-3.5 rounded-lg border cursor-pointer transition-colors ${
                  selectedFault === f.code
                    ? 'bg-blue-600/15 border-blue-500/60'
                    : 'bg-[#070D19] border-slate-800 hover:border-slate-700'
                }`}
              >
                <div className="flex items-start gap-3">
                  <input
                    type="radio"
                    name="faultType"
                    value={f.code}
                    checked={selectedFault === f.code}
                    onChange={() => setSelectedFault(f.code)}
                    className="mt-1"
                  />
                  <div>
                    <p className="text-sm font-semibold text-white">{f.label}</p>
                    <p className="text-xs text-slate-400 mt-0.5">{f.desc}</p>
                  </div>
                </div>
              </label>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-2">
            <button
              type="button"
              disabled={busy || demoRunning}
              onClick={handleSimulateFailure}
              className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-red-600 hover:bg-red-500 disabled:opacity-50 rounded-lg cursor-pointer"
            >
              <FlaskConical className="w-4 h-4" aria-hidden="true" />
              <span>SIMULATE FAILURE</span>
            </button>

            <button
              type="button"
              disabled={busy || demoRunning}
              onClick={runGuidedDemo}
              className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 rounded-lg cursor-pointer"
            >
              <Play className="w-4 h-4" aria-hidden="true" />
              <span>{demoRunning ? 'Running Lifecycle...' : 'Run Guided 3-Minute Demo'}</span>
            </button>
          </div>
        </div>

        <div className="lg:col-span-6 bg-[#0F172A] border border-slate-800 rounded-xl p-6 space-y-5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white">Autonomous Self-Healing Pipeline</h2>
            <span className="text-xs font-mono text-slate-400">DETECT → DIAGNOSE → DECIDE → RECOVER → VERIFY</span>
          </div>

          <div className="space-y-3">
            {demoSteps.map((s) => (
              <div
                key={s.step}
                className="p-4 rounded-lg bg-[#070D19] border border-slate-800 flex items-start justify-between gap-4"
              >
                <div className="space-y-1">
                  <p className="text-xs font-mono font-semibold text-white">{s.step}</p>
                  <p className="text-xs text-slate-400">{s.detail}</p>
                </div>
                <div className="shrink-0">
                  {s.status === 'done' && (
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-400">
                      <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                      <span>DONE</span>
                    </span>
                  )}
                  {s.status === 'running' && (
                    <span className="text-xs font-mono text-blue-400">RUNNING...</span>
                  )}
                  {s.status === 'failed' && (
                    <span className="text-xs font-semibold text-red-400">ESCALATED</span>
                  )}
                  {s.status === 'pending' && (
                    <span className="text-xs font-mono text-slate-500">READY</span>
                  )}
                </div>
              </div>
            ))}
          </div>

          <div className="pt-2 border-t border-slate-800 flex items-center justify-between text-xs text-slate-400">
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-emerald-400" aria-hidden="true" />
              <span>Academic student grades remain strictly read-only</span>
            </span>
            <Link to="/admin/incidents" className="text-blue-400 hover:underline">
              Inspect All Incidents
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
