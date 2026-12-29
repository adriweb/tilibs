'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const app = fs.readFileSync(require.resolve('../app.js'), 'utf8');
const native = fs.readFileSync(require.resolve('../../libticalcs/trunk/src/calc_8x.cc'), 'utf8');

function extractFunction(name) {
    let start = app.indexOf(`async function ${name}(`);
    if (start < 0) start = app.indexOf(`function ${name}(`);
    assert.notEqual(start, -1);
    const bodyStart = app.indexOf(') {', start) + 2;
    let depth = 0;
    for (let i = bodyStart; i < app.length; i++) {
        if (app[i] === '{') depth++;
        if (app[i] === '}') depth--;
        if (!depth) return app.slice(start, i + 1);
    }
    throw new Error(`Unterminated function ${name}`);
}

function element() {
    const classes = new Set();
    return {
        disabled: false, dataset: {},
        classList: {
            add: name => classes.add(name),
            remove: name => classes.delete(name),
            contains: name => classes.has(name),
            toggle(name, on) { if (on) classes.add(name); else classes.delete(name); }
        }
    };
}

const els = Object.fromEntries([
    'varsPanel', 'btnRefreshDirlist', 'btnIsReady', 'btnScreenshot',
    'btnReceiveBackup', 'btnNewFolder', 'btnSyncClock', 'btnDumpRom',
    'btnBackupDirlist', 'backupDirlistNote', 'btnGetInfo', 'deviceInfoNote'
].map(name => [name, element()]));
let features = 0;
let language = 'en';
let infoRequests = 0;
let modelId = 0;
let consent = true;
let receives = 0;
let parses = 0;
let receiveResult = 0;
let parseResult = 0;
let disconnectedDuringReceive = false;
const unlinked = [];
let confirms = 0;
let sends = 0;
let capabilityReads = 0;
let listings = 0;
let rendered = 0;
const state = {
    activeFamily: 'ti', handle: 1, features: 0, dirlist: [], dirlistPromptPromise: null,
    expandedFolders: new Set(),
    operationEpoch: 0, backupDirlistLoaded: false, backupDirlistGeneration: 0,
    module: { FS: { readFile: path => path === '/last_recv_path.txt' ? '/dirlist-backup.bin' : '{"vars":[],"apps":[]}', unlink(path) {unlinked.push(path);} } }
};
const context = vm.createContext({
    state, els, DEVICE_FAMILY_TI: 'ti',
    document: { getElementById: () => null },
    isHPPrimeActive: () => false, isHPLegacyActive: () => false,
    isNumWorksActive: () => false, isCasioActive: () => false,
    isNspireActive: () => false,
    getActiveCalcModelId: () => modelId,
    formatErrorResult: (_m, result) => String(result),
    ensureCableOpen: async () => 1, ensureHandle: async () => 1,
    initModule: async () => state.module, authorizeDevice: async () => {},
    async ccallAsync(_module, name) {
        if (name === 'calc_get_info_string') { infoRequests++; return ''; }
        if (name === 'calc_features') { capabilityReads++; return features; }
        if (name === 'calc_recv_backup') { receives++; if (disconnectedDuringReceive) state.operationEpoch++; return receiveResult; }
        if (name === 'calc_backup_dirlist_json') { parses++; return parseResult; }
        assert.equal(name, 'calc_dirlist_json');
        listings++;
        return 0;
    },
    isTi92Selected: () => false, promptCableMismatchResolution: () => false,
    updateKeyControlsState() {}, clearKeyMapDataList() {},
    getActiveKeyMapConfig: () => null,
    updateNspireOsButtons() {}, updateSelectionActionButtons() {},
    updateFileInputAccept() {},
    setTiUiState() {}, setHPPrimeUiState() {}, setNumWorksUiState() {},
    setCasioUiState() {}, setHPLegacyUiState() {},
    renderDirlist() { rendered++; },
    log() {}, logError(error) { throw error; },
    t: value => `${language}:${value}`, confirm() { confirms++; return consent; },
    ensureSilverlinkModelSelected: () => true,
    isCeBundleFile: () => false,
    buildTransferPlan: async () => [{ path: '/file.82p', fileClass: 'var' }],
    async performTransfers() { sends++; return { successCount: 1 }; },
    setSelectedFiles() {}
});
vm.runInContext(app.slice(app.indexOf('const FEATURE_FLAGS ='), app.indexOf('const TIG_MODE ='))
    + '\nglobalThis.flags = FEATURE_FLAGS;', context);
