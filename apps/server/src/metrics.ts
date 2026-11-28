// Prometheus metrics (GET /metrics, with GULLYMOP_METRICS_TOKEN as a Bearer token).
export const counters = {
  /** Edits received from clients (Yjs updates). */
  edits: 0,
  chatMessages: 0,
  joins: 0,
  uploads: 0,
  reports: 0,
};

export interface Gauges {
  rooms: number;
  loadedRooms: number;
  editors: number;
  spectators: number;
}

export function renderMetrics(g: Gauges, startedAt: number): string {
  const mem = process.memoryUsage();
  const lines: string[] = [];
  const metric = (name: string, type: "gauge" | "counter", help: string, value: number): void => {
    lines.push(`# HELP gullymop_${name} ${help}`, `# TYPE gullymop_${name} ${type}`, `gullymop_${name} ${value}`);
  };
  metric("rooms", "gauge", "Rooms stored on this server.", g.rooms);
  metric("rooms_loaded", "gauge", "Rooms with their map in memory.", g.loadedRooms);
  metric("editors", "gauge", "People connected as editors.", g.editors);
  metric("spectators", "gauge", "People connected as spectators.", g.spectators);
  metric("edits_total", "counter", "Edits received from clients.", counters.edits);
  metric("chat_messages_total", "counter", "Chat messages sent.", counters.chatMessages);
  metric("joins_total", "counter", "Room joins.", counters.joins);
  metric("texture_uploads_total", "counter", "Texture uploads stored.", counters.uploads);
  metric("reports_total", "counter", "Reports filed.", counters.reports);
  metric("memory_rss_bytes", "gauge", "Resident memory.", mem.rss);
  metric("memory_heap_used_bytes", "gauge", "V8 heap in use.", mem.heapUsed);
  metric("uptime_seconds", "gauge", "Seconds since the server started.", Math.round((Date.now() - startedAt) / 1000));
  return lines.join("\n") + "\n";
}
