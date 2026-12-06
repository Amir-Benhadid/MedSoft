import { app, BrowserWindow, ipcMain, Menu, protocol, shell, dialog } from 'electron';
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { setupORPCServer } from './orpc/server.js';
import { closeDatabase } from './db/database.js';
import { log } from './lib/log.js';
import { DiagnosticSupport } from './lib/support-upload.js';
import { createSupportDialog } from './lib/support-dialog.js';
import pkg from 'electron-updater';
const { autoUpdater } = pkg;
const diagnosticDirectory = path.join(app.getPath('userData'), 'logs');
log.configureFileLogging(diagnosticDirectory, { appVersion: app.getVersion(), platform: process.platform });
process.on('uncaughtExceptionMonitor', () => log.error('app.uncaught-exception'));
const processStartedAt = log.start();
const diagnosticSupport = new DiagnosticSupport({ userDataDirectory: app.getPath('userData'), logsDirectory: diagnosticDirectory,
    appVersion: app.getVersion(), platform: process.platform });
const showSupportDialog = createSupportDialog(diagnosticSupport, options => dialog.showMessageBox(options));

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const isDevelopment = process.env.NODE_ENV === 'development';
const isLinuxCompatibilityMode = process.platform === 'linux' && process.env.MEDSOFT_LINUX_COMPAT === '1';

if (isLinuxCompatibilityMode) {
	app.disableHardwareAcceleration();
	app.commandLine.appendSwitch('disable-gpu');
	app.commandLine.appendSwitch('ozone-platform', 'wayland');
	app.commandLine.appendSwitch('xdg-portal-required-version', '999');
}

let loaderWindow: BrowserWindow | null = null;
let mainWindow: BrowserWindow | null = null;

// Register privileged schemes
protocol.registerSchemesAsPrivileged([
	{
		scheme: 'books',
		privileges: {
			standard: true,
			secure: true,
			supportFetchAPI: true,
			bypassCSP: true,
			corsEnabled: true,
			stream: true,
		},
	},
	{
		scheme: 'local-resource',
		privileges: {
			standard: true,
			secure: true,
			supportFetchAPI: true,
			bypassCSP: true,
			corsEnabled: true,
			stream: true,
		},
	},
]);

// Handle single instance lock
const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
	log.warn('app.single-instance', { state: 'already-running' });
	app.quit();
} else {
	app.on('second-instance', (event, commandLine, workingDirectory) => {
		log.info('app.single-instance', { state: 'focus-existing' });
		// Someone tried to run a second instance, we should focus our window.
		if (mainWindow) {
			if (mainWindow.isMinimized()) mainWindow.restore();
			mainWindow.focus();
		} else if (loaderWindow) {
			if (loaderWindow.isMinimized()) loaderWindow.restore();
			loaderWindow.focus();
		}
	});
}

const DEFAULT_WIDTH = 550;
const DEFAULT_HEIGHT = 550;
const LOADER_WIDTH = 600;
const LOADER_HEIGHT = 300;

function addZoomShortcuts(window: BrowserWindow) {
	window.webContents.on('before-input-event', (event, input) => {
		if (input.type === 'keyDown' && input.control && input.shift && input.key.toLowerCase() === 'd') {
			event.preventDefault();
			void showSupportDialog().catch(() => log.warn('diagnostics.dialog.failed'));
			return;
		}
		if (input.type === 'keyDown' && input.control && input.shift && input.key.toLowerCase() === 'l') {
			event.preventDefault();
			shell.openPath(diagnosticDirectory).then(error => {
				if (error) log.warn('diagnostics.open-folder.failed');
			}).catch(() => log.warn('diagnostics.open-folder.failed'));
			return;
		}
		if (input.type !== 'keyDown' || !input.control || input.alt || input.meta) return;

		const currentZoom = window.webContents.getZoomFactor();
		if (input.key === '0') {
			event.preventDefault();
			window.webContents.setZoomFactor(1);
		} else if (input.key === '-' || input.key === '_') {
			event.preventDefault();
			window.webContents.setZoomFactor(Math.max(0.5, currentZoom - 0.1));
		} else if (input.key === '+' || input.key === '=') {
			event.preventDefault();
			window.webContents.setZoomFactor(Math.min(3, currentZoom + 0.1));
		}
	});
}

