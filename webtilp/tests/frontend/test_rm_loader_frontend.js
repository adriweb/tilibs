'use strict';

const { installFrontendFunctions } = require('../support/frontend_context');
const assert = require('node:assert/strict');
const vm = require('node:vm');
(async () => {
    for (const calcModel of ['casio-rm7000', 'casio-rm9000']) {
        const context = vm.createContext({ state: { settings: { calcModel } }, window: { location: {} } });
        installFrontendFunctions(context, 'connect');
        installFrontendFunctions(context, 'autoConnectIfAuthorized');
        // Any normal TI/Cahute/USB/serial setup would throw in this context.
        await context.autoConnectIfAuthorized();
        assert.equal(context.window.location.href, undefined, 'native RM never auto-connects or navigates');
        await context.connect();
        assert.equal(context.window.location.href, 'rm-loader.html');
    }
    const context = vm.createContext({ CABLE_SILVERLINK: '4', CABLE_GRAYLINK: '1', CABLE_DIRECTLINK: '5' });
    installFrontendFunctions(context, 'sortCalcOptions');
    installFrontendFunctions(context, 'getCalcOptionsForCable');
    for (const cable of ['auto', '1', '4', '5']) {
        const values = context.getCalcOptionsForCable(cable).map(option => option.value);
        for (const model of ['casio-rm7000', 'casio-rm9000']) assert.ok(values.includes(model), `${model} remains manually selectable with cable ${cable}`);
    }
    console.log('RM frontend: manual model selection routes Connect to the loader; no automatic probing or splash shortcut.');
})().catch(error => { console.error(error); process.exitCode = 1; });
