// Start the Payment Checker: local server on 127.0.0.1 and open the browser.
import './quiet.js';
import { exec } from 'node:child_process';
import { createApp, VERSION } from './server.js';
import uiHtml from './ui.html';

const { server, appToken, dir } = createApp({ uiHtml });

server.listen(0, '127.0.0.1', () => {
  const url = `http://127.0.0.1:${server.address().port}/#t=${appToken}`;
  console.log(`Axdrel Payment Checker ${VERSION}`);
  console.log('');
  console.log('The program is open in your web browser.');
  console.log('Keep this window open while you work. Close it to stop the program.');
  console.log('');
  console.log(`If the browser did not open, paste this address into it:\n${url}`);
  console.log('');
  console.log(`Your checks are saved in: ${dir}`);
  if (process.env.PAYMENT_CHECKER_NO_BROWSER) return;
  const cmd = process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
  exec(cmd, { windowsHide: true }, () => {});
});
