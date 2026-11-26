const { createApplicationContext } = require('./runtime/context.js');
const { createFrontend } = require('./frontend.js');
const context = createApplicationContext();

/* global TILibsModule, EvoWebUsbSerial */

const { createFileBackends } = require('./backends');
const { getBackendCapabilities, getEntryPermissions, deriveSelectionActions } = require('./backends/capabilities');
const { createFileActions } = require('./features/file-actions');
const { createFileModel } = require('./features/file-model');
const { deriveControlAvailability, renderControlAvailability } = require('./features/capability-ui');
const { createWasmClient, isFatalWasmRuntimeError: isFatalRuntimeError } = require('./runtime/wasm-client.js');
const { createSession } = require('./session.js');
const { closeTISerialTransport } = require('./runtime/transports.js');

const devices = require('./catalog/devices');
const fileTypes = require('./catalog/file-types');
const locales = require('./catalog/locales');
const models = require('./catalog/models');
const keymaps = require('./catalog/keymaps');
const themes = require('./catalog/themes');
const { DEVICE_FAMILY_TI } = devices;

const state = {
    module: null,
    handle: 0,
    activeFamily: DEVICE_FAMILY_TI,
    connected: false,
    cableOpen: false,
    authorizedDevice: null,
    pendingEvoUsbDevice: null,
    pendingZeroUsbDevice: null,
    pendingHPUsbDevice: null,
    deviceModelName: '',
    deviceInfoProductName: '',
    deviceInfoEntries: [],
    features: 0,
    dirlist: [],
    nspireDirlistPreview: null,
    backupDirlistLoaded: false,
    backupDirlistGeneration: 0,
    backupDirlistInProgress: false,
    hpFileSnapshotLoaded: false,
    hpFileRefreshGeneration: 0,
    hpFileRenderGeneration: 0,
    hpPrimeProtocolVersion: null,
    sharpBackend: null,
    zeroBackend: null,
    zeroProgress: null,
    zeroVariableSnapshot: null,
    sharpConnectionGeneration: 0,
    pendingSharpUsbDevice: null,
    sharpProgress: null,
    casioStorageSupported: false,
    casioFileSnapshotLoaded: false,
    casioFlashDrive: null,
    casioFlashRefresh: null,
    casioFlashWriting: false,
    hpLegacyBackend: null,
    hpLegacyKermitEnabled: false,
    hpLegacyModelInfo: null,
    hpLegacyConnectionGeneration: 0,
    numWorksBackend: null,
    selectedFiles: [],
    logLines: [],
    sort: { key: 'name', dir: 'asc', userDefined: false },
    settings: null,
    lastProgressTs: 0,
    progressOps: new Map(),
    progressLabel: '',
    connectInProgress: false,
    connectAttempt: null,
    silentReconnectInProgress: false,
    needsReauthorize: false,
    partialOsPath: '',
    nspireOsReceiveStarted: false,
    nspireLiveScreen: null,
    handlePromise: null,
    expandedFolders: new Set(),
    lastCheckedIndex: null,
    stickyPath: '',
    stickyTableWidth: 0,
    stickyHeaderWidths: [],
    dirlistPromptPromise: null,
    offlineUpdateShown: false,
    operationEpoch: 0,
    uiLanguage: 'en'
};

const MAX_LOG_LINES = 500;

const LOCALE_CACHE = new Map([['en', locales.I18N_EN]]);

const NSPIRE_LIVE_FRAME_TIMEOUT_MS = 30000;

const CCALL_TIMEOUT_MS = 12000;
const CCALL_MIN_GAP_MS = 100;
const SUSPENDED_CCALL_GRACE_MS = 20000;
const CREATE_HANDLE_RETRY_DELAY_MS = 300;
const PROGRESS_IDLE_TIMEOUT_MS = 5000;
const AUTO_QUERY_DELAY_MS = 500;

