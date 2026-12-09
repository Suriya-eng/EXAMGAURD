import { useEffect, useState } from 'react';
import { getAuthToken, resolveApiUrl } from '../services/api';
import type { MonitoringSnapshot } from '../types';

export function useTelemetryStream(enabled: boolean) {
  const [liveSnapshot, setLiveSnapshot] = useState<MonitoringSnapshot | null>(null);
  const [connected, setConnected] = useState(false);
  const [lastIncidentEvent, setLastIncidentEvent] = useState<number>(0);

  useEffect(() => {
    if (!enabled) return;
    const token = getAuthToken();
    if (!token) return;

    const controller = new AbortController();
    let active = true;

    async function connectStream() {
      try {
        const response = await fetch(resolveApiUrl('/api/monitoring/stream'), {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'text/event-stream',
          },
          signal: controller.signal,
        });

        if (!response.ok || !response.body) {
          setConnected(false);
          return;
        }

        setConnected(true);
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let currentEvent = 'message';

        while (active) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';

          for (const rawLine of lines) {
            const line = rawLine.trimEnd();
            if (line.startsWith('event:')) {
              currentEvent = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              const payloadStr = line.slice(5).trim();
              if (!payloadStr) continue;
              try {
                const parsed = JSON.parse(payloadStr);
                if (currentEvent === 'snapshot') {
                  setLiveSnapshot(parsed as MonitoringSnapshot);
                } else if (currentEvent === 'incident_created' || currentEvent === 'incident_update') {
                  setLastIncidentEvent(Date.now());
                }
              } catch {
                // Ignore malformed partial chunk
              }
            } else if (line === '') {
              currentEvent = 'message';
            }
          }
        }
      } catch {
        if (active) setConnected(false);
      }
    }

    void connectStream();

    return () => {
      active = false;
      controller.abort();
      setConnected(false);
    };
  }, [enabled]);

  return { liveSnapshot, streamConnected: connected, lastIncidentEvent };
}