/**
 * Creates a loader window that displays during app initialization or setup.
 * The loader window is frameless, transparent, and non-resizable.
 *
 * @param width - Width of the loader window in pixels
 * @param height - Height of the loader window in pixels
 */
function createLoaderWindow(width: number, height: number) {
	const startedAt = log.start();
	const preloadPath = path.join(__dirname, 'preload.js');

	loaderWindow = new BrowserWindow({
		width: width,
		height: height,
		minWidth: width,
		minHeight: height,
		resizable: false,
		backgroundColor: isLinuxCompatibilityMode ? '#f8fafc' : '#00000000',
		webPreferences: {
			nodeIntegration: false,
			contextIsolation: true,
			webSecurity: true,
			preload: preloadPath,
			allowRunningInsecureContent: false,
			experimentalFeatures: false,
		},
		titleBarStyle: isLinuxCompatibilityMode ? 'default' : 'hidden',
		autoHideMenuBar: true,
		show: isLinuxCompatibilityMode,
		frame: isLinuxCompatibilityMode,
		transparent: !isLinuxCompatibilityMode,
		center: true,
		hasShadow: true,
	});
	addZoomShortcuts(loaderWindow);

	if (isDevelopment) {
		const port = process.env.PORT || 3001;
		loaderWindow.loadURL(`http://127.0.0.1:${port}?window=loader`);
	} else {
		const htmlPath = path.join(__dirname, '../dist-react/index.html');
		loaderWindow.loadURL(`file://${htmlPath}?window=loader`);
	}

	loaderWindow.once('ready-to-show', () => {
		if (isLinuxCompatibilityMode) {
			loaderWindow?.focus();
			log.finish(200, 'Setup screen loaded', startedAt);
			return;
		}

		setTimeout(() => {
			loaderWindow?.show();
			log.finish(200, 'Setup screen opened', startedAt);
		}, 250);
	});

	loaderWindow.webContents.on('did-fail-load', (_event, errorCode) => {
		log.error('Setup screen failed to load', { code: errorCode });
	});
	loaderWindow.webContents.on('render-process-gone', (_event, details) => {
		log.error('Setup screen renderer stopped', { reason: details.reason });
	});
	loaderWindow.on('unresponsive', () => {
		log.error('Setup screen is unresponsive');
	});

	loaderWindow.webContents.on('will-navigate', (event, url) => {
		if (
			!url.startsWith('http://127.0.0.1:5173') &&
			!url.startsWith('http://localhost') &&
			!url.startsWith('file://')
		) {
			event.preventDefault();
			log.warn('navigation.blocked');
		}
	});

	loaderWindow.on('closed', () => {
		loaderWindow = null;
	});
}

/**
 * Creates the main application window.
 * The main window is resizable, frameless, and maximizes on first show.
 */
function createMainWindow() {
	if (mainWindow && !mainWindow.isDestroyed()) {
		mainWindow.focus();
		return;
	}

	const startedAt = log.start();
	const preloadPath = path.join(__dirname, 'preload.js');

	mainWindow = new BrowserWindow({
		width: 1200,
		height: 800,
		minWidth: 1000,
		minHeight: 700,
		resizable: true,
		backgroundColor: '#ffffff',
		webPreferences: {
			nodeIntegration: false,
			contextIsolation: true,
			webSecurity: true,
			preload: preloadPath,
			allowRunningInsecureContent: false,
			experimentalFeatures: false,
		},
		titleBarStyle: isLinuxCompatibilityMode ? 'default' : 'hidden',
		autoHideMenuBar: true,
		frame: isLinuxCompatibilityMode,
		show: isLinuxCompatibilityMode,
		center: true,
		hasShadow: true,
	});
	addZoomShortcuts(mainWindow);

	if (isDevelopment) {
		const port = process.env.PORT || 3001;
		mainWindow.loadURL(`http://127.0.0.1:${port}?window=main`);
		if (process.env.MEDSOFT_OPEN_DEVTOOLS === '1') {
			mainWindow.webContents.openDevTools();
		}
	} else {
		const htmlPath = path.join(__dirname, '../dist-react/index.html');
		mainWindow.loadURL(`file://${htmlPath}?window=main`);
	}

	mainWindow.once('ready-to-show', () => {
		if (isLinuxCompatibilityMode) {
			mainWindow?.maximize();
			mainWindow?.focus();
			log.finish(200, 'Main screen loaded', startedAt);
			return;
		}

		mainWindow?.maximize();
		mainWindow?.show();
		log.finish(200, 'Main screen opened', startedAt);
	});

	mainWindow.webContents.on('did-fail-load', (_event, errorCode) => {
		log.error('Main screen failed to load', { code: errorCode });
	});
	mainWindow.webContents.on('render-process-gone', (_event, details) => {
		log.error('Main screen renderer stopped', { reason: details.reason });
	});
	mainWindow.on('unresponsive', () => {
		log.error('Main screen is unresponsive');
	});
	mainWindow.on('closed', () => {
		mainWindow = null;
	});
}