const wasmRuntime = createWasmClient({
    getGeneration: () => state.operationEpoch,
    timeoutMs: CCALL_TIMEOUT_MS,
    minGapMs: CCALL_MIN_GAP_MS,
    suspendedGraceMs: SUSPENDED_CCALL_GRACE_MS,
    progress: {
        touch: () => { state.lastProgressTs = Date.now(); },
        lastProgress: () => state.lastProgressTs,
        start: label => context.startProgress(label),
        stop: (label, module) => { if (state.module === module) context.stopProgress(label); },
        refresh: module => { if (state.module === module) context.refreshProgressDetails(); }
    },
    beforeOperation: (module, name) => context.holdLiveScreenForOperation(module, name),
    afterCall: (module, name, returnType, args, value, isCurrent) =>
        context.recoverTiUsbOperation(module, name, returnType, value, args[0], isCurrent),
    shouldReturnBeforeCleanup: module => {
        const transport = context.getTiUsbTransport(module.__tiUsbDevice || state.authorizedDevice);
        return transport?.isDirectLink && transport.needsRecovery;
    },
    onRetire: module => {
        state.lastDebugLog = context.readDebugLog(module) || state.lastDebugLog;
    },
    onFatal: (module, error) => {
        if (state.module === module) context.handleFatalWasmRuntimeError(error);
    }
});
const session = createSession(state, wasmRuntime);

// Matches libticalcs' reserved detailed Evo Kermit error code.
const TICALCS_EVO_ERROR = 510;

const ERROR_CODE_FALLBACKS = new Map([
    [257, 'Calculator not ready'],
    [269, 'Device is busy'],
    [3, 'Read error'],
    [4, 'Read timeout'],
    [5, 'Write error'],
    [6, 'Write timeout']
]);

