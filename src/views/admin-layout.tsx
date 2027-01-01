import type { Children } from '@kitajs/html';
import type { User } from '../auth/users.js';
import { Layout } from './layout.js';

export type AdminTab =
  'general' | 'connectors' | 'orphans' | 'alerts' | 'users' | 'apps' | 'journal';

const TABS: { id: AdminTab; href: string; label: string }[] = [
  { id: 'general', href: '/admin/general', label: 'Général' },
  { id: 'connectors', href: '/admin/connectors', label: 'Connecteurs' },
  { id: 'orphans', href: '/admin/orphans', label: 'Orphelins' },
  { id: 'alerts', href: '/admin/alerts', label: 'Alertes' },
  { id: 'users', href: '/admin/users', label: 'Utilisateurs' },
  { id: 'apps', href: '/admin/apps', label: 'Applications' },
  { id: 'journal', href: '/admin/journal', label: 'Journal' },
];

export function Notice({ error, ok }: { error?: string; ok?: string }) {
  return (
    <>
      {error ? (
        <p class="notice error" role="alert" safe>
          {error}
        </p>
      ) : (
        ''
      )}
      {ok ? (
        <p class="notice ok" role="status" safe>
          {ok}
        </p>
      ) : (
        ''
      )}
    </>
  );
}

/** Every /admin page: title, tabs, then the notice of the last action. */
export function AdminLayout(props: {
  user: User;
  tab: AdminTab;
  title: string;
  error?: string;
  ok?: string;
  actions?: Children;
  children: Children;
}) {
  return (
    <Layout title={`${props.title} — Administration — NasBoard`} user={props.user}>
      <div class="page-head">
        <h1>Administration</h1>
        {props.actions ?? ''}
      </div>
      <nav class="admin-tabs" aria-label="Sections de l'administration">
        {TABS.map((t) => (
          <a href={t.href} class="admin-tab" aria-current={t.id === props.tab ? 'page' : undefined}>
            {t.label}
          </a>
        ))}
      </nav>
      <Notice error={props.error} ok={props.ok} />
      {props.children}
    </Layout>
  );
}
