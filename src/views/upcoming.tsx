import type { User } from '../auth/users.js';
import type { UpcomingDay, UpcomingEntry } from '../upcoming/model.js';
import { addDays } from '../upcoming/model.js';
import { Layout } from './layout.js';

export interface UpcomingProps {
  configured: boolean;
  today: string;
  days: UpcomingDay[];
  errors: { name: string; error: string }[];
}

function dayLabel(day: string, today: string): string {
  if (day === today) return "Aujourd'hui";
  if (day === addDays(today, 1)) return 'Demain';
  const text = new Date(`${day}T12:00:00`).toLocaleDateString('fr-FR', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function Entry({ entry }: { entry: UpcomingEntry }) {
  return (
    <li class="upcoming-item">
      <span class="tag">{entry.kind === 'movie' ? 'Film' : 'Série'}</span>
      <div>
        <strong safe>{entry.title}</strong>
        <small class="muted" safe>
          {[entry.detail, entry.time].filter(Boolean).join(' · ')}
        </small>
      </div>
      {entry.ready ? <span class="count ok">Disponible</span> : ''}
    </li>
  );
}

export function UpcomingDays({ days, today }: Pick<UpcomingProps, 'days' | 'today'>) {
  return (
    <div class="upcoming">
      {days.map((d) => (
        <section class="card upcoming-day">
          <h3 safe>{dayLabel(d.day, today)}</h3>
          <ul>
            {d.entries.map((e) => (
              <Entry entry={e} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

export function UpcomingPage({ user, ...p }: UpcomingProps & { user?: User }) {
  return (
    <Layout title="À venir — NasBoard" user={user}>
      <div class="page-head">
        <h1>À venir</h1>
        <a class="button" href="/">
          ← Accueil
        </a>
      </div>
      <p class="muted">
        Films et épisodes surveillés par Radarr et Sonarr, sur les 30 prochains jours.
      </p>
      {p.errors.map((e) => (
        <p class="notice warn" safe>
          {e.name} ne répond pas : {e.error}
        </p>
      ))}
      {!p.configured ? (
        <p class="empty">Cette page demande Radarr ou Sonarr (Administration › Connecteurs).</p>
      ) : p.days.length > 0 ? (
        <UpcomingDays days={p.days} today={p.today} />
      ) : (
        <p class="empty">{p.errors.length > 0 ? 'Rien de visible.' : 'Rien de prévu.'}</p>
      )}
    </Layout>
  );
}