const CONFIG_PATH = path.join(app.getPath('userData'), 'config.json');

let cachedConfig: any = null;
let configLoaded = false;
let configLoadPromise: Promise<any> | null = null;

/**
 * Loads the application configuration from disk.
 *
 * @param force - If true, bypasses cache and reloads from disk
 * @returns The configuration object, or null if not found or error occurred
 */
function loadConfig(force: boolean = false): Promise<any> {
	if (cachedConfig && !force) {
		return Promise.resolve(cachedConfig);
	}
	if (configLoaded && !force) return Promise.resolve(null);
	if (configLoadPromise && !force) return configLoadPromise;

	const startedAt = log.start();
	configLoadPromise = (async () => {
		try {
			const data = await fs.readFile(CONFIG_PATH, 'utf-8');
			const config = JSON.parse(data);
			cachedConfig = config;
			configLoaded = true;
			log.finish(200, 'Configuration loaded', startedAt);
			return config;
		} catch (error) {
			configLoaded = true;
			const code = (error as NodeJS.ErrnoException).code;
			if (code === 'ENOENT') {
				log.debug('config.load', { state: 'missing' });
			} else {
				log.finish(500, 'config.load', startedAt, { code: code || 'unknown' });
			}
			return null;
		}
	})().finally(() => {
		configLoadPromise = null;
	});

	return configLoadPromise;
}

/**
 * Saves the application configuration to disk.
 *
 * @param config - The configuration object to save
 */
async function saveConfig(config: any) {
	cachedConfig = config;
	configLoaded = true;
	await fs.writeFile(CONFIG_PATH, JSON.stringify(config, null, 2), 'utf-8');
}

/**
 * Validates the current application setup.
 * Checks if a valid configuration exists and confirms database accessibility for host mode.
 *
 * @param config - The configuration to validate
 * @returns Promise resolving to true if set up, false otherwise
 */
async function validateSetup(config: any): Promise<boolean> {
	if (!config) return false;
	if (config.serverMode === 'client') return true;
	if (!config.dbPath) return false;

	try {
		await fs.access(config.dbPath);
		return true;
	} catch (error) {
		log.warn('setup.validate', { reason: 'database-unavailable' });
		return false;
	}
}

/**
 * Sets up all IPC (Inter-Process Communication) handlers for communication
 * between the main process and renderer processes.
 * Handles app configuration, window management, file operations, and network discovery.
 */
