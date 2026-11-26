'use strict';

const { createFrontend } = require('../../frontend');
const { createApplicationContext } = require('../../runtime/context');
const { createWasmClient } = require('../../runtime/wasm-client');
const { createSession } = require('../../session');
const catalogs = Object.assign({},
    require('../../catalog/devices'), require('../../catalog/models'),
    require('../../catalog/file-types'), require('../../catalog/keymaps'),
    require('../../catalog/locales'), require('../../catalog/themes'));
const instances = new WeakMap();

// Import the production factories directly. Tests choose which real methods to
// install and supply the remaining dependencies as mocks in the same object.
function installFrontendFunctions(context, ...names) {
    let methods = instances.get(context);
    if (!methods) {
        for (const [key, value] of Object.entries(catalogs)) {
            if (!Object.hasOwn(context, key)) context[key] = value;
        }
        const nativeCall = Object.hasOwn(context, 'ccallAsync') ? context.ccallAsync : null;
        context.state ??= {};
        context.state.progressOps ??= new Map();
        context.els ??= {};
        if (nativeCall && !Object.hasOwn(context, 'runWasmOperation')) {
            context.runWasmOperation = (_module, operation) => {
                const generation = context.session.capture();
                return operation((...args) => context.ccallAsync(_module, ...args),
                    { assertCurrent: () => context.session.assertCurrent(generation) });
            };
        }
        context.state.operationEpoch ??= 0;
        context.previewRenderId ??= 0;
        context.previewSession ??= null;
        context.LOCALE_CACHE ??= new Map([['en', context.I18N_EN]]);
        context.CREATE_HANDLE_RETRY_DELAY_MS ??= 300;
        context.PROGRESS_IDLE_TIMEOUT_MS ??= 5000;
        context.AUTO_QUERY_DELAY_MS ??= 500;
        context.MAX_LOG_LINES ??= 500;
        context.isFatalRuntimeError ??= require('../../runtime/wasm-client').isFatalWasmRuntimeError;
        context.createFileModel ??= require('../../features/file-model').createFileModel;
        context.getBackendCapabilities ??= require('../../backends/capabilities').getBackendCapabilities;
        context.getEntryPermissions ??= require('../../backends/capabilities').getEntryPermissions;
        context.deriveSelectionActions ??= require('../../backends/capabilities').deriveSelectionActions;
        context.deriveControlAvailability ??= require('../../features/capability-ui').deriveControlAvailability;
        context.renderControlAvailability ??= require('../../features/capability-ui').renderControlAvailability;
        context.createFileBackends ??= require('../../backends').createFileBackends;
        context.closeTISerialTransport ??= require('../../runtime/transports').closeTISerialTransport;
        context.createFileActions ??= require('../../features/file-actions').createFileActions;
        const platform = Object.create(globalThis);
        platform.globalThis = context;
        const deps = createApplicationContext(context, platform);
        context.wasmRuntime ??= createWasmClient({
            getGeneration: () => context.state.operationEpoch,
            beforeOperation: (module, name) => deps.holdLiveScreenForOperation?.(module, name),
            afterCall: (module, name, returnType, args, value, isCurrent) =>
                deps.recoverTiUsbOperation?.(module, name, returnType, value, args[0], isCurrent) ?? value,
            shouldReturnBeforeCleanup: module => {
                const transport = deps.getTiUsbTransport?.(module.__tiUsbDevice || context.state.authorizedDevice);
                return transport?.isDirectLink && transport.needsRecovery;
            },
            progress: {
                touch: () => { context.state.lastProgressTs = Date.now(); },
                lastProgress: () => context.state.lastProgressTs,
                start: label => context.startProgress?.(label),
                stop: label => context.stopProgress?.(label),
                refresh: () => context.refreshProgressDetails?.()
            },
            onRetire: module => {
                context.state.lastDebugLog = deps.readDebugLog?.(module) || context.state.lastDebugLog;
            },
            onAbandoned: (...args) => deps.watchAbandonedCcall?.(...args),
            onFatal: (module, error) => deps.handleFatalWasmRuntimeError?.(error),
            minGapMs: context.CCALL_MIN_GAP_MS ?? 0,
            suspendedGraceMs: context.SUSPENDED_CCALL_GRACE_MS,
            setTimer: context.setTimeout, clearTimer: context.clearTimeout,
            sleep: context.sleep,
            now: context.Date?.now?.bind(context.Date),
            warn: context.console?.warn?.bind(context.console),
            timeoutMs: Object.hasOwn(context, 'CCALL_TIMEOUT_MS') ? context.CCALL_TIMEOUT_MS : 12000
        });
        context.session ??= createSession(context.state, context.wasmRuntime);
        methods = createFrontend(deps);
        instances.set(context, methods);
        for (const [name, method] of Object.entries(methods)) {
            if (!Object.hasOwn(context, name)) context[name] = method;
        }
    }
    for (const name of names.flat()) {
        if (!methods[name]) throw new Error(`Unknown frontend method: ${name}`);
        context[name] = methods[name];
    }
    return context;
}

module.exports = { installFrontendFunctions };