const els = {
    statusDot: document.getElementById('statusDot'),
    statusText: document.getElementById('statusText'),
    progressIndicator: document.getElementById('progressIndicator'),
    progressLabel: document.getElementById('progressLabel'),
    progressPercent: document.getElementById('progressPercent'),
    progressRate: document.getElementById('progressRate'),
    progressBarFill: document.getElementById('progressBarFill'),
    deviceModel: document.getElementById('deviceModel'),
    memoryInfo: document.getElementById('memoryInfo'),
    deviceInfoList: document.getElementById('deviceInfoList'),
    deviceInfoNote: document.getElementById('deviceInfoNote'),
    log: document.getElementById('log'),
    brandMark: document.querySelector('.brand-mark'),
    brandBuildInfo: document.getElementById('brandBuildInfo'),
    fileInput: document.getElementById('fileInput'),
    varTableBody: document.getElementById('varTableBody'),
    filterInput: document.getElementById('filterInput'),
    tableView: document.getElementById('tableView'),
    folderSticky: document.getElementById('folderSticky'),
    btnConnect: document.getElementById('btnConnect'),
    btnNuke: document.getElementById('btnNuke'),
    btnSettings: document.getElementById('btnSettings'),
    settingsUpdateDot: document.getElementById('settingsUpdateDot'),
    btnIsReady: document.getElementById('btnIsReady'),
    btnGetInfo: document.getElementById('btnGetInfo'),
    btnSyncClock: document.getElementById('btnSyncClock'),
    btnRefreshDirlist: document.getElementById('btnRefreshDirlist'),
    varsPanel: document.getElementById('varsPanel'),
    btnNewFolder: document.getElementById('btnNewFolder'),
    btnSendFiles: document.getElementById('btnSendFiles'),
    btnReceiveVars: document.getElementById('btnReceiveVars'),
    btnReceiveBackup: document.getElementById('btnReceiveBackup'),
    btnBackupDirlist: document.getElementById('btnBackupDirlist'),
    backupDirlistNote: document.getElementById('backupDirlistNote'),
    btnReceiveOs: document.getElementById('btnReceiveOs'),
    btnSharpRecoverOs: document.getElementById('btnSharpRecoverOs'),
    btnDownloadOsPartial: document.getElementById('btnDownloadOsPartial'),
    btnDumpRom: document.getElementById('btnDumpRom'),
    btnLeaveExam: document.getElementById('btnLeaveExam'),
    btnRecvSelected: document.getElementById('btnRecvSelected'),
    btnDeleteSelected: document.getElementById('btnDeleteSelected'),
    btnScreenshot: document.getElementById('btnScreenshot'),
    btnNspireLiveScreen: document.getElementById('btnNspireLiveScreen'),
    btnDownloadScreenshot: document.getElementById('btnDownloadScreenshot'),
    btnClearLog: document.getElementById('btnClearLog'),
    offlineBanner: document.getElementById('offlineBanner'),
    btnClearOfflineCache: document.getElementById('btnClearOfflineCache'),
    btnReloadOffline: document.getElementById('btnReloadOffline'),
    offlineBannerText: document.getElementById('offlineBannerText'),
    screenshotCanvas: document.getElementById('screenshotCanvas'),
    keysPanel: document.getElementById('keysPanel'),
    keyCodeInput: document.getElementById('keyCodeInput'),
    btnSendKey: document.getElementById('btnSendKey'),
    settingsModal: document.getElementById('settingsModal'),
    newFolderModal: document.getElementById('newFolderModal'),
    backupModal: document.getElementById('backupModal'),
    backupGuideModal: document.getElementById('backupGuideModal'),
    backupGuideTitle: document.getElementById('backupGuideTitle'),
    backupGuideFile: document.getElementById('backupGuideFile'),
    backupGuideWarning: document.getElementById('backupGuideWarning'),
    backupGuideSteps: document.getElementById('backupGuideSteps'),
    backupGuideVersion: document.getElementById('backupGuideVersion'),
    backupGuideStatus: document.getElementById('backupGuideStatus'),
    btnStartBackupRestore: document.getElementById('btnStartBackupRestore'),
    btnCancelBackupGuide: document.getElementById('btnCancelBackupGuide'),
    btnCloseBackupGuide: document.getElementById('btnCloseBackupGuide'),
    splashScreen: document.getElementById('splashScreen'),
    mainContent: document.getElementById('mainContent'),
    btnSplashConnect: document.getElementById('btnSplashConnect'),
    btnCasioFlash: document.getElementById('btnCasioFlash'),
    casioFlashError: document.getElementById('casioFlashError'),
    casioFlashDialog: document.getElementById('casioFlashDialog'),
    btnCancelCasioFlash: document.getElementById('btnCancelCasioFlash'),
    btnChooseCasioFlash: document.getElementById('btnChooseCasioFlash'),
    splashWebUsbWarning: document.getElementById('splashWebUsbWarning'),
    btnCloseSettings: document.getElementById('btnCloseSettings'),
    btnCloseNewFolder: document.getElementById('btnCloseNewFolder'),
    btnCloseBackup: document.getElementById('btnCloseBackup'),
    btnSaveSettings: document.getElementById('btnSaveSettings'),
    btnResetSettings: document.getElementById('btnResetSettings'),
    settingCableModel: document.getElementById('settingCableModel'),
    settingCalcModel: document.getElementById('settingCalcModel'),
    settingCalcHint: document.getElementById('settingCalcHint'),
    settingTimeout: document.getElementById('settingTimeout'),
    settingDelay: document.getElementById('settingDelay'),
    settingLanguage: document.getElementById('settingLanguage'),
    settingConvertScriptFiles: document.getElementById('settingConvertScriptFiles'),
    settingConvertScriptFilesField: document.getElementById('settingConvertScriptFilesField'),
    transferModal: document.getElementById('transferModal'),
    transferTableBody: document.getElementById('transferTableBody'),
    transferOverwriteAll: document.getElementById('transferOverwriteAll'),
    transferBulkLocationActions: document.getElementById('transferBulkLocationActions'),
    btnTransferAllRam: document.getElementById('btnTransferAllRam'),
    btnTransferAllArchive: document.getElementById('btnTransferAllArchive'),
    btnCloseTransfer: document.getElementById('btnCloseTransfer'),
    newFolderName: document.getElementById('newFolderName'),
    newFolderParent: document.getElementById('newFolderParent'),
    btnCancelNewFolder: document.getElementById('btnCancelNewFolder'),
    btnCreateNewFolder: document.getElementById('btnCreateNewFolder'),
    btnCancelBackup: document.getElementById('btnCancelBackup'),
    btnConfirmBackup: document.getElementById('btnConfirmBackup'),
    btnCancelTransfer: document.getElementById('btnCancelTransfer'),
    btnConfirmTransfer: document.getElementById('btnConfirmTransfer'),
    btnThemeToggle: document.getElementById('btnThemeToggle'),
    btnDownloadDebugLog: document.getElementById('btnDownloadDebugLog'),
    debugLogStatus: document.getElementById('debugLogStatus'),
    selectAllVars: document.getElementById('selectAllVars'),
    backupFormatBackup: document.getElementById('backupFormatBackup'),
    backupFormatTigroup: document.getElementById('backupFormatTigroup'),
    tigroupOptions: document.getElementById('tigroupOptions'),
    backupIncludeRam: document.getElementById('backupIncludeRam'),
    backupIncludeArchive: document.getElementById('backupIncludeArchive'),
    backupIncludeFlash: document.getElementById('backupIncludeFlash'),
    backupModalOverlay: document.getElementById('backupModalOverlay'),
    backupModalOverlayText: document.getElementById('backupModalOverlayText'),
    toastContainer: document.getElementById('toastContainer'),
    connectionHelpModal: document.getElementById('connectionHelpModal'),
    connectionHelpTitle: document.getElementById('connectionHelpTitle'),
    connectionHelpBody: document.getElementById('connectionHelpBody'),
    btnCloseConnectionHelp: document.getElementById('btnCloseConnectionHelp'),
    previewModal: document.getElementById('previewModal'),
    previewTitle: document.getElementById('previewTitle'),
    previewMeta: document.getElementById('previewMeta'),
    previewControls: document.getElementById('previewControls'),
    previewReindent: document.getElementById('previewReindent'),
    previewReindentLabel: document.getElementById('previewReindentLabel'),
    previewImage: document.getElementById('previewImage'),
    previewContent: document.getElementById('previewContent'),
    btnClosePreview: document.getElementById('btnClosePreview'),
    btnDownloadPreview: document.getElementById('btnDownloadPreview'),
    previewBasicDownloads: document.getElementById('previewBasicDownloads'),
    previewDownloadLabel: document.getElementById('previewDownloadLabel'),
    btnDownloadPreviewEvo: document.getElementById('btnDownloadPreviewEvo'),
    btnDownloadPreviewLegacy: document.getElementById('btnDownloadPreviewLegacy'),
    btnDismissPreview: document.getElementById('btnDismissPreview')
};


