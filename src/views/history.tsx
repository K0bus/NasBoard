import type { User } from '../auth/users.js';
import { chartGeometry, type Sample } from '../history/chart.js';
import type { Forecast, HistoryPoint } from '../history/store.js';
import { formatBytes, formatDays, formatPreciseBytes } from '../lib/format.js';
import { Layout } from './layout.js';

export const RANGES = [
  { days: 7, label: '7 jours' },
  { days: 30, label: '30 jours' },
  { days: 90, label: '3 mois' },
  { days: 365, label: '1 an' },
] as const;

export interface HistoryProps {
  days: number;
  points: HistoryPoint[];
  forecast?: Forecast;
}

type Measure = 'diskUsed' | 'mediaBytes' | 'torrentBytes' | 'orphanBytes';

const CHARTS: { key: Measure; title: string; help: string }[] = [
  { key: 'diskUsed', title: 'Disque utilisé', help: 'Tout le volume, autres dossiers compris.' },
  { key: 'mediaBytes', title: 'Médias', help: 'Place réelle : un hardlink compte une fois.' },
  {
    key: 'torrentBytes',
    title: 'Torrents seuls',
    help: 'Données de torrents sans hardlink dans la médiathèque.',
  },
  {
    key: 'orphanBytes',
    title: 'Orphelins',
    help: 'Ce que libérerait la suppression de tous les orphelins.',
  },
];

const day = (at: number | string) =>
  new Date(at).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });

const signed = (bytes: number) =>
  bytes === 0 ? 'stable' : `${bytes > 0 ? '+' : '−'}${formatPreciseBytes(Math.abs(bytes))}`;

function Chart({ title, help, samples }: { title: string; help: string; samples: Sample[] }) {
  const first = samples[0];
  const last = samples.at(-1);
  const chart = chartGeometry(samples);
  return (
    <figure class="card chart-card">
      <figcaption>
        <h2 safe>{title}</h2>
        <p class="chart-value">
          <strong class="chart-latest" safe>
            {last ? formatPreciseBytes(last.y) : '—'}
          </strong>
          {first && last && chart ? (
            <span class="muted" safe>
              {signed(last.y - first.y)} depuis le {day(first.x)}
            </span>
          ) : (
            ''
          )}
        </p>
      </figcaption>
      {chart && first && last ? (
        <div class="chart">
          <div class="chart-y" aria-hidden="true">
            {chart.ticks.map((t) => (
              <span safe>{formatPreciseBytes(t)}</span>
            ))}
          </div>
          <div
            class="chart-plot"
            data-chart={title}
            data-points={JSON.stringify(chart.points.map((p) => [p.x, p.y]))}
            data-low={String(chart.ticks[2])}
            data-high={String(chart.ticks[0])}
          >
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
              <path class="chart-grid" d="M0 0H100M0 50H100M0 100H100" />
              <path class="chart-line" d={chart.path} />
            </svg>
          </div>
          <div class="chart-x muted" aria-hidden="true">
            <span safe>{day(first.x)}</span>
            <span safe>{day(last.x)}</span>
          </div>
        </div>
      ) : (
        <p class="empty">Pas encore assez de mesures : une par heure.</p>
      )}
      <small class="hint" safe>
        {help}
      </small>
    </figure>
  );
}

export function ForecastLine({ forecast }: { forecast?: Forecast }) {
  if (!forecast) {
    return <p class="muted">Prévision disponible après trois jours de mesures.</p>;
  }
  const { perDay, daysLeft } = forecast;
  // Less than 100 MB a day, or years away: a date would be false precision.
  if (daysLeft === undefined || perDay < 100 * 1024 ** 2 || daysLeft > 3 * 365) {
    return (
      <p class="muted">
        Au rythme des 30 derniers jours, le disque ne se remplit pas de façon notable.
      </p>
    );
  }
  return (
    <p class={daysLeft < 30 ? 'notice warn' : 'muted'} safe>
      Au rythme des 30 derniers jours (+{formatBytes(perDay)} par jour), le disque sera plein dans
      environ {formatDays(daysLeft)}.
    </p>
  );
}

export function HistoryPage({ days, points, forecast, user }: HistoryProps & { user?: User }) {
  const samples = (key: Measure): Sample[] =>
    points.flatMap((p) => (p[key] === undefined ? [] : [{ x: Date.parse(p.at), y: p[key] }]));
  // The table gives one line per day, whatever the resolution of the curves.
  const daily = [...new Map(points.map((p) => [p.at.slice(0, 10), p])).values()].reverse();
  const cell = (v?: number) => (v === undefined ? '—' : formatPreciseBytes(v));
  return (
    <Layout title="Historique — NasBoard" user={user}>
      <div class="page-head">
        <h1>Historique du stockage</h1>
        <a class="button" href="/services">
          ← Services
        </a>
      </div>
      <nav class="admin-tabs" aria-label="Période">
        {RANGES.map((r) => (
          <a
            class="admin-tab"
            href={`/services/history?days=${r.days}`}
            aria-current={r.days === days ? 'page' : undefined}
          >
            {r.label}
          </a>
        ))}
      </nav>
      <ForecastLine forecast={forecast} />
      <section class="charts stack">
        {CHARTS.map((c) => (
          <Chart title={c.title} help={c.help} samples={samples(c.key)} />
        ))}
      </section>
      <p class="muted">L'échelle verticale suit les données : elle ne part pas de zéro.</p>
      {daily.length > 0 ? (
        <details>
          <summary>Valeurs par jour</summary>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Jour</th>
                  {CHARTS.map((c) => (
                    <th class="num" safe>
                      {c.title}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {daily.map((p) => (
                  <tr>
                    <td class="nowrap" safe>
                      {new Date(p.at).toLocaleDateString('fr-FR')}
                    </td>
                    {CHARTS.map((c) => (
                      <td class="num" safe>
                        {cell(p[c.key])}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      ) : (
        ''
      )}
      <p>
        <a href={`/services/history.csv?days=${days}`}>Exporter en CSV</a>
      </p>
    </Layout>
  );
}
