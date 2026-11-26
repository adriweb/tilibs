'use strict';

function createCasioFlashBackend(dependencies) {
    async function listCasioFlashFiles(directory, folder = '', entries = []) {
        for await (const handle of directory.values()) {
            if (handle.name.startsWith('.')) continue;
            const isFolder = handle.kind === 'directory';
            if (isFolder && !folder
                && /^(?:System Volume Information|\$RECYCLE\.BIN|RECYCLER|RECYCLED)$/i.test(handle.name)) continue;
            if (!isFolder && /^(?:desktop\.ini|Thumbs\.db|\.DS_Store)$/i.test(handle.name)) continue;
            let size = 0;
            if (!isFolder) {
                try {
                    size = (await handle.getFile()).size;
                } catch (error) {
                    if (error.name === 'NotFoundError') continue;
                    throw error;
                }
            }
            const path = folder ? `${folder}/${handle.name}` : handle.name;
            entries.push({
                kind: 'casio',
                name: handle.name,
                folder,
                is_folder: Number(isFolder),
                size,
                type_name: dependencies.t(isFolder ? 'casio_type_directory' : 'casio_type_storage_file')
            });
            if (isFolder) await listCasioFlashFiles(handle, path, entries);
        }
        return entries;
    }

    function applyCasioFlashSnapshot(drive, entries) {
        const mainMemory = entries.filter(entry => /^@mainmem(?:\/|$)/i.test(entry.folder));
        const hasG4m = mainMemory.some(entry => !entry.is_folder && /\.g4m$/i.test(entry.name));
        const hasG3m = mainMemory.some(entry => !entry.is_folder && /\.g3m$/i.test(entry.name));
        const hasNumIneq = mainMemory.some(entry => !entry.is_folder && /^@mainmem$/i.test(entry.folder)
            && /^numineq\.g4m$/i.test(entry.name));
        let model = 'Casio';
        if (hasG4m && !hasG3m) {
            model = hasNumIneq ? 'Graph Math+ / fx-CG100' : 'Graph Math+ / fx-CG100 / fx-1AU GRAPH';
        } else if (hasG3m && !hasG4m) {
            model = 'fx-CG (G3M)';
        }
        dependencies.state.features = dependencies.FEATURE_FLAGS.FTS_FOLDER | dependencies.FEATURE_FLAGS.OPS_RENAME | dependencies.FEATURE_FLAGS.OPS_DELVAR;
        dependencies.state.dirlist = entries;
        dependencies.state.deviceInfoEntries = [
            { key: dependencies.t('casio_info_product'), value: model },
            { key: dependencies.t('casio_info_protocol'), value: dependencies.t('casio_flash_mode') },
            { key: dependencies.t('casio_flash_drive'), value: drive.name }
        ];
        dependencies.state.deviceModelName = model;
        dependencies.state.deviceInfoProductName = model;
        dependencies.renderDeviceInfo(dependencies.state.deviceInfoEntries);
        dependencies.updateDeviceModelDisplay(model);
        dependencies.renderDirlist(entries);
        dependencies.log(dependencies.tFormat('casio_files_loaded', { count: entries.length }));
    }

    function openCasioFlashDialog() {
        if (dependencies.state.connected || dependencies.state.connectInProgress || dependencies.els.casioFlashDialog.open) return;
        dependencies.setTextContent(dependencies.els.casioFlashError, '');
        dependencies.els.casioFlashDialog.showModal();
    }

    async function connectCasioFlash() {
        if (dependencies.state.connected || dependencies.state.connectInProgress) return;
        dependencies.state.connectInProgress = true;
        dependencies.els.btnCancelCasioFlash.disabled = true;
        dependencies.els.btnChooseCasioFlash.disabled = true;
        try {
            const drive = await dependencies.window.showDirectoryPicker({ mode: 'readwrite' });
            if (dependencies.els.casioFlashDialog.open) dependencies.els.casioFlashDialog.close();
            const entries = await dependencies.listCasioFlashFiles(drive);
            if (dependencies.state.authorizedDevice) await dependencies.releaseDeviceForSwitch(null);
            dependencies.state.activeFamily = dependencies.DEVICE_FAMILY_CASIO;
            dependencies.state.casioFlashDrive = drive;
            dependencies.state.casioStorageSupported = true;
            dependencies.applyCasioFlashSnapshot(drive, entries);
            dependencies.applyActiveFamilyUiState();
            dependencies.setConnected(true);
            dependencies.setStatus('status_connected', true);
        } catch (error) {
            if (error.name !== 'AbortError') {
                const message = dependencies.tFormat('casio_connection_failed', { error: error.message });
                dependencies.setTextContent(dependencies.els.casioFlashError, message);
            }
        } finally {
            dependencies.state.connectInProgress = false;
            dependencies.els.btnCancelCasioFlash.disabled = false;
            dependencies.els.btnChooseCasioFlash.disabled = false;
            if (dependencies.els.casioFlashDialog.open) dependencies.els.casioFlashDialog.close();
        }
    }

    async function refreshCasioFlash(drive) {
        const refresh = {};
        dependencies.state.casioFlashRefresh = refresh;
        try {
            const entries = await dependencies.listCasioFlashFiles(drive);
            if (drive === dependencies.state.casioFlashDrive && refresh === dependencies.state.casioFlashRefresh) {
                dependencies.applyCasioFlashSnapshot(drive, entries);
            }
        } catch (error) {
            throw new Error(dependencies.tFormat('casio_file_listing_failed', { error: error.message }), { cause: error });
        }
    }

    async function getCasioFlashFolder(drive, folder) {
        let handle = drive;
        for (const name of dependencies.normalizeFolderPath(folder).split('/').filter(Boolean)) {
            handle = await handle.getDirectoryHandle(name);
        }
        return handle;
    }

    function isCasioFlashMainMemory(folder) {
        return /^@mainmem(?:\/|$)/i.test(dependencies.normalizeFolderPath(folder));
    }

    async function writeCasioFlashFile(folder, name, file, replace = false) {
        const handle = await folder.getFileHandle(name, { create: true });
        try {
            await file.stream().pipeTo(await handle.createWritable());
        } catch (error) {
            if (!replace) await folder.removeEntry(name).catch(() => {});
            throw error;
        }
    }

    async function renameCasioFlashFile(folder, source, newName) {
        const targetKey = newName.toLowerCase();
        const targetExists = () => new Error(dependencies.tFormat('casio_rename_target_exists', { file: newName }));
        for await (const name of folder.keys()) {
            if (name.toLowerCase() === targetKey) throw targetExists();
        }
        // Also let the filesystem resolve names that alias existing entries, such as FAT short names.
        try {
            await folder.getFileHandle(newName);
            throw targetExists();
        } catch (error) {
            if (error.name === 'TypeMismatchError') throw targetExists();
            if (error.name !== 'NotFoundError') throw error;
        }
        await dependencies.writeCasioFlashFile(folder, newName, await source.getFile());
        try {
            await folder.removeEntry(source.name);
        } catch (error) {
            throw new Error(dependencies.tFormat('casio_flash_rename_remove_failed', {
                name: newName, error: error.message
            }), { cause: error });
        }
    }

    async function mutateCasioFlashFile(drive, entry, newName = '') {
        if (entry.isFolder || entry.is_folder === 1 || dependencies.state.casioFlashWriting) return;
        const file = entry.name;
        const progress = dependencies.tFormat(newName ? 'casio_progress_renaming_file' : 'casio_progress_deleting_file', { file });
        dependencies.state.casioFlashWriting = true;
        dependencies.els.btnConnect.disabled = true;
        dependencies.startProgress(progress);
        try {
            const folder = await dependencies.getCasioFlashFolder(drive, entry.folder);
            const source = await folder.getFileHandle(file);
            if (newName) {
                await dependencies.renameCasioFlashFile(folder, source, newName);
                dependencies.log(dependencies.tFormat('casio_file_renamed', { old: file, name: newName }));
            } else {
                await folder.removeEntry(source.name);
                if (drive === dependencies.state.casioFlashDrive) {
                    dependencies.state.dirlist = dependencies.state.dirlist.filter(candidate => candidate.is_folder
                        || candidate.folder !== (entry.folder || '') || candidate.name !== file);
                    dependencies.renderDirlist(dependencies.state.dirlist);
                }
                dependencies.log(dependencies.tFormat('casio_file_deleted', { file }));
            }
        } catch (error) {
            dependencies.log(dependencies.tFormat(newName ? 'casio_file_rename_failed' : 'casio_file_delete_failed', {
                file, error: error.message
            }));
        } finally {
            try {
                await dependencies.refreshCasioFlash(drive);
            } catch (error) {
                dependencies.logError(error);
            } finally {
                dependencies.stopProgress(progress);
                dependencies.state.casioFlashWriting = false;
                dependencies.els.btnConnect.disabled = false;
            }
        }
    }
    return { listCasioFlashFiles, applyCasioFlashSnapshot, openCasioFlashDialog, connectCasioFlash, refreshCasioFlash, getCasioFlashFolder, isCasioFlashMainMemory, writeCasioFlashFile, renameCasioFlashFile, mutateCasioFlashFile };
}

module.exports = { createCasioFlashBackend };
