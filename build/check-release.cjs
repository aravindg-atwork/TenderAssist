// Stops an installer build that would lock every customer out: the app checks
// its key against LICENCE_SERVER_URL, and the installer's key page uses the
// same address. Run by `npm run dist:win` / `dist:mac` before electron-builder.
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const root = join(__dirname, '..');
const app = /LICENCE_SERVER_URL = '([^']*)'/.exec(readFileSync(join(root, 'src', 'licence', 'licenceServer.ts'), 'utf8'))?.[1] ?? '';
const installer = /!define LICENCE_SERVER_URL "([^"]*)"/.exec(readFileSync(join(root, 'build', 'installer.nsh'), 'utf8'))?.[1] ?? '';

if (!app.startsWith('https://')) {
  console.error('No licence key server set: put the Apps Script /exec URL in src/licence/licenceServer.ts and build/installer.nsh (docs/licence-setup.md).');
  process.exit(1);
}
if (app !== installer) {
  console.error(`The installer's key server (${installer || 'none'}) differs from the app's (${app}). Make build/installer.nsh match src/licence/licenceServer.ts.`);
  process.exit(1);
}
console.log(`Licence key server: ${app}`);

// Google sign-in (the key and Drive) is packed from google-oauth-client.json,
// kept out of git. A build without it activates no key: never ship one from CI.
const { existsSync } = require('node:fs');
if (!existsSync(join(root, 'google-oauth-client.json'))) {
  if (process.env.CI) {
    console.error('google-oauth-client.json is missing: set the GOOGLE_OAUTH_CLIENT_JSON secret (docs/code-signing.md).');
    process.exit(1);
  }
  console.warn('Warning: google-oauth-client.json is missing, so this build has no Google sign-in (keys cannot be activated).');
} else {
  // Without picker_api_key the app hides "Choose a folder in Drive" (Settings → Folders):
  // operators could then only type a name. The Dev build once went out like this.
  let client = {};
  try { const parsed = JSON.parse(readFileSync(join(root, 'google-oauth-client.json'), 'utf8')); client = parsed.installed ?? parsed.web ?? parsed; } catch { /* reported below */ }
  if (typeof client.picker_api_key !== 'string' || !client.picker_api_key.trim()) {
    console.error('google-oauth-client.json has no "picker_api_key", so this build would hide "Choose a folder in Drive". Add the key (docs/google-drive-setup.md step 5a).');
    process.exit(1);
  }
}