document.addEventListener('click', event => {
    const row = event.target.closest('tr');
    if (row && row.closest('#varTableBody')) {
        return;
    }
    document.querySelectorAll('#varTableBody tr.is-active').forEach(activeRow => {
        activeRow.classList.remove('is-active');
    });
});

// CK's .hpappdir representation stores the three core sections separately.
// The calculator receives one APP payload: BE lengths, unchanged core bytes,
// then resource sections containing a NUL-terminated UTF-16LE name and bytes.

// Wait for our isolation-capable worker, including upgrades from the old offline
// worker. A controller alone is insufficient: it may still serve without headers.

async function bootstrap() {
    context.initTheme();
    if (await context.prepareServiceWorker()) return;
    context.applyUrlOverrides();
    try {
        await context.applyTranslations();
    } catch (err) {
        console.warn('[WebTILP] Translation setup failed, continuing with English fallback.', err);
        state.uiLanguage = 'en';
        document.documentElement.lang = 'en';
    }
    context.bindEvents();
    context.loadBuildInfo();
    context.seedSettingsForm();
    context.updateSendFilesButtonState();
    context.updateSelectionActionButtons();
    context.updateKeyControlsState(false);
    context.updateTransportSplashState();
    document.body.classList.remove('initializing');
    document.body.removeAttribute('aria-busy');
    context.autoConnectIfAuthorized().catch(error => context.logError(error, 'Auto-connect failed'));
    window.addEventListener('resize', context.updateScreenshotCanvasScale);
}

