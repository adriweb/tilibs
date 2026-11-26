'use strict';

/**
 * features backup. Browser and application dependencies are injected
 * by app.js; importing this module does not start the application.
 * @param {object} dependencies
 * @returns {object}
 */
function createFeaturesBackup(dependencies) {
    function getDirlistFolders() {
        const folders = new Set(['']);
        dependencies.state.dirlist.forEach(entry => {
            if (entry.is_folder === 1 && entry.name) {
                folders.add(dependencies.getEntryFolderPath(entry));
                return;
            }
            if (entry.folder) {
                folders.add(entry.folder);
            }
        });
        return Array.from(folders).filter(folder => folder !== '');
    }

    function estimateBackupSize() {
        let total = 0;
        dependencies.state.dirlist.forEach(entry => {
            if (!entry || entry.is_folder === 1) {
                return;
            }
            if (entry.kind !== 'var' && entry.kind !== 'app') {
                return;
            }
            const size = Number(entry.size);
            if (Number.isFinite(size) && size > 0) {
                total += size;
            }
        });
        return total;
    }

    function isVarFileClass(fileClass) {
        return ['single', 'group', 'regular', 'tigroup'].includes(fileClass);
    }

    async function receiveBackup(receipt) {
        if (dependencies.state?.activeFamily === 'sharp') {
            if (!dependencies.getSharpCapabilities().backup) { dependencies.log(dependencies.t('sharp_legacy_limits')); return; }
            await dependencies.runSharpOperation(dependencies.t('sharp_backup'), async backend => {
                if (receipt && !(await receipt.launch())) return;
                dependencies.saveSharpDownload(await backend.receiveBackup(), backend, receipt);
            });
            return;
        }

        dependencies.setButtonLoading(dependencies.els.btnReceiveBackup, true);
        try {
            if (dependencies.isHPLegacyActive()) {
                dependencies.log(dependencies.t('hp_legacy_backup_unavailable'));
                return;
            }
            if (dependencies.isCasioActive()) {
                dependencies.log(dependencies.t('casio_backup_unavailable'));
                return;
            }
            if (dependencies.isHPPrimeActive()) {
                const module = await dependencies.initModule();
                if (!module.FS.analyzePath('/downloads').exists) {
                    module.FS.mkdir('/downloads');
                }
                if (receipt && !(await receipt.launch())) return;
                const target = '/downloads/hp-prime-backup.zip';
                const refresh = dependencies.beginHPPrimeFileSnapshot(module);
                let result;
                try {
                    result = await dependencies.ccallAsync(module, 'hp_prime_backup', 'number', ['string'], [target], {
                        timeoutMs: null,
                        useProgress: true,
                        progressLabel: dependencies.t('hp_prime_progress_receiving_backup')
                    });
                } catch (error) {
                    dependencies.finishHPPrimeFileSnapshot(module, refresh, false);
                    throw error;
                }
                if (result !== 0) {
                    dependencies.finishHPPrimeFileSnapshot(module, refresh, false);
                    dependencies.log(dependencies.tFormat('hp_prime_backup_failed', {
                        error: dependencies.formatHPPrimeError(module, result)
                    }));
                    return;
                }
                const snapshotCount = dependencies.finishHPPrimeFileSnapshot(module, refresh, true);
                const data = module.FS.readFile(target);
                dependencies.triggerDownload('hp-prime-backup.zip', data, receipt);
                module.FS.unlink(target);
                dependencies.log(dependencies.tFormat('hp_prime_backup_received', { count: snapshotCount }));
                return;
            }
            if (dependencies.isNumWorksActive()) {
                if (receipt && !(await receipt.launch())) return;
                const data = await dependencies.state.numWorksBackend.readRawStorageImage();
                const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
                dependencies.triggerDownload(`numworks-storage-${stamp}.bin`, data, receipt);
                dependencies.log(dependencies.tFormat('numworks_backup_received', { size: data.byteLength }));
                return;
            }
            await dependencies.authorizeDevice();
            const module = await dependencies.initModule();
            const handle = await dependencies.ensureHandle();
            await dependencies.updateCapabilities();
            const allowTigroup = (dependencies.state.features & dependencies.FEATURE_FLAGS.FTS_FLASH) !== 0;
            let defaultFormat = allowTigroup ? 'tigroup' : 'backup';
            let defaultMode = dependencies.TIG_MODE.RAM | dependencies.TIG_MODE.ARCHIVE | dependencies.TIG_MODE.FLASH;
            let backupChoice = null;

            while (true) {
                // Native backups need no directory listing; TIGroup lists in the backend.
                backupChoice = await dependencies.openBackupModal({
                    allowTigroup,
                    defaultFormat,
                    defaultMode
                });
                if (!backupChoice) {
                    return;
                }
                defaultFormat = backupChoice.format;
                defaultMode = backupChoice.mode;

                if (backupChoice.format === 'tigroup' && backupChoice.mode === dependencies.TIG_MODE.NONE) {
                    dependencies.log('Select at least one data type for TIGroup.');
                    defaultFormat = 'tigroup';
                    continue;
                }
                if (backupChoice.format === 'backup') {
                    const estimatedSize = dependencies.estimateBackupSize();
                    if (estimatedSize > 65535) {
                        const proceed = dependencies.confirm(dependencies.t('confirm_large_backup_continue_standard'));
                        if (!proceed) {
                            if (allowTigroup) {
                                defaultFormat = 'tigroup';
                            }
                            continue;
                        }
                    }
                }
                break;
            }
            if (!module.FS.analyzePath('/downloads').exists) {
                module.FS.mkdir('/downloads');
            }
            const isTigroup = backupChoice.format === 'tigroup';
            const extension = isTigroup ? 'tig' : dependencies.tiBackend.getBackupExtension(module);
            if (!extension) {
                throw new Error('No backup file extension is available for this calculator.');
            }
            const filename = `backup.${extension}`;
            const target = `/downloads/${filename}`;
            const model = dependencies.getActiveCalcModelId();
            const manualBackup = !isTigroup && [2, 6, 7].includes(model);
            const progressLabel = manualBackup ? dependencies.getNativeBackupWaitingLabel(model) : 'Receiving backup';
            if (manualBackup) dependencies.log(progressLabel);
            const receive = () => dependencies.tiBackend.receiveBackup(module, handle, target, { timeoutMs: manualBackup ? null : dependencies.PROGRESS_IDLE_TIMEOUT_MS, useProgress: true, progressLabel });
            if (receipt && !(await receipt.launch())) return;
            const epoch = dependencies.state.operationEpoch;
            const result = isTigroup
                ? await dependencies.tiBackend.receiveTiGroup(module, handle, target, backupChoice.mode, { timeoutMs: dependencies.PROGRESS_IDLE_TIMEOUT_MS, useProgress: true, progressLabel: 'Receiving backup (tigroup)' })
                : await dependencies.runGuidedLinkTransfer('receive', '', [2, 6].includes(model)
                    ? () => dependencies.transferBackupWithDirlist(module, target, receive) : receive);
            if (epoch !== dependencies.state.operationEpoch) return;
            if (result !== 0) {
                dependencies.log(`Backup failed (${dependencies.formatErrorResult(module, result)}).`);
                return;
            }
            await dependencies.downloadLastReceived(module, filename, receipt);
            dependencies.log(isTigroup ? 'TIGroup backup received.' : 'Backup received.');
        } catch (err) {
            dependencies.logError(err, 'Receive backup failed');
        } finally {
            dependencies.setButtonLoading(dependencies.els.btnReceiveBackup, false);
        }
    }

    async function receiveOs() {
        if (dependencies.state?.activeFamily === 'sharp') { await dependencies.receiveSharpDump(false); return; }

        dependencies.setButtonLoading(dependencies.els.btnReceiveOs, true);
        try {
            if (!dependencies.isNspireActive()) {
                dependencies.log('OS receive is only supported on TI-Nspire calculators.');
                return;
            }
            await dependencies.authorizeDevice();
            const module = await dependencies.initModule();
            const handle = await dependencies.ensureHandle();
            if (!module.FS.analyzePath('/downloads').exists) {
                module.FS.mkdir('/downloads');
            }
            const notice = dependencies.t('confirm_receive_os_notice');
            if (!dependencies.confirm(notice)) {
                return;
            }
            dependencies.state.nspireOsReceiveStarted = true;
            dependencies.updateNspireOsButtons(true, (dependencies.state.features & dependencies.FEATURE_FLAGS.OPS_ROMDUMP) !== 0);
            const extension = dependencies.getFlashOsExtensionFromModule(module);
            const baseName = 'ti-nspire-os';
            const targetName = extension ? `${baseName}.${extension}` : 'ti-nspire-os.tnc';
            const target = `/downloads/${targetName}`;
            dependencies.state.partialOsPath = target;
            const result = await dependencies.tiBackend.receiveOs(module, handle, target, { timeoutMs: null, useProgress: true, progressLabel: 'Receiving OS' });
            if (result !== 0) {
                dependencies.log(`OS receive failed (${dependencies.formatErrorResult(module, result)}).`);
                return;
            }
            await dependencies.downloadLastReceived(module, 'ti-nspire-os.tnc');
            dependencies.log('OS received as .tnc.');
        } catch (err) {
            dependencies.logError(err, 'Receive OS failed');
        } finally {
            dependencies.setButtonLoading(dependencies.els.btnReceiveOs, false);
        }
    }

    async function downloadPartialOs() {
        dependencies.setButtonLoading(dependencies.els.btnDownloadOsPartial, true);
        try {
            const module = await dependencies.initModule();
            const path = dependencies.state.partialOsPath || '/downloads/ti-nspire-os.tnc';
            if (!module.FS.analyzePath(path).exists) {
                dependencies.log('No partial OS file found yet.');
                return;
            }
            const data = module.FS.readFile(path);
            const name = path.split('/').pop() || 'ti-nspire-os.tnc';
            dependencies.triggerDownload(name, data);
            dependencies.log('Downloaded the current OS image.');
        } catch (err) {
            dependencies.logError(err, 'Download OS so far failed');
        } finally {
            dependencies.setButtonLoading(dependencies.els.btnDownloadOsPartial, false);
        }
    }

    async function dumpRom(receipt) {
        if (dependencies.state?.activeFamily === 'sharp') { await dependencies.receiveSharpDump(true, receipt); return; }

        dependencies.setButtonLoading(dependencies.els.btnDumpRom, true);
        const notice = dependencies.t('confirm_dump_rom_notice');
        if (!dependencies.confirm(notice)) {
            dependencies.setButtonLoading(dependencies.els.btnDumpRom, false);
            return;
        }

        try {
            await dependencies.authorizeDevice();
            const module = await dependencies.initModule();
            const handle = await dependencies.ensureHandle();
            if (!module.FS.analyzePath('/downloads').exists) {
                module.FS.mkdir('/downloads');
            }

            if (receipt && !(await receipt.launch())) return;
            dependencies.log('Sending ROM dumper...');
            let result = await dependencies.tiBackend.startRomDump(module, handle, { timeoutMs: 30000, useProgress: true, progressLabel: 'Starting ROM dump' });
            if (result !== 0) {
                dependencies.log(`ROM dump step 1 failed (${dependencies.formatErrorResult(module, result)}).`);
                return;
            }

            dependencies.log('Receiving ROM image...');
            const target = '/downloads/calculator_dump.rom';
            result = await dependencies.tiBackend.receiveRomDump(module, handle, target, { timeoutMs: null, useProgress: true, progressLabel: 'Dumping ROM' });
            if (result !== 0) {
                dependencies.log(`ROM dump step 2 failed (${dependencies.formatErrorResult(module, result)}).`);
                return;
            }
            await dependencies.downloadLastReceived(module, (dependencies.state.authorizedDevice?.productName ?? 'ti-calculator') + '_dump.rom', receipt);
            dependencies.log('ROM dump completed.');
        } catch (err) {
            dependencies.logError(err, 'ROM dump failed');
        } finally {
            dependencies.setButtonLoading(dependencies.els.btnDumpRom, false);
        }
    }

    async function leaveExamMode() {
        dependencies.setButtonLoading(dependencies.els.btnLeaveExam, true);
        let treatDisconnectAsSuccess = false;
        try {
            await dependencies.authorizeDevice();
            const module = await dependencies.initModule();
            const handle = await dependencies.ensureHandle();
            treatDisconnectAsSuccess = dependencies.isNspireActive();
            const canLeaveExam = dependencies.tiBackend.supportsLeavingExamMode(module);
            if (!canLeaveExam) {
                dependencies.log('Leave exam mode is not supported by this calculator.');
                return;
            }
            const result = await dependencies.tiBackend.leaveExamMode(module, handle, {
                timeoutMs: dependencies.PROGRESS_IDLE_TIMEOUT_MS, useProgress: true, progressLabel: 'Leaving exam mode'
            });
            if (result === null || result === undefined || Number.isNaN(Number(result))) {
                if (treatDisconnectAsSuccess) {
                    dependencies.log('Leave exam mode command sent (calculator reset/disconnect is expected).');
                    return;
                }
                dependencies.log('Leave exam mode failed (error (unknown)).');
                return;
            }
            if (result !== 0) {
                // On TI-Nspire, leaving exam mode can immediately reset/disconnect USB.
                // Treat any non-zero result as acceptable for this operation.
                if (treatDisconnectAsSuccess) {
                    dependencies.log('Leave exam mode command sent (calculator reset/disconnect is expected).');
                    return;
                }
                dependencies.log(`Leave exam mode failed (${dependencies.formatErrorResult(module, result)}).`);
                return;
            }
            dependencies.log('Leave exam mode command sent.');
        } catch (err) {
            if (treatDisconnectAsSuccess && dependencies.isAcceptableLeaveExamModeDiscError(err)) {
                dependencies.log('Leave exam mode command sent (calculator reset/disconnect is expected).');
                return;
            }
            dependencies.logError(err, 'Leave exam mode failed');
        } finally {
            dependencies.setButtonLoading(dependencies.els.btnLeaveExam, false);
        }
    }

    async function receiveSharpDump(includeBoot, receipt) {
        if (!dependencies.getSharpCapabilities().dump) { dependencies.log(dependencies.t('sharp_legacy_limits')); return; }
        if (!dependencies.confirm(dependencies.t(includeBoot ? 'sharp_dump_rom_notice' : 'sharp_dump_system_notice'))) return;
        await dependencies.runSharpOperation(dependencies.t('sharp_dump'), async backend => {
            if (receipt && !(await receipt.launch())) return;
            const result = await backend.receiveDump({ includeBoot });
            if (dependencies.state.sharpBackend !== backend) return;
            if (result.manifest.recoveredFirstHeader) dependencies.log(dependencies.t('sharp_dump_header_recovered'));
            dependencies.saveSharpDownload(result, backend, receipt);
            dependencies.triggerDownload(result.filename + '.json', JSON.stringify(result.manifest, null, 2));
        });
    }

    function getNativeBackupSteps(model, direction) {
        if (![2, 3, 6, 7].includes(model)) return [];
        if (direction === 'receive') {
            return [model === 3 ? 'backup_receive_auto' : model === 2 ? 'backup_receive_82' : 'backup_receive_8586',
                'backup_receive_finish'];
        }
        return model === 3 ? ['backup_restore_auto', 'backup_restore_start']
            : [model === 2 ? 'backup_restore_82_prepare' : 'backup_restore_8586_prepare',
                'backup_restore_start', model === 2 ? 'backup_restore_82_continue' : 'backup_restore_8586_continue'];
    }

    function getNativeBackupWaitingLabel(model) {
        return dependencies.t(model === 2 ? 'backup_wait_82' : 'backup_wait_8586');
    }

    function hasManualVariableLink(model) {
        return (model === 2 || model === 6) && (dependencies.state.features & dependencies.FEATURE_FLAGS.FTS_NONSILENT) !== 0;
    }

    async function runGuidedLinkTransfer(direction, filename, operation, receipt) {
        const model = dependencies.getActiveCalcModelId();
        const variables = direction === 'receive-vars';
        const steps = variables ? [model === 2 ? 'receive_variables_82' : 'receive_variables_85']
            : dependencies.getNativeBackupSteps(model, direction);
        if (!dependencies.els.backupGuideModal || !steps.length) {
            if (receipt && !(await receipt.launch())) return null;
            return operation();
        }
        const restore = direction === 'restore';
        const epoch = dependencies.state.operationEpoch;
        const previousFocus = dependencies.document.activeElement;
        dependencies.setTextContent(dependencies.els.backupGuideTitle, dependencies.t(variables ? 'receive_variables' : restore ? 'backup_restore_title' : 'backup_receive_title'));
        dependencies.setTextContent(dependencies.els.backupGuideFile, filename ? dependencies.tFormat('backup_restore_file', { file: filename }) : '');
        dependencies.els.backupGuideFile.classList.toggle('hidden', !filename);
        dependencies.els.backupGuideWarning.classList.toggle('hidden', !restore);
        dependencies.setTextContent(dependencies.els.backupGuideWarning, dependencies.t('backup_restore_warning'));
        dependencies.els.backupGuideSteps.replaceChildren(...steps.map(key => {
            const li = dependencies.document.createElement('li');
            li.textContent = dependencies.t(key);
            return li;
        }));
        dependencies.els.backupGuideVersion.classList.toggle('hidden', variables || ![2, 6].includes(model));
        dependencies.setTextContent(dependencies.els.backupGuideVersion, dependencies.t('backup_rom_menu_note'));
        dependencies.setTextContent(dependencies.els.btnStartBackupRestore, dependencies.t('backup_restore_title'));
        dependencies.els.btnStartBackupRestore.classList.toggle('hidden', !restore);
        dependencies.setTextContent(dependencies.els.btnCancelBackupGuide, dependencies.t('cancel'));
        dependencies.els.btnCloseBackupGuide.setAttribute('aria-label', dependencies.t('cancel'));
        dependencies.setTextContent(dependencies.els.backupGuideStatus, '');
        dependencies.els.backupGuideModal.classList.remove('hidden');
        dependencies.els.backupGuideModal.setAttribute('aria-hidden', 'false');
        let started = false;
        let cancelled = false;
        let decide;
        const onStart = () => decide?.(true);
        const onCancel = () => {
            cancelled = true;
            if (!started) { decide?.(false); return; }
            dependencies.setTextContent(dependencies.els.backupGuideStatus, dependencies.t('backup_transfer_cancelling'));
            // Use the same cancellation and buffer recovery as the emergency-reset button.
            dependencies.nukeConnection(false).catch(error => dependencies.logError(error, 'Cancel transfer failed'));
        };
        dependencies.els.btnStartBackupRestore.addEventListener('click', onStart);
        dependencies.els.btnCancelBackupGuide.addEventListener('click', onCancel);
        dependencies.els.btnCloseBackupGuide.addEventListener('click', onCancel);
        try {
            if (restore) {
                dependencies.els.btnStartBackupRestore.focus();
                const confirmed = await new Promise(resolve => { decide = resolve; });
                if (!confirmed || dependencies.state.operationEpoch !== epoch) return null;
                if (receipt && !(await receipt.launch())) return null;
            }
            started = true;
            decide = null;
            dependencies.els.btnStartBackupRestore.classList.add('hidden');
            dependencies.setTextContent(dependencies.els.btnCancelBackupGuide, dependencies.t('backup_transfer_cancel'));
            dependencies.els.btnCancelBackupGuide.focus();
            const status = variables ? 'receive_variables_waiting' : restore ? (model === 3 ? 'backup_restore_auto' : 'backup_restore_wait')
                : (model === 3 ? 'backup_receive_auto' : model === 2 ? 'backup_wait_82' : 'backup_wait_8586');
            dependencies.setTextContent(dependencies.els.backupGuideStatus, dependencies.t(status));
            const result = await operation();
            if (cancelled) {
                const error = new Error('Transfer cancelled.');
                error.silent = true;
                throw error;
            }
            return result;
        } finally {
            dependencies.els.btnStartBackupRestore.removeEventListener('click', onStart);
            dependencies.els.btnCancelBackupGuide.removeEventListener('click', onCancel);
            dependencies.els.btnCloseBackupGuide.removeEventListener('click', onCancel);
            dependencies.els.backupGuideModal.classList.add('hidden');
            dependencies.els.backupGuideModal.setAttribute('aria-hidden', 'true');
            previousFocus?.focus();
        }
    }

    async function receiveVariables(receipt) {
        if (!dependencies.hasManualVariableLink(dependencies.getActiveCalcModelId())) return;
        dependencies.setButtonLoading(dependencies.els.btnReceiveVars, true);
        try {
            const handle = await dependencies.ensureCableOpen();
            const module = dependencies.state.module;
            const dir = '/downloads';
            if (!module.FS.analyzePath(dir).exists) module.FS.mkdir(dir);
            if (receipt && !(await receipt.launch())) return;
            const result = await dependencies.runGuidedLinkTransfer('receive-vars', '', () =>
                dependencies.tiBackend.receiveVariables(module, handle, dir, {
                    timeoutMs: null, useProgress: true, progressLabel: dependencies.t('receive_variables_waiting')
                }));
            if (result !== 0) throw new Error(dependencies.formatErrorResult(module, result));
            await dependencies.downloadLastReceived(module, undefined, receipt);
        } catch (error) {
            dependencies.logError(error, dependencies.t('receive_variables'));
        } finally {
            dependencies.setButtonLoading(dependencies.els.btnReceiveVars, false);
        }
    }

    return {
        getNativeBackupSteps, getNativeBackupWaitingLabel, hasManualVariableLink, runGuidedLinkTransfer, receiveVariables, getDirlistFolders, estimateBackupSize, isVarFileClass, receiveBackup, receiveOs, downloadPartialOs, dumpRom, leaveExamMode, receiveSharpDump };
}

module.exports = { createFeaturesBackup };
