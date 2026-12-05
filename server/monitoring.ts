import os from 'node:os';
import fs from 'node:fs';
import { db } from './db.ts';
import { sandboxState } from './simulationState.ts';
import type { MonitoringSnapshot } from './types.ts';

let previousCpuTimes = os.cpus().map((c) => ({ ...c.times }));

function sampleRealCpuPercent(): number {
  const current = os.cpus();
  let idleDelta = 0;
  let totalDelta = 0;

  for (let i = 0; i < current.length; i += 1) {
    const prev = previousCpuTimes[i];
    const curr = current[i]?.times;
    if (!prev || !curr) continue;
    const prevTotal = prev.user + prev.nice + prev.sys + prev.idle + prev.irq;
    const currTotal = curr.user + curr.nice + curr.sys + curr.idle + curr.irq;
    idleDelta += curr.idle - prev.idle;
    totalDelta += currTotal - prevTotal;
  }
  previousCpuTimes = current.map((c) => ({ ...c.times }));

  if (totalDelta <= 0) {
    const load1m = os.loadavg()[0] ?? 0.2;
    const cores = Math.max(1, current.length);
    return Math.min(100, Math.max(1, Number(((load1m / cores) * 100).toFixed(1))));
  }
  const usage = ((totalDelta - idleDelta) / totalDelta) * 100;
  return Math.min(100, Math.max(1, Number(usage.toFixed(1))));
}

function sampleDiskPercent(): number {
  try {
    const stats = fs.statfsSync(process.cwd());
    const total = stats.blocks * stats.bsize;
    const free = stats.bfree * stats.bsize;
    if (total <= 0) return 42.0;
    return Number((((total - free) / total) * 100).toFixed(1));
  } catch {
    return 42.0;
  }
}

export function measureDbQueryLatency(): { connected: boolean; latencyMs: number } {
  const start = performance.now();
  try {
    db.prepare('SELECT 1 as ok').get();
    const elapsed = Number((performance.now() - start).toFixed(2));
    return { connected: true, latencyMs: elapsed };
  } catch {
    return { connected: false, latencyMs: 0 };
  }
}

export function collectMonitoringSnapshot(): MonitoringSnapshot {
  const nowIso = new Date().toISOString();
  const realCpu = sampleRealCpuPercent();
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const realMemPercent = totalMem > 0 ? Number((((totalMem - freeMem) / totalMem) * 100).toFixed(1)) : 45;
  const realDisk = sampleDiskPercent();
  const dbProbe = measureDbQueryLatency();

  const avgRecentLatency =
    sandboxState.recentLatenciesMs.length > 0
      ? sandboxState.recentLatenciesMs.reduce((a, b) => a + b, 0) / sandboxState.recentLatenciesMs.length
      : 18;

  const rpm = Math.max(sandboxState.recentRequestsTimestamps.length, 12);
  const procMem = process.memoryUsage();
  const rxKbps = Number(((procMem.rss / 1024 / 1024) * 1.4 + rpm * 0.8).toFixed(1));
  const txKbps = Number(((procMem.heapUsed / 1024 / 1024) * 1.9 + rpm * 1.2).toFixed(1));

  let cpuPercent = realCpu;
  let memoryPercent = realMemPercent;
  let apiResponseMs = Number(avgRecentLatency.toFixed(1));
  let http5xx = sandboxState.http5xx;
  let errorRatePercent =
    sandboxState.totalRequests > 0
      ? Number(((sandboxState.http5xx / sandboxState.totalRequests) * 100).toFixed(2))
      : 0;
  let dbConnected = dbProbe.connected;
  let dbLatencyMs = dbProbe.latencyMs;
  let availabilityPercent = dbProbe.connected ? 100.0 : 0.0;
  const fault = sandboxState.activeFault;
  const isSimulated = fault !== null;

  if (fault === 'HIGH_CPU') {
    cpuPercent = Number((94.2 + (Math.sin(Date.now() / 1000) * 2.1)).toFixed(1));
    memoryPercent = Math.min(96, Math.max(memoryPercent, 79.4));
    apiResponseMs = Math.max(apiResponseMs, 640);
  } else if (fault === 'HIGH_LATENCY') {
    apiResponseMs = Number((1680 + Math.abs(Math.sin(Date.now() / 800)) * 420).toFixed(1));
    dbLatencyMs = Math.max(dbLatencyMs, 210);
  } else if (fault === 'HTTP_503_SPIKE') {
    http5xx += 18;
    errorRatePercent = 28.4;
    apiResponseMs = Math.max(apiResponseMs, 520);
    availabilityPercent = 71.6;
  } else if (fault === 'CONTAINER_CRASH') {
    availabilityPercent = 0.0;
    errorRatePercent = 100.0;
    http5xx += 32;
    apiResponseMs = 0;
  } else if (fault === 'DB_CONNECTION_FAILURE') {
    dbConnected = false;
    dbLatencyMs = 0;
    errorRatePercent = 86.5;
    http5xx += 24;
    availabilityPercent = 13.5;
  } else if (fault === 'UNRECOVERABLE_FAULT') {
    availabilityPercent = 0.0;
    errorRatePercent = 100.0;
    cpuPercent = 97.8;
    memoryPercent = 94.5;
    dbConnected = false;
  }

  return {
    timestamp: nowIso,
    cpuPercent,
    memoryPercent,
    diskPercent: realDisk,
    networkRxKbps: rxKbps,
    networkTxKbps: txKbps,
    apiResponseMs,
    requestRateRpm: rpm,
    totalRequests: sandboxState.totalRequests,
    http4xx: sandboxState.http4xx,
    http5xx,
    errorRatePercent,
    dbConnected,
    dbLatencyMs,
    availabilityPercent,
    activeReplicas: sandboxState.activeReplicas,
    isSimulated,
    activeFault: fault,
  };
}

