import { efficiencyWords as words, type UsageEfficiency } from '@docket/shared';
import { Card } from '../../components/kit';
import { formatTokens } from '../usage/usageText';

const label = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const compact = (value: number) => formatTokens(Math.round(value)).replace('K', 'k');

export function EfficiencySection({ data, name }: { data: UsageEfficiency; name: string }) {
  const { verdict, change, weeks } = data;
  const speed = verdict === 'better' ? 'faster' : verdict === 'worse' ? 'slower' : undefined;
  return (
    <Card padded>
      <h2>
        {words.title} · {name}
      </h2>
      <p>
        <strong className="ov-speed-verdict" data-verdict={speed}>
          {words[verdict]}
        </strong>{' '}
        <span className="src">{words.comparison(change)}</span>
      </p>
      <table>
        <caption>{words.caption}</caption>
        <thead>
          <tr>
            {words.headers.map((h) => (
              <th key={h} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {weeks.map((w) => (
            <tr key={w.week}>
              <th scope="row">
                <time dateTime={w.week}>{label.format(new Date(w.week))}</time>
              </th>
              <td>{w.tokens === null ? words.missing : words.amount(compact(w.tokens), w.usd)}</td>
              <td>{w.finished}</td>
              <td>{w.context === null ? words.missing : compact(w.context)}</td>
              <td>{w.steps === null ? words.missing : Math.round(w.steps)}</td>
              <td>
                {w.outside === null
                  ? w.tokens
                    ? words.historical
                    : words.missing
                  : `${Math.round(w.outside * 100)}%`}
              </td>
              <td>{words.waiting}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="src">{words.note}</p>
    </Card>
  );
}
