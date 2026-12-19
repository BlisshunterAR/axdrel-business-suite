// Desktop version: the Payment Checker in its own window (Electron).
// The same program as before runs inside the app on 127.0.0.1 and is shown
// in the app's own window. There is no command window and no web browser.
import '../app/quiet.js';
import { app, BrowserWindow, Menu, shell, ipcMain, dialog, nativeImage } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { createApp } from '../app/server.js';
import uiHtml from '../app/ui.html';
import iconPng from '../../build/icon.png';

app.setAppUserModelId('com.axdrel.paymentchecker');
if (!app.requestSingleInstanceLock()) app.quit();

let mainWindow = null;
let origin = '';
const icon = nativeImage.createFromDataURL(`data:image/png;base64,${iconPng}`);

function lockDown(win) {
  // Only the program's own pages; anything else is refused.
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(origin)) e.preventDefault(); });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(`${origin}/report/`)) {
      return { action: 'allow', overrideBrowserWindowOptions: { width: 1100, height: 850, icon, autoHideMenuBar: true, title: 'Report', webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false } } };
    }
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('did-create-window', child => lockDown(child));
  win.webContents.session.on('will-download', (event, item) => {
    item.setSaveDialogOptions({ title: 'Save Excel report', defaultPath: path.join(app.getPath('documents'), item.getFilename()), filters: [{ name: 'Excel', extensions: ['xlsx'] }] });
  });
}

ipcMain.handle('save-pdf', async event => {
  const wc = event.sender;
  if (!wc.getURL().startsWith(`${origin}/report/`)) return { ok: false };
  const win = BrowserWindow.fromWebContents(wc);
  const name = `${(wc.getTitle() || 'Payment check').replace(/[^\w .-]+/g, '-')}.pdf`;
  const { canceled, filePath } = await dialog.showSaveDialog(win, { title: 'Save report as PDF', defaultPath: path.join(app.getPath('documents'), name), filters: [{ name: 'PDF', extensions: ['pdf'] }] });
  if (canceled || !filePath) return { ok: false };
  const pdf = await wc.printToPDF({ pageSize: 'A4', landscape: true, printBackground: true, margins: { marginType: 'custom', top: 0.4, bottom: 0.4, left: 0.4, right: 0.4 } });
  fs.writeFileSync(filePath, pdf);
  shell.showItemInFolder(filePath);
  return { ok: true, filePath };
});

app.on('second-instance', () => { if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.focus(); } });
app.on('window-all-closed', () => app.quit());

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  // Checks are kept in %LOCALAPPDATA%\AxdrelPaymentChecker (same place as version 1.0.0).
  const { server, appToken } = createApp({ uiHtml });
  server.listen(0, '127.0.0.1', () => {
    origin = `http://127.0.0.1:${server.address().port}`;
    mainWindow = new BrowserWindow({
      width: 1440, height: 900, minWidth: 1100, minHeight: 700, show: false, icon,
      title: 'Axdrel Payment Checker', backgroundColor: '#f1f5f9', autoHideMenuBar: true,
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
    });
    lockDown(mainWindow);
    mainWindow.once('ready-to-show', () => { mainWindow.maximize(); mainWindow.show(); });
    mainWindow.on('page-title-updated', e => e.preventDefault());
    mainWindow.loadURL(`${origin}/#t=${appToken}`);
  });
  app.on('before-quit', () => server.close());
});
