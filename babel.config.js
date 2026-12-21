// babel-preset-expo ships nested inside the expo package, so resolve it from there.
const path = require('path');

function resolvePreset() {
  try {
    return require.resolve('babel-preset-expo');
  } catch {
    return require.resolve('babel-preset-expo', {
      paths: [path.dirname(require.resolve('expo/package.json'))],
    });
  }
}

module.exports = function (api) {
  api.cache(true);
  return { presets: [resolvePreset()] };
};
