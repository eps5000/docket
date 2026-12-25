import { NOTICE_PAGE as w, type NoticeEvidence } from '@docket/shared';
import type { ReactNode } from 'react';

export function number(n: number | null | undefined) {
  return n == null ? w.unavailable : n.toLocaleString();
}
export function Table({
  title,
  columns,
  rows,
}: {
  title: string;
  columns: string[];
  rows: ReactNode[][];
}) {
  return (
    <div className="notice-scroll" tabIndex={0} role="region" aria-label={title}>
      <table aria-label={title}>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c} scope="col">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, ...values], i) => (
            <tr key={i}>
              <th scope="row">{label}</th>
              {values.map((v, j) => (
                <td key={j}>{v}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
type Series = NoticeEvidence['usage'];
const quarter = 900000;
export function NoticeChart({
  title,
  points,
  unit,
  baseline,
  marks = [],
}: {
  title: string;
  points?: Series;
  unit: string;
  baseline?: string;
  marks?: number[];
}) {
  const rows: Series = [];
  for (const p of points ?? []) {
    const prev = rows.at(-1);
    if (prev && p[0] - prev[0] > quarter) rows.push([prev[0] + quarter, null, null]);
    rows.push(p);
  }
  if (!rows.some((p) => p[1] != null))
    return (
      <p>
        {title} · {points?.length === 0 ? w.none : w.unavailable}
      </p>
    );
  const start = rows[0]![0],
    end = rows.at(-1)![0];
  const max = rows.reduce((m, [, v, b]) => Math.max(m, v ?? 0, b ?? 0), 1);
  const x = (at: number) => (end === start ? 360 : 70 + (630 * (at - start)) / (end - start));
  const y = (v: number) => 150 - (124 * v) / max;
  const stamp = (at: number) => new Date(at).toLocaleString();
  const marked = new Set(marks);
  function line(column: 1 | 2) {
    let pen = false;
    return rows
      .map((row) => {
        const value = row[column];
        if (value == null) {
          pen = false;
          return '';
        }
        const command = pen ? 'L' : 'M';
        pen = true;
        return command + x(row[0]) + ',' + y(value);
      })
      .join('');
  }
  return (
    <figure>
      <figcaption>
        <b>{title}</b>
        {baseline && <> · ┄ {baseline}</>}
        {rows.some((p) => p[1] == null) && <> · {w.gap}</>}
      </figcaption>
      <svg viewBox="0 0 720 182" role="img" aria-label={title} fill="currentColor">
        {[0, max / 2, max].map((v) => (
          <g key={v}>
            <text x="62" y={y(v) + 4} textAnchor="end">
              {v.toLocaleString(undefined, { notation: 'compact' })}
            </text>
            <line x1="70" x2="700" y1={y(v)} y2={y(v)} stroke="var(--line)" />
          </g>
        ))}
        {rows.map(([at, v], i) =>
          v == null ? (
            <rect
              key={at}
              x={x(at) - 2}
              y="22"
              width={Math.max(4, x(rows[i + 1]?.[0] ?? at) - x(at))}
              height="128"
              fill="var(--panel-2)"
            />
          ) : null,
        )}
        <path d={line(1)} stroke="var(--brand)" strokeWidth="2.5" fill="none" />
        {baseline && <path d={line(2)} stroke="var(--ink-2)" strokeDasharray="5 4" fill="none" />}
        {rows.map(
          ([at, v]) =>
            v != null && (
              <circle key={at} cx={x(at)} cy={y(v)} r="3" fill="var(--brand)">
                <title>
                  {stamp(at)} · {number(v)}
                </title>
              </circle>
            ),
        )}
        {rows
          .filter(([at]) => marked.has(at))
          .map(([at]) => (
            <g key={at}>
              <line
                x1={x(at)}
                x2={x(at)}
                y1="17"
                y2="150"
                stroke="var(--ink-3)"
                strokeDasharray="2 3"
              />
              <text textAnchor="middle" x={Math.min(690, x(at))} y="13">
                {w.marker}
              </text>
            </g>
          ))}
        <text x="70" y="173">
          {stamp(start)}
        </text>
        {end !== start && (
          <text x="700" y="173" textAnchor="end">
            {stamp(end)}
          </text>
        )}
      </svg>
      <details>
        <summary>{w.table}</summary>
        <Table
          title={title}
          columns={[w.time, unit, ...(baseline ? [baseline] : []), w.marker]}
          rows={rows.map(([at, v, b]) => [
            stamp(at),
            number(v),
            ...(baseline ? [number(b)] : []),
            marked.has(at) ? w.yes : w.no,
          ])}
        />
      </details>
    </figure>
  );
}
