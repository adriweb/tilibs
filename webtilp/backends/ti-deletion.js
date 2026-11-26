'use strict';

function createTiDeletion(dependencies) {
    function isSameDeleteFolder(entry, folder) {
        const raw = entry.is_folder === 1 || entry.isFolder
            ? dependencies.tiBackend.getFolderWirePath(entry) : entry.folder_hex;
        const targetRaw = dependencies.tiBackend.getFolderWirePath(folder);
        if (raw != null && targetRaw != null) {
            return raw.toLowerCase() === targetRaw.toLowerCase();
        }
        const path = entry.is_folder === 1 || entry.isFolder
            ? (entry.folderPath || dependencies.getEntryFolderPath(entry)) : entry.folder;
        return dependencies.normalizeFolderPath(path) === dependencies.normalizeFolderPath(folder.folderPath || folder.name);
    }

    async function readTiDeletionDirlist(module, handle, folder) {
        const { result, listing } = await dependencies.tiBackend.readDirectory(module, handle, {
            folder, timeoutMs: null, useProgress: true, progressLabel: 'Loading directory listing'
        });
        if (result !== 0) {
            throw new Error(`Cannot read folder contents (${dependencies.formatErrorResult(module, result)}).`);
        }
        return listing.vars;
    }

    function isInsideNspireDeleteFolder(entry, folder) {
        const path = folder.folder ? `${folder.folder}/${folder.name}` : folder.name;
        const wirePath = dependencies.tiBackend.getFolderWirePath(folder)?.toLowerCase();
        const parent = entry.folder_hex?.toLowerCase();
        return wirePath != null && parent != null
            ? parent === wirePath || parent.startsWith(`${wirePath}2f`)
            : entry.folder === path || entry.folder?.startsWith(`${path}/`);
    }

    function getNspireFolderDeletionEntries(vars, folder) {
        const files = [];
        const folders = [];
        for (const entry of vars) {
            if (entry.kind !== 'var' || !isInsideNspireDeleteFolder(entry, folder)) continue;
            if (entry.is_folder === 1) {
                folders.push({...entry, kind: 'folder', isFolder: true, folderPath: dependencies.getEntryFolderPath(entry)});
            } else {
                files.push(entry);
            }
        }
        // Delete every document before its folder, and every subfolder before its parent.
        folders.sort((a, b) => b.folderPath.length - a.folderPath.length);
        return [...files, ...folders];
    }

    async function deleteEntriesWithSession(module, handle, selections) {
        const model = dependencies.getActiveCalcModelId();
        const ti68k = [8, 9, 10, 11, 12, 14].includes(model);
        const nspire = dependencies.isNspireActive();
        const verifyDeletes = ti68k && model !== 14;
        try {
            // Use a fresh, unfiltered listing. Flash apps are global, including
            // those returned alongside each folder's variables by AMS.
            const selectedFolders = selections.filter(entry => entry.isFolder);
            const vars = ti68k && selectedFolders.length
                ? await readTiDeletionDirlist(module, handle) : [];
            const plan = [];
            const seen = new Set();
            const append = entry => {
                const key = JSON.stringify([!!entry.isFolder, entry.kind,
                    entry.folder_hex ?? entry.folder, entry.name_hex ?? entry.name, entry.type]);
                if (!seen.has(key)) {
                    seen.add(key);
                    plan.push(entry);
                }
            };
            for (const entry of selections) {
                if ((ti68k || nspire) && entry.isFolder) {
                    if (!dependencies.normalizeFolderPath(entry.folderPath || entry.name)) {
                        throw new Error('No folder name provided.');
                    }
                    // A selected ancestor already covers this subtree.
                    if (nspire && selectedFolders.some(folder => isInsideNspireDeleteFolder(entry, folder))) {
                        continue;
                    }
                    const contents = nspire
                        ? getNspireFolderDeletionEntries(await readTiDeletionDirlist(module, handle, entry), entry)
                        : vars.filter(child => child.kind === 'var' && child.is_folder !== 1
                            && isSameDeleteFolder(child, entry));
                    contents.forEach(append);
                }
                append(entry);
            }
            for (const entry of plan) {
                const folderPath = entry.folderPath || entry.name;
                const label = entry.isFolder ? `folder ${folderPath}` : entry.name;
                const result = await dependencies.tiBackend.deleteEntry(module, handle, entry, {
                    timeoutMs: dependencies.PROGRESS_IDLE_TIMEOUT_MS, useProgress: true,
                    progressLabel: `Deleting ${entry.isFolder ? folderPath : entry.name}`
                });
                if (result !== 0) {
                    dependencies.log(`Failed to delete ${label} (${dependencies.formatErrorResult(module, result)}).`);
                    return false;
                }
                // Older DBUS models may only acknowledge remote deletion keys.
                // Check the actual result before deleting another variable or folder.
                if (verifyDeletes && entry.kind !== 'app') {
                    const remaining = await readTiDeletionDirlist(module, handle);
                    const exists = remaining.some(candidate => entry.isFolder
                        ? candidate.is_folder === 1 && isSameDeleteFolder(candidate, entry)
                        : candidate.kind === 'var' && candidate.is_folder !== 1
                            && candidate.type === entry.type
                            && (candidate.name_hex != null && entry.name_hex != null
                                ? candidate.name_hex.toLowerCase() === entry.name_hex.toLowerCase()
                                : candidate.name === entry.name)
                            && (candidate.folder_hex != null && entry.folder_hex != null
                                ? candidate.folder_hex.toLowerCase() === entry.folder_hex.toLowerCase()
                                : dependencies.normalizeFolderPath(candidate.folder) === dependencies.normalizeFolderPath(entry.folder)));
                    if (exists) {
                        dependencies.log(`Failed to delete ${label}: it is still present on the calculator.`);
                        return false;
                    }
                }
                dependencies.log(`Deleted ${label}.`);
            }
            return true;
        } finally {
            await dependencies.refreshDirlist();
        }
    }
    return { deleteEntriesWithSession };
}

module.exports = { createTiDeletion };