function setupIPC() {
	ipcMain.handle('app:getVersion', () => app.getVersion());
	ipcMain.handle('app:getName', () => app.getName());

	ipcMain.handle('app:checkSetup', async () => {
		const config = await loadConfig();
		const isSetup = await validateSetup(config);
		return {
			isSetup: isSetup,
			config: config || {},
		};
	});

	ipcMain.handle('app:saveSetup', async (event, config: any) => {
		log.info('setup.save');

		if (config.logoPath) {
			try {
				const basePath = (config.serverMode === 'host' && config.dbPath)
					? config.dbPath
					: app.getPath('userData');

				const assetsDir = path.join(basePath, 'assets');
				await fs.mkdir(assetsDir, { recursive: true });

				const ext = path.extname(config.logoPath);
				const fileName = `logo${ext}`;
				const destPath = path.join(assetsDir, fileName);

				if (path.resolve(config.logoPath) !== path.resolve(destPath)) {
					log.debug('setup.logo.copy');
					await fs.copyFile(config.logoPath, destPath);
					config.logoPath = destPath;
				}
			} catch (e) {
				log.error('setup.logo.copy');
			}
		}

		const syncParams = {
			enabled: config.enableSupabaseSync,
			url: config.supabaseUrl,
			key: config.supabaseKey
		};

		delete config.enableSupabaseSync;
		delete config.supabaseUrl;
		delete config.supabaseKey;

		await saveConfig(config);

		try {
			const { closeDatabase, getDatabase } = await import('./db/database.js');
			closeDatabase();

			if (config.serverMode !== 'client') {
				getDatabase();
			}
		} catch (e) {
			log.error('database.reinitialize');
		}

		if (syncParams.enabled && syncParams.url && syncParams.key) {
			try {
				const { syncFromSupabase } = await import('./services/supabaseSync.js');
				const syncStartedAt = log.start();
				const result = await syncFromSupabase(syncParams.url, syncParams.key);
				log.finish(200, 'supabase.sync', syncStartedAt, { success: result.success });
			} catch (error) {
				log.error('supabase.sync');
			}
		}

		return true;
	});

	ipcMain.handle('app:launchMainWindow', () => {
		log.info('window.main.open');
		createMainWindow();
		if (loaderWindow) {
			loaderWindow.close();
			loaderWindow = null;
		}
	});

	ipcMain.handle('dialog:selectDirectory', async (event) => {
		const win = BrowserWindow.fromWebContents(event.sender);
		const result = await import('electron').then(({ dialog }) =>
			dialog.showOpenDialog(win!, {
				properties: ['openDirectory', 'createDirectory'],
			})
		);

		if (result.canceled || result.filePaths.length === 0) {
			return null;
		}
		return result.filePaths[0];
	});

	ipcMain.handle('dialog:selectFile', async (event, filters = []) => {
		const win = BrowserWindow.fromWebContents(event.sender);
		const result = await import('electron').then(({ dialog }) =>
			dialog.showOpenDialog(win!, {
				properties: ['openFile'],
				filters: filters,
			})
		);

		if (result.canceled || result.filePaths.length === 0) {
			return null;
		}
		return result.filePaths[0];
	});

	ipcMain.handle('dev:openDevTools', (event) => {
		const win = BrowserWindow.fromWebContents(event.sender);
		if (win && isDevelopment) {
			win.webContents.openDevTools();
		}
	});

	ipcMain.handle('dev:reload', (event) => {
		const win = BrowserWindow.fromWebContents(event.sender);
		if (win && isDevelopment) {
			win.reload();
		}
	});

	ipcMain.handle('window:maximize', (event) => {
		const win = BrowserWindow.fromWebContents(event.sender);
		if (win) {
			win.setResizable(true);
			if (!win.isMaximized()) {
				win.maximize();
			}
		}
	});

	ipcMain.handle('window:close', () => {
		app.quit();
	});

	ipcMain.handle('csv:readFile', async (event, filename: string) => {
		try {
			const appPath = app.getAppPath();
			const filePath = path.join(appPath, filename);
			const content = await fs.readFile(filePath, 'utf-8');
			return content;
		} catch (error) {
			log.debug('csv.read', { source: 'app-path-failed' });
			try {
				const fallbackPath = path.join(process.cwd(), filename);
				const content = await fs.readFile(fallbackPath, 'utf-8');
				log.info('csv.read', { source: 'fallback' });
				return content;
			} catch (fallbackError) {
				log.error('csv.read');
				throw fallbackError;
			}
		}
	});

	ipcMain.handle(
		'csv:writeFile',
		async (event, filename: string, content: string) => {
			try {
				const appPath = app.getAppPath();
				const filePath = path.join(appPath, filename);
				await fs.mkdir(path.dirname(filePath), { recursive: true });
				await fs.writeFile(filePath, content, 'utf-8');
				return true;
			} catch (error) {
				log.debug('csv.write', { source: 'app-path-failed' });
				try {
					const fallbackPath = path.join(process.cwd(), filename);
					await fs.mkdir(path.dirname(fallbackPath), { recursive: true });
					await fs.writeFile(fallbackPath, content, 'utf-8');
					log.info('csv.write', { source: 'fallback' });
					return true;
				} catch (fallbackError) {
					log.error('csv.write');
					throw fallbackError;
				}
			}
		}
	);

	ipcMain.handle('app:copyLogo', async (event, sourcePath: string) => {
		try {
			if (!sourcePath) return null;

			const config = await loadConfig();
			const basePath = (config && config.dbPath) ? config.dbPath : app.getPath('userData');

			const assetsDir = path.join(basePath, 'assets');
			await fs.mkdir(assetsDir, { recursive: true });

			const ext = path.extname(sourcePath);
			const fileName = `logo${ext}`;
			const destPath = path.join(assetsDir, fileName);

			await fs.copyFile(sourcePath, destPath);

			return destPath;
		} catch (error) {
			log.error('logo.copy');
			return null;
		}
	});

	let sharedScanner: any = null;
	let scanPromise: Promise<any> | null = null;

	ipcMain.handle('network:scan', async () => {
		if (scanPromise) {
			log.debug('network.scan', { state: 'in-progress' });
			return scanPromise;
		}

		const { ServiceScanner } = await import('./utils/discovery.js');
		if (!sharedScanner) {
			sharedScanner = new ServiceScanner();
		}

		const startedAt = log.start();
		scanPromise = new Promise((resolve) => {
			sharedScanner.start();

			setTimeout(() => {
				const results = sharedScanner.getServices();
				sharedScanner.stop();
				log.finish(200, 'network.scan', startedAt, { services: results.length });
				scanPromise = null;
				resolve(results);
			}, 5000);
		});

		return scanPromise;
	});

	ipcMain.handle('app:factoryReset', async () => {
		log.warn('app.reset');

		try {
			const config = await loadConfig();

			// 1. Close Database
			try {
				const { closeDatabase } = await import('./db/database.js');
				closeDatabase();
			} catch (e) {
				log.error('database.close');
			}

			// 2. Delete Database File(s)
			if (config && config.dbPath) {
				try {
					await fs.rm(config.dbPath, { recursive: true, force: true });
				} catch (e) {
					log.error('database.delete');
				}
			}

			// 3. Delete Config
			try {
				await fs.unlink(CONFIG_PATH);
			} catch (e) {
				log.error('config.delete');
			}

			// 4. Relaunch
			log.info('app.relaunch');
			app.relaunch();
			app.exit(0);

			return true;
		} catch (error) {
			log.error('app.reset');
			throw error;
		}
	});

	ipcMain.handle('app:seedMedicines', async () => {
		const { seedMedicinesFromSupabase } = await import('./services/supabaseSync.js');
		return seedMedicinesFromSupabase();
	});

	ipcMain.handle('app:seedLentilleConversion', async () => {
		const { getDatabase, seedLentilleConversion } = await import('./db/database.js');
		const db = getDatabase();
		return seedLentilleConversion(db);
	});

	ipcMain.handle('network:getServerIP', async () => {
		const { getLocalIP } = await import('./utils/discovery.js');
		return getLocalIP();
	});

	if (isDevelopment) return;

	loadConfig().then(async (config) => {
		const isSetup = await validateSetup(config);
		if (isSetup && config && config.serverMode !== 'client') {
			const { ElectronServerManager } = await import('./serverManager.js');
			const manager = ElectronServerManager.getInstance();
			const businessName = config.businessName || 'Cabinet Medical';

			const startedAt = log.start();
			const result = await manager.startServer(businessName);
			log.finish(result.success ? 200 : 500, 'Host server started', startedAt, { port: result.port });
		}
	});
}