export function persistMonitoringSnapshot(s: MonitoringSnapshot): void {
  db.prepare(`
    INSERT INTO monitoring_metrics (
      timestamp, cpu_percent, memory_percent, disk_percent,
      network_rx_kbps, network_tx_kbps, api_response_ms, request_rate_rpm,
      total_requests, http_4xx, http_5xx, error_rate_percent,
      db_connected, db_latency_ms, availability_percent, is_simulated
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    s.timestamp,
    s.cpuPercent,
    s.memoryPercent,
    s.diskPercent,
    s.networkRxKbps,
    s.networkTxKbps,
    s.apiResponseMs,
    s.requestRateRpm,
    s.totalRequests,
    s.http4xx,
    s.http5xx,
    s.errorRatePercent,
    s.dbConnected ? 1 : 0,
    s.dbLatencyMs,
    s.availabilityPercent,
    s.isSimulated ? 1 : 0
  );

  // Retain latest 300 metric samples to keep DB compact
  db.prepare(`
    DELETE FROM monitoring_metrics
    WHERE id NOT IN (SELECT id FROM monitoring_metrics ORDER BY id DESC LIMIT 300)
  `).run();
}

export function buildPrometheusMetrics(s: MonitoringSnapshot): string {
  const lines = [
    '# HELP examguard_cpu_utilization_percent Host/container CPU utilization percentage',
    '# TYPE examguard_cpu_utilization_percent gauge',
    `examguard_cpu_utilization_percent{simulated="${s.isSimulated}"} ${s.cpuPercent}`,
    '# HELP examguard_memory_utilization_percent Memory utilization percentage',
    '# TYPE examguard_memory_utilization_percent gauge',
    `examguard_memory_utilization_percent{simulated="${s.isSimulated}"} ${s.memoryPercent}`,
    '# HELP examguard_api_response_time_ms Average API response latency in milliseconds',
    '# TYPE examguard_api_response_time_ms gauge',
    `examguard_api_response_time_ms{simulated="${s.isSimulated}"} ${s.apiResponseMs}`,
    '# HELP examguard_http_requests_total Total HTTP requests handled',
    '# TYPE examguard_http_requests_total counter',
    `examguard_http_requests_total ${s.totalRequests}`,
    '# HELP examguard_http_errors_5xx_total Total HTTP 5xx server errors',
    '# TYPE examguard_http_errors_5xx_total counter',
    `examguard_http_errors_5xx_total{simulated="${s.isSimulated}"} ${s.http5xx}`,
    '# HELP examguard_database_up Database connectivity status (1=up, 0=down)',
    '# TYPE examguard_database_up gauge',
    `examguard_database_up{simulated="${s.isSimulated}"} ${s.dbConnected ? 1 : 0}`,
    '# HELP examguard_portal_availability_percent Student portal availability percentage',
    '# TYPE examguard_portal_availability_percent gauge',
    `examguard_portal_availability_percent{simulated="${s.isSimulated}"} ${s.availabilityPercent}`,
    '# HELP examguard_active_replicas Number of active portal application replicas',
    '# TYPE examguard_active_replicas gauge',
    `examguard_active_replicas ${s.activeReplicas}`,
  ];
  return lines.join('\n') + '\n';
}

type SseListener = (event: string, data: unknown) => void;
const sseListeners = new Set<SseListener>();

export function subscribeTelemetry(listener: SseListener): () => void {
  sseListeners.add(listener);
  return () => {
    sseListeners.delete(listener);
  };
}

export function broadcastTelemetry(event: string, data: unknown): void {
  for (const listener of sseListeners) {
    try {
      listener(event, data);
    } catch {
      // Ignore closed stream listener
    }
  }
}
