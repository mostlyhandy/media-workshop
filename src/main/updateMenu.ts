import { dialog, Menu, MenuItem, shell } from 'electron';
import { externalBuild } from './mediaProfile';
import { version } from '../../package.json';
import { checkForUpdates, releasesPage } from './updates';

export function installUpdateMenu() {
  if (process.platform !== 'darwin') return;
  const menu = Menu.getApplicationMenu() ?? Menu.buildFromTemplate([
    { role: 'appMenu' }, { role: 'fileMenu' }, { role: 'editMenu' },
    { role: 'viewMenu' }, { role: 'windowMenu' }, { role: 'help' },
  ]);
  const application = menu.items[0]?.submenu;
  if (!application) return;
  const item = new MenuItem({
    id: 'workshop-updates', label: 'Check for Updates…',
    async click() {
      if (!item.enabled) return;
      item.enabled = false;
      try {
        const result = await checkForUpdates(version, globalThis.fetch, externalBuild).catch(() => undefined);
        const available = result?.status === 'available';
        const message = !result ? 'Couldn’t reach GitHub'
          : available ? 'Media Workshop ' + result.version + ' is available'
          : result.status === 'empty' ? 'No Mac downloads published yet' : 'You’re up to date';
        const detail = (externalBuild ? 'External edition ' : 'Installed version ') + version + '. ' + (!result ? 'Try again later or check the releases page.'
          : available ? 'Review compatibility and finish active jobs before replacing the app.'
          : 'Updates are checked and installed manually.');
        const { response } = await dialog.showMessageBox({
          type: 'info', message, detail, buttons: ['Close', 'View releases on GitHub'], cancelId: 0, defaultId: 0,
        });
        if (response === 1) await shell.openExternal(available ? result.url : releasesPage);
      } catch {
        dialog.showErrorBox('Couldn’t open updates', 'Visit ' + releasesPage + ' in your browser.');
      } finally {
        item.enabled = true;
      }
    },
  });
  application.insert(1, item);
  Menu.setApplicationMenu(menu);
}
