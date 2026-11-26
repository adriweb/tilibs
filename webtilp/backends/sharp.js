'use strict';

function createSharpFileBackend({ runSharpOperation, saveSharpDownload, getSharpCapabilities, t, log }) {
    return {
        family: 'sharp',
        async receiveEntries(entries, receipt) {
            if (getSharpCapabilities && !getSharpCapabilities().receive) {
                log(t('sharp_legacy_limits'));
                return;
            }
            await runSharpOperation(t('sharp_receive'), async backend => {
                for (const entry of entries) {
                    saveSharpDownload(await backend.receiveVariable(entry.backendRef?.nativeEntry || entry), backend, receipt);
                }
            });
        },
        async removeEntries() { return []; }
    };
}

module.exports = { createSharpFileBackend };
