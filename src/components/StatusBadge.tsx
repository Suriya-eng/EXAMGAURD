import { AlertTriangle, CheckCircle2, Clock, ShieldAlert, XCircle } from 'lucide-react';

interface StatusLabelProps {
  status: string;
  dark?: boolean;
}

export function StatusLabel({ status, dark = false }: StatusLabelProps) {
  const normalized = status.toUpperCase();

  let colorClass = dark ? 'text-slate-300' : 'text-slate-700';
  let Icon = Clock;

  if (
    normalized === 'HEALTHY' ||
    normalized === 'RESOLVED' ||
    normalized === 'SUCCESS' ||
    normalized === 'PASS' ||
    normalized === 'CONNECTED'
  ) {
    colorClass = dark ? 'text-emerald-400' : 'text-emerald-700';
    Icon = CheckCircle2;
  } else if (
    normalized === 'CRITICAL' ||
    normalized === 'FAILED' ||
    normalized === 'FAIL' ||
    normalized === 'ESCALATED' ||
    normalized === 'DISCONNECTED' ||
    normalized === 'UNHEALTHY'
  ) {
    colorClass = dark ? 'text-red-400' : 'text-red-700';
    Icon = XCircle;
  } else if (
    normalized === 'HIGH' ||
    normalized === 'DEGRADED' ||
    normalized === 'WARN' ||
    normalized === 'WARNING' ||
    normalized === 'AWAITING_APPROVAL' ||
    normalized === 'BLOCKED_COOLDOWN' ||
    normalized === 'BLOCKED_CIRCUIT_BREAKER'
  ) {
    colorClass = dark ? 'text-amber-400' : 'text-amber-700';
    Icon = AlertTriangle;
  } else if (
    normalized === 'INVESTIGATING' ||
    normalized === 'RECOVERING' ||
    normalized === 'VERIFYING' ||
    normalized === 'DETECTED' ||
    normalized === 'MEDIUM'
  ) {
    colorClass = dark ? 'text-blue-400' : 'text-blue-700';
    Icon = ShieldAlert;
  }

  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-semibold tracking-tight whitespace-nowrap ${colorClass}`}>
      <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      <span>{status}</span>
    </span>
  );
}
