// A deliberately nonterminating PDF child for the timeout lifecycle test.
process.once('message', () => {
  setInterval(() => {}, 1_000);
});
