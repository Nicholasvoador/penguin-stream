// Entry point of the root helper (packaging/linux/ps-update): see installAsRoot.
import fs from 'node:fs';
import { installAsRoot } from './updater.mjs';

const { version } = JSON.parse(fs.readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'));
try {
  if (process.getuid?.() !== 0) throw new Error('must run as root');
  await installAsRoot(process.argv.slice(2), { version });
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