context.provide({
    ...devices,
    ...fileTypes,
    ...locales,
    ...models,
    ...keymaps,
    ...themes,
    createFileBackends,
    getBackendCapabilities,
    getEntryPermissions,
    deriveSelectionActions,
    createFileActions,
    createFileModel,
    deriveControlAvailability,
    renderControlAvailability,
    createWasmClient,
    isFatalRuntimeError,
    createSession,
    closeTISerialTransport,
    state,
    MAX_LOG_LINES,
    currentDropTarget: null,
    stickyHideThreshold: null,
    stickyVisible: false,
    dropzoneActive: false,
    stickyUpdateScheduled: false,
    lastDropTs: 0,
    LOCALE_CACHE,
    CCALL_TIMEOUT_MS,
    NSPIRE_LIVE_FRAME_TIMEOUT_MS,
    CCALL_MIN_GAP_MS,
    SUSPENDED_CCALL_GRACE_MS,
    CREATE_HANDLE_RETRY_DELAY_MS,
    PROGRESS_IDLE_TIMEOUT_MS,
    AUTO_QUERY_DELAY_MS,
    wasmRuntime,
    session,
    TICALCS_EVO_ERROR,
    ERROR_CODE_FALLBACKS,
    els,
    tivarsLibPromise: null,
    webLunaPromise: null,
    previewHighlighterPromise: null,
    previewSession: null,
    previewRenderId: 0,
    bootstrap
});
context.provide(createFrontend(context));
state.settings = context.loadSettings();

bootstrap().catch(err => {
    document.body.classList.remove('initializing');
    document.body.removeAttribute('aria-busy');
    console.error('[WebTILP] Bootstrap failed', err);
});

if (navigator.usb) {
    navigator.usb.addEventListener('disconnect', context.handleTransportDisconnect);
    navigator.usb.addEventListener('connect', context.handleTransportConnect);
}
if (navigator.serial) {
    navigator.serial.addEventListener('disconnect', context.handleTransportDisconnect);
    navigator.serial.addEventListener('connect', context.handleTransportConnect);
}
if (navigator.hid) {
    navigator.hid.addEventListener('disconnect', event => {
        if (context.isHPPrimeDevice(event.device)) {
            context.handleTransportDisconnect(event);
        }
    });
    navigator.hid.addEventListener('connect', event => {
        if (context.isHPPrimeDevice(event.device)) {
            context.handleTransportConnect(event);
        }
    });
}
if (!self.isSecureContext) {
    context.setStatus('status_insecure_context', false);
    context.log(context.t('transport_secure_context_error'));
} else if (navigator.usb) {
    context.setStatus('idle', false);
} else if (navigator.serial) {
    context.setStatus('status_webserial_only', false);
    context.log('WebUSB is not available in this browser. WebSerial-only mode supports TI-83/84 Evo, old HP 03f0:0121 calculators, and explicitly selected GrayLink serial cables.');
} else if (navigator.hid) {
    context.setStatus('idle', false);
    context.log(context.t('hp_prime_webhid_only_mode'));
} else {
    context.setStatus('status_webusb_unsupported', false);
    context.log('WebUSB is not available in this browser. Use a WebUSB-compatible browser for full calculator support.');
}
