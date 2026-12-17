'use strict';
const fs = require('node:fs');
const path = require('node:path');

// Only an explicitly configured text file is sent. No automatic workspace,
// social-channel history, AGENTS.md or Stone Memory discovery.
function loadOpening(configured = process.env.CYBERBOSS_CHAT_WEB_CONTEXT_FILE) {
  if (!configured) return { text: '' };
  if (!path.isAbsolute(configured)) throw Error('Use an absolute path to a private .md or .txt file.');
  const file = fs.realpathSync(configured);
  if (!/\.(md|txt)$/i.test(file) || !fs.statSync(file).isFile() || fs.statSync(file).size > 120000)
    throw Error('Invalid chat context file (expected .md or .txt, up to 120000 bytes).');
  const text = fs.readFileSync(file, 'utf8').trim();
  if (!text || text.includes('\uFFFD')) throw Error('Chat context must contain valid UTF-8 text.');
  if (
    /(?:\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{24,}|\bgh[pousr]_[A-Za-z0-9]{30,}|\b\d{8,12}:[\w-]{32,}\b|-----BEGIN [\w ]*PRIVATE KEY-----)/.test(
      text,
    )
  )
    throw Error('Possible credential found in chat context; refusing to send it.');
  return { text };
}

module.exports = { loadOpening };