for (const name of ['setButtonLoading', 'updateDeviceInfoCapability', 'applyActiveFamilyUiState', 'updateCapabilities',
    'getDeviceInfo', 'formatVariableDisplayName', 'setBackupDirlist', 'transferBackupWithDirlist',
    'refreshBackupDirlist', 'beginNspireDirlistPreview', 'refreshDirlist', 'ensureDirlistLoadedWithPrompt', 'processIncomingTransfers']) {
    vm.runInContext(extractFunction(name), context);
}

async function checkNspireProgress() {
    const module = state.module;
    const previous = [{name: 'previous.tns'}];
    const finished = [{name: 'first.tns'}, {name: 'second.tns'}];
    const selection = new Set(['previous']);
    let renderPending;
    let handleUpdate;
    let completeListing;
    let displayed, restoredSelection;
    features = context.flags.OPS_DIRLIST;
    modelId = 15;
    context.isNspireActive = () => true;
    context.getSelectedVarKeys = () => selection;
    context.renderDirlist = (entries, keys) => {
        displayed = state.nspireDirlistPreview?.entries.map(entry => entry.name) ?? entries.map(entry => entry.name);
        restoredSelection = keys;
    };
    context.setTimeout = callback => { renderPending = callback; return 1; };
    context.clearTimeout = () => { renderPending = null; };
    context.ccallAsync = async (_module, name, _type, _types, args) => {
        if (name === 'calc_features') return features;
        assert.equal(name, 'calc_dirlist_json');
        assert.equal(args[2], 1);
        handleUpdate = module.__nspireDirlistUpdate;
        return new Promise(resolve => { completeListing = resolve; });
    };
    module.FS.readFile = () => JSON.stringify({vars: finished, apps: []});

    for (const result of [0, 42]) {
        state.dirlist = previous;
        const refresh = context.refreshDirlist({manual: true});
        await new Promise(resolve => setImmediate(resolve));
        handleUpdate(JSON.stringify({name: 'folder', folder: ''}), null);
        handleUpdate(JSON.stringify({name: 'abandoned.tns', folder: 'folder'}), null);
        renderPending();
        assert.deepEqual(Array.from(displayed), ['folder', 'abandoned.tns']);
        assert.equal(els.btnRefreshDirlist.disabled, true, 'refresh stays disabled while rows arrive');
        assert.equal(state.dirlist, previous, 'partial rows cannot become the authoritative listing');
        handleUpdate(null, 'folder');
        handleUpdate(JSON.stringify({name: 'retried.tns', folder: 'folder'}), null);
        renderPending();
        assert.deepEqual(Array.from(displayed), ['folder', 'retried.tns']);
        handleUpdate(JSON.stringify({name: 'queued.tns', folder: ''}), null);
        completeListing(result);
        await refresh;
        assert.deepEqual(Array.from(displayed), (result === 0 ? finished : previous).map(entry => entry.name));
        assert.equal(els.btnRefreshDirlist.disabled, false);
        assert.equal(restoredSelection, selection);
        assert.equal(renderPending, null);
        assert.equal(module.__nspireDirlistUpdate, null);
        handleUpdate(JSON.stringify({name: 'stale.tns', folder: ''}), null);
        assert.equal(renderPending, null);
    }
}