/**
 * Sets up the auto-updater to check for updates and notify the user.
 */
function setupAutoUpdater() {
	// Check for updates and notify
	// This will download the update in the background and notify when ready
	autoUpdater.checkForUpdatesAndNotify();

	// IPC handlers for manual update checks if needed
	ipcMain.handle('app:checkForUpdates', () => {
		log.info('updater.check');
		return autoUpdater.checkForUpdates();
	});

	ipcMain.handle('app:quitAndInstall', () => {
		log.info('updater.install');
		autoUpdater.quitAndInstall();
	});

	autoUpdater.on('checking-for-update', () => {
		log.debug('updater.check');
	});

	autoUpdater.on('update-available', (info) => {
		log.info('updater.available', { version: info.version });
		mainWindow?.webContents.send('update-available', info);
	});

	autoUpdater.on('update-not-available', (info) => {
		log.debug('updater.not-available', { version: info.version });
		mainWindow?.webContents.send('update-not-available', info);
	});

	autoUpdater.on('error', (err) => {
		log.error('updater.check', { message: err.message });
		mainWindow?.webContents.send('update-error', err);
	});

	autoUpdater.on('download-progress', (progressObj) => {
		mainWindow?.webContents.send('download-progress', progressObj);
	});

	autoUpdater.on('update-downloaded', (info) => {
		log.info('updater.downloaded', { version: info.version });
		mainWindow?.webContents.send('update-downloaded', info);
	});


}

