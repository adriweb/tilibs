'use strict';

function createTiUsbTransport(dependencies) {
    const tiUsbTransports = new WeakMap();
    function getTiUsbTransport(device) { return tiUsbTransports.get(device); }

    function installTiUsbTransport(device) {
        if (device?.vendorId !== 0x0451
            || (device.productId !== dependencies.PID_SILVERLINK && !dependencies.TI84P_FAMILY_PIDS.has(device.productId))) return null;
        const isSilverLink = device.productId === dependencies.PID_SILVERLINK;
        const label = isSilverLink ? 'SilverLink' : 'DirectLink';
        if (tiUsbTransports.has(device)) return tiUsbTransports.get(device);
        const raw = Object.fromEntries(['transferIn', 'transferOut', 'clearHalt'].map(name => [name, device[name].bind(device)]));
        const pending = new Set();
        let poisoned = false;
        let aborting = null;
        let recovering = null;
        let configuration;
        let interfaces = [];
        const capture = () => {
            if (!device.configuration) return;
            configuration = device.configuration.configurationValue;
            const claimed = device.configuration.interfaces.filter(iface => iface.claimed)
                .map(iface => ({ number: iface.interfaceNumber, alternate: iface.alternate }));
            if (claimed.length) interfaces = claimed; // Retain the pipes across native close.
        };
        const abort = () => {
            if (aborting) return aborting;
            if (transport.module) {
                transport.module.__manualBackupWaiting = false;
                transport.module.__manualLinkWaiting = false;
            }
            capture();
            poisoned = true;
            aborting = (async () => {
                let closeError;
                try { await device.close(); } catch (error) { closeError = error; }
                await Promise.allSettled([...pending]);
                if (closeError) throw closeError;
            })().finally(() => { aborting = null; });
            return aborting;
        };
        const abortTransfer = async () => {
            const stopped = abort();
            if (isSilverLink) await stopped;
            else stopped.catch(error => dependencies.console.warn('[WebTILP] DirectLink USB close failed', error));
        };
        const run = async (name, args, timeoutMs = 1100) => {
            capture();
            if (!isSilverLink && name === 'transferOut') {
                const data = args[1];
                const bytes = ArrayBuffer.isView(data)
                    ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
                args = [args[0], bytes.slice()];
            }
            const transfer = Promise.resolve().then(() => raw[name](...args));
            pending.add(transfer);
            // Both handlers consume rejection and remove the pending browser I/O.
            transfer.then(() => pending.delete(transfer), () => pending.delete(transfer));
            let timer;
            const expired = {};
            try {
                if (timeoutMs === null) return await transfer;
                const result = await Promise.race([transfer, new Promise(resolve => {
                    timer = dependencies.setTimeout(() => resolve(expired), timeoutMs);
                })]);
                if (result === expired) {
                    await abortTransfer();
                    throw new DOMException(`${label} transfer timed out after ${timeoutMs} ms.`, 'TimeoutError');
                }
                return result;
            } finally {
                dependencies.clearTimeout(timer);
            }
        };
        for (const name of ['transferIn', 'transferOut']) {
            device[name] = async (...args) => {
                if (poisoned) throw new DOMException(`${label} needs buffer recovery.`, 'NetworkError');
                try {
                    const manualWait = name === 'transferIn' && (transport.module?.__manualBackupWaiting
                        || transport.module?.__manualLinkWaiting);
                    const nativeTimeoutMs = transport.module?.__cableTimeoutMs || 5000;
                    const configuredTimeoutMs = transport.module?.__configuredCableTimeoutMs || 5000;
                    // Flash erase/program waits temporarily extend the native timeout.
                    // Keep ordinary SilverLink I/O short, but honor those extensions.
                    const extendedWait = nativeTimeoutMs > configuredTimeoutMs;
                    const timeoutMs = isSilverLink && !extendedWait ? 1100 : nativeTimeoutMs;
                    const result = await run(name, args, manualWait ? null : timeoutMs);
                    if (name === 'transferIn' && result.data?.byteLength && transport.module) {
                        transport.module.__manualBackupWaiting = false;
                        transport.module.__manualLinkWaiting = false;
                    }
                    if (result.status !== 'ok') await abortTransfer();
                    return result;
                } catch (error) {
                    await abortTransfer();
                    throw error;
                }
            };
        }
        const reopen = async () => {
            await device.open();
            if (device.configuration?.configurationValue !== configuration) await device.selectConfiguration(configuration);
            for (const iface of interfaces) {
                await device.claimInterface(iface.number);
                if (iface.alternate.alternateSetting !== 0) {
                    await device.selectAlternateInterface(iface.number, iface.alternate.alternateSetting);
                }
            }
        };
        const recover = () => {
            if (recovering) return recovering;
            capture();
            const savedInterfaces = interfaces;
            recovering = (async () => {
                await abort();
                interfaces = savedInterfaces;
                if (configuration === undefined || !interfaces.length) {
                    poisoned = false;
                    return; // No claimed pipes, so no protocol transfer could run.
                }
                await reopen();
                // A CE can disconnect/re-enumerate on reset, losing WebUSB permission
                // because it has no USB serial number. DirectLink recovers its pipes
                // without a bus reset. Keep SilverLink's best-effort reset behavior.
                if (isSilverLink) {
                    try {
                        await device.reset();
                    } catch (error) {
                        dependencies.console.warn(`[WebTILP] ${label} USB reset failed; reopening and draining the cable`, error);
                    }
                    // Even a failed reset may release interface claims.
                    await reopen();
                }
                // Drain failures keep the cable poisoned.
                for (const iface of interfaces) {
                    for (const ep of iface.alternate.endpoints.filter(ep => ep.type === 'bulk')) {
                        // Closing can leave DirectLink's endpoint state unusable
                        // even when the cancelled transfer never reported a stall.
                        await run('clearHalt', [ep.direction, ep.endpointNumber], isSilverLink ? 1000 : 5000);
                        if (ep.direction !== 'in') continue;
                        // Drain to a quiet pipe, with a finite byte/time budget.
                        let drained = 0;
                        const deadline = Date.now() + 1100;
                        while (true) {
                            if (drained >= 65536 || Date.now() >= deadline) {
                                throw new Error(`${label} buffer did not become quiet; reconnect the cable.`);
                            }
                            let result;
                            try {
                                result = await run('transferIn', [ep.endpointNumber, ep.packetSize], 100);
                            } catch (error) {
                                if (error.name === 'TimeoutError') {
                                    await abort();
                                    break;
                                }
                                throw error;
                            }
                            if (result.status === 'stall') {
                                await run('clearHalt', ['in', ep.endpointNumber], isSilverLink ? 1000 : 5000);
                                break;
                            }
                            if (result.status !== 'ok') throw new Error(`${label} drain failed (${result.status}).`);
                            if (!result.data?.byteLength) break;
                            drained += result.data.byteLength;
                        }
                        // A quiet-read timeout closed the device. Reclaim it before
                        // visiting any remaining endpoint.
                        if (!device.opened) await reopen();
                    }
                }
                await device.close();
                poisoned = false;
            })().finally(async () => {
                try {
                    if (aborting) await aborting;
                    if (device.opened) await device.close();
                }
                finally { recovering = null; }
            });
            return recovering;
        };
        const transport = { abort, recover, module: null, isDirectLink: !isSilverLink,
            get needsRecovery() { return poisoned; } };
        tiUsbTransports.set(device, transport);
        return transport;
    }

    async function recoverTiUsbOperation(module, name, returnType, value, handle, isCurrent) {
        const device = module.__tiUsbDevice || dependencies.state.authorizedDevice;
        const transport = tiUsbTransports.get(device);
        const protocolCall = /^(calc_(recv_|send_|dump_|del_|new_|rename_|change_|screenshot|dirlist_json|get_clock_json|sync_clock)|send_file_(entry_)?custom$|finish_var_send$|is_ready$|nspire_live_screen_stop$)/.test(name);
        const failed = (returnType === 'number' && protocolCall && value !== 0)
            || (name === 'calc_get_info_string' && !value);
        if (!transport || !failed) return value;
        // Still own the Asyncify slot here. Native close discards libticables' rBuf;
        // USB recovery discards the hardware pipe. Preserve the original error.
        if (dependencies.state.module === module) dependencies.state.cableOpen = false;
        // WebUSB rejects overlapping close calls. Let the deadline's browser close
        // finish before libusb closes its handle, or its open/close chain is poisoned.
        if (transport.isDirectLink) await transport.abort();
        if (!isCurrent()) return value;
        await module.ccall('close_cable', 'number', ['number'], [handle], { async: true });
        if (isCurrent()) await transport.recover();
        return value;
    }
    return { installTiUsbTransport, recoverTiUsbOperation, getTiUsbTransport };
}

module.exports = { createTiUsbTransport };
