'use strict';

// TI's native command signatures live here. Workflows choose when to run
// commands and own permissions, progress labels, and user-facing decisions.
function createTiBackend(dependencies) {
    const callNumber = (module, name, types, args, options) =>
        dependencies.ccallAsync(module, name, 'number', types, args, options);

    function getFolderWirePath(entry) {
        if (entry.name_hex == null) return null;
        if (!entry.folder) return entry.name_hex;
        return entry.folder_hex == null ? null : `${entry.folder_hex}2f${entry.name_hex}`;
    }

    return {
        getFolderWirePath,
        getFeatures(module, handle, options) {
            return callNumber(module, 'calc_features', ['number'], [handle], options);
        },
        isReady(module, handle, options) {
            return callNumber(module, 'is_ready', ['number'], [handle], options);
        },
        getDeviceInfo(module, handle, options) {
            return dependencies.ccallAsync(module, 'calc_get_info_string', 'string', ['number'], [handle], options);
        },
        getClock(module, handle, options) {
            return dependencies.ccallAsync(module, 'calc_get_clock_json', 'string', ['number'], [handle], options);
        },
        syncClock(module, handle, offsetMinutes, options) {
            return callNumber(module, 'calc_sync_clock', ['number', 'number'], [handle, offsetMinutes], options);
        },
        readDirectory(module, handle, { folder, stream = false, ...options }) {
            const path = '/dirlist.json';
            return dependencies.runWasmOperation(module, async call => {
                const result = folder
                    ? await call('calc_nspire_folder_dirlist_json', 'number', ['number', 'string', 'string'],
                        [handle, folder.folderPath || folder.name, getFolderWirePath(folder)], options)
                    : await call('calc_dirlist_json', 'number', ['number', 'string', 'number'],
                        [handle, path, Number(stream)], options);
                const listing = result === 0 ? JSON.parse(module.FS.readFile(path, { encoding: 'utf8' })) : null;
                return { result, listing };
            });
        },
        createFolder(module, handle, path, options) {
            return callNumber(module, 'calc_new_folder', ['number', 'string'], [handle, path], options);
        },
        renameEntry(module, handle, entry, name, options) {
            const folder = entry.folder || '';
            return callNumber(module, 'calc_rename_var',
                ['number', 'string', 'string', 'number', 'string', 'string', 'number', 'string', 'string'],
                [handle, folder, entry.name || '', entry.type, folder, name, entry.type, entry.folder_hex, entry.name_hex], options);
        },
        deleteEntry(module, handle, entry, options) {
            return entry.isFolder
                ? callNumber(module, 'calc_del_folder', ['number', 'string', 'string'],
                    [handle, entry.folderPath || entry.name, getFolderWirePath(entry)], options)
                : callNumber(module, 'calc_del_var', ['number', 'string', 'string', 'number', 'string', 'string'],
                    [handle, entry.folder, entry.name, entry.type, entry.folder_hex, entry.name_hex], options);
        },
        changeAttributes(module, handle, entry, attr, options) {
            return callNumber(module, 'calc_change_attr',
                ['number', 'string', 'string', 'number', 'number', 'string', 'string'],
                [handle, entry.folder, entry.name, entry.type, attr, entry.folder_hex, entry.name_hex], options);
        },
        sendFile(module, handle, path, { entryIndex, containerKind = 0, folder, location, deferEot }, options) {
            return Number.isInteger(entryIndex)
                ? callNumber(module, 'send_file_entry_custom',
                    ['number', 'string', 'number', 'number', 'string', 'number', 'number'],
                    [handle, path, entryIndex, containerKind, folder, location, Number(deferEot)], options)
                : callNumber(module, 'send_file_custom', ['number', 'string', 'string', 'number', 'number'],
                    [handle, path, folder, location, Number(deferEot)], options);
        },
        finishVariableSend(module, handle, options) {
            return callNumber(module, 'finish_var_send', ['number'], [handle], options);
        },
        // Receive callers provide the native call scoped to their MEMFS transaction.
        receiveVariable(call, handle, entry, directory, options) {
            return call('calc_recv_var', 'number', ['number', 'string', 'string', 'number', 'string', 'string', 'string'],
                [handle, entry.folder || '', entry.name, entry.type, directory, entry.folder_hex ?? null, entry.name_hex ?? null], options);
        },
        receiveApplication(call, handle, entry, directory, options) {
            return call('calc_recv_app', 'number', ['number', 'string', 'number', 'string', 'string'],
                [handle, entry.name, entry.type, directory, entry.name_hex ?? null], options);
        },
        receiveVariables(module, handle, directory, options) {
            return callNumber(module, 'calc_recv_var_ns', ['number', 'string'], [handle, directory], options);
        },
        getBackupExtension(module) {
            return module.ccall('get_backup_ext', 'string', [], []);
        },
        receiveBackup(module, handle, path, options) {
            return callNumber(module, 'calc_recv_backup', ['number', 'string'], [handle, path], options);
        },
        receiveTiGroup(module, handle, path, mode, options) {
            return callNumber(module, 'calc_recv_tigroup', ['number', 'string', 'number'], [handle, path, mode], options);
        },
        parseBackupDirectory(module, backupPath, jsonPath) {
            return callNumber(module, 'calc_backup_dirlist_json', ['string', 'string'], [backupPath, jsonPath]);
        },
        receiveOs(module, handle, path, options) {
            return callNumber(module, 'calc_recv_os', ['number', 'string'], [handle, path], options);
        },
        startRomDump(module, handle, options) {
            return callNumber(module, 'calc_dump_rom_1', ['number'], [handle], options);
        },
        receiveRomDump(module, handle, path, options) {
            return callNumber(module, 'calc_dump_rom_2', ['number', 'number', 'string'], [handle, 0, path], options);
        },
        supportsLeavingExamMode(module) {
            return module.ccall('calc_leave_exam_mode_supported', 'number', [], []) !== 0;
        },
        leaveExamMode(module, handle, options) {
            return callNumber(module, 'calc_leave_exam_mode', ['number'], [handle], options);
        },
        screenshot(module, handle, options) {
            return callNumber(module, 'calc_screenshot', ['number'], [handle], options);
        },
        updateLiveScreen(module, handle, action, options) {
            return callNumber(module, `nspire_live_screen_${action}`, ['number'], [handle], options);
        },
        sendKey(module, handle, key, options) {
            return callNumber(module, 'calc_send_key', ['number', 'number'], [handle, key], options);
        }
    };
}

