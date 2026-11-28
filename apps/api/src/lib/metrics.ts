export class MetricsRegistry {
  private readonly httpCounters = new Map<string, number>();
  private wsConnectionsActive = 0;
  private outboxPublishedTotal = 0;

  recordHttpRequest(method: string, route: string, statusCode: number): void {
    const key = `${method}|${route}|${statusCode}`;
    this.httpCounters.set(key, (this.httpCounters.get(key) ?? 0) + 1);
  }

  setWsConnectionsActive(count: number): void {
    this.wsConnectionsActive = Math.max(0, count);
  }

  incOutboxPublished(count = 1): void {
    this.outboxPublishedTotal += count;
  }

  renderPrometheus(): string {
    const lines: string[] = [
      '# HELP tableflow_http_requests_total Total HTTP requests handled',
      '# TYPE tableflow_http_requests_total counter',
    ];
    for (const [key, count] of this.httpCounters.entries()) {
      const [method, route, status] = key.split('|');
      lines.push(
        `tableflow_http_requests_total{method="${method}",route="${route}",status="${status}"} ${count}`,
      );
    }
    lines.push(
      '# HELP tableflow_ws_connections_active Active Socket.IO connections',
      '# TYPE tableflow_ws_connections_active gauge',
      `tableflow_ws_connections_active ${this.wsConnectionsActive}`,
      '# HELP tableflow_outbox_events_published_total Outbox events published',
      '# TYPE tableflow_outbox_events_published_total counter',
      `tableflow_outbox_events_published_total ${this.outboxPublishedTotal}`,
    );
    return `${lines.join('\n')}\n`;
  }
}
