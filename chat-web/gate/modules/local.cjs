'use strict';
const path = require('node:path');
const { makeStone } = require('./stone.cjs');
function directory(key, fallback) {
  const value = process.env[key] || fallback();
  if (!path.isAbsolute(value)) throw Error(key + ' must be an absolute directory');
  return path.resolve(value);
}
const home = () => directory('CYBERBOSS_WEB_STATE_DIR', () => path.join(process.env.LOCALAPPDATA, 'Cyberboss', 'ChatWeb'));
const repo = () => {
  const root = process.env.CYBERBOSS_SM_ROOT;
  if (!root || !path.isAbsolute(root)) throw Error('Set CYBERBOSS_SM_ROOT to an absolute path');
  return root;
};
// Keep the new, isolated SM outside Windows Store LocalAppData redirection.
const privateRoot = () => directory('CYBERBOSS_WEB_SM_DATA', () => path.join(require('node:os').homedir(), '.cyberboss', 'chat-web-memory'));
const localStone = () => makeStone(privateRoot(), repo());
module.exports = { home, repo, localStone, privateRoot };
