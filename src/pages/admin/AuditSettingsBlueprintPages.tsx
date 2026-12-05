import React, { useCallback, useEffect, useState } from 'react';
import { Save, UserPlus } from 'lucide-react';
import { ApiError, apiRequest } from '../../services/api';
import type { AuditLogRow, SystemSettingRow } from '../../types';

export function AuditLogsPage() {
  const [logs, setLogs] = useState<AuditLogRow[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    apiRequest<{ logs: AuditLogRow[] }>('/api/audit-logs')
      .then((res) => setLogs(res.logs))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-white">Immutable Audit Logs</h1>
        <p className="text-sm text-slate-400 mt-1">
          Security and operational audit trail covering authentication, AI diagnoses, recovery approvals, and simulation actions.
        </p>
      </div>

      <div className="bg-[#0F172A] border border-slate-800 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#0B1222] text-slate-400 border-b border-slate-800">
              <tr>
                <th className="px-5 py-3">Timestamp</th>
                <th className="px-5 py-3">Actor</th>
                <th className="px-5 py-3">Action</th>
                <th className="px-5 py-3">Target Resource</th>
                <th className="px-5 py-3">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {loading ? (
                <tr>
                  <td colSpan={5} className="px-5 py-8 text-center text-slate-500">
                    Loading audit trail...
                  </td>
                </tr>
              ) : logs.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-5 py-8 text-center text-slate-500">
                    No audit entries recorded yet.
                  </td>
                </tr>
              ) : (
                logs.map((l) => (
                  <tr key={l.id} className="hover:bg-slate-800/30">
                    <td className="px-5 py-3 font-mono text-slate-400 whitespace-nowrap">
                      {new Date(l.timestamp).toLocaleString([], { hour12: false })}
                    </td>
                    <td className="px-5 py-3 font-mono text-slate-200">
                      {l.actor_username ?? 'SYSTEM'} ({l.actor_role})
                    </td>
                    <td className="px-5 py-3 font-mono font-semibold text-blue-400">{l.action}</td>
                    <td className="px-5 py-3 font-mono text-slate-300">{l.target_resource}</td>
                    <td className="px-5 py-3 font-mono text-slate-400 max-w-md truncate">
                      {l.details_json}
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

export function SettingsPage() {
  const [settings, setSettings] = useState<SystemSettingRow[]>([]);
  const [operators, setOperators] = useState<
    Array<{ id: number; username: string; email: string; role: string; full_name: string }>
  >([]);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [banner, setBanner] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [newOp, setNewOp] = useState({
    username: '',
    email: '',
    fullName: '',
    password: '',
    role: 'SYSTEM_OPERATOR' as 'ADMIN' | 'SYSTEM_OPERATOR',
  });

  const load = useCallback(async () => {
    const res = await apiRequest<{
      settings: SystemSettingRow[];
      operators: Array<{ id: number; username: string; email: string; role: string; full_name: string }>;
    }>('/api/settings');
    setSettings(res.settings);
    setOperators(res.operators);
    const map: Record<string, string> = {};
    for (const s of res.settings) map[s.key] = s.value;
    setEdits(map);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const saveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setBanner(null);
    setError(null);
    try {
      await apiRequest('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          updates: Object.entries(edits).map(([key, value]) => ({ key, value })),
        }),
      });
      setBanner('Monitoring thresholds & self-healing policies saved.');
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to update settings.');
    }
  };

  const createOperator = async (e: React.FormEvent) => {
    e.preventDefault();
    setBanner(null);
    setError(null);
    try {
      await apiRequest('/api/users/operators', {
        method: 'POST',
        body: JSON.stringify(newOp),
      });
      setNewOp({ username: '', email: '', fullName: '', password: '', role: 'SYSTEM_OPERATOR' });
      setBanner('Operator account created successfully.');
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to create operator.');
    }
  };

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-bold text-white">System Policy & Threshold Settings</h1>
        <p className="text-sm text-slate-400 mt-1">
          Configure anomaly detection thresholds, self-healing circuit breakers, and authorized operators.
        </p>
      </div>

      {banner && (
        <div className="p-4 rounded-xl bg-emerald-950/40 border border-emerald-700/60 text-sm text-emerald-200">
          {banner}
        </div>
      )}
      {error && (
        <div className="p-4 rounded-xl bg-red-950/40 border border-red-700/60 text-sm text-red-200">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <form
          onSubmit={saveSettings}
          className="lg:col-span-7 bg-[#0F172A] border border-slate-800 rounded-xl p-6 space-y-4"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white">Anomaly & Recovery Policy Parameters</h2>
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 rounded-lg cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Save Policies</span>
            </button>
          </div>
          <div className="divide-y divide-slate-800">
            {settings.map((s) => (
              <div key={s.key} className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-mono font-semibold text-slate-200">{s.key}</p>
                  <p className="text-xs text-slate-400 mt-0.5">{s.description}</p>
                </div>
                <input
                  type="text"
                  value={edits[s.key] ?? s.value}
                  onChange={(e) => setEdits((prev) => ({ ...prev, [s.key]: e.target.value }))}
                  className="w-28 px-3 py-1.5 text-xs font-mono bg-[#070D19] border border-slate-700 rounded-lg text-white text-right shrink-0"
                />
              </div>
            ))}
          </div>
        </form>

        <div className="lg:col-span-5 space-y-6">
          <form
            onSubmit={createOperator}
            className="bg-[#0F172A] border border-slate-800 rounded-xl p-6 space-y-4"
          >
            <h2 className="text-sm font-semibold text-white">Add Authorized Operator</h2>
            <input
              type="text"
              required
              placeholder="Full Name"
              value={newOp.fullName}
              onChange={(e) => setNewOp({ ...newOp, fullName: e.target.value })}
              className="w-full px-3 py-2 text-xs bg-[#070D19] border border-slate-700 rounded-lg text-white"
            />
            <input
              type="text"
              required
              minLength={3}
              placeholder="Username (e.g. sre_ops)"
              value={newOp.username}
              onChange={(e) => setNewOp({ ...newOp, username: e.target.value })}
              className="w-full px-3 py-2 text-xs font-mono bg-[#070D19] border border-slate-700 rounded-lg text-white"
            />
            <input
              type="email"
              required
              placeholder="Email"
              value={newOp.email}
              onChange={(e) => setNewOp({ ...newOp, email: e.target.value })}
              className="w-full px-3 py-2 text-xs bg-[#070D19] border border-slate-700 rounded-lg text-white"
            />
            <input
              type="password"
              required
              minLength={8}
              placeholder="Password (min 8 chars)"
              value={newOp.password}
              onChange={(e) => setNewOp({ ...newOp, password: e.target.value })}
              className="w-full px-3 py-2 text-xs bg-[#070D19] border border-slate-700 rounded-lg text-white"
            />
            <select
              value={newOp.role}
              onChange={(e) => setNewOp({ ...newOp, role: e.target.value as 'ADMIN' | 'SYSTEM_OPERATOR' })}
              className="w-full px-3 py-2 text-xs bg-[#070D19] border border-slate-700 rounded-lg text-white"
            >
              <option value="SYSTEM_OPERATOR">SYSTEM_OPERATOR</option>
              <option value="ADMIN">ADMIN</option>
            </select>
            <button
              type="submit"
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 rounded-lg cursor-pointer"
            >
              <UserPlus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Create Operator Account</span>
            </button>
          </form>

          <div className="bg-[#0F172A] border border-slate-800 rounded-xl p-6 space-y-3">
            <h2 className="text-sm font-semibold text-white">Authorized Platform Operators</h2>
            <div className="divide-y divide-slate-800 text-xs">
              {operators.map((op) => (
                <div key={op.id} className="py-2.5 flex items-center justify-between">
                  <div>
                    <p className="font-medium text-white">{op.full_name}</p>
                    <p className="font-mono text-slate-400">
                      {op.username} · {op.email}
                    </p>
                  </div>
                  <span className="font-mono text-blue-400">{op.role}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function SystemBlueprintPage() {
  return (
    <div className="space-y-6 max-w-5xl">
      <div>
        <h1 className="text-2xl font-bold text-white">EXAMGUARD AI Architecture & Hackathon Blueprint</h1>
        <p className="text-sm text-slate-400 mt-1">
          Complete technical architecture, 12-table relational schema, API contracts, Windows setup, and 3-member team division.
        </p>
      </div>

      <div className="bg-[#0F172A] border border-slate-800 rounded-xl p-6 space-y-3">
        <h2 className="text-sm font-semibold text-white">1. End-to-End Self-Healing Lifecycle</h2>
        <pre className="text-xs font-mono text-slate-300 bg-[#070D19] p-4 rounded-lg border border-slate-800 overflow-x-auto">
{`Student Browser (React + Vite) ──▶ Nginx Reverse Proxy ──▶ Application & Telemetry Server
                                                                 │
    ┌────────────────────────────────────────────────────────────┤
    ▼                                                            ▼
Academic Store (students, subjects, results)      Operational Store (metrics, incidents, audit_logs)
    ▲                                                            │
    │ (STRICTLY READ-ONLY FOR RECOVERY)                          ▼
    │                                             Anomaly Engine (Moving Avg + Thresholds + Dedup)
    │                                                            │
    │                                                            ▼
    │                                             Gemini AI Root Cause Engine (Structured JSON + Fallback)
    │                                                            │
    └──── Verify /health & /health/ready ◀──── Self-Healing Orchestrator (Allowlist + Cooldown + Circuit Breaker)`}
        </pre>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="bg-[#0F172A] border border-slate-800 rounded-xl p-5 space-y-2">
          <h3 className="text-sm font-semibold text-blue-400">Member 1 · Frontend Engineer</h3>
          <p className="text-xs text-slate-300 leading-relaxed">
            Student Examination Result Portal, EXAMGUARD Admin Dashboard, Recharts telemetry visualizations, Incident detail timeline, and guided Fault Simulation UI.
          </p>
        </div>
        <div className="bg-[#0F172A] border border-slate-800 rounded-xl p-5 space-y-2">
          <h3 className="text-sm font-semibold text-indigo-400">Member 2 · Backend & DB Engineer</h3>
          <p className="text-xs text-slate-300 leading-relaxed">
            12-table relational schema, scrypt password hashing, RBAC Bearer sessions, Student Result APIs, Incident lifecycle APIs, and immutable audit logging.
          </p>
        </div>
        <div className="bg-[#0F172A] border border-slate-800 rounded-xl p-5 space-y-2">
          <h3 className="text-sm font-semibold text-emerald-400">Member 3 · AI & Cloud Engineer</h3>
          <p className="text-xs text-slate-300 leading-relaxed">
            Prometheus `/metrics` telemetry, anomaly detection engine, Gemini AI structured JSON diagnosis + fallback, recovery orchestrator, Docker Compose, and AWS EC2 deployment.
          </p>
        </div>
      </div>

      <div className="bg-[#0F172A] border border-slate-800 rounded-xl p-6 space-y-3">
        <h2 className="text-sm font-semibold text-white">2. Windows Local Setup & Deployment Reference</h2>
        <pre className="text-xs font-mono text-slate-300 bg-[#070D19] p-4 rounded-lg border border-slate-800 overflow-x-auto">
{`# 1. Install dependencies
npm install

# 2. Configure environment variables (.env)
copy .env.example .env

# 3. Start full-stack server (port 3000)
npm run dev

# 4. Run automated backend test suite
npm test

# 5. Production Docker stack (see infrastructure/docker/docker-compose.yml)
docker compose -f infrastructure/docker/docker-compose.yml up -d --build`}
        </pre>
      </div>
    </div>
  );
}