async function main() {
    assert.equal(context.formatVariableDisplayName({kind: 'backup-var', name: 'xStat', type_name: 'List'}), 'xStat');
    for (const model of ['TI82', 'TI85', 'TI83', 'TI86']) {
        const match = native.match(new RegExp(`CALC_${model},[\\s\\S]*?\\n\\s*(OPS_[\\s\\S]*?),\\n\\s*PRODUCT_ID_`));
        assert.ok(match, `${model} native capabilities found`);
        const names = match[1].replace(/\/\*[\s\S]*?\*\//g, '').match(/\b(?:OPS|FTS)_\w+/g);
        features = names.reduce((mask, name) => mask | (context.flags[name] || 0), 0);
        modelId = {TI82: 2, TI85: 6, TI83: 3, TI86: 7}[model];
        const supported = model === 'TI83' || model === 'TI86';
        assert.equal(Boolean(features & context.flags.OPS_DIRLIST), supported, model);
        state.dirlist = [];
        state.backupDirlistLoaded = false;
        await context.updateCapabilities();
        assert.equal(els.varsPanel.classList.contains('hidden'), !supported, model);
        assert.equal(els.btnSyncClock.classList.contains('hidden'), true, `${model} has no clock sync`);
        assert.equal(els.deviceInfoNote.classList.contains('hidden'), false, `${model} has no VER`);
        assert.equal(els.btnGetInfo.disabled, true);
        await context.getDeviceInfo();
        assert.equal(infoRequests, 0, 'unsupported models never call the native info operation');
        assert.equal(els.btnGetInfo.disabled, true, 'loading cleanup preserves capability state');
        language = 'fr';
        context.applyActiveFamilyUiState({ tiCapabilitiesKnown: true });
        assert.equal(els.deviceInfoNote.textContent, 'fr:device_info_unsupported');
        assert.equal(els.btnGetInfo.title, els.deviceInfoNote.textContent);
        language = 'en';
        assert.equal(els.btnRefreshDirlist.disabled, false, model);
        assert.equal(els.btnReceiveBackup.disabled, false, 'native backup remains available');
        context.applyActiveFamilyUiState({ tiCapabilitiesKnown: true });
        assert.equal(els.varsPanel.classList.contains('hidden'), !supported, 'translation preserves visibility');

        const oldConfirms = confirms;
        const oldListings = listings;
        await context.ensureDirlistLoadedWithPrompt();
        assert.equal(confirms - oldConfirms, Number(supported), 'only supported models prompt');
        assert.equal(listings - oldListings, Number(supported), 'only supported models list');

        const beforeManual = listings;
        await context.refreshDirlist();
        assert.equal(listings - beforeManual, Number(supported), 'direct refresh also checks capabilities');
        assert.equal(els.btnRefreshDirlist.disabled, false, 'loading cleanup preserves disabled state');
        assert.equal(els.btnRefreshDirlist.classList.contains('loading'), false);

        const beforeSend = { sends, confirms, listings, capabilityReads };
        await context.processIncomingTransfers([{ name: 'file.82p' }], { useModal: false });
        assert.equal(sends - beforeSend.sends, 1, 'transfer still runs');
        assert.equal(confirms - beforeSend.confirms, Number(supported));
        assert.equal(listings - beforeSend.listings, supported ? 2 : 0, 'pre/post transfer listing respects capabilities');
        assert.equal(capabilityReads - beforeSend.capabilityReads, supported ? 3 : 1,
            'unsupported transfers do not enter the post-transfer refresh');


        assert.equal(els.btnBackupDirlist.classList.contains('hidden'), supported);
        if (!supported) {
            const startReceives = receives;
            consent = false;
            await context.refreshDirlist({ manual: true });
            assert.equal(receives, startReceives, 'declining sends no backup request');
            assert.equal(state.backupDirlistLoaded, false);
            consent = true;
            await context.refreshDirlist({ manual: true });
            assert.equal(receives, startReceives + 1);
            assert.equal(state.backupDirlistLoaded, true, 'empty backup listing still counts as loaded');
            assert.equal(els.varsPanel.classList.contains('hidden'), false);
            assert.equal(els.backupDirlistNote.classList.contains('hidden'), false);
            assert.equal(els.btnBackupDirlist.classList.contains('loading'), false);
            assert.ok(unlinked.includes('/dirlist-backup.bin') && unlinked.some(path => /^\/backup-dirlist-\d+\.json$/.test(path)));
            context.applyActiveFamilyUiState({ tiCapabilitiesKnown: true });
            await context.updateCapabilities();
            assert.equal(els.varsPanel.classList.contains('hidden'), false, 'snapshot survives capability/translation refresh');
            for (const failure of ['receive', 'parse']) {
                context.setBackupDirlist([{kind: 'backup-var', name: 'Previous'}]);
                receiveResult = failure === 'receive' ? 42 : 0;
                parseResult = failure === 'parse' ? -4 : 0;
                const oldParses = parses;
                await context.refreshDirlist({ manual: true });
                assert.equal(state.backupDirlistLoaded, false, `${failure} clears the previous listing`);
                assert.equal(state.dirlist.length, 0);
                assert.equal(els.varsPanel.classList.contains('hidden'), true);
                if (failure !== 'parse') assert.equal(parses, oldParses, 'failed or stale receive is not parsed');
                assert.equal(state.backupDirlistInProgress, false);
            }
            receiveResult = parseResult = 0;
            const oldParses = parses;
            disconnectedDuringReceive = true;
            await context.refreshDirlist({ manual: true });
            assert.equal(parses, oldParses, 'a disconnected receive is not parsed');
            assert.equal(state.backupDirlistLoaded, false);
            disconnectedDuringReceive = false;
        }

        context.applyActiveFamilyUiState();
        assert.equal(els.varsPanel.classList.contains('hidden'), false, 'next family starts with a visible panel');
        assert.equal(els.deviceInfoNote.classList.contains('hidden'), true, 'unknown capabilities clear the message');
        assert.equal(els.btnGetInfo.disabled, false, 'a new connection can request info');
    }
    features = context.flags.OPS_VERSION | context.flags.OPS_CLOCK;
    await context.updateCapabilities();
    assert.equal(els.btnSyncClock.classList.contains('hidden'), false, 'clock support reveals the button');
    assert.equal(els.btnSyncClock.disabled, false);
    context.applyActiveFamilyUiState({ tiCapabilitiesKnown: true });
    assert.equal(els.btnSyncClock.classList.contains('hidden'), false, 'translation preserves clock visibility');
    context.applyActiveFamilyUiState();
    assert.equal(els.btnSyncClock.classList.contains('hidden'), true, 'a new connection starts with clock sync hidden');
    await context.updateCapabilities();
    assert.equal(els.btnSyncClock.classList.contains('hidden'), false, 'capability discovery restores clock sync');
    features = context.flags.OPS_VERSION;
    await context.updateCapabilities();
    assert.equal(els.btnSyncClock.classList.contains('hidden'), true, 'losing clock support hides the button again');
    assert.equal(els.btnSyncClock.disabled, true);
    state.module._consume_cable_reopen_flag = () => 0;
    await context.getDeviceInfo();
    assert.equal(infoRequests, 1, 'supported TI models still request info');
    assert.equal(els.deviceInfoNote.classList.contains('hidden'), true, 'a transient empty response is not unsupported');
    assert.equal(els.btnGetInfo.disabled, false, 'supported models can retry');
    state.features = 0;
    for (const family of ['hp-prime', 'hp-legacy', 'numworks', 'casio', 'sharp']) {
        state.activeFamily = family;
        context.updateDeviceInfoCapability(true);
        assert.equal(els.deviceInfoNote.classList.contains('hidden'), true, `${family} uses its own backend`);
        assert.equal(els.btnGetInfo.disabled, false);
    }
    state.activeFamily = 'ti';
    modelId = 2;
    features = 0;
    const unsupportedReceives = receives;
    await context.refreshDirlist({manual: true});
    assert.equal(receives, unsupportedReceives, 'no backup capability means no fallback');
    modelId = 9; features = context.flags.OPS_BACKUP;
    await context.refreshDirlist({manual: true});
    assert.equal(receives, unsupportedReceives, 'unimplemented model format means no fallback');
    assert.ok(rendered > 0, 'supported directory responses still render');

    context.setBackupDirlist([{kind: 'backup-var', name: 'Previous'}]);
    let finishParse;
    context.ccallAsync = () => new Promise(resolve => { finishParse = resolve; });
    const olderTransfer = context.transferBackupWithDirlist(state.module, '/old.82b', async () => 0);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(typeof finishParse, 'function');
    assert.equal(await context.transferBackupWithDirlist(state.module, '/new.82b', async () => 4), 4);
    finishParse(0);
    assert.equal(await olderTransfer, 0);
    assert.equal(state.backupDirlistLoaded, false, 'a delayed parse cannot republish a snapshot after a newer failure');
    await checkNspireProgress();
    console.log('TI directory-list tests passed (TI-82/85, TI-83/86, and Nspire progress and fallback)');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
