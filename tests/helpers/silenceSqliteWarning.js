const orig = process.emitWarning;
process.emitWarning = function (warning, ...args) {
  const type = typeof args[0] === 'string' ? args[0] : args[0] && args[0].type;
  if (type === 'ExperimentalWarning' && String(warning).includes('SQLite')) return;
  return orig.call(process, warning, ...args);
};
