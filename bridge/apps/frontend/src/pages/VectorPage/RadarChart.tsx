import { RADAR_MAX, labelAt, pointAt, polygonOf, ringOf } from './radar';
import { DIMENSION_SHORT, levelText } from './vectorLabels';
import styles from './VectorPage.module.css';

const SIZE = 320;
const PADDING = 80;

export interface RadarDimension {
  id: string;
  title: string;
  level: number | null;
}

// The four dimensions as a radar. A dimension with nothing measured sits at the centre and says «нет данных»: it is not a zero. `before` (the previous
// version of the profile) is drawn dashed behind, so growth is seen and not told. The chart is also described in words for a screen reader.
export function RadarChart({ dimensions, before }: { dimensions: RadarDimension[]; before?: Array<number | null> }) {
  const count = dimensions.length;
  const values = dimensions.map((dimension) => dimension.level);
  const description = dimensions.map((dimension) => `${dimension.title}: ${levelText(dimension.level)}`).join('; ');

  return (
    <svg className={styles.radar} viewBox={`0 0 ${SIZE} ${SIZE}`} role="img" aria-label={`Профиль по четырём измерениям. ${description}`}>
      {Array.from({ length: RADAR_MAX }, (_, index) => (
        <polygon key={index} className={styles.radarRing} points={ringOf(index + 1, count, SIZE, PADDING)} />
      ))}
      {dimensions.map((dimension, index) => {
        const rim = pointAt(index, count, RADAR_MAX, SIZE, PADDING);

        return <line key={dimension.id} className={styles.radarAxis} x1={SIZE / 2} y1={SIZE / 2} x2={rim.x} y2={rim.y} />;
      })}
      {before && before.some((value) => value !== null) && <polygon className={styles.radarBefore} points={polygonOf(before, SIZE, PADDING)} />}
      <polygon className={styles.radarShape} points={polygonOf(values, SIZE, PADDING)} />
      {values.map((value, index) => {
        if (value === null) return null;

        const point = pointAt(index, count, value, SIZE, PADDING);

        return <circle key={dimensions[index].id} className={styles.radarDot} cx={point.x} cy={point.y} r={3.5} />;
      })}
      {dimensions.map((dimension, index) => {
        const label = labelAt(index, count, SIZE, PADDING);

        return (
          <text key={dimension.id} x={label.x} y={label.y} textAnchor={label.anchor} aria-hidden="true">
            <tspan className={styles.radarLabel}>{DIMENSION_SHORT[dimension.id] ?? dimension.title}</tspan>
            <tspan className={styles.radarValue} x={label.x} dy={14}>
              {levelText(dimension.level)}
            </tspan>
          </text>
        );
      })}
    </svg>
  );
}
