/** Geometry of a single-series time chart; the view only draws it. */

export interface Sample {
  /** Unix time in ms. */
  x: number;
  y: number;
}

export interface ChartGeometry {
  points: Sample[];
  /** SVG path in a 100 × 100 box, y downwards. */
  path: string;
  /** Values of the top, middle and bottom gridlines. */
  ticks: [number, number, number];
}

const MAX_POINTS = 200;

/** Keeps the last sample of each slice: enough for the width of a card. */
export function downsample(samples: Sample[], max = MAX_POINTS): Sample[] {
  const first = samples[0];
  const last = samples.at(-1);
  if (!first || !last || samples.length <= max) return samples;
  const width = (last.x - first.x) / max || 1;
  const slices = new Map<number, Sample>();
  for (const s of samples) slices.set(Math.min(max - 1, Math.floor((s.x - first.x) / width)), s);
  return [...slices.values()];
}

/** Round bounds (in the unit the values are shown in) with a round middle gridline. */
export function niceDomain(min: number, max: number): { low: number; step: number } {
  // A flat curve still gets some height, so that noise does not look like a trend.
  const span = Math.max(max - min, max * 0.01, 1);
  const top = Math.max(max, 1);
  const unit = 1024 ** Math.floor(Math.log(top) / Math.log(1024));
  // Never finer than what the labels show: two decimals, none from 100 on.
  const finest = top / unit < 100 ? 0.01 : 1;
  const magnitude = Math.max(finest, 10 ** Math.floor(Math.log10(span / 2 / unit)));
  for (let scale = magnitude; ; scale *= 10) {
    for (const factor of [1, 2, 5]) {
      const step = factor * scale * unit;
      const low = Math.max(0, Math.floor(min / step) * step);
      if (low + 2 * step >= max) return { low, step };
    }
  }
}

/** undefined with fewer than two samples: there is no curve to draw. */
export function chartGeometry(samples: Sample[]): ChartGeometry | undefined {
  const points = downsample(samples);
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last || last.x === first.x) return undefined;
  const ys = points.map((p) => p.y);
  const { low, step } = niceDomain(Math.min(...ys), Math.max(...ys));
  const path = points
    .map((p, i) => {
      const x = ((p.x - first.x) / (last.x - first.x)) * 100;
      const y = 100 - ((p.y - low) / (2 * step)) * 100;
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(2)} ${y.toFixed(2)}`;
    })
    .join('');
  return { points, path, ticks: [low + 2 * step, low + step, low] };
}