app.whenReady().then(async () => {
	Menu.setApplicationMenu(Menu.buildFromTemplate([
		...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
		{ label: 'Aide', submenu: [
			{ label: 'Envoyer un diagnostic…', click: () => { void showSupportDialog().catch(() => log.warn('diagnostics.dialog.failed')); } },
			{ label: 'Ouvrir les journaux', click: () => { void shell.openPath(diagnosticDirectory).catch(() => log.warn('diagnostics.open-folder.failed')); } },
		] },
	]));
	diagnosticSupport.startRetries();

	try {
		const cachePath = path.join(app.getPath('userData'), 'Cache');
		fs.mkdir(cachePath, { recursive: true }).catch(() => {
		});
	} catch (error) {
		log.warn('cache.configure');
	}

	setupIPC();
	if (app.isPackaged) setupAutoUpdater();
	setupORPCServer();
	log.finish(200, 'MedSoft started', processStartedAt, {
		mode: isDevelopment ? 'development' : 'production',
		platform: process.platform,
		electron: process.versions.electron,
	});

	const { net } = await import('electron');

	/**
	 * Determines the MIME type based on file extension.
	 *
	 * @param filePath - The file path to analyze
	 * @returns The MIME type string
	 */
	const getMimeType = (filePath: string) => {
		const ext = path.extname(filePath).toLowerCase();
		switch (ext) {
			case '.pdf': return 'application/pdf';
			case '.png': return 'image/png';
			case '.jpg':
			case '.jpeg': return 'image/jpeg';
			case '.gif': return 'image/gif';
			case '.svg': return 'image/svg+xml';
			case '.html': return 'text/html';
			case '.css': return 'text/css';
			case '.js': return 'text/javascript';
			case '.json': return 'application/json';
			default: return 'application/octet-stream';
		}
	};

	/**
	 * Handles requests to the 'books://' custom protocol.
	 * Serves PDF files from the books directory, supporting both absolute and relative paths.
	 */
	protocol.handle('books', async (request) => {
		try {
			let urlStr = request.url.replace(/^books:\/\//, '');

			const queryIndex = urlStr.indexOf('?');
			if (queryIndex !== -1) {
				urlStr = urlStr.substring(0, queryIndex);
			}

			while (urlStr.endsWith('/')) {
				urlStr = urlStr.slice(0, -1);
			}

			const decodedPath = decodeURIComponent(urlStr);

			const config = await loadConfig();
			const basePath = (config && config.dbPath) ? config.dbPath : app.getPath('userData');
			const booksDir = path.join(basePath, 'books');

			let filePath;

			let potentialAbsolutePath = decodedPath;
			if (process.platform === 'win32') {
				if (potentialAbsolutePath.startsWith('/')) {
					potentialAbsolutePath = potentialAbsolutePath.slice(1);
				}
				if (/^[a-zA-Z]\//.test(potentialAbsolutePath)) {
					potentialAbsolutePath = `${potentialAbsolutePath[0]}:/${potentialAbsolutePath.slice(2)}`;
				}
			}

			if (path.isAbsolute(potentialAbsolutePath)) {
				try {
					await fs.access(potentialAbsolutePath);
					filePath = potentialAbsolutePath;
					log.debug('books.resolve', { type: 'absolute' });
				} catch {
					filePath = path.join(booksDir, decodedPath);
					log.debug('books.resolve', { type: 'relative' });
				}
			} else {
				filePath = path.join(booksDir, decodedPath);
			}

			log.debug('books.serve');

			const buffer = await fs.readFile(filePath);
			return new Response(buffer, {
				headers: {
					'Content-Type': 'application/pdf',
					'Access-Control-Allow-Origin': '*'
				}
			});
		} catch (error) {
			log.warn('books.serve', { status: 'not-found' });
			return new Response('Not Found', { status: 404 });
		}
	});
	/**
	 * Handles requests to the 'local-resource://' custom protocol.
	 * Serves local files with proper MIME types, handling Windows path quirks.
	 */
	protocol.handle('local-resource', async (request) => {
		const url = request.url;
		const rawPath = url.replace(/^local-resource:\/\//, '');
		const decodedPath = decodeURIComponent(rawPath);

		try {
			let cleanPath = decodedPath;

			if (process.platform === 'win32') {
				if (cleanPath.startsWith('/')) {
					cleanPath = cleanPath.slice(1);
				}

				if (/^[a-zA-Z]\//.test(cleanPath)) {
					cleanPath = `${cleanPath[0]}:/${cleanPath.slice(2)}`;
				}
			}

			let finalPath;
			if (path.isAbsolute(cleanPath)) {
				finalPath = cleanPath;
			} else {
				const userDataPath = app.getPath('userData');
				finalPath = path.join(userDataPath, cleanPath);
			}

			const buffer = await fs.readFile(finalPath);
			const mimeType = getMimeType(finalPath);

			return new Response(buffer, {
				headers: {
					'Content-Type': mimeType,
					'Access-Control-Allow-Origin': '*'
				}
			});

		} catch (error) {
			log.warn('local-resource.serve', { status: 'not-found' });
			return new Response('Not Found', { status: 404 });
		}
	});

	const config = await loadConfig();
	const isSetup = await validateSetup(config);

	if (isDevelopment) {
		createMainWindow();
		return;
	}

	const width = isSetup ? LOADER_WIDTH : DEFAULT_WIDTH;
	const height = isSetup ? LOADER_HEIGHT : DEFAULT_HEIGHT;

	createLoaderWindow(width, height);
});

app.on('before-quit', () => {
	diagnosticSupport.stopRetries();
	log.info('app.quit');
	closeDatabase();
});

app.on('window-all-closed', () => {
	log.debug('window.all-closed');
	if (process.platform !== 'darwin') {
		app.quit();
	}
});

app.on('activate', async () => {
	log.debug('app.activate');
	if (loaderWindow === null && mainWindow === null) {
		const config = await loadConfig();
		const isSetup = await validateSetup(config);

		if (isDevelopment) {
			createMainWindow();
			return;
		}

		const width = isSetup ? LOADER_WIDTH : DEFAULT_WIDTH;
		const height = isSetup ? LOADER_HEIGHT : DEFAULT_HEIGHT;
		createLoaderWindow(width, height);
	}
});
app.on(
	'certificate-error',
	(
		event: any,
		webContents: any,
		url: string,
		error: string,
		certificate: any,
		callback: (isTrusted: boolean) => void
	) => {
		if (isDevelopment && url.startsWith('http://localhost')) {
			event.preventDefault();
			callback(true);
		} else {
			callback(false);
		}
	}
);

/**
 * Handles new window creation requests, allowing only safe internal windows
 * (PDF blobs, localhost, book viewer) and blocking external URLs for security.
 */
app.on('web-contents-created', (event: any, contents: any) => {
	contents.setWindowOpenHandler(({ url }: { url: string }) => {
		if (url.startsWith('blob:')) {
			return {
				action: 'allow',
				overrideBrowserWindowOptions: {
					width: 1000,
					height: 800,
					webPreferences: {
						nodeIntegration: false,
						contextIsolation: true,
						webSecurity: true,
					},
				},
			};
		}

		if (
			url.startsWith('http://localhost') ||
			url.startsWith('https://localhost')
		) {
			return {
				action: 'allow',
				overrideBrowserWindowOptions: {
					width: 1000,
					height: 800,
					webPreferences: {
						nodeIntegration: false,
						contextIsolation: true,
						webSecurity: true,
					},
				},
			};
		}

		if (url.includes('/book-viewer')) {
			return {
				action: 'allow',
				overrideBrowserWindowOptions: {
					width: 1200,
					height: 900,
					autoHideMenuBar: true,
					webPreferences: {
						nodeIntegration: false,
						contextIsolation: true,
						webSecurity: true,
						preload: path.join(__dirname, 'preload.js'),
					},
				},
			};
		}

		log.warn('window.open.blocked');
		return { action: 'deny' };
	});
});
