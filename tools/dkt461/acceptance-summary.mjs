import { readFileSync } from 'node:fs';

const [file, base, fix, mode] = process.argv.slice(2);
const runs = readFileSync(file, 'utf8')
  .split('\n')
  .filter((line) => /^R\d+ S\d+ \{/.test(line))
  .map((line) => JSON.parse(line.slice(line.indexOf('{'))));
const values = (label, field) =>
  runs
    .filter((run) => run.label === label)
    .map((run) => (Array.isArray(run[field]) ? run[field][0] : run[field]))
    .sort((a, b) => a - b);
const median = (array) =>
  array.length % 2
    ? array[Math.floor(array.length / 2)]
    : (array[array.length / 2 - 1] + array[array.length / 2]) / 2;
const expected = mode === 'micro' ? 6 : 3;
for (const label of [base, fix]) {
  if (runs.filter((run) => run.label === label).length !== expected)
    throw new Error(`${label}: expected ${expected} ${mode} runs`);
}
if (mode === 'micro') {
  for (const field of ['needs', 'bootstrap']) {
    const before = median(values(base, field));
    const after = median(values(fix, field));
    const overhead = ((after / before - 1) * 100).toFixed(1);
    console.log(
      `${field}: ${base} ${before.toFixed(1)} ms; ${fix} ${after.toFixed(1)} ms; ${overhead}%`,
    );
    if (after > before * 1.05) process.exitCode = 1;
  }
} else {
  for (const field of ['p999_load', 'max_load']) {
    const before = values(base, field);
    const after = values(fix, field);
    console.log(`${field}: ${base} [${before.join(', ')}]; ${fix} [${after.join(', ')}]`);
  }
  if (base === '649428ac') {
    const before = median(values(base, 'p999_load'));
    const after = median(values(fix, 'p999_load'));
    console.log(`p999 ratio: ${(100 * after / before).toFixed(1)}%`);
    if (after > before * 1.1) process.exitCode = 1;
  }
}
