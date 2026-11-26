'use strict';

/**
 * runtime downloads. Browser and application dependencies are injected
 * by app.js; importing this module does not start the application.
 * @param {object} dependencies
 * @returns {object}
 */
function createRuntimeDownloads(dependencies) {
    async function downloadLastReceived(module, fallbackName, receipt) {
        let filename = fallbackName || 'download.bin';
        try {
            const lastPath = module.FS.readFile('/last_recv_path.txt', { encoding: 'utf8' }).trim();
            if (lastPath) {
                filename = lastPath.split('/').pop();
                let data = module.FS.readFile(lastPath);
                const converted = await dependencies.convertReceivedPythonFile(filename, data);
                if (converted) {
                    filename = converted.filename;
                    data = converted.data;
                }
                dependencies.triggerDownload(filename, data, receipt);
                module.FS.unlink(lastPath);
                return;
            }
        } catch (err) {
            dependencies.console.warn(err);
        }
        dependencies.log('No received file found to download.');
    }

    function triggerDownload(filename, data, receipt) {
        const blob = new dependencies.Blob([data], { type: 'application/octet-stream' });
        const link = dependencies.document.createElement('a');
        const url = dependencies.URL.createObjectURL(blob);
        link.href = url;
        link.download = filename;
        dependencies.document.body.appendChild(link);
        link.click();
        link.remove();
        dependencies.setTimeout(() => dependencies.URL.revokeObjectURL(url), 0);
        receipt?.record(blob.size);
    }

    function saveSharpDownload(result, backend, receipt) {
        if (!dependencies.state.connected || dependencies.state.sharpBackend !== backend) return;
        dependencies.triggerDownload(result.filename, result.data, receipt);
    }

    async function downloadDebugLog() {
        dependencies.setButtonLoading(dependencies.els.btnDownloadDebugLog, true);
        let message = 'debug_log_unavailable';
        try {
            const module = dependencies.state.module;
            let debugLog = null;
            if (module) {
                // Queue behind transfers; never interrupt or reopen a cable to log it.
                const path = !dependencies.getModuleCallState(module).dead
                    ? await dependencies.ccallAsync(module, 'get_debug_log_path', 'string', [], []) : '';
                debugLog = dependencies.readDebugLog(module, path);
            }
            debugLog ||= dependencies.state.lastDebugLog;
            if (debugLog) {
                dependencies.state.lastDebugLog = debugLog;
                dependencies.triggerDownload(debugLog.name, debugLog.data);
                message = 'debug_log_downloaded';
            }
        } catch (error) {
            message = 'debug_log_failed';
            dependencies.logError(error, dependencies.t(message));
        } finally {
            dependencies.setTextContent(dependencies.els.debugLogStatus, dependencies.t(message));
            dependencies.els.debugLogStatus?.classList.remove('hidden');
            dependencies.setButtonLoading(dependencies.els.btnDownloadDebugLog, false);
        }
    }

    return {
        downloadDebugLog, downloadLastReceived, triggerDownload, saveSharpDownload };
}

module.exports = { createRuntimeDownloads };
