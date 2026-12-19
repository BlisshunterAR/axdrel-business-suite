// Report windows only: lets the "Save as PDF" button save a real PDF file.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('paymentChecker', { savePdf: () => ipcRenderer.invoke('save-pdf') });
