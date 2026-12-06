/**
 * oRPC Client Setup
 * Creates a linked client that chooses between IPC and HTTP transport based on config
 */

import { createORPCClient } from '@orpc/client';
import { createIPCTransport } from './ipc-transport';
import type { AppClient } from '../../../electron/orpc/router';

// We need a transport that can dynamically switch or determine mode at start
// Since this is a client-side file, we can check the window.electronAPI.checkSetup() result
// or assume we are in the right mode if the app is loaded.

// HOWEVER: ClientLink is an object with a `call` method, not a function.
const lazyLink = {
    call: async (path: readonly string[], input: unknown, context: any) => {
        // 1. Get Config (Cached or fresh)
        // We assume checkSetup is fast enough or we could cache it in a variable outside
        const { config } = await window.electronAPI.checkSetup();

        // 2. Decide Transport
        if (config.serverMode === 'client' && config.serverIP) {
            // HTTP Transport
            const procedure = path.join('.');
            const url = `http://${config.serverIP}:${config.serverPort || 3001}/api/rpc`;

            // Manual fetch implementation for ORPC
            const response = await fetch(url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ procedure, input }),
                ...context // Pass context if needed, though fetch opt are specific
            });

            let json: { data?: unknown; error?: { message?: string } };
            try {
                json = await response.json();
            } catch {
                throw new Error(response.ok ? 'Invalid RPC response' : `RPC Error: ${response.statusText}`);
            }
            // The embedded server returns executor errors in an HTTP-200 envelope.
            if (!response.ok || json?.error) {
                throw new Error(json?.error?.message || `RPC Error: ${response.statusText}`);
            }
            if (!json || typeof json !== 'object' || !('data' in json)) {
                throw new Error('Invalid RPC response');
            }
            return json.data; // RPC wrapper returns { data: ... }
        } else {
            // IPC Transport (Default for Host)
            const ipcLink = createIPCTransport();
            return ipcLink.call(path, input, context);
        }
    }
};

// Create the typed oRPC client using the lazy link
export const orpcClient = createORPCClient<AppClient>(lazyLink);
