'use strict';

function createZeroBackend(dependencies) {
    async function connectZero(device) {
        const backend = new dependencies.globalThis.WebTILPZero.ZeroBackend(device.serialPort);
        const info = await backend.connect();
        const files = await backend.listFiles();
        dependencies.state.zeroBackend = backend;
        dependencies.state.activeFamily = dependencies.DEVICE_FAMILY_ZERO;
        dependencies.state.authorizedDevice = device;
        dependencies.state.cableOpen = true;
        dependencies.renderZeroInfo(info);
        dependencies.renderZeroFiles(files);
        dependencies.setConnected(true);
        dependencies.setStatus('status_connected', true);
    }

    function renderZeroInfo(info) {
        const labels = {
            name: 'zero_device_name', hardwareVersion: 'zero_hardware_version',
            firmwareVersion: 'zero_firmware_version', protocolVersion: 'zero_protocol_version'
        };
        dependencies.state.deviceInfoEntries = Object.entries(labels).map(([field, label]) => ({
            key: dependencies.t(label), value: info[field] || dependencies.t('unknown')
        }));
        dependencies.state.deviceModelName = 'Zero ZGC4';
        dependencies.state.features = dependencies.FEATURE_FLAGS.OPS_DELVAR;
        dependencies.renderDeviceInfo(dependencies.state.deviceInfoEntries);
        dependencies.updateDeviceModelDisplay();
        dependencies.applyActiveFamilyUiState();
    }

    function renderZeroFiles(files) {
        const fileEntries = files.map(file => {
            const previewKind = dependencies.globalThis.WebTILPZeroPreview?.exchangePreviewKind(file);
            const typeName = previewKind === 'zerobasic' ? dependencies.t('zero_type_zerobasic')
                : (dependencies.getEntryExtension(file).toUpperCase() || dependencies.t('file'));
            return { ...file, folder: '', kind: 'zero', type: 0, type_name: typeName, is_folder: 0, attr: 0 };
        });
        const variableEntries = (dependencies.state.zeroVariableSnapshot || []).map(entry => ({
            ...entry, folder: '', kind: 'zero-var', type_name: dependencies.t(`zero_type_${entry.type}`), is_folder: 0, attr: 0
        }));
        dependencies.state.dirlist = [...fileEntries, ...variableEntries];
        dependencies.renderDirlist(dependencies.state.dirlist);
    }

    async function refreshZeroFiles(backend, includeVariables = false) {
        const files = await backend.listFiles();
        const codec = dependencies.globalThis.WebTILPZeroPreview;
        if (includeVariables && codec) {
            const stateFiles = await backend.readVariableState();
            if (dependencies.state.zeroBackend !== backend) return;
            const variables = [];
            for (const [path, bytes] of stateFiles) {
                try {
                    variables.push(...codec.decodeState(path, bytes));
                } catch (error) {
                    dependencies.logError(new Error(`${path}: ${error.message}`), dependencies.t('zero_failed'));
                }
            }
            dependencies.state.zeroVariableSnapshot = variables;
            dependencies.els.btnBackupDirlist?.classList.add('hidden');
            dependencies.els.backupDirlistNote?.classList.toggle('hidden', !variables.length);
        }
        if (dependencies.state.zeroBackend === backend) dependencies.renderZeroFiles(files);
    }

    async function runZeroOperation(label, action) {
        const backend = dependencies.state.zeroBackend;
        if (!backend || backend.busy || dependencies.state.progressOps.size) {
            dependencies.log(dependencies.t('zero_busy'));
            return;
        }
        dependencies.state.zeroProgress = null;
        dependencies.startProgress(label);
        const onProgress = (completed, total) => {
            if (dependencies.state.zeroBackend !== backend) return;
            dependencies.state.zeroProgress = { completed, total };
            dependencies.refreshProgressDetails();
        };
        try {
            await action(backend, onProgress);
        } catch (error) {
            if (dependencies.state.zeroBackend === backend) {
                dependencies.logError(error, dependencies.t('zero_failed'));
                if (!backend.opened) dependencies.handleTransportDisconnect({ port: backend.port });
            }
        } finally {
            if (dependencies.state.zeroBackend === backend) dependencies.state.zeroProgress = null;
            dependencies.stopProgress(label);
        }
    }

    async function sendZeroFiles(files, receipt) {
        if (!files.length) return;
        await dependencies.runZeroOperation(dependencies.t('send_selected_files'), async (backend, onProgress) => {
            const { uploadName, MAX_FILE_SIZE } = dependencies.globalThis.WebTILPZero;
            const pending = new Map();
            for (const file of files) {
                if (/\.bin$/i.test(file.name)) throw new Error(dependencies.t('zero_firmware_use_updater'));
                const name = uploadName(file.name);
                if (!file.size) throw new Error(dependencies.tFormat('zero_empty_file', { name: file.name }));
                if (file.size > MAX_FILE_SIZE) throw new Error(`${file.name} exceeds ${dependencies.formatBytes(MAX_FILE_SIZE)}.`);
                if (pending.has(name)) throw new Error(dependencies.tFormat('source_conversion_name_conflict', { name }));
                pending.set(name, file);
            }
            const existing = new Set((await backend.listFiles()).map(file => file.name.toUpperCase()));
            for (const [name, file] of pending) {
                if (existing.has(name) && !dependencies.confirm(dependencies.tFormat('zero_overwrite', { name }))) continue;
                if (receipt && !(await receipt.launch())) return;
                const data = new Uint8Array(await file.arrayBuffer());
                await backend.upload(name, data, onProgress);
                receipt?.record(data.byteLength);
            }
            if (dependencies.state.zeroBackend === backend) dependencies.setSelectedFiles([]);
            await dependencies.refreshZeroFiles(backend);
        });
    }

    async function downloadZeroFiles(files, receipt) {
        await dependencies.runZeroOperation(dependencies.t('receive_selected'), async (backend, onProgress) => {
            for (const file of files) {
                if (receipt && !(await receipt.launch())) return;
                const data = await backend.download(file, onProgress);
                if (dependencies.state.zeroBackend !== backend) return;
                dependencies.triggerDownload(file.name, data, receipt);
            }
        });
    }

    async function deleteZeroFiles(files) {
        await dependencies.runZeroOperation(dependencies.t('delete_selected'), async backend => {
            for (const file of files) await backend.delete(file);
            await dependencies.refreshZeroFiles(backend);
        });
    }
    return { connectZero, renderZeroInfo, renderZeroFiles, refreshZeroFiles, runZeroOperation, sendZeroFiles, downloadZeroFiles, deleteZeroFiles };
}

module.exports = { createZeroBackend };
