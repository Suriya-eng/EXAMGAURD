import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { RefreshCw } from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { apiRequest, resolveApiUrl } from '../../services/api';
import { useTelemetryStream } from '../../hooks/useTelemetryStream';
import { StatusLabel } from '../../components/StatusBadge';
import type {
  ApplicationLogRow,
  MonitoringHistoryPoint,
  MonitoringSnapshot,
} from '../../types';

interface OverviewResponse {
  overallStatus: 'HEALTHY' | 'DEGRADED' | 'CRITICAL';
  snapshot: MonitoringSnapshot;
  counts: {
    activeIncidents: number;
    resolvedIncidents: number;
    totalRecoveries: number;
    recoverySuccessRate: number;
  };
  recentLogs: ApplicationLogRow[];
  circuitBreakerActive: boolean;
}

export function AdminOverviewPage() {
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [history, setHistory] = useState<MonitoringHistoryPoint[]>([]);
  const [loading, setLoading] = useState(true);
  const { liveSnapshot, streamConnected, lastIncidentEvent } = useTelemetryStream(true);

  const loadOverview = useCallback(async () => {
    try {
      const [ov, hist] = await Promise.all([
        apiRequest<OverviewResponse>('/api/monitoring/overview'),
        apiRequest<{ history: MonitoringHistoryPoint[] }>('/api/monitoring/history?limit=35'),
      ]);
      setOverview(ov);
      setHistory(hist.history);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview, lastIncidentEvent]);

  useEffect(() => {
    if (streamConnected) return;
    const timer = setInterval(() => {
      void loadOverview();
    }, 5000);
    return () => clearInterval(timer);
  }, [streamConnected, loadOverview]);

  useEffect(() => {
    if (!liveSnapshot) return;
    setHistory((prev) => {
      const nextPoint: MonitoringHistoryPoint = {
        id: Date.now(),
        timestamp: liveSnapshot.timestamp,
        cpu_percent: liveSnapshot.cpuPercent,
        memory_percent: liveSnapshot.memoryPercent,
        disk_percent: liveSnapshot.diskPercent,
        api_response_ms: liveSnapshot.apiResponseMs,
        request_rate_rpm: liveSnapshot.requestRateRpm,
        error_rate_percent: liveSnapshot.errorRatePercent,
        db_connected: liveSnapshot.dbConnected ? 1 : 0,
        db_latency_ms: liveSnapshot.dbLatencyMs,
        availability_percent: liveSnapshot.availabilityPercent,
        is_simulated: liveSnapshot.isSimulated ? 1 : 0,
      };
      return [...prev.slice(-34), nextPoint];
    });
  }, [liveSnapshot]);

  const snap = liveSnapshot ?? overview?.snapshot;
  const computedStatus =
    !snap
      ? 'HEALTHY'
      : !snap.dbConnected || snap.availabilityPercent < 50
      ? 'CRITICAL'
      : snap.cpuPercent >= 80 || snap.apiResponseMs >= 450 || (overview?.counts.activeIncidents ?? 0) > 0
      ? 'DEGRADED'
      : 'HEALTHY';

  if (loading && !overview) {
    return <div className="h-96 bg-[#0F172A] border border-slate-800 rounded-xl animate-pulse" />;
  }

  const chartData = history.map((pt) => ({
    time: new Date(pt.timestamp).toLocaleTimeString([], { hour12: false, minute: '2-digit', second: '2-digit' }),
    cpu: pt.cpu_percent,
    memory: pt.memory_percent,
    latency: pt.api_response_ms,
    errors: pt.error_rate_percent,
  }));

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">Infrastructure & Self-Healing Overview</h1>
          <p className="text-sm text-slate-400 mt-1">
            Real-time host telemetry, portal availability, and autonomous incident resolution status.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <span className="text-xs font-mono text-slate-400">
            Stream: {streamConnected ? 'Connected (SSE)' : 'Polling'}
          </span>
          <button
            type="button"
            onClick={() => void loadOverview()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {snap?.isSimulated && (
        <div className="bg-amber-950/40 border border-amber-700/60 rounded-xl px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="text-sm text-amber-200">
            <span className="font-semibold">SIMULATION OVERLAY ACTIVE:</span> Fault{' '}
            <span className="font-mono text-amber-300">{snap.activeFault}</span> is running inside the
            isolated demonstration sandbox.
          </div>
          <Link
            to="/admin/simulation"
            className="text-xs font-semibold text-amber-300 hover:text-amber-200 underline whitespace-nowrap shrink-0"
          >
            Manage Simulation
          </Link>
        </div>
      )}

      {/* Primary KPI Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-[#0F172A] border border-slate-800 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-400">Overall System Health</p>
          <div className="mt-2.5">
            <StatusLabel status={computedStatus} dark />
          </div>
          <p className="text-xs text-slate-500 mt-2 font-mono tabular-nums">
            DB: {snap?.dbConnected ? `CONNECTED (${snap.dbLatencyMs}ms)` : 'DISCONNECTED'}
          </p>
        </div>

        <div className="bg-[#0F172A] border border-slate-800 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-400">Portal Availability</p>
          <p className="text-2xl font-bold font-mono tabular-nums text-white mt-2">
            {snap?.availabilityPercent.toFixed(1) ?? '100.0'}%
          </p>
          <p className="text-xs text-slate-500 mt-1 font-mono tabular-nums">
            Active Replicas: {snap?.activeReplicas ?? 2} · Error Rate: {snap?.errorRatePercent ?? 0}%
          </p>
        </div>

        <div className="bg-[#0F172A] border border-slate-800 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-400">CPU & Memory Utilization</p>
          <p className="text-2xl font-bold font-mono tabular-nums text-white mt-2">
            {snap?.cpuPercent.toFixed(1) ?? '0.0'}%{' '}
            <span className="text-sm font-normal text-slate-400">
              / {snap?.memoryPercent.toFixed(1) ?? '0.0'}% MEM
            </span>
          </p>
          <p className="text-xs text-slate-500 mt-1 font-mono tabular-nums">
            API Latency: {snap?.apiResponseMs.toFixed(1) ?? '0.0'} ms · {snap?.requestRateRpm ?? 0} RPM
          </p>
        </div>

        <div className="bg-[#0F172A] border border-slate-800 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-400">Incidents & Recovery Success</p>
          <p className="text-2xl font-bold font-mono tabular-nums text-white mt-2">
            {overview?.counts.activeIncidents ?? 0}{' '}
            <span className="text-sm font-normal text-slate-400">
              active · {overview?.counts.resolvedIncidents ?? 0} resolved
            </span>
          </p>
          <p className="text-xs text-slate-500 mt-1 font-mono tabular-nums">
            Success Rate: {overview?.counts.recoverySuccessRate ?? 100}% ({overview?.counts.totalRecoveries ?? 0} runs)
          </p>
        </div>
      </div>

      {/* Real-Time Recharts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-[#0F172A] border border-slate-800 rounded-xl p-6">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-sm font-semibold text-white">CPU & Memory Utilization (%)</h2>
            <span className="text-xs text-slate-500 font-mono">
              {snap?.isSimulated ? 'Simulated Fault Overlay' : 'Live Host Telemetry'}
            </span>
          </div>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chartData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" />
                <XAxis dataKey="time" tick={{ fontSize: 11, fill: '#94A3B8' }} />
                <YAxis domain={[0, 100]} tick={{ fontSize: 11, fill: '#94A3B8' }} />
                <Tooltip
                  contentStyle={{ backgroundColor: '#0F172A', borderColor: '#334155', color: '#F8FAFC' }}
                />
                <Area type="monotone" dataKey="cpu" name="CPU %" stroke="#3B82F6" fill="#3B82F6" fillOpacity={0.18} />
                <Area type="monotone" dataKey="memory" name="Memory %" stroke="#8B5CF6" fill="#8B5CF6" fillOpacity={0.14} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="bg-[#0F172A] border border-slate-800 rounded-xl p-6">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-sm font-semibold text-white">API Response Latency (ms) & Error Rate (%)</h2>
            <span className="text-xs text-slate-500 font-mono">Rolling Window</span>
          </div>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={chartData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" />
                <XAxis dataKey="time" tick={{ fontSize: 11, fill: '#94A3B8' }} />
                <YAxis tick={{ fontSize: 11, fill: '#94A3B8' }} />
                <Tooltip
                  contentStyle={{ backgroundColor: '#0F172A', borderColor: '#334155', color: '#F8FAFC' }}
                />
                <Line type="monotone" dataKey="latency" name="API Latency (ms)" stroke="#38BDF8" strokeWidth={2} dot={false} />
                <Line type="monotone" dataKey="errors" name="5xx Error Rate %" stroke="#EF4444" strokeWidth={2} dot={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Recent System Events */}
      <div className="bg-[#0F172A] border border-slate-800 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-800 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-white">Recent System Events & Logs</h2>
          <Link to="/admin/monitoring" className="text-xs font-medium text-blue-400 hover:underline">
            View Full Telemetry
          </Link>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#0B1222] text-slate-400 border-b border-slate-800">
              <tr>
                <th className="px-6 py-3">Timestamp</th>
                <th className="px-6 py-3">Service</th>
                <th className="px-6 py-3">Level</th>
                <th className="px-6 py-3">Event Message</th>
                <th className="px-6 py-3 text-right">Origin</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {(overview?.recentLogs ?? []).length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-6 py-8 text-center text-slate-500">
                    No anomalous events logged yet. Trigger a fault simulation or monitor live traffic.
                  </td>
                </tr>
              ) : (
                overview!.recentLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-800/30">
                    <td className="px-6 py-3 font-mono text-slate-400 whitespace-nowrap">
                      {new Date(log.timestamp).toLocaleTimeString([], { hour12: false })}
                    </td>
                    <td className="px-6 py-3 font-mono text-slate-200">{log.service}</td>
                    <td className="px-6 py-3">
                      <StatusLabel status={log.level} dark />
                    </td>
                    <td className="px-6 py-3 text-slate-300">{log.message}</td>
                    <td className="px-6 py-3 text-right font-mono text-slate-400">
                      {log.is_simulated ? 'SIMULATION' : 'HOST'}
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

export function LiveMonitoringPage() {
  const [snapshot, setSnapshot] = useState<MonitoringSnapshot | null>(null);
  const [logs, setLogs] = useState<ApplicationLogRow[]>([]);
  const [levelFilter, setLevelFilter] = useState('ALL');
  const [prometheusText, setPrometheusText] = useState('');
  const { liveSnapshot } = useTelemetryStream(true);

  const loadData = useCallback(async () => {
    const [mRes, lRes, pRes] = await Promise.all([
      apiRequest<{ snapshot: MonitoringSnapshot }>('/api/monitoring/metrics'),
      apiRequest<{ logs: ApplicationLogRow[] }>(
        levelFilter === 'ALL' ? '/api/monitoring/logs' : `/api/monitoring/logs?level=${levelFilter}`
      ),
      fetch(resolveApiUrl('/metrics')).then((r) => r.text()),
    ]);
    setSnapshot(mRes.snapshot);
    setLogs(lRes.logs);
    setPrometheusText(pRes);
  }, [levelFilter]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const active = liveSnapshot ?? snapshot;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">Live Infrastructure Monitoring</h1>
          <p className="text-sm text-slate-400 mt-1">
            System metrics, HTTP counters, database probes, and Prometheus `/metrics` exposition.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadData()}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
        >
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Scrape Now</span>
        </button>
      </div>

      {active && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4">
          {[
            ['CPU Usage', `${active.cpuPercent}%`],
            ['Memory Usage', `${active.memoryPercent}%`],
            ['Disk Usage', `${active.diskPercent}%`],
            ['Network RX / TX', `${active.networkRxKbps} / ${active.networkTxKbps} KB/s`],
            ['HTTP 4xx / 5xx', `${active.http4xx} / ${active.http5xx}`],
            ['DB Latency', active.dbConnected ? `${active.dbLatencyMs} ms` : 'DOWN'],
          ].map(([label, val]) => (
            <div key={label} className="bg-[#0F172A] border border-slate-800 rounded-xl p-4">
              <p className="text-xs text-slate-400">{label}</p>
              <p className="text-base font-bold font-mono tabular-nums text-white mt-1.5">{val}</p>
            </div>
          ))}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 bg-[#0F172A] border border-slate-800 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between gap-4">
            <h2 className="text-sm font-semibold text-white">Application & Incident Logs</h2>
            <div className="flex items-center gap-1 bg-[#070D19] p-1 rounded-lg border border-slate-800">
              {['ALL', 'INFO', 'WARN', 'ERROR', 'CRITICAL'].map((lvl) => (
                <button
                  key={lvl}
                  type="button"
                  onClick={() => setLevelFilter(lvl)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md cursor-pointer ${
                    levelFilter === lvl ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {lvl}
                </button>
              ))}
            </div>
          </div>
          <div className="max-h-96 overflow-y-auto divide-y divide-slate-800/70">
            {logs.length === 0 ? (
              <p className="p-6 text-xs text-slate-500">No logs recorded for this filter.</p>
            ) : (
              logs.map((l) => (
                <div key={l.id} className="px-5 py-3 text-xs space-y-1">
                  <div className="flex items-center justify-between gap-4">
                    <div className="flex items-center gap-3">
                      <StatusLabel status={l.level} dark />
                      <span className="font-mono text-slate-400">{l.service}</span>
                    </div>
                    <span className="font-mono text-slate-500">
                      {new Date(l.timestamp).toLocaleTimeString([], { hour12: false })}
                    </span>
                  </div>
                  <p className="text-slate-300">{l.message}</p>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="lg:col-span-5 bg-[#0F172A] border border-slate-800 rounded-xl overflow-hidden flex flex-col">
          <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white">Prometheus Exposition (`/metrics`)</h2>
            <a
              href="/metrics"
              target="_blank"
              rel="noreferrer"
              className="text-xs text-blue-400 hover:underline"
            >
              Raw Endpoint
            </a>
          </div>
          <pre className="p-5 text-xs font-mono text-slate-300 overflow-auto max-h-96 leading-relaxed">
            {prometheusText || 'Loading Prometheus metrics...'}
          </pre>
        </div>
      </div>
    </div>
  );
}
