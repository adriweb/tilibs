/* global TILibsModule, EvoWebUsbSerial */

const TI_VENDOR_ID = 0x0451; // Texas Instruments
const PID_TI84_EVO_SERIAL = 0xE018;
const SERIAL_KIND_EVO = 1;
const SERIAL_KIND_GRAYLINK = 2;
const SERIAL_KIND_SHARP = 4;
const SERIAL_KIND_ZERO = 5;
const DEVICE_FAMILY_ZERO = 'zero';
const DEVICE_FAMILY_SHARP = 'sharp';
const SHARP_VENDOR_ID = 0x04FC;
const SHARP_PRODUCT_ID = 0x0201;
const SERIAL_KIND_HP_LEGACY = 3;
const CABLE_GRAYLINK = '1';
const CABLE_SILVERLINK = '4';
const CABLE_DIRECTLINK = '5';
const DEVICE_FAMILY_TI = 'ti';
const DEVICE_FAMILY_HP_PRIME = 'hp-prime';
const DEVICE_FAMILY_HP_LEGACY = 'hp-legacy';
const DEVICE_FAMILY_NUMWORKS = 'numworks';
const DEVICE_FAMILY_CASIO = 'casio';
const HP_VENDOR_ID = 0x03F0;
const HP_LEGACY_PRODUCT_ID = 0x0121;
const HP_PRIME_PRODUCT_IDS = new Set([0x0441, 0x1541, 0x2441]);
const NUMWORKS_VENDOR_ID = 0x0483;
const NUMWORKS_PRODUCT_ID = 0xA291;
const CASIO_VENDOR_ID = 0x07CF;
const CASIO_SERIAL_PRODUCT_ID = 0x6101;
const HP_PRIME_UPLOAD_EXTENSIONS = new Set([
    'hpapp', 'hplist', 'hpmat', 'hpmatrix', 'hpnote', 'hpprgm',
    'hpappnote', 'hpappprgm', 'hpcomplex', 'hpreal'
]);

// Known TI USB devices
const TI_USB_DEVICES = [
    { productId: 0xE001, name: "TI-GRAPH LINK USB (SilverLink)" },
    { productId: 0xE003, name: "TI-84 Plus Hand-Held" },
    { productId: 0xE004, name: "TI-89 Titanium Hand-Held" },
    { productId: 0xE008, name: "TI-84 Plus Silver Edition Hand-Held" },
 // { productId: 0xE010, name: "TI SmartPad Keyboard" },                    // not for us, acts as an HID keyboard
 // { productId: 0xE011, name: "Nspire CAS+ prototype" },                   // protocol not supported
    { productId: 0xE012, name: "TI-Nspire Hand-Held" },
 // { productId: 0xE013, name: "Network Bridge" },                          // not for us
 // { productId: 0xE015, name: "TI-Rover BT" },                             // not for us
 // { productId: 0xE016, name: "TI Bluetooth Adapter" },                    // not for us
    { productId: 0xE018, name: "TI-83/84 Evo" },                            // CDC serial: selected through WebUSB, data through WebSerial
    { productId: 0xE01C, name: "Data Collection Sled [Nspire Lab Cradle, Nspire Datatracker Cradle]" },
 // { productId: 0xE01E, name: "Nspire CX Navigator Access Point" },        // not for us
 // { productId: 0xE01F, name: "Python Adapter (firmware install mode)" },  // not for us
 // { productId: 0xE020, name: "Python Adapter" },                          // not for us
    { productId: 0xE022, name: "TI-Nspire CX II Hand-Held" },
];
const TI_USB_PRODUCT_IDS = new Set(TI_USB_DEVICES.map(device => device.productId));

// Keep discovery unfiltered, while libusb's navigator.usb.getDevices() sees
// only the calculator selected for this session. Native probing otherwise
// opens PORT_1, regardless of the device chosen in the browser's picker.
const webUsbSelections = new WeakMap();
const evoSerialPortsByUsb = new WeakMap();
const zeroSerialPortsByUsb = new WeakMap();
async function getAuthorizedWebUsbDevices() {
    const usb = navigator.usb;
    if (!usb) return [];
    const selection = webUsbSelections.get(usb);
    return selection ? selection.getDevices() : usb.getDevices();
}

function bindWebUsbDeviceSelection(device) {
    const usb = navigator.usb;
    if (!usb) return;
    let selection = webUsbSelections.get(usb);
    if (!selection) {
        selection = { getDevices: usb.getDevices.bind(usb), device: null };
        webUsbSelections.set(usb, selection);
        usb.getDevices = async () => {
            const selected = selection.device;
            const devices = await selection.getDevices();
            // A disconnected/replaced selection must never fall through to
            // another permitted calculator, even during an in-flight probe.
            if (selected !== selection.device) return [];
            return selected ? devices.filter(candidate => candidate === selected) : devices;
        };
    }
    selection.device = device || null;
}

function getWebUsbDeviceFamily(device) {
    if (globalThis.WebTILPZero?.matchesUsbDevice?.(device)) return DEVICE_FAMILY_ZERO;
    if (device?.vendorId === SHARP_VENDOR_ID && device?.productId === SHARP_PRODUCT_ID) return DEVICE_FAMILY_SHARP;
    if (isHPLegacyDevice(device)) {
        return DEVICE_FAMILY_HP_LEGACY;
    }
    if (isHPPrimeDevice(device)) {
        return DEVICE_FAMILY_HP_PRIME;
    }
    if (isNumWorksDevice(device)) {
        return DEVICE_FAMILY_NUMWORKS;
    }
    if (isCasioDevice(device)) {
        return DEVICE_FAMILY_CASIO;
    }
    if (device?.vendorId === TI_VENDOR_ID && TI_USB_PRODUCT_IDS.has(device.productId)) {
        return DEVICE_FAMILY_TI;
    }
    return null;
}

function getSupportedWebUsbFilters() {
    const zeroFilter = globalThis.WebTILPZero?.USB_FILTER;
    return [
        ...TI_USB_DEVICES.map(device => ({
            vendorId: TI_VENDOR_ID,
            productId: device.productId
        })),
        ...[...HP_PRIME_PRODUCT_IDS].map(productId => ({
            vendorId: HP_VENDOR_ID,
            productId
        })),
        { vendorId: HP_VENDOR_ID, productId: HP_LEGACY_PRODUCT_ID },
        { vendorId: NUMWORKS_VENDOR_ID, productId: NUMWORKS_PRODUCT_ID },
        { vendorId: SHARP_VENDOR_ID, productId: SHARP_PRODUCT_ID },
        { vendorId: CASIO_VENDOR_ID, productId: CASIO_SERIAL_PRODUCT_ID },
        ...(zeroFilter ? [zeroFilter] : [])
    ];
}

async function requestSupportedWebUsbDevice() {
    if (!navigator.usb) {
        throw new Error(t('numworks_webusb_required'));
    }
    try {
        return await navigator.usb.requestDevice({
            filters: getSupportedWebUsbFilters()
        });
    } catch (error) {
        if (error?.name === 'NotFoundError') {
            console.warn('No supported WebUSB calculator was selected');
            return null;
        }
        console.error('WebUSB device selection failed:', error);
        throw error;
    }
}

async function getAuthorizedSupportedWebUsbDevices() {
    if (!navigator.usb) {
        return [];
    }
    try {
        return (await getAuthorizedWebUsbDevices()).filter(device =>
            getWebUsbDeviceFamily(device) !== null
        );
    } catch (error) {
        console.error('Failed to get authorized WebUSB calculators:', error);
        return [];
    }
}

function isHPPrimeDevice(device) {
    return device
        && device.vendorId === HP_VENDOR_ID
        && HP_PRIME_PRODUCT_IDS.has(device.productId);
}

function isHPLegacyDevice(device) {
    return globalThis.WebTILPHPLegacy?.isHpLegacyUsbDevice?.(device)
        ?? Boolean(device && device.vendorId === HP_VENDOR_ID
            && device.productId === HP_LEGACY_PRODUCT_ID);
}

async function requestHPPrimeDevice(discoveryUsbDevice = null) {
    if (!navigator.hid) {
        throw new Error(t('webhid_unsupported_error'));
    }
    if (!self.isSecureContext) {
        throw new Error(t('webhid_secure_context_error'));
    }
    if (discoveryUsbDevice && !isHPPrimeDevice(discoveryUsbDevice)) {
        throw new Error('The selected WebUSB device is not a supported HP Prime.');
    }
    try {
        const productIds = discoveryUsbDevice
            ? [discoveryUsbDevice.productId]
            : [...HP_PRIME_PRODUCT_IDS];
        const devices = await navigator.hid.requestDevice({
            filters: productIds.map(productId => ({
                vendorId: HP_VENDOR_ID,
                productId
            }))
        });
        const device = devices.find(candidate => isHPPrimeDevice(candidate)
            && (!discoveryUsbDevice || candidate.productId === discoveryUsbDevice.productId)) || null;
        if (!device) {
            console.warn('No HP Prime device was selected');
        }
        return device;
    } catch (error) {
        if (error && error.name === 'NotFoundError') {
            console.warn('No HP Prime device was selected');
            return null;
        }
        console.error('WebHID device selection failed:', error);
        throw error;
    }
}

async function getAuthorizedHPPrimeDevices(discoveryUsbDevice = null) {
    if (!navigator.hid) {
        return [];
    }
    try {
        const devices = await navigator.hid.getDevices();
        return devices.filter(device => isHPPrimeDevice(device)
            && (!discoveryUsbDevice || device.productId === discoveryUsbDevice.productId));
    } catch (error) {
        console.error('Failed to get authorized HP Prime devices:', error);
        return [];
    }
}

async function bindHPPrimeDeviceToModule(module, device) {
    if (!module || !isHPPrimeDevice(device)) {
        return;
    }
    const state = module.__hplpWebHID || {};
    const previousDevice = state.device;
    state.queue = [];
    state.error = new Error('HP Prime WebHID device is being rebound');
    const waiters = Array.isArray(state.waiters)
        ? state.waiters.splice(0, state.waiters.length)
        : [];
    state.waiters = Array.isArray(state.waiters) ? state.waiters : [];
    for (const waiter of waiters) {
        waiter();
    }
    if (previousDevice && previousDevice !== device && state.inputHandler) {
        previousDevice.removeEventListener('inputreport', state.inputHandler);
    }
    if (previousDevice && previousDevice !== device && previousDevice.opened) {
        try {
            await previousDevice.close();
        } catch (error) {
            console.warn('[WebTILP] Failed to close the previous HP Prime WebHID device.', error);
        }
    }
    state.device = device;
    state.reportSize = 0;
    module.__hplpWebHID = state;
}

function isNumWorksDevice(device) {
    return globalThis.WebTILPNumWorks?.isNumWorksDevice?.(device)
        ?? Boolean(device
            && device.vendorId === NUMWORKS_VENDOR_ID
            && device.productId === NUMWORKS_PRODUCT_ID);
}

function isCasioDevice(device) {
    return Boolean(device
        && device.vendorId === CASIO_VENDOR_ID
        && device.productId === CASIO_SERIAL_PRODUCT_ID);
}

function getNumWorksBackendClass() {
    const Backend = globalThis.WebTILPNumWorks?.NumWorksBackend;
    if (!Backend) {
        throw new Error(t('numworks_backend_load_failed'));
    }
    return Backend;
}

async function requestNumWorksDevice() {
    if (!navigator.usb) {
        throw new Error(t('numworks_webusb_required'));
    }
    if (!self.isSecureContext) {
        throw new Error('WebUSB requires HTTPS or localhost.');
    }
    try {
        const Backend = getNumWorksBackendClass();
        return await Backend.requestDevice();
    } catch (error) {
        if (error?.name === 'NotFoundError') {
            console.warn('No NumWorks calculator was selected');
            return null;
        }
        throw error;
    }
}

async function getAuthorizedNumWorksDevices() {
    if (!navigator.usb) {
        return [];
    }
    return (await getAuthorizedWebUsbDevices()).filter(isNumWorksDevice);
}

/**
 * Request access to a TI calculator via WebUSB.
 * This function must be called from a user gesture (e.g., button click).
 *
 * @returns {Promise<USBDevice>} The selected USB device
 * @throws {Error} If the user cancels device selection or WebUSB is not supported
 */
async function requestTICalculatorDevice() {
    // Check if WebUSB is supported
    if (!navigator.usb) {
        throw new Error("WebUSB is not supported in this browser. Please use a recent version of Chrome/Chromium/Edge/Opera.");
    }

    try {
        const device = await navigator.usb.requestDevice({
            filters: TI_USB_DEVICES.map(dev => ({
                vendorId: TI_VENDOR_ID,
                productId: dev.productId
            }))
        });

        console.log("TI device selected:", device.productName || "Unknown device");
        console.log("  Vendor ID:", "0x" + device.vendorId.toString(16).padStart(4, '0'));
        console.log("  Product ID:", "0x" + device.productId.toString(16).padStart(4, '0'));

        return device;
    } catch (error) {
        if (error && error.name === 'NotFoundError') {
            console.warn("No TI device was selected");
            return null;
        }
        console.error("WebUSB device selection failed:", error);
        throw error;
    }
}

/**
 * Get a list of previously authorized TI calculators.
 *
 * @returns {Promise<USBDevice[]>} Array of authorized devices
 */
async function getAuthorizedDevices() {
    if (!navigator.usb) {
        return [];
    }

    try {
        const devices = await getAuthorizedWebUsbDevices();
        const tiDevices = devices.filter(device => getWebUsbDeviceFamily(device) === DEVICE_FAMILY_TI);

        console.log("Found", tiDevices.length, "authorized TI device(s)");
        tiDevices.forEach((device, index) => {
            console.log(`  [${index}] ${device.productName || 'Unknown'} (PID: 0x${device.productId.toString(16)})`);
        });

        return tiDevices;
    } catch (error) {
        console.error("Failed to get authorized devices:", error);
        return [];
    }
}

function isEvoUsbDevice(device) {
    return device
        && device.vendorId === TI_VENDOR_ID
        && device.productId === PID_TI84_EVO_SERIAL;
}

function serialPortToDevice(port, options = {}) {
    const {
        usbDevice = null,
        serialKind = SERIAL_KIND_EVO,
        productName = 'TI-83/84 Evo',
        vendorId = TI_VENDOR_ID,
        productId = PID_TI84_EVO_SERIAL
    } = options;
    const info = port?.getInfo ? port.getInfo() : {};
    const resolvedVendorId = info.usbVendorId || vendorId;
    const resolvedProductId = info.usbProductId || productId;
    return {
        transport: 'serial',
        serialKind,
        serialPort: port,
        usbDevice,
        vendorId: resolvedVendorId,
        productId: resolvedProductId,
        productName: usbDevice?.productName || productName,
        reset: async () => {},
        forget: async () => {
            if (port?.forget) {
                await port.forget();
            }
        }
    };
}

function isSerialDevice(device = state.authorizedDevice) {
    return device?.transport === 'serial';
}

function isGrayLinkSerialDevice(device = state.authorizedDevice) {
    return isSerialDevice(device) && device.serialKind === SERIAL_KIND_GRAYLINK;
}

function isHPLegacySerialDevice(device = state.authorizedDevice) {
    return isSerialDevice(device) && device.serialKind === SERIAL_KIND_HP_LEGACY;
}

function isHPLegacySerialPortInfo(info) {
    return info && info.usbVendorId === HP_VENDOR_ID
        && info.usbProductId === HP_LEGACY_PRODUCT_ID;
}

function hpLegacySerialPortToDevice(port, usbDevice = null) {
    return serialPortToDevice(port, {
        usbDevice,
        serialKind: SERIAL_KIND_HP_LEGACY,
        productName: 'Legacy HP calculator (03f0:0121)',
        vendorId: HP_VENDOR_ID,
        productId: HP_LEGACY_PRODUCT_ID
    });
}

async function requestHPLegacySerialDevice(usbDevice = null) {
    if (!navigator.serial) throw new Error(t('hp_legacy_webserial_required'));
    if (!self.isSecureContext) throw new Error(t('transport_secure_context_error'));
    const connectionGeneration = state.hpLegacyConnectionGeneration;
    try {
        if (usbDevice && navigator.userActivation?.isActive === false) {
            throw new DOMException('Serial authorization requires a user gesture.', 'SecurityError');
        }
        const port = await navigator.serial.requestPort({
            filters: [{ usbVendorId: HP_VENDOR_ID, usbProductId: HP_LEGACY_PRODUCT_ID }]
        });
        if (state.hpLegacyConnectionGeneration !== connectionGeneration) {
            const cancelled = new Error('Old-HP connection attempt was cancelled.');
            cancelled.silent = true;
            cancelled.hpLegacyConnectionCancelled = true;
            throw cancelled;
        }
        return hpLegacySerialPortToDevice(port, usbDevice);
    } catch (error) {
        if (state.hpLegacyConnectionGeneration !== connectionGeneration) {
            error.silent = true;
            error.hpLegacyConnectionCancelled = true;
            throw error;
        }
        if (usbDevice && error?.name === 'SecurityError'
            && /user gesture|user activation/i.test(error.message)) {
            state.pendingHPUsbDevice = usbDevice;
            error.hpLegacySerialAuthorizationRequired = true;
            throw error;
        }
        if (error?.name === 'NotFoundError') return null;
        throw error;
    }
}

async function requestSupportedSerialCalculatorDevice() {
    if (!navigator.serial) throw new Error('WebSerial is not supported in this browser.');
    if (!self.isSecureContext) throw new Error(t('transport_secure_context_error'));
    try {
        const port = await navigator.serial.requestPort({ filters: [
            { usbVendorId: HP_VENDOR_ID, usbProductId: HP_LEGACY_PRODUCT_ID },
            { usbVendorId: TI_VENDOR_ID, usbProductId: PID_TI84_EVO_SERIAL }
        ] });
        const info = port.getInfo?.() || {};
        return isHPLegacySerialPortInfo(info)
            ? hpLegacySerialPortToDevice(port)
            : serialPortToDevice(port, {
                serialKind: SERIAL_KIND_EVO,
                productName: 'TI-83/84 Evo'
            });
    } catch (error) {
        if (error?.name === 'NotFoundError') return null;
        throw error;
    }
}

async function getAuthorizedHPLegacySerialDevices() {
    if (!navigator.serial) return [];
    try {
        return (await navigator.serial.getPorts())
            .filter(port => isHPLegacySerialPortInfo(port.getInfo?.() || {}))
            .map(port => hpLegacySerialPortToDevice(port));
    } catch (error) {
        console.error('Failed to get authorized old-HP serial devices:', error);
        return [];
    }
}

function isEvoSerialDeviceInfo(info) {
    return info
        && info.usbVendorId === TI_VENDOR_ID
        && info.usbProductId === PID_TI84_EVO_SERIAL;
}

async function requestTIEvoSerialDevice(usbDevice = null) {
    if (!navigator.serial) {
        throw new Error('WebSerial is not supported in this browser.');
    }
    if (!self.isSecureContext) {
        throw new Error('WebSerial requires HTTPS or localhost.');
    }
    try {
        // Let the browser decide whether the current gesture permits a chooser.
        const port = await navigator.serial.requestPort({
            filters: [{ usbVendorId: TI_VENDOR_ID, usbProductId: PID_TI84_EVO_SERIAL }]
        });
        if (usbDevice) evoSerialPortsByUsb.set(usbDevice, port);
        return serialPortToDevice(port, { usbDevice, serialKind: SERIAL_KIND_EVO, productName: 'TI-83/84 Evo' });
    } catch (error) {
        if (usbDevice && error?.name === 'SecurityError'
            && /user gesture|user activation/i.test(error.message)) {
            state.pendingEvoUsbDevice = usbDevice;
            error.evoSerialAuthorizationRequired = true;
            throw error;
        }
        if (error && error.name === 'NotFoundError') {
            console.warn('No TI-83/84 Evo serial device was selected');
            return null;
        }
        console.error('WebSerial device selection failed:', error);
        throw error;
    }
}

async function getAuthorizedSerialDevices() {
    if (await shouldUseEvoWebUsbSerial()) {
        const devices = await getAuthorizedWebUsbDevices();
        return devices.filter(isEvoUsbDevice).map(evoWebUsbSerialDevice);
    }
    if (!navigator.serial) {
        return [];
    }
    try {
        const ports = await navigator.serial.getPorts();
        return ports
            .filter(port => isEvoSerialDeviceInfo(port.getInfo ? port.getInfo() : {}))
            .map(port => serialPortToDevice(port, { serialKind: SERIAL_KIND_EVO, productName: 'TI-83/84 Evo' }));
    } catch (error) {
        console.error('Failed to get authorized serial devices:', error);
        return [];
    }
}

async function getAuthorizedEvoSerialDevice(usbDevice = null) {
    if (usbDevice && isEvoUsbDevice(usbDevice) && await shouldUseEvoWebUsbSerial()) {
        return evoWebUsbSerialDevice(usbDevice);
    }
    const serialDevices = await getAuthorizedSerialDevices();
    const mappedPort = usbDevice && evoSerialPortsByUsb.get(usbDevice);
    const mappedDevice = mappedPort && serialDevices?.find(device => device.serialPort === mappedPort);
    if (mappedDevice) return serialPortToDevice(mappedPort, { usbDevice, serialKind: SERIAL_KIND_EVO });
    if (!serialDevices || serialDevices.length !== 1) {
        return null;
    }
    if (!usbDevice) {
        return serialDevices[0];
    }
    if ((await getAuthorizedWebUsbDevices()).filter(isEvoUsbDevice).length > 1) return null;
    return serialPortToDevice(serialDevices[0].serialPort, { usbDevice, serialKind: SERIAL_KIND_EVO, productName: 'TI-83/84 Evo' });
}

async function shouldUseEvoWebUsbSerial() {
    return typeof EvoWebUsbSerial !== 'undefined' && await EvoWebUsbSerial.shouldUse(navigator);
}

function evoWebUsbSerialDevice(usbDevice) {
    const port = EvoWebUsbSerial.createPort(usbDevice);
    log('Using Evo CDC serial over WebUSB (native wired WebSerial unavailable).');
    return serialPortToDevice(port, { usbDevice, serialKind: SERIAL_KIND_EVO });
}

async function requestEvoSerialForUsbDevice(usbDevice) {
    if (isSerialDevice(usbDevice) || !isEvoUsbDevice(usbDevice)) {
        return usbDevice;
    }
    const authorizedSerial = await getAuthorizedEvoSerialDevice(usbDevice);
    if (authorizedSerial) {
        return authorizedSerial;
    }
    let serialDevice = await requestTIEvoSerialDevice(usbDevice);
    if (!serialDevice) {
        // A chained chooser can report no selection without appearing. Try
        // once more automatically before asking for a fresh Connect click.
        serialDevice = await requestTIEvoSerialDevice(usbDevice);
    }
    if (!serialDevice) {
        state.pendingEvoUsbDevice = usbDevice;
        const error = new Error('TI-83/84 Evo serial port authorization is required.');
        error.evoSerialAuthorizationRequired = true;
        throw error;
    }
    serialDevice.productName = usbDevice.productName || serialDevice.productName;
    return serialDevice;
}

async function requestGrayLinkSerialDevice() {
    if (!navigator.serial) {
        throw new Error('WebSerial is not supported in this browser.');
    }
    if (!self.isSecureContext) {
        throw new Error('WebSerial requires HTTPS or localhost.');
    }
    try {
        const port = await navigator.serial.requestPort();
        return serialPortToDevice(port, {
            serialKind: SERIAL_KIND_GRAYLINK,
            productName: 'GrayLink serial (RS232)',
            vendorId: 0,
            productId: 0
        });
    } catch (error) {
        if (error && error.name === 'NotFoundError') {
            console.warn('No GrayLink serial port was selected');
            return null;
        }
        console.error('WebSerial GrayLink selection failed:', error);
        throw error;
    }
}

function bindSerialPortToModule(module, device) {
    if (!module || !isSerialDevice(device) || !device.serialPort) {
        return;
    }
    const current = module.__ticablesWebSerial || {};
    module.__ticablesWebSerial = {
        ...current,
        kind: device.serialKind || SERIAL_KIND_EVO,
        port: device.serialPort
    };
}

function bindEvoSerialPortToModule(module, device) {
    bindSerialPortToModule(module, device);
}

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
    progressHooked: false,
    progressTickPtr: 0,
    progressOps: new Map(),
    progressLabel: '',
    connectInProgress: false,
    connectAttempt: null,
    silentReconnectInProgress: false,
    needsReauthorize: false,
    partialOsPath: '',
    nspireOsReceiveStarted: false,
    nspireLiveScreen: null,
    lastCcallTs: 0,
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

let currentDropTarget = null;
let stickyHideThreshold = null;
let stickyVisible = false;
let dropzoneActive = false;
let stickyUpdateScheduled = false;
let lastDropTs = 0;

const FEATURE_FLAGS = {
    OPS_ISREADY : 1 << 0,
    OPS_KEYS    : 1 << 1,
    OPS_SCREEN  : 1 << 2,
    OPS_DIRLIST : 1 << 3,
    OPS_BACKUP  : 1 << 4,
    OPS_VARS    : 1 << 5,
    OPS_FLASH   : 1 << 6,
    OPS_IDLIST  : 1 << 7,
    OPS_CLOCK   : 1 << 8,
    OPS_ROMDUMP : 1 << 9,
    OPS_VERSION : 1 << 10,
    OPS_NEWFLD  : 1 << 11,
    OPS_DELVAR  : 1 << 12,
    OPS_OS      : 1 << 13,
    OPS_RENAME  : 1 << 14,
    OPS_CHATTR  : 1 << 21,

    FTS_FOLDER  : 1 << 16,
    FTS_FLASH   : 1 << 18,
    FTS_BACKUP  : 1 << 20,
    FTS_NONSILENT: 1 << 22,
};

const TIG_MODE = {
    NONE: 0,
    RAM: 1 << 0,
    ARCHIVE: 1 << 1,
    FLASH: 1 << 2
};

const SUPPORTED_LANGUAGES = ['en', 'fr', 'nl', 'it', 'de', 'es', 'pt', 'sv', 'zh', 'ja', 'ar', 'fa', 'la'];
const LANGUAGE_OPTIONS = [
    { value: 'auto', label: 'Auto' },
    { value: 'en', label: 'English' },
    { value: 'fr', label: 'Français' },
    { value: 'nl', label: 'Nederlands' },
    { value: 'it', label: 'Italiano' },
    { value: 'de', label: 'Deutsch' },
    { value: 'es', label: 'Español' },
    { value: 'pt', label: 'Português' },
    { value: 'sv', label: 'Svenska' },
    { value: 'zh', label: '简体中文' },
    { value: 'ja', label: '日本語' },
    { value: 'ar', label: 'العربية' },
    { value: 'fa', label: 'فارسی' },
    { value: 'la', label: 'Latina' }
];

const I18N_EN = {
    "status_zero_serial_authorization_required": "Click Connect Calculator again to authorize the Zero ZGC4 serial port.",
    "zero_connect_hint": "Connect the Zero ZGC4 over USB with Zero Connect closed, then select its serial port in the browser.",
    "zero_webserial_required": "Zero ZGC4 linking requires WebSerial on HTTPS or localhost.",
    "zero_port_mismatch": "The selected serial port does not match the Zero ZGC4.",
    "zero_backend_unavailable": "The Zero link backend failed to load.",
    "zero_drop_hint": "Use an ASCII filename with up to 14 characters before the extension and up to three after it.",
    "zero_files": "Zero files and variables",
    "zero_variable_snapshot": "Refresh List reads the latest calculator variables for these read-only previews.",
    "zero_type_number": "Number",
    "zero_type_string": "String",
    "zero_type_list": "List",
    "zero_type_matrix": "Matrix",
    "zero_type_function": "Function",
    "zero_type_zerobasic": "ZeroBasic program",
    "zero_device_name": "Device name",
    "zero_hardware_version": "Hardware version",
    "zero_firmware_version": "Firmware version",
    "zero_protocol_version": "Protocol version",
    "zero_busy": "Wait for the current Zero operation to finish.",
    "zero_failed": "Zero operation failed",
    "zero_empty_file": "Zero Connect requires non-empty upload files: {name}",
    "zero_overwrite": "Replace {name} on the calculator?",
    "zero_firmware_updater": "Official Zero firmware updater",
    "zero_firmware_use_updater": "Use the official Zero updater for firmware .bin files.",
    "sharp_backend_unavailable": "The Sharp link backend failed to load.",
    "sharp_serial_required": "Sharp PC-Link requires WebSerial and the Sunplus serial driver. Use a Chromium browser on HTTPS or localhost.",
    "status_sharp_serial_authorization_required": "Click Connect Calculator again to authorize the Sharp serial port.",
    "sharp_serial_choose_port": "Select the Sharp adapter's COM/serial port. All serial ports are shown, including ports without USB IDs.",
    "sharp_serial_diagnostics": "Sharp serial discovery (actual browser metadata): {details}",
    "sharp_serial_unknown_ids": "USB IDs not exposed",
    "sharp_connected": "Sharp cable connected. Use the normal screen for variable transfers. For an OS recovery, select the exact model in Settings, choose REPROGRAM → 1:Receive on the calculator, and click Recover OS.",
    "sharp_legacy_connection_hint": "These Sharp models require WebSerial and a CE-LK1P-compatible cable supporting even parity and RTS/CTS hardware flow control (9600 baud, 8E1). Select the exact model and its serial port.",
    "sharp_legacy_limits": "Native program files for the selected model can be sent. Screenshots, the variable list and individual downloads are available. Source/image conversion, groups, RAM backups and system/ROM transfers are unavailable.",
    "sharp_model": "Selected model",
    "sharp_transport": "Transport",
    "sharp_protocol": "Protocol",
    "sharp_version": "Firmware version",
    "sharp_info": "Reading Sharp information",
    "sharp_list": "Listing Sharp variables",
    "sharp_backup": "Receiving Sharp RAM backup",
    "sharp_screen": "Receiving Sharp screenshot",
    "sharp_receive": "Receiving Sharp variables",
    "sharp_send": "Sending Sharp files",
    "sharp_dump": "Receiving Sharp dump",
    "sharp_send_os": "Sending Sharp OS",
    "sharp_recover_os": "Recover OS",
    "sharp_recover_os_select_model": "Select the exact Sharp model in Settings and connect before recovering its OS.",
    "sharp_os_one_file": "Send one Sharp firmware .bin at a time, on its own.",
    "sharp_os_confirm": "Install {file} ({model} {version})? This rewrites the system flash. Back up your data first and keep the calculator powered and connected until the update completes.",
    "sharp_os_auto_entry": "Leave the calculator at its normal screen. If it is already in REPROGRAM, cancel and use Recover OS.",
    "sharp_os_manual_entry": "Before continuing, choose Diagnostics → REPROGRAM → 1:Receive on the calculator.",
    "sharp_os_sent": "The calculator accepted the OS update. Reconnect after it restarts.",
    "sharp_operation_failed": "Sharp operation failed",
    "sharp_busy": "Connect the Sharp calculator first and wait for any current operation to finish.",
    "sharp_vars_title": "Sharp variables",
    "sharp_drop_title": "Send Sharp PC-Link files",
    "sharp_drop_hint": "Native g4 files and groups, firmware (.bin), BASIC source (.bas/.txt), and pictures (.png/.jpg/.bmp/.gif/.webp).",
    "sharp_confirm_send": "Send {count} Sharp file(s)? Existing fixed variables may be replaced; duplicate program names are rejected.",
    "sharp_confirm_restore": "Restore the native Sharp RAM backup? This replaces calculator memory. Select the exact model in Settings and ensure this backup comes from that same model and firmware version.",
    "sharp_program_name": "Calculator program name for {file} (1–8 letters, digits or underscores, starting with a letter):",
    "sharp_picture_slot": "Picture slot for {file} (0–9). This replaces that picture. Images are fitted to 127×64 without cropping, on white:",
    "sharp_conversion_disabled": "Enable source and image conversion in Settings before sending this file.",
    "sharp_converted": "Converted {file} → {target}.",
    "sharp_sent": "Sent {file} to Sharp.",
    "sharp_dump_system_notice": "Receive the Sharp system image (without boot)? Open the calculator’s REPROGRAM menu. Click OK here first, then choose 2:Send on the calculator. No firmware will be written.",
    "sharp_dump_rom_notice": "Receive the full Sharp ROM? Open the calculator’s REPROGRAM menu. Click OK here first, then choose 3:Send(with Boot Page) on the calculator. No firmware will be written.",
    "sharp_dump_header_recovered": "Recovered the first system-block header after the baud change. All 16384 payload bytes were received and the checksum validated; recovery details are saved in the capture JSON.",

    "brand_subtitle": "Universal linking, right from your browser!",
    "settings": "Settings",
    "calculator_family": "Calculator family",
    "calculator_family_auto": "Auto-detect (TI, HP, NumWorks, Casio, or Sharp)",
    "calculator_family_auto_hint": "TI, old HP, NumWorks, Casio and Sharp cables are detected from one WebUSB chooser. HP Prime uses WebHID and can be selected here when needed.",
    "hp_prime_family_hint": "HP Prime uses WebHID for info, screenshots, backups, and file transfers.",
    "hp_prime_welcome_text": "Plug in your HP Prime, then click \"Connect Calculator\" and authorize it through WebHID.",
    "webhid_unavailable_title": "WebHID is not available in this browser.",
    "hp_prime_webhid_unavailable_text": "HP Prime access requires WebHID in a secure context; use a recent Chromium-based browser.",
    "webhid_unsupported_error": "WebHID is not supported in this browser. Please use a recent Chromium-based browser.",
    "webhid_secure_context_error": "WebHID requires HTTPS or localhost.",
    "transport_secure_context_error": "WebUSB, WebSerial, and WebHID require HTTPS or localhost.",
    "transport_unavailable_error": "WebUSB, WebSerial, and WebHID are not available in this browser.",
    "hp_prime_webhid_only_mode": "WebHID-only mode supports HP Prime calculators.",
    "hp_prime_backup_tooltip": "Download a read-only HP Prime backup ZIP",
    "hp_prime_refresh_tooltip": "Refresh HP Prime files (retrieves a read-only calculator snapshot)",
    "hp_prime_dropzone_title": "Drop HP Prime files to send",
    "hp_prime_choose_app_folder": "Choose .hpappdir folder",
    "hp_prime_app_folder_invalid": "Cannot import {folder}: select a .hpappdir folder containing its matching .hpapp descriptor and files directly inside it, with unique filenames.",
    "hp_prime_dropzone_subtitle": "Supported extensions include .hpprgm, .hpnote, .hpapp, .hplist, and .hpmat",
    "hp_prime_files_title": "HP Prime Files",
    "hp_prime_error_unknown": "unknown HP Prime error",
    "hp_prime_error_code": "HP Prime error {code}",
    "hp_prime_no_device_selected": "No HP Prime selected.",
    "hp_prime_info_unavailable": "HP Prime device info is unavailable.",
    "hp_prime_info_product_name": "Product name",
    "hp_prime_info_firmware_version": "Firmware version",
    "hp_prime_info_build": "Build",
    "hp_prime_info_serial": "Serial",
    "hp_prime_info_protocol": "Protocol",
    "hp_prime_protocol_legacy": "Legacy",
    "hp_prime_info_v2_capable": "V2 capable",
    "yes": "Yes",
    "no": "No",
    "hp_prime_progress_connecting": "Connecting to HP Prime",
    "hp_prime_connection_failed": "HP Prime connection failed: {error}",
    "hp_prime_connected": "Connected to {model} through WebHID.",
    "hp_prime_progress_reconnecting": "Reconnecting to HP Prime",
    "hp_prime_auto_connected": "Auto-connected to authorized HP Prime.",
    "hp_prime_auto_connect_failed": "HP Prime auto-connect failed",
    "hp_prime_info_refreshed": "HP Prime device info refreshed.",
    "hp_prime_progress_loading_files": "Loading HP Prime files",
    "hp_prime_file_listing_failed": "HP Prime file listing failed: {error}.",
    "hp_prime_snapshot_loaded": "HP Prime file snapshot loaded: {count} entries.",
    "hp_prime_key_range": "HP Prime key codes must be between 0 and 50.",
    "hp_prime_key_send_failed": "Failed to send HP Prime key ({error}).",
    "hp_prime_key_sent": "Sent HP Prime key {key} (0x{hex}).",
    "hp_prime_confirm_unchecked_overwrite": "The HP Prime file list has not been refreshed, so WebTILP cannot detect overwrites. Sending may replace an item with the same name and type. Continue?",
    "hp_prime_upload_cancelled": "HP Prime upload cancelled before overwrite preflight.",
    "hp_prime_unsupported_file": "Unsupported HP Prime filename or extension: {file}.",
    "hp_prime_confirm_overwrite": "\u201c{file}\u201d will replace the existing HP Prime item \u201c{existing}\u201d. Continue?",
    "hp_prime_overwrite_skipped": "Skipped {file}; overwrite was not confirmed.",
    "hp_prime_progress_sending_file": "Sending {file} to HP Prime",
    "hp_prime_file_sent": "Sent {file} to HP Prime.",
    "hp_prime_file_send_failed": "Failed to send {file} to HP Prime: {error}.",
    "hp_prime_progress_receiving_backup": "Receiving HP Prime backup",
    "hp_prime_backup_failed": "HP Prime backup failed: {error}.",
    "hp_prime_backup_received": "HP Prime read-only backup ZIP received; file snapshot synchronized ({count} entries).",
    "hp_prime_missing_cache_index": "No cached HP Prime file index for {name}. Refresh the file list.",
    "hp_prime_confirm_invalid_crc": "\u201c{name}\u201d failed CRC validation and may be corrupt. Download the cached data anyway?",
    "hp_prime_invalid_crc_skipped": "Skipped {name}; CRC-invalid download was not confirmed.",
    "hp_prime_cached_download_failed": "HP Prime cached file download failed: {error}",
    "hp_prime_text_preview_invalid": "The HP Prime text file has an incomplete UTF-16LE code unit.",
    "hp_prime_png_preview_invalid": "The HP Prime PNG file has an invalid signature.",
    "hp_prime_file_received": "Received {file} from HP Prime.",
    "hp_prime_file_download_failed_context": "Failed to receive {name} from HP Prime",
    "hp_prime_download_failed": "HP Prime download failed",
    "hp_prime_app_descriptor": "Application descriptor",
    "hp_prime_app_note": "Application note data",
    "hp_prime_app_program": "Application program data",
    "hp_prime_app_resource": "Application resource",
    "hp_prime_app_invalid_container": "Application contents could not be parsed; whole-app download remains available.",
    "hp_prime_app_folder_hint": "Expand to browse; drop files onto this application to add or replace resources.",
    "hp_prime_app_snapshot_required": "Wait for the HP Prime file snapshot to finish before modifying application contents.",
    "hp_prime_app_core_read_only": "The application descriptor, note, and program parts cannot be renamed or deleted here.",
    "hp_prime_app_progress_updating": "Updating {app} application contents",
    "hp_prime_app_rename_failed": "Failed to rename the application resource: {error}.",
    "hp_prime_app_resource_renamed": "Renamed {old} to {name} inside {app}.",
    "hp_prime_app_delete_failed": "Failed to delete the application resource: {error}.",
    "hp_prime_app_resource_deleted": "Deleted {name} from {app}.",
    "hp_prime_app_resource_too_large": "The application resource batch is too large.",
    "hp_prime_app_resource_skipped": "Skipped duplicate or unnamed application resource {file}.",
    "hp_prime_app_core_upload_rejected": "Skipped {file}; application descriptors cannot be replaced here. Send the complete .hpappdir folder instead.",
    "hp_prime_app_target_prompt": "Send {file} into which application?\nAvailable applications: {apps}",
    "hp_prime_app_target_missing": "No matching application was selected for {file}. Refresh the list, or drop the file onto its application in the tree.",
    "hp_prime_app_confirm_resource_overwrite": "{file} already exists inside {app}. Replace it?",
    "hp_prime_app_upload_failed": "Failed to update {app}: {error}.",
    "hp_prime_app_resources_sent": "Added or replaced {count} resource(s) inside {app}.",
    "hp_prime_app_upload_failed_short": "HP Prime application resource upload failed",
    "hp_prime_progress_receiving_screenshot": "Receiving HP Prime screenshot",
    "hp_prime_screenshot_failed": "HP Prime screenshot failed: {error}.",
    "hp_prime_screenshot_captured": "HP Prime screenshot captured ({width}x{height}).",
    "numworks_family_hint": "NumWorks uses WebUSB/DFU for device info and Python script storage.",
    "numworks_welcome_text": "Open USB mode on your NumWorks, then click \"Connect Calculator\" and authorize it through WebUSB.",
    "numworks_webusb_unavailable_text": "NumWorks access requires WebUSB in a secure context; use a recent Chromium-based browser.",
    "numworks_backend_load_failed": "The NumWorks WebUSB backend failed to load.",
    "numworks_webusb_required": "NumWorks access requires WebUSB in a recent Chromium-based browser.",
    "numworks_screenshot_unavailable": "NumWorks USB mode does not expose screenshots.",
    "numworks_backup_tooltip": "Download a read-only backup of the complete NumWorks storage image",
    "numworks_refresh_tooltip": "Refresh NumWorks Python scripts",
    "numworks_dropzone_title": "Drop Python scripts to send",
    "numworks_dropzone_subtitle": "NumWorks accepts .py scripts; names are normalized to Epsilon-compatible lowercase names.",
    "numworks_scripts_title": "NumWorks Python Scripts",
    "numworks_no_device_selected": "No NumWorks calculator selected.",
    "numworks_type_python_auto": "Python script (auto-import)",
    "numworks_type_python": "Python script",
    "numworks_info_unavailable": "NumWorks device information is unavailable.",
    "numworks_info_product_name": "Product name",
    "numworks_info_usb_product": "USB product",
    "numworks_info_firmware_version": "Firmware version",
    "numworks_info_commit": "Commit",
    "numworks_info_mode": "Mode",
    "numworks_info_slot": "Slot",
    "numworks_info_serial": "Serial",
    "numworks_info_transfer_size": "DFU transfer size",
    "numworks_info_storage_integrity": "Storage integrity",
    "numworks_info_preserved_records": "Preserved non-script records",
    "valid": "Valid",
    "warning": "Warning",
    "numworks_storage_summary": "Storage {used} / {total}",
    "numworks_storage_usage": "{used}B used; {free}B free; {total}B capacity",
    "numworks_storage_unreadable": "Storage unreadable — raw backup available",
    "numworks_storage_parse_failed": "The NumWorks storage image could not be parsed.",
    "numworks_connected": "Connected to {model} through WebUSB/DFU; {count} Python script(s) loaded.",
    "numworks_storage_recovery_warning": "NumWorks script storage is damaged or full; mutations are disabled, but a raw backup is still available.",
    "numworks_auto_connected": "Auto-connected to authorized NumWorks calculator.",
    "numworks_auto_connect_failed": "NumWorks auto-connect failed",
    "numworks_info_refreshed": "NumWorks device info refreshed.",
    "numworks_scripts_refreshed": "NumWorks script storage refreshed: {count} Python script(s).",
    "numworks_malformed_record": "Malformed Python storage record",
    "numworks_keys_unavailable": "NumWorks USB mode does not expose remote key injection.",
    "numworks_dropped_upload_failed": "Dropped NumWorks script upload failed",
    "numworks_backend_not_connected": "NumWorks backend is not connected.",
    "numworks_unsupported_file": "Unsupported NumWorks file {file}; only .py scripts can be sent.",
    "numworks_duplicate_normalized": "Multiple selected files normalize to {name}.py.",
    "numworks_confirm_overwrite": "“{file}” will replace the existing NumWorks script “{name}.py”. Continue?",
    "numworks_overwrite_skipped": "Skipped {file}; overwrite was not confirmed.",
    "numworks_name_normalized": "NumWorks script name normalized: {file} → {name}.py.",
    "numworks_no_supported_scripts": "No supported NumWorks scripts were selected.",
    "numworks_scripts_sent": "Sent {count} Python script(s) to NumWorks storage.",
    "numworks_upload_failed": "NumWorks script upload failed",
    "numworks_backup_received": "NumWorks read-only storage backup received ({size} bytes).",
    "numworks_file_received": "Received {file} from NumWorks storage.",
    "numworks_receive_selected_failed": "NumWorks receive selected failed",
    "numworks_scripts_deleted": "Deleted {count} NumWorks script(s).",
    "numworks_script_renamed": "Renamed {old}.py to {name}.py.",
    "numworks_script_deleted": "Deleted {name}.py from NumWorks storage.",
    "numworks_download_failed": "NumWorks download failed",
    "rm_loader_settings_hint": "Connect opens the native RM OS loader over WebSerial (19200 baud, 8O2), independently of the TI cable setting. Hold OPTN + EXP at power-on; close FA-124 first.",
    "casio_webusb_required": "Casio access requires WebUSB in a secure context; use a recent Chromium-based browser.",
    "casio_unsupported_usb_device": "The selected WebUSB device is not a supported vendor-specific Casio calculator.",
    "casio_no_device_selected": "No compatible Casio calculator selected.",
    "casio_error_unknown": "unknown Cahute error",
    "casio_error_code": "Cahute error {code}",
    "casio_progress_connecting": "Connecting to Casio calculator through Cahute",
    "casio_connection_failed": "Casio connection failed: {error}",
    "casio_connected": "Connected to {model} through WebUSB using {protocol}.",
    "casio_auto_connected": "Auto-connected to authorized Casio calculator.",
    "casio_auto_connect_failed": "Casio auto-connect failed",
    "casio_info_unavailable": "Casio device information is unavailable.",
    "casio_info_refreshed": "Casio device information refreshed.",
    "casio_info_product": "Product",
    "casio_info_protocol": "Protocol",
    "casio_info_os_version": "OS version",
    "casio_info_hardware_id": "Hardware ID",
    "casio_info_cpu_id": "CPU ID",
    "casio_info_username": "Username",
    "casio_info_organisation": "Organisation",
    "casio_storage_free": "Storage {free} free",
    "casio_storage_unavailable_short": "Storage unavailable",
    "casio_storage_protocol_unavailable": "This calculator uses CAS300. Cahute can identify it, but Protocol 7.00 storage operations are unavailable.",
    "casio_feature_unavailable": "This operation is not available through the current Cahute WebUSB integration.",
    "casio_screenshot_unavailable": "Screenshot streaming is not available through the current Cahute WebUSB integration.",
    "casio_backup_unavailable": "Whole-calculator backups are not available through the current Cahute WebUSB integration.",
    "casio_keys_unavailable": "Remote key injection is not available through the current Cahute WebUSB integration.",
    "casio_refresh_tooltip": "Refresh Protocol 7.00 storage files",
    "casio_dropzone_title": "Drop files to send to Casio storage",
    "casio_dropzone_subtitle": "Any file type can be sent; Protocol 7.00 names must be printable ASCII and at most 22 characters.",
    "casio_files_title": "Casio Storage Files",
    "casio_type_directory": "Directory",
    "casio_type_storage_file": "Storage file",
    "casio_progress_loading_files": "Loading Casio storage files",
    "casio_files_loaded": "Casio storage loaded: {count} entries.",
    "casio_file_listing_failed": "Casio storage listing failed: {error}.",
    "casio_confirm_unchecked_overwrite": "The Casio file list has not been refreshed, so WebTILP cannot detect overwrites. Sending may replace a file with the same name. Continue?",
    "casio_upload_cancelled": "Casio upload cancelled before overwrite preflight.",
    "casio_invalid_filename": "Invalid Casio storage filename: {file}. Use at most 22 printable ASCII characters without slashes.",
    "casio_invalid_folder": "Invalid Casio storage folder: {folder}.",
    "casio_duplicate_filename": "Skipped duplicate Casio upload filename {file}.",
    "casio_confirm_overwrite": "“{file}” already exists in {folder}. Replace it?",
    "casio_overwrite_skipped": "Skipped {file}; overwrite was not confirmed.",
    "casio_storage_root": "storage root",
    "casio_progress_sending_file": "Sending {file} to Casio storage",
    "casio_file_sent": "Sent {file} to Casio storage.",
    "casio_file_send_failed": "Failed to send {file} to Casio storage: {error}.",
    "casio_upload_failed": "Casio upload failed",
    "casio_progress_receiving_file": "Receiving {file} from Casio storage",
    "casio_file_received": "Received {file} from Casio storage.",
    "casio_file_receive_failed": "Failed to receive {file} from Casio storage: {error}.",
    "casio_download_failed": "Casio download failed",
    "casio_no_files_selected": "No Casio storage files selected.",
    "casio_progress_deleting_file": "Deleting {file} from Casio storage",
    "casio_file_deleted": "Deleted {file} from Casio storage.",
    "casio_file_delete_failed": "Failed to delete {file} from Casio storage: {error}.",
    "casio_delete_failed": "Casio delete failed",
    "casio_directory_delete_unavailable": "Deleting Casio storage directories is not supported; delete their files individually.",
    "casio_progress_renaming_file": "Renaming {file} in Casio storage",
    "casio_rename_target_exists": "Cannot rename: {file} already exists in this Casio storage folder.",
    "casio_file_renamed": "Renamed {old} to {name} in Casio storage.",
    "casio_file_rename_failed": "Failed to rename {file} in Casio storage: {error}.",
    "hp_legacy_backend_load_failed": "The old-HP Kermit backend failed to load.",
    "hp_legacy_webserial_required": "This old HP calculator requires WebSerial because its USB interface is owned by the operating-system serial driver.",
    "hp_legacy_no_device_selected": "No old HP calculator was selected.",
    "hp_legacy_protocol_prompt": "This USB ID is shared by six HP models. For an HP 48gII, 49g+, or 50g, press OK first, then immediately exit and re-enter SERVER—even if Awaiting Server Cmd. is already displayed. WebTILP will already be waiting for the fresh SERVER session and will probe the model with VERSION. Press Cancel for an HP 39g+, 39gs, or 40gs transport-only connection.",
    "hp_legacy_webusb_fallback_serial": "The operating system owns the HP USB interface; using its WebSerial port instead.",
    "hp_legacy_connected_kermit": "Connected through classic Kermit after probing the calculator model with VERSION. HP 50g HOME listing is hardware-validated over WebUSB on macOS; other models and transports remain untested.",
    "hp_legacy_connected_transport_only": "Connected to the shared old-HP USB identity in transport-only mode. HP 39/40-series XModem operations are not implemented yet.",
    "hp_legacy_auto_connected": "Reconnected to the authorized old HP calculator.",
    "hp_legacy_auto_connect_failed": "Old-HP auto-connect failed",
    "hp_legacy_info_refreshed": "Old-HP transport information refreshed.",
    "hp_legacy_feature_unavailable": "This operation is not part of the conservative old-HP Kermit capability set.",
    "hp_legacy_refresh_tooltip": "Request the current HP RPL directory through Kermit RDIR.",
    "hp_legacy_kermit_not_selected": "Kermit was not enabled because 03f0:0121 may be an HP 39/40-series calculator.",
    "hp_legacy_dropzone_title": "Send HP object files",
    "hp_legacy_dropzone_subtitle": "HP 48gII/49g+/50g only: start SERVER (Awaiting Server Cmd.) before transferring.",
    "hp_legacy_xmodem_only_hint": "HP 39/40-series support currently stops at USB transport detection; its XModem file protocol is not implemented.",
    "hp_legacy_files_title": "HP RPL directory objects",
    "hp_legacy_files_loaded": "Loaded {count} old-HP object(s) from {path}.",
    "hp_legacy_confirm_send": "Send {count} object file(s) through Kermit? The calculator's receive-overwrite flag controls conflicts.",
    "hp_legacy_prompt_remote_name": "Calculator variable name for {file}:",
    "hp_legacy_send_skipped": "Skipped {file}: no calculator variable name was supplied.",
    "hp_legacy_file_sent": "Sent {file} as {name} through Kermit.",
    "hp_legacy_upload_failed": "Old-HP Kermit upload failed",
    "hp_legacy_file_received": "Received {file} through Kermit.",
    "hp_legacy_download_failed": "Old-HP Kermit download failed",
    "hp_legacy_directory_download_unavailable": "Recursive old-HP directory download is not implemented; open the directory on the calculator and refresh its listing.",
    "hp_legacy_backup_unavailable": "Whole-calculator backup is not exposed for the old-HP Kermit backend.",
    "hp_legacy_mutation_unavailable": "Delete and rename are deliberately not exposed through old-HP Kermit host commands.",
    "connect_calculator": "Connect Calculator",
    "casio_flash_open": "… or use Casio calculator flash drive",
    "casio_flash_open_instructions": "Connect your calculator in USB Flash mode. In the folder picker, select the calculator’s flash drive, then allow your browser to read and write files on it.",
    "casio_flash_choose_drive": "Choose drive…",
    "casio_flash_close": "Close flash drive",
    "casio_flash_drive": "Flash drive",
    "casio_flash_mode": "USB Flash",
    "casio_flash_transfer_hint": "Copy files to or from the drive. When finished, eject it through your operating system.",
    "casio_flash_mainmem_change": "This file represents data in the calculator’s main memory.",
    "casio_flash_rename_remove_failed": "Copied the file to {name}. Removing the original failed ({error}).",
    "casio_flash_feature_unavailable": "This operation is unavailable in USB Flash mode.",
    "welcome_title": "Welcome to WebTILP!",
    "welcome_text": "Plug in your calculator, then click \"Connect Calculator\"; WebTILP will detect its family automatically.",
    "webusb_unavailable_title": "WebUSB is not available in this browser.",
    "webusb_unavailable_text": "Please use a WebUSB-compatible browser like Chrome, Edge, or Brave.",
    "webserial_only_title": "WebUSB is not available; WebSerial support only.",
    "webserial_only_text": "This browser supports WebSerial, so WebTILP can connect to TI-83/84 Evo, old HP 03f0:0121 calculators, or an explicitly selected GrayLink serial cable. Use a WebUSB-enabled browser for other USB calculators.",
    "device": "Device",
    "model": "Model",
    "free_memory": "Free Memory",
    "refresh_device_info": "Refresh Device Info",
    "device_info_unsupported": "This model doesn’t report device information.",
    "sync_clock": "Sync Clock",
    "transfers": "Transfers",
    "is_ready": "Is Ready",
    "dropzone_title": "Drop files to send",
    "dropzone_subtitle": "Make sure to select appropriate TI files",
    "send_selected_files": "Send Selected Files",
    "make_backup": "Make Backup",
    "receive_os": "Receive OS",
    "download_os_so_far": "Download OS so far",
    "dump_rom": "Dump ROM",
    "leave_exam_mode": "Leave exam mode",
    "remote_keys": "Remote Key/Action send",
    "key_input_placeholder": "Key name or code (hex/dec)",
    "send_key": "Send Key",
    "calculator_variables": "Calculator Variables",
    "preview": "Preview",
    "reindent": "Reindent",
    "download": "Download",
    "filter_name_or_type": "Filter name or type",
    "refresh_list": "Refresh List",
    "new_folder": "New Folder",
    "receive_selected": "Receive Selected",
    "delete_selected": "Delete Selected",
    "name": "Name",
    "type": "Type",
    "size": "Size",
    "location": "Location",
    "folder": "Folder",
    "kind": "Kind",
    "screenshot": "Screenshot",
    "take_screenshot": "Take Screenshot",
    "nspire_live_view_start": "Start Live View",
    "nspire_live_view_stop": "Stop Live View",
    "nspire_live_view_requires_os": "Live View requires OS {version} or later.",
    "nspire_live_view_unknown_os": "Refresh Device Info to check the handheld OS version.",
    "nspire_live_view_error": "Live view failed ({error}).",
    "download_png": "Download PNG",
    "activity_log": "Activity Log",
    "clear_log": "Clear Log",
    "debug_log": "Debug log",
    "debug_log_unavailable": "No debug log is available yet. Connect a calculator and perform an operation first.",
    "debug_log_downloaded": "Debug log download started.",
    "debug_log_failed": "Could not download the debug log.",
    "settings_title": "Settings",
    "cable": "Cable",
    "force_cable_hint": "Force cable to skip probing.",
    "calculator_model": "Calculator model",
    "auto_probe_hint": "Auto uses probing to detect the model.",
    "silverlink_hint": "SilverLink requires manual model selection.",
    "graylink_hint": "GrayLink requires manual model selection and a WebSerial RS232 adapter.",
    "calc_group_accessories": "Accessories",
    "cable_timeout": "Cable timeout (1/10s)",
    "cable_delay": "Cable delay (us)",
    "language": "Language",
    "convert_script_files": "Convert source files and images to calculator format",
    "mpy_conversion_disabled": "Enable script conversion in Settings to send {file}.",
    "mpy_unsupported_target": "{file} requires a CE Python, Evo, or TI-Nspire CX II calculator.",
    "mpy_incompatible": "{file} is not compatible bytecode for {target}. Recompile the source for this calculator; changing the file extension does not convert bytecode.",
    "mpy_invalid_name": "Invalid module filename {file}. Use {rule}; the Python import name is preserved.",
    "mpy_name_rule_short": "1–8 letters, digits or underscores, starting with a letter",
    "mpy_name_rule_nspire": "1–240 letters, digits or underscores",
    "mpy_ce_too_large": "{file} is too large to fit in a CE AppVar.",
    "source_conversion_name_conflict": "Multiple selected files would be sent as {name}. Rename one before transferring.",
    "settings_note": "Changing settings resets the current handle. Reconnect for full effect.",
    "offline_ready": "This app can now run without a network connection.",
    "offline_update_available": "An update is available. Reload to use the latest version.",
    "reload_for_update": "Reload for update",
    "clear_offline_cache": "Clear offline cache",
    "update_available": "Update available",
    "reset_defaults": "Reset Defaults",
    "save_settings": "Save Settings",
    "transfer_options": "Transfer Options",
    "transfer_note": "Location/folder options depend on calculator capabilities. Existing variables are overwritten only if confirmed.",
    "transfer_overwrite_all": "Overwrite all existing items (no per-file confirmation)",
    "transfer_all_ram": "All RAM",
    "transfer_all_archive": "All Archive",
    "file": "File",
    "variable": "Variable",
    "cancel": "Cancel",
    "start_transfer": "Start Transfer",
    "create_folder": "Create Folder",
    "folder_name": "Folder name",
    "parent_folder": "Parent folder",
    "new_folder_placeholder": "New folder name",
    "new_folder_note": "Pick a parent folder or root to create a top-level folder.",
    "create": "Create",
    "backup_options": "Backup Options",
    "backup_format": "Backup format",
    "standard_backup_file": "Standard backup file",
    "tigroup": "TIGroup (.tig)",
    "include_in_tigroup": "Include in TIGroup",
    "ram": "RAM",
    "archive": "Archive",
    "flash_apps": "Flash apps",
    "backup_note": "Standard backups may fail on large memory contents. TIGroup is recommended for big backups.",
    "backup_manual_note": "After clicking Create Backup, send a Backup from the calculator's LINK menu. WebTILP will wait for you to start it.",
    "backup_manual_waiting": "Waiting for backup: send a Backup from the calculator's LINK menu.",
    "receive_variables": "Receive Variables",
    "receive_variables_waiting": "Waiting for variables from the calculator…",
    "receive_variables_82": "On the calculator, press 2nd → LINK → SEND. Choose a selection option, select the variables, then choose TRANSMIT → 1:Transmit.",
    "receive_variables_85": "On the calculator, press 2nd → LINK → F1:SEND. Select the variables, then press F1:XMIT.",
    "send_variables_82": "Before starting, put the calculator in receive mode with 2nd → LINK → RECEIVE → 1:Receive. Confirm any overwrite on the calculator.",
    "send_variables_85": "Before starting, put the calculator in receive mode with 2nd → LINK → F2:RECV. Confirm any overwrite on the calculator.",
    "loading_dirlist": "Loading directory listing...",
    "create_backup": "Create Backup",
    "theme_prefix": "Theme",
    "theme_dark_modern": "Dark Modern",
    "theme_light_modern": "Light Modern",
    "theme_retro": "Retro Terminal",
    "theme_professional_light": "Professional Light",
    "theme_professional_dark": "Professional Dark",
    "theme_minimal": "Minimal",
    "auto": "Auto",
    "directlink_usb": "DirectLink USB",
    "silverlink_usb": "SilverLink (Graph Link USB)",
    "idle": "Idle",
    "error_title": "Error",
    "notice_title": "Notice",
    "status_loading_module": "Loading module...",
    "status_module_ready": "WebTILP ready",
    "status_connected": "Connected",
    "status_connection_failed": "Connection failed",
    "status_hp_legacy_serial_authorization_required": "Click Connect Calculator again to authorize the HP serial port.",
    "status_evo_serial_authorization_required": "Click Connect Calculator again to authorize the Evo serial port.",
    "alert_evo_serial_authorization_required": "To authorize access to your Evo serial port for the first time, your browser requires another click. Click Connect Calculator again, then select the Evo serial port in the permission dialog.",
    "status_disconnected": "Disconnected",
    "status_device_connected": "Device connected",
    "status_webusb_unsupported": "WebUSB unsupported",
    "status_webserial_only": "WebSerial-only mode",
    "status_insecure_context": "Insecure context",
    "status_connection_lost": "Connection lost",
    "status_select_device": "Select device to continue",
    "unknown": "Unknown",
    "root": "(root)",
    "force_disconnect_reset": "Force disconnect and reset",
    "alert_unknown_cable_param": "Unknown cable URL parameter: {value}",
    "alert_unknown_calc_param": "Unknown calc URL parameter: {value}",
    "alert_failed_resolve_calc_param": "Failed to resolve calc URL parameter: {value}",
    "alert_invalid_timeout_param": "Invalid timeout URL parameter: {value}",
    "alert_invalid_delay_param": "Invalid delay URL parameter: {value}",
    "alert_unknown_theme_param": "Unknown theme URL parameter: {value}",
    "alert_silverlink_model_required": "SilverLink detected. Please choose a calculator model in Settings before connecting.",
    "alert_silverlink_choose_model": "SilverLink requires choosing a calculator model.",
    "alert_graylink_model_required": "GrayLink requires choosing a calculator model in Settings before connecting.",
    "alert_bundle_only_files": "Please transfer bundle files by themselves.",
    "alert_bundle_one_at_a_time": "Please transfer one bundle file at a time.",
    "alert_bundle_ce_only": "This bundle can only be installed on TI-84 Plus CE / TI-83 Premium CE calculators.",
    "alert_bundle_no_transferable_files": "Bundle archive contains no transferable files.",
    "alert_select_file_to_transfer": "Select at least one file to transfer.",
    "alert_cannot_overwrite_locked": "Cannot overwrite {name} because it is locked/archived. Unarchive/unlock it on the calculator and retry.",
    "alert_failed_clear_attributes": "Failed to clear attributes for {name} ({error}).",
    "alert_failed_delete_existing": "Failed to delete existing {name} ({error}).",
    "confirm_switch_to_silverlink": "A SilverLink cable is connected but Settings force DirectLink. Switch to SilverLink and choose a model?",
    "confirm_switch_to_directlink": "A DirectLink calculator is connected but Settings force SilverLink. Switch to DirectLink?",
    "confirm_replug_after_device_info": "You will have to physically unplug and replug the cable after that. Continue?",
    "confirm_load_dirlist_before_transfer": "Directory listing has not been loaded yet. It is highly recommended before transfers. Load it now?",
    "list_from_backup": "List from backup…",
    "confirm_backup_dirlist": "This calculator cannot list variables directly. Receive a full backup and read its variable table instead? This may take a while. After confirming, send a Backup from the calculator's LINK menu.",
    "backup_dirlist_note": "Read-only snapshot from a backup. Refresh List receives a new backup; individual variables cannot be received from this view.",
    "confirm_overwrite_existing": "{name} already exists there. Overwrite?",
    "confirm_cross_model_evo_os": "The file {file} is for {source}, but the connected calculator expects an OS for {target}. Sending an OS for another model may fail. Continue anyway?",
    "confirm_large_backup_continue_standard": "Backup data may exceed 65535 bytes and fail. TIGroup is recommended for large backups. Continue with standard backup anyway?",
    "confirm_receive_os_notice": "This will receive the TI-Nspire OS from the calculator. It should take a few minutes.\nYou will then be prompted to save the OS file on your computer.\nTo begin the process, on your Nspire, press [on] then [2] then [menu] then [A] (\"Send OS\").\nOnce done, confirm here / press OK to continue.",
    "confirm_dump_rom_notice": "ROM contents are copyrighted by Texas Instruments.\nYou are not allowed to copy and/or distribute ROM images.\nProceed only if you understand the legal restrictions.\n\nThis will send a dumper program to the calculator and then read back the ROM.\nContinue?",
    "confirm_download_items_from_folders": "Download {items} item(s) from {folders} folder(s)?",
    "confirm_delete_items": "Delete {count} item(s) from the calculator?",
    "confirm_delete_entry": "Delete {kind} {name}?",
    "confirm_delete_folder_contents": "Delete folder {name} and all its contents?",
    "confirm_delete_items_with_contents": "Delete {count} selected item(s), including all contents of selected folders?",
    "confirm_download_items_from_target": "Download {count} item(s) from {target}?",
    "prompt_rename_entry": "Rename {kind}:",
    "kind_folder": "folder",
    "kind_item": "item",
    "close": "Close",
    "backup_receive_first": "Click Create Backup in WebTILP first.",
    "backup_receive_82": "On the calculator: 2nd → LINK → SEND → 4:Back Up… → 1:Transmit.",
    "backup_receive_8586": "On the calculator: 2nd → LINK → F1:SEND → F1:BKUP → F1:XMIT.",
    "backup_receive_finish": "Keep the cable connected. WebTILP downloads the backup when the transfer finishes.",
    "backup_receive_auto": "Keep the calculator on its home screen. WebTILP starts the backup automatically.",
    "backup_rom_menu_note": "Button names can vary with the ROM version. Follow the corresponding SEND / RECEIVE choices in your calculator’s LINK menu.",
    "backup_restore_title": "Restore Backup",
    "backup_receive_title": "Receiving Backup",
    "backup_restore_file": "Backup file: {file}",
    "backup_restore_warning": "Restoring a memory backup replaces the calculator’s current memory. Save a backup first if you need to keep it.",
    "backup_restore_82_prepare": "Before clicking Restore Backup, put the calculator in receive mode: 2nd → LINK → RECEIVE → 1:Receive.",
    "backup_restore_8586_prepare": "Before clicking Restore Backup, put the calculator in receive mode: 2nd → LINK → F2:RECV.",
    "backup_restore_auto": "Keep the calculator on its home screen. WebTILP starts the restore automatically.",
    "backup_restore_start": "Click Restore Backup in WebTILP.",
    "backup_restore_82_continue": "When the calculator shows WARNING — Backup, press 1:Continue to begin restoring.",
    "backup_restore_8586_continue": "When the calculator shows WARNING Memory Backup, press F1:CONT to begin restoring.",
    "backup_wait_82": "Waiting for backup: on the calculator, LINK → SEND → 4:Back Up… → 1:Transmit.",
    "backup_wait_8586": "Waiting for backup: on the calculator, LINK → F1:SEND → F1:BKUP → F1:XMIT.",
    "backup_restore_wait": "On the calculator, choose Continue / CONT at the backup warning.",
    "backup_transfer_cancel": "Cancel transfer",
    "backup_transfer_cancelling": "Cancelling transfer…"
};

const LOCALE_CACHE = new Map([['en', I18N_EN]]);
const LOCALE_BASE_PATH = 'i18n';

async function loadLocaleDictionary(language) {
    const lang = normalizeLanguageCode(language) || 'en';
    if (LOCALE_CACHE.has(lang)) {
        return LOCALE_CACHE.get(lang);
    }
    try {
        const response = await fetch(`${LOCALE_BASE_PATH}/${lang}.json`, { cache: 'no-store' });
        if (!response.ok) {
            throw new Error(`HTTP \${response.status}`);
        }
        const data = await response.json();
        LOCALE_CACHE.set(lang, data || {});
        return data || {};
    } catch (err) {
        console.warn('[WebTILP] Failed to load locale', lang, err);
        LOCALE_CACHE.set(lang, {});
        return {};
    }
}


const STATUS_I18N_KEYS = new Set([
    'status_loading_module',
    'status_module_ready',
    'status_connected',
    'status_connection_failed',
    'status_sharp_serial_authorization_required',
    'status_hp_legacy_serial_authorization_required',
    'status_evo_serial_authorization_required',
    'status_zero_serial_authorization_required',
    'status_disconnected',
    'status_device_connected',
    'status_webusb_unsupported',
    'status_webserial_only',
    'status_insecure_context',
    'status_connection_lost',
    'status_select_device',
    'idle'
]);

function normalizeLanguageCode(code) {
    const raw = String(code || '').trim().toLowerCase();
    if (!raw) {
        return null;
    }
    if (raw === 'zh' || raw.startsWith('zh-') || raw.startsWith('zh_')) {
        return 'zh';
    }
    const base = raw.split(/[-_]/)[0];
    if (SUPPORTED_LANGUAGES.includes(raw)) {
        return raw;
    }
    if (SUPPORTED_LANGUAGES.includes(base)) {
        return base;
    }
    return null;
}

function detectBrowserLanguage() {
    const candidates = [];
    if (Array.isArray(navigator.languages)) {
        candidates.push(...navigator.languages);
    }
    if (navigator.language) {
        candidates.push(navigator.language);
    }
    for (const candidate of candidates) {
        const normalized = normalizeLanguageCode(candidate);
        if (normalized) {
            return normalized;
        }
    }
    return 'en';
}

function resolveUiLanguage(configuredLanguage) {
    const normalizedConfigured = normalizeLanguageCode(configuredLanguage);
    if (normalizedConfigured && normalizedConfigured !== 'auto') {
        return normalizedConfigured;
    }
    return detectBrowserLanguage();
}

function t(key) {
    const language = state.uiLanguage || 'en';
    const locale = LOCALE_CACHE.get(language);
    if (locale && Object.prototype.hasOwnProperty.call(locale, key)) {
        return locale[key];
    }
    if (Object.prototype.hasOwnProperty.call(I18N_EN, key)) {
        return I18N_EN[key];
    }
    return key;
}

function tFormat(key, vars = {}) {
    let text = String(t(key));
    for (const [name, value] of Object.entries(vars)) {
        text = text.replaceAll(`{${name}}`, String(value));
    }
    return text;
}

function getOptionLabel(option) {
    if (option.labelKey) {
        return t(option.labelKey);
    }
    return option.label;
}

function getOptionLabels(option) {
    const labels = [];
    if (option.label) {
        labels.push(String(option.label));
    }
    if (option.labelKey) {
        labels.push(String(t(option.labelKey)));
        const englishLabel = I18N_EN?.[option.labelKey];
        if (englishLabel) {
            labels.push(String(englishLabel));
        }
    }
    return labels;
}

function setTextContent(element, value) {
    if (element) {
        element.textContent = value;
    }
}

function isMinimalTheme() {
    return document.body.dataset.theme === 'minimal';
}

function iconMarkup(name) {
    return `<svg class="icon" aria-hidden="true"><use href="#icon-${name}"></use></svg>`;
}

function themeIconMarkup(name, emoji) {
    const glyph = isMinimalTheme() ? iconMarkup(name) : escapeHtml(emoji);
    return `<span class="theme-icon" data-icon="${escapeHtml(name)}" data-emoji="${escapeHtml(emoji)}" aria-hidden="true">${glyph}</span>`;
}

function updateThemeIcons() {
    // Only replace glyphs: changing theme must preserve controls, loading state,
    // selected variables, and the existing sticky-folder header.
    document.querySelectorAll('.theme-icon').forEach(element => {
        if (isMinimalTheme()) {
            element.innerHTML = iconMarkup(element.dataset.icon);
        } else {
            element.textContent = element.dataset.emoji;
        }
    });
}

// Renders either "<emoji> <label>" (legacy themes) or a Feather-icon + label
// (Minimal theme, which drops emoji in favor of plain glyphs). Preserves any
// child badge nodes (e.g. the settings update dot) across the re-render.
function setIconLabel(element, iconName, label, emoji) {
    if (!element) {
        return;
    }
    const preserved = element.querySelector('.settings-update-dot');
    element.innerHTML = `${themeIconMarkup(iconName, emoji)} ${escapeHtml(label)}`;
    if (preserved) {
        element.appendChild(preserved);
    }
}

function getStatusTranslationKey(text) {
    const raw = String(text || '').trim();
    if (!raw) {
        return null;
    }
    return STATUS_I18N_KEYS.has(raw) ? raw : null;
}

function applyStatusTranslation(text, key = null) {
    const resolvedKey = key || getStatusTranslationKey(text);
    if (!resolvedKey) {
        return text;
    }
    return t(resolvedKey);
}

function syncStatusTranslation(text) {
    if (!els.statusText) {
        return;
    }
    const key = getStatusTranslationKey(text) || getStatusTranslationKey(els.statusText.dataset.i18nKey);
    if (key) {
        els.statusText.dataset.i18nKey = key;
        els.statusText.textContent = applyStatusTranslation(key, key);
        return;
    }
    delete els.statusText.dataset.i18nKey;
    els.statusText.textContent = text;
}

const CCALL_TIMEOUT_MS = 12000;
const NSPIRE_LIVE_FRAME_TIMEOUT_MS = 30000;
const CCALL_MIN_GAP_MS = 100;
const SUSPENDED_CCALL_GRACE_MS = 20000;
const CREATE_HANDLE_RETRY_DELAY_MS = 300;
const PROGRESS_IDLE_TIMEOUT_MS = 5000;
const AUTO_QUERY_DELAY_MS = 500;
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

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function isErrorMessage(message) {
    if (!message) {
        return false;
    }
    const text = String(message).toLowerCase();
    if (text.startsWith('error:') || text.startsWith('failed')) {
        return true;
    }
    return text.includes('(error') || text.includes('error ') || text.includes('failed');
}

function hasWebUsbTransport() {
    return Boolean(navigator.usb && self.isSecureContext);
}

function hasEvoWebSerialTransport() {
    return Boolean(navigator.serial && self.isSecureContext);
}

function hasHPPrimeWebHidTransport() {
    return Boolean(navigator.hid && self.isSecureContext);
}

function hasNumWorksWebUsbTransport() {
    return Boolean(navigator.usb && self.isSecureContext && globalThis.WebTILPNumWorks);
}

function hasAnySupportedTransport() {
    return hasWebUsbTransport() || hasEvoWebSerialTransport()
        || hasHPPrimeWebHidTransport() || hasNumWorksWebUsbTransport();
}

function showToast(message, type = 'error') {
    if (!els.toastContainer) {
        return;
    }
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    const title = type === 'error' ? t('error_title') : t('notice_title');
    const titleEl = document.createElement('div');
    titleEl.className = 'toast-title';
    titleEl.textContent = title;
    const messageEl = document.createElement('div');
    messageEl.textContent = message;
    toast.appendChild(titleEl);
    toast.appendChild(messageEl);
    els.toastContainer.appendChild(toast);
    requestAnimationFrame(() => {
        toast.classList.add('show');
    });
    const timeout = type === 'error' ? 6000 : 4000;
    setTimeout(() => {
        toast.classList.remove('show');
        setTimeout(() => toast.remove(), 250);
    }, timeout);
}

function getFallbackErrorMessage(code) {
    return ERROR_CODE_FALLBACKS.get(code) || '';
}

function getErrorMessage(module, code) {
    if (!module || code === 0) {
        return '';
    }
    try {
        return module.ccall('get_error_message', 'string', ['number'], [code]) || '';
    } catch (err) {
        console.warn('[WebTILP] Failed to resolve error message', err);
    }
    return '';
}

function formatErrorResult(module, code) {
    if (code === null || code === undefined || Number.isNaN(Number(code))) {
        return 'error (unknown)';
    }
    const numericCode = Number(code);
    const message = getErrorMessage(module, code);
    let raw = 0;
    if (module) {
        try {
            raw = module._get_raw_protocol_code(numericCode);
        } catch (err) {
            console.warn('[WebTILP] Failed to resolve raw protocol code', err);
            raw = 0;
        }
    }
    let label = raw ? `0x${raw.toString(16).toUpperCase().padStart(4, '0')}` : `${numericCode}`;
    if (raw && numericCode === TICALCS_EVO_ERROR) {
        const wireCode = String.fromCharCode((raw >> 8) & 0xFF, raw & 0xFF);
        if (/^[A-Z]{2}$/.test(wireCode)) {
            label = wireCode;
        }
    }
    if (!message) {
        const fallback = getFallbackErrorMessage(numericCode);
        return fallback ? `error ${label}: ${fallback}` : `error ${label}`;
    }
    const firstLine = message.split('\n').map(line => line.trim()).find(Boolean) || message;
    const cleaned = firstLine.replace(/^Msg:\s*/i, '').replace(/\.$/, '');
    if (numericCode === TICALCS_EVO_ERROR) {
        const match = cleaned.match(/^TI-Evo Kermit result [A-Z]{2}\s+\((.+)\)$/i);
        if (match) {
            return `${label} (${match[1]})`;
        }
    }
    return `error ${label}: ${cleaned}`;
}

function formatHPPrimeError(module, code) {
    if (code === null || code === undefined || Number.isNaN(Number(code))) {
        return t('hp_prime_error_unknown');
    }
    const numericCode = Number(code);
    let message = '';
    try {
        message = module?.ccall('hp_prime_get_error_message', 'string',
            ['number'], [numericCode]) || '';
    } catch (err) {
        console.warn('[WebTILP] Failed to resolve HP Prime error message', err);
    }
    return message ? `${message} (${numericCode})`
        : tFormat('hp_prime_error_code', { code: numericCode });
}

function formatCasioError(module, code) {
    if (code === null || code === undefined || Number.isNaN(Number(code))) {
        return t('casio_error_unknown');
    }
    const numericCode = Number(code);
    let message = '';
    try {
        message = module?.ccall('casio_get_error_message', 'string',
            ['number'], [numericCode]) || '';
    } catch (err) {
        console.warn('[WebTILP] Failed to resolve Cahute error message', err);
    }
    return message ? `${message} (${numericCode})`
        : tFormat('casio_error_code', { code: numericCode });
}

function clearNativeWarnings() {
    if (state.module) {
        try {
            state.module.ccall('clear_native_warnings', 'void', [], []);
        } catch {
            // Older builds may not expose native warning capture yet.
        }
    }
}

function getNativeWarningSuffix(handledErrorCode = null) {
    const warnings = [];
    if (state.module) {
        try {
            const nativeWarnings = state.module.ccall('get_native_warnings', 'string', [], []);
            if (nativeWarnings) {
                warnings.push(...nativeWarnings.split(/\n+/));
            }
        } catch {
            // Older builds may not expose native warning capture yet.
        }
    }
    const unique = [];
    const isHandledEvoError = Number(handledErrorCode) === TICALCS_EVO_ERROR;
    for (const warning of warnings) {
        const text = String(warning || '').trim();
        if (isHandledEvoError && text.startsWith('TI-Evo Kermit E packet')) {
            continue;
        }
        if (text && !unique.includes(text)) {
            unique.push(text);
        }
    }
    return unique.length ? ` Details: ${unique.join(' ')}` : '';
}

function makeModulePrintHandlers(touchProgress = null) {
    return {
        print: (...args) => {
            if (touchProgress) {
                touchProgress();
            }
            console.log(...args);
        },
        printErr: (...args) => {
            if (touchProgress) {
                touchProgress();
            }
            console.error(...args);
        }
    };
}

function isAcceptableLeaveExamModeDiscError(err) {
    const text = String(err?.message || err || '').toLowerCase();
    return text.includes('device was disconnected')
        || text.includes('failed to execute')
        || text.includes('transfer error')
        || text.includes('memory access out of bounds')
        || text.includes('runtimeerror');
}

function isFatalWasmRuntimeError(err) {
    const text = String(err?.message || err || '').toLowerCase();
    return text.includes('memory access out of bounds')
        || text.includes('cannot use deleted val')
        || (text.includes('runtimeerror') && text.includes('wasm'));
}

function handleFatalWasmRuntimeError(err) {
    console.error('[WebTILP] Fatal WASM runtime error', err);
    retireModule(state.module, String(err?.message || err || 'fatal WASM runtime error'));
    clearActiveOperations();
    // Do not call back into WASM after a fatal runtime error.
    state.module = null;
    state.handle = 0;
    state.cableOpen = false;
    state.handlePromise = null;
    state.connectInProgress = false;
    state.silentReconnectInProgress = false;
    setConnected(false);
    setStatus('status_connection_lost', false);
    log('Connection lost due to calculator reset/disconnect. Please reconnect.');
}

/**
 * Per-module Asyncify call bookkeeping. Asyncify supports a single suspended
 * call at a time, so every async ccall is serialized through `tail`, and a
 * call abandoned by the JS side (timeout) keeps the module blocked until the
 * underlying call actually returns. `markDead` permanently retires the module
 * (suspended call that never returned, fatal runtime error, teardown) so
 * queued and future callers fail fast instead of re-entering suspended WASM.
 * @param {any} module
 */
function getModuleCallState(module) {
    let cs = module.__ccallState;
    if (!cs) {
        let signalDead = null;
        const deadSignal = new Promise(resolve => {
            signalDead = resolve;
        });
        cs = {
            tail: Promise.resolve(),
            dead: false,
            deadReason: '',
            deadSignal,
            markDead(reason) {
                if (!cs.dead) {
                    cs.dead = true;
                    cs.deadReason = reason || 'module retired';
                    signalDead();
                }
            }
        };
        module.__ccallState = cs;
    }
    return cs;
}

function makeModuleDeadError(cs) {
    const err = new Error(`WASM module needs reinitialization (${cs.deadReason}). Please reconnect.`);
    err.wasmModuleDead = true;
    return err;
}

let lastDebugLog = null;

function readDebugLog(module, path) {
    try {
        // A retired module may have generated its final trace during teardown.
        path ||= module.FS.readFile('/home/web_user/.ticables/debug-log-path', {encoding: 'utf8'});
        const data = module.FS.readFile(path);
        if (data?.length) return {name: path.split('/').pop(), data};
    } catch { /* No trace in this session, or teardown has not completed. */ }
    return null;
}

function retireModule(module, reason) {
    if (module) {
        // Native teardown may have generated the trace just before retirement.
        // Keep bytes rather than retaining an entire retired WASM heap.
        lastDebugLog = readDebugLog(module) || lastDebugLog;
        getModuleCallState(module).markDead(reason);
    }
}

// WebUSB has no transfer timeout, and libusb's WebUSB cancellation is a no-op.
// A rejected wrapper promise delivers exactly one completion to libusb; late
// browser results stay in JS. Copy DirectLink OUT data so outstanding browser
// I/O cannot retain a native buffer after the deadline. Close/drain still owns
// the module's call slot until browser I/O settles (close can itself be slow).
// Cover SilverLink and TI-84 Plus DirectLink.
// Other calculator families retain their own transport/recovery behavior.
const tiUsbTransports = new WeakMap();
function installTiUsbTransport(device) {
    if (device?.vendorId !== 0x0451
        || (device.productId !== PID_SILVERLINK && !TI84P_FAMILY_PIDS.has(device.productId))) return null;
    const isSilverLink = device.productId === PID_SILVERLINK;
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
        else stopped.catch(error => console.warn('[WebTILP] DirectLink USB close failed', error));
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
                timer = setTimeout(() => resolve(expired), timeoutMs);
            })]);
            if (result === expired) {
                await abortTransfer();
                throw new DOMException(`${label} transfer timed out after ${timeoutMs} ms.`, 'TimeoutError');
            }
            return result;
        } finally {
            clearTimeout(timer);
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
                    console.warn(`[WebTILP] ${label} USB reset failed; reopening and draining the cable`, error);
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

async function recoverTiUsbOperation(module, name, returnType, value, handle) {
    const device = module.__tiUsbDevice || state.authorizedDevice;
    const transport = tiUsbTransports.get(device);
    const protocolCall = /^(calc_(recv_|send_|dump_|del_|new_|rename_|change_|screenshot|dirlist_json|get_clock_json|sync_clock)|send_file_(entry_)?custom$|finish_var_send$|is_ready$|nspire_live_screen_stop$)/.test(name);
    const failed = (returnType === 'number' && protocolCall && value !== 0)
        || (name === 'calc_get_info_string' && !value);
    if (!transport || !failed) return value;
    // Still own the Asyncify slot here. Native close discards libticables' rBuf;
    // USB recovery discards the hardware pipe. Preserve the original error.
    if (state.module === module) state.cableOpen = false;
    // WebUSB rejects overlapping close calls. Let the deadline's browser close
    // finish before libusb closes its handle, or its open/close chain is poisoned.
    if (transport.isDirectLink) await transport.abort();
    await module.ccall('close_cable', 'number', ['number'], [handle], { async: true });
    await transport.recover();
    return value;
}

/**
 * Called when a JS-side timeout fired while the underlying WASM call is still
 * suspended inside Asyncify. The call cannot be cancelled from JS; if it does
 * not return within a grace period, the module is unusable and must be
 * reinitialized.
 * @param {any} module
 * @param {string} name
 * @param {Promise<any>} underlying
 */
function watchAbandonedCcall(module, name, underlying) {
    const cs = getModuleCallState(module);
    let settled = false;
    underlying.then(() => { settled = true; }, () => { settled = true; });
    console.warn(`[WebTILP] ${name} timed out on the JS side but is still running in the WASM module; blocking further WASM calls until it returns.`);
    setTimeout(() => {
        if (settled || cs.dead) {
            return;
        }
        const err = new Error(`${name} never returned; the WASM module is stuck in a suspended Asyncify call`);
        cs.markDead(err.message);
        if (state.module === module) {
            handleFatalWasmRuntimeError(err);
        }
    }, SUSPENDED_CCALL_GRACE_MS);
}

/**
 * @template T
 * @param {Promise<T>} promise
 * @param {string} label
 * @param {number|null} timeoutMs
 * @returns {Promise<T>}
 */
async function withTimeout(promise, label, timeoutMs = CCALL_TIMEOUT_MS) {
    if (timeoutMs === null) {
        return promise;
    }

    let timer;
    const timeoutPromise = new Promise((_, reject) => {
        timer = setTimeout(() => {
            const err = new Error(`${label} timed out`);
            err.ccallTimeout = true;
            reject(err);
        }, timeoutMs);
    });
    try {
        return await Promise.race([promise, timeoutPromise]);
    } finally {
        clearTimeout(timer);
    }
}

/**
 * @template T
 * @param {Promise<T>} promise
 * @param {string} label
 * @param {number|null} timeoutMs
 * @param {number} pollMs
 * @param {any} module
 * @returns {Promise<T>}
 */
async function withProgressTimeout(promise, label, timeoutMs = CCALL_TIMEOUT_MS, pollMs = 100, module = null) {
    let done = false;
    let value;
    let error;
    promise
        .then(result => {
            done = true;
            value = result;
        })
        .catch(err => {
            done = true;
            error = err;
        });

    let lastProgress = state.lastProgressTs || Date.now();
    let lastTick = readProgressTick();
    while (!done) {
        await sleep(pollMs);
        if (done) break; // Native completion may also restore a shorter deadline.
        const tick = readProgressTick();
        if (tick !== null && tick !== lastTick) {
            lastTick = tick;
            state.lastProgressTs = Date.now();
            refreshProgressDetails();
        }
        if (state.lastProgressTs > lastProgress) {
            lastProgress = state.lastProgressTs;
        }
        if (module?.__manualLinkWaiting) {
            // The calculator may be waiting for an overwrite decision.
            // Give subsequent packets their full deadline once it replies.
            lastProgress = Date.now();
        }
        // A protocol WAIT or Flash GC can extend the native packet deadline.
        // Keep the JS watchdog from aborting a receive the calculator requested.
        const idleTimeout = Math.max(timeoutMs, module?.__cableTimeoutMs || 0);
        if (timeoutMs !== null && Date.now() - lastProgress > idleTimeout) {
            const timeoutErr = new Error(`${label} timed out`);
            timeoutErr.ccallTimeout = true;
            throw timeoutErr;
        }
    }
    if (error) {
        throw error;
    }
    return value;
}

/**
 * @template T
 * @param {any} module
 * @param {string} name
 * @param {string} returnType
 * @param {Array<string>} argTypes
 * @param {Array<any>} args
 * @param {{timeoutMs?: number|null, useProgress?: boolean, progressLabel?: string, prepareCall?: () => (() => void)}} options
 * @returns {Promise<T>}
 */
async function ccallAsync(module, name, returnType, argTypes, args, options = {}) {
    const opEpoch = state.operationEpoch;
    const throwIfCancelled = () => {
        if (opEpoch !== state.operationEpoch) {
            const err = new Error('Operation cancelled due to disconnect.');
            err.silent = true;
            throw err;
        }
    };
    const cs = getModuleCallState(module);
    const throwIfDead = () => {
        if (cs.dead) {
            throw makeModuleDeadError(cs);
        }
    };
    throwIfCancelled();
    throwIfDead();
    let prev, release, underlying, resumeLiveScreen;
    let entered = false;
    try {
        const liveScreen = state.nspireLiveScreen;
        if (liveScreen && liveScreen.module === module) {
            if (name === 'cleanup') {
                await stopNspireLiveScreen();
            } else if (/^(calc_|send_file_|finish_var_send$|is_ready$)/.test(name)
                || (liveScreen.ownsSession && /^(open|close)_cable$/.test(name))) {
                resumeLiveScreen = holdNspireLiveScreen(liveScreen);
                // Finish the frame and close its NavNet session before
                // taking the Asyncify slot for the foreground operation.
                if (liveScreen.ownsSession) await liveScreen.done;
            }
        }
        throwIfCancelled();
        throwIfDead();
        // Keep the Asyncify slot until the underlying WASM call settles, even
        // when its JS-side timeout expires first.
        prev = cs.tail;
        cs.tail = new Promise(resolve => {
            release = resolve;
        });
        await Promise.race([prev, cs.deadSignal]);
        throwIfCancelled();
        throwIfDead();
        const now = Date.now();
        const gap = state.lastCcallTs ? (now - state.lastCcallTs) : CCALL_MIN_GAP_MS;
        if (gap < CCALL_MIN_GAP_MS) {
            await sleep(CCALL_MIN_GAP_MS - gap);
            throwIfCancelled();
            throwIfDead();
        }
        state.lastCcallTs = Date.now();
        const timeoutMs = Object.prototype.hasOwnProperty.call(options, 'timeoutMs')
            ? options.timeoutMs
            : CCALL_TIMEOUT_MS;
        const useProgress = options.useProgress ?? false;
        const progressLabel = options.progressLabel || name;
        state.lastProgressTs = Date.now();
        let result;
        let cleanupCall = null;
        try {
            // Enter a transport scope only once this call owns the Asyncify
            // slot. Its cleanup belongs to native completion, even on timeout.
            cleanupCall = options.prepareCall?.();
            result = module.ccall(name, returnType, argTypes, args, { async: true });
        } catch (err) {
            cleanupCall?.();
            if (isFatalWasmRuntimeError(err)) {
                cs.markDead(String(err?.message || err));
                handleFatalWasmRuntimeError(err);
            }
            throw err;
        }
        entered = true;
        let settled = false;
        const native = Promise.resolve(result);
        const callResult = native.then(value => recoverTiUsbOperation(module, name, returnType, value, args[0]));
        underlying = cleanupCall ? callResult.finally(cleanupCall) : callResult;
        // DirectLink close/recovery can outlive the configured packet deadline
        // on macOS. Report the native failure promptly, retaining this FIFO slot
        // until cleanup finishes so subsequent native calls cannot overtake it.
        const visible = native.then(value => {
            const transport = tiUsbTransports.get(module.__tiUsbDevice || state.authorizedDevice);
            return transport?.isDirectLink && transport.needsRecovery ? value : underlying;
        });
        underlying.then(
            () => { settled = true; release(); },
            () => { settled = true; release(); }
        );
        const noteAbandonedIfPending = err => {
            if (err?.ccallTimeout && !settled) {
                watchAbandonedCcall(module, name, underlying);
            }
        };
        if (!useProgress) {
            try {
                const value = await withTimeout(visible, name, timeoutMs);
                throwIfCancelled();
                return value;
            } catch (err) {
                noteAbandonedIfPending(err);
                throwIfCancelled();
                if (isFatalWasmRuntimeError(err)) {
                    cs.markDead(String(err?.message || err));
                    handleFatalWasmRuntimeError(err);
                }
                throw err;
            }
        }
        startProgress(progressLabel);
        try {
            const value = await withProgressTimeout(visible, progressLabel, timeoutMs, 100, module);
            throwIfCancelled();
            return value;
        } catch (err) {
            noteAbandonedIfPending(err);
            throwIfCancelled();
            if (isFatalWasmRuntimeError(err)) {
                cs.markDead(String(err?.message || err));
                handleFatalWasmRuntimeError(err);
            }
            throw err;
        } finally {
            stopProgress(progressLabel);
        }
    } finally {
        if (!entered && prev) {
            // Never entered WASM: our slot must not unblock the chain ahead of
            // the previous call, so forward its completion instead.
            prev.then(release, release);
        }
        if (resumeLiveScreen) {
            if (underlying) underlying.then(resumeLiveScreen, resumeLiveScreen);
            else resumeLiveScreen();
        }
    }
}

const SETTINGS_DEFAULTS = {
    calcModelSchemaVersion: 2,
    cableModel: 'auto',
    calcModel: 'auto',
    cableTimeout: 50,
    cableDelay: 10,
    language: 'auto',
    convertScriptFiles: true
};

const CABLE_OPTIONS = [
    { value: 'auto', label: 'Auto' },
    { value: CABLE_DIRECTLINK, label: 'DirectLink USB' },
    { value: CABLE_SILVERLINK, label: 'SilverLink (Graph Link USB)' },
    { value: CABLE_GRAYLINK, label: 'GrayLink serial (RS232)' }
];

// Both DBUS cables also support TI Presenter, CBL/CBR, CBL2/CBR2 and LabPro.
const SILVERLINK_CALC_VALUES = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 16, 17, 37, 38, 39, 40, 41, 42]);
const DIRECTLINK_CALC_VALUES = new Set([13, 14, 15, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 48, 49, 50]);

// Match desktop TiLP's family order, followed by the other manual backends.
const CALC_MODEL_GROUPS = [
    { id: 'z80', label: 'Z80' },
    { id: 'ez80', label: 'eZ80' },
    { id: '68k', label: '68k' },
    { id: 'nspire', label: 'Nspire' },
    { id: 'evo', label: 'Evo' },
    { id: 'accessories', label: 'Accessories', labelKey: 'calc_group_accessories' },
    { id: 'casio', label: 'Casio' },
    { id: 'sharp', label: 'Sharp' },
    { id: 'zero', label: 'Zero' }
];

const CALC_MODEL_OPTIONS = [
    { value: 'auto', label: 'Auto' },
    { value: 'casio-rm7000', label: 'Casio RM-7000 (native OS loader)', group: 'casio' },
    { value: 'casio-rm9000', label: 'Casio RM-9000 (native OS loader)', group: 'casio' },
    { value: 'zero-zgc4', label: 'Zero ZGC4', group: 'zero' },
    { value: 'sharp-auto', label: 'Sharp EL-99xx (auto)', group: 'sharp' },
    { value: 'sharp-el9400', label: 'Sharp EL-9400', group: 'sharp' },
    { value: 'sharp-el9450', label: 'Sharp EL-9450', group: 'sharp' },
    { value: 'sharp-el9600', label: 'Sharp EL-9600', group: 'sharp' },
    { value: 'sharp-el9650', label: 'Sharp EL-9650', group: 'sharp' },
    { value: 'sharp-el9900', label: 'Sharp EL-9900', group: 'sharp' },
    { value: 'sharp-el9900g', label: 'Sharp EL-9900G', group: 'sharp' },
    { value: 'sharp-el9900gsii', label: 'Sharp EL-9900G SII', group: 'sharp' },
    { value: 'sharp-el9950', label: 'Sharp EL-9950', group: 'sharp' },
    { value: 1, label: 'TI-73', group: 'z80' },
    { value: 2, label: 'TI-82', group: 'z80' },
    { value: 3, label: 'TI-83', group: 'z80' },
    { value: 4, label: 'TI-83+', group: 'z80' },
    { value: 5, label: 'TI-84+', group: 'z80' },
    { value: 6, label: 'TI-85', group: 'z80' },
    { value: 7, label: 'TI-86', group: 'z80' },
    { value: 8, label: 'TI-89', group: '68k' },
    { value: 9, label: 'TI-89 Titanium', group: '68k' },
    { value: 10, label: 'TI-92', group: '68k' },
    { value: 11, label: 'TI-92+', group: '68k' },
    { value: 12, label: 'Voyage 200', group: '68k' },
    { value: 13, label: 'TI-84+ USB', group: 'z80' },
    { value: 14, label: 'TI-89 Titanium USB', group: '68k' },
    { value: 15, label: 'TI-Nspire', group: 'nspire' },
    { value: 16, label: 'TI-80', group: 'z80' },
    { value: 17, label: 'TI-84 Plus C', group: 'z80' },
    { value: 18, label: 'TI-84 Plus C USB', group: 'z80' },
    { value: 19, label: 'TI-83 Premium CE', group: 'ez80' },
    { value: 20, label: 'TI-84 Plus CE', group: 'ez80' },
    { value: 21, label: 'TI-82 Advanced', group: 'z80' },
    { value: 22, label: 'TI-84 Plus T', group: 'z80' },
    { value: 23, label: 'TI-Nspire Cradle', group: 'accessories' },
    { value: 24, label: 'TI-Nspire Clickpad', group: 'nspire' },
    { value: 25, label: 'TI-Nspire Clickpad CAS', group: 'nspire' },
    { value: 26, label: 'TI-Nspire Touchpad', group: 'nspire' },
    { value: 27, label: 'TI-Nspire Touchpad CAS', group: 'nspire' },
    { value: 28, label: 'TI-Nspire CX', group: 'nspire' },
    { value: 29, label: 'TI-Nspire CX CAS', group: 'nspire' },
    { value: 30, label: 'TI-Nspire CM-C', group: 'nspire' },
    { value: 31, label: 'TI-Nspire CM-C CAS', group: 'nspire' },
    { value: 32, label: 'TI-Nspire CX II', group: 'nspire' },
    { value: 33, label: 'TI-Nspire CX II CAS', group: 'nspire' },
    { value: 34, label: 'TI-Nspire CX II-T', group: 'nspire' },
    { value: 35, label: 'TI-Nspire CX II-T CAS', group: 'nspire' },
    { value: 36, label: 'TI-82 Advanced Edition Python', group: 'ez80' },
    { value: 37, label: 'TI Presenter', group: 'accessories' },
    { value: 38, label: 'CBL', group: 'accessories' },
    { value: 39, label: 'CBR', group: 'accessories' },
    { value: 40, label: 'CBL2', group: 'accessories' },
    { value: 41, label: 'CBR2', group: 'accessories' },
    { value: 42, label: 'LabPro', group: 'accessories' },
    { value: 48, label: 'TI-84 Evo', group: 'evo' },
    { value: 49, label: 'TI-84 Evo-T', group: 'evo' },
    { value: 50, label: 'TI-83 Evo', group: 'evo' }
];

const CE_PYTHON_CALC_MODELS = new Map([
    [19, '83PCEEP'],
    [20, '84+CEPy'],
    [36, '82AEP']
]);
const EVO_PYTHON_CALC_MODELS = new Map([
    [48, '84Evo'],
    [49, '84Evo'],
    [50, '84Evo']
]);
const NSPIRE_CXII_CALC_MODELS = new Set([32, 33, 34, 35]);
const NSPIRE_LUA_CALC_MODELS = new Set([15, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35]);
const TIVARS_PREVIEW_CALC_MODELS = new Set([
    1, 2, 3, 4, 5, 13, 17, 18, 19, 20, 21, 22, 36, 48, 49, 50
]);
const TIVARS_LEGACY_PREVIEW_TYPES = new Set([
    0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08,
    0x0B, 0x0C, 0x0D, 0x0F, 0x10, 0x11, 0x15, 0x17, 0x18,
    0x1A, 0x1B, 0x1C, 0x1D, 0x1E, 0x1F, 0x20, 0x21
]);
const TIVARS_EVO_PREVIEW_TYPES = new Set([
    0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 13, 14, 15
]);
const TIVARS_LEGACY_BASIC_PROGRAM_TYPES = new Set([0x05, 0x06]);
const TIVARS_EVO_BASIC_PROGRAM_TYPES = new Set([2]);
const TIVARS_LEGACY_BASIC_SYNTAX_TYPES = new Set([
    0x01, 0x02, 0x03, 0x05, 0x06, 0x0B, 0x0D
]);
const TIVARS_EVO_BASIC_SYNTAX_TYPES = new Set([1, 2, 6, 7]);
const HP_PRIME_TEXT_PREVIEW_EXTENSIONS = new Set([
    'hpappnote', 'hpappprgm', 'hpprgm'
]);
const PYTHON_CONVERSION_NONE = 0;
const PYTHON_CONVERSION_CE = 1;
const PYTHON_CONVERSION_EVO = 2;
const PYTHON_CONVERSION_NSPIRE_CXII = 3;
const LEGACY_TIVARS_EXTENSION_RE = /^8(?:2|3|x|c)[a-z]$/i;
const LEGACY_TIVARS_FLASH_EXTENSIONS = new Set([
    '82u', '86u', '8xu', '8cu', '8eu', '8pu', '8yu',
    '8xk', '8ck', '8ek', '8xq', '8cq'
]);

const PID_SILVERLINK = 0xe001;
const DIRECTLINK_PIDS = new Set([
    0xe003, // PID_TI84P
    0xe004, // PID_TI89TM
    0xe008, // PID_TI84P_SE
    0xe012, // PID_NSPIRE
    0xe018, // PID_TI84EVO
    0xe01c, // PID_NSPIRE_CRADLE
    0xe022  // PID_NSPIRE_CXII
]);

const NSPIRE_PIDS = new Set([0xE012, 0xE01C, 0xE022]);
const TI84P_FAMILY_PIDS = new Set([0xE003, 0xE008]);

const KEYMAP_8X_ = {
    "Right": 0x01,
    "Left": 0x02,
    "Up": 0x03,
    "Down": 0x04,
    "Enter": 0x05,
    "AlphaEnter": 0x06,
    "AlphaUp": 0x07,
    "AlphaDown": 0x08,
    "Clear": 0x09,
    "Del": 0x0A,
    "Ins": 0x0B,
    "Recall": 0x0C,
    "LastEnt": 0x0D,
    "BOL": 0x0E,
    "EOL": 0x0F,
    "SelAll": 0x10,
    "UnselAll": 0x11,
    "LtoTI82": 0x12,
    "Backup": 0x13,
    "Recieve": 0x14,
    "LnkQuit": 0x15,
    "Trans": 0x16,
    "Rename": 0x17,
    "Overw": 0x18,
    "Omit": 0x19,
    "Cont": 0x1A,
    "SendID": 0x1B,
    "SendSW": 0x1C,
    "Yes": 0x1D,
    "NoWay": 0x1E,
    "vSendType": 0x1F,
    "OverWAll": 0x20,
    "No": 0x25,
    "KReset": 0x26,
    "App": 0x27,
    "Doug": 0x28,
    "Listflag": 0x29,
    "enuStart": 0x2B,
    "AreYouSure": 0x2B,
    "AppsMenu": 0x2C,
    "Prgm": 0x2D,
    "Zoom": 0x2E,
    "Draw": 0x2F,
    "SPlot": 0x30,
    "Stat": 0x31,
    "Math": 0x32,
    "Test": 0x33,
    "Char": 0x34,
    "Vars": 0x35,
    "Mem": 0x36,
    "Matrix": 0x37,
    "Dist": 0x38,
    "Angle": 0x39,
    "List": 0x3A,
    "Calc": 0x3B,
    "Fin": 0x3C,
    "enuEnd": 0x3C,
    "Catalog": 0x3E,
    "InputDone": 0x3F,
    "Off": 0x3F,
    "Quit": 0x40,
    "LinkIO": 0x41,
    "MatrixEd": 0x42,
    "StatEd": 0x43,
    "Graph": 0x44,
    "Mode": 0x45,
    "PrgmEd": 0x46,
    "PrgmCr": 0x47,
    "Window": 0x48,
    "Yequ": 0x49,
    "Table": 0x4A,
    "TblSet": 0x4B,
    "ChkRAM": 0x4C,
    "DelMem": 0x4D,
    "ResetMem": 0x4E,
    "ResetDef": 0x4F,
    "PrgmInput": 0x50,
    "ZFactEd": 0x51,
    "Error": 0x52,
    "SolveTVM": 0x53,
    "SolveRoot": 0x54,
    "StatP": 0x55,
    "InfStat": 0x56,
    "Format": 0x57,
    "ExtApps": 0x58,
    "NewApps": 0x59,

    "Trace": 0x5A,
    "ZFit": 0x5B,
    "ZIn": 0x5C,
    "ZOut": 0x5D,
    "ZPrev": 0x5E,
    "Box": 0x5F,
    "Decml": 0x60,
    "SetZm": 0x61,
    "Squar": 0x62,
    "Std": 0x63,
    "Trig": 0x64,
    "UsrZm": 0x65,
    "ZSto": 0x66,
    "ZInt": 0x67,
    "ZStat": 0x68,

    "Select": 0x69,
    "Circl": 0x6A,
    "ClDrw": 0x6B,
    "Line": 0x6C,
    "Pen": 0x6D,
    "PtChg": 0x6E,
    "PtOff": 0x6F,
    "PtOn": 0x70,
    "Vert": 0x71,
    "Horiz": 0x72,
    "Text": 0x73,
    "TanLn": 0x74,
    "Eval": 0x75,
    "Inters": 0x76,
    "DYDX": 0x77,
    "FnIntg": 0x78,
    "RootG": 0x79,
    "DYDT": 0x7A,
    "DXDT": 0x7B,
    "DRDo": 0x7C,
    "GFMin": 0x7D,
    "GFMax": 0x7E,

    "ListName": 0x7F,
    "Add": 0x80,
    "Sub": 0x81,
    "Mul": 0x82,
    "Div": 0x83,
    "Expon": 0x84,
    "LParen": 0x85,
    "RParen": 0x86,
    "LBrack": 0x87,
    "RBrack": 0x88,
    "Shade": 0x89,
    "Store": 0x8A,
    "Comma": 0x8B,
    "Chs": 0x8C,
    "DecPnt": 0x8D,
    "0": 0x8E,
    "1": 0x8F,
    "2": 0x90,
    "3": 0x91,
    "4": 0x92,
    "5": 0x93,
    "6": 0x94,
    "7": 0x95,
    "8": 0x96,
    "9": 0x97,
    "EE": 0x98,
    "Space": 0x99,
    "CapA": 0x9A,
    "CapB": 0x9B,
    "CapC": 0x9C,
    "CapD": 0x9D,
    "CapE": 0x9E,
    "CapF": 0x9F,
    "CapG": 0xA0,
    "CapH": 0xA1,
    "CapI": 0xA2,
    "CapJ": 0xA3,
    "CapK": 0xA4,
    "CapL": 0xA5,
    "CapM": 0xA6,
    "CapN": 0xA7,
    "CapO": 0xA8,
    "CapP": 0xA9,
    "CapQ": 0xAA,
    "CapR": 0xAB,
    "CapS": 0xAC,
    "CapT": 0xAD,
    "CapU": 0xAE,
    "CapV": 0xAF,
    "CapW": 0xB0,
    "CapX": 0xB1,
    "CapY": 0xB2,
    "CapZ": 0xB3,
    "Varx": 0xB4,
    "Pi": 0xB5,
    "Inv": 0xB6,
    "Sin": 0xB7,
    "ASin": 0xB8,
    "Cos": 0xB9,
    "ACos": 0xBA,
    "Tan": 0xBB,
    "ATan": 0xBC,
    "Square": 0xBD,
    "Sqrt": 0xBE,
    "Ln": 0xBF,
    "Exp": 0xC0,
    "Log": 0xC1,
    "ALog": 0xC2,
    "ToABC": 0xC3,
    "ClrTbl": 0xC4,
    "Ans": 0xC5,
    "Colon": 0xC6,
    "NDeriv": 0xC7,
    "FnInt": 0xC8,
    "Root": 0xC9,
    "Quest": 0xCA,
    "Quote": 0xCB,
    "Theta": 0xCC,
    "If": 0xCD,
    "Then": 0xCE,
    "Else": 0xCF,
    "For": 0xD0,
    "While": 0xD1,
    "Repeat": 0xD2,
    "End": 0xD3,
    "Pause": 0xD4,
    "Lbl": 0xD5,
    "Goto": 0xD6,
    "ISG": 0xD7,
    "DSL": 0xD8,
    "Menu": 0xD9,
    "Exec": 0xDA,
    "Return": 0xDB,
    "Stop": 0xDC,
    "Input": 0xDD,
    "Prompt": 0xDE,
    "Disp": 0xDF,
    "DispG": 0xE0,
    "DispT": 0xE1,
    "Output": 0xE2,
    "GetKey": 0xE3,
    "ClrHome": 0xE4,
    "PrtScr": 0xE5,
    "SinH": 0xE6,
    "CosH": 0xE7,
    "TanH": 0xE8,
    "ASinH": 0xE9,
    "ACosH": 0xEA,
    "ATanH": 0xEB,
    "LBrace": 0xEC,
    "RBrace": 0xED,
    "I": 0xEE,
    "CONSTeA": 0xEF,
    "Plot3": 0xF0,
    "FMin": 0xF1,
    "FMax": 0xF2,
    "L1A": 0xF3,
    "L2A": 0xF4,
    "L3A": 0xF5,
    "L4A": 0xF6,
    "L5A": 0xF7,
    "L6A": 0xF8,
    "unA": 0xF9,
    "vnA": 0xFA,
    "wnA": 0xFB,
    "DrawInv": 0xFE00,
    "DrawF": 0xFE01,
    "PixelOn": 0xFE02,
    "PixelOff": 0xFE03,
    "PxlTest": 0xFE04,
    "RCGDB": 0xFE05,
    "RCPic": 0xFE06,
    "STGDB": 0xFE07,
    "STPic": 0xFE08,
    "Abs": 0xFE09,
    "TEqu": 0xFE0A,
    "TNoteQ": 0xFE0B,
    "TGT": 0xFE0C,
    "TGTE": 0xFE0D,
    "TLT": 0xFE0E,
    "TLTE": 0xFE0F,
    "And": 0xFE10,
    "Or": 0xFE11,
    "Xor": 0xFE12,
    "Not": 0xFE13,
    "LR1": 0xFE14,
    "XRoot": 0xFE15,
    "Cube": 0xFE16,
    "CbRt": 0xFE17,
    "ToDec": 0xFE18,
    "CubicR": 0xFE19,
    "QuartR": 0xFE1A,
    "Plot1": 0xFE1B,
    "Plot2": 0xFE1C,
    "Round": 0xFE1D,
    "IPart": 0xFE1E,
    "FPart": 0xFE1F,
    "Int": 0xFE20,
    "Rand": 0xFE21,
    "NPR": 0xFE22,
    "NCR": 0xFE23,
    "XFactorial": 0xFE24,
    "Rad": 0xFE25,
    "Degr": 0xFE26,
    "APost": 0xFE27,
    "ToDMS": 0xFE28,
    "RToPo": 0xFE29,
    "RToPr": 0xFE2A,
    "PToRx": 0xFE2B,
    "PToRy": 0xFE2C,
    "RowSwap": 0xFE2D,
    "RowPlus": 0xFE2E,
    "TimRow": 0xFE2F,
    "TRowP": 0xFE30,
    "SortA": 0xFE31,
    "SortD": 0xFE32,
    "Seq": 0xFE33,
    "Min": 0xFE34,
    "Max": 0xFE35,
    "Mean": 0xFE36,
    "Median": 0xFE37,
    "Sum": 0xFE38,
    "Prod": 0xFE39,
    "Det": 0xFE3A,
    "Transp": 0xFE3B,
    "Dim": 0xFE3C,
    "Fill": 0xFE3D,
    "Ident": 0xFE3E,
    "Randm": 0xFE3F,
    "Aug": 0xFE40,
    "OneVar": 0xFE41,
    "TwoVar": 0xFE42,
    "LR": 0xFE43,
    "LRExp": 0xFE44,
    "LRLn": 0xFE45,
    "LRPwr": 0xFE46,
    "MedMed": 0xFE47,
    "Quad": 0xFE48,
    "ClrLst": 0xFE49,
    "Hist": 0xFE4A,
    "xyLine": 0xFE4B,
    "Scatter": 0xFE4C,
    "mRad": 0xFE4D,
    "mDeg": 0xFE4E,
    "mNormF": 0xFE4F,
    "mSci": 0xFE50,
    "mEng": 0xFE51,
    "mFloat": 0xFE52,
    "Fix": 0xFE53,
    "SplitOn": 0xFE54,
    "FullScreen": 0xFE55,
    "Stndrd": 0xFE56,
    "Param": 0xFE57,
    "Polar": 0xFE58,
    "SeqG": 0xFE59,
    "AFillOn": 0xFE5A,
    "AFillOff": 0xFE5B,
    "ACalcOn": 0xFE5C,
    "ACalcOff": 0xFE5D,
    "FNOn": 0xFE5E,
    "FNOff": 0xFE5F,
    "PlotsOn": 0xFE60,
    "PlotsOff": 0xFE61,
    "PixelChg": 0xFE62,
    "SendMBL": 0xFE63,
    "RecvMBL": 0xFE64,
    "BoxPlot": 0xFE65,
    "BoxIcon": 0xFE66,
    "CrossIcon": 0xFE67,
    "DotIcon": 0xFE68,
    "Seqential": 0xFE69,
    "SimulG": 0xFE6A,
    "PolarG": 0xFE6B,
    "RectG": 0xFE6C,
    "CoordOn": 0xFE6D,
    "CoordOff": 0xFE6E,
    "DrawLine": 0xFE6F,
    "DrawDot": 0xFE70,
    "AxisOn": 0xFE71,
    "AxisOff": 0xFE72,
    "GridOn": 0xFE73,
    "GridOff": 0xFE74,
    "LblOn": 0xFE75,
    "LblOff": 0xFE76,
    "L1": 0xFE77,
    "L2": 0xFE78,
    "L3": 0xFE79,
    "L4": 0xFE7A,
    "L5": 0xFE7B,
    "L6": 0xFE7C,
    "GDB1": 0xFC00,
    "GDB2": 0xFC01,
    "GDB3": 0xFC02,
    "Y1": 0xFC03,
    "Y2": 0xFC04,
    "Y3": 0xFC05,
    "Y4": 0xFC06,
    "Y5": 0xFC07,
    "Y6": 0xFC08,
    "Y7": 0xFC09,
    "Y8": 0xFC0A,
    "Y9": 0xFC0B,
    "Y0": 0xFC0C,
    "X1T": 0xFC0D,
    "Y1T": 0xFC0E,
    "X2T": 0xFC0F,
    "Y2T": 0xFC10,
    "X3T": 0xFC11,
    "Y3T": 0xFC12,
    "X4T": 0xFC13,
    "Y4T": 0xFC14,
    "X5T": 0xFC15,
    "Y5T": 0xFC16,
    "X6T": 0xFC17,
    "Y6T": 0xFC18,
    "R1": 0xFC19,
    "R2": 0xFC1A,
    "R3": 0xFC1B,
    "R4": 0xFC1C,
    "R5": 0xFC1D,
    "R6": 0xFC1E,
    "GDB4": 0xFC1F,
    "GDB5": 0xFC20,
    "GDB6": 0xFC21,
    "Pic4": 0xFC22,
    "Pic5": 0xFC23,
    "Pic6": 0xFC24,
    "GDB7": 0xFC25,
    "GDB8": 0xFC26,
    "GDB9": 0xFC27,
    "GDB0": 0xFC28,
    "Pic7": 0xFC29,
    "Pic8": 0xFC2A,
    "Pic9": 0xFC2B,
    "Pic0": 0xFC2C,
    "StatN": 0xFC2D,
    "XMean": 0xFC2E,
    "Conj": 0xFC2F,
    "Real": 0xFC30,
    "FAngle": 0xFC31,
    "LCM": 0xFC32,
    "GCD": 0xFC33,
    "RandInt": 0xFC34,
    "RandNorm": 0xFC35,
    "ToPolar": 0xFC36,
    "ToRect": 0xFC37,
    "YMean": 0xFC38,
    "StdX": 0xFC39,
    "StdX1": 0xFC3A,
    "w0": 0xFC3B,
    "MatF": 0xFC3C,
    "MatG": 0xFC3D,
    "MatRH": 0xFC3E,
    "MatI": 0xFC3F,
    "MatJ": 0xFC40,
    "YMean1": 0xFC41,
    "StdY": 0xFC42,
    "StdY1": 0xFC43,
    "MatToLst": 0xFC44,
    "LstToMat": 0xFC45,
    "CumSum": 0xFC46,
    "DeltaLst": 0xFC47,
    "StdDev": 0xFC48,
    "Variance": 0xFC49,
    "Length": 0xFC4A,
    "EquToStrng": 0xFC4B,
    "StrngToEqu": 0xFC4C,
    "Expr": 0xFC4D,
    "SubStrng": 0xFC4E,
    "InStrng": 0xFC4F,
    "Str1": 0xFC50,
    "Str2": 0xFC51,
    "Str3": 0xFC52,
    "Str4": 0xFC53,
    "Str5": 0xFC54,
    "Str6": 0xFC55,
    "Str7": 0xFC56,
    "Str8": 0xFC57,
    "Str9": 0xFC58,
    "Str0": 0xFC59,
    "FinN": 0xFC5A,
    "FinI": 0xFC5B,
    "FinPV": 0xFC5C,
    "FinPMT": 0xFC5D,
    "FinFV": 0xFC5E,
    "FinPY": 0xFC5F,
    "FinCY": 0xFC60,
    "FinFPMT": 0xFC61,
    "FinFI": 0xFC62,
    "FinFPV": 0xFC63,
    "FinFN": 0xFC64,
    "FinFFV": 0xFC65,
    "FinNPV": 0xFC66,
    "FinIRR": 0xFC67,
    "FinBAL": 0xFC68,
    "FinPRN": 0xFC69,
    "FinINT": 0xFC6A,
    "SumX": 0xFC6B,
    "SumX2": 0xFC6C,
    "FinToNom": 0xFC6D,
    "FinToEff": 0xFC6E,
    "FinDBD": 0xFC6F,
    "StatVP": 0xFC70,
    "StatZ": 0xFC71,
    "StatT": 0xFC72,
    "StatChi": 0xFC73,
    "StatF": 0xFC74,
    "StatDF": 0xFC75,
    "StatPhat": 0xFC76,
    "StatPhat1": 0xFC77,
    "StatPhat2": 0xFC78,
    "StatMeanX1": 0xFC79,
    "StatMeanX2": 0xFC7A,
    "StatStdX1": 0xFC7B,
    "StatStdX2": 0xFC7C,
    "StatStdXP": 0xFC7D,
    "StatN1": 0xFC7E,
    "StatN2": 0xFC7F,
    "StatLower": 0xFC80,
    "StatUpper": 0xFC81,
    "uw0": 0xFC82,
    "Imag": 0xFC83,
    "SumY": 0xFC84,
    "Xres": 0xFC85,
    "Stat_s": 0xFC86,
    "SumY2": 0xFC87,
    "SumXY": 0xFC88,
    "uXres": 0xFC89,
    "ModBox": 0xFC8A,
    "NormProb": 0xFC8B,
    "NormalPDF": 0xFC8C,
    "TPDF": 0xFC8D,
    "ChiPDF": 0xFC8E,
    "FPDF": 0xFC8F,
    "MinY": 0xFC90,
    "RandBin": 0xFC91,
    "Ref": 0xFC92,
    "RRef": 0xFC93,
    "LRSqr": 0xFC94,
    "BRSqr": 0xFC95,
    "DiagOn": 0xFC96,
    "DiagOff": 0xFC97,
    "un1": 0xFC98,
    "vn1": 0xFC99,
    "Archive": 0xFC9A,
    "Unarchive": 0xFC9B,
    "Asm": 0xFC9C,
    "AsmPrgm": 0xFC9D,
    "AsmComp": 0xFC9E,
    "capAAcute": 0xFC9F,
    "capAGrave": 0xFCA0,
    "capACaret": 0xFCA1,
    "capADier": 0xFCA2,
    "aAcute": 0xFCA3,
    "aGrave": 0xFCA4,
    "aCaret": 0xFCA5,
    "aDier": 0xFCA6,
    "capEAcute": 0xFCA7,
    "capEGrave": 0xFCA8,
    "capECaret": 0xFCA9,
    "capEDier": 0xFCAA,
    "eAcute": 0xFCAB,
    "eGrave": 0xFCAC,
    "eCaret": 0xFCAD,
    "eDier": 0xFCAE,
    "capIAcute": 0xFCAF,
    "capIGrave": 0xFCB0,
    "capICaret": 0xFCB1,
    "capIDier": 0xFCB2,
    "iAcute": 0xFCB3,
    "iGrave": 0xFCB4,
    "iCaret": 0xFCB5,
    "iDier": 0xFCB6,
    "capOAcute": 0xFCB7,
    "capOGrave": 0xFCB8,
    "capOCaret": 0xFCB9,
    "capODier": 0xFCBA,
    "oAcute": 0xFCBB,
    "oGrave": 0xFCBC,
    "oCaret": 0xFCBD,
    "oDier": 0xFCBE,
    "capUAcute": 0xFCBF,
    "capUGrave": 0xFCC0,
    "capUCaret": 0xFCC1,
    "capUDier": 0xFCC2,
    "uAcute": 0xFCC3,
    "uGrave": 0xFCC4,
    "uCaret": 0xFCC5,
    "uDier": 0xFCC6,
    "capCCed": 0xFCC7,
    "cCed": 0xFCC8,
    "capNTilde": 0xFCC9,
    "nTilde": 0xFCCA,
    "accent": 0xFCCB,
    "grave": 0xFCCC,
    "dieresis": 0xFCCD,
    "quesDown": 0xFCCE,
    "exclamDown": 0xFCCF,
    "alpha": 0xFCD0,
    "beta": 0xFCD1,
    "gamma": 0xFCD2,
    "capDelta": 0xFCD3,
    "delta": 0xFCD4,
    "epsilon": 0xFCD5,
    "lambda": 0xFCD6,
    "mu": 0xFCD7,
    "pi2": 0xFCD8,
    "rho": 0xFCD9,
    "capSigma": 0xFCDA,
    "sigma": 0xFCDB,
    "tau": 0xFCDC,
    "phi": 0xFCDD,
    "capOmega": 0xFCDE,
    "phat": 0xFCDF,
    "chi2": 0xFCE0,
    "statF2": 0xFCE1,
    "La": 0xFCE2,
    "Lb": 0xFCE3,
    "Lc": 0xFCE4,
    "Ld": 0xFCE5,
    "Le": 0xFCE6,
    "Lf": 0xFCE7,
    "Lg": 0xFCE8,
    "Lh": 0xFCE9,
    "Li": 0xFCEA,
    "Lj": 0xFCEB,
    "Lk": 0xFCEC,
    "Ll": 0xFCED,
    "Lm": 0xFCEE,
    "Lsmalln": 0xFCEF,
    "Lo": 0xFCF0,
    "Lp": 0xFCF1,
    "Lq": 0xFCF2,
    "Lsmallr": 0xFCF3,
    "Ls": 0xFCF4,
    "Lt": 0xFCF5,
    "Lu": 0xFCF6,
    "Lv": 0xFCF7,
    "Lw": 0xFCF8,
    "Lx": 0xFCF9,
    "Ly": 0xFCFA,
    "Lz": 0xFCFB,
    "GarbageC": 0xFCFC,
    "Backspace": 0x21,
    "Reserved": 0xFB01,
    "AtSign": 0xFB02,
    "Pound": 0xFB03,
    "Dollar": 0xFB04,
    "Ampersand": 0xFB05,
    "BackQuote": 0xFB06,
    "Semicolon": 0xFB07,
    "BackSlash": 0xFB08,
    "VertSlash": 0xFB09,
    "Underscore": 0xFB0A,
    "Tilde": 0xFB0B,
    "Percent": 0xFB0C,
    "Tab": 0xFB0D,
    "ShftTaB": 0xFB0E,
    "ShftDel": 0xFB0F,
    "ShftBack": 0xFB10,
    "ShftPgUp": 0xFB11,
    "ShftPgDn": 0xFB12,
    "ShftLeft": 0xFB13,
    "ShftRight": 0xFB14,
    "ShftUp": 0xFB15,
    "ShftDn": 0xFB16,
    "DiaAdd": 0xFB17,
    "DiaSub": 0xFB18,
    "DiaTilde": 0xFB19,
    "DiaDiv": 0xFB1A,
    "DiaBkSlash": 0xFB1B,
    "DiaColon": 0xFB1C,
    "DiaQuote": 0xFB1D,
    "DiaLBrack": 0xFB1E,
    "DiaRBrack": 0xFB1F,
    "DiaBkSpace": 0xFB20,
    "DiaEnter": 0xFB21,
    "DiaComma": 0xFB22,
    "DiaDel": 0xFB23,
    "DiaDecPnt": 0xFB24,
    "Dia0": 0xFB25,
    "Dia1": 0xFB26,
    "Dia2": 0xFB27,
    "Dia3": 0xFB28,
    "Dia4": 0xFB29,
    "Dia5": 0xFB2A,
    "Dia6": 0xFB2B,
    "Dia7": 0xFB2C,
    "Dia8": 0xFB2D,
    "Dia9": 0xFB2E,
    "DiaTab": 0xFB2F,
    "DiaSpace": 0xFB30,
    "DiaA": 0xFB31,
    "DiaB": 0xFB32,
    "DiaC": 0xFB33,
    "DiaD": 0xFB34,
    "DiaE": 0xFB35,
    "DiaF": 0xFB36,
    "DiaG": 0xFB37,
    "DiaH": 0xFB38,
    "DiaI": 0xFB39,
    "DiaJ": 0xFB3A,
    "DiaK": 0xFB3B,
    "DiaL": 0xFB3C,
    "DiaM": 0xFB3D,
    "DiaN": 0xFB3E,
    "DiaO": 0xFB3F,
    "DiaP": 0xFB40,
    "DiaQ": 0xFB41,
    "DiaR": 0xFB42,
    "DiaS": 0xFB43,
    "DiaT": 0xFB44,
    "DiaU": 0xFB45,
    "DiaV": 0xFB46,
    "DiaW": 0xFB47,
    "DiaX": 0xFB48,
    "DiaY": 0xFB49,
    "DiaZ": 0xFB4A,
    "DiaPgUp": 0xFB4B,
    "DiaPgDn": 0xFB4C,
    "DiaLeft": 0xFB4D,
    "DiaRight": 0xFB4E,
    "DiaUp": 0xFB4F,
    "DiaDn": 0xFB50,
    "SqrAdd": 0xFB51,
    "SqrSub": 0xFB52,
    "SqrTilde": 0xFB53,
    "SqrDiv": 0xFB54,
    "SqrBkSlash": 0xFB55,
    "SqrColon": 0xFB56,
    "SqrQuote": 0xFB57,
    "SqrLBrack": 0xFB58,
    "SqrRBrack": 0xFB59,
    "SqrBkSpace": 0xFB5A,
    "SqrEnter": 0xFB5B,
    "SqrComma": 0xFB5C,
    "SqrDel": 0xFB5D,
    "SqrDecPnt": 0xFB5E,
    "Sqr0": 0xFB5F,
    "Sqr1": 0xFB60,
    "Sqr2": 0xFB61,
    "Sqr3": 0xFB62,
    "Sqr4": 0xFB63,
    "Sqr5": 0xFB64,
    "Sqr6": 0xFB65,
    "Sqr7": 0xFB66,
    "Sqr8": 0xFB67,
    "Sqr9": 0xFB68,
    "SqrTab": 0xFB69,
    "SqrSpace": 0xFB6A,
    "SqrA": 0xFB6B,
    "SqrB": 0xFB6C,
    "SqrC": 0xFB6D,
    "SqrD": 0xFB6E,
    "SqrE": 0xFB6F,
    "SqrF": 0xFB70,
    "SqrG": 0xFB71,
    "SqrH": 0xFB72,
    "SqrI": 0xFB73,
    "SqrJ": 0xFB74,
    "SqrK": 0xFB75,
    "SqrL": 0xFB76,
    "SqrM": 0xFB77,
    "SqrN": 0xFB78,
    "SqrO": 0xFB79,
    "SqrP": 0xFB7A,
    "SqrQ": 0xFB7B,
    "SqrR": 0xFB7C,
    "SqrS": 0xFB7D,
    "SquareT": 0xFB7E,
    "SqrU": 0xFB7F,
    "SqrV": 0xFB80,
    "SqrW": 0xFB81,
    "SqrX": 0xFB82,
    "SqrY": 0xFB83,
    "SqrZ": 0xFB84,
    "SqrPgUp": 0xFB85,
    "SqrPgDn": 0xFB86,
    "SqrLeft": 0xFB87,
    "SqrRight": 0xFB88,
    "SqrUp": 0xFB89,
    "SqrDn": 0xFB8A,
    "UnDef": 0xFB8B,
    "Lellipsis": 0xFB8C,
    "Langle": 0xFB8D,
    "Lss": 0xFB8E,
    "LsupX": 0xFB8F,
    "LsubT": 0xFB90,
    "Lsub0": 0xFB91,
    "Lsub1": 0xFB92,
    "Lsub2": 0xFB93,
    "Lsub3": 0xFB94,
    "Lsub4": 0xFB95,
    "Lsub5": 0xFB96,
    "Lsub6": 0xFB97,
    "Lsub7": 0xFB98,
    "Lsub8": 0xFB99,
    "Lsub9": 0xFB9A,
    "Lten": 0xFB9B,
    "Lleft": 0xFB9C,
    "Lconvert": 0xFB9D,
    "LupArrow": 0xFB9E,
    "LdownArrow": 0xFB9F,
    "Lcross": 0xFBA0,
    "Lintegral": 0xFBA1,
    "LsqUp": 0xFBA2,
    "LsqDown": 0xFBA3,
    "Lroot": 0xFBA4,
    "LinvEQ": 0xFBA5,
    "SetDate": 0xFBA6,
    "SetTime": 0xFBA7,
    "CheckTmr": 0xFBA8,
    "SetDtFmt": 0xFBA9,
    "SetTmFmt": 0xFBAA,
    "TimeCnv": 0xFBAB,
    "DayOfWk": 0xFBAC,
    "GetDtStr": 0xFBAD,
    "GetTmStr": 0xFBAE,
    "GetDate": 0xFBAF,
    "GetTime": 0xFBB0,
    "StartTmr": 0xFBB1,
    "GetDtFmt": 0xFBB2,
    "GetTmFmt": 0xFBB3,
    "IsClockOn": 0xFBB4,
    "ClockOff": 0xFBB5,
    "ClockOn": 0xFBB6,
    "OpenLib": 0xFBB7,
    "ExecLib": 0xFBB8,
    "InvT": 0xFBB9,
    "Chi2GOFTest": 0xFBBA,
    "LinRegTInt": 0xFBBB,
    "ManualFit": 0xFBBD,
    "253_LogBASE": 0xFBBC,
    "253_SumSeq": 0xFBBD,
    "253_FracSlash": 0xFBBF,
    "253_Unit": 0xFBC0,
    "253_MixSimp": 0xFBC1,
    "253_FracDec": 0xFBC2,
    "253_Remainder": 0xFBC3,
    "253_RandIntNoRep": 0xFBC4,
    "253_Placeholder": 0xFBC6,
    "253_MATHPRINT": 0xFBC7,
    "253_CLASSIC": 0xFBC8,
    "253_SimpleMode": 0xFBC9,
    "253_MixedMode": 0xFBCA,
    "253_AUTO": 0xFBCB,
    "253_DEC": 0xFBCC,
    "253_FRAC": 0xFBCD,
    "253_ZQuadrant1": 0xFBCE,
    "253_ZFracOneHalf": 0xFBCF,
    "253_ZFracOneThird": 0xFBD0,
    "253_ZFracOneQuarter": 0xFBD1,
    "253_ZFracOneFifth": 0xFBD2,
    "253_ZFracOneEighth": 0xFBD3,
    "253_ZFracOneTenth": 0xFBD4,
    "253_ManualFit": 0xFBD6,
    "ZQuadrant1": 0xFBC0,
    "ZFracOneHalf": 0xFBC1,
    "ZFracOneThird": 0xFBC2,
    "ZFracOneQuarter": 0xFBC3,
    "ZFracOneFifth": 0xFBC4,
    "ZFracOneEighth": 0xFBC5,
    "ZFracOneTenth": 0xFBC6,
    "LogBASE": 0xFBC7,
    "SumSeq": 0xFBC8,
    "FracSlash": 0xFBCA,
    "Unit": 0xFBCB,
    "MixSimp": 0xFBCC,
    "FracDec": 0xFBCD,
    "Remainder": 0xFBCE,
    "RandIntNoRep": 0xFBCF,
    "Placeholder": 0xFBD1,
    "MATHPRINT": 0xFBD2,
    "CLASSIC": 0xFBD3,
    "SimpleMode": 0xFBD4,
    "MixedMode": 0xFBD5,
    "AUTO": 0xFBD6,
    "DEC": 0xFBD7,
    "FRAC": 0xFBD8,
    "STATWIZARD_ON": 0xFBD9,
    "STATWIZARD_OFF": 0xFBDA,
    "BLUE": 0xFBDB,
    "RED": 0xFBDC,
    "BLACK": 0xFBDD,
    "MAGENTA": 0xFBDE,
    "GREEN": 0xFBDF,
    "ORANGE": 0xFBE0,
    "BROWN": 0xFBE1,
    "NAVY": 0xFBE2,
    "LTBLUE": 0xFBE3,
    "YELLOW": 0xFBE4,
    "WHITE": 0xFBE5,
    "LTGRAY": 0xFBE6,
    "MEDGRAY": 0xFBE7,
    "GRAY": 0xFBE8,
    "DARKGRAY": 0xFBE9,
    "Image1": 0xFBEA,
    "Image2": 0xFBEB,
    "Image3": 0xFBEC,
    "Image4": 0xFBED,
    "Image5": 0xFBEE,
    "Image6": 0xFBEF,
    "Image7": 0xFBF0,
    "Image8": 0xFBF1,
    "Image9": 0xFBF2,
    "Image0": 0xFBF3,
    "GridLine": 0xFBF4,
    "BackgroundOn": 0xFBF5,
    "BackgroundOff": 0xFBF6,
    "GraphColor": 0xFBF7,
    "QuickPlotAndFitEq": 0xFBF8,
    "TextColor": 0xFA01,
    "Asm84PCPrgm": 0xFA02,
    "DetectAsymOn": 0xFA03,
    "DetectAsymOff": 0xFA04,
    "BorderColor": 0xFA05,
    "SmallDotIcon": 0xFA06,
    "Thin": 0xFA07,
    "DotThin": 0xFA08,
};

const KEYMAP_86 = {
    "Right": 0x01,
    "Left": 0x02,
    "Up": 0x03,
    "Down": 0x04,
    "Colon": 0x05,
    "Enter": 0x06,
    "Exit": 0x07,
    "Clear": 0x08,
    "Del": 0x09,
    "Ins": 0x0A,
    "Next": 0x0B,
    "Add": 0x0C,
    "Sub": 0x0D,
    "Mul": 0x0E,
    "Div": 0x0F,
    "Expon": 0x10,
    "LParen": 0x11,
    "RParen": 0x12,
    "LBrack": 0x13,
    "RBrack": 0x14,
    "Equal": 0x15,
    "Store": 0x16,
    "Recall": 0x17,
    "Comma": 0x18,
    "Ang": 0x19,
    "Chs": 0x1A,
    "DecPnt": 0x1B,
    "0": 0x1C,
    "1": 0x1D,
    "2": 0x1E,
    "3": 0x1F,
    "4": 0x20,
    "5": 0x21,
    "6": 0x22,
    "7": 0x23,
    "8": 0x24,
    "9": 0x25,
    "EE": 0x26,
    "Space": 0x27,
    "CapA": 0x28,
    "CapB": 0x29,
    "CapC": 0x2A,
    "CapD": 0x2B,
    "CapE": 0x2C,
    "CapF": 0x2D,
    "CapG": 0x2E,
    "CapH": 0x2F,
    "CapI": 0x30,
    "CapJ": 0x31,
    "CapK": 0x32,
    "CapL": 0x33,
    "CapM": 0x34,
    "CapN": 0x35,
    "CapO": 0x36,
    "CapP": 0x37,
    "CapQ": 0x38,
    "CapR": 0x39,
    "CapS": 0x3A,
    "CapT": 0x3B,
    "CapU": 0x3C,
    "CapV": 0x3D,
    "CapW": 0x3E,
    "CapX": 0x3F,
    "CapY": 0x40,
    "CapZ": 0x41,
    "a": 0x42,
    "b": 0x43,
    "c": 0x44,
    "d": 0x45,
    "e": 0x46,
    "f": 0x47,
    "g": 0x48,
    "h": 0x49,
    "i": 0x4A,
    "j": 0x4B,
    "k": 0x4C,
    "l": 0x4D,
    "m": 0x4E,
    "n": 0x4F,
    "o": 0x50,
    "p": 0x51,
    "q": 0x52,
    "r": 0x53,
    "s": 0x54,
    "t": 0x55,
    "u": 0x56,
    "v": 0x57,
    "w": 0x58,
    "x": 0x59,
    "y": 0x5A,
    "z": 0x5B,
    "Varx": 0x5C,
    "Ans": 0x5D,
    "Pi": 0x5E,
    "Inv": 0x5F,
    "Sin": 0x60,
    "ASin": 0x61,
    "Cos": 0x62,
    "ACos": 0x63,
    "Tan": 0x64,
    "ATan": 0x65,
    "Square": 0x66,
    "Sqrt": 0x67,
    "Ln": 0x68,
    "Exp": 0x69,
    "Log": 0x6A,
    "ALog": 0x6B,
    "Math": 0x6C,
    "Cplx": 0x6D,
    "String": 0x6E,
    "Test": 0x6F,
    "Conv": 0x70,
    "Char": 0x71,
    "Base": 0x72,
    "Custom": 0x73,
    "Vars": 0x74,
    "Catalog": 0x75,
    "Quit": 0x76,
    "LastEnt": 0x77,
    "LinkIO": 0x78,
    "Mem": 0x79,
    "List": 0x7A,
    "Vector": 0x7B,
    "Const": 0x7C,
    "Matrix": 0x7D,
    "Poly": 0x7E,
    "Simult": 0x7F,
    "Stat": 0x80,
    "GrMenu": 0x81,
    "Mode": 0x82,
    "Prgm": 0x83,
    "Calcu": 0x84,
    "Solver": 0x85,
    "Table": 0x86,
    "BOL": 0x87,
    "EOL": 0x88,
    "F1": 0xC2,
    "F2": 0xC3,
    "F3": 0xC4,
    "F4": 0xC5,
    "F5": 0xC6,
    "F6": 0xC7,
    "F7": 0xC8,
    "F8": 0xC9,
    "F9": 0xCA,
    "F10": 0xCB,
};

const KEYMAP_89 = {
    "CR": 0xD,
    "ENTER": 0xD,
    "LP": 0x28,
    "RP": 0x29,
    "MULT": 0x2A,
    "PLUS": 0x2B,
    "COMMA": 0x2C,
    "MINUS": 0x2D,
    "DOT": 0x2E,
    "DIVIDE": 0x2F,
    "0": 0x30,
    "1": 0x31,
    "2": 0x32,
    "3": 0x33,
    "4": 0x34,
    "5": 0x35,
    "6": 0x36,
    "7": 0x37,
    "8": 0x38,
    "9": 0x39,
    "EQUALS": 0x3D,
    "POWER": 0x5E,
    "T": 0x74,
    "X": 0x78,
    "Y": 0x79,
    "Z": 0x7A,
    "TUBE": 0x7C,
    "EE": 0x95,
    "NEG": 0xAD,
    "BS": 0x101,
    "STO": 0x102,
    "CLEAR": 0x107,
    "ESC": 0x108,
    "APPS": 0x109,
    "MODE": 0x10A,
    "ON": 0x10B,
    "F1": 0x10C,
    "F2": 0x10D,
    "F3": 0x10E,
    "F4": 0x10F,
    "F5": 0x110,
    "F6": 0x111,
    "F7": 0x112,
    "F8": 0x113,
    "CHS": 0x114,
    "HOME": 0x115,
    "CATLG": 0x116,
    "LEFT": 0x151,
    "UP": 0x152,
    "RIGHT": 0x154,
    "DOWN": 0x158,
    "2ND": 0x1000,
    "CTRL": 0x2000,
    "SHIFT": 0x4000,
    "ALPHA": 0x8000,
};

const KEYMAP_92P = {
    "CR": 0xD,
    "ENTER": 0xD,
    "SPACE": 0x20,
    "LP": 0x28,
    "RP": 0x29,
    "MULT": 0x2A,
    "PLUS": 0x2B,
    "COMMA": 0x2C,
    "MINUS": 0x2D,
    "DOT": 0x2E,
    "DIVIDE": 0x2F,
    "0": 0x30,
    "1": 0x31,
    "2": 0x32,
    "3": 0x33,
    "4": 0x34,
    "5": 0x35,
    "6": 0x36,
    "7": 0x37,
    "8": 0x38,
    "9": 0x39,
    "EQUALS": 0x3D,
    "A": 0x41,
    "B": 0x42,
    "C": 0x43,
    "D": 0x44,
    "E": 0x45,
    "F": 0x46,
    "G": 0x47,
    "H": 0x48,
    "I": 0x49,
    "J": 0x4A,
    "K": 0x4B,
    "L": 0x4C,
    "M": 0x4D,
    "N": 0x4E,
    "O": 0x4F,
    "P": 0x50,
    "Q": 0x51,
    "R": 0x52,
    "S": 0x53,
    "T": 0x54,
    "U": 0x55,
    "V": 0x56,
    "W": 0x57,
    "X": 0x58,
    "Y": 0x59,
    "Z": 0x5A,
    "POWER": 0x5E,
    "THETA": 0x88,
    "NEG": 0xAD,
    "DELETE": 0x101,
    "STO": 0x102,
    "SIN": 0x103,
    "COS": 0x104,
    "TAN": 0x105,
    "LN": 0x106,
    "CLEAR": 0x107,
    "ESC": 0x108,
    "MENU": 0x109,
    "MODE": 0x10A,
    "ON": 0x10B,
    "F1": 0x10C,
    "F2": 0x10D,
    "F3": 0x10E,
    "F4": 0x10F,
    "F5": 0x110,
    "F6": 0x111,
    "F7": 0x112,
    "F8": 0x113,
    "CHS": 0x114,
    "LEFT": 0x151,
    "UP": 0x152,
    "UP_LF": 0x153,
    "RIGHT": 0x154,
    "UP_RG": 0x156,
    "DOWN": 0x158,
    "DW_LF": 0x159,
    "DW_RG": 0x15C,
    "2ND": 0x1000,
    "CTRL": 0x2000,
    "SHIFT": 0x4000,
    "DRAG": 0x8000,
};

const KEYMAP_NSP = {
    "ESC": 0x1B9600,
    "CTRL_ESC": 0x00EF00,
    "TAB": 0x099500,
    "SHIFT_TAB": 0x7C9500,
    "CTRL_TAB": 0x00ED00,
    "HOME": 0x00FD00,
    "CTRL_HOME": 0x00FE00,
    "MENU": 0x003600,
    "CTRL_MENU": 0x00CE00,
    "MOUSE_CONTEXT_MENU": 0x00A000,
    "CLICK": 0x00AD00,
    "CTRL_CLICK": 0x00AC00,
    "SHIFT_GRAB": 0x00F900,
    "LEFT": 0x000700,
    "SHIFT_LEFT": 0x00F100,
    "SHIFT_HOLD_LEFT": 0x000703,
    "CTRL_LEFT": 0x00DA00,
    "RIGHT": 0x002700,
    "SHIFT_RIGHT": 0x00F200,
    "SHIFT_HOLD_RIGHT": 0x002703,
    "CTRL_RIGHT": 0x00DB00,
    "UP": 0x001700,
    "SHIFT_UP": 0x00F300,
    "SHIFT_HOLD_UP": 0x001703,
    "CTRL_UP": 0x00DC00,
    "DOWN": 0x003700,
    "SHIFT_DOWN": 0x00F400,
    "SHIFT_HOLD_DOWN": 0x003703,
    "CTRL_DOWN": 0x00DD00,
    "EQUAL": 0x3D7500,
    "CTRL_EQUAL": 0x00E900,
    "SUCH_THAT": 0x7CED00,
    "A": 0x616600,
    "SHIFT_A": 0x416600,
    "CTRL_A": 0x616600,
    "B": 0x624600,
    "SHIFT_B": 0x424600,
    "CTRL_B": 0x02B100,
    "C": 0x632600,
    "SHIFT_C": 0x432600,
    "CTRL_C": 0x03B200,
    "FLAG": 0x00A700,
    "CTRL_FLAG": 0x00F800,
    "LESS_THAN": 0x3CA600,
    "CTRL_LESS_THAN": 0x00CF00,
    "D": 0x648500,
    "SHIFT_D": 0x448500,
    "CTRL_D": 0x04B300,
    "E": 0x656500,
    "SHIFT_E": 0x456500,
    "CTRL_E": 0x05B400,
    "F": 0x664500,
    "SHIFT_F": 0x464500,
    "CTRL_F": 0x06B500,
    "G": 0x672500,
    "SHIFT_G": 0x472500,
    "CTRL_G": 0x07B600,
    "TILDE": 0x27F500,
    "CTRL_TILDE": 0x240500,
    "GREATER_THAN": 0x3E8600,
    "CTRL_GREATER_THAN": 0x00DE00,
    "H": 0x688400,
    "SHIFT_H": 0x488400,
    "CTRL_H": 0x08B700,
    "I": 0x696400,
    "SHIFT_I": 0x496400,
    "CTRL_I": 0x09B800,
    "J": 0x6A4400,
    "SHIFT_J": 0x4A4400,
    "CTRL_J": 0x0AB900,
    "K": 0x6B2400,
    "SHIFT_K": 0x4B2400,
    "CTRL_K": 0x0BBA00,
    "QUOTE": 0x22A100,
    "IMAGINARY": 0x00A200,
    "CTRL_IMAGINARY": 0x00A100,
    "L": 0x6C8300,
    "SHIFT_L": 0x4C8300,
    "CTRL_L": 0x0CBB00,
    "M": 0x6D6300,
    "SHIFT_M": 0x4D6300,
    "CTRL_M": 0x0DBC00,
    "N": 0x6E4300,
    "SHIFT_N": 0x4E4300,
    "CTRL_N": 0x0EBD00,
    "O": 0x6F2300,
    "SHIFT_O": 0x4F2300,
    "CTRL_O": 0x0FBE00,
    "COLON": 0x3A0100,
    "CTRL_COLON": 0x3B0200,
    "EXP": 0x00A400,
    "P": 0x708200,
    "SHIFT_P": 0x508200,
    "CTRL_P": 0x10BF00,
    "Q": 0x716200,
    "SHIFT_Q": 0x516200,
    "CTRL_Q": 0x11C000,
    "R": 0x724200,
    "SHIFT_R": 0x524200,
    "CTRL_R": 0x12C100,
    "S": 0x732200,
    "SHIFT_S": 0x532200,
    "CTRL_S": 0x13C200,
    "QUESTION_MARK": 0x3F0300,
    "CTRL_QUESTION_MARK": 0x00CB00,
    "PI": 0x00A300,
    "CTRL_PI": 0x00F400,
    "T": 0x748100,
    "SHIFT_T": 0x548100,
    "CTRL_T": 0x14C300,
    "U": 0x756100,
    "SHIFT_U": 0x556100,
    "CTRL_U": 0x15C400,
    "V": 0x764100,
    "SHIFT_V": 0x564100,
    "CTRL_V": 0x16C500,
    "W": 0x772100,
    "SHIFT_W": 0x572100,
    "CTRL_W": 0x17C600,
    "COMMA": 0x2CA000,
    "THETA": 0x880600,
    "X": 0x788000,
    "SHIFT_X": 0x588000,
    "CTRL_X": 0x18C700,
    "Y": 0x796000,
    "SHIFT_Y": 0x596000,
    "CTRL_Y": 0x19C800,
    "Z": 0x7A4000,
    "SHIFT_Z": 0x5A4000,
    "CTRL_Z": 0x1AC900,
    "SPACE": 0x202000,
    "CTRL_SPACE": 0x00CD00,
    "NEW_LINE": 0x000A00,
    "CTRL": 0x00AA04,
    "SHIFT": 0x00AB03,
    "CTRL_SHIFT": 0x00AB07,
    "BACK_SPACE": 0x081500,
    "SHIFT_BACK_SPACE": 0x081500,
    "CTRL_BACK_SPACE": 0x00E304,
    "VAR": 0x00AF00,
    "CTRL_VAR": 0x00A800,
    "LEFT_PARENTHESES": 0x285500,
    "CTRL_LEFT_PARENTHESES": 0x00E700,
    "RIGHT_PARENTHESES": 0x293500,
    "CTRL_RIGHT_PARENTHESES": 0x00E500,
    "CATALOG": 0x009100,
    "CTRL_CATALOG": 0x00EE00,
    "POWER": 0x5E9300,
    "CTRL_POWER": 0x00EB00,
    "SIN": 0x007400,
    "CTRL_SIN": 0x00E800,
    "COS": 0x005400,
    "CTRL_COS": 0x00E600,
    "TAN": 0x003400,
    "CTRL_TAN": 0x00E400,
    "SLASH": 0x2F1400,
    "CTRL_SLASH": 0x00E200,
    "SQUARE": 0x009300,
    "CTRL_SQUARE": 0x009200,
    "SEVEN": 0x377100,
    "CTRL_SEVEN": 0x00D700,
    "EIGHT": 0x385100,
    "CTRL_EIGHT": 0x00D800,
    "NINE": 0x393100,
    "CTRL_NINE": 0x00D900,
    "TIMES": 0x2A1300,
    "CTRL_TIMES": 0x00E100,
    "TEN_POWER": 0x00EC00,
    "CTRL_TEN_POWER": 0x009400,
    "FOUR": 0x347200,
    "CTRL_FOUR": 0x00D400,
    "FIVE": 0x355200,
    "CTRL_FIVE": 0x00D500,
    "SIX": 0x363200,
    "CTRL_SIX": 0x00D600,
    "MINUS": 0x2D1200,
    "CTRL_MINUS": 0x00E000,
    "E_POWER": 0x00CA00,
    "CTRL_E_POWER": 0x00A900,
    "ONE": 0x317300,
    "CTRL_ONE": 0x00D100,
    "TWO": 0x325300,
    "CTRL_TWO": 0x00D200,
    "THREE": 0x333300,
    "CTRL_THREE": 0x00D300,
    "PLUS": 0x2B1100,
    "CTRL_PLUS": 0x00DF00,
    "ON": 0x000B00,
    "CTRL_ON": 0x00F000,
    "ZERO": 0x305000,
    "CTRL_ZERO": 0x00D000,
    "POINT": 0x2E7000,
    "NEG": 0xB13000,
    "CTRL_NEG": 0x00AE00,
    "ENTER": 0x0D1000,
    "CTRL_ENTER": 0x00A600,
};

// TI-84 Evo/Evo-T USB scancodes. The calculator applies modifiers and context.
const KEYMAP_84EVO = {
    Down: 0x01, Left: 0x02, Right: 0x03, Up: 0x04,
    Enter: 0x09, "Exact/Decimal": 0x0A, Add: 0x0B, Subtract: 0x0C,
    Multiply: 0x0D, Divide: 0x0E, Clear: 0x0F,
    Negate: 0x11, Num3: 0x12, Num6: 0x13, Num9: 0x14,
    RParen: 0x15, Tan: 0x16, Vars: 0x17,
    Decimal: 0x19, Num2: 0x1A, Num5: 0x1B, Num8: 0x1C,
    LParen: 0x1D, Cos: 0x1E, Prgm: 0x1F, Stat: 0x20,
    Num0: 0x21, Num1: 0x22, Num4: 0x23, Num7: 0x24, Comma: 0x25,
    Sin: 0x26, Fraction: 0x27, "X,T,θ,n": 0x28,
    Store: 0x2A, Ln: 0x2B, Log: 0x2C, Square: 0x2D, Power: 0x2E,
    Math: 0x2F, Alpha: 0x30, Graph: 0x31, Trace: 0x32, Zoom: 0x33,
    Window: 0x34, "Y=": 0x35, "2nd": 0x36, Mode: 0x37, Del: 0x38
};

// Use the TI-83 Evo 7.1 layout for this model.
const KEYMAP_83EVO_LABELS = {
    0x16: 'TrigPalette', 0x17: 'Solve', 0x1E: 'MathPalette',
    0x1F: 'Stat', 0x20: 'Vars', 0x26: 'Fraction', 0x27: 'Prgm',
    0x32: 'Table', 0x33: 'Trace', 0x34: 'Zoom'
};
const KEYMAP_83EVO = Object.fromEntries(Object.entries(KEYMAP_84EVO)
    .map(([name, scan]) => [KEYMAP_83EVO_LABELS[scan] ?? name, scan]));

// HP Prime physical key IDs, independently cross-checked against the public
// PrimeWeb map and the EC key example in debrouxl/hplp issue #6.
const KEYMAP_HP_PRIME = {
    "APPS": 0, "SYMB": 1, "UP": 2, "HELP": 3, "ESC": 4,
    "HOME": 5, "PLOT": 6, "LEFT": 7, "RIGHT": 8, "VIEW": 9,
    "CAS": 10, "NUM": 11, "DOWN": 12, "MENU": 13, "VARS": 14,
    "TOOLBOX": 15, "SQRT": 16, "X": 17, "ABC": 18,
    "BACKSPACE": 19, "POWER": 20, "SIN": 21, "COS": 22, "TAN": 23,
    "LN": 24, "LOG": 25, "SQUARE": 26, "PLUS_MINUS": 27,
    "PARENTHESES": 28, "COMMA": 29, "ENTER": 30, "EEX": 31,
    "NUM_7": 32, "NUM_8": 33, "NUM_9": 34, "DIVIDE": 35, "ALPHA": 36,
    "NUM_4": 37, "NUM_5": 38, "NUM_6": 39, "MULTIPLY": 40, "SHIFT": 41,
    "NUM_1": 42, "NUM_2": 43, "NUM_3": 44, "MINUS": 45, "ON": 46,
    "NUM_0": 47, "POINT": 48, "SPACE": 49, "PLUS": 50
};

const KEYMAP_8X_ENTRIES = Object.entries(KEYMAP_8X_);
const KEYMAP_8X_BY_NAME = new Map();
for (const [name, code] of KEYMAP_8X_ENTRIES) {
    KEYMAP_8X_BY_NAME.set(name.toLowerCase(), code);
}

const KEYMAP_86_ENTRIES = Object.entries(KEYMAP_86);
const KEYMAP_86_BY_NAME = new Map();
for (const [name, code] of KEYMAP_86_ENTRIES) {
    KEYMAP_86_BY_NAME.set(name.toLowerCase(), code);
}

const KEYMAP_89_ENTRIES = Object.entries(KEYMAP_89);
const KEYMAP_89_BY_NAME = new Map();
for (const [name, code] of KEYMAP_89_ENTRIES) {
    KEYMAP_89_BY_NAME.set(name.toLowerCase(), code);
}

const KEYMAP_92P_ENTRIES = Object.entries(KEYMAP_92P);
const KEYMAP_92P_BY_NAME = new Map();
for (const [name, code] of KEYMAP_92P_ENTRIES) {
    KEYMAP_92P_BY_NAME.set(name.toLowerCase(), code);
}

const KEYMAP_NSP_ENTRIES = Object.entries(KEYMAP_NSP);
const KEYMAP_NSP_BY_NAME = new Map();
for (const [name, code] of KEYMAP_NSP_ENTRIES) {
    KEYMAP_NSP_BY_NAME.set(name.toLowerCase(), code);
}

const KEYMAP_HP_PRIME_ENTRIES = Object.entries(KEYMAP_HP_PRIME);
const KEYMAP_HP_PRIME_BY_NAME = new Map();
for (const [name, code] of KEYMAP_HP_PRIME_ENTRIES) {
    KEYMAP_HP_PRIME_BY_NAME.set(name.toLowerCase(), code);
}

function createKeymapConfig(keys, listId) {
    const entries = Object.entries(keys);
    return {
        entries,
        byName: new Map(entries.map(([name, code]) => [name.toLowerCase(), code])),
        listId
    };
}

const KEYMAP_CONFIG_8X = { entries: KEYMAP_8X_ENTRIES, byName: KEYMAP_8X_BY_NAME, listId: 'keyMap834' };
const KEYMAP_CONFIG_86 = { entries: KEYMAP_86_ENTRIES, byName: KEYMAP_86_BY_NAME, listId: 'keyMap86' };
const KEYMAP_CONFIG_89 = { entries: KEYMAP_89_ENTRIES, byName: KEYMAP_89_BY_NAME, listId: 'keyMap89' };
const KEYMAP_CONFIG_92P = { entries: KEYMAP_92P_ENTRIES, byName: KEYMAP_92P_BY_NAME, listId: 'keyMap92p' };
const KEYMAP_CONFIG_NSP = { entries: KEYMAP_NSP_ENTRIES, byName: KEYMAP_NSP_BY_NAME, listId: 'nspireKeyMap' };
const KEYMAP_CONFIG_84EVO = createKeymapConfig(KEYMAP_84EVO, 'keyMapEvo');
const KEYMAP_CONFIG_83EVO = createKeymapConfig(KEYMAP_83EVO, 'keyMapEvo');
const KEYMAP_CONFIG_HP_PRIME = { entries: KEYMAP_HP_PRIME_ENTRIES, byName: KEYMAP_HP_PRIME_BY_NAME, listId: 'hpPrimeKeyMap' };

const KEYMAP_BY_MODEL = new Map([
    [1, KEYMAP_CONFIG_8X],
    [2, KEYMAP_CONFIG_8X],
    [3, KEYMAP_CONFIG_8X],
    [4, KEYMAP_CONFIG_8X],
    [5, KEYMAP_CONFIG_8X],
    [7, KEYMAP_CONFIG_86],
    [8, KEYMAP_CONFIG_89],
    [9, KEYMAP_CONFIG_89],
    [10, KEYMAP_CONFIG_92P],
    [11, KEYMAP_CONFIG_92P],
    [12, KEYMAP_CONFIG_92P],
    [13, KEYMAP_CONFIG_8X],
    [17, KEYMAP_CONFIG_8X],
    [18, KEYMAP_CONFIG_8X],
    [19, KEYMAP_CONFIG_8X],
    [20, KEYMAP_CONFIG_8X],
    [21, KEYMAP_CONFIG_8X],
    [22, KEYMAP_CONFIG_8X],
    [36, KEYMAP_CONFIG_8X],
    [48, KEYMAP_CONFIG_84EVO],
    [49, KEYMAP_CONFIG_84EVO],
    [50, KEYMAP_CONFIG_83EVO],
]);

function populateKeyMapDataList(listId, entries) {
    const list = document.getElementById(listId);
    if (!list) {
        return;
    }
    list.textContent = '';
    for (const [name, code] of entries) {
        const option = document.createElement('option');
        option.value = name;
        option.label = `0x${code.toString(16).toUpperCase()}`;
        list.appendChild(option);
    }
}

function clearKeyMapDataList() {
    ['keyMap834', 'nspireKeyMap', 'keyMap86', 'keyMap89', 'keyMap92p', 'keyMapEvo', 'hpPrimeKeyMap'].forEach(id => {
        const list = document.getElementById(id);
        if (list) {
            list.textContent = '';
        }
    });
}

const THEME_STORAGE_KEY = 'webtilp.theme';
const THEMES = [
    { id: 'dark-modern', labelKey: 'theme_dark_modern' },
    { id: 'light-modern', labelKey: 'theme_light_modern' },
    { id: 'retro', labelKey: 'theme_retro' },
    { id: 'professional-light', labelKey: 'theme_professional_light' },
    { id: 'professional-dark', labelKey: 'theme_professional_dark' },
    { id: 'minimal', labelKey: 'theme_minimal' },
    { id: 'ai-slop', label: '✨ AI Slop Ultra' }
];

function getCalcModelLabel(value) {
    const entry = CALC_MODEL_OPTIONS.find(option => String(option.value) === String(value));
    return entry ? entry.label : '';
}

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

state.settings = loadSettings();

function applyTheme(themeId) {
    const found = THEMES.find(theme => theme.id === themeId);
    const target = found ? found.id : THEMES[0].id;
    document.body.dataset.theme = target;
    localStorage.setItem(THEME_STORAGE_KEY, target);
    updateThemeButton();
    updateThemeIcons();
}

function updateThemeButton() {
    if (!els.btnThemeToggle) {
        return;
    }
    const current = document.body.dataset.theme || THEMES[0].id;
    const theme = THEMES.find(entry => entry.id === current) || THEMES[0];
    els.btnThemeToggle.textContent = `${t('theme_prefix')}: ${getOptionLabel(theme)}`;
    els.btnThemeToggle.title = els.btnThemeToggle.textContent;
    els.btnThemeToggle.ariaLabel = els.btnThemeToggle.textContent;
}

function cycleTheme() {
    const current = document.body.dataset.theme || THEMES[0].id;
    const index = THEMES.findIndex(entry => entry.id === current);
    const next = THEMES[(index + 1) % THEMES.length].id;
    applyTheme(next);
}

let slopCountdownPromise = null;

function runSlopCountdown() {
    if (slopCountdownPromise) return slopCountdownPromise;
    const dialog = document.getElementById('slopCountdown');
    const number = document.getElementById('slopCountdownNumber');
    let seconds = 3;
    number.textContent = seconds;
    dialog.returnValue = '';
    dialog.showModal();
    slopCountdownPromise = new Promise(resolve => {
        const timer = setInterval(() => {
            if (!dialog.open) return;
            seconds--;
            if (seconds === 0) dialog.close('launch');
            else number.textContent = seconds;
        }, 1000);
        dialog.addEventListener('close', () => {
            clearInterval(timer);
            slopCountdownPromise = null;
            resolve(dialog.returnValue === 'launch');
        }, { once: true });
    });
    return slopCountdownPromise;
}

async function withTransferCelebration(direction, transfer) {
    if (document.body.dataset.theme !== 'ai-slop') return transfer();

    let launch;
    let started;
    let count = 0;
    let bytes = 0;
    let elapsed = 0;
    const receipt = {
        launch() {
            if (!launch) {
                const epoch = state.operationEpoch;
                const countdown = document.body.dataset.theme === 'ai-slop' ? runSlopCountdown() : Promise.resolve(true);
                launch = countdown.then(confirmed => {
                    started = performance.now();
                    return confirmed && state.operationEpoch === epoch;
                });
            }
            return launch;
        },
        record(size, items = 1) {
            if (!items) return;
            count += items;
            bytes += size;
            elapsed = performance.now() - started;
        }
    };
    const result = await transfer(receipt);
    if (!count || document.body.dataset.theme !== 'ai-slop') return result;

    const dialog = document.getElementById('slopVictory');
    document.getElementById('slopVictoryDirection').textContent = direction === 'send' ? 'Items sent' : 'Items received';
    document.getElementById('slopVictoryCount').textContent = count.toLocaleString();
    document.getElementById('slopVictoryBytes').textContent = formatBytes(bytes);
    document.getElementById('slopVictoryElapsed').textContent = elapsed < 1000
        ? `${Math.round(elapsed)} ms` : `${(elapsed / 1000).toFixed(2)} s`;

    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
        const confetti = document.createDocumentFragment();
        for (let i = 0; i < 44; i++) {
            const piece = document.createElement('span');
            piece.style.setProperty('--x', `${Math.random() * 100}%`);
            piece.style.setProperty('--delay', `${Math.random() * 0.8}s`);
            piece.style.setProperty('--hue', String(i * 49 % 360));
            confetti.appendChild(piece);
        }
        dialog.querySelector('.slop-confetti').replaceChildren(confetti);
    }
    if (!dialog.open) dialog.showModal();
    return result;
}

function showOfflineBanner() {
    if (!els.offlineBanner) {
        return;
    }
    els.offlineBanner.classList.remove('hidden');
}

function showOfflineUpdateBanner() {
    if (!els.offlineBanner || !els.btnReloadOffline) {
        return;
    }
    if (els.offlineBannerText) {
        els.offlineBannerText.textContent = t('offline_update_available');
    }
    els.btnReloadOffline.classList.remove('hidden');
    els.offlineBanner.classList.remove('hidden');
    if (els.settingsUpdateDot) {
        els.settingsUpdateDot.classList.remove('hidden');
    }
    if (els.btnSettings) {
        els.btnSettings.title = t('update_available');
    }
    state.offlineUpdateShown = true;
}

function hideOfflineUpdateBanner() {
    if (!els.offlineBanner || !els.btnReloadOffline) {
        return;
    }
    if (els.offlineBannerText) {
        els.offlineBannerText.textContent = t('offline_ready');
    }
    els.btnReloadOffline.classList.add('hidden');
    if (els.settingsUpdateDot) {
        els.settingsUpdateDot.classList.add('hidden');
    }
    if (els.btnSettings) {
        els.btnSettings.removeAttribute('title');
    }
    if (!state.offlineUpdateShown) {
        return;
    }
    state.offlineUpdateShown = false;
}

async function clearOfflineCache() {
    if (typeof caches !== 'undefined') {
        const keys = await caches.keys();
        await Promise.all(keys.map(key => caches.delete(key)));
    }
    if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map(reg => reg.unregister()));
    }
    if (els.offlineBanner) {
        els.offlineBanner.classList.add('hidden');
    }
    log('Offline cache cleared.');
}

async function loadBuildInfo() {
    let info = null;
    try {
        const res = await fetch('version.json', { cache: 'no-store' });
        if (res.ok) {
            info = await res.json();
        }
    } catch {
        // ignore
    }
    if (!info) {
        try {
            const res = await fetch('version.json');
            if (res.ok) {
                info = await res.json();
            }
        } catch {
            return;
        }
    }
    if (!info) {
        return;
    }
    const title = `${info.gitSha || 'unknown'} ${info.buildDate || ''}`.trim();
    if (els.brandMark) {
        els.brandMark.title = title;
    }
    const previous = localStorage.getItem('webtilp.buildId');
    if (info.buildId) {
        if (previous && previous !== info.buildId) {
            showOfflineUpdateBanner();
        } else {
            hideOfflineUpdateBanner();
        }
        localStorage.setItem('webtilp.buildId', info.buildId);
    }
}

function initTheme() {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    applyTheme(stored || THEMES[0].id);
}

function loadSettings() {
    const raw = localStorage.getItem('webtilp.settings');
    if (!raw) {
        return { ...SETTINGS_DEFAULTS };
    }
    try {
        const parsed = JSON.parse(raw);
        const {
            deviceFamily: _legacyDeviceFamily,
            convertPythonFiles: legacyConvertPythonFiles,
            convertLuaFiles: legacyConvertLuaFiles,
            ...persisted
        } = parsed;
        let calcModel = String(parsed.calcModel ?? SETTINGS_DEFAULTS.calcModel);
        // experimental2 reordered lab equipment and inserted five USB models before Evo.
        if (Number(parsed.calcModelSchemaVersion ?? 1) < SETTINGS_DEFAULTS.calcModelSchemaVersion) {
            const legacyModels = { 37: 38, 38: 39, 39: 40, 40: 41, 41: 42, 42: 37, 43: 48, 44: 49, 45: 50 };
            calcModel = String(legacyModels[calcModel] ?? calcModel);
        }
        return {
            ...SETTINGS_DEFAULTS,
            ...persisted,
            cableModel: String(parsed.cableModel ?? SETTINGS_DEFAULTS.cableModel),
            calcModelSchemaVersion: SETTINGS_DEFAULTS.calcModelSchemaVersion,
            calcModel,
            cableTimeout: Number(parsed.cableTimeout ?? SETTINGS_DEFAULTS.cableTimeout),
            cableDelay: Number(parsed.cableDelay ?? SETTINGS_DEFAULTS.cableDelay),
            language: normalizeLanguageCode(parsed.language) || 'auto',
            // Keep an existing opt-out when merging the old conversion settings.
            convertScriptFiles: typeof parsed.convertScriptFiles === 'boolean'
                ? parsed.convertScriptFiles
                : legacyConvertPythonFiles !== false && legacyConvertLuaFiles !== false
        };
    } catch (err) {
        console.warn('[WebTILP] Failed to load settings', err);
        return { ...SETTINGS_DEFAULTS };
    }
}

function normalizeOptionValue(value) {
    return String(value || '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '');
}

function resolveOptionValue(options, rawValue) {
    if (!rawValue) {
        return null;
    }
    const raw = String(rawValue).trim();
    const normalized = normalizeOptionValue(raw);
    const byValue = options.find(option => String(option.value) === raw);
    if (byValue) {
        return String(byValue.value);
    }
    const byLabel = options.find(option => getOptionLabels(option).some(label => normalizeOptionValue(label) === normalized));
    if (byLabel) {
        return String(byLabel.value);
    }
    return null;
}

function resolveCableParam(rawValue) {
    if (!rawValue) {
        return null;
    }
    const normalized = normalizeOptionValue(rawValue);
    if (!normalized) {
        return null;
    }
    if (normalized === 'auto') {
        return 'auto';
    }
    if (normalized === 'graylink' || normalized === 'greylink' || normalized === 'gry' || normalized === 'rs232') {
        return CABLE_GRAYLINK;
    }
    if (normalized === 'silverlink' || normalized === 'dbus') {
        return CABLE_SILVERLINK;
    }
    if (normalized === 'directlink' || normalized === 'dusb') {
        return CABLE_DIRECTLINK;
    }
    return resolveOptionValue(CABLE_OPTIONS, rawValue);
}

function resolveCalcParam(rawValue) {
    if (!rawValue) {
        return null;
    }
    const raw = String(rawValue).trim();
    if (/^\d+$/.test(raw)) {
        return raw;
    }
    return resolveOptionValue(CALC_MODEL_OPTIONS, raw);
}

function applyUrlOverrides() {
    const params = new URLSearchParams(window.location.search);
    if (!params.size) {
        return;
    }

    const nextSettings = { ...state.settings };
    let shouldOpenSettings = false;
    const cableValue = resolveCableParam(params.get('cable'));
    if (cableValue != null) {
        nextSettings.cableModel = cableValue;
    } else if (params.get('cable')) {
        alert(tFormat('alert_unknown_cable_param', { value: params.get('cable') }));
    }
    const calcParam = params.get('calc');
    const calcValue = resolveCalcParam(calcParam);
    if (calcValue != null) {
        nextSettings.calcModel = calcValue;
    } else if (calcParam) {
        (async () => {
            try {
                const module = await initModule();
                const model = module.ccall('string_to_calc_model', 'number', ['string'], [calcParam]);
                if (model > 0) {
                    state.settings.calcModel = String(model);
                    if (els.settingCalcModel) {
                        populateSelect(els.settingCalcModel, getCalcOptionsForCable(els.settingCableModel?.value || state.settings.cableModel));
                        els.settingCalcModel.value = state.settings.calcModel;
                        updateCalcHint(els.settingCableModel?.value || state.settings.cableModel);
                    }
                    const isDbusSerialCable = String(state.settings.cableModel) === CABLE_SILVERLINK
                        || String(state.settings.cableModel) === CABLE_GRAYLINK;
                    if (isDbusSerialCable && !SILVERLINK_CALC_VALUES.has(model)) {
                        shouldOpenSettings = true;
                        openSettingsModal();
                    }
                } else {
                    alert(tFormat('alert_unknown_calc_param', { value: calcParam }));
                }
            } catch (err) {
                console.warn('[WebTILP] Failed to resolve calc URL param', err);
                alert(tFormat('alert_failed_resolve_calc_param', { value: calcParam }));
            }
        })();
    }
    const timeout = Number(params.get('timeout'));
    if (Number.isFinite(timeout) && timeout > 0) {
        nextSettings.cableTimeout = timeout;
    } else if (params.get('timeout')) {
        alert(tFormat('alert_invalid_timeout_param', { value: params.get('timeout') }));
    }
    const delay = Number(params.get('delay'));
    if (Number.isFinite(delay) && delay >= 0) {
        nextSettings.cableDelay = delay;
    } else if (params.get('delay')) {
        alert(tFormat('alert_invalid_delay_param', { value: params.get('delay') }));
    }
    state.settings = nextSettings;

    const isDbusSerialCable = String(state.settings.cableModel) === CABLE_SILVERLINK
        || String(state.settings.cableModel) === CABLE_GRAYLINK;
    const calcModelValue = String(state.settings.calcModel || '');
    const isCalcAuto = !calcParam || calcModelValue === 'auto';
    const isCalcValidForDbusSerial = SILVERLINK_CALC_VALUES.has(Number(calcModelValue));
    if (isDbusSerialCable && (isCalcAuto || !isCalcValidForDbusSerial)) {
        shouldOpenSettings = true;
    }

    const themeParam = params.get('theme');
    if (themeParam) {
        const normalized = normalizeOptionValue(themeParam);
        const target = THEMES.find(theme => normalizeOptionValue(theme.id) === normalized
            || getOptionLabels(theme).some(label => normalizeOptionValue(label) === normalized));
        if (target) {
            applyTheme(target.id);
        } else {
            alert(tFormat('alert_unknown_theme_param', { value: themeParam }));
        }
    }

    const newUrl = `${window.location.pathname}${window.location.hash || ''}`;
    if (window.location.search) {
        window.history.replaceState({}, document.title, newUrl);
    }

    if (shouldOpenSettings) {
        openSettingsModal();
    }
}

function saveSettings() {
    localStorage.setItem('webtilp.settings', JSON.stringify({
        ...state.settings,
        calcModelSchemaVersion: SETTINGS_DEFAULTS.calcModelSchemaVersion
    }));
}

function applySettingsToModule() {
    if (!state.module) {
        return;
    }
    const module = state.module;
    const settings = state.settings;
    module._set_cable_timeout(settings.cableTimeout);
    module._set_cable_delay(settings.cableDelay);
    if (settings.cableModel === 'auto') {
        module._set_force_cable(0);
    } else {
        module._set_cable_model(Number(settings.cableModel));
        module._set_force_cable(1);
    }


    if (settings.calcModel === 'auto' || settings.calcModel === 'zero-zgc4'
        || String(settings.calcModel).startsWith('sharp-')) {
        module._set_calc_model(0);
        module._set_force_calc(0);
    } else {
        module._set_calc_model(Number(settings.calcModel));
        module._set_force_calc(1);
    }
}

async function applyWebUsbDeviceCableHint(module, device) {
    if (!device || !module) {
        return;
    }
    bindWebUsbDeviceSelection(isSerialDevice(device) ? device.usbDevice : device);
    const transport = installTiUsbTransport(device);
    if (transport) {
        if (transport.needsRecovery) await transport.recover();
        transport.module = module;
        module.__tiUsbDevice = device;
    }
    if (isSerialDevice(device)) {
        bindSerialPortToModule(module, device);
        if (isGrayLinkSerialDevice(device)) {
            module._set_cable_model(Number(CABLE_GRAYLINK));
            module._set_force_cable(1);
            log('Cable hint applied: GrayLink WebSerial');
            return;
        }
        module._set_cable_model(Number(CABLE_DIRECTLINK));
        module._set_force_cable(1);
        const calcSetting = String(state.settings?.calcModel ?? 'auto');
        if (calcSetting === 'auto' || (!navigator.usb && calcSetting !== '48' && calcSetting !== '49' && calcSetting !== '50')) {
            module._set_calc_model(getEvoCalcModelForDevice(device));
            module._set_force_calc(0);
        }
        log('Cable hint applied: TI-83/84 Evo WebSerial');
        return;
    }
    if (state.settings && state.settings.cableModel !== 'auto') {
        return;
    }
    if (device.vendorId !== 0x0451) {
        return;
    }

    if (device.productId === PID_SILVERLINK) {
        module._set_cable_model(Number(CABLE_SILVERLINK));
        module._set_force_cable(1);
        log('Cable hint applied: SilverLink USB');
        return;
    }

    if (DIRECTLINK_PIDS.has(device.productId)) {
        module._set_cable_model(Number(CABLE_DIRECTLINK));
        module._set_force_cable(1);
        log('Cable hint applied: DirectLink USB');
    }
}

function hasSilverlinkConnected() {
    return state.authorizedDevice && state.authorizedDevice.productId === PID_SILVERLINK;
}

function isGrayLinkSelected() {
    return String(state.settings?.cableModel ?? 'auto') === CABLE_GRAYLINK || isGrayLinkSerialDevice();
}

function isTi92Selected() {
    return String(state.settings?.calcModel ?? '') === '10';
}

function getActiveCalcModelString() {
    if (!state.module) {
        return null;
    }
    try {
        const value = state.module.ccall('get_calc_model_string', 'string', [], []);
        return value || null;
    } catch (err) {
        return null;
    }
}

function getActiveCalcModelId() {
    if (state?.activeFamily === 'sharp' || state.zeroBackend) return 0;

    if (!state.module) {
        return 0;
    }
    try {
        return Number(state.module.ccall('get_calc_model_id', 'number', [], [])) || 0;
    } catch (err) {
        return 0;
    }
}

function getPythonConversionKind(model) {
    const modelId = Number(model);
    if (CE_PYTHON_CALC_MODELS.has(modelId)) {
        return PYTHON_CONVERSION_CE;
    }
    if (EVO_PYTHON_CALC_MODELS.has(modelId)) {
        return PYTHON_CONVERSION_EVO;
    }
    if (NSPIRE_CXII_CALC_MODELS.has(modelId)) {
        return PYTHON_CONVERSION_NSPIRE_CXII;
    }
    return PYTHON_CONVERSION_NONE;
}

function getSelectedConversionModelId() {
    const selectedModel = els.settingCalcModel?.value ?? state.settings?.calcModel ?? 'auto';
    return selectedModel === 'auto' ? getActiveCalcModelId() : Number(selectedModel);
}

function updateSourceConversionSettingAvailability() {
    if (!els.settingConvertScriptFiles) {
        return;
    }
    const modelId = getSelectedConversionModelId();
    const selectedModel = els.settingCalcModel?.value ?? state.settings?.calcModel;
    const supported = (String(selectedModel).startsWith('sharp-') && getSharpModelProfile(selectedModel).family !== 'celk1')
        || (selectedModel === 'auto' && state.activeFamily === DEVICE_FAMILY_SHARP && getSharpCapabilities().sourceConversion)
        || getPythonConversionKind(modelId) !== PYTHON_CONVERSION_NONE
        || NSPIRE_LUA_CALC_MODELS.has(modelId);
    els.settingConvertScriptFiles.disabled = !supported;
    els.settingConvertScriptFilesField?.classList.toggle('disabled', !supported);
}

function resolveDeviceModelName(infoProductName) {
    if (state.casioFlashDrive || state.zeroBackend) {
        return { primary: state.deviceModelName, secondary: '' };
    }
    if (state.activeFamily === DEVICE_FAMILY_SHARP) {
        return { primary: state.deviceModelName || 'Sharp EL-99xx', secondary: '' };
    }
    let calcModelLabel = getActiveCalcModelString() || '';
    if (hasSilverlinkConnected()) {
        const calcModel = state.settings?.calcModel ?? 'auto';
        if (calcModel !== 'auto') {
            return { primary: getCalcModelLabel(calcModel), secondary: calcModelLabel };
        }
        return { primary: 'Unknown', secondary: calcModelLabel };
    } else {
        if (calcModelLabel.endsWith(' USB')) {
            calcModelLabel = calcModelLabel.slice(0, -4);
        }
        if (isCEModelConnected() && (getDeviceInfoValue('Python on board') === 'Yes')) {
            if (is83PCEConnected()) {
                calcModelLabel += ' Edition Python';
            } else {
                calcModelLabel += ' Python';
            }
        }
    }
    const deviceName = state.authorizedDevice?.productName || '';
    const infoName = infoProductName || state.deviceInfoProductName || state.deviceModelName || '';
    if (deviceName && infoName && deviceName !== infoName) {
        return { primary: deviceName, secondary: calcModelLabel || infoName };
    }
    const primary = infoName || deviceName || 'Unknown';
    return { primary, secondary: calcModelLabel };
}

function deviceMatches(a, b) {
    if (!a || !b) {
        return false;
    }
    if (a === b) return true;
    if (isSerialDevice(a) || isSerialDevice(b)) {
        return isSerialDevice(a)
            && isSerialDevice(b)
            && a.serialKind === b.serialKind
            && a.serialPort === b.serialPort;
    }
    return a.vendorId === b.vendorId
        && a.productId === b.productId
        && Boolean(a.serialNumber) && a.serialNumber === b.serialNumber;
}

function getEvoCalcModelForDevice(device) {
    const name = `${device?.productName || ''} ${device?.deviceName || ''}`;
    if (/83\s*\/\s*84\s*evo|evo\s*\/\s*evo[-_ ]?t/i.test(name)) {
        return 48;
    }
    if (/ti[-_ ]?83|83\s*evo|83evo/i.test(name)) {
        return 50;
    }
    return /evo[-_ ]?t/i.test(name) ? 49 : 48;
}

function updateDeviceModelDisplay(infoProductName) {
    if (!els.deviceModel) {
        return;
    }
    const resolved = resolveDeviceModelName(infoProductName);
    if (resolved.secondary && resolved.secondary !== resolved.primary) {
        const primary = escapeHtml(resolved.primary);
        const secondary = escapeHtml(resolved.secondary);
        els.deviceModel.innerHTML = `${primary}<div class="device-model-secondary">(${secondary})</div>`;
    } else {
        els.deviceModel.textContent = resolved.primary;
    }
}

function promptCableMismatchResolution() {
    if (!state.authorizedDevice) {
        return false;
    }
    const pid = state.authorizedDevice.productId;
    const isSilverlinkDevice = pid === PID_SILVERLINK;
    const isDirectlinkDevice = DIRECTLINK_PIDS.has(pid);
    const forcedCable = state.settings?.cableModel ?? 'auto';
    const forcedSilverlink = forcedCable === CABLE_SILVERLINK;
    const forcedDirectlink = forcedCable === CABLE_DIRECTLINK;

    if (isSilverlinkDevice && forcedDirectlink) {
        const confirmSwitch = confirm(t('confirm_switch_to_silverlink'));
        if (confirmSwitch) {
            state.settings.cableModel = CABLE_SILVERLINK;
            state.settings.calcModel = 'auto';
            saveSettings();
            openSettingsModal();
        }
        return true;
    }

    if (isDirectlinkDevice && forcedSilverlink) {
        const confirmSwitch = confirm(t('confirm_switch_to_directlink'));
        if (confirmSwitch) {
            state.settings.cableModel = CABLE_DIRECTLINK;
            state.settings.calcModel = 'auto';
            saveSettings();
            window.location.reload();
        }
        return true;
    }

    return false;
}

function ensureSilverlinkModelSelected() {
    if (!hasSilverlinkConnected()) {
        return true;
    }
    const calcModel = state.settings?.calcModel ?? 'auto';
    if (calcModel !== 'auto') {
        return true;
    }
    alert(t('alert_silverlink_model_required'));
    openSettingsModal();
    return false;
}

function ensureGrayLinkModelSelected() {
    if (!isGrayLinkSelected()) {
        return true;
    }
    const calcModel = state.settings?.calcModel ?? 'auto';
    if (calcModel !== 'auto') {
        return true;
    }
    alert(t('alert_graylink_model_required'));
    openSettingsModal();
    return false;
}

function populateSelect(select, options) {
    select.innerHTML = '';
    const groups = new Map();
    options.forEach(option => {
        let parent = select;
        if (option.group) {
            if (!groups.has(option.group)) {
                const group = document.createElement('optgroup');
                group.label = getOptionLabel(CALC_MODEL_GROUPS.find(entry => entry.id === option.group));
                groups.set(option.group, group);
                select.appendChild(group);
            }
            parent = groups.get(option.group);
        }
        const item = document.createElement('option');
        item.value = String(option.value);
        item.textContent = getOptionLabel(option);
        parent.appendChild(item);
    });
}

function sortCalcOptions(options) {
    const autoOption = options.find(option => String(option.value) === 'auto');
    const groupOrder = new Map(CALC_MODEL_GROUPS.map((group, index) => [group.id, index]));
    const rest = options
        .filter(option => String(option.value) !== 'auto')
        .sort((a, b) => groupOrder.get(a.group) - groupOrder.get(b.group)
            || a.label.localeCompare(b.label, undefined, { sensitivity: 'base', numeric: true }));
    return autoOption ? [autoOption, ...rest] : rest;
}

function getCalcOptionsForCable(cableModel) {
    if (String(cableModel) === CABLE_SILVERLINK || String(cableModel) === CABLE_GRAYLINK) {
        return sortCalcOptions(CALC_MODEL_OPTIONS.filter(option => option.value === 'auto' || option.value === 'zero-zgc4' || ['casio-rm7000', 'casio-rm9000'].includes(option.value) || String(option.value).startsWith('sharp-') || SILVERLINK_CALC_VALUES.has(Number(option.value))));
    }
    if (String(cableModel) === CABLE_DIRECTLINK) {
        return sortCalcOptions(CALC_MODEL_OPTIONS.filter(option => option.value === 'auto' || option.value === 'zero-zgc4' || ['casio-rm7000', 'casio-rm9000'].includes(option.value) || String(option.value).startsWith('sharp-') || DIRECTLINK_CALC_VALUES.has(Number(option.value))));
    }
    return sortCalcOptions(CALC_MODEL_OPTIONS);
}

function updateCalcHint(cableModel) {
    if (!els.settingCalcHint) {
        return;
    }
    if (els.settingCalcModel?.value === 'zero-zgc4') {
        els.settingCalcHint.textContent = t('zero_connect_hint');
        return;
    }
    if (['casio-rm7000', 'casio-rm9000'].includes(els.settingCalcModel?.value)) {
        els.settingCalcHint.textContent = t('rm_loader_settings_hint');
        return;
    }
    if (getSharpModelProfile(els.settingCalcModel?.value).family === 'celk1') {
        els.settingCalcHint.textContent = t('sharp_legacy_connection_hint');
        return;
    }
    if (String(cableModel) === CABLE_SILVERLINK) {
        els.settingCalcHint.textContent = t('silverlink_hint');
        return;
    }
    if (String(cableModel) === CABLE_GRAYLINK) {
        els.settingCalcHint.textContent = t('graylink_hint');
        return;
    }
    els.settingCalcHint.textContent = t('auto_probe_hint');
}

async function applyTranslations() {
    state.uiLanguage = resolveUiLanguage(state.settings?.language || 'auto');
    await loadLocaleDictionary(state.uiLanguage);
    document.documentElement.lang = state.uiLanguage === 'zh' ? 'zh-CN' : state.uiLanguage;
    document.documentElement.dir = state.uiLanguage === 'fa' ? 'rtl' : 'ltr';

    setTextContent(document.getElementById('brandSubtitle'), t('brand_subtitle'));
    setIconLabel(els.btnSettings, 'settings', t('settings'), '⚙️');
    setIconLabel(els.btnConnect, 'zap', t(state.casioFlashDrive ? 'casio_flash_close' : 'connect_calculator'), '🔌');
    setTextContent(document.getElementById('splashTitle'), t('welcome_title'));
    setTextContent(document.getElementById('splashText'), t('welcome_text'));
    setTextContent(document.getElementById('splashWebUsbWarningTitle'), t('webusb_unavailable_title'));
    setTextContent(document.getElementById('splashWebUsbWarningText'), t('webusb_unavailable_text'));
    setIconLabel(els.btnSplashConnect, 'zap', t('connect_calculator'), '🔌');
    setTextContent(els.btnCasioFlash, t('casio_flash_open'));
    setTextContent(document.getElementById('zeroFirmwareUpdater'), t('zero_firmware_updater'));
    setTextContent(document.getElementById('casioFlashTitle'), t('casio_flash_open'));
    setTextContent(document.getElementById('casioFlashInstructions'), t('casio_flash_open_instructions'));
    setTextContent(els.btnCancelCasioFlash, t('cancel'));
    setTextContent(els.btnChooseCasioFlash, t('casio_flash_choose_drive'));

    setTextContent(document.getElementById('panelDeviceTitle'), t('device'));
    setTextContent(document.getElementById('labelModel'), t('model'));
    setTextContent(document.getElementById('labelFreeMemory'), t('free_memory'));
    setIconLabel(els.btnGetInfo, 'info', t('refresh_device_info'), 'ℹ️');
    setIconLabel(els.btnSyncClock, 'clock', t('sync_clock'), '🕒');

    setTextContent(document.getElementById('panelTransfersTitle'), t('transfers'));
    setIconLabel(els.btnIsReady, 'check', t('is_ready'), '✅');
    setTextContent(document.getElementById('dropzoneTitle'), t('dropzone_title'));
    setTextContent(document.getElementById('dropzoneSubtitle'), t('dropzone_subtitle'));
    setIconLabel(els.btnSendFiles, 'upload', t('send_selected_files'), '📤');
    setIconLabel(els.btnReceiveVars, 'download', t('receive_variables'), '⬇️');
    setIconLabel(els.btnReceiveBackup, 'archive', t('make_backup'), '📥');
    setIconLabel(els.btnReceiveOs, 'download', t('receive_os'), '📥');
    setIconLabel(els.btnSharpRecoverOs, 'upload', t('sharp_recover_os'), '📤');
    setIconLabel(els.btnDownloadOsPartial, 'download', t('download_os_so_far'), '⬇️');
    setIconLabel(els.btnDumpRom, 'cpu', t('dump_rom'), '🧠');
    setIconLabel(els.btnLeaveExam, 'log-out', t('leave_exam_mode'), '👨‍🎓');
    setTextContent(els.btnBackupDirlist, t('list_from_backup'));
    setTextContent(els.backupDirlistNote, t('backup_dirlist_note'));

    setTextContent(document.getElementById('panelKeysTitle'), t('remote_keys'));
    if (els.keyCodeInput) {
        els.keyCodeInput.placeholder = t('key_input_placeholder');
    }
    setIconLabel(els.btnSendKey, 'target', t('send_key'), '🎯');

    setTextContent(document.getElementById('panelVarsTitle'), t('calculator_variables'));
    if (els.filterInput) {
        els.filterInput.placeholder = t('filter_name_or_type');
    }
    setIconLabel(els.btnRefreshDirlist, 'refresh-cw', t('refresh_list'), '🔄');
    setIconLabel(els.btnNewFolder, 'folder-plus', t('new_folder'), '📁');
    setIconLabel(els.btnRecvSelected, 'download', t('receive_selected'), '⬇️');
    setIconLabel(els.btnDeleteSelected, 'trash-2', t('delete_selected'), '🗑️');
    setTextContent(document.getElementById('varsHeaderName'), t('name'));
    setTextContent(document.getElementById('varsHeaderType'), t('type'));
    setTextContent(document.getElementById('varsHeaderSize'), t('size'));
    setTextContent(document.getElementById('varsHeaderLocation'), t('location'));
    setTextContent(document.getElementById('varsHeaderFolder'), t('folder'));
    setTextContent(document.getElementById('varsHeaderKind'), t('kind'));
    setTextContent(els.previewReindentLabel, t('reindent'));
    setIconLabel(els.btnDownloadPreview, 'download', t('download'), '⬇️');
    setTextContent(els.previewDownloadLabel, `${t('download')}:`);
    els.previewBasicDownloads?.setAttribute('aria-label', t('download'));
    setTextContent(els.btnDismissPreview, t('close'));

    setTextContent(document.getElementById('panelScreenshotTitle'), t('screenshot'));
    setIconLabel(els.btnScreenshot, 'camera', t('take_screenshot'), '📸');
    if (els.btnNspireLiveScreen) updateNspireLiveScreenControl();
    setIconLabel(els.btnDownloadScreenshot, 'download', t('download_png'), '⬇️');
    setTextContent(document.getElementById('panelLogTitle'), t('activity_log'));
    setIconLabel(els.btnClearLog, 'x-circle', t('clear_log'), '🧹');
    setIconLabel(els.btnDownloadDebugLog, 'file-text', t('debug_log'), '📄');
    const debugLogLabel = `${t('download')}: ${t('debug_log')}`;
    els.btnDownloadDebugLog?.setAttribute('title', debugLogLabel);
    els.btnDownloadDebugLog?.setAttribute('aria-label', debugLogLabel);

    setTextContent(document.getElementById('settingsTitle'), t('settings_title'));
    setTextContent(document.getElementById('settingCableLabel'), t('cable'));
    setTextContent(document.getElementById('settingCableHint'), t('force_cable_hint'));
    setTextContent(document.getElementById('settingCalcLabel'), t('calculator_model'));
    setTextContent(document.getElementById('settingTimeoutLabel'), t('cable_timeout'));
    setTextContent(document.getElementById('settingDelayLabel'), t('cable_delay'));
    setTextContent(document.getElementById('settingLanguageLabel'), t('language'));
    setTextContent(document.getElementById('settingConvertScriptFilesLabel'), t('convert_script_files'));
    setTextContent(document.getElementById('settingsNote'), t('settings_note'));
    setTextContent(document.getElementById('offlineBannerText'), state.offlineUpdateShown ? t('offline_update_available') : t('offline_ready'));
    setIconLabel(els.btnReloadOffline, 'refresh-cw', t('reload_for_update'), '↻');
    setTextContent(els.btnClearOfflineCache, t('clear_offline_cache'));
    setIconLabel(els.btnResetSettings, 'rotate-ccw', t('reset_defaults'), '↩️');
    setIconLabel(els.btnSaveSettings, 'save', t('save_settings'), '💾');
    for (const [button, key] of [[els.btnResetSettings, 'reset_defaults'], [els.btnSaveSettings, 'save_settings']]) {
        button?.setAttribute('title', t(key));
        button?.setAttribute('aria-label', t(key));
    }

    setTextContent(document.getElementById('transferTitle'), t('transfer_options'));
    setTextContent(document.getElementById('transferHeaderFile'), t('file'));
    setTextContent(document.getElementById('transferHeaderVariable'), t('variable'));
    setTextContent(document.getElementById('transferHeaderSize'), t('size'));
    setTextContent(document.getElementById('transferHeaderType'), t('type'));
    setTextContent(document.getElementById('transferHeaderLocation'), t('location'));
    setTextContent(document.getElementById('transferHeaderFolder'), t('folder'));
    setTextContent(document.getElementById('transferNote'), t('transfer_note'));
    setTextContent(document.getElementById('transferOverwriteAllLabel'), t('transfer_overwrite_all'));
    setTextContent(els.btnTransferAllRam, t('transfer_all_ram'));
    setTextContent(els.btnTransferAllArchive, t('transfer_all_archive'));
    setTextContent(els.btnCancelTransfer, t('cancel'));
    setIconLabel(els.btnConfirmTransfer, 'send', t('start_transfer'), '🚀');

    setTextContent(document.getElementById('newFolderTitle'), t('create_folder'));
    setTextContent(document.getElementById('newFolderNameLabel'), t('folder_name'));
    setTextContent(document.getElementById('newFolderParentLabel'), t('parent_folder'));
    if (els.newFolderName) {
        els.newFolderName.placeholder = t('new_folder_placeholder');
    }
    setTextContent(document.getElementById('newFolderNote'), t('new_folder_note'));
    setTextContent(els.btnCancelNewFolder, t('cancel'));
    setTextContent(els.btnCreateNewFolder, t('create'));

    setTextContent(document.getElementById('backupTitle'), t('backup_options'));
    setTextContent(document.getElementById('backupFormatLabel'), t('backup_format'));
    setTextContent(document.getElementById('backupFormatBackupLabel'), t('standard_backup_file'));
    setTextContent(document.getElementById('backupFormatTigroupLabel'), t('tigroup'));
    setTextContent(document.getElementById('backupIncludeLabel'), t('include_in_tigroup'));
    setTextContent(document.getElementById('backupIncludeRamLabel'), t('ram'));
    setTextContent(document.getElementById('backupIncludeArchiveLabel'), t('archive'));
    setTextContent(document.getElementById('backupIncludeFlashLabel'), t('flash_apps'));
    setTextContent(document.getElementById('backupNote'), t('backup_note'));
    setTextContent(document.getElementById('backupModalOverlayText'), t('loading_dirlist'));
    setTextContent(els.btnCancelBackup, t('cancel'));
    setIconLabel(els.btnConfirmBackup, 'archive', t('create_backup'), '📥');
    setTextContent(els.btnCloseConnectionHelp, t('close'));
    updateTransportSplashState();

    if (els.btnNuke) {
        els.btnNuke.title = t('force_disconnect_reset');
    }
    if (els.btnSettings && state.offlineUpdateShown) {
        els.btnSettings.title = t('update_available');
    }
    if (els.statusText) {
        syncStatusTranslation(els.statusText.dataset.i18nKey);
    }
    updateThemeButton();
    updateCalcHint(els.settingCableModel?.value || state.settings?.cableModel || 'auto');
    updateSourceConversionSettingAvailability();
    applyActiveFamilyUiState({
        tiCapabilitiesKnown: state.connected
            && state.activeFamily === DEVICE_FAMILY_TI
            && Boolean(state.handle)
    });
}

function seedSettingsForm() {
    populateSelect(els.settingCableModel, CABLE_OPTIONS);
    els.settingCableModel.value = state.settings.cableModel;
    populateSelect(els.settingCalcModel, getCalcOptionsForCable(els.settingCableModel.value));
    els.settingCalcModel.value = state.settings.calcModel;
    els.settingTimeout.value = state.settings.cableTimeout;
    els.settingDelay.value = state.settings.cableDelay;
    populateSelect(els.settingLanguage, LANGUAGE_OPTIONS);
    els.settingLanguage.value = state.settings.language || 'auto';
    if (els.settingConvertScriptFiles) {
        els.settingConvertScriptFiles.checked = state.settings.convertScriptFiles !== false;
    }
    updateCalcHint(els.settingCableModel.value);
    updateSourceConversionSettingAvailability();
}

function openSettingsModal() {
    seedSettingsForm();

    els.settingsModal.classList.remove('hidden');
    els.settingsModal.setAttribute('aria-hidden', 'false');
}

function closeSettingsModal() {
    els.settingsModal.classList.add('hidden');
    els.settingsModal.setAttribute('aria-hidden', 'true');
}

function populateNewFolderParents() {
    if (!els.newFolderParent) {
        return;
    }
    const folders = isNspireActive()
        ? getDirlistFolders().sort((a, b) => a.localeCompare(b))
        : [];
    els.newFolderParent.innerHTML = '';
    const rootOption = document.createElement('option');
    rootOption.value = '';
    rootOption.textContent = t('root');
    els.newFolderParent.appendChild(rootOption);
    folders.forEach(folder => {
        const option = document.createElement('option');
        option.value = folder;
        option.textContent = folder;
        els.newFolderParent.appendChild(option);
    });
}

function openNewFolderModal() {
    if (!els.newFolderModal) {
        return;
    }
    populateNewFolderParents();
    if (els.newFolderName) {
        els.newFolderName.value = '';
    }
    els.newFolderModal.classList.remove('hidden');
    if (els.newFolderName) {
        els.newFolderName.focus();
    }
}

function closeNewFolderModal() {
    if (!els.newFolderModal) {
        return;
    }
    els.newFolderModal.classList.add('hidden');
}

function resetSettings() {
    const current = JSON.stringify(state.settings);
    const defaults = JSON.stringify(SETTINGS_DEFAULTS);
    if (current === defaults) {
        closeSettingsModal();
        log('Settings unchanged.');
        return;
    }
    state.settings = { ...SETTINGS_DEFAULTS };
    saveSettings();
    log('Settings reset to defaults. Reloading...');
    window.location.reload();
}

async function saveSettingsFromModal() {
    if (els.settingCableModel.value === CABLE_SILVERLINK && els.settingCalcModel.value === 'auto') {
        alert(t('alert_silverlink_choose_model'));
        return;
    }
    if (els.settingCableModel.value === CABLE_GRAYLINK && els.settingCalcModel.value === 'auto') {
        alert(t('alert_graylink_model_required'));
        return;
    }
    const nextSettings = {
        cableModel: els.settingCableModel.value,
        calcModel: els.settingCalcModel.value,
        cableTimeout: Number(els.settingTimeout.value || SETTINGS_DEFAULTS.cableTimeout),
        cableDelay: Number(els.settingDelay.value || SETTINGS_DEFAULTS.cableDelay),
        language: normalizeLanguageCode(els.settingLanguage.value) || 'auto',
        convertScriptFiles: els.settingConvertScriptFiles ? els.settingConvertScriptFiles.checked : SETTINGS_DEFAULTS.convertScriptFiles
    };
    if (JSON.stringify(state.settings) === JSON.stringify(nextSettings)) {
        closeSettingsModal();
        log('Settings unchanged.');
        return;
    }
    const languageOnlyChange = state.settings
        && state.settings.cableModel === nextSettings.cableModel
        && state.settings.calcModel === nextSettings.calcModel
        && Number(state.settings.cableTimeout) === Number(nextSettings.cableTimeout)
        && Number(state.settings.cableDelay) === Number(nextSettings.cableDelay)
        && state.settings.convertScriptFiles === nextSettings.convertScriptFiles
        && state.settings.language !== nextSettings.language;
    const conversionOnlyChange = state.settings
        && state.settings.cableModel === nextSettings.cableModel
        && state.settings.calcModel === nextSettings.calcModel
        && Number(state.settings.cableTimeout) === Number(nextSettings.cableTimeout)
        && Number(state.settings.cableDelay) === Number(nextSettings.cableDelay)
        && state.settings.language === nextSettings.language
        && state.settings.convertScriptFiles !== nextSettings.convertScriptFiles;
    state.settings = nextSettings;
    saveSettings();
    if (conversionOnlyChange) {
        updateFileInputAccept();
        closeSettingsModal();
        log('Source file conversion settings updated.');
        return;
    }
    if (languageOnlyChange) {
        try {
            await applyTranslations();
            seedSettingsForm();
            closeSettingsModal();
            log('Language updated.');
            return;
        } catch (err) {
            console.warn('[WebTILP] Failed to apply language without reload, falling back to page reload.', err);
            // fallthrough
        }
    }
    log('Settings saved. Reloading...');
    window.location.reload();
}

function log(message) {
    const timestamp = new Date().toLocaleTimeString();
    state.logLines.push(`[${timestamp}] ${message}`);
    if (state.logLines.length > MAX_LOG_LINES) {
        state.logLines.splice(0, state.logLines.length - MAX_LOG_LINES);
    }
    renderLog();
    els.log.scrollTop = els.log.scrollHeight;
    if (isErrorMessage(message)) {
        showToast(message, 'error');
    }
}

function escapeHtml(text) {
    return String(text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function renderLog() {
    if (!els.log) {
        return;
    }
    const lines = state.logLines.map(line => {
        const escaped = escapeHtml(line);
        return isErrorMessage(line) ? `<span class="log-error">${escaped}</span>` : escaped;
    });
    els.log.innerHTML = `${lines.join('<br>')}<br>`;
}

function logError(err, context) {
    if (err?.silent) {
        return;
    }
    if (err && err.name === 'NotFoundError') {
        return;
    }
    if (context) {
        console.error(`[WebTILP] ${context}`, err);
    } else {
        console.error('[WebTILP]', err);
    }
    let message = err?.message || err;
    if (typeof message === 'number' || (typeof message === 'string' && /^\d+$/.test(message))) {
        const code = Number(message);
        message = formatErrorResult(state.module, code);
    }
    log(`ERROR: ${message}`);
}

function clearActiveOperations(message) {
    state.operationEpoch += 1;
    state.nspireDirlistPreview = null;
    state.nspireLiveScreen = null;
    if (els.btnNspireLiveScreen) updateNspireLiveScreenControl();
    // Note: the per-module Asyncify call chain (getModuleCallState) is left
    // untouched on purpose: a suspended WASM call must never be raced by new
    // calls, even after a disconnect/cancel. Cancelled operations bail out via
    // the epoch check; the chain unblocks when the underlying call settles.
    document.querySelectorAll('.btn.loading').forEach(button => {
        setButtonLoading(button, false);
    });
    state.progressOps.clear();
    state.progressLabel = '';
    updateProgressIndicator();
    if (message) {
        log(message);
    }
}

function updateProgressIndicator() {
    if (!els.progressIndicator || !els.progressLabel) {
        return;
    }
    const active = state.progressOps.size > 0;
    els.progressIndicator.classList.toggle('hidden', !active);
    if (!active) {
        clearProgressDetails();
        return;
    }
    if (!state.progressLabel || !state.progressOps.has(state.progressLabel)) {
        state.progressLabel = Array.from(state.progressOps.keys()).pop() || 'Working...';
    }
    els.progressLabel.textContent = state.progressLabel;
    refreshProgressDetails();
}

function startProgress(label) {
    const text = (label || '').trim() || 'Working...';
    const count = state.progressOps.get(text) || 0;
    if (state.progressOps.size === 0 && state.module) {
        try {
            state.module.ccall('reset_progress_info', 'number', [], []);
        } catch (err) {
            console.warn('[WebTILP] Failed to reset progress info', err);
        }
    }
    state.progressOps.set(text, count + 1);
    state.progressLabel = text;
    updateProgressIndicator();
}

function stopProgress(label) {
    if (!label) {
        updateProgressIndicator();
        return;
    }
    const count = state.progressOps.get(label);
    if (!count) {
        return;
    }
    if (count === 1) {
        state.progressOps.delete(label);
    } else {
        state.progressOps.set(label, count - 1);
    }
    if (state.progressLabel === label) {
        state.progressLabel = Array.from(state.progressOps.keys()).pop() || '';
    }
    updateProgressIndicator();
}

function clearProgressDetails() {
    if (els.progressPercent) {
        els.progressPercent.textContent = '';
    }
    if (els.progressRate) {
        els.progressRate.textContent = '';
    }
    if (els.progressBarFill) {
        els.progressBarFill.classList.remove('determinate');
        els.progressBarFill.style.width = '';
    }
}

function formatRate(bytesPerMs) {
    if (!Number.isFinite(bytesPerMs) || bytesPerMs <= 0) {
        return '';
    }
    const bytesPerSec = bytesPerMs * 1000;
    const kb = bytesPerSec / 1024;
    if (kb < 1024) {
        return `${kb.toFixed(1)} KB/s`;
    }
    const mb = kb / 1024;
    return `${mb.toFixed(2)} MB/s`;
}

function refreshProgressDetails() {
    if (state?.activeFamily === 'sharp' || state.zeroBackend) {
        const progress = state.zeroBackend ? state.zeroProgress : state.sharpProgress;
        if (!els.progressBarFill) return;
        const percent = Number.isFinite(progress?.total) && progress.total > 0 && Number.isFinite(progress.completed)
            ? Math.max(0, Math.min(100, Math.floor(progress.completed / progress.total * 100))) : null;
        const value = percent === null ? '' : `${percent}%`;
        els.progressBarFill.classList.toggle('determinate', percent !== null);
        if (els.progressBarFill.style.width !== value) els.progressBarFill.style.width = value;
        if (els.progressPercent && els.progressPercent.textContent !== value) els.progressPercent.textContent = value;
        if (els.progressRate) els.progressRate.textContent = '';
        return;
    }

    if (!state.module || !els.progressBarFill) {
        return;
    }
    let infoText = '';
    try {
        infoText = state.module.ccall('get_progress_info_json', 'string', [], []);
    } catch (err) {
        return;
    }
    if (!infoText) {
        return;
    }
    let info;
    try {
        info = JSON.parse(infoText);
    } catch {
        return;
    }
    if (!info || typeof info !== 'object') {
        return;
    }

    const cnt = Number(info.cnt);
    const max = Number(info.max);
    const rate = Number(info.rate);
    // NavNet reports packet bytes, but the directory's entry count is unknown.
    const listingNspire = state.nspireDirlistPreview && state.progressLabel === t('loading_dirlist');
    if (!listingNspire && Number.isFinite(max) && max > 0 && Number.isFinite(cnt)) {
        const percent = Math.max(0, Math.min(100, Math.round((cnt / max) * 100)));
        els.progressBarFill.classList.add('determinate');
        els.progressBarFill.style.width = `${percent}%`;
        if (els.progressPercent) {
            els.progressPercent.textContent = `${percent}%`;
        }
    } else {
        els.progressBarFill.classList.remove('determinate');
        els.progressBarFill.style.width = '';
        if (els.progressPercent) {
            els.progressPercent.textContent = '';
        }
    }

    if (els.progressRate) {
        const formatted = formatRate(rate);
        els.progressRate.textContent = formatted || '';
    }
    if (info.text && typeof info.text === 'string' && info.text.trim()) {
        const text = info.text.trim();
        if (text && text !== state.progressLabel) {
            els.progressLabel.textContent = text;
        }
    }
}

function setButtonLoading(button, loading) {
    if (!button) {
        return;
    }
    if (loading) {
        button.dataset.prevDisabled = button.disabled ? '1' : '0';
        button.disabled = true;
        button.classList.add('loading');
        return;
    }
    button.classList.remove('loading');
    if (state.nspireLiveScreen) resumeNspireLiveScreen(state.nspireLiveScreen);
    if (button.classList.contains('disabled')) {
        button.disabled = true;
        return;
    }
    if (button.dataset.prevDisabled === '0') {
        button.disabled = false;
    }
    delete button.dataset.prevDisabled;
}

function formatBytes(value) {
    const units = ['B', 'KB', 'MB', 'GB'];
    let size = Number(value);
    let unitIndex = 0;
    while (size >= 1024 && unitIndex < units.length - 1) {
        size /= 1024;
        unitIndex += 1;
    }
    return `${size.toFixed(size < 10 && unitIndex > 0 ? 2 : 1)}${units[unitIndex]}`;
}

function formatMemoryValue(value) {
    if (value === null || value === undefined || value === 0xffffffff) {
        return { display: '?', raw: '?' };
    }
    return { display: formatBytes(value), raw: `${value}B` };
}

function setStatus(text, active) {
    syncStatusTranslation(text);
    els.statusDot.classList.toggle('is-active', Boolean(active));
}

function setConnected(connected) {
    state.connected = connected;
    if (els.btnNspireLiveScreen) updateNspireLiveScreenControl();
    if (els.btnNuke) {
        els.btnNuke.classList.toggle('hidden', !connected || Boolean(state.casioFlashDrive));
    }
    if (state.casioFlashDrive) els.btnConnect?.classList.remove('hidden');
    setIconLabel(els.btnConnect, 'zap', t(state.casioFlashDrive ? 'casio_flash_close' : 'connect_calculator'), '🔌');
    if (els.splashScreen && els.mainContent) {
        els.splashScreen.classList.toggle('hidden', connected);
        els.mainContent.classList.toggle('hidden', !connected);
    }
    if (!connected) {
        updateTransportSplashState();
    }
}

function updateTransportSplashState() {
    const webUsbReady = hasWebUsbTransport();
    const evoSerialReady = hasEvoWebSerialTransport();
    const hpWebHidReady = hasHPPrimeWebHidTransport();
    const supported = hasAnySupportedTransport();
    const primaryReady = webUsbReady || evoSerialReady || hpWebHidReady;
    setTextContent(document.getElementById('splashText'), t('welcome_text'));
    if (els.splashWebUsbWarning) {
        els.splashWebUsbWarning.classList.toggle('hidden', primaryReady);
        if (!primaryReady) {
            setTextContent(
                document.getElementById('splashWebUsbWarningTitle'),
                evoSerialReady ? t('webserial_only_title') : t('webusb_unavailable_title')
            );
            setTextContent(
                document.getElementById('splashWebUsbWarningText'),
                evoSerialReady ? t('webserial_only_text') : t('webusb_unavailable_text')
            );
        }
    }
    if (els.btnSplashConnect) {
        els.btnSplashConnect.classList.toggle('hidden', !supported);
    }
    els.btnCasioFlash?.classList.toggle('hidden', typeof window.showDirectoryPicker !== 'function');
    if (els.btnConnect) {
        els.btnConnect.classList.toggle('hidden', !supported);
    }
    if (els.btnSettings) {
        els.btnSettings.classList.toggle('hidden', !hasAnySupportedTransport());
    }
}

function isWindowsPlatform() {
    const platform = navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || '';
    return /win/i.test(String(platform));
}

function isLinuxPlatform() {
    const platform = navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || '';
    return /linux/i.test(String(platform));
}

function resetToSplashState() {
    clearActiveOperations();
    state.handle = 0;
    state.activeFamily = DEVICE_FAMILY_TI;
    state.numWorksBackend = null;
    state.cableOpen = false;
    state.authorizedDevice = null;
    state.pendingEvoUsbDevice = null;
    state.pendingZeroUsbDevice = null;
    state.pendingHPUsbDevice = null;
    state.connectInProgress = false;
    state.handlePromise = null;
    state.needsReauthorize = false;
    state.silentReconnectInProgress = false;
    clearDeviceData();
    applyActiveFamilyUiState();
    setConnected(false);
    if (!self.isSecureContext) {
        setStatus('status_insecure_context', false);
    } else if (hasWebUsbTransport() || hasHPPrimeWebHidTransport()) {
        setStatus('idle', false);
    } else if (hasEvoWebSerialTransport()) {
        setStatus('status_webserial_only', false);
    } else {
        setStatus('status_webusb_unsupported', false);
    }
}

function openConnectionHelpModal(title, html) {
    if (!els.connectionHelpModal || !els.connectionHelpBody) {
        alert(`${title}\n\n${html.replace(/<[^>]+>/g, '')}`);
        return;
    }
    if (els.connectionHelpTitle) {
        els.connectionHelpTitle.textContent = title;
    }
    els.connectionHelpBody.innerHTML = html;
    els.connectionHelpModal.classList.remove('hidden');
    els.connectionHelpModal.setAttribute('aria-hidden', 'false');
}

function closeConnectionHelpModal() {
    if (!els.connectionHelpModal) {
        return;
    }
    els.connectionHelpModal.classList.add('hidden');
    els.connectionHelpModal.setAttribute('aria-hidden', 'true');
}

function showCableOpenHelp(result) {
    const code = Number(result);
    const closeAppsReminder = '<p>Before trying again, close any other WebTILP pages, browser tabs, TI tools, terminal sessions, or other apps that may already be using the calculator or cable.</p>';

    const cdcPort = isSerialDevice(state.authorizedDevice) && state.authorizedDevice.serialPort;
    if (cdcPort?.device) {
        const detail = cdcPort.lastOpenError?.message;
        openConnectionHelpModal('Evo USB serial connection failed', `
            <p>WebTILP selected the Evo through WebUSB, but could not open its USB CDC serial interfaces.</p>
            ${detail ? `<p>${escapeHtml(detail)}</p>` : ''}
            ${closeAppsReminder}
            <p>Unplug and reconnect the Evo, then try again. The browser and phone firmware must allow access to its USB interfaces.</p>
        `);
        return;
    }

    if (isLinuxPlatform() && code === 58) {
        openConnectionHelpModal('Linux serial permission needed', `
            <p>WebTILP can see the TI-83/84 Evo, but Linux refused to open its serial device.</p>
            <ol>
                <li>Add your user to the serial device group: <code>sudo usermod -a -G dialout $USER</code></li>
                <li>Fully log out and log back in, or reboot. Restarting the browser alone is not enough.</li>
                <li>Unplug and replug the calculator, then try connecting again.</li>
            </ol>
            <p>Some distributions use another serial group such as <code>uucp</code> or <code>lock</code>; check the group on <code>/dev/ttyACM0</code> if <code>dialout</code> is not used.</p>
            ${closeAppsReminder}
        `);
        return;
    }

    if (isWindowsPlatform() && code === 37) {
        if (is84pFamilyActive() || isTI89TActive()) {
            openConnectionHelpModal('Install the latest TI Connect™ CE version', `
                <p>
                Your browser isn't able to talk to the calculator. Install the latest TI Connect™ CE version, then try again.
                ${isTI89TActive() ? '<br><i>(Yes, even for the TI-89 Titanium: its included driver will make it work.</i>' : ''}
                </p>
                <ol>
                    <li>Download and install <a href="https://education.ti.com/en/software/details/en/13312f7cec074a2dafd7ee5646129839/swticonnectcesoftwareforwindows" target="_blank" rel="noopener noreferrer">TI Connect™ CE v6.1</a> or later.</li>
                    <li>Don't launch TI Connect™ CE (if you did, quit it)</li>
                    <li>Unplug and replug the calculator</li>
                    <li>Try connecting again here (refresh this page if needed)</li>
                </ol>
                ${closeAppsReminder}
            `);
            return;
        }
        openConnectionHelpModal('Install the WinUSB driver with Zadig', `
            <p>Your browser isn't able to talk to the calculator. Install the WinUSB driver for the calculator/cable, then try again.</p>
            <ol>
                <li>Download and run <a href="https://zadig.akeo.ie/" target="_blank" rel="noopener noreferrer">Zadig</a>.</li>
                <li>In Zadig, choose <strong>Options</strong> &gt; <strong>List All Devices</strong>.</li>
                <li>Select the TI calculator or SilverLink cable. Be careful not to select your keyboard, mouse, or USB hub.</li>
                <li>Choose <strong>WinUSB</strong> as the target driver.</li>
                <li>Click <strong>Replace Driver</strong> or <strong>Install Driver</strong>.</li>
                <li>Unplug and replug the calculator</li>
                <li>Try connecting again here (refresh this page if needed)</li>
            </ol>
            ${closeAppsReminder}
        `);
    }
}

function isTI89TActive() {
    const pid = state.authorizedDevice?.productId;
    return typeof pid === 'number' && pid === 0xE004;
}

function isNspireActive() {
    const pid = state.authorizedDevice?.productId;
    return typeof pid === 'number' && NSPIRE_PIDS.has(pid);
}

function getVariableReceiveTimeout(entry) {
    // The OS builds this archive before sending its size or any progress.
    return isNspireActive() && !entry.folder && Number(entry.type) === 0
        && (entry.filename || entry.name) === 'NspireLogs.zip'
        ? 125000 : PROGRESS_IDLE_TIMEOUT_MS;
}

function isHPPrimeActive() {
    return state.activeFamily === DEVICE_FAMILY_HP_PRIME;
}

function isHPLegacyActive() {
    return state.activeFamily === DEVICE_FAMILY_HP_LEGACY;
}

function isNumWorksActive() {
    return state.activeFamily === DEVICE_FAMILY_NUMWORKS;
}

function buildFileInputAccept(extensions) {
    // HTML matching is case-insensitive, but some native pickers use literal
    // patterns. Include mixed case too (TI files commonly use e.g. .8Xp).
    const specifiers = new Set();
    for (const extension of extensions) {
        const ext = String(extension).replace(/^\./, '').toLowerCase();
        if (!/^[a-z0-9]+$/i.test(ext)) continue;
        let variants = ['.'];
        for (const char of ext) {
            const cases = char === char.toUpperCase() ? [char] : [char, char.toUpperCase()];
            variants = variants.flatMap(prefix => cases.map(letter => prefix + letter));
        }
        variants.forEach(variant => specifiers.add(variant));
    }
    return Array.from(specifiers).join(',');
}

function updateFileInputAccept() {
    if (!els.fileInput) return;
    let extensions = [];
    const selectedSharpProfile = String(state.settings?.calcModel).startsWith('sharp-')
        ? getSharpModelProfile() : {family: 'celk4'};
    if (state?.activeFamily === 'sharp' || selectedSharpProfile.family === 'celk1') {
        const capabilities = getSharpCapabilities();
        const profile = state.sharpBackend?.profile || getSharpModelProfile(state.sharpBackend?.model || state.settings?.calcModel);
        els.fileInput.disabled = !capabilities.send;
        if (!capabilities.send) { els.fileInput.accept = ''; return; }
        extensions = profile.family === 'celk1' ? Array.from(profile.nativeExtensions || [])
            : ['g4p', 'g4e', 'g4s', 'g4y', 'g4m', 'g4i', 'g4d', 'g4l', 'g4n', 'g4v', 'g4z', 'g4w', 'g4t', 'g4b', 'g4g'];
        if (capabilities.sendOs) extensions.push('bin');
        if (capabilities.sourceConversion && state.settings?.convertScriptFiles !== false) extensions.push('bas', 'txt', 'png', 'jpg', 'jpeg', 'bmp', 'gif', 'webp');
    } else if (isHPPrimeActive()) {
        extensions = Array.from(HP_PRIME_UPLOAD_EXTENSIONS);
    } else if (isNumWorksActive()) {
        extensions = ['py'];
    } else if (!state.zeroBackend) {
        const modelId = getActiveCalcModelId() || Number(state.settings?.calcModel) || 0;
        try {
            const getExtensions = model => (state.module?.ccall(
                'get_file_extensions', 'string', ['number'], [model]) || '').split(',').filter(Boolean);
            extensions = getExtensions(modelId);
            if (extensions.length) {
                if (state.settings?.convertScriptFiles !== false) {
                    if (getPythonConversionKind(modelId) !== PYTHON_CONVERSION_NONE) extensions.push('py', 'mpy');
                    if (NSPIRE_LUA_CALC_MODELS.has(modelId)) extensions.push('lua');
                }
                if (EVO_PYTHON_CALC_MODELS.has(modelId)) {
                    // Evo also accepts legacy variables through TIVarsLib conversion.
                    for (const sourceModel of [2, 3, 4, 18]) {
                        extensions.push(...getExtensions(sourceModel)
                            .filter(ext => isLegacyTivarsConversionCandidate(`file.${ext}`)));
                    }
                }
                if (modelId === 19 || modelId === 20) extensions.push('b83', 'b84');
            }
        } catch (err) {
            console.warn('[WebTILP] Failed to query file-picker extensions', err);
            extensions = [];
        }
    }
    // Leave an unknown target unrestricted until identification succeeds.
    els.fileInput.accept = buildFileInputAccept(extensions);
}

function isCasioActive() {
    return state.activeFamily === DEVICE_FAMILY_CASIO;
}

function resetFamilySpecificUiText(clearActionTitles = true) {
    els.btnReceiveVars?.classList.add('hidden');
    document.getElementById('dropzone')?.removeAttribute?.('aria-disabled');
    setTextContent(document.getElementById('dropzoneTitle'), t('dropzone_title'));
    setTextContent(document.getElementById('dropzoneSubtitle'), t('dropzone_subtitle'));
    setTextContent(document.getElementById('panelVarsTitle'), t('calculator_variables'));
    if (clearActionTitles) {
        [els.btnIsReady, els.btnSyncClock, els.btnReceiveBackup,
            els.btnRefreshDirlist, els.btnNewFolder, els.btnDeleteSelected,
            els.btnScreenshot, els.btnReceiveOs, els.btnDownloadOsPartial,
            els.btnDumpRom, els.btnLeaveExam].forEach(button => {
            if (button) {
                button.title = '';
            }
        });
    }
}

function setTiUiState(capabilitiesKnown = false) {
    resetFamilySpecificUiText(!capabilitiesKnown);
    if (els.fileInput) {
        els.fileInput.disabled = false;
        updateFileInputAccept();
    }
    updateSendFilesButtonState();
    if (capabilitiesKnown) {
        els.btnReceiveVars?.classList.toggle('hidden', !hasManualVariableLink(getActiveCalcModelId()));
        // updateCapabilities() already resolved the key controls and the
        // per-feature button states for this calculator. Leave them alone, so
        // that a translation refresh cannot hide the keys panel or drop the
        // keymap datalist of a connected calculator.
        updateSelectionActionButtons();
        return;
    }
    updateKeyControlsState(false);
    if (els.keyCodeInput) {
        els.keyCodeInput.removeAttribute('list');
    }
    clearKeyMapDataList();
    [els.btnSyncClock, els.btnNewFolder, els.btnDeleteSelected,
        els.btnReceiveBackup, els.btnRefreshDirlist, els.btnScreenshot].forEach(button => {
        if (button) {
            button.disabled = true;
            button.classList.add('disabled');
        }
    });
    [els.btnIsReady, els.btnReceiveOs, els.btnDownloadOsPartial,
        els.btnDumpRom, els.btnLeaveExam].forEach(button => button?.classList.add('hidden'));
}

function setHPPrimeUiState() {
    updateKeyControlsState(true);
    if (els.keyCodeInput) {
        els.keyCodeInput.removeAttribute('list');
    }
    clearKeyMapDataList();
    populateKeyMapDataList(KEYMAP_CONFIG_HP_PRIME.listId,
        KEYMAP_CONFIG_HP_PRIME.entries);
    els.keyCodeInput?.setAttribute('list', KEYMAP_CONFIG_HP_PRIME.listId);
    if (els.fileInput) {
        els.fileInput.disabled = false;
        updateFileInputAccept();
    }
    updateSendFilesButtonState();
    [els.btnSyncClock, els.btnNewFolder, els.btnDeleteSelected].forEach(button => {
        if (button) {
            button.disabled = true;
            button.classList.add('disabled');
            button.title = '';
        }
    });
    if (els.btnScreenshot) {
        els.btnScreenshot.disabled = false;
        els.btnScreenshot.classList.remove('disabled');
        els.btnScreenshot.title = '';
    }
    els.btnIsReady?.classList.add('hidden');
    els.btnReceiveOs?.classList.add('hidden');
    els.btnDownloadOsPartial?.classList.add('hidden');
    els.btnDumpRom?.classList.add('hidden');
    els.btnLeaveExam?.classList.add('hidden');
    if (els.btnReceiveBackup) {
        els.btnReceiveBackup.disabled = false;
        els.btnReceiveBackup.classList.remove('disabled');
        els.btnReceiveBackup.title = t('hp_prime_backup_tooltip');
    }
    if (els.btnRefreshDirlist) {
        els.btnRefreshDirlist.disabled = false;
        els.btnRefreshDirlist.classList.remove('disabled');
        els.btnRefreshDirlist.title = t('hp_prime_refresh_tooltip');
    }
    setTextContent(document.getElementById('dropzoneTitle'), t('hp_prime_dropzone_title'));
    setTextContent(document.getElementById('dropzoneSubtitle'), t('hp_prime_dropzone_subtitle'));
    setTextContent(document.getElementById('panelVarsTitle'), t('hp_prime_files_title'));
    updateSelectionActionButtons();
}

function setHPLegacyUiState() {
    const kermitAvailable = state.hpLegacyKermitEnabled;
    updateKeyControlsState(false);
    if (els.keyCodeInput) els.keyCodeInput.removeAttribute('list');
    clearKeyMapDataList();
    if (els.fileInput) {
        els.fileInput.disabled = !kermitAvailable;
        els.fileInput.accept = '';
    }
    [els.btnSyncClock, els.btnNewFolder, els.btnDeleteSelected,
        els.btnReceiveBackup].forEach(button => {
        if (!button) return;
        button.disabled = true;
        button.classList.add('disabled');
        button.title = t('hp_legacy_feature_unavailable');
    });
    if (els.btnScreenshot) {
        els.btnScreenshot.disabled = !kermitAvailable;
        els.btnScreenshot.classList.toggle('disabled', !kermitAvailable);
        els.btnScreenshot.title = kermitAvailable
            ? '' : t('hp_legacy_kermit_not_selected');
    }
    if (els.btnRefreshDirlist) {
        els.btnRefreshDirlist.disabled = !kermitAvailable;
        els.btnRefreshDirlist.classList.toggle('disabled', !kermitAvailable);
        els.btnRefreshDirlist.title = kermitAvailable
            ? t('hp_legacy_refresh_tooltip') : t('hp_legacy_kermit_not_selected');
    }
    els.btnIsReady?.classList.add('hidden');
    els.btnReceiveOs?.classList.add('hidden');
    els.btnDownloadOsPartial?.classList.add('hidden');
    els.btnDumpRom?.classList.add('hidden');
    els.btnLeaveExam?.classList.add('hidden');
    setTextContent(document.getElementById('dropzoneTitle'), t('hp_legacy_dropzone_title'));
    setTextContent(document.getElementById('dropzoneSubtitle'), kermitAvailable
        ? t('hp_legacy_dropzone_subtitle') : t('hp_legacy_xmodem_only_hint'));
    setTextContent(document.getElementById('panelVarsTitle'), t('hp_legacy_files_title'));
    updateSendFilesButtonState();
    updateSelectionActionButtons();
}

function setNumWorksUiState() {
    updateKeyControlsState(false);
    if (els.keyCodeInput) {
        els.keyCodeInput.removeAttribute('list');
    }
    clearKeyMapDataList();
    if (els.fileInput) {
        els.fileInput.disabled = false;
        updateFileInputAccept();
    }
    updateSendFilesButtonState();
    [els.btnSyncClock, els.btnNewFolder].forEach(button => {
        if (button) {
            button.disabled = true;
            button.classList.add('disabled');
            button.title = '';
        }
    });
    if (els.btnScreenshot) {
        els.btnScreenshot.disabled = true;
        els.btnScreenshot.classList.add('disabled');
        els.btnScreenshot.title = t('numworks_screenshot_unavailable');
    }
    els.btnIsReady?.classList.add('hidden');
    els.btnReceiveOs?.classList.add('hidden');
    els.btnDownloadOsPartial?.classList.add('hidden');
    els.btnDumpRom?.classList.add('hidden');
    els.btnLeaveExam?.classList.add('hidden');
    if (els.btnReceiveBackup) {
        els.btnReceiveBackup.disabled = false;
        els.btnReceiveBackup.classList.remove('disabled');
        els.btnReceiveBackup.title = t('numworks_backup_tooltip');
    }
    if (els.btnRefreshDirlist) {
        els.btnRefreshDirlist.disabled = false;
        els.btnRefreshDirlist.classList.remove('disabled');
        els.btnRefreshDirlist.title = t('numworks_refresh_tooltip');
    }
    setTextContent(document.getElementById('dropzoneTitle'), t('numworks_dropzone_title'));
    setTextContent(document.getElementById('dropzoneSubtitle'),
        t('numworks_dropzone_subtitle'));
    setTextContent(document.getElementById('panelVarsTitle'), t('numworks_scripts_title'));
    updateSelectionActionButtons();
}

function setZeroUiState() {
    setTiUiState();
    if (els.btnRefreshDirlist) {
        els.btnRefreshDirlist.disabled = false;
        els.btnRefreshDirlist.classList.remove('disabled');
    }
    // setTiUiState disables deletion while initializing a TI session.
    updateSelectionActionButtons();
    setTextContent(document.getElementById('dropzoneTitle'), t('dropzone_title'));
    setTextContent(document.getElementById('dropzoneSubtitle'), t('zero_drop_hint'));
    setTextContent(document.getElementById('panelVarsTitle'), t('zero_files'));
    els.btnBackupDirlist?.classList.toggle('hidden', Boolean(state.zeroVariableSnapshot));
    setTextContent(els.backupDirlistNote, t('zero_variable_snapshot'));
    els.backupDirlistNote?.classList.toggle('hidden', !state.zeroVariableSnapshot?.length);
}

function setCasioUiState() {
    const storageAvailable = state.casioStorageSupported;
    const flashMode = Boolean(state.casioFlashDrive);
    updateKeyControlsState(false);
    if (els.keyCodeInput) {
        els.keyCodeInput.removeAttribute('list');
    }
    clearKeyMapDataList();
    if (els.fileInput) {
        els.fileInput.disabled = !storageAvailable;
        els.fileInput.accept = '';
    }
    updateSendFilesButtonState();
    [els.btnSyncClock, els.btnNewFolder, els.btnReceiveBackup].forEach(button => {
        if (button) {
            button.disabled = true;
            button.classList.add('disabled');
            button.title = t(flashMode ? 'casio_flash_feature_unavailable' : 'casio_feature_unavailable');
        }
    });
    if (els.btnRefreshDirlist) {
        els.btnRefreshDirlist.disabled = !storageAvailable;
        els.btnRefreshDirlist.classList.toggle('disabled', !storageAvailable);
        els.btnRefreshDirlist.title = t(flashMode ? 'refresh_list'
            : storageAvailable ? 'casio_refresh_tooltip' : 'casio_storage_protocol_unavailable');
    }
    if (els.btnScreenshot) {
        els.btnScreenshot.disabled = true;
        els.btnScreenshot.classList.add('disabled');
        els.btnScreenshot.title = t('casio_screenshot_unavailable');
    }
    els.btnIsReady?.classList.add('hidden');
    els.btnReceiveOs?.classList.add('hidden');
    els.btnDownloadOsPartial?.classList.add('hidden');
    els.btnDumpRom?.classList.add('hidden');
    els.btnLeaveExam?.classList.add('hidden');
    setTextContent(document.getElementById('dropzoneTitle'), t('casio_dropzone_title'));
    setTextContent(document.getElementById('dropzoneSubtitle'),
        flashMode ? t('casio_flash_transfer_hint')
            : storageAvailable ? t('casio_dropzone_subtitle')
            : t('casio_storage_protocol_unavailable'));
    setTextContent(document.getElementById('panelVarsTitle'), t('casio_files_title'));
    updateSelectionActionButtons();
}

function updateDeviceInfoCapability(tiCapabilitiesKnown = false) {
    const unsupported = tiCapabilitiesKnown && state.activeFamily === DEVICE_FAMILY_TI
        && (state.features & FEATURE_FLAGS.OPS_VERSION) === 0;
    if (els.deviceInfoNote) {
        els.deviceInfoNote.textContent = t('device_info_unsupported');
        els.deviceInfoNote.classList.toggle('hidden', !unsupported);
    }
    if (els.btnGetInfo) {
        els.btnGetInfo.classList.toggle('disabled', unsupported);
        els.btnGetInfo.disabled = unsupported || els.btnGetInfo.classList.contains('loading');
        els.btnGetInfo.title = unsupported ? t('device_info_unsupported') : '';
    }
    return unsupported;
}

function applyActiveFamilyUiState(options = {}) {
    updateDeviceInfoCapability(Boolean(options.tiCapabilitiesKnown));
    if (els.btnNspireLiveScreen) updateNspireLiveScreenControl();
    els.btnSharpRecoverOs?.classList.toggle('hidden', state.activeFamily !== DEVICE_FAMILY_SHARP || !getSharpCapabilities().sendOs);
    document.getElementById('screenshotPanel')?.classList.toggle('hidden', Boolean(state.casioFlashDrive) || state.zeroBackend);
    document.getElementById('zeroFirmwareUpdater')?.classList.toggle('hidden', !state.zeroBackend);
    if (!options.tiCapabilitiesKnown) {
        els.btnSyncClock?.classList.add('hidden');
        els.varsPanel?.classList.remove('hidden');
        els.btnBackupDirlist?.classList.add('hidden');
        els.backupDirlistNote?.classList.add('hidden');
    }
    const appFolderButton = document.getElementById('btnChooseHPAppFolder');
    if (appFolderButton) {
        appFolderButton.classList.toggle('hidden', !isHPPrimeActive());
        appFolderButton.textContent = t('hp_prime_choose_app_folder');
    }
    if (state?.activeFamily === 'sharp') {
        setSharpUiState();
    } else if (isHPPrimeActive()) {
        setHPPrimeUiState();
    } else if (isHPLegacyActive()) {
        setHPLegacyUiState();
    } else if (isNumWorksActive()) {
        setNumWorksUiState();
    } else if (state.zeroBackend) {
        setZeroUiState();
    } else if (isCasioActive()) {
        setCasioUiState();
    } else {
        setTiUiState(Boolean(options.tiCapabilitiesKnown));
    }
}

function is84pFamilyActive() {
    const pid = state.authorizedDevice?.productId;
    return typeof pid === 'number' && TI84P_FAMILY_PIDS.has(pid);
}

function getActiveKeyMapConfig() {
    if (isHPPrimeActive()) {
        return KEYMAP_CONFIG_HP_PRIME;
    }
    if (isHPLegacyActive() || isNumWorksActive() || isCasioActive() || state.zeroBackend) {
        return null;
    }
    if (isNspireActive()) {
        return KEYMAP_CONFIG_NSP;
    }
    if (is84pFamilyActive()) {
        return KEYMAP_CONFIG_8X;
    }
    if (isTI89TActive()) {
        return KEYMAP_CONFIG_89;
    }
    const calcSetting = state.settings?.calcModel ?? 'auto';
    const model = calcSetting === 'auto' ? getActiveCalcModelId() : Number(calcSetting);
    return KEYMAP_BY_MODEL.get(model) || null;
}

function getFlashOsExtensionFromModule(module) {
    if (!module) {
        return null;
    }
    try {
        return module.ccall('get_flash_os_ext', 'string', ['number'], [0]);
    } catch (err) {
        console.warn('[WebTILP] Failed to query flash OS extension', err);
        return null;
    }
}

const EVO_OS_MODEL_BY_EXTENSION = new Map([
    ['84b2', 'TI-84 Evo'],
    ['84pk2', 'TI-84 Evo'],
    ['83b2', 'TI-83 Evo'],
    ['83pk2', 'TI-83 Evo'],
    ['84tb2', 'TI-84 Evo-T'],
    ['84tpk2', 'TI-84 Evo-T']
]);

function getEvoOsModelFromExtension(extension) {
    return EVO_OS_MODEL_BY_EXTENSION.get(String(extension || '').toLowerCase()) || null;
}

function getEvoOsModelFromFileName(fileName) {
    const match = String(fileName || '').match(/\.([^.]+)$/);
    return getEvoOsModelFromExtension(match?.[1]);
}

function confirmEvoOsModelMismatch(item, module) {
    if (item?.fileClass !== 'os') {
        return true;
    }
    const sourceModel = getEvoOsModelFromFileName(item.file?.name);
    const targetModel = getEvoOsModelFromExtension(getFlashOsExtensionFromModule(module));
    if (!sourceModel || !targetModel || sourceModel === targetModel) {
        return true;
    }
    return confirm(tFormat('confirm_cross_model_evo_os', {
        file: item.file?.name || 'OS file',
        source: sourceModel,
        target: targetModel
    }));
}

function ensureSupportedTransport() {
    if (!self.isSecureContext) {
        throw new Error(t('transport_secure_context_error'));
    }
    if (!navigator.usb && !navigator.serial && !navigator.hid) {
        throw new Error(t('transport_unavailable_error'));
    }
}

async function initModule() {
    ensureSupportedTransport();
    if (!window.crossOriginIsolated) {
        throw new Error('WebTILP could not enable browser isolation. Allow service workers and reload the page.');
    }
    if (state.module) {
        return state.module;
    }
    setStatus('status_loading_module', false);
    const touchProgress = () => {
        state.lastProgressTs = Date.now();
    };
    state.module = await TILibsModule(makeModulePrintHandlers(touchProgress));
    if (!state.progressHooked) {
        state.module.__progressTick = touchProgress;
        if (state.progressTickPtr === null || state.progressTickPtr === undefined) {
            try {
                state.progressTickPtr = state.module._get_progress_tick_ptr();
            } catch (err) {
                console.warn('[WebTILP] progress tick unavailable', err);
            }
        }
        state.progressHooked = true;
    }
    await ccallAsync(state.module, 'init', 'number', [], []);
    applySettingsToModule();
    log('WASM module initialized.');
    setStatus('status_module_ready', true);
    return state.module;
}

async function authorizeDevice(forcePrompt = false, selectedUsbDevice = null) {
    const module = await initModule();
    const mustPrompt = forcePrompt || state.needsReauthorize;
    const selectedCalcModel = String(state.settings?.calcModel ?? '');
    const selectedCableModel = String(state.settings?.cableModel ?? 'auto');
    const wantsGrayLink = selectedCableModel === CABLE_GRAYLINK;
    const wantsEvoSerial = selectedCalcModel === '48' || selectedCalcModel === '49' || selectedCalcModel === '50';
    if (wantsGrayLink) {
        if (!ensureGrayLinkModelSelected()) {
            const modelError = new Error('GrayLink requires a calculator model selection.');
            modelError.silent = true;
            throw modelError;
        }
        let device = !mustPrompt && isGrayLinkSerialDevice(state.authorizedDevice)
            ? state.authorizedDevice
            : null;
        if (!device) {
            device = await requestGrayLinkSerialDevice();
        }
        if (!device) {
            const cancelError = new Error('No GrayLink serial port selected.');
            cancelError.silent = true;
            throw cancelError;
        }
        bindSerialPortToModule(module, device);
        state.authorizedDevice = device;
        state.deviceModelName = device.productName || state.deviceModelName;
        updateDeviceModelDisplay();
        if (state.needsReauthorize) {
            state.needsReauthorize = false;
            state.silentReconnectInProgress = false;
            setStatus('status_connected', true);
        }
        return device;
    }
    if (selectedUsbDevice) {
        if (getWebUsbDeviceFamily(selectedUsbDevice) !== DEVICE_FAMILY_TI) {
            throw new Error('The selected WebUSB device is not a supported TI calculator.');
        }
        const device = await requestEvoSerialForUsbDevice(selectedUsbDevice);
        if (!device) {
            const cancelError = new Error('TI-83/84 Evo serial port authorization is required.');
            cancelError.silent = true;
            throw cancelError;
        }
        if (isSerialDevice(device)) {
            bindSerialPortToModule(module, device);
        }
        state.authorizedDevice = device;
        if (!hasSilverlinkConnected()) {
            state.deviceModelName = device.productName || state.deviceModelName;
        }
        updateDeviceModelDisplay();
        return device;
    }
    // Operations on an established session must keep the explicit choice.
    // Re-enumerating here used to silently replace it with devices[0].
    if (!mustPrompt && state.authorizedDevice && (state.connected || state.cableOpen || state.handle)) {
        return state.authorizedDevice;
    }
    if (!navigator.usb) {
        let device = null;
        if (!mustPrompt) {
            device = await getAuthorizedEvoSerialDevice();
        }
        if (!device) {
            device = await requestTIEvoSerialDevice();
        }
        if (!device) {
            const cancelError = new Error('No TI-83/84 Evo serial device selected.');
            cancelError.silent = true;
            throw cancelError;
        }
        bindSerialPortToModule(module, device);
        state.authorizedDevice = device;
        state.deviceModelName = device.productName || state.deviceModelName;
        updateDeviceModelDisplay();
        if (state.needsReauthorize) {
            state.needsReauthorize = false;
            state.silentReconnectInProgress = false;
            setStatus('status_connected', true);
        }
        return device;
    }
    if (!mustPrompt && getAuthorizedDevices) {
        const devices = await getAuthorizedDevices();
        if (devices && devices.length) {
            const selected = state.authorizedDevice?.usbDevice || state.authorizedDevice;
            const candidates = wantsEvoSerial ? devices.filter(isEvoUsbDevice) : devices;
            const usbDevice = devices.find(device => deviceMatches(selected, device))
                || (!selected && candidates.length === 1 ? candidates[0] : null);
            if (!usbDevice) {
                // Ambiguous permission inventory: use the browser's existing
                // calculator chooser rather than picking the first entry.
                return authorizeDevice(true);
            }
            const device = isEvoUsbDevice(usbDevice)
                ? await getAuthorizedEvoSerialDevice(usbDevice)
                : usbDevice;
            if (!device) {
                const cancelError = new Error('TI-83/84 Evo serial port authorization is required.');
                cancelError.silent = true;
                throw cancelError;
            }
            if (!deviceMatches(state.authorizedDevice, device)) {
                log(`Using authorized device: ${device.productName || 'Unknown'}`);
            }
            state.authorizedDevice = device;
            if (!hasSilverlinkConnected()) {
                state.deviceModelName = device.productName || state.deviceModelName;
            }
            updateDeviceModelDisplay();
            return device;
        }
    }
    let device = await requestTICalculatorDevice();
    device = await requestEvoSerialForUsbDevice(device);
    if (!device) {
        const cancelError = new Error('No device selected.');
        cancelError.silent = true;
        throw cancelError;
    }
    state.authorizedDevice = device;
    if (!hasSilverlinkConnected()) {
        state.deviceModelName = device?.productName || state.deviceModelName;
    }
    updateDeviceModelDisplay();
    if (state.needsReauthorize) {
        state.needsReauthorize = false;
        state.silentReconnectInProgress = false;
        setStatus('status_connected', true);
    }
    return device;
}

async function authorizeHPPrimeDevice(forcePrompt = false, discoveryUsbDevice = null) {
    let device = !forcePrompt && isHPPrimeDevice(state.authorizedDevice)
        && (!discoveryUsbDevice || state.authorizedDevice.productId === discoveryUsbDevice.productId)
        ? state.authorizedDevice
        : null;
    if (!device && !forcePrompt) {
        const devices = await getAuthorizedHPPrimeDevices(discoveryUsbDevice);
        device = devices.length === 1 ? devices[0] : null;
        if (devices.length > 1) device = await requestHPPrimeDevice(discoveryUsbDevice);
    }
    if (!device && forcePrompt) {
        device = await requestHPPrimeDevice(discoveryUsbDevice);
    }
    if (!device) {
        const cancelError = new Error(t('hp_prime_no_device_selected'));
        cancelError.silent = true;
        throw cancelError;
    }
    state.authorizedDevice = device;
    return device;
}

async function authorizeCasioDevice(forcePrompt = false, selectedUsbDevice = null) {
    let device = selectedUsbDevice;
    if (device && !isCasioDevice(device)) {
        throw new Error(t('casio_unsupported_usb_device'));
    }
    if (!device && !forcePrompt && isCasioDevice(state.authorizedDevice)) {
        device = state.authorizedDevice;
    }
    if (!device && !forcePrompt && navigator.usb) {
        const devices = await navigator.usb.getDevices();
        device = devices.find(isCasioDevice) || null;
    }
    if (!device && forcePrompt) {
        if (!navigator.usb || !self.isSecureContext) {
            throw new Error(t('casio_webusb_required'));
        }
        try {
            device = await navigator.usb.requestDevice({
                filters: [{
                    vendorId: CASIO_VENDOR_ID,
                    productId: CASIO_SERIAL_PRODUCT_ID
                }]
            });
        } catch (error) {
            if (error?.name !== 'NotFoundError') {
                throw error;
            }
        }
    }
    if (!device) {
        const cancelError = new Error(t('casio_no_device_selected'));
        cancelError.silent = true;
        throw cancelError;
    }
    state.authorizedDevice = device;
    return device;
}

function applyCasioStorageSnapshot(module) {
    const filesText = module.ccall('casio_get_files_json', 'string', [], []);
    const files = JSON.parse(filesText || '[]');
    state.features = state.casioStorageSupported
        ? FEATURE_FLAGS.FTS_FOLDER | FEATURE_FLAGS.OPS_RENAME
            | FEATURE_FLAGS.OPS_DELVAR
        : 0;
    state.dirlist = files.map(entry => ({
        ...entry,
        type_name: entry.is_folder === 1
            ? t('casio_type_directory') : t('casio_type_storage_file')
    }));
    state.casioFileSnapshotLoaded = true;
    renderDirlist(state.dirlist);
    return state.dirlist.length;
}

function readCasioInfo(module) {
    const infoText = module.ccall('casio_get_info_json', 'string', [], []);
    if (!infoText) {
        throw new Error(t('casio_info_unavailable'));
    }
    const info = JSON.parse(infoText);
    state.casioStorageSupported = Boolean(info.storageSupported);
    state.features = state.casioStorageSupported
        ? FEATURE_FLAGS.FTS_FOLDER | FEATURE_FLAGS.OPS_RENAME
            | FEATURE_FLAGS.OPS_DELVAR
        : 0;
    const model = info.productId || state.authorizedDevice?.productName || 'Casio';
    const entries = [
        { key: t('casio_info_product'), value: model },
        { key: t('casio_info_protocol'), value: info.protocol || t('unknown') },
        { key: t('casio_info_os_version'), value: info.osVersion || t('unknown') },
        { key: t('casio_info_hardware_id'), value: info.hwid || t('unknown') },
        { key: t('casio_info_cpu_id'), value: info.cpuid || t('unknown') },
        { key: t('casio_info_username'), value: info.username || t('unknown') },
        { key: t('casio_info_organisation'), value: info.organisation || t('unknown') }
    ];
    state.deviceInfoEntries = entries;
    state.deviceModelName = model;
    state.deviceInfoProductName = model;
    renderDeviceInfo(entries);
    updateDeviceModelDisplay(model);
    if (state.casioStorageSupported) {
        els.memoryInfo.textContent = tFormat('casio_storage_free', {
            free: formatBytes(Number(info.storageFree) || 0)
        });
        els.memoryInfo.title = `${Number(info.storageFree) || 0}B`;
    } else {
        els.memoryInfo.textContent = t('casio_storage_unavailable_short');
        els.memoryInfo.title = t('casio_storage_protocol_unavailable');
    }
    applyActiveFamilyUiState();
    return info;
}

function readHPLegacyInfo() {
    const detected = state.hpLegacyModelInfo;
    const versionText = String(detected?.versionText || '').trim();
    const serialText = String(detected?.serialText || '').trim();
    const protocol = state.hpLegacyKermitEnabled
        ? `Classic Kermit${detected?.modelName
            ? ` (${detected.modelName})`
            : detected ? ' (model unrecognized)' : ''}`
        : 'Transport only; HP 39/40 XModem is not implemented';
    const entries = [
        { key: 'USB identity', value: '03f0:0121 (shared by six models)' },
        detected?.modelName
            ? { key: 'Detected model', value: detected.modelName }
            : detected
                ? { key: 'Model probe', value: 'Unrecognized VERSION response' }
            : { key: 'Possible models', value: 'HP 39g+, 39gs, 40gs, 48gII, 49g+, or 50g' },
        ...(serialText ? [{ key: 'SERIAL', value: serialText }] : []),
        ...(versionText ? [{ key: 'VERSION response', value: versionText }] : []),
        { key: 'Protocol', value: protocol }
    ];
    state.deviceInfoEntries = entries;
    state.deviceModelName = detected?.modelName
        || (detected
            ? 'Legacy HP Kermit calculator (model unrecognized)'
            : 'Legacy HP calculator (ambiguous USB identity)');
    state.deviceInfoProductName = state.deviceModelName;
    renderDeviceInfo(entries);
    updateDeviceModelDisplay(state.deviceModelName);
    if (els.memoryInfo) els.memoryInfo.textContent = '—';
}

async function connectHPLegacy(forcePrompt = true, selectedUsbDevice = null,
    selectedSerialDevice = null) {
    const Backend = globalThis.WebTILPHPLegacy?.HpLegacyBackend;
    if (!Backend) throw new Error(t('hp_legacy_backend_load_failed'));
    const connectionGeneration = ++state.hpLegacyConnectionGeneration;
    let enableKermit = false;
    let backend = null;
    let modelInfo = null;
    let activeDevice = selectedSerialDevice || selectedUsbDevice;
    if (selectedSerialDevice) {
        backend = new Backend({ serialPort: selectedSerialDevice.serialPort });
        await backend.connect({ enableKermit: false });
    } else {
        const usbDevice = selectedUsbDevice || (forcePrompt
            ? await navigator.usb?.requestDevice({ filters: [{
                vendorId: HP_VENDOR_ID, productId: HP_LEGACY_PRODUCT_ID
            }] }) : null);
        if (!usbDevice) throw new Error(t('hp_legacy_no_device_selected'));
        activeDevice = usbDevice;
        backend = new Backend({ usbDevice });
        try {
            await backend.connect({ enableKermit: false });
        } catch (usbError) {
            if (!navigator.serial) throw usbError;
            const authorized = (await getAuthorizedHPLegacySerialDevices())[0] || null;
            if (state.hpLegacyConnectionGeneration !== connectionGeneration) {
                await backend.close().catch(() => {});
                const cancelled = new Error('Old-HP connection attempt was cancelled.');
                cancelled.silent = true;
                cancelled.hpLegacyConnectionCancelled = true;
                throw cancelled;
            }
            const serialDevice = authorized || await requestHPLegacySerialDevice(usbDevice);
            if (!serialDevice) {
                const cancelled = new Error(t('hp_legacy_no_device_selected'));
                cancelled.silent = true;
                cancelled.hpLegacySerialSelectionCancelled = true;
                throw cancelled;
            }
            backend = new Backend({ serialPort: serialDevice.serialPort });
            await backend.connect({ enableKermit: false });
            activeDevice = serialDevice;
            log(t('hp_legacy_webusb_fallback_serial'));
        }
    }
    if (state.hpLegacyConnectionGeneration !== connectionGeneration) {
        await backend.close().catch(() => {});
        const cancelled = new Error('Old-HP connection attempt was cancelled.');
        cancelled.silent = true;
        cancelled.hpLegacyConnectionCancelled = true;
        throw cancelled;
    }
    // Arm the asynchronous USB/serial read before the prompt.  The prompt
    // tells the user to dismiss it before restarting SERVER, so initialize()
    // has sent I0 and is waiting when the fresh session becomes ready.
    enableKermit = confirm(t('hp_legacy_protocol_prompt'));
    backend.setKermitEnabled(enableKermit);
    if (enableKermit) {
        try {
            modelInfo = await backend.detectModel();
        } catch (error) {
            await backend.close().catch(() => {});
            if (state.hpLegacyConnectionGeneration !== connectionGeneration) {
                const cancelled = new Error('Old-HP connection attempt was cancelled.');
                cancelled.silent = true;
                cancelled.hpLegacyConnectionCancelled = true;
                throw cancelled;
            }
            throw error;
        }
        if (state.hpLegacyConnectionGeneration === connectionGeneration) {
            try {
                modelInfo.serialText = await backend.readSerialNumber();
            } catch (error) {
                log(`HP SERIAL information unavailable: ${error?.message || String(error)}`);
            }
        }
    }
    if (state.hpLegacyConnectionGeneration !== connectionGeneration) {
        await backend.close().catch(() => {});
        const cancelled = new Error('Old-HP connection attempt was cancelled.');
        cancelled.silent = true;
        cancelled.hpLegacyConnectionCancelled = true;
        throw cancelled;
    }
    state.hpLegacyBackend = backend;
    state.hpLegacyKermitEnabled = enableKermit;
    state.hpLegacyModelInfo = modelInfo;
    state.authorizedDevice = activeDevice;
    state.activeFamily = DEVICE_FAMILY_HP_LEGACY;
    state.handle = 0;
    state.cableOpen = true;
    state.features = enableKermit
        ? FEATURE_FLAGS.OPS_SCREEN | FEATURE_FLAGS.OPS_DIRLIST
            | FEATURE_FLAGS.OPS_VARS : 0;
    state.dirlist = [];
    applyActiveFamilyUiState();
    readHPLegacyInfo();
    renderDirlist([]);
    setConnected(true);
    setStatus('status_connected', true);
    log(enableKermit ? t('hp_legacy_connected_kermit')
        : t('hp_legacy_connected_transport_only'));
}

async function connectCasio(forcePrompt = true, selectedUsbDevice = null) {
    const device = await authorizeCasioDevice(forcePrompt, selectedUsbDevice);
    const module = await initModule();
    const result = await ccallAsync(module, 'casio_connect', 'number', [], [], {
        timeoutMs: 30000,
        useProgress: true,
        progressLabel: t('casio_progress_connecting'),
        prepareCall() {
            // Scope exact-device selection to actual native execution, including
            // a suspended call that outlives its JavaScript timeout.
            const hadDeviceFilter = Object.prototype.hasOwnProperty.call(module, 'webusbDeviceFilter');
            const previousDeviceFilter = module.webusbDeviceFilter;
            module.webusbDeviceFilter = candidate => candidate === device;
            return () => {
                if (hadDeviceFilter) module.webusbDeviceFilter = previousDeviceFilter;
                else delete module.webusbDeviceFilter;
            };
        }
    });
    if (result !== 0) {
        throw new Error(tFormat('casio_connection_failed', {
            error: formatCasioError(module, result)
        }));
    }
    state.handle = 0;
    state.cableOpen = true;
    state.activeFamily = DEVICE_FAMILY_CASIO;
    state.casioFileSnapshotLoaded = false;
    const info = readCasioInfo(module);
    const model = state.deviceModelName;
    if (state.casioStorageSupported) {
        const listResult = await ccallAsync(module, 'casio_refresh_files', 'number', [], [], {
            timeoutMs: null,
            useProgress: true,
            progressLabel: t('casio_progress_loading_files')
        });
        if (listResult === 0) {
            const count = applyCasioStorageSnapshot(module);
            log(tFormat('casio_files_loaded', { count }));
        } else {
            log(tFormat('casio_file_listing_failed', {
                error: formatCasioError(module, listResult)
            }));
        }
    } else {
        state.features = 0;
        state.dirlist = [];
        renderDirlist(state.dirlist);
        log(t('casio_storage_protocol_unavailable'));
    }
    setConnected(true);
    setStatus('status_connected', true);
    log(tFormat('casio_connected', { model, protocol: info.protocol }));
}

async function listCasioFlashFiles(directory, folder = '', entries = []) {
    for await (const handle of directory.values()) {
        if (handle.name.startsWith('.')) continue;
        const isFolder = handle.kind === 'directory';
        if (isFolder && !folder
            && /^(?:System Volume Information|\$RECYCLE\.BIN|RECYCLER|RECYCLED)$/i.test(handle.name)) continue;
        if (!isFolder && /^(?:desktop\.ini|Thumbs\.db|\.DS_Store)$/i.test(handle.name)) continue;
        let size = 0;
        if (!isFolder) {
            try {
                size = (await handle.getFile()).size;
            } catch (error) {
                if (error.name === 'NotFoundError') continue;
                throw error;
            }
        }
        const path = folder ? `${folder}/${handle.name}` : handle.name;
        entries.push({
            kind: 'casio',
            name: handle.name,
            folder,
            is_folder: Number(isFolder),
            size,
            type_name: t(isFolder ? 'casio_type_directory' : 'casio_type_storage_file')
        });
        if (isFolder) await listCasioFlashFiles(handle, path, entries);
    }
    return entries;
}

function applyCasioFlashSnapshot(drive, entries) {
    const mainMemory = entries.filter(entry => /^@mainmem(?:\/|$)/i.test(entry.folder));
    const hasG4m = mainMemory.some(entry => !entry.is_folder && /\.g4m$/i.test(entry.name));
    const hasG3m = mainMemory.some(entry => !entry.is_folder && /\.g3m$/i.test(entry.name));
    const hasNumIneq = mainMemory.some(entry => !entry.is_folder && /^@mainmem$/i.test(entry.folder)
        && /^numineq\.g4m$/i.test(entry.name));
    let model = 'Casio';
    if (hasG4m && !hasG3m) {
        model = hasNumIneq ? 'Graph Math+ / fx-CG100' : 'Graph Math+ / fx-CG100 / fx-1AU GRAPH';
    } else if (hasG3m && !hasG4m) {
        model = 'fx-CG (G3M)';
    }
    state.features = FEATURE_FLAGS.FTS_FOLDER | FEATURE_FLAGS.OPS_RENAME | FEATURE_FLAGS.OPS_DELVAR;
    state.dirlist = entries;
    state.deviceInfoEntries = [
        { key: t('casio_info_product'), value: model },
        { key: t('casio_info_protocol'), value: t('casio_flash_mode') },
        { key: t('casio_flash_drive'), value: drive.name }
    ];
    state.deviceModelName = model;
    state.deviceInfoProductName = model;
    renderDeviceInfo(state.deviceInfoEntries);
    updateDeviceModelDisplay(model);
    renderDirlist(entries);
    log(tFormat('casio_files_loaded', { count: entries.length }));
}

function openCasioFlashDialog() {
    if (state.connected || state.connectInProgress || els.casioFlashDialog.open) return;
    setTextContent(els.casioFlashError, '');
    els.casioFlashDialog.showModal();
}

async function connectCasioFlash() {
    if (state.connected || state.connectInProgress) return;
    state.connectInProgress = true;
    els.btnCancelCasioFlash.disabled = true;
    els.btnChooseCasioFlash.disabled = true;
    try {
        const drive = await window.showDirectoryPicker({ mode: 'readwrite' });
        if (els.casioFlashDialog.open) els.casioFlashDialog.close();
        const entries = await listCasioFlashFiles(drive);
        if (state.authorizedDevice) await releaseDeviceForSwitch(null);
        state.activeFamily = DEVICE_FAMILY_CASIO;
        state.casioFlashDrive = drive;
        state.casioStorageSupported = true;
        applyCasioFlashSnapshot(drive, entries);
        applyActiveFamilyUiState();
        setConnected(true);
        setStatus('status_connected', true);
    } catch (error) {
        if (error.name !== 'AbortError') {
            const message = tFormat('casio_connection_failed', { error: error.message });
            setTextContent(els.casioFlashError, message);
        }
    } finally {
        state.connectInProgress = false;
        els.btnCancelCasioFlash.disabled = false;
        els.btnChooseCasioFlash.disabled = false;
        if (els.casioFlashDialog.open) els.casioFlashDialog.close();
    }
}

async function refreshCasioFlash(drive) {
    const refresh = {};
    state.casioFlashRefresh = refresh;
    try {
        const entries = await listCasioFlashFiles(drive);
        if (drive === state.casioFlashDrive && refresh === state.casioFlashRefresh) {
            applyCasioFlashSnapshot(drive, entries);
        }
    } catch (error) {
        throw new Error(tFormat('casio_file_listing_failed', { error: error.message }), { cause: error });
    }
}

async function getCasioFlashFolder(drive, folder) {
    let handle = drive;
    for (const name of normalizeFolderPath(folder).split('/').filter(Boolean)) {
        handle = await handle.getDirectoryHandle(name);
    }
    return handle;
}

function isCasioFlashMainMemory(folder) {
    return /^@mainmem(?:\/|$)/i.test(normalizeFolderPath(folder));
}

async function writeCasioFlashFile(folder, name, file, replace = false) {
    const handle = await folder.getFileHandle(name, { create: true });
    try {
        await file.stream().pipeTo(await handle.createWritable());
    } catch (error) {
        if (!replace) await folder.removeEntry(name).catch(() => {});
        throw error;
    }
}

async function renameCasioFlashFile(folder, source, newName) {
    const targetKey = newName.toLowerCase();
    const targetExists = () => new Error(tFormat('casio_rename_target_exists', { file: newName }));
    for await (const name of folder.keys()) {
        if (name.toLowerCase() === targetKey) throw targetExists();
    }
    // Also let the filesystem resolve names that alias existing entries, such as FAT short names.
    try {
        await folder.getFileHandle(newName);
        throw targetExists();
    } catch (error) {
        if (error.name === 'TypeMismatchError') throw targetExists();
        if (error.name !== 'NotFoundError') throw error;
    }
    await writeCasioFlashFile(folder, newName, await source.getFile());
    try {
        await folder.removeEntry(source.name);
    } catch (error) {
        throw new Error(tFormat('casio_flash_rename_remove_failed', {
            name: newName, error: error.message
        }), { cause: error });
    }
}

async function mutateCasioFlashFile(drive, entry, newName = '') {
    if (entry.isFolder || entry.is_folder === 1 || state.casioFlashWriting) return;
    const file = entry.name;
    const progress = tFormat(newName ? 'casio_progress_renaming_file' : 'casio_progress_deleting_file', { file });
    state.casioFlashWriting = true;
    els.btnConnect.disabled = true;
    startProgress(progress);
    try {
        const folder = await getCasioFlashFolder(drive, entry.folder);
        const source = await folder.getFileHandle(file);
        if (newName) {
            await renameCasioFlashFile(folder, source, newName);
            log(tFormat('casio_file_renamed', { old: file, name: newName }));
        } else {
            await folder.removeEntry(source.name);
            if (drive === state.casioFlashDrive) {
                state.dirlist = state.dirlist.filter(candidate => candidate.is_folder
                    || candidate.folder !== (entry.folder || '') || candidate.name !== file);
                renderDirlist(state.dirlist);
            }
            log(tFormat('casio_file_deleted', { file }));
        }
    } catch (error) {
        log(tFormat(newName ? 'casio_file_rename_failed' : 'casio_file_delete_failed', {
            file, error: error.message
        }));
    } finally {
        try {
            await refreshCasioFlash(drive);
        } catch (error) {
            logError(error);
        } finally {
            stopProgress(progress);
            state.casioFlashWriting = false;
            els.btnConnect.disabled = false;
        }
    }
}

function getHPPrimeModelName(device = state.authorizedDevice) {
    if (device?.productId === 0x2441) {
        return 'HP Prime G2';
    }
    if (device?.productId === 0x0441 || device?.productId === 0x1541) {
        return 'HP Prime G1';
    }
    return 'HP Prime';
}

function getHPPrimeUploadIdentity(filename) {
    const leaf = String(filename || '').split(/[\\/]/).pop();
    if (!leaf) {
        return null;
    }
    const lower = leaf.toLowerCase();
    if (lower === 'calc.settings' || lower === 'cas.settings'
        || lower === 'settings' || lower === 'testmodes.hptestmodes') {
        return { name: leaf.replace(/\.[^.]+$/, ''), extension: '' };
    }
    const dot = leaf.lastIndexOf('.');
    if (dot <= 0 || dot === leaf.length - 1) {
        return null;
    }
    const extension = leaf.slice(dot + 1).toLowerCase();
    if (!HP_PRIME_UPLOAD_EXTENSIONS.has(extension)) {
        return null;
    }
    return {
        name: leaf.slice(0, dot),
        extension: extension === 'hpmatrix' ? 'hpmat' : extension
    };
}

function applyHPPrimeFileSnapshot(module) {
    const filesText = module.ccall('hp_prime_get_files_json', 'string', [], []);
    const files = JSON.parse(filesText || '[]');
    state.features = 0;
    state.dirlist = files.flatMap(mapHPPrimeFileEntries);
    state.hpFileSnapshotLoaded = true;
    renderDirlist(state.dirlist);
    return files.length;
}

function mapHPPrimeFileEntry(file) {
    return {
        name: file.name,
        type: file.type,
        type_name: file.typeName,
        size: file.size,
        kind: 'hp',
        folder: '',
        attr: 0,
        is_folder: Array.isArray(file.children) ? 1 : 0,
        hpIndex: file.index,
        extension: file.extension,
        invalid: Boolean(file.invalid),
        hpAppRoot: Array.isArray(file.children),
        hpAppContainerValid: file.appContainerValid !== false
    };
}

function hpPrimeAppPartTypeName(kind) {
    if (kind === 'descriptor') return t('hp_prime_app_descriptor');
    if (kind === 'note') return t('hp_prime_app_note');
    if (kind === 'program') return t('hp_prime_app_program');
    return t('hp_prime_app_resource');
}

function mapHPPrimeFileEntries(file) {
    const root = mapHPPrimeFileEntry(file);
    if (!Array.isArray(file.children)) {
        return [root];
    }
    const children = file.children.map(child => ({
        name: child.name,
        type: file.type,
        type_name: hpPrimeAppPartTypeName(child.kind),
        size: child.size,
        kind: 'hp-app-child',
        folder: file.name,
        attr: 0,
        is_folder: 0,
        hpIndex: file.index,
        hpAppChildIndex: child.index,
        hpAppPartKind: child.kind,
        hpAppChildEditable: Boolean(child.editable),
        extension: child.extension,
        invalid: false
    }));
    return [root, ...children];
}

function scheduleHPPrimeProgressRender(module, generation) {
    if (state.hpFileRenderGeneration === generation) {
        return;
    }
    state.hpFileRenderGeneration = generation;
    requestAnimationFrame(() => {
        if (state.hpFileRenderGeneration !== generation) {
            return;
        }
        state.hpFileRenderGeneration = 0;
        if (state.module !== module
            || state.hpFileRefreshGeneration !== generation
            || !isHPPrimeActive()) {
            return;
        }
        renderDirlist(state.dirlist);
    });
}

function appendHPPrimeFileArrival(module, generation, json) {
    if (state.module !== module
        || state.hpFileRefreshGeneration !== generation
        || !isHPPrimeActive()) {
        return false;
    }
    try {
        state.dirlist.push(...mapHPPrimeFileEntries(JSON.parse(json)));
        scheduleHPPrimeProgressRender(module, generation);
        return true;
    } catch (error) {
        console.warn('[WebTILP] Ignoring invalid HP Prime file update.', error);
        return false;
    }
}

function beginHPPrimeFileSnapshot(module) {
    const generation = ++state.hpFileRefreshGeneration;
    state.hpFileRenderGeneration = 0;
    state.hpFileSnapshotLoaded = false;
    state.dirlist = [];
    renderDirlist(state.dirlist);
    const callback = json => appendHPPrimeFileArrival(module, generation, json);
    module.__hpPrimeFileArrived = callback;
    return { generation, callback };
}

function finishHPPrimeFileSnapshot(module, refresh, successful) {
    if (module.__hpPrimeFileArrived === refresh.callback) {
        module.__hpPrimeFileArrived = null;
    }
    if (state.module !== module
        || state.hpFileRefreshGeneration !== refresh.generation
        || !isHPPrimeActive()) {
        return state.dirlist.length;
    }
    state.hpFileRenderGeneration = 0;
    if (successful) {
        return applyHPPrimeFileSnapshot(module);
    }
    renderDirlist(state.dirlist);
    return state.dirlist.length;
}

function readHPPrimeInfo(module) {
    const infoText = module.ccall('hp_prime_get_info_json', 'string', [], []);
    if (!infoText) {
        throw new Error(t('hp_prime_info_unavailable'));
    }
    const info = JSON.parse(infoText);
    state.hpPrimeProtocolVersion = Number(info.protocol) || null;
    const entries = [
        { key: t('hp_prime_info_product_name'), value: getHPPrimeModelName() },
        { key: t('hp_prime_info_firmware_version'), value: info.version || t('unknown') },
        { key: t('hp_prime_info_build'), value: String(info.build ?? t('unknown')) },
        { key: t('hp_prime_info_serial'), value: info.serial || t('unknown') },
        { key: t('hp_prime_info_protocol'), value: info.protocol === 2 ? 'V2' : t('hp_prime_protocol_legacy') },
        { key: t('hp_prime_info_v2_capable'), value: info.supportsV2 ? t('yes') : t('no') }
    ];
    state.deviceInfoEntries = entries;
    state.deviceModelName = getHPPrimeModelName();
    state.deviceInfoProductName = state.deviceModelName;
    renderDeviceInfo(entries);
    updateDeviceModelDisplay(state.deviceModelName);
    els.memoryInfo.textContent = '—';
    els.memoryInfo.title = '';
    applyActiveFamilyUiState();
    return info;
}

async function authorizeNumWorksDevice(forcePrompt = false) {
    let device = !forcePrompt && isNumWorksDevice(state.authorizedDevice)
        ? state.authorizedDevice
        : null;
    if (!device && !forcePrompt) {
        const devices = await getAuthorizedNumWorksDevices();
        device = devices.length === 1 ? devices[0] : null;
    }
    if (!device) {
        device = await requestNumWorksDevice();
    }
    if (!device) {
        const cancelError = new Error(t('numworks_no_device_selected'));
        cancelError.silent = true;
        throw cancelError;
    }
    state.authorizedDevice = device;
    return device;
}

function applyNumWorksStorageSnapshot() {
    const scripts = state.numWorksBackend?.listScripts() || [];
    state.features = FEATURE_FLAGS.OPS_RENAME | FEATURE_FLAGS.OPS_DELVAR;
    state.dirlist = scripts.map(script => ({
        name: script.name,
        type: 0,
        type_name: script.autoImport ? t('numworks_type_python_auto') : t('numworks_type_python'),
        size: script.size,
        kind: 'numworks',
        folder: '',
        attr: script.autoImport ? 1 : 0,
        is_folder: 0,
        extension: 'py',
        numWorksName: script.name,
        invalid: !script.valid
    }));
    renderDirlist(state.dirlist);
    return state.dirlist.length;
}

function readNumWorksInfo() {
    const info = state.numWorksBackend?.getInfo();
    if (!info) {
        throw new Error(t('numworks_info_unavailable'));
    }
    const integrityOk = info.headerIntegrity && info.storageFooterValid && info.storageValid;
    const entries = [
        { key: t('numworks_info_product_name'), value: info.model || info.productName || 'NumWorks' },
        { key: t('numworks_info_usb_product'), value: info.productName || 'NumWorks Calculator' },
        { key: t('numworks_info_firmware_version'), value: info.firmwareVersion || t('unknown') },
        { key: t('numworks_info_commit'), value: info.commit || t('unknown') },
        { key: t('numworks_info_mode'), value: info.mode || t('unknown') },
        { key: t('numworks_info_slot'), value: info.slot || t('unknown') },
        { key: t('numworks_info_serial'), value: info.serialNumber || t('unknown') },
        { key: t('numworks_info_transfer_size'), value: `${info.transferSize} B` },
        { key: t('numworks_info_storage_integrity'), value: integrityOk ? t('valid') : t('warning') },
        { key: t('numworks_info_preserved_records'), value: info.preservedRecordCount == null
            ? t('unknown') : String(info.preservedRecordCount) }
    ];
    state.deviceInfoEntries = entries;
    state.deviceModelName = info.model || 'NumWorks';
    state.deviceInfoProductName = state.deviceModelName;
    renderDeviceInfo(entries);
    updateDeviceModelDisplay(state.deviceModelName);
    if (info.storageValid) {
        els.memoryInfo.textContent = tFormat('numworks_storage_summary', {
            used: formatBytes(info.storageUsed),
            total: formatBytes(info.storageSize)
        });
        els.memoryInfo.title = tFormat('numworks_storage_usage', {
            used: info.storageUsed,
            free: info.storageFree,
            total: info.storageSize
        });
    } else {
        els.memoryInfo.textContent = t('numworks_storage_unreadable');
        els.memoryInfo.title = t('numworks_storage_parse_failed');
    }
    return info;
}

function zeroSerialDevice(port, usbDevice = null) {
    return serialPortToDevice(port, { usbDevice, serialKind: SERIAL_KIND_ZERO, productName: 'Zero ZGC4' });
}

async function getAuthorizedZeroDevice(usbDevice = null) {
    const api = globalThis.WebTILPZero;
    if (!api || !hasEvoWebSerialTransport()) return null;
    const ports = (await navigator.serial.getPorts()).filter(port => api.matchesSerialPort(port.getInfo()));
    const mapped = usbDevice && zeroSerialPortsByUsb.get(usbDevice);
    if (ports.includes(mapped)) return zeroSerialDevice(mapped, usbDevice);
    if (ports.length !== 1) return null;
    if (usbDevice && (await getAuthorizedWebUsbDevices()).filter(api.matchesUsbDevice).length > 1) return null;
    return zeroSerialDevice(ports[0], usbDevice);
}

async function requestZeroSerialDevice(usbDevice = null) {
    const api = globalThis.WebTILPZero;
    if (!api) throw new Error(t('zero_backend_unavailable'));
    if (!hasEvoWebSerialTransport()) throw new Error(t('zero_webserial_required'));
    let port;
    try {
        port = await navigator.serial.requestPort({ filters: [api.SERIAL_FILTER] });
    } catch (error) {
        if (error.name === 'NotFoundError') return null;
        throw error;
    }
    if (!api.matchesSerialPort(port.getInfo())) throw new Error(t('zero_port_mismatch'));
    if (usbDevice) zeroSerialPortsByUsb.set(usbDevice, port);
    return zeroSerialDevice(port, usbDevice);
}

async function requestZeroForUsbDevice(usbDevice) {
    const authorized = await getAuthorizedZeroDevice(usbDevice);
    if (authorized) return authorized;
    try {
        let device = await requestZeroSerialDevice(usbDevice);
        if (!device) {
            // As with Evo, the chained chooser can return no selection without appearing.
            device = await requestZeroSerialDevice(usbDevice);
        }
        if (device) return device;
    } catch (error) {
        if (error.name !== 'SecurityError' || !/user gesture|user activation/i.test(error.message)) throw error;
    }
    // A fresh click opens the serial chooser without repeating USB discovery.
    state.pendingZeroUsbDevice = usbDevice;
    setStatus('status_zero_serial_authorization_required', false);
    log(t('status_zero_serial_authorization_required'));
    return null;
}

async function connectZero(device) {
    const backend = new globalThis.WebTILPZero.ZeroBackend(device.serialPort);
    const info = await backend.connect();
    const files = await backend.listFiles();
    state.zeroBackend = backend;
    state.activeFamily = DEVICE_FAMILY_ZERO;
    state.authorizedDevice = device;
    state.cableOpen = true;
    renderZeroInfo(info);
    renderZeroFiles(files);
    setConnected(true);
    setStatus('status_connected', true);
}

function renderZeroInfo(info) {
    const labels = {
        name: 'zero_device_name', hardwareVersion: 'zero_hardware_version',
        firmwareVersion: 'zero_firmware_version', protocolVersion: 'zero_protocol_version'
    };
    state.deviceInfoEntries = Object.entries(labels).map(([field, label]) => ({
        key: t(label), value: info[field] || t('unknown')
    }));
    state.deviceModelName = 'Zero ZGC4';
    state.features = FEATURE_FLAGS.OPS_DELVAR;
    renderDeviceInfo(state.deviceInfoEntries);
    updateDeviceModelDisplay();
    applyActiveFamilyUiState();
}

function renderZeroFiles(files) {
    const fileEntries = files.map(file => {
        const previewKind = globalThis.WebTILPZeroPreview?.exchangePreviewKind(file);
        const typeName = previewKind === 'zerobasic' ? t('zero_type_zerobasic')
            : (getEntryExtension(file).toUpperCase() || t('file'));
        return { ...file, folder: '', kind: 'zero', type: 0, type_name: typeName, is_folder: 0, attr: 0 };
    });
    const variableEntries = (state.zeroVariableSnapshot || []).map(entry => ({
        ...entry, folder: '', kind: 'zero-var', type_name: t(`zero_type_${entry.type}`), is_folder: 0, attr: 0
    }));
    state.dirlist = [...fileEntries, ...variableEntries];
    renderDirlist(state.dirlist);
}

async function refreshZeroFiles(backend, includeVariables = false) {
    const files = await backend.listFiles();
    const codec = globalThis.WebTILPZeroPreview;
    if (includeVariables && codec) {
        const stateFiles = await backend.readVariableState();
        if (state.zeroBackend !== backend) return;
        const variables = [];
        for (const [path, bytes] of stateFiles) {
            try {
                variables.push(...codec.decodeState(path, bytes));
            } catch (error) {
                logError(new Error(`${path}: ${error.message}`), t('zero_failed'));
            }
        }
        state.zeroVariableSnapshot = variables;
        els.btnBackupDirlist?.classList.add('hidden');
        els.backupDirlistNote?.classList.toggle('hidden', !variables.length);
    }
    if (state.zeroBackend === backend) renderZeroFiles(files);
}

async function runZeroOperation(label, action) {
    const backend = state.zeroBackend;
    if (!backend || backend.busy || state.progressOps.size) {
        log(t('zero_busy'));
        return;
    }
    state.zeroProgress = null;
    startProgress(label);
    const onProgress = (completed, total) => {
        if (state.zeroBackend !== backend) return;
        state.zeroProgress = { completed, total };
        refreshProgressDetails();
    };
    try {
        await action(backend, onProgress);
    } catch (error) {
        if (state.zeroBackend === backend) {
            logError(error, t('zero_failed'));
            if (!backend.opened) handleTransportDisconnect({ port: backend.port });
        }
    } finally {
        if (state.zeroBackend === backend) state.zeroProgress = null;
        stopProgress(label);
    }
}

async function sendZeroFiles(files, receipt) {
    if (!files.length) return;
    await runZeroOperation(t('send_selected_files'), async (backend, onProgress) => {
        const { uploadName, MAX_FILE_SIZE } = globalThis.WebTILPZero;
        const pending = new Map();
        for (const file of files) {
            if (/\.bin$/i.test(file.name)) throw new Error(t('zero_firmware_use_updater'));
            const name = uploadName(file.name);
            if (!file.size) throw new Error(tFormat('zero_empty_file', { name: file.name }));
            if (file.size > MAX_FILE_SIZE) throw new Error(`${file.name} exceeds ${formatBytes(MAX_FILE_SIZE)}.`);
            if (pending.has(name)) throw new Error(tFormat('source_conversion_name_conflict', { name }));
            pending.set(name, file);
        }
        const existing = new Set((await backend.listFiles()).map(file => file.name.toUpperCase()));
        for (const [name, file] of pending) {
            if (existing.has(name) && !confirm(tFormat('zero_overwrite', { name }))) continue;
            if (receipt && !(await receipt.launch())) return;
            const data = new Uint8Array(await file.arrayBuffer());
            await backend.upload(name, data, onProgress);
            receipt?.record(data.byteLength);
        }
        if (state.zeroBackend === backend) setSelectedFiles([]);
        await refreshZeroFiles(backend);
    });
}

async function downloadZeroFiles(files, receipt) {
    await runZeroOperation(t('receive_selected'), async (backend, onProgress) => {
        for (const file of files) {
            if (receipt && !(await receipt.launch())) return;
            const data = await backend.download(file, onProgress);
            if (state.zeroBackend !== backend) return;
            triggerDownload(file.name, data, receipt);
        }
    });
}

async function deleteZeroFiles(files) {
    await runZeroOperation(t('delete_selected'), async backend => {
        for (const file of files) await backend.delete(file);
        await refreshZeroFiles(backend);
    });
}

async function connectNumWorks(forcePrompt = true) {
    const device = await authorizeNumWorksDevice(forcePrompt);
    await state.numWorksBackend?.close().catch(error => {
        console.warn('[WebTILP] Failed to close the previous NumWorks session.', error);
    });
    state.numWorksBackend = null;
    const Backend = getNumWorksBackendClass();
    const backend = new Backend({
        onProgress() {
            state.lastProgressTs = Date.now();
        }
    });
    await backend.connect(device);
    state.numWorksBackend = backend;
    state.handle = 0;
    state.cableOpen = true;
    state.activeFamily = DEVICE_FAMILY_NUMWORKS;
    state.hpFileSnapshotLoaded = false;
    applyActiveFamilyUiState();
    readNumWorksInfo();
    const count = applyNumWorksStorageSnapshot();
    setConnected(true);
    setStatus('status_connected', true);
    log(tFormat('numworks_connected', { model: state.deviceModelName, count }));
    if (!backend.getInfo().storageValid) {
        log(t('numworks_storage_recovery_warning'));
    }
}

async function connectHPPrime(forcePrompt = true, discoveryUsbDevice = null) {
    const device = await authorizeHPPrimeDevice(forcePrompt, discoveryUsbDevice);
    const module = await initModule();
    await bindHPPrimeDeviceToModule(module, device);
    const result = await ccallAsync(module, 'hp_prime_connect', 'number', [], [], {
        timeoutMs: 30000,
        useProgress: true,
        progressLabel: t('hp_prime_progress_connecting')
    });
    if (result !== 0) {
        throw new Error(tFormat('hp_prime_connection_failed', {
            error: formatHPPrimeError(module, result)
        }));
    }
    state.handle = 0;
    state.cableOpen = true;
    state.activeFamily = DEVICE_FAMILY_HP_PRIME;
    applyActiveFamilyUiState();
    readHPPrimeInfo(module);
    setConnected(true);
    setStatus('status_connected', true);
    log(tFormat('hp_prime_connected', { model: getHPPrimeModelName() }));
}

async function autoConnectIfAuthorized() {
    if (state.settings?.calcModel === 'zero-zgc4') {
        try {
            const zero = await getAuthorizedZeroDevice();
            if (zero && !state.connectInProgress && !state.connected) await connect({ zeroDevice: zero });
        } catch (error) {
            logError(error, t('zero_failed'));
        }
        return;
    }
    // Native RM bootloaders are explicit WebSerial sessions, never auto-probed.
    if (['casio-rm7000', 'casio-rm9000'].includes(state.settings?.calcModel)) return;
    if (!hasAnySupportedTransport()) {
        return;
    }
    if (state.connectInProgress) {
        return;
    }
    const sharpPorts = await getAuthorizedSharpSerialDevices();
    if (state.connectInProgress || state.connected) return;
    if (String(state.settings?.calcModel).startsWith('sharp-')) {
        if (sharpPorts.length === 1) {
            state.connectInProgress = true;
            try { await connectSharp(null, sharpPorts[0]); }
            catch (error) { logError(error, t('sharp_operation_failed')); }
            finally { state.connectInProgress = false; }
        }
        return;
    }
    let autoDetectedTiDevice = null;
    const devices = navigator.usb ? await getAuthorizedSupportedWebUsbDevices() : [];
    if (state.connectInProgress || state.connected) return;
    if (devices.length > 1) {
        setStatus('status_select_device', false);
        return;
    }
    if (devices.length === 1) {
        const device = devices[0];
        const detectedFamily = getWebUsbDeviceFamily(device);
        if (detectedFamily === DEVICE_FAMILY_SHARP) {
            if (sharpPorts.length === 1) {
                state.connectInProgress = true;
                try { await connectSharp(device, sharpPorts[0]); }
                catch (error) { logError(error, t('sharp_operation_failed')); }
                finally { state.connectInProgress = false; }
            }
            return;
        }
        if (detectedFamily === 'zero') {
            try {
                const zero = await getAuthorizedZeroDevice(device);
                if (zero && !state.connectInProgress && !state.connected) await connect({ zeroDevice: zero });
            } catch (error) {
                logError(error, t('zero_failed'));
            }
            return;
        }
        if (detectedFamily === DEVICE_FAMILY_NUMWORKS) {
            try {
                state.connectInProgress = true;
                state.authorizedDevice = device;
                await connectNumWorks(false);
                log(t('numworks_auto_connected'));
            } catch (err) {
                logError(err, t('numworks_auto_connect_failed'));
            } finally {
                state.connectInProgress = false;
            }
            return;
        }
        if (detectedFamily === DEVICE_FAMILY_CASIO) {
            try {
                state.connectInProgress = true;
                state.authorizedDevice = device;
                await connectCasio(false, device);
                log(t('casio_auto_connected'));
            } catch (err) {
                logError(err, t('casio_auto_connect_failed'));
            } finally {
                state.connectInProgress = false;
            }
            return;
        }
        if (detectedFamily === DEVICE_FAMILY_HP_LEGACY) {
            try {
                state.connectInProgress = true;
                state.authorizedDevice = device;
                await connectHPLegacy(false, device);
                log(t('hp_legacy_auto_connected'));
            } catch (err) {
                logError(err, t('hp_legacy_auto_connect_failed'));
            } finally {
                state.connectInProgress = false;
            }
            return;
        }
        if (detectedFamily === DEVICE_FAMILY_HP_PRIME) {
            const hpDevices = await getAuthorizedHPPrimeDevices(device);
            if (state.connectInProgress || state.connected) return;
            if (hpDevices.length === 1) {
                try {
                    state.connectInProgress = true;
                    state.authorizedDevice = hpDevices[0];
                    await connectHPPrime(false, device);
                    log(t('hp_prime_auto_connected'));
                } catch (err) {
                    logError(err, t('hp_prime_auto_connect_failed'));
                } finally {
                    state.connectInProgress = false;
                }
            }
            return;
        }
        autoDetectedTiDevice = device;
    } else if (hasHPPrimeWebHidTransport()) {
        const hpDevices = await getAuthorizedHPPrimeDevices();
        if (state.connectInProgress || state.connected) return;
        if (hpDevices.length === 1) {
            try {
                state.connectInProgress = true;
                state.authorizedDevice = hpDevices[0];
                await connectHPPrime(false);
                log(t('hp_prime_auto_connected'));
            } catch (err) {
                logError(err, t('hp_prime_auto_connect_failed'));
            } finally {
                state.connectInProgress = false;
            }
            return;
        }
    }
    if (devices.length === 0 && navigator.serial) {
        const oldHpSerialDevices = await getAuthorizedHPLegacySerialDevices();
        if (state.connectInProgress || state.connected) return;
        if (oldHpSerialDevices.length === 1) {
            try {
                state.connectInProgress = true;
                await connectHPLegacy(false, null, oldHpSerialDevices[0]);
                log(t('hp_legacy_auto_connected'));
            } catch (err) {
                logError(err, t('hp_legacy_auto_connect_failed'));
            } finally {
                state.connectInProgress = false;
            }
            return;
        }
    }
    if (String(state.settings?.cableModel ?? 'auto') === CABLE_GRAYLINK) {
        return;
    }
    if (state.connectInProgress || state.connected) {
        return;
    }
    const module = await initModule();
    if (state.connectInProgress || state.connected) return;
    if (!navigator.usb) {
        const serialDevice = await getAuthorizedEvoSerialDevice();
        if (state.connectInProgress || state.connected) return;
        if (!serialDevice) {
            return;
        }
        state.authorizedDevice = serialDevice;
    } else {
        if (!getAuthorizedDevices) {
            return;
        }
        const devices = autoDetectedTiDevice
            ? [autoDetectedTiDevice]
            : await getAuthorizedDevices();
        if (state.connectInProgress || state.connected) return;
        if (!devices || !devices.length) {
            return;
        }

        const usbDevice = devices[0];
        if (isEvoUsbDevice(usbDevice)) {
            const serialDevice = await getAuthorizedEvoSerialDevice(usbDevice);
            if (state.connectInProgress || state.connected) return;
            if (!serialDevice) {
                return;
            }
            state.authorizedDevice = serialDevice;
        } else {
            state.authorizedDevice = usbDevice;
        }
    }

    if (isNspireActive()) {
        // Nspires can't reconnect automatically, let's USB reset and ask the user for the device again
        console.warn('[WebTILP] Nspire detected, will reset+forget for a fresh start.');
        await ensureCableOpen();
        await nukeConnection(false);
        return;
    }

    const pid = state.authorizedDevice.productId;
    const cableSetting = state.settings?.cableModel ?? 'auto';
    const calcSetting = state.settings?.calcModel ?? 'auto';
    const canAutoConnectDirect = DIRECTLINK_PIDS.has(pid) && (cableSetting === CABLE_DIRECTLINK || cableSetting === 'auto');
    const canAutoConnectSilver = pid === PID_SILVERLINK && cableSetting === CABLE_SILVERLINK && calcSetting !== 'auto';

    if (!canAutoConnectDirect && !canAutoConnectSilver) {
        return;
    }

    try {
        if (state.connectInProgress) {
            return;
        }
        state.connectInProgress = true;
        await applyWebUsbDeviceCableHint(module, state.authorizedDevice);
        await ensureCableOpen();
        await sleep(AUTO_QUERY_DELAY_MS);
        await updateCapabilities();
        await sleep(AUTO_QUERY_DELAY_MS);
        if (!isTi92Selected()) {
            await getDeviceInfo();
        } else {
            log('Skipping automatic device info query for TI-92.');
        }
        setConnected(true);
        setStatus('status_connected', true);
        log('Auto-connected to authorized device.');
    } catch (err) {
        logError(err, 'Auto-connect failed');
    } finally {
        state.connectInProgress = false;
    }
}

async function ensureHandle() {
    const module = await initModule();
    if (state.handle) {
        return state.handle;
    }
    if (state.handlePromise) {
        return await state.handlePromise;
    }
    state.handlePromise = (async () => {
        if (state.authorizedDevice) {
            await applyWebUsbDeviceCableHint(module, state.authorizedDevice);
        }
        if (!ensureSilverlinkModelSelected()) {
            throw new Error('SilverLink requires a calculator model selection.');
        }
        if (!ensureGrayLinkModelSelected()) {
            throw new Error('GrayLink requires a calculator model selection.');
        }
        let handle = 0;
        let attempts = 0;
        while (!handle && attempts < 3) {
            attempts += 1;
            // Routed through ccallAsync: create_handle can suspend in Asyncify,
            // so it must be serialized with every other async C call.
            handle = await ccallAsync(module, 'create_handle', 'number', [], [], { timeoutMs: 8000 });
            if (!handle) {
                await sleep(CREATE_HANDLE_RETRY_DELAY_MS);
            }
        }
        if (!handle) {
            throw new Error('create_handle returned 0');
        }
        state.handle = handle;
        log(`Handle created: 0x${Number(state.handle).toString(16)}`);
        setConnected(true);
        return handle;
    })();
    try {
        return await state.handlePromise;
    } finally {
        state.handlePromise = null;
    }
}

async function ensureCableOpen() {
    const module = await initModule();
    const handle = await ensureHandle();
    if (!handle) {
        throw new Error('No cable handle available');
    }
    const transport = tiUsbTransports.get(module.__tiUsbDevice || state.authorizedDevice);
    if (transport?.needsRecovery) {
        await getModuleCallState(module).tail;
        if (transport.needsRecovery) {
            // Also handle a timeout issued through raw module.ccall().
            if (state.cableOpen) {
                state.cableOpen = false;
                await transport.abort();
                await ccallAsync(module, 'close_cable', 'number', ['number'], [handle]);
            }
            await transport.recover();
        }
    }
    if (state.cableOpen) {
        return handle;
    }
    const result = await ccallAsync(module, 'open_cable', 'number', ['number'], [handle], { timeoutMs: 8000 });
    if (result !== 0) {
        showCableOpenHelp(result);
        throw new Error(`open_cable failed with code ${result}`);
    }
    state.cableOpen = true;
    log('Cable opened.');
    return handle;
}

async function updateCapabilities() {
    if (!state.handle || !state.module) {
        return;
    }
    await ensureCableOpen();
    const features = await ccallAsync(state.module, 'calc_features', 'number', ['number'], [state.handle], { timeoutMs: 8000 });
    state.features = features;
    updateDeviceInfoCapability(true);
    updateFileInputAccept();
    const hasDirlist = (features & FEATURE_FLAGS.OPS_DIRLIST) !== 0;
    const hasFolder = (features & FEATURE_FLAGS.FTS_FOLDER) !== 0;
    const hasBackup = (features & FEATURE_FLAGS.OPS_BACKUP) !== 0 || (features & FEATURE_FLAGS.FTS_BACKUP) !== 0;
    const canListBackup = !hasDirlist && hasBackup && [2, 6].includes(getActiveCalcModelId()); // TI-82, TI-85
    els.btnReceiveVars?.classList.toggle('hidden', !hasManualVariableLink(getActiveCalcModelId()));
    const hasClock = (features & FEATURE_FLAGS.OPS_CLOCK) !== 0;
    const hasRomDump = (features & FEATURE_FLAGS.OPS_ROMDUMP) !== 0;
    const hasKeys = (features & FEATURE_FLAGS.OPS_KEYS) !== 0;
    const hasNewFolder = (features & FEATURE_FLAGS.OPS_NEWFLD) !== 0;
    const isNspire = isNspireActive();
    const canReceiveOs = hasRomDump && isNspire;
    els.btnIsReady?.classList.remove('hidden');
    els.varsPanel?.classList.toggle('hidden', !hasDirlist && !(canListBackup && state.backupDirlistLoaded));
    els.btnBackupDirlist?.classList.toggle('hidden', !canListBackup);
    els.backupDirlistNote?.classList.toggle('hidden', !(canListBackup && state.backupDirlistLoaded));
    if (els.btnRefreshDirlist) {
        const unavailable = !hasDirlist && !canListBackup;
        const loading = els.btnRefreshDirlist.classList.contains('loading');
        els.btnRefreshDirlist.classList.toggle('disabled', unavailable);
        els.btnRefreshDirlist.disabled = unavailable || loading;
        if (loading) els.btnRefreshDirlist.dataset.prevDisabled = unavailable ? '1' : '0';
        els.btnRefreshDirlist.title = '';
    }
    if (els.btnScreenshot) {
        els.btnScreenshot.classList.remove('disabled');
        els.btnScreenshot.disabled = false;
        els.btnScreenshot.title = '';
    }
    updateKeyControlsState(hasKeys);
    if (els.keyCodeInput) {
        els.keyCodeInput.removeAttribute('list');
    }
    clearKeyMapDataList();
    if (hasKeys) {
        const keyConfig = getActiveKeyMapConfig();
        if (keyConfig) {
            populateKeyMapDataList(keyConfig.listId, keyConfig.entries);
            if (els.keyCodeInput) {
                els.keyCodeInput.setAttribute('list', keyConfig.listId);
            }
        }
    }

    if (!hasFolder) {
        // Folder grouping handled in table view only.
    }

    if (!hasBackup) {
        els.btnReceiveBackup.classList.add('disabled');
        els.btnReceiveBackup.disabled = true;
        els.btnReceiveBackup.title = 'Backup not supported by this calculator';
    } else {
        els.btnReceiveBackup.classList.remove('disabled');
        els.btnReceiveBackup.disabled = false;
        els.btnReceiveBackup.title = '';
    }

    updateNspireOsButtons(isNspire, canReceiveOs);

    if (!hasNewFolder) {
        els.btnNewFolder.classList.add('disabled');
        els.btnNewFolder.disabled = true;
        els.btnNewFolder.title = 'Folder creation not supported by this calculator';
    } else {
        els.btnNewFolder.classList.remove('disabled');
        els.btnNewFolder.disabled = false;
        els.btnNewFolder.title = '';
    }

    els.btnSyncClock.classList.toggle('hidden', !hasClock);
    els.btnSyncClock.classList.toggle('disabled', !hasClock);
    els.btnSyncClock.disabled = !hasClock || els.btnSyncClock.classList.contains('loading');
    els.btnSyncClock.title = '';

    if (isNspire) {
        els.btnDumpRom.classList.add('hidden'); // for now
    } else {
        els.btnDumpRom.classList.remove('hidden');
        if (!hasRomDump) {
            els.btnDumpRom.classList.add('disabled');
            els.btnDumpRom.disabled = true;
            els.btnDumpRom.title = 'ROM dumping not supported by this calculator';
        } else {
            els.btnDumpRom.classList.remove('disabled');
            els.btnDumpRom.disabled = false;
            els.btnDumpRom.title = '';
        }
    }
    if (els.btnLeaveExam) {
        const canLeaveExam = state.module.ccall('calc_leave_exam_mode_supported', 'number', [], []) !== 0;
        els.btnLeaveExam.classList.toggle('hidden', !canLeaveExam);
        els.btnLeaveExam.disabled = !canLeaveExam;
        els.btnLeaveExam.classList.toggle('disabled', !canLeaveExam);
        els.btnLeaveExam.title = canLeaveExam ? '' : 'Leave exam mode is not supported by this calculator';
    }
    updateSelectionActionButtons();
}

function updateNspireOsButtons(isNspire, canReceiveOs) {
    const showReceive = Boolean(isNspire);
    els.btnReceiveOs.classList.toggle('hidden', !showReceive);
    if (!showReceive) {
        state.nspireOsReceiveStarted = false;
        els.btnReceiveOs.classList.add('disabled');
        els.btnReceiveOs.disabled = true;
        els.btnReceiveOs.title = 'OS receive is only supported on TI-Nspire models';
    } else if (!canReceiveOs) {
        els.btnReceiveOs.classList.add('disabled');
        els.btnReceiveOs.disabled = true;
        els.btnReceiveOs.title = 'OS receive is not supported by this calculator';
    } else {
        els.btnReceiveOs.classList.remove('disabled');
        els.btnReceiveOs.disabled = false;
        els.btnReceiveOs.title = '';
    }

    const showDownload = showReceive && state.nspireOsReceiveStarted;
    els.btnDownloadOsPartial.classList.toggle('hidden', !showDownload);
    if (!showDownload) {
        els.btnDownloadOsPartial.classList.add('disabled');
        els.btnDownloadOsPartial.disabled = true;
        els.btnDownloadOsPartial.title = showReceive
            ? 'Press Receive OS to enable downloading.'
            : 'OS receive is only supported on TI-Nspire models';
    } else {
        els.btnDownloadOsPartial.classList.remove('disabled');
        els.btnDownloadOsPartial.disabled = false;
        els.btnDownloadOsPartial.title = '';
    }
}

async function connectTI(forcePrompt = true, selectedUsbDevice = null) {
    state.activeFamily = DEVICE_FAMILY_TI;
    applyActiveFamilyUiState();
    await authorizeDevice(forcePrompt, selectedUsbDevice);
    if (promptCableMismatchResolution()) {
        return;
    }
    if (!ensureSilverlinkModelSelected()) {
        return;
    }
    await ensureCableOpen();
    await updateCapabilities();
    if (!isTi92Selected()) {
        await getDeviceInfo();
    } else {
        log('Skipping automatic device info query for TI-92.');
    }
    setConnected(true);
    setStatus('status_connected', true);
    log('Device connected.');
}

async function releaseDeviceForSwitch(device) {
    if (state.casioFlashDrive) {
        clearDeviceData();
        setConnected(false);
        return;
    }
    const previous = state.authorizedDevice;
    if (!previous || deviceMatches(previous, device)) return;
    const module = state.module;
    try {
        await state.sharpBackend?.close();
        state.sharpBackend = null;
        await state.numWorksBackend?.close();
        await state.zeroBackend?.close();
        if (module) {
            await getModuleCallState(module).tail;
            if (isHPPrimeActive()) {
                await ccallAsync(module, 'hp_prime_disconnect', 'number', [], []);
            }
            await ccallAsync(module, 'cleanup', 'number', [], []);
        }
    } finally {
        retireModule(module, 'calculator changed');
        state.module = null;
        state.handle = 0;
        state.handlePromise = null;
        state.cableOpen = false;
        state.authorizedDevice = null;
        state.numWorksBackend = null;
        state.zeroBackend = null;
        state.progressHooked = false;
        state.progressTickPtr = null;
        state.needsReauthorize = false;
        state.silentReconnectInProgress = false;
        clearDeviceData();
        setConnected(false);
    }
}

async function connect({ zeroDevice = null } = {}) {
    if (state.casioFlashDrive) {
        if (!state.casioFlashWriting) resetToSplashState();
        return;
    }
    if (!zeroDevice && ['casio-rm7000', 'casio-rm9000'].includes(state.settings?.calcModel)) {
        window.location.href = 'rm-loader.html';
        return;
    }
    if (state.connectInProgress) {
        return;
    }
    if (state.progressOps?.size) return;
    const connectAttempt = {};
    state.connectAttempt = connectAttempt;
    setButtonLoading(els.btnConnect, true);
    const hadWorkingConnection = state.connected || state.cableOpen || Boolean(state.handle);
    let switchedDevice = false;
    try {
        state.connectInProgress = true;
        if (zeroDevice || state.pendingZeroUsbDevice
            || state.settings?.calcModel === 'zero-zgc4') {
            const usbDevice = state.pendingZeroUsbDevice;
            state.pendingZeroUsbDevice = null;
            const device = zeroDevice || await requestZeroSerialDevice(usbDevice);
            if (!device) {
                setStatus(hadWorkingConnection ? 'status_connected' : 'status_select_device', hadWorkingConnection);
                return;
            }
            if (deviceMatches(state.authorizedDevice, device) && state.zeroBackend?.opened) {
                setStatus('status_connected', true);
                return;
            }
            switchedDevice = Boolean(state.authorizedDevice);
            await releaseDeviceForSwitch(device);
            await connectZero(device);
            return;
        }
        const wantsSharp = String(state.settings?.calcModel).startsWith('sharp-');
        if (wantsSharp || state.pendingSharpUsbDevice) {
            const usbDevice = state.pendingSharpUsbDevice;
            const device = await requestSharpSerialDevice(usbDevice);
            state.pendingSharpUsbDevice = null;
            if (!device) return;
            await connectSharp(null, device);
            return;
        }
        const wantsGrayLink = String(state.settings?.cableModel ?? 'auto') === CABLE_GRAYLINK;
        if (wantsGrayLink) {
            state.pendingHPUsbDevice = null;
        }
        if (!wantsGrayLink && state.pendingHPUsbDevice) {
            // Start the serial chooser from this fresh click before any await
            // can consume the browser's transient user activation.
            const usbDevice = state.pendingHPUsbDevice;
            const device = await requestHPLegacySerialDevice(usbDevice);
            state.pendingHPUsbDevice = null;
            if (!device) {
                setStatus(hadWorkingConnection ? 'status_connected' : 'status_select_device', hadWorkingConnection);
                return;
            }
            await connectHPLegacy(false, null, device);
            return;
        }
        if (!wantsGrayLink && state.pendingEvoUsbDevice) {
            // Request directly from this fresh click, before module loading or
            // another WebUSB chooser can consume the transient user activation.
            const usbDevice = state.pendingEvoUsbDevice;
            const device = await requestTIEvoSerialDevice(usbDevice);
            if (!device) {
                // Cancelling also abandons this retry, so the next Connect
                // click can select any calculator, including a non-serial one.
                state.pendingEvoUsbDevice = null;
                state.pendingHPUsbDevice = null;
                setStatus(hadWorkingConnection ? 'status_connected' : 'status_select_device', hadWorkingConnection);
                return;
            }
            device.productName = usbDevice.productName || device.productName;
            state.pendingEvoUsbDevice = null;
            switchedDevice = Boolean(state.authorizedDevice && !deviceMatches(state.authorizedDevice, device));
            await releaseDeviceForSwitch(device);
            state.pendingHPUsbDevice = null;
            await connectTI(false, device);
            return;
        }
        if (!wantsGrayLink && hasWebUsbTransport()) {
            const device = await requestSupportedWebUsbDevice();
            if (!device) {
                const cancelError = new Error('No calculator selected.');
                cancelError.silent = true;
                throw cancelError;
            }
            state.pendingEvoUsbDevice = null;
            state.pendingHPUsbDevice = null;
            const detectedFamily = getWebUsbDeviceFamily(device);
            let selectedDevice = device;
            if (detectedFamily === DEVICE_FAMILY_TI) selectedDevice = await requestEvoSerialForUsbDevice(device);
            if (detectedFamily === 'zero') {
                selectedDevice = await requestZeroForUsbDevice(device);
                if (!selectedDevice || (deviceMatches(state.authorizedDevice, selectedDevice)
                    && state.zeroBackend?.opened)) return;
            }
            switchedDevice = Boolean(state.authorizedDevice && !deviceMatches(state.authorizedDevice, selectedDevice));
            await releaseDeviceForSwitch(selectedDevice);
            if (detectedFamily === 'zero') {
                await connectZero(selectedDevice);
                return;
            }
            state.authorizedDevice = selectedDevice;
            if (detectedFamily === DEVICE_FAMILY_SHARP) {
                await connectSharp(device);
                return;
            }
            if (detectedFamily === DEVICE_FAMILY_NUMWORKS) {
                await connectNumWorks(false);
                return;
            }
            if (detectedFamily === DEVICE_FAMILY_CASIO) {
                await connectCasio(false, device);
                return;
            }
            if (detectedFamily === DEVICE_FAMILY_HP_LEGACY) {
                await connectHPLegacy(false, device);
                return;
            }
            if (detectedFamily === DEVICE_FAMILY_HP_PRIME) {
                await connectHPPrime(true, device);
                return;
            }
            if (detectedFamily === DEVICE_FAMILY_TI) {
                await connectTI(false, selectedDevice);
                return;
            }
            throw new Error('The selected WebUSB calculator is not supported.');
        }
        if (!wantsGrayLink && !hasWebUsbTransport() && hasHPPrimeWebHidTransport()
            && !hasEvoWebSerialTransport()) {
            await connectHPPrime(true);
            return;
        }
        if (!wantsGrayLink && !hasWebUsbTransport() && navigator.serial) {
            const serialDevice = await requestSupportedSerialCalculatorDevice();
            if (!serialDevice) return;
            if (isHPLegacySerialDevice(serialDevice)) {
                await connectHPLegacy(false, null, serialDevice);
            } else {
                await connectTI(false, serialDevice);
            }
            return;
        }
        await connectTI(true);
    } catch (err) {
        if (err?.sharpConnectionCancelled) return;
        if (err?.sharpSerialAuthorizationRequired) {
            setStatus('status_sharp_serial_authorization_required', false);
            alert(t('status_sharp_serial_authorization_required'));
            return;
        }
        state.pendingSharpUsbDevice = null;
        if (state.connectAttempt !== connectAttempt || err?.hpLegacyConnectionCancelled) {
            return;
        }
        if (err?.hpLegacySerialAuthorizationRequired) {
            setStatus('status_hp_legacy_serial_authorization_required', false);
            log(t('status_hp_legacy_serial_authorization_required'));
            return;
        }
        state.pendingHPUsbDevice = null;
        if (err?.hpLegacySerialSelectionCancelled) {
            setStatus(hadWorkingConnection ? 'status_connected' : 'status_select_device', hadWorkingConnection);
            return;
        }
        if (err?.evoSerialAuthorizationRequired) {
            setStatus('status_evo_serial_authorization_required', false);
            log(t('status_evo_serial_authorization_required'));
            alert(t('alert_evo_serial_authorization_required'));
            return;
        }
        if (hadWorkingConnection && !switchedDevice && (state.connected || state.cableOpen || Boolean(state.handle))) {
            setStatus('status_connected', true);
        } else {
            state.activeFamily = DEVICE_FAMILY_TI;
            applyActiveFamilyUiState();
            setStatus('status_connection_failed', false);
        }
        logError(err, 'Connect failed');
    } finally {
        if (state.connectAttempt === connectAttempt) {
            state.connectAttempt = null;
            state.connectInProgress = false;
            setButtonLoading(els.btnConnect, false);
        }
    }
}

async function isReady() {
    setButtonLoading(els.btnIsReady, true);
    try {
        await authorizeDevice();
        if (promptCableMismatchResolution()) {
            return;
        }
        if (!ensureSilverlinkModelSelected()) {
            return;
        }
        const module = await initModule();
        const handle = await ensureCableOpen();
        await updateCapabilities();
        const result = await ccallAsync(module, 'is_ready', 'number', ['number'], [handle], { timeoutMs: 8000 });
        log(`isReady result: ${result}`);
    } catch (err) {
        logError(err, 'isReady failed');
    } finally {
        setButtonLoading(els.btnIsReady, false);
    }
}

async function getDeviceInfo({ automatic = false } = {}) {
    if (state?.activeFamily === 'sharp') {
        await runSharpOperation(t('sharp_info'), async backend => {
            const version = await backend.readVersion({ keepOpenOnSilentStart: automatic });
            if (state.sharpBackend !== backend) return;
            readSharpInfo(version);
        });
        return;
    }

    setButtonLoading(els.btnGetInfo, true);
    try {
        if (state.zeroBackend) {
            await runZeroOperation(t('refresh_device_info'), async backend => {
                const info = await backend.getInfo();
                if (state.zeroBackend === backend) renderZeroInfo(info);
            });
            return;
        }
        if (isHPPrimeActive()) {
            const module = await initModule();
            readHPPrimeInfo(module);
            log(t('hp_prime_info_refreshed'));
            return;
        }
        if (isHPLegacyActive()) {
            readHPLegacyInfo();
            log(t('hp_legacy_info_refreshed'));
            return;
        }
        if (isNumWorksActive()) {
            await state.numWorksBackend.refresh();
            readNumWorksInfo();
            applyNumWorksStorageSnapshot();
            log(t('numworks_info_refreshed'));
            return;
        }
        if (isCasioActive()) {
            if (state.casioFlashDrive) {
                await refreshCasioFlash(state.casioFlashDrive);
                return;
            }
            const module = await initModule();
            readCasioInfo(module);
            log(t('casio_info_refreshed'));
            return;
        }
        if (isTi92Selected()) {
            const proceed = confirm(t('confirm_replug_after_device_info'));
            if (!proceed) {
                log('Device info refresh cancelled.');
                return;
            }
        }
        await authorizeDevice();
        if (promptCableMismatchResolution()) {
            return;
        }
        if (!ensureSilverlinkModelSelected()) {
            return;
        }
        const module = await initModule();
        const handle = await ensureCableOpen();
        await updateCapabilities();
        if (updateDeviceInfoCapability(true)) {
            log(t('device_info_unsupported'));
            return;
        }
        const infoText = await ccallAsync(module, 'calc_get_info_string', 'string', ['number'], [handle], { timeoutMs: 12000 });
        const reopenNeeded = module._consume_cable_reopen_flag();
        if (reopenNeeded) {
            state.cableOpen = false;
            log('Cable session closed after device info query failure; it will reopen for the next operation.');
        }
        if (!infoText || typeof infoText !== 'string') {
            log('Device info unavailable.');
            return;
        }
        const entries = parseInfoText(infoText);
        state.deviceInfoEntries = entries;
        renderDeviceInfo(entries);
        const productName = entries.find(entry => entry.key.toLowerCase() === 'product name');
        if (productName) {
            state.deviceModelName = productName.value;
            state.deviceInfoProductName = productName.value;
        }
        updateDeviceModelDisplay(productName?.value || '');
        const modelUpdateInfo = module.ccall('consume_model_update_info', 'string', [], []);
        if (modelUpdateInfo) {
            try {
                const info = JSON.parse(modelUpdateInfo);
                const fromName = info.fromName || 'Unknown';
                const toName = info.toName || 'Unknown';
                if (fromName !== toName) {
                    log(`Calculator model updated from ${fromName} to ${toName} based on device info.`);
                    updateDeviceModelDisplay();
                }
            } catch (err) {
                console.warn('[WebTILP] Failed to parse model update info', err);
                log('Calculator model updated based on device info.');
            }
        }
        if (els.btnNspireLiveScreen) updateNspireLiveScreenControl();
        if ((state.features & FEATURE_FLAGS.OPS_CLOCK) !== 0) {
            const clockInfo = await getClockInfo(module, handle);
            const clockText = formatClockDisplay(clockInfo);
            const clockKey = buildClockRowKey();
            appendDeviceInfoRowHtml(clockKey, clockText ? clockText : 'Unknown');
        }
        log('Device info retrieved.');
    } catch (err) {
        logError(err, 'Device info failed');
    } finally {
        setButtonLoading(els.btnGetInfo, false);
    }
}

function parseClockInfo(text) {
    if (!text || typeof text !== 'string') {
        return null;
    }
    try {
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object') {
            return null;
        }
        return parsed;
    } catch {
        return null;
    }
}

function normalizeClockSettings(clockInfo) {
    const timeFormat = clockInfo?.time_format === 12 ? 12 : 24;
    let dateFormat = Number(clockInfo?.date_format);
    if (!Number.isFinite(dateFormat) || dateFormat < 1) {
        dateFormat = 1;
    }
    let state = Number(clockInfo?.state);
    if (!Number.isFinite(state)) {
        state = 1;
    }
    const timezoneMinutes = Number.isInteger(clockInfo?.timezone_minutes) ? clockInfo.timezone_minutes : null;
    return { timeFormat, dateFormat, state, timezoneMinutes };
}

function clockInfoToDate(clockInfo) {
    if (!clockInfo || typeof clockInfo !== 'object') {
        return null;
    }
    const year = Number(clockInfo.year);
    const month = Number(clockInfo.month);
    const day = Number(clockInfo.day);
    const hours = Number(clockInfo.hours);
    const minutes = Number(clockInfo.minutes);
    const seconds = Number(clockInfo.seconds);
    if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) {
        return null;
    }
    if (!Number.isFinite(hours) || !Number.isFinite(minutes) || !Number.isFinite(seconds)) {
        return null;
    }
    return new Date(year, Math.max(month - 1, 0), day, hours, minutes, seconds);
}

async function getClockInfo(module, handle) {
    const clockInfoText = await ccallAsync(module, 'calc_get_clock_json', 'string', ['number'], [handle], { timeoutMs: 8000 });
    return parseClockInfo(clockInfoText);
}

async function syncClockToNow(module, handle, offsetMinutes = 0) {
    return ccallAsync(
        module,
        'calc_sync_clock',
        'number',
        ['number', 'number'],
        [handle, offsetMinutes],
        { timeoutMs: PROGRESS_IDLE_TIMEOUT_MS, useProgress: true, progressLabel: 'Syncing clock' }
    );
}

async function syncClock() {
    setButtonLoading(els.btnSyncClock, true);
    try {
        await authorizeDevice();
        if (promptCableMismatchResolution()) {
            return;
        }
        if (!ensureSilverlinkModelSelected()) {
            return;
        }
        const module = await initModule();
        const handle = await ensureCableOpen();
        await updateCapabilities();

        if ((state.features & FEATURE_FLAGS.OPS_CLOCK) === 0) {
            log('Clock sync not supported by this calculator.');
            return;
        }

        let result = await syncClockToNow(module, handle);
        if (result !== 0) {
            log(`Clock sync failed (${formatErrorResult(module, result)}).`);
            return;
        }

        let adjusted = false;
        let targetDate = new Date();
        let afterInfo = await getClockInfo(module, handle);
        let afterDate = clockInfoToDate(afterInfo);
        if (afterDate) {
            const diffMinutes = Math.round((targetDate.getTime() - afterDate.getTime()) / 60000);
            const diffAbs = Math.abs(diffMinutes);
            if (diffAbs >= 30 && diffAbs <= 120) {
                adjusted = true;
                result = await syncClockToNow(module, handle, diffMinutes);
                if (result !== 0) {
                    log(`Clock sync failed (${formatErrorResult(module, result)}).`);
                    return;
                }
                targetDate = new Date();
                afterInfo = await getClockInfo(module, handle);
                afterDate = clockInfoToDate(afterInfo);
            }
        }

        const settings = normalizeClockSettings(afterInfo);
        const displayDate = afterDate || targetDate;
        if (adjusted) {
            log(`Clock synced (time corrected) to ${displayDate.toLocaleString()}.`);
        } else {
            log(`Clock synced to ${displayDate.toLocaleString()}.`);
        }
        updateClockInfoRow(afterInfo, settings, displayDate);
    } catch (err) {
        logError(err, 'Clock sync failed');
    } finally {
        setButtonLoading(els.btnSyncClock, false);
    }
}

function parseInfoText(text) {
    if (typeof text !== 'string') {
        return [];
    }
    return text
        .split('\n')
        .map(line => line.trim())
        .filter(line => line.length)
        .map(line => {
            const parts = line.split(':');
            const key = parts.shift().trim();
            const value = parts.join(':').trim();
            return { key, value };
        })
        .filter(entry => entry.key.length && entry.value.length);
}

function renderDeviceInfo(entries) {
    els.deviceInfoList.innerHTML = '';
    entries.forEach(entry => {
        const row = document.createElement('div');
        row.className = 'info-row';
        const valueClass = / hash$/i.test(entry.key) ? 'value hash-value' : 'value';
        const keyEl = document.createElement('div');
        keyEl.className = 'key';
        keyEl.textContent = entry.key;
        const valueEl = document.createElement('div');
        valueEl.className = valueClass;
        if (String(entry.key || '').trim().toLowerCase() === 'language id') {
            valueEl.innerHTML = formatLanguageIdHtml(entry.value);
        } else {
            valueEl.textContent = entry.value;
        }
        row.appendChild(keyEl);
        row.appendChild(valueEl);
        els.deviceInfoList.appendChild(row);
    });
    updateMemoryFromDeviceInfo(entries);
}

function appendDeviceInfoRow(key, value) {
    if (!els.deviceInfoList) {
        return;
    }
    const row = document.createElement('div');
    row.className = 'info-row';
    const valueClass = / hash$/i.test(key) ? 'value hash-value' : 'value';
    const keyEl = document.createElement('div');
    keyEl.className = 'key';
    keyEl.textContent = key;
    const valueEl = document.createElement('div');
    valueEl.className = valueClass;
    valueEl.textContent = value;
    row.appendChild(keyEl);
    row.appendChild(valueEl);
    els.deviceInfoList.appendChild(row);
}

function appendDeviceInfoRowHtml(keyHtml, valueHtml) {
    if (!els.deviceInfoList) {
        return;
    }
    const row = document.createElement('div');
    row.className = 'info-row';
    const valueClass = / hash$/i.test(keyHtml) ? 'value hash-value' : 'value';
    row.innerHTML = `<div class="key">${keyHtml}</div><div class="${valueClass}">${valueHtml}</div>`;
    els.deviceInfoList.appendChild(row);
}

function formatClockTimezone(timezoneMinutes) {
    if (!Number.isInteger(timezoneMinutes) || timezoneMinutes < -32768 || timezoneMinutes > 32767) {
        return null;
    }
    const minutes = Math.abs(timezoneMinutes);
    const hoursPart = String(Math.floor(minutes / 60)).padStart(2, '0');
    const minutesPart = String(minutes % 60).padStart(2, '0');
    return `UTC${timezoneMinutes < 0 ? '-' : '+'}${hoursPart}:${minutesPart}`;
}

function formatClockDisplayBase(date, timeFormatValue, dateFormatValue, timezoneMinutes = null) {
    if (!date) {
        return null;
    }
    const timeFormat = timeFormatValue === 12 ? '12h' : '24h';
    const dateFormat = Number(dateFormatValue);
    const dateFormatLabel = Number.isFinite(dateFormat) ? `D${dateFormat}` : 'D?';
    const timePart = `<abbr title="Clock time format">${timeFormat}</abbr>`;
    const datePart = `<abbr title="Clock date format index">${dateFormatLabel}</abbr>`;
    const timezone = formatClockTimezone(timezoneMinutes);
    const timezonePart = timezone ? `, <abbr title="Calculator UTC offset; daylight saving rules are not stored">${timezone}</abbr>` : '';
    return `${date.toLocaleString()} (${timePart}, ${datePart}${timezonePart})`;
}

function formatClockDisplay(clockInfo) {
    const date = clockInfoToDate(clockInfo);
    const timeFormatValue = clockInfo?.time_format === 12 ? 12 : 24;
    return formatClockDisplayBase(date, timeFormatValue, clockInfo?.date_format, clockInfo?.timezone_minutes);
}

function formatClockDisplayFromDate(date, settings) {
    const timeFormatValue = settings?.timeFormat === 12 ? 12 : 24;
    return formatClockDisplayBase(date, timeFormatValue, settings?.dateFormat, settings?.timezoneMinutes);
}

function buildClockRowKey() {
    return `Clock (at <abbr title="${new Date().toLocaleString()}">last refresh</abbr>)`;
}

function updateScreenshotCanvasScale() {
    const canvas = els.screenshotCanvas;
    if (!canvas || !canvas.width || !canvas.height) {
        return;
    }
    canvas.style.aspectRatio = `${canvas.width} / ${canvas.height}`;
    const parent = canvas.parentElement;
    if (!parent) {
        return;
    }
    const styles = getComputedStyle(canvas);
    let maxWidth = parent.clientWidth;
    const cssMaxWidth = parseFloat(styles.maxWidth);
    if (Number.isFinite(cssMaxWidth) && cssMaxWidth > 0) {
        maxWidth = Math.min(maxWidth, cssMaxWidth);
    }
    if (maxWidth <= 0) {
        return;
    }
    const integerScale = Math.floor(maxWidth / canvas.width);
    const displayWidth = integerScale >= 1 ? canvas.width * integerScale : maxWidth;
    canvas.style.width = `${displayWidth}px`;
    canvas.style.height = 'auto';
}

function updateClockInfoRow(clockInfo, settings, fallbackDate) {
    if (!els.deviceInfoList) {
        return false;
    }
    const rows = els.deviceInfoList.querySelectorAll('.info-row');
    let targetRow = null;
    rows.forEach(row => {
        if (targetRow) {
            return;
        }
        const keyEl = row.querySelector('.key');
        if (keyEl && keyEl.textContent.trim().startsWith('Clock (at')) {
            targetRow = row;
        }
    });
    if (!targetRow) {
        return false;
    }
    const keyEl = targetRow.querySelector('.key');
    const valueEl = targetRow.querySelector('.value');
    if (!keyEl || !valueEl) {
        return false;
    }
    const display = formatClockDisplay(clockInfo) || formatClockDisplayFromDate(fallbackDate, settings);
    keyEl.innerHTML = buildClockRowKey();
    valueEl.innerHTML = display ? display : 'Unknown';
    return true;
}

function clearDeviceData() {
    updateDeviceInfoCapability();
    state.nspireLiveScreen = null;
    state.sharpConnectionGeneration = (state.sharpConnectionGeneration || 0) + 1;
    state.sharpProgress = null;
    state.zeroProgress = null;
    state.zeroVariableSnapshot = null;
    state.hpLegacyConnectionGeneration += 1;
    state.dirlist = [];
    state.backupDirlistLoaded = false;
    state.backupDirlistGeneration++;
    state.hpFileSnapshotLoaded = false;
    state.hpFileRefreshGeneration += 1;
    state.hpFileRenderGeneration = 0;
    state.hpPrimeProtocolVersion = null;
    state.hpLegacyKermitEnabled = false;
    state.hpLegacyModelInfo = null;
    state.casioStorageSupported = false;
    state.casioFileSnapshotLoaded = false;
    state.casioFlashDrive = null;
    setSelectedFiles([]);
    state.nspireOsReceiveStarted = false;
    updateNspireOsButtons(false, false);
    renderDirlist(state.dirlist);
    updateSelectionActionButtons();
    updateKeyControlsState(false);
    els.deviceInfoList.innerHTML = '';
    els.deviceModel.textContent = 'Unknown';
    state.deviceModelName = '';
    state.deviceInfoProductName = '';
    state.deviceInfoEntries = [];
    if (els.btnNspireLiveScreen) updateNspireLiveScreenControl();
    els.memoryInfo.textContent = '—';
    els.memoryInfo.title = '';
    const canvas = els.screenshotCanvas;
    canvas.width = 0;
    canvas.height = 0;
    canvas.style.removeProperty('width');
    canvas.style.removeProperty('height');
    canvas.style.removeProperty('aspect-ratio');
    canvas.classList.remove('filled');
}

function updateMemoryFromDeviceInfo(entries) {
    const getValue = (label) => {
        const found = entries.find(entry => entry.key.toLowerCase() === label.toLowerCase());
        return found ? found.value : null;
    };
    const freeRam = getValue('Free RAM');
    const freeFlash = getValue('Free Flash');
    if (freeRam || freeFlash) {
        const parts = [];
        const rawParts = [];
        if (freeRam) {
            const ramBytes = parseLeadingBytes(freeRam);
            parts.push(`RAM ${ramBytes !== null ? formatBytes(ramBytes) : freeRam}`);
            rawParts.push(`RAM ${ramBytes !== null ? `${ramBytes}B` : freeRam}`);
        }
        if (freeFlash) {
            const flashBytes = parseLeadingBytes(freeFlash);
            parts.push(`Flash ${flashBytes !== null ? formatBytes(flashBytes) : freeFlash}`);
            rawParts.push(`Flash ${flashBytes !== null ? `${flashBytes}B` : freeFlash}`);
        }
        els.memoryInfo.textContent = parts.join(' | ');
        els.memoryInfo.title = rawParts.join(' | ');
    }
}

function parseLeadingBytes(text) {
    const match = String(text).match(/^\s*(\d+)\s*B/i);
    if (!match) {
        return null;
    }
    return Number(match[1]);
}

function setBackupDirlist(entries) {
    state.dirlist = entries ?? [];
    state.backupDirlistLoaded = entries !== null;
    renderDirlist(state.dirlist);
    els.varsPanel?.classList.toggle('hidden', entries === null);
    els.backupDirlistNote?.classList.toggle('hidden', entries === null);
}

async function transferBackupWithDirlist(module, backupPath, transfer) {
    const epoch = state.operationEpoch;
    const generation = ++state.backupDirlistGeneration;
    const isCurrent = () => epoch === state.operationEpoch && generation === state.backupDirlistGeneration;
    let result;
    try {
        result = await transfer();
    } catch (error) {
        if (isCurrent()) setBackupDirlist(null);
        throw error;
    }
    if (!isCurrent() || result === null) return result;
    if (result !== 0) {
        setBackupDirlist(null);
        return result;
    }

    const jsonPath = `/backup-dirlist-${generation}.json`;
    let entries = null;
    try {
        const parsed = await ccallAsync(module, 'calc_backup_dirlist_json', 'number', ['string', 'string'],
            [backupPath, jsonPath]);
        if (isCurrent() && parsed === 0) {
            const data = JSON.parse(module.FS.readFile(jsonPath, { encoding: 'utf8' }));
            if (Array.isArray(data.vars)) entries = data.vars;
        }
    } catch (error) {
        if (isCurrent()) console.warn('[WebTILP] Unable to read the backup variable listing', error);
    } finally {
        try { module.FS.unlink(jsonPath); } catch { /* No listing file. */ }
    }
    if (isCurrent()) {
        setBackupDirlist(entries);
        log(entries ? `Backup variable listing loaded: ${entries.length} entries.`
            : 'Cannot list this backup: its format, checksum, or variable table is invalid or unsupported.');
    }
    return result;
}

async function refreshBackupDirlist(module, handle) {
    if (state.backupDirlistInProgress) return;
    const hasBackup = (state.features & (FEATURE_FLAGS.OPS_BACKUP | FEATURE_FLAGS.FTS_BACKUP)) !== 0;
    if (!hasBackup || ![2, 6].includes(getActiveCalcModelId())) return;
    if (!confirm(t('confirm_backup_dirlist'))) return;
    state.backupDirlistInProgress = true;
    setButtonLoading(els.btnBackupDirlist, true);
    const epoch = state.operationEpoch;
    const backupPath = '/dirlist-backup.bin';
    try {
        const result = await transferBackupWithDirlist(module, backupPath, () =>
            ccallAsync(module, 'calc_recv_backup', 'number', ['number', 'string'],
                [handle, backupPath], { timeoutMs: null, useProgress: true, progressLabel: 'Receiving backup for variable listing' }));
        if (epoch === state.operationEpoch && result !== 0) {
            log(`Backup listing receive failed (${formatErrorResult(module, result)}).`);
        }
    } finally {
        try { module.FS.unlink(backupPath); } catch { /* No backup file. */ }
        try {
            if (module.FS.readFile('/last_recv_path.txt', { encoding: 'utf8' }).trim() === backupPath) {
                module.FS.unlink('/last_recv_path.txt');
            }
        } catch { /* No receive marker. */ }
        state.backupDirlistInProgress = false;
        setButtonLoading(els.btnBackupDirlist, false);
    }
}

function beginNspireDirlistPreview(module) {
    const epoch = state.operationEpoch;
    const selectionKeys = getSelectedVarKeys();
    const preview = { entries: [], finish };
    let renderTimer;
    const isCurrent = () => state.nspireDirlistPreview === preview
        && state.module === module && state.operationEpoch === epoch;
    const onUpdate = (json, resetFolder) => {
        if (!isCurrent()) return;
        try {
            if (json !== null) {
                preview.entries.push(JSON.parse(json));
            } else {
                // NNSE retries the current folder before enumerating its children.
                preview.entries = preview.entries.filter(entry => entry.folder !== resetFolder);
            }
        } catch (error) {
            console.warn('[WebTILP] Ignoring invalid Nspire directory entry.', error);
            return;
        }
        // The table rebuilds its sorted tree. Batch adjacent USB replies.
        if (renderTimer === undefined) {
            renderTimer = setTimeout(() => {
                renderTimer = undefined;
                if (isCurrent()) renderDirlist(state.dirlist);
            }, 80);
        }
    };

    function finish() {
        clearTimeout(renderTimer);
        if (module.__nspireDirlistUpdate === onUpdate) module.__nspireDirlistUpdate = null;
        if (state.nspireDirlistPreview === preview) {
            const current = isCurrent();
            state.nspireDirlistPreview = null;
            if (current) renderDirlist(state.dirlist, selectionKeys);
        }
    }

    state.nspireDirlistPreview = preview;
    module.__nspireDirlistUpdate = onUpdate;
    renderDirlist(state.dirlist);
    return preview;
}

async function refreshDirlist({ manual = false } = {}) {
    if (state?.activeFamily === 'sharp') {
        if (!getSharpCapabilities().directory) { log(t('sharp_legacy_limits')); return; }
        await runSharpOperation(t('sharp_list'), async backend => {
            const entries = await backend.listVariables();
            if (state.sharpBackend !== backend) return;
            state.dirlist = entries; renderDirlist(entries);
        });
        return;
    }

    if (isNspireActive() && els.btnRefreshDirlist?.classList.contains('loading')) return;
    setButtonLoading(els.btnRefreshDirlist, true);
    try {
        if (state.zeroBackend) {
            await runZeroOperation(t('loading_dirlist'), backend => refreshZeroFiles(backend, manual));
            return;
        }
        if (isHPPrimeActive()) {
            const module = await initModule();
            const refresh = beginHPPrimeFileSnapshot(module);
            let result;
            try {
                result = await ccallAsync(module, 'hp_prime_refresh_files', 'number', [], [], {
                    timeoutMs: null,
                    useProgress: true,
                    progressLabel: t('hp_prime_progress_loading_files')
                });
            } catch (error) {
                finishHPPrimeFileSnapshot(module, refresh, false);
                throw error;
            }
            if (result !== 0) {
                finishHPPrimeFileSnapshot(module, refresh, false);
                log(tFormat('hp_prime_file_listing_failed', {
                    error: formatHPPrimeError(module, result)
                }));
                return;
            }
            const count = finishHPPrimeFileSnapshot(module, refresh, true);
            log(tFormat('hp_prime_snapshot_loaded', { count }));
            return;
        }
        if (isHPLegacyActive()) {
            if (!state.hpLegacyKermitEnabled) {
                log(t('hp_legacy_kermit_not_selected'));
                return;
            }
            const directory = await state.hpLegacyBackend.refresh();
            state.dirlist = state.hpLegacyBackend.listEntries();
            renderDirlist(state.dirlist);
            log(tFormat('hp_legacy_files_loaded', {
                count: state.dirlist.length,
                path: directory.path || 'HOME'
            }));
            return;
        }
        if (isNumWorksActive()) {
            await state.numWorksBackend.refresh();
            readNumWorksInfo();
            const count = applyNumWorksStorageSnapshot();
            log(tFormat('numworks_scripts_refreshed', { count }));
            return;
        }
        if (isCasioActive()) {
            if (state.casioFlashDrive) {
                await refreshCasioFlash(state.casioFlashDrive);
                return;
            }
            if (!state.casioStorageSupported) {
                log(t('casio_storage_protocol_unavailable'));
                return;
            }
            const module = await initModule();
            state.casioFileSnapshotLoaded = false;
            const result = await ccallAsync(module, 'casio_refresh_files', 'number', [], [], {
                timeoutMs: null,
                useProgress: true,
                progressLabel: t('casio_progress_loading_files')
            });
            if (result !== 0) {
                log(tFormat('casio_file_listing_failed', {
                    error: formatCasioError(module, result)
                }));
                return;
            }
            const count = applyCasioStorageSnapshot(module);
            readCasioInfo(module);
            log(tFormat('casio_files_loaded', { count }));
            return;
        }
        await authorizeDevice();
        const module = await initModule();
        const handle = await ensureHandle();
        await updateCapabilities();
        if ((state.features & FEATURE_FLAGS.OPS_DIRLIST) === 0) {
            if (manual) await refreshBackupDirlist(module, handle);
            return;
        }
        const preview = isNspireActive() ? beginNspireDirlistPreview(module) : null;
        try {
            const result = await ccallAsync(module, 'calc_dirlist_json', 'number', ['number', 'string', 'number'],
                [handle, '/dirlist.json', Number(Boolean(preview))],
                { timeoutMs: null, useProgress: true, progressLabel: t('loading_dirlist') });
            if (result !== 0) {
                log(`Dirlist failed (${formatErrorResult(module, result)}).`);
                return;
            }
            const data = module.FS.readFile('/dirlist.json', { encoding: 'utf8' });
            const parsed = JSON.parse(data);
            state.dirlist = [...parsed.vars, ...parsed.apps];
            if ([8, 9, 10, 11, 12, 14].includes(getActiveCalcModelId())) {
                state.expandedFolders.add('main');
            }
            if (!preview) renderDirlist(state.dirlist);
            if (parsed.memory && parsed.memory.ok) {
                const ramInfo = formatMemoryValue(parsed.memory.ram_free);
                const flashInfo = formatMemoryValue(parsed.memory.flash_free);
                els.memoryInfo.textContent = `RAM ${ramInfo.display} | Flash ${flashInfo.display}`;
                els.memoryInfo.title = `RAM ${ramInfo.raw} | Flash ${flashInfo.raw}`;
            }
            log(`Dirlist loaded: ${state.dirlist.length} entries.`);
        } finally {
            preview?.finish();
        }
    } catch (err) {
        logError(err, 'Dirlist failed');
    } finally {
        setButtonLoading(els.btnRefreshDirlist, false);
    }
}

function renderDirlist(entries, selectionKeys) {
    const preview = state.nspireDirlistPreview;
    const filter = (els.filterInput.value || '').toLowerCase();
    const showLocation = !isNspireActive() && !isHPPrimeActive()
        && !isNumWorksActive() && !isCasioActive() && !state.zeroBackend;
    const showKind = !isNspireActive() && !isHPPrimeActive()
        && !isNumWorksActive() && !isCasioActive() && !state.zeroBackend;
    const table = els.varTableBody.closest('table');
    if (table) {
        table.classList.toggle('hide-location', !showLocation);
        table.classList.toggle('hide-kind', !showKind);
    }
    if (els.folderSticky) {
        els.folderSticky.classList.toggle('hide-kind', !showKind);
        els.folderSticky.classList.toggle('hide-location', !showLocation);
    }
    renderTableView(preview?.entries ?? entries, filter, selectionKeys, Boolean(preview));
    updateStickyFolderHeader();
    updateSelectionActionButtons();
}

function calcSupportsFolders() {
    if (state?.activeFamily === 'sharp') return false;

    return (state.features & FEATURE_FLAGS.FTS_FOLDER) !== 0;
}

function isListEntry(entry) {
    return String(entry.type_name || '').toLowerCase().includes('list');
}

function isMatrixEntry(entry) {
    return String(entry.type_name || '').toLowerCase().includes('matrix');
}

function isBuiltInListName(name) {
    return /^L(?:[1-6]|[₁₂₃₄₅₆])$/i.test(name);
}

function canPreviewVariable(entry, modelId = getActiveCalcModelId()) {
    if (!entry || entry.is_folder === 1) {
        return false;
    }
    if (getHPPrimePreviewKind(entry)) {
        return true;
    }
    if (entry.kind === 'sharp') {
        return getSharpCapabilities().sourceConversion && Boolean(entry.category && entry.selector?.length === 11 && globalThis.WebTILPSharpFiles);
    }
    if (entry.kind === 'zero-var') return typeof entry.text === 'string';
    if (entry.kind === 'zero') return Boolean(globalThis.WebTILPZeroPreview?.exchangePreviewKind(entry));
    if (entry.kind === 'numworks') {
        return !entry.invalid;
    }
    if (entry.kind !== 'var') {
        return false;
    }
    if (!TIVARS_PREVIEW_CALC_MODELS.has(modelId)) {
        return false;
    }
    const typeId = Number(entry.type);
    return EVO_PYTHON_CALC_MODELS.has(modelId)
        ? TIVARS_EVO_PREVIEW_TYPES.has(typeId)
        : TIVARS_LEGACY_PREVIEW_TYPES.has(typeId);
}

function getEntryExtension(entry) {
    const supplied = String(entry?.extension || '').trim().replace(/^\./, '');
    if (supplied) {
        return supplied.toLowerCase();
    }
    const name = String(entry?.name || '');
    const dot = name.lastIndexOf('.');
    return dot >= 0 && dot < name.length - 1
        ? name.slice(dot + 1).toLowerCase() : '';
}

function getHPPrimePreviewKind(entry) {
    if (!entry || (entry.kind !== 'hp' && entry.kind !== 'hp-app-child')) {
        return '';
    }
    const extension = getEntryExtension(entry);
    if (HP_PRIME_TEXT_PREVIEW_EXTENSIONS.has(extension)) {
        return 'text';
    }
    return extension === 'png' ? 'image' : '';
}

function formatVariableDisplayName(entry) {
    const name = entry.filename || entry.name || '';
    if (entry.kind === 'sharp' || entry.kind === 'hp-legacy' || entry.kind === 'backup-var' || entry.kind === 'zero-var') {
        return name;
    }
    if (entry.kind === 'numworks') {
        return `${name}.py`;
    }
    if (calcSupportsFolders() || entry.is_folder === 1) {
        return name;
    }
    if (isListEntry(entry) && !isBuiltInListName(name)) {
        return `ʟ${name}`;
    }
    if (isMatrixEntry(entry)) {
        return /^\[.*\]$/.test(name) ? name : `[${name}]`;
    }
    return name;
}

function renderTableView(entries, filter, selectionKeys = getSelectedVarKeys(), preview = false) {
    const previewModelId = getActiveCalcModelId();
    els.varTableBody.innerHTML = '';
    const tree = buildTree(entries);
    state.folderSizeMap = new Map();

    const entryMatchesFilter = (entry) => {
        if (!filter) {
            return true;
        }
        const hay = `${entry.filename || entry.name} ${entry.type} ${entry.type_name || ''} ${entry.kind}`.toLowerCase();
        return hay.includes(filter);
    };

    const nodeHasMatch = (node) => {
        if (!filter) {
            return true;
        }
        if (node.entry) {
            if (node.entry.is_folder === 1) {
                const nameHay = (node.entry.name || node.name || '').toLowerCase();
                if (nameHay.includes(filter)) {
                    return true;
                }
            } else if (entryMatchesFilter(node.entry)) {
                return true;
            }
        }
        if (node.children) {
            return node.children.some(child => nodeHasMatch(child));
        }
        return false;
    };

    const buildSyntheticFolderEntry = (node) => {
        const path = node.path || node.name || '';
        const parts = path.split('/').filter(Boolean);
        const name = parts.pop() || node.name || 'Folder';
        const folder = parts.join('/');
        return {
            name,
            folder,
            type: 0,
            type_name: 'Directory',
            size: 0,
            kind: 'folder',
            is_folder: 1,
            attr: 0
        };
    };

    const renderTableRow = (entry, depth, options = {}) => {
        const isArchived = entry.attr === 3;
        const isFolder = entry.is_folder === 1;
        const location = entry.kind === 'hp-legacy'
            ? '-' : (entry.kind === 'app' ? 'Flash' : (isArchived ? 'Archive' : 'RAM'));
        const typeLabel = isFolder
            ? (entry.hpAppRoot ? entry.type_name : 'Directory')
            : (entry.type_name || `Unknown (${entry.type})`);
        const sizeValue = Number(entry.size) || 0;
        const sizeLabel = options.sizeLabel ?? (entry.kind === 'sharp' && !entry.size ? '—' : isFolder ? '-'
            : (entry.kind === 'hp-legacy' && entry.hpSize
                ? `${entry.hpSize}B` : formatBytes(sizeValue)));
        const indentBars = depth > 0
            ? `<span class="indent-bars">${'<span class="indent-bar"></span>'.repeat(depth)}</span>`
            : '';
        const kindLabel = isFolder
            ? (entry.hpAppRoot ? 'hp' : 'folder')
            : (entry.kind === 'backup-var' ? 'var' : (entry.kind || ''));
        const safeTypeLabel = escapeHtml(typeLabel);
        const safeLocation = escapeHtml(isFolder ? '-' : location);
        const safeKindLabel = escapeHtml(kindLabel);
        const safeFolderCell = escapeHtml(entry.folder || '-') || '-';
        const sizeHtml = options.sizeLabel ? options.sizeLabel : escapeHtml(sizeLabel);
        const row = document.createElement('tr');
        const normalizedFolderPath = normalizeFolderPath(getEntryFolderPath(entry));
        const safeName = escapeHtml(formatVariableDisplayName(entry));
        const appContainerInvalid = entry.kind === 'hp'
            && entry.hpAppContainerValid === false;
        const integrityTitle = entry.kind === 'numworks'
            ? t('numworks_malformed_record')
            : (appContainerInvalid
                ? t('hp_prime_app_invalid_container')
                : 'CRC validation failed; the cached data may be corrupt');
        const integrityWarning = entry.invalid || appContainerInvalid
            ? `<span class="integrity-warning" title="${escapeHtml(integrityTitle)}" aria-label="Integrity validation failed">⚠ ${entry.kind === 'numworks' ? 'DATA' : (appContainerInvalid ? 'APP' : 'CRC')}</span>`
            : '';
        const safeFolderPath = escapeHtml(normalizedFolderPath);
        row.dataset.folderTarget = normalizedFolderPath;
        row.dataset.isFolder = isFolder ? '1' : '0';
        row.dataset.folderPath = normalizedFolderPath;
        row.dataset.depth = String(depth);
        row.dataset.hpAppRoot = entry.hpAppRoot ? '1' : '0';
        if (entry.hpAppRoot) {
            row.title = t('hp_prime_app_folder_hint');
        }
        row.classList.toggle('integrity-invalid', Boolean(entry.invalid || appContainerInvalid));
        const previewOnly = entry.kind === 'backup-var' || entry.kind === 'zero-var';
        const mutableStorageEntry = state?.activeFamily !== 'sharp' && !isHPLegacyActive()
            && !previewOnly
            && !(isCasioActive() && isFolder);
        const canRename = mutableStorageEntry
            && ((entry.hpAppChildEditable && state.hpFileSnapshotLoaded)
                || (state.features & FEATURE_FLAGS.OPS_RENAME) !== 0);
        const canDelete = mutableStorageEntry
            && ((entry.hpAppChildEditable && state.hpFileSnapshotLoaded)
                || (state.features & FEATURE_FLAGS.OPS_DELVAR) !== 0);
        const canPreview = canPreviewVariable(entry, previewModelId);
        const rowActions = preview ? '' : `
            <div class="row-actions">
                ${canPreview ? `<button class="btn ghost btn-inline action-preview" title="${escapeHtml(t('preview'))}" aria-label="${escapeHtml(t('preview'))}">${themeIconMarkup('eye', '👁️')}</button>` : ''}
                ${previewOnly || (isHPLegacyActive() && isFolder) ? '' : `<button class="btn ghost btn-inline action-download" title="Download">${themeIconMarkup('download', '⬇️')}</button>`}
                ${canRename ? `<button class="btn ghost btn-inline action-rename" title="Rename">${themeIconMarkup('edit-2', '✏️')}</button>` : ''}
                ${canDelete ? `<button class="btn ghost btn-inline action-delete" title="Delete">${themeIconMarkup('trash-2', '🗑️')}</button>` : ''}
            </div>`;
        const toggleButton = isFolder
            ? `<button class="folder-toggle" type="button" data-folder-path="${safeFolderPath}" aria-label="${options.expanded ? 'Collapse folder' : 'Expand folder'}">${options.expanded ? '▾' : '▸'}</button>`
            : '';
        const displayName = isFolder
            ? `<span class="folder-icon" data-folder-path="${safeFolderPath}">${themeIconMarkup('folder', '📂')}</span> ${safeName}`
            : `${safeName}${integrityWarning}`;
        const summaryText = options.summary ? `<em class="folder-summary">(${options.summary})</em>` : '';
        row.innerHTML = `
            <td><input type="checkbox" ${preview || previewOnly ? 'disabled' : ''} data-name="" data-folder="" data-folder-path="" data-is-folder="${isFolder ? '1' : '0'}" data-type="${entry.type}" data-kind=""></td>
            <td>
                <div class="name-cell">
                    <div class="name-left">${indentBars}${toggleButton}<span class="name-label">${displayName}${summaryText}</span></div>
                    ${rowActions}
                </div>
            </td>
            <td>${safeTypeLabel}</td>
            <td title="${isFolder || entry.kind === 'sharp' && !entry.size ? '' : `${sizeValue} bytes`}">${sizeHtml}</td>
            <td>${safeLocation}</td>
            <td>${safeFolderCell}</td>
            <td>${safeKindLabel}</td>
        `;
        const checkbox = row.querySelector('input[type="checkbox"]');
        if (checkbox) {
            checkbox.dataset.name = entry.name || '';
            checkbox.dataset.filename = entry.filename || '';
            checkbox.dataset.folder = entry.folder || '';
            checkbox.dataset.nameHex = entry.name_hex ?? '';
            checkbox.dataset.folderHex = entry.folder_hex ?? '';
            checkbox.dataset.folderPath = normalizedFolderPath;
            checkbox.dataset.kind = isFolder ? 'folder' : (entry.kind || '');
            checkbox.dataset.typeName = entry.type_name || '';
            checkbox.dataset.size = String(sizeValue);
            checkbox.dataset.hpIndex = entry.hpIndex == null ? '' : String(entry.hpIndex);
            checkbox.dataset.hpAppRoot = entry.hpAppRoot ? '1' : '0';
            checkbox.dataset.hpAppChildIndex = entry.hpAppChildIndex == null
                ? '' : String(entry.hpAppChildIndex);
            checkbox.dataset.hpAppPartKind = entry.hpAppPartKind || '';
            checkbox.dataset.hpAppChildEditable = entry.hpAppChildEditable ? '1' : '0';
            checkbox.dataset.extension = entry.extension || '';
            checkbox.dataset.invalid = entry.invalid ? '1' : '0';
            checkbox.dataset.numWorksName = entry.numWorksName || '';
        }
        els.varTableBody.appendChild(row);
    };

    const sortNodes = (nodes) => {
        const key = state.sort.key;
        const dir = state.sort.dir;
        const useDefaultFlatSort = !state.sort.userDefined && !calcSupportsFolders();
        return [...nodes].sort((a, b) => {
            const entryA = a.entry || buildSyntheticFolderEntry(a);
            const entryB = b.entry || buildSyntheticFolderEntry(b);
            if (useDefaultFlatSort) {
                return compareEntriesByDefaultFlatOrder(entryA, entryB);
            }
            return compareEntries(entryA, entryB, key, dir);
        });
    };

    const collectFolderSizes = (node) => {
        const isFolderNode = (node.entry && node.entry.is_folder === 1) || (!node.entry && node.children);
        if (!isFolderNode) {
            if (node.entry) {
                return Number(node.entry.size) || 0;
            }
            return 0;
        }
        const children = node.children || [];
        const folderEntry = node.entry || buildSyntheticFolderEntry(node);
        const childrenTotal = children.reduce(
            (sum, child) => sum + collectFolderSizes(child), 0);
        const total = folderEntry.hpAppRoot
            ? Number(folderEntry.size) || childrenTotal
            : childrenTotal;
        const folderPath = normalizeFolderPath(getEntryFolderPath(folderEntry));
        state.folderSizeMap.set(folderPath, total);
        return total;
    };

    tree.forEach(node => collectFolderSizes(node));

    const renderTableNode = (node, depth, forceShowChildren) => {
        const isFolderNode = (node.entry && node.entry.is_folder === 1) || (!node.entry && node.children);
        if (isFolderNode) {
            const folderEntry = node.entry || buildSyntheticFolderEntry(node);
            const folderName = folderEntry.name || node.name || 'Folder';
            const matchesFolder = filter ? folderName.toLowerCase().includes(filter) : false;
            const shouldShow = !filter || forceShowChildren || matchesFolder || nodeHasMatch(node);
            if (!shouldShow) {
                return false;
            }
            const folderPath = normalizeFolderPath(getEntryFolderPath(folderEntry));
            const expanded = state.expandedFolders?.has(folderPath) || (filter && nodeHasMatch(node)) || forceShowChildren;
            const children = node.children || [];
            const childStats = children.reduce((acc, child) => {
                const childIsFolder = (child.entry && child.entry.is_folder === 1) || (!child.entry && child.children);
                if (childIsFolder) {
                    acc.folders += 1;
                } else {
                    acc.files += 1;
                }
                return acc;
            }, { folders: 0, files: 0 });
            const summaryParts = [];
            if (childStats.folders) {
                summaryParts.push(`${childStats.folders} subfolder${childStats.folders === 1 ? '' : 's'}`);
            }
            if (childStats.files) {
                summaryParts.push(`${childStats.files} file${childStats.files === 1 ? '' : 's'}`);
            }
            const summary = summaryParts.length ? `contains ${summaryParts.join(' and ')}` : (preview ? '' : 'empty');
            const totalSize = state.folderSizeMap.get(folderPath) ?? 0;
            const sizeLabel = preview && !children.length ? '' : `<em class="folder-size">(${formatBytes(totalSize)} total)</em>`;
            renderTableRow(folderEntry, depth, { expanded, summary, sizeLabel });
            if (expanded) {
                const sortedChildren = sortNodes(children);
                const childForce = forceShowChildren || matchesFolder;
                sortedChildren.forEach(child => {
                    renderTableNode(child, depth + 1, childForce);
                });
            }
            return true;
        }

        if (node.entry) {
            if (!forceShowChildren && !entryMatchesFilter(node.entry)) {
                return false;
            }
            renderTableRow(node.entry, depth);
            return true;
        }

        return false;
    };

    sortNodes(tree).forEach(node => {
        renderTableNode(node, 0, false);
    });
    applySelectionKeys(selectionKeys, els.varTableBody);
}

function getVariableTypeSortRank(entry) {
    if (entry.kind === 'app') {
        return 8;
    }
    const typeName = String(entry.type_name || '').toLowerCase();
    if (typeName.includes('program')) {
        return 0;
    }
    if (typeName.includes('python')) {
        return 1;
    }
    if (typeName.includes('list')) {
        return 2;
    }
    if (typeName.includes('matrix')) {
        return 3;
    }
    if (typeName.includes('equation')) {
        return 4;
    }
    if (typeName.includes('app var') || typeName.includes('appvar')) {
        return 5;
    }
    if (typeName.includes('real')) {
        return 6;
    }
    if (typeName.includes('string')) {
        return 7;
    }
    return 100;
}

function compareEntriesByDefaultFlatOrder(a, b) {
    const rankDiff = getVariableTypeSortRank(a) - getVariableTypeSortRank(b);
    if (rankDiff !== 0) {
        return rankDiff;
    }
    const nameDiff = String(a.name || '').localeCompare(String(b.name || ''));
    if (nameDiff !== 0) {
        return nameDiff;
    }
    return (Number(a.size) || 0) - (Number(b.size) || 0);
}

function compareEntries(a, b, key, dir) {
    const factor = dir === 'asc' ? 1 : -1;
    const getLocation = entry => entry.kind === 'app' ? 'Flash' : (entry.attr === 3 ? 'Archive' : 'RAM');
    const getSizeValue = (entry) => {
        if (entry.is_folder === 1) {
            const folderPath = normalizeFolderPath(getEntryFolderPath(entry));
            return state.folderSizeMap?.get(folderPath) ?? 0;
        }
        return Number(entry.size) || 0;
    };
    const valueA = (() => {
        switch (key) {
            case 'name': return a.name || '';
            case 'type': return a.type_name || `Unknown (${a.type})`;
            case 'size': return getSizeValue(a);
            case 'location': return getLocation(a);
            case 'folder': return a.folder || '';
            default: return a.name || '';
        }
    })();
    const valueB = (() => {
        switch (key) {
            case 'name': return b.name || '';
            case 'type': return b.type_name || `Unknown (${b.type})`;
            case 'size': return getSizeValue(b);
            case 'location': return getLocation(b);
            case 'folder': return b.folder || '';
            default: return b.name || '';
        }
    })();

    if (typeof valueA === 'number' && typeof valueB === 'number') {
        const diff = (valueA - valueB) * factor;
        if (diff !== 0) {
            return diff;
        }
        return String(a.name || '').localeCompare(String(b.name || '')) * factor;
    }
    const diff = String(valueA).localeCompare(String(valueB)) * factor;
    if (diff !== 0) {
        return diff;
    }
    return String(a.name || '').localeCompare(String(b.name || '')) * factor;
}

function buildTree(entries) {
    const root = new Map();
    const ensureFolderPath = (path, entry = null) => {
        if (!path) {
            return;
        }
        const segments = path.split('/').filter(Boolean);
        let cursor = root;
        segments.forEach((seg, idx) => {
            if (!cursor.has(seg)) {
                cursor.set(seg, { name: seg, children: new Map(), entries: [], isFolder: true, entry: null });
            }
            if (entry && idx === segments.length - 1) {
                cursor.get(seg).entry = entry;
            }
            cursor = cursor.get(seg).children;
        });
    };
    entries.forEach(entry => {
        if (entry.is_folder === 1) {
            ensureFolderPath(getEntryFolderPath(entry), entry);
            return;
        }
        const folder = entry.folder || '';
        ensureFolderPath(folder);
        const segments = folder ? folder.split('/') : [];
        let cursor = root;
        segments.forEach(seg => {
            cursor = cursor.get(seg).children;
        });
        if (!cursor.has('__entries__')) {
            cursor.set('__entries__', { entries: [] });
        }
        cursor.get('__entries__').entries.push(entry);
    });

    function mapToNodes(map, prefix) {
        const nodes = [];
        map.forEach((value, key) => {
            if (key === '__entries__') {
                value.entries.forEach(entry => nodes.push({ entry }));
            } else {
                const path = prefix ? `${prefix}/${value.name}` : value.name;
                nodes.push({
                    name: value.name,
                    path,
                    children: mapToNodes(value.children, path),
                    entry: value.entry || null
                });
            }
        });
        return nodes.sort((a, b) => (a.name || a.entry.name).localeCompare(b.name || b.entry.name));
    }

    return mapToNodes(root, '');
}

function getEntryFolderPath(entry) {
    const parent = entry.folder || '';
    if (entry.is_folder === 1) {
        return parent ? `${parent}/${entry.name}` : entry.name;
    }
    return parent;
}

function clearDropHighlight() {
    if (currentDropTarget) {
        currentDropTarget.classList.remove('drop-target');
        currentDropTarget = null;
    }
}

function setDropHighlight(target) {
    if (!target || target === currentDropTarget) {
        return;
    }
    clearDropHighlight();
    currentDropTarget = target;
    currentDropTarget.classList.add('drop-target');
}

function hasFileDrag(event) {
    const dt = event.dataTransfer;
    if (!dt) {
        return false;
    }
    const types = dt.types ? Array.from(dt.types) : [];
    if (types.includes('Files')) {
        return true;
    }
    if (dt.files && dt.files.length) {
        return true;
    }
    if (dt.items && dt.items.length) {
        return Array.from(dt.items).some(item => item.kind === 'file');
    }
    return false;
}

function setSelectedFiles(files, sourceLabel) {
    const sharpProfile = state.sharpBackend?.profile || (String(state.settings?.calcModel).startsWith('sharp-')
        ? getSharpModelProfile() : {family: 'celk4'});
    if (sharpProfile.family === 'celk1' && Array.from(files || []).some(file =>
        !(sharpProfile.nativeExtensions || []).includes(String(file.name).split('.').pop().toLowerCase()))) {
        state.selectedFiles = [];
        if (els.fileInput) els.fileInput.value = '';
        updateSendFilesButtonState();
        log(t('sharp_legacy_limits'));
        return;
    }
    if (state.activeFamily === DEVICE_FAMILY_SHARP && !getSharpCapabilities().send) {
        state.selectedFiles = [];
        if (els.fileInput) els.fileInput.value = '';
        updateSendFilesButtonState();
        log(t('sharp_legacy_limits'));
        return;
    }
    state.selectedFiles = Array.from(files || []);
    if (els.fileInput) {
        if (state.selectedFiles.length) {
            try {
                const dataTransfer = new DataTransfer();
                state.selectedFiles.forEach(file => dataTransfer.items.add(file));
                els.fileInput.files = dataTransfer.files;
            } catch {
                // Some browsers disallow programmatic file assignment.
            }
        } else {
            els.fileInput.value = '';
        }
    }
    if (state.selectedFiles.length) {
        const suffix = sourceLabel ? ` from ${sourceLabel}` : '';
        log(`Loaded ${state.selectedFiles.length} file(s)${suffix}.`);
    }
    updateSendFilesButtonState();
    if (state.selectedFiles.length && (sourceLabel === 'drop' || sourceLabel === 'file picker')) {
        withTransferCelebration('send', sendSelectedFiles);
    }
}

document.addEventListener('click', event => {
    const row = event.target.closest('tr');
    if (row && row.closest('#varTableBody')) {
        return;
    }
    document.querySelectorAll('#varTableBody tr.is-active').forEach(activeRow => {
        activeRow.classList.remove('is-active');
    });
});

function updateSendFilesButtonState() {
    if (!els.btnSendFiles) {
        return;
    }
    const hasFiles = state.selectedFiles.length || (els.fileInput && els.fileInput.files && els.fileInput.files.length);
    const available = (!isCasioActive() || state.casioStorageSupported)
        && (!isHPLegacyActive() || state.hpLegacyKermitEnabled)
        && (state.activeFamily !== DEVICE_FAMILY_SHARP || getSharpCapabilities().send);
    els.btnSendFiles.disabled = !hasFiles || !available;
    els.btnSendFiles.classList.toggle('primary', !!hasFiles && available);
    els.btnSendFiles.classList.toggle('subtle', !hasFiles || !available);
    els.btnSendFiles.classList.toggle('send-idle', !hasFiles || !available);
}

function updateSelectionActionButtons() {
    const selectionCount = getSelectedVarInputs().length;
    const hasSelection = selectionCount > 0;
    if (els.btnRecvSelected) {
        els.btnRecvSelected.disabled = !hasSelection;
    }
    if (els.btnDeleteSelected) {
        const disabled = !hasSelection || state?.activeFamily === 'sharp' || isHPPrimeActive()
            || isHPLegacyActive() || Boolean(state.casioFlashDrive);
        els.btnDeleteSelected.disabled = disabled;
        els.btnDeleteSelected.classList.toggle('disabled', disabled);
    }
    if (els.selectAllVars) {
        els.selectAllVars.disabled = Boolean(state.nspireDirlistPreview);
        const allInputs = Array.from(els.varTableBody.querySelectorAll('input[type="checkbox"]:not(:disabled)'));
        if (!allInputs.length) {
            els.selectAllVars.checked = false;
            els.selectAllVars.indeterminate = false;
        } else {
            const checkedCount = allInputs.filter(input => input.checked).length;
            els.selectAllVars.checked = checkedCount === allInputs.length;
            els.selectAllVars.indeterminate = checkedCount > 0 && checkedCount < allInputs.length;
        }
    }
}

function updateKeyControlsState(enabled) {
    if (!els.keysPanel) {
        return;
    }
    els.keysPanel.classList.toggle('hidden', !enabled);
    if (els.keyCodeInput) {
        els.keyCodeInput.disabled = !enabled;
    }
    if (els.btnSendKey) {
        els.btnSendKey.disabled = !enabled;
    }
    document.querySelectorAll('.key-quick').forEach(button => {
        button.disabled = !enabled;
    });
}

function parseKeyCode(input) {
    const raw = String(input || '').trim();
    if (!raw) {
        return null;
    }
    const normalized = raw.replace(/\s+/g, '').toLowerCase();
    const config = getActiveKeyMapConfig();
    if (config?.byName) {
        if (config.byName.has(normalized)) {
            return config.byName.get(normalized);
        }
        if (normalized.startsWith('k')) {
            const stripped = normalized.slice(1);
            if (config.byName.has(stripped)) {
                return config.byName.get(stripped);
            }
        }
    }
    const isHex = /^0x/i.test(raw) || /[a-f]/i.test(raw);
    // An unavailable key name must not be sent as its numeric prefix.
    if (!(isHex ? /^(?:0x)?[0-9a-f]+$/i : /^\d+$/).test(raw)) return null;
    const value = Number.parseInt(raw, isHex ? 16 : 10);
    return value <= 0xffffffff ? value : null;
}

async function sendKey(code) {
    if (isNumWorksActive()) {
        log(t('numworks_keys_unavailable'));
        return;
    }
    if (isCasioActive()) {
        log(t('casio_keys_unavailable'));
        return;
    }
    const key = parseKeyCode(code);
    if (key === null) {
        log('Enter a valid key code (hex like 0x05 or decimal).');
        return;
    }
    try {
        if (isHPPrimeActive()) {
            if (key > 50) {
                log(t('hp_prime_key_range'));
                return;
            }
            const module = await initModule();
            const result = await ccallAsync(module, 'hp_prime_send_key', 'number',
                ['number'], [key], { timeoutMs: 12000 });
            if (result !== 0) {
                log(tFormat('hp_prime_key_send_failed', {
                    error: formatHPPrimeError(module, result)
                }));
                return;
            }
            log(tFormat('hp_prime_key_sent', {
                key,
                hex: key.toString(16).toUpperCase()
            }));
            return;
        }
        await authorizeDevice();
        if (!ensureSilverlinkModelSelected()) {
            return;
        }
        const module = await initModule();
        const handle = await ensureCableOpen();
        if ((state.features & FEATURE_FLAGS.OPS_KEYS) === 0) {
            log('Remote key/action sending is not supported by this calculator.');
            return;
        }
        const result = await ccallAsync(module, 'calc_send_key', 'number', ['number', 'number'], [handle, key], { timeoutMs: 12000 });
        if (result !== 0) {
            log(`Failed to send key (${formatErrorResult(module, result)}).`);
            return;
        }
        log(`Sent key 0x${key.toString(16).toUpperCase()}.`);
    } catch (err) {
        logError(err, 'Send key failed');
    }
}

function setDropzoneActive(active) {
    if (dropzoneActive === active) {
        return;
    }
    dropzoneActive = active;
    const dropzone = document.getElementById('dropzone');
    if (dropzone) {
        dropzone.classList.toggle('drag-over', active);
    }
}

function getDroppedFiles(event) {
    const files = event.dataTransfer?.files;
    if (files && files.length) {
        return Array.from(files);
    }
    const items = event.dataTransfer?.items;
    if (!items || !items.length) {
        return [];
    }
    const result = [];
    Array.from(items).forEach(item => {
        if (item.kind === 'file') {
            const file = item.getAsFile();
            if (file) {
                result.push(file);
            }
        }
    });
    return result;
}

// CK's .hpappdir representation stores the three core sections separately.
// The calculator receives one APP payload: BE lengths, unchanged core bytes,
// then resource sections containing a NUL-terminated UTF-16LE name and bytes.
async function packHPPrimeAppDirectory(folder, files) {
    const invalid = () => new Error(tFormat('hp_prime_app_folder_invalid', { folder }));
    if (!/\.hpappdir$/i.test(folder)) throw invalid();
    const appName = folder.slice(0, -9);
    if (!appName || /[\/\\\x00-\x1f]/.test(appName) || appName.length > 128) throw invalid();
    const entries = new Map();
    for (const file of files) {
        const name = file.name;
        // Finder metadata is not calculator application content.
        if (name === '.DS_Store' || name.startsWith('._')) continue;
        const key = name.toLowerCase();
        if (!name || name === '.' || name === '..' || name.length > 128
            || /[\/\\\x00-\x1f\x7f]/.test(name) || entries.has(key)) throw invalid();
        entries.set(key, file);
    }
    const coreNames = ['.hpapp', '.hpappnote', '.hpappprgm'].map(ext => appName + ext);
    const cores = coreNames.map(name => entries.get(name.toLowerCase()));
    if (!cores[0] || !cores[0].size) throw invalid();
    coreNames.forEach(name => entries.delete(name.toLowerCase()));
    const resources = Array.from(entries.values()).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    if (resources.some(file => /\.(hpapp|hpappnote|hpappprgm)$/i.test(file.name))) throw invalid();
    const size = 12 + cores.reduce((sum, file) => sum + (file?.size || 0), 0)
        + resources.reduce((sum, file) => sum + 4 + file.name.length * 2 + 2 + file.size, 0);
    // Leave room for the outer file message in the 64 MiB transport limit.
    if (size > 64 * 1024 * 1024 - 1024) throw invalid();
    const bytes = new Uint8Array(size);
    const view = new DataView(bytes.buffer);
    let offset = 0;
    for (const file of cores) {
        const data = file ? new Uint8Array(await file.arrayBuffer()) : new Uint8Array();
        view.setUint32(offset, data.length, false);
        offset += 4;
        bytes.set(data, offset);
        offset += data.length;
    }
    for (const file of resources) {
        const data = new Uint8Array(await file.arrayBuffer());
        view.setUint32(offset, file.name.length * 2 + 2 + data.length, false);
        offset += 4;
        for (let i = 0; i < file.name.length; i++) {
            view.setUint16(offset, file.name.charCodeAt(i), true);
            offset += 2;
        }
        offset += 2;
        bytes.set(data, offset);
        offset += data.length;
    }
    const result = new File([bytes], appName + '.hpapp', { type: 'application/octet-stream' });
    result.hpAppDirectory = true;
    return result;
}

async function readHPPrimeAppDirectory(entry) {
    const reader = entry.createReader();
    const children = [];
    // Chromium returns directory entries in batches (often only 100 at once).
    for (;;) {
        const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
        if (!batch.length) break;
        children.push(...batch);
    }
    if (children.some(child => !child.isFile)) {
        throw new Error(tFormat('hp_prime_app_folder_invalid', { folder: entry.name }));
    }
    const files = await Promise.all(children.map(child => new Promise((resolve, reject) => child.file(resolve, reject))));
    return packHPPrimeAppDirectory(entry.name, files);
}

async function getDroppedTransferFiles(event) {
    // Capture entries AND ordinary files synchronously while the drop event's
    // data store is readable; it is protected after the first await.
    const files = getDroppedFiles(event);
    const items = Array.from(event.dataTransfer?.items || []).filter(item => item.kind === 'file');
    const captured = items.map(item => ({ entry: item.webkitGetAsEntry?.(), file: item.getAsFile() }));
    if (!captured.some(item => item.entry?.isDirectory)) return files;
    const result = [];
    for (const item of captured) {
        if (item.entry?.isDirectory) {
            result.push(await readHPPrimeAppDirectory(item.entry));
        } else if (item.file) {
            result.push(item.file);
        }
    }
    return result;
}

async function getHPPrimePickedDirectory(files) {
    const selected = Array.from(files);
    if (!selected.length) return [];
    const folder = selected[0].webkitRelativePath.split('/')[0];
    if (selected.some(file => file.webkitRelativePath !== folder + '/' + file.name)) {
        throw new Error(tFormat('hp_prime_app_folder_invalid', { folder }));
    }
    return [await packHPPrimeAppDirectory(folder, selected)];
}

function readProgressTick() {
    if (!state.module) {
        return null;
    }
    try {
        return state.module._get_progress_tick_value();
    } catch {
        return null;
    }
}

function getSelectedVarInputs() {
    return Array.from(els.varTableBody.querySelectorAll('input[type="checkbox"]:checked'));
}

function buildSelectionKey(input) {
    const name = input.dataset.nameHex || input.dataset.name || '';
    const folder = input.dataset.folderHex || input.dataset.folder || '';
    const type = input.dataset.type || '';
    const kind = input.dataset.kind || '';
    return `${kind}|${folder}|${type}|${name}`;
}

function getSelectedVarKeys() {
    const keys = new Set();
    getSelectedVarInputs().forEach(input => {
        keys.add(buildSelectionKey(input));
    });
    return keys;
}

function applySelectionKeys(keys, container) {
    if (!keys || !container) {
        return;
    }
    container.querySelectorAll('input[type="checkbox"]').forEach(input => {
        if (input.disabled) {
            return;
        }
        input.checked = keys.has(buildSelectionKey(input));
        const row = input.closest('tr');
        if (row) {
            row.classList.toggle('is-active', input.checked);
        }
    });
}

function buildEntryFromCheckbox(checkbox) {
    if (checkbox.dataset.kind === 'sharp' || checkbox.dataset.kind === 'zero-var') {
        return state.dirlist.find(entry => entry.kind === checkbox.dataset.kind && entry.name === checkbox.dataset.name
            && String(entry.type) === checkbox.dataset.type);
    }

    return {
        name: checkbox.dataset.name,
        filename: checkbox.dataset.filename || '',
        folder: checkbox.dataset.folder,
        name_hex: checkbox.dataset.nameHex || null,
        folder_hex: checkbox.dataset.folderHex || null,
        type: Number(checkbox.dataset.type),
        typeName: checkbox.dataset.typeName || '',
        size: Number(checkbox.dataset.size) || 0,
        kind: checkbox.dataset.kind,
        isFolder: checkbox.dataset.isFolder === '1',
        folderPath: checkbox.dataset.folderPath || '',
        hpIndex: checkbox.dataset.hpIndex === '' ? null : Number(checkbox.dataset.hpIndex),
        hpAppRoot: checkbox.dataset.hpAppRoot === '1',
        hpAppChildIndex: checkbox.dataset.hpAppChildIndex === ''
            ? null : Number(checkbox.dataset.hpAppChildIndex),
        hpAppPartKind: checkbox.dataset.hpAppPartKind || '',
        hpAppChildEditable: checkbox.dataset.hpAppChildEditable === '1',
        extension: checkbox.dataset.extension || '',
        invalid: checkbox.dataset.invalid === '1',
        numWorksName: checkbox.dataset.numWorksName || ''
    };
}

function getTiFolderRequestHex(entry) {
    if (entry.name_hex == null) return null;
    if (!entry.folder) return entry.name_hex;
    return entry.folder_hex == null ? null : `${entry.folder_hex}2f${entry.name_hex}`;
}

function ensureFolderSticky() {
    if (!els.folderSticky) {
        return;
    }
    if (els.folderSticky.dataset.ready) {
        return;
    }
    els.folderSticky.dataset.ready = '1';
    els.folderSticky.innerHTML = `
        <table class="var-table">
            <colgroup>
                <col><col><col><col><col><col><col>
            </colgroup>
            <tbody></tbody>
        </table>
    `;
}

function updateStickyFolderHeader() {
    if (!els.folderSticky || !els.tableView) {
        return;
    }
    ensureFolderSticky();
    const headerRow = els.tableView.querySelector('thead');
    const table = els.tableView.querySelector('table');
    if (!table) {
        els.folderSticky.classList.add('hidden');
        return;
    }
    const headerHeight = headerRow ? (headerRow.offsetHeight - 1) : 0;
    els.folderSticky.style.top = `${headerHeight}px`;

    const allRows = Array.from(els.varTableBody.querySelectorAll('tr'));
    const folderRows = allRows.filter(row => row.dataset.isFolder === '1');
    if (!folderRows.length) {
        els.folderSticky.classList.add('hidden');
        return;
    }
    const scrollTop = els.tableView.scrollTop + headerHeight;
    let current = null;
    for (const row of folderRows) {
        if (row.offsetTop <= scrollTop) {
            current = row;
        } else {
            break;
        }
    }
    if (!current) {
        els.folderSticky.classList.add('hidden');
        stickyVisible = false;
        state.stickyPath = '';
        return;
    }

    const lastRow = allRows[allRows.length - 1];
    if (lastRow && (lastRow.offsetTop + lastRow.offsetHeight) <= scrollTop) {
        els.folderSticky.classList.add('hidden');
        stickyVisible = false;
        state.stickyPath = '';
        return;
    }

    const currentDepth = Number(current.dataset.depth || 0);
    const currentIndex = allRows.indexOf(current);
    let boundary = Number.POSITIVE_INFINITY;
    for (let i = currentIndex + 1; i < allRows.length; i++) {
        const nextRow = allRows[i];
        const nextDepth = Number(nextRow.dataset.depth || 0);
        if (nextDepth <= currentDepth) {
            boundary = nextRow.offsetTop;
            break;
        }
    }
    const buffer = 8;
    stickyHideThreshold = Number.isFinite(boundary) ? boundary + buffer : null;
    if (stickyHideThreshold != null && scrollTop >= stickyHideThreshold) {
        if (stickyVisible) {
            els.folderSticky.classList.add('hidden');
            stickyVisible = false;
        }
        return;
    }

    const folderInput = current.querySelector('input[type="checkbox"]');
    const fullPath = folderInput?.dataset.folderPath || '';
    if (fullPath === state.stickyPath && stickyVisible) {
        const headerCells = table.querySelectorAll('thead th');
        if (table.offsetWidth !== state.stickyTableWidth || headerCells.length !== state.stickyHeaderWidths.length) {
            state.stickyTableWidth = table.offsetWidth;
            state.stickyHeaderWidths = Array.from(headerCells).map(cell => cell.offsetWidth);
        } else {
            return;
        }
    }
    const parts = fullPath.split('/').filter(Boolean);
    const tbody = els.folderSticky.querySelector('tbody');
    if (!tbody) {
        return;
    }
    tbody.innerHTML = '';
    const folderGlyph = themeIconMarkup('folder', '📂');
    const label = parts.length ? `${folderGlyph} ${escapeHtml(parts.join(' > '))}` : folderGlyph;
    const padCell = current.querySelector('td');
    const padWidth = padCell ? padCell.offsetWidth : 0;
    const tr = document.createElement('tr');
    tr.dataset.folderPath = fullPath;
    tr.dataset.isFolder = '1';
    tr.innerHTML = `
        <td style="${padWidth ? `width:${padWidth}px;min-width:${padWidth}px;` : ''}"></td>
        <td class="folder-sticky-name" colspan="6">
            <div class="name-cell">
                <div class="name-left"><span class="name-label">${label}</span></div>
            </div>
        </td>
    `;
    tbody.appendChild(tr);
    els.folderSticky.classList.remove('hidden');
    stickyVisible = true;
    state.stickyPath = fullPath;

    const headerCells = table.querySelectorAll('thead th');
    const stickyTable = els.folderSticky.querySelector('table');
    const colgroup = stickyTable ? stickyTable.querySelector('colgroup') : null;
    if (stickyTable) {
        stickyTable.style.width = `${table.offsetWidth}px`;
        state.stickyTableWidth = table.offsetWidth;
    }
    if (colgroup) {
        const cols = colgroup.querySelectorAll('col');
        headerCells.forEach((cell, idx) => {
            if (cols[idx]) {
                cols[idx].style.width = `${cell.offsetWidth}px`;
            }
        });
        state.stickyHeaderWidths = Array.from(headerCells).map(cell => cell.offsetWidth);
    }
}

function scheduleStickyUpdate() {
    if (stickyUpdateScheduled) {
        return;
    }
    stickyUpdateScheduled = true;
    requestAnimationFrame(() => {
        stickyUpdateScheduled = false;
        updateStickyFolderHeader();
    });
}

async function ensureDirlistLoadedWithPrompt() {
    if ((state.features & FEATURE_FLAGS.OPS_DIRLIST) === 0 || state.dirlist.length) {
        return;
    }
    if (state.dirlistPromptPromise) {
        await state.dirlistPromptPromise;
        return;
    }
    state.dirlistPromptPromise = (async () => {
        const confirmDirlist = confirm(t('confirm_load_dirlist_before_transfer'));
        if (confirmDirlist) {
            await refreshDirlist();
        }
    })();
    try {
        await state.dirlistPromptPromise;
    } finally {
        state.dirlistPromptPromise = null;
    }
}

function encodeHPPrimeAppResourceManifest(resources) {
    const encoder = new TextEncoder();
    const encoded = resources.map(resource => ({
        name: encoder.encode(resource.name),
        data: resource.data
    }));
    let total = 4;
    encoded.forEach(resource => {
        if (resource.name.byteLength > 0xFFFFFFFF
            || resource.data.byteLength > 0xFFFFFFFF) {
            throw new Error(t('hp_prime_app_resource_too_large'));
        }
        total += 8 + resource.name.byteLength + resource.data.byteLength;
    });
    if (!Number.isSafeInteger(total)) {
        throw new Error(t('hp_prime_app_resource_too_large'));
    }
    const result = new Uint8Array(total);
    const view = new DataView(result.buffer);
    let offset = 0;
    const writeU32 = value => {
        view.setUint32(offset, value, false);
        offset += 4;
    };
    writeU32(encoded.length);
    encoded.forEach(resource => {
        writeU32(resource.name.byteLength);
        result.set(resource.name, offset);
        offset += resource.name.byteLength;
        writeU32(resource.data.byteLength);
        result.set(resource.data, offset);
        offset += resource.data.byteLength;
    });
    return result;
}

function findHPPrimeAppRoot(folderPath) {
    const normalized = normalizeFolderPath(folderPath || '');
    if (!normalized) {
        return null;
    }
    return state.dirlist.find(entry => entry.hpAppRoot
        && normalizeFolderPath(getEntryFolderPath(entry)) === normalized) || null;
}

async function sendHPPrimeAppResources(files, appRoot, receipt) {
    if (!state.hpFileSnapshotLoaded) {
        log(t('hp_prime_app_snapshot_required'));
        return;
    }
    const module = await initModule();
    const existingChildren = state.dirlist.filter(entry => entry.kind === 'hp-app-child'
        && entry.hpIndex === appRoot.hpIndex);
    const pending = [];
    const pendingNames = new Set();
    for (const file of files) {
        let name = String(file.name || '').split(/[\\/]/).pop();
        const coreExtension = name.match(/\.(hpappprgm|hpappnote)$/i)?.[1]?.toLowerCase();
        if (coreExtension) {
            // Core parts belong to the selected app, not to a named resource.
            name = `${appRoot.name}.${coreExtension}`;
        }
        const key = name.toLowerCase();
        if (!name || pendingNames.has(key)) {
            log(tFormat('hp_prime_app_resource_skipped', { file: file.name }));
            continue;
        }
        const existing = existingChildren.find(entry => entry.name.toLowerCase() === key);
        if (/\.hpapp$/i.test(name)
            || (existing && !existing.hpAppChildEditable && !coreExtension)) {
            log(tFormat('hp_prime_app_core_upload_rejected', { file: file.name }));
            continue;
        }
        if (existing && !confirm(tFormat('hp_prime_app_confirm_resource_overwrite', {
            file: file.name,
            app: appRoot.name
        }))) {
            log(tFormat('hp_prime_overwrite_skipped', { file: file.name }));
            continue;
        }
        pendingNames.add(key);
        pending.push({
            name,
            data: new Uint8Array(await file.arrayBuffer())
        });
    }
    if (!pending.length) {
        return;
    }
    if (receipt && !(await receipt.launch())) return;
    const manifestPath = `/hp-prime-app-resources-${appRoot.hpIndex}.bin`;
    try {
        module.FS.writeFile(manifestPath,
            encodeHPPrimeAppResourceManifest(pending));
        const result = await ccallAsync(module,
            'hp_prime_send_cached_app_resources', 'number',
            ['number', 'string'], [appRoot.hpIndex, manifestPath], {
                timeoutMs: null,
                useProgress: true,
                progressLabel: tFormat('hp_prime_app_progress_updating', {
                    app: appRoot.name
                })
            });
        if (result !== 0) {
            log(tFormat('hp_prime_app_upload_failed', {
                app: appRoot.name,
                error: formatHPPrimeError(module, result)
            }));
            return;
        }
        receipt?.record(pending.reduce((bytes, item) => bytes + item.data.byteLength, 0), pending.length);
        state.expandedFolders.add(getEntryFolderPath(appRoot));
        applyHPPrimeFileSnapshot(module);
        log(tFormat('hp_prime_app_resources_sent', {
            count: pending.length,
            app: appRoot.name
        }));
        return true;
    } finally {
        try {
            module.FS.unlink(manifestPath);
        } catch {
            // Best-effort cleanup.
        }
    }
}

function chooseHPPrimeAppForFile(file) {
    if (!state.hpFileSnapshotLoaded) {
        log(t('hp_prime_app_snapshot_required'));
        return null;
    }
    const apps = state.dirlist.filter(entry => entry.hpAppRoot);
    const stem = String(file.name || '').replace(/\.(hpappprgm|hpappnote)$/i, '');
    const suggested = apps.find(entry => entry.name.toLowerCase() === stem.toLowerCase());
    const chosen = apps.length ? prompt(tFormat('hp_prime_app_target_prompt', {
        file: file.name,
        apps: apps.map(entry => entry.name).join(', ')
    }), suggested?.name || '') : null;
    if (chosen === null && apps.length) return null;
    const app = apps.find(entry => entry.name.toLowerCase() === String(chosen || '').trim().toLowerCase());
    if (!app) log(tFormat('hp_prime_app_target_missing', { file: file.name }));
    return app || null;
}

async function sendDroppedFiles(files, dropFolder, receipt) {
    if (String(state.settings?.calcModel).startsWith('sharp-') && getSharpModelProfile().family === 'celk1'
        && state.activeFamily !== 'sharp') {
        await connect();
        if (state.activeFamily !== 'sharp') return;
    }
    if (state?.activeFamily === 'sharp') { await sendSharpFiles(files, { receipt }); return; }
    if (state.zeroBackend) { await sendZeroFiles(files, receipt); return; }

    if (!files.length) {
        return;
    }
    log(`Dropped ${files.length} file(s) for transfer.`);
    if (isHPLegacyActive()) {
        try {
            await sendHPLegacyFiles(files, receipt);
        } catch (error) {
            logError(error, t('hp_legacy_upload_failed'));
        }
        return;
    }
    if (isCasioActive()) {
        try {
            await sendCasioFiles(files, dropFolder, receipt);
        } catch (error) {
            logError(error, t('casio_upload_failed'));
        }
        return;
    }
    if (isHPPrimeActive()) {
        const appRoot = findHPPrimeAppRoot(dropFolder);
        if (appRoot && !files.some(file => file.hpAppDirectory)) {
            try {
                await sendHPPrimeAppResources(files, appRoot, receipt);
            } catch (error) {
                logError(error, t('hp_prime_app_upload_failed_short'));
            }
            return;
        }
        setSelectedFiles(files, 'table drop');
        try {
            await sendSelectedFiles(receipt);
        } catch (error) {
            logError(error, 'Dropped transfer failed');
        }
        return;
    }
    if (isNumWorksActive()) {
        try {
            await sendNumWorksFiles(files, receipt);
        } catch (error) {
            logError(error, t('numworks_dropped_upload_failed'));
        }
        return;
    }
    await processIncomingTransfers(files, {
        receipt,
        dropFolder,
        checkCableMismatch: true,
        useModal: false,
        errorContext: 'Dropped transfer failed'
    });
}

async function sendHPLegacyFiles(files, receipt) {
    if (!state.hpLegacyKermitEnabled) {
        throw new Error(t('hp_legacy_kermit_not_selected'));
    }
    if (!confirm(tFormat('hp_legacy_confirm_send', { count: files.length }))) return;
    let successCount = 0;
    for (const file of files) {
        const suggestedName = String(file.name || '').replace(/\.[^.]+$/, '') || 'OBJECT';
        const remoteName = prompt(tFormat('hp_legacy_prompt_remote_name', {
            file: file.name
        }), suggestedName)?.replace(/^[ \t]+|[ \t]+$/g, '');
        if (!remoteName) {
            log(tFormat('hp_legacy_send_skipped', { file: file.name }));
            continue;
        }
        if (receipt && !(await receipt.launch())) return;
        await state.hpLegacyBackend.sendFile(remoteName,
            new Uint8Array(await file.arrayBuffer()));
        successCount += 1;
        receipt?.record(file.size);
        log(tFormat('hp_legacy_file_sent', { file: file.name, name: remoteName }));
    }
    if (successCount) {
        setSelectedFiles([]);
        await refreshDirlist();
    }
}

function getDirlistFolders() {
    const folders = new Set(['']);
    state.dirlist.forEach(entry => {
        if (entry.is_folder === 1 && entry.name) {
            folders.add(getEntryFolderPath(entry));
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
    state.dirlist.forEach(entry => {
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

const BUNDLE_EXT_RE = /\.b8[34]$/i;
const BUNDLE_LANGUAGE_APPS = [
    'Portuguese',
    'French',
    'Nederlands',
    'Svenska',
    'Espanol',
    'Deutsch'
];
const TI_LANG_CODES = {
    9: 'English',
    22: 'Portuguese',
    12: 'French',
    19: 'Nederlands',
    29: 'Svenska',
    10: 'Espanol',
    7: 'Deutsch'
};

function parseLanguageId(rawValue) {
    if (!rawValue) {
        return null;
    }
    const match = String(rawValue).match(/\d+/);
    if (!match) {
        return null;
    }
    const value = Number(match[0]);
    return Number.isFinite(value) ? value : null;
}

function formatLanguageIdHtml(rawValue) {
    const code = parseLanguageId(rawValue);
    if (code == null) {
        return escapeHtml(String(rawValue || ''));
    }
    const name = TI_LANG_CODES[code];
    if (name) {
        return `<abbr title="${code}">${name}</abbr>`;
    }
    return escapeHtml(String(code));
}

function getDeviceInfoValue(label) {
    if (!label) {
        return '';
    }
    const target = String(label).trim().toLowerCase();
    if (!state.deviceInfoEntries?.length) {
        return '';
    }
    const entry = state.deviceInfoEntries.find(item => String(item.key || '').trim().toLowerCase() === target);
    return entry?.value ?? '';
}

function getLanguageIdValue() {
    const raw = getDeviceInfoValue('Language ID');
    return parseLanguageId(raw);
}

function isCeBundleFile(file) {
    return Boolean(file && BUNDLE_EXT_RE.test(file.name || ''));
}

function isCEModelConnected() {
    const name = (getActiveCalcModelString() || state.deviceInfoProductName || state.deviceModelName || state.authorizedDevice?.productName || '')
        .toLowerCase()
        .trim();
    if (!name) {
        return false;
    }
    return name.startsWith('ti-83 premium ce') || name.startsWith('ti-84 plus ce');
}

function is83PCEConnected() {
    const name = (getActiveCalcModelString() || state.deviceInfoProductName || state.deviceModelName || state.authorizedDevice?.productName || '')
        .toLowerCase()
        .trim();
    if (!name) {
        return false;
    }
    return name.startsWith('ti-83 premium ce');
}

function getExistingLanguageApps() {
    const langs = new Set();
    const targets = BUNDLE_LANGUAGE_APPS.map(name => name.toLowerCase());
    state.dirlist.forEach(entry => {
        if (!entry || entry.is_folder === 1) {
            return;
        }
        const base = String(entry.name || '').toLowerCase();
        if (targets.includes(base)) {
            langs.add(base);
        }
    });
    return langs;
}

function applyBundleDefaults(plan) {
    const pythonOnBoard = getDeviceInfoValue('Python on board') === 'Yes';
    const is83PCE = is83PCEConnected();
    const languageId = getLanguageIdValue();
    const preferredLang = languageId != null ? (TI_LANG_CODES[languageId] || '') : '';
    const preferredLangLower = preferredLang.toLowerCase();
    const existingLangs = getExistingLanguageApps();
    const languageTargets = new Set(BUNDLE_LANGUAGE_APPS.map(name => name.toLowerCase()));

    plan.forEach(item => {
        const base = String(item.file?.name || '')
            .replace(/\.[^.]+$/, '')
            .toLowerCase();
        item.selected = true;

        if (base === 'python') {
            item.selected = pythonOnBoard;
            return;
        }
        if (base === 'pyadaptr') {
            item.selected = !pythonOnBoard && is83PCE;
            return;
        }
        if (languageTargets.has(base)) {
            if (existingLangs.has(base)) {
                item.selected = true;
            } else if (preferredLangLower && base === preferredLangLower) {
                item.selected = true;
            } else {
                item.selected = false;
            }
        }
    });
}

function isCEBundleOSFile(item) {
    if (!item?.file?.name) {
        return false;
    }
    if (item.fileClass === 'os') {
        return true;
    }
    return /\.8[ep]u$/i.test(item.file.name);
}

let tivarsLibPromise = null;
let webLunaPromise = null;
let previewHighlighterPromise = null;

function getPreviewHighlighter() {
    if (window.hljs) {
        return Promise.resolve(window.hljs);
    }
    if (!previewHighlighterPromise) {
        previewHighlighterPromise = new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = new URL('highlighter.min.js', document.baseURI).href;
            script.async = true;
            script.dataset.webtilpHighlighter = 'true';
            script.addEventListener('load', () => {
                if (window.hljs) {
                    resolve(window.hljs);
                } else {
                    reject(new Error('Preview highlighter is unavailable'));
                }
            }, { once: true });
            script.addEventListener('error', () => {
                reject(new Error('Failed to load the preview highlighter'));
            }, { once: true });
            document.head.appendChild(script);
        }).catch(error => {
            previewHighlighterPromise = null;
            throw error;
        });
    }
    return previewHighlighterPromise;
}

function loadPythonConverterModule(fileName, factoryName) {
    const moduleUrl = new URL(fileName, document.baseURI).href;
    return import(moduleUrl).then(imported => {
        const factory = imported.default;
        if (typeof factory !== 'function') {
            throw new Error(`${factoryName} factory is unavailable`);
        }
        return factory();
    });
}

function getTivarsLib() {
    if (!tivarsLibPromise) {
        tivarsLibPromise = loadPythonConverterModule('TIVarsLib.js', 'TIVarsLib');
    }
    return tivarsLibPromise;
}

function getWebLuna() {
    if (!webLunaPromise) {
        webLunaPromise = loadPythonConverterModule('WebLuna.js', 'WebLuna');
    }
    return webLunaPromise;
}

function sanitizePythonVarName(fileName) {
    const base = String(fileName || '').replace(/\.[^.]*$/, '');
    let name = base.toUpperCase().replace(/[^A-Z0-9_]/g, '');
    if (!/^[A-Z]/.test(name)) {
        name = `P${name}`;
    }
    name = name.slice(0, 8);
    return /^[A-Z][A-Z0-9_]{0,7}$/.test(name) ? name : 'PYTHON';
}

async function convertTivarsPythonSource(file, data, module, modelId, conversionKind) {
    const tivars = await getTivarsLib();
    const varName = sanitizePythonVarName(file.name);
    const modelName = conversionKind === PYTHON_CONVERSION_EVO
        ? EVO_PYTHON_CALC_MODELS.get(modelId)
        : CE_PYTHON_CALC_MODELS.get(modelId);
    if (!modelName) {
        return '';
    }

    const source = new TextDecoder('utf-8').decode(data);
    const variable = tivars.TIVarFile.createNew('PythonAppVar', varName, modelName);
    let converterPath = '';
    try {
        if (conversionKind === PYTHON_CONVERSION_EVO) {
            variable.setContentFromString(source);
        } else {
            variable.setContentFromString(JSON.stringify({
                typeName: 'PythonAppVar',
                filename: `${varName}.py`,
                code: source
            }));
        }
        converterPath = variable.saveVarToFile('.', varName);
        const converted = tivars.FS.readFile(converterPath, { encoding: 'binary' });
        const extension = conversionKind === PYTHON_CONVERSION_EVO ? '8xpy2' : '8xv';
        const outputPath = `/uploads/${varName}.${extension}`;
        module.FS.writeFile(outputPath, converted);
        return outputPath;
    } finally {
        if (converterPath) {
            try {
                tivars.FS.unlink(converterPath);
            } catch {
                // ignore
            }
        }
        if (typeof variable.delete === 'function') {
            variable.delete();
        }
    }
}

async function convertNspireScriptSource(file, data, module) {
    const luna = await getWebLuna();
    const inputName = String(file.name || 'python.py').replace(/[\\/]/g, '_');
    const outputName = inputName.replace(/\.[^.]*$/, '') + '.tns';
    const inputPath = `/${inputName}`;
    const converterPath = `/${outputName}`;
    try {
        luna.FS.writeFile(inputPath, data, { encoding: 'binary' });
        try {
            luna.FS.unlink(converterPath);
        } catch {
            // ignore
        }
        const result = luna.callMain([inputPath, converterPath]);
        if (result !== 0) {
            throw new Error(`Luna exited with status ${result}`);
        }
        const converted = luna.FS.readFile(converterPath, { encoding: 'binary' });
        const outputPath = `/uploads/${outputName}`;
        module.FS.writeFile(outputPath, converted);
        return outputPath;
    } finally {
        for (const path of [inputPath, converterPath]) {
            try {
                luna.FS.unlink(path);
            } catch {
                // ignore
            }
        }
    }
}

async function convertPythonSourceForCalc(file, data, module, modelId, conversionKind) {
    if (conversionKind === PYTHON_CONVERSION_CE || conversionKind === PYTHON_CONVERSION_EVO) {
        return convertTivarsPythonSource(file, data, module, modelId, conversionKind);
    }
    if (conversionKind === PYTHON_CONVERSION_NSPIRE_CXII) {
        return convertNspireScriptSource(file, data, module);
    }
    return '';
}

function validatePythonBytecode(file, data, conversionKind) {
    const targets = {
        [PYTHON_CONVERSION_CE]: { header: [3, 2], label: 'CE Python (MPY v3)' },
        [PYTHON_CONVERSION_EVO]: { header: [5, 3], label: 'Evo (MPY v5)' },
        [PYTHON_CONVERSION_NSPIRE_CXII]: { header: [4, 3], label: 'TI-Nspire CX II (MPY v4)' }
    };
    const target = targets[conversionKind];
    if (!target) {
        throw new Error(tFormat('mpy_unsupported_target', { file: file.name }));
    }
    if (data.length <= 4 || data[0] !== 0x4d || data[1] !== target.header[0]
        || data[2] !== target.header[1] || data[3] < 1 || data[3] > 31) {
        throw new Error(tFormat('mpy_incompatible', { file: file.name, target: target.label }));
    }
    const name = file.name.replace(/\.mpy$/i, '');
    const nspire = conversionKind === PYTHON_CONVERSION_NSPIRE_CXII;
    if (!(nspire ? /^[A-Za-z0-9_]{1,240}$/ : /^[A-Za-z][A-Za-z0-9_]{0,7}$/).test(name)) {
        throw new Error(tFormat('mpy_invalid_name', {
            file: file.name,
            rule: t(nspire ? 'mpy_name_rule_nspire' : 'mpy_name_rule_short')
        }));
    }
    return name;
}

async function packagePythonBytecode(file, data, module, modelId, conversionKind) {
    const name = validatePythonBytecode(file, data, conversionKind);
    if (conversionKind === PYTHON_CONVERSION_NSPIRE_CXII) {
        const luna = await getWebLuna();
        const inputPath = `/${name}.mpy`;
        // A separate editor page can import the module without a same-name .py
        // source shadowing its bytecode. Luna references the first .py argument.
        const launcherPath = name.toLowerCase() === 'main' ? '/run.py' : '/main.py';
        const converterPath = `/${name}.tns`;
        try {
            luna.FS.writeFile(inputPath, data, { encoding: 'binary' });
            luna.FS.writeFile(launcherPath, new TextEncoder().encode(`__import__('${name}')\n`));
            if (luna.FS.analyzePath(converterPath).exists) luna.FS.unlink(converterPath);
            const result = luna.callMain([launcherPath, inputPath, converterPath]);
            if (result !== 0) throw new Error(`Luna exited with status ${result}`);
            const outputPath = `/uploads/${name}.tns`;
            module.FS.writeFile(outputPath, luna.FS.readFile(converterPath, { encoding: 'binary' }));
            return outputPath;
        } finally {
            for (const path of [inputPath, launcherPath, converterPath]) {
                try { luna.FS.unlink(path); } catch { /* Already absent. */ }
            }
        }
    }

    const tivars = await getTivarsLib();
    const evo = conversionKind === PYTHON_CONVERSION_EVO;
    const varName = name.toUpperCase();
    const modelName = (evo ? EVO_PYTHON_CALC_MODELS : CE_PYTHON_CALC_MODELS).get(modelId);
    let variable;
    let converterPath = '';
    try {
        variable = tivars.TIVarFile.createNew(evo ? 'PythonAppVar' : 'PythonModuleAppVar', varName, modelName);
        const bytecodeHex = Array.from(data, byte => byte.toString(16).padStart(2, '0')).join('');
        variable.setContentFromString(JSON.stringify(evo
            ? { python: { compiledModule: true, name, bodyHex: bytecodeHex } }
            : { typeName: 'PythonModuleAppVar', filename: name, compiledDataHex: bytecodeHex }));
        if (evo) variable.convertToEvoPythonFormat('8mp2');
        if (!evo && variable.getRawContentHexStr().length / 2 > 65535 - 17) {
            throw new Error(tFormat('mpy_ce_too_large', { file: file.name }));
        }
        variable.setArchived(true);
        converterPath = variable.saveVarToFile('.', varName);
        const outputPath = `/uploads/${varName}.${evo ? '8mp2' : '8xv'}`;
        module.FS.writeFile(outputPath, tivars.FS.readFile(converterPath, { encoding: 'binary' }));
        return outputPath;
    } catch (error) {
        throw new Error(`${file.name}: ${formatTivarsException(tivars, error)}`);
    } finally {
        if (converterPath) {
            try { tivars.FS.unlink(converterPath); } catch { /* Already absent. */ }
        }
        variable?.delete();
    }
}

function isLegacyTivarsConversionCandidate(fileName) {
    const match = String(fileName || '').toLowerCase().match(/\.([^.]+)$/);
    const extension = match?.[1] || '';
    return LEGACY_TIVARS_EXTENSION_RE.test(extension)
        && !LEGACY_TIVARS_FLASH_EXTENSIONS.has(extension);
}

async function convertLegacyTivarsFileForEvo(file, data, module, modelId) {
    const modelName = EVO_PYTHON_CALC_MODELS.get(modelId);
    if (!modelName || !isLegacyTivarsConversionCandidate(file.name)) {
        return '';
    }

    const tivars = await getTivarsLib();
    const safeInputName = String(file.name || 'variable.8x?').replace(/[\\/]/g, '_');
    const outputBaseName = safeInputName.replace(/\.[^.]*$/, '') || 'VARIABLE';
    const inputPath = `/evo-input-${Date.now()}-${safeInputName}`;
    let outputPath = '';
    let variable = null;
    try {
        tivars.FS.writeFile(inputPath, data, { encoding: 'binary' });
        variable = tivars.TIVarFile.loadFromFile(inputPath);
        if (variable.isEvoFormat()) {
            return '';
        }
        variable.convertToModel(modelName, true);
        outputPath = variable.saveVarToFile('.', outputBaseName);
        const converted = tivars.FS.readFile(outputPath, { encoding: 'binary' });
        const outputName = outputPath.split('/').pop() || `${safeInputName}2`;
        const modulePath = `/uploads/${outputName}`;
        module.FS.writeFile(modulePath, converted);
        return modulePath;
    } finally {
        for (const path of [inputPath, outputPath]) {
            if (!path) {
                continue;
            }
            try {
                tivars.FS.unlink(path);
            } catch {
                // ignore
            }
        }
        if (variable && typeof variable.delete === 'function') {
            variable.delete();
        }
    }
}

async function buildTransferPlan(files, module) {
    if (!module.FS.analyzePath('/uploads').exists) {
        module.FS.mkdir('/uploads');
    }

    const uploadPaths = [];
    const activeModelId = getActiveCalcModelId();
    const pythonConversionKind = getPythonConversionKind(activeModelId);
    for (const file of files) {
        const data = new Uint8Array(await file.arrayBuffer());
        if (/\.mpy$/i.test(file.name)) {
            if (state.settings?.convertScriptFiles === false) {
                throw new Error(tFormat('mpy_conversion_disabled', { file: file.name }));
            }
            // Bytecode incompatibility or packaging errors must abort the batch;
            // sending a raw .mpy as a calculator container cannot be a fallback.
            uploadPaths.push(await packagePythonBytecode(file, data, module, activeModelId, pythonConversionKind));
            continue;
        }
        const path = `/uploads/${file.name}`;
        module.FS.writeFile(path, data);
        const convertPython = state.settings?.convertScriptFiles !== false
            && pythonConversionKind !== PYTHON_CONVERSION_NONE
            && /\.py$/i.test(file.name);
        const convertLua = state.settings?.convertScriptFiles !== false
            && NSPIRE_LUA_CALC_MODELS.has(activeModelId)
            && /\.lua$/i.test(file.name);
        if (convertPython || convertLua) {
            try {
                const convertedPath = convertLua
                    ? await convertNspireScriptSource(file, data, module)
                    : await convertPythonSourceForCalc(
                        file,
                        data,
                        module,
                        activeModelId,
                        pythonConversionKind
                    );
                if (convertedPath && convertedPath !== path) {
                    try {
                        module.FS.unlink(path);
                    } catch {
                        // ignore
                    }
                    uploadPaths.push(convertedPath);
                    continue;
                }
            } catch (err) {
                console.warn(`[WebTILP] Failed to convert ${file.name}; trying the original file`, err);
            }
        }
        if (EVO_PYTHON_CALC_MODELS.has(activeModelId)
            && isLegacyTivarsConversionCandidate(file.name)) {
            try {
                const convertedPath = await convertLegacyTivarsFileForEvo(file, data, module, activeModelId);
                if (convertedPath && convertedPath !== path) {
                    try {
                        module.FS.unlink(path);
                    } catch {
                        // ignore
                    }
                    uploadPaths.push(convertedPath);
                    continue;
                }
            } catch (err) {
                console.warn(`[WebTILP] Failed to convert ${file.name} for Evo; trying the original file`, err);
            }
        }
        uploadPaths.push(path);
    }

    if (!uploadPaths.length) {
        return [];
    }

    // Source conversion can give different inputs the same destination name.
    // Reject the batch before creating a plan that would send the last payload twice.
    const destinationNames = new Set();
    for (const path of uploadPaths) {
        const name = path.split('/').pop();
        const key = name.toLowerCase();
        if (destinationNames.has(key)) {
            throw new Error(tFormat('source_conversion_name_conflict', { name }));
        }
        destinationNames.add(key);
    }

    let entries = [];
    try {
        const infoText = await ccallAsync(
            module,
            'files_get_entries_json',
            'string',
            ['string'],
            [uploadPaths.join('\n')],
            { timeoutMs: 12000 }
        );
        if (infoText && typeof infoText === 'string') {
            const parsed = JSON.parse(infoText);
            entries = Array.isArray(parsed?.files) ? parsed.files : [];
        }
    } catch (err) {
        console.warn('[WebTILP] Failed to parse batch file info', err);
    }

    // Keep modal fast and robust: complete missing metadata entries locally.
    const byPath = new Map(entries.map(item => [item.path, item]));
    const normalizedEntries = uploadPaths.map(path => {
        const existing = byPath.get(path);
        if (existing) {
            return existing;
        }
        const name = path.split('/').pop() || path;
        return { name, path, class: 'unknown', entries: [] };
    });
    return buildTransferPlanFromFsEntries(normalizedEntries, module);
}

async function buildTransferPlanFromFsEntries(entries, module) {
    const plan = [];
    for (const entry of entries) {
        const path = entry.path;
        const name = entry.name;
        if (!path || !name) {
            continue;
        }
        let size = 0;
        try {
            size = module.FS.stat(path).size;
        } catch {
            size = 0;
        }
        const file = { name, size };

        const fileClass = entry.class || 'unknown';
        const entriesInfo = Array.isArray(entry.entries) ? entry.entries : [];
        const baseName = name.replace(/\.[^.]+$/, '');

        if (!entriesInfo.length) {
            plan.push({
                file,
                path,
                fileClass,
                sourceFileClass: fileClass,
                entries: [],
                entryCount: 0,
                entryName: baseName,
                entryType: null,
                entryTypeName: '',
                entryTypeSubtype: '',
                entryFolder: '',
                entryAttr: 0,
                entrySize: null,
                defaultLocation: 'ram',
                locationMask: 3,
                locationMode: 'ram',
                sendByEntry: false,
                entryIndex: null,
                containerKind: 0
            });
            continue;
        }

        entriesInfo.forEach((entryInfo, idx) => {
            const containerType = entryInfo.container_type || '';
            const containerKind = containerType === 'flash' ? 3 : (containerType === 'app' ? 2 : (containerType === 'var' ? 1 : 0));
            const entryIndex = Number.isInteger(entryInfo.container_index) ? entryInfo.container_index : idx;
            const effectiveClass = entryInfo.entry_class
                || (containerType === 'app'
                ? 'application'
                : (fileClass === 'group' || fileClass === 'tigroup' ? 'single' : fileClass));
            const defaultName = entryInfo.name || baseName;
            const defaultFolder = entryInfo.folder || '';
            const entrySize = Number.isFinite(Number(entryInfo.size)) ? Number(entryInfo.size) : null;
            const locationMask = entryInfo.location_mask ?? (effectiveClass === 'application' ? 2 : 3);
            const defaultLocation = (entryInfo.attr === 3 || locationMask === 2) ? 'archive' : 'ram';
            const locationMode = locationMask === 1
                ? 'ram'
                : (locationMask === 2 ? 'archive' : (locationMask === 0 ? 'auto' : defaultLocation));

            plan.push({
                file,
                path,
                fileClass: effectiveClass,
                sourceFileClass: fileClass,
                entries: [entryInfo],
                entryCount: 1,
                entryName: defaultName,
                entryType: entryInfo.type ?? null,
                entryTypeName: entryInfo.type_name ?? '',
                entryTypeSubtype: entryInfo.type_subtype || '',
                entryFolder: defaultFolder,
                entryAttr: entryInfo.attr ?? 0,
                entrySize,
                defaultLocation,
                locationMask,
                locationMode,
                sendByEntry: entriesInfo.length > 1 || fileClass === 'group' || fileClass === 'tigroup',
                entryIndex,
                containerKind
            });
        });
    }
    return plan;
}

async function extractBundleFiles(bundleFile, module) {
    if (!module.FS.analyzePath('/uploads').exists) {
        module.FS.mkdir('/uploads');
    }
    const data = new Uint8Array(await bundleFile.arrayBuffer());
    const bundlePath = `/uploads/${bundleFile.name}`;
    module.FS.writeFile(bundlePath, data);

    if (!module.FS.analyzePath('/tmp_bundle').exists) {
        module.FS.mkdir('/tmp_bundle');
    }
    const bundleDir = `/tmp_bundle/${Date.now()}_${Math.random().toString(16).slice(2)}`;
    module.FS.mkdir(bundleDir);

    let parsed = null;
    const infoText = await ccallAsync(
        module,
        'bundle_extract_json',
        'string',
        ['string', 'string'],
        [bundlePath, bundleDir],
        { timeoutMs: 15000 }
    );
    if (infoText && typeof infoText === 'string') {
        try {
            parsed = JSON.parse(infoText);
        } catch (err) {
            console.warn('[WebTILP] Failed to parse bundle JSON', err);
        }
    }
    const files = Array.isArray(parsed?.files) ? parsed.files : [];
    return { bundlePath, bundleDir, files };
}

async function handleCeBundleTransfer(bundleFile, module, options) {
    if (!isCEModelConnected()) {
        alert(t('alert_bundle_ce_only'));
        return null;
    }

    const cleanupPaths = [];
    let bundleDir = '';
    try {
        const extracted = await extractBundleFiles(bundleFile, module);
        bundleDir = extracted.bundleDir;
        cleanupPaths.push(extracted.bundlePath);

        if (!extracted.files.length) {
            alert(t('alert_bundle_no_transferable_files'));
            return null;
        }

        const plan = await buildTransferPlanFromFsEntries(extracted.files, module);
        extracted.files.forEach(item => {
            if (item.path) {
                cleanupPaths.push(item.path);
            }
        });
        applyBundleDefaults(plan);

        const modalResult = await openTransferModal(plan, {
            hasFolder: options.hasFolder,
            hasArchive: options.hasArchive,
            folders: options.folders
        });
        if (!modalResult) {
            return null;
        }
        const { selections, overwriteAll } = modalResult;

        const nonOs = selections.filter(item => !isCEBundleOSFile(item));
        const osItems = selections.filter(item => isCEBundleOSFile(item));
        const orderedSelections = nonOs.concat(osItems);

        const { successCount } = await performTransfers(orderedSelections, module, {
            hasFolder: options.hasFolder,
            hasArchive: options.hasArchive,
            overwriteAll,
            receipt: options.receipt
        });

        orderedSelections.forEach(item => {
            try {
                module.FS.unlink(item.path);
            } catch {
                // ignore
            }
        });

        const hasOs = orderedSelections.some(item => isCEBundleOSFile(item));
        if (successCount > 0 && !hasOs) {
            await refreshDirlist();
        }
        return { successCount, hasOs };
    } finally {
        cleanupPaths.forEach(path => {
            try {
                module.FS.unlink(path);
            } catch {
                // ignore
            }
        });
        if (bundleDir) {
            try {
                module.FS.rmdir(bundleDir);
            } catch {
                // ignore
            }
        }
    }
}

function openTransferModal(plan, options) {
    els.transferTableBody.innerHTML = '';
    const model = getActiveCalcModelId();
    const manualLink = hasManualVariableLink(model);
    const manualNote = document.getElementById('transferManualLinkNote');
    const showManualNote = manualLink && plan.some(item => isVarFileClass(item.fileClass));
    document.getElementById('transferNote')?.classList.toggle('hidden', manualLink);
    manualNote?.classList.toggle('hidden', !showManualNote);
    if (showManualNote) setTextContent(manualNote, t(model === 2 ? 'send_variables_82' : 'send_variables_85'));
    if (els.transferOverwriteAll) {
        els.transferOverwriteAll.closest('.transfer-overwrite-option')?.classList.toggle('hidden', manualLink);
        els.transferOverwriteAll.checked = false;
        els.transferOverwriteAll.disabled = manualLink;
    }
    // Files can target folders that are not on the calculator yet.
    const folders = [...new Set([
        ...(options.folders || []),
        ...plan.filter(item => isVarFileClass(item.fileClass)).map(item => item.entryFolder)
    ].filter(Boolean))];

    document.querySelectorAll('.transfer-location').forEach(cell => {
        cell.classList.toggle('hidden', !options.hasArchive);
    });
    document.querySelectorAll('.transfer-folder').forEach(cell => {
        cell.classList.toggle('hidden', !options.hasFolder);
    });
    document.querySelectorAll('.transfer-select').forEach(cell => {
        cell.classList.toggle('hidden', false);
    });
    document.querySelectorAll('.transfer-type').forEach(cell => {
        cell.classList.toggle('hidden', false);
    });
    document.querySelectorAll('.transfer-size').forEach(cell => {
        cell.classList.toggle('hidden', false);
    });

    plan.forEach((item, index) => {
        const row = document.createElement('tr');
        row.dataset.index = String(index);
        const entryLabel = item.entryCount > 1
            ? `${item.entryCount} entries`
            : (item.entryName || item.file.name);
        const typeLabel = item.entryTypeSubtype
            ? `Other (${item.entryTypeSubtype})`
            : item.entryTypeName
                || (!(["unknown","single","regular"].includes(item.fileClass)) ? item.fileClass : null)
                || (item.entryType != null ? `(type ${item.entryType})` : '-');
        const hasParsedSize = item.entrySize !== null && item.entrySize !== undefined && item.entrySize !== '';
        const parsedSize = hasParsedSize ? Number(item.entrySize) : NaN;
        const sizeLabel = Number.isFinite(parsedSize) && parsedSize >= 0 ? formatBytes(parsedSize) : '-';
        const isVar = isVarFileClass(item.fileClass);
        let locationCell = `<td class="transfer-location ${options.hasArchive ? '' : 'hidden'}">-</td>`;
        if (item.fileClass === "application") {
            locationCell = `<td class="transfer-location">Archive</td>`;
        } else if (options.hasArchive && isVar) {
            const mask = item.locationMask ?? 3;
            const locationValue = item.locationMode || item.defaultLocation;
            const allowRam = (mask & 1) !== 0;
            const allowArchive = (mask & 2) !== 0;
            if (mask !== 3) {
                const label = mask === 2 ? 'Archive' : (mask === 1 ? 'RAM' : 'Auto');
                const titleText = mask === 2
                    ? 'Archive-only variable type.'
                    : (mask === 1 ? 'RAM-only variable type.' : 'Mixed locations detected. Keeping file defaults.');
                const titleAttr = titleText ? `title="${escapeHtml(titleText)}"` : '';
                locationCell = `<td class="transfer-location" ${titleAttr}>${escapeHtml(label)}</td>`;
            } else {
                let optionsHtml = '';
                if (allowRam) {
                    optionsHtml += `<option value="ram" ${locationValue === 'ram' ? 'selected' : ''}>RAM</option>`;
                }
                if (allowArchive) {
                    optionsHtml += `<option value="archive" ${locationValue === 'archive' ? 'selected' : ''}>Archive</option>`;
                }
                locationCell = `<td class="transfer-location"><select class="form-input" data-field="location">${optionsHtml}</select></td>`;
            }
        }
        const folderOptions = ['<option value="">(root)</option>']
            .concat(folders.map(folder => `<option value="${escapeHtml(folder)}">${escapeHtml(folder)}</option>`))
            .join('');
        const folderCell = options.hasFolder && isVar
            ? `<td class="transfer-folder"><select class="form-input" data-field="folder">${folderOptions}</select></td>`
            : `<td class="transfer-folder ${options.hasFolder ? '' : 'hidden'}">-</td>`;
        const selectedAttr = item.selected === false ? '' : 'checked';
        const selectCell = `<td class="transfer-select"><input type="checkbox" data-field="select" ${selectedAttr}></td>`;
        row.innerHTML = `
            ${selectCell}
            <td>${escapeHtml(item.file.name)}</td>
            <td>${escapeHtml(entryLabel)}</td>
            <td class="transfer-size">${escapeHtml(sizeLabel)}</td>
            <td class="transfer-type${item.entryTypeSubtype ? ' custom-type' : ''}">${escapeHtml(typeLabel)}</td>
            ${locationCell}
            ${folderCell}
        `;
        row.addEventListener('click', event => {
            const interactive = event.target?.closest?.('input, select, option, button, a, label, textarea');
            if (interactive) {
                return;
            }
            const checkbox = row.querySelector('[data-field="select"]');
            if (!checkbox || checkbox.disabled) {
                return;
            }
            checkbox.checked = !checkbox.checked;
        });
        els.transferTableBody.appendChild(row);

        if (options.hasFolder) {
            const folderSelect = row.querySelector('[data-field="folder"]');
            if (folderSelect) {
                folderSelect.value = item.entryFolder || '';
            }
        }
    });

    const hasBulkLocationTargets = plan.length > 1
        && options.hasArchive
        && plan.some(item => isVarFileClass(item.fileClass) && (item.locationMask ?? 3) === 3);
    els.transferBulkLocationActions?.classList.toggle('hidden', !hasBulkLocationTargets);

    els.transferModal.classList.remove('hidden');

    return new Promise(resolve => {
        const setAllLocations = (location) => {
            els.transferTableBody.querySelectorAll('select[data-field="location"]').forEach(select => {
                if (Array.from(select.options).some(option => option.value === location)) {
                    select.value = location;
                }
            });
        };
        const onAllRam = () => setAllLocations('ram');
        const onAllArchive = () => setAllLocations('archive');
        const cleanup = () => {
            els.btnConfirmTransfer.removeEventListener('click', onConfirm);
            els.btnCancelTransfer.removeEventListener('click', onCancel);
            els.btnCloseTransfer.removeEventListener('click', onCancel);
            els.btnTransferAllRam?.removeEventListener('click', onAllRam);
            els.btnTransferAllArchive?.removeEventListener('click', onAllArchive);
        };
        const onCancel = () => {
            cleanup();
            els.transferModal.classList.add('hidden');
            resolve(null);
        };
        const onConfirm = () => {
            const selections = [];
            let selectedCount = 0;
            plan.forEach((item, index) => {
                const row = els.transferTableBody.querySelector(`tr[data-index="${index}"]`);
                if (!row) {
                    selections.push({ ...item });
                    selectedCount += 1;
                    return;
                }
                const checkbox = row.querySelector('[data-field="select"]');
                if (checkbox && !checkbox.checked) {
                    return;
                }
                const locationSelect = row.querySelector('[data-field="location"]');
                const location = options.hasArchive && locationSelect
                    ? (locationSelect.value || item.locationMode || item.defaultLocation)
                    : item.defaultLocation;
                const folder = options.hasFolder
                    ? row.querySelector('[data-field="folder"]')?.value || ''
                    : item.entryFolder;
                selections.push({
                    ...item,
                    targetLocation: location,
                    targetFolder: folder
                });
                selectedCount += 1;
            });
            if (selectedCount === 0) {
                alert(t('alert_select_file_to_transfer'));
                return;
            }
            cleanup();
            els.transferModal.classList.add('hidden');
            resolve({
                selections,
                overwriteAll: !manualLink && Boolean(els.transferOverwriteAll?.checked)
            });
        };
        els.btnTransferAllRam?.addEventListener('click', onAllRam);
        els.btnTransferAllArchive?.addEventListener('click', onAllArchive);
        els.btnConfirmTransfer.addEventListener('click', onConfirm);
        els.btnCancelTransfer.addEventListener('click', onCancel);
        els.btnCloseTransfer.addEventListener('click', onCancel);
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
    return t(model === 2 ? 'backup_wait_82' : 'backup_wait_8586');
}

function hasManualVariableLink(model) {
    return (model === 2 || model === 6) && (state.features & FEATURE_FLAGS.FTS_NONSILENT) !== 0;
}

async function runGuidedLinkTransfer(direction, filename, operation, receipt) {
    const model = getActiveCalcModelId();
    const variables = direction === 'receive-vars';
    const steps = variables ? [model === 2 ? 'receive_variables_82' : 'receive_variables_85']
        : getNativeBackupSteps(model, direction);
    if (!els.backupGuideModal || !steps.length) {
        if (receipt && !(await receipt.launch())) return null;
        return operation();
    }
    const restore = direction === 'restore';
    const epoch = state.operationEpoch;
    const previousFocus = document.activeElement;
    setTextContent(els.backupGuideTitle, t(variables ? 'receive_variables' : restore ? 'backup_restore_title' : 'backup_receive_title'));
    setTextContent(els.backupGuideFile, filename ? tFormat('backup_restore_file', { file: filename }) : '');
    els.backupGuideFile.classList.toggle('hidden', !filename);
    els.backupGuideWarning.classList.toggle('hidden', !restore);
    setTextContent(els.backupGuideWarning, t('backup_restore_warning'));
    els.backupGuideSteps.replaceChildren(...steps.map(key => {
        const li = document.createElement('li');
        li.textContent = t(key);
        return li;
    }));
    els.backupGuideVersion.classList.toggle('hidden', variables || ![2, 6].includes(model));
    setTextContent(els.backupGuideVersion, t('backup_rom_menu_note'));
    setTextContent(els.btnStartBackupRestore, t('backup_restore_title'));
    els.btnStartBackupRestore.classList.toggle('hidden', !restore);
    setTextContent(els.btnCancelBackupGuide, t('cancel'));
    els.btnCloseBackupGuide.setAttribute('aria-label', t('cancel'));
    setTextContent(els.backupGuideStatus, '');
    els.backupGuideModal.classList.remove('hidden');
    els.backupGuideModal.setAttribute('aria-hidden', 'false');
    let started = false;
    let cancelled = false;
    let decide;
    const onStart = () => decide?.(true);
    const onCancel = () => {
        cancelled = true;
        if (!started) { decide?.(false); return; }
        setTextContent(els.backupGuideStatus, t('backup_transfer_cancelling'));
        // Use the same cancellation and buffer recovery as the emergency-reset button.
        nukeConnection(false).catch(error => logError(error, 'Cancel transfer failed'));
    };
    els.btnStartBackupRestore.addEventListener('click', onStart);
    els.btnCancelBackupGuide.addEventListener('click', onCancel);
    els.btnCloseBackupGuide.addEventListener('click', onCancel);
    try {
        if (restore) {
            els.btnStartBackupRestore.focus();
            const confirmed = await new Promise(resolve => { decide = resolve; });
            if (!confirmed || state.operationEpoch !== epoch) return null;
            if (receipt && !(await receipt.launch())) return null;
        }
        started = true;
        decide = null;
        els.btnStartBackupRestore.classList.add('hidden');
        setTextContent(els.btnCancelBackupGuide, t('backup_transfer_cancel'));
        els.btnCancelBackupGuide.focus();
        const status = variables ? 'receive_variables_waiting' : restore ? (model === 3 ? 'backup_restore_auto' : 'backup_restore_wait')
            : (model === 3 ? 'backup_receive_auto' : model === 2 ? 'backup_wait_82' : 'backup_wait_8586');
        setTextContent(els.backupGuideStatus, t(status));
        const result = await operation();
        if (cancelled) {
            const error = new Error('Transfer cancelled.');
            error.silent = true;
            throw error;
        }
        return result;
    } finally {
        els.btnStartBackupRestore.removeEventListener('click', onStart);
        els.btnCancelBackupGuide.removeEventListener('click', onCancel);
        els.btnCloseBackupGuide.removeEventListener('click', onCancel);
        els.backupGuideModal.classList.add('hidden');
        els.backupGuideModal.setAttribute('aria-hidden', 'true');
        previousFocus?.focus();
    }
}

function setBackupModalLoading(isLoading, message) {
    if (els.backupModalOverlay) {
        els.backupModalOverlay.classList.toggle('hidden', !isLoading);
    }
    if (els.backupModalOverlayText && message) {
        els.backupModalOverlayText.textContent = message;
    }
    if (els.btnConfirmBackup) {
        els.btnConfirmBackup.disabled = isLoading;
    }
    if (els.backupFormatBackup) {
        els.backupFormatBackup.disabled = isLoading;
    }
    if (els.backupFormatTigroup) {
        const allowTigroup = els.backupModal?.dataset.allowTigroup === '1';
        els.backupFormatTigroup.disabled = isLoading || !allowTigroup;
    }
    if (els.backupIncludeRam) {
        els.backupIncludeRam.disabled = isLoading;
    }
    if (els.backupIncludeArchive) {
        els.backupIncludeArchive.disabled = isLoading;
    }
    if (els.backupIncludeFlash) {
        els.backupIncludeFlash.disabled = isLoading;
    }
}

function openBackupModal(options) {
    const allowTigroup = options?.allowTigroup ?? false;
    const defaultFormat = options?.defaultFormat || 'backup';
    const defaultMode = options?.defaultMode ?? (TIG_MODE.RAM | TIG_MODE.ARCHIVE | TIG_MODE.FLASH);

    if (els.backupModal) {
        els.backupModal.dataset.allowTigroup = allowTigroup ? '1' : '0';
    }
    if (els.backupFormatBackup) {
        els.backupFormatBackup.checked = defaultFormat !== 'tigroup';
    }
    if (els.backupFormatTigroup) {
        els.backupFormatTigroup.checked = defaultFormat === 'tigroup';
        els.backupFormatTigroup.disabled = !allowTigroup;
    }
    if (els.tigroupOptions) {
        els.tigroupOptions.classList.toggle('hidden', !allowTigroup || defaultFormat !== 'tigroup');
    }
    if (els.backupIncludeRam) {
        els.backupIncludeRam.checked = (defaultMode & TIG_MODE.RAM) !== 0;
    }
    if (els.backupIncludeArchive) {
        els.backupIncludeArchive.checked = (defaultMode & TIG_MODE.ARCHIVE) !== 0;
    }
    if (els.backupIncludeFlash) {
        els.backupIncludeFlash.checked = (defaultMode & TIG_MODE.FLASH) !== 0;
    }

    const updateModeVisibility = () => {
        const isTigroup = els.backupFormatTigroup?.checked && allowTigroup;
        if (els.tigroupOptions) {
            els.tigroupOptions.classList.toggle('hidden', !isTigroup);
        }
        const model = getActiveCalcModelId();
        const keys = !isTigroup ? getNativeBackupSteps(model, 'receive') : [];
        const lines = keys.length ? [t('backup_receive_first'), ...keys.map(key => t(key))] : [t('backup_note')];
        if (!isTigroup && [2, 6].includes(model)) lines.push(t('backup_rom_menu_note'));
        setTextContent(document.getElementById('backupNote'), lines.join('\n\n'));
    };
    updateModeVisibility();

    els.backupModal.classList.remove('hidden');
    setBackupModalLoading(false);

    return new Promise(resolve => {
        const cleanup = () => {
            els.btnConfirmBackup.removeEventListener('click', onConfirm);
            els.btnCancelBackup.removeEventListener('click', onCancel);
            els.btnCloseBackup.removeEventListener('click', onCancel);
            els.backupFormatBackup?.removeEventListener('change', updateModeVisibility);
            els.backupFormatTigroup?.removeEventListener('change', updateModeVisibility);
        };
        const onCancel = () => {
            cleanup();
            els.backupModal.classList.add('hidden');
            resolve(null);
        };
        const onConfirm = () => {
            const format = els.backupFormatTigroup?.checked && allowTigroup ? 'tigroup' : 'backup';
            let mode = TIG_MODE.RAM | TIG_MODE.ARCHIVE | TIG_MODE.FLASH;
            if (format === 'tigroup') {
                mode = 0;
                if (els.backupIncludeRam?.checked) {
                    mode |= TIG_MODE.RAM;
                }
                if (els.backupIncludeArchive?.checked) {
                    mode |= TIG_MODE.ARCHIVE;
                }
                if (els.backupIncludeFlash?.checked) {
                    mode |= TIG_MODE.FLASH;
                }
            }
            cleanup();
            els.backupModal.classList.add('hidden');
            resolve({ format, mode });
        };
        els.btnConfirmBackup.addEventListener('click', onConfirm);
        els.btnCancelBackup.addEventListener('click', onCancel);
        els.btnCloseBackup.addEventListener('click', onCancel);
        els.backupFormatBackup?.addEventListener('change', updateModeVisibility);
        els.backupFormatTigroup?.addEventListener('change', updateModeVisibility);
    });
}

function normalizeFolderPath(folder) {
    return String(folder || '')
        .replace(/^[\\/]+/, '')
        .replace(/[\\/]+$/, '')
        .replace(/[\\/]+/g, '/');
}

function findDirlistMatch(name, type, folder, location) {
    const targetFolder = normalizeFolderPath(folder);
    return state.dirlist.find(entry => {
        if (entry.kind !== 'var') {
            return false;
        }
        const entryFolder = normalizeFolderPath(entry.folder);
        const sameName = isNspireActive() && entry.filename
            ? /\.tns$/i.test(entry.filename) && entry.filename.slice(0, -4) === name : entry.name === name;
        return sameName && entry.type === type && entryFolder === targetFolder;
    });
}

async function performTransfers(plan, module, options) {
    const { receipt } = options;
    const handle = await ensureCableOpen();
    const model = getActiveCalcModelId();
    const needsEot = model === 2 || model === 6; // TI-82 / TI-85
    const isCancelled = result => {
        if (result === 256) return true; // ERR_ABORT
        const raw = module?._get_raw_protocol_code?.(result) || 0;
        return raw === 0xCCCC || raw === 0xCCCD
            || ((raw === 0x434E || raw === 0x5155) && result === TICALCS_EVO_ERROR); // CN / QU
    };
    let pendingEot = false;
    const finishVarSend = async () => {
        if (!pendingEot) return;
        pendingEot = false;
        const result = await ccallAsync(module, 'finish_var_send', 'number', ['number'], [handle],
            { timeoutMs: 60000, useProgress: true, progressLabel: 'Finishing transfer' });
        if (result !== 0) {
            throw new Error(`Failed to finish transfer: ${formatErrorResult(module, result)}`);
        }
    };
    let successCount = 0;
    let sentBytes = 0;
    const configuredCableTimeout = Number(state.settings?.cableTimeout);
    const originalCableTimeout = Number.isFinite(configuredCableTimeout) && configuredCableTimeout > 0
        ? configuredCableTimeout
        : 50;
    const archiveEntryTimeout = 250; // 25.0s (setting unit is 1/10s)
    const osEntryTimeout = 600; // 60s; can take a while sometimes

    for (const item of plan) {
        if (!item.path) {
            continue;
        }
        try {
            const isVar = isVarFileClass(item.fileClass);
            const displayName = item.entryName ? `${item.file.name} (${item.entryName})` : item.file.name;
            if (!confirmEvoOsModelMismatch(item, module)) {
                log(`Skipped ${item.file.name}, because the cross-model OS transfer was declined.`);
                continue;
            }
            let targetName = item.entryName || '';
            const targetFolder = options.hasFolder ? (item.targetFolder || item.entryFolder || '') : '';
            const folderOverride = options.hasFolder && isVar && item.targetFolder && item.targetFolder !== item.entryFolder
                ? item.targetFolder
                : '';
            const locationMask = item.locationMask ?? 3;
            const selectionLocation = item.targetLocation || item.locationMode || item.defaultLocation;
            const canOverrideLocation = options.hasArchive && isVar && locationMask === 3;
            const requestedLocation = canOverrideLocation ? selectionLocation : 'auto';
            let targetLocation = selectionLocation;
            if (!canOverrideLocation) {
                if (locationMask === 2) {
                    targetLocation = 'archive';
                } else if (locationMask === 1) {
                    targetLocation = 'ram';
                } else if (requestedLocation === 'auto') {
                    targetLocation = item.entryAttr === 3 ? 'archive' : 'ram';
                }
            }

            let existing = null;
            if (!needsEot && isVar && state.dirlist.length && targetName && item.entryType != null) {
                existing = findDirlistMatch(targetName, item.entryType, targetFolder, targetLocation);
                if (existing) {
                    const overwrite = options.overwriteAll
                        ? true
                        : confirm(tFormat('confirm_overwrite_existing', { name: targetName }));
                    if (!overwrite) {
                        log(`Skipped ${item.file.name}, because overwriting was declined.`);
                        continue;
                    }
                    if (existing.attr !== 0 && hasSilverlinkConnected()) {
                        const msg = tFormat('alert_cannot_overwrite_locked', { name: targetName });
                        log(msg);
                        alert(msg);
                        continue;
                    }
                    if (isTI89TActive()) {
                        if (receipt && !(await receipt.launch())) return { successCount };
                        if (existing.attr !== 0) {
                            const clearAttrResult = await ccallAsync(
                                module,
                                'calc_change_attr',
                                'number',
                                ['number', 'string', 'string', 'number', 'number', 'string', 'string'],
                                [handle, targetFolder, targetName, item.entryType, 0, existing.folder_hex, existing.name_hex],
                                { timeoutMs: PROGRESS_IDLE_TIMEOUT_MS, useProgress: true, progressLabel: `Updating ${targetName}` }
                            );
                            if (clearAttrResult !== 0) {
                                const msg = tFormat('alert_failed_clear_attributes', {
                                    name: targetName,
                                    error: formatErrorResult(module, clearAttrResult)
                                });
                                log(msg);
                                alert(msg);
                                continue;
                            }
                        }
                        const deleteResult = await ccallAsync(
                            module,
                            'calc_del_var',
                            'number',
                            ['number', 'string', 'string', 'number', 'string', 'string'],
                            [handle, targetFolder, targetName, item.entryType, existing.folder_hex, existing.name_hex],
                            { timeoutMs: PROGRESS_IDLE_TIMEOUT_MS, useProgress: true, progressLabel: `Deleting ${targetName}` }
                        );
                        if (deleteResult !== 0) {
                            const deleteRaw = module ? module._get_raw_protocol_code(deleteResult) : 0;
                            let msg = '';
                            if (deleteRaw === 0x0021) {
                                msg = tFormat('alert_cannot_overwrite_locked', { name: targetName });
                            } else {
                                msg = tFormat('alert_failed_delete_existing', {
                                    name: targetName,
                                    error: formatErrorResult(module, deleteResult)
                                });
                            }
                            log(msg);
                            alert(msg);
                            continue;
                        }
                        state.dirlist = state.dirlist.filter(entry => entry !== existing);
                        existing = null;
                    }
                }
            }

            const guidedRestore = item.fileClass === 'backup' && [2, 3, 6, 7].includes(model);
            if (!guidedRestore && receipt && !(await receipt.launch())) return { successCount };
            let locationCode = -1;
            if (isVar && locationMask === 1) {
                locationCode = 0;
            } else if (isVar && locationMask === 2) {
                locationCode = 1;
            } else if (canOverrideLocation && selectionLocation !== item.defaultLocation) {
                locationCode = selectionLocation === 'archive' ? 1 : 0;
            }
            const isArchiveOrFlashTransfer = item.fileClass === 'application'
                || item.fileClass === 'flash'
                || item.fileClass === 'os'
                || (isVar && targetLocation === 'archive');
            const entryCableTimeout = item.fileClass === 'os'
                ? Math.max(originalCableTimeout, osEntryTimeout)
                : isArchiveOrFlashTransfer
                ? Math.max(originalCableTimeout, archiveEntryTimeout)
                : originalCableTimeout;

            let timeoutAdjusted = false;
            if (module && entryCableTimeout !== originalCableTimeout) {
                try {
                    module._set_cable_timeout(entryCableTimeout);
                    timeoutAdjusted = true;
                } catch (err) {
                    console.warn('[WebTILP] Failed to set temporary cable timeout for archive/flash transfer', err);
                }
            }

            let result = 0;
            try {
                const manualRestore = item.fileClass === 'backup' && [2, 6, 7].includes(model);
                const deferEot = needsEot && isVar;
                if (!deferEot) await finishVarSend();
                if (deferEot) {
                    // A variable send can change memory even if the batch later fails.
                    state.backupDirlistGeneration++;
                    if (state.backupDirlistLoaded) setBackupDirlist(null);
                }
                // A failed send may leave the protocol out of sync. Only
                // finalize after a successful data exchange, never after abort.
                pendingEot = false;
                clearNativeWarnings();
                const send = () => {
                    if (item.sendByEntry && Number.isInteger(item.entryIndex)) {
                        return ccallAsync(
                            module,
                            'send_file_entry_custom',
                            'number',
                            ['number', 'string', 'number', 'number', 'string', 'number', 'number'],
                            [handle, item.path, item.entryIndex, item.containerKind || 0, folderOverride, locationCode, Number(deferEot)],
                            { timeoutMs: manualRestore ? null : 60000, useProgress: true, progressLabel: `Sending ${displayName}` }
                        );
                    } else {
                        return ccallAsync(
                            module,
                            'send_file_custom',
                            'number',
                            ['number', 'string', 'string', 'number', 'number'],
                            [handle, item.path, folderOverride, locationCode, Number(deferEot)],
                            { timeoutMs: manualRestore ? null : 60000, useProgress: true, progressLabel: `Sending ${displayName}` }
                        );
                    }
                };
                const restore = needsEot && item.fileClass === 'backup'
                    ? () => transferBackupWithDirlist(module, item.path, send) : send;
                result = guidedRestore
                    ? await runGuidedLinkTransfer('restore', displayName, restore, receipt) : await send();
                if (result === null) break;
                pendingEot = deferEot && result === 0;
            } finally {
                if (timeoutAdjusted) {
                    try {
                        module._set_cable_timeout(originalCableTimeout);
                    } catch (err) {
                        console.warn('[WebTILP] Failed to restore cable timeout after archive/flash transfer', err);
                    }
                }
            }

            if (result === 0) {
                log(`Sent ${displayName} successfully.`);
                successCount += 1;
                if (receipt) sentBytes += item.sendByEntry ? (item.entrySize ?? 0) : item.file.size;
                if (isVar && !needsEot && targetName && item.entryType != null) {
                    state.dirlist.push({
                        name: targetName,
                        type: item.entryType,
                        folder: targetFolder,
                        attr: targetLocation === 'archive' ? 3 : (targetLocation === 'ram' ? 0 : item.entryAttr),
                        kind: 'var',
                        is_folder: 0,
                        size: item.entries?.[0]?.size ?? item.file.size
                    });
                }
            } else {
                if (isCancelled(result)) {
                    const message = `Transfer cancelled on calculator: ${formatErrorResult(module, result)}`;
                    log(message);
                    const error = new Error(message);
                    error.silent = true;
                    throw error;
                }
                if (needsEot) {
                    throw new Error(`Failed to send ${displayName}: ${formatErrorResult(module, result)}.${getNativeWarningSuffix(result)}`);
                }
                log(`Failed to send ${displayName}: ${formatErrorResult(module, result)}.${getNativeWarningSuffix(result)}`);
            }
        } catch (err) {
            if (err?.silent || needsEot) {
                throw err;
            }
            const label = item?.entryName ? `${item.file?.name || 'file'} (${item.entryName})` : (item.file?.name || 'file');
            log(`Failed to send ${label}: ${err?.message || 'unknown error'}.${getNativeWarningSuffix()}`);
        }
    }
    // Close even when trailing entries were skipped.
    // Do not report a successful batch until the calculator acknowledges EOT.
    await finishVarSend();
    receipt?.record(sentBytes, successCount);
    return { successCount };
}

async function sendNumWorksFiles(files, receipt) {
    const normalizeName = globalThis.WebTILPNumWorks?.normalizeScriptName;
    if (!normalizeName || !state.numWorksBackend) {
        throw new Error(t('numworks_backend_not_connected'));
    }
    const existing = new Map(state.dirlist
        .filter(entry => entry.kind === 'numworks')
        .map(entry => [String(entry.name).toLowerCase(), entry]));
    const pending = [];
    const pendingNames = new Set();
    for (const file of files) {
        if (!/\.py$/i.test(file.name || '')) {
            log(tFormat('numworks_unsupported_file', { file: file.name }));
            continue;
        }
        const normalized = normalizeName(file.name);
        const key = normalized.toLowerCase();
        if (pendingNames.has(key)) {
            throw new Error(tFormat('numworks_duplicate_normalized', { name: normalized }));
        }
        const existingEntry = existing.get(key);
        if (existingEntry
            && !confirm(tFormat('numworks_confirm_overwrite', {
                file: file.name,
                name: normalized
            }))) {
            log(tFormat('numworks_overwrite_skipped', { file: file.name }));
            continue;
        }
        const originalBase = String(file.name).replace(/\.py$/i, '');
        if (originalBase !== normalized) {
            log(tFormat('numworks_name_normalized', {
                file: file.name,
                name: normalized
            }));
        }
        pendingNames.add(key);
        pending.push({
            name: normalized,
            code: await file.text(),
            autoImport: existingEntry ? Boolean(existingEntry.attr) : true
        });
    }
    if (!pending.length) {
        log(t('numworks_no_supported_scripts'));
        return;
    }
    if (receipt && !(await receipt.launch())) return;
    await state.numWorksBackend.upsertScripts(pending);
    if (receipt) {
        const encoder = new TextEncoder();
        receipt.record(pending.reduce((bytes, script) => bytes + encoder.encode(script.code).length, 0), pending.length);
    }
    setSelectedFiles([]);
    readNumWorksInfo();
    applyNumWorksStorageSnapshot();
    log(tFormat('numworks_scripts_sent', { count: pending.length }));
}

function isValidCasioStorageName(name) {
    return Boolean(name && name.length <= 22
        && name !== '.' && name !== '..'
        && !/[\\/\x00-\x1F\x7F-\uFFFF]/.test(name));
}

async function sendCasioFlashFiles(drive, files, directory, receipt) {
    if (state.casioFlashWriting) return;
    state.casioFlashWriting = true;
    els.btnConnect.disabled = true;
    let copied = 0;
    try {
        let folderPath = normalizeFolderPath(directory);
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
            folder = await getCasioFlashFolder(drive, folderPath);
        }
        const existing = new Map();
        for await (const entry of folder.values()) existing.set(entry.name.toLowerCase(), entry);
        const sentNames = new Set();
        for (const file of files) {
            const name = file.name;
            const key = name.toLowerCase();
            const previous = existing.get(key);
            if (sentNames.has(key)) {
                log(tFormat('casio_duplicate_filename', { file: name }));
                continue;
            }
            sentNames.add(key);
            if (previous?.kind === 'file' && !confirm(tFormat('casio_confirm_overwrite', {
                file: previous.name,
                folder: folderPath || t('casio_storage_root')
            }))) {
                log(tFormat('casio_overwrite_skipped', { file: name }));
                continue;
            }
            if (receipt && !(await receipt.launch())) return;
            const progress = tFormat('casio_progress_sending_file', { file: name });
            startProgress(progress);
            try {
                await writeCasioFlashFile(folder, previous?.name ?? name, file, Boolean(previous));
                copied++;
                receipt?.record(file.size);
                log(tFormat('casio_file_sent', { file: name }));
            } catch (error) {
                log(tFormat('casio_file_send_failed', { file: name, error: error.message }));
            } finally {
                stopProgress(progress);
            }
        }
        if (copied) {
            setSelectedFiles([]);
            await refreshDirlist();
        }
    } finally {
        state.casioFlashWriting = false;
        els.btnConnect.disabled = false;
    }
}

async function sendCasioFiles(files, directory, receipt) {
    if (state.casioFlashDrive) {
        await sendCasioFlashFiles(state.casioFlashDrive, files, directory, receipt);
        return;
    }
    if (!state.casioStorageSupported) {
        throw new Error(t('casio_storage_protocol_unavailable'));
    }
    const module = await initModule();
    if (!state.casioFileSnapshotLoaded
        && !confirm(t('casio_confirm_unchecked_overwrite'))) {
        log(t('casio_upload_cancelled'));
        return;
    }
    const normalizedDirectory = normalizeFolderPath(directory || '');
    if (normalizedDirectory.includes('/')
        || (normalizedDirectory && !isValidCasioStorageName(normalizedDirectory))) {
        throw new Error(tFormat('casio_invalid_folder', { folder: directory }));
    }
    // Keep the pre-upload collision set even after a successful send makes the
    // global listing stale. Every later file still needs its own confirmation.
    const existingFiles = state.casioFileSnapshotLoaded ? state.dirlist.slice() : [];
    const pendingNames = new Set();
    let successCount = 0;
    for (let index = 0; index < files.length; index++) {
        const file = files[index];
        const name = String(file.name || '').split(/[\\/]/).pop();
        const key = `${normalizedDirectory}\u0000${name}`.toLowerCase();
        if (!isValidCasioStorageName(name)) {
            log(tFormat('casio_invalid_filename', { file: file.name }));
            continue;
        }
        if (pendingNames.has(key)) {
            log(tFormat('casio_duplicate_filename', { file: name }));
            continue;
        }
        pendingNames.add(key);
        const existing = existingFiles.find(entry => entry.kind === 'casio'
            && entry.is_folder !== 1
            && String(entry.folder || '').toLowerCase()
                === normalizedDirectory.toLowerCase()
            && String(entry.name || '').toLowerCase() === name.toLowerCase());
        if (existing && !confirm(tFormat('casio_confirm_overwrite', {
            file: name,
            folder: normalizedDirectory || t('casio_storage_root')
        }))) {
            log(tFormat('casio_overwrite_skipped', { file: name }));
            continue;
        }
        if (receipt && !(await receipt.launch())) return;
        const path = `/casio-upload-${index}.bin`;
        try {
            module.FS.writeFile(path, new Uint8Array(await file.arrayBuffer()));
            const result = await ccallAsync(module, 'casio_send_file', 'number',
                ['string', 'string', 'string'],
                [path, normalizedDirectory, name], {
                    timeoutMs: null,
                    useProgress: true,
                    progressLabel: tFormat('casio_progress_sending_file', { file: name })
                });
            if (result === 0) {
                successCount += 1;
                receipt?.record(file.size);
                state.casioFileSnapshotLoaded = false;
                log(tFormat('casio_file_sent', { file: name }));
            } else {
                log(tFormat('casio_file_send_failed', {
                    file: name,
                    error: formatCasioError(module, result)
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
        setSelectedFiles([]);
        await refreshDirlist();
    }
}

async function sendSelectedFiles(receipt) {
    const files = state.selectedFiles.length
        ? state.selectedFiles
        : Array.from(els.fileInput.files || []);
    if (!files.length) {
        log('No files selected.');
        return;
    }
    setButtonLoading(els.btnSendFiles, true);
    try {
        if (!state.casioFlashDrive && String(state.settings?.calcModel).startsWith('sharp-') && getSharpModelProfile().family === 'celk1'
            && state.activeFamily !== 'sharp') {
            await connect();
            if (state.activeFamily !== 'sharp') return;
        }
        if (state?.activeFamily === 'sharp') { await sendSharpFiles(files, { receipt }); return; }
        if (isHPLegacyActive()) {
            try {
                await sendHPLegacyFiles(files, receipt);
            } catch (error) {
                logError(error, t('hp_legacy_upload_failed'));
            }
            return;
        }
        if (isCasioActive()) {
            try {
                await sendCasioFiles(files, undefined, receipt);
            } catch (error) {
                logError(error, t('casio_upload_failed'));
            }
            return;
        }
        if (state.zeroBackend) { await sendZeroFiles(files, receipt); return; }
        if (isHPPrimeActive()) {
            const module = await initModule();
            let successCount = 0;
            let appPartsSent = false;
            // Handle app parts while the cache is still valid: top-level sends
            // below invalidate it. Never send these as independent variables.
            for (const file of files.filter(file => /\.(hpappprgm|hpappnote)$/i.test(file.name))) {
                const app = chooseHPPrimeAppForFile(file);
                if (app && await sendHPPrimeAppResources([file], app, receipt)) appPartsSent = true;
            }
            const topLevelFiles = files.filter(file => !/\.(hpappprgm|hpappnote)$/i.test(file.name));
            if (!topLevelFiles.length) {
                if (appPartsSent) setSelectedFiles([]);
                return;
            }
            if (!state.hpFileSnapshotLoaded
                && !confirm(t('hp_prime_confirm_unchecked_overwrite'))) {
                log(t('hp_prime_upload_cancelled'));
                return;
            }
            for (let index = 0; index < topLevelFiles.length; index++) {
                const file = topLevelFiles[index];
                const identity = getHPPrimeUploadIdentity(file.name);
                if (!identity) {
                    log(tFormat('hp_prime_unsupported_file', { file: file.name }));
                    continue;
                }
                const duplicate = state.hpFileSnapshotLoaded
                    ? state.dirlist.find(entry => {
                        const entryExtension = String(entry.extension || '').toLowerCase();
                        const normalizedExtension = entryExtension === 'hpmatrix'
                            ? 'hpmat' : entryExtension;
                        return entry.kind === 'hp' && entry.name === identity.name
                            && normalizedExtension === identity.extension;
                    })
                    : null;
                if (duplicate && !confirm(tFormat('hp_prime_confirm_overwrite', {
                    file: file.name,
                    existing: duplicate.name
                }))) {
                    log(tFormat('hp_prime_overwrite_skipped', { file: file.name }));
                    continue;
                }
                if (receipt && !(await receipt.launch())) return;
                const path = `/hp-prime-upload-${index}.bin`;
                try {
                    module.FS.writeFile(path, new Uint8Array(await file.arrayBuffer()));
                    const result = await ccallAsync(module, 'hp_prime_send_file', 'number',
                        ['string', 'string'], [path, file.name], {
                            timeoutMs: null,
                            useProgress: true,
                            progressLabel: tFormat('hp_prime_progress_sending_file', { file: file.name })
                        });
                    if (result === 0) {
                        successCount += 1;
                        receipt?.record(file.size);
                        state.hpFileSnapshotLoaded = false;
                        log(tFormat('hp_prime_file_sent', { file: file.name }));
                    } else {
                        log(tFormat('hp_prime_file_send_failed', {
                            file: file.name,
                            error: formatHPPrimeError(module, result)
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
                setSelectedFiles([]);
                await refreshDirlist();
            }
            return;
        }
        if (isNumWorksActive()) {
            try {
                await sendNumWorksFiles(files, receipt);
            } catch (error) {
                logError(error, t('numworks_upload_failed'));
            }
            return;
        }
        await processIncomingTransfers(files, {
            receipt,
            checkCableMismatch: false,
            useModal: true,
            errorContext: 'Send files failed'
        });
    } finally {
        setButtonLoading(els.btnSendFiles, false);
        // A completed HP Prime transfer can clear the selected files while the
        // button is still in its loading state. Recompute from the current
        // selection after restoring the button so stale pre-transfer state
        // cannot leave it enabled.
        updateSendFilesButtonState();
    }
}

async function processIncomingTransfers(files, options = {}) {
    const {
        receipt,
        dropFolder = '',
        useModal = true,
        checkCableMismatch = false,
        errorContext = 'Send files failed'
    } = options;

    if (!files.length) {
        return;
    }

    // Drops use this same batch without a loading button.
    const resumeLiveScreen = state.nspireLiveScreen && holdNspireLiveScreen(state.nspireLiveScreen);
    try {
        await authorizeDevice();
        if (checkCableMismatch && promptCableMismatchResolution()) {
            return;
        }
        if (!ensureSilverlinkModelSelected()) {
            return;
        }
        const module = await initModule();
        await ensureCableOpen();
        await updateCapabilities();
        await ensureDirlistLoadedWithPrompt();

        const hasFolder = (state.features & FEATURE_FLAGS.FTS_FOLDER) !== 0;
        const hasArchive = (state.features & FEATURE_FLAGS.OPS_CHATTR) !== 0 || (state.features & FEATURE_FLAGS.FTS_FLASH) !== 0;
        const folders = hasFolder ? getDirlistFolders() : [];
        const effectiveFolder = hasFolder ? (dropFolder || '') : '';

        if (!useModal && effectiveFolder) {
            log(`Target folder: ${effectiveFolder}`);
        }

        const bundleCandidates = files.filter(isCeBundleFile);
        if (bundleCandidates.length > 0) {
            if (bundleCandidates.length !== files.length) {
                alert(t('alert_bundle_only_files'));
                return;
            }
            if (bundleCandidates.length > 1) {
                alert(t('alert_bundle_one_at_a_time'));
                return;
            }
            const bundleResult = await handleCeBundleTransfer(bundleCandidates[0], module, { hasFolder, hasArchive, folders, receipt });
            if (bundleResult?.successCount > 0) {
                setSelectedFiles([]);
            }
            return;
        }

        const plan = await buildTransferPlan(files, module);
        const planPaths = [...new Set(plan.map(item => item.path).filter(Boolean))];
        let selections = [];
        let overwriteAll = false;
        try {
            if (useModal) {
                const modalResult = await openTransferModal(plan, { hasFolder, hasArchive, folders });
                if (!modalResult) {
                    return;
                }
                selections = modalResult.selections;
                overwriteAll = modalResult.overwriteAll;
            } else {
                selections = plan.map(item => ({
                    ...item,
                    targetFolder: effectiveFolder
                }));
            }

            const { successCount } = await performTransfers(selections, module, { hasFolder, hasArchive, overwriteAll, receipt });
            const hasOsTransfer = selections.some(item => item.fileClass === 'os');
            if (successCount > 0) {
                setSelectedFiles([]);
                if (!hasOsTransfer && (state.features & FEATURE_FLAGS.OPS_DIRLIST) !== 0) {
                    await refreshDirlist();
                }
            }
        } finally {
            planPaths.forEach(path => {
                try {
                    module.FS.unlink(path);
                } catch {
                    // ignore
                }
            });
        }
    } catch (err) {
        logError(err, errorContext);
    } finally {
        resumeLiveScreen?.();
    }
}

async function receiveVariables(receipt) {
    if (!hasManualVariableLink(getActiveCalcModelId())) return;
    setButtonLoading(els.btnReceiveVars, true);
    try {
        const handle = await ensureCableOpen();
        const module = state.module;
        const dir = '/downloads';
        if (!module.FS.analyzePath(dir).exists) module.FS.mkdir(dir);
        if (receipt && !(await receipt.launch())) return;
        const result = await runGuidedLinkTransfer('receive-vars', '', () =>
            ccallAsync(module, 'calc_recv_var_ns', 'number', ['number', 'string'], [handle, dir], {
                timeoutMs: null, useProgress: true, progressLabel: t('receive_variables_waiting')
            }));
        if (result !== 0) throw new Error(formatErrorResult(module, result));
        await downloadLastReceived(module, undefined, receipt);
    } catch (error) {
        logError(error, t('receive_variables'));
    } finally {
        setButtonLoading(els.btnReceiveVars, false);
    }
}

async function receiveBackup(receipt) {
    if (state?.activeFamily === 'sharp') {
        if (!getSharpCapabilities().backup) { log(t('sharp_legacy_limits')); return; }
        await runSharpOperation(t('sharp_backup'), async backend => {
            if (receipt && !(await receipt.launch())) return;
            saveSharpDownload(await backend.receiveBackup(), backend, receipt);
        });
        return;
    }

    setButtonLoading(els.btnReceiveBackup, true);
    try {
        if (isHPLegacyActive()) {
            log(t('hp_legacy_backup_unavailable'));
            return;
        }
        if (isCasioActive()) {
            log(t('casio_backup_unavailable'));
            return;
        }
        if (isHPPrimeActive()) {
            const module = await initModule();
            if (!module.FS.analyzePath('/downloads').exists) {
                module.FS.mkdir('/downloads');
            }
            if (receipt && !(await receipt.launch())) return;
            const target = '/downloads/hp-prime-backup.zip';
            const refresh = beginHPPrimeFileSnapshot(module);
            let result;
            try {
                result = await ccallAsync(module, 'hp_prime_backup', 'number', ['string'], [target], {
                    timeoutMs: null,
                    useProgress: true,
                    progressLabel: t('hp_prime_progress_receiving_backup')
                });
            } catch (error) {
                finishHPPrimeFileSnapshot(module, refresh, false);
                throw error;
            }
            if (result !== 0) {
                finishHPPrimeFileSnapshot(module, refresh, false);
                log(tFormat('hp_prime_backup_failed', {
                    error: formatHPPrimeError(module, result)
                }));
                return;
            }
            const snapshotCount = finishHPPrimeFileSnapshot(module, refresh, true);
            const data = module.FS.readFile(target);
            triggerDownload('hp-prime-backup.zip', data, receipt);
            module.FS.unlink(target);
            log(tFormat('hp_prime_backup_received', { count: snapshotCount }));
            return;
        }
        if (isNumWorksActive()) {
            if (receipt && !(await receipt.launch())) return;
            const data = await state.numWorksBackend.readRawStorageImage();
            const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
            triggerDownload(`numworks-storage-${stamp}.bin`, data, receipt);
            log(tFormat('numworks_backup_received', { size: data.byteLength }));
            return;
        }
        await authorizeDevice();
        const module = await initModule();
        const handle = await ensureHandle();
        await updateCapabilities();
        const allowTigroup = (state.features & FEATURE_FLAGS.FTS_FLASH) !== 0;
        let defaultFormat = allowTigroup ? 'tigroup' : 'backup';
        let defaultMode = TIG_MODE.RAM | TIG_MODE.ARCHIVE | TIG_MODE.FLASH;
        let backupChoice = null;

        while (true) {
            // Native backups need no directory listing; TIGroup lists in the backend.
            backupChoice = await openBackupModal({
                allowTigroup,
                defaultFormat,
                defaultMode
            });
            if (!backupChoice) {
                return;
            }
            defaultFormat = backupChoice.format;
            defaultMode = backupChoice.mode;

            if (backupChoice.format === 'tigroup' && backupChoice.mode === TIG_MODE.NONE) {
                log('Select at least one data type for TIGroup.');
                defaultFormat = 'tigroup';
                continue;
            }
            if (backupChoice.format === 'backup') {
                const estimatedSize = estimateBackupSize();
                if (estimatedSize > 65535) {
                    const proceed = confirm(t('confirm_large_backup_continue_standard'));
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
        const extension = isTigroup ? 'tig' : module.ccall('get_backup_ext', 'string', [], []);
        if (!extension) {
            throw new Error('No backup file extension is available for this calculator.');
        }
        const filename = `backup.${extension}`;
        const target = `/downloads/${filename}`;
        const model = getActiveCalcModelId();
        const manualBackup = !isTigroup && [2, 6, 7].includes(model);
        const progressLabel = manualBackup ? getNativeBackupWaitingLabel(model) : 'Receiving backup';
        if (manualBackup) log(progressLabel);
        const receive = () => ccallAsync(module, 'calc_recv_backup', 'number', ['number', 'string'],
            [handle, target], { timeoutMs: manualBackup ? null : PROGRESS_IDLE_TIMEOUT_MS, useProgress: true, progressLabel });
        if (receipt && !(await receipt.launch())) return;
        const epoch = state.operationEpoch;
        const result = isTigroup
            ? await ccallAsync(module, 'calc_recv_tigroup', 'number', ['number', 'string', 'number'], [handle, target, backupChoice.mode], { timeoutMs: PROGRESS_IDLE_TIMEOUT_MS, useProgress: true, progressLabel: 'Receiving backup (tigroup)' })
            : await runGuidedLinkTransfer('receive', '', [2, 6].includes(model)
                ? () => transferBackupWithDirlist(module, target, receive) : receive);
        if (epoch !== state.operationEpoch) return;
        if (result !== 0) {
            log(`Backup failed (${formatErrorResult(module, result)}).`);
            return;
        }
        await downloadLastReceived(module, filename, receipt);
        log(isTigroup ? 'TIGroup backup received.' : 'Backup received.');
    } catch (err) {
        logError(err, 'Receive backup failed');
    } finally {
        setButtonLoading(els.btnReceiveBackup, false);
    }
}

async function receiveOs(receipt) {
    if (state?.activeFamily === 'sharp') { await receiveSharpDump(false, receipt); return; }

    setButtonLoading(els.btnReceiveOs, true);
    try {
        if (!isNspireActive()) {
            log('OS receive is only supported on TI-Nspire calculators.');
            return;
        }
        await authorizeDevice();
        const module = await initModule();
        const handle = await ensureHandle();
        if (!module.FS.analyzePath('/downloads').exists) {
            module.FS.mkdir('/downloads');
        }
        const notice = t('confirm_receive_os_notice');
        if (!confirm(notice)) {
            return;
        }
        if (receipt && !(await receipt.launch())) return;
        state.nspireOsReceiveStarted = true;
        updateNspireOsButtons(true, (state.features & FEATURE_FLAGS.OPS_ROMDUMP) !== 0);
        const extension = getFlashOsExtensionFromModule(module);
        const baseName = 'ti-nspire-os';
        const targetName = extension ? `${baseName}.${extension}` : 'ti-nspire-os.tnc';
        const target = `/downloads/${targetName}`;
        state.partialOsPath = target;
        const result = await ccallAsync(module, 'calc_recv_os', 'number', ['number', 'string'], [handle, target], { timeoutMs: null, useProgress: true, progressLabel: 'Receiving OS' });
        if (result !== 0) {
            log(`OS receive failed (${formatErrorResult(module, result)}).`);
            return;
        }
        await downloadLastReceived(module, 'ti-nspire-os.tnc', receipt);
        log('OS received as .tnc.');
    } catch (err) {
        logError(err, 'Receive OS failed');
    } finally {
        setButtonLoading(els.btnReceiveOs, false);
    }
}

async function downloadPartialOs() {
    setButtonLoading(els.btnDownloadOsPartial, true);
    try {
        const module = await initModule();
        const path = state.partialOsPath || '/downloads/ti-nspire-os.tnc';
        if (!module.FS.analyzePath(path).exists) {
            log('No partial OS file found yet.');
            return;
        }
        const data = module.FS.readFile(path);
        const name = path.split('/').pop() || 'ti-nspire-os.tnc';
        triggerDownload(name, data);
        log('Downloaded the current OS image.');
    } catch (err) {
        logError(err, 'Download OS so far failed');
    } finally {
        setButtonLoading(els.btnDownloadOsPartial, false);
    }
}

async function dumpRom(receipt) {
    if (state?.activeFamily === 'sharp') { await receiveSharpDump(true, receipt); return; }

    setButtonLoading(els.btnDumpRom, true);
    const notice = t('confirm_dump_rom_notice');
    if (!confirm(notice)) {
        setButtonLoading(els.btnDumpRom, false);
        return;
    }

    try {
        await authorizeDevice();
        const module = await initModule();
        const handle = await ensureHandle();
        if (!module.FS.analyzePath('/downloads').exists) {
            module.FS.mkdir('/downloads');
        }

        if (receipt && !(await receipt.launch())) return;
        log('Sending ROM dumper...');
        let result = await ccallAsync(module, 'calc_dump_rom_1', 'number', ['number'], [handle], { timeoutMs: 30000, useProgress: true, progressLabel: 'Starting ROM dump' });
        if (result !== 0) {
            log(`ROM dump step 1 failed (${formatErrorResult(module, result)}).`);
            return;
        }

        log('Receiving ROM image...');
        const target = '/downloads/calculator_dump.rom';
        result = await ccallAsync(module, 'calc_dump_rom_2', 'number', ['number', 'number', 'string'], [handle, 0, target], { timeoutMs: null, useProgress: true, progressLabel: 'Dumping ROM' });
        if (result !== 0) {
            log(`ROM dump step 2 failed (${formatErrorResult(module, result)}).`);
            return;
        }
        await downloadLastReceived(module, (state.authorizedDevice?.productName ?? 'ti-calculator') + '_dump.rom', receipt);
        log('ROM dump completed.');
    } catch (err) {
        logError(err, 'ROM dump failed');
    } finally {
        setButtonLoading(els.btnDumpRom, false);
    }
}

async function leaveExamMode() {
    setButtonLoading(els.btnLeaveExam, true);
    let treatDisconnectAsSuccess = false;
    try {
        await authorizeDevice();
        const module = await initModule();
        const handle = await ensureHandle();
        treatDisconnectAsSuccess = isNspireActive();
        const canLeaveExam = module.ccall('calc_leave_exam_mode_supported', 'number', [], []) !== 0;
        if (!canLeaveExam) {
            log('Leave exam mode is not supported by this calculator.');
            return;
        }
        const result = await ccallAsync(
            module,
            'calc_leave_exam_mode',
            'number',
            ['number'],
            [handle],
            { timeoutMs: PROGRESS_IDLE_TIMEOUT_MS, useProgress: true, progressLabel: 'Leaving exam mode' }
        );
        if (result === null || result === undefined || Number.isNaN(Number(result))) {
            if (treatDisconnectAsSuccess) {
                log('Leave exam mode command sent (calculator reset/disconnect is expected).');
                return;
            }
            log('Leave exam mode failed (error (unknown)).');
            return;
        }
        if (result !== 0) {
            // On TI-Nspire, leaving exam mode can immediately reset/disconnect USB.
            // Treat any non-zero result as acceptable for this operation.
            if (treatDisconnectAsSuccess) {
                log('Leave exam mode command sent (calculator reset/disconnect is expected).');
                return;
            }
            log(`Leave exam mode failed (${formatErrorResult(module, result)}).`);
            return;
        }
        log('Leave exam mode command sent.');
    } catch (err) {
        if (treatDisconnectAsSuccess && isAcceptableLeaveExamModeDiscError(err)) {
            log('Leave exam mode command sent (calculator reset/disconnect is expected).');
            return;
        }
        logError(err, 'Leave exam mode failed');
    } finally {
        setButtonLoading(els.btnLeaveExam, false);
    }
}

async function downloadHPPrimeEntry(entry, receipt) {
    if (!Number.isInteger(entry.hpIndex) || entry.hpIndex < 0) {
        throw new Error(tFormat('hp_prime_missing_cache_index', { name: entry.name }));
    }
    if (entry.invalid && !confirm(tFormat('hp_prime_confirm_invalid_crc', { name: entry.name }))) {
        log(tFormat('hp_prime_invalid_crc_skipped', { name: entry.name }));
        return false;
    }
    const module = await initModule();
    if (!module.FS.analyzePath('/downloads').exists) {
        module.FS.mkdir('/downloads');
    }
    const safeName = String(entry.name || 'unnamed').replace(/[\\/\0-\x1F\x7F]/g, '_');
    const extension = String(entry.extension || '').replace(/[^A-Za-z0-9_-]/g, '');
    const isAppChild = Number.isInteger(entry.hpAppChildIndex)
        && entry.hpAppChildIndex >= 0;
    const filename = isAppChild
        ? safeName : (extension ? `${safeName}.${extension}` : safeName);
    const target = isAppChild
        ? `/downloads/hp-prime-${entry.hpIndex}-child-${entry.hpAppChildIndex}.bin`
        : `/downloads/hp-prime-${entry.hpIndex}.bin`;
    if (receipt && !(await receipt.launch())) return false;
    const result = isAppChild
        ? await ccallAsync(module, 'hp_prime_download_cached_app_child', 'number',
            ['number', 'number', 'string'],
            [entry.hpIndex, entry.hpAppChildIndex, target], { timeoutMs: 8000 })
        : await ccallAsync(module, 'hp_prime_download_cached_file', 'number',
            ['number', 'string'], [entry.hpIndex, target], { timeoutMs: 8000 });
    if (result !== 0) {
        throw new Error(tFormat('hp_prime_cached_download_failed', {
            error: formatHPPrimeError(module, result)
        }));
    }
    const data = module.FS.readFile(target);
    triggerDownload(filename, data, receipt);
    module.FS.unlink(target);
    log(tFormat('hp_prime_file_received', { file: filename }));
    return true;
}

async function downloadHPPrimeEntries(entries, receipt) {
    const selectedAppRoots = new Set(entries
        .filter(entry => entry.hpAppRoot && Number.isInteger(entry.hpIndex))
        .map(entry => entry.hpIndex));
    const downloads = entries.filter(entry => !Number.isInteger(entry.hpAppChildIndex)
        || !selectedAppRoots.has(entry.hpIndex));
    for (const entry of downloads) {
        try {
            await downloadHPPrimeEntry(entry, receipt);
        } catch (err) {
            logError(err, tFormat('hp_prime_file_download_failed_context', {
                name: entry.name
            }));
        }
    }
}

function downloadNumWorksEntry(entry, receipt) {
    if (!state.numWorksBackend) {
        throw new Error(t('numworks_backend_not_connected'));
    }
    const script = state.numWorksBackend.getScript(entry.numWorksName || entry.name);
    triggerDownload(script.name, new TextEncoder().encode(script.code), receipt);
    log(tFormat('numworks_file_received', { file: script.name }));
    return true;
}

async function downloadCasioEntry(entry, index = 0, receipt) {
    if (!state.casioStorageSupported || entry.isFolder || entry.is_folder === 1) {
        return false;
    }
    const drive = state.casioFlashDrive;
    if (receipt && !(await receipt.launch())) return false;
    if (drive) {
        const folder = await getCasioFlashFolder(drive, entry.folder);
        const handle = await folder.getFileHandle(entry.name);
        const file = await handle.getFile();
        if (drive !== state.casioFlashDrive) return false;
        triggerDownload(entry.name, file, receipt);
        log(tFormat('casio_file_received', { file: entry.name }));
        return true;
    }
    const module = await initModule();
    if (!module.FS.analyzePath('/downloads').exists) {
        module.FS.mkdir('/downloads');
    }
    const target = `/downloads/casio-${index}.bin`;
    try {
        try {
            module.FS.unlink(target);
        } catch {
            // The temporary target usually does not exist yet.
        }
        const result = await ccallAsync(module, 'casio_receive_file', 'number',
            ['string', 'string', 'string'],
            [entry.folder || '', entry.name, target], {
                timeoutMs: null,
                useProgress: true,
                progressLabel: tFormat('casio_progress_receiving_file', {
                    file: entry.name
                })
            });
        if (result !== 0) {
            throw new Error(formatCasioError(module, result));
        }
        const data = module.FS.readFile(target);
        triggerDownload(entry.name, data, receipt);
        log(tFormat('casio_file_received', { file: entry.name }));
        return true;
    } finally {
        try {
            module.FS.unlink(target);
        } catch {
            // Best-effort cleanup.
        }
    }
}

async function downloadCasioEntries(selections, receipt) {
    const drive = state.casioFlashDrive;
    const selectedFolders = selections
        .filter(entry => entry.isFolder || entry.is_folder === 1)
        .map(entry => normalizeFolderPath(entry.folderPath || entry.name))
        .filter(Boolean);
    const files = state.dirlist.filter(entry => entry.kind === 'casio'
        && entry.is_folder !== 1
        && (selections.some(selected => selected.kind === 'casio'
            && !selected.isFolder && selected.name === entry.name
            && (selected.folder || '') === (entry.folder || ''))
            || selectedFolders.some(folder => {
                const path = normalizeFolderPath(entry.folder);
                return path === folder || (drive && path.startsWith(`${folder}/`));
            })));
    if (selectedFolders.length
        && !confirm(tFormat('confirm_download_items_from_folders', {
            items: files.length,
            folders: selectedFolders.length
        }))) {
        return;
    }
    for (let index = 0; index < files.length; index++) {
        if (drive && drive !== state.casioFlashDrive) return;
        try {
            await downloadCasioEntry(files[index], index, receipt);
        } catch (error) {
            log(tFormat('casio_file_receive_failed', {
                file: files[index].name,
                error: error?.message || t('casio_error_unknown')
            }));
        }
    }
}

async function downloadHPLegacyEntry(entry, receipt) {
    if (entry.isFolder || entry.is_folder === 1) {
        throw new Error(t('hp_legacy_directory_download_unavailable'));
    }
    if (receipt && !(await receipt.launch())) return;
    const received = await state.hpLegacyBackend.receiveFile(entry.name);
    const filename = String(received.name || entry.name || 'hp-object')
        .replace(/[\\/]/g, '_');
    triggerDownload(filename, received.data, receipt);
    log(tFormat('hp_legacy_file_received', { file: entry.name }));
}

async function receiveSelected(receipt) {
    if (state?.activeFamily === 'sharp') {
        if (!getSharpCapabilities().receive) { log(t('sharp_legacy_limits')); return; }
        const entries = getSelectedVarInputs().map(buildEntryFromCheckbox);
        if (!entries.length) return;
        await runSharpOperation(t('sharp_receive'), async backend => {
            if (receipt && !(await receipt.launch())) return;
            for (const entry of entries) saveSharpDownload(await backend.receiveVariable(entry), backend, receipt);
        });
        return;
    }

    const selections = getSelectedVarInputs().map(buildEntryFromCheckbox);
    if (!selections.length) {
        log('No variables selected.');
        return;
    }
    if (state.zeroBackend) {
        await downloadZeroFiles(selections, receipt);
        return;
    }
    if (isHPLegacyActive()) {
        setButtonLoading(els.btnRecvSelected, true);
        try {
            for (const entry of selections) {
                if (!entry.isFolder) await downloadHPLegacyEntry(entry, receipt);
            }
        } catch (err) {
            logError(err, t('hp_legacy_download_failed'));
        } finally {
            setButtonLoading(els.btnRecvSelected, false);
        }
        return;
    }
    if (isCasioActive()) {
        setButtonLoading(els.btnRecvSelected, true);
        try {
            await downloadCasioEntries(selections, receipt);
        } finally {
            setButtonLoading(els.btnRecvSelected, false);
        }
        return;
    }
    if (isHPPrimeActive()) {
        setButtonLoading(els.btnRecvSelected, true);
        try {
            await downloadHPPrimeEntries(selections, receipt);
        } finally {
            setButtonLoading(els.btnRecvSelected, false);
        }
        return;
    }
    if (isNumWorksActive()) {
        setButtonLoading(els.btnRecvSelected, true);
        try {
            if (receipt && !(await receipt.launch())) return;
            for (const entry of selections) {
                downloadNumWorksEntry(entry, receipt);
            }
        } catch (err) {
            logError(err, t('numworks_receive_selected_failed'));
        } finally {
            setButtonLoading(els.btnRecvSelected, false);
        }
        return;
    }
    const normalizePath = (value) => normalizeFolderPath(value || '');
    const isUnderFolder = (folder, parent) => {
        if (!parent) {
            return true;
        }
        return folder === parent || folder.startsWith(`${parent}/`);
    };
    const folderSelections = selections
        .filter(entry => entry.isFolder)
        .map(entry => normalizePath(entry.folderPath || entry.name))
        .filter(Boolean)
        .sort((a, b) => a.length - b.length);
    const keptFolders = [];
    folderSelections.forEach(folder => {
        if (!keptFolders.some(parent => isUnderFolder(folder, parent))) {
            keptFolders.push(folder);
        }
    });
    const uniqueSelections = selections.filter(entry => {
        if (entry.isFolder) {
            const folderPath = normalizePath(entry.folderPath || entry.name);
            return keptFolders.includes(folderPath);
        }
        const entryFolder = normalizePath(entry.folder);
        return !keptFolders.some(parent => isUnderFolder(entryFolder, parent));
    });
    setButtonLoading(els.btnRecvSelected, true);
    try {
        await authorizeDevice();
        const module = await initModule();
        const handle = await ensureHandle();
        if (!module.FS.analyzePath('/downloads').exists) {
            module.FS.mkdir('/downloads');
        }
        if (keptFolders.length) {
            const totalItems = state.dirlist.filter(entry => {
                if (entry.is_folder === 1) {
                    return false;
                }
                const entryFolder = normalizePath(entry.folder);
                if (!entryFolder) {
                    return keptFolders.includes('');
                }
                return keptFolders.some(parent => entryFolder === parent || entryFolder.startsWith(`${parent}/`));
            }).length;
            if (!confirm(tFormat('confirm_download_items_from_folders', { items: totalItems, folders: keptFolders.length }))) {
                return;
            }
        }
        if (receipt && !(await receipt.launch())) return;
        for (const entry of uniqueSelections) {
            if (entry.isFolder) {
                await downloadFolderEntriesWithSession(module, handle, entry.folderPath || entry.name, false, receipt);
                continue;
            }
            const progressLabel = `Receiving ${entry.name}`;
            const result = entry.kind === 'app'
                ? await ccallAsync(module, 'calc_recv_app', 'number', ['number', 'string', 'number', 'string', 'string'], [handle, entry.name, entry.type, '/downloads', entry.name_hex], { timeoutMs: PROGRESS_IDLE_TIMEOUT_MS, useProgress: true, progressLabel })
                : await ccallAsync(module, 'calc_recv_var', 'number', ['number', 'string', 'string', 'number', 'string', 'string', 'string'], [handle, entry.folder, entry.name, entry.type, '/downloads', entry.folder_hex, entry.name_hex], { timeoutMs: getVariableReceiveTimeout(entry), useProgress: true, progressLabel });
            if (result === 0) {
                await downloadLastReceived(module, undefined, receipt);
                log(`Received ${entry.name}.`);
            } else {
                log(`Failed to receive ${entry.name} (${formatErrorResult(module, result)}).`);
            }
        }
    } catch (err) {
        logError(err, 'Receive selected failed');
    } finally {
        setButtonLoading(els.btnRecvSelected, false);
    }
}

function isSameDeleteFolder(entry, folder) {
    const raw = entry.is_folder === 1 || entry.isFolder
        ? getTiFolderRequestHex(entry) : entry.folder_hex;
    const targetRaw = getTiFolderRequestHex(folder);
    if (raw != null && targetRaw != null) {
        return raw.toLowerCase() === targetRaw.toLowerCase();
    }
    const path = entry.is_folder === 1 || entry.isFolder
        ? (entry.folderPath || getEntryFolderPath(entry)) : entry.folder;
    return normalizeFolderPath(path) === normalizeFolderPath(folder.folderPath || folder.name);
}

async function readTiDeletionDirlist(module, handle, folder) {
    const progress = { timeoutMs: null, useProgress: true, progressLabel: 'Loading directory listing' };
    const result = folder
        ? await ccallAsync(module, 'calc_nspire_folder_dirlist_json', 'number', ['number', 'string', 'string'],
            [handle, folder.folderPath || folder.name, getTiFolderRequestHex(folder)], progress)
        : await ccallAsync(module, 'calc_dirlist_json', 'number', ['number', 'string', 'number'],
            [handle, '/dirlist.json', 0], progress);
    if (result !== 0) {
        throw new Error(`Cannot read folder contents (${formatErrorResult(module, result)}).`);
    }
    const parsed = JSON.parse(module.FS.readFile('/dirlist.json', { encoding: 'utf8' }));
    return parsed.vars;
}

function isInsideNspireDeleteFolder(entry, folder) {
    const path = folder.folder ? `${folder.folder}/${folder.name}` : folder.name;
    const wirePath = getTiFolderRequestHex(folder)?.toLowerCase();
    const parent = entry.folder_hex?.toLowerCase();
    return wirePath != null && parent != null
        ? parent === wirePath || parent.startsWith(`${wirePath}2f`)
        : entry.folder === path || entry.folder?.startsWith(`${path}/`);
}

function getNspireFolderDeletionEntries(vars, folder) {
    const files = [];
    const folders = [];
    for (const entry of vars) {
        if (entry.kind !== 'var' || !isInsideNspireDeleteFolder(entry, folder)) continue;
        if (entry.is_folder === 1) {
            folders.push({...entry, kind: 'folder', isFolder: true, folderPath: getEntryFolderPath(entry)});
        } else {
            files.push(entry);
        }
    }
    // Delete every document before its folder, and every subfolder before its parent.
    folders.sort((a, b) => b.folderPath.length - a.folderPath.length);
    return [...files, ...folders];
}

async function deleteEntriesWithSession(module, handle, selections) {
    const model = getActiveCalcModelId();
    const ti68k = [8, 9, 10, 11, 12, 14].includes(model);
    const nspire = isNspireActive();
    const verifyDeletes = ti68k && model !== 14;
    try {
        // Use a fresh, unfiltered listing. Flash apps are global, including
        // those returned alongside each folder's variables by AMS.
        const selectedFolders = selections.filter(entry => entry.isFolder);
        const vars = ti68k && selectedFolders.length
            ? await readTiDeletionDirlist(module, handle) : [];
        const plan = [];
        const seen = new Set();
        const append = entry => {
            const key = JSON.stringify([!!entry.isFolder, entry.kind,
                entry.folder_hex ?? entry.folder, entry.name_hex ?? entry.name, entry.type]);
            if (!seen.has(key)) {
                seen.add(key);
                plan.push(entry);
            }
        };
        for (const entry of selections) {
            if ((ti68k || nspire) && entry.isFolder) {
                if (!normalizeFolderPath(entry.folderPath || entry.name)) {
                    throw new Error('No folder name provided.');
                }
                // A selected ancestor already covers this subtree.
                if (nspire && selectedFolders.some(folder => isInsideNspireDeleteFolder(entry, folder))) {
                    continue;
                }
                const contents = nspire
                    ? getNspireFolderDeletionEntries(await readTiDeletionDirlist(module, handle, entry), entry)
                    : vars.filter(child => child.kind === 'var' && child.is_folder !== 1
                        && isSameDeleteFolder(child, entry));
                contents.forEach(append);
            }
            append(entry);
        }
        for (const entry of plan) {
            const folderPath = entry.folderPath || entry.name;
            const label = entry.isFolder ? `folder ${folderPath}` : entry.name;
            const result = entry.isFolder
                ? await ccallAsync(module, 'calc_del_folder', 'number', ['number', 'string', 'string'],
                    [handle, folderPath, getTiFolderRequestHex(entry)],
                    { timeoutMs: PROGRESS_IDLE_TIMEOUT_MS, useProgress: true, progressLabel: `Deleting ${folderPath}` })
                : await ccallAsync(module, 'calc_del_var', 'number', ['number', 'string', 'string', 'number', 'string', 'string'],
                    [handle, entry.folder, entry.name, entry.type, entry.folder_hex, entry.name_hex],
                    { timeoutMs: PROGRESS_IDLE_TIMEOUT_MS, useProgress: true, progressLabel: `Deleting ${entry.name}` });
            if (result !== 0) {
                log(`Failed to delete ${label} (${formatErrorResult(module, result)}).`);
                return false;
            }
            // Older DBUS models may only acknowledge remote deletion keys.
            // Check the actual result before deleting another variable or folder.
            if (verifyDeletes && entry.kind !== 'app') {
                const remaining = await readTiDeletionDirlist(module, handle);
                const exists = remaining.some(candidate => entry.isFolder
                    ? candidate.is_folder === 1 && isSameDeleteFolder(candidate, entry)
                    : candidate.kind === 'var' && candidate.is_folder !== 1
                        && candidate.type === entry.type
                        && (candidate.name_hex != null && entry.name_hex != null
                            ? candidate.name_hex.toLowerCase() === entry.name_hex.toLowerCase()
                            : candidate.name === entry.name)
                        && (candidate.folder_hex != null && entry.folder_hex != null
                            ? candidate.folder_hex.toLowerCase() === entry.folder_hex.toLowerCase()
                            : normalizeFolderPath(candidate.folder) === normalizeFolderPath(entry.folder)));
                if (exists) {
                    log(`Failed to delete ${label}: it is still present on the calculator.`);
                    return false;
                }
            }
            log(`Deleted ${label}.`);
        }
        return true;
    } finally {
        await refreshDirlist();
    }
}

async function deleteSelected() {
    if (state?.activeFamily === 'sharp' || state.casioFlashDrive) return;

    const selections = getSelectedVarInputs()
        .map(buildEntryFromCheckbox);
    if (!selections.length) {
        log('No variables selected.');
        return;
    }
    if (isHPLegacyActive()) {
        log(t('hp_legacy_mutation_unavailable'));
        return;
    }
    if (isCasioActive()) {
        const files = selections.filter(entry => !entry.isFolder);
        if (!files.length) {
            log(t('casio_no_files_selected'));
            return;
        }
        if (!confirm(tFormat('confirm_delete_items', { count: files.length }))) {
            return;
        }
        setButtonLoading(els.btnDeleteSelected, true);
        try {
            const module = await initModule();
            for (const entry of files) {
                const result = await ccallAsync(module, 'casio_delete_file', 'number',
                    ['string', 'string'], [entry.folder || '', entry.name], {
                        timeoutMs: null,
                        useProgress: true,
                        progressLabel: tFormat('casio_progress_deleting_file', {
                            file: entry.name
                        })
                    });
                if (result === 0) {
                    log(tFormat('casio_file_deleted', { file: entry.name }));
                } else {
                    log(tFormat('casio_file_delete_failed', {
                        file: entry.name,
                        error: formatCasioError(module, result)
                    }));
                }
            }
            await refreshDirlist();
        } catch (error) {
            logError(error, t('casio_delete_failed'));
        } finally {
            setButtonLoading(els.btnDeleteSelected, false);
        }
        return;
    }
    if (!confirm(tFormat(selections.some(entry => entry.isFolder)
        ? 'confirm_delete_items_with_contents' : 'confirm_delete_items', { count: selections.length }))) {
        return;
    }
    setButtonLoading(els.btnDeleteSelected, true);
    try {
        if (state.zeroBackend) { await deleteZeroFiles(selections); return; }
        if (isNumWorksActive()) {
            await state.numWorksBackend.deleteScripts(selections.map(entry => entry.name));
            readNumWorksInfo();
            applyNumWorksStorageSnapshot();
            log(tFormat('numworks_scripts_deleted', { count: selections.length }));
            return;
        }
        await authorizeDevice();
        const module = await initModule();
        const handle = await ensureHandle();
        await deleteEntriesWithSession(module, handle, selections);
    } catch (err) {
        logError(err, 'Delete selected failed');
    } finally {
        setButtonLoading(els.btnDeleteSelected, false);
    }
}

async function renameEntry(entry) {
    if (state?.activeFamily === 'sharp') return;
    if (isHPLegacyActive()) {
        log(t('hp_legacy_mutation_unavailable'));
        return;
    }
    const flashDrive = state.casioFlashDrive;
    if (flashDrive && (state.casioFlashWriting || entry.isFolder || entry.is_folder === 1)) return;
    if (entry.isFolder && !isNspireActive()) {
        log('Folder renaming is only supported on TI-Nspire.');
        return;
    }
    const label = entry.isFolder ? 'folder' : 'item';
    const currentName = entry.name || '';
    const message = tFormat('prompt_rename_entry', { kind: label });
    const newName = prompt(flashDrive && isCasioFlashMainMemory(entry.folder)
        ? `${message}\n\n${t('casio_flash_mainmem_change')}` : message, currentName);
    if (!newName) {
        log('Rename cancelled.');
        return;
    }
    const trimmed = newName.trim();
    if (!trimmed || trimmed === currentName) {
        log('Rename cancelled.');
        return;
    }
    if (trimmed.includes('/')) {
        log('Folder or item names cannot include "/".');
        return;
    }
    if (flashDrive) {
        await mutateCasioFlashFile(flashDrive, entry, trimmed);
        return;
    }

    setButtonLoading(els.btnDeleteSelected, true);
    try {
        if (isHPPrimeActive()) {
            if (!state.hpFileSnapshotLoaded) {
                log(t('hp_prime_app_snapshot_required'));
                return;
            }
            if (!entry.hpAppChildEditable
                || !Number.isInteger(entry.hpIndex)
                || !Number.isInteger(entry.hpAppChildIndex)) {
                log(t('hp_prime_app_core_read_only'));
                return;
            }
            const module = await initModule();
            const result = await ccallAsync(module,
                'hp_prime_rename_cached_app_resource', 'number',
                ['number', 'number', 'string'],
                [entry.hpIndex, entry.hpAppChildIndex, trimmed], {
                    timeoutMs: null,
                    useProgress: true,
                    progressLabel: tFormat('hp_prime_app_progress_updating', {
                        app: entry.folder
                    })
                });
            if (result !== 0) {
                log(tFormat('hp_prime_app_rename_failed', {
                    error: formatHPPrimeError(module, result)
                }));
                return;
            }
            state.expandedFolders.add(entry.folder);
            applyHPPrimeFileSnapshot(module);
            log(tFormat('hp_prime_app_resource_renamed', {
                old: currentName,
                name: trimmed,
                app: entry.folder
            }));
            return;
        }
        if (isNumWorksActive()) {
            const renamed = await state.numWorksBackend.renameScript(currentName, trimmed);
            readNumWorksInfo();
            applyNumWorksStorageSnapshot();
            log(tFormat('numworks_script_renamed', { old: currentName, name: renamed }));
            return;
        }
        if (isCasioActive()) {
            if (!isValidCasioStorageName(trimmed)) {
                log(tFormat('casio_invalid_filename', { file: trimmed }));
                return;
            }
            const targetExists = state.dirlist.some(candidate =>
                candidate.kind === 'casio' && candidate.is_folder !== 1
                && (candidate.folder || '') === (entry.folder || '')
                && candidate.name.toLowerCase() === trimmed.toLowerCase());
            if (targetExists) {
                log(tFormat('casio_rename_target_exists', { file: trimmed }));
                return;
            }
            const module = await initModule();
            const result = await ccallAsync(module, 'casio_rename_file', 'number',
                ['string', 'string', 'string', 'string'],
                [entry.folder || '', currentName, entry.folder || '', trimmed], {
                    timeoutMs: null,
                    useProgress: true,
                    progressLabel: tFormat('casio_progress_renaming_file', {
                        file: currentName
                    })
                });
            await refreshDirlist();
            if (result !== 0) {
                log(tFormat('casio_file_rename_failed', {
                    file: currentName,
                    error: formatCasioError(module, result)
                }));
                return;
            }
            log(tFormat('casio_file_renamed', {
                old: currentName,
                name: trimmed
            }));
            return;
        }
        await authorizeDevice();
        const module = await initModule();
        const handle = await ensureHandle();
        const oldFolder = entry.folder || '';
        const newFolder = oldFolder;
        const result = await ccallAsync(
            module,
            'calc_rename_var',
            'number',
            ['number', 'string', 'string', 'number', 'string', 'string', 'number', 'string', 'string'],
            [handle, oldFolder, currentName, entry.type, newFolder, trimmed, entry.type, entry.folder_hex, entry.name_hex],
            { timeoutMs: PROGRESS_IDLE_TIMEOUT_MS, useProgress: true, progressLabel: `Renaming ${currentName}` }
        );
        if (result !== 0) {
            log(`Rename failed (${formatErrorResult(module, result)}).`);
            return;
        }
        log(`Renamed ${currentName} to ${trimmed}.`);
        await refreshDirlist();
    } catch (err) {
        logError(err, 'Rename failed');
    } finally {
        setButtonLoading(els.btnDeleteSelected, false);
    }
}

async function deleteEntry(entry) {
    if (state?.activeFamily === 'sharp' || entry?.kind === 'zero-var') return;
    if (isHPLegacyActive()) {
        log(t('hp_legacy_mutation_unavailable'));
        return;
    }
    const flashDrive = state.casioFlashDrive;
    if (flashDrive && (state.casioFlashWriting || entry.isFolder || entry.is_folder === 1)) return;
    const message = tFormat(entry.isFolder ? 'confirm_delete_folder_contents' : 'confirm_delete_entry', {
        kind: t(entry.isFolder ? 'kind_folder' : 'kind_item'),
        name: entry.name
    });
    if (!confirm(flashDrive && isCasioFlashMainMemory(entry.folder)
        ? `${message}\n\n${t('casio_flash_mainmem_change')}` : message)) {
        return;
    }
    if (flashDrive) {
        await mutateCasioFlashFile(flashDrive, entry);
        return;
    }
    setButtonLoading(els.btnDeleteSelected, true);
    try {
        if (isHPPrimeActive()) {
            if (!state.hpFileSnapshotLoaded) {
                log(t('hp_prime_app_snapshot_required'));
                return;
            }
            if (!entry.hpAppChildEditable
                || !Number.isInteger(entry.hpIndex)
                || !Number.isInteger(entry.hpAppChildIndex)) {
                log(t('hp_prime_app_core_read_only'));
                return;
            }
            const module = await initModule();
            const result = await ccallAsync(module,
                'hp_prime_delete_cached_app_resource', 'number',
                ['number', 'number'],
                [entry.hpIndex, entry.hpAppChildIndex], {
                    timeoutMs: null,
                    useProgress: true,
                    progressLabel: tFormat('hp_prime_app_progress_updating', {
                        app: entry.folder
                    })
                });
            if (result !== 0) {
                log(tFormat('hp_prime_app_delete_failed', {
                    error: formatHPPrimeError(module, result)
                }));
                return;
            }
            state.expandedFolders.add(entry.folder);
            applyHPPrimeFileSnapshot(module);
            log(tFormat('hp_prime_app_resource_deleted', {
                name: entry.name,
                app: entry.folder
            }));
            return;
        }
        if (state.zeroBackend) { await deleteZeroFiles([entry]); return; }
        if (isNumWorksActive()) {
            await state.numWorksBackend.deleteScripts([entry.name]);
            readNumWorksInfo();
            applyNumWorksStorageSnapshot();
            log(tFormat('numworks_script_deleted', { name: entry.name }));
            return;
        }
        if (isCasioActive()) {
            if (entry.isFolder || entry.is_folder === 1) {
                log(t('casio_directory_delete_unavailable'));
                return;
            }
            const module = await initModule();
            const result = await ccallAsync(module, 'casio_delete_file', 'number',
                ['string', 'string'], [entry.folder || '', entry.name], {
                    timeoutMs: null,
                    useProgress: true,
                    progressLabel: tFormat('casio_progress_deleting_file', {
                        file: entry.name
                    })
                });
            if (result !== 0) {
                log(tFormat('casio_file_delete_failed', {
                    file: entry.name,
                    error: formatCasioError(module, result)
                }));
                return;
            }
            log(tFormat('casio_file_deleted', { file: entry.name }));
            await refreshDirlist();
            return;
        }
        await authorizeDevice();
        const module = await initModule();
        const handle = await ensureHandle();
        await deleteEntriesWithSession(module, handle, [entry]);
    } catch (err) {
        logError(err, 'Delete failed');
    } finally {
        setButtonLoading(els.btnDeleteSelected, false);
    }
}

async function downloadEntry(entry, receipt) {
    if (entry?.kind === 'zero-var') return;
    if (state.zeroBackend) { await downloadZeroFiles([entry], receipt); return; }
    if (state?.activeFamily === 'sharp') {
        if (!getSharpCapabilities().receive) { log(t('sharp_legacy_limits')); return; }
        await runSharpOperation(t('sharp_receive'), async backend => {
            if (receipt && !(await receipt.launch())) return;
            saveSharpDownload(await backend.receiveVariable(entry), backend, receipt);
        });
        return;
    }

    if (isHPLegacyActive()) {
        setButtonLoading(els.btnRecvSelected, true);
        try {
            await downloadHPLegacyEntry(entry, receipt);
        } catch (err) {
            logError(err, t('hp_legacy_download_failed'));
        } finally {
            setButtonLoading(els.btnRecvSelected, false);
        }
        return;
    }
    if (isCasioActive()) {
        setButtonLoading(els.btnRecvSelected, true);
        try {
            if (entry.isFolder || entry.is_folder === 1) {
                await downloadCasioEntries([entry], receipt);
            } else {
                await downloadCasioEntry(entry, 0, receipt);
            }
        } catch (err) {
            logError(err, t('casio_download_failed'));
        } finally {
            setButtonLoading(els.btnRecvSelected, false);
        }
        return;
    }
    if (isHPPrimeActive()) {
        setButtonLoading(els.btnRecvSelected, true);
        try {
            await downloadHPPrimeEntry(entry, receipt);
        } catch (err) {
            logError(err, t('hp_prime_download_failed'));
        } finally {
            setButtonLoading(els.btnRecvSelected, false);
        }
        return;
    }
    if (isNumWorksActive()) {
        setButtonLoading(els.btnRecvSelected, true);
        try {
            if (receipt && !(await receipt.launch())) return;
            downloadNumWorksEntry(entry, receipt);
        } catch (err) {
            logError(err, t('numworks_download_failed'));
        } finally {
            setButtonLoading(els.btnRecvSelected, false);
        }
        return;
    }
    if (entry.isFolder) {
        await downloadFolderEntries(entry.folderPath || entry.name, receipt);
        return;
    }
    setButtonLoading(els.btnRecvSelected, true);
    try {
        await authorizeDevice();
        const module = await initModule();
        const handle = await ensureHandle();
        if (!module.FS.analyzePath('/downloads').exists) {
            module.FS.mkdir('/downloads');
        }
        if (receipt && !(await receipt.launch())) return;
        const progressLabel = `Receiving ${entry.name}`;
        const result = entry.kind === 'app'
            ? await ccallAsync(module, 'calc_recv_app', 'number', ['number', 'string', 'number', 'string', 'string'], [handle, entry.name, entry.type, '/downloads', entry.name_hex], { timeoutMs: PROGRESS_IDLE_TIMEOUT_MS, useProgress: true, progressLabel })
            : await ccallAsync(module, 'calc_recv_var', 'number', ['number', 'string', 'string', 'number', 'string', 'string', 'string'], [handle, entry.folder, entry.name, entry.type, '/downloads', entry.folder_hex, entry.name_hex], { timeoutMs: getVariableReceiveTimeout(entry), useProgress: true, progressLabel });
        if (result === 0) {
            await downloadLastReceived(module, undefined, receipt);
            log(`Received ${entry.name}.`);
        } else {
            log(`Failed to receive ${entry.name} (${formatErrorResult(module, result)}).`);
        }
    } catch (err) {
        logError(err, 'Download failed');
    } finally {
        setButtonLoading(els.btnRecvSelected, false);
    }
}

let previewSession = null;
let previewRenderId = 0;

function disposePreviewSession() {
    const session = previewSession;
    previewSession = null;
    previewRenderId += 1;
    if (session?.objectUrl) {
        URL.revokeObjectURL(session.objectUrl);
    }
    if (session?.module && session.receivedPath) {
        try {
            session.module.FS.unlink(session.receivedPath);
        } catch (error) {
            console.warn('[WebTILP] Failed to remove preview file:', error);
        }
    }
    if (session?.options && typeof session.options.delete === 'function') {
        session.options.delete();
    }
    if (session?.variable && typeof session.variable.delete === 'function') {
        session.variable.delete();
    }
}

function closePreviewModal() {
    if (els.previewModal?.contains(document.activeElement)) document.activeElement.blur();
    if (els.previewModal) {
        els.previewModal.classList.add('hidden');
        els.previewModal.setAttribute('aria-hidden', 'true');
    }
    if (els.previewImage) {
        els.previewImage.removeAttribute('src');
        els.previewImage.classList.add('hidden');
    }
    if (els.previewControls) {
        els.previewControls.classList.add('hidden');
    }
    if (els.previewBasicDownloads) {
        els.previewBasicDownloads.classList.add('hidden');
    }
    if (els.btnDownloadPreview) {
        els.btnDownloadPreview.classList.remove('hidden');
    }
    if (els.previewReindent) {
        els.previewReindent.checked = false;
    }
    disposePreviewSession();
}

function formatTivarsException(tivars, error) {
    if (tivars?.getExceptionMessage) {
        try {
            const message = tivars.getExceptionMessage(error);
            if (Array.isArray(message)) {
                const joined = message.filter(Boolean).join(': ');
                if (joined) {
                    return joined;
                }
            } else if (message) {
                return String(message);
            }
        } catch {
            // Fall through to the regular error formatting.
        }
    }
    return error?.message || String(error);
}

function unwrapReadablePreview(readable) {
    let content = String(readable ?? '');
    let imageDataUrl = '';
    let language = '';
    try {
        const parsed = JSON.parse(content);
        let displayValue = parsed;
        if (typeof parsed.code === 'string') {
            displayValue = parsed.code;
        } else if (typeof parsed.readableContent === 'string') {
            try {
                const nested = JSON.parse(parsed.readableContent);
                if (typeof nested.previewImageDataUrl === 'string') {
                    imageDataUrl = nested.previewImageDataUrl;
                    delete nested.previewImageDataUrl;
                }
                displayValue = nested;
            } catch {
                displayValue = parsed.readableContent;
            }
        } else if (typeof parsed.python?.code === 'string') {
            displayValue = parsed.python.code;
            language = 'python';
        } else if (typeof parsed.previewImageDataUrl === 'string') {
            imageDataUrl = parsed.previewImageDataUrl;
            delete parsed.previewImageDataUrl;
            displayValue = Object.keys(parsed).length ? parsed : '';
        }
        if (typeof displayValue !== 'string') {
            language = 'json';
        }
        content = typeof displayValue === 'string'
            ? displayValue
            : JSON.stringify(displayValue, null, 2);
    } catch {
        // Plain-text readable content needs no additional processing.
    }
    return { content, imageDataUrl, language };
}

function decodeHPPrimeTextPreview(data) {
    let bytes = data instanceof Uint8Array ? data : new Uint8Array(data || 0);
    if (bytes.byteLength >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) {
        bytes = bytes.subarray(2);
    }
    if ((bytes.byteLength & 1) !== 0) {
        throw new Error(t('hp_prime_text_preview_invalid'));
    }
    return new TextDecoder('utf-16le', { fatal: true }).decode(bytes)
        .replace(/^\uFEFF/, '')
        .replace(/\u0000+$/, '');
}

function createHPPrimePreview(entry, data) {
    const kind = getHPPrimePreviewKind(entry);
    if (kind === 'text') {
        return {
            readable: decodeHPPrimeTextPreview(data),
            objectUrl: ''
        };
    }
    if (kind === 'image') {
        const bytes = data instanceof Uint8Array ? data : new Uint8Array(data || 0);
        const pngSignature = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
        if (bytes.byteLength < pngSignature.length
            || pngSignature.some((value, index) => bytes[index] !== value)) {
            throw new Error(t('hp_prime_png_preview_invalid'));
        }
        const objectUrl = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
        return {
            readable: JSON.stringify({ previewImageDataUrl: objectUrl }),
            objectUrl
        };
    }
    throw new Error(`Preview is not supported for ${entry?.name || 'this HP Prime file'}.`);
}

function isTIBasicPreviewEntry(entry, modelId) {
    const typeId = Number(entry.type);
    const typeName = String(entry.typeName || entry.type_name || '').trim().toLowerCase();
    if (typeName && typeName.includes('program') && !typeName.includes('python')) {
        return true;
    }
    return EVO_PYTHON_CALC_MODELS.has(modelId)
        ? TIVARS_EVO_BASIC_PROGRAM_TYPES.has(typeId)
        : TIVARS_LEGACY_BASIC_PROGRAM_TYPES.has(typeId);
}

function usesTIBasicPreviewSyntax(entry, modelId) {
    const typeId = Number(entry.type);
    return EVO_PYTHON_CALC_MODELS.has(modelId)
        ? TIVARS_EVO_BASIC_SYNTAX_TYPES.has(typeId)
        : TIVARS_LEGACY_BASIC_SYNTAX_TYPES.has(typeId);
}

function renderJsonHighlightedPreview(content) {
    const fragment = document.createDocumentFragment();
    const tokenPattern = /"(?:\\.|[^"\\])*"(?=\s*:)|"(?:\\.|[^"\\])*"|-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b|\b(?:true|false|null)\b/g;
    let offset = 0;
    for (const match of content.matchAll(tokenPattern)) {
        const index = match.index ?? 0;
        fragment.appendChild(document.createTextNode(content.slice(offset, index)));
        const token = match[0];
        const span = document.createElement('span');
        if (token.startsWith('"')) {
            span.className = /^\s*:/.test(content.slice(index + token.length))
                ? 'hljs-attribute'
                : 'hljs-string';
        } else if (/^(?:true|false|null)$/.test(token)) {
            span.className = 'hljs-literal';
        } else {
            span.className = 'hljs-number';
        }
        span.textContent = token;
        fragment.appendChild(span);
        offset = index + token.length;
    }
    fragment.appendChild(document.createTextNode(content.slice(offset)));
    els.previewContent.replaceChildren(fragment);
}

function renderHighlightedPreview(content, language) {
    if (!els.previewContent) {
        return;
    }
    const renderId = ++previewRenderId;
    els.previewContent.classList.toggle('hljs', Boolean(language));
    els.previewContent.textContent = content;
    if (!language) {
        return;
    }
    if (language === 'json') {
        renderJsonHighlightedPreview(content);
        return;
    }
    getPreviewHighlighter().then(highlighter => {
        if (renderId !== previewRenderId || !els.previewContent) {
            return;
        }
        els.previewContent.innerHTML = highlighter.highlight(language, content).value;
    }).catch(error => {
        console.warn('[WebTILP] Preview syntax highlighting unavailable:', error);
    });
}

function renderPreviewContent(entry, readable) {
    const preview = unwrapReadablePreview(readable);
    const language = previewSession?.language || preview.language || '';
    renderHighlightedPreview(preview.content, language);
    if (els.previewImage) {
        els.previewImage.classList.toggle('hidden', !preview.imageDataUrl);
        if (preview.imageDataUrl) {
            els.previewImage.src = preview.imageDataUrl;
        } else {
            els.previewImage.removeAttribute('src');
        }
        els.previewImage.alt = `${t('preview')}: ${formatVariableDisplayName(entry)}`;
    }
}

function openPreviewModal(entry, readable) {
    if (!els.previewModal || !els.previewContent) {
        return;
    }
    els.previewTitle.textContent = `${t('preview')}: ${formatVariableDisplayName(entry)}`;
    els.previewMeta.textContent = `${entry.typeName || `Type ${entry.type}`} · ${formatBytes(entry.size)}`;
    if (els.previewControls) {
        els.previewControls.classList.toggle('hidden', !previewSession?.isTIBasic);
    }
    const hasBasicDownloadControls = Boolean(
        els.previewBasicDownloads
        && els.btnDownloadPreviewEvo
        && els.btnDownloadPreviewLegacy
    );
    const showBasicDownloads = Boolean(previewSession?.isTIBasic && hasBasicDownloadControls);
    if (els.previewBasicDownloads) {
        els.previewBasicDownloads.classList.toggle('hidden', !showBasicDownloads);
    }
    if (els.btnDownloadPreview) {
        els.btnDownloadPreview.classList.toggle('hidden', showBasicDownloads || Boolean(previewSession?.previewOnly));
    }
    if (els.previewReindent) {
        els.previewReindent.checked = false;
    }
    renderPreviewContent(entry, readable);
    els.previewModal.classList.remove('hidden');
    els.previewModal.setAttribute('aria-hidden', 'false');
    els.btnClosePreview?.focus();
}

function refreshPreviewReindent() {
    const session = previewSession;
    if (!session?.isTIBasic || !session.variable || !session.options) {
        return;
    }
    try {
        const enabled = els.previewReindent?.checked ? 1 : 0;
        session.options.set('prettify', 1);
        session.options.set('reindent', enabled);
        const readable = session.variable.getReadableContent(session.options);
        renderPreviewContent(session.entry, readable);
    } catch (error) {
        logError(new Error(formatTivarsException(session.tivars, error)), 'Preview failed');
    }
}

function downloadPreviewFile() {
    const session = previewSession;
    if (!session) {
        return;
    }
    try {
        const data = session.data || (session.module && session.receivedPath
            ? session.module.FS.readFile(session.receivedPath) : null);
        if (!data) {
            return;
        }
        triggerDownload(session.downloadName, data);
    } catch (error) {
        logError(error, 'Preview download failed');
    }
}

function downloadTIBasicPreview(targetModel) {
    const session = previewSession;
    if (!session?.isTIBasic || !session.module || !session.receivedPath || !session.tivars) {
        return;
    }

    const safeInputName = String(session.downloadName || 'program.8xp').replace(/[\\/]/g, '_');
    const outputBaseName = String(session.entry?.name || safeInputName.replace(/\.[^.]*$/, '') || 'PROGRAM')
        .replace(/[\\/]/g, '_');
    const inputPath = `/preview-download-${Date.now()}-${safeInputName}`;
    let outputPath = '';
    let variable = null;
    try {
        const data = session.module.FS.readFile(session.receivedPath);
        session.tivars.FS.writeFile(inputPath, data, { encoding: 'binary' });
        variable = session.tivars.TIVarFile.loadFromFile(inputPath);
        variable.convertToModel(targetModel, targetModel === '84Evo');
        outputPath = variable.saveVarToFile('.', outputBaseName);
        const converted = session.tivars.FS.readFile(outputPath, { encoding: 'binary' });
        const outputName = outputPath.split('/').pop() || (targetModel === '84Evo' ? 'program.8xp2' : 'program.8xp');
        triggerDownload(outputName, converted);
    } catch (error) {
        logError(new Error(formatTivarsException(session.tivars, error)), 'Preview download failed');
    } finally {
        for (const path of [inputPath, outputPath]) {
            if (!path) {
                continue;
            }
            try {
                session.tivars.FS.unlink(path);
            } catch {
                // ignore
            }
        }
        if (variable && typeof variable.delete === 'function') {
            variable.delete();
        }
    }
}

function openZeroPreview(entry, text, data, language = '') {
    closePreviewModal();
    const metadata = { ...entry, typeName: entry.typeName || entry.type_name };
    previewSession = { entry: metadata, previewOnly: !data, data, downloadName: entry.name, language };
    openPreviewModal(metadata, JSON.stringify({ code: text }));
}

async function previewEntry(entry, actionButton) {
    if (!entry) return;
    if (!canPreviewVariable({
        ...entry,
        type_name: entry.typeName,
        is_folder: entry.isFolder ? 1 : 0
    })) {
        log(`Preview is not supported for ${entry.name}.`);
        return;
    }

    setButtonLoading(actionButton, true);
    let module = null;
    let receivedPath = '';
    let tivars = null;
    let converterPath = '';
    let variable = null;
    let options = null;
    let objectUrl = '';
    try {
        if (entry.kind === 'sharp') {
            await previewSharpEntry(entry);
            return;
        }
        if (entry.kind === 'zero-var') {
            openZeroPreview(entry, entry.text);
            return;
        }
        if (entry.kind === 'zero') {
            const codec = globalThis.WebTILPZeroPreview;
            const kind = codec.exchangePreviewKind(entry);
            const renderId = previewRenderId;
            await runZeroOperation(t('preview'), async (backend, onProgress) => {
                const data = await backend.download(entry, onProgress);
                if (state.zeroBackend !== backend || renderId !== previewRenderId) return;
                const text = codec.decodeProgram(kind, data);
                openZeroPreview(entry, text, data, kind === 'python' ? kind : '');
            });
            return;
        }
        if (entry.kind === 'numworks') {
            if (!state.numWorksBackend) {
                throw new Error(t('numworks_backend_not_connected'));
            }
            const script = state.numWorksBackend.getScript(entry.numWorksName || entry.name);
            const data = new TextEncoder().encode(script.code);
            closePreviewModal();
            previewSession = {
                entry,
                isTIBasic: false,
                language: 'python',
                data,
                downloadName: script.name
            };
            openPreviewModal(entry, script.code);
            log(`Previewed ${script.name}.`);
            return;
        }

        const hpPreviewKind = getHPPrimePreviewKind(entry);
        if (hpPreviewKind) {
            if (!Number.isInteger(entry.hpIndex) || entry.hpIndex < 0) {
                throw new Error(tFormat('hp_prime_missing_cache_index', { name: entry.name }));
            }
            if (entry.invalid
                && !confirm(tFormat('hp_prime_confirm_invalid_crc', { name: entry.name }))) {
                log(tFormat('hp_prime_invalid_crc_skipped', { name: entry.name }));
                return;
            }
            module = await initModule();
            if (!module.FS.analyzePath('/previews').exists) {
                module.FS.mkdir('/previews');
            }
            const isAppChild = Number.isInteger(entry.hpAppChildIndex)
                && entry.hpAppChildIndex >= 0;
            receivedPath = isAppChild
                ? `/previews/hp-prime-${entry.hpIndex}-child-${entry.hpAppChildIndex}.bin`
                : `/previews/hp-prime-${entry.hpIndex}.bin`;
            const result = isAppChild
                ? await ccallAsync(module, 'hp_prime_download_cached_app_child', 'number',
                    ['number', 'number', 'string'],
                    [entry.hpIndex, entry.hpAppChildIndex, receivedPath], { timeoutMs: 8000 })
                : await ccallAsync(module, 'hp_prime_download_cached_file', 'number',
                    ['number', 'string'], [entry.hpIndex, receivedPath], { timeoutMs: 8000 });
            if (result !== 0) {
                throw new Error(tFormat('hp_prime_cached_download_failed', {
                    error: formatHPPrimeError(module, result)
                }));
            }
            const data = module.FS.readFile(receivedPath);
            const extension = getEntryExtension(entry);
            const safeName = String(entry.name || 'unnamed').replace(/[\\/\0-\x1F\x7F]/g, '_');
            const downloadName = isAppChild || !extension
                ? safeName : `${safeName}.${extension}`;
            const preview = createHPPrimePreview(entry, data);
            objectUrl = preview.objectUrl;
            closePreviewModal();
            previewSession = {
                entry,
                isTIBasic: false,
                language: '',
                module,
                receivedPath,
                downloadName,
                objectUrl
            };
            receivedPath = '';
            objectUrl = '';
            openPreviewModal(entry, preview.readable);
            log(`Previewed ${entry.name}.`);
            return;
        }

        const modelId = getActiveCalcModelId();
        await authorizeDevice();
        module = await initModule();
        const handle = await ensureHandle();
        if (!module.FS.analyzePath('/previews').exists) {
            module.FS.mkdir('/previews');
        }
        const result = await ccallAsync(
            module,
            'calc_recv_var',
            'number',
            ['number', 'string', 'string', 'number', 'string', 'string', 'string'],
            [handle, entry.folder, entry.name, entry.type, '/previews', entry.folder_hex, entry.name_hex],
            {
                timeoutMs: getVariableReceiveTimeout(entry),
                useProgress: true,
                progressLabel: `Preparing preview for ${entry.name}`
            }
        );
        if (result !== 0) {
            throw new Error(`Receive failed (${formatErrorResult(module, result)})`);
        }

        receivedPath = module.FS.readFile('/last_recv_path.txt', { encoding: 'utf8' }).trim();
        if (!receivedPath) {
            throw new Error('The received preview file path is unavailable');
        }
        const data = module.FS.readFile(receivedPath);
        const receivedName = receivedPath.split('/').pop() || 'preview.8x?';

        tivars = await getTivarsLib();
        converterPath = `/preview-${Date.now()}-${receivedName.replace(/[\\/]/g, '_')}`;
        tivars.FS.writeFile(converterPath, data, { encoding: 'binary' });
        try {
            variable = tivars.TIVarFile.loadFromFile(converterPath);
            options = new tivars.options_t();
            options.set('prettify', 1);
            options.set('reindent', 0);
            let isTIBasic = isTIBasicPreviewEntry(entry, modelId);
            let language = usesTIBasicPreviewSyntax(entry, modelId) ? 'basic-z80' : '';
            let readable;
            if (isTIBasic && !EVO_PYTHON_CALC_MODELS.has(modelId)) {
                // Legacy program types also contain native code. Ask for its
                // header metadata before attempting a BASIC source preview.
                options.set('metadata', 1);
                const metadata = JSON.parse(variable.getReadableContent(options));
                options.set('metadata', 0);
                if (metadata.isAssembly) {
                    readable = JSON.stringify(metadata, null, 2);
                    isTIBasic = false;
                    language = 'json';
                } else {
                    readable = metadata.code;
                }
            }
            if (!language && EVO_PYTHON_CALC_MODELS.has(modelId) && Number(entry.type) === 15) {
                language = 'python';
            } else if (!language && Number(entry.type) === 0x15) {
                options.set('metadata', 1);
                try {
                    const metadata = JSON.parse(variable.getReadableContent(options));
                    if (metadata?.typeName === 'PythonAppVar') {
                        language = 'python';
                    }
                } catch {
                    // A regular AppVar has no structured Python metadata.
                } finally {
                    options.set('metadata', 0);
                }
            }
            readable ??= variable.getReadableContent(options);
            closePreviewModal();
            previewSession = {
                entry,
                tivars,
                variable,
                options,
                isTIBasic,
                language,
                module,
                receivedPath,
                downloadName: receivedName
            };
            variable = null;
            options = null;
            receivedPath = '';
            openPreviewModal(entry, readable);
            log(`Previewed ${entry.name}.`);
        } catch (error) {
            throw new Error(formatTivarsException(tivars, error));
        }
    } catch (err) {
        logError(err, 'Preview failed');
    } finally {
        if (options && typeof options.delete === 'function') {
            options.delete();
        }
        if (variable && typeof variable.delete === 'function') {
            variable.delete();
        }
        if (tivars && converterPath) {
            try {
                tivars.FS.unlink(converterPath);
            } catch {
                // ignore
            }
        }
        if (module && receivedPath) {
            try {
                module.FS.unlink(receivedPath);
            } catch {
                // ignore
            }
        }
        if (objectUrl) {
            URL.revokeObjectURL(objectUrl);
        }
        if (module) {
            try {
                module.FS.unlink('/last_recv_path.txt');
            } catch {
                // ignore
            }
        }
        setButtonLoading(actionButton, false);
    }
}

async function downloadFolderEntriesWithSession(module, handle, folderPath, confirmDownload, receipt) {
    const target = normalizeFolderPath(folderPath);
    const entries = state.dirlist.filter(entry => {
        if (entry.is_folder === 1) {
            return false;
        }
        const entryFolder = normalizeFolderPath(entry.folder);
        if (!target) {
            return entryFolder === '';
        }
        return entryFolder === target || entryFolder.startsWith(`${target}/`);
    });
    if (!entries.length) {
        log(`No items found in folder ${target || '(root)'}.`);
        return false;
    }
    if (confirmDownload) {
        if (!confirm(tFormat('confirm_download_items_from_target', {
            count: entries.length,
            target: target || t('root')
        }))) {
            return false;
        }
    }
    if (receipt && !(await receipt.launch())) return false;
    for (const entry of entries) {
        const result = await ccallAsync(
            module,
            'calc_recv_var',
            'number',
            ['number', 'string', 'string', 'number', 'string', 'string', 'string'],
            [handle, entry.folder, entry.name, entry.type, '/downloads', entry.folder_hex, entry.name_hex],
            { timeoutMs: getVariableReceiveTimeout(entry), useProgress: true, progressLabel: `Receiving ${entry.name}` }
        );
        if (result === 0) {
            await downloadLastReceived(module, undefined, receipt);
            log(`Received ${entry.name}.`);
        } else {
            log(`Failed to receive ${entry.name} (${formatErrorResult(module, result)}).`);
        }
    }
    return true;
}

async function downloadFolderEntries(folderPath, receipt) {
    setButtonLoading(els.btnRecvSelected, true);
    try {
        await authorizeDevice();
        const module = await initModule();
        const handle = await ensureHandle();
        if (!module.FS.analyzePath('/downloads').exists) {
            module.FS.mkdir('/downloads');
        }
        await downloadFolderEntriesWithSession(module, handle, folderPath, true, receipt);
    } catch (err) {
        logError(err, 'Folder download failed');
    } finally {
        setButtonLoading(els.btnRecvSelected, false);
    }
}

async function createNewFolder() {
    const name = (els.newFolderName?.value || '').trim();
    if (!name) {
        log('Folder name is required.');
        return;
    }
    const parent = (els.newFolderParent?.value || '').trim();
    if (parent && !isNspireActive()) {
        log('Nested folders are only supported on TI-Nspire.');
        return;
    }
    const folderPath = parent ? `${parent}/${name}` : name;
    setButtonLoading(els.btnCreateNewFolder, true);
    try {
        await authorizeDevice();
        const module = await initModule();
        const handle = await ensureHandle();
        await updateCapabilities();
        if ((state.features & FEATURE_FLAGS.OPS_NEWFLD) === 0) {
            log('Folder creation is not supported by this calculator.');
            return;
        }
        const result = await ccallAsync(module, 'calc_new_folder', 'number', ['number', 'string'], [handle, folderPath], { timeoutMs: PROGRESS_IDLE_TIMEOUT_MS, useProgress: true, progressLabel: `Creating ${folderPath}` });
        if (result !== 0) {
            log(`Failed to create folder (${formatErrorResult(module, result)}).`);
            return;
        }
        log(`Folder created: ${folderPath}.`);
        closeNewFolderModal();
        await refreshDirlist();
    } catch (err) {
        logError(err, 'Create folder failed');
    } finally {
        setButtonLoading(els.btnCreateNewFolder, false);
    }
}

function hpPrimePngPaethPredictor(left, above, upperLeft) {
    const estimate = left + above - upperLeft;
    const leftDistance = Math.abs(estimate - left);
    const aboveDistance = Math.abs(estimate - above);
    const upperLeftDistance = Math.abs(estimate - upperLeft);
    if (leftDistance <= aboveDistance && leftDistance <= upperLeftDistance) {
        return left;
    }
    return aboveDistance <= upperLeftDistance ? above : upperLeft;
}

function parseHPPrimeRgb555Png(png) {
    const signature = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
    if (!(png instanceof Uint8Array)
        || png.length < signature.length
        || !signature.every((value, index) => png[index] === value)) {
        throw new Error('The HP Prime returned an invalid PNG screenshot.');
    }

    const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
    let offset = signature.length;
    let header = null;
    const imageParts = [];
    let imageSize = 0;
    while (offset + 12 <= png.length) {
        const size = view.getUint32(offset, false);
        const dataStart = offset + 8;
        const dataEnd = dataStart + size;
        if (dataEnd + 4 > png.length) {
            throw new Error('The HP Prime returned a truncated PNG screenshot.');
        }
        const type = String.fromCharCode(
            png[offset + 4], png[offset + 5], png[offset + 6], png[offset + 7]
        );
        if (type === 'IHDR') {
            if (size !== 13 || header) {
                throw new Error('The HP Prime returned an invalid PNG header.');
            }
            header = {
                width: view.getUint32(dataStart, false),
                height: view.getUint32(dataStart + 4, false),
                bitDepth: png[dataStart + 8],
                colorType: png[dataStart + 9],
                compression: png[dataStart + 10],
                filter: png[dataStart + 11],
                interlace: png[dataStart + 12]
            };
        } else if (type === 'IDAT') {
            imageParts.push(png.subarray(dataStart, dataEnd));
            imageSize += size;
        } else if (type === 'IEND') {
            break;
        }
        offset = dataEnd + 4;
    }

    if (!header) {
        throw new Error('The HP Prime screenshot has no PNG header.');
    }
    // Prime format 8 labels native little-endian RGB555 words as PNG
    // grayscale-16 samples. Standard PNG decoders therefore show a noisy
    // grayscale image; preserve other formats for the browser to decode.
    if (header.bitDepth !== 16 || header.colorType !== 0) {
        return null;
    }
    if (!header.width || !header.height
        || header.width > 4096 || header.height > 4096
        || header.compression !== 0 || header.filter !== 0
        || header.interlace !== 0 || imageParts.length === 0) {
        throw new Error('The HP Prime returned an unsupported PNG screenshot.');
    }

    const compressed = new Uint8Array(imageSize);
    let imageOffset = 0;
    for (const part of imageParts) {
        compressed.set(part, imageOffset);
        imageOffset += part.length;
    }
    return { ...header, compressed };
}

async function decodeHPPrimeRgb555Png(png) {
    const parsed = parseHPPrimeRgb555Png(png);
    if (!parsed) {
        return null;
    }
    if (typeof DecompressionStream !== 'function') {
        throw new Error('This browser cannot decode HP Prime color screenshots.');
    }

    const stream = new Blob([parsed.compressed])
        .stream()
        .pipeThrough(new DecompressionStream('deflate'));
    const inflated = new Uint8Array(await new Response(stream).arrayBuffer());
    const bytesPerPixel = 2;
    const stride = parsed.width * bytesPerPixel;
    const expectedSize = (stride + 1) * parsed.height;
    if (inflated.length !== expectedSize) {
        throw new Error('The HP Prime returned incomplete PNG pixel data.');
    }

    const raw = new Uint8Array(stride * parsed.height);
    let inputOffset = 0;
    for (let y = 0; y < parsed.height; y += 1) {
        const filter = inflated[inputOffset++];
        if (filter > 4) {
            throw new Error(`The HP Prime returned an unknown PNG filter (${filter}).`);
        }
        const rowOffset = y * stride;
        const previousRowOffset = rowOffset - stride;
        for (let x = 0; x < stride; x += 1) {
            const encoded = inflated[inputOffset++];
            const left = x >= bytesPerPixel ? raw[rowOffset + x - bytesPerPixel] : 0;
            const above = y > 0 ? raw[previousRowOffset + x] : 0;
            const upperLeft = y > 0 && x >= bytesPerPixel
                ? raw[previousRowOffset + x - bytesPerPixel]
                : 0;
            let predictor = 0;
            if (filter === 1) predictor = left;
            else if (filter === 2) predictor = above;
            else if (filter === 3) predictor = Math.floor((left + above) / 2);
            else if (filter === 4) predictor = hpPrimePngPaethPredictor(left, above, upperLeft);
            raw[rowOffset + x] = (encoded + predictor) & 0xFF;
        }
    }

    const rgba = new Uint8ClampedArray(parsed.width * parsed.height * 4);
    for (let source = 0, target = 0; source < raw.length; source += 2, target += 4) {
        const rgb555 = raw[source] | (raw[source + 1] << 8);
        const red = (rgb555 >> 10) & 0x1F;
        const green = (rgb555 >> 5) & 0x1F;
        const blue = rgb555 & 0x1F;
        rgba[target] = (red << 3) | (red >> 2);
        rgba[target + 1] = (green << 3) | (green >> 2);
        rgba[target + 2] = (blue << 3) | (blue >> 2);
        rgba[target + 3] = 0xFF;
    }
    return { width: parsed.width, height: parsed.height, rgba };
}

async function drawHPPrimeScreenshot(canvas, png) {
    const decoded = await decodeHPPrimeRgb555Png(png);
    if (decoded) {
        canvas.width = decoded.width;
        canvas.height = decoded.height;
        const ctx = canvas.getContext('2d');
        const imageData = ctx.createImageData(decoded.width, decoded.height);
        imageData.data.set(decoded.rgba);
        ctx.putImageData(imageData, 0, 0);
        return;
    }

    const bitmap = await createImageBitmap(new Blob([png], { type: 'image/png' }));
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext('2d').drawImage(bitmap, 0, 0);
    bitmap.close?.();
}

function updateNspireLiveScreenControl() {
    const button = els.btnNspireLiveScreen;
    const session = state.nspireLiveScreen;
    const model = state.connected && isNspireActive() ? getActiveCalcModelId() : 0;
    const cxII = NSPIRE_CXII_CALC_MODELS.has(model)
        || (state.connected && state.authorizedDevice?.productId === 0xe022);
    const grayscale = model === 15 || (model >= 24 && model <= 27);
    const minimumMajor = cxII ? 5 : grayscale ? 1 : (model === 28 || model === 29 ? 3 : 0);
    const minimumMinor = grayscale && !cxII ? 4 : 0;
    let title = '';
    if (minimumMajor && !session) {
        const version = getDeviceInfoValue('OS Version').match(/^(\d+)\.(\d+)(?:\.\d+)*$/);
        if (!version) {
            title = t('nspire_live_view_unknown_os');
        } else {
            const major = Number(version[1]);
            const minor = Number(version[2]);
            if (major < minimumMajor || (major === minimumMajor && minor < minimumMinor)) {
                title = tFormat('nspire_live_view_requires_os', { version: `${minimumMajor}.${minimumMinor}` });
            }
        }
    }
    button.classList.toggle('hidden', !minimumMajor && !session);
    button.disabled = Boolean(session?.stopRequested || title);
    button.title = title;
    setIconLabel(button, session ? 'square' : 'play',
        t(session ? 'nspire_live_view_stop' : 'nspire_live_view_start'), session ? '⏹️' : '▶️');
}

async function stopNspireLiveScreen() {
    const session = state.nspireLiveScreen;
    if (!session) return;
    session.stopRequested = true;
    if (!session.done) state.nspireLiveScreen = null;
    updateNspireLiveScreenControl();
    await session.done;
}

function holdNspireLiveScreen(session) {
    session.holds++;
    return () => {
        session.holds--;
        resumeNspireLiveScreen(session);
    };
}

function resumeNspireLiveScreen(session) {
    // A batch's button stays loading across the gaps between native calls.
    if (state.nspireLiveScreen !== session || state.module !== session.module || !state.connected
        || session.stopRequested || session.holds || session.done || document.querySelector('.btn.loading')) {
        return;
    }
    session.done = runNspireLiveScreen(session).finally(() => {
        session.done = null;
        session.ownsSession = false;
        if (state.nspireLiveScreen !== session) return;
        if (session.stopRequested) {
            state.nspireLiveScreen = null;
            updateNspireLiveScreenControl();
        } else {
            resumeNspireLiveScreen(session);
        }
    });
}

async function runNspireLiveScreen(session) {
    let started = false;
    let handle;
    const { module } = session;
    const active = () => state.nspireLiveScreen === session && !session.stopRequested && !session.holds;
    const call = async name => {
        const result = await ccallAsync(module, `nspire_live_screen_${name}`, 'number', ['number'], [handle],
            { timeoutMs: NSPIRE_LIVE_FRAME_TIMEOUT_MS });
        if (result !== 0) throw new Error(formatErrorResult(module, result));
    };

    try {
        handle = await ensureCableOpen();
        if (!active()) return;
        session.ownsSession = true;
        await call('start');
        started = true;

        const width = 320, height = 240;
        const canvas = els.screenshotCanvas;
        const ctx = canvas.getContext('2d');
        const image = ctx.createImageData(width, height);
        while (active()) {
            await call('next');
            if (!active()) break;
            const address = module._nspire_live_screen_bitmap();
            if (!address) continue;
            const pixels = new DataView(module.HEAPU8.buffer, address, width * height * 2);
            for (let i = 0, j = 0; i < pixels.byteLength; i += 2, j += 4) {
                const pixel = pixels.getUint16(i, true);
                const r = pixel >> 11, g = (pixel >> 5) & 63, b = pixel & 31;
                image.data[j] = (r << 3) | (r >> 2);
                image.data[j + 1] = (g << 2) | (g >> 4);
                image.data[j + 2] = (b << 3) | (b >> 2);
                image.data[j + 3] = 255;
            }
            if (canvas.width !== width || canvas.height !== height) {
                canvas.width = width;
                canvas.height = height;
                canvas.classList.add('filled');
                updateScreenshotCanvasScale();
            }
            ctx.putImageData(image, 0, 0);
        }
    } catch (error) {
        if (active()) {
            session.stopRequested = true;
            log(tFormat('nspire_live_view_error', { error: error.message }));
        }
    } finally {
        if (started && state.nspireLiveScreen === session) {
            try {
                await call('stop');
            } catch (error) {
                if (state.nspireLiveScreen === session) {
                    session.stopRequested = true;
                    log(tFormat('nspire_live_view_error', { error: error.message }));
                }
            }
        }
    }
}

function toggleNspireLiveScreen() {
    if (state.nspireLiveScreen) return stopNspireLiveScreen();
    const button = els.btnNspireLiveScreen;
    if (!state.module || !state.connected || button.disabled || button.classList.contains('hidden')) return;
    const session = { module: state.module, holds: 0, stopRequested: false };
    state.nspireLiveScreen = session;
    updateNspireLiveScreenControl();
    resumeNspireLiveScreen(session);
    return session.done;
}

async function takeScreenshot() {
    if (state?.activeFamily === 'sharp') {
        if (!getSharpCapabilities().screen) { log(t('sharp_legacy_limits')); return; }
        await runSharpOperation(t('sharp_screen'), async backend => {
            const screenshot = await backend.captureScreenshot();
            if (state.sharpBackend !== backend) return;
            const canvas = els.screenshotCanvas;
            canvas.width = screenshot.width; canvas.height = screenshot.height;
            const ctx = canvas.getContext('2d');
            const image = ctx.createImageData(screenshot.width, screenshot.height);
            image.data.set(screenshot.rgba); ctx.putImageData(image, 0, 0);
            canvas.classList.add('filled'); updateScreenshotCanvasScale();
        });
        return;
    }

    setButtonLoading(els.btnScreenshot, true);
    try {
        if (isHPPrimeActive()) {
            const module = await initModule();
            const target = '/hp-prime-screenshot.png';
            const result = await ccallAsync(module, 'hp_prime_screenshot', 'number', ['string', 'number'], [target, 8], {
                timeoutMs: null,
                useProgress: true,
                progressLabel: t('hp_prime_progress_receiving_screenshot')
            });
            if (result !== 0) {
                log(tFormat('hp_prime_screenshot_failed', {
                    error: formatHPPrimeError(module, result)
                }));
                return;
            }
            const png = module.FS.readFile(target);
            const canvas = els.screenshotCanvas;
            await drawHPPrimeScreenshot(canvas, png);
            canvas.classList.add('filled');
            updateScreenshotCanvasScale();
            module.FS.unlink(target);
            log(tFormat('hp_prime_screenshot_captured', {
                width: canvas.width,
                height: canvas.height
            }));
            return;
        }
        if (isHPLegacyActive()) {
            if (!state.hpLegacyKermitEnabled || !state.hpLegacyBackend) {
                log(t('hp_legacy_kermit_not_selected'));
                return;
            }
            const backend = state.hpLegacyBackend;
            const connectionGeneration = state.hpLegacyConnectionGeneration;
            const screenshot = await backend.captureScreenshot();
            if (state.hpLegacyBackend !== backend
                || state.hpLegacyConnectionGeneration !== connectionGeneration
                || !state.connected || !isHPLegacyActive()) {
                return;
            }
            const canvas = els.screenshotCanvas;
            canvas.width = screenshot.width;
            canvas.height = screenshot.height;
            const ctx = canvas.getContext('2d');
            const imageData = ctx.createImageData(screenshot.width, screenshot.height);
            imageData.data.set(screenshot.rgba);
            ctx.putImageData(imageData, 0, 0);
            canvas.classList.add('filled');
            updateScreenshotCanvasScale();
            log(`Screenshot captured (${screenshot.width}x${screenshot.height}).`);
            return;
        }
        if (isNumWorksActive()) {
            log(t('numworks_screenshot_unavailable'));
            return;
        }
        await authorizeDevice();
        const module = await initModule();
        const handle = await ensureHandle();
        const result = await ccallAsync(module, 'calc_screenshot', 'number', ['number'], [handle], { timeoutMs: null, useProgress: true, progressLabel: 'Receiving screenshot' });
        if (result !== 0) {
            log(`Screenshot error (${formatErrorResult(module, result)}).`);
            return;
        }
        const data = module.FS.readFile('/screenshot.bin');
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const width = view.getUint32(0, true);
        const height = view.getUint32(4, true);
        const rgb = data.subarray(8);
        const canvas = els.screenshotCanvas;
        const ctx = canvas.getContext('2d');
        const imageData = ctx.createImageData(width, height);
        for (let i = 0, j = 0; i < rgb.length; i += 3, j += 4) {
            imageData.data[j] = rgb[i];
            imageData.data[j + 1] = rgb[i + 1];
            imageData.data[j + 2] = rgb[i + 2];
            imageData.data[j + 3] = 255;
        }
        canvas.width = width;
        canvas.height = height;
        ctx.putImageData(imageData, 0, 0);
        els.screenshotCanvas.classList.add('filled');
        updateScreenshotCanvasScale();
        log(`Screenshot captured (${width}x${height}).`);
        try {
            module.FS.unlink('/screenshot.bin');
        } catch (cleanupErr) {
            console.warn(cleanupErr);
        }
    } catch (err) {
        logError(err, 'Screenshot failed');
    } finally {
        setButtonLoading(els.btnScreenshot, false);
    }
}

function downloadCanvas() {
    setButtonLoading(els.btnDownloadScreenshot, true);
    const canvas = els.screenshotCanvas;
    if (!canvas.width || !canvas.height) {
        log('No screenshot to download.');
        setButtonLoading(els.btnDownloadScreenshot, false);
        return;
    }
    const link = document.createElement('a');
    link.download = 'screenshot.png';
    link.href = canvas.toDataURL('image/png');
    link.click();
    setButtonLoading(els.btnDownloadScreenshot, false);
}

async function convertReceivedPythonFile(filename, data) {
    if (state.settings?.convertScriptFiles === false) {
        return null;
    }
    const conversionKind = getPythonConversionKind(getActiveCalcModelId());
    const isCeCandidate = conversionKind === PYTHON_CONVERSION_CE && /\.8xv$/i.test(filename);
    const isEvoCandidate = conversionKind === PYTHON_CONVERSION_EVO && /\.8xpy2$/i.test(filename);
    if (!isCeCandidate && !isEvoCandidate) {
        return null;
    }

    const safeInputName = String(filename || 'python-var').replace(/[\\/]/g, '_');
    const converterPath = `/${safeInputName}`;
    let tivars = null;
    let variable = null;
    let options = null;
    try {
        tivars = await getTivarsLib();
        tivars.FS.writeFile(converterPath, data, { encoding: 'binary' });
        variable = tivars.TIVarFile.loadFromFile(converterPath);
        options = new tivars.options_t();
        options.set('metadata', 1);
        const metadata = JSON.parse(variable.getReadableContent(options));

        let source = '';
        let sourceName = '';
        if (isCeCandidate && metadata.typeName === 'PythonAppVar' && typeof metadata.code === 'string') {
            source = metadata.code;
            sourceName = metadata.filename || safeInputName.replace(/\.[^.]*$/, '');
        } else if (isEvoCandidate
            && metadata.typeName === 'PythonScript'
            && metadata.python?.compiledModule === false
            && typeof metadata.python.code === 'string') {
            source = metadata.python.code;
            sourceName = metadata.python.name || safeInputName.replace(/\.[^.]*$/, '');
        } else {
            return null;
        }

        sourceName = String(sourceName).replace(/[\\/]/g, '_');
        if (!/\.py$/i.test(sourceName)) {
            sourceName += '.py';
        }
        return {
            filename: sourceName,
            data: new TextEncoder().encode(source)
        };
    } catch {
        return null;
    } finally {
        if (options && typeof options.delete === 'function') {
            options.delete();
        }
        if (variable && typeof variable.delete === 'function') {
            variable.delete();
        }
        if (tivars) {
            try {
                tivars.FS.unlink(converterPath);
            } catch {
                // ignore
            }
        }
    }
}

async function downloadLastReceived(module, fallbackName, receipt) {
    let filename = fallbackName || 'download.bin';
    try {
        const lastPath = module.FS.readFile('/last_recv_path.txt', { encoding: 'utf8' }).trim();
        if (lastPath) {
            filename = lastPath.split('/').pop();
            let data = module.FS.readFile(lastPath);
            const converted = await convertReceivedPythonFile(filename, data);
            if (converted) {
                filename = converted.filename;
                data = converted.data;
            }
            triggerDownload(filename, data, receipt);
            module.FS.unlink(lastPath);
            return;
        }
    } catch (err) {
        console.warn(err);
    }
    log('No received file found to download.');
}

async function downloadDebugLog() {
    setButtonLoading(els.btnDownloadDebugLog, true);
    let message = 'debug_log_unavailable';
    try {
        const module = state.module;
        let debugLog = null;
        if (module) {
            // Queue behind transfers; never interrupt or reopen a cable to log it.
            const path = !getModuleCallState(module).dead
                ? await ccallAsync(module, 'get_debug_log_path', 'string', [], []) : '';
            debugLog = readDebugLog(module, path);
        }
        debugLog ||= lastDebugLog;
        if (debugLog) {
            lastDebugLog = debugLog;
            triggerDownload(debugLog.name, debugLog.data);
            message = 'debug_log_downloaded';
        }
    } catch (error) {
        message = 'debug_log_failed';
        logError(error, t(message));
    } finally {
        setTextContent(els.debugLogStatus, t(message));
        els.debugLogStatus?.classList.remove('hidden');
        setButtonLoading(els.btnDownloadDebugLog, false);
    }
}

function triggerDownload(filename, data, receipt) {
    const blob = new Blob([data], { type: 'application/octet-stream' });
    const link = document.createElement('a');
    const url = URL.createObjectURL(blob);
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
    receipt?.record(blob.size);
}

function clearLog() {
    setButtonLoading(els.btnClearLog, true);
    state.logLines = [];
    els.log.textContent = '';
    setButtonLoading(els.btnClearLog, false);
}

async function nukeConnection(tryReconnect = true) {
    if (state.nukeInProgress) return;
    state.nukeInProgress = true;
    const sharpBackend = state.sharpBackend;
    state.sharpConnectionGeneration = (state.sharpConnectionGeneration || 0) + 1;
    state.pendingSharpUsbDevice = null;
    if (sharpBackend) await sharpBackend.close().catch(error => console.warn(error));
    state.sharpBackend = null;

    if (els.btnNuke) {
        setButtonLoading(els.btnNuke, true);
    }
    clearActiveOperations('Operation cancelled by emergency reset.');
    const transport = tiUsbTransports.get(state.authorizedDevice);
    const module = state.module || transport?.module;
    const grayLink = isGrayLinkSerialDevice(state.authorizedDevice) ? module?.__ticablesWebSerial : null;
    let nativeIdle = true;
    if (transport) {
        try {
            // Closing cancels browser I/O before touching the native handles.
            await withTimeout(transport.abort(), 'Cancelling TI USB I/O', 3000);
            if (module) await withTimeout(getModuleCallState(module).tail, 'Waiting for TI USB I/O', 3000);
        } catch (error) {
            nativeIdle = false;
            console.warn('[WebTILP] TI USB I/O did not stop; retiring the module without native teardown', error);
        }
    }
    if (grayLink) {
        // Wake a non-silent receive before calling back into Asyncify to close.
        grayLink.error = new Error('GrayLink transfer cancelled.');
        grayLink.queue = [];
        grayLink.queuedBytes = 0;
        for (const wake of grayLink.waiters?.splice(0) || []) wake();
        try {
            await withTimeout(getModuleCallState(module).tail, 'Waiting for GrayLink I/O', 3000);
        } catch (error) {
            nativeIdle = false;
            console.warn('[WebTILP] GrayLink I/O did not stop', error);
        }
    }
    const wasSharp = state.activeFamily === DEVICE_FAMILY_SHARP;
    const wasHPPrime = isHPPrimeActive();
    const wasHPLegacy = isHPLegacyActive();
    const wasNumWorks = isNumWorksActive();
    const wasZero = Boolean(state.zeroBackend);
    if (wasZero) await state.zeroBackend.close().catch(error => console.warn(error));
    const wasCasio = isCasioActive();
    if (wasHPPrime && state.module) {
        try {
            await ccallAsync(state.module, 'hp_prime_disconnect', 'number', [], [], { timeoutMs: 8000 });
        } catch (err) {
            console.warn('[WebTILP] Failed to close HP Prime WebHID session cleanly', err);
        }
    }
    if (wasHPLegacy) {
        try {
            await state.hpLegacyBackend?.close({ finish: true });
        } catch (err) {
            console.warn('[WebTILP] Failed to close the old-HP Kermit session cleanly', err);
        }
    }
    if (wasNumWorks) {
        try {
            await state.numWorksBackend?.close();
        } catch (err) {
            console.warn('[WebTILP] Failed to close the NumWorks WebUSB session cleanly', err);
        }
    }
    if (wasCasio && state.module) {
        try {
            await ccallAsync(state.module, 'casio_disconnect', 'number', [], [], {
                timeoutMs: 8000
            });
        } catch (err) {
            console.warn('[WebTILP] Failed to close the Cahute session cleanly', err);
        }
    }
    if (!transport && !wasSharp && !wasHPPrime && !wasHPLegacy && !wasNumWorks && !wasCasio && !wasZero) {
        try { await state.authorizedDevice?.reset(); } catch (e) {}
    }
    if (isNspireActive()) {
        try { await state.authorizedDevice?.forget(); } catch (e) {}
    }
    try {
        if (state.module && nativeIdle && !wasSharp && !wasHPPrime && !wasHPLegacy && !wasNumWorks && !wasCasio && !wasZero) {
            try {
                retireModule(state.module, 'emergency reset');
                if (transport || grayLink) {
                    await state.module.ccall('notify_usb_disconnect', null, [], [], { async: true });
                } else {
                    state.module._notify_usb_disconnect();
                }
            } catch (err) {
                console.warn('[WebTILP] Failed to reset USB state', err);
            }
        }
    } finally {
        retireModule(state.module, 'emergency reset');
        state.handle = 0;
        state.activeFamily = DEVICE_FAMILY_TI;
        state.hpLegacyBackend = null;
        state.hpLegacyKermitEnabled = false;
        state.hpLegacyModelInfo = null;
        state.numWorksBackend = null;
        state.zeroBackend = null;
        state.module = null;
        state.progressHooked = false;
        state.progressTickPtr = null;
        state.cableOpen = false;
        state.authorizedDevice = null;
        state.pendingEvoUsbDevice = null;
        state.pendingZeroUsbDevice = null;
        state.pendingHPUsbDevice = null;
        state.connectInProgress = false;
        state.handlePromise = null;
        state.needsReauthorize = false;
        state.silentReconnectInProgress = false;
        clearDeviceData();
        applyActiveFamilyUiState();
        setConnected(false);
        setStatus('status_disconnected', false);
        log('Device disconnected.');
    }
    try {
        if (transport) {
            if (!nativeIdle) throw new Error('TI USB I/O is still pending; reconnect the cable before retrying.');
            await transport.recover();
        }
        tryReconnect && await connect();
    } catch (err) {
        console.warn('Failed to reconnect automatically, just do it manually.', err);
        if (transport) logError(err, 'TI USB recovery failed');
    } finally {
        state.nukeInProgress = false;
        if (els.btnNuke) setButtonLoading(els.btnNuke, false);
    }
}

async function silentReconnectAfterNspireTransfer() {
    if (!isNspireActive() || state.silentReconnectInProgress) {
        return;
    }
    state.silentReconnectInProgress = true;
    try {
        clearActiveOperations();
        setStatus('status_select_device', false);
        await state.authorizedDevice?.reset();
    } catch (err) {
        console.warn('[WebTILP] Silent reconnect reset failed', err);
    }
    try {
        if (state.module) {
            try {
                state.module._notify_usb_disconnect();
            } catch (err) {
                console.warn('[WebTILP] Silent reconnect notify failed', err);
            }
        }
        state.handle = 0;
        state.cableOpen = false;
        state.authorizedDevice = null;
        state.pendingEvoUsbDevice = null;
        state.pendingZeroUsbDevice = null;
        state.pendingHPUsbDevice = null;
        state.connectInProgress = false;
        state.handlePromise = null;
        state.needsReauthorize = true;
    } catch (err) {
        logError(err, 'Silent reconnect failed');
    } finally {
        // cleared after successful reauthorization
    }
}


function bindEvents() {
    els.btnConnect.addEventListener('click', connect);
    if (els.btnNuke) {
        els.btnNuke.addEventListener('click', nukeConnection);
    }
    els.btnSettings.addEventListener('click', openSettingsModal);
    els.btnCloseSettings.addEventListener('click', closeSettingsModal);
    els.btnDownloadDebugLog?.addEventListener('click', downloadDebugLog);
    if (els.btnNewFolder) {
        els.btnNewFolder.addEventListener('click', openNewFolderModal);
    }
    if (els.btnCloseNewFolder) {
        els.btnCloseNewFolder.addEventListener('click', closeNewFolderModal);
    }
    if (els.btnCancelNewFolder) {
        els.btnCancelNewFolder.addEventListener('click', closeNewFolderModal);
    }
    if (els.btnCreateNewFolder) {
        els.btnCreateNewFolder.addEventListener('click', createNewFolder);
    }
    if (els.newFolderName) {
        els.newFolderName.addEventListener('keydown', event => {
            if (event.key === 'Enter') {
                event.preventDefault();
                createNewFolder();
            }
        });
    }
    els.btnSaveSettings.addEventListener('click', saveSettingsFromModal);
    els.btnResetSettings.addEventListener('click', resetSettings);
    els.settingCableModel.addEventListener('change', () => {
        const selected = els.settingCalcModel.value;
        const options = getCalcOptionsForCable(els.settingCableModel.value);
        populateSelect(els.settingCalcModel, options);
        if (options.some(option => String(option.value) === selected)) {
            els.settingCalcModel.value = selected;
        } else {
            els.settingCalcModel.value = options.find(option => option.value !== 'auto')?.value ?? 'auto';
        }
        updateCalcHint(els.settingCableModel.value);
        updateSourceConversionSettingAvailability();
    });
    els.settingCalcModel.addEventListener('change', () => {
        updateCalcHint(els.settingCableModel.value);
        updateSourceConversionSettingAvailability();
    });
    els.settingsModal.addEventListener('click', event => {
        if (event.target === els.settingsModal) {
            closeSettingsModal();
        }
    });
    els.btnClosePreview?.addEventListener('click', closePreviewModal);
    els.btnDownloadPreview?.addEventListener('click', downloadPreviewFile);
    els.btnDownloadPreviewEvo?.addEventListener('click', () => downloadTIBasicPreview('84Evo'));
    els.btnDownloadPreviewLegacy?.addEventListener('click', () => downloadTIBasicPreview('84+CE'));
    els.btnDismissPreview?.addEventListener('click', closePreviewModal);
    els.previewReindent?.addEventListener('change', refreshPreviewReindent);
    els.previewModal?.addEventListener('click', event => {
        if (event.target === els.previewModal) {
            closePreviewModal();
        }
    });
    if (els.btnCloseConnectionHelp) {
        els.btnCloseConnectionHelp.addEventListener('click', closeConnectionHelpModal);
    }
    if (els.newFolderModal) {
        els.newFolderModal.addEventListener('click', event => {
            if (event.target === els.newFolderModal) {
                closeNewFolderModal();
            }
        });
    }
    if (els.connectionHelpModal) {
        els.connectionHelpModal.addEventListener('click', event => {
            if (event.target === els.connectionHelpModal) {
                closeConnectionHelpModal();
            }
        });
    }
    els.btnIsReady.addEventListener('click', isReady);
    els.btnGetInfo.addEventListener('click', getDeviceInfo);
    els.btnSyncClock.addEventListener('click', syncClock);
    els.btnRefreshDirlist.addEventListener('click', () => refreshDirlist({ manual: true }));
    els.btnBackupDirlist?.addEventListener('click', () => refreshDirlist({ manual: true }));
    els.btnSendFiles.addEventListener('click', () => withTransferCelebration('send', sendSelectedFiles));
    els.btnReceiveVars.addEventListener('click', () => withTransferCelebration('receive', receiveVariables));
    els.btnReceiveBackup.addEventListener('click', () => withTransferCelebration('receive', receiveBackup));
    els.btnReceiveOs.addEventListener('click', () => withTransferCelebration('receive', receiveOs));
    els.btnSharpRecoverOs?.addEventListener('click', pickSharpRecoveryFile);
    els.btnDownloadOsPartial.addEventListener('click', downloadPartialOs);
    els.btnDumpRom.addEventListener('click', () => withTransferCelebration('receive', dumpRom));
    if (els.btnLeaveExam) {
        els.btnLeaveExam.addEventListener('click', leaveExamMode);
    }
    els.btnRecvSelected.addEventListener('click', () => withTransferCelebration('receive', receiveSelected));
    els.btnDeleteSelected.addEventListener('click', deleteSelected);
    els.btnScreenshot.addEventListener('click', takeScreenshot);
    els.btnNspireLiveScreen?.addEventListener('click', toggleNspireLiveScreen);
    els.btnDownloadScreenshot.addEventListener('click', downloadCanvas);
    els.btnClearLog.addEventListener('click', clearLog);
    if (els.btnSendKey) {
        els.btnSendKey.addEventListener('click', () => sendKey(els.keyCodeInput?.value));
    }
    if (els.keyCodeInput) {
        els.keyCodeInput.addEventListener('keydown', event => {
            if (event.key === 'Enter') {
                event.preventDefault();
                sendKey(els.keyCodeInput.value);
            }
        });
    }
    document.querySelectorAll('.key-quick').forEach(button => {
        button.addEventListener('click', () => sendKey(button.dataset.key));
    });
    if (els.btnThemeToggle) {
        els.btnThemeToggle.addEventListener('click', cycleTheme);
    }
    if (els.btnClearOfflineCache) {
        els.btnClearOfflineCache.addEventListener('click', () => {
            clearOfflineCache().catch(() => {
                log('Failed to clear offline cache.');
            });
        });
    }
    if (els.btnReloadOffline) {
        els.btnReloadOffline.addEventListener('click', async () => {
            try {
                const regs = await navigator.serviceWorker?.getRegistrations?.() || [];
                const reg = regs.find(item => item.active);
                if (reg?.waiting) {
                    reg.waiting.postMessage({ type: 'SKIP_WAITING' });
                    await new Promise(resolve => {
                        navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true });
                    });
                }
            } catch {
                // ignore
            }
            window.location.reload();
        });
    }
    if (els.btnSplashConnect) {
        els.btnSplashConnect.addEventListener('click', connect);
    }
    els.btnCasioFlash?.addEventListener('click', openCasioFlashDialog);
    els.btnChooseCasioFlash?.addEventListener('click', connectCasioFlash);
    if (els.selectAllVars) {
        els.selectAllVars.addEventListener('change', () => {
            const checkboxes = Array.from(els.varTableBody.querySelectorAll('input[type="checkbox"]:not(:disabled)'));
            checkboxes.forEach(input => {
                input.checked = els.selectAllVars.checked;
                const row = input.closest('tr');
                if (row) {
                    row.classList.toggle('is-active', input.checked);
                }
            });
            state.lastCheckedIndex = null;
            updateSelectionActionButtons();
        });
    }
    els.filterInput.addEventListener('input', () => renderDirlist(state.dirlist));
    document.querySelectorAll('th[data-sort]').forEach(header => {
        header.addEventListener('click', () => {
            const key = header.dataset.sort;
            if (state.sort.key === key) {
                state.sort.dir = state.sort.dir === 'asc' ? 'desc' : 'asc';
            } else {
                state.sort.key = key;
                state.sort.dir = 'asc';
            }
            state.sort.userDefined = true;
            document.querySelectorAll('th[data-sort]').forEach(th => th.classList.remove('sorted-asc', 'sorted-desc'));
            header.classList.add(state.sort.dir === 'asc' ? 'sorted-asc' : 'sorted-desc');
            renderDirlist(state.dirlist);
        });
    });
    els.fileInput.addEventListener('change', () => {
        setSelectedFiles(els.fileInput.files, 'file picker');
    });
    els.fileInput.addEventListener('click', updateFileInputAccept);
    const hpAppFolderInput = document.getElementById('hpAppFolderInput');
    document.getElementById('btnChooseHPAppFolder').addEventListener('click', () => hpAppFolderInput.click());
    hpAppFolderInput.addEventListener('change', async () => {
        try {
            const files = await getHPPrimePickedDirectory(hpAppFolderInput.files);
            setSelectedFiles(files, 'file picker');
        } catch (error) {
            logError(error);
        } finally {
            hpAppFolderInput.value = '';
        }
    });
    const dropzone = document.getElementById('dropzone');
    const dropzoneDragEnter = (event) => {
        if (hasFileDrag(event)) {
            event.preventDefault();
            setDropzoneActive(true);
        }
    };
    const dropzoneDragOver = (event) => {
        if (hasFileDrag(event)) {
            event.preventDefault();
            const available = state.activeFamily !== DEVICE_FAMILY_SHARP || getSharpCapabilities().send;
            event.dataTransfer.dropEffect = available ? 'copy' : 'none';
            setDropzoneActive(available);
        }
    };
    const dropzoneDragLeave = (event) => {
        if (dropzone && event.relatedTarget && dropzone.contains(event.relatedTarget)) {
            return;
        }
        setDropzoneActive(false);
    };
    const dropzoneDrop = async (event) => {
        event.preventDefault();
        event.stopPropagation();
        const now = Date.now();
        if (now - lastDropTs < 200) {
            return;
        }
        lastDropTs = now;
        setDropzoneActive(false);
        try {
            const files = await getDroppedTransferFiles(event);
            if (files.length) setSelectedFiles(files, 'drop');
        } catch (error) {
            logError(error);
        }
    };
    dropzone.addEventListener('dragenter', dropzoneDragEnter);
    dropzone.addEventListener('dragover', dropzoneDragOver);
    dropzone.addEventListener('dragleave', dropzoneDragLeave);
    dropzone.addEventListener('drop', dropzoneDrop);
    els.fileInput.addEventListener('dragenter', dropzoneDragEnter);
    els.fileInput.addEventListener('dragover', dropzoneDragOver);
    els.fileInput.addEventListener('dragleave', dropzoneDragLeave);
    els.fileInput.addEventListener('drop', dropzoneDrop);
    els.varTableBody.addEventListener('click', async event => {
        const toggleButton = event.target.closest('.folder-toggle, .folder-icon');
        if (toggleButton) {
            const folderPath = toggleButton.dataset.folderPath || '';
            if (folderPath) {
                if (state.expandedFolders.has(folderPath)) {
                    state.expandedFolders.delete(folderPath);
                } else {
                    state.expandedFolders.add(folderPath);
                }
                renderDirlist(state.dirlist);
            }
            return;
        }
        const actionButton = event.target.closest('button.action-preview, button.action-rename, button.action-delete, button.action-download');
        if (actionButton) {
            const row = actionButton.closest('tr');
            const checkbox = row ? row.querySelector('input[type=\"checkbox\"]') : null;
            if (!checkbox) {
                return;
            }
            if (row) {
                row.classList.add('is-active');
            }
            const entry = buildEntryFromCheckbox(checkbox);
            try {
                if (actionButton.classList.contains('action-preview')) {
                    await previewEntry(entry, actionButton);
                } else if (actionButton.classList.contains('action-rename')) {
                    await renameEntry(entry);
                } else if (actionButton.classList.contains('action-download')) {
                    await withTransferCelebration('receive', receipt => downloadEntry(entry, receipt));
                } else {
                    await deleteEntry(entry);
                }
            } finally {
                row?.classList.remove('is-active');
            }
            return;
        }
        const toggleFolderSelection = (source) => {
            if (source.dataset.isFolder !== '1') {
                return;
            }
            const folderPath = normalizeFolderPath(source.dataset.folderPath || '');
            if (!folderPath) {
                return;
            }
            const allCheckboxes = Array.from(els.varTableBody.querySelectorAll('input[type="checkbox"]:not(:disabled)'));
            allCheckboxes.forEach(input => {
                const row = input.closest('tr');
                const rowPath = normalizeFolderPath(row?.dataset.folderPath || input.dataset.folderPath || '');
                if (!rowPath) {
                    return;
                }
                if (rowPath === folderPath || rowPath.startsWith(`${folderPath}/`)) {
                    input.checked = source.checked;
                    if (row) {
                        row.classList.toggle('is-active', input.checked);
                    }
                }
            });
        };
        const checkbox = event.target.closest('input[type="checkbox"]');
        if (checkbox) {
            if (event.shiftKey) {
                const checkboxes = Array.from(els.varTableBody.querySelectorAll('input[type="checkbox"]:not(:disabled)'));
                const currentIndex = checkboxes.indexOf(checkbox);
                if (currentIndex !== -1 && state.lastCheckedIndex != null) {
                    const [start, end] = currentIndex > state.lastCheckedIndex
                        ? [state.lastCheckedIndex, currentIndex]
                        : [currentIndex, state.lastCheckedIndex];
                    for (let i = start; i <= end; i++) {
                        checkboxes[i].checked = checkbox.checked;
                        const row = checkboxes[i].closest('tr');
                        if (row) {
                            row.classList.toggle('is-active', checkboxes[i].checked);
                        }
                    }
                }
            }
            toggleFolderSelection(checkbox);
            const allCheckboxes = Array.from(els.varTableBody.querySelectorAll('input[type="checkbox"]:not(:disabled)'));
            state.lastCheckedIndex = allCheckboxes.indexOf(checkbox);
            updateSelectionActionButtons();
            return;
        }
        const row = event.target.closest('tr');
        if (!row) {
            return;
        }
        row.classList.add('is-active');
        const target = row.querySelector('input[type="checkbox"]');
        if (!target || target.disabled) {
            return;
        }
        target.checked = !target.checked;
        toggleFolderSelection(target);
        const allCheckboxes = Array.from(els.varTableBody.querySelectorAll('input[type="checkbox"]:not(:disabled)'));
        state.lastCheckedIndex = allCheckboxes.indexOf(target);
        updateSelectionActionButtons();
    });
    els.varTableBody.addEventListener('change', event => {
        if (event.target && event.target.matches('input[type="checkbox"]')) {
            const row = event.target.closest('tr');
            if (row) {
                row.classList.toggle('is-active', event.target.checked);
            }
            updateSelectionActionButtons();
        }
    });
    if (els.tableView) {
        els.tableView.addEventListener('scroll', () => {
            scheduleStickyUpdate();
        });
    }
    window.addEventListener('resize', () => {
        scheduleStickyUpdate();
    });
    els.tableView.addEventListener('dragenter', event => {
        if (event.dataTransfer && event.dataTransfer.types.includes('Files')) {
            event.preventDefault();
        }
    });
    els.tableView.addEventListener('dragover', event => {
        if (event.dataTransfer && event.dataTransfer.types.includes('Files')) {
            event.preventDefault();
            const row = event.target.closest('tr');
            if (row && row.dataset && row.dataset.folderPath) {
                let folderRow = null;
                if (row.dataset.isFolder === '1') {
                    folderRow = row;
                } else {
                    folderRow = Array.from(els.varTableBody.querySelectorAll('tr[data-is-folder="1"]'))
                        .find(candidate => candidate.dataset.folderPath === row.dataset.folderPath);
                }
                setDropHighlight(folderRow || row);
            } else {
                setDropHighlight(row);
            }
        }
    });
    els.tableView.addEventListener('dragleave', () => {
        clearDropHighlight();
    });
    els.tableView.addEventListener('drop', async event => {
        event.preventDefault();
        event.stopPropagation();
        clearDropHighlight();
        const folderNode = event.target.closest('[data-folder-path]');
        const row = event.target.closest('tr');
        const folder = folderNode?.dataset.folderPath ?? row?.dataset.folderTarget;
        try {
            const files = await getDroppedTransferFiles(event);
            if (files.length) await withTransferCelebration('send', receipt => sendDroppedFiles(files, folder, receipt));
        } catch (error) {
            logError(error);
        }
    });
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
            if (els.previewModal && !els.previewModal.classList.contains('hidden')) {
                closePreviewModal();
                return;
            }
            if (els.settingsModal && !els.settingsModal.classList.contains('hidden')) {
                closeSettingsModal();
                return;
            }
            if (els.newFolderModal && !els.newFolderModal.classList.contains('hidden')) {
                closeNewFolderModal();
            }
        }
    });
}

// Wait for our isolation-capable worker, including upgrades from the old offline
// worker. A controller alone is insufficient: it may still serve without headers.
function waitForIsolationWorker(registration, timeoutMs = 30000) {
    return new Promise(resolve => {
        const ports = [];
        const finish = value => {
            clearTimeout(timer);
            navigator.serviceWorker.removeEventListener('controllerchange', check);
            ports.forEach(port => port.close());
            resolve(value);
        };
        const check = () => {
            // Hard refresh bypasses the worker and leaves controller null, but
            // the active registration can still confirm that a normal reload is safe.
            const controller = navigator.serviceWorker.controller || registration.active;
            if (!controller) return;
            const channel = new MessageChannel();
            ports.push(channel.port1);
            channel.port1.onmessage = event => {
                if (event.data?.type === 'ISOLATION_READY') finish(event.data.version);
            };
            controller.postMessage({ type: 'GET_ISOLATION_STATUS' }, [channel.port2]);
        };
        const timer = setTimeout(() => finish(null), timeoutMs);
        navigator.serviceWorker.addEventListener('controllerchange', check);
        check();
    });
}

async function prepareServiceWorker() {
    // Desktop assets ship with the application; a cached web worker could keep
    // serving a previous release after the application itself has been updated.
    if (window.location.protocol === 'webntilp:') return false;
    // Hard refresh can restore the pre-isolation sessionStorage snapshot. Keep
    // the one-retry guard in the navigation URL instead, then remove it on success.
    const reloadParam = '__webtilp_isolation';
    const url = new URL(window.location.href);
    if (window.crossOriginIsolated && url.searchParams.has(reloadParam)) {
        url.searchParams.delete(reloadParam);
        window.history.replaceState(window.history.state, '', url.href);
    }
    if (!window.isSecureContext || !('serviceWorker' in navigator)) return false;
    try {
        const reg = await navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' });
        navigator.serviceWorker.ready.then(showOfflineBanner).catch(() => {});
        reg.addEventListener('updatefound', () => {
            const worker = reg.installing;
            worker?.addEventListener('statechange', () => {
                if (worker.state === 'installed' && navigator.serviceWorker.controller) {
                    showOfflineUpdateBanner();
                }
            });
        });
        if (window.crossOriginIsolated) return false;
        const version = await waitForIsolationWorker(reg);
        if (!version) return false;
        if (url.searchParams.get(reloadParam) === version) return false;
        url.searchParams.set(reloadParam, version);
        window.location.replace(url.href);
        return true;
    } catch (error) {
        console.warn('[WebTILP] Service worker setup failed.', error);
        return false;
    }
}

async function bootstrap() {
    initTheme();
    if (await prepareServiceWorker()) return;
    applyUrlOverrides();
    try {
        await applyTranslations();
    } catch (err) {
        console.warn('[WebTILP] Translation setup failed, continuing with English fallback.', err);
        state.uiLanguage = 'en';
        document.documentElement.lang = 'en';
    }
    bindEvents();
    loadBuildInfo();
    seedSettingsForm();
    updateSendFilesButtonState();
    updateSelectionActionButtons();
    updateKeyControlsState(false);
    updateTransportSplashState();
    document.body.classList.remove('initializing');
    document.body.removeAttribute('aria-busy');
    autoConnectIfAuthorized();
    window.addEventListener('resize', updateScreenshotCanvasScale);
}

bootstrap().catch(err => {
    document.body.classList.remove('initializing');
    document.body.removeAttribute('aria-busy');
    console.error('[WebTILP] Bootstrap failed', err);
});

function isUnrelatedTransportEvent(event) {
    if (!event) return false;
    const selected = state.authorizedDevice;
    if (!selected) return Boolean(state.connectInProgress);
    const port = event.port || (event.target?.getInfo ? event.target : null);
    if (port) return !isSerialDevice(selected) || selected.serialPort !== port;
    if (!event.device) return false;
    return !deviceMatches(selected.usbDevice || selected.serialPort?.device || selected, event.device);
}

function isTransportEventForActiveDevice(event = null) {
    if (state.casioFlashDrive) return false;
    if (!event?.device) {
        if (isHPLegacyActive() && event?.target) {
            return event.target === state.authorizedDevice?.serialPort
                || event.target === state.authorizedDevice;
        }
        return true;
    }
    if (isHPLegacyActive()) return event.device === state.authorizedDevice;
    if (isCasioActive()) {
        return event.device === state.authorizedDevice;
    }
    const numWorksBackend = state.numWorksBackend;
    return !numWorksBackend || event.device === numWorksBackend.device;
}

function handleTransportDisconnect(event = null) {
    if (event?.device && deviceMatches(state.pendingZeroUsbDevice, event.device)) {
        state.pendingZeroUsbDevice = null;
    }
    if (isUnrelatedTransportEvent(event)) return;
    if (!isTransportEventForActiveDevice(event)) {
        return;
    }
    const sharpBackend = state.sharpBackend;
    state.sharpBackend = null;
    state.pendingSharpUsbDevice = null;
    state.sharpConnectionGeneration = (state.sharpConnectionGeneration || 0) + 1;
    sharpBackend?.close().catch(error => console.warn(error));
    const zeroBackend = state.zeroBackend;
    state.zeroBackend = null;
    zeroBackend?.close().catch(error => console.warn(error));
    const numWorksBackend = state.numWorksBackend;
    const hpLegacyBackend = state.hpLegacyBackend;
    const silent = state.silentReconnectInProgress;
    clearActiveOperations(silent || event?.operationCompleted ? undefined : 'Active operation cancelled due to disconnect.');
    state.handle = 0;
    state.cableOpen = false;
    state.authorizedDevice = null;
    state.pendingEvoUsbDevice = null;
    state.pendingZeroUsbDevice = null;
    state.pendingHPUsbDevice = null;
    state.connectInProgress = false;
    state.handlePromise = null;
    state.numWorksBackend = null;
    state.hpLegacyBackend = null;
    state.hpLegacyKermitEnabled = false;
    state.hpLegacyModelInfo = null;
    hpLegacyBackend?.close().catch(error => {
        console.warn('[WebTILP] Failed to close the disconnected old-HP session.', error);
    });
    numWorksBackend?.close().catch(error => {
        console.warn('[WebTILP] Failed to close the disconnected NumWorks session.', error);
    });
    if (!silent) {
        state.activeFamily = DEVICE_FAMILY_TI;
        retireModule(state.module, 'device disconnected');
        state.module = null;
        state.needsReauthorize = false;
        clearDeviceData();
        applyActiveFamilyUiState();
        setConnected(false);
        setStatus('status_disconnected', false);
        log('Device disconnected.');
    }
}

function handleTransportConnect(event = null) {
    if (state.zeroBackend || isUnrelatedTransportEvent(event)) return;
    if (!isTransportEventForActiveDevice(event)) {
        return;
    }
    const sharpBackend = state.sharpBackend;
    state.sharpBackend = null;
    state.pendingSharpUsbDevice = null;
    state.sharpConnectionGeneration = (state.sharpConnectionGeneration || 0) + 1;
    sharpBackend?.close().catch(error => console.warn(error));
    const numWorksBackend = state.numWorksBackend;
    const hpLegacyBackend = state.hpLegacyBackend;
    if (state.silentReconnectInProgress) {
        return;
    }
    retireModule(state.module, 'device reconnected');
    state.handle = 0;
    state.module = null;
    state.cableOpen = false;
    state.authorizedDevice = null;
    state.pendingEvoUsbDevice = null;
    state.pendingZeroUsbDevice = null;
    state.pendingHPUsbDevice = null;
    state.connectInProgress = false;
    state.numWorksBackend = null;
    state.hpLegacyBackend = null;
    state.hpLegacyKermitEnabled = false;
    state.hpLegacyModelInfo = null;
    hpLegacyBackend?.close().catch(error => {
        console.warn('[WebTILP] Failed to close the reconnected old-HP session.', error);
    });
    numWorksBackend?.close().catch(error => {
        console.warn('[WebTILP] Failed to close the reconnected NumWorks session.', error);
    });
    state.activeFamily = DEVICE_FAMILY_TI;
    setConnected(false);
    setStatus('status_device_connected', false);
    log('Device connected. Reinitialize to use it.');
    clearDeviceData();
    applyActiveFamilyUiState();
}

if (navigator.usb) {
    navigator.usb.addEventListener('disconnect', handleTransportDisconnect);
    navigator.usb.addEventListener('connect', handleTransportConnect);
}
if (navigator.serial) {
    navigator.serial.addEventListener('disconnect', handleTransportDisconnect);
    navigator.serial.addEventListener('connect', handleTransportConnect);
}
if (navigator.hid) {
    navigator.hid.addEventListener('disconnect', event => {
        if (isHPPrimeDevice(event.device)) {
            handleTransportDisconnect(event);
        }
    });
    navigator.hid.addEventListener('connect', event => {
        if (isHPPrimeDevice(event.device)) {
            handleTransportConnect(event);
        }
    });
}
if (!self.isSecureContext) {
    setStatus('status_insecure_context', false);
    log(t('transport_secure_context_error'));
} else if (navigator.usb) {
    setStatus('idle', false);
} else if (navigator.serial) {
    setStatus('status_webserial_only', false);
    log('WebUSB is not available in this browser. WebSerial-only mode supports TI-83/84 Evo, old HP 03f0:0121 calculators, and explicitly selected GrayLink serial cables.');
} else if (navigator.hid) {
    setStatus('idle', false);
    log(t('hp_prime_webhid_only_mode'));
} else {
    setStatus('status_webusb_unsupported', false);
    log('WebUSB is not available in this browser. Use a WebUSB-compatible browser for full calculator support.');
}


function getSharpModelProfile(model = state.settings?.calcModel) {
    return globalThis.WebTILPSharp?.getModelProfile?.(model) || { family: 'celk4' };
}

function getSharpCapabilities(backend = state.sharpBackend) {
    if (backend?.capabilities) return backend.capabilities;
    const legacy = (backend?.profile || getSharpModelProfile(backend?.model || state.settings?.calcModel)).family === 'celk1';
    return { screen: true, directory: true, receive: true, send: true, backup: !legacy,
        dump: !legacy, sendOs: !legacy, version: !legacy, sourceConversion: !legacy };
}

function sharpSerialDevice(port, usbDevice = null) {
    const device = serialPortToDevice(port, { usbDevice, serialKind: SERIAL_KIND_SHARP,
        vendorId: SHARP_VENDOR_ID, productId: SHARP_PRODUCT_ID,
        productName: globalThis.WebTILPSharp?.MODELS?.[state.settings?.calcModel] || 'Sharp calculator' });
    device.serialInfo = port.getInfo?.() || {};
    device.usbDevice = usbDevice;
    return device;
}

async function logSharpSerialDiagnostics(port, usbDevice) {
    // getPorts lists granted ports only. getInfo can legitimately omit USB IDs;
    // never substitute the wrapper's Sharp defaults in these diagnostics.
    let authorized = null;
    try {
        authorized = (await navigator.serial.getPorts()).map(p => p.getInfo?.() || {});
    } catch (error) { console.warn(error); }
    log(tFormat('sharp_serial_diagnostics', { details: JSON.stringify({
        selected: port ? port.getInfo?.() || {} : null,
        authorized,
        usbDiscovery: usbDevice ? { vendorId: usbDevice.vendorId, productId: usbDevice.productId } : null
    }) }));
}

async function getAuthorizedSharpSerialDevices() {
    const legacy = getSharpModelProfile().family === 'celk1';
    if (!legacy && globalThis.WebTILPSharpUsb?.shouldUse()) {
        try { return (await navigator.usb.getDevices())
            .filter(device => globalThis.WebTILPSharp?.isSharpUsbDevice(device))
            .map(device => sharpSerialDevice(globalThis.WebTILPSharpUsb.createPort(device), device));
        } catch (error) { console.warn(error); return []; }
    }
    if (!navigator.serial) return [];
    try {
        return (await navigator.serial.getPorts())
            .filter(port => legacy || globalThis.WebTILPSharp?.isSharpSerialInfo(port.getInfo?.() || {}))
            .map(port => sharpSerialDevice(port));
    } catch (error) { console.warn(error); return []; }
}

async function requestSharpSerialDevice(usbDevice = null) {
    const legacy = getSharpModelProfile().family === 'celk1';
    if (legacy) usbDevice = null;
    if (!legacy && globalThis.WebTILPSharpUsb?.shouldUse()) {
        const generation = state.sharpConnectionGeneration;
        try {
            const device = usbDevice || await navigator.usb.requestDevice({filters:[{vendorId: SHARP_VENDOR_ID, productId: SHARP_PRODUCT_ID}]});
            if (generation !== state.sharpConnectionGeneration) {
                const error = new Error('Sharp connection cancelled.'); error.sharpConnectionCancelled = true; throw error;
            }
            return sharpSerialDevice(globalThis.WebTILPSharpUsb.createPort(device), device);
        } catch (error) { if (error?.name === 'NotFoundError') return null; throw error; }
    }
    if (!navigator.serial) throw new Error(legacy ? t('sharp_legacy_connection_hint') : t('sharp_serial_required'));
    if (!self.isSecureContext) throw new Error(t('transport_secure_context_error'));
    const generation = state.sharpConnectionGeneration;
    const checkGeneration = () => {
        if (generation === state.sharpConnectionGeneration) return;
        const error = new Error('Sharp connection cancelled.');
        error.sharpConnectionCancelled = true; throw error;
    };
    try {
        log(t('sharp_serial_choose_port'));
        // Only reached for explicit Sharp intent or a discovered Sharp USB
        // adapter. Some serial drivers omit/change the USB identity, so let
        // the user select the COM port without a VID/PID filter. Keep this
        // request ahead of any await to preserve the click's activation.
        const port = await navigator.serial.requestPort();
        checkGeneration();
        await logSharpSerialDiagnostics(port, usbDevice);
        checkGeneration();
        return sharpSerialDevice(port, usbDevice);
    } catch (error) {
        if (generation !== state.sharpConnectionGeneration) {
            error.sharpConnectionCancelled = true; throw error;
        }
        if (usbDevice && error?.name === 'SecurityError') {
            state.pendingSharpUsbDevice = usbDevice;
            error.sharpSerialAuthorizationRequired = true;
        }
        if (error?.name === 'NotFoundError') {
            await logSharpSerialDiagnostics(null, usbDevice);
            checkGeneration();
            return null;
        }
        throw error;
    }
}

async function connectSharp(usbDevice = null, serialDevice = null) {
    const model = String(state.settings?.calcModel).startsWith('sharp-') ? state.settings.calcModel : 'sharp-auto';
    const profile = getSharpModelProfile(model);
    const Backend = profile.family === 'celk1' ? globalThis.WebTILPSharp?.SharpLegacyBackend : globalThis.WebTILPSharp?.SharpBackend;
    if (!Backend) throw new Error(t('sharp_backend_unavailable'));
    const generation = ++state.sharpConnectionGeneration;
    const checkGeneration = () => {
        if (generation === state.sharpConnectionGeneration) return;
        const error = new Error('Sharp connection cancelled.');
        error.sharpConnectionCancelled = true; throw error;
    };
    if (profile.family === 'celk1') {
        usbDevice = null;
        if (serialDevice?.serialPort?.device) serialDevice = null;
    }
    if (!serialDevice && usbDevice && profile.family !== 'celk1' && globalThis.WebTILPSharpUsb?.shouldUse()) {
        serialDevice = sharpSerialDevice(globalThis.WebTILPSharpUsb.createPort(usbDevice), usbDevice);
    }
    if (!serialDevice) {
        const authorized = await getAuthorizedSharpSerialDevices();
        checkGeneration();
        serialDevice = authorized.length === 1 ? authorized[0] : await requestSharpSerialDevice(usbDevice);
    }
    checkGeneration();
    if (!serialDevice) return;
    if (usbDevice) serialDevice.usbDevice = usbDevice;
    if (state.sharpBackend) {
        await state.sharpBackend.close();
        state.sharpBackend = null;
        state.cableOpen = false;
        setConnected(false);
        checkGeneration();
    }
    const backend = new Backend({ serialPort: serialDevice.serialPort, model,
        onProgress(progress) {
            if (state.sharpBackend !== backend) return;
            state.sharpProgress = progress; refreshProgressDetails();
        }
    });
    try {
        await backend.connect();
        if (generation !== state.sharpConnectionGeneration) {
            const error = new Error('Sharp connection cancelled.');
            error.sharpConnectionCancelled = true; throw error;
        }
    } catch (error) { await backend.close().catch(() => {}); throw error; }
    state.sharpBackend = backend; state.activeFamily = DEVICE_FAMILY_SHARP;
    state.authorizedDevice = serialDevice; state.handle = 0; state.cableOpen = true;
    const capabilities = getSharpCapabilities(backend);
    state.features = (capabilities.screen ? FEATURE_FLAGS.OPS_SCREEN : 0)
        | (capabilities.directory ? FEATURE_FLAGS.OPS_DIRLIST : 0)
        | (capabilities.receive || capabilities.send ? FEATURE_FLAGS.OPS_VARS : 0)
        | (capabilities.backup ? FEATURE_FLAGS.OPS_BACKUP : 0)
        | (capabilities.dump ? FEATURE_FLAGS.OPS_ROMDUMP | FEATURE_FLAGS.OPS_OS : 0);
    state.dirlist = []; renderDirlist([]); readSharpInfo(); applyActiveFamilyUiState();
    setConnected(true); setStatus('status_connected', true);
    log(t(profile.family === 'celk1' ? 'sharp_legacy_connection_hint' : 'sharp_connected'));
    // An explicitly selected CE-LK4 can already be in REPROGRAM with no
    // running OS. Opening the cable must not send any PC-Link commands.
    if (model === 'sharp-auto' || profile.family === 'celk1') await getDeviceInfo({ automatic: true });
}

function readSharpInfo(version = null) {
    const backend = state.sharpBackend;
    version ??= backend.version;
    state.deviceModelName = globalThis.WebTILPSharp.MODELS[backend.model];
    state.deviceInfoProductName = state.deviceModelName;
    const info = state.authorizedDevice?.serialInfo || {};
    const hex = value => Number.isInteger(value) ? value.toString(16).toUpperCase().padStart(4, '0') : '?';
    const serialIdentity = info.usbVendorId !== undefined || info.usbProductId !== undefined
        ? `${hex(info.usbVendorId)}:${hex(info.usbProductId)}` : t('sharp_serial_unknown_ids');
    const profile = backend.profile || getSharpModelProfile(backend.model);
    const legacy = profile.family === 'celk1';
    const entries = [{ key: t('model'), value: state.deviceModelName },
        { key: t('sharp_transport'), value: `${serialIdentity} / ${state.authorizedDevice?.serialPort?.device ? "WebUSB" : "WebSerial"}${legacy ? ' / 9600 8E1 / RTS/CTS' : ''}` },
        { key: t('sharp_protocol'), value: legacy ? 'PC-Link / CE-LK1P' : 'PC-Link / REPROGRAM' }];
    if (profile.width && profile.height) entries.push({ key: t('screenshot'), value: `${profile.width}×${profile.height}` });
    if (version && getSharpCapabilities(backend).version) entries.push({ key: t('sharp_version'), value: version });
    state.deviceInfoEntries = entries; renderDeviceInfo(entries);
    updateDeviceModelDisplay(state.deviceModelName);
    if (els.memoryInfo) els.memoryInfo.textContent = '—';
}

function setSharpUiState() {
    resetFamilySpecificUiText(); updateKeyControlsState(false); clearKeyMapDataList();
    els.keyCodeInput?.removeAttribute('list');
    for (const button of [els.btnSyncClock, els.btnNewFolder, els.btnDeleteSelected]) {
        if (!button) continue;
        button.disabled = true; button.classList.add('disabled');
    }
    const capabilities = getSharpCapabilities();
    for (const [button, available] of [[els.btnScreenshot, capabilities.screen], [els.btnRefreshDirlist, capabilities.directory],
        [els.btnReceiveBackup, capabilities.backup], [els.btnReceiveOs, capabilities.dump], [els.btnDumpRom, capabilities.dump]]) {
        if (!button) continue;
        button.disabled = !available;
        button.classList.toggle('disabled', !available);
        button.classList.remove('hidden');
        button.title = available ? '' : t('sharp_legacy_limits');
    }
    for (const button of [els.btnIsReady, els.btnDownloadOsPartial, els.btnLeaveExam]) button?.classList.add('hidden');
    if (els.fileInput) { els.fileInput.disabled = !capabilities.send; updateFileInputAccept(); }
    document.getElementById('dropzone')?.setAttribute?.('aria-disabled', String(!capabilities.send));
    setTextContent(document.getElementById('dropzoneTitle'), t(capabilities.send ? 'sharp_drop_title' : 'sharp_vars_title'));
    setTextContent(document.getElementById('dropzoneSubtitle'), t(!capabilities.sourceConversion ? 'sharp_legacy_limits' : 'sharp_drop_hint'));
    setTextContent(document.getElementById('panelVarsTitle'), t('sharp_vars_title'));
    updateSendFilesButtonState(); updateSelectionActionButtons();
}

async function runSharpOperation(label, callback) {
    const backend = state.sharpBackend, generation = state.sharpConnectionGeneration;
    if (!backend || backend.busy) { log(t('sharp_busy')); return; }
    state.sharpProgress = null; startProgress(label);
    try {
        await callback(backend);
        if (backend.closed && state.sharpBackend === backend && generation === state.sharpConnectionGeneration) {
            handleTransportDisconnect({ port: backend.port, operationCompleted: true });
        } else if (state.sharpBackend === backend && generation === state.sharpConnectionGeneration) {
            readSharpInfo();
        }
    } catch (error) {
        if (state.sharpBackend === backend && generation === state.sharpConnectionGeneration) {
            logError(error, t('sharp_operation_failed'));
            if (backend.closed) handleTransportDisconnect({ port: backend.port });
        }
    } finally {
        if (generation === state.sharpConnectionGeneration) stopProgress(label);
    }
}

function saveSharpDownload(result, backend, receipt) {
    if (!state.connected || state.sharpBackend !== backend) return;
    triggerDownload(result.filename, result.data, receipt);
}

async function convertSharpImage(file, slot) {
    const codec = globalThis.WebTILPSharpFiles;
    const bitmap = await createImageBitmap(file);
    try {
        const canvas = document.createElement('canvas');
        canvas.width = codec.PICTURE_WIDTH; canvas.height = codec.PICTURE_HEIGHT;
        const context = canvas.getContext('2d');
        context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height);
        const scale = Math.min(canvas.width / bitmap.width, canvas.height / bitmap.height);
        const width = Math.max(1, Math.round(bitmap.width * scale));
        const height = Math.max(1, Math.round(bitmap.height * scale));
        context.drawImage(bitmap, Math.floor((canvas.width - width) / 2), Math.floor((canvas.height - height) / 2), width, height);
        return codec.pictureFile(context.getImageData(0, 0, canvas.width, canvas.height).data, slot);
    } finally { bitmap.close(); }
}

function createSharpPreview(data, filename) {
    const preview = globalThis.WebTILPSharpFiles.previewFile(data, filename);
    if (preview.text !== undefined) return { readable: preview.text, language: preview.language || '' };
    const value = { ...preview.value };
    if (preview.image) {
        const canvas = document.createElement('canvas');
        canvas.width = preview.image.width; canvas.height = preview.image.height;
        canvas.getContext('2d').putImageData(new ImageData(preview.image.rgba, canvas.width, canvas.height), 0, 0);
        value.previewImageDataUrl = canvas.toDataURL('image/png');
    }
    return { readable: JSON.stringify(value, null, 2), language: 'json' };
}

async function previewSharpEntry(entry) {
    if (!getSharpCapabilities().sourceConversion) { log(t('sharp_legacy_limits')); return; }
    const generation = state.sharpConnectionGeneration, renderId = previewRenderId;
    await runSharpOperation(t('sharp_receive'), async backend => {
        const result = await backend.receiveVariable(entry);
        if (!state.connected || state.sharpBackend !== backend || generation !== state.sharpConnectionGeneration
            || renderId !== previewRenderId) return;
        const preview = createSharpPreview(result.data, result.filename);
        const metadata = { ...entry, typeName: entry.typeName || entry.type_name || entry.category.name, size: result.data.length - 54 };
        closePreviewModal();
        previewSession = { entry: metadata, isTIBasic: false, language: preview.language,
            data: result.data, downloadName: result.filename };
        openPreviewModal(metadata, preview.readable);
    });
}

function pickSharpRecoveryFile() {
    const backend = state.sharpBackend, generation = state.sharpConnectionGeneration;
    if (state.activeFamily !== DEVICE_FAMILY_SHARP || !backend || !getSharpCapabilities(backend).sendOs) return;
    if (backend.model === 'sharp-auto' || state.settings?.calcModel !== backend.model) {
        log(t('sharp_recover_os_select_model')); return;
    }
    if (backend.busy) { log(t('sharp_busy')); return; }
    const picker = document.createElement('input');
    picker.type = 'file';
    picker.accept = buildFileInputAccept(['bin']);
    picker.addEventListener('change', async () => {
        if (state.sharpBackend !== backend || state.sharpConnectionGeneration !== generation) return;
        await withTransferCelebration('send', receipt => sendSharpFiles(Array.from(picker.files), { reprogram: true, receipt }));
    }, { once: true });
    picker.click();
}

async function sendSharpFiles(files, { reprogram = false, receipt } = {}) {
    if (!files.length) return;
    if (!getSharpCapabilities().send) { log(t('sharp_legacy_limits')); return; }
    const backend = state.sharpBackend, generation = state.sharpConnectionGeneration;
    const profile = backend?.profile || getSharpModelProfile(backend?.model || state.settings?.calcModel);
    const legacy = profile.family === 'celk1';
    if (!legacy && (reprogram || files.some(file => /\.bin$/i.test(file.name)))) {
        if (!getSharpCapabilities(backend).sendOs || typeof backend?.sendOs !== 'function') {
            log(t('sharp_backend_unavailable')); return;
        }
        if (files.length !== 1 || !/\.bin$/i.test(files[0].name)) { log(t('sharp_os_one_file')); return; }
        const [file] = files;
        let image, os;
        try {
            image = new Uint8Array(await file.arrayBuffer());
            os = globalThis.WebTILPSharp.inspectOsImage(image, backend.model);
        } catch (error) { logError(error, t('sharp_operation_failed')); return; }
        if (state.sharpBackend !== backend || generation !== state.sharpConnectionGeneration) return;
        if (reprogram && state.settings?.calcModel !== backend.model) { log(t('sharp_recover_os_select_model')); return; }
        const notice = tFormat('sharp_os_confirm', { file: file.name, model: globalThis.WebTILPSharp.MODELS[os.model], version: os.version });
        if (!confirm(notice + '\n\n' + t(reprogram || os.manual ? 'sharp_os_manual_entry' : 'sharp_os_auto_entry'))) return;
        await runSharpOperation(t('sharp_send_os'), async current => {
            if (receipt && !(await receipt.launch())) return;
            await current.sendOs(image, { reprogram });
            receipt?.record(image.byteLength);
            if (state.sharpBackend === current) log(t('sharp_os_sent'));
        });
        return;
    }
    // Convert and validate the entire batch (including groups) before sending.
    const prepared = [], codec = globalThis.WebTILPSharpFiles;
    try {
        if (legacy && files.some(file => !(profile.nativeExtensions || []).includes(String(file.name).split('.').pop().toLowerCase()))) {
            throw new Error(t('sharp_legacy_limits'));
        }
        for (const file of files) {
            let name = file.name, data;
            if (legacy) {
                if (!backend?.decodeFile) throw new Error(t('sharp_backend_unavailable'));
                data = new Uint8Array(await file.arrayBuffer());
                prepared.push({name, data, decoded: backend.decodeFile(data, name)});
                continue;
            }
            const source = /\.(bas|txt)$/i.test(name), image = /\.(png|jpe?g|bmp|gif|webp)$/i.test(name);
            if (source || image) {
                if (state.settings?.convertScriptFiles === false) throw new Error(t('sharp_conversion_disabled'));
                if (!codec) throw new Error(t('sharp_backend_unavailable'));
                if (source) {
                    let programName = name.replace(/\.[^.]*$/, '');
                    if (!/^[A-Za-z][A-Za-z0-9_]{0,7}$/.test(programName)) {
                        programName = prompt(tFormat('sharp_program_name', { file: name }), programName.replace(/[^A-Za-z0-9_]/g, '').slice(0, 8));
                        if (programName === null) return;
                    }
                    data = codec.programFile(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()), programName);
                    name = programName + '.g4p';
                } else {
                    const answer = prompt(tFormat('sharp_picture_slot', { file: name }), '1');
                    if (answer === null) return;
                    if (!/^[0-9]$/.test(answer.trim())) throw new Error('Choose a Sharp picture slot from 0 to 9.');
                    const slot = Number(answer.trim());
                    data = await convertSharpImage(file, slot); name = `Pict${slot}.g4i`;
                }
                log(tFormat('sharp_converted', { file: file.name, target: name }));
            } else {
                data = new Uint8Array(await file.arrayBuffer());
            }
            if (/\.g4g$/i.test(name)) {
                if (!codec) throw new Error(t('sharp_backend_unavailable'));
                for (const member of codec.decodeGroup(data, name)) prepared.push({ ...member });
            } else {
                const decoded = globalThis.WebTILPSharp.decodeNative(data, name);
                globalThis.WebTILPSharp.validateRestore(decoded, backend?.model, true);
                prepared.push({ name, data, decoded });
            }
        }
        const destinations = new Set();
        for (const item of prepared) {
            const decoded = item.decoded;
            const key = decoded.backup ? 'backup' : (decoded.category.ext || decoded.category.name || 'PROGRAM') + ':' + Array.from(decoded.selector).join(',');
            if (destinations.has(key)) throw new Error(tFormat('source_conversion_name_conflict', { name: item.name }));
            destinations.add(key);
        }
        if (prepared.length > 1 && prepared.some(item => item.decoded.backup)) {
            throw new Error('Send a Sharp RAM backup on its own. Restore requires reconnecting afterward.');
        }
    } catch (error) { logError(error, t('sharp_operation_failed')); return; }
    if (!prepared.length || state.sharpBackend !== backend || generation !== state.sharpConnectionGeneration) return;
    if (!confirm(tFormat('sharp_confirm_send', { count: prepared.length }) + '\n' + prepared.map(item => item.name).join('\n'))) return;
    if (prepared.some(item => item.decoded.backup) && !confirm(t('sharp_confirm_restore'))) return;
    await runSharpOperation(t('sharp_send'), async current => {
        if (receipt && !(await receipt.launch())) return;
        for (const item of prepared) {
            await current.sendFile(item.data, item.name, { allowRestore: item.decoded.backup });
            if (state.sharpBackend !== current) return;
            receipt?.record(item.data.byteLength);
            log(tFormat('sharp_sent', { file: item.name }));
        }
        state.dirlist = []; renderDirlist([]);
    });
}

async function receiveSharpDump(includeBoot, receipt) {
    if (!getSharpCapabilities().dump) { log(t('sharp_legacy_limits')); return; }
    if (!confirm(t(includeBoot ? 'sharp_dump_rom_notice' : 'sharp_dump_system_notice'))) return;
    await runSharpOperation(t('sharp_dump'), async backend => {
        if (receipt && !(await receipt.launch())) return;
        const result = await backend.receiveDump({ includeBoot });
        if (state.sharpBackend !== backend) return;
        if (result.manifest.recoveredFirstHeader) log(t('sharp_dump_header_recovered'));
        saveSharpDownload(result, backend, receipt);
        triggerDownload(result.filename + '.json', JSON.stringify(result.manifest, null, 2));
    });
}
