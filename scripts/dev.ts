import { spawn } from 'child_process';
import readline from 'readline';

const isLinux = process.platform === 'linux';
const environment = {
	...process.env,
	...(isLinux
		? {
			MEDSOFT_LINUX_COMPAT: '1',
			GTK_USE_PORTAL: '0',
			GDK_SCALE: '1',
			MEDSOFT_LOG_COLOR: '1',
		}
		: {}),
};

const ignoredLinuxOutput = [
	/^Fontconfig warning:/,
	/^\d{1,2}:\d{2}:\d{2} (AM|PM) - (Starting compilation in watch mode\.\.\.|Found 0 errors\. Watching for file changes\.)$/,
	/^\$ /,
	/^  VITE v/,
	/^  ➜ /,
	/gbm_pixmap_wayland/,
	/intel: the execbuf/,
	/gpu_process_host/,
	/command_buffer_proxy/,
	/wayland_event_watcher/,
	/wl_shm_pool/,
	/x11_software_bitmap_presenter/,
	/network_service_instance_impl/,
	/zygote_communication_linux/,
	/^→ \[200\] app\.quit$/,
];

let lastApplicationStartedAt = 0;

function shouldPrint(line: string) {
	const plainLine = line.replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '');
	if (!isLinux || !plainLine.trim()) return !isLinux || Boolean(plainLine.trim());
	if (plainLine.startsWith('→ [200] MedSoft started')) {
		const now = Date.now();
		if (now - lastApplicationStartedAt < 10_000) return false;
		lastApplicationStartedAt = now;
	}
	return !ignoredLinuxOutput.some((pattern) => pattern.test(plainLine));
}

function run(args: string[], filterOutput = false) {
	return new Promise<number>((resolve) => {
		const child = spawn('pnpm', args, {
			env: environment,
			stdio: filterOutput ? ['inherit', 'pipe', 'pipe'] : 'inherit',
			shell: process.platform === 'win32',
		});

		if (filterOutput) {
			for (const stream of [child.stdout, child.stderr]) {
				if (!stream) continue;
				readline.createInterface({ input: stream }).on('line', (line) => {
					if (shouldPrint(line)) console.log(line);
				});
			}
		}

		child.on('exit', (code) => resolve(code ?? 1));
	});
}

const cleanExitCode = await run(['run', 'clean']);
if (cleanExitCode !== 0) process.exit(cleanExitCode);

process.exit(await run(['run', 'dev:start'], isLinux));
