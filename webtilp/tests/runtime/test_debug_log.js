'use strict';

const { installFrontendFunctions } = require('../support/frontend_context');
const assert = require('node:assert/strict');
const vm = require('node:vm');
(async () => {
    const downloads = [], errors = [], calls = [];
    const state = {module: null};
    const button = {loading: false};
    const status = {classList: {remove() {}}};
    const context = vm.createContext({state,
        els: {btnDownloadDebugLog: button, debugLogStatus: status},
        setButtonLoading: (element, loading) => { element.loading = loading; },
        setTextContent: (element, text) => { element.textContent = text; },
        t: key => key,
        logError: error => errors.push(error),
        triggerDownload: (name, data) => downloads.push({name, data: Array.from(data)}),
        async ccallAsync(module, name) {
            assert.equal(button.loading, true);
            assert.equal(name, 'get_debug_log_path');
            assert.equal(context.getModuleCallState(module).dead, false);
            calls.push(name);
            return module.snapshot?.();
        }
    });
    installFrontendFunctions(context, ['readDebugLog', 'retireModule', 'downloadDebugLog']);
    await context.downloadDebugLog();
    assert.equal(status.textContent, 'debug_log_unavailable');
    assert.equal(downloads.length, 0);
    assert.equal(calls.length, 0); // No module creation or USB connection.

    let bytes = Uint8Array.from([65, 10, 255]);
    let path = '/home/web_user/.ticables/ticables-dbus.pkt';
    state.module = {
        FS: {readFile(request) {
            if (request.endsWith('/debug-log-path')) return path;
            assert.equal(request, path);
            if (!bytes) throw new Error('ENOENT');
            return bytes.slice();
        }},
        callState: {dead: false, markDead() { this.dead = true; }},
        snapshot() { bytes = Uint8Array.from([66, 10, 254]); return path; }
    };
    await context.downloadDebugLog();
    assert.deepEqual(downloads.pop(), {name: 'ticables-dbus.pkt', data: [66, 10, 254]});
    assert.equal(status.textContent, 'debug_log_downloaded');
    // Switching protocols must keep the data and download filename together.
    path = '/home/web_user/.ticables/ticables-dusb.pkt';
    await context.downloadDebugLog();
    assert.deepEqual(downloads.pop(), {name: 'ticables-dusb.pkt', data: [66, 10, 254]});
    // Teardown may have produced newer bytes than the last snapshot.
    bytes = Uint8Array.from([67, 10, 253]);
    context.retireModule(state.module, 'emergency reset');
    await context.downloadDebugLog();
    assert.deepEqual(downloads.pop(), {name: 'ticables-dusb.pkt', data: [67, 10, 253]});
    state.module = null;
    bytes = null;
    await context.downloadDebugLog();
    assert.deepEqual(downloads.pop(), {name: 'ticables-dusb.pkt', data: [67, 10, 253]});
    assert.equal(calls.length, 2); // The retired session needs no native call.
    context.state.lastDebugLog = null;
    state.module = {callState: {dead: true}, FS: {readFile() { throw new Error('ENOENT'); }}};
    context.getModuleCallState(state.module).markDead('test fixture');
    await context.downloadDebugLog();
    assert.equal(status.textContent, 'debug_log_unavailable');
    state.module = {callState: {dead: false}, snapshot() { throw new Error('snapshot failed'); }};
    await context.downloadDebugLog();
    assert.equal(status.textContent, 'debug_log_failed');
    assert.equal(errors.length, 1);
    assert.equal(button.loading, false);
    console.log('Debug log download: DBUS/DUSB filenames, fresh bytes, retired sessions, missing logs and failure handling passed.');
})().catch(error => {console.error(error); process.exitCode = 1;});
