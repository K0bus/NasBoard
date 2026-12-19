import { type DockerContainer, type DockerSnapshot, isFailing } from '../connectors/arcane.js';

/** ok: runs as expected; error: needs a look; neutral: stopped on purpose or not judged. */
export type Level = 'ok' | 'error' | 'neutral';

export interface ServiceRow {
  container: DockerContainer;
  level: Level;
  label: string;
}

/**
 * arcane: a Compose project Arcane manages; orphan: containers whose compose project Arcane does
 * not know (left over from an old stack?); standalone: no compose label (Unraid templates…).
 */
export type StackKind = 'arcane' | 'orphan' | 'standalone';

export interface Stack {
  /** Unique key: the project name, or "" for the standalone group. */
  key: string;
  name: string;
  kind: StackKind;
  gitOps: boolean;
  rows: ServiceRow[];
  /** Containers running fine / containers expected to run (finished one-shots excluded). */
  running: number;
  expected: number;
  errors: number;
  updates: number;
  /** One-shot containers that exited with 0 (init jobs): shown, not counted as stopped. */
  finished: number;
}

export interface ContainersModel {
  stacks: Stack[];
  totals: { containers: number; running: number; errors: number; stacksWithUpdates: number };
}

export function classify(c: DockerContainer): { level: Level; label: string } {
  if (c.state === 'restarting') return { level: 'error', label: 'Redémarre en boucle' };
  if (c.state === 'exited') {
    return c.exitCode === 0
      ? { level: 'neutral', label: 'Terminé (0)' }
      : { level: 'error', label: `Arrêté (code ${c.exitCode ?? '?'})` };
  }
  if (c.state === 'dead') return { level: 'error', label: 'Mort' };
  if (c.state === 'paused') return { level: 'neutral', label: 'En pause' };
  if (c.state === 'created') return { level: 'neutral', label: 'Créé, jamais démarré' };
  if (c.state === 'other') return { level: 'neutral', label: 'État inconnu' };
  switch (c.health) {
    case 'unhealthy':
      return { level: 'error', label: 'En marche · malade' };
    case 'healthy':
      return { level: 'ok', label: 'En marche · sain' };
    case 'starting':
      return { level: 'ok', label: 'En marche · démarrage' };
    default:
      return { level: 'ok', label: 'En marche' };
  }
}

const collator = new Intl.Collator('fr', { numeric: true, sensitivity: 'base' });

/** Groups containers by Compose project; stacks needing a look come first. */
export function buildContainersModel({ projects, containers }: DockerSnapshot): ContainersModel {
  const known = new Map(projects.map((p) => [p.name, p]));
  const groups = new Map<string, DockerContainer[]>();
  for (const p of projects) groups.set(p.name, []);
  for (const c of containers) {
    const key = c.project ?? '';
    const list = groups.get(key) ?? [];
    list.push(c);
    groups.set(key, list);
  }

  const stacks: Stack[] = [...groups].map(([key, list]) => {
    const project = known.get(key);
    const rows = list
      .map((container) => ({ container, ...classify(container) }))
      .sort((a, b) =>
        collator.compare(
          a.container.service ?? a.container.name,
          b.container.service ?? b.container.name,
        ),
      );
    const finished = rows.filter(
      (r) => r.level === 'neutral' && r.container.state === 'exited',
    ).length;
    return {
      key,
      name: key === '' ? 'Hors compose' : key,
      kind: key === '' ? 'standalone' : project ? 'arcane' : 'orphan',
      gitOps: project?.gitOps ?? false,
      rows,
      running: rows.filter((r) => r.level === 'ok').length,
      expected: rows.length - finished,
      errors: list.filter(isFailing).length,
      updates: list.filter((c) => c.update).length,
      finished,
    };
  });

  const rank = (s: Stack) =>
    s.errors > 0 ? 0 : s.kind === 'arcane' ? 1 : s.kind === 'orphan' ? 2 : 3;
  stacks.sort((a, b) => rank(a) - rank(b) || collator.compare(a.name, b.name));

  return {
    stacks,
    totals: {
      containers: containers.length,
      running: containers.filter((c) => classify(c).level === 'ok').length,
      errors: containers.filter(isFailing).length,
      stacksWithUpdates: stacks.filter((s) => s.updates > 0).length,
    },
  };
}
