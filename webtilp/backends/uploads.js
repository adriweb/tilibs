'use strict';

/**
 * backends uploads. Browser and application dependencies are injected
 * by app.js; importing this module does not start the application.
 * @param {object} dependencies
 * @returns {object}
 */
function createBackendsUploads(dependencies) {
    async function sendHPLegacyFiles(files, receipt) {
        const generation = dependencies.session.capture();
        if (!dependencies.state.hpLegacyKermitEnabled) {
            throw new Error(dependencies.t('hp_legacy_kermit_not_selected'));
        }
        if (!dependencies.confirm(dependencies.tFormat('hp_legacy_confirm_send', { count: files.length }))) return;
        let successCount = 0;
        for (const file of files) {
            const suggestedName = String(file.name || '').replace(/\.[^.]+$/, '') || 'OBJECT';
            const remoteName = dependencies.prompt(dependencies.tFormat('hp_legacy_prompt_remote_name', {
                file: file.name
            }), suggestedName)?.replace(/^[ \t]+|[ \t]+$/g, '');
            if (!remoteName) {
                dependencies.log(dependencies.tFormat('hp_legacy_send_skipped', { file: file.name }));
                continue;
            }
            if (receipt && !(await receipt.launch())) return;
            const bytes = await dependencies.session.wait(file.arrayBuffer(), generation);
            await dependencies.session.wait(dependencies.state.hpLegacyBackend.sendFile(remoteName,
                new dependencies.Uint8Array(bytes)), generation);
            successCount += 1;
            receipt?.record(file.size);
            dependencies.log(dependencies.tFormat('hp_legacy_file_sent', { file: file.name, name: remoteName }));
        }
        if (successCount) {
            dependencies.setSelectedFiles([]);
            await dependencies.refreshDirlist();
        }
    }

    async function sendNumWorksFiles(files, receipt) {
        const generation = dependencies.session.capture();
        const normalizeName = dependencies.globalThis.WebTILPNumWorks?.normalizeScriptName;
        if (!normalizeName || !dependencies.state.numWorksBackend) {
            throw new Error(dependencies.t('numworks_backend_not_connected'));
        }
        const existing = new Map(dependencies.state.dirlist
            .filter(entry => entry.kind === 'numworks')
            .map(entry => [String(entry.name).toLowerCase(), entry]));
        const pending = [];
        const pendingNames = new Set();
        for (const file of files) {
            if (!/\.py$/i.test(file.name || '')) {
                dependencies.log(dependencies.tFormat('numworks_unsupported_file', { file: file.name }));
                continue;
            }
            const normalized = normalizeName(file.name);
            const key = normalized.toLowerCase();
            if (pendingNames.has(key)) {
                throw new Error(dependencies.tFormat('numworks_duplicate_normalized', { name: normalized }));
            }
            const existingEntry = existing.get(key);
            if (existingEntry
                && !dependencies.confirm(dependencies.tFormat('numworks_confirm_overwrite', {
                    file: file.name,
                    name: normalized
                }))) {
                dependencies.log(dependencies.tFormat('numworks_overwrite_skipped', { file: file.name }));
                continue;
            }
            const originalBase = String(file.name).replace(/\.py$/i, '');
            if (originalBase !== normalized) {
                dependencies.log(dependencies.tFormat('numworks_name_normalized', {
                    file: file.name,
                    name: normalized
                }));
            }
            pendingNames.add(key);
            pending.push({
                name: normalized,
                code: await dependencies.session.wait(file.text(), generation),
                autoImport: existingEntry ? Boolean(existingEntry.attr) : true
            });
        }
        if (!pending.length) {
            dependencies.log(dependencies.t('numworks_no_supported_scripts'));
            return;
        }
        if (receipt && !(await receipt.launch())) return;
        dependencies.session.assertCurrent(generation);
        await dependencies.session.wait(dependencies.state.numWorksBackend.upsertScripts(pending), generation);
        if (receipt) {
            const encoder = new TextEncoder();
            receipt.record(pending.reduce((bytes, script) => bytes + encoder.encode(script.code).length, 0), pending.length);
        }
        dependencies.setSelectedFiles([]);
        dependencies.readNumWorksInfo();
        dependencies.applyNumWorksStorageSnapshot();
        dependencies.log(dependencies.tFormat('numworks_scripts_sent', { count: pending.length }));
    }

    function isValidCasioStorageName(name) {
        return Boolean(name && name.length <= 22
            && name !== '.' && name !== '..'
            && !/[\\/\x00-\x1F\x7F-\uFFFF]/.test(name));
    }

    async function sendCasioFiles(files, directory, receipt) {
        const generation = dependencies.session.capture();
        if (dependencies.state.casioFlashDrive) {
            await dependencies.sendCasioFlashFiles(dependencies.state.casioFlashDrive, files, directory, receipt);
            return;
        }
        if (!dependencies.state.casioStorageSupported) {
            throw new Error(dependencies.t('casio_storage_protocol_unavailable'));
        }
        const module = await dependencies.session.wait(dependencies.initModule(), generation);
        if (!dependencies.state.casioFileSnapshotLoaded
            && !dependencies.confirm(dependencies.t('casio_confirm_unchecked_overwrite'))) {
            dependencies.log(dependencies.t('casio_upload_cancelled'));
            return;
        }
        const normalizedDirectory = dependencies.normalizeFolderPath(directory || '');
        if (normalizedDirectory.includes('/')
            || (normalizedDirectory && !dependencies.isValidCasioStorageName(normalizedDirectory))) {
            throw new Error(dependencies.tFormat('casio_invalid_folder', { folder: directory }));
        }
        // Keep the pre-upload collision set even after a successful send makes the
        // global listing stale. Every later file still needs its own confirmation.
        const existingFiles = dependencies.state.casioFileSnapshotLoaded ? dependencies.state.dirlist.slice() : [];
        const pendingNames = new Set();
        let successCount = 0;
        for (let index = 0; index < files.length; index++) {
            const file = files[index];
            const name = String(file.name || '').split(/[\\/]/).pop();
            const key = `${normalizedDirectory}\u0000${name}`.toLowerCase();
            if (!dependencies.isValidCasioStorageName(name)) {
                dependencies.log(dependencies.tFormat('casio_invalid_filename', { file: file.name }));
                continue;
            }
            if (pendingNames.has(key)) {
                dependencies.log(dependencies.tFormat('casio_duplicate_filename', { file: name }));
                continue;
            }
            pendingNames.add(key);
            const existing = existingFiles.find(entry => entry.kind === 'casio'
                && entry.is_folder !== 1
                && String(entry.folder || '').toLowerCase()
                    === normalizedDirectory.toLowerCase()
                && String(entry.name || '').toLowerCase() === name.toLowerCase());
            if (existing && !dependencies.confirm(dependencies.tFormat('casio_confirm_overwrite', {
                file: name,
                folder: normalizedDirectory || dependencies.t('casio_storage_root')
            }))) {
                dependencies.log(dependencies.tFormat('casio_overwrite_skipped', { file: name }));
                continue;
            }
            if (receipt && !(await receipt.launch())) return;
            const path = `/casio-upload-${index}.bin`;
            try {
                const bytes = await dependencies.session.wait(file.arrayBuffer(), generation);
                module.FS.writeFile(path, new dependencies.Uint8Array(bytes));
                const result = await dependencies.ccallAsync(module, 'casio_send_file', 'number',
                    ['string', 'string', 'string'],
                    [path, normalizedDirectory, name], {
                        timeoutMs: null,
                        useProgress: true,
                        progressLabel: dependencies.tFormat('casio_progress_sending_file', { file: name })
                    });
                dependencies.session.assertCurrent(generation);
                if (result === 0) {
                    successCount += 1;
                    receipt?.record(file.size);
                    dependencies.state.casioFileSnapshotLoaded = false;
                    dependencies.log(dependencies.tFormat('casio_file_sent', { file: name }));
                } else {
                    dependencies.log(dependencies.tFormat('casio_file_send_failed', {
                        file: name,
                        error: dependencies.formatCasioError(module, result)
                    }));
                }
            } finally {
                try {
                    module.FS.unlink(path);
                } catch {
                    // Best-effort cleanup.
                }
            }
        }
        if (successCount > 0) {
            dependencies.setSelectedFiles([]);
            await dependencies.refreshDirlist();
        }
    }

    async function sendSharpFiles(files, { reprogram = false, receipt } = {}) {
        if (!files.length) return;
        if (!dependencies.getSharpCapabilities().send) { dependencies.log(dependencies.t('sharp_legacy_limits')); return; }
        const backend = dependencies.state.sharpBackend, generation = dependencies.state.sharpConnectionGeneration;
        const profile = backend?.profile || dependencies.getSharpModelProfile(backend?.model || dependencies.state.settings?.calcModel);
        const legacy = profile.family === 'celk1';
        if (!legacy && (reprogram || files.some(file => /\.bin$/i.test(file.name)))) {
            if (!dependencies.getSharpCapabilities(backend).sendOs || typeof backend?.sendOs !== 'function') {
                dependencies.log(dependencies.t('sharp_backend_unavailable')); return;
            }
            if (files.length !== 1 || !/\.bin$/i.test(files[0].name)) { dependencies.log(dependencies.t('sharp_os_one_file')); return; }
            const [file] = files;
            let image, os;
            try {
                image = new dependencies.Uint8Array(await file.arrayBuffer());
                os = dependencies.globalThis.WebTILPSharp.inspectOsImage(image, backend.model);
            } catch (error) { dependencies.logError(error, dependencies.t('sharp_operation_failed')); return; }
            if (dependencies.state.sharpBackend !== backend || generation !== dependencies.state.sharpConnectionGeneration) return;
            if (reprogram && dependencies.state.settings?.calcModel !== backend.model) { dependencies.log(dependencies.t('sharp_recover_os_select_model')); return; }
            const notice = dependencies.tFormat('sharp_os_confirm', { file: file.name, model: dependencies.globalThis.WebTILPSharp.MODELS[os.model], version: os.version });
            if (!dependencies.confirm(notice + '\n\n' + dependencies.t(reprogram || os.manual ? 'sharp_os_manual_entry' : 'sharp_os_auto_entry'))) return;
            await dependencies.runSharpOperation(dependencies.t('sharp_send_os'), async current => {
                if (receipt && !(await receipt.launch())) return;
                if (dependencies.state.sharpBackend !== current || generation !== dependencies.state.sharpConnectionGeneration) return;
                await current.sendOs(image, { reprogram });
                receipt?.record(image.byteLength);
                if (dependencies.state.sharpBackend === current) dependencies.log(dependencies.t('sharp_os_sent'));
            });
            return;
        }
        // Convert and validate the entire batch (including groups) before sending.
        const prepared = [], codec = dependencies.globalThis.WebTILPSharpFiles;
        try {
            if (legacy && files.some(file => !(profile.nativeExtensions || []).includes(String(file.name).split('.').pop().toLowerCase()))) {
                throw new Error(dependencies.t('sharp_legacy_limits'));
            }
            for (const file of files) {
                let name = file.name, data;
                if (legacy) {
                    if (!backend?.decodeFile) throw new Error(dependencies.t('sharp_backend_unavailable'));
                    data = new dependencies.Uint8Array(await file.arrayBuffer());
                    prepared.push({name, data, decoded: backend.decodeFile(data, name)});
                    continue;
                }
                const source = /\.(bas|txt)$/i.test(name), image = /\.(png|jpe?g|bmp|gif|webp)$/i.test(name);
                if (source || image) {
                    if (dependencies.state.settings?.convertScriptFiles === false) throw new Error(dependencies.t('sharp_conversion_disabled'));
                    if (!codec) throw new Error(dependencies.t('sharp_backend_unavailable'));
                    if (source) {
                        let programName = name.replace(/\.[^.]*$/, '');
                        if (!/^[A-Za-z][A-Za-z0-9_]{0,7}$/.test(programName)) {
                            programName = dependencies.prompt(dependencies.tFormat('sharp_program_name', { file: name }), programName.replace(/[^A-Za-z0-9_]/g, '').slice(0, 8));
                            if (programName === null) return;
                        }
                        data = codec.programFile(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()), programName);
                        name = programName + '.g4p';
                    } else {
                        const answer = dependencies.prompt(dependencies.tFormat('sharp_picture_slot', { file: name }), '1');
                        if (answer === null) return;
                        if (!/^[0-9]$/.test(answer.trim())) throw new Error('Choose a Sharp picture slot from 0 to 9.');
                        const slot = Number(answer.trim());
                        data = await dependencies.convertSharpImage(file, slot); name = `Pict${slot}.g4i`;
                    }
                    dependencies.log(dependencies.tFormat('sharp_converted', { file: file.name, target: name }));
                } else {
                    data = new dependencies.Uint8Array(await file.arrayBuffer());
                }
                if (/\.g4g$/i.test(name)) {
                    if (!codec) throw new Error(dependencies.t('sharp_backend_unavailable'));
                    for (const member of codec.decodeGroup(data, name)) prepared.push({ ...member });
                } else {
                    const decoded = dependencies.globalThis.WebTILPSharp.decodeNative(data, name);
                    dependencies.globalThis.WebTILPSharp.validateRestore(decoded, backend?.model, true);
                    prepared.push({ name, data, decoded });
                }
            }
            const destinations = new Set();
            for (const item of prepared) {
                const decoded = item.decoded;
                const key = decoded.backup ? 'backup' : (decoded.category.ext || decoded.category.name || 'PROGRAM') + ':' + Array.from(decoded.selector).join(',');
                if (destinations.has(key)) throw new Error(dependencies.tFormat('source_conversion_name_conflict', { name: item.name }));
                destinations.add(key);
            }
            if (prepared.length > 1 && prepared.some(item => item.decoded.backup)) {
                throw new Error('Send a Sharp RAM backup on its own. Restore requires reconnecting afterward.');
            }
        } catch (error) { dependencies.logError(error, dependencies.t('sharp_operation_failed')); return; }
        if (!prepared.length || dependencies.state.sharpBackend !== backend || generation !== dependencies.state.sharpConnectionGeneration) return;
        if (!dependencies.confirm(dependencies.tFormat('sharp_confirm_send', { count: prepared.length }) + '\n' + prepared.map(item => item.name).join('\n'))) return;
        if (prepared.some(item => item.decoded.backup) && !dependencies.confirm(dependencies.t('sharp_confirm_restore'))) return;
        await dependencies.runSharpOperation(dependencies.t('sharp_send'), async current => {
            if (receipt && !(await receipt.launch())) return;
            for (const item of prepared) {
                if (dependencies.state.sharpBackend !== current || generation !== dependencies.state.sharpConnectionGeneration) return;
                await current.sendFile(item.data, item.name, { allowRestore: item.decoded.backup });
                if (dependencies.state.sharpBackend !== current) return;
                receipt?.record(item.data.byteLength);
                dependencies.log(dependencies.tFormat('sharp_sent', { file: item.name }));
            }
            dependencies.state.dirlist = []; dependencies.renderDirlist([]);
        });
    }

    async function sendCasioFlashFiles(drive, files, directory, receipt) {
        if (dependencies.state.casioFlashWriting) return;
        dependencies.state.casioFlashWriting = true;
        dependencies.els.btnConnect.disabled = true;
        let copied = 0;
        try {
            let folderPath = dependencies.normalizeFolderPath(directory);
            let folder = drive;
            if (directory === undefined) {
                for await (const entry of drive.values()) {
                    if (entry.kind === 'directory' && entry.name.toLowerCase() === '@mainmem') {
                        folder = entry;
                        folderPath = entry.name;
                        break;
                    }
                }
            } else {
                folder = await dependencies.getCasioFlashFolder(drive, folderPath);
            }
            const existing = new Map();
            for await (const entry of folder.values()) existing.set(entry.name.toLowerCase(), entry);
            const sentNames = new Set();
            for (const file of files) {
                const name = file.name;
                const key = name.toLowerCase();
                const previous = existing.get(key);
                if (sentNames.has(key)) {
                    dependencies.log(dependencies.tFormat('casio_duplicate_filename', { file: name }));
                    continue;
                }
                sentNames.add(key);
                if (previous?.kind === 'file' && !dependencies.confirm(dependencies.tFormat('casio_confirm_overwrite', {
                    file: previous.name,
                    folder: folderPath || dependencies.t('casio_storage_root')
                }))) {
                    dependencies.log(dependencies.tFormat('casio_overwrite_skipped', { file: name }));
                    continue;
                }
                if (receipt && !(await receipt.launch())) return;
                const progress = dependencies.tFormat('casio_progress_sending_file', { file: name });
                dependencies.startProgress(progress);
                try {
                    await dependencies.writeCasioFlashFile(folder, previous?.name ?? name, file, Boolean(previous));
                    copied++;
                    receipt?.record(file.size);
                    dependencies.log(dependencies.tFormat('casio_file_sent', { file: name }));
                } catch (error) {
                    dependencies.log(dependencies.tFormat('casio_file_send_failed', { file: name, error: error.message }));
                } finally {
                    dependencies.stopProgress(progress);
                }
            }
            if (copied) {
                dependencies.setSelectedFiles([]);
                await dependencies.refreshDirlist();
            }
        } finally {
            dependencies.state.casioFlashWriting = false;
            dependencies.els.btnConnect.disabled = false;
        }
    }

    function pickSharpRecoveryFile() {
        const backend = dependencies.state.sharpBackend, generation = dependencies.state.sharpConnectionGeneration;
        if (dependencies.state.activeFamily !== dependencies.DEVICE_FAMILY_SHARP || !backend || !dependencies.getSharpCapabilities(backend).sendOs) return;
        if (backend.model === 'sharp-auto' || dependencies.state.settings?.calcModel !== backend.model) {
            dependencies.log(dependencies.t('sharp_recover_os_select_model')); return;
        }
        if (backend.busy) { dependencies.log(dependencies.t('sharp_busy')); return; }
        const picker = dependencies.document.createElement('input');
        picker.type = 'file';
        picker.accept = dependencies.buildFileInputAccept(['bin']);
        picker.addEventListener('change', async () => {
            if (dependencies.state.sharpBackend !== backend || dependencies.state.sharpConnectionGeneration !== generation) return;
            await dependencies.withTransferCelebration('send', receipt => dependencies.sendSharpFiles(Array.from(picker.files), { reprogram: true, receipt }));
        }, { once: true });
        picker.click();
    }

    return {
        sendCasioFlashFiles, pickSharpRecoveryFile, sendHPLegacyFiles, sendNumWorksFiles, isValidCasioStorageName, sendCasioFiles, sendSharpFiles };
}

module.exports = { createBackendsUploads };