// A receive includes consuming the native result marker. Keeping both inside
// one runtime operation prevents another receive from replacing the marker.
function createTiFileBackend(deps) {
    const { initModule, authorizeDevice, ensureHandle, runOperation,
        formatErrorResult, idleTimeout } = deps;
    async function prepare() {
        await authorizeDevice();
        return { module: await initModule(), handle: await ensureHandle() };
    }
    return {
        family: 'ti',
        async receiveEntry(entry) {
            const { module, handle } = await prepare();
            return runOperation(module, async (call, operation) => {
                if (!module.FS.analyzePath('/downloads').exists) module.FS.mkdir('/downloads');
                try { module.FS.unlink('/last_recv_path.txt'); } catch { /* No previous result marker. */ }
                const options = { timeoutMs: deps.getVariableReceiveTimeout?.(entry) ?? idleTimeout, useProgress: true,
                    progressLabel: `Receiving ${entry.name}` };
                const result = entry.kind === 'app'
                    ? await deps.tiBackend.receiveApplication(call, handle, entry, '/downloads', options)
                    : await deps.tiBackend.receiveVariable(call, handle, entry, '/downloads', options);
                operation.assertCurrent();
                if (result !== 0) throw new Error(formatErrorResult(module, result));
                const path = module.FS.readFile('/last_recv_path.txt', { encoding: 'utf8' }).trim();
                if (!path) throw new Error('No received file found to download.');
                try {
                    return { filename: path.split('/').pop(), data: module.FS.readFile(path).slice() };
                } finally {
                    try { module.FS.unlink(path); } catch { /* Best-effort result cleanup. */ }
                    try { module.FS.unlink('/last_recv_path.txt'); } catch { /* Best-effort marker cleanup. */ }
                }
            });
        },
        async removeEntries(entries) {
            const { module, handle } = await prepare();
            await deps.deleteEntriesWithSession(module, handle, entries);
            return null;
        }
    };
}

module.exports = { createTiBackend, createTiFileBackend };
