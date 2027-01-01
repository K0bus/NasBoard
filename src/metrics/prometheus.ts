/** Prometheus text exposition format (0.0.4), gauges only. */
export interface Gauge {
  name: string;
  help: string;
  samples: { labels?: Record<string, string>; value: number | undefined }[];
}

const escapeLabel = (v: string) =>
  v.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', '\\n');

/** Gauges without any known value are left out rather than reported as 0. */
export function renderGauges(gauges: Gauge[]): string {
  const lines: string[] = [];
  for (const g of gauges) {
    const samples = g.samples.filter((s) => s.value !== undefined && Number.isFinite(s.value));
    if (samples.length === 0) continue;
    lines.push(`# HELP ${g.name} ${g.help}`, `# TYPE ${g.name} gauge`);
    for (const { labels, value } of samples) {
      const text = Object.entries(labels ?? {})
        .map(([k, v]) => `${k}="${escapeLabel(v)}"`)
        .join(',');
      lines.push(`${g.name}${text ? `{${text}}` : ''} ${value}`);
    }
  }
  return `${lines.join('\n')}\n`;
}
